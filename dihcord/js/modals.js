/* ===== modals.js — create guild, create channel, invite, channel settings, quick switcher ===== */
(() => {
const { el, esc } = DC;

/* ---------- create guild: 3-step wizard ---------- */
DC.openCreateGuildModal = () => {
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'modal wizard' });
  layer.append(box);
  const close = () => { layer.remove(); document.removeEventListener('keydown', escH); };
  const escH = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escH);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
  document.body.append(layer);

  const state = { template: null, icon: null, name: '' };
  const row = (ico, bg, label, onclick) =>
    el('button', { class: 'wizard-row', onclick },
      el('span', { class: 'wz-ico', style: `background:${bg}`, html: ico }),
      el('span', { text: label }), el('span', { class: 'chev', text: '›' }));

  function step1() {
    box.innerHTML = '';
    box.append(el('button', { class: 'esc-hint', text: 'ESC', onclick: close }));
    box.append(el('div', { class: 'modal-head' },
      el('h2', { text: 'Create Your Server' }),
      el('p', { text: 'Your server is where you and your friends hang out. Make yours and start talking.' })));
    const body = el('div', { class: 'modal-body' });
    const list = el('div', { class: 'wizard-list' });
    const pick = (label, defName) => () => { state.template = label; state.name = defName || `${DC.me().displayName}'s server`; step2(); };
    list.append(row(DC.I.sparkle, 'linear-gradient(135deg,#5865f2,#eb459f)', 'Create My Own', pick('own', '')));
    list.append(el('div', { class: 'wizard-cat', text: 'Start from a template' }));
    list.append(
      row(DC.I.controller, '#23a55a', 'Gaming', pick('gaming', 'Gaming Squad')),
      row(DC.I.cap, '#f0b232', 'School Club', pick('school', 'School Club')),
      row(DC.I.book, '#00a8fc', 'Study Group', pick('study', 'Study Group')),
      row(DC.I.people, '#eb459f', 'Friends', pick('friends', 'The Hangout')),
      row(DC.I.palette, '#8547c6', 'Artists & Creators', pick('artists', 'Creative Corner')),
      row(DC.I.globe, '#ed4245', 'Local Community', pick('community', 'Community Hub')));
    body.append(list);
    box.append(body);
    box.append(el('div', { class: 'wizard-foot' },
      el('h3', { text: 'Have an invite already?' }),
      el('button', { class: 'btn secondary', text: 'Join a Server', onclick: () => { close(); openJoinModal(); } })));
  }

  function step2() {
    box.innerHTML = '';
    box.append(el('button', { class: 'esc-hint', text: 'ESC', onclick: close }));
    box.append(el('div', { class: 'modal-head' },
      el('h2', { text: 'Tell Us More About Your Server' }),
      el('p', { text: 'In order to help you with your setup, is your new server for just a few friends or a larger community?' })));
    const body = el('div', { class: 'modal-body' });
    const list = el('div', { class: 'wizard-list' });
    list.append(
      row(DC.I.people, '#5865f2', 'For me and my friends', () => step3()),
      row(DC.I.globe, '#23a55a', 'For a club or community', () => step3()));
    body.append(list, el('p', { style: 'text-align:center;margin:16px 0 8px;font-size:14px;color:var(--text-muted)' },
      'Not sure? You can ', el('button', { class: 'link-btn', text: 'skip this question', onclick: () => step3() }), ' for now.'));
    box.append(body);
    box.append(el('div', { class: 'wizard-foot', style: 'text-align:left' },
      el('button', { class: 'wizard-back', text: 'Back', onclick: step1 })));
  }

  function step3() {
    box.innerHTML = '';
    box.append(el('button', { class: 'esc-hint', text: 'ESC', onclick: close }));
    box.append(el('div', { class: 'modal-head' },
      el('h2', { text: 'Customize Your Server' }),
      el('p', { text: 'Give your new server a personality with a name and an icon. You can always change it later.' })));
    const body = el('div', { class: 'modal-body' });
    const file = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
    const upload = el('div', { class: 'icon-upload' + (state.icon ? ' has-img' : ''), style: state.icon ? `background-image:url(${state.icon})` : '' },
      el('div', { style: 'text-align:center;display:grid;place-items:center;gap:2px' }, el('span', { html: DC.I.camera }), el('small', { text: 'UPLOAD' })),
      el('span', { class: 'plus-bubble', text: '+' }));
    upload.onclick = () => file.click();
    file.onchange = () => {
      const f = file.files[0]; if (!f) return;
      if (f.size > 1048576) return DC.toast('Icon too large (1 MB max)', 'error');
      const r = new FileReader();
      r.onload = () => { state.icon = r.result; upload.classList.add('has-img'); upload.style.backgroundImage = `url(${r.result})`; };
      r.readAsDataURL(f);
    };
    const nameIn = el('input', { type: 'text', value: state.name || `${DC.me().displayName}'s server`, maxlength: 100 });
    body.append(upload, file, el('label', { text: 'Server Name' }), nameIn,
      el('p', { class: 'field-note', text: 'By creating a server, you agree to be a decent human being in it.' }));
    box.append(body);
    const create = el('button', { class: 'btn primary', text: 'Create' });
    box.append(el('div', { class: 'modal-foot', style: 'justify-content:space-between' },
      el('button', { class: 'wizard-back', text: 'Back', onclick: step2 }), create));
    nameIn.focus(); nameIn.select();
    const doCreate = () => {
      const name = nameIn.value.trim();
      if (!name) return DC.toast('Your server needs a name', 'error');
      const gid = DC.createGuild(name, null);
      if (state.icon) DC.db.guilds[gid].icon = state.icon;
      if (state.template && state.template !== 'own') {
        const extra = { gaming: ['clips-and-highlights', 'lfg'], school: ['homework-help', 'events'], study: ['session-planning', 'resources'], friends: ['memes'], artists: ['showcase', 'feedback'], community: ['events', 'introductions'] }[state.template] || [];
        const cat = DC.guildChannels(gid).find(c => c.type === 'category');
        extra.forEach(n => DC.createChannel(gid, n, 'text', cat?.id));
      }
      DC.save(); close();
      const first = DC.guildChannels(gid).find(c => c.type === 'text');
      DC.nav({ view: 'channel', guildId: gid, channelId: first.id });
      DC.toast(`${name} created! 🎉`, 'success');
    };
    create.onclick = doCreate;
    nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') doCreate(); });
  }

  step1();
};
function openJoinModal() {
  const input = el('input', { type: 'text', placeholder: 'Enter an invite code (try: midnight)' });
  const join = el('button', { class: 'btn primary', text: 'Join Server' });
  const m = DC.modal({
    title: 'Join a Server', sub: 'Enter an invite below to join an existing server.',
    body: el('div', {}, el('label', { text: 'Invite Link or Code' }), input,
      el('p', { class: 'field-note', text: 'Invites look like: midnight, a1b2c3d4' })),
    footer: [el('button', { class: 'btn ghost', text: 'Back', onclick: () => { m.close(); DC.openCreateGuildModal(); } }), join],
  });
  input.focus();
  const doJoin = () => {
    try {
      const gid = DC.joinByInvite(input.value);
      m.close();
      const first = DC.guildChannels(gid).find(c => c.type === 'text');
      DC.nav({ view: 'channel', guildId: gid, channelId: first?.id });
      DC.toast('Welcome!', 'success');
    } catch (e) { DC.toast(e.message, 'error'); }
  };
  join.onclick = doJoin;
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doJoin(); });
}
DC.openJoinModal = openJoinModal;

