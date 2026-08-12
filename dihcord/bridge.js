/* ===== Discord Clone <-> real Discord bridge — ZERO npm dependencies =====
   Pure Node.js built-ins only (https, http, tls, crypto, fs, path, stream).
   No package.json, no node_modules, no npm install. Just:  node bridge.js

   Two-way message + reaction bridge:
     real Discord channel  <-->  Firebase v1/messages/<cloneChannelId>  <-->  clone UI

   How each direction works:
     Clone  -> Discord (messages):  webhook POST with ?wait=true (returns the
                                     Discord message id, which we store so the
                                     reaction sync below can target it later)
     Clone  -> Discord (reactions): bot-token REST  PUT/DELETE /reactions/{emoji}/@me
     Discord-> Clone  (messages):   Gateway WebSocket MESSAGE_CREATE -> Firebase write
     Discord-> Clone  (reactions):  Gateway MESSAGE_REACTION_ADD/REMOVE -> Firebase write

   Webhooks alone cannot add reactions (Discord's webhook API has no reaction
   endpoint) and cannot receive messages at all — so we keep ONE bot token,
   used exclusively for: the Gateway read connection, and the two reaction
   REST endpoints. Messages out to Discord stay pure webhook.

   ---- Setup -------------------------------------------------------------
   1. Fill in .env  (DISCORD_BOT_TOKEN + FIREBASE_* paths)
   2. Fill in channels.json  (one entry per bridged channel pair)
   3. Put your Firebase service-account JSON next to this file as
      serviceAccountKey.json
   4. node bridge.js
   --------------------------------------------------------------------- */

'use strict';
const https = require('https');
const http = require('http');
const tls = require('tls');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Config (manual .env parse — no dotenv dependency)
// ---------------------------------------------------------------------------
function loadEnv() {
  const envPath = path.resolve('.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (k) process.env[k] = v;
  }
}
loadEnv();

const TOKEN = process.env.DISCORD_BOT_TOKEN;
const FIREBASE_DB = (process.env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
const SERVICE_ACCOUNT_PATH = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT || './serviceAccountKey.json');

