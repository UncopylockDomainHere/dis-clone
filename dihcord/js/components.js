/* ===== components.js — tooltip, context menu, modal, toast, avatar, popout ===== */
(() => {
const { el, esc } = DC;

/* ---------- tooltip ---------- */
let tipEl = null;

function removeTooltip() {
  if (tipEl) {
    tipEl.remove();
    tipEl = null;
  }
}

DC.tooltip = (node, text, side = 'right') => {
  node.addEventListener('mouseenter', () => {
    removeTooltip();

    const t = typeof text === 'function' ? text() : text;
    if (!t) return;

    tipEl = el('div', { id: 'tooltip', text: t });
    document.body.append(tipEl);

    const r = node.getBoundingClientRect();
    const tr = tipEl.getBoundingClientRect();

    let x, y;

    if (side === 'right') {
      x = r.right + 8;
      y = r.top + r.height / 2 - tr.height / 2;
    } else if (side === 'left') {
      x = r.left - tr.width - 8;
      y = r.top + r.height / 2 - tr.height / 2;
    } else if (side === 'top') {
      x = r.left + r.width / 2 - tr.width / 2;
      y = r.top - tr.height - 8;
    } else {
      x = r.left + r.width / 2 - tr.width / 2;
      y = r.bottom + 8;
    }

    tipEl.style.left = Math.max(4, Math.min(x, innerWidth - tr.width - 4)) + "px";
    tipEl.style.top = Math.max(4, y) + "px";
  });

  node.addEventListener("mouseleave", removeTooltip);
  node.addEventListener("pointerleave", removeTooltip);
  node.addEventListener("blur", removeTooltip);
};

document.addEventListener("pointerdown", removeTooltip);
document.addEventListener("scroll", removeTooltip, true);
window.addEventListener("blur", removeTooltip);

/* ---------- toast ---------- */
DC.toast = (msg, type = '') => {
  let root = document.getElementById('toasts');
  if (!root) { root = el('div', { id: 'toasts' }); document.body.append(root); }
  const t = el('div', { class: 'toast ' + type, text: msg });
  root.append(t);
  setTimeout(() => { t.style.opacity = 0; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, 2600);
};

/* ---------- layers (click-away) ---------- */
DC.closeLayers = () => document.querySelectorAll('.layer').forEach(n => n.remove());
DC.openLayer = (content, { onClose } = {}) => {
  DC.closeLayers();
  const layer = el('div', { class: 'layer' });
  layer.addEventListener('mousedown', e => { if (e.target === layer) { layer.remove(); onClose?.(); } });
  layer.addEventListener('contextmenu', e => { if (e.target === layer) { e.preventDefault(); layer.remove(); } });
  layer.append(content);
  document.body.append(layer);
  // if a modal/settings screen is open, float this layer above it so pickers
  // and context menus opened from inside a modal stay clickable
  if (document.querySelector('.modal-layer, .settings-screen')) layer.style.zIndex = 2600;
  return layer;
};

/* ---------- context menu ---------- */
DC.ctxMenu = (x, y, items) => {
  const menu = el('div', { class: 'ctx-menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '---') { menu.append(el('div', { class: 'ctx-sep' })); continue; }
    if (it.custom) { menu.append(it.custom); continue; } // raw element row (e.g. a volume slider) instead of a clickable button
    const btn = el('button', { class: 'ctx-item' + (it.danger ? ' danger' : '') },
      it.htmlLabel ? el('span', { html: it.htmlLabel, style: 'display:flex;align-items:center' }) : el('span', { text: it.label }),
      it.hint ? el('small', { text: it.hint }) : null);
    btn.addEventListener('click', () => { DC.closeLayers(); it.action?.(); });
    menu.append(btn);
  }
  DC.openLayer(menu);
  menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 8) + 'px';
};

/* ---------- modal ---------- */
DC.modal = ({ title, sub, body, footer, wide, onClose }) => {
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'modal' + (wide ? ' wide' : '') });
  if (title) box.append(el('div', { class: 'modal-head' }, el('h2', { text: title }), sub ? el('p', { text: sub }) : null));
  const bodyEl = el('div', { class: 'modal-body' });
  if (body) bodyEl.append(body);
  box.append(bodyEl);
  if (footer) box.append(el('div', { class: 'modal-foot' }, footer));
  layer.append(box);
  const close = () => { layer.remove(); document.removeEventListener('keydown', escH); onClose?.(); };
  const escH = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escH);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
  document.body.append(layer);
  return { layer, box, bodyEl, close };
};
DC.confirm = ({ title, text, confirmLabel = 'Confirm', danger = true }) => new Promise(res => {
  // guard so closing (which fires onClose) can't override an explicit choice
  let answered = false;
  const done = v => { if (answered) return; answered = true; res(v); };
  const cancel = el('button', { class: 'btn ghost', text: 'Cancel' });
  const ok = el('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), text: confirmLabel });
  const m = DC.modal({ title, body: el('p', { text, style: 'color:var(--text-normal);font-size:15px' }), footer: [cancel, ok], onClose: () => done(false) });
  cancel.onclick = () => { done(false); m.close(); };
  ok.onclick = () => { done(true); m.close(); };
});
DC.prompt = ({ title, sub, label, value = '', placeholder = '', confirmLabel = 'Save' }) => new Promise(res => {
  let answered = false;
  const done = v => { if (answered) return; answered = true; res(v); };
  const input = el('input', { type: 'text', value, placeholder });
  const cancel = el('button', { class: 'btn ghost', text: 'Cancel' });
  const ok = el('button', { class: 'btn primary', text: confirmLabel });
  const m = DC.modal({ title, sub, body: el('div', {}, label ? el('label', { text: label }) : null, input), footer: [cancel, ok], onClose: () => done(null) });
  input.focus(); input.select();
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { done(input.value); m.close(); } });
  cancel.onclick = () => { done(null); m.close(); };
  ok.onclick = () => { done(input.value); m.close(); };
});

