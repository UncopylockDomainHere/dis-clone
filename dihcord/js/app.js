/* ===== app.js — auth screens, boot, global shortcuts, realtime glue ===== */
(() => {
const { el } = DC;

/* ---------- auth chrome ---------- */
function authBg() {
  return el('div', { class: 'auth-bg' },
    el('div', { class: 'blob b1' }), el('div', { class: 'blob b2' }), el('div', { class: 'blob b3' }),
    el('div', { class: 'stars' }));
}
function fakeQR() {
  // decorative QR-looking SVG (deterministic pattern)
  let cells = '';
  let seedNum = 1337;
  const rnd = () => (seedNum = (seedNum * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) {
    const finder = (x < 7 && y < 7) || (x > 13 && y < 7) || (x < 7 && y > 13);
    const on = finder ? ((x % 6 === 0 || y % 6 === 0 || (x > 1 && x < 5 && y > 1 && y < 5)) && !((x > 13) && x - 14 > 6)) : rnd() > 0.52;
    if (on) cells += `<rect x="${x * 8}" y="${y * 8}" width="7" height="7" fill="#000"/>`;
  }
  return `<svg viewBox="0 0 168 168" xmlns="http://www.w3.org/2000/svg">${cells}<rect x="60" y="60" width="48" height="48" rx="8" fill="#5865f2"/><g transform="translate(70,74)" fill="#fff">${DC.I.discord.replace(/<\/?svg[^>]*>/g, '')}</g></svg>`;
}

const field = (lbl, type, id, { required = true, hint = null, autocomplete = 'off' } = {}) =>
  el('div', { class: 'form-group' },
    el('label', { for: id }, lbl, required ? el('span', { class: 'req', text: ' *' }) : null),
    el('input', { type, id, autocomplete, ...(required ? { required: '' } : {}) }),
    hint ? el('p', { class: 'field-hint', text: hint }) : null);

/* ---------- login ---------- */
function showAuth(mode = 'login') {
  const root = document.getElementById('auth');
  root.classList.remove('hidden');
  root.innerHTML = '';
  root.append(authBg());
  if (mode === 'register') return showRegister(root);

  const card = el('div', { class: 'auth-card' });
  const main = el('div', { class: 'auth-main' });
  const errBox = el('div', { class: 'auth-err hidden' });
  const form = el('form', {});
  main.append(
    el('h1', { text: 'Welcome back!' }),
    el('p', { class: 'auth-sub', text: "We're so excited to see you again!" }),
    errBox, form);
  form.append(field('Email or Phone Number', 'email', 'f-email', { autocomplete: 'email' }));
  const passGroup = field('Password', 'password', 'f-pass', { autocomplete: 'current-password' });
  const forgot = el('button', { type: 'button', class: 'link-btn', text: 'Forgot your password?' });
  forgot.onclick = async () => {
    const email = document.getElementById('f-email').value.trim();
    if (!email) return showErr('Enter your email first, then click that again.');
    try {
      const kind = await DC.resetPassword(email);
      if (kind === 'sent') DC.toast('Password reset email sent! Check your inbox.', 'success');
      else {
        const nw = await DC.prompt({ title: 'Reset Password', sub: 'Local mode has no email. Set a new password directly:', label: 'New password' });
        if (nw && nw.length >= 6) { DC.db.credentials[email.toLowerCase()].password = nw; DC.save(); DC.toast('Password updated', 'success'); }
        else if (nw !== null) DC.toast('Password must be at least 6 characters', 'error');
      }
    } catch (e) { showErr(e.message); }
  };
  passGroup.append(forgot);
  form.append(passGroup);
  const submit = el('button', { class: 'submit', type: 'submit', text: 'Log In' });
  form.append(submit);
  main.append(el('p', { class: 'auth-switch' }, 'Need an account? ',
    el('button', { type: 'button', class: 'link-btn', text: 'Register', onclick: () => showAuth('register') })));

  const showErr = msg => { errBox.textContent = msg; errBox.classList.remove('hidden'); };
  form.addEventListener('submit', async e => {
    e.preventDefault();
    errBox.classList.add('hidden');
    submit.disabled = true; submit.textContent = 'Logging in…';
    try {
      const uid = await DC.authenticate(document.getElementById('f-email').value, document.getElementById('f-pass').value);
      DC.session.login(uid);
      root.classList.add('hidden');
      boot();
    } catch (err) {
      showErr(err.message);
      submit.disabled = false; submit.textContent = 'Log In';
    }
  });

  card.append(main, el('div', { class: 'auth-side' },
    el('div', { class: 'qr', html: fakeQR() }),
    el('h3', { text: 'Log in with QR Code' }),
    el('p', { text: 'Scan this with a phone camera to admire a decorative QR code. It logs you into nothing.' })));
  root.append(card);
  setTimeout(() => document.getElementById('f-email')?.focus(), 50);
}

/* ---------- register ---------- */
function showRegister(root) {
  const card = el('div', { class: 'auth-card register' });
  const main = el('div', { class: 'auth-main' });
  const errBox = el('div', { class: 'auth-err hidden' });
  const form = el('form', {});
  main.append(el('h1', { text: 'Create an account' }), errBox, form);
  form.append(
    field('Email', 'email', 'f-email', { autocomplete: 'email' }),
    field('Display Name', 'text', 'f-display', { required: false, hint: 'This is how others see you. You can use special characters and emoji.' }),
    field('Username', 'text', 'f-user', { hint: 'Only use numbers, letters, underscores _ , or periods.' }),
    field('Password', 'password', 'f-pass', { autocomplete: 'new-password' }));
  // date of birth
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const mSel = el('select', { id: 'f-dob-m' }, el('option', { value: '', text: 'Month', disabled: '', selected: '' }), months.map((m, i) => el('option', { value: i + 1, text: m })));
  const dSel = el('select', { id: 'f-dob-d' }, el('option', { value: '', text: 'Day', disabled: '', selected: '' }), Array.from({ length: 31 }, (_, i) => el('option', { value: i + 1, text: i + 1 })));
  const year = new Date().getFullYear();
  const ySel = el('select', { id: 'f-dob-y' }, el('option', { value: '', text: 'Year', disabled: '', selected: '' }), Array.from({ length: 100 }, (_, i) => el('option', { value: year - i, text: year - i })));
  form.append(el('div', { class: 'form-group' },
    el('label', {}, 'Date of Birth', el('span', { class: 'req', text: ' *' })),
    el('div', { class: 'dob-row' }, mSel, dSel, ySel)));
  const updates = el('label', { class: 'check-row' }, el('input', { type: 'checkbox' }),
    el('span', { text: '(Optional) It’s okay to send me emails with updates, tips, and special offers. There is no email system. This checkbox is pure vibes.' }));
  form.append(updates);
  const submit = el('button', { class: 'submit', type: 'submit', text: 'Continue' });
  form.append(submit);
  form.append(el('p', { class: 'tos-note', text: 'By registering, you agree to this clone’s Terms of Service (be nice) and Privacy Policy (everything stays in your browser / your Firebase project).' }));
  main.append(el('p', { class: 'auth-switch' },
    el('button', { type: 'button', class: 'link-btn', text: 'Already have an account?', onclick: () => showAuth('login') })));

  const showErr = msg => { errBox.textContent = msg; errBox.classList.remove('hidden'); };
  form.addEventListener('submit', async e => {
    e.preventDefault();
    errBox.classList.add('hidden');
    try {
      const uname = document.getElementById('f-user').value.trim().toLowerCase();
      const pass = document.getElementById('f-pass').value;
      if (!/^[a-z0-9_.]{2,32}$/.test(uname)) throw new Error('Usernames must be 2–32 characters: numbers, letters, underscores _ , or periods.');
      if (pass.length < 6) throw new Error('Password must be at least 6 characters.');
      if (!mSel.value || !dSel.value || !ySel.value) throw new Error('Please enter your full date of birth.');
      const dob = new Date(+ySel.value, +mSel.value - 1, +dSel.value);
      const age = (Date.now() - dob.getTime()) / (365.25 * 86400000);
      if (age < 13) throw new Error('You need to be 13 or older to use this clone. See you in a few years!');
      submit.disabled = true; submit.textContent = 'Creating account…';
      const uid = await DC.register(
        document.getElementById('f-email').value, pass, uname,
        document.getElementById('f-display').value.trim(), dob.getTime());
      DC.session.login(uid);
      root.classList.add('hidden');
      boot();
    } catch (err) {
      showErr(err.message);
      submit.disabled = false; submit.textContent = 'Continue';
    }
  });
  card.append(main);
  root.append(card);
  setTimeout(() => document.getElementById('f-email')?.focus(), 50);
}

/* ---------- notifications & sounds ---------- */
let lastNotifCheck = Date.now();
function checkNotifications() {
  const s = DC.getSettings();
  const me = DC.me(); if (!me) return;
  const activeId = DC.state.view === 'dm' ? DC.state.dmId : DC.state.channelId;
  let blip = false;
  for (const [chId, msgs] of Object.entries(DC.db.messages)) {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.ts <= lastNotifCheck) break;
      if (m.authorId === me.id || m.system) continue;
      const ch = DC.db.channels[chId] || DC.db.dmChannels[chId];
      if (!ch) continue;
      const isDM = !ch.guildId && (ch.recipients || []).includes(me.id);
      const mentioned = DC.isMentioned(m);
      if (!isDM && !mentioned && ch.guildId && !DC.db.guilds[ch.guildId]?.members[me.id]) continue;
      if (isDM || mentioned) {
        blip = true;
        if (s.desktopNotifs && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          const author = DC.db.users[m.authorId];
          new Notification(author?.displayName || 'New message', { body: (m.enc ? 'Encrypted message' : m.content || '[attachment]').slice(0, 120), silent: true });
        }
      } else if (chId === activeId) blip = true;
    }
  }
  if (blip && s.sounds && me.status !== 'dnd') playBlip();
  lastNotifCheck = Date.now();
}
/* ---------- incoming call detection + ring ---------- */
const seenCallRooms = new Set();
DC.checkIncomingCalls = keys => {
  if (Array.isArray(keys) && !keys.includes('voiceStates')) return;
  const me = DC.me(); if (!me) return;
  for (const [room, users] of Object.entries(DC.db.voiceStates || {})) {
    if (!room.startsWith('call_')) continue;
    const dm = DC.db.dmChannels[room.slice(5)];
    const others = Object.keys(users || {}).filter(id => id !== me.id && DC.db.users[id]);
    if (!dm || !dm.recipients.includes(me.id) || users[me.id] || !others.length) { if (!others.length) seenCallRooms.delete(room); continue; }
    if (seenCallRooms.has(room)) continue;
    seenCallRooms.add(room);
    const caller = DC.db.users[others[0]];
    playRing();
    DC.toast(`Incoming call from ${caller?.displayName || 'someone'} — open the DM to join`, 'success');
  }
};
DC.playRingPreview = kind => playRing(kind, true);
function playRing(kindOverride, force) {
  let s = DC.getSettings();
  if (kindOverride) s = { ...s, ringtone: kindOverride, sounds: true };
  if (!force && (!s.sounds || s.ringtone === 'none' || DC.me()?.status === 'dnd')) return;
  try {
    audioCtx = audioCtx || new AudioContext();
    const seq = s.ringtone === 'chime' ? [[523, 0], [659, .15], [784, .3]] : [[440, 0], [554, .25], [440, .5], [554, .75]];
    for (let rep = 0; rep < 2; rep++) {
      for (const [freq, at] of seq) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        const t = audioCtx.currentTime + rep * 1.4 + at;
        o.type = 'sine'; o.frequency.value = freq;
        g.gain.setValueAtTime(.1, t);
        g.gain.exponentialRampToValueAtTime(.0001, t + .3);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t); o.stop(t + .35);
      }
    }
  } catch {}
}

