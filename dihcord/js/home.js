/* ===== home.js — friends view, nitro, shop, discovery ===== */
(() => {
const { el, esc } = DC;

/* ---------- friends ---------- */
DC.renderFriends = main => {
  const me = DC.me();
  const st = DC.state;
  const rels = DC.db.relationships[me.id] || {};

  const tabs = ['Online', 'All', 'Pending', 'Blocked', 'Add Friend'];
  const tabKey = t => t.toLowerCase().replace(' ', '_');
  const bar = el('div', { class: 'topbar friends-toolbar' }, DC.mobileNavBtn(),
    el('div', { class: 'f-title' }, el('span', { html: DC.I.people }), el('span', { text: 'Friends' }), el('i', { style: 'width:1px;height:24px;background:var(--bg-accent);margin:0 8px' })));
  let pendingCount = 0;
  for (const v of Object.values(rels)) if (v === 'pending_in') pendingCount++;
  for (const t of tabs) {
    const k = tabKey(t);
    const b = el('button', { class: 'tab' + (st.friendTab === k ? ' active' : '') + (t === 'Add Friend' ? ' add-friend' : ''), text: t });
    if (t === 'Pending' && pendingCount) b.append(el('span', { class: 'badge', text: pendingCount, style: 'margin-left:6px' }));
    b.onclick = () => { st.friendTab = k; DC.renderMain(); };
    bar.append(b);
  }
  main.append(bar);

  const body = el('div', { class: 'friends-body scroller' });

  if (st.friendTab === 'add_friend') {
    const panel = el('div', { class: 'add-friend-panel' },
      el('h2', { text: 'Add Friend' }),
      el('p', { text: 'You can add friends with their username. It\'s case insensitive. (Try: wumpus, nelly, graggle, locke, phibi)' }));
    const input = el('input', { placeholder: 'You can add friends with their username.' });
    const btn = el('button', { text: 'Send Friend Request', disabled: '' });
    input.addEventListener('input', () => input.value.trim() ? btn.removeAttribute('disabled') : btn.setAttribute('disabled', ''));
    const send = () => {
      const uname = input.value.trim().toLowerCase().replace(/^@/, '');
      const target = Object.values(DC.db.users).find(u => u.username === uname);
      // respect the target's "allow friend requests from everyone" setting
      const targetSettings = target && DC.db.settings[target.id];
      const sharesServer = target && Object.values(DC.db.guilds).some(g => g.members[me.id] && g.members[target.id]);
      const err = !target ? 'Hm, didn\'t work. Double check that the username is correct.'
        : target.id === me.id ? 'You can\'t add yourself as a friend! (We all wish we could.)'
        : target.bot ? 'You can\'t friend a bot. It would never text back anyway.'
        : DC.rel(me.id, target.id) === 'friend' ? 'You\'re already friends with that user!'
        : DC.rel(me.id, target.id) === 'pending_out' ? 'You already sent them a request.'
        : DC.rel(me.id, target.id) === 'blocked' ? 'Unblock them first.'
        : (targetSettings && targetSettings._friendAnyone === false && !sharesServer)
          ? `${target.displayName} isn't accepting friend requests from everyone. You need to share a server with them.` : null;
      if (err) { DC.toast(err, 'error'); return; }
      // seed users auto-accept after a moment
      DC.setRel(me.id, target.id, 'request');
      DC.toast(`Success! Your friend request to ${target.displayName} was sent.`, 'success');
      if (!target.email) setTimeout(() => { DC.setRel(me.id, target.id, 'friend'); DC.toast(`${target.displayName} accepted your friend request!`, 'success'); DC.renderAll(); }, 2500);
      input.value = ''; btn.setAttribute('disabled', '');
      DC.renderAll();
    };
    btn.onclick = send;
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && input.value.trim()) send(); });
    panel.append(el('div', { class: 'add-friend-input' }, input, btn));
    main.append(panel);
    body.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.ghost }), el('p', { text: 'Wumpus is waiting on friends. You don\'t have to though!' })));
    main.append(body);
    return;
  }

  let ids = Object.keys(rels);
  let title = '';
  if (st.friendTab === 'online') { ids = ids.filter(id => rels[id] === 'friend' && DC.effectiveStatus(DC.db.users[id]) !== 'offline'); title = 'Online'; }
  else if (st.friendTab === 'all') { ids = ids.filter(id => rels[id] === 'friend'); title = 'All Friends'; }
  else if (st.friendTab === 'pending') { ids = ids.filter(id => rels[id] === 'pending_in' || rels[id] === 'pending_out'); title = 'Pending'; }
  else if (st.friendTab === 'blocked') { ids = ids.filter(id => rels[id] === 'blocked'); title = 'Blocked'; }
  ids = ids.filter(id => DC.db.users[id]);

  body.append(el('h3', { text: `${title} — ${ids.length}` }));
  if (!ids.length) {
    const msgs = { online: 'No one\'s around to play with Wumpus.', all: 'Wumpus is waiting on friends.', pending: 'There are no pending friend requests. Here\'s Wumpus for now.', blocked: 'You can\'t unblock the Wumpus.' };
    body.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.ghost }), el('p', { text: msgs[st.friendTab] || '' })));
  }
  for (const id of ids.sort((a,b) => (DC.db.users[a].displayName).localeCompare(DC.db.users[b].displayName))) {
    const u = DC.db.users[id];
    const rel = rels[id];
    const status = DC.effectiveStatus(u);
    const sub = rel === 'pending_in' ? 'Incoming Friend Request' : rel === 'pending_out' ? 'Outgoing Friend Request' :
      rel === 'blocked' ? 'Blocked' : u.customStatus || status[0].toUpperCase() + status.slice(1);
    const row = el('div', { class: 'friend-row' },
      DC.avatarEl(u, 32, { status: rel === 'friend' }),
      el('div', { class: 'f-meta' }, el('strong', { text: u.displayName }, el('span', { style: 'color:var(--text-muted);font-weight:400', text: '  ' + u.username })), el('small', { text: sub })));
    const actions = el('div', { class: 'f-actions' });
    const mk = (html, tip, cls, fn) => { const b = el('button', { class: cls || '', html, onclick: e => { e.stopPropagation(); fn(); } }); DC.tooltip(b, tip, 'top'); actions.append(b); };
    if (rel === 'friend') {
      mk(DC.I.chat, 'Message', '', () => { const dm = DC.getDM(id); DC.nav({ view: 'dm', dmId: dm.id }); });
      mk(DC.I.kebab, 'More', '', () => {});
      row.onclick = () => { const dm = DC.getDM(id); DC.nav({ view: 'dm', dmId: dm.id }); };
    } else if (rel === 'pending_in') {
      mk(DC.I.check, 'Accept', 'accept', () => { DC.setRel(me.id, id, 'friend'); DC.toast('Friend request accepted!', 'success'); DC.renderAll(); });
      mk(DC.I.x, 'Ignore', 'decline', () => { DC.setRel(me.id, id, null); DC.renderAll(); });
    } else if (rel === 'pending_out') {
      mk(DC.I.x, 'Cancel', 'decline', () => { DC.setRel(me.id, id, null); DC.renderAll(); });
    } else if (rel === 'blocked') {
      mk(DC.I.x, 'Unblock', 'decline', () => { DC.setRel(me.id, id, null); DC.renderAll(); });
    }
    row.append(actions);
    row.oncontextmenu = e => DC.userCtxMenu(e, u);
    body.append(row);
  }
  main.append(body);
};

