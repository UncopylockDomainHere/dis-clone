/* ===== store.js — database, persistence, realtime sync, permissions ===== */
(() => {
const KEY = 'dcclone.db.v1';

/* Permission flags */
DC.PERMS = [
  ['ADMINISTRATOR', 'Administrator', 'Members with this permission have every permission and bypass channel restrictions.'],
  ['MANAGE_GUILD', 'Manage Server', "Allows members to change this server's name, icon and settings."],
  ['MANAGE_CHANNELS', 'Manage Channels', 'Allows members to create, edit, or delete channels.'],
  ['MANAGE_ROLES', 'Manage Roles', 'Allows members to create, edit and delete roles.'],
  ['MANAGE_MESSAGES', 'Manage Messages', 'Allows members to delete messages by other members and pin any message.'],
  ['MANAGE_NICKNAMES', 'Manage Nicknames', 'Allows members to change the nicknames of other members.'],
  ['MODERATE_MEMBERS', 'Timeout Members', 'Allows members to temporarily prevent other members from sending messages.'],
  ['KICK_MEMBERS', 'Kick Members', 'Allows members to remove other members from this server.'],
  ['BAN_MEMBERS', 'Ban Members', 'Allows members to permanently ban other members from this server.'],
  ['CREATE_INVITE', 'Create Invite', 'Allows members to invite new people to this server.'],
  ['MENTION_EVERYONE', 'Mention @everyone', 'Allows members to use @everyone and @here.'],
  ['SEND_MESSAGES', 'Send Messages', 'Allows members to send messages in text channels.'],
  ['ADD_REACTIONS', 'Add Reactions', 'Allows members to add new reactions to messages.'],
  ['ATTACH_FILES', 'Attach Files', 'Allows members to upload files.'],
  ['CONNECT', 'Connect', 'Allows members to join voice channels.'],
  ['MANAGE_EMOJIS', 'Manage Emoji', 'Allows members to add or remove custom emoji.'],
  ['MANAGE_EVENTS', 'Manage Events', 'Allows members to create, edit, and cancel scheduled events.'],
];
const DEFAULT_PERMS = ['SEND_MESSAGES','ADD_REACTIONS','ATTACH_FILES','CONNECT','CREATE_INVITE'];

/* ---------- seed ---------- */
function seed() {
  const now = Date.now(), H = 3600000, M = 60000;
  const bots = {
    clyde:   { id:'clyde', username:'clyde', displayName:'Clyde', bot:true, avatarColor:'#5865f2', status:'online', about:'Your friendly neighborhood robot. Mention me!', createdAt: now - 900*86400000, email:null },
    mystic:  { id:'mystic', username:'mystic', displayName:'Mystic', bot:true, avatarColor:'#8547c6', status:'online', about:'Utility bot. Type !help to see my commands.', createdAt: now - 700*86400000, email:null },
    wumpus:  { id:'wumpus', username:'wumpus', displayName:'Wumpus', bot:false, avatarColor:'#3ba55d', status:'online', customStatus:'🎮 exploring dungeons', about:'Just a friendly Wumpus. I like long walks and free games.', createdAt: now - 800*86400000, email:null },
    nelly:   { id:'nelly', username:'nelly', displayName:'Nelly', bot:false, avatarColor:'#eb459f', status:'idle', customStatus:'📚 studying', about:'Professional doodler.', createdAt: now - 500*86400000, email:null },
    graggle: { id:'graggle', username:'graggle', displayName:'Graggle', bot:false, avatarColor:'#faa61a', status:'dnd', customStatus:'do not disturb, gaming', about:'ranked grinder', createdAt: now - 300*86400000, email:null },
    phibi:   { id:'phibi', username:'phibi', displayName:'Phibi', bot:false, avatarColor:'#00a8fc', status:'offline', about:'', createdAt: now - 200*86400000, email:null },
    locke:   { id:'locke', username:'locke', displayName:'Locke', bot:false, avatarColor:'#ed4245', status:'online', about:'music person 🎸', createdAt: now - 100*86400000, email:null },
  };
  const gid = 'g_lounge';
  const roles = [
    { id:'r_admin', name:'Admin', color:'#ed4245', hoist:true, mentionable:true, position:3, perms:['ADMINISTRATOR'] },
    { id:'r_mod', name:'Moderator', color:'#3ba55d', hoist:true, mentionable:true, position:2, perms:[...DEFAULT_PERMS,'MANAGE_MESSAGES','KICK_MEMBERS','MANAGE_NICKNAMES','MENTION_EVERYONE','MODERATE_MEMBERS','MANAGE_EVENTS'] },
    { id:'r_gamer', name:'Gamer', color:'#faa61a', hoist:false, mentionable:true, position:1, perms:DEFAULT_PERMS.slice() },
    { id:'r_everyone', name:'@everyone', color:'#99aab5', hoist:false, mentionable:false, position:0, perms:DEFAULT_PERMS.slice() },
  ];
  const ch = (id, name, type, parentId, pos, extra={}) => ({ id, guildId:gid, name, type, parentId, position:pos, topic:'', nsfw:false, slowmode:0, pins:[], ...extra });
  const channels = {
    c_cat_info:    ch('c_cat_info','Information','category',null,0),
    c_welcome:     ch('c_welcome','welcome','text','c_cat_info',0,{topic:'Welcome to the Midnight Lounge! Read the rules.'}),
    c_announce:    ch('c_announce','announcements','announcement','c_cat_info',1,{topic:'Official announcements only.'}),
    c_cat_text:    ch('c_cat_text','Text Channels','category',null,1),
    c_general:     ch('c_general','general','text','c_cat_text',0,{topic:'Chat about anything and everything'}),
    c_gaming:      ch('c_gaming','gaming','text','c_cat_text',1,{topic:'LFG and game talk 🎮'}),
    c_music:       ch('c_music','music','text','c_cat_text',2,{topic:'Share what you are listening to'}),
    c_memes:       ch('c_memes','memes','text','c_cat_text',3,{topic:'Only the dankest'}),
    c_cat_voice:   ch('c_cat_voice','Voice Channels','category',null,2),
    c_voice_gen:   ch('c_voice_gen','General','voice','c_cat_voice',0),
    c_voice_game:  ch('c_voice_game','Gaming','voice','c_cat_voice',1),
    c_voice_afk:   ch('c_voice_afk','AFK','voice','c_cat_voice',2),
  };
  const msg = (chId, authorId, content, ts, extra={}) => ({ id: DC.uid()+Math.random().toString(36).slice(2,5), channelId:chId, authorId, content, ts, reactions:{}, attachments:[], ...extra });
  const messages = {
    c_welcome: [
      msg('c_welcome','clyde','# Welcome to Midnight Lounge! 🌙\nWe are glad to have you. A few rules:\n1. Be kind.\n2. No spam.\n3. Keep memes in <#c_memes>.\n\nEnjoy your stay!', now-30*86400000),
      msg('c_welcome','wumpus','Welcome everyone! Grab a role in the server settings 😄', now-29*86400000),
    ],
    c_announce: [
      msg('c_announce','clyde','**Server boost level 1 unlocked!** 🎉 Thanks to everyone who boosted.', now-7*86400000),
      msg('c_announce','wumpus','Game night this Friday at 8pm — join the **Gaming** voice channel! @everyone', now-2*86400000),
    ],
    c_general: [
      msg('c_general','wumpus','morning everyone ☀️', now-5*H),
      msg('c_general','nelly','morning wumpus!! how did the exam go', now-5*H+4*M),
      msg('c_general','wumpus','honestly? better than expected 😅', now-5*H+6*M),
      msg('c_general','wumpus','the last question was literally something we talked about in here last week lol', now-5*H+6*M+20000),
      msg('c_general','nelly','LMAO no way 😂', now-5*H+8*M, {reactions:{'😂':['wumpus','locke']}}),
      msg('c_general','graggle','gg', now-4*H),
      msg('c_general','locke','anyone got song recs? need something new for my playlist', now-2*H),
      msg('c_general','nelly','check <#c_music>, I dropped a whole list yesterday', now-2*H+3*M),
      msg('c_general','locke','ur the best 🙏', now-2*H+4*M, {reactions:{'❤️':['nelly']}}),
      msg('c_general','clyde','Reminder: game night Friday! React with 🎮 if you are coming.', now-1*H, {reactions:{'🎮':['wumpus','nelly','graggle']}}),
    ],
    c_gaming: [
      msg('c_gaming','graggle','anyone up for ranked tonight', now-8*H),
      msg('c_gaming','wumpus','I am SO down', now-8*H+10*M),
      msg('c_gaming','graggle','bet. 9pm, Gaming voice channel', now-8*H+12*M, {reactions:{'👍':['wumpus','locke']}}),
    ],
    c_music: [
      msg('c_music','nelly','my current rotation:\n- Midnight City\n- Less I Know The Better\n- Redbone\n- Dreams (1977 version obviously)', now-86400000, {reactions:{'🔥':['locke','wumpus']}}),
      msg('c_music','locke','||the 1968 version is better|| don\'t @ me', now-86400000+30*M),
    ],
    c_memes: [
      msg('c_memes','wumpus','me pretending to work while in a voice call:\n```\n  (•_•)\n  <)   )╯  productivity\n   /  \\\n```', now-3*86400000, {reactions:{'💀':['nelly','graggle','locke']}}),
    ],
  };
  Object.values(messages).forEach(list => { const c = channels[list[0].channelId]; c.lastMsgTs = list[list.length-1].ts; });
  return {
    users: bots,
    credentials: {},           // email -> {password, userId}
    guilds: {
      [gid]: {
        id: gid, name: 'Midnight Lounge', icon: null, iconEmoji: '🌙', ownerId: 'wumpus',
        roles, emojis: [
          { id:'e1', name:'wump', url:'data:image/svg+xml;utf8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#3ba55d"/><circle cx="11" cy="13" r="2.5" fill="#fff"/><circle cx="21" cy="13" r="2.5" fill="#fff"/><path d="M10 21 q6 5 12 0" stroke="#fff" stroke-width="2" fill="none"/></svg>') },
          { id:'e2', name:'pepehands', url:'data:image/svg+xml;utf8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#5d9c59"/><circle cx="11" cy="14" r="3" fill="#fff"/><circle cx="21" cy="14" r="3" fill="#fff"/><circle cx="11" cy="15" r="1.2" fill="#000"/><circle cx="21" cy="15" r="1.2" fill="#000"/><path d="M11 23 q5 -3 10 0" stroke="#333" stroke-width="2" fill="none"/></svg>') },
        ],
        members: {
          wumpus: { roles:['r_admin'], nick:null, joinedAt: now-800*86400000 },
          clyde: { roles:['r_mod'], nick:null, joinedAt: now-800*86400000 },
          mystic: { roles:['r_mod'], nick:null, joinedAt: now-700*86400000 },
          nelly: { roles:['r_mod','r_gamer'], nick:null, joinedAt: now-500*86400000 },
          graggle: { roles:['r_gamer'], nick:'GraggleSimpson', joinedAt: now-300*86400000 },
          phibi: { roles:[], nick:null, joinedAt: now-200*86400000 },
          locke: { roles:['r_gamer'], nick:null, joinedAt: now-100*86400000 },
        },
        invites: [{ code:'midnight', inviterId:'wumpus', uses:14, createdAt: now-400*86400000 }],
        bans: [], auditLog: [], boosts: 2, description:'A cozy corner of the internet. Games, music, memes.',
        systemChannelId: 'c_welcome', channelOrder: null, createdAt: now-800*86400000, verified: true,
      },
    },
    channels, messages,
    dmChannels: {},            // id -> {id, type:'dm'|'group', recipients:[uid], ownerId?, name?, icon?}
    relationships: {},         // userId -> { otherId: 'friend'|'pending_in'|'pending_out'|'blocked' }
    readStates: {},            // userId -> { channelId: lastReadTs }
    notes: {},                 // userId -> { otherId: text }
    voiceStates: {},           // channelId -> { userId: {muted, deafened, video, screen, ts} }
    typing: {},                // channelId -> { userId: ts }
    settings: {},              // userId -> settings object
  };
}