let audioCtx = null;
function playBlip() {
  try {
    audioCtx = audioCtx || new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.08, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.18);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.2);
  } catch {}
}

/* ---------- boot ---------- */
function boot() {
  const me = DC.me();
  if (!me) { DC.session.logout(); showAuth(); return; }
  document.getElementById('app').classList.remove('hidden');
  DC.ensureSystemUsers();
  DC.ensureBotUsers?.();
  DC.rehydrateCustomBots?.();
  DC.applySettings();
  DC.vencord?.applyQuickCss();
  DC.runCustomPlugins?.();
  DC.api?._runReady();
  DC.e2e?.ensureKeys().catch(() => {});
  DC.heartbeat();
  DC.renderAll();
  DC.consumeMessageLinkHash?.();
  DC.scheduleAllReminders?.();
  // Pre-warm Cloudflare TURN credentials right away instead of waiting until
  // the user actually joins a call — shaves the network round-trip off the
  // "click join → hear audio" delay for the very first call of the session.
  DC.rtc?.prewarm?.();

  /* ---- focus-safe re-rendering ----
     Never rebuild UI out from under a focused input. Overlays (pickers, modals,
     settings) live outside the re-rendered regions and survive renderAll; for
     inputs inside #main we defer the rebuild until focus leaves. */
  let pendingRerender = false;
  const activeInput = () => {
    const a = document.activeElement;
    return a && a.matches?.('input, textarea, select, [contenteditable]') ? a : null;
  };
  const inOverlay = n => !!n?.closest?.('.layer, .modal-layer, .settings-screen, .popover, .user-popout');
  const flushPending = () => {
    if (!pendingRerender) return;
    pendingRerender = false;
    rerenderPreservingComposer();
  };
  document.addEventListener('focusout', () => setTimeout(() => { if (!activeInput()) flushPending(); }, 60));
  setInterval(flushPending, 5000); // safety net: never stay stale forever

  const rerenderPreservingComposer = () => {
    const a = activeInput();
    if (a && inOverlay(a)) { pendingRerender = true; return; } // overlay input focused → defer entirely
    if (a && a.id && a.id !== 'composer-input') {
      // non-composer input inside main (topbar search, etc.): restore by id after rebuild
      const id = a.id, val = a.value, s = a.selectionStart, e2 = a.selectionEnd;
      DC.renderAll();
      const n = document.getElementById(id);
      if (n) { n.value = val; n.focus(); try { n.setSelectionRange(s, e2); } catch {} }
      return;
    }
    const ta = document.getElementById('composer-input');
    const typingText = ta && document.activeElement === ta && ta.value;
    if (typingText || (ta && document.activeElement === ta)) {
      const val = ta.value, selS = ta.selectionStart, selE = ta.selectionEnd;
      DC.renderAll();
      const nta = document.getElementById('composer-input');
      if (nta) { nta.value = val; nta.focus(); nta.setSelectionRange(selS, selE); }
    } else {
      DC.renderAll();
    }
  };

  DC.onRemoteUpdate.push(keys => {
    checkNotifications();
    DC.checkIncomingCalls?.(keys);
    if (!Array.isArray(keys) || keys.includes('voiceStates')) DC.voice?.onVoiceStatesChanged?.();
    // mention autocomplete open → don't rebuild anything under the user
    if (document.querySelector('.autocomplete:not(.hidden)')) { pendingRerender = true; return; }
    // selective updates: never tear down the message pane (and any playing
    // video/gif/audio inside it) just because unrelated metadata changed
    // elsewhere. Message keys always go through the append-only fast path,
    // independent of whatever other ("heavy") keys changed in the same
    // batch — a profile edit or role change arriving in the same 60ms tick
    // used to force a full rebuild that killed anything playing. The two
    // are now handled independently.
    if (Array.isArray(keys) && keys.length) {
      const light = new Set(['typing', 'presence', 'voiceStates']);
      const msgKeys = keys.filter(k => k.startsWith('messages:'));
      const heavy = keys.filter(k => !light.has(k) && !k.startsWith('messages:'));

      // 1) messages: always try the append-only fast path first, regardless
      //    of any other keys present in this batch. Only the ACTIVE channel's
      //    messages can ever need a full rebuild — new messages in channels
      //    you're not looking at just update the sidebar/unread badges.
      const activeId = DC.state.view === 'dm' ? DC.state.dmId : DC.state.channelId;
      let msgNeedsFullRender = false;
      for (const k of msgKeys) {
        const cid = k.slice(9);
        if (cid !== activeId) continue; // not the open channel — sidebar badge is enough
        if (!DC.tryAppendMessages(cid)) msgNeedsFullRender = true;
      }
      if (msgKeys.length) rerenderSidebarOnly(); // unread badges / dm previews

      // 2) light presence-ish keys: cheap, targeted refresh only
      //    (voiceStates → onVoiceStatesChanged is already handled above)
      if (keys.some(k => light.has(k))) DC.renderMembers?.();

      // 3) heavy metadata (users/guilds/channels/settings/etc.): update the
      //    sidebar + member list, which reflect that data, but never rebuild
      //    the message pane on account of it alone.
      if (heavy.length) {
        try { DC.renderSidebarOnly?.(); DC.renderMembers?.(); } catch {}
      }

      // a full rebuild is only warranted if the active channel's own message
      // list needs it (edit/delete/reorder that the fast path can't patch).
      if (msgNeedsFullRender) rerenderPreservingComposer();
      return;
    }
    // no key info available (older callers) — fall back to a safe full refresh
    rerenderPreservingComposer();
  });
  function rerenderSidebarOnly() {
    try { DC.renderSidebarOnly(); } catch {}
  }

  setInterval(() => { DC.heartbeat(); }, 8000);
  setInterval(() => {
    const tr = document.querySelector('.typing-row');
    const activeId = DC.state.view === 'dm' ? DC.state.dmId : DC.state.channelId;
    if (activeId) {
      const typers = DC.typersIn(activeId);
      if ((typers.length && !tr) || (!typers.length && tr)) {
        DC.patchTypingRow ? DC.patchTypingRow() : (DC.refreshComposerOnly?.() ?? DC.renderMain());
      }
    }
  }, 2500);

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); DC.openQuickSwitcher(); return; }
    if (e.key === 'Escape' && !document.querySelector('.layer,.modal-layer,.settings-screen')) {
      const activeId = DC.state.view === 'dm' ? DC.state.dmId : DC.state.channelId;
      // mark read + refresh unread badges only — do NOT rebuild the message list
      // (that would reset the scroll position / jump to the bottom)
      if (activeId) { DC.markRead(activeId); DC.save(); DC.renderSidebarOnly?.(); }
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const st = DC.state;
      if (st.view !== 'channel' || !st.guildId) return;
      const chans = DC.guildChannels(st.guildId).filter(c => c.type === 'text' || c.type === 'announcement')
        .sort((a, b) => (a.parentId || '').localeCompare(b.parentId || '') || a.position - b.position);
      const i = chans.findIndex(c => c.id === st.channelId);
      const next = chans[(i + (e.key === 'ArrowDown' ? 1 : -1) + chans.length) % chans.length];
      if (next) DC.nav({ view: 'channel', guildId: st.guildId, channelId: next.id });
    }
  });

  document.getElementById('boot')?.remove();
}