/* ---------- avatar ---------- */
DC.avatarEl = (user, size = 32, { status = false, guildId = null } = {}) => {
  const a = el('div', { class: `avatar sz-${size}` });
  if (!user) { a.style.background = '#5865f2'; a.textContent = '?'; return a; }
  if (user.avatar) a.style.backgroundImage = `url(${user.avatar})`;
  else { a.style.background = user.avatarColor || DC.avColor(user.id); a.textContent = (user.displayName || user.username || '?')[0].toUpperCase(); }
  if (status) {
    const st = DC.effectiveStatus(user);
    a.append(el('span', { class: 'status-dot status-' + st }));
  }
  return a;
};
DC.effectiveStatus = user => {
  if (!user) return 'offline';
  if (user.bot) return 'online';
  // real accounts are "online" only while a tab with them logged in is alive
  const st = user.status || 'online';
  if (st === 'invisible') return 'offline';
  if (user.email && !DC.presenceAlive(user.id)) return 'offline';
  return st;
};
/* presence heartbeat: each tab stamps its user; others read it */
DC.presenceAlive = uid => {
  const beat = DC.db.presence && DC.db.presence[uid];
  return beat && Date.now() - beat < 15000;
};
DC.heartbeat = () => {
  const uid = DC.session.userId; if (!uid) return;
  DC.db.presence = DC.db.presence || {};
  DC.db.presence[uid] = Date.now();
  // expire custom status
  const me = DC.db.users[uid];
  if (me?.customStatusExpires && Date.now() > me.customStatusExpires) {
    me.customStatus = ''; me.customStatusEmoji = ''; me.customStatusExpires = 0;
  }
  DC.save();
};