/* ---------- load/save/sync (local + Firebase modes) ---------- */
const TOP_KEYS = ['users','credentials','guilds','channels','messages','dmChannels','relationships','readStates','notes','voiceStates','typing','settings','presence','threads'];
const arr = v => Array.isArray(v) ? v : v ? Object.values(v) : [];

/* Firebase RTDB drops empty arrays/objects and turns arrays into keyed objects —
   restore every shape the app relies on. */
function normalize(d) {
  d = d || {};
  for (const k of TOP_KEYS) d[k] = d[k] || {};
  for (const g of Object.values(d.guilds)) {
    g.roles = arr(g.roles); g.emojis = arr(g.emojis); g.stickers = arr(g.stickers); g.sounds = arr(g.sounds); g.invites = arr(g.invites); g.mod = g.mod || {};
    g.bans = arr(g.bans); g.auditLog = arr(g.auditLog); g.members = g.members || {};
    for (const m of Object.values(g.members)) m.roles = arr(m.roles);
  }
  for (const c of Object.values(d.channels)) { c.pins = arr(c.pins); c.overrides = c.overrides || {}; }
  for (const dm of Object.values(d.dmChannels)) { dm.pins = arr(dm.pins); dm.recipients = arr(dm.recipients); if (dm.closed) dm.closed = arr(dm.closed); if (dm.pinnedBy) dm.pinnedBy = arr(dm.pinnedBy); }
  for (const cid of Object.keys(d.messages)) {
    d.messages[cid] = arr(d.messages[cid]).filter(Boolean);
    for (const m of d.messages[cid]) {
      m.reactions = m.reactions || {}; m.attachments = arr(m.attachments);
      for (const e of Object.keys(m.reactions)) m.reactions[e] = arr(m.reactions[e]);
      // same story for polls: RTDB silently drops empty arrays on write, so
      // an option nobody has voted for yet round-trips with `votes` missing
      // entirely instead of an empty array — restore it so vote counting
      // code can rely on it always being an array.
      if (m.poll) for (const o of arr(m.poll.options)) o.votes = arr(o.votes);
    }
  }
  return d;
}

function uniqueList(list) {
  return [...new Set(arr(list).filter(v => v != null))];
}

function canonicalDirectDmId(recipients) {
  const ids = uniqueList(recipients).map(String).sort();
  return ids.length === 2 ? 'dm_' + ids.join('__') : null;
}

function recoverOrphanDirectDMsFromMessages(db) {
  let changed = false;
  for (const [cid, list] of Object.entries(db.messages || {})) {
    if (db.dmChannels[cid] || db.channels[cid] || !/^dm_/.test(cid)) continue;
    const msgs = arr(list).filter(Boolean);
    if (!msgs.length) continue;
    const participants = uniqueList(msgs.map(m => m && m.authorId).filter(Boolean));
    if (participants.length !== 2) continue;
    const createdAt = Math.min(...msgs.map(m => m.ts || Date.now()));
    const lastMsgTs = Math.max(...msgs.map(m => m.ts || 0), createdAt);
    db.dmChannels[cid] = { id: cid, type: 'dm', recipients: participants, pins: [], createdAt, lastMsgTs };
    changed = true;
  }
  return changed;
}

const bc = ('BroadcastChannel' in window) ? new BroadcastChannel('dcclone') : null;
const TAB = DC.uid();
let fdb = null, fauth = null;
let authUserP = null; // memoized promise — see authUser() below
let keyCache = {}, msgCache = {}, userCache = {}, saveTimer = null, remoteTimer = null;
let changedKeys = new Set();

function scheduleRemote(key) {
  if (key) changedKeys.add(key);
  clearTimeout(remoteTimer);
  remoteTimer = setTimeout(() => {
    const keys = [...changedKeys]; changedKeys.clear();
    DC.onRemoteUpdate.forEach(f => f(keys));
  }, 60);
}

/* Lazily fetch + init the Firebase Storage SDK the first time it's actually
   needed (see upload.js — it's only a last-resort fallback after catbox.moe
   etc. fail), instead of downloading it on every single page load whether
   anyone ever uses it or not. Memoized: the script tag is only ever injected
   once, and every caller after the first gets the same in-flight/resolved
   promise. Resolves to null (not throws) on any failure — callers already
   treat a missing DC.fstorage as "skip this fallback, try the next host". */
