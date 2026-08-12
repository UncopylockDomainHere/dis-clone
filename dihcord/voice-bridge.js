/* ===== voice-bridge.js — real-time call bridge (clone voice channel <-> real Discord VC) =====

   This is a SEPARATE process from bridge.js (text/reactions). Run both at once:
     node bridge.js          # messages + reactions
     node voice-bridge.js    # live audio

   Why this one isn't zero-dependency like bridge.js: relaying actual audio
   needs a real WebRTC stack (DTLS/SRTP/Opus encode-decode) and Discord's voice
   protocol (UDP + XSalsa20-Poly1305 encryption). Reimplementing those from
   scratch in raw Node isn't realistic to get right, so this module leans on
   three well-established libraries instead:

     npm install @roamhq/wrtc @discordjs/voice @discordjs/opus prism-media libsodium-wrappers ws

   ---- How it works --------------------------------------------------------
   For each configured voice pair, this process:
     1. Joins the CLONE side as just another mesh peer, using the exact same
        Firebase signaling protocol the browser client speaks (rtcsig/<room>,
        see js/rtc.js firebaseSignal()) — so from the clone's point of view
        it's simply one more participant in the call, no client changes needed.
     2. Joins the DISCORD side as a real voice connection via @discordjs/voice.
     3. Discord -> Clone: for every Discord speaker, decodes their Opus audio
        (via prism-media) to PCM and feeds it into a synthetic WebRTC audio
        track (wrtc's nonstandard RTCAudioSource) that's sent to every clone
        peer in the room — so Discord speakers just sound like another
        participant to clone users.
     4. Clone -> Discord: every clone peer's incoming track is decoded to PCM
        (wrtc's RTCAudioSink), summed into one mono/stereo mix, re-encoded to
        Opus, and streamed into the Discord voice connection as this bot's
        own mic.

   ---- Config ---------------------------------------------------------------
   Add a "voicePairs" array to channels.json (next to the existing "pairs"):
     {
       "pairs": [ ... existing text pairs ... ],
       "voicePairs": [
         {
           "cloneChannelId": "c_voice_general",
           "discordGuildId": "your discord server id",
           "discordVoiceChannelId": "the discord voice channel id"
         }
       ]
     }
   Uses the same DISCORD_BOT_TOKEN from .env (needs the bot invited with
   Connect + Speak permissions, and the guild's voice states/server intent —
   @discordjs/voice's joinVoiceChannel handles the gateway voice handshake).
   --------------------------------------------------------------------------- */

'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');