/* ---------- badges ---------- */
DC.userBadges = user => {
  const badges = [];
  if (user.bot) badges.push([DC.I.shield, 'Verified Bot']);
  if (Object.values(DC.db.guilds).some(g => g.ownerId === user.id)) badges.push([DC.I.crown, 'Server Owner']);
  if (user.nitro) badges.push([DC.I.rocket, 'Nitro Subscriber']);
  if (Date.now() - (user.createdAt || 0) > 300 * 86400000) badges.push([DC.I.gem, 'Early Supporter']);
  if (!user.email && !user.bot) badges.push([DC.I.wrench, 'Clone Developer']);
  if ((user.about || '').length > 100) badges.push([DC.I.edit, 'Novelist (long About Me)']);
  return badges;
};

/* ---------- full profile modal ---------- */
DC.openFullProfile = (user, { guildId } = {}) => {
  DC.closeLayers();
  const me = DC.me();
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'profile-modal' });
  layer.append(box);
  const close = () => { layer.remove(); document.removeEventListener('keydown', escH); };
  const escH = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escH);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
  document.body.append(layer);

  // accent color drives the whole look: banner (when no image), avatar ring, tint
  const accent = user.accentColor || user.bannerColor || DC.avColor(user.id + 'b');
  const darken = c => /^#([0-9a-f]{6})$/i.test(c) ? '#' + c.slice(1).match(/../g).map(h => Math.max(0, parseInt(h,16)-40).toString(16).padStart(2,'0')).join('') : c;
  const bannerStyle = user.banner
    ? `background-image:url(${user.banner})`
    : `background:linear-gradient(135deg, ${accent}, ${darken(accent)})`;
  box.style.setProperty('--accent', accent);
  box.append(el('div', { class: 'pm-banner', style: bannerStyle }));

  const avatarRow = el('div', { class: 'pm-avatar-row' });
  const avWrap = el('div', { class: 'pm-avatar' }, DC.avatarEl(user, 80, { status: true }));
  avWrap.style.background = accent;   // accent ring around the avatar
  avatarRow.append(avWrap);
  const rightSide = el('div', { style: 'display:flex;align-items:center;gap:8px' });
  const badges = DC.userBadges(user);
  if (badges.length) {
    const bWrap = el('div', { class: 'pm-badges' });
    for (const [ico, tip] of badges) { const b = el('span', { class: 'pm-badge', html: ico }); DC.tooltip(b, tip, 'top'); bWrap.append(b); }
    rightSide.append(bWrap);
  }
  const actions = el('div', { class: 'pm-actions' });
  if (user.id !== me.id && !user.bot) {
    const rel = DC.rel(me.id, user.id);
    if (rel !== 'friend' && rel !== 'pending_out' && rel !== 'blocked')
      actions.append(el('button', { class: 'btn success', text: rel === 'pending_in' ? 'Accept Request' : 'Add Friend', onclick: () => { DC.setRel(me.id, user.id, rel === 'pending_in' ? 'friend' : 'request'); DC.toast(rel === 'pending_in' ? 'Friend added!' : 'Friend request sent', 'success'); close(); DC.renderAll(); } }));
    actions.append(el('button', { class: 'btn primary', text: 'Message', onclick: () => { const dm = DC.getDM(user.id); close(); DC.nav({ view: 'dm', dmId: dm.id }); } }));
  } else if (user.id === me.id) {
    actions.append(el('button', { class: 'btn primary', text: 'Edit Profile', onclick: () => { close(); DC.openUserSettings('Profiles'); } }));
  }
  rightSide.append(actions);
  avatarRow.append(rightSide);
  box.append(avatarRow);

  const body = el('div', { class: 'pm-body scroller' });
  const card = el('div', { class: 'pm-card' });
  card.style.borderTop = `3px solid ${accent}`;
  card.append(el('h1', { html: DC.colorName(DC.displayNameIn(guildId, user.id)) }));
  card.append(el('div', { class: 'pm-tag' }, user.username,
    user.bot ? el('span', { class: 'bot-tag', html: '✓ BOT', style: 'margin-left:6px' }) : null));
  if (user.pronouns) card.append(el('div', { class: 'pm-pronouns', text: user.pronouns }));
  if (user.customStatus) card.append(el('div', { style: 'font-size:14px;margin-top:6px', text: user.customStatus }));
  if (DC.activityText(user)) card.append(el('div', { style: 'font-size:14px;margin-top:4px;color:var(--text-muted)', html: DC.activityHtml(user) }));

  const tabs = el('div', { class: 'pm-tabs' });
  const content = el('div', {});
  card.append(tabs, content);

  const mutualGuilds = Object.values(DC.db.guilds).filter(g => g.members[user.id] && g.members[me.id]);
  const myRels = DC.db.relationships[me.id] || {};
  const theirRels = DC.db.relationships[user.id] || {};
  const mutualFriends = Object.keys(myRels).filter(id => myRels[id] === 'friend' && theirRels[id] === 'friend' && DC.db.users[id]);

  const tabDefs = [
    ['About Me', () => {
      const c = el('div', {});
      if (user.about) c.append(el('div', { class: 'pm-section' }, el('h4', { text: 'About Me' }), el('p', { text: user.about })));
      const since = el('div', { class: 'pm-section' }, el('h4', { text: 'Member Since' }));
      const sinceRow = el('div', { class: 'pm-since' },
        el('span', { style: 'display:inline-flex;align-items:center;gap:6px' }, el('span', { html: DC.I.chat, style: 'color:var(--text-muted)' }), DC.fmtDate(user.createdAt)));
      if (guildId && DC.db.guilds[guildId]?.members[user.id]) {
        sinceRow.append(el('span', { class: 'dot-sep' }),
          el('span', { style: 'display:inline-flex;align-items:center;gap:6px' }, el('span', { html: DC.I.home, style: 'color:var(--text-muted)' }), DC.fmtDate(DC.db.guilds[guildId].members[user.id].joinedAt)));
      }
      since.append(sinceRow);
      c.append(since);
      if (guildId) {
        const g = DC.db.guilds[guildId];
        const roles = DC.memberRoles(g, user.id).filter(r => r.id !== 'r_everyone');
        if (roles.length) {
          const rw = el('div', {});
          roles.forEach(r => rw.append(el('span', { class: 'role-chip' }, el('i', { style: `background:${r.color}` }), r.name)));
          c.append(el('div', { class: 'pm-section' }, el('h4', { text: 'Roles' }), rw));
        }
      }
      const noteKey = DC.db.notes[me.id] = DC.db.notes[me.id] || {};
      const note = el('input', { type: 'text', placeholder: 'Click to add a note', value: noteKey[user.id] || '', style: 'width:100%;height:32px;font-size:13px;background:var(--bg-secondary);padding:6px;border-radius:4px' });
      note.addEventListener('change', () => { noteKey[user.id] = note.value; DC.save(); });
      c.append(el('div', { class: 'pm-section' }, el('h4', { text: 'Note' }), note));
      return c;
    }],
    [`Mutual Servers — ${mutualGuilds.length}`, () => {
      const c = el('div', { style: 'margin-top:8px' });
      if (!mutualGuilds.length) c.append(el('p', { style: 'color:var(--text-muted);font-size:14px;padding:16px;text-align:center', text: 'No servers in common.' }));
      for (const g of mutualGuilds) {
        const r = el('div', { class: 'pm-mutual-row' },
          el('span', { class: 'gi' }, g.icon ? el('img', { src: g.icon, loading: 'lazy', decoding: 'async' }) : (g.iconEmoji || g.name[0])),
          el('div', {}, el('strong', { text: g.name }), el('small', { text: g.ownerId === user.id ? 'Owner' : 'Member' })));
        r.onclick = () => { close(); const first = DC.guildChannels(g.id).find(c => c.type === 'text'); DC.nav({ view: 'channel', guildId: g.id, channelId: first?.id }); };
        c.append(r);
      }
      return c;
    }],
    [`Mutual Friends — ${mutualFriends.length}`, () => {
      const c = el('div', { style: 'margin-top:8px' });
      if (!mutualFriends.length) c.append(el('p', { style: 'color:var(--text-muted);font-size:14px;padding:16px;text-align:center', text: 'No friends in common.' }));
      for (const id of mutualFriends) {
        const u = DC.db.users[id];
        const r = el('div', { class: 'pm-mutual-row' }, DC.avatarEl(u, 32, { status: true }),
          el('div', {}, el('strong', { text: u.displayName }), el('small', { text: u.username })));
        r.onclick = () => { close(); DC.openFullProfile(u, { guildId }); };
        c.append(r);
      }
      return c;
    }],
  ];
  let activeTab = null;
  tabDefs.forEach(([label, render], i) => {
    const b = el('button', { text: label });
    b.onclick = () => { activeTab?.classList.remove('active'); activeTab = b; b.classList.add('active'); content.innerHTML = ''; content.append(render()); };
    tabs.append(b);
    if (i === 0) setTimeout(() => b.click(), 0);
  });

  body.append(card);
  if (user.id !== me.id && !user.bot) {
    const input = el('input', { placeholder: `Message @${user.displayName}` });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && input.value.trim()) {
        const dm = DC.getDM(user.id);
        DC.db.messages[dm.id].push({ id: DC.uid(), channelId: dm.id, authorId: me.id, content: input.value.trim(), ts: Date.now(), reactions: {}, attachments: [] });
        dm.lastMsgTs = Date.now(); DC.save();
        close(); DC.nav({ view: 'dm', dmId: dm.id });
      }
    });
    body.append(el('div', { class: 'pm-msg-row' }, input));
  }
  box.append(body);
};