if (!TOKEN) { console.error('[bridge] Missing DISCORD_BOT_TOKEN in .env'); process.exit(1); }
if (!FIREBASE_DB) { console.error('[bridge] Missing FIREBASE_DATABASE_URL in .env'); process.exit(1); }
if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
  console.error(`[bridge] Service account key not found at ${SERVICE_ACCOUNT_PATH}.`);
  process.exit(1);
}
const SERVICE_ACCOUNT = JSON.parse(fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf8'));
// the private key in the JSON is escaped; make sure it parses into a real PEM
if (SERVICE_ACCOUNT.private_key) SERVICE_ACCOUNT.private_key = SERVICE_ACCOUNT.private_key.replace(/\\n/g, '\n');

const channelsPath = path.resolve('./channels.json');
if (!fs.existsSync(channelsPath)) {
  console.error('[bridge] Missing channels.json — copy channels.example.json to channels.json and configure a pair.');
  process.exit(1);
}
const { pairs } = JSON.parse(fs.readFileSync(channelsPath, 'utf8'));
if (!pairs?.length) { console.error('[bridge] channels.json has no pairs configured.'); process.exit(1); }

const BRIDGE_TAG = 'discord-bridge';

// lookups
const pairsByDiscord = new Map();   // discordChannelId -> pair
const pairsByClone = new Map();     // cloneChannelId  -> pair
for (const p of pairs) {
  if (!p.cloneChannelId || !p.discordChannelId) { console.error('[bridge] pair missing ids:', p); process.exit(1); }
  pairsByDiscord.set(p.discordChannelId, p);
  pairsByClone.set(p.cloneChannelId, p);
}

// ---------------------------------------------------------------------------
// Generic JSON-over-HTTPS helper (POST/GET/PATCH/DELETE, returns {status, json})
// ---------------------------------------------------------------------------
function httpsJson(method, urlStr, { body, headers = {}, timeout = 15000, _retry = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let bodyData = null;
    const finalHeaders = { ...headers };
    if (body !== undefined && body !== null) {
      bodyData = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      finalHeaders['Content-Length'] = bodyData.length;
      if (!finalHeaders['Content-Type'] && !finalHeaders['content-type']) finalHeaders['Content-Type'] = 'application/json';
    }
    const u = new URL(urlStr);
    const req = https.request({
      method, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers: finalHeaders,
      timeout,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', async () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        if (raw) { try { json = JSON.parse(raw); } catch { json = raw; } }
        // Discord rate limit: honor retry_after instead of dropping the request
        // (bare 429s used to just come back as a failed webhook post/edit/delete
        // with nothing retrying it).
        if (res.statusCode === 429 && _retry < 4) {
          const waitMs = Math.ceil((json && json.retry_after ? json.retry_after * 1000 : 1000));
          await new Promise(r => setTimeout(r, waitMs));
          try { resolve(await httpsJson(method, urlStr, { body, headers, timeout, _retry: _retry + 1 })); } catch (e) { reject(e); }
          return;
        }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', e => {
      if (_retry < 2) { setTimeout(() => { httpsJson(method, urlStr, { body, headers, timeout, _retry: _retry + 1 }).then(resolve, reject); }, 500 * (_retry + 1)); return; }
      reject(e);
    });
    if (bodyData) req.write(bodyData);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Firebase auth: mint a Google OAuth2 access token from the service account.
// JWT -> https://oauth2.googleapis.com/token  -> access_token (1h). Auto-refresh.
// ---------------------------------------------------------------------------
let fbToken = null, fbTokenExp = 0;
function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function makeJwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: SERVICE_ACCOUNT.client_email,
    scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/firebase.database',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  };
  const enc = base64url(JSON.stringify(header)) + '.' + base64url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(enc);
  signer.end();
  const sig = signer.sign(SERVICE_ACCOUNT.private_key);
  return enc + '.' + base64url(sig);
}
async function getFbToken() {
  if (fbToken && Date.now() < fbTokenExp - 60000) return fbToken;
  const res = await httpsJson('POST', 'https://oauth2.googleapis.com/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + encodeURIComponent(makeJwt()),
  });
  if (res.status !== 200 || !res.json?.access_token) throw new Error('Firebase auth failed: ' + res.status + ' ' + JSON.stringify(res.json));
  fbToken = res.json.access_token;
  fbTokenExp = Date.now() + (res.json.expires_in || 3600) * 1000;
  console.log('[bridge] Firebase auth token refreshed (valid ~1h)');
  return fbToken;
}
setInterval(() => { getFbToken().catch(e => console.warn('[bridge] token refresh:', e.message)); }, 45 * 60 * 1000);

// ---------------------------------------------------------------------------
// Firebase REST helpers. RTDB stores arrays as objects keyed by "0","1"… but
// messages live under auto-id push keys, so v1/messages/<channel>/<pushId>.
// We always read/write the keyed form; .push() = POST, .set() = PUT.
// ---------------------------------------------------------------------------
async function fbGet(p) {
  const tok = await getFbToken();
  const r = await httpsJson('GET', `${FIREBASE_DB}/v1/${p}.json?access_token=${encodeURIComponent(tok)}`);
  return r.json;
}
async function fbPut(p, value) {
  const tok = await getFbToken();
  const r = await httpsJson('PUT', `${FIREBASE_DB}/v1/${p}.json?access_token=${encodeURIComponent(tok)}`, { body: value });
  return r.json;
}
async function fbPatch(p, obj) {
  const tok = await getFbToken();
  const r = await httpsJson('PATCH', `${FIREBASE_DB}/v1/${p}.json?access_token=${encodeURIComponent(tok)}`, { body: obj });
  return r.json;
}
async function fbPost(p, value) {
  // returns the new push key (Firebase REST POST -> { name: "-Mxxxx..." })
  const tok = await getFbToken();
  const r = await httpsJson('POST', `${FIREBASE_DB}/v1/${p}.json?access_token=${encodeURIComponent(tok)}`, { body: value });
  return r.json;
}
async function fbDelete(p) {
  const tok = await getFbToken();
  const r = await httpsJson('DELETE', `${FIREBASE_DB}/v1/${p}.json?access_token=${encodeURIComponent(tok)}`, {});
  return r.json;
}

// ---------------------------------------------------------------------------
// Discord REST (bot token) — used for reactions only. Messages go via webhook.
// ---------------------------------------------------------------------------
const DISCORD_API = 'https://discord.com/api/v10';
function discordHeaders() { return { Authorization: 'Bot ' + TOKEN }; }
async function discordPutReaction(channelId, messageId, emoji) {
  const r = await httpsJson('PUT', `${DISCORD_API}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`, { headers: discordHeaders() });
  return r.status === 204 || r.status === 200;
}
async function discordDeleteReaction(channelId, messageId, emoji) {
  const r = await httpsJson('DELETE', `${DISCORD_API}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`, { headers: discordHeaders() });
  return r.status === 204 || r.status === 200;
}

// ---------------------------------------------------------------------------
// Webhook URLs are themselves "id + token" (https://discord.com/api/webhooks/<id>/<token>).
// That means, with NO bot token at all, a webhook can also EDIT and DELETE
// the messages it sent (PATCH/DELETE .../webhooks/<id>/<token>/messages/<msgId>).
// Splitting this out once so send/edit/delete all share it.
// ---------------------------------------------------------------------------
function webhookMsgUrl(pair, messageId) {
  if (!pair.webhookUrl) return null;
  return pair.webhookUrl.replace(/\/+$/, '') + '/messages/' + messageId;
}

// Build the outgoing content/embeds for a clone message, including a Discord-
// style reply quote line when the clone message is replying to another one.
// `repliedAuthor`/`repliedContent` are the ALREADY-resolved original message's
// display name + text (looked up by the caller, since that requires a
// Firebase read this function shouldn't have to know about).
function buildWebhookPayload(content, username, avatarUrl, attachments, replySnippet) {
  const payload = { username: (username || 'Clone user').slice(0, 80), avatar_url: avatarUrl || undefined };
  // image attachments become embeds so they render inline; everything else is a link in content
  const embeds = (attachments || []).filter(a => a.type && a.type.startsWith('image/')).slice(0, 4).map(a => ({ image: { url: a.url } }));
  const nonImg = (attachments || []).filter(a => !a.type || !a.type.startsWith('image/')).map(a => a.url).filter(Boolean);
  let text = (content || '');
  if (nonImg.length) text += (text ? '\n' : '') + nonImg.join(' ');
  text = text.slice(0, 1900) || (embeds.length ? '' : '[empty message]');
  // webhooks have no real "reply" primitive (that's a bot-token-only field
  // Discord doesn't expose to webhook execute), so we fake Discord's visual
  // reply quote as a leading blockquote line — this is the same trick real
  // cross-platform bridges (e.g. PluralKit) use for the same reason.
  if (replySnippet) text = `> ${replySnippet}\n${text}`;
  payload.content = text || undefined;
  if (embeds.length) payload.embeds = embeds;
  if (!payload.content && !payload.embeds) payload.content = '[empty message]';
  return payload;
}

async function webhookSend(pair, content, username, avatarUrl, attachments, replySnippet) {
  if (!pair.webhookUrl) return null;
  const payload = buildWebhookPayload(content, username, avatarUrl, attachments, replySnippet);
  const r = await httpsJson('POST', pair.webhookUrl + '?wait=true', { body: payload, headers: { 'Content-Type': 'application/json' } });
  if (r.status >= 300) { console.warn('[bridge] webhook send failed:', r.status, JSON.stringify(r.json).slice(0, 300)); return null; }
  return r.json?.id || null;
}
// Clone -> Discord message edit. Only works on messages this SAME webhook
// sent (Discord enforces that server-side), which is always true here since
// every relayed message came from this webhook in the first place.
async function webhookEdit(pair, discordMsgId, content, username, avatarUrl, attachments, replySnippet) {
  const url = webhookMsgUrl(pair, discordMsgId);
  if (!url) return false;
  const payload = buildWebhookPayload(content, username, avatarUrl, attachments, replySnippet);
  delete payload.username; delete payload.avatar_url; // PATCH .../messages/{id} doesn't accept these
  const r = await httpsJson('PATCH', url, { body: payload, headers: { 'Content-Type': 'application/json' } });
  if (r.status >= 300) { console.warn('[bridge] webhook edit failed:', r.status, JSON.stringify(r.json).slice(0, 300)); return false; }
  return true;
}
// Clone -> Discord message delete.
async function webhookDelete(pair, discordMsgId) {
  const url = webhookMsgUrl(pair, discordMsgId);
  if (!url) return false;
  const r = await httpsJson('DELETE', url, {});
  if (r.status >= 300 && r.status !== 404) { console.warn('[bridge] webhook delete failed:', r.status, JSON.stringify(r.json).slice(0, 300)); return false; }
  return true;
}

// ---------------------------------------------------------------------------
// Emoji handling. Discord's reaction endpoint wants the raw emoji. Clone
// messages store unicode emoji directly (👍) or custom as :name:. For custom
// guild emoji we don't have the snowflake, so only unicode relays cleanly;
// custom-emoji text (:name:) is passed through — Discord will accept it for
// guild emoji the bot can see, otherwise it's a no-op (caught + warned).
// ---------------------------------------------------------------------------
function cloneEmojiToDiscord(emoji) {
  if (!emoji) return null;
  if (/^:.*:$/.test(emoji)) return emoji;          // :name: custom
  return emoji;                                      // unicode char(s)
}

// ---------------------------------------------------------------------------
// Discord user -> clone user mapping. A bridged Discord sender gets an auto
// created "discord_<id>" user record (or their linked clone account if one
// has matching discordId — see the settings UI in the clone).
// ---------------------------------------------------------------------------
const linkedUidCache = new Map();
let linkedCacheAt = 0;
async function refreshLinkedCache() {
  if (Date.now() - linkedCacheAt < 30000) return;
  linkedUidCache.clear();
  const users = await fbGet('users') || {};
  for (const [uid, u] of Object.entries(users)) if (u && u.discordId) linkedUidCache.set(u.discordId, uid);
  linkedCacheAt = Date.now();
}
async function ensureCloneUser(discordUser) {
  await refreshLinkedCache();
  const linked = linkedUidCache.get(discordUser.id);
  if (linked) return linked;
  const uid = 'discord_' + discordUser.id;
  const existing = await fbGet('users/' + uid);
  const avatarUrl = discordUser.displayAvatarURL || discordUser.avatar
    ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png?size=128`
    : null;
  const data = {
    id: uid, username: discordUser.username || 'discord_user',
    displayName: discordUser.global_name || discordUser.username || 'Discord user',
    avatar: avatarUrl, bot: !!discordUser.bot, status: 'online',
    about: 'Bridged from real Discord.', createdAt: (existing && existing.createdAt) || Date.now(), email: null,
  };
  await fbPut('users/' + uid, data);
  return uid;
}

// ===========================================================================
// CLONE  ->  DISCORD
// ===========================================================================
// we maintain a mirror of each bridged clone channel's messages so we can diff
// for content/reaction changes AND deletions (the Firebase stream only ever
// gives us new-state snapshots, never a diff).
//
// IMPORTANT: this mirror — and every other piece of bridge state that
// remembers "which clone message is this" — is keyed by the clone message's
// OWN `.id` field, never by the Firebase key it currently lives under.
// The clone client persists each channel's message list as a plain JS array
// (see store.js flushSave: `fdb.ref('v1/messages/'+cid).set(array)`), which
// means the WHOLE channel node gets replaced — and re-keyed to sequential
// "0","1","2"... indices — on every single send/edit/delete in that channel,
// even ones the bridge never touched. A push-key or array-index keyed mirror
// (what this used to be) goes stale the instant that happens: every message
// looks "new" again next time it's seen under its new key, causing repeat
// webhook sends, and any {cloneKey} this bridge stashed earlier for reaction
// targeting starts pointing at a key that no longer holds that message —
// meaning Discord-side reactions silently stop landing back in the clone
// after the very first unrelated message in the channel. Keying everything
// by the message's own stable `.id` instead makes all of this immune to that
// churn — see resolveCloneKey() below for how we always find where a given
// message id currently lives before writing to it.
const cloneMsgs = new Map();        // cloneChannelId -> Map(cloneMsgId -> {msg, fbKey})
// discordIdByClone: cloneChannelId -> { cloneMsgId -> discordMessageId } (from webhook ?wait=true)
const discordIdByClone = new Map();

function cloneMsgList(pair) {
  if (!cloneMsgs.has(pair.cloneChannelId)) cloneMsgs.set(pair.cloneChannelId, new Map());
  return cloneMsgs.get(pair.cloneChannelId);
}
function discordIdMap(pair) {
  if (!discordIdByClone.has(pair.cloneChannelId)) discordIdByClone.set(pair.cloneChannelId, {});
  return discordIdByClone.get(pair.cloneChannelId);
}

// Find the CURRENT Firebase key a given clone message id lives under — needed
// because, as explained above, that key can silently change underneath us.
// Cheap short-lived cache since a burst of reactions on the same message
// shouldn't mean a full-channel GET per reaction.
const keyResolveCache = new Map(); // `${cid}` -> { at, byId: Map(msgId -> fbKey) }
async function resolveCloneKey(cloneChannelId, cloneMsgId) {
  let c = keyResolveCache.get(cloneChannelId);
  if (!c || Date.now() - c.at > 1500) {
    const cur = await fbGet(`messages/${cloneChannelId}`) || {};
    const byId = new Map();
    for (const [k, m] of Object.entries(cur)) if (m && m.id) byId.set(m.id, k);
    c = { at: Date.now(), byId };
    keyResolveCache.set(cloneChannelId, c);
  }
  return c.byId.get(cloneMsgId) || null;
}

// Build the "> quoted original" snippet for a clone message that's replying
// to another one, by looking the original up in our own in-memory mirror
// first (cheap, already have it) and falling back to a Firebase read.
async function replySnippetFor(pair, msg) {
  if (!msg.replyTo) return null;
  const mirror = cloneMsgList(pair);
  let orig = mirror.get(msg.replyTo)?.msg;
  if (!orig) {
    const cur = await fbGet(`messages/${pair.cloneChannelId}`) || {};
    orig = Object.values(cur).find(m => m && m.id === msg.replyTo);
  }
  if (!orig) return null;
  const author = await fbGet('users/' + orig.authorId) || {};
  const name = author.displayName || author.username || 'someone';
  const snippet = (orig.content || '[attachment]').replace(/\s+/g, ' ').slice(0, 80);
  return `**${name}**: ${snippet}`;
}

// a clone message changed in Firebase — figure out what to do (send? edit?
// delete? sync reactions?) and do it.
async function onCloneMessageChange(pair, fbKey, msg) {
  const mirror = cloneMsgList(pair);
  if (!msg) return; // a literal null at a specific key — see applyFullSnapshot for the normal deletion path
  if (!msg.id) return; // can't track something with no stable id

  const prev = mirror.get(msg.id);
  mirror.set(msg.id, { msg, fbKey });

  // never bounce our own echoes
  if (msg.bridgeSource === BRIDGE_TAG) return;

  // NEW message: relay via webhook, remember the discord id it returned.
  if (!prev) {
    if (msg.ts && msg.ts < startTime - 5000) return; // ignore backlog from before we started
    const author = await fbGet('users/' + msg.authorId) || {};
    const reply = await replySnippetFor(pair, msg);
    const dId = await webhookSend(pair, msg.content, author.displayName || author.username, author.avatar, msg.attachments, reply);
    if (dId) {
      discordIdMap(pair)[msg.id] = dId;
      await fbPatch(`messages/${pair.cloneChannelId}/${fbKey}`, { discordRelay: { messageId: dId, ts: Date.now() } });
    }
    // also seed the bot's own reactions for any reactions that already existed
    if (msg.reactions) await syncCloneReactionsToDiscord(pair, msg, dId);
    console.log(`[bridge] clone -> Discord: ${author.displayName || msg.authorId}: ${(msg.content || '').slice(0, 60)}`);
    return;
  }

  const dId = discordIdMap(pair)[msg.id] || (msg.discordRelay && msg.discordRelay.messageId) || (prev.msg.discordRelay && prev.msg.discordRelay.messageId);
  if (dId) discordIdMap(pair)[msg.id] = dId; // keep the in-memory map warm even if we only learned it from the payload

  // self-heal: the client's next unrelated write to this channel replaces the
  // WHOLE node with its own local copy of each message, which never had our
  // discordRelay field — so it silently disappears from Firebase (though we
  // still remember it in-memory via discordIdMap). Restore it so a bridge
  // restart later can still recover the mapping from Firebase alone.
  if (dId && !msg.discordRelay) {
    fbPatch(`messages/${pair.cloneChannelId}/${fbKey}`, { discordRelay: { messageId: dId, ts: Date.now() } }).catch(() => {});
  }

  // CONTENT (or reply target) changed → this is an edit.
  const editedTsChanged = (prev.msg.editedTs || 0) !== (msg.editedTs || 0);
  const contentChanged = prev.msg.content !== msg.content;
  if (dId && (contentChanged || editedTsChanged)) {
    const author = await fbGet('users/' + msg.authorId) || {};
    const reply = await replySnippetFor(pair, msg);
    await webhookEdit(pair, dId, msg.content, author.displayName || author.username, author.avatar, msg.attachments, reply);
    console.log(`[bridge] clone -> Discord (edit): ${(msg.content || '').slice(0, 60)}`);
  }

  // REACTIONS changed → mirror them as real Discord reactions.
  if (dId && JSON.stringify(prev.msg.reactions || {}) !== JSON.stringify(msg.reactions || {})) {
    await syncCloneReactionsToDiscord(pair, msg, dId);
  }
}

// Compare a fresh full-channel snapshot against the mirror to notice
// messages that vanished (deleted on the clone side) and relay the deletion
// to Discord. This is the ONLY reliable way to detect deletions given the
// client rewrites the whole channel node on every change (see comment
// above) rather than ever sending a real per-message removal event.
async function applyFullSnapshot(pair, value) {
  const mirror = cloneMsgList(pair);
  const seenIds = new Set();
  if (value && typeof value === 'object') {
    for (const [k, msg] of Object.entries(value)) {
      if (msg && msg.id) seenIds.add(msg.id);
      await onCloneMessageChange(pair, k, msg);
    }
  }
  // anything we knew about before, that isn't in this snapshot, is a deletion
  // — but only once we've done at least one full pass (avoids treating the
  // very first snapshot, before the mirror is populated, as "everything got
  // deleted").
  if (mirror._seeded) {
    for (const [msgId, entry] of [...mirror.entries()]) {
      if (seenIds.has(msgId)) continue;
      mirror.delete(msgId);
      const dId = discordIdMap(pair)[msgId] || (entry.msg.discordRelay && entry.msg.discordRelay.messageId);
      if (dId && entry.msg.bridgeSource !== BRIDGE_TAG) {
        webhookDelete(pair, dId).then(ok => { if (ok) console.log(`[bridge] clone -> Discord (delete): ${(entry.msg.content || '').slice(0, 60)}`); });
      }
      delete discordIdMap(pair)[msgId];
    }
  }
  mirror._seeded = true;
}

// diff the clone message's current reactions vs what the bot has already
// reacted with on the Discord side, and PUT/DELETE to match.
const botReactState = new Map(); // `${cloneChannelId}:${cloneMsgId}:${emoji}` -> true (bot reacted)
async function syncCloneReactionsToDiscord(pair, msg, discordMsgId) {
  if (!discordMsgId) return;
  // every emoji currently on the message (by anyone on the clone side) → bot adds it
  const current = Object.keys(msg.reactions || {}).filter(e => (msg.reactions[e] || []).length);
  for (const emojiRaw of current) {
    const emoji = cloneEmojiToDiscord(emojiRaw);
    const key = `${pair.cloneChannelId}:${msg.id}:${emojiRaw}`;
    if (botReactState.get(key)) continue;
    try {
      const ok = await discordPutReaction(pair.discordChannelId, discordMsgId, emoji);
      if (ok) botReactState.set(key, true);
    } catch (e) { console.warn('[bridge] add reaction:', emojiRaw, e.message); }
  }
  // any emoji the bot previously added on Discord that's no longer present
  // on the clone side (last clone user un-reacted) → remove it too, so
  // reactions stay in sync in BOTH directions instead of only ever growing.
  const currentSet = new Set(current);
  const prefix = `${pair.cloneChannelId}:${msg.id}:`;
  for (const [key, isSet] of [...botReactState.entries()]) {
    if (!isSet || !key.startsWith(prefix)) continue;
    const emojiRaw = key.slice(prefix.length);
    if (currentSet.has(emojiRaw)) continue;
    const emoji = cloneEmojiToDiscord(emojiRaw);
    try {
      const ok = await discordDeleteReaction(pair.discordChannelId, discordMsgId, emoji);
      if (ok) botReactState.delete(key);
    } catch (e) { console.warn('[bridge] remove reaction:', emojiRaw, e.message); }
  }
}

// ===========================================================================
// DISCORD  ->  CLONE  (via Gateway WebSocket)
// ===========================================================================
let ws = null, hbInterval = null, hbAck = true, seq = null, sessionId = null, resumeUrl = null;
let botUserId = null;

// minimal raw WebSocket client over TLS — works on Node 18+ (no `ws` package).
// Implements just enough of RFC 6455 + Discord's gateway opcodes to stay
// connected and receive MESSAGE_CREATE / MESSAGE_REACTION_* events.
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function wsConnect(url) {
  const u = new URL(url);
  const socket = tls.connect({ host: u.hostname, port: 443, servername: u.hostname, rejectUnauthorized: true }, () => {
    const key = crypto.randomBytes(16).toString('base64');
    const req =
      `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
      `Host: ${u.hostname}\r\n` +
      `Upgrade: websocket\r\n` +
      `Connection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${key}\r\n` +
      `Sec-WebSocket-Version: 13\r\n\r\n`;
    socket.write(req);
  });
  let upgraded = false, buf = Buffer.alloc(0), headerDone = false;

  let lastCloseInfo = null;
  socket.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      buf = buf.slice(idx + 4);
      upgraded = true;
      console.log('[bridge] WebSocket upgraded — connected to Discord Gateway');
    }
    // parse all complete frames in the buffer
    while (true) {
      const frame = parseFrame(buf);
      if (!frame) break;
      buf = buf.slice(frame.consumed);
      if (frame.opcode === 0x8 && frame.payload.length >= 2) {
        lastCloseInfo = { code: frame.payload.readUInt16BE(0), reason: frame.payload.slice(2).toString('utf8') };
      }
      handleFrame(frame, socket);
    }
  });
  socket.on('error', e => console.warn('[bridge] socket error:', e.message));
  socket.on('close', () => {
    if (lastCloseInfo) {
      console.warn(`[bridge] gateway closed — code ${lastCloseInfo.code}${lastCloseInfo.reason ? ' (' + lastCloseInfo.reason + ')' : ''}`);
      const hint = GATEWAY_CLOSE_HINTS[lastCloseInfo.code];
      if (hint) console.warn(`[bridge]   ↳ ${hint}`);
    } else {
      console.warn('[bridge] gateway socket closed unexpectedly');
    }
    console.warn('[bridge] reconnecting in 4s');
    clearInterval(hbInterval); hbInterval = null;
    // a session-invalidating close should force a fresh IDENTIFY, not a RESUME
    // (resuming a session Discord just rejected only gets rejected again)
    if (lastCloseInfo && [4004, 4010, 4011, 4012, 4013, 4014].includes(lastCloseInfo.code)) { sessionId = null; seq = null; }
    setTimeout(() => wsConnect((resumeUrl || gatewayUrl()) + '?encoding=json&v=10'), 4000);
  });
  ws = socket;
}
// Discord Gateway close codes worth explaining, since the raw number alone
// isn't self-explanatory and this used to be swallowed entirely — a bot
// missing a required intent, for example, would just loop "reconnecting"
// forever with literally no other output, forever looking like Discord ->
// clone traffic was being received and silently dropped when actually the
// gateway connection never succeeded in the first place.
const GATEWAY_CLOSE_HINTS = {
  4004: 'Authentication failed — DISCORD_BOT_TOKEN in .env is wrong or was reset. Get a fresh token from the Discord Developer Portal → your app → Bot → Reset Token.',
  4014: 'Disallowed intent(s) — this bot needs "MESSAGE CONTENT INTENT" enabled. Discord Developer Portal → your app → Bot → Privileged Gateway Intents → toggle it on, then restart bridge.js. This is almost always why Discord -> clone messages silently never arrive while clone -> Discord keeps working (webhooks don\'t need this intent, the Gateway read connection does).',
  4013: 'Invalid intent(s) sent in IDENTIFY — this is a bug in bridge.js itself, please report it.',
  4010: 'Invalid shard — not expected for a single-shard bot like this one.',
  4011: 'Sharding required — this Discord bot is in far more servers than this simple bridge is built for.',
  4012: 'Invalid API version in the Gateway URL.',
};