/* ---------- invite people ---------- */
DC.openInviteModal = gid => {
  const g = DC.db.guilds[gid];
  let inv = g.invites[0];
  if (!inv) { DC.createInvite(gid); inv = g.invites[g.invites.length - 1]; }
  const input = el('input', { value: inv.code, readonly: '' });
  const copy = el('button', { text: 'Copy' });
  copy.onclick = () => { navigator.clipboard?.writeText(inv.code); copy.textContent = 'Copied!'; setTimeout(() => copy.textContent = 'Copy', 1500); };
  DC.modal({
    title: `Invite friends to ${g.name}`,
    sub: 'Share this invite code. Another account (e.g. in a second browser tab) can join with it via the + button → Join a Server.',
    body: el('div', {}, el('label', { text: 'Server Invite Code' }), el('div', { class: 'copy-box' }, input, copy),
      el('p', { class: 'field-note', text: 'This invite never expires. Because it lives in localStorage. Forever.' })),
  });
};

/* ---------- create channel ---------- */
DC.openCreateChannelModal = (gid, parentId = null) => {
  let type = 'text';
  const typeRow = t => {
    const card = el('div', { class: 'radio-card' + (t === 'text' ? ' selected' : ''), dataset: { t } },
      el('span', { html: t === 'text' ? DC.I.hash : t === 'voice' ? DC.I.volume : DC.I.megaphone, style: 'color:var(--text-muted)' }),
      el('div', {}, el('strong', { text: t === 'text' ? 'Text' : t === 'voice' ? 'Voice' : 'Announcement', style: 'color:var(--header-primary);display:block' }),
        el('small', { text: t === 'text' ? 'Send messages, images, GIFs, emoji, opinions.' : t === 'voice' ? 'Hang out together with voice, video, and screen share.' : 'Important updates for your community.', style: 'color:var(--text-muted)' })));
    card.onclick = () => { type = t; body.querySelectorAll('.radio-card').forEach(c => c.classList.remove('selected')); card.classList.add('selected'); };
    return card;
  };
  const nameIn = el('input', { type: 'text', placeholder: 'new-channel', maxlength: 90 });
  const body = el('div', {},
    el('label', { text: 'Channel Type' }), typeRow('text'), typeRow('voice'), typeRow('announcement'),
    el('label', { text: 'Channel Name' }), nameIn);
  const create = el('button', { class: 'btn primary', text: 'Create Channel' });
  const m = DC.modal({ title: 'Create Channel', sub: parentId ? 'in ' + (DC.db.channels[parentId]?.name || '') : '', body, footer: [el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => m.close() }), create] });
  nameIn.focus();
  const doCreate = () => {
    const name = nameIn.value.trim();
    if (!name) return DC.toast('Channel needs a name', 'error');
    const id = DC.createChannel(gid, name, type, parentId);
    m.close();
    if (type !== 'voice') DC.nav({ view: 'channel', guildId: gid, channelId: id });
    else DC.renderAll();
  };
  create.onclick = doCreate;
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') doCreate(); });
};