/* ---------- user popout ---------- */
DC.userPopout = (user, anchor, { guildId } = {}) => {
  const me = DC.me();
  const pop = el('div', { class: 'user-popout' });
  const bannerColor = user.banner ? '' : (user.bannerColor || DC.avColor(user.id + 'b'));
  const banner = el('div', { class: 'po-banner', style: user.banner ? `background:url(${user.banner}) center/cover` : `background:${bannerColor}` });
  const avatarWrap = el('div', { class: 'po-avatar', style: 'background:var(--bg-floating)' }, DC.avatarEl(user, 80, { status: true }));
  const body = el('div', { class: 'po-body' });
  const card = el('div', { class: 'po-card' });
  const nameRow = el('h2', { text: DC.displayNameIn(guildId, user.id) });
  if (user.bot) nameRow.append(el('span', { class: 'bot-tag', text: 'BOT', style: 'margin-left:6px;vertical-align:3px' }));
  card.append(nameRow, el('div', { class: 'po-tag', text: user.username }));
  const badges = DC.userBadges(user);
  if (badges.length) {
    const bWrap = el('div', { class: 'pm-badges', style: 'margin:6px 0 0' });
    for (const [ico, tip] of badges) { const b = el('span', { class: 'pm-badge', html: ico }); DC.tooltip(b, tip, 'top'); bWrap.append(b); }
    card.append(bWrap);
  }
  if (user.pronouns) card.append(el('div', { class: 'po-tag', text: user.pronouns, style: 'font-size:12px' }));
  if (user.customStatus) card.append(el('div', { class: 'po-section' }, el('p', { text: user.customStatus })));
  if (DC.activityText(user)) card.append(el('div', { class: 'po-section activity' }, el('p', { html: DC.activityHtml(user) })));
  if (user.about) card.append(el('div', { class: 'po-section' }, el('h4', { text: 'About Me' }), el('p', { text: user.about })));
  card.append(el('div', { class: 'po-section' }, el('h4', { text: 'Member Since' }), el('p', { text: DC.fmtDate(user.createdAt) })));

  if (guildId) {
    const g = DC.db.guilds[guildId];
    const roles = DC.memberRoles(g, user.id).filter(r => r.id !== 'r_everyone');
    const roleWrap = el('div', {});
    roles.forEach(r => roleWrap.append(el('span', { class: 'role-chip' }, el('i', { style: `background:${r.color}` }), r.name)));
    const addRole = el('span', { class: 'role-chip', text: '+', style: 'cursor:pointer' });
    addRole.onclick = e => {
      e.stopPropagation();
      if (!DC.hasPerm(guildId, me.id, 'MANAGE_ROLES')) return DC.toast('You need Manage Roles permission.', 'error');
      const opts = g.roles.filter(r => r.id !== 'r_everyone').map(r => ({
        label: (g.members[user.id].roles.includes(r.id) ? '✓ ' : '') + r.name,
        action: () => {
          const mem = g.members[user.id];
          const i = mem.roles.indexOf(r.id);
          if (i >= 0) mem.roles.splice(i, 1); else mem.roles.push(r.id);
          DC.audit(guildId, `updated roles for ${user.displayName}`);
          DC.save(); DC.renderAll();
        },
      }));
      DC.ctxMenu(e.clientX, e.clientY, opts.length ? opts : [{ label: 'No roles yet', action: () => {} }]);
    };
    card.append(el('div', { class: 'po-section' }, el('h4', { text: roles.length ? 'Roles' : 'No Roles' }), roleWrap, addRole));
    // mutual servers
    const mutual = Object.values(DC.db.guilds).filter(gg => gg.members[user.id] && gg.members[me.id] && gg.id !== guildId);
    if (mutual.length) card.append(el('div', { class: 'po-section' }, el('h4', { text: `${mutual.length} Mutual Server${mutual.length>1?'s':''}` })));
  }
  // note
  const noteKey = DC.db.notes[me.id] = DC.db.notes[me.id] || {};
  const note = el('input', { type: 'text', placeholder: 'Click to add a note', value: noteKey[user.id] || '', style: 'width:100%;height:28px;margin-top:8px;font-size:12px;background:transparent;padding:4px' });
  note.addEventListener('change', () => { noteKey[user.id] = note.value; DC.save(); });
  card.append(el('div', { class: 'po-section' }, el('h4', { text: 'Note' }), note));
  const vfp = el('button', { class: 'po-view-profile', text: 'View Full Profile' });
  vfp.onclick = () => DC.openFullProfile(user, { guildId });
  card.append(vfp);

  if (user.id !== me.id && !user.bot) {
    const msgBox = el('div', { class: 'po-msg-box' });
    const input = el('input', { placeholder: `Message @${user.displayName}` });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && input.value.trim()) {
        const dm = DC.getDM(user.id);
        const saveMe = input.value.trim(); input.value = '';
        const prev = DC.session.userId; // send as me
        DC.db.messages[dm.id].push({ id: DC.uid(), channelId: dm.id, authorId: prev, content: saveMe, ts: Date.now(), reactions: {}, attachments: [] });
        dm.lastMsgTs = Date.now(); DC.save();
        DC.closeLayers();
        DC.nav({ view: 'dm', dmId: dm.id });
      }
    });
    msgBox.append(input);
    card.append(msgBox);
  }
  body.append(card);
  pop.append(banner, avatarWrap, body);
  DC.openLayer(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.min(Math.max(8, r.right + 8), innerWidth - 310) + 'px';
  requestAnimationFrame(() => {
    pop.style.top = Math.max(8, Math.min(r.top, innerHeight - pop.offsetHeight - 8)) + 'px';
  });
  pop.style.top = Math.max(8, Math.min(r.top, innerHeight - 420)) + 'px';
};