function parseFrame(buf) {
  if (buf.length < 2) return null;
  const b1 = buf[0], b2 = buf[1];
  const opcode = b1 & 0x0f;
  const masked = (b2 & 0x80) !== 0;
  let len = b2 & 0x7f;
  let offset = 2;
  if (len === 126) { if (buf.length < 4) return null; len = buf.readUInt16BE(2); offset = 4; }
  else if (len === 127) { if (buf.length < 10) return null; len = Number(buf.readBigUInt64BE(2)); offset = 10; }
  let maskKey = null;
  if (masked) { if (buf.length < offset + 4) return null; maskKey = buf.slice(offset, offset + 4); offset += 4; }
  if (buf.length < offset + len) return null;
  let payload = buf.slice(offset, offset + len);
  if (masked) { const m = payload; const out = Buffer.allocUnsafe(m.length); for (let i = 0; i < m.length; i++) out[i] = m[i] ^ maskKey[i & 3]; payload = out; }
  return { opcode, fin: (b1 & 0x80) !== 0, payload, consumed: offset + len };
}

function sendJson(socket, obj) {
  const data = Buffer.from(JSON.stringify(obj));
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3];
  let header;
  if (data.length < 126) header = Buffer.from([0x81, 0x80 | data.length]);
  else if (data.length < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(data.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(data.length), 2); }
  socket.write(Buffer.concat([header, mask, masked]));
}