/* register the caching service worker (https/localhost only; ignored on file://) */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------- entry ---------- */
// THE "won't load in Chrome" root cause: this bootstrap used to be attached
// with window.addEventListener('DOMContentLoaded', ...). But app.js is loaded
// as a dynamically-appended <script> (see index.html), which does NOT block
// the document's DOMContentLoaded event. On Chrome's fast HTML parser, this
// tiny page finishes parsing and fires DOMContentLoaded *before* app.js has
// even executed — so by the time this line runs, the event has already fired
// and a DOMContentLoaded listener would NEVER be called: the boot sequence
// never starts and the spinner stays up forever. (Firefox parses/schedules
// differently and usually still had the listener attached in time, which is
// why it "only worked in Firefox".) The fix: if the DOM is already parsed
// (readyState !== 'loading'), run bootstrap immediately instead of waiting on
// an event that already fired.
async function bootstrap() {
  // Wait for every app script (config.js, store.js, ...) to have actually
  // finished loading before touching DC/DC.store at all — see the long
  // comment next to window.__scriptsReady in index.html for why this used
  // to race and cause a permanent loading screen, mostly visible on Chrome.
  // Watchdog: if a stale service-worker cache, a blocked script (ad
  // blocker/extension/corporate proxy), or anything else means
  // __scriptsReady never resolves, don't wait forever — surface a reload
  // button after 12s instead of leaving the spinner up with no way out.
  let bootTimedOut = false;
  const watchdog = setTimeout(() => {
    bootTimedOut = true;
    const bootEl = document.getElementById('boot');
    if (!bootEl) return;
    bootEl.innerHTML = '<p>This is taking longer than expected to load.</p>';
    const btn = document.createElement('button');
    btn.textContent = 'Reload';
    btn.style.cssText = 'margin-top:8px;padding:8px 16px;border-radius:6px;border:0;background:#5865f2;color:#fff;cursor:pointer';
    btn.onclick = () => {
      // also unregister any stale service worker + clear caches before
      // reloading, in case a poisoned SW cache is what caused the hang
      const clear = 'serviceWorker' in navigator
        ? navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister())))
        : Promise.resolve();
      clear.then(() => window.caches ? caches.keys().then(ks => Promise.all(ks.map(k => caches.delete(k)))) : null)
        .catch(() => {}).finally(() => location.reload());
    };
    bootEl.append(btn);
  }, 12000);
  try { await window.__scriptsReady; } catch {}
  clearTimeout(watchdog);
  if (bootTimedOut) return; // reload button already shown; don't fight the user for control
  try {
    try { await DC.store.initCore(); } catch (e) { console.warn(e); DC.store.loadLocal(); }
    await entry();
  } catch (e) {
    // Never leave the boot spinner up forever: whatever unexpected error
    // happens during startup, surface it and offer a reload instead of a
    // silent, permanent loading screen.
    console.error('[boot] fatal startup error', e);
    const bootEl = document.getElementById('boot');
    if (bootEl) {
      bootEl.innerHTML = '<p>Something went wrong starting the app.</p>';
      const btn = document.createElement('button');
      btn.textContent = 'Reload';
      btn.style.cssText = 'margin-top:8px;padding:8px 16px;border-radius:6px;border:0;background:#5865f2;color:#fff;cursor:pointer';
      btn.onclick = () => location.reload();
      const pre = document.createElement('pre');
      pre.style.cssText = 'font-size:11px;opacity:.6;max-width:480px;white-space:pre-wrap;margin-top:12px';
      pre.textContent = (e && (e.stack || e.message)) || String(e);
      bootEl.append(btn, pre);
    }
  }
}
// Run now if the DOM is already parsed (the Chrome case above); otherwise wait
// for DOMContentLoaded. Either path runs bootstrap exactly once.
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', bootstrap, { once: true });
else bootstrap();