/* ---------- group DM modal ---------- */
DC.openGroupDMModal = () => {
  const me = DC.me();
  const rels = DC.db.relationships[me.id] || {};
  const friends = Object.keys(rels).filter(id => rels[id] === 'friend' && DC.db.users[id]);
  const selected = new Set();
  const list = el('div', {});
  if (!friends.length) list.append(el('p', { text: 'Add some friends first! Go to Friends → Add Friend.', style: 'color:var(--text-muted)' }));
  for (const id of friends) {
    const u = DC.db.users[id];
    const row = el('div', { class: 'member-manage-row', style: 'cursor:pointer' },
      DC.avatarEl(u, 32, { status: true }),
      el('div', { class: 'mm-meta' }, el('strong', { text: u.displayName, style: 'color:var(--header-primary)' })),
      el('input', { type: 'checkbox', style: 'width:20px;height:20px' }));
    const cb = row.querySelector('input');
    row.onclick = e => { if (e.target !== cb) cb.checked = !cb.checked; cb.checked ? selected.add(id) : selected.delete(id); };
    cb.onchange = () => cb.checked ? selected.add(id) : selected.delete(id);
    list.append(row);
  }
  const create = el('button', { class: 'btn primary', text: 'Create DM' });
  const m = DC.modal({ title: 'Select Friends', sub: 'You can add friends to a group DM.', body: list, footer: [create] });
  create.onclick = () => {
    if (!selected.size) return DC.toast('Select at least one friend', 'error');
    m.close();
    if (selected.size === 1) { const dm = DC.getDM([...selected][0]); DC.nav({ view: 'dm', dmId: dm.id }); }
    else { const dm = DC.createGroupDM([...selected]); DC.nav({ view: 'dm', dmId: dm.id }); }
  };
};