/* ---------- channel settings ---------- */
DC.openChannelSettings = cid => {
  const c = DC.db.channels[cid];
  if (!c) return;
  const nameIn = el('input', { type: 'text', value: c.name });
  const topicIn = el('textarea', { maxlength: 1024, placeholder: 'Let everyone know how to use this channel!' });
  topicIn.value = c.topic || '';
  const slowSel = el('select', {});
  for (const [v, t] of [[0, 'Off'], [5, '5s'], [10, '10s'], [30, '30s'], [60, '1m'], [300, '5m']]) {
    const o = el('option', { value: v, text: t }); if (c.slowmode === v) o.selected = true; slowSel.append(o);
  }
  // age-restricted (NSFW) channel toggle — respected by viewers who've
  // turned on "Block NSFW Content" in their own User Settings (see
  // Content Filters); otherwise it's just an informational badge.
  const nsfwToggle = el('input', { type: 'checkbox', id: 'chan-nsfw-toggle' });
  nsfwToggle.checked = !!c.nsfw;
  const nsfwRow = el('label', { for: 'chan-nsfw-toggle', style: 'display:flex;align-items:center;gap:8px;margin-top:8px;cursor:pointer;color:var(--header-primary)' },
    nsfwToggle, el('span', { text: 'Age-Restricted Channel (NSFW)' }));
  const save = el('button', { class: 'btn primary', text: 'Save Changes' });

  // ---- per-role channel permissions ----
  c.overrides = c.overrides || {};
  const g = DC.db.guilds[c.guildId];
  const permWrap = el('div', { class: 'chan-perms' });
  permWrap.append(el('p', { class: 'field-note', style: 'margin:4px 0 10px', text: 'Control which roles can see and type here. "Deny" hides/blocks the channel for that role; "Allow" grants it even if @everyone is denied; "—" inherits.' }));
  const cycle = (roleId, kind) => {
    const cur = (c.overrides[roleId] || {})[kind];
    const next = cur === 'allow' ? 'deny' : cur === 'deny' ? undefined : 'allow';
    c.overrides[roleId] = c.overrides[roleId] || {};
    if (next) c.overrides[roleId][kind] = next; else delete c.overrides[roleId][kind];
    if (!Object.keys(c.overrides[roleId]).length) delete c.overrides[roleId];
  };
  const rolesSorted = [...g.roles].sort((a, b) => b.position - a.position);
  for (const r of rolesSorted) {
    const row = el('div', { class: 'chan-perm-row' },
      el('span', { class: 'cp-role' }, el('i', { style: `background:${r.color}` }), r.name));
    for (const kind of ['view', 'send']) {
      if (kind === 'send' && c.type === 'voice') continue;
      const btn = el('button', { class: 'cp-toggle' });
      const paint = () => {
        const v = (c.overrides[r.id] || {})[kind];
        btn.className = 'cp-toggle ' + (v || 'neutral');
        btn.textContent = (kind === 'view' ? '👁 ' : '✎ ') + (v === 'allow' ? 'Allow' : v === 'deny' ? 'Deny' : '—');
      };
      btn.onclick = () => { cycle(r.id, kind); paint(); };
      paint();
      row.append(btn);
    }
    permWrap.append(row);
  }

  // ---- Discord webhook relay: pure client-side, no bot/backend needed ----
  // A Discord webhook can only be POSTED to — Discord has no mechanism to
  // push a notification to an arbitrary URL when someone posts in a real
  // channel, so this is necessarily one-way (clone -> Discord only). Getting
  // messages back FROM Discord requires something with a live connection to
  // Discord (a bot with a gateway connection, or a server-side poller) —
  // there's no webhook-only way to do that half.
  // The actual webhook URLs are registered once at the server level (Server
  // Settings → Discord Integration) — here you just PICK which one this
  // channel links to, instead of re-pasting the raw URL into every channel.
  const linkSel = el('select', {});
  linkSel.append(el('option', { value: '', text: '— Not linked —' }));
  for (const w of g.discordWebhooks || []) {
    const o = el('option', { value: w.id, text: w.name + (w.discordChannelId ? ` (${w.discordChannelId})` : '') });
    if (c.discordWebhookLinkId === w.id) o.selected = true;
    linkSel.append(o);
  }
  const linkNote = el('p', { class: 'field-note', style: 'margin:4px 0 0', text:
    (g.discordWebhooks || []).length
      ? 'Every message sent here posts straight to the linked Discord channel, under the sender\'s name/avatar — no bot or server needed. One-way only: it can\'t bring messages back from Discord into here (run bridge.js separately for that, but not on this same channel).'
      : 'No Discord webhooks registered for this server yet — add one in Server Settings → Discord Integration first.' });

  const body = el('div', {},
    el('label', { text: 'Channel Name' }), nameIn,
    c.type !== 'voice' ? el('label', { text: 'Channel Topic' }) : null, c.type !== 'voice' ? topicIn : null,
    c.type === 'text' ? el('label', { text: 'Slowmode' }) : null, c.type === 'text' ? slowSel : null,
    c.type !== 'voice' ? nsfwRow : null,
    c.type === 'text' ? el('label', { text: 'Link to Discord Channel', style: 'margin-top:16px' }) : null,
    c.type === 'text' ? linkSel : null, c.type === 'text' ? linkNote : null,
    el('label', { text: 'Role Permissions', style: 'margin-top:16px' }), permWrap);
  const m = DC.modal({ title: (c.type === 'voice' ? '' : '# ') + c.name, sub: 'Channel Settings', wide: true, body, footer: [el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => m.close() }), save] });
  save.onclick = () => {
    c.name = nameIn.value.trim().toLowerCase().replace(/\s+/g, '-') || c.name;
    c.topic = topicIn.value;
    c.slowmode = +slowSel.value;
    c.nsfw = nsfwToggle.checked;
    c.discordWebhookLinkId = linkSel.value || null;
    DC.audit(c.guildId, `updated #${c.name}`); DC.saveNow();
    m.close(); DC.renderAll();
  };
};

