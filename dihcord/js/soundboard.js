/* ===== soundboard.js — per-server sounds: upload, grid, play in voice ===== */
(() => {
const { el } = DC;

const FAV_KEY = () => 'dcclone.sound.fav.' + DC.session.userId;
const REC_KEY = () => 'dcclone.sound.recent.' + DC.session.userId;
const getList = k => { try { return JSON.parse(localStorage.getItem(k)) || []; } catch { return []; } };
const setList = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v.slice(0, 40))); } catch {} };

let audioEl = null;
let activeSounds = new Map(); // soundId -> { audio, timeout }

/* play a sound locally, and (if in a voice call) broadcast it to the room so
   everyone hears it — mirrors Discord's soundboard. */
DC.playSound = (sound, { broadcast = true } = {}) => {
  // stop previous instance of the same sound to prevent stacking
  DC.stopSound(sound.id);
  try {
    const a = DC.playAudioSmart(sound.url, (sound.volume ?? 100) / 100);
    // auto-cleanup when the sound finishes
    const cleanup = () => { activeSounds.delete(sound.id); };
    a.onended = cleanup;
    a.onerror = cleanup;
    activeSounds.set(sound.id, { audio: a });
    audioEl = a;
    // safety timeout: stop after 30s in case onended doesn't fire
    setTimeout(() => { if (activeSounds.has(sound.id)) DC.stopSound(sound.id); }, 30000);
  } catch {}
  // remember recents
  const rec = getList(REC_KEY()).filter(id => id !== sound.id);
  rec.unshift(sound.id); setList(REC_KEY(), rec);
  // broadcast to the current voice room via the ephemeral RTC signal channel
  if (broadcast && DC.voice.channelId && DC.rtc.broadcastSound) DC.rtc.broadcastSound(sound);
};

/* stop a specific sound */
DC.stopSound = soundId => {
  const entry = activeSounds.get(soundId);
  if (entry) {
    try { entry.audio.pause(); entry.audio.currentTime = 0; } catch {}
    activeSounds.delete(soundId);
  }
};

/* stop ALL playing sounds (called when leaving VC) */
DC.stopAllSounds = () => {
  for (const [id, entry] of activeSounds) {
    try { entry.audio.pause(); entry.audio.currentTime = 0; } catch {}
  }
  activeSounds.clear();
};

DC.soundFav = { list: () => getList(FAV_KEY()), toggle(id) { const l = getList(FAV_KEY()); const i = l.indexOf(id); i >= 0 ? l.splice(i, 1) : l.unshift(id); setList(FAV_KEY(), l); return i < 0; } };

/* all sounds available to me (from servers I'm in) */
function allSounds() {
  const out = [];
  for (const g of Object.values(DC.db.guilds)) {
    if (!g.members[DC.session.userId]) continue;
    for (const s of (g.sounds || [])) out.push({ ...s, guildId: g.id, guildName: g.name });
  }
  return out;
}
function findSound(id) { return allSounds().find(s => s.id === id); }