/* ---------- group DM settings ---------- */
DC.openGroupSettings = dmId => {
  const me = DC.me();
  const dm = DC.db.dmChannels[dmId];
  if (!dm || dm.type !== 'group') return;
  const body = el('div', {});
  // icon
  const iconFile = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
  iconFile.onchange = async () => {
    const f = iconFile.files[0]; if (!f) return;
    iconFile.value = '';
    const cropped = await DC.cropImage(f, { aspect: 1, circle: true, outSize: 256, title: 'Edit Group Icon' });
    if (!cropped) return;
    dm.icon = cropped; DC.save(); DC.renderAll(); DC.toast('Group icon updated', 'success');
  };
  const iconPreview = dm.icon
    ? el('img', { src: dm.icon, style: 'width:80px;height:80px;border-radius:50%;object-fit:cover' })
    : el('div', { style: 'width:80px;height:80px;border-radius:50%;background:var(--brand);display:grid;place-items:center;color:#fff;font-size:28px;font-weight:700', text: DC.dmTitle(dm).split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() });
  const iconRow = el('div', { style: 'display:flex;gap:16px;align-items:center;margin-bottom:16px' },
    iconPreview,
    el('div', { style: 'display:flex;flex-direction:column;gap:8px' },
      el('button', { class: 'btn primary', text: 'Change Icon', onclick: () => iconFile.click() }), iconFile,
      dm.icon ? el('button', { class: 'btn secondary', text: 'Remove Icon', onclick: () => { dm.icon = null; DC.save(); DC.openGroupSettings(dmId); m.close(); } }) : null));
  body.append(iconRow);
  // rename
  const nameIn = el('input', { type: 'text', value: dm.name || '', placeholder: DC.dmTitle(dm), maxlength: 100 });
  nameIn.onchange = () => { dm.name = nameIn.value.trim() || null; DC.save(); DC.renderAll(); };
  body.append(el('label', { text: 'Group Name' }), nameIn);
  // members list with remove (owner only)
  body.append(el('label', { text: `Members — ${dm.recipients.length}`, style: 'margin-top:16px' }));
  const list = el('div', {});
  for (const uid of dm.recipients) {
    const u = DC.db.users[uid]; if (!u) continue;
    const row = el('div', { class: 'member-manage-row' },
      DC.avatarEl(u, 32, { status: true }),
      el('div', { class: 'mm-meta' }, el('strong', { text: u.displayName, style: 'color:var(--header-primary)' }),
        el('div', { style: 'font-size:12px;color:var(--text-muted)', text: dm.ownerId === uid ? 'Owner' : 'Member' })));
    if (dm.ownerId === me.id && uid !== me.id) {
      row.append(el('button', { class: 'btn danger', text: 'Remove', onclick: () => {
        dm.recipients = dm.recipients.filter(id => id !== uid);
        DC.addSystemMsg(dm.id, me.id, 'group_create'); DC.save(); DC.openGroupSettings(dmId); m.close();
      } }));
      // transfer ownership
      row.append(el('button', { class: 'btn secondary', text: 'Make Owner', onclick: () => { dm.ownerId = uid; DC.save(); DC.toast('Ownership transferred', 'success'); DC.openGroupSettings(dmId); m.close(); } }));
    }
    list.append(row);
  }
  body.append(list);
  // add friends to the group
  const rels = DC.db.relationships[me.id] || {};
  const addable = Object.keys(rels).filter(id => rels[id] === 'friend' && !dm.recipients.includes(id) && DC.db.users[id]);
  if (addable.length) {
    body.append(el('label', { text: 'Add Friends', style: 'margin-top:16px' }));
    const addWrap = el('div', {});
    for (const id of addable) {
      const u = DC.db.users[id];
      addWrap.append(el('div', { class: 'member-manage-row' },
        DC.avatarEl(u, 32), el('strong', { text: u.displayName, style: 'color:var(--header-primary);flex:1' }),
        el('button', { class: 'btn success', text: 'Add', onclick: () => {
          dm.recipients.push(id); DC.addSystemMsg(dm.id, me.id, 'group_create'); DC.save(); DC.openGroupSettings(dmId); m.close();
        } })));
    }
    body.append(addWrap);
  }
  const leave = el('button', { class: 'btn danger', text: 'Leave Group' });
  leave.onclick = async () => {
    if (await DC.confirm({ title: 'Leave Group', text: 'You will need to be re-added to rejoin.', confirmLabel: 'Leave' })) {
      dm.recipients = dm.recipients.filter(id => id !== me.id);
      if (dm.ownerId === me.id) dm.ownerId = dm.recipients[0];
      DC.save(); m.close(); DC.nav({ view: 'friends' });
    }
  };
  const m = DC.modal({ title: 'Group Settings', body, footer: [leave, el('button', { class: 'btn primary', text: 'Done', onclick: () => m.close() })] });
};