let fstorageP = null;
DC.ensureFirebaseStorage = () => {
  if (DC.fstorage) return Promise.resolve(DC.fstorage);
  if (!fauth || DC.store.mode !== 'firebase') return Promise.resolve(null);
  if (fstorageP) return fstorageP;
  fstorageP = new Promise(resolve => {
    const s = document.createElement('script');
    s.src = 'https://www.gstatic.com/firebasejs/10.12.0/firebase-storage-compat.js';
    s.onload = () => { try { DC.fstorage = firebase.storage(); } catch { DC.fstorage = null; } resolve(DC.fstorage); };
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return fstorageP;
};

DC.store = {
  mode: 'local', ready: false,
  /* Phase 1: pick backend. Firebase needs network + SDK; probe with timeout. */
  async initCore() {
    const cfg = window.FIREBASE_CONFIG;
    if (cfg && cfg.apiKey && window.firebase) {
      try {
        firebase.initializeApp(cfg);
        fauth = firebase.auth();
        fdb = firebase.database();
        // NOTE: no firebase.storage() here — Storage's SDK isn't loaded on
        // the page at all yet (see index.html). It's fetched + initialized
        // lazily by DC.ensureFirebaseStorage() only when actually needed
        // (rare last-resort upload fallback — see upload.js).
        // Kick off auth-state restoration RIGHT NOW instead of waiting for
        // entry() to request it later. onAuthStateChanged restores the
        // signed-in user from IndexedDB-persisted state — an entirely
        // separate subsystem from the Realtime Database connection below —
        // so there's no reason it should wait for that to finish first.
        // Starting it here lets it resolve WHILE persistence/connectivity are
        // still settling, instead of only starting its own multi-second
        // round trip after both of those are already done. authUser() below
        // just returns this same in-flight promise instead of starting a
        // second, redundant listener.
        authUserP = this.authUser();
        // LOCAL persistence keeps you logged in across reloads AND browser restarts,
        // so your account (and thus your settings) always come back. This is what a
        // real app does. (Trade-off: two tabs share one account instead of two.)
        // Bounded — Firebase Auth's LOCAL persistence writes to IndexedDB, and
        // some Chrome/Chromium configurations (storage partitioning,
        // sandboxed/headless profiles, certain corporate policies) leave that
        // IndexedDB open request permanently pending: it never resolves *or*
        // rejects. Firefox doesn't hit this, which is exactly why the app
        // used to boot fine there and hang forever on the loading screen in
        // Chrome — this had no timeout guard at all, unlike the
        // .info/connected check below.
        //
        // Run both concurrently — independent Firebase calls (a local
        // IndexedDB write vs a websocket round-trip) with no dependency on
        // each other, so there's no reason to pay their latency back-to-back.
        const persistenceP = Promise.race([
          fauth.setPersistence(firebase.auth.Auth.Persistence.LOCAL),
          new Promise((_, rej) => setTimeout(() => rej(new Error('setPersistence timed out')), 4000)),
        ]).catch(() => {});
        // CRITICAL: this is a "give the Realtime Database a moment to connect"
        // WAIT, not a gate — it resolves either way and NEVER rejects.
        //
        // It used to reject on a 6s timeout, which threw out of the Promise.all
        // below into the catch, which nulled Firebase and dropped the whole
        // app into LOCAL mode. That was a real, serious bug: `.info/connected`
        // only reflects the RTDB *websocket*, but Firebase Auth (login /
        // register) runs over an entirely separate, far more reliable HTTPS
        // endpoint (identitytoolkit.googleapis.com). On any network where the
        // websocket is merely slow to establish — mobile, a cold Firebase
        // instance, throttled/proxied connections — the app silently switched
        // to local mode even though the user's real account would have
        // authenticated fine. In local mode, login checks localStorage
        // credentials (which don't have their Firebase account → "account
        // doesn't exist") and register seeds fresh demo data (→ "none of my
        // past stuff is here"). That is EXACTLY the "it keeps using a
        // different firebase" report.
        //
        // Fix: if Firebase is configured and the SDK constructed successfully,
        // we are in Firebase mode, period. The RTDB SDK queues operations and
        // reconnects on its own; once('value') waits for the connection
        // automatically. We still wait up to 6s here so first paint usually
        // has data ready, but a slow/absent websocket no longer costs the
        // user their real account.
        const connectedP = new Promise(res => {
          const ref = fdb.ref('.info/connected');
          const t = setTimeout(() => { ref.off(); res(false); }, 6000);
          ref.on('value', s => { if (s.val()) { clearTimeout(t); ref.off(); res(true); } }, () => { clearTimeout(t); res(false); });
        });
        await Promise.all([persistenceP, connectedP]);
        // Reaching here means the SDK initialized without throwing — commit to
        // Firebase regardless of whether the websocket is up yet.
        this.mode = 'firebase';
        console.info('[store] Firebase mode active');
        return;
      } catch (e) {
        // Only a genuine SDK *construction* failure (malformed config, SDK not
        // loaded) lands here — NOT a slow/absent network. Those are the only
        // cases where local mode is the right answer.
        console.warn('[store] Firebase could not initialize → local mode:', e && e.message);
        fdb = null; fauth = null; authUserP = null;
      }
    }
    this.loadLocal();
  },
  /* first auth state emission (firebase mode). Bounded as a last-resort safety
     net only — NOT a normal-path timeout. Firebase Auth restores the
     persisted session from IndexedDB, and in rare Chrome/Chromium setups
     (storage partitioning, sandboxed profiles, blocked 3rd-party storage)
     that read can stall so onAuthStateChanged never fires at all. 15s is
     deliberately generous: on timeout this resolves null, which entry()
     treats as "not logged in" and shows the login screen — recoverable
     (log back in, your real Firebase data is untouched) but still an
     unwanted interruption if it fires on a merely-slow connection rather
     than a genuine stall, hence erring long instead of snappy. */
  authUser() {
    // Reuse the listener initCore() already started (see authUserP there) —
    // calling onAuthStateChanged a second time would just be a redundant
    // listener racing the first one for no benefit, since Firebase Auth only
    // has one persisted session to restore either way.
    if (authUserP) return authUserP;
    return new Promise(res => {
      let done = false;
      const finish = v => { if (!done) { done = true; res(v); } };
      let off = () => {};
      try { off = fauth.onAuthStateChanged(u => { off(); finish(u); }, () => { off(); finish(null); }); } catch { finish(null); }
      setTimeout(() => { try { off(); } catch {} finish(null); }, 15000);
    });
  },
  /* Phase 2 (firebase mode, requires auth): load shared db, seed if empty.
     `messages` is deliberately fetched separately (see below) instead of as
     part of one big `v1` read — for any server with real history that single
     read used to mean downloading every message ever sent in every channel
     before the UI could even boot. Guilds/channels/users/settings are tiny by
     comparison and are all the first paint actually needs; message history
     then streams in per-channel via the child_added listener a few lines
     down, same as it already did for messages that arrive after boot. */
  async loadData() {
    if (this.ready) return;
    const nonMsgKeys = TOP_KEYS.filter(k => k !== 'messages');
    // Bounded as a last-resort safety net only: once('value') can in rare
    // cases hang indefinitely if the connection drops right after the
    // .info/connected probe passed. On timeout this throws — entry() (in
    // app.js) surfaces a "Reload" screen for that, which just retries this
    // SAME call against your real Firebase data. It deliberately does NOT
    // fall back to local mode: local mode means a disconnected localStorage
    // copy seeded with fresh demo data, and an earlier version of this code
    // did exactly that on timeout — which is what silently made a real
    // account's data look like "a whole different Firebase project" whenever
    // a real account's genuinely-larger initial read took longer than the
    // old, much shorter timeout. 20s is generous specifically to avoid ever
    // tripping on a real account with real history over a normal connection.
    const snaps = await Promise.race([
      Promise.all(nonMsgKeys.map(k => fdb.ref('v1/' + k).once('value'))),
      new Promise((_, rej) => setTimeout(() => rej(new Error('loadData timed out')), 20000)),
    ]);
    let data = {};
    nonMsgKeys.forEach((k, i) => { data[k] = snaps[i].val(); });
    const seeded = nonMsgKeys.some(k => data[k] && Object.keys(data[k]).length);
    if (!seeded) { data = seed(); await fdb.ref('v1').set(JSON.parse(JSON.stringify(data))); }
    DC.db = normalize(data);
    const recoveredOrphanDms = recoverOrphanDirectDMsFromMessages(DC.db);
    for (const k of TOP_KEYS) keyCache[k] = JSON.stringify(DC.db[k] ?? {});
    for (const cid of Object.keys(DC.db.messages)) msgCache[cid] = JSON.stringify(DC.db.messages[cid]);
    for (const id of Object.keys(DC.db.users)) userCache[id] = JSON.stringify(DC.db.users[id]);
    for (const k of TOP_KEYS) {
      if (k === 'messages' || k === 'users') continue; // handled per-record below
      fdb.ref('v1/' + k).on('value', s => {
        const me = DC.session.userId;
        // for user-scoped data, keep MY current in-memory subtree authoritative so a
        // remote snapshot (from another user's unrelated write) can't revert an
        // in-flight change of mine. I'm the only writer of my own subtree.
        const myInMemory = (USER_SCOPED.has(k) && me) ? DC.db[k]?.[me] : undefined;
        DC.db[k] = s.val() || {};
        if (myInMemory !== undefined) DC.db[k][me] = myInMemory;
        normalize(DC.db);
        const str = JSON.stringify(DC.db[k]);
        if (str === keyCache[k]) return; // echo of our own write
        keyCache[k] = str;
        scheduleRemote(k);
      });
    }
    // messages sync per channel: far less data per update
    const applyChan = s => {
      DC.db.messages[s.key] = s.val() || [];
      normalize(DC.db);
      const str = JSON.stringify(DC.db.messages[s.key]);
      if (str === msgCache[s.key]) return;
      msgCache[s.key] = str;
      scheduleRemote('messages:' + s.key);
    };
    const mref = fdb.ref('v1/messages');
    mref.on('child_added', applyChan);
    mref.on('child_changed', applyChan);
    mref.on('child_removed', s => { delete DC.db.messages[s.key]; delete msgCache[s.key]; scheduleRemote('messages:' + s.key); });
    // Reconcile whole-node replacements and reconnects as a safety net. The
    // per-channel cache makes duplicate child events a no-op, while this
    // catches a channel update even if its individual child event was missed.
    mref.on('value', s => {
      const channels = s.val() || {};
      for (const [cid, value] of Object.entries(channels)) applyChan({ key: cid, val: () => value });
    });
    // users sync per-record: each account is written ONLY by its own client (see
    // flushSave below), so two people editing their profiles (display name,
    // pronouns, about me, status…) at the same moment can never clobber each
    // other — unlike a single whole-object write/read, which is a classic
    // last-write-wins race that silently drops the other person's change.
    const applyUser = s => {
      // I'm the ONLY writer of my own record (see comment above), so a
      // round-tripped snapshot of it can only ever be an echo of one of MY
      // writes — never a legitimate external change. Typing fast (profile
      // fields save on every keystroke, no debounce) fires several writes
      // back-to-back; if an OLDER one round-trips after a NEWER local edit
      // has already landed, applying it here would silently revert/drop
      // whatever was typed since. So for my own id, always keep my current
      // in-memory copy — never let an echo of my own past write clobber it.
      const myId = DC.session.userId;
      const mine = s.key === myId ? DC.db.users[myId] : undefined;
      DC.db.users[s.key] = s.val() || null;
      if (!DC.db.users[s.key]) delete DC.db.users[s.key];
      if (mine !== undefined) DC.db.users[myId] = mine;
      const str = JSON.stringify(DC.db.users[s.key] ?? null);
      if (str === userCache[s.key]) return; // echo of our own write
      userCache[s.key] = str;
      scheduleRemote('users');
    };
    const uref = fdb.ref('v1/users');
    uref.on('child_added', applyUser);
    uref.on('child_changed', applyUser);
    uref.on('child_removed', s => { delete DC.db.users[s.key]; delete userCache[s.key]; scheduleRemote('users'); });
    // connection quality indicator: show a pill while the link is down
    let firstConn = true;
    fdb.ref('.info/connected').on('value', s => {
      if (s.val()) {
        if (!firstConn) {
          const pill = document.querySelector('.conn-pill');
          if (pill) { pill.classList.add('ok'); pill.textContent = 'Connected — syncing'; setTimeout(() => pill.remove(), 1500); }
        }
        firstConn = false;
      } else if (!firstConn && !document.querySelector('.conn-pill')) {
        const pill = document.createElement('div');
        pill.className = 'conn-pill';
        pill.textContent = 'Connection lost — retrying… (messages will send when back online)';
        document.body.append(pill);
      }
    });
    this.ready = true;
    if (recoveredOrphanDms) {
      keyCache.dmChannels = '';
      flushSave(false).catch(() => {});
    }
  },
  loadLocal() {
    let db = null;
    try { db = JSON.parse(localStorage.getItem(KEY)); } catch {}
    if (!db || !db.guilds) { db = seed(); localStorage.setItem(KEY, JSON.stringify(db)); }
    DC.db = normalize(db);
    const recoveredOrphanDms = recoverOrphanDirectDMsFromMessages(DC.db);
    this.mode = 'local'; this.ready = true;
    if (recoveredOrphanDms) {
      try { localStorage.setItem(KEY, JSON.stringify(DC.db)); } catch {}
    }
    if (bc) bc.onmessage = e => {
      if (e.data.tab === TAB) return;
      if (e.data.type === 'db') setTimeout(reloadFromDisk, 60);
    };
    window.addEventListener('storage', e => { if (e.key === KEY) reloadFromDisk(); });
  },
};

function reloadFromDisk() {
  try {
    const fresh = JSON.parse(localStorage.getItem(KEY));
    if (fresh) { DC.db = normalize(fresh); DC.onRemoteUpdate.forEach(f => f()); }
  } catch {}
}

DC.onRemoteUpdate = [];

// data keyed by uid at the top level → each client writes ONLY its own subtree,
// so one device can never clobber another user's (or your other tab's) data.
const USER_SCOPED = new Set(['settings', 'readStates', 'notes', 'presence']);

/* Firebase stores each channel as a single list, so a plain `.set()` is a
   last-writer-wins race: two people sending at nearly the same time can each
   write their own stale copy of the list and silently erase the other's new
   message. Merge against Firebase's latest list inside a transaction instead.
   Stable message ids let us preserve remote additions while applying only the
   local additions/edits/deletions made since our last known snapshot. */
function mergeMessageList(previousJson, localList, remoteValue) {
  let previous = [];
  try { previous = arr(JSON.parse(previousJson || '[]')); } catch {}
  const local = arr(localList);
  const oldById = new Map(previous.filter(m => m?.id).map(m => [m.id, m]));
  const localById = new Map(local.filter(m => m?.id).map(m => [m.id, m]));
  const deleted = new Set(previous.filter(m => m?.id && !localById.has(m.id)).map(m => m.id));
  const changed = new Map();
  for (const m of local) {
    if (!m?.id) continue;
    const old = oldById.get(m.id);
    if (!old || JSON.stringify(old) !== JSON.stringify(m)) changed.set(m.id, m);
  }
  const merged = arr(remoteValue).filter(m => m && (!m.id || !deleted.has(m.id)));
  const index = new Map();
  merged.forEach((m, i) => { if (m?.id) index.set(m.id, i); });
  for (const [id, m] of changed) {
    const i = index.get(id);
    if (i == null) { index.set(id, merged.length); merged.push(m); }
    else merged[i] = m;
  }
  return merged.sort((a, b) => (a.ts || 0) - (b.ts || 0) || String(a.id || '').localeCompare(String(b.id || '')));
}

function flushSave(broadcast = true) {
  // always mirror the current user's settings locally — instant, reliable, offline-proof
  const uid = DC.session.userId;
  if (uid && DC.db.settings && DC.db.settings[uid]) {
    try { localStorage.setItem('dcclone.settings.' + uid, JSON.stringify(DC.db.settings[uid])); } catch {}
  }
  if (DC.store.mode === 'firebase') {
    if (!DC.store.ready) return Promise.resolve();
    const writes = [];
    for (const k of TOP_KEYS) {
      if (k === 'messages') {
        for (const cid of Object.keys(DC.db.messages)) {
          const str = JSON.stringify(DC.db.messages[cid] ?? []);
          if (str === msgCache[cid]) continue;
          const previous = msgCache[cid] || '[]';
          msgCache[cid] = str;
          const localList = JSON.parse(str);
          writes.push(fdb.ref('v1/messages/' + cid).transaction(remote => mergeMessageList(previous, localList, remote))
            .catch(e => console.warn('[store] message write failed:', cid, e && e.message)));
        }
        continue;
      }
      if (k === 'users') {
        // per-record writes: a profile edit only ever touches its own id, so
        // concurrent edits by different people can never overwrite each other
        // (see the whole-object race this replaces, described in loadData()).
        for (const id of Object.keys(DC.db.users)) {
          const str = JSON.stringify(DC.db.users[id] ?? null);
          if (str === userCache[id]) continue;
          userCache[id] = str;
          writes.push(fdb.ref('v1/users/' + id).set(JSON.parse(str)).catch(e => console.warn('[store] write failed:', id, e && e.message)));
        }
        continue;
      }
      if (USER_SCOPED.has(k) && uid) {
        // write only MY subtree — never touch other users' data
        const mine = JSON.stringify(DC.db[k]?.[uid] ?? null);
        if (mine === keyCache[k + ':' + uid]) continue;
        keyCache[k + ':' + uid] = mine;
        keyCache[k] = JSON.stringify(DC.db[k] ?? {}); // keep echo-detection in sync
        writes.push(fdb.ref('v1/' + k + '/' + uid).set(JSON.parse(mine)).catch(e => console.warn('[store] write failed:', k, e && e.message)));
        continue;
      }
      const str = JSON.stringify(DC.db[k] ?? {});
      if (str === keyCache[k]) continue;
      keyCache[k] = str;
      writes.push(fdb.ref('v1/' + k).set(JSON.parse(str)).catch(e => console.warn('[store] write failed:', k, e && e.message)));
    }
    return Promise.all(writes);
  } else {
    try { localStorage.setItem(KEY, JSON.stringify(DC.db)); } catch (e) { console.warn('save failed', e); }
    if (broadcast && bc) bc.postMessage({ type: 'db', tab: TAB });
    return Promise.resolve();
  }
}

DC.save = (broadcast = true) => {
  // Flush every change immediately rather than on a debounce timer. flushSave()
  // only writes keys whose serialized value actually changed (see keyCache/
  // msgCache diffing above), so calling it often is cheap — and it guarantees
  // a setting change is never lost by a subsequent change racing/cancelling
  // a pending timer before it fires.
  clearTimeout(saveTimer);
  return flushSave(broadcast);
};
/* force an immediate synchronous flush (used on settings close / page unload) */
DC.saveNow = (broadcast = true) => { clearTimeout(saveTimer); return flushSave(broadcast); };
/* never lose a pending change when the tab closes */
window.addEventListener('pagehide', () => { try { flushSave(); } catch {} });
window.addEventListener('beforeunload', () => { try { flushSave(); } catch {} });

DC.resetAll = () => {
  if (DC.store.mode === 'firebase') fdb.ref('v1').remove().finally(() => { DC.session.logout(); location.reload(); });
  else { localStorage.removeItem(KEY); location.reload(); }
};

/* ---------- session ---------- */
DC.session = {
  get userId() { return sessionStorage.getItem('dcclone.uid') || localStorage.getItem('dcclone.uid'); },
  login(uid) { sessionStorage.setItem('dcclone.uid', uid); localStorage.setItem('dcclone.uid', uid); },
  async logout() {
    sessionStorage.removeItem('dcclone.uid'); localStorage.removeItem('dcclone.uid');
    if (DC._voiceDisc) { try { DC._voiceDisc.onDisconnect().cancel(); } catch {} }
    try { DC.leaveVoice?.(); } catch {}
    // await sign-out so the reload doesn't race Firebase back into a session
    if (fauth) { try { await fauth.signOut(); } catch {} }
  },
};
DC.me = () => DC.db.users[DC.session.userId];

/* ---------- accounts (async, mode-aware) ---------- */
const FB_ERRORS = {
  'auth/email-already-in-use': 'Email is already registered.',
  'auth/invalid-email': 'Well, that is not a valid email.',
  'auth/weak-password': 'Password must be at least 6 characters.',
  'auth/user-not-found': 'Login or password is invalid.',
  'auth/wrong-password': 'Login or password is invalid.',
  'auth/invalid-credential': 'Login or password is invalid.',
  'auth/too-many-requests': 'Too many attempts. Try again in a bit.',
  'auth/network-request-failed': 'Network error — check your connection.',
  'auth/operation-not-allowed': 'Email/password sign-in is not enabled in the Firebase console.',
};
const fbErr = e => new Error(FB_ERRORS[e && e.code] || (e && e.message) || 'Something went wrong.');

function createUserRecord(id, email, username, displayName, birthday) {
  DC.db.users[id] = {
    id, username, displayName: displayName || username, email, birthday: birthday || null,
    avatar: null, avatarColor: DC.avColor(id), banner: null, bannerColor: DC.avColor(id + 'b'),
    about: '', pronouns: '', status: 'online', customStatus: '', bot: false, createdAt: Date.now(),
  };
  if (DC.db.guilds.g_lounge && !DC.db.guilds.g_lounge.members[id]) {
    DC.db.guilds.g_lounge.members[id] = { roles: [], nick: null, joinedAt: Date.now() };
    DC.addSystemMsg('c_welcome', id, 'join');
  }
  DC.save();
}
DC.createUserRecord = createUserRecord;

DC.register = async (email, password, username, displayName, birthday) => {
  email = email.trim().toLowerCase();
  let uname = username.toLowerCase();
  if (DC.store.mode === 'firebase') {
    let cred;
    try { cred = await fauth.createUserWithEmailAndPassword(email, password); }
    catch (e) { throw fbErr(e); }
    await DC.store.loadData();
    while (Object.values(DC.db.users).some(u => u.username === uname)) uname = username.toLowerCase() + Math.floor(Math.random() * 9000 + 1000);
    createUserRecord(cred.user.uid, email, uname, displayName, birthday);
    await DC.saveNow();   // flush the record immediately so nothing races it away
    return cred.user.uid;
  }
  if (DC.db.credentials[email]) throw new Error('Email is already registered.');
  if (Object.values(DC.db.users).some(u => u.username === uname)) throw new Error('Username is unavailable. Try adding numbers, letters, underscores _. or periods.');
  const id = 'u_' + DC.uid();
  createUserRecord(id, email, uname, displayName, birthday);
  DC.db.credentials[email] = { password, userId: id };
  DC.save();
  return id;
};

DC.authenticate = async (email, password) => {
  email = email.trim().toLowerCase();
  if (DC.store.mode === 'firebase') {
    let cred;
    try { cred = await fauth.signInWithEmailAndPassword(email, password); }
    catch (e) { throw fbErr(e); }
    await DC.store.loadData();
    if (!DC.db.users[cred.user.uid]) createUserRecord(cred.user.uid, email, email.split('@')[0].replace(/\W+/g, ''), null, null);
    return cred.user.uid;
  }
  const cred = DC.db.credentials[email];
  if (!cred || cred.password !== password) throw new Error('Login or password is invalid.');
  return cred.userId;
};

DC.changePassword = async (current, next) => {
  if (DC.store.mode === 'firebase') {
    const u = fauth.currentUser;
    if (!u) throw new Error('Not signed in.');
    try {
      await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email, current));
      await u.updatePassword(next);
    } catch (e) { throw fbErr(e); }
    return;
  }
  const me = DC.me();
  const cred = DC.db.credentials[me.email];
  if (!cred || cred.password !== current) throw new Error('Current password is incorrect.');
  cred.password = next; DC.save();
};

