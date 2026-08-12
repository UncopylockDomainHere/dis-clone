/* ===== settings.js — user settings & server settings screens ===== */
(() => {
const { el, esc } = DC;

function settingsShell(navSections, initialPage, { onClose } = {}) {
  const screen = el('div', { class: 'settings-screen' });
  const navInner = el('div', { class: 'settings-nav-inner' });
  const nav = el('div', { class: 'settings-nav' }, navInner);
  const contentWrap = el('div', { class: 'settings-content' });
  // mobile only (see CSS): nav and content can't fit side by side on a phone
  // width, so below that breakpoint they're full-screen panes toggled by
  // this button instead of both being squeezed into the same row.
  const backBtn = el('button', { class: 'settings-back-btn', html: '‹ Back', onclick: () => screen.classList.remove('showing-content') });
  const page = el('div', { class: 'settings-page scroller' });
  const closeCol = el('div', { class: 'settings-close' },
    el('button', { text: '✕', onclick: () => close() }), el('small', { text: 'ESC' }));
  contentWrap.append(backBtn, page, closeCol);
  // floating Save button — flushes any pending change to the backend immediately
  const saveBtn = el('button', { class: 'settings-save-btn', text: 'Save Changes' });
  saveBtn.onclick = async () => {
    saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
    await DC.saveNow();
    saveBtn.textContent = 'Saved ✓';
    setTimeout(() => { saveBtn.textContent = 'Save Changes'; saveBtn.disabled = false; }, 1200);
  };
  screen.append(nav, contentWrap, saveBtn);
  let activeBtn = null;
  const show = (key, render) => {
    page.innerHTML = '';
    render(page);
  };
  for (const section of navSections) {
    if (section.title) navInner.append(el('h3', { text: section.title }));
    for (const item of section.items) {
      if (item === '---') { navInner.append(el('div', { class: 'sep' })); continue; }
      const b = el('button', { text: item.label, class: item.danger ? 'danger' : '' });
      if (item.danger) b.style.color = 'var(--red)';
      b.onclick = () => {
        if (item.action) return item.action();
        activeBtn?.classList.remove('active');
        activeBtn = b; b.classList.add('active');
        show(item.label, item.render);
        screen.classList.add('showing-content'); // mobile: slide to the content pane
      };
      item._btn = b;
      navInner.append(b);
    }
  }
  const close = () => { DC.saveNow(); screen.remove(); document.removeEventListener('keydown', escH); onClose?.(); DC.renderAll(); };
  const escH = e => { if (e.key === 'Escape' && !document.querySelector('.modal-layer,.layer')) close(); };
  document.addEventListener('keydown', escH);
  document.body.append(screen);
  // open initial
  for (const s of navSections) for (const it of s.items) if (it.label === initialPage) { it._btn.click(); return { close }; }
  return { close };
}

/* a cropper returns a dataURL; keep small ones inline, host larger ones */
async function inlineOrUpload(dataUrl) {
  if (dataUrl.length < 180 * 1024) return dataUrl; // ~130 KB decoded — fine inline
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const result = await DC.uploadFile(new File([blob], 'sticker.png', { type: blob.type || 'image/png' }));
    return result ? result.url : dataUrl;
  } catch { return dataUrl; }
}

const switchRow = (label, desc, get, set) => {
  const sw = el('div', { class: 'switch' + (get() ? ' on' : '') });
  sw.onclick = () => { set(!get()); sw.classList.toggle('on', get()); };
  return el('div', { class: 'switch-row' },
    el('div', { class: 'sw-meta' }, el('strong', { text: label }), desc ? el('small', { text: desc }) : null), sw);
};

/* ============ USER SETTINGS ============ */
DC.openUserSettings = (initial = 'My Account') => {
  const me = DC.me();
  const s = DC.getSettings();

  const pages = [
    { title: 'User Settings', items: [
      { label: 'My Account', render: page => {
        page.append(el('h1', { text: 'My Account' }));
        const card = el('div', { class: 'acct-card' });
        card.append(el('div', { class: 'acct-banner', style: `background:${me.bannerColor || '#5865f2'}` }));
        const rowTop = el('div', { class: 'acct-row', style: 'margin-top:-40px' },
          el('div', { style: 'display:flex;align-items:center;gap:12px' },
            el('div', { style: 'border:6px solid var(--bg-secondary);border-radius:50%;background:var(--bg-secondary)' }, DC.avatarEl(me, 80, { status: true })),
            el('strong', { style: 'font-size:20px;color:var(--header-primary)', text: me.displayName })),
          el('button', { class: 'btn primary', text: 'Edit User Profile', onclick: () => DC.openUserSettings('Profiles') }));
        card.append(rowTop);
        const inner = el('div', { class: 'acct-inner' });
        const field = (lbl, val, editFn) => {
          const valEl = el('div', { class: 'val', text: val });
          inner.append(el('div', { class: 'acct-row' },
            el('div', {}, el('div', { class: 'lbl', text: lbl }), valEl),
            editFn ? el('button', { class: 'btn secondary', text: 'Edit', onclick: () => editFn(valEl) }) : null));
          return valEl;
        };
        const nameTop = rowTop.querySelector('strong');
        field('Display Name', me.displayName, async valEl => {
          const v = await DC.prompt({ title: 'Change Display Name', sub: 'This is how your name appears to everyone.', label: 'Display Name', value: me.displayName, confirmLabel: 'Save' });
          if (v === null) return;
          me.displayName = v.trim() || me.username;
          DC.save(); DC.renderAll();
          valEl.textContent = me.displayName; nameTop.textContent = me.displayName;
          DC.toast('Display name updated', 'success');
        });
        field('Username', me.username, async valEl => {
          const v = await DC.prompt({ title: 'Change Username', sub: 'Usernames are unique — if someone already has it, you cannot use it.', label: 'Username', value: me.username, confirmLabel: 'Save' });
          if (v === null || v.trim().toLowerCase() === me.username) return;
          try {
            DC.changeUsername(v);
            DC.save(); DC.renderAll();
            valEl.textContent = me.username;
            DC.toast('Username updated', 'success');
          } catch (e) { DC.toast(e.message, 'error'); }
        });
        field('Email', me.email ? me.email.replace(/^(..).*(@.*)$/, '$1••••••$2') : '—');
        card.append(inner);
        page.append(card);
        page.append(el('h2', { text: 'Password and Authentication' }));
        page.append(el('button', { class: 'btn primary', text: 'Change Password', onclick: async () => {
          const cur = await DC.prompt({ title: 'Change Password', label: 'Current password' });
          if (cur === null) return;
          const nw = await DC.prompt({ title: 'Change Password', label: 'New password' });
          if (!nw) return;
          if (nw.length < 6) return DC.toast('Password must be at least 6 characters', 'error');
          try { await DC.changePassword(cur, nw); DC.toast('Password changed', 'success'); }
          catch (e) { DC.toast(e.message, 'error'); }
        }}));
        page.append(el('h2', { text: 'Account Removal' }));
        page.append(el('button', { class: 'btn danger', text: 'Delete Account', onclick: async () => {
          if (await DC.confirm({ title: 'Delete Account', text: 'This will permanently delete your account and log you out. Your messages remain (as "Deleted User").', confirmLabel: 'Delete Account' })) {
            await DC.deleteAccount();
            await DC.session.logout(); location.replace(location.origin + location.pathname);
          }
        }}));
      }},
      { label: 'Profiles', render: page => {
        page.append(el('h1', { text: 'Profiles' }));
        const lbl = t => el('label', { text: t, style: 'display:block;font-size:12px;font-weight:700;text-transform:uppercase;color:var(--header-secondary);margin:16px 0 6px' });
        const dn = el('input', { type: 'text', value: me.displayName, maxlength: 32, style: 'width:100%;height:40px;padding:8px' });
        dn.onchange = () => { me.displayName = dn.value.trim() || me.username; DC.save(); };
        const pn = el('input', { type: 'text', value: me.pronouns || '', placeholder: 'e.g. they/them', maxlength: 40, style: 'width:100%;height:40px;padding:8px' });
        // save without re-rendering (re-rendering would steal focus mid-typing)
        pn.oninput = () => { me.pronouns = pn.value.trim(); DC.save(); };
        const about = el('textarea', { maxlength: 190, style: 'width:100%;min-height:100px;padding:8px;resize:vertical' });
        about.value = me.about || '';
        about.onchange = () => { me.about = about.value; DC.save(); };
        // avatar upload (with circular crop)
        const avFile = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
        avFile.onchange = async () => {
          const f = avFile.files[0]; if (!f) return;
          avFile.value = '';
          const cropped = await DC.cropImage(f, { aspect: 1, circle: true, outSize: 512, title: 'Edit Avatar' });
          if (!cropped) return;
          me.avatar = cropped; DC.save(); DC.toast('Avatar updated', 'success'); DC.renderAll();
          avPrev.style.backgroundImage = `url(${cropped})`; avPrev.textContent = '';
        };
        const avPrev = DC.avatarEl(me, 80);
        const avRow = el('div', { style: 'display:flex;gap:16px;align-items:center' }, avPrev,
          el('button', { class: 'btn primary', text: 'Change Avatar', onclick: () => avFile.click() }),
          me.avatar ? el('button', { class: 'btn ghost', text: 'Remove Avatar', onclick: () => { me.avatar = null; DC.save(); DC.renderAll(); DC.toast('Avatar removed'); } }) : null);
        // banner image upload (with 3:1 crop, then Catbox upload)
        const banFile = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
        const banPrev = el('div', { class: 'banner-preview', style: me.banner ? `background-image:url(${me.banner})` : `background:${me.bannerColor || '#5865f2'}` });
        banFile.onchange = async () => {
          const f = banFile.files[0]; if (!f) return;
          banFile.value = '';
          const cropped = await DC.cropImage(f, { aspect: 3, circle: false, outSize: 960, title: 'Edit Banner' });
          if (!cropped) return;
          me.banner = cropped; DC.save(); DC.renderAll();
          banPrev.style.backgroundImage = `url(${cropped})`;
          DC.toast('Banner updated', 'success');
        };
        const banRow = el('div', { style: 'display:flex;gap:16px;align-items:center' }, banPrev,
          el('button', { class: 'btn primary', text: 'Change Banner', onclick: () => banFile.click() }),
          me.banner ? el('button', { class: 'btn ghost', text: 'Remove Banner', onclick: () => { me.banner = null; DC.save(); DC.renderAll(); banPrev.style.backgroundImage = ''; banPrev.style.background = me.bannerColor || '#5865f2'; } }) : null);
        // banner color / gradient gallery (used when no image)
        const colors = ['#5865f2','#ed4245','#faa61a','#3ba55d','#eb459f','#00a8fc','#111214','#8547c6','#1abc9c','#e67e22'];
        const gradients = [
          'linear-gradient(135deg,#5865f2,#eb459f)', 'linear-gradient(135deg,#00a8fc,#3ba55d)',
          'linear-gradient(135deg,#faa61a,#ed4245)', 'linear-gradient(135deg,#8547c6,#5865f2)',
          'linear-gradient(135deg,#232428,#5865f2)', 'linear-gradient(135deg,#ff7a1a,#eb459f)',
          'linear-gradient(160deg,#0a0e27,#1e3a8a,#5865f2)', 'linear-gradient(135deg,#134e5e,#71b280)',
        ];
        const swWrap = el('div', { class: 'color-swatches' });
        const applyBg = v => { me.bannerColor = v; DC.save(); swWrap.querySelectorAll('button').forEach(x => x.classList.remove('selected')); if (!me.banner) banPrev.style.background = v; };
        for (const c of [...colors, ...gradients]) {
          const b = el('button', { style: `background:${c}`, class: me.bannerColor === c ? 'selected' : '' });
          b.onclick = () => { applyBg(c); b.classList.add('selected'); };
          swWrap.append(b);
        }
        // custom color picker
        const customColor = el('input', { type: 'color', value: /^#/.test(me.bannerColor||'') ? me.bannerColor : '#5865f2', style: 'width:44px;height:44px;padding:2px;border-radius:8px;cursor:pointer' });
        customColor.oninput = () => applyBg(customColor.value);
        swWrap.append(customColor);
        // profile accent color (Discord-style)
        const accentColors = ['#5865f2','#ed4245','#faa61a','#3ba55d','#eb459f','#00a8fc','#1abc9c','#8547c6','#e67e22','#f47fff'];
        const accWrap = el('div', { class: 'color-swatches' });
        for (const c of accentColors) {
          const b = el('button', { style: `background:${c}`, class: me.accentColor === c ? 'selected' : '' });
          b.onclick = () => { me.accentColor = c; DC.save(); accWrap.querySelectorAll('button').forEach(x => x.classList.remove('selected')); b.classList.add('selected'); };
          accWrap.append(b);
        }
        const accCustom = el('input', { type: 'color', value: me.accentColor || '#5865f2', style: 'width:44px;height:44px;padding:2px;border-radius:8px;cursor:pointer' });
        accCustom.oninput = () => { me.accentColor = accCustom.value; DC.save(); accWrap.querySelectorAll('button').forEach(x => x.classList.remove('selected')); };
        accWrap.append(accCustom);
        page.append(lbl('Display Name'), dn, lbl('Pronouns'), pn, lbl('About Me'), about,
          lbl('Avatar'), avFile, avRow, lbl('Profile Banner'), banFile, banRow, lbl('Banner Color & Gradient'), swWrap,
          lbl('Profile Accent Color'), accWrap);

        // ---- Connections / Rich Presence ----
        // NOTE: this field is just data — it's set manually here by default,
        // but if the project's bridge bot (see bridge-bot/) is running with
        // Discord's presence intent AND this account is linked (see the
        // Discord Account Link field below), the bot overwrites this same
        // field automatically with your REAL Spotify/game activity pulled
        // live from Discord. Nothing here needs to change for that to work —
        // it's the same v1/users/<uid>/activity value either way.
        page.append(el('h2', { text: 'Connections', style: 'font-size:12px;text-transform:uppercase;color:var(--header-secondary);margin:28px 0 4px' }));
        page.append(el('p', { class: 'field-note', style: 'margin-bottom:12px', text:
          'Set what shows under your name as an activity status, Discord Rich Presence-style. If you link your Discord account below AND the project\'s bridge bot is running, this fills in automatically from your real Spotify/game activity — otherwise, set it manually here.' }));
        me.activity = me.activity || { type: 'none', name: '', detail: '' };
        const typeSel = el('select', { style: 'width:100%;height:40px;margin-bottom:10px' });
        [['none', 'No activity'], ['game', '🎮 Playing a game'], ['spotify', '🎧 Listening to Spotify'], ['steam', '🕹️ Playing on Steam'], ['custom', '✏️ Custom activity']]
          .forEach(([v, t]) => { const o = el('option', { value: v, text: t }); if ((me.activity.type || 'none') === v) o.selected = true; typeSel.append(o); });
        const nameLabel = { game: 'Game Name', spotify: 'Song Title', steam: 'Game Name', custom: 'Activity Text' };
        const detailLabel = { game: 'Detail (e.g. "In a match")', spotify: 'Artist', steam: 'Detail (e.g. "In Menu")', custom: 'Detail (optional)' };
        const nameIn = el('input', { type: 'text', value: me.activity.name || '', maxlength: 60, style: 'width:100%;height:40px;padding:8px;margin-bottom:10px' });
        const detailIn = el('input', { type: 'text', value: me.activity.detail || '', maxlength: 60, style: 'width:100%;height:40px;padding:8px' });
        const fieldsWrap = el('div', { class: me.activity.type && me.activity.type !== 'none' ? '' : 'hidden' },
          el('label', { text: nameLabel[me.activity.type] || 'Name', style: 'font-size:12px;color:var(--header-secondary);display:block;margin-bottom:4px' }), nameIn,
          el('label', { text: detailLabel[me.activity.type] || 'Detail', style: 'font-size:12px;color:var(--header-secondary);display:block;margin:8px 0 4px' }), detailIn);
        const refreshLabels = () => {
          const t = typeSel.value;
          fieldsWrap.classList.toggle('hidden', t === 'none');
          const lbls = fieldsWrap.querySelectorAll('label');
          if (lbls[0]) lbls[0].textContent = nameLabel[t] || 'Name';
          if (lbls[1]) lbls[1].textContent = detailLabel[t] || 'Detail';
        };
        typeSel.onchange = () => { me.activity.type = typeSel.value; refreshLabels(); DC.save(); DC.renderAll(); };
        nameIn.oninput = () => { me.activity.name = nameIn.value; DC.save(); };
        detailIn.oninput = () => { me.activity.detail = detailIn.value; DC.save(); };
        page.append(typeSel, fieldsWrap);

        // ---- Link a real Discord account (for the bridge bot — see bridge-bot/) ----
        page.append(el('h2', { text: 'Discord Account Link', style: 'font-size:12px;text-transform:uppercase;color:var(--header-secondary);margin:28px 0 4px' }));
        page.append(el('p', { class: 'field-note', style: 'margin-bottom:12px', text:
          'If a bridge bot is set up (see bridge-bot/ in the project), pasting your real Discord User ID here makes YOUR messages sent from real Discord show up as THIS account instead of a separate mirrored user. Get your ID in Discord: User Settings → Advanced → enable Developer Mode, then right-click your own name → Copy User ID.' }));
        const discordIdIn = el('input', { type: 'text', value: me.discordId || '', placeholder: 'e.g. 123456789012345678', style: 'width:100%;height:40px;padding:8px' });
        discordIdIn.oninput = () => { me.discordId = discordIdIn.value.trim(); DC.save(); };
        page.append(discordIdIn);
      }},
      { label: 'Privacy & Safety', render: page => {
        page.append(el('h1', { text: 'Privacy & Safety' }));
        s._dmSafety = s._dmSafety ?? true; s._friendAnyone = s._friendAnyone ?? true;
        page.append(
          switchRow('Filter direct messages', 'Scan messages from non-friends for spam. (Decorative — there is no spam here, only vibes.)', () => s._dmSafety, v => { s._dmSafety = v; DC.save(); }),
          switchRow('Allow friend requests from everyone', '', () => s._friendAnyone, v => { s._friendAnyone = v; DC.save(); }),
          switchRow('Streamer Mode', 'Hides personal information while streaming.', () => s.streamerMode, v => { s.streamerMode = v; DC.save(); }));
        page.append(el('h2', { text: 'Data' }));
        page.append(el('button', { class: 'btn secondary', text: 'Export All Data (JSON)', onclick: () => {
          const blob = new Blob([JSON.stringify(DC.db, null, 2)], { type: 'application/json' });
          const a = el('a', { href: URL.createObjectURL(blob), download: 'discord-clone-data.json' });
          a.click();
        }}), ' ', el('button', { class: 'btn danger', text: 'Factory Reset This Clone', style: 'margin-left:8px', onclick: async () => {
          if (await DC.confirm({ title: 'Reset everything?', text: 'Deletes ALL local data: accounts, servers, messages. Fresh seed data will be created.', confirmLabel: 'Reset' })) DC.resetAll();
        }}));
      }},
    ]},
    { title: 'App Settings', items: [
      { label: 'Appearance', render: page => {
        page.append(el('h1', { text: 'Appearance' }));
        page.append(el('h2', { text: 'Theme' }));
        const themes = [['dark','Dark','#313338'],['light','Light','#ffffff'],['amoled','AMOLED','#000000'],['custom','Custom','linear-gradient(135deg,#5865f2,#eb459f)']];
        for (const [key, name, swatch] of themes) {
          const card = el('div', { class: 'radio-card' + (s.theme === key ? ' selected' : '') },
            el('span', { class: 'swatch', style: `background:${swatch}` }), el('strong', { text: name, style: 'color:var(--header-primary)' }));
          card.onclick = () => { s.theme = key; DC.save(); DC.applySettings(); page.querySelectorAll('.radio-card').forEach(c => c.classList.remove('selected')); card.classList.add('selected'); customWrap.classList.toggle('hidden', key !== 'custom'); };
          page.append(card);
        }
        // custom theme editor
        s.customTheme = s.customTheme || { primary: '#313338', secondary: '#2b2d31', tertiary: '#1e1f22', brand: '#5865f2', text: '#dbdee1' };
        const customWrap = el('div', { class: s.theme === 'custom' ? '' : 'hidden' });
        const ct = s.customTheme;
        const colorField = (labelText, key) => {
          const inp = el('input', { type: 'color', value: ct[key], style: 'width:44px;height:32px;padding:2px;cursor:pointer' });
          inp.oninput = () => { ct[key] = inp.value; DC.save(); DC.applySettings(); };
          return el('div', { style: 'display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--bg-accent)' },
            el('span', { text: labelText, style: 'color:var(--header-primary);font-weight:500' }), inp);
        };
        customWrap.append(el('h2', { text: 'Custom Theme Colors' }),
          colorField('Main background', 'primary'),
          colorField('Sidebar background', 'secondary'),
          colorField('Deepest background', 'tertiary'),
          colorField('Accent / brand', 'brand'),
          colorField('Text', 'text'));
        page.append(customWrap);
        page.append(el('h2', { text: 'Message Display' }));
        for (const [key, name, desc] of [['cozy','Cozy','Modern, beautiful, and easy on your eyes.'],['compact','Compact','Fit more messages on screen at one time.']]) {
          const card = el('div', { class: 'radio-card' + (s.messageDisplay === key ? ' selected' : '') },
            el('div', {}, el('strong', { text: name, style: 'color:var(--header-primary);display:block' }), el('small', { text: desc, style: 'color:var(--text-muted)' })));
          card.onclick = () => { s.messageDisplay = key; DC.save(); DC.applySettings(); page.querySelectorAll('.radio-card').forEach(c => c.classList.remove('selected')); card.classList.add('selected'); };
          page.append(card);
        }
        page.append(el('h2', { text: 'Chat Font Scaling: ' }));
        const scaleVal = el('span', { text: s.fontScale + 'px' });
        page.lastChild.append(scaleVal);
        const range = el('input', { type: 'range', min: 12, max: 24, step: 1, value: s.fontScale });
        range.oninput = () => { s.fontScale = +range.value; scaleVal.textContent = s.fontScale + 'px'; DC.save(); DC.applySettings(); };
        page.append(range);
        page.append(el('h2', { text: 'Chat' }));
        s.hour24 = s.hour24 ?? false; s.bigEmoji = s.bigEmoji ?? true; s.animatedEmoji = s.animatedEmoji ?? true; s.linkPreviews = s.linkPreviews ?? true; s.showSendTimestamps = s.showSendTimestamps ?? true;
        page.append(
          switchRow('24-Hour Time', 'Show timestamps in 24-hour format.', () => s.hour24, v => { s.hour24 = v; DC.save(); DC.renderAll(); }),
          switchRow('Big Emoji', 'Show emoji-only messages larger.', () => s.bigEmoji, v => { s.bigEmoji = v; DC.save(); DC.renderMain(); }),
          switchRow('Play Animated Emoji', 'Animate GIF-based custom emoji.', () => s.animatedEmoji, v => { s.animatedEmoji = v; DC.save(); }),
          switchRow('Show Link Previews', 'Embed images and links inline.', () => s.linkPreviews, v => { s.linkPreviews = v; DC.save(); DC.renderMain(); }),
          switchRow('Show Send Time on Grouped Messages', 'Reveal timestamps on hover for grouped messages.', () => s.showSendTimestamps, v => { s.showSendTimestamps = v; DC.save(); }));
      }},
      { label: 'Content Filters', render: page => {
        page.append(el('h1', { text: 'Content Filters' }));
        page.append(el('h2', { text: 'Sensitive Content' }));
        page.append(el('p', { class: 'field-note', style: 'margin:-4px 0 12px', text: 'How attachments and channels marked NSFW should show up for you.' }));
        const current = DC.nsfwMode();
        const options = [
          ['blur', 'Blur (click to reveal)', 'The default — NSFW content is blurred behind a spoiler-style overlay until you click it.'],
          ['show', 'Always Show', 'NSFW content displays normally, with no blur and no extra click required.'],
          ['block', 'Always Block', 'NSFW content is fully hidden — no reveal option, and age-restricted channels are inaccessible.'],
        ];
        for (const [key, name, desc] of options) {
          const card = el('div', { class: 'radio-card' + (current === key ? ' selected' : '') },
            el('div', {}, el('strong', { text: name, style: 'color:var(--header-primary);display:block' }), el('small', { text: desc, style: 'color:var(--text-muted)' })));
          card.onclick = () => {
            s.nsfwContent = key; DC.save(); DC.forceFullChatRerender?.(); DC.renderAll();
            page.querySelectorAll('.radio-card').forEach(c => c.classList.remove('selected'));
            card.classList.add('selected');
          };
          page.append(card);
        }
      }},
      { label: 'Accessibility', render: page => {
        page.append(el('h1', { text: 'Accessibility' }));
        page.append(
          switchRow('Reduced Motion', 'Disables animations across the app.', () => s.reduceMotion, v => { s.reduceMotion = v; DC.save(); DC.applySettings(); }),
          switchRow('Show offline members', 'Show offline members in the member list.', () => s.showOffline, v => { s.showOffline = v; DC.save(); DC.renderAll(); }));
        page.append(el('h2', { text: 'Saturation: ' }));
        const satVal = el('span', { text: s.saturation + '%' }); page.lastChild.append(satVal);
        const range = el('input', { type: 'range', min: 0, max: 100, step: 10, value: s.saturation });
        range.oninput = () => { s.saturation = +range.value; satVal.textContent = s.saturation + '%'; DC.save(); DC.applySettings(); };
        page.append(range);
      }},
      { label: 'Voice & Video', render: page => {
        page.append(el('h1', { text: 'Voice & Video' }));
        const vs = s.voice = s.voice || { inputId: '', outputId: '', inputVolume: 130, ec: true, ns: true, agc: false, mode: 'va', pttKey: ' ', sensitivity: 6 };
        // device pickers (labels appear after mic permission is granted)
        const inSel = el('select', { 'aria-label': 'Input device' });
        const outSel = el('select', { 'aria-label': 'Output device' });
        async function fillDevices() {
          try {
            const devs = await navigator.mediaDevices.enumerateDevices();
            inSel.innerHTML = ''; outSel.innerHTML = '';
            inSel.append(el('option', { value: '', text: 'Default Microphone' }));
            outSel.append(el('option', { value: '', text: 'Default Speakers' }));
            devs.filter(d => d.kind === 'audioinput').forEach((d, i) => inSel.append(el('option', { value: d.deviceId, text: d.label || `Microphone ${i + 1}` })));
            devs.filter(d => d.kind === 'audiooutput').forEach((d, i) => outSel.append(el('option', { value: d.deviceId, text: d.label || `Speakers ${i + 1}` })));
            inSel.value = vs.inputId || ''; outSel.value = vs.outputId || '';
          } catch {}
        }
        fillDevices();
        inSel.onchange = () => { vs.inputId = inSel.value; DC.save(); DC.toast('Rejoin voice to apply the new microphone'); };
        outSel.onchange = () => { vs.outputId = outSel.value; DC.save(); DC.rtc?.setSink?.(vs.outputId); };
        page.append(el('div', { class: 'device-row' },
          el('div', {}, el('h2', { text: 'Input Device', style: 'margin-top:0' }), inSel),
          el('div', {}, el('h2', { text: 'Output Device', style: 'margin-top:0' }), outSel)));
        // input volume
        page.append(el('h2', { text: 'Input Volume: ' }));
        const volVal = el('span', { text: vs.inputVolume + '%' }); page.lastChild.append(volVal);
        const vol = el('input', { type: 'range', min: 50, max: 200, step: 5, value: vs.inputVolume });
        vol.oninput = () => { vs.inputVolume = +vol.value; volVal.textContent = vol.value + '%'; DC.save(); DC.voice.applyInputVolume?.(); };
        page.append(vol);
        // mic test
        page.append(el('h2', { text: 'Mic Test' }));
        const testBtn = el('button', { class: 'btn secondary', text: "Let's Check" });
        const bar = el('div', { class: 'mic-test-bar' }, el('div', {}));
        let testStream = null, testRaf = null;
        testBtn.onclick = async () => {
          if (testStream) {
            testStream.getTracks().forEach(t => t.stop()); testStream = null;
            cancelAnimationFrame(testRaf); bar.firstChild.style.width = '0';
            testBtn.textContent = "Let's Check"; return;
          }
          try {
            // `ideal`, not `exact` — see the matching comment in voice.js's
            // micOpts(): vs.inputId is a synced account setting, so it can
            // reference hardware that doesn't exist on THIS computer.
            testStream = await navigator.mediaDevices.getUserMedia({ audio: vs.inputId ? { deviceId: { ideal: vs.inputId } } : true });
            fillDevices(); // labels are visible now
            const ctx = new AudioContext();
            const an = ctx.createAnalyser(); an.fftSize = 512;
            ctx.createMediaStreamSource(testStream).connect(an);
            const data = new Uint8Array(an.frequencyBinCount);
            const tick = () => {
              if (!testStream) return;
              an.getByteFrequencyData(data);
              let sum = 0; for (const v of data) sum += v;
              bar.firstChild.style.width = Math.min(100, (sum / data.length / 255) * 300) + '%';
              testRaf = requestAnimationFrame(tick);
            };
            tick();
            testBtn.textContent = 'Stop Testing';
          } catch { DC.toast('Microphone access denied', 'error'); }
        };
        page.append(testBtn, bar);
        // processing toggles
        page.append(el('h2', { text: 'Audio Processing' }));
        page.append(
          switchRow('Echo Cancellation', 'On by default to prevent feedback when anyone uses speakers. Keep it on unless you are using a headset and specifically prefer the unprocessed microphone sound.', () => vs.ec, v => { vs.ec = v; DC.save(); DC.voice.reconnectMic?.(); }),
          switchRow('Noise Suppression', 'Voice-focused mode: the browser\'s ML noise/voice isolation, plus a real-time spectral denoiser that learns the exact frequencies of your room\'s background noise (fans, hum, hiss) and continuously suppresses just those — including while you\'re talking, not just between words.', () => vs.ns, v => { vs.ns = v; DC.save(); DC.voice.rebuildMicChain?.(); DC.voice.reconnectMic?.(); }),
          switchRow('Screen Share Echo Guard', 'Optional safety ducking for system-audio capture when other callers speak. Leave this off for faithful game/music/video audio; use headphones when sharing an entire desktop to prevent speaker-loopback echo.', () => !!vs.screenEchoGuard, v => { vs.screenEchoGuard = v; DC.save(); }),
          switchRow('Automatic Gain Control', 'Off by default — measured better without it; our compressor/limiter already keeps levels consistent. Turn it on if you tend to lean far away from your mic.', () => vs.agc, v => { vs.agc = v; DC.save(); DC.voice.reconnectMic?.(); }));
        page.append(el('p', { class: 'field-note', text: 'Processing changes apply the next time you join voice.' }));
        page.append(el('p', { class: 'field-note', text:
          'Every mic also runs through a full studio-style vocal chain: de-mud + clarity + presence EQ tuned for cheap/bad mics, a dynamic de-esser (only cuts harshness when it\'s actually there, unlike a fixed cut), gentle harmonic saturation for warmth, and a limiter — always on, on top of whatever\'s toggled above.' }));
        // input mode
        page.append(el('h2', { text: 'Input Mode' }));
        const modeCard = (key, name, desc) => {
          const c = el('div', { class: 'radio-card' + (vs.mode === key ? ' selected' : '') },
            el('div', {}, el('strong', { text: name, style: 'color:var(--header-primary);display:block' }), el('small', { text: desc, style: 'color:var(--text-muted)' })));
          c.onclick = () => { vs.mode = key; DC.save(); page.querySelectorAll('.radio-card').forEach(x => x.classList.remove('selected')); c.classList.add('selected'); pttWrap.classList.toggle('hidden', key !== 'ptt'); };
          return c;
        };
        page.append(modeCard('va', 'Voice Activity', 'Transmit whenever you speak.'),
          modeCard('ptt', 'Push to Talk', 'Transmit only while holding your keybind.'));
        const pttWrap = el('div', { class: vs.mode === 'ptt' ? '' : 'hidden' });
        pttWrap.append(el('h2', { text: 'Push to Talk Keybind' }));
        const pttBtn = el('button', { class: 'btn secondary', text: vs.pttKey === ' ' ? 'Space' : vs.pttKey });
        pttBtn.onclick = () => {
          pttBtn.textContent = 'Press any key…';
          const h = e => { e.preventDefault(); vs.pttKey = e.key; DC.save(); pttBtn.textContent = e.key === ' ' ? 'Space' : e.key; document.removeEventListener('keydown', h, true); };
          document.addEventListener('keydown', h, true);
        };
        pttWrap.append(pttBtn);
        page.append(pttWrap);
        // sensitivity
        page.append(el('h2', { text: 'Voice Sensitivity' }));
        const sens = el('input', { type: 'range', min: 1, max: 20, step: 1, value: vs.sensitivity });
        sens.oninput = () => { vs.sensitivity = +sens.value; DC.save(); };
        page.append(sens, el('p', { class: 'field-note', text: 'How aggressively the noise gate suppresses background noise when Noise Suppression is on. Higher = more suppression. (No longer tied to the speaking ring — that has its own fixed threshold now.)' }));
        // speaker test
        page.append(el('h2', { text: 'Speaker Test' }));
        page.append(el('button', { class: 'btn secondary', text: 'Play Test Sound', onclick: async () => {
          try {
            const ctx = new AudioContext();
            const o = ctx.createOscillator(), gn = ctx.createGain();
            o.frequency.value = 440; gn.gain.setValueAtTime(.15, ctx.currentTime);
            gn.gain.exponentialRampToValueAtTime(.0001, ctx.currentTime + .5);
            o.connect(gn); gn.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + .5);
          } catch {}
        }}));
      }},
      { label: 'Notifications', render: page => {
        page.append(el('h1', { text: 'Notifications' }));
        page.append(switchRow('Enable Desktop Notifications', 'Get a desktop notification when a new message arrives in another tab.', () => s.desktopNotifs, async v => {
          if (v && 'Notification' in window && Notification.permission !== 'granted') {
            const p = await Notification.requestPermission();
            if (p !== 'granted') { DC.toast('Notification permission denied', 'error'); return; }
          }
          s.desktopNotifs = v; DC.save();
        }));
        page.append(switchRow('Message Sounds', 'Play a blip when messages arrive.', () => s.sounds, v => { s.sounds = v; DC.save(); }));
        page.append(el('h2', { text: 'Call Ringtone' }));
        const ringSel = el('select', { style: 'width:240px;height:38px' },
          el('option', { value: 'classic', text: 'Classic Ring' }),
          el('option', { value: 'chime', text: 'Gentle Chime' }),
          el('option', { value: 'none', text: 'Silent' }));
        ringSel.value = s.ringtone || 'classic';
        ringSel.onchange = () => { s.ringtone = ringSel.value; DC.save(); };
        page.append(el('div', { style: 'display:flex;gap:12px;align-items:center' }, ringSel,
          el('button', { class: 'btn secondary', text: 'Preview', onclick: () => DC.playRingPreview(ringSel.value) })));
      }},
      { label: 'Keybinds', render: page => {
        page.append(el('h1', { text: 'Keybinds' }));
        const binds = [
          ['Ctrl + K', 'Open quick switcher'], ['Escape', 'Close menus / mark channel read'],
          ['↑ (in empty composer)', 'Edit your last message'], ['Enter', 'Send message'],
          ['Shift + Enter', 'New line'], ['Shift + Click delete', 'Skip delete confirmation'],
          ['Alt + ↑ / ↓', 'Navigate channels'], ['Tab', 'Accept autocomplete'],
        ];
        for (const [k, d] of binds) page.append(el('div', { class: 'keybind-row' }, el('span', { text: d }), el('span', { class: 'kbd', text: k })));
      }},
      { label: 'Language', render: page => {
        page.append(el('h1', { text: 'Language' }));
        const langs = ['English, US', 'English, UK', 'Español', 'Français', 'Deutsch', '日本語', 'Pirate Speak'];
        for (const l of langs) {
          const card = el('div', { class: 'radio-card' + (l.startsWith('English, US') ? ' selected' : '') }, el('strong', { text: l, style: 'color:var(--header-primary)' }));
          card.onclick = () => DC.toast(l.includes('Pirate') ? 'Arrr! Only English be supported in this clone, matey.' : 'Only English is wired up in this clone.');
          page.append(card);
        }
      }},
      { label: 'Vencord', render: page => {
        page.append(el('h1', { text: 'Vencord' }));
        DC.vencord.renderPage(page);
      }},
      { label: 'Advanced', render: page => {
        page.append(el('h1', { text: 'Advanced' }));
        page.append(switchRow('Developer Mode', 'Adds "Copy ID" options to context menus.', () => s.developerMode, v => { s.developerMode = v; DC.save(); }));
        page.append(el('h2', { text: 'About' }));
        page.append(el('p', { style: 'color:var(--text-muted);font-size:14px', html: 'Discord Clone — runs 100% in your browser.<br>Storage: localStorage · Realtime: BroadcastChannel · Voice: WebAudio/getUserMedia.<br><b>Tip:</b> open a second tab and register another account — the two tabs chat with each other live.' }));
      }},
    ]},
  ];
  // plugin-contributed settings tabs (DC.api.registerSettingsTab) — only
  // shown as a section if at least one plugin actually registered one
  if (DC.api?._settingsTabs.length) {
    pages.push({ title: 'Plugins', items: DC.api._settingsTabs.map(t => ({ label: t.label, render: t.render })) });
  }
  pages.push({ items: [
    '---',
    { label: 'Log Out', danger: true, action: async () => {
      if (await DC.confirm({ title: 'Log Out', text: 'Are you sure you want to log out?', confirmLabel: 'Log Out' })) {
        try { DC.voice.channelId && DC.voice.leave(); } catch {}
        await DC.session.logout();
        location.replace(location.origin + location.pathname); // clean reload, no session race
      }
    }},
  ]});
  settingsShell(pages, initial);
};

/* ============ SERVER SETTINGS ============ */
DC.openGuildSettings = (gid, initial = 'Overview') => {
  const g = DC.db.guilds[gid];
  const me = DC.me();

  const pages = [
    { title: g.name, items: [
      { label: 'Overview', render: page => {
        page.append(el('h1', { text: 'Server Overview' }));
        const nameIn = el('input', { type: 'text', value: g.name, style: 'width:100%;height:40px;padding:8px' });
        nameIn.onchange = () => { g.name = nameIn.value.trim() || g.name; DC.audit(gid, 'updated the server name'); DC.save(); DC.renderAll(); };
        const descIn = el('textarea', { style: 'width:100%;min-height:80px;padding:8px' }); descIn.value = g.description || '';
        descIn.onchange = () => { g.description = descIn.value; DC.save(); };
        // icon
        const iconFile = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
        iconFile.onchange = async () => {
          const f = iconFile.files[0]; if (!f) return;
          iconFile.value = '';
          const cropped = await DC.cropImage(f, { aspect: 1, circle: true, outSize: 512, title: 'Edit Server Icon' });
          if (!cropped) return;
          g.icon = cropped; g.iconEmoji = null; DC.save(); DC.renderAll(); DC.toast('Server icon updated', 'success');
        };
        const emojiIn = el('input', { type: 'text', value: g.iconEmoji || '', placeholder: '🌙', maxlength: 4, style: 'width:80px;height:40px;padding:8px;text-align:center;font-size:20px' });
        emojiIn.onchange = () => { g.iconEmoji = emojiIn.value.trim() || null; g.icon = null; DC.save(); DC.renderAll(); };
        const lbl = t => el('label', { text: t, style: 'display:block;font-size:12px;font-weight:700;text-transform:uppercase;color:var(--header-secondary);margin:16px 0 6px' });
        page.append(lbl('Server Name'), nameIn, lbl('Server Description'), descIn,
          lbl('Server Icon'), el('div', { style: 'display:flex;gap:12px;align-items:center' },
            el('button', { class: 'btn primary', text: 'Upload Image', onclick: () => iconFile.click() }), iconFile,
            el('span', { text: 'or emoji:', style: 'color:var(--text-muted)' }), emojiIn));
        // server banner
        const banFile = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
        banFile.onchange = async () => {
          const f = banFile.files[0]; if (!f) return;
          banFile.value = '';
          const cropped = await DC.cropImage(f, { aspect: 4, circle: false, outSize: 960, title: 'Edit Server Banner' });
          if (!cropped) return;
          g.banner = cropped; DC.save(); DC.renderAll(); DC.toast('Server banner updated', 'success');
        };
        page.append(lbl('Server Banner'), el('div', { style: 'display:flex;gap:12px;align-items:center' },
          el('button', { class: 'btn primary', text: 'Upload Banner', onclick: () => banFile.click() }), banFile,
          g.banner ? el('button', { class: 'btn ghost', text: 'Remove', onclick: () => { g.banner = null; DC.save(); DC.renderAll(); } }) : null),
          el('p', { class: 'field-note', text: 'Shown at the top of the channel list.' }));
        page.append(lbl('System Messages Channel'));
        const sysSel = el('select', { style: 'width:100%;height:40px' });
        sysSel.append(el('option', { value: '', text: 'No system messages' }));
        DC.guildChannels(gid).filter(c => c.type === 'text').forEach(c => {
          const o = el('option', { value: c.id, text: '#' + c.name });
          if (g.systemChannelId === c.id) o.selected = true;
          sysSel.append(o);
        });
        sysSel.onchange = () => { g.systemChannelId = sysSel.value || null; DC.save(); };
        page.append(sysSel);
        page.append(el('h2', { text: 'Privacy' }));
        page.append(switchRow('Private Server', 'Hide this server from the Discover tab. Only people with an invite can find it.', () => !!g.private, v => { g.private = v; DC.save(); }));
        page.append(el('h2', { text: 'Server Boost' }));
        page.append(el('p', { style: 'color:var(--text-muted)', html: `This server has <b style="color:var(--boost)">${g.boosts} boosts</b> (Level ${g.boosts >= 14 ? 3 : g.boosts >= 7 ? 2 : g.boosts >= 2 ? 1 : 0}).` }));
        const boostBtn = el('button', { class: 'btn', style: 'background:var(--boost);color:#fff;margin-top:8px;display:inline-flex;align-items:center;gap:6px' },
          el('span', { html: DC.I.boost }), 'Boost This Server');
        boostBtn.onclick = () => { g.boosts++; DC.save(); DC.toast('Server boosted!', 'success'); document.querySelectorAll('.settings-screen')[0]?.remove(); DC.openGuildSettings(gid, 'Overview'); };
        page.append(boostBtn);
      }},
      { label: 'Roles', render: page => renderRoles(page, g) },
      { label: 'Soundboard', render: page => DC.renderSoundboardSettings(page, gid) },
      { label: 'Stickers', render: page => {
        page.append(el('h1', { text: 'Stickers' }));
        page.append(el('p', { style: 'color:var(--text-muted);margin-bottom:12px', text: 'Upload stickers members can send from the sticker picker. PNG, JPG, GIF or WebP up to 512 KB.' }));
        const file = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
        file.onchange = async () => {
          const f = file.files[0]; if (!f) return;
          file.value = '';
          // any size — crop to a square, then host it (large images upload, small inline)
          const cropped = await DC.cropImage(f, { aspect: 1, circle: false, outSize: 320, title: 'Crop Sticker' });
          if (!cropped) return;
          const url = await inlineOrUpload(cropped);
          if (!url) return;
          const name = f.name.replace(/\.\w+$/, '').replace(/[^\w -]+/g, '').trim() || 'sticker';
          g.stickers.push({ id: DC.uid(), name, url });
          DC.audit(gid, `added sticker ${name}`); DC.save();
          document.querySelectorAll('.settings-screen')[0]?.remove();
          DC.openGuildSettings(gid, 'Stickers');
        };
        page.append(el('button', { class: 'btn primary', text: 'Upload Sticker', onclick: () => file.click() }), file);
        if (!g.stickers.length) page.append(el('p', { style: 'color:var(--text-muted);margin-top:16px', text: 'No stickers yet.' }));
        for (const s of g.stickers) {
          const nameIn = el('input', { type: 'text', value: s.name });
          nameIn.onchange = () => { s.name = nameIn.value.trim() || s.name; nameIn.value = s.name; DC.save(); };
          page.append(el('div', { class: 'emoji-manage-row' },
            el('img', { src: s.url, class: 'sticker-preview' }), nameIn,
            el('button', { class: 'btn danger', text: 'Delete', onclick: () => {
              g.stickers = g.stickers.filter(x => x !== s); DC.save();
              document.querySelectorAll('.settings-screen')[0]?.remove(); DC.openGuildSettings(gid, 'Stickers');
            }})));
        }
      }},
      { label: 'Emoji', render: page => {
        page.append(el('h1', { text: 'Emoji' }));
        page.append(el('p', { style: 'color:var(--text-muted);margin-bottom:12px', text: 'Add up to 50 custom emoji. Use them in chat with :name:.' }));
        const file = el('input', { type: 'file', accept: 'image/*', class: 'hidden' });
        file.onchange = async () => {
          const f = file.files[0]; if (!f) return;
          file.value = '';
          // any size — crop to a square. Emojis are tiny so keep them inline.
          const cropped = await DC.cropImage(f, { aspect: 1, circle: false, outSize: 128, title: 'Crop Emoji' });
          if (!cropped) return;
          const name = f.name.replace(/\.\w+$/, '').replace(/\W+/g, '_').toLowerCase() || 'emoji';
          g.emojis.push({ id: DC.uid(), name, url: cropped });
          DC.audit(gid, `added emoji :${name}:`); DC.save();
          document.querySelectorAll('.settings-screen')[0]?.remove(); DC.openGuildSettings(gid, 'Emoji');
        };
        page.append(el('button', { class: 'btn primary', text: 'Upload Emoji', onclick: () => file.click() }), file);
        for (const e of g.emojis) {
          const nameIn = el('input', { type: 'text', value: e.name });
          nameIn.onchange = () => { e.name = nameIn.value.replace(/\W+/g, '_').toLowerCase(); nameIn.value = e.name; DC.save(); };
          page.append(el('div', { class: 'emoji-manage-row' },
            el('img', { src: e.url }), nameIn,
            el('button', { class: 'btn danger', text: 'Delete', onclick: () => { g.emojis = g.emojis.filter(x => x !== e); DC.save(); DC.openGuildSettings(gid, 'Emoji'); document.querySelectorAll('.settings-screen')[0]?.remove(); } })));
        }
      }},
    ]},
    { title: 'Moderation', items: [
      { label: 'Safety Setup', render: page => {
        page.append(el('h1', { text: 'Safety Setup' }));
        g.mod = g.mod || {};
        const lbl = t => el('label', { text: t, style: 'display:block;font-size:12px;font-weight:700;text-transform:uppercase;color:var(--header-secondary);margin:16px 0 6px' });
        // verification level
        page.append(lbl('Verification Level'));
        const verSel = el('select', { style: 'width:100%;height:40px' });
        [['none','None — unrestricted'],['low','Low — verified email'],['medium','Medium — registered 5+ min'],['high','High — member 10+ min'],['highest','Highest — verified phone']]
          .forEach(([v,t]) => { const o = el('option', { value:v, text:t }); if ((g.mod.verification||'none')===v) o.selected=true; verSel.append(o); });
        verSel.onchange = () => { g.mod.verification = verSel.value; DC.audit(gid,'updated verification level'); DC.saveNow(); };
        page.append(verSel, el('p', { class:'field-note', text:'How much friction new members face before they can chat.' }));
        // explicit content filter
        page.append(lbl('Content Filter'));
        const cfSel = el('select', { style: 'width:100%;height:40px' });
        [['off','Don\'t scan'],['nonfriends','Scan messages from members without a role'],['all','Scan everyone\'s messages']]
          .forEach(([v,t]) => { const o = el('option', { value:v, text:t }); if ((g.mod.contentFilter||'nonfriends')===v) o.selected=true; cfSel.append(o); });
        cfSel.onchange = () => { g.mod.contentFilter = cfSel.value; DC.saveNow(); };
        page.append(cfSel);
        // default notifications
        page.append(lbl('Default Notification Settings'));
        page.append(switchRow('Only @mentions by default', 'New members only get notified for @mentions instead of all messages.', () => g.mod.mentionsOnly !== false, v => { g.mod.mentionsOnly = v; DC.saveNow(); }));
        // AFK settings
        page.append(lbl('Inactive (AFK) Channel'));
        const afkSel = el('select', { style: 'width:100%;height:40px' });
        afkSel.append(el('option', { value:'', text:'No AFK Channel' }));
        DC.guildChannels(gid).filter(c => c.type === 'voice').forEach(c => { const o = el('option', { value:c.id, text:'🔊 '+c.name }); if (g.mod.afkChannel===c.id) o.selected=true; afkSel.append(o); });
        afkSel.onchange = () => { g.mod.afkChannel = afkSel.value || null; DC.saveNow(); };
        page.append(afkSel);
        page.append(lbl('Inactive Timeout'));
        const toSel = el('select', { style: 'width:100%;height:40px' });
        [[60,'1 minute'],[300,'5 minutes'],[900,'15 minutes'],[1800,'30 minutes'],[3600,'1 hour']]
          .forEach(([v,t]) => { const o = el('option', { value:v, text:t }); if ((g.mod.afkTimeout||300)===v) o.selected=true; toSel.append(o); });
        toSel.onchange = () => { g.mod.afkTimeout = +toSel.value; DC.saveNow(); };
        page.append(toSel);
      }},
      { label: 'Server Slowmode', render: page => {
        page.append(el('h1', { text: 'Default Slowmode' }));
        page.append(el('p', { style:'color:var(--text-muted);margin-bottom:12px', text:'Apply a slowmode to every text channel at once. Existing per-channel slowmodes can still be set individually.' }));
        const sel = el('select', { style: 'width:240px;height:40px' });
        [[0,'Off'],[5,'5 seconds'],[10,'10 seconds'],[30,'30 seconds'],[60,'1 minute'],[300,'5 minutes'],[600,'10 minutes']]
          .forEach(([v,t]) => sel.append(el('option', { value:v, text:t })));
        page.append(sel, ' ', el('button', { class:'btn primary', text:'Apply to All Text Channels', onclick: () => {
          const v = +sel.value;
          DC.guildChannels(gid).filter(c => c.type === 'text').forEach(c => c.slowmode = v);
          DC.audit(gid, `set server-wide slowmode to ${v}s`); DC.saveNow(); DC.renderAll();
          DC.toast('Slowmode applied to all text channels', 'success');
        }}));
      }},
      { label: 'Custom Commands', render: page => {
        page.append(el('h1', { text: 'Custom Commands' }));
        page.append(el('p', { style: 'color:var(--text-muted);margin-bottom:12px', text:
          'Define server-specific /commands. Typing them in any channel here posts the response instead — use {arg} in the response to include whatever text came after the command.' }));
        g.customCommands = g.customCommands || [];
        const list = el('div', {});
        page.append(list);
        const renderList = () => {
          list.innerHTML = '';
          if (!g.customCommands.length) list.append(el('p', { style: 'color:var(--text-muted)', text: 'No custom commands yet.' }));
          for (const c of g.customCommands) {
            const nameIn = el('input', { type: 'text', value: c.name, style: 'width:140px;height:36px;padding:0 8px' });
            const respIn = el('input', { type: 'text', value: c.response, style: 'flex:1;min-width:0;height:36px;padding:0 8px' });
            nameIn.onchange = () => { c.name = nameIn.value.trim().replace(/^\/+/, '').replace(/\s+/g, '-'); nameIn.value = c.name; DC.saveNow(); };
            respIn.onchange = () => { c.response = respIn.value; DC.saveNow(); };
            const delBtn = el('button', { class: 'btn secondary', html: DC.I.trash, style: 'color:var(--red)' });
            delBtn.onclick = () => { g.customCommands.splice(g.customCommands.indexOf(c), 1); DC.saveNow(); renderList(); };
            list.append(el('div', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:8px' },
              el('span', { text: '/', style: 'color:var(--text-muted)' }), nameIn, respIn, delBtn));
          }
        };
        renderList();
        page.append(el('button', { class: 'btn primary', text: '+ Add Command', style: 'margin-top:8px', onclick: () => {
          g.customCommands.push({ name: 'newcommand', response: 'response text, or {arg} to echo the argument' });
          DC.saveNow(); renderList();
        }}));
      }},
      { label: 'Discord Integration', render: page => {
        page.append(el('h1', { text: 'Discord Integration' }));
        page.append(el('p', { style: 'color:var(--text-muted);margin-bottom:16px', text:
          'Register the webhook(s) for your real Discord server here once, then in each clone channel\'s settings just pick which one to link. Every message sent in a linked channel posts straight to that Discord webhook from your browser — no server, no bot, nothing to run. This is one-way only (clone -> Discord): a webhook has no way to bring messages back in. For full two-way sync (Discord -> clone messages, plus reactions), run the separate bridge.js script instead — but don\'t link the same channel in both places at once, or messages will post twice.' }));
        g.discordWebhooks = g.discordWebhooks || [];
        const list = el('div', {});
        page.append(list);
        const renderList = () => {
          list.innerHTML = '';
          if (!g.discordWebhooks.length) list.append(el('p', { style: 'color:var(--text-muted)', text: 'No Discord webhooks registered yet.' }));
          for (const w of g.discordWebhooks) {
            const nameIn = el('input', { type: 'text', value: w.name, placeholder: 'Label (e.g. "general")', style: 'width:140px;height:36px;padding:0 8px' });
            const chanIn = el('input', { type: 'text', value: w.discordChannelId || '', placeholder: 'Discord channel ID (optional label)', style: 'width:200px;height:36px;padding:0 8px' });
            const hookIn = el('input', { type: 'text', value: w.webhookUrl, placeholder: 'https://discord.com/api/webhooks/...', style: 'flex:1;min-width:0;height:36px;padding:0 8px' });
            nameIn.onchange = () => { w.name = nameIn.value.trim() || w.name; DC.saveNow(); };
            chanIn.onchange = () => { w.discordChannelId = chanIn.value.trim(); DC.saveNow(); };
            hookIn.onchange = () => { w.webhookUrl = hookIn.value.trim(); DC.saveNow(); };
            const delBtn = el('button', { class: 'btn secondary', html: DC.I.trash, style: 'color:var(--red)' });
            delBtn.onclick = () => {
              g.discordWebhooks.splice(g.discordWebhooks.indexOf(w), 1);
              // unlink any channel that was pointing at this entry
              for (const c of DC.guildChannels(gid)) if (c.discordWebhookLinkId === w.id) c.discordWebhookLinkId = null;
              DC.saveNow(); renderList();
            };
            list.append(el('div', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:8px' }, nameIn, chanIn, hookIn, delBtn));
          }
        };
        renderList();
        page.append(el('button', { class: 'btn primary', text: '+ Add Discord Webhook', style: 'margin-top:8px', onclick: () => {
          g.discordWebhooks.push({ id: DC.uid(), name: `Webhook ${g.discordWebhooks.length + 1}`, discordChannelId: '', webhookUrl: '' });
          DC.saveNow(); renderList();
        }}));
        page.append(el('p', { class: 'field-note', style: 'margin-top:16px', text:
          'Get a webhook URL in real Discord: that channel\'s Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL. The "Discord channel ID" field here is just a label for your own reference — only the webhook URL is actually used to post messages.' }));
      }},
    ]},
    { title: 'User Management', items: [
      { label: 'Members', render: page => {
        page.append(el('h1', { text: `Members — ${Object.keys(g.members).length}` }));
        for (const [uid, mem] of Object.entries(g.members)) {
          const u = DC.db.users[uid]; if (!u) continue;
          const row = el('div', { class: 'member-manage-row' },
            DC.avatarEl(u, 40, { status: true }),
            el('div', { class: 'mm-meta' },
              el('strong', { style: 'color:var(--header-primary)', text: DC.displayNameIn(gid, uid) }),
              el('div', { style: 'font-size:13px;color:var(--text-muted)', text: u.username + ' · joined ' + DC.fmtDate(mem.joinedAt) })));
          const roleBtn = el('button', { class: 'btn secondary', text: 'Roles ▾' });
          roleBtn.onclick = e => {
            const items = g.roles.filter(r => r.id !== 'r_everyone').map(r => ({
              label: (mem.roles.includes(r.id) ? '✓ ' : '') + r.name,
              action: () => { const i = mem.roles.indexOf(r.id); i >= 0 ? mem.roles.splice(i, 1) : mem.roles.push(r.id); DC.save(); },
            }));
            DC.ctxMenu(e.clientX, e.clientY, items.length ? items : [{ label: 'No roles created yet' }]);
          };
          row.append(roleBtn);
          if (uid !== me.id && uid !== g.ownerId) {
            row.append(el('button', { class: 'btn danger', text: 'Kick', onclick: async () => {
              if (await DC.confirm({ title: `Kick ${u.displayName}?`, confirmLabel: 'Kick', text: '' })) { DC.kickMember(gid, uid); row.remove(); }
            }}), el('button', { class: 'btn danger', text: 'Ban', onclick: async () => {
              if (await DC.confirm({ title: `Ban ${u.displayName}?`, confirmLabel: 'Ban', text: 'They will not be able to rejoin.' })) { DC.banMember(gid, uid); row.remove(); }
            }}));
          }
          if (uid === g.ownerId) row.append(el('span', { class: 'crown', html: DC.I.crown, title: 'Owner' }));
          page.append(row);
        }
      }},
      { label: 'Invites', render: page => {
        page.append(el('h1', { text: 'Invites' }));
        page.append(el('button', { class: 'btn primary', text: 'Create Invite Link', onclick: () => {
          DC.createInvite(gid); DC.openGuildSettings(gid, 'Invites'); document.querySelectorAll('.settings-screen')[0]?.remove();
        }}));
        for (const inv of g.invites) {
          page.append(el('div', { class: 'invite-row' },
            el('code', { text: inv.code }),
            el('span', { text: `by ${DC.db.users[inv.inviterId]?.displayName || '?'} · ${inv.uses} uses`, style: 'color:var(--text-muted);flex:1' }),
            el('button', { class: 'btn secondary', text: 'Copy', onclick: () => { navigator.clipboard?.writeText(inv.code); DC.toast('Invite code copied!', 'success'); } }),
            el('button', { class: 'btn danger', text: '✕', onclick: e => { g.invites = g.invites.filter(x => x !== inv); DC.save(); e.target.closest('.invite-row').remove(); } })));
        }
      }},
      { label: 'Bans', render: page => {
        page.append(el('h1', { text: 'Bans' }));
        if (!g.bans.length) page.append(el('p', { style: 'color:var(--text-muted)', text: 'No bans. What a peaceful server.' }));
        for (const b of g.bans) {
          const u = DC.db.users[b.userId];
          page.append(el('div', { class: 'member-manage-row' },
            DC.avatarEl(u, 40),
            el('div', { class: 'mm-meta' }, el('strong', { style: 'color:var(--header-primary)', text: u?.displayName || b.userId }),
              el('div', { style: 'font-size:13px;color:var(--text-muted)', text: (b.reason || 'No reason') + ' · ' + DC.fmtSince(b.ts) })),
            el('button', { class: 'btn secondary', text: 'Revoke Ban', onclick: e => { g.bans = g.bans.filter(x => x !== b); DC.audit(gid, `unbanned ${u?.displayName || b.userId}`); DC.save(); e.target.closest('.member-manage-row').remove(); } })));
        }
      }},
      { label: 'Audit Log', render: page => {
        page.append(el('h1', { text: 'Audit Log' }));
        if (!g.auditLog.length) page.append(el('p', { style: 'color:var(--text-muted)', text: 'Nothing has happened yet.' }));
        for (const a of g.auditLog) {
          const u = DC.db.users[a.actorId];
          page.append(el('div', { class: 'audit-row' }, DC.avatarEl(u, 24),
            el('span', { html: `<b>${esc(u?.displayName || '?')}</b> ${esc(a.action)}` }),
            el('small', { text: DC.fmtSince(a.ts) })));
        }
      }},
    ]},
    { items: ['---', { label: 'Delete Server', danger: true, action: async () => {
      if (g.ownerId !== me.id) return DC.toast('Only the owner can delete the server', 'error');
      const v = await DC.prompt({ title: `Delete '${g.name}'`, sub: 'This action cannot be undone.', label: `Enter the server name to confirm` });
      if (v === g.name) {
        DC.guildChannels(gid).forEach(c => { delete DC.db.channels[c.id]; delete DC.db.messages[c.id]; });
        delete DC.db.guilds[gid]; DC.save();
        document.querySelector('.settings-screen')?.remove();
        DC.nav({ view: 'friends', guildId: null });
      } else if (v !== null) DC.toast('Name did not match', 'error');
    }}]},
  ];
  settingsShell(pages, initial);
};

/* roles editor */
function renderRoles(page, g) {
  page.append(el('h1', { text: 'Roles' }));
  const wrap = el('div', { class: 'roles-editor' });
  const listCol = el('div', { class: 'roles-list' });
  const editCol = el('div', { class: 'role-edit' });
  wrap.append(listCol, editCol);
  page.append(wrap);
  let current = g.roles.find(r => r.id !== 'r_everyone') || g.roles[0];

  function renderList() {
    listCol.innerHTML = '';
    const createBtn = el('button', { text: '+ Create Role', style: 'color:var(--text-link)' });
    createBtn.onclick = () => {
      const role = { id: 'r_' + DC.uid(), name: 'new role', color: '#99aab5', hoist: false, mentionable: false,
        position: Math.max(...g.roles.map(r => r.position)) + 1, perms: ['SEND_MESSAGES','ADD_REACTIONS','ATTACH_FILES','CONNECT','CREATE_INVITE'] };
      g.roles.unshift(role); DC.audit(g.id, 'created a role'); DC.save();
      current = role; renderList(); renderEdit();
    };
    listCol.append(createBtn);
    const ordered = [...g.roles].sort((a, b) => b.position - a.position);
    for (const r of ordered) {
      const b = el('button', { class: current === r ? 'active' : '' }, el('i', { style: `background:${r.color}` }), el('span', { text: r.name, style: 'flex:1;overflow:hidden;text-overflow:ellipsis' }));
      if (r.id !== 'r_everyone') {
        const move = dir => e => {
          e.stopPropagation();
          const i = ordered.indexOf(r);
          const swap = ordered[i + dir];
          if (!swap || swap.id === 'r_everyone') return;
          [r.position, swap.position] = [swap.position, r.position];
          DC.audit(g.id, 'reordered roles'); DC.save(); renderList();
        };
        b.append(el('span', { class: 'role-order-btns' },
          el('button', { text: '▲', 'aria-label': 'Move role up', onclick: move(-1) }),
          el('button', { text: '▼', 'aria-label': 'Move role down', onclick: move(1) })));
      }
      b.onclick = () => { current = r; renderList(); renderEdit(); };
      listCol.append(b);
    }
  }
  function renderEdit() {
    editCol.innerHTML = '';
    const r = current;
    const isEveryone = r.id === 'r_everyone';
    const lbl = t => el('label', { text: t, style: 'display:block;font-size:12px;font-weight:700;text-transform:uppercase;color:var(--header-secondary);margin:12px 0 6px' });
    const nameIn = el('input', { type: 'text', value: r.name, disabled: isEveryone ? '' : undefined, maxlength: 100, style: 'width:100%;height:36px;padding:8px' });
    const commitName = () => { const v = nameIn.value.trim(); if (v && v !== r.name) { r.name = v; DC.audit(g.id, `renamed role to ${v}`); DC.save(); renderList(); } };
    nameIn.oninput = () => { const v = nameIn.value.trim(); if (v) { r.name = v; const lbl = listCol.querySelector('button.active span'); if (lbl) lbl.textContent = v; } };
    nameIn.onchange = commitName;
    editCol.append(lbl('Role Name'), nameIn);
    if (!isEveryone) {
      const colorIn = el('input', { type: 'color', value: r.color, style: 'width:60px;height:36px;padding:2px;cursor:pointer' });
      colorIn.oninput = () => { r.color = colorIn.value; DC.save(); renderList(); };
      editCol.append(lbl('Role Color'), colorIn);
      editCol.append(switchRow('Display role members separately', 'Hoists this role in the member list.', () => r.hoist, v => { r.hoist = v; DC.save(); }));
      editCol.append(switchRow('Allow anyone to @mention this role', '', () => r.mentionable, v => { r.mentionable = v; DC.save(); }));
    }
    editCol.append(el('h2', { text: 'Permissions', style: 'font-size:12px;text-transform:uppercase;color:var(--header-secondary);margin:20px 0 4px' }));
    for (const [key, name, desc] of DC.PERMS) {
      const has = () => r.perms.includes(key);
      const sw = el('div', { class: 'switch' + (has() ? ' on' : '') });
      sw.onclick = () => {
        const i = r.perms.indexOf(key);
        i >= 0 ? r.perms.splice(i, 1) : r.perms.push(key);
        sw.classList.toggle('on', has());
        DC.audit(g.id, `updated permissions for ${r.name}`); DC.save();
      };
      editCol.append(el('div', { class: 'perm-row' }, el('div', {}, el('strong', { text: name }), el('small', { text: desc })), sw));
    }
    if (!isEveryone) {
      editCol.append(el('button', { class: 'btn danger', text: 'Delete Role', style: 'margin-top:16px', onclick: async () => {
        if (await DC.confirm({ title: `Delete '${r.name}'?`, text: 'This will remove the role from all members.', confirmLabel: 'Delete' })) {
          g.roles = g.roles.filter(x => x !== r);
          for (const m of Object.values(g.members)) m.roles = m.roles.filter(id => id !== r.id);
          DC.audit(g.id, `deleted role ${r.name}`); DC.save();
          current = g.roles[0]; renderList(); renderEdit();
        }
      }}));
    }
  }
  renderList(); renderEdit();
}

/* apply appearance settings */
DC.applySettings = () => {
  const s = DC.getSettings();
  document.body.classList.toggle('theme-light', s.theme === 'light');
  document.body.classList.toggle('theme-amoled', s.theme === 'amoled');
  document.body.classList.toggle('theme-custom', s.theme === 'custom');
  document.body.classList.toggle('compact-mode', s.messageDisplay === 'compact');
  document.body.classList.toggle('reduce-motion', s.reduceMotion);
  document.documentElement.style.setProperty('--font-scale', s.fontScale + 'px');
  document.body.style.filter = s.saturation < 100 ? `saturate(${s.saturation}%)` : '';
  // custom theme → CSS variable overrides
  const root = document.documentElement.style;
  const vars = ['--bg-primary','--bg-secondary','--bg-secondary-alt','--bg-tertiary','--bg-floating','--brand','--brand-hover','--text-normal','--header-primary'];
  if (s.theme === 'custom' && s.customTheme) {
    const c = s.customTheme;
    root.setProperty('--bg-primary', c.primary);
    root.setProperty('--bg-secondary', c.secondary);
    root.setProperty('--bg-secondary-alt', c.secondary);
    root.setProperty('--bg-tertiary', c.tertiary);
    root.setProperty('--bg-floating', c.tertiary);
    root.setProperty('--brand', c.brand);
    root.setProperty('--brand-hover', c.brand);
    root.setProperty('--text-normal', c.text);
    root.setProperty('--header-primary', c.text);
  } else {
    vars.forEach(v => root.removeProperty(v));
  }
};
})();
