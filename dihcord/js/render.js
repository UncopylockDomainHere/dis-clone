/* ===== render.js — navigation, guild rail, sidebar, members panel ===== */
(() => {
const { el, esc } = DC;

DC.state = { view: 'friends', guildId: null, channelId: null, dmId: null, friendTab: 'online', searchQuery: null, collapsedCats: {}, expandedFolders: {} };

/* mobile: hamburger button that toggles the off-canvas sidebar */
DC.mobileNavBtn = () => DC.el('button', { class: 'mobile-nav-btn', html: DC.I.menu, 'aria-label': 'Toggle navigation',
  onclick: e => { e.stopPropagation(); document.body.classList.toggle('mobile-nav-open'); } });
DC.closeMobileNav = () => document.body.classList.remove('mobile-nav-open');
document.addEventListener('click', e => {
  if (document.body.classList.contains('mobile-nav-open') && !e.target.closest('.sidebar, .guild-rail, .mobile-nav-btn')) DC.closeMobileNav();
});

DC.nav = (patch) => {
  DC.closeMobileNav?.();
  
const changingChannel =
  (patch.channelId !== undefined &&
    patch.channelId !== DC.state.channelId) ||
  (patch.dmId !== undefined &&
    patch.dmId !== DC.state.dmId) ||
  (patch.threadId !== undefined &&
    patch.threadId !== DC.state.threadId) ||
  (patch.view && patch.view !== DC.state.view);

if (changingChannel) {
  DC._jumpOnce = true;
}
  // leaving a DM → encrypt-at-rest any plaintext messages we sent there
  if (DC.state.view === 'dm' && DC.state.dmId && patch.dmId !== DC.state.dmId) {
    DC.e2e?.sweepDM(DC.state.dmId);
  }
  Object.assign(DC.state, { searchQuery: null }, patch);
  const st = DC.state;
  if (st.view === 'channel' && st.channelId) DC.markRead(st.channelId);
  if (st.view === 'dm' && st.dmId) DC.markRead(st.dmId);
  if (st.view === 'thread' && st.threadId) DC.markRead(st.threadId);
  DC.save();
  DC.closeLayers();
  DC.renderAll();
};

DC.renderAll = () => {
  if (!DC.me()) return;
  document.getElementById('tooltip')?.remove();
  try { renderRail(); } catch (e) { console.error('[render] rail failed:', e); }
  try { renderSidebar(); } catch (e) { console.error('[render] sidebar failed:', e); }
  DC.renderMain();
  try { renderMembers(); } catch (e) { console.error('[render] members failed:', e); }
};

/* cheap partial refresh: unread badges + DM previews without touching the chat column */
DC.renderSidebarOnly = () => {
  if (!DC.me()) return;
  renderRail();
  renderSidebar();
};

/* ---------- guild folders (per-user: order + grouping live in Settings, like real Discord) ---------- */
// Drag a server icon onto another to bundle them into a folder; drag onto an
// existing folder (collapsed icon or an expanded member) to add to it.
let dragGuildId = null, dragFromFolderId = null;

/* Rebuild/repair the persisted rail order every render: drop guilds we've
   left, drop empty folders, and append anything new (a freshly joined guild,
   or a folder that predates this field) so the order is always complete and
   never silently loses a server. Only writes back to settings when something
   actually needed fixing, so this is cheap on the common case. */
function ensureRailOrder() {
  const s = DC.getSettings();
  const me = DC.me();
  const before = JSON.stringify([s.railOrder, s.guildFolders]);
  s.guildFolders = s.guildFolders || [];
  const myGuildIds = new Set(Object.values(DC.db.guilds).filter(g => g.members[me.id]).map(g => g.id));
  for (const f of s.guildFolders) f.guildIds = (f.guildIds || []).filter(id => myGuildIds.has(id));
  s.guildFolders = s.guildFolders.filter(f => f.guildIds.length > 0);
  const folderOf = {};
  for (const f of s.guildFolders) for (const id of f.guildIds) folderOf[id] = f.id;
  s.railOrder = s.railOrder || [];
  const seenGuild = new Set(), seenFolder = new Set();
  s.railOrder = s.railOrder.filter(it => {
    if (it.type === 'guild') {
      if (!myGuildIds.has(it.id) || folderOf[it.id] || seenGuild.has(it.id)) return false;
      seenGuild.add(it.id); return true;
    }
    if (it.type === 'folder') {
      if (seenFolder.has(it.id) || !s.guildFolders.some(f => f.id === it.id)) return false;
      seenFolder.add(it.id); return true;
    }
    return false;
  });
  for (const f of s.guildFolders) if (!seenFolder.has(f.id)) s.railOrder.push({ type: 'folder', id: f.id });
  for (const gid of myGuildIds) if (!folderOf[gid] && !seenGuild.has(gid)) s.railOrder.push({ type: 'guild', id: gid });
  if (JSON.stringify([s.railOrder, s.guildFolders]) !== before) DC.saveSettings();
  return s;
}
function removeGuildFromWherever(s, gid) {
  s.railOrder = s.railOrder.filter(it => !(it.type === 'guild' && it.id === gid));
  for (const f of s.guildFolders) f.guildIds = f.guildIds.filter(id => id !== gid);
}
function createFolderFromTwoGuilds(targetId, draggedId) {
  if (targetId === draggedId) return;
  const s = ensureRailOrder();
  const idx = s.railOrder.findIndex(it => it.type === 'guild' && it.id === targetId);
  removeGuildFromWherever(s, draggedId);
  const folder = { id: DC.uid(), name: 'New Folder', guildIds: [targetId, draggedId] };
  s.guildFolders.push(folder);
  const entry = { type: 'folder', id: folder.id };
  if (idx >= 0) s.railOrder.splice(idx, 1, entry); else s.railOrder.push(entry);
  DC.state.expandedFolders[folder.id] = true;
  DC.saveSettings(); DC.renderAll();
  DC.toast('Folder created — right-click it to rename', 'success');
}
function moveGuildToFolder(gid, folderId) {
  const s = ensureRailOrder();
  const folder = s.guildFolders.find(f => f.id === folderId);
  if (!folder || folder.guildIds.includes(gid)) return;
  removeGuildFromWherever(s, gid);
  folder.guildIds.push(gid);
  DC.saveSettings(); DC.renderAll();
}
function removeGuildFromFolder(gid, folderId) {
  const s = ensureRailOrder();
  const folder = s.guildFolders.find(f => f.id === folderId);
  if (!folder) return;
  folder.guildIds = folder.guildIds.filter(id => id !== gid);
  const idx = s.railOrder.findIndex(it => it.type === 'folder' && it.id === folderId);
  s.railOrder.splice(idx + 1, 0, { type: 'guild', id: gid }); // reappear right after its old folder
  if (!folder.guildIds.length) { s.guildFolders = s.guildFolders.filter(f => f.id !== folderId); s.railOrder = s.railOrder.filter(it => !(it.type === 'folder' && it.id === folderId)); }
  DC.saveSettings(); DC.renderAll();
}
function deleteFolder(folderId) {
  const s = ensureRailOrder();
  const folder = s.guildFolders.find(f => f.id === folderId);
  if (!folder) return;
  const idx = s.railOrder.findIndex(it => it.type === 'folder' && it.id === folderId);
  const members = folder.guildIds.map(id => ({ type: 'guild', id }));
  s.railOrder.splice(idx, 1, ...members);
  s.guildFolders = s.guildFolders.filter(f => f.id !== folderId);
  delete DC.state.expandedFolders[folderId];
  DC.saveSettings(); DC.renderAll();
}
/* draggable + drop-to-merge behavior shared by every server icon (whether
   top-level or already inside an expanded folder) */
function attachGuildDrag(btn, g, fromFolderId) {
  btn.draggable = true;
  btn.ondragstart = e => { dragGuildId = g.id; dragFromFolderId = fromFolderId || null; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', g.id); } catch {} };
  btn.ondragend = () => { dragGuildId = null; dragFromFolderId = null; };
  btn.ondragover = e => { if (dragGuildId && dragGuildId !== g.id) { e.preventDefault(); btn.classList.add('drag-over'); } };
  btn.ondragleave = () => btn.classList.remove('drag-over');
  btn.ondrop = e => {
    e.preventDefault(); e.stopPropagation(); btn.classList.remove('drag-over');
    if (!dragGuildId || dragGuildId === g.id) return;
    if (fromFolderId) moveGuildToFolder(dragGuildId, fromFolderId);
    else createFolderFromTwoGuilds(g.id, dragGuildId);
    dragGuildId = null; dragFromFolderId = null;
  };
}
function attachFolderDrop(node, folderId) {
  node.ondragover = e => { if (dragGuildId) { e.preventDefault(); node.classList.add('drag-over'); } };
  node.ondragleave = () => node.classList.remove('drag-over');
  node.ondrop = e => {
    e.preventDefault(); e.stopPropagation(); node.classList.remove('drag-over');
    if (!dragGuildId) return;
    moveGuildToFolder(dragGuildId, folderId);
    dragGuildId = null; dragFromFolderId = null;
  };
}
/* dragging a server OUT of a folder: drop it on any part of the rail that
   isn't another server icon or a folder (the gaps, separators, empty space
   below the list). Every specific drop target above calls stopPropagation,
   so this only ever fires for a genuine "outside everything" drop. */
function attachRailDrop(rail) {
  rail.ondragover = e => { if (dragGuildId && dragFromFolderId) e.preventDefault(); };
  rail.ondrop = e => {
    e.preventDefault();
    if (dragGuildId && dragFromFolderId) removeGuildFromFolder(dragGuildId, dragFromFolderId);
    dragGuildId = null; dragFromFolderId = null;
  };
}

/* ---------- guild rail ---------- */
function railGuildUnread(gid) {
  let n = 0;
  for (const c of DC.guildChannels(gid)) if (c.type === 'text' || c.type === 'announcement') n += DC.unreadCount(c.id);
  return n;
}
function makeGuildBtn(g, fromFolderId) {
  const st = DC.state;
  const active = st.view === 'channel' && st.guildId === g.id;
  const unread = railGuildUnread(g.id);
  const btn = el('button', { class: 'guild-btn' });
  if (g.icon) btn.append(el('img', { src: g.icon, loading: 'lazy', decoding: 'async' }));
  else if (g.iconEmoji) { btn.textContent = g.iconEmoji; btn.style.fontSize = '22px'; }
  else btn.textContent = g.name.split(/\s+/).map(w => w[0]).join('').slice(0, 3);
  btn.onclick = () => {
    const chans = DC.guildChannels(g.id).filter(c => c.type === 'text' || c.type === 'announcement').sort((a,b)=>a.position-b.position);
    const target = (st.guildId === g.id && st.channelId && DC.db.channels[st.channelId]) ? st.channelId : (chans[0] && chans[0].id);
    DC.nav({ view: 'channel', guildId: g.id, channelId: target });
  };
  btn.oncontextmenu = e => guildCtxMenu(e, g, fromFolderId);
  attachGuildDrag(btn, g, fromFolderId);
  const item = el('div', { class: 'rail-item' + (active ? ' active' : '') + (unread ? ' unread' : '') },
    el('span', { class: 'rail-pill' }), btn,
    unread && !active ? el('span', { class: 'rail-badge', text: unread > 99 ? '99+' : unread }) : null);
  DC.tooltip(item, g.name);
  return item;
}
function makeFolderItem(folder) {
  const st = DC.state;
  const guilds = folder.guildIds.map(id => DC.db.guilds[id]).filter(Boolean);
  if (!guilds.length) return document.createDocumentFragment();
  const expanded = !!DC.state.expandedFolders[folder.id];
  const unread = guilds.reduce((n, g) => n + railGuildUnread(g.id), 0);
  const containsActive = st.view === 'channel' && guilds.some(g => g.id === st.guildId);
  const frag = document.createDocumentFragment();

  const btn = el('button', { class: 'guild-btn folder-btn' + (expanded ? ' expanded' : '') });
  if (expanded) {
    btn.append(el('span', { class: 'folder-collapse-icon', html: DC.I.folder }));
  } else {
    const grid = el('div', { class: 'folder-grid' });
    for (const g of guilds.slice(0, 4)) {
      grid.append(g.icon ? el('img', { src: g.icon, loading: 'lazy', decoding: 'async' })
        : el('span', { text: (g.iconEmoji || g.name[0] || '?'), style: 'font-size:10px' }));
    }
    btn.append(grid);
  }
  btn.style.background = folder.color || 'var(--bg-primary)';
  btn.onclick = () => { DC.state.expandedFolders[folder.id] = !expanded; renderRail(); };
  btn.oncontextmenu = e => folderCtxMenu(e, folder);
  attachFolderDrop(btn, folder.id);
  const item = el('div', { class: 'rail-item' + (containsActive && !expanded ? ' active' : '') + (unread && !expanded ? ' unread' : '') },
    el('span', { class: 'rail-pill' }), btn,
    unread && !containsActive && !expanded ? el('span', { class: 'rail-badge', text: unread > 99 ? '99+' : unread }) : null);
  DC.tooltip(item, expanded ? null : `${folder.name} (${guilds.length})`);
  frag.append(item);

  if (expanded) {
    const wrap = el('div', { class: 'folder-expanded' });
    wrap.style.background = DC.hexToRgba(folder.color, 0.5) || 'var(--bg-secondary)';
    attachFolderDrop(wrap, folder.id);
    for (const g of guilds) wrap.append(makeGuildBtn(g, folder.id));
    frag.append(wrap);
  }
  return frag;
}
function renderRail() {
  const me = DC.me();
  const rail = document.getElementById('rail');
  rail.innerHTML = '';
  attachRailDrop(rail);
  const st = DC.state;
  // home
  const homeActive = ['friends','dm','nitro','discover','shop'].includes(st.view);
  let dmUnread = 0;
  for (const dm of Object.values(DC.db.dmChannels)) if (dm.recipients.includes(me.id)) dmUnread += DC.unreadCount(dm.id);
  const home = el('div', { class: 'rail-item' + (homeActive ? ' active' : '') },
    el('span', { class: 'rail-pill' }),
    el('button', { class: 'guild-btn home', html: DC.I.discord, onclick: () => DC.nav({ view: 'friends' }) }),
    dmUnread ? el('span', { class: 'rail-badge', text: dmUnread > 99 ? '99+' : dmUnread }) : null);
  DC.tooltip(home, 'Direct Messages');
  home.oncontextmenu = e => {
    e.preventDefault();
    DC.ctxMenu(e.clientX, e.clientY, [{ label: 'Mark All As Read', action: () => {
      for (const dm of Object.values(DC.db.dmChannels)) if (dm.recipients.includes(me.id)) DC.markRead(dm.id);
      for (const g of Object.values(DC.db.guilds)) if (g.members[me.id]) DC.guildChannels(g.id).forEach(c => DC.markRead(c.id));
      DC.save(); DC.renderAll(); DC.toast('Marked everything as read', 'success');
    }}]);
  };
  rail.append(home, el('div', { class: 'rail-sep' }));
  // guilds + folders, in the user's saved order
  const s = ensureRailOrder();
  for (const it of s.railOrder) {
    if (it.type === 'guild') {
      const g = DC.db.guilds[it.id];
      if (g) rail.append(makeGuildBtn(g, null));
    } else if (it.type === 'folder') {
      const f = s.guildFolders.find(x => x.id === it.id);
      if (f) rail.append(makeFolderItem(f));
    }
  }
  // add / explore
  const add = el('div', { class: 'rail-item' }, el('span', { class: 'rail-pill' }),
    el('button', { class: 'guild-btn action', text: '+', onclick: DC.openCreateGuildModal }));
  DC.tooltip(add, 'Add a Server');
  const explore = el('div', { class: 'rail-item' }, el('span', { class: 'rail-pill' }),
    el('button', { class: 'guild-btn action', html: DC.I.compass, onclick: () => DC.nav({ view: 'discover' }) }));
  DC.tooltip(explore, 'Explore Discoverable Servers');
  rail.append(el('div', { class: 'rail-sep' }), add, explore);
}

function folderCtxMenu(e, folder) {
  e.preventDefault();
  DC.ctxMenu(e.clientX, e.clientY, [
    { label: 'Rename Folder', action: async () => {
      const name = await DC.prompt?.({ title: 'Rename Folder', value: folder.name, confirmLabel: 'Save' });
      if (name && name.trim()) { folder.name = name.trim(); DC.saveSettings(); DC.renderAll(); }
    }},
    { label: 'Folder Color', action: () => openFolderColorPicker(folder) },
    { label: DC.state.expandedFolders[folder.id] ? 'Collapse Folder' : 'Expand Folder', action: () => { DC.state.expandedFolders[folder.id] = !DC.state.expandedFolders[folder.id]; renderRail(); } },
    '---',
    { label: 'Delete Folder (keep servers)', danger: true, action: () => deleteFolder(folder.id) },
  ]);
}

/* recolorable folders: same preset-swatches + native color-input pattern
   used for banner/accent colors in settings.js. Picking a color only
   re-renders the rail (cheap) — never a full app rebuild. */
function openFolderColorPicker(folder) {
  const presets = ['#5865f2','#ed4245','#faa61a','#3ba55d','#eb459f','#00a8fc','#1abc9c','#8547c6'];
  const wrap = el('div', { class: 'color-swatches' });
  const apply = v => { folder.color = v; DC.saveSettings(); renderRail(); wrap.querySelectorAll('button').forEach(b => b.classList.toggle('selected', b.dataset.c === v)); };
  const resetBtn = el('button', { class: 'btn ghost', text: 'Reset to Default', style: 'margin-top:12px' });
  resetBtn.onclick = () => { folder.color = null; DC.saveSettings(); renderRail(); m.close(); };
  for (const c of presets) {
    const b = el('button', { style: `background:${c}`, class: folder.color === c ? 'selected' : '', dataset: { c } });
    b.onclick = () => apply(c);
    wrap.append(b);
  }
  const customColor = el('input', { type: 'color', value: /^#/.test(folder.color || '') ? folder.color : '#5865f2', style: 'width:44px;height:44px;padding:2px;border-radius:8px;cursor:pointer' });
  customColor.oninput = () => apply(customColor.value);
  wrap.append(customColor);
  const m = DC.modal({ title: `Color for "${folder.name}"`, body: el('div', {}, wrap, resetBtn), footer: [el('button', { class: 'btn primary', text: 'Done', onclick: () => m.close() })] });
}

function guildCtxMenu(e, g, fromFolderId) {
  e.preventDefault();
  const me = DC.me();
  const guildMuted = DC.isGuildMuted(g.id);
  const items = [
    { label: 'Mark As Read', action: () => { DC.guildChannels(g.id).forEach(c => DC.markRead(c.id)); DC.save(); DC.renderAll(); } },
    guildMuted
      ? { label: 'Unmute Server', action: () => { DC.setGuildMuted(g.id, false); DC.renderAll(); DC.toast('Unmuted', 'success'); } }
      : { label: 'Mute Server', action: () => { DC.setGuildMuted(g.id, true); DC.renderAll(); DC.toast(`Muted ${g.name}`, 'success'); } },
    '---',
    { label: 'Invite People', action: () => DC.openInviteModal(g.id) },
  ];
  if (DC.hasPerm(g.id, me.id, 'MANAGE_GUILD')) items.push({ label: 'Server Settings', action: () => DC.openGuildSettings(g.id) });
  if (DC.hasPerm(g.id, me.id, 'MANAGE_CHANNELS')) items.push({ label: 'Create Channel', action: () => DC.openCreateChannelModal(g.id) });
  if (fromFolderId) items.push('---', { label: 'Remove from Folder', action: () => removeGuildFromFolder(g.id, fromFolderId) });
  items.push('---');
  if (g.ownerId !== me.id) items.push({ label: 'Leave Server', danger: true, action: async () => {
    if (await DC.confirm({ title: `Leave '${g.name}'`, text: `Are you sure you want to leave ${g.name}? You won't be able to rejoin unless you are re-invited.`, confirmLabel: 'Leave Server' })) {
      DC.leaveGuild(g.id); DC.nav({ view: 'friends', guildId: null });
    }
  }});
  else items.push({ label: 'Delete Server', danger: true, action: async () => {
    if (await DC.confirm({ title: `Delete '${g.name}'`, text: 'This action cannot be undone.', confirmLabel: 'Delete Server' })) {
      DC.guildChannels(g.id).forEach(c => { delete DC.db.channels[c.id]; delete DC.db.messages[c.id]; });
      delete DC.db.guilds[g.id]; DC.save(); DC.nav({ view: 'friends', guildId: null });
    }
  }});
  if (DC.getSettings().developerMode) items.push('---', { label: 'Copy Server ID', action: () => { navigator.clipboard?.writeText(g.id); DC.toast('Copied server ID'); } });
  DC.ctxMenu(e.clientX, e.clientY, items);
}

/* ---------- sidebar ---------- */
function renderSidebar() {
  const me = DC.me();
  const st = DC.state;
  const sb = document.getElementById('sidebar');
  // rebuilt on every message/typing/presence tick — must not visibly jump.
  // The actual scrollable element is the inner .sidebar-scroll, not #sidebar
  // itself (which is overflow:hidden with a fixed header/footer around it).
  const savedTop = sb.querySelector('.sidebar-scroll')?.scrollTop || 0;
  sb.innerHTML = '';
  const inGuild = st.view === 'channel' && st.guildId && DC.db.guilds[st.guildId];

  if (inGuild) {
    const g = DC.db.guilds[st.guildId];
    const head = el('div', {
      class: 'sidebar-header' + (g.banner ? ' has-banner' : ''),
      style: g.banner ? `background-image:linear-gradient(transparent 40%,rgba(0,0,0,.55)),url(${g.banner})` : '',
      role: 'button', 'aria-label': g.name + ' server menu',
    },
      el('span', { style: 'display:flex;align-items:center;gap:6px;min-width:0' },
        g.verified ? el('span', { html: DC.I.verified }) : null,
        el('span', { text: g.name, style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' })),
      el('span', { html: DC.I.chevron }));
    head.onclick = e => {
      const r = head.getBoundingClientRect();
      guildHeaderMenu(r.left + 10, r.bottom + 6, g);
    };
    head.oncontextmenu = e => guildCtxMenu(e, g);
    sb.append(head);
    const upcoming = (g.events || []).filter(ev => ev.startTs > Date.now()).length;
    const eventsRow = el('div', { class: 'nav-row', onclick: () => DC.openEventsPanel(g.id) },
      el('span', { html: DC.I.calendar, style: 'color:inherit' }), el('span', { text: 'Events' }),
      upcoming ? el('span', { class: 'badge', text: upcoming }) : null);
    sb.append(eventsRow);
    sb.append(renderChannelList(g));
  } else {
    // home sidebar
    const search = el('div', { class: 'sidebar-search' },
      el('button', { text: 'Find or start a conversation', onclick: () => DC.openQuickSwitcher() }));
    sb.append(search);
    const scroll = el('div', { class: 'sidebar-scroll' });
    const mkNav = (label, icon, view, extra) => {
      const row = el('div', { class: 'nav-row' + (st.view === view ? ' active' : ''), onclick: () => DC.nav({ view }) },
        el('span', { html: icon, style: 'color:inherit' }), el('span', { text: label }), extra);
      return row;
    };
    let pendingCount = 0;
    const rels = DC.db.relationships[me.id] || {};
    for (const v of Object.values(rels)) if (v === 'pending_in') pendingCount++;
    scroll.append(
      mkNav('Friends', DC.I.people, 'friends', pendingCount ? el('span', { class: 'badge', text: pendingCount }) : null),
      mkNav('Nitro', DC.I.nitro, 'nitro'),
      mkNav('Shop', DC.I.gift, 'shop'),
    );
    const title = el('div', { class: 'section-title' }, el('span', { text: 'Direct Messages' }),
      el('button', { class: 'add-btn', text: '+', onclick: e => { e.stopPropagation(); DC.openGroupDMModal(); } }));
    DC.tooltip(title.querySelector('.add-btn'), 'Create DM', 'top');
    scroll.append(title);
    const isPinned = dm => (dm.pinnedBy || []).includes(me.id);
    const dms = Object.values(DC.db.dmChannels)
      .filter(d => d.recipients.includes(me.id) && !d.closed?.includes(me.id))
      .sort((a, b) => {
        const pa = isPinned(a), pb = isPinned(b);
        if (pa !== pb) return pa ? -1 : 1;   // pinned first
        return (b.lastMsgTs || b.createdAt) - (a.lastMsgTs || a.createdAt);
      });
    for (const dm of dms) {
      const other = dm.type === 'dm' ? DC.db.users[dm.recipients.find(id => id !== me.id)] : null;
      const unread = DC.unreadCount(dm.id);
      const lastMsg = (DC.db.messages[dm.id] || []).slice(-1)[0];
      const row = el('div', { class: 'dm-row' + (st.view === 'dm' && st.dmId === dm.id ? ' active' : '') + (isPinned(dm) ? ' pinned-dm' : '') });
      if (dm.type === 'dm') row.append(DC.avatarEl(other, 32, { status: true }));
      else if (dm.icon) row.append(el('img', { class: 'avatar sz-32', src: dm.icon, style: 'object-fit:cover', loading: 'lazy', decoding: 'async' }));
      else row.append(el('div', { class: 'avatar sz-32', style: 'background:#5865f2', html: DC.I.people }));
      row.append(el('div', { class: 'dm-meta' },
        el('strong', { text: dm.type === 'dm' ? (other?.displayName || 'Unknown') : DC.dmTitle(dm) }),
        dm.type === 'group' ? el('small', { text: dm.recipients.length + ' Members' }) :
          (lastMsg && (lastMsg.content || lastMsg.enc) ? el('small', { text: (lastMsg.authorId === me.id ? 'You: ' : '') + (lastMsg.enc ? DC.e2e.preview(lastMsg) : lastMsg.content).slice(0, 32) }) : null)));
      if (unread) row.append(el('span', { class: 'badge', text: unread }));
      const x = el('button', { class: 'close-x', text: '✕', onclick: e => { e.stopPropagation(); dm.closed = dm.closed || []; dm.closed.push(me.id); DC.save(); if (st.dmId === dm.id) DC.nav({ view: 'friends' }); else DC.renderAll(); } });
      row.append(x);
      row.onclick = () => DC.nav({ view: 'dm', dmId: dm.id });
      row.oncontextmenu = e => {
        e.preventDefault();
        DC.ctxMenu(e.clientX, e.clientY, [
          { label: 'Mark As Read', action: () => { DC.markRead(dm.id); DC.save(); DC.renderAll(); } },
          { label: isPinned(dm) ? 'Unpin DM' : 'Pin DM', action: () => {
            dm.pinnedBy = dm.pinnedBy || [];
            const i = dm.pinnedBy.indexOf(me.id);
            i >= 0 ? dm.pinnedBy.splice(i, 1) : dm.pinnedBy.push(me.id);
            DC.save(); DC.renderAll();
          } },
          other ? { label: 'Profile', action: () => DC.userPopout(other, row) } : null,
          '---',
          { label: 'Close DM', action: () => { dm.closed = dm.closed || []; dm.closed.push(me.id); DC.save(); DC.renderAll(); } },
        ]);
      };
      scroll.append(row);
    }
    sb.append(scroll);
  }

  // voice panel if connected
  const vc = DC.myVoiceChannel();
  if (vc && DC.db.channels[vc]) sb.append(DC.renderVoicePanel(vc));

  // user area
  const s = DC.getSettings();
  const meRow = el('button', { class: 'me', 'aria-label': 'Set status' },
    DC.avatarEl(me, 32, { status: true }),
    el('span', { class: 'names' },
      el('strong', { text: me.displayName }),
      el('small', { html: DC.statusText(me) ? DC.statusHtml(me) : statusLabel(me.status) })));
  meRow.onclick = e => statusMenu(e, meRow);
  const muteBtn = el('button', { class: 'icon-btn' + (DC.voice.muted ? ' off' : ''), html: DC.voice.muted ? DC.I.micOff : DC.I.mic, onclick: () => { DC.voice.toggleMute(); renderSidebar(); } });
  const deafBtn = el('button', { class: 'icon-btn' + (DC.voice.deafened ? ' off' : ''), html: DC.voice.deafened ? DC.I.headphoneOff : DC.I.headphone, onclick: () => { DC.voice.toggleDeafen(); renderSidebar(); } });
  const setBtn = el('button', { class: 'icon-btn', html: DC.I.settings, onclick: () => DC.openUserSettings() });
  DC.tooltip(muteBtn, () => DC.voice.muted ? 'Unmute' : 'Mute', 'top');
  DC.tooltip(deafBtn, () => DC.voice.deafened ? 'Undeafen' : 'Deafen', 'top');
  DC.tooltip(setBtn, 'User Settings', 'top');
  sb.append(el('div', { class: 'user-area' }, meRow, muteBtn, deafBtn, setBtn));
  const newScroll = sb.querySelector('.sidebar-scroll');
  if (newScroll && savedTop) newScroll.scrollTop = savedTop;
}
function statusLabel(s) { return { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb', invisible: 'Invisible' }[s] || 'Online'; }
function statusMenu(e, anchor) {
  const me = DC.me();
  const set = st => { me.status = st; DC.save(); DC.renderAll(); };
  DC.ctxMenu(e.clientX, e.clientY - 180, [
    { htmlLabel: DC.dotIco('status-online') + 'Online', action: () => set('online') },
    { htmlLabel: DC.dotIco('status-idle') + 'Idle', action: () => set('idle') },
    { htmlLabel: DC.dotIco('status-dnd') + 'Do Not Disturb', action: () => set('dnd') },
    { htmlLabel: DC.dotIco('status-offline') + 'Invisible', action: () => set('invisible') },
    '---',
    { label: 'Set Custom Status', action: () => openCustomStatusModal(me) },
    { label: 'View Profile', action: () => DC.userPopout(me, anchor) },
    '---',
    { label: 'My Reminders', action: () => DC.openRemindersPanel() },
  ]);
}

function openCustomStatusModal(me) {
  const faceHtml = e => e ? DC.emojiHtml(e) : DC.I.emoji;
  const face = el('button', { class: 'emoji-face', html: faceHtml(me.customStatusEmoji), 'aria-label': 'Status emoji' });
  let emoji = me.customStatusEmoji || '';
  face.onclick = () => DC.openEmojiPicker(face, em => { emoji = em; face.innerHTML = faceHtml(em); DC.closeLayers(); });
  const input = el('input', { type: 'text', maxlength: 128, value: me.customStatus || '', placeholder: 'Support has arrived!' });
  const expSel = el('select', {},
    el('option', { value: '0', text: "Don't clear" }),
    el('option', { value: String(30 * 60000), text: '30 minutes' }),
    el('option', { value: String(60 * 60000), text: '1 hour' }),
    el('option', { value: String(4 * 3600000), text: '4 hours' }),
    el('option', { value: 'today', text: 'Today' }));
  const clear = el('button', { class: 'btn ghost', text: 'Clear Status' });
  const save = el('button', { class: 'btn primary', text: 'Save' });
  const m = DC.modal({
    title: 'Set a custom status',
    body: el('div', {},
      el('label', { text: "What's cookin'?" }),
      el('div', { class: 'status-emoji-row' }, face, input),
      el('label', { text: 'Clear after' }), expSel),
    footer: [clear, save],
  });
  input.focus();
  clear.onclick = () => { me.customStatus = ''; me.customStatusEmoji = ''; me.customStatusExpires = 0; DC.save(); m.close(); DC.renderAll(); };
  const doSave = () => {
    me.customStatus = input.value.trim();
    me.customStatusEmoji = emoji;
    if (expSel.value === 'today') { const d = new Date(); d.setHours(23, 59, 59); me.customStatusExpires = d.getTime(); }
    else me.customStatusExpires = +expSel.value ? Date.now() + +expSel.value : 0;
    DC.save(); m.close(); DC.renderAll();
  };
  save.onclick = doSave;
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doSave(); });
}
DC.statusText = u => ((u.customStatusEmoji ? u.customStatusEmoji + ' ' : '') + (u.customStatus || '')).trim();
/* status rendered as HTML so custom :emoji: shows its image */
DC.statusHtml = u => {
  const e = u.customStatusEmoji ? DC.emojiHtml(u.customStatusEmoji) + ' ' : '';
  return (e + DC.esc(u.customStatus || '')).trim();
};
/* Rich Presence-style activity line (manually set in Settings → Profiles →
   Connections — see that page for why this isn't a live Spotify/Steam pull). */
const ACTIVITY_ICON = { game: '🎮', spotify: '🎧', steam: '🕹️', custom: '✏️' };
const ACTIVITY_VERB = { game: 'Playing', spotify: 'Listening to Spotify', steam: 'Playing on Steam', custom: '' };
DC.activityText = u => {
  const a = u.activity;
  if (!a || !a.type || a.type === 'none' || !a.name) return '';
  const verb = ACTIVITY_VERB[a.type] || '';
  const main = a.type === 'spotify' ? `${a.name}${a.detail ? ' — ' + a.detail : ''}` : a.name;
  return (verb ? verb + ': ' : '') + main + (a.type !== 'spotify' && a.detail ? ' (' + a.detail + ')' : '');
};
DC.activityHtml = u => {
  const a = u.activity;
  if (!a || !a.type || a.type === 'none' || !a.name) return '';
  return (ACTIVITY_ICON[a.type] || '') + ' ' + DC.esc(DC.activityText(u));
};

function guildHeaderMenu(x, y, g) {
  const me = DC.me();
  const items = [
    { label: 'Invite People', action: () => DC.openInviteModal(g.id) },
  ];
  if (DC.hasPerm(g.id, me.id, 'MANAGE_GUILD')) items.push({ label: 'Server Settings', action: () => DC.openGuildSettings(g.id) });
  if (DC.hasPerm(g.id, me.id, 'MANAGE_CHANNELS')) items.push(
    { label: 'Create Channel', action: () => DC.openCreateChannelModal(g.id) },
    { label: 'Create Category', action: async () => {
      const name = await DC.prompt({ title: 'Create Category', label: 'Category name', placeholder: 'New Category', confirmLabel: 'Create Category' });
      if (name) { DC.createChannel(g.id, name, 'category', null); DC.renderAll(); }
    }});
  items.push('---',
    { label: 'Notification Settings', action: () => DC.toast('Notifications are configured in User Settings') },
    { label: 'Edit Server Profile', action: async () => {
      const nick = await DC.prompt({ title: 'Edit Server Profile', label: 'Nickname', value: g.members[me.id]?.nick || '' });
      if (nick !== null) { g.members[me.id].nick = nick.trim() || null; DC.save(); DC.renderAll(); }
    }});
  if (g.ownerId !== me.id) items.push('---', { label: 'Leave Server', danger: true, action: async () => {
    if (await DC.confirm({ title: `Leave '${g.name}'`, text: 'Are you sure?', confirmLabel: 'Leave Server' })) { DC.leaveGuild(g.id); DC.nav({ view: 'friends', guildId: null }); }
  }});
  DC.ctxMenu(x, y, items);
}

/* channel list */
function renderChannelList(g) {
  const me = DC.me();
  const st = DC.state;
  const wrap = el('div', { class: 'sidebar-scroll' });
  // hide channels this member isn't allowed to view (per-channel role overrides)
  const chans = DC.guildChannels(g.id).filter(c => c.type === 'category' || DC.canViewChannel(c.id, me.id));
  const cats = chans.filter(c => c.type === 'category').sort((a,b) => a.position - b.position);
  const roots = chans.filter(c => c.type !== 'category' && (!c.parentId || !chans.find(p => p.id === c.parentId))).sort((a,b) => a.position - b.position);

  const renderChan = c => {
    const active = st.channelId === c.id;
    const unread = (c.type === 'text' || c.type === 'announcement') ? DC.unreadCount(c.id) : 0;
    const icon = c.type === 'voice' ? DC.I.volume : c.type === 'announcement' ? DC.I.megaphone : DC.I.hash;
    const muted = c.type !== 'voice' && DC.isChannelMuted(c.id);
    const row = el('div', { class: 'channel-row' + (active ? ' active' : '') + (unread ? ' unread' : '') },
      el('span', { class: 'ch-icon', html: icon }),
      el('span', { class: 'ch-name', text: c.name }),
      c.nsfw ? el('span', { class: 'nsfw-badge', text: 'NSFW', title: 'Age-restricted channel' }) : null,
      muted ? el('span', { html: DC.I.bell, title: 'Muted', style: 'width:14px;height:14px;color:var(--text-muted);flex-shrink:0;opacity:.7' }) : null);
    const actions = el('span', { class: 'ch-actions' });
    if (c.type !== 'voice') {
      const inv = el('button', { html: DC.I.people, onclick: e => { e.stopPropagation(); DC.openInviteModal(g.id); } });
      actions.append(inv);
    }
    if (DC.hasPerm(g.id, me.id, 'MANAGE_CHANNELS')) {
      const gear = el('button', { html: DC.I.settings, onclick: e => { e.stopPropagation(); DC.openChannelSettings(c.id); } });
      actions.append(gear);
    }
    row.append(actions);
    if (unread && c.type !== 'voice') row.append(el('span', { class: 'badge', text: unread }));
    row.onclick = () => {
      if (c.type === 'voice') { DC.voice.join(c.id); }
      else DC.nav({ view: 'channel', guildId: g.id, channelId: c.id });
    };
    row.oncontextmenu = e => {
      e.preventDefault();
      const items = [
        { label: 'Mark As Read', action: () => { DC.markRead(c.id); DC.save(); DC.renderAll(); } },
        c.type !== 'voice' ? (DC.isChannelMuted(c.id)
          ? { label: 'Unmute Channel', action: () => { DC.setChannelMuted(c.id, false); DC.renderAll(); DC.toast('Unmuted', 'success'); } }
          : { label: 'Mute Channel', action: () => DC.openMuteMenu?.(e, c.id, c.name) }) : null,
        { label: 'Copy Link', action: () => { navigator.clipboard?.writeText(`#${c.name}`); DC.toast('Copied'); } },
      ];
      if (DC.hasPerm(g.id, me.id, 'MANAGE_CHANNELS')) items.push('---',
        { label: 'Edit Channel', action: () => DC.openChannelSettings(c.id) },
        { label: 'Delete Channel', danger: true, action: async () => {
          if (await DC.confirm({ title: 'Delete Channel', text: `Are you sure you want to delete #${c.name}? This cannot be undone.`, confirmLabel: 'Delete Channel' })) {
            DC.deleteChannel(c.id);
            if (st.channelId === c.id) { const first = DC.guildChannels(g.id).find(x => x.type === 'text'); DC.nav({ channelId: first?.id || null }); }
            else DC.renderAll();
          }
        }});
      if (DC.getSettings().developerMode) items.push('---', { label: 'Copy Channel ID', action: () => { navigator.clipboard?.writeText(c.id); DC.toast('Copied channel ID'); } });
      DC.ctxMenu(e.clientX, e.clientY, items);
    };
    const nodes = [row];
    // voice users under voice channels
    if (c.type === 'voice') {
      const vs = DC.db.voiceStates[c.id] || {};
      const users = Object.keys(vs).filter(uid => DC.db.users[uid]);
      if (users.length) {
        const vu = el('div', { class: 'voice-users' });
        for (const uid of users) {
          const u = DC.db.users[uid];
          const state = vs[uid];
          const r = el('div', { class: 'voice-user', dataset: { voiceUser: uid } },
            DC.avatarEl(u, 24), el('span', { text: DC.displayNameIn(g.id, uid) }),
            el('span', { class: 'vu-icons', html: (state.muted ? DC.I.micOff : '') + (state.deafened ? DC.I.headphoneOff : '') }));
          r.onclick = e => DC.userPopout(u, r, { guildId: g.id });
          r.oncontextmenu = e => DC.userCtxMenu(e, u, { guildId: g.id });
          vu.append(r);
        }
        nodes.push(vu);
      }
    }
    return nodes;
  };

  roots.forEach(c => wrap.append(...renderChan(c)));
  for (const cat of cats) {
    const collapsed = st.collapsedCats[cat.id];
    const head = el('div', { class: 'category' + (collapsed ? ' collapsed' : '') },
      el('span', { class: 'caret', text: '▼' }), el('span', { text: cat.name }));
    if (DC.hasPerm(g.id, me.id, 'MANAGE_CHANNELS')) {
      const add = el('button', { class: 'add-btn', text: '+', onclick: e => { e.stopPropagation(); DC.openCreateChannelModal(g.id, cat.id); } });
      DC.tooltip(add, 'Create Channel', 'top');
      head.append(add);
    }
    head.onclick = () => { st.collapsedCats[cat.id] = !collapsed; renderSidebar(); };
    head.oncontextmenu = e => {
      e.preventDefault();
      if (!DC.hasPerm(g.id, me.id, 'MANAGE_CHANNELS')) return;
      DC.ctxMenu(e.clientX, e.clientY, [
        { label: 'Rename Category', action: async () => { const v = await DC.prompt({ title: 'Rename Category', value: cat.name }); if (v) { cat.name = v; DC.save(); DC.renderAll(); } } },
        { label: 'Delete Category', danger: true, action: () => { DC.deleteChannel(cat.id); DC.renderAll(); } },
      ]);
    };
    wrap.append(head);
    if (!collapsed) {
      chans.filter(c => c.parentId === cat.id).sort((a,b) => a.position - b.position)
        .forEach(c => wrap.append(...renderChan(c)));
    } else {
      // still show active/unread channels when collapsed (like Discord)
      chans.filter(c => c.parentId === cat.id && (c.id === st.channelId || DC.unreadCount(c.id) > 0))
        .forEach(c => wrap.append(...renderChan(c)));
    }
  }
  return wrap;
}

/* ---------- members panel ---------- */
function renderMembers() {
  const panel = document.getElementById('members');
  const st = DC.state;
  const savedTop = panel.scrollTop; // rebuilt on presence/typing/voice ticks — don't jump
  if (st.view !== 'channel' || !st.guildId || !DC.state.showMembers === false) {}
  if (st.view !== 'channel' || !st.guildId || st.hideMembers) { panel.classList.add('hidden'); return; }
  const g = DC.db.guilds[st.guildId];
  if (!g) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  panel.innerHTML = '';
  const members = Object.keys(g.members).filter(uid => DC.db.users[uid]);
  // group: hoisted roles → online → offline
  const groups = new Map();
  const hoisted = g.roles.filter(r => r.hoist).sort((a,b) => b.position - a.position);
  const placed = new Set();
  for (const r of hoisted) groups.set(r.id, []);
  groups.set('_online', []); groups.set('_offline', []);
  for (const uid of members) {
    const u = DC.db.users[uid];
    const status = DC.effectiveStatus(u);
    if (status === 'offline') { groups.get('_offline').push(uid); continue; }
    const hr = hoisted.find(r => g.members[uid].roles.includes(r.id));
    if (hr) groups.get(hr.id).push(uid);
    else groups.get('_online').push(uid);
  }
  const label = k => k === '_online' ? 'Online' : k === '_offline' ? 'Offline' : g.roles.find(r => r.id === k)?.name || k;
  for (const [key, uids] of groups) {
    if (!uids.length) continue;
    uids.sort((a,b) => DC.displayNameIn(g.id, a).localeCompare(DC.displayNameIn(g.id, b)));
    panel.append(el('div', { class: 'role-head', text: `${label(key)} — ${uids.length}` }));
    for (const uid of uids) {
      const u = DC.db.users[uid];
      const color = DC.topRoleColor(g.id, uid);
      const row = el('div', { class: 'member-row' + (key === '_offline' ? ' offline' : '') },
        DC.avatarEl(u, 32, { status: true }),
        el('div', { style: 'min-width:0;flex:1' },
          el('div', { class: 'm-name', html: DC.colorName(DC.displayNameIn(g.id, uid)), style: color ? `color:${color}` : '' },
            u.bot ? el('span', { class: 'bot-tag', text: 'BOT', style: 'margin-left:4px' }) : null),
          DC.statusText(u) ? el('span', { class: 'm-sub', html: DC.statusHtml(u) }) : null,
          DC.activityText(u) ? el('span', { class: 'm-sub activity', html: DC.activityHtml(u) }) : null),
        (g.members[uid]?.timeoutUntil > Date.now()) ? el('span', { class: 'timeout-badge', html: DC.I.clock, title: `Timed out until ${DC.fmtFull(g.members[uid].timeoutUntil)}` }) : null,
        g.ownerId === uid ? el('span', { class: 'crown', html: DC.I.crown, title: 'Server Owner' }) : null);
      row.onclick = () => DC.userPopout(u, row, { guildId: g.id });
      row.oncontextmenu = e => DC.userCtxMenu(e, u, { guildId: g.id });
      panel.append(row);
    }
  }
  if (savedTop) panel.scrollTop = savedTop;
}
DC.renderMembers = renderMembers;

})();