async function entry() {
  const bootEl = document.getElementById('boot');

  if (DC.store.mode === 'firebase') {
    // IMPORTANT: never silently fall back to local mode here. Local mode
    // means localStorage + a fresh `seed()` demo dataset — to a signed-in
    // Firebase user that looks exactly like "my whole account got replaced
    // with a different server," because it IS a completely different,
    // disconnected dataset. That actually happened: an earlier version of
    // this function called DC.store.forceLocal() whenever loadData() was
    // merely slow (a real account with real history can legitimately take
    // longer than a few seconds to fetch), silently and permanently
    // swapping people out of their real Firebase data with no warning.
    // If the firebase path genuinely fails, surface the existing "something
    // went wrong, Reload" screen instead (below) — that's recoverable
    // (just retries against the SAME real backend) and never invents data.
    const outcome = await firebaseEntry();   // 'booted' | 'login' — throws on genuine failure
    bootEl?.remove();
    if (outcome === 'booted') boot(); else showAuth('login');
    return;
  }

  // local mode (native — this app was never signed into Firebase)
  const uid = DC.session.userId;
  if (uid && DC.db.users[uid]) {
    document.getElementById('auth')?.classList.add('hidden');
    bootEl?.remove();
    boot();
  } else {
    bootEl?.remove();
    showAuth(Object.keys(DC.db.credentials || {}).length ? 'login' : 'register');
  }
}