/* ---------- quick switcher (Ctrl+K) ---------- */
DC.openQuickSwitcher = () => {
  const me = DC.me();
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'qs-modal' });
  const input = el('input', { placeholder: 'Where would you like to go?' });
  const results = el('div', { class: 'qs-results' });
  box.append(input, results, el('div', { class: 'qs-hint', html: '<b>PROTIP:</b> Start searches with @ # or * to narrow results. Ctrl+K opens this anywhere.' }));
  layer.append(box);
  document.body.append(layer);
  input.focus();

  let items = [], sel = 0;
  function collect(q) {
    const out = [];
    let mode = null;
    if (q.startsWith('@')) { mode = 'user'; q = q.slice(1); }
    else if (q.startsWith('#')) { mode = 'channel'; q = q.slice(1); }
    else if (q.startsWith('*')) { mode = 'guild'; q = q.slice(1); }
    q = q.toLowerCase();
    if (mode !== 'user' && mode !== 'guild') {
      for (const c of Object.values(DC.db.channels)) {
        if (c.type === 'category') continue;
        const g = DC.db.guilds[c.guildId];
        if (!g || !g.members[me.id]) continue;
        if (!q || c.name.toLowerCase().includes(q)) out.push({
          icon: c.type === 'voice' ? DC.I.volume : DC.I.hash, label: c.name, sub: g.name,
          go: () => c.type === 'voice' ? DC.voice.join(c.id) : DC.nav({ view: 'channel', guildId: c.guildId, channelId: c.id }),
        });
      }
    }
    if (mode !== 'channel' && mode !== 'guild') {
      for (const u of Object.values(DC.db.users)) {
        if (u.id === me.id || u.bot) continue;
        if (!q || u.username.includes(q) || u.displayName.toLowerCase().includes(q)) out.push({
          user: u, label: u.displayName, sub: u.username,
          go: () => { const dm = DC.getDM(u.id); DC.nav({ view: 'dm', dmId: dm.id }); },
        });
      }
    }
    if (mode !== 'channel' && mode !== 'user') {
      for (const g of Object.values(DC.db.guilds)) {
        if (!g.members[me.id]) continue;
        if (!q || g.name.toLowerCase().includes(q)) out.push({
          icon: null, emoji: g.iconEmoji || g.name[0], label: g.name, sub: 'Server',
          go: () => { const first = DC.guildChannels(g.id).find(c => c.type === 'text'); DC.nav({ view: 'channel', guildId: g.id, channelId: first?.id }); },
        });
      }
    }
    return out.slice(0, 12);
  }
  function render() {
    results.innerHTML = '';
    items.forEach((it, i) => {
      const row = el('div', { class: 'ac-row' + (i === sel ? ' selected' : '') },
        it.user ? DC.avatarEl(it.user, 24) : it.emoji ? el('span', { text: it.emoji, style: 'font-size:18px;width:24px;text-align:center' }) : el('span', { html: it.icon, style: 'color:var(--text-muted)' }),
        el('span', { text: it.label }), el('span', { class: 'ac-sub', text: it.sub }));
      row.onclick = () => { close(); it.go(); };
      results.append(row);
    });
  }
  const update = () => { items = collect(input.value.trim()); sel = 0; render(); };
  update();
  input.addEventListener('input', update);
  const close = () => { layer.remove(); document.removeEventListener('keydown', keyH, true); };
  const keyH = e => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); render(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); render(); }
    if (e.key === 'Enter' && items[sel]) { close(); items[sel].go(); }
  };
  document.addEventListener('keydown', keyH, true);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
};