/* context menu for a user */
DC.userCtxMenu = (e, user, { guildId } = {}) => {
  e.preventDefault(); e.stopPropagation();
  const me = DC.me();
  const s = DC.getSettings();
  const items = [];
  items.push({ label: 'Profile', action: () => DC.userPopout(user, e.target) });
  if (user.id !== me.id && !user.bot) {
    items.push({ label: 'Message', action: () => { const dm = DC.getDM(user.id); DC.nav({ view: 'dm', dmId: dm.id }); } });
    const rel = DC.rel(me.id, user.id);
    if (rel === 'friend') items.push({ label: 'Remove Friend', danger: true, action: () => { DC.setRel(me.id, user.id, null); DC.toast('Friend removed'); DC.renderAll(); } });
    else if (rel === 'pending_out') items.push({ label: 'Cancel Friend Request', action: () => { DC.setRel(me.id, user.id, null); DC.renderAll(); } });
    else if (rel === 'pending_in') items.push({ label: 'Accept Friend Request', action: () => { DC.setRel(me.id, user.id, 'friend'); DC.toast('Friend added!', 'success'); DC.renderAll(); } });
    else if (rel !== 'blocked') items.push({ label: 'Add Friend', action: () => { DC.setRel(me.id, user.id, 'request'); DC.toast('Friend request sent', 'success'); DC.renderAll(); } });
    items.push('---');
    if (rel === 'blocked') items.push({ label: 'Unblock', action: () => { DC.setRel(me.id, user.id, null); DC.renderAll(); } });
    else items.push({ label: 'Block', danger: true, action: () => { DC.setRel(me.id, user.id, 'block'); DC.toast('Blocked'); DC.renderAll(); } });
  }
  if (guildId) {
    const g = DC.db.guilds[guildId];
    items.push('---');
    if (user.id === me.id || DC.hasPerm(guildId, me.id, 'MANAGE_NICKNAMES')) {
      items.push({ label: 'Change Nickname', action: async () => {
        const nick = await DC.prompt({ title: 'Change Nickname', label: 'Nickname', value: g.members[user.id]?.nick || '' });
        if (nick !== null) { g.members[user.id].nick = nick.trim() || null; DC.save(); DC.renderAll(); }
      }});
    }
    if (user.id !== me.id && user.id !== g.ownerId) {
      if (DC.hasPerm(guildId, me.id, 'KICK_MEMBERS')) items.push({ label: `Kick ${user.displayName}`, danger: true, action: async () => {
        if (await DC.confirm({ title: `Kick ${user.displayName}`, text: `Are you sure you want to kick ${user.displayName} from the server?`, confirmLabel: 'Kick' })) { DC.kickMember(guildId, user.id); DC.renderAll(); }
      }});
      if (DC.hasPerm(guildId, me.id, 'BAN_MEMBERS')) items.push({ label: `Ban ${user.displayName}`, danger: true, action: async () => {
        if (await DC.confirm({ title: `Ban ${user.displayName}`, text: `They won't be able to rejoin unless unbanned.`, confirmLabel: 'Ban' })) { DC.banMember(guildId, user.id); DC.renderAll(); }
      }});
      if (DC.hasPerm(guildId, me.id, 'MODERATE_MEMBERS')) {
        const mem = g.members[user.id];
        if (mem?.timeoutUntil && mem.timeoutUntil > Date.now()) {
          items.push({ label: 'Remove Timeout', action: () => { mem.timeoutUntil = null; DC.save(); DC.renderAll(); DC.toast(`Timeout removed for ${user.displayName}`, 'success'); } });
        } else {
          items.push({ label: 'Timeout Member', danger: true, action: () => {
            const durations = [['60 Seconds', 60e3], ['5 Minutes', 5 * 60e3], ['10 Minutes', 10 * 60e3], ['1 Hour', 3600e3], ['1 Day', 86400e3], ['1 Week', 7 * 86400e3]];
            DC.ctxMenu(e.clientX, e.clientY, durations.map(([label, ms]) => ({ label, action: () => {
              g.members[user.id].timeoutUntil = Date.now() + ms;
              DC.save(); DC.renderAll();
              DC.audit?.(guildId, `timed out ${user.displayName} for ${label}`);
              DC.toast(`${user.displayName} timed out for ${label}`, 'success');
            }})));
          }});
        }
      }
    }
  }
  if (s.developerMode) { items.push('---', { label: 'Copy User ID', action: () => { navigator.clipboard?.writeText(user.id); DC.toast('Copied user ID'); } }); }
  DC.ctxMenu(e.clientX, e.clientY, items);
};
})();