function handleFrame(frame, socket) {
  if (frame.opcode === 0x9) { // ping -> pong
    const pong = Buffer.alloc(2 + 4 + frame.payload.length);
    pong[0] = 0x8a; pong[1] = 0x80 | frame.payload.length;
    crypto.randomBytes(4).copy(pong, 2);
    frame.payload.copy(pong, 6);
    socket.write(pong); return;
  }
  if (frame.opcode === 0x8 || frame.opcode === 0xa) return; // close/pong — ignore
  if (frame.opcode !== 0x1) return; // we only handle text
  let text;
  try { text = frame.payload.toString('utf8'); } catch { return; }
  let pkt; try { pkt = JSON.parse(text); } catch { return; }
  onGatewayPacket(pkt, socket);
}

function onGatewayPacket(pkt, socket) {
  const op = pkt.op, t = pkt.t, d = pkt.d;
  if (pkt.s != null) seq = pkt.s;

  if (op === 10) { // HELLO
    hbAck = true;
    clearInterval(hbInterval);
    hbInterval = setInterval(() => {
      if (!hbAck) { // missed ack -> connection stale, force reconnect
        console.warn('[bridge] heartbeat ACK missed — reconnecting');
        socket.destroy(); clearInterval(hbInterval); return;
      }
      hbAck = false;
      sendJson(socket, { op: 1, d: seq });
    }, d.heartbeat_interval);
    if (sessionId && seq != null) {
      sendJson(socket, { op: 6, d: { token: TOKEN, session_id: sessionId, seq } }); // RESUME
    } else {
      sendJson(socket, { // IDENTIFY
        op: 2,
        // GUILD_MESSAGES (1<<9) + GUILD_MESSAGE_REACTIONS (1<<10) + MESSAGE_CONTENT (1<<15).
        // The reactions bit was missing before, which silently meant Discord
        // never sent MESSAGE_REACTION_ADD/REMOVE over the Gateway at all — real
        // Discord -> clone reaction sync was dead on arrival regardless of bot
        // permissions or channels.json config.
        d: { token: TOKEN, intents: (1 << 9) | (1 << 10) | (1 << 15), properties: { os: 'linux', browser: 'bridge', device: 'bridge' } },
      });
    }
    return;
  }
  if (op === 11) { hbAck = true; return; } // heartbeat ack
  if (op === 7) { socket.destroy(); return; } // RECONNECT requested
  if (op === 9) { // INVALID_SESSION — session's gone (expired/bad resume); can't be salvaged in place
    console.warn('[bridge] gateway invalid session — reconnecting fresh in ~2-5s');
    sessionId = null; seq = null;
    setTimeout(() => socket.destroy(), 1000 + Math.random() * 4000); // jittered per Discord's guidance
    return;
  }
  if (op === 0 && t === 'READY') {
    sessionId = d.session_id; botUserId = d.user.id; resumeUrl = (d.resume_gateway_url || gatewayUrl());
    console.log(`[bridge] Discord Gateway READY as ${d.user.username} (${d.user.id})`);
    console.log('[bridge] Bridging', pairs.length, 'pair(s):');
    for (const p of pairs) console.log(`  clone "${p.cloneChannelId}" <-> discord "${p.discordChannelId}"${p.webhookUrl ? ' (webhook out)' : ''}`);
    return;
  }
  if (op === 0 && t === 'RESUMED') { console.log('[bridge] Gateway session resumed'); return; }
  if (op === 0 && t === 'MESSAGE_CREATE') onDiscordMessage(d);
  else if (op === 0 && t === 'MESSAGE_UPDATE') onDiscordMessageUpdate(d);
  else if (op === 0 && t === 'MESSAGE_DELETE') onDiscordMessageDelete(d);
  else if (op === 0 && t === 'MESSAGE_REACTION_ADD') onDiscordReaction(d, true);
  else if (op === 0 && t === 'MESSAGE_REACTION_REMOVE') onDiscordReaction(d, false);
}