/* ---------- native poll creation (triggered by a bare "/poll") ---------- */
DC.openPollModal = ch => {
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'modal', style: 'width:480px;max-width:92vw' });
  layer.append(box);
  const close = () => { layer.remove(); document.removeEventListener('keydown', escH); };
  const escH = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escH);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
  document.body.append(layer);

  box.append(el('div', { class: 'modal-head' }, el('h2', { text: 'Create Poll' })));
  const body = el('div', { class: 'modal-body' });

  const qIn = el('input', { type: 'text', maxlength: 200, placeholder: 'Ask a question…' });
  body.append(el('label', { text: 'Question' }), qIn);

  const optsWrap = el('div', {});
  const optInputs = [];
  const addOption = (val = '') => {
    if (optInputs.length >= 10) return;
    const row = el('div', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:8px' });
    const input = el('input', { type: 'text', maxlength: 80, placeholder: `Option ${optInputs.length + 1}`, value: val, style: 'flex:1;min-width:0' });
    const rm = el('button', { class: 'btn secondary', html: DC.I.x, style: optInputs.length < 2 ? 'visibility:hidden' : '' });
    rm.onclick = () => { const i = optInputs.indexOf(input); if (i >= 0) optInputs.splice(i, 1); row.remove(); refreshPlaceholders(); };
    row.append(input, rm);
    optsWrap.append(row);
    optInputs.push(input);
  };
  const refreshPlaceholders = () => optInputs.forEach((inp, i) => { inp.placeholder = `Option ${i + 1}`; });
  addOption(); addOption();
  body.append(el('label', { text: 'Options' }), optsWrap);
  const addOptBtn = el('button', { class: 'btn secondary', text: '+ Add Option' });
  addOptBtn.onclick = () => addOption();
  body.append(addOptBtn);

  const durSel = el('select', { style: 'width:100%;height:40px;margin-top:4px' });
  [[3600000, '1 hour'], [8 * 3600000, '8 hours'], [86400000, '24 hours'], [3 * 86400000, '3 days'], [7 * 86400000, '1 week']]
    .forEach(([v, t]) => { const o = el('option', { value: v, text: t }); if (v === 86400000) o.selected = true; durSel.append(o); });
  body.append(el('label', { text: 'Poll Duration' }), durSel);

  const multiCk = el('div', { class: 'switch' });
  multiCk.onclick = () => multiCk.classList.toggle('on');
  body.append(el('div', { style: 'display:flex;align-items:center;justify-content:space-between;margin-top:16px' },
    el('span', { text: 'Allow multiple answers' }), multiCk));

  box.append(body, el('div', { class: 'modal-foot' },
    el('button', { class: 'btn secondary', text: 'Cancel', onclick: close }),
    el('button', { class: 'btn primary', text: 'Create Poll', onclick: () => {
      const question = qIn.value.trim();
      const options = optInputs.map(i => i.value.trim()).filter(Boolean);
      if (!question) { DC.toast('Give the poll a question', 'error'); return; }
      if (options.length < 2) { DC.toast('Add at least 2 options', 'error'); return; }
      DC.createPollMessage(ch, { question, options, durationMs: +durSel.value, multiple: multiCk.classList.contains('on') });
      close();
    } })));
  setTimeout(() => qIn.focus(), 0);
};