DC.deleteAccount = async () => {
  const me = DC.me();
  const id = me.id;
  // kick from every server + strip their roles/nick/bans/invites
  for (const g of Object.values(DC.db.guilds)) {
    delete g.members[id];
    g.bans = (g.bans || []).filter(b => b.userId !== id && b.byId !== id);
    g.invites = (g.invites || []).filter(inv => inv.inviterId !== id);
    if (g.ownerId === id) g.ownerId = Object.keys(g.members)[0] || id; // hand off ownership
  }
  // drop friendships + relationships pointing at them
  delete DC.db.relationships[id];
  for (const rid of Object.keys(DC.db.relationships)) delete DC.db.relationships[rid][id];
  // tombstone the user so their past messages read "Deleted User"
  DC.db.users[id] = { id, username: 'deleted_user', displayName: 'Deleted User', deleted: true, bot: false, avatarColor: '#4e5058', createdAt: me.createdAt || Date.now(), email: null };
  if (DC.store.mode === 'firebase') {
    DC.save();
    try { await fauth.currentUser?.delete(); } catch (e) { console.warn('auth delete needs recent login:', e && e.message); }
  } else {
    delete DC.db.credentials[me.email];
    delete DC.db.users[id];
    DC.save();
  }
};

DC.changeUsername = newName => {
  const me = DC.me();
  const uname = newName.trim().toLowerCase();
  if (!/^[a-z0-9_.]{2,32}$/.test(uname)) throw new Error('Usernames must be 2–32 characters: numbers, letters, underscores _ , or periods.');
  if (uname !== me.username && Object.values(DC.db.users).some(u => u.username === uname))
    throw new Error('Username is unavailable. Try adding numbers, letters, underscores _ , or periods.');
  me.username = uname;
  DC.save();
  return uname;
};