function gatewayUrl() { return 'wss://gateway.discord.com'; }

// `${discordChannelId}:${discordMsgId}` -> { cloneChannel, cloneMsgId }. Keyed
// by our OWN cloneMsgId (not a Firebase key — see the big comment above
// onCloneMessageChange for why), resolved to a live path on demand via
// resolveCloneKey() every time we actually need to write somewhere.
const discordToCloneMsg = new Map();

// Turn a Discord message's embeds/stickers into something visible on the
// clone side, since a raw m.content is often empty for embed-only posts
// (link previews, bot embeds, sticker-only messages).
function discordExtrasAsText(m) {
  const parts = [];
  for (const e of m.embeds || []) {
    const bits = [e.title, e.description].filter(Boolean);
    if (bits.length) parts.push(bits.join(' — '));
    else if (e.url) parts.push(e.url);
  }
  for (const s of m.sticker_items || []) parts.push(`[sticker: ${s.name}]`);
  return parts.join('\n');
}

// ----- Discord -> clone: a message arrived in a bridged channel -----
async function onDiscordMessage(m) {
  // skip our own webhook echoes (author.bot && webhook id) and the bot itself
  if (m.author.id === botUserId) return;
  if (m.webhook_id) return;
  const pair = pairsByDiscord.get(m.channel_id);
  if (!pair) return;

  const uid = await ensureCloneUser(m.author);
  const attachments = (m.attachments || []).map(a => ({
    name: a.filename, type: a.content_type || 'application/octet-stream', size: a.size, url: a.url,
    w: a.width || null, h: a.height || null,
  }));
  // Discord embed images (link previews etc.) also render nicely as clone attachments
  for (const e of m.embeds || []) {
    const img = e.image?.url || e.thumbnail?.url;
    if (img) attachments.push({ name: 'embed-image', type: 'image/png', size: 0, url: img, w: e.image?.width || null, h: e.image?.height || null });
  }
  let content = m.content || '';
  const extras = discordExtrasAsText(m);
  if (extras) content = content ? `${content}\n${extras}` : extras;

  // replies: map the Discord referenced message back to a clone message id, if we bridged it
  let replyTo = null;
  if (m.referenced_message) {
    const refMap = discordToCloneMsg.get(`${m.channel_id}:${m.referenced_message.id}`);
    if (refMap) replyTo = refMap.cloneMsgId;
  }

  const payload = {
    id: 'pending', channelId: pair.cloneChannelId, authorId: uid,
    content, ts: Date.parse(m.timestamp) || Date.now(), reactions: {}, attachments,
    // Persist this identity rather than retaining it only in RAM.  Gateway
    // updates are often delivered after a bridge restart; without this field
    // edits, deletes, and reactions for an already-imported Discord message
    // could no longer be located in the clone.
    bridgeSource: BRIDGE_TAG,
    discordSource: { channelId: m.channel_id, messageId: m.id },
    ...(replyTo ? { replyTo } : {}),
  };
  const pushed = await fbPost(`messages/${pair.cloneChannelId}`, payload);
  if (pushed && pushed.name) {
    await fbPatch(`messages/${pair.cloneChannelId}/${pushed.name}`, { id: pushed.name });
    // remember mapping so reaction/edit/delete events from Discord can find this clone msg
    discordToCloneMsg.set(`${pair.discordChannelId}:${m.id}`, { cloneChannel: pair.cloneChannelId, cloneMsgId: pushed.name });
  }
  console.log(`[bridge] Discord -> clone: ${m.author.username}: ${(m.content || '').slice(0, 60)}`);
}