/* ---------- scheduled events ---------- */
DC.openEventsPanel = gid => {
  const g = DC.db.guilds[gid];
  if (!g) return;
  g.events = g.events || []; // older seeded/pre-existing servers predate this field
  const me = DC.me();
  const canManage = DC.hasPerm(gid, me.id, 'MANAGE_EVENTS');
  const list = el('div', {});
  const footer = canManage ? el('button', { class: 'btn primary', text: '+ New Event', onclick: () => { modal.close(); openCreateEventModal(gid); } }) : null;
  const modal = DC.modal({ title: 'Scheduled Events', sub: g.name, body: list, footer });

  function renderList() {
    list.innerHTML = '';
    const evs = g.events.slice().sort((a, b) => a.startTs - b.startTs);
    if (!evs.length) { list.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.calendar }), el('p', { text: 'No scheduled events yet.' }))); return; }
    for (const ev of evs) {
      const going = (ev.interested || []).includes(me.id);
      const ch = ev.channelId ? DC.db.channels[ev.channelId] : null;
      const card = el('div', { class: 'event-card', style: 'border:1px solid var(--bg-accent);border-radius:8px;padding:12px;margin-bottom:10px' },
        el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px' },
          el('div', { style: 'min-width:0' },
            el('strong', { text: ev.name, style: 'color:var(--header-primary)' }),
            el('div', { class: 'field-note', text: DC.fmtFull(ev.startTs) + (ch ? ' · ' + (ch.type === 'voice' ? '🔊 ' : '# ') + ch.name : '') })),
          canManage ? el('button', { class: 'btn ghost', text: 'Cancel', style: 'padding:4px 8px;font-size:12px;flex:none', onclick: () => { g.events = g.events.filter(x => x.id !== ev.id); DC.audit(gid, `cancelled event "${ev.name}"`); DC.save(); renderList(); DC.renderSidebarOnly(); } }) : null),
        ev.description ? el('p', { text: ev.description, style: 'margin:8px 0;color:var(--text-normal);font-size:14px' }) : null,
        el('div', { style: 'display:flex;align-items:center;justify-content:space-between;margin-top:6px' },
          el('small', { class: 'field-note', text: `${(ev.interested || []).length} interested` }),
          el('button', { class: 'btn ' + (going ? 'secondary' : 'primary'), style: 'padding:4px 10px;font-size:12px', text: going ? 'Interested ✓' : 'Interested', onclick: () => {
            ev.interested = ev.interested || [];
            const i = ev.interested.indexOf(me.id);
            if (i >= 0) ev.interested.splice(i, 1); else ev.interested.push(me.id);
            DC.save(); renderList();
          } })));
      list.append(card);
    }
  }
  renderList();
};