/* raw backend refs for the RTC signaling layer */
DC.store.signalRef = path => fdb ? fdb.ref('rtcsig/' + path) : null;

DC.resetPassword = async email => {
  if (DC.store.mode === 'firebase') {
    try { await fauth.sendPasswordResetEmail(email.trim().toLowerCase()); } catch (e) { throw fbErr(e); }
    return 'sent';
  }
  const cred = DC.db.credentials[email.trim().toLowerCase()];
  if (!cred) throw new Error('No account with that email.');
  return 'local';
};

/* ---------- permissions ---------- */
DC.memberRoles = (guild, uid) => {
  const m = guild.members[uid]; if (!m) return [];
  const rs = m.roles.map(rid => guild.roles.find(r => r.id === rid)).filter(Boolean);
  rs.push(guild.roles.find(r => r.id === 'r_everyone') || guild.roles[guild.roles.length-1]);
  return rs.filter(Boolean).sort((a,b) => b.position - a.position);
};
DC.hasPerm = (guildId, uid, perm) => {
  const g = DC.db.guilds[guildId]; if (!g) return false;
  if (g.ownerId === uid) return true;
  const roles = DC.memberRoles(g, uid);
  if (roles.some(r => r.perms.includes('ADMINISTRATOR'))) return true;
  return roles.some(r => r.perms.includes(perm));
};

/* per-channel permission overrides.
   channel.overrides = { [roleId]: { view: 'allow'|'deny', send: 'allow'|'deny' } }
   Returns true/false for whether `uid` may 'view' or 'send' in the channel. */
DC.channelAccess = (channelId, uid, kind /* 'view' | 'send' */) => {
  const ch = DC.db.channels[channelId];
  if (!ch || !ch.guildId) return true;              // DMs / unknown → allowed
  const g = DC.db.guilds[ch.guildId]; if (!g) return true;
  if (g.ownerId === uid) return true;
  const roles = DC.memberRoles(g, uid);
  if (roles.some(r => r.perms.includes('ADMINISTRATOR') || r.perms.includes('MANAGE_CHANNELS'))) return true;
  const ov = ch.overrides || {};
  if (!Object.keys(ov).length) return true;         // no overrides → default allow
  // deny wins over allow; an explicit allow on any of the member's roles grants access
  let sawAllow = false, sawDeny = false;
  for (const r of roles) {
    const rule = ov[r.id]; if (!rule) continue;
    if (rule[kind] === 'deny') sawDeny = true;
    if (rule[kind] === 'allow') sawAllow = true;
  }
  // @everyone override applies as the baseline
  const everyone = ov['r_everyone'];
  const baseDenied = everyone && everyone[kind] === 'deny';
  if (sawAllow) return true;                         // a specific role grants it
  if (sawDeny) return false;
  if (baseDenied) return false;                      // @everyone denied and no role re-allows
  return true;
};
DC.canViewChannel = (channelId, uid) => DC.channelAccess(channelId, uid, 'view');
DC.topRoleColor = (guildId, uid) => {
  const g = DC.db.guilds[guildId]; if (!g) return null;
  const r = DC.memberRoles(g, uid).find(r => r.color && r.id !== 'r_everyone');
  return r ? r.color : null;
};
DC.displayNameIn = (guildId, uid) => {
  const u = DC.db.users[uid]; if (!u) return 'Unknown User';
  const g = guildId && DC.db.guilds[guildId];
  const m = g && g.members[uid];
  return (m && m.nick) || u.displayName || u.username;
};

/* ---------- messages ---------- */
DC.addMessage = (channelId, content, extra = {}) => {
  const me = DC.me();
  const m = { id: DC.uid(), channelId, authorId: me.id, content, ts: Date.now(), reactions: {}, attachments: [], ...extra };
  (DC.db.messages[channelId] = DC.db.messages[channelId] || []).push(m);
  const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId];
  if (ch) ch.lastMsgTs = m.ts;
  DC.markRead(channelId);
  DC.save();
  if (DC.api) { try { DC.api._runMessageReceive(m, ch); } catch {} }
  if (ch) { try { DC.notifyCloneBotsOfMessage?.(ch, m); } catch {} }
  // Outbound relay to real Discord: pure client-side, fire-and-forget, driven
  // by whatever webhook this channel is linked to in Settings → Discord
  // Integration. This is one-way only (clone -> Discord) and needs no Node
  // process or bot token — see relayToDiscordWebhook below. If you're ALSO
  // running the separate bridge.js for two-way sync + reactions, don't link
  // the same channel in both places, or messages will post twice.
  try { DC.relayToDiscordWebhook(ch, m); } catch {}
  return m;
};
/* Client-side "clone -> Discord" relay. Looks up the webhook this channel is
   linked to (Settings → Discord Integration, per-channel "Link to Discord
   Channel"), and POSTs directly to Discord's webhook execute endpoint from
   the browser — no server, no bot token, no serviceAccountKey.json. Discord's
   webhook endpoint allows cross-origin requests, so this works straight from
   fetch(). Silently no-ops if the channel isn't linked to a webhook. */