function loadEnv() {
  const p = path.resolve('.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    process.env[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
}
loadEnv();

const TOKEN = process.env.DISCORD_BOT_TOKEN;
const FIREBASE_DB = (process.env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
const SERVICE_ACCOUNT_PATH = path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT || './serviceAccountKey.json');
if (!TOKEN || !FIREBASE_DB || !fs.existsSync(SERVICE_ACCOUNT_PATH)) {
  console.error('[voice-bridge] Missing DISCORD_BOT_TOKEN / FIREBASE_DATABASE_URL / serviceAccountKey.json — see bridge.js setup.');
  process.exit(1);
}
const SERVICE_ACCOUNT = JSON.parse(fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf8'));
if (SERVICE_ACCOUNT.private_key) SERVICE_ACCOUNT.private_key = SERVICE_ACCOUNT.private_key.replace(/\\n/g, '\n');

const channelsPath = path.resolve('./channels.json');
const cfg = fs.existsSync(channelsPath) ? JSON.parse(fs.readFileSync(channelsPath, 'utf8')) : {};
const voicePairs = cfg.voicePairs || [];
if (!voicePairs.length) {
  console.error('[voice-bridge] No "voicePairs" configured in channels.json — see the comment at the top of voice-bridge.js.');
  process.exit(1);
}

let wrtc, voiceLib, opusLib, prism;
try {
  wrtc = require('@roamhq/wrtc');
  voiceLib = require('@discordjs/voice');
  opusLib = require('@discordjs/opus');
  prism = require('prism-media');
} catch (e) {
  console.error('[voice-bridge] Missing dependency:', e.message);
  console.error('[voice-bridge] Run: npm install @roamhq/wrtc @discordjs/voice @discordjs/opus prism-media libsodium-wrappers ws discord.js');
  process.exit(1);
}
const { RTCPeerConnection, nonstandard } = wrtc;
const { RTCAudioSource, RTCAudioSink } = nonstandard;
const { joinVoiceChannel, createAudioPlayer, createAudioResource, StreamType, EndBehaviorType, VoiceConnectionStatus, entersState, AudioPlayerStatus } = voiceLib;
const { Client, GatewayIntentBits } = require('discord.js');
// discord.js only used here to get a voice adapter for the guild cleanly;
// bridge.js's raw Gateway client intentionally avoids it for the text bridge,
// but voice's gateway handshake (VOICE_STATE_UPDATE/VOICE_SERVER_UPDATE) is
// fiddly enough that reusing the maintained lib is the pragmatic call.

const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const FRAME_MS = 20;
const SAMPLES_PER_FRAME = (SAMPLE_RATE / 1000) * FRAME_MS; // 960

// ---------------------------------------------------------------------------
// Firebase auth (same JWT flow as bridge.js)
// ---------------------------------------------------------------------------
const crypto = require('crypto');
function base64url(b) { return Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
let fbToken = null, fbTokenExp = 0;
function httpsJson(method, urlStr, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    let data = null;
    if (body !== undefined) { data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); headers['Content-Length'] = data.length; if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'; }
    const req = https.request({ method, hostname: u.hostname, path: u.pathname + u.search, headers }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const raw = Buffer.concat(chunks).toString('utf8'); let j = null; if (raw) { try { j = JSON.parse(raw); } catch { j = raw; } } resolve({ status: res.statusCode, json: j }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
async function getFbToken() {
  if (fbToken && Date.now() < fbTokenExp - 60000) return fbToken;
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iss: SERVICE_ACCOUNT.client_email, scope: 'https://www.googleapis.com/auth/firebase.database', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 };
  const enc = base64url(JSON.stringify(header)) + '.' + base64url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256'); signer.update(enc); signer.end();
  const jwt = enc + '.' + base64url(signer.sign(SERVICE_ACCOUNT.private_key));
  const res = await httpsJson('POST', 'https://oauth2.googleapis.com/token', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + encodeURIComponent(jwt) });
  if (res.status !== 200) throw new Error('firebase auth failed: ' + res.status);
  fbToken = res.json.access_token; fbTokenExp = Date.now() + (res.json.expires_in || 3600) * 1000;
  return fbToken;
}
async function fbPost(p, v) { const t = await getFbToken(); return (await httpsJson('POST', `${FIREBASE_DB}/v1/${p}.json?access_token=${t}`, { body: v })).json; }
async function fbPut(p, v) { const t = await getFbToken(); return (await httpsJson('PUT', `${FIREBASE_DB}/v1/${p}.json?access_token=${t}`, { body: v })).json; }
async function fbDelete(p) { const t = await getFbToken(); return (await httpsJson('DELETE', `${FIREBASE_DB}/v1/${p}.json?access_token=${t}`, {})).json; }

// ---------------------------------------------------------------------------
// rtcsig/<room> SSE stream — mirrors js/rtc.js's firebaseSignal() so this bot
// looks like an ordinary mesh peer to every browser client in the call.
// ---------------------------------------------------------------------------
function streamSignal(room, myId, onMsg, onPeers) {
  let buffer = '';
  async function open() {
    const tok = await getFbToken();
    const u = new URL(`${FIREBASE_DB}/v1/rtcsig/${room}.json`);
    u.searchParams.set('access_token', tok); u.searchParams.set('stream', 'true');
    const req = https.request({ method: 'GET', hostname: u.hostname, path: u.pathname + u.search }, res => {
      if (res.statusCode !== 200) { setTimeout(open, 5000); return; }
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffer += chunk; let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
          let ev = null, data = null;
          for (const line of frame.split('\n')) { if (line.startsWith('event: ')) ev = line.slice(7).trim(); else if (line.startsWith('data: ')) data = line.slice(6); }
          if (!data) continue;
          let d; try { d = JSON.parse(data); } catch { continue; }
          const p = d.path || '/';
          if (p === '/' && d.data) {
            const peers = Object.keys(d.data.peers || {}).filter(id => id !== myId);
            onPeers(peers);
            for (const m of Object.values(d.data.msg || {})) if (m.to === myId) onMsg(m);
          } else if (p.startsWith('/peers')) {
            fbGetPeers(room, myId).then(onPeers).catch(() => {});
          } else if (p.startsWith('/msg')) {
            fbGetNewMsgs(room, myId).then(msgs => msgs.forEach(onMsg)).catch(() => {});
          }
        }
      });
      res.on('end', () => setTimeout(open, 3000));
      res.on('error', () => setTimeout(open, 3000));
    });
    req.on('error', () => setTimeout(open, 3000));
    req.end();
  }
  open();
}
async function fbGetPeers(room, myId) {
  const t = await getFbToken();
  const r = await httpsJson('GET', `${FIREBASE_DB}/v1/rtcsig/${room}/peers.json?access_token=${t}`);
  return Object.keys(r.json || {}).filter(id => id !== myId);
}
const seenMsgKeys = new Set();
async function fbGetNewMsgs(room, myId) {
  const t = await getFbToken();
  const r = await httpsJson('GET', `${FIREBASE_DB}/v1/rtcsig/${room}/msg.json?access_token=${t}`);
  const out = [];
  for (const [k, m] of Object.entries(r.json || {})) {
    if (seenMsgKeys.has(k) || !m || m.to !== myId) continue;
    seenMsgKeys.add(k); out.push(m);
    fbDelete(`rtcsig/${room}/msg/${k}`).catch(() => {});
  }
  return out;
}

// ===========================================================================
// One bridged voice pair
// ===========================================================================
async function startPair(vp) {
  const room = vp.cloneChannelId;
  const myId = 'discord_bridge_' + room;
  const pcs = new Map(); // clone peer uid -> RTCPeerConnection
  let outgoingSource = null; // RTCAudioSource carrying Discord audio -> clone

  await fbPut(`rtcsig/${room}/peers/${myId}`, { ts: Date.now(), bridge: true });

  // ---- Discord side ----
  const guilds = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  await guilds.login(TOKEN);
  await new Promise(res => guilds.once('ready', res));
  const guild = await guilds.guilds.fetch(vp.discordGuildId);
  const conn = joinVoiceChannel({
    channelId: vp.discordVoiceChannelId, guildId: vp.discordGuildId,
    adapterCreator: guild.voiceAdapterCreator, selfDeaf: false, selfMute: false,
  });
  await entersState(conn, VoiceConnectionStatus.Ready, 20000);
  console.log(`[voice-bridge] connected to Discord voice channel for room ${room}`);

  const player = createAudioPlayer();
  conn.subscribe(player);

  // Discord -> clone: every time someone starts speaking, decode their Opus
  // stream to PCM and mix it into the outgoing WebRTC audio track.
  const opusEncoder = new opusLib.OpusEncoder(SAMPLE_RATE, CHANNELS);
  outgoingSource = new RTCAudioSource();
  const discordSpeakerPcm = new Map(); // discord user id -> last frame buffer (for simple mixing)
  conn.receiver.speaking.on('start', userId => {
    if (discordSpeakerPcm.has(userId)) return;
    const opusStream = conn.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 800 } });
    const decoder = new prism.opus.Decoder({ rate: SAMPLE_RATE, channels: CHANNELS, frameSize: SAMPLES_PER_FRAME });
    opusStream.pipe(decoder).on('data', pcm => {
      discordSpeakerPcm.set(userId, pcm);
      pushMixedFrame();
    });
    opusStream.once('end', () => discordSpeakerPcm.delete(userId));
  });
  function pushMixedFrame() {
    // sum all currently-speaking Discord users into one Int16 frame
    const bytes = SAMPLES_PER_FRAME * CHANNELS * 2;
    const mix = new Int32Array(SAMPLES_PER_FRAME * CHANNELS);
    for (const buf of discordSpeakerPcm.values()) {
      const view = new Int16Array(buf.buffer, buf.byteOffset, Math.min(buf.length, bytes) / 2);
      for (let i = 0; i < view.length; i++) mix[i] += view[i];
    }
    const out = new Int16Array(SAMPLES_PER_FRAME * CHANNELS);
    for (let i = 0; i < out.length; i++) out[i] = Math.max(-32768, Math.min(32767, mix[i]));
    try { outgoingSource.onData({ samples: out, sampleRate: SAMPLE_RATE, bitsPerSample: 16, channelCount: CHANNELS, numberOfFrames: SAMPLES_PER_FRAME }); } catch {}
  }

  // clone -> Discord: mixed PCM from all clone peers, encoded to Opus, played
  // into the Discord connection as a continuous stream.
  const { PassThrough } = require('stream');
  const clonePcmStream = new PassThrough();
  const cloneMixers = new Map(); // clone uid -> last frame Buffer
  function pushCloneMixToDiscord() {
    const out = new Int16Array(SAMPLES_PER_FRAME * CHANNELS);
    const mix = new Int32Array(SAMPLES_PER_FRAME * CHANNELS);
    for (const buf of cloneMixers.values()) {
      const view = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
      for (let i = 0; i < view.length && i < mix.length; i++) mix[i] += view[i];
    }
    for (let i = 0; i < out.length; i++) out[i] = Math.max(-32768, Math.min(32767, mix[i]));
    clonePcmStream.write(Buffer.from(out.buffer));
  }
  const opusOutStream = new prism.opus.Encoder({ rate: SAMPLE_RATE, channels: CHANNELS, frameSize: SAMPLES_PER_FRAME });
  clonePcmStream.pipe(opusOutStream);
  const resource = createAudioResource(opusOutStream, { inputType: StreamType.Opus });
  player.play(resource);

  // ---- clone mesh side: standard WebRTC peer per clone participant ----
  function makePeer(uid) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] });
    pcs.set(uid, pc);
    const track = outgoingSource.createTrack();
    pc.addTrack(track);
    pc.onicecandidate = e => { if (e.candidate) fbPost(`rtcsig/${room}/msg`, { from: myId, to: uid, kind: 'ice', cand: JSON.stringify(e.candidate), ts: Date.now() }); };
    pc.ontrack = e => {
      if (e.track.kind !== 'audio') return;
      const sink = new RTCAudioSink(e.track);
      sink.ondata = data => { cloneMixers.set(uid, Buffer.from(data.samples.buffer)); pushCloneMixToDiscord(); };
      pc._sink = sink;
    };
    pc.onnegotiationneeded = async () => {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      fbPost(`rtcsig/${room}/msg`, { from: myId, to: uid, kind: 'sdp', sdp: JSON.stringify(pc.localDescription), ts: Date.now() });
    };
    return pc;
  }
  function dropPeer(uid) {
    const pc = pcs.get(uid); if (!pc) return;
    try { pc._sink?.stop(); } catch {}
    try { pc.close(); } catch {}
    pcs.delete(uid); cloneMixers.delete(uid);
  }
  async function onSignalMsg(m) {
    let pc = pcs.get(m.from) || makePeer(m.from);
    if (m.kind === 'sdp') {
      const desc = JSON.parse(m.sdp);
      await pc.setRemoteDescription(desc);
      if (desc.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        fbPost(`rtcsig/${room}/msg`, { from: myId, to: m.from, kind: 'sdp', sdp: JSON.stringify(pc.localDescription), ts: Date.now() });
      }
    } else if (m.kind === 'ice') {
      try { await pc.addIceCandidate(JSON.parse(m.cand)); } catch {}
    }
  }
  function onPeersChanged(ids) {
    for (const id of ids) if (!pcs.has(id)) makePeer(id);
    for (const id of [...pcs.keys()]) if (!ids.includes(id)) dropPeer(id);
  }
  streamSignal(room, myId, onSignalMsg, onPeersChanged);
  console.log(`[voice-bridge] bridging clone room "${room}" <-> Discord VC ${vp.discordVoiceChannelId}`);
}

(async () => {
  for (const vp of voicePairs) {
    startPair(vp).catch(e => console.error('[voice-bridge] pair failed:', vp.cloneChannelId, e));
  }
})();

process.on('SIGINT', () => process.exit(0));
process.on('unhandledRejection', e => console.warn('[voice-bridge] unhandled rejection:', e && e.message));