function openCreateEventModal(gid) {
  const g = DC.db.guilds[gid];
  const nameIn = el('input', { type: 'text', placeholder: 'Event name', maxlength: 100 });
  const descIn = el('textarea', { placeholder: "What's this event about?", maxlength: 500 });
  const dateIn = el('input', { type: 'datetime-local' });
  const chSel = el('select', {});
  chSel.append(el('option', { value: '', text: '— No specific channel —' }));
  for (const c of DC.guildChannels(gid).filter(c => c.type !== 'category')) chSel.append(el('option', { value: c.id, text: (c.type === 'voice' ? '🔊 ' : '# ') + c.name }));

  const body = el('div', {},
    el('label', { text: 'Event Name' }), nameIn,
    el('label', { text: 'Description', style: 'margin-top:12px' }), descIn,
    el('label', { text: 'Date & Time', style: 'margin-top:12px' }), dateIn,
    el('label', { text: 'Channel', style: 'margin-top:12px' }), chSel);
  const create = el('button', { class: 'btn primary', text: 'Create Event' });
  const modal = DC.modal({ title: 'Create Event', body, footer: [el('button', { class: 'btn secondary', text: 'Cancel', onclick: () => modal.close() }), create] });
  create.onclick = () => {
    const name = nameIn.value.trim();
    const ts = dateIn.value ? new Date(dateIn.value).getTime() : NaN;
    if (!name) { DC.toast('Give the event a name', 'error'); return; }
    if (!ts || isNaN(ts)) { DC.toast('Pick a date and time', 'error'); return; }
    g.events = g.events || [];
    g.events.push({ id: DC.uid(), name, description: descIn.value.trim(), startTs: ts, channelId: chSel.value || null, createdBy: DC.me().id, interested: [] });
    DC.audit(gid, `created event "${name}"`);
    DC.save(); DC.renderSidebarOnly();
    modal.close();
    DC.toast('Event created', 'success');
  };
  setTimeout(() => nameIn.focus(), 0);
}

/* ---------- reminders panel ---------- */
DC.openRemindersPanel = () => {
  const s = DC.getSettings();
  s.reminders = s.reminders || [];
  const list = el('div', {});
  const modal = DC.modal({ title: 'My Reminders', body: list });
  const renderList = () => {
    list.innerHTML = '';
    const rs = s.reminders.slice().sort((a, b) => a.ts - b.ts);
    if (!rs.length) { list.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.clock }), el('p', { text: "No reminders set. Right-click a message and pick Remind Me About This, or use /remind 10m text." }))); return; }
    for (const r of rs) {
      list.append(el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:10px;border:1px solid var(--bg-accent);border-radius:8px;padding:10px 12px;margin-bottom:8px' },
        el('div', { style: 'min-width:0' }, el('div', { text: r.text, style: 'color:var(--header-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }),
          el('small', { class: 'field-note', text: DC.fmtFull(r.ts) })),
        el('button', { class: 'btn ghost', text: 'Cancel', style: 'padding:4px 8px;font-size:12px;flex:none', onclick: () => { DC.cancelReminder(r.id); renderList(); } })));
    }
  };
  renderList();
};
})();