/* Small per-webhook-URL send queue: Discord allows ~5 requests / 2s per
   webhook. Firing sends as fast as messages come in (the old behavior) meant
   a quick burst — or several linked channels sharing one webhook — could get
   429'd, and since this was pure fire-and-forget those messages were just
   silently dropped forever with nothing but a console.warn. Now each webhook
   URL gets its own serial queue, 429s are honored via Retry-After and
   retried instead of dropped, and a message that still fails after retries
   surfaces a real toast so the user actually finds out instead of assuming
   it went through. */
const webhookQueues = new Map(); // webhookUrl -> Promise chain
function queueWebhookSend(url, fn) {
  const prev = webhookQueues.get(url) || Promise.resolve();
  const next = prev.then(fn, fn).catch(() => {});
  webhookQueues.set(url, next);
  return next;
}
async function postToDiscordWebhook(url, payload, attempt = 0) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  } catch (e) {
    if (attempt < 3) { await new Promise(r => setTimeout(r, 500 * (attempt + 1))); return postToDiscordWebhook(url, payload, attempt + 1); }
    throw new Error('network error: ' + e.message);
  }
  if (res.status === 429) {
    let retryAfterMs = 1000;
    try { retryAfterMs = Math.ceil((await res.clone().json()).retry_after * 1000) || 1000; } catch {}
    if (attempt < 4) { await new Promise(r => setTimeout(r, retryAfterMs)); return postToDiscordWebhook(url, payload, attempt + 1); }
    throw new Error('rate limited (gave up after retries)');
  }
  if (res.status === 404 || res.status === 401) throw new Error('webhook URL is invalid or was deleted — status ' + res.status);
  if (!res.ok && attempt < 2) { await new Promise(r => setTimeout(r, 500 * (attempt + 1))); return postToDiscordWebhook(url, payload, attempt + 1); }
  if (!res.ok) throw new Error('Discord returned ' + res.status);
  return res;
}
DC.relayToDiscordWebhook = (ch, m) => {
  if (!ch || !ch.guildId || !ch.discordWebhookLinkId) return;
  const g = DC.db.guilds[ch.guildId];
  const hook = g && (g.discordWebhooks || []).find(w => w.id === ch.discordWebhookLinkId);
  if (!hook || !hook.webhookUrl) return;
  const author = DC.db.users[m.authorId] || {};
  const payload = { username: (author.displayName || author.username || 'Clone user').slice(0, 80), avatar_url: author.avatar || undefined };
  const atts = m.attachments || [];
  const embeds = atts.filter(a => a.type && a.type.startsWith('image/')).slice(0, 4).map(a => ({ image: { url: a.url } }));
  if (embeds.length) payload.embeds = embeds;
  const nonImg = atts.filter(a => !a.type || !a.type.startsWith('image/')).map(a => a.url).filter(Boolean);
  let text = m.content || '';
  if (nonImg.length) text += (text ? '\n' : '') + nonImg.join(' ');
  payload.content = text.slice(0, 1900) || undefined;
  if (!payload.content && !payload.embeds) payload.content = '[empty message]';
  queueWebhookSend(hook.webhookUrl, () => postToDiscordWebhook(hook.webhookUrl, payload))
    .catch(e => {
      console.warn('[discord webhook] relay failed:', e);
      DC.toast?.(`Couldn't relay a message to Discord (${hook.name || 'webhook'}): ${e.message}`, 'error');
    });
};
DC.addSystemMsg = (channelId, uid, kind) => {
  (DC.db.messages[channelId] = DC.db.messages[channelId] || []).push({
    id: DC.uid(), channelId, authorId: uid, content: '', ts: Date.now(), reactions: {}, attachments: [], system: kind,
  });
};
DC.editMessage = (channelId, msgId, content) => {
  const m = (DC.db.messages[channelId]||[]).find(m => m.id === msgId);
  if (m) { m.content = content; m.editedTs = Date.now(); DC.save(); }
};
DC.deleteMessage = (channelId, msgId) => {
  const list = DC.db.messages[channelId] || [];
  const i = list.findIndex(m => m.id === msgId);
  if (i >= 0) {
    // Vencord MessageLogger: stash a local copy before it's gone
    if (DC.vencordOn && DC.vencordOn('messageLogger')) DC.stashDeleted(channelId, list[i]);
    list.splice(i, 1); DC.save();
  }
  const ch = DC.db.channels[channelId];
  if (ch && ch.pins) ch.pins = ch.pins.filter(id => id !== msgId);
};
DC.stashDeleted = (channelId, m) => {
  try {
    const key = 'dcclone.msglog.' + DC.session.userId;
    const log = JSON.parse(localStorage.getItem(key) || '{}');
    (log[channelId] = log[channelId] || []).push({ ...m, deleted: true });
    log[channelId] = log[channelId].slice(-100);
    localStorage.setItem(key, JSON.stringify(log));
  } catch {}
};
DC.deletedIn = channelId => {
  if (!DC.vencordOn || !DC.vencordOn('messageLogger')) return [];
  try { return (JSON.parse(localStorage.getItem('dcclone.msglog.' + DC.session.userId) || '{}')[channelId]) || []; }
  catch { return []; }
};
DC.toggleReaction = (channelId, msgId, emoji) => {
  const m = (DC.db.messages[channelId]||[]).find(m => m.id === msgId);
  if (!m) return;
  const uid = DC.session.userId;
  const arr = m.reactions[emoji] = m.reactions[emoji] || [];
  const i = arr.indexOf(uid);
  if (i >= 0) { arr.splice(i,1); if (!arr.length) delete m.reactions[emoji]; }
  else arr.push(uid);
  DC.save();
  const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId];
  if (ch) { try { DC.notifyCloneBotsOfReaction?.(ch, m, emoji); } catch {} }
  /* reaction -> real Discord happens in bridge.js (bot-token REST), not here */
};
/* ---------- native polls (Discord-style: /poll, click to vote, auto-close) ---------- */
DC.createPollMessage = (ch, { question, options, durationMs, multiple }) => {
  const poll = {
    question, multiple: !!multiple,
    options: options.map(text => ({ text, votes: [] })),
    createdAt: Date.now(), expiresAt: Date.now() + durationMs,
  };
  DC.addMessage(ch.id, '', { poll });
  DC.renderMain();
};
DC.votePoll = (channelId, msgId, idx) => {
  const m = (DC.db.messages[channelId] || []).find(m => m.id === msgId);
  if (!m?.poll || Date.now() > m.poll.expiresAt) return;
  const uid = DC.session.userId;
  const poll = m.poll;
  const target = poll.options[idx];
  if (!target) return;
  const alreadyHere = target.votes.includes(uid);
  if (!poll.multiple) {
    // single-select: clear any previous vote(s) first, then toggle this one on
    // unless the click was on the option you'd already picked (toggle off)
    poll.options.forEach(o => { const i = o.votes.indexOf(uid); if (i >= 0) o.votes.splice(i, 1); });
    if (!alreadyHere) target.votes.push(uid);
  } else {
    if (alreadyHere) target.votes.splice(target.votes.indexOf(uid), 1);
    else target.votes.push(uid);
  }
  DC.save();
};
DC.togglePin = (channelId, msgId) => {
  const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId] || DC.db.threads[channelId];
  if (!ch) return;
  ch.pins = ch.pins || [];
  const i = ch.pins.indexOf(msgId);
  if (i >= 0) ch.pins.splice(i,1); else ch.pins.push(msgId);
  DC.save();
};
DC.markRead = channelId => {
  const uid = DC.session.userId; if (!uid) return;
  const rs = DC.db.readStates[uid] = DC.db.readStates[uid] || {};
  rs[channelId] = Date.now();
};
/* ---------- notification mutes (per-user, client-side settings — not
   part of DC.db since they're purely local display prefs, same as theme
   or fontScale) ---------- */
DC.isChannelMuted = channelId => {
  const s = DC.getSettings();
  const until = s.mutedChannels?.[channelId];
  if (until === true) return true; // muted indefinitely
  if (typeof until === 'number') { if (until > Date.now()) return true; delete s.mutedChannels[channelId]; DC.save(); }
  const ch = DC.db.channels[channelId];
  return ch?.guildId ? DC.isGuildMuted(ch.guildId) : false;
};
DC.isGuildMuted = guildId => {
  const s = DC.getSettings();
  const until = s.mutedGuilds?.[guildId];
  if (until === true) return true;
  if (typeof until === 'number') { if (until > Date.now()) return true; delete s.mutedGuilds[guildId]; DC.save(); }
  return false;
};
DC.setChannelMuted = (channelId, value) => { const s = DC.getSettings(); s.mutedChannels = s.mutedChannels || {}; if (value) s.mutedChannels[channelId] = value; else delete s.mutedChannels[channelId]; DC.save(); };
DC.setGuildMuted = (guildId, value) => { const s = DC.getSettings(); s.mutedGuilds = s.mutedGuilds || {}; if (value) s.mutedGuilds[guildId] = value; else delete s.mutedGuilds[guildId]; DC.save(); };

DC.unreadCount = channelId => {
  const uid = DC.session.userId;
  if (DC.isChannelMuted(channelId)) return 0;
  const last = (DC.db.readStates[uid] || {})[channelId] || 0;
  return (DC.db.messages[channelId] || []).filter(m => m.ts > last && m.authorId !== uid).length;
};
DC.isMentioned = (m) => {
  const uid = DC.session.userId;
  return m.content && (m.content.includes(`<@${uid}>`) || m.content.includes('@everyone') || m.content.includes('@here'));
};