/* ---------- soundboard popover (composer + voice) ---------- */
DC.openSoundboard = anchor => {
  const pop = el('div', { class: 'picker-pop soundboard-pop' });
  const search = el('input', { placeholder: 'Search sounds', 'aria-label': 'Search sounds' });
  const stopBtn = el('button', { class: 'sound-stop-btn', html: DC.I.x, title: 'Stop all sounds', 'aria-label': 'Stop all sounds', onclick: () => { DC.stopAllSounds(); DC.rtc.broadcastStopSounds?.(); DC.toast('Stopped all sounds'); } });
  pop.append(el('div', { class: 'p-search', style: 'display:flex;gap:8px;align-items:center' }, search, stopBtn));
  const body = el('div', { class: 'picker-body' });
  pop.append(body);
  const currentGuild = DC.state.guildId;

  function render(q) {
    body.innerHTML = '';
    q = (q || '').toLowerCase();
    const all = allSounds().filter(s => !q || s.name.toLowerCase().includes(q));
    const section = (label, sounds) => {
      if (!sounds.length) return;
      body.append(el('div', { class: 'picker-cat', text: label }));
      const grid = el('div', { class: 'sound-grid' });
      for (const s of sounds) grid.append(soundCell(s));
      body.append(grid);
    };
    if (!q) {
      const favs = DC.soundFav.list().map(findSound).filter(Boolean);
      section('Favorites', favs);
      const rec = getList(REC_KEY()).map(findSound).filter(Boolean).slice(0, 8);
      section('Recently Used', rec);
    }
    const byGuild = {};
    for (const s of all) (byGuild[s.guildId] = byGuild[s.guildId] || []).push(s);
    const gids = Object.keys(byGuild).sort((a, b) => (a === currentGuild ? -1 : 0) - (b === currentGuild ? -1 : 0));
    for (const gid of gids) section(DC.db.guilds[gid].name, byGuild[gid]);
    if (!body.children.length) body.append(el('div', { class: 'empty-state' },
      el('div', { class: 'svg-art', html: DC.I.megaphone }),
      el('p', { text: 'No sounds yet. Add some in Server Settings → Soundboard!' })));
  }
  function soundCell(s) {
    const fav = DC.soundFav.list().includes(s.id);
    const cell = el('button', { class: 'sound-cell', title: s.name },
      el('span', { class: 'sound-emoji', text: s.emoji || '🔊' }),
      el('span', { class: 'sound-name', text: s.name }));
    const star = el('span', { class: 'sound-star' + (fav ? ' on' : ''), html: DC.I.star });
    star.onclick = e => { e.stopPropagation(); const on = DC.soundFav.toggle(s.id); star.classList.toggle('on', on); };
    cell.append(star);
    cell.onclick = () => DC.playSound(s);
    return cell;
  }
  render('');
  search.addEventListener('input', () => render(search.value));
  DC.openLayer(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.position = 'fixed';
  pop.style.left = Math.max(8, Math.min(r.right - 424, innerWidth - 432)) + 'px';
  pop.style.top = Math.max(8, r.top - 380) + 'px';
  search.focus();
};

/* ---------- server settings: soundboard manager ---------- */
DC.renderSoundboardSettings = (page, gid) => {
  const g = DC.db.guilds[gid];
  g.sounds = g.sounds || [];
  page.append(el('h1', { text: 'Soundboard' }));
  page.append(el('p', { style: 'color:var(--text-muted);margin-bottom:12px', text: 'Upload short sound clips (MP3/OGG/WAV, under 512 KB). Members can play them in voice channels.' }));
  const file = el('input', { type: 'file', accept: 'audio/*', class: 'hidden' });
  const uploadBtn = el('button', { class: 'btn primary', text: 'Upload Sound', onclick: () => file.click() });
  file.onchange = async () => {
    const f = file.files[0]; if (!f) return;
    file.value = '';
    // no size restriction — large files go to the upload host, small ones inline
    uploadBtn.disabled = true; uploadBtn.textContent = 'Uploading…';
    const result = await DC.uploadFile(f);
    uploadBtn.disabled = false; uploadBtn.textContent = 'Upload Sound';
    if (!result) return;
    const name = f.name.replace(/\.\w+$/, '').replace(/[^\w -]+/g, '').trim().slice(0, 32) || 'sound';
    g.sounds.push({ id: DC.uid(), name, url: result.url, emoji: '🔊', volume: 100 });
    DC.audit(gid, `added sound ${name}`); DC.save();
    document.querySelectorAll('.settings-screen')[0]?.remove(); DC.openGuildSettings(gid, 'Soundboard');
  };
  page.append(uploadBtn, file);
  if (!g.sounds.length) page.append(el('p', { style: 'color:var(--text-muted);margin-top:16px', text: 'No sounds yet.' }));
  for (const s of g.sounds) {
    const emojiIn = el('input', { type: 'text', value: s.emoji || '🔊', maxlength: 4, style: 'width:48px;text-align:center;font-size:18px' });
    emojiIn.onchange = () => { s.emoji = emojiIn.value.trim() || '🔊'; DC.save(); };
    const nameIn = el('input', { type: 'text', value: s.name, style: 'width:160px' });
    nameIn.onchange = () => { s.name = nameIn.value.trim() || s.name; nameIn.value = s.name; DC.save(); };
    const vol = el('input', { type: 'range', min: 0, max: 100, value: s.volume ?? 100, style: 'width:100px' });
    vol.oninput = () => { s.volume = +vol.value; DC.save(); };
    page.append(el('div', { class: 'sound-manage-row' },
      emojiIn, nameIn,
      el('button', { class: 'btn secondary', text: 'Play', onclick: () => DC.playSound(s, { broadcast: false }) }),
      vol,
      el('button', { class: 'btn danger', text: 'Delete', onclick: () => { g.sounds = g.sounds.filter(x => x !== s); DC.save(); document.querySelectorAll('.settings-screen')[0]?.remove(); DC.openGuildSettings(gid, 'Soundboard'); } })));
  }
};

DC.findSound = findSound;
})();