/* ---------- nitro / shop ---------- */
DC.renderNitro = main => {
  main.append(el('div', { class: 'topbar' }, DC.mobileNavBtn(), el('div', { class: 'title' }, el('span', { html: DC.I.nitro }), el('span', { text: 'Nitro' }))));
  const page = el('div', { class: 'hero-page scroller' });
  page.append(el('div', { class: 'hero-banner nitro' },
    el('h1', { text: 'Unleash more fun with Nitro' }),
    el('p', { text: 'Bigger uploads, HD streaming, custom emoji anywhere, and more. (In this clone: everything is already free. You\'re welcome.)' }),
    el('button', { class: 'btn', style: 'background:#fff;color:#000;margin-top:16px', text: 'Subscribe — $0.00/month', onclick: () => { const me = DC.me(); me.nitro = true; DC.save(); DC.toast('Congratulations, you now have imaginary Nitro! 🎉', 'success'); } })));
  const grid = el('div', { class: 'card-grid' });
  const perks = [
    [DC.I.upload, 'Bigger Uploads', 'Share larger files. Enable FakeNitro in Vencord settings to double your cap.'],
    [DC.I.emoji, 'Custom Emoji Anywhere', 'Use your custom emoji in every server. Actually enabled in this clone!'],
    [DC.I.palette, 'Custom Profiles', 'Banners, accent colors, and about-me. All working in Profiles settings.'],
    [DC.I.rocket, '2 Server Boosts', 'Give your favorite communities a boost.'],
    [DC.I.video, 'HD Streaming', 'Screen share flows peer-to-peer over WebRTC at whatever your connection allows.'],
    [DC.I.gem, 'Shiny Badge', 'A profile badge that tells everyone you clicked a free button.'],
  ];
  for (const [ico, t, p] of perks) grid.append(el('div', { class: 'perk-card' }, el('div', { class: 'pk-ico', html: ico }), el('h3', { text: t }), el('p', { text: p })));
  page.append(grid);
  main.append(page);
};