// ----- Discord -> clone: a bridged message was edited on the Discord side -----
async function onDiscordMessageUpdate(m) {
  if (!m.channel_id || m.content === undefined) return; // partial update payload (e.g. embed-only edit) — nothing text-wise to sync
  if (m.author && m.author.id === botUserId) return;
  if (m.webhook_id) return;
  const pair = pairsByDiscord.get(m.channel_id);
  if (!pair) return;
  const map = discordToCloneMsg.get(`${m.channel_id}:${m.id}`);
  if (!map) return; // not a message we relayed
  const key = await resolveCloneKey(map.cloneChannel, map.cloneMsgId);
  if (!key) return;
  let content = m.content || '';
  const extras = discordExtrasAsText(m);
  if (extras) content = content ? `${content}\n${extras}` : extras;
  await fbPatch(`messages/${map.cloneChannel}/${key}`, { content, editedTs: Date.now() });
  console.log(`[bridge] Discord -> clone (edit): ${(content || '').slice(0, 60)}`);
}

// ----- Discord -> clone: a bridged message was deleted on the Discord side -----
async function onDiscordMessageDelete(m) {
  const pair = pairsByDiscord.get(m.channel_id);
  if (!pair) return;
  const map = discordToCloneMsg.get(`${m.channel_id}:${m.id}`);
  if (!map) return;
  const key = await resolveCloneKey(map.cloneChannel, map.cloneMsgId);
  if (key) await fbDelete(`messages/${map.cloneChannel}/${key}`);
  discordToCloneMsg.delete(`${m.channel_id}:${m.id}`);
  console.log('[bridge] Discord -> clone (delete) relayed');
}