/* ---------- reminders ---------- */
/* Stored per-user in settings (same local-prefs storage as mutes above),
   scheduled with plain setTimeout — this is a client-only demo with no
   backend to push a notification from, so a reminder only fires while a
   tab is open. Reminders due while every tab was closed still get
   delivered — DC.scheduleAllReminders (called once at boot) fires anything
   whose time has already passed instead of silently dropping it. */
const reminderTimers = {};
DC.scheduleReminder = r => {
  clearTimeout(reminderTimers[r.id]);
  const delay = Math.max(0, r.ts - Date.now());
  reminderTimers[r.id] = setTimeout(() => DC.fireReminder(r.id), Math.min(delay, 2 ** 31 - 1));
};
DC.addReminder = (text, ts) => {
  const s = DC.getSettings();
  s.reminders = s.reminders || [];
  const r = { id: DC.uid(), text, ts, createdAt: Date.now() };
  s.reminders.push(r);
  DC.save();
  DC.scheduleReminder(r);
  return r;
};
DC.cancelReminder = id => {
  const s = DC.getSettings();
  s.reminders = (s.reminders || []).filter(r => r.id !== id);
  clearTimeout(reminderTimers[id]);
  DC.save();
};
DC.fireReminder = id => {
  const s = DC.getSettings();
  const r = (s.reminders || []).find(x => x.id === id);
  if (!r) return;
  s.reminders = s.reminders.filter(x => x.id !== id);
  DC.save();
  // posted as Clyde, not the current user — DC.addMessage always attributes
  // to DC.me(), so build the message directly (same shape as chat.js's
  // botSay, which isn't reachable from here across module boundaries)
  const dm = DC.getDM('clyde');
  const m = { id: DC.uid(), channelId: dm.id, authorId: 'clyde', content: `⏰ **Reminder:** ${r.text}`, ts: Date.now(), reactions: {}, attachments: [] };
  (DC.db.messages[dm.id] = DC.db.messages[dm.id] || []).push(m);
  dm.lastMsgTs = m.ts;
  DC.save();
  if (DC.state?.dmId === dm.id) DC.renderMain?.();
  DC.toast(`⏰ Reminder: ${r.text}`, 'success');
};
DC.scheduleAllReminders = () => {
  for (const r of (DC.getSettings().reminders || [])) {
    if (r.ts <= Date.now()) DC.fireReminder(r.id);
    else DC.scheduleReminder(r);
  }
};

/* ---------- guilds & channels ---------- */
DC.createGuild = (name, iconEmoji) => {
  const me = DC.me();
  const gid = 'g_' + DC.uid();
  const everyone = { id:'r_everyone', name:'@everyone', color:'#99aab5', hoist:false, mentionable:false, position:0, perms: DEFAULT_PERMS.slice() };
  const catT = 'c_'+DC.uid(), catV = 'c_'+DC.uid(), gen = 'c_'+DC.uid(), voi = 'c_'+DC.uid();
  DC.db.guilds[gid] = {
    id: gid, name, icon: null, iconEmoji: iconEmoji || null, ownerId: me.id,
    roles: [everyone], emojis: [], members: { [me.id]: { roles: [], nick: null, joinedAt: Date.now() } },
    invites: [], bans: [], auditLog: [{ id:DC.uid(), actorId: me.id, action:'created the server', ts: Date.now() }],
    boosts: 0, description: '', systemChannelId: gen, createdAt: Date.now(), events: [],
  };
  DC.db.channels[catT] = { id:catT, guildId:gid, name:'Text Channels', type:'category', parentId:null, position:0, pins:[] };
  DC.db.channels[gen]  = { id:gen, guildId:gid, name:'general', type:'text', parentId:catT, position:0, topic:'', nsfw:false, slowmode:0, pins:[] };
  DC.db.channels[catV] = { id:catV, guildId:gid, name:'Voice Channels', type:'category', parentId:null, position:1, pins:[] };
  DC.db.channels[voi]  = { id:voi, guildId:gid, name:'General', type:'voice', parentId:catV, position:0, pins:[] };
  DC.db.messages[gen] = [];
  DC.addSystemMsg(gen, me.id, 'join');
  DC.save();
  return gid;
};
DC.guildChannels = gid => Object.values(DC.db.channels).filter(c => c.guildId === gid);
DC.createChannel = (gid, name, type, parentId) => {
  const id = 'c_' + DC.uid();
  const siblings = DC.guildChannels(gid).filter(c => c.parentId === (parentId||null));
  DC.db.channels[id] = { id, guildId: gid, name: name.toLowerCase().replace(/\s+/g,'-'), type, parentId: parentId || null, position: siblings.length, topic:'', nsfw:false, slowmode:0, pins:[] };
  if (type !== 'category' && type !== 'voice') DC.db.messages[id] = [];
  DC.audit(gid, `created ${type === 'category' ? 'category' : '#'+name}`);
  DC.save();
  return id;
};
DC.deleteChannel = id => {
  const ch = DC.db.channels[id]; if (!ch) return;
  DC.guildChannels(ch.guildId).filter(c => c.parentId === id).forEach(c => c.parentId = null);
  DC.audit(ch.guildId, `deleted #${ch.name}`);
  delete DC.db.channels[id];
  delete DC.db.messages[id];
  DC.dropMessageChannel(id);
  DC.save();
};
/* explicitly remove a channel's message node from the backend so deletes replicate */
DC.dropMessageChannel = cid => {
  if (DC.store.mode === 'firebase' && fdb) fdb.ref('v1/messages/' + cid).remove().catch(() => {});
};

/* ---------- threads ----------
   A thread is NOT a row in DC.db.channels — it's its own lightweight record
   in DC.db.threads, with its own DC.db.messages[threadId] list (same message
   store, same shape, just keyed by the thread's id like any other
   channel/DM). Kept deliberately separate from DC.db.channels instead of
   reusing its parentId field: channels' parentId already means "which
   CATEGORY is this under" everywhere in the sidebar/grouping code, and a
   thread's parent is a MESSAGE inside a channel, not a category — conflating
   the two would either break category grouping or require touching that
   logic throughout render.js. This way every existing per-channel-id
   functions (DC.unreadCount, DC.markRead, DC.addMessage, DC.channelAccess —
   which already returns "allowed" for any id it doesn't recognize in
   DC.db.channels) work on a thread id completely unchanged, no special
   cases needed. */
DC.createThread = (parentChannelId, parentMsgId, name) => {
  const parent = DC.db.channels[parentChannelId];
  if (!parent) return null;
  const id = 'thread_' + DC.uid();
  DC.db.threads[id] = {
    id, guildId: parent.guildId, parentChannelId, parentMsgId,
    name: (name || 'Thread').slice(0, 100), createdBy: DC.session.userId, createdAt: Date.now(), archived: false,
  };
  DC.db.messages[id] = [];
  DC.audit(parent.guildId, `started a thread "${DC.db.threads[id].name}" in #${parent.name}`);
  DC.save();
  return id;
};
DC.getThread = id => DC.db.threads[id];
/* every thread branched off a given message, newest first — used for the
   reply-count pill under a message and the channel's "Threads" panel. */