DC.renderShop = main => {
  main.append(el('div', { class: 'topbar' }, DC.mobileNavBtn(), el('div', { class: 'title' }, el('span', { html: DC.I.gift }), el('span', { text: 'Shop' }))));
  const page = el('div', { class: 'hero-page scroller' });
  page.append(el('div', { class: 'hero-banner nitro' }, el('h1', { text: 'The Shop' }), el('p', { text: 'Avatar decorations and profile effects. Everything costs zero dollars in clone-land.' })));
  const grid = el('div', { class: 'card-grid' });
  const items = [[DC.I.crown,'Crown Decoration'],[DC.I.sparkle,'Sparkle Effect'],[DC.I.palette,'Rainbow Aura'],[DC.I.shield,'Guardian Frame'],[DC.I.gem,'Crystal Frame'],[DC.I.rocket,'Booster Trail']];
  for (const [ico, name] of items) {
    grid.append(el('div', { class: 'disc-card' },
      el('div', { class: 'dc-banner', style: 'background:var(--bg-tertiary)', html: ico }),
      el('div', { class: 'dc-body' }, el('h3', { text: name }), el('p', { text: 'A very real cosmetic item.' }),
        el('button', { class: 'btn primary', text: 'Get — Free', onclick: () => DC.toast(`${name} acquired! (It does nothing. Just like the real ones, some would say.)`, 'success') }))));
  }
  page.append(grid);
  main.append(page);
};

/* ---------- discovery ---------- */
DC.renderDiscover = (main, tab) => {
  tab = tab || DC._discoverTab || 'servers';
  DC._discoverTab = tab;
  main.append(el('div', { class: 'topbar' }, DC.mobileNavBtn(), el('div', { class: 'title' }, el('span', { html: DC.I.compass }), el('span', { text: 'Discover' }))));
  const page = el('div', { class: 'hero-page scroller' });
  const tabRow = el('div', { class: 'disc-tabs' },
    el('button', { class: 'disc-tab' + (tab === 'servers' ? ' active' : ''), text: 'Servers', onclick: () => { DC._discoverTab = 'servers'; DC.renderMain(); } }),
    el('button', { class: 'disc-tab' + (tab === 'bots' ? ' active' : ''), text: 'Bots', onclick: () => { DC._discoverTab = 'bots'; DC.renderMain(); } }));
  page.append(tabRow);
  if (tab === 'bots') { DC.renderBotDiscover(page); main.append(page); return; }
  page.append(el('div', { class: 'hero-banner discover' },
    el('h1', { text: 'Find your community on Discord (Clone)' }),
    el('p', { text: 'From gaming, to music, to learning, there\'s a place for you.' })));
  const grid = el('div', { class: 'card-grid' });
  const me = DC.me();
  for (const g of Object.values(DC.db.guilds)) {
    // private servers are hidden from Discovery unless you're already a member
    if (g.private && !g.members[me.id]) continue;
    const joined = !!g.members[me.id];
    const card = el('div', { class: 'disc-card' },
      el('div', { class: 'dc-banner', style: `background:linear-gradient(135deg,${DC.avColor(g.id)},var(--brand))`, text: g.iconEmoji || g.name[0] }),
      el('div', { class: 'dc-body' },
        el('h3', {}, g.verified ? el('span', { html: DC.I.verified }) : null, ' ' + g.name),
        el('p', { text: g.description || 'A mysterious server with no description.' }),
        el('small', { text: `${Object.keys(g.members).length} Members` }),
        el('div', { style: 'margin-top:10px' },
          joined ? el('button', { class: 'btn secondary', text: 'Joined' }) :
            el('button', { class: 'btn success', text: 'Join Server', onclick: () => {
              g.members[me.id] = { roles: [], nick: null, joinedAt: Date.now() };
              if (g.systemChannelId) DC.addSystemMsg(g.systemChannelId, me.id, 'join');
              DC.save(); DC.toast(`Welcome to ${g.name}!`, 'success');
              const first = DC.guildChannels(g.id).find(c => c.type === 'text');
              DC.nav({ view: 'channel', guildId: g.id, channelId: first?.id });
            }}))));
    grid.append(card);
  }
  page.append(grid);
  main.append(page);
};
})();