// ----- Discord -> clone: a reaction changed on a bridged message -----
async function onDiscordReaction(r, added) {
  if (r.user_id === botUserId) return; // ignore the bot's own reaction puts
  const pair = pairsByDiscord.get(r.channel_id);
  if (!pair) return;
  const map = discordToCloneMsg.get(`${r.channel_id}:${r.message_id}`);
  if (!map) return; // message not bridged (e.g. a Discord-native message we didn't relay)
  const key = await resolveCloneKey(map.cloneChannel, map.cloneMsgId);
  if (!key) return; // clone message no longer exists (deleted on the clone side)
  const emoji = r.emoji.id ? `:${r.emoji.name}:` : r.emoji.name;
  const cur = (await fbGet(`messages/${map.cloneChannel}/${key}`)) || {};
  cur.reactions = cur.reactions || {};
  let arr = cur.reactions[emoji] || [];
  if (added) { if (!arr.includes(r.user_id)) arr.push(r.user_id); }
  else { arr = arr.filter(u => u !== r.user_id); if (!arr.length) { delete cur.reactions[emoji]; await fbPatch(`messages/${map.cloneChannel}/${key}/reactions`, cur.reactions); return; } }
  cur.reactions[emoji] = arr;
  await fbPatch(`messages/${map.cloneChannel}/${key}/reactions`, cur.reactions);
}