/* Firebase auth + shared-data load. Returns 'booted' (session restored, caller
   should boot()) or 'login' (no session → show login). Throws if the data load
   fails/times out so entry() can fall back to local mode. authUser() and
   loadData() are each internally time-bounded (see store.js), so this settles
   within a few seconds even when Firebase is unreachable — that bound is the
   actual fix for the Chrome "stuck on the loading spinner forever" report.
   Deliberately touches no DOM itself; entry() owns boot()/showAuth(). */
async function firebaseEntry() {
  const fbUser = await DC.store.authUser();
  if (!fbUser) return 'login';
  await DC.store.loadData();
  DC.session.login(fbUser.uid);
  // self-heal: if the account has no profile record (e.g. registration was
  // interrupted), create one now instead of bouncing to the login screen.
  if (!DC.db.users[fbUser.uid]) {
    const base = (fbUser.email || 'user').split('@')[0].replace(/\W+/g, '') || 'user';
    let uname = base.toLowerCase();
    while (Object.values(DC.db.users).some(u => u.username === uname)) uname = base.toLowerCase() + Math.floor(Math.random() * 9000 + 1000);
    DC.createUserRecord ? DC.createUserRecord(fbUser.uid, fbUser.email, uname, fbUser.displayName || base, null)
                        : (DC.db.users[fbUser.uid] = { id: fbUser.uid, username: uname, displayName: base, email: fbUser.email, avatarColor: DC.avColor(fbUser.uid), status: 'online', createdAt: Date.now() });
    await DC.saveNow();
  }
  return 'booted';
}
})();