DC.threadsForMessage = msgId => Object.values(DC.db.threads).filter(t => t.parentMsgId === msgId).sort((a, b) => b.createdAt - a.createdAt);
DC.threadsForChannel = channelId => Object.values(DC.db.threads).filter(t => t.parentChannelId === channelId).sort((a, b) => b.createdAt - a.createdAt);
DC.archiveThread = (id, archived = true) => {
  const t = DC.db.threads[id]; if (!t) return;
  t.archived = archived;
  DC.save();
};
DC.deleteThread = id => {
  const t = DC.db.threads[id]; if (!t) return;
  delete DC.db.threads[id];
  delete DC.db.messages[id];
  DC.dropMessageChannel(id);
  DC.save();
};
DC.audit = (gid, action) => {
  const g = DC.db.guilds[gid]; if (!g) return;
  g.auditLog.unshift({ id: DC.uid(), actorId: DC.session.userId, action, ts: Date.now() });
  g.auditLog = g.auditLog.slice(0, 100);
};
DC.createInvite = gid => {
  const code = Math.random().toString(36).slice(2, 10);
  DC.db.guilds[gid].invites.push({ code, inviterId: DC.session.userId, uses: 0, createdAt: Date.now() });
  DC.save();
  return code;
};
DC.joinByInvite = code => {
  code = code.trim().replace(/^.*\//, '');
  for (const g of Object.values(DC.db.guilds)) {
    const inv = g.invites.find(i => i.code === code);
    if (inv) {
      if (g.bans.some(b => b.userId === DC.session.userId)) throw new Error('You are banned from this server.');
      if (!g.members[DC.session.userId]) {
        g.members[DC.session.userId] = { roles: [], nick: null, joinedAt: Date.now() };
        inv.uses++;
        if (g.systemChannelId) DC.addSystemMsg(g.systemChannelId, DC.session.userId, 'join');
        DC.save();
      }
      return g.id;
    }
  }
  throw new Error('Invalid invite code.');
};
DC.leaveGuild = gid => {
  delete DC.db.guilds[gid].members[DC.session.userId];
  DC.save();
};
DC.kickMember = (gid, uid) => {
  const g = DC.db.guilds[gid];
  delete g.members[uid];
  DC.audit(gid, `kicked ${DC.db.users[uid]?.displayName || uid}`);
  DC.save();
};
DC.banMember = (gid, uid, reason) => {
  const g = DC.db.guilds[gid];
  delete g.members[uid];
  g.bans.push({ userId: uid, reason: reason || '', ts: Date.now(), byId: DC.session.userId });
  DC.audit(gid, `banned ${DC.db.users[uid]?.displayName || uid}`);
  DC.save();
};

/* ---------- DMs & relationships ---------- */
DC.rel = (a, b) => (DC.db.relationships[a] || {})[b] || null;
DC.setRel = (a, b, val) => {
  const r = DC.db.relationships;
  r[a] = r[a] || {}; r[b] = r[b] || {};
  if (val === 'friend') { r[a][b] = 'friend'; r[b][a] = 'friend'; }
  else if (val === 'request') { r[a][b] = 'pending_out'; r[b][a] = 'pending_in'; }
  else if (val === 'block') { r[a][b] = 'blocked'; if (r[b][a] !== 'blocked') delete r[b][a]; }
  else { delete r[a][b]; if (r[b][a] !== 'blocked') delete r[b][a]; }
  DC.save();
};
DC.getDM = otherId => {
  const me = DC.session.userId;
  const canonicalId = canonicalDirectDmId([me, otherId]);
  let dm = canonicalId ? DC.db.dmChannels[canonicalId] : null;
  if (!dm) {
    const matches = Object.values(DC.db.dmChannels)
      .filter(d => d.type === 'dm' && d.recipients.includes(me) && d.recipients.includes(otherId))
      .sort((a, b) => ((b.lastMsgTs || b.createdAt || 0) - (a.lastMsgTs || a.createdAt || 0)) || String(a.id).localeCompare(String(b.id)));
    dm = matches[0] || null;
  }
  if (!dm) {
    dm = { id: canonicalId || ('dm_' + DC.uid()), type: 'dm', recipients: uniqueList([me, otherId]), pins: [], createdAt: Date.now() };
    DC.db.dmChannels[dm.id] = dm;
    DC.db.messages[dm.id] = [];
    DC.save();
  }
  return dm;
};
DC.createGroupDM = (memberIds, name) => {
  const me = DC.session.userId;
  const dm = { id: 'dm_' + DC.uid(), type: 'group', recipients: [me, ...memberIds], ownerId: me, name: name || null, pins: [], createdAt: Date.now() };
  DC.db.dmChannels[dm.id] = dm;
  DC.db.messages[dm.id] = [];
  DC.addSystemMsg(dm.id, me, 'group_create');
  DC.save();
  return dm;
};
DC.dmTitle = dm => {
  if (dm.name) return dm.name;
  const others = dm.recipients.filter(id => id !== DC.session.userId).map(id => DC.db.users[id]?.displayName || 'Unknown');
  return others.join(', ') || 'Unnamed';
};

/* ---------- typing & voice (ephemeral-ish) ---------- */
DC.setTyping = channelId => {
  if (DC.vencordOn && DC.vencordOn('silentTyping')) return; // Vencord: SilentTyping
  const t = DC.db.typing[channelId] = DC.db.typing[channelId] || {};
  t[DC.session.userId] = Date.now();
  DC.save();
};
DC.typersIn = channelId => {
  const t = DC.db.typing[channelId] || {};
  const now = Date.now();
  return Object.entries(t).filter(([uid, ts]) => uid !== DC.session.userId && now - ts < 6000).map(([uid]) => uid);
};
DC.joinVoice = channelId => {
  const uid = DC.session.userId;
  for (const cid of Object.keys(DC.db.voiceStates)) delete DC.db.voiceStates[cid][uid];
  const vs = DC.db.voiceStates[channelId] = DC.db.voiceStates[channelId] || {};
  vs[uid] = { muted: false, deafened: false, video: false, screen: false, ts: Date.now() };
  DC.save();
  // browser-close cleanup: RTDB removes our presence even if the tab is killed
  if (DC.store.mode === 'firebase' && fdb) {
    try {
      DC._voiceDisc && DC._voiceDisc.cancel().catch(() => {});
      DC._voiceDisc = fdb.ref('v1/voiceStates/' + channelId + '/' + uid);
      DC._voiceDisc.onDisconnect().remove();
    } catch {}
  }
};
DC.leaveVoice = () => {
  const uid = DC.session.userId;
  for (const cid of Object.keys(DC.db.voiceStates)) delete DC.db.voiceStates[cid][uid];
  if (DC._voiceDisc) { try { DC._voiceDisc.onDisconnect().cancel(); } catch {} DC._voiceDisc = null; }
  DC.save();
};
DC.myVoiceChannel = () => {
  const uid = DC.session.userId;
  for (const [cid, users] of Object.entries(DC.db.voiceStates)) if (users[uid]) return cid;
  return null;
};

/* ---------- self-heal: ensure system bots exist on already-seeded databases ---------- */
DC.ensureSystemUsers = () => {
  const now = Date.now();
  let changed = false;
  const ensure = (id, u) => { if (!DC.db.users[id]) { DC.db.users[id] = { id, ...u }; changed = true; } };
  ensure('clyde', { username:'clyde', displayName:'Clyde', bot:true, avatarColor:'#5865f2', status:'online', about:'Your friendly neighborhood robot. Mention me!', createdAt: now, email:null });
  ensure('mystic', { username:'mystic', displayName:'Mystic', bot:true, avatarColor:'#8547c6', status:'online', about:'Utility bot. Type !help to see my commands.', createdAt: now, email:null });
  // add Mystic to the flagship server if present
  const g = DC.db.guilds.g_lounge;
  if (g && !g.members.mystic) { g.members.mystic = { roles: ['r_mod'], nick: null, joinedAt: now }; changed = true; }
  if (changed) DC.save();
};

/* ---------- settings ---------- */
const SETTINGS_DEFAULTS = () => ({
  theme: 'dark', fontScale: 16, messageDisplay: 'cozy', reduceMotion: false,
  desktopNotifs: false, sounds: true, developerMode: false, streamerMode: false,
  showOffline: true, saturation: 100, guildFolders: [], railOrder: [],
});
/* Content Filters preference — 'blur' (default: click-to-reveal spoiler-style
   overlay), 'show' (always display NSFW content normally, no blur/click),
   or 'block' (fully hidden, no reveal path at all). Deliberately NOT part of
   SETTINGS_DEFAULTS (which self-heals every missing key to its default the
   instant getSettings() runs) — that would clobber the migration below
   before it ever got a chance to run. Falls back to the old boolean
   `blockNsfw` field for anyone who set that before this became a 3-way
   choice, so their existing preference carries over untouched. */
DC.nsfwMode = () => {
  const s = DC.getSettings();
  if (s.nsfwContent) return s.nsfwContent;
  return s.blockNsfw ? 'block' : 'blur';
};
DC.getSettings = () => {
  if (!DC.db) return SETTINGS_DEFAULTS();
  const uid = DC.session.userId;
  if (!DC.db.settings[uid]) {
    // fall back to a local mirror so settings survive even if the backend copy is late/missing
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem('dcclone.settings.' + uid)); } catch {}
    DC.db.settings[uid] = cached || SETTINGS_DEFAULTS();
  }
  // self-heal: an older/partial settings object (saved before a field like
  // fontScale existed, or dropped by a lossy sync) must still get every
  // default key filled in — otherwise e.g. `s.fontScale + 'px'` becomes the
  // literal string "undefinedpx" and silently breaks the UI. Never overwrites
  // a value that's already set, only adds what's missing.
  const s = DC.db.settings[uid], defaults = SETTINGS_DEFAULTS();
  for (const k of Object.keys(defaults)) if (s[k] === undefined) s[k] = defaults[k];
  // One-time voice migration: browser-native Echo Cancellation and Automatic
  // Gain Control both run their own opaque processing on the raw mic signal
  // before our chain ever sees it, and on top of our own EQ/gate/compressor
  // that stacks into pumping, jittery-sounding audio. Measured clearly
  // better without them — our own compressor/limiter already handles level
  // consistency, and echo without speaker bleed (i.e. on any headset) is a
  // non-issue. This flips existing voice settings off exactly once, so it
  // doesn't fight a later deliberate re-enable via Settings.
  if (s.voice && !s.voiceMicMigratedV2) {
    s.voice.ec = false;
    s.voice.agc = false;
    s.voiceMicMigratedV2 = true;
  }
  // V3: reverts EC specifically. "Echo without speaker bleed is a non-issue"
  // above assumed a headset — on plain speakers (very common, and exactly
  // what's active during a screenshare/call) the mic picks up its own
  // output and echoes it right back into the call unless echoCancellation
  // is on. That's a real correctness bug, not a sound-quality tradeoff, so
  // EC goes back to its default (on) here. AGC has no such failure mode and
  // stays off.
  if (s.voice && !s.voiceMicMigratedV3) {
    s.voice.ec = true;
    s.voiceMicMigratedV3 = true;
  }
  // Earlier builds started every microphone at 100%, which is noticeably
  // quiet once the voice-cleanup chain removes room noise.  Give existing
  // users the same limiter-safe 130% starting point as new installs, while
  // preserving any deliberate lower setting.
  if (s.voice && !s.voiceLoudnessMigratedV1) {
    s.voice.inputVolume = Math.max(Number(s.voice.inputVolume) || 100, 130);
    s.voiceLoudnessMigratedV1 = true;
  }
  return s;
};
/* mirror settings to localStorage on every change → instant, reliable, offline-proof */
DC.saveSettings = () => {
  const uid = DC.session.userId;
  try { localStorage.setItem('dcclone.settings.' + uid, JSON.stringify(DC.db.settings[uid])); } catch {}
  DC.save();
};
})();
