/* ===== vencord.js — client-mod plugin system (Vencord-style) ===== */
(() => {
const { el } = DC;

/* ---- modding API: real hook points third-party plugin code can attach to.
   This is what QuickCSS-style plugins couldn't do — arbitrary JS gets to
   observe/alter message send & receive, decorate rendered messages, and
   register its own slash commands, all through one documented surface. */
DC.api = {
  version: '1.0.0',
  _hooks: { messageSend: [], messageReceive: [], render: [], ready: [] },
  _commands: {},
  /* fn(content, channel) -> string | undefined. Return a string to replace
     the outgoing message content (e.g. auto-translate, text filters). Runs
     before slash commands are parsed. */
  onMessageSend(fn) { this._hooks.messageSend.push(fn); return () => this._off('messageSend', fn); },
  /* fn(message, channel) — fires for every message added locally, including
     your own and bot/system messages. */
  onMessageReceive(fn) { this._hooks.messageReceive.push(fn); return () => this._off('messageReceive', fn); },
  /* fn(rowEl, message) — fires once per rendered message row, so plugins
     can inject badges/buttons/decorations into the DOM. */
  onRender(fn) { this._hooks.render.push(fn); return () => this._off('render', fn); },
  /* fn() — fires once immediately if already logged in, otherwise the next
     time a session starts. */
  onReady(fn) { this._hooks.ready.push(fn); if (DC.session?.userId) { try { fn(); } catch (e) { console.warn('[plugin] onReady failed', e); } } return () => this._off('ready', fn); },
  /* register a `/name` slash command available alongside the built-ins.
     handler(arg, channel) -> string | null. Returning null/undefined sends
     nothing (handler did its own thing, e.g. posted directly). */
  registerCommand(name, desc, handler) { this._commands[name] = { desc, handler }; },
  unregisterCommand(name) { delete this._commands[name]; },
  _off(kind, fn) { this._hooks[kind] = this._hooks[kind].filter(f => f !== fn); },

  /* ---- advanced surface ---- */
  _settingsTabs: [],
  /* add a page under Settings → Plugins. render(page) gets the same page
     container a built-in settings page does — append whatever you want. */
  registerSettingsTab(label, render) { this._settingsTabs.push({ label, render }); },
  /* global keydown, independent of any focused element (capture phase) —
     for plugin-defined keybinds. Returns an unsubscribe function. */
  onKeydown(fn) { document.addEventListener('keydown', fn, true); return () => document.removeEventListener('keydown', fn, true); },
  /* small per-plugin persistence namespace, so a plugin can remember state
     across reloads without clobbering another plugin's (or the app's) keys. */
  storage: {
    get(pluginId, key, fallback) { try { const v = JSON.parse(localStorage.getItem(`dcplugin.${pluginId}.${key}`)); return v === null ? fallback : v; } catch { return fallback; } },
    set(pluginId, key, val) { try { localStorage.setItem(`dcplugin.${pluginId}.${key}`, JSON.stringify(val)); } catch {} },
  },
  /* convenience access to the app's own primitives, so a plugin doesn't have
     to poke at DC internals to build UI consistent with the rest of the app. */
  ui: { el: (...a) => DC.el(...a), toast: (...a) => DC.toast(...a), confirm: (...a) => DC.confirm(...a) },
  _runMessageSend(content, ch) {
    let out = content;
    for (const fn of this._hooks.messageSend) {
      try { const r = fn(out, ch); if (typeof r === 'string') out = r; }
      catch (e) { console.warn('[plugin] messageSend hook failed', e); }
    }
    return out;
  },
  _runMessageReceive(msg, ch) {
    for (const fn of this._hooks.messageReceive) { try { fn(msg, ch); } catch (e) { console.warn('[plugin] messageReceive hook failed', e); } }
  },
  _runRender(rowEl, msg) {
    for (const fn of this._hooks.render) { try { fn(rowEl, msg); } catch (e) { console.warn('[plugin] render hook failed', e); } }
  },
  _runReady() {
    for (const fn of this._hooks.ready) { try { fn(); } catch (e) { console.warn('[plugin] ready hook failed', e); } }
  },
};

/* user-authored plugins: arbitrary JS pasted in Settings → Vencord →
   Community Plugins, run once on enable/load with DC (and DC.api) in scope.
   This is the actual "install a mod" path — the fixed toggles below are
   built-in plugins; these are anyone's. */
function customPluginsState() {
  const s = DC.getSettings();
  s.customPlugins = s.customPlugins || []; // [{id, name, code, enabled}]
  return s.customPlugins;
}
DC.runCustomPlugins = () => {
  for (const p of customPluginsState()) {
    if (!p.enabled) continue;
    try { new Function('DC', p.code)(DC); }
    catch (e) { console.warn(`[plugin] "${p.name}" threw on load:`, e); DC.toast?.(`Plugin "${p.name}" failed: ${e.message}`, 'error'); }
  }
};

const PLUGINS = [
  { id: 'messageLogger', name: 'MessageLogger', author: 'clone-devs',
    desc: 'Keeps a local copy of messages that get deleted and shows them in red. Only you see them.' },
  { id: 'silentTyping', name: 'SilentTyping', author: 'clone-devs',
    desc: 'Never broadcast the typing indicator. Type in total secrecy.' },
  { id: 'fakeNitro', name: 'FakeNitro', author: 'clone-devs',
    desc: 'Gives you the Nitro badge and raises your upload cap. The shareholders hate this one.' },
  { id: 'hideBlocked', name: 'HideBlockedMessages', author: 'clone-devs',
    desc: 'Completely hides messages from blocked users instead of showing a collapsed row.' },
  { id: 'quickCss', name: 'QuickCSS', author: 'clone-devs',
    desc: 'Live CSS editor injected on top of the app. Theme anything.' },
];

function vcState() {
  const s = DC.getSettings();
  s.vencord = s.vencord || { enabled: {}, quickCss: '' };
  s.vencord.enabled = s.vencord.enabled || {};
  return s.vencord;
}

DC.vencordOn = id => { try { return !!vcState().enabled[id]; } catch { return false; } };

DC.vencord = {
  plugins: PLUGINS,
  toggle(id) {
    const vc = vcState();
    vc.enabled[id] = !vc.enabled[id];
    if (id === 'fakeNitro') { const me = DC.me(); me.nitro = vc.enabled[id]; }
    if (id === 'quickCss') this.applyQuickCss();
    DC.save();
    return vc.enabled[id];
  },
  applyQuickCss() {
    let style = document.getElementById('quickcss');
    if (!style) { style = document.createElement('style'); style.id = 'quickcss'; document.head.append(style); }
    style.textContent = DC.vencordOn('quickCss') ? (vcState().quickCss || '') : '';
  },
  uploadCapMB() {
    const base = DC.store.mode === 'firebase' ? 1.5 : 8;
    return DC.vencordOn('fakeNitro') ? base * 2 : base;
  },
  renderPage(page) {
    page.append(el('div', { class: 'vc-banner' },
      el('span', { html: DC.I.plug }),
      el('div', {},
        el('strong', { text: 'Vencord (clone edition)' }),
        el('p', { text: 'Client plugins that mod the app live. All original code — same energy as the real thing.' }))));
    for (const p of PLUGINS) {
      const on = DC.vencordOn(p.id);
      const sw = el('div', { class: 'switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': on });
      sw.onclick = () => {
        const now = DC.vencord.toggle(p.id);
        sw.classList.toggle('on', now);
        DC.toast(`${p.name} ${now ? 'enabled' : 'disabled'}`, 'success');
        if (p.id === 'quickCss') qcWrap.classList.toggle('hidden', !now);
      };
      page.append(el('div', { class: 'vc-plugin-card' },
        el('div', {}, el('strong', { text: p.name }), el('small', { text: p.desc }), el('span', { class: 'by', text: 'by ' + p.author })),
        sw));
    }
    const qcWrap = el('div', { class: DC.vencordOn('quickCss') ? '' : 'hidden' });
    qcWrap.append(el('h2', { text: 'QuickCSS', style: 'font-size:12px;text-transform:uppercase;color:var(--header-secondary);margin:20px 0 8px' }));
    const ta = el('textarea', { class: 'quickcss-editor', spellcheck: 'false', placeholder: '/* e.g. */\n.msg:hover { background: rgba(88,101,242,.08); }\n.guild-btn { border-radius: 8px !important; }' });
    ta.value = vcState().quickCss || '';
    let deb = null;
    ta.addEventListener('input', () => {
      clearTimeout(deb);
      deb = setTimeout(() => { vcState().quickCss = ta.value; DC.save(); DC.vencord.applyQuickCss(); }, 400);
    });
    qcWrap.append(ta);
    page.append(qcWrap);

    // ---- Community Plugins: real arbitrary-JS plugins, not fixed toggles ----
    page.append(el('h2', { text: 'Community Plugins', style: 'font-size:12px;text-transform:uppercase;color:var(--header-secondary);margin:28px 0 4px' }));
    page.append(el('p', { class: 'field-note', style: 'margin-bottom:12px', html:
      `Paste JS to run with <code>DC</code> in scope. Use <code>DC.api</code> to hook message send/receive, decorate rendered messages, or add a <code>/command</code> — see the example below.` }));
    const list = el('div', { class: 'vc-custom-list' });
    page.append(list);
    const renderList = () => {
      list.innerHTML = '';
      for (const p of customPluginsState()) {
        const sw = el('div', { class: 'switch' + (p.enabled ? ' on' : ''), role: 'switch', 'aria-checked': p.enabled });
        sw.onclick = () => {
          p.enabled = !p.enabled; DC.save(); sw.classList.toggle('on', p.enabled);
          if (p.enabled) { try { new Function('DC', p.code)(DC); DC.toast(`${p.name} enabled`, 'success'); } catch (e) { DC.toast(`${p.name} failed: ${e.message}`, 'error'); p.enabled = false; sw.classList.remove('on'); DC.save(); } }
          else DC.toast(`${p.name} disabled (takes full effect on reload)`, 'info');
        };
        const editBtn = el('button', { class: 'btn secondary', text: 'Edit' });
        const delBtn = el('button', { class: 'btn secondary', html: DC.I.trash, style: 'color:var(--red)' });
        delBtn.onclick = () => { const i = customPluginsState().indexOf(p); if (i >= 0) customPluginsState().splice(i, 1); DC.save(); renderList(); };
        const card = el('div', { class: 'vc-plugin-card' },
          el('div', {}, el('strong', { text: p.name }), el('small', { text: p.code.length + ' chars of pure trust' })),
          editBtn, sw, delBtn);
        editBtn.onclick = () => openPluginEditor(p, renderList);
        delBtn.style.marginLeft = '4px';
        list.append(card);
      }
    };
    renderList();
    const addBtn = el('button', { class: 'btn secondary', text: '+ New Plugin', style: 'margin-top:8px' });
    addBtn.onclick = () => openPluginEditor(null, renderList);
    page.append(addBtn);
  },
};

/* modal editor for one custom plugin's name + code */
function openPluginEditor(existing, onSave) {
  const isNew = !existing;
  const p = existing || { id: DC.uid(), name: 'My Plugin', code: EXAMPLE_PLUGIN, enabled: false };
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'modal', style: 'width:600px;max-width:92vw' });
  layer.append(box);
  const close = () => { layer.remove(); document.removeEventListener('keydown', escH); };
  const escH = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escH);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });
  document.body.append(layer);

  const nameInput = el('input', { type: 'text', value: p.name, style: 'width:100%;height:36px;padding:0 8px;margin-bottom:10px' });
  const codeInput = el('textarea', { class: 'quickcss-editor', spellcheck: 'false', style: 'height:280px' });
  codeInput.value = p.code;
  box.append(
    el('div', { class: 'modal-head' }, el('h2', { text: (isNew ? 'New' : 'Edit') + ' Plugin' })),
    el('div', { class: 'modal-body' },
      el('label', { text: 'Name', style: 'font-size:12px;color:var(--header-secondary);display:block;margin-bottom:4px' }),
      nameInput,
      el('label', { text: 'Code', style: 'font-size:12px;color:var(--header-secondary);display:block;margin-bottom:4px' }),
      codeInput),
    el('div', { class: 'modal-foot' },
      el('button', { class: 'btn secondary', text: 'Cancel', onclick: close }),
      el('button', { class: 'btn', text: isNew ? 'Add' : 'Save', onclick: () => {
        p.name = nameInput.value.trim() || 'My Plugin';
        p.code = codeInput.value;
        if (isNew) customPluginsState().push(p);
        DC.save();
        close();
        onSave();
      } })));
}
const EXAMPLE_PLUGIN = `// Example: tag every outgoing message with a suffix, and add a /roll-like command
DC.api.onMessageSend((content, ch) => content + ' (sent via plugin)');

DC.api.registerCommand('lucky', 'Print a lucky number', () => {
  return 'Your lucky number is ' + (1 + Math.floor(Math.random() * 100));
});

DC.api.onRender((rowEl, msg) => {
  // runs once per rendered message row — decorate the DOM here
});
`;
})();