// ===========================================================================
// FIREBASE STREAM — clone-side changes flow in here as Server-Sent Events.
// We GET v1/messages/<channel>.json?auth=...&stream=true and parse the SSE
// `event:`/`data:` lines into per-message callbacks. (Replaces the firebase
// SDK's .on('child_added'/'child_changed') with a raw long-lived request.)
// ===========================================================================
const startTime = Date.now();

function streamChannel(pair) {
  let buffer = '';
  let currentPath = null; // path relative to messages/<channel>

  async function open() {
    const tok = await getFbToken();
    const u = new URL(`${FIREBASE_DB}/v1/messages/${pair.cloneChannelId}.json`);
    u.searchParams.set('access_token', tok);
    u.searchParams.set('stream', 'true');
    const req = https.request({ method: 'GET', hostname: u.hostname, path: u.pathname + u.search }, res => {
      if (res.statusCode !== 200) { console.warn(`[bridge] stream ${pair.cloneChannelId} status ${res.statusCode} — retry in 5s`); setTimeout(open, 5000); return; }
      console.log(`[bridge] streaming clone channel ${pair.cloneChannelId}`);
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk;
        let idx;
        // SSE frames separated by blank lines
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
          let ev = null, data = null;
          for (const line of frame.split('\n')) {
            if (line.startsWith('event: ')) ev = line.slice(7).trim();
            else if (line.startsWith('data: ')) data = line.slice(6);
          }
          if (data) handleSse(pair, ev, data);
        }
      });
      res.on('end', () => { console.warn(`[bridge] stream ${pair.cloneChannelId} ended — reconnect in 3s`); setTimeout(open, 3000); });
      res.on('error', e => { console.warn(`[bridge] stream ${pair.cloneChannelId} error:`, e.message); setTimeout(open, 3000); });
    });
    req.on('error', e => { console.warn(`[bridge] stream req error:`, e.message); setTimeout(open, 3000); });
    req.end();
  }
  open();
}

// Firebase stream events use RFC 6902-style JSON patches:
//   event: put     data: {"path":"/","data":{...whole node...}}
//   event: patch   data: {"path":"/-Mkey","data":{...message...}}
//   event: patch   data: {"path":"/-Mkey/reactions/👍","data":["uid1"]}
function handleSse(pair, ev, dataRaw) {
  let d; try { d = JSON.parse(dataRaw); } catch { return; }
  const path = d.path || '/';
  const value = d.data;
  // whole-node replacement (initial load, or — far more commonly here — the
  // clone client rewriting its entire local copy of the channel on every
  // send/edit/delete; see the big comment above onCloneMessageChange). This
  // is also the only place a deletion is ever detectable, since the client
  // never emits a targeted removal for a single message.
  if (ev === 'put' && path === '/') {
    applyFullSnapshot(pair, value);
    return;
  }
  // a single message child changed/added
  const m = path.match(/^\/?([^/]+)(\/.*)?$/);
  if (!m) return;
  const pushKey = m[1], sub = m[2];
  if (sub) {
    // a sub-path (e.g. /reactions) changed — reload the whole message to diff cleanly
    fbGet(`messages/${pair.cloneChannelId}/${pushKey}`).then(msg => { if (msg) onCloneMessageChange(pair, pushKey, msg); }).catch(() => {});
    return;
  }
  // full message added/changed/removed
  onCloneMessageChange(pair, pushKey, value || null);
}

// ===========================================================================
// BOOT
// ===========================================================================
(async () => {
  await getFbToken();                       // warm the auth token
  for (const pair of pairs) {
    // seed the local mirror with current channel state so edit/reaction/delete
    // diffs work from the first real change onward, without treating history
    // that predates this bridge run as "new" (see startTime guard) or the
    // initial snapshot itself as a mass deletion (see the _seeded flag).
    try {
      const cur = await fbGet(`messages/${pair.cloneChannelId}`) || {};
      const mirror = cloneMsgList(pair);
      for (const [k, msg] of Object.entries(cur)) {
        if (!msg || !msg.id) continue;
        if (msg.discordRelay && msg.discordRelay.messageId) discordIdMap(pair)[msg.id] = msg.discordRelay.messageId;
        // Restore Discord -> clone identity mappings too.  This is required
        // for Discord-side edits/deletions/reactions to keep syncing after a
        // process restart, not just until the current Gateway session ends.
        if (msg.discordSource?.messageId) {
          discordToCloneMsg.set(`${msg.discordSource.channelId || pair.discordChannelId}:${msg.discordSource.messageId}`, {
            cloneChannel: pair.cloneChannelId, cloneMsgId: msg.id,
          });
        }
        mirror.set(msg.id, { msg, fbKey: k });
      }
      mirror._seeded = true;
    } catch (e) { console.warn('[bridge] initial load failed for', pair.cloneChannelId, e.message); }
    streamChannel(pair);
  }
  // open the Discord Gateway — incoming Discord messages + reactions
  wsConnect(gatewayUrl() + '?encoding=json&v=10');
  console.log('[bridge] started — press Ctrl+C to stop');
})();

process.on('SIGINT', () => { console.log('\n[bridge] shutting down'); try { ws && ws.destroy(); } catch {}; process.exit(0); });
process.on('unhandledRejection', e => console.warn('[bridge] unhandled rejection:', e && e.message));
