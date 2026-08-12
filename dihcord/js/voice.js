/* ===== voice.js — voice channels & DM calls: real P2P audio via rtc.js ===== */
(() => {
const { el } = DC;

function micOpts() {
  const vs = DC.getSettings().voice || {};
  return { audio: {
    echoCancellation: vs.ec !== false,
    noiseSuppression: vs.ns !== false,
    autoGainControl: vs.agc !== false,
    // Chrome's ML-based background-noise removal (Krisp-like). Harmless no-op
    // on browsers that don't recognize it — getUserMedia ignores unknown keys
    // rather than throwing, so this is safe everywhere.
    voiceIsolation: vs.ns !== false,
    // high-quality voice: 48kHz sample rate, low-latency single channel capture
    sampleRate: 48000,
    channelCount: 1,
    latency: 0.01,
    // prefer opus high quality
    // `ideal`, NOT `exact`: vs.inputId is saved in synced account settings
    // (DC.getSettings() is per-user, not per-browser), so picking a specific
    // mic on one computer propagates that exact device id to every other
    // computer signed into the same account. `exact` makes getUserMedia
    // throw OverconstrainedError the instant that literal hardware doesn't
    // exist on THIS machine — caught by connect()'s try/catch, which then
    // silently continues the call with no real mic input at all (just the
    // silent synthetic track from ensureAudioGraph). That's exactly "I can
    // hear them but my mic never gets through" on whichever machine doesn't
    // physically have that device. `ideal` asks for it but gracefully falls
    // back to this machine's actual default mic when it's not present.
    ...(vs.inputId ? { deviceId: { ideal: vs.inputId } } : {}),
  } };
}

const V = DC.voice = {
  channelId: null, muted: false, deafened: false,
  micStream: null, camStream: null, screenStream: null,
  rawStream: null, audioCtx: null, mixDest: null,
  analyser: null, speaking: false, level: 0,
};

function roomLabel(id) {
  const ch = DC.db.channels[id];
  if (ch) return { name: ch.name, sub: DC.db.guilds[ch.guildId]?.name || '', guildId: ch.guildId };
  if (id.startsWith('call_')) {
    const dm = DC.db.dmChannels[id.slice(5)];
    if (dm) return { name: DC.dmTitle(dm), sub: 'Voice Call', guildId: null };
  }
  return { name: 'Voice', sub: '', guildId: null };
}
DC.voiceRoomLabel = roomLabel;

let gainNode = null, pttActive = false;
let screenAudioSrc = null, screenAudioGain = null;
const duckLoops = new Map(); // gainNode -> rAF id

/* Why this exists: getDisplayMedia's/getUserMedia's echoCancellation:true
   (still requested below, both places) is asked for, but for "Share Entire
   Screen" system-audio capture or a monitor/loopback input device, browsers
   commonly don't actually apply AEC to that track — it's really only
   reliable for tab capture. Without something else, sharing system audio
   means everyone else's voices (played out of your speakers) get picked up
   and sent right back to them as an echo.
   Since rtc.js already has a clean Web Audio node summing everyone else's
   actual voice (not a guess reconstructed from what leaked into the capture),
   that's used as ground truth here: whenever it says someone else is
   currently talking, the shared audio gets ducked hard for the duration,
   then eased back up once they stop. This won't catch a *quiet* echo under
   the ducking threshold, and it can't do anything about echo of your OWN
   voice (neither capture path picks up your own mic, so that was never a
   factor) — but it eliminates the loud, obvious "everyone hears themselves"
   case, which was the actual complaint. */
function startDucking(gain) {
  if (!gain || duckLoops.has(gain)) return;
  const loop = () => {
    if (gain.context.state === 'closed') { duckLoops.delete(gain); return; }
    const lvl = DC.rtc.remoteLevel ? DC.rtc.remoteLevel() : 0;
    const target = lvl > 0.025 ? 0.12 : 1;
    gain.gain.setTargetAtTime(target, gain.context.currentTime, target < 1 ? 0.04 : 0.35); // duck fast, release slow (no chopiness)
    duckLoops.set(gain, requestAnimationFrame(loop));
  };
  duckLoops.set(gain, requestAnimationFrame(loop));
}
function stopDucking(gain) { const id = duckLoops.get(gain); if (id) cancelAnimationFrame(id); duckLoops.delete(gain); }

/* Build a persistent Web Audio graph with a mix destination. Mic AND screenshare
   audio both feed into this one destination, producing a single outgoing audio
   track. This is what actually makes screen audio reach peers on Linux/PipeWire:
   getDisplayMedia returns screen audio as a separate track that setStream() would
   otherwise drop, so we mix it into the mic stream instead. */
function ensureAudioGraph() {
  if (V.audioCtx) return;
  // 'interactive' latencyHint asks the browser for the smallest safe buffer
  // size instead of the default balanced/playback buffering — this shaves
  // real, audible milliseconds off the mic → mix → outgoing-track path.
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  V.audioCtx = ctx;
  V.mixDest = ctx.createMediaStreamDestination();
  V.micStream = V.mixDest.stream; // the single mixed MIC audio stream sent to peers
  // Give WebRTC an explicit encoder hint. The outgoing mix is speech, while
  // screen/system audio below is full-range program material; treating both
  // as generic audio can produce an unnecessarily quiet or smeared voice.
  V.micStream.getAudioTracks().forEach(t => { try { t.contentHint = 'speech'; } catch {} });
  // Screenshare/system audio gets its own, entirely separate destination —
  // NOT mixed into V.mixDest/V.micStream. It's sent to peers as a second,
  // independent audio track (see connectScreenAudioTrack below /
  // DC.rtc.setScreenAudioStream), which is what lets anyone mute or adjust
  // someone's screenshare audio without touching their mic, and keeps every
  // bit of the mic-focused processing chain (noise gate, AGC, de-esser,
  // compressor, saturator — see buildProcNodes) from ever touching it,
  // since it never passes through that chain at all.
  V.screenAudioDest = ctx.createMediaStreamDestination();
  V.screenAudioDest.stream.getAudioTracks().forEach(t => { try { t.contentHint = 'music'; } catch {} });
  resumeCtx(ctx);
}
/* Push the current screen-audio destination's track to every peer (or stop
   sending one, once nothing feeds it anymore). Ref-counted across the two
   independent sources that can feed V.screenAudioDest (getDisplayMedia
   audio from mixScreenAudio, and a shared loopback/monitor input device
   from shareAudioDevice) so stopping one while the other is still active
   doesn't cut audio the other is still supplying. */
let screenAudioRefs = 0;
function connectScreenAudioTrack(delta) {
  screenAudioRefs = Math.max(0, screenAudioRefs + delta);
  DC.rtc?.setScreenAudioStream?.(screenAudioRefs > 0 ? V.screenAudioDest.stream : null);
}
/* Chrome's autoplay-suspension policy can leave a freshly-created
   AudioContext in `suspended` state whenever creation happens even one
   microtask away from a direct user gesture (e.g. after an `await
   getUserMedia(...)`, which is exactly the pattern every capture path here
   uses) — and Chrome is notably stricter about this than other engines. A
   suspended context never actually renders audio: every node in the graph
   (including a MediaStreamAudioDestinationNode feeding either a live call's
   outgoing track or a MediaRecorder for a voice message) just produces
   silence forever, with no error thrown anywhere. That is exactly what
   "the audio message plays but is dead silent" looks like — correct
   duration, correct waveform UI, zero actual signal. Explicitly resuming
   (and re-resuming on visibility change, since some browsers also suspend a
   running context when the tab is backgrounded) closes that gap. */
function resumeCtx(ctx) {
  if (!ctx) return;
  const tryResume = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  tryResume();
  document.addEventListener('visibilitychange', tryResume);
  document.addEventListener('pointerdown', tryResume, { once: true, capture: true });
}
/* Mix a screenshare stream's audio track into the separate outgoing
   screen-audio track (kept apart from the mic mix — see ensureAudioGraph). */
function mixScreenAudio(stream) {
  disconnectScreenAudio();
  if (!V.audioCtx) ensureAudioGraph();
  // The outgoing screen-audio track is produced by V.screenAudioDest (a
  // MediaStreamAudioDestinationNode on V.audioCtx). If that context is
  // suspended — which Chrome does to any context created a tick after a
  // user gesture, the exact pattern ensureAudioGraph() hits — the node emits
  // pure silence, so peers receive a live but dead-silent screen-audio track
  // ("I'm sharing audio but no one can hear it"). Resume it explicitly here;
  // toggleScreen() is itself a click, so this runs inside a real gesture.
  V.audioCtx?.resume?.().catch(() => {});
  const audioTracks = stream.getAudioTracks();
  if (!audioTracks.length || !V.audioCtx || !V.screenAudioDest) return false;
  try {
    screenAudioSrc = V.audioCtx.createMediaStreamSource(new MediaStream(audioTracks));
    screenAudioGain = V.audioCtx.createGain();
    screenAudioGain.gain.value = 1;
    screenAudioSrc.connect(screenAudioGain);
    screenAudioGain.connect(V.screenAudioDest);
    // Do not run voice-oriented processing on shared app/system audio.  The
    // optional echo guard is deliberately opt-in: ducking game/video audio
    // every time somebody speaks makes a screenshare sound broken.  A headset
    // is the reliable way to prevent a speaker loopback from entering a whole
    // desktop capture; browsers cannot selectively subtract another app from
    // that capture after the OS has mixed it.
    if (DC.getSettings().voice?.screenEchoGuard) startDucking(screenAudioGain);
    connectScreenAudioTrack(1);
    console.info('[voice] screenshare audio routed as its own outgoing track');
    return true;
  } catch (e) { console.warn('[voice] screenshare audio mix failed', e); return false; }
}
function disconnectScreenAudio() {
  stopDucking(screenAudioGain);
  try { screenAudioSrc?.disconnect(); } catch {}
  try { screenAudioGain?.disconnect(); } catch {}
  if (screenAudioSrc || screenAudioGain) connectScreenAudioTrack(-1);
  screenAudioSrc = null; screenAudioGain = null;
}

/* ---- universal audio sharing via an input device (e.g. a PipeWire/Pulse "Monitor"
   source) mixed into the outgoing stream. Works in EVERY browser incl. Firefox,
   because it uses getUserMedia (the mic path), not getDisplayMedia. On Linux the
   monitor source is literally your system output — so this shares desktop audio. */
let deviceAudioStream = null, deviceAudioSrc = null, deviceAudioGain = null;
V.audioShareActive = () => !!deviceAudioStream;
V.shareAudioDevice = async (deviceId, silent) => {
  V.stopAudioShare();
  if (!V.audioCtx) ensureAudioGraph();
  V.audioCtx?.resume?.().catch(() => {}); // see mixScreenAudio: keep the outgoing screen-audio dest node running
  try {
    deviceAudioStream = await navigator.mediaDevices.getUserMedia({
      // echoCancellation MUST stay on here: a monitor/loopback source captures
      // everything coming out of your speakers, which includes the other call
      // participants' voices playing through rtc.js's hidden <audio> elements.
      // With AEC off that gets re-sent straight back into the call, so every
      // peer hears their own voice echoed back a moment later. AEC subtracts
      // exactly the audio the browser itself is playing (the known "render"
      // reference) from what's captured, which cancels that self-echo while
      // leaving everything else (music, game audio, etc.) intact. Noise
      // suppression/AGC stay off since they'd otherwise degrade that audio.
      audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
    });
    deviceAudioSrc = V.audioCtx.createMediaStreamSource(deviceAudioStream);
    deviceAudioGain = V.audioCtx.createGain();
    deviceAudioGain.gain.value = 1;
    deviceAudioSrc.connect(deviceAudioGain);
    deviceAudioGain.connect(V.screenAudioDest);
    if (DC.getSettings().voice?.screenEchoGuard) startDucking(deviceAudioGain);
    connectScreenAudioTrack(1);
    const s = myVoiceState(); if (s) { s.audioShare = true; DC.save(); }
    if (!silent) DC.toast('Sharing audio from that source into the call 🔊', 'success');
    DC.renderAll();
    return true;
  } catch (e) { DC.toast('Could not open that audio source: ' + e.message, 'error'); return false; }
};
/* try to silently pick a monitor/loopback input and start sharing it, without
   popping the menu — used to auto-turn-on audio sharing when a screen share
   starts without its own audio. Does nothing if no such device is visible yet
   (e.g. mic permission was never granted, so device labels are blank). */
async function tryAutoAudioShare() {
  if (V.audioShareActive()) return true;
  let devices = [];
  try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch { return false; }
  const isMonitor = l => /monitor|loopback|stereo mix|what u hear|desktop|blackhole|vb-cable|vb-audio/i.test(l);
  const monitor = devices.find(d => isMonitor(d.label));
  if (!monitor) return false;
  return V.shareAudioDevice(monitor.deviceId, true);
}
V.stopAudioShare = () => {
  stopDucking(deviceAudioGain);
  try { deviceAudioSrc?.disconnect(); } catch {}
  try { deviceAudioGain?.disconnect(); } catch {}
  if (deviceAudioSrc || deviceAudioGain) connectScreenAudioTrack(-1);
  deviceAudioStream?.getTracks().forEach(t => t.stop());
  deviceAudioStream = deviceAudioSrc = deviceAudioGain = null;
  const s = myVoiceState(); if (s) { s.audioShare = false; DC.save(); }
};

/* Detect OS so we can give the exact right one-time setup step. Browsers can't
   create a system-audio-loopback device themselves — that's an OS-level thing —
   so this is the practical ceiling of "works everywhere": once a monitor/loopback
   input EXISTS, shareAudioDevice() above already sends it to every peer on every
   OS/browser (it's plain getUserMedia, not getDisplayMedia). */
function detectOS() {
  const p = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
  const ua = navigator.userAgent.toLowerCase();
  if (p.includes('linux') || ua.includes('linux')) return 'linux';
  if (p.includes('mac') || ua.includes('mac')) return 'mac';
  if (p.includes('win') || ua.includes('win')) return 'windows';
  return 'other';
}
const OS_SETUP = {
  linux: {
    hint: 'Run this once, then reopen this menu — a "Monitor of…" source will appear',
    copy: 'pactl load-module module-loopback',
    label: 'ⓘ Linux: copy PipeWire/PulseAudio loopback command',
  },
  windows: {
    hint: 'Sound Settings → Recording → right-click → Show Disabled Devices → enable "Stereo Mix". No Stereo Mix option? Install VB-Cable (free) instead.',
    copy: null,
    label: 'ⓘ Windows: enable "Stereo Mix" to expose system audio',
  },
  mac: {
    hint: 'macOS has no built-in loopback device — install BlackHole (free, 2ch) or Loopback, then pick it here.',
    copy: null,
    label: 'ⓘ Mac: install BlackHole to expose system audio',
  },
  other: { hint: '', copy: null, label: 'ⓘ Pick a "Monitor"/loopback source to share desktop audio' },
};
/* picker: list audio inputs (monitors included) so the user can share system audio */
V.openAudioSharePicker = async anchor => {
  // need a permission grant once so device labels are populated
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); } catch {}
  let devices = [];
  try { devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch {}
  const items = [];
  if (V.audioShareActive()) items.push({ label: '■ Stop sharing audio', danger: true, action: () => V.stopAudioShare() });
  // surface monitor/loopback devices first — those carry system audio
  const isMonitor = l => /monitor|loopback|stereo mix|what u hear|desktop|blackhole|vb-cable|vb-audio/i.test(l);
  const sorted = devices.sort((a, b) => (isMonitor(b.label) ? 1 : 0) - (isMonitor(a.label) ? 1 : 0));
  for (const d of sorted) items.push({ label: (isMonitor(d.label) ? '🔊 ' : '🎙 ') + (d.label || 'Audio input'), hint: isMonitor(d.label) ? 'plays your system audio to everyone' : '', action: () => V.shareAudioDevice(d.deviceId) });
  const haveMonitor = devices.some(d => isMonitor(d.label));
  if (!devices.length) items.push({ label: 'No audio inputs found', action: () => {} });
  const os = OS_SETUP[detectOS()];
  items.push('---');
  if (!haveMonitor) {
    items.push({ label: os.label, hint: os.hint, action: () => {
      if (os.copy) { navigator.clipboard?.writeText(os.copy).catch(() => {}); DC.toast('Copied: ' + os.copy + ' — run it in a terminal, then reopen this menu.', 'success'); }
      else DC.toast(os.hint, 'info');
    } });
  } else {
    items.push({ label: 'ⓘ A system-audio source is already available above — pick it to share it', action: () => {} });
  }
  const r = anchor.getBoundingClientRect();
  DC.ctxMenu(r.left, r.bottom + 6, items);
};

/* Build the full noise-cancelling/voice-focus processing node set. Shared by
   both live call audio (connect(), below) and standalone voice-message
   recording (DC.voice.recordMessage) so a voice message gets exactly the
   same treatment as your voice in a call — same gate, same AGC, same
   limiter — not a second, weaker, copy-pasted version. */
function buildProcNodes(ctx) {
  // 1) two cascaded high-passes: a single biquad only rolls off at 6dB/oct,
  //    which barely touches AC hum/desk rumble. Two stages in series give a
  //    steeper ~12dB/oct slope that actually removes it below ~100 Hz.
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 100; hp.Q.value = 0.7;
  const hp2 = ctx.createBiquadFilter(); hp2.type = 'highpass'; hp2.frequency.value = 100; hp2.Q.value = 0.7;
  // 2) low-pass: keeps only the voice-relevant band, trims hiss/sibilance
  //    without dulling speech intelligibility
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 13000;
  // 2b) de-mud: cheap/bad mics (and rooms with boomy acoustics) almost always
  //    build up excess energy around 250-350Hz that makes voice sound boxy,
  //    muddy, or like it's coming from inside a bucket. Cutting it is one of
  //    the single biggest "sounds like a better mic" wins available.
  const deMud = ctx.createBiquadFilter(); deMud.type = 'lowshelf'; deMud.frequency.value = 300; deMud.gain.value = -4;
  // 2c) clarity: a broad boost around 2-2.5kHz — the range human hearing is
  //    most sensitive to and where consonants/articulation live. Cheap mics
  //    tend to be weak here (their cheap tiny diaphragms roll off upper-mids
  //    early), so this is what makes a muffled mic sound articulate again.
  const clarity = ctx.createBiquadFilter(); clarity.type = 'peaking'; clarity.frequency.value = 2200; clarity.Q.value = 0.9; clarity.gain.value = 2.5;
  // 2d) DYNAMIC de-esser: real studio vocal chains never use a static cut for
  //    sibilance/harshness — a fixed cut either isn't enough on a hard "S" or
  //    dulls the mic the rest of the time. This is a real sidechain
  //    de-esser: a side-tap bandpass (5.5-7kHz, where cheap-mic harshness and
  //    sibilance both live) drives an envelope follower that pulls this
  //    peaking filter's gain down ONLY while it detects sibilance, and lets
  //    it back to flat the instant it's gone (see runDeEsserLoop below).
  const deEsser = ctx.createBiquadFilter(); deEsser.type = 'peaking'; deEsser.frequency.value = 6300; deEsser.Q.value = 1.8; deEsser.gain.value = 0;
  const sideChainBP = ctx.createBiquadFilter(); sideChainBP.type = 'bandpass'; sideChainBP.frequency.value = 6300; sideChainBP.Q.value = 1.5;
  const sideChainAnalyser = ctx.createAnalyser(); sideChainAnalyser.fftSize = 512;
  // dead-end analyser branch — needs the same keep-alive as the gate/spectral
  // taps elsewhere in this file, or some browsers never actually pump it.
  // NOTE: the actual connections (sideChainBP->sideChainAnalyser->keepAlive)
  // are made in wireProcChain, not here — wireProcChain's blanket disconnect()
  // runs on every chain rebuild, so anything connected only once here would
  // get silently severed the first time the chain rebuilds (this exact class
  // of bug already bit the gate's keep-alive and the old voice-band analyser;
  // not repeating it a third time).
  const sideChainKeepAlive = ctx.createGain(); sideChainKeepAlive.gain.value = 0;
  // 3) presence boost: a gentle shelf lift above the clarity band — extra
  //    "air"/openness so speech cuts through more clearly, especially on
  //    quieter or farther-away mics.
  const presence = ctx.createBiquadFilter(); presence.type = 'highshelf'; presence.frequency.value = 3200; presence.gain.value = 1.6;
  // 4) real spectral noise reduction (see createNoiseGate below). Only
  //    active when the "Noise Suppression" setting is on.
  const gate = createNoiseGate(ctx);
  // 5) presence compressor: evens out volume so quiet + loud speech are consistent
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -24; comp.knee.value = 20; comp.ratio.value = 2.5; comp.attack.value = 0.01; comp.release.value = 0.25;
  // 5b) warmth/saturation: real studio chains almost always run a vocal
  //    through a touch of harmonic saturation (analog tape/tube emulation) —
  //    it adds low-order harmonics that make a thin, sterile mic signal sound
  //    fuller and "expensive" instead of flat and digital. Kept deliberately
  //    subtle (soft-knee tanh curve, low drive) so it colors instead of
  //    distorting.
  const saturator = ctx.createWaveShaper();
  saturator.curve = makeSaturationCurve(0.08);
  saturator.oversample = '2x';
  // 6) auto-gain: continuously nudges a makeup-gain stage toward a target
  //    loudness. This runs in addition to (not instead of) the browser's
  //    native autoGainControl constraint, because that constraint is
  //    inconsistently honored across browsers/OSes (notably Linux), so
  //    without this, "Automatic Gain Control" could be a no-op there. It's
  //    also what makes quieter/farther-away speakers (and quiet/bad mics in
  //    general) picked up clearly — it actively boosts them toward a
  //    consistent target loudness instead of relying on however loud the raw
  //    mic happens to be.
  const agcAnalyser = ctx.createAnalyser(); agcAnalyser.fftSize = 1024; agcAnalyser.smoothingTimeConstant = 0.6;
  const autoGain = ctx.createGain(); autoGain.gain.value = 1;
  // 7) safety limiter: autoGain can push a suddenly-loud sound well above
  //    0dBFS; this catches any resulting peaks before they clip/distort for
  //    everyone else on the call.
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3; limiter.knee.value = 3; limiter.ratio.value = 15; limiter.attack.value = 0.001; limiter.release.value = 0.1;
  return { hp, hp2, lp, deMud, clarity, deEsser, sideChainBP, sideChainAnalyser, sideChainKeepAlive, presence, gate, comp, saturator, agcAnalyser, autoGain, limiter };
}
/* soft-knee saturation curve: tanh-shaped, so quiet passages stay essentially
   untouched (linear near zero) while the loudest peaks get gently rounded
   instead of hard-clipped — this is what generates pleasant low-order
   harmonics (warmth) rather than harsh, buzzy odd-harmonic distortion.
   NOTE: this used to divide by tanh(k), which forces the curve back up to
   unity gain at full scale — but at any real "drive" (k), tanh(k) is already
   ~1, so that division makes the slope AT THE ORIGIN blow up to roughly k
   itself. In practice that meant normal, quiet speech (nowhere near full
   scale) was getting multiplied by ~4-5x and shoved deep into the curve's
   knee, i.e. constantly saturating instead of "just adding warmth on the
   loudest peaks" — that's what was reading as deep-fried/crunchy. Using
   tanh(k*x) directly (divided by k, not tanh(k)) keeps the slope near the
   origin close to 1, so normal levels stay near-linear and only the loudest
   peaks get gently rounded. */
function makeSaturationCurve(amount) {
  const n = 1024;
  const curve = new Float32Array(n);
  const k = 1 + amount * 3; // drive — kept close to 1 (near-linear) for subtlety
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(k * x) / k; // divide by k (not tanh(k)) to preserve unity gain near the origin
  }
  return curve;
}
/* Wire a mic source through a built processing chain into `outNode`. Used by
   both the call path (rebuildMicChain, ending at gainNode/mixDest) and voice
   message recording (ending directly at a recorder's destination). */
function wireProcChain(p, src, outNode) {
  const vs = DC.getSettings().voice || {};
  try { [src, p.hp, p.hp2, p.lp, p.deMud, p.clarity, p.deEsser, p.sideChainBP, p.presence, p.gate, p.comp, p.saturator, p.agcAnalyser, p.autoGain, p.limiter, outNode].forEach(n => { try { n.disconnect(); } catch {} }); } catch {}
  const chain = [src, p.hp, p.hp2, p.lp, p.deMud, p.clarity, p.deEsser, p.presence];
  if (vs.ns !== false) chain.push(p.gate);   // noise gate when suppression is on
  chain.push(p.comp, p.saturator, p.agcAnalyser, p.autoGain, p.limiter, outNode);
  for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
  // side-chain tap for the dynamic de-esser: feeds off the SAME point the
  // de-esser filter itself reads from (post clarity boost, pre de-esser), so
  // the envelope follower "hears" exactly what the de-esser is about to act
  // on. All three hops (BP->analyser->keepAlive) must be re-made here every
  // time, same reason as the gate keep-alive below: the blanket disconnect()
  // above severs them, and they were never part of the main audible chain.
  p.clarity.connect(p.sideChainBP);
  p.sideChainBP.connect(p.sideChainAnalyser);
  p.sideChainAnalyser.connect(p.sideChainKeepAlive);
  p.sideChainKeepAlive.connect(p.sideChainKeepAlive.context.destination);
  // the blanket disconnect() above also wipes the gate's silent keep-alive
  // tap to ctx.destination (see createNoiseGate) — reconnect it every time so
  // the ScriptProcessorNode reliably keeps firing even across chain rebuilds.
  if (p.gate._keepAlive) p.gate.connect(p.gate._keepAlive);
}
/* Auto-gain loop, generalized so it can drive either a live call's procNodes
   or a standalone voice-message recording's procNodes. `isLive` lets the
   caller stop the loop by returning false once torn down. */
function runAgcLoop(ctx, procNodes, isLive) {
  const data = new Uint8Array(procNodes.agcAnalyser.fftSize);
  // maxGain 4 (+12dB) — enough headroom for genuinely weak/bad mics (built-in
  // laptop mics, cheap USB mics with a low-gain preamp) without piling so
  // much makeup gain on top of the compressor/saturator that everything
  // starts sounding blown-out and harsh. It's the last stage before the
  // limiter and sits after the noise gate, so it's mostly amplifying real
  // speech, not noise — but more than +12dB here reliably sounded fried.
  // Louder + more headroom than before: -16dB/4x made quieter mics/rooms
  // still come through noticeably under other participants. -13dB/6x pushes
  // speech closer to a normal conversational loudness. This runs AFTER the
  // noise gate (which has already suppressed the learned background-noise
  // floor for the current room), so pushing the target louder here mostly
  // amplifies real speech rather than amplifying residual noise — the
  // louder a room's background noise, the harder the gate above has already
  // worked to remove it before this stage ever sees the signal.
  const targetDb = -13, minGain = 0.5, maxGain = 6;
  const tick = () => {
    if (!isLive()) return;
    const vs = DC.getSettings().voice || {};
    if (vs.agc === false) { requestAnimationFrame(tick); return; }
    procNodes.agcAnalyser.getByteTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sumSq += v * v; }
    const rms = Math.sqrt(sumSq / data.length);
    const db = 20 * Math.log10(rms + 1e-8);
    if (db > -55) {
      const errorDb = targetDb - db;
      const step = errorDb > 0 ? 0.015 : 0.04;
      const current = procNodes.autoGain.gain.value;
      const desired = Math.min(maxGain, Math.max(minGain, current * Math.pow(10, (errorDb * step) / 20)));
      procNodes.autoGain.gain.value = current + (desired - current) * 0.12;
    }
    requestAnimationFrame(tick);
  };
  tick();
}
/* Dynamic de-esser loop: reads the 5.5-7kHz sidechain envelope and pulls
   deEsser.gain down toward -10dB while sibilance/harshness is detected,
   releasing back to 0 (flat, untouched) the instant it passes — the "on only
   when needed" behavior a real de-esser has that a static EQ cut can't. */
function runDeEsserLoop(ctx, procNodes, isLive) {
  const data = new Uint8Array(procNodes.sideChainAnalyser.fftSize);
  const threshold = 0.06;  // sidechain RMS above this = "sibilant"
  const maxCutDb = -10;
  const tick = () => {
    if (!isLive()) return;
    procNodes.sideChainAnalyser.getByteTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sumSq += v * v; }
    const rms = Math.sqrt(sumSq / data.length);
    const target = rms > threshold ? maxCutDb * Math.min(1, (rms - threshold) / threshold) : 0;
    const current = procNodes.deEsser.gain.value;
    // fast attack (clamp sibilance quickly) but a slower, smooth release so
    // it doesn't audibly pump/flutter in and out on every syllable
    const coef = target < current ? 0.5 : 0.08;
    procNodes.deEsser.gain.value = current + (target - current) * coef;
    requestAnimationFrame(tick);
  };
  tick();
}

async function connect(roomId) {
  const vs = DC.getSettings().voice || {};
  V.channelId = roomId;
  DC.joinVoice(roomId);
  ensureAudioGraph(); // always have a mix destination, even without a mic
  try {
    const raw = await navigator.mediaDevices.getUserMedia(micOpts());
    const ctx = V.audioCtx;
    const src = ctx.createMediaStreamSource(raw);
    gainNode = ctx.createGain();
    V.procNodes = buildProcNodes(ctx);
    rebuildMicChain(src);
    V.rawStream = raw;
    V.analyser = ctx.createAnalyser();
    V.analyser.fftSize = 512;
    gainNode.connect(V.analyser);
    applyTransmitState();
    meterLoop();
    runAgcLoop(ctx, V.procNodes, () => !!V.audioCtx);
    runDeEsserLoop(ctx, V.procNodes, () => !!V.audioCtx);
  } catch {
    DC.toast('Microphone unavailable — connected without audio input', 'error');
  }
  await DC.rtc.start(roomId, V.micStream);
  DC.rtc.setDeafened(V.deafened);
  DC.rtc.setSink?.(vs.outputId || '');
  DC.rtc.onPeersChanged = () => {
    // Patch the existing tiles in place instead of calling DC.renderMain(),
    // which used to tear down and rebuild every <video> element (including
    // ones whose stream didn't change) any time a single track event fired
    // (mute/unmute, new track, negotiation, etc). That constant rebuild is
    // what made videos flicker/restart/"bug out" during calls.
    if (DC.state.view === 'voice') {
      if (!DC.updateVoiceGrid || !DC.updateVoiceGrid()) DC.renderMain();
    }
    const cnt = document.getElementById('vp-conn');
    if (cnt) cnt.textContent = connLabel();
  };
  DC.toast('Voice connected', 'success');
}
/* wire the mic source through the processing chain based on current settings.
   noiseSuppression setting → include the noise gate; always include the rest
   (band-limit, presence compressor, auto-gain). */
function rebuildMicChain(src) {
  const p = V.procNodes; if (!p || !gainNode || !V.mixDest) return;
  wireProcChain(p, src, gainNode);
  gainNode.connect(V.mixDest);
  if (V.analyser) gainNode.connect(V.analyser);
  V._micSrc = src;
}
/* Real per-frequency-bin spectral noise reduction (an actual STFT denoiser,
   the same family of technique used by real noise-suppression tools —
   analyze in the frequency domain, suppress bins that look like background
   noise, resynthesize), NOT a single-number loudness gate.
   Why this instead of a plain RMS/level gate: a level gate is an all-or-
   nothing decision on the WHOLE signal, so a steady noise (fan hum, hiss,
   AC) sitting underneath your voice can only ever be removed BETWEEN words
   — the instant you speak, the gate opens fully and the noise rides along
   with your voice for as long as you're talking. Working per-frequency-bin
   instead means hum sitting at, say, 120 Hz and 240 Hz gets suppressed
   continuously, including WHILE you're mid-sentence, because those specific
   bins are recognized as noise independent of what's happening in the bins
   your voice is actually using.
   How it works, per ~11ms analysis frame:
   - FFT the (Hann-windowed) frame to get a magnitude per frequency bin.
   - Track a per-bin noise-floor estimate that falls fast toward quiet and
     rises slowly — so it learns the steady hum/hiss "fingerprint" of the
     room without being dragged upward by transient speech energy.
   - Each bin's gain follows a spectral-subtraction curve: a bin sitting at
     or near its learned noise floor gets pushed down to a deep floor; a bin
     that clearly exceeds the noise floor (i.e. there's a real signal there,
     not room noise) passes through close to untouched.
   - Frequency- and time-smooth the resulting gain curve before applying it
     — raw bin-by-bin spectral subtraction is notorious for "musical noise"
     (audible warbling/tinkling artifacts from gains flickering between
     neighboring bins/frames); smoothing both axes is what keeps this
     sounding clean instead of like an over-processed robot voice.
   - Inverse-FFT and overlap-add back into a continuous waveform (50% hop
     with a Hann analysis window is exactly constant-overlap-add, so with no
     bin suppression at all this reconstructs the input bit-for-bit).
   The suppression strength tracks the "sensitivity" slider: higher = more
   aggressive suppression. Suppression is also weighted by frequency — gentler
   inside the ~150Hz-4kHz band where voice fundamentals/formants/consonants
   actually live, harder outside it (rumble, hiss, hum) — see voiceWeight
   below. That both protects speech quality and cuts down on gain movement
   happening ON the signal you actually want, which is a big part of what
   reads as "jittery"/robotic processing. */
function createNoiseGate(ctx) {
  const N = 1024;        // FFT size (~21.3ms at 48kHz)
  const HOP = N / 2;     // 50% overlap — COLA-exact for a Hann analysis window
  const nBins = N / 2 + 1;
  const node = ctx.createScriptProcessor(HOP, 1, 1);

  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N));

  const slidingIn = new Float32Array(N);   // last N samples seen (sliding analysis window)
  const olaOut = new Float32Array(N);      // overlap-add accumulator
  const re = new Float32Array(N), im = new Float32Array(N);
  const noiseMag = new Float32Array(nBins).fill(1e-4); // learned per-bin noise floor
  const rawGain = new Float32Array(nBins).fill(1);
  const smGain = new Float32Array(nBins).fill(1);       // frequency-then-time smoothed gain actually applied

  // Per-bin frequency weighting: suppress more aggressively OUTSIDE the voice
  // band (~150Hz-4kHz — fundamentals, formants, and most consonant energy)
  // and more gently INSIDE it, with a soft taper at each edge so the
  // transition itself doesn't create an audible seam. Computed once since
  // bin frequencies are fixed for the life of this node.
  const binHz = ctx.sampleRate / N;
  const voiceWeight = new Float32Array(nBins);
  for (let k = 0; k < nBins; k++) {
    const f = k * binHz;
    let t; // 1 = fully in-band (gentle), 0 = fully out-of-band (aggressive)
    if (f < 150) t = Math.max(0, 1 - (150 - f) / 150);
    else if (f > 4000) t = Math.max(0, 1 - (f - 4000) / 400);
    else t = 1;
    voiceWeight[k] = 1.35 - t * 0.8; // ranges ~0.55 (in-band) .. 1.35 (out-of-band)
  }

  // iterative in-place radix-2 FFT (size N is a power of two)
  function fftInPlace(re, im, inverse) {
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const ang = (inverse ? 2 : -2) * Math.PI / len;
      const wr0 = Math.cos(ang), wi0 = Math.sin(ang);
      for (let i = 0; i < N; i += len) {
        let curWr = 1, curWi = 0;
        const half = len >> 1;
        for (let j = 0; j < half; j++) {
          const ur = re[i + j], ui = im[i + j];
          const vr = re[i + j + half] * curWr - im[i + j + half] * curWi;
          const vi = re[i + j + half] * curWi + im[i + j + half] * curWr;
          re[i + j] = ur + vr; im[i + j] = ui + vi;
          re[i + j + half] = ur - vr; im[i + j + half] = ui - vi;
          const nwr = curWr * wr0 - curWi * wi0;
          const nwi = curWr * wi0 + curWi * wr0;
          curWr = nwr; curWi = nwi;
        }
      }
    }
    if (inverse) for (let i = 0; i < N; i++) { re[i] /= N; im[i] /= N; }
  }

  node.onaudioprocess = e => {
    const input = e.inputBuffer.getChannelData(0);
    const output = e.outputBuffer.getChannelData(0);
    const vs = DC.getSettings().voice || {};
    if (vs.ns === false) { output.set(input); return; } // passthrough — bypassed entirely

    // slide the analysis window forward by one hop, window it into the FFT arrays
    slidingIn.copyWithin(0, HOP);
    slidingIn.set(input, N - HOP);
    for (let i = 0; i < N; i++) { re[i] = slidingIn[i] * win[i]; im[i] = 0; }
    fftInPlace(re, im, false);

    const sens = vs.sensitivity ?? 6; // 1–20, higher = more aggressive suppression
    // NOTE: this used to run 1.8x..6x, which at the low end of the slider
    // (sensitivity 1-3) was barely stronger than doing nothing — a bin had to
    // be sitting almost exactly on top of the learned noise floor before it
    // got pulled down at all, so "Noise Suppression on, sensitivity low"
    // sounded nearly identical to it being off. 3.0x..8.5x keeps sensitivity
    // 1-3 genuinely audible (steady hum/fan/hiss actually gets cut) while
    // still leaving real headroom below the higher settings for people who
    // want it more aggressive still.
    const baseOverSub = 3.0 + ((sens - 1) / 19) * 5.5; // 3.0x..8.5x the learned noise floor
    const floor = 0.02; // ~ -34dB per-bin floor — deeper suppression, still not a hard artifact-y zero

    for (let k = 0; k < nBins; k++) {
      const mag = Math.hypot(re[k], im[k]);
      // Downward tracking coefficient: this used to be 0.15, which at this
      // hop size (~10.7ms) gives a ~70ms time constant — fast enough that the
      // "noise floor" chased right down into a quiet trailing word or a
      // normal breath-pause mid-sentence, started treating YOUR quiet speech
      // as the new noise floor, and then gated it out or made it quieter a
      // moment later. 0.015 gives a ~700ms time constant instead, so it takes
      // real sustained silence (not just a natural dip) to be learned as
      // noise, while still adapting to an actually quiet room over a couple
      // of seconds. Upward tracking (0.01, when a sound is louder than the
      // current floor) is intentionally left slow so one loud noise doesn't
      // yank the floor up either.
      noiseMag[k] += (mag - noiseMag[k]) * (mag < noiseMag[k] ? 0.015 : 0.01);
      const overSub = baseOverSub * voiceWeight[k];
      const g = (mag - noiseMag[k] * overSub) / (mag + 1e-6);
      rawGain[k] = g < floor ? floor : g > 1 ? 1 : g;
    }
    // 5-tap frequency-axis smoothing (was 3-tap) then time-axis smoothing —
    // this is what keeps bin-to-bin/frame-to-frame gain jitter from turning
    // into audible "musical noise" artifacts. The wider frequency window and
    // slower time constant below trade a touch of suppression precision for
    // a noticeably smoother, less jittery result.
    for (let k = 0; k < nBins; k++) {
      const i0 = Math.max(0, k - 2), i1 = Math.min(nBins - 1, k + 2);
      let sum = 0; for (let j = i0; j <= i1; j++) sum += rawGain[j];
      const target = sum / (i1 - i0 + 1);
      smGain[k] += (target - smGain[k]) * 0.35;
    }
    for (let k = 0; k < nBins; k++) {
      re[k] *= smGain[k]; im[k] *= smGain[k];
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    }

    fftInPlace(re, im, true);
    for (let i = 0; i < N; i++) olaOut[i] += re[i];
    for (let i = 0; i < HOP; i++) output[i] = olaOut[i];
    olaOut.copyWithin(0, HOP);
    olaOut.fill(0, N - HOP);
  };
  // Some browsers only pump a ScriptProcessorNode's onaudioprocess while it's
  // connected (directly or indirectly) all the way to the real audio
  // destination — a MediaStreamAudioDestinationNode alone isn't always
  // enough. Tap a silent path to ctx.destination to guarantee it keeps firing
  // without anyone actually hearing it twice.
  try {
    const silent = ctx.createGain(); silent.gain.value = 0;
    node.connect(silent); silent.connect(ctx.destination);
    node._keepAlive = silent;
  } catch {}
  return node;
}
V.rebuildMicChain = () => { if (V._micSrc) rebuildMicChain(V._micSrc); };
/* re-acquire the mic with fresh constraints (echo/noise/gain settings changed) */
V.reconnectMic = async () => {
  if (!V.channelId || !V.audioCtx) return;
  try {
    const raw = await navigator.mediaDevices.getUserMedia(micOpts());
    V.rawStream?.getTracks().forEach(t => t.stop());
    V.rawStream = raw;
    const src = V.audioCtx.createMediaStreamSource(raw);
    rebuildMicChain(src);
    applyTransmitState();
  } catch {}
};
V.applyInputVolume = () => applyTransmitState();
/* central place deciding whether we're transmitting: mute × PTT.
   We only gate the raw mic input — screenshare audio keeps flowing through the
   mix even when the mic is muted (matches Discord's behavior). */
function applyTransmitState() {
  const vs = DC.getSettings().voice || {};
  const ptt = vs.mode === 'ptt';
  const on = !V.muted && (!ptt || pttActive);
  if (V.rawStream) V.rawStream.getAudioTracks().forEach(t => t.enabled = on);
  // also silence the mic path in the mix graph when muted (belt + suspenders)
  if (gainNode) gainNode.gain.value = on ? (DC.getSettings().voice?.inputVolume ?? 130) / 100 : 0;
}
document.addEventListener('keydown', e => {
  const vs = DC.getSettings ? (DC.getSettings().voice || {}) : {};
  if (vs.mode !== 'ptt' || !V.channelId || e.repeat) return;
  if (e.key === vs.pttKey && !e.target.matches?.('input,textarea')) { pttActive = true; applyTransmitState(); }
});
document.addEventListener('keyup', e => {
  const vs = DC.getSettings ? (DC.getSettings().voice || {}) : {};
  if (vs.mode !== 'ptt') return;
  if (e.key === vs.pttKey) { pttActive = false; applyTransmitState(); }
});
function connLabel() {
  const n = DC.rtc.connectedCount();
  return n ? `Voice Connected — ${n} peer${n > 1 ? 's' : ''} live` : 'Voice Connected';
}

V.join = async channelId => {
  if (V.channelId === channelId) {
    const g = DC.db.channels[channelId]?.guildId;
    DC.nav({ view: 'voice', guildId: g || DC.state.guildId });
    return;
  }
  // must run synchronously, before the first `await` below — see
  // DC.rtc.primeOutputAudio's comment for why (Chrome autoplay policy).
  DC.rtc.primeOutputAudio?.();
  if (V.channelId) V.leave(true);
  await connect(channelId);
  const ch = DC.db.channels[channelId];
  DC.nav({ view: 'voice', guildId: ch ? ch.guildId : DC.state.guildId });
};

/* DM / group call: pseudo-room keyed by the DM id */
V.joinDMCall = async dmId => {
  const room = 'call_' + dmId;
  if (V.channelId === room) { DC.nav({ view: 'voice' }); return; }
  DC.rtc.primeOutputAudio?.(); // see DC.rtc.primeOutputAudio's comment — must stay synchronous, before any await
  if (V.channelId) V.leave(true);
  await connect(room);
  // outgoing ring: if we're alone in the call, ring until someone answers
  startOutgoingRing();
  DC.nav({ view: 'voice' });
};

/* --- call sounds --- */
let outRingTimer = null;
function tone(freqs, dur = 0.18, gain = 0.09) {
  try {
    const ctx = DC._sfxCtx = DC._sfxCtx || new AudioContext();
    resumeCtx(ctx);
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      const t = ctx.currentTime + i * dur;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
    });
  } catch {}
}
function sfxEnabled() { const s = DC.getSettings(); return s.sounds && DC.me()?.status !== 'dnd'; }
V.playJoinSound = () => { if (sfxEnabled()) tone([392, 587]); };
V.playLeaveSound = () => { if (sfxEnabled()) tone([587, 392]); };
function startOutgoingRing() {
  stopOutgoingRing();
  const ring = () => {
    if (!V.channelId) return stopOutgoingRing();
    const others = Object.keys(DC.db.voiceStates[V.channelId] || {}).filter(id => id !== DC.session.userId && DC.db.users[id]);
    if (others.length) return stopOutgoingRing(); // answered
    if (sfxEnabled()) tone([440, 0, 440], 0.25, 0.07);
  };
  ring();
  outRingTimer = setInterval(ring, 2600);
}
function stopOutgoingRing() { clearInterval(outRingTimer); outRingTimer = null; }

/* participant change detection: join/leave chimes for the room we're in */
let lastParticipants = new Set();
V.onVoiceStatesChanged = () => {
  if (!V.channelId) { lastParticipants = new Set(); return; }
  const now = new Set(Object.keys(DC.db.voiceStates[V.channelId] || {}).filter(id => DC.db.users[id]));
  for (const id of now) if (!lastParticipants.has(id) && id !== DC.session.userId) V.playJoinSound();
  for (const id of lastParticipants) if (!now.has(id) && id !== DC.session.userId) V.playLeaveSound();
  lastParticipants = now;
  if (outRingTimer && [...now].some(id => id !== DC.session.userId)) stopOutgoingRing();
};

V.leave = quiet => {
  stopOutgoingRing();
  // broadcast stop-sounds before tearing down the connection
  DC.rtc.broadcastStopSounds?.();
  DC.rtc.stop();
  disconnectScreenAudio();
  V.stopAudioShare();
  [V.micStream, V.camStream, V.screenStream, V.rawStream].forEach(s => s?.getTracks().forEach(t => t.stop()));
  V.micStream = V.camStream = V.screenStream = V.rawStream = null;
  try { V.audioCtx?.close(); } catch {}
  V.audioCtx = V.mixDest = V.analyser = V.screenAudioDest = null;
  screenAudioRefs = 0;
  gainNode = null; V.speaking = false;
  const wasRoom = V.channelId;
  V.channelId = null;
  DC.leaveVoice();
  // stop all playing sounds when leaving VC
  DC.stopAllSounds?.();
  closeScreenOverlay();
  if (quiet) return;
  if (DC.state.view === 'voice') {
    const ch = DC.db.channels[wasRoom];
    if (ch) {
      const first = DC.guildChannels(ch.guildId).find(c => c.type === 'text');
      DC.nav(first ? { view: 'channel', guildId: ch.guildId, channelId: first.id } : { view: 'friends' });
    } else if (wasRoom?.startsWith('call_')) {
      DC.nav({ view: 'dm', dmId: wasRoom.slice(5) });
    } else DC.nav({ view: 'friends' });
  } else DC.renderAll();
};

function myVoiceState() {
  const vs = DC.db.voiceStates[V.channelId];
  return vs && vs[DC.session.userId];
}
V.toggleMute = () => {
  V.muted = !V.muted;
  if (V.deafened && !V.muted) { V.deafened = false; DC.rtc.setDeafened(false); }
  applyTransmitState();
  const s = myVoiceState(); if (s) { s.muted = V.muted; s.deafened = V.deafened; DC.save(); }
};
V.toggleDeafen = () => {
  V.deafened = !V.deafened;
  if (V.deafened) V.muted = true;
  applyTransmitState();
  DC.rtc.setDeafened(V.deafened);
  const s = myVoiceState(); if (s) { s.muted = V.muted; s.deafened = V.deafened; DC.save(); }
};

function pushTracks() {
  // Keep microphone and screen/system audio on different WebRTC tracks.  The
  // screen-audio track is managed by setScreenAudioStream(), so voice-focused
  // processing can never alter it and listeners can mute it independently.
  // This stream contains only the mic plus the current camera/share video.
  const tracks = [];
  if (V.micStream) tracks.push(...V.micStream.getAudioTracks());
  const vid = V.screenStream || V.camStream;
  if (vid) tracks.push(...vid.getVideoTracks());
  DC.rtc.setStream(new MediaStream(tracks));
}
V.toggleCam = async () => {
  if (V.camStream) { V.camStream.getTracks().forEach(t => t.stop()); V.camStream = null; }
  else {
    try { V.camStream = await navigator.mediaDevices.getUserMedia({ video: true }); }
    catch { DC.toast('Camera access denied', 'error'); return; }
  }
  pushTracks();
  const s = myVoiceState(); if (s) { s.video = !!V.camStream; DC.save(); }
  DC.renderAll();
};
V.toggleScreen = async () => {
  if (V.screenStream) {
    V.screenStream.getTracks().forEach(t => t.stop());
    V.screenStream = null;
    disconnectScreenAudio();
  } else {
    const isFirefox = /firefox/i.test(navigator.userAgent) || /librewolf/i.test(navigator.userAgent);
    // build the getDisplayMedia constraints; audio is optional so we can retry
    // without it on browsers/OSes that reject audio-inclusive screen capture
    // entirely (some Safari/WebKit and mobile builds throw rather than just
    // omitting the track) — this is what makes "share entire screen" work on
    // every system instead of failing outright on the ones that don't support
    // capturing audio alongside video.
    const buildConstraints = withAudio => {
      const c = { video: { frameRate: { ideal: 60, max: 60 }, width: { ideal: 1920, max: 3840 }, height: { ideal: 1080, max: 2160 } } };
      if (withAudio) {
        // Request audio explicitly. On Chromium the picker shows a "Share audio"
        // checkbox for a Tab AND for the whole screen/window; systemAudio:'include'
        // nudges that checkbox on by default so whole-screen audio isn't missed.
        // echoCancellation stays ON: sharing "Entire Screen" captures literally
        // everything coming out of your speakers, including the other call
        // participants' voices (played by rtc.js's hidden <audio> elements). If
        // that gets sent straight back out, every peer hears their own voice
        // echoed back. AEC subtracts the audio the browser itself is playing
        // (the call) from what's captured, killing that self-echo while leaving
        // the shared app/game/video audio intact.
        // Screen audio stays untouched: no noise suppression, AGC, voice
        // isolation, or mic mixing.  suppressLocalAudioPlayback asks Chromium
        // tab capture not to play the captured tab locally, avoiding a local
        // feedback loop without modifying what viewers receive.
        c.audio = { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 2, suppressLocalAudioPlayback: true };
        if (!isFirefox) { c.systemAudio = 'include'; c.selfBrowserSurface = 'exclude'; c.surfaceSwitching = 'include'; }
      }
      return c;
    };
    try {
      try {
        V.screenStream = await navigator.mediaDevices.getDisplayMedia(buildConstraints(true));
      } catch (e) {
        if (e && e.name === 'NotAllowedError') throw e; // user cancelled the picker — don't retry
        console.warn('[voice] screen capture with audio failed, retrying video-only:', e && e.message);
        V.screenStream = await navigator.mediaDevices.getDisplayMedia(buildConstraints(false));
      }
      const vt = V.screenStream.getVideoTracks()[0];
      if ('contentHint' in vt) vt.contentHint = 'detail'; // prioritize sharpness for screens
      // mix screenshare audio into the outgoing stream so peers can hear it
      const mixed = mixScreenAudio(V.screenStream);
      const hasAudio = V.screenStream.getAudioTracks().length > 0;
      if (hasAudio && mixed) {
        DC.toast('Sharing screen with audio 🔊', 'success');
      } else {
        // Screen sharing didn't come with audio (declined checkbox, Firefox,
        // or a picker that doesn't support it). Auto-share audio should still
        // "just work" here — if a system monitor/loopback source is already
        // available (permission previously granted), turn it on automatically
        // instead of leaving the user to dig through a menu.
        const auto = await tryAutoAudioShare();
        if (auto) {
          DC.toast('Screen has no built-in audio — auto-enabled system audio sharing instead 🔊', 'success');
        } else if (hasAudio && !mixed) {
          DC.toast('Screen audio detected but could not be shared', 'error');
        } else if (isFirefox) {
          DC.toast('Firefox/LibreWolf can\'t capture screen audio directly — use "Share Audio Source" for a system loopback device, or switch to a Chromium browser (Brave/Chrome).', 'info');
        } else {
          DC.toast('No screen audio — tick "Share audio" in the picker, or use "Share Audio Source" for a system loopback device.', 'info');
        }
      }
      vt.onended = () => {
        V.screenStream = null;
        disconnectScreenAudio();
        pushTracks();
        const s = myVoiceState(); if (s) { s.screen = false; DC.save(); }
        closeScreenOverlay();
        DC.renderAll();
      };
    } catch (e) {
      // NotAllowedError = user cancelled the share picker, nothing to report.
      if (e && e.name !== 'NotAllowedError') {
        DC.toast('Could not start screen sharing: ' + (e && (e.message || e.name) || 'unknown error'), 'error');
        console.warn('[voice] getDisplayMedia failed:', e);
      }
      return;
    }
  }
  pushTracks();
  const s = myVoiceState(); if (s) { s.screen = !!V.screenStream; DC.save(); }
  DC.renderAll();
};

/* mic level meter + speaking detection */
function meterLoop() {
  if (!V.analyser) return;
  const data = new Uint8Array(V.analyser.frequencyBinCount);
  // NOTE: this used to reuse `sensitivity` (the noise-gate's 1-20 "how
  // aggressive is suppression" dial) as the speaking threshold too. Those are
  // unrelated scales — cranking noise suppression to fight a noisy room also
  // silently raised the bar for the speaking indicator, so normal/quiet
  // speech would stop registering as "speaking" at all. Now it's a fixed,
  // properly-calibrated dB threshold with hangover, independent of that dial.
  const detect = DC.makeSpeakingDetector(V.analyser, { enterDb: -50, holdMs: 450 });
  const tick = () => {
    if (!V.analyser) return;
    V.analyser.getByteFrequencyData(data);
    let sum = 0; for (const v of data) sum += v;
    V.level = sum / data.length / 255;
    const { speaking: detected } = detect();
    const speaking = !V.muted && detected;
    if (speaking !== V.speaking) {
      V.speaking = speaking;
      document.querySelectorAll(`[data-voice-user="${DC.session.userId}"]`).forEach(n => n.classList.toggle('speaking', speaking));
      document.querySelectorAll(`[data-voice-tile="${DC.session.userId}"]`).forEach(n => n.classList.toggle('speaking', speaking));
    }
    const meter = document.getElementById('mic-meter-fill');
    if (meter) meter.style.width = Math.min(100, V.level * 260) + '%';
    requestAnimationFrame(tick);
  };
  tick();
}

/* --- expanded screenshare overlay --- */
let screenOverlay = null;
function closeScreenOverlay() {
  if (screenOverlay) { screenOverlay.remove(); screenOverlay = null; }
}
function openScreenOverlay(stream, userId, userName) {
  closeScreenOverlay();
  const overlay = el('div', { class: 'screen-overlay' });
  const vid = el('video', { autoplay: '', playsinline: '' });
  vid.srcObject = stream;
  // Always mute the overlay video: screen audio is mixed into the main outgoing
  // audio track and already played through rtc.js's hidden <audio> element.
  // Playing it here too would double the audio.
  vid.muted = true;
  overlay.append(vid);
  const bar = el('div', { class: 'screen-overlay-bar' });
  bar.append(el('span', { class: 'screen-overlay-name', text: userName + "'s Screen" }));
  const closeBtn = el('button', { class: 'screen-overlay-close', html: DC.I.x, onclick: () => closeScreenOverlay() });
  bar.append(closeBtn);
  overlay.append(bar);
  document.body.append(overlay);
  screenOverlay = overlay;
  // watch for stream ending (remote stopped sharing)
  const videoTrack = stream.getVideoTracks()[0];
  if (videoTrack) {
    videoTrack.onended = () => closeScreenOverlay();
  }
  // Escape key closes
  const esc = e => { if (e.key === 'Escape') { closeScreenOverlay(); document.removeEventListener('keydown', esc); } };
  document.addEventListener('keydown', esc);
}
DC.openScreenOverlay = openScreenOverlay;
DC.closeScreenOverlay = closeScreenOverlay;

/* sidebar voice panel */
DC.renderVoicePanel = roomId => {
  const info = roomLabel(roomId);
  const panel = el('div', { class: 'voice-panel' });
  panel.append(el('div', { class: 'vp-status' },
    el('div', {},
      el('strong', { id: 'vp-conn', text: connLabel() }),
      el('small', { text: info.name + (info.sub ? ' / ' + info.sub : '') })),
    el('button', { class: 'icon-btn', html: DC.I.x, 'aria-label': 'Disconnect', onclick: () => V.leave() })));
  const actions = el('div', { class: 'vp-actions' });
  const cam = el('button', { class: V.camStream ? 'active' : '', html: DC.I.video, 'aria-label': 'Camera', onclick: () => V.toggleCam() });
  const scr = el('button', { class: V.screenStream ? 'active' : '', html: DC.I.screen, 'aria-label': 'Share screen', onclick: () => V.toggleScreen() });
  const sb = el('button', { class: 'sb-btn', html: DC.I.megaphone, 'aria-label': 'Soundboard', onclick: e => DC.openSoundboard(e.currentTarget) });
  const aud = el('button', { class: V.audioShareActive() ? 'active' : '', html: DC.I.volume, 'aria-label': 'Share audio', onclick: e => V.openAudioSharePicker(e.currentTarget) });
  const open = el('button', { text: 'Open', style: 'font-size:13px;font-weight:600', onclick: () => DC.nav({ view: 'voice' }) });
  DC.tooltip(cam, 'Turn On Camera', 'top'); DC.tooltip(scr, 'Share Your Screen', 'top'); DC.tooltip(sb, 'Soundboard', 'top'); DC.tooltip(aud, 'Share Audio Source', 'top');
  actions.append(cam, scr, aud, sb, open);
  panel.append(actions);
  if (V.micStream) panel.append(el('div', { class: 'mic-meter' }, el('div', { id: 'mic-meter-fill' })));
  return panel;
};

/* voice grid view (patches renderMain routing) */
const origRenderMain = typeof DC.renderMain === 'function'
  ? DC.renderMain
  : () => {};

/* Decide what a tile's video source *should* be right now, so we can tell
   whether an existing tile's <video> is already showing the right thing
   (in which case we leave it completely alone) vs needs to change. */
function tileVideoSource(uid, isMe, remote) {
  if (isMe) return (V.screenStream || V.camStream) || null;
  if (remote && remote.getVideoTracks().some(t => t.readyState === 'live' && !t.muted)) return remote;
  return null;
}

/* Build (or, if `existing` is supplied, patch) a single voice tile. Reuses
   the existing <video> element and only touches srcObject when the actual
   stream reference has changed — this is what stops the video from
   restarting/flickering on unrelated peer events. */
function buildOrUpdateTile(existing, uid, roomId, info, vs) {
  const u = DC.db.users[uid];
  if (!u) return null;
  const state = vs[uid] || {};
  const isMe = uid === DC.session.userId;
  const remote = DC.rtc.streams[uid];
  const wantSrc = tileVideoSource(uid, isMe, remote);
  const isScreen = isMe ? !!V.screenStream : false;

  const tile = existing || el('div', { class: 'voice-tile', dataset: { voiceTile: uid } });
  let vid = tile.querySelector('video');
  const haveSrc = vid ? vid.srcObject : null;

  if (wantSrc) {
    if (!vid) {
      vid = el('video', { autoplay: '', playsinline: '' });
      tile.innerHTML = '';
      tile.append(vid);
    }
    if (haveSrc !== wantSrc) vid.srcObject = wantSrc; // only reassign when the stream reference actually changed
    vid.muted = true; // remote audio always plays through the hidden <audio> managed by rtc.js
    if (isMe) vid.style.transform = isScreen ? 'none' : 'scaleX(-1)';
  } else if (vid) {
    // no longer showing video — swap back to avatar
    tile.innerHTML = '';
    tile.append(DC.avatarEl(u, 80));
  } else if (!tile.firstChild) {
    tile.append(DC.avatarEl(u, 80));
  }

  // screenshare badge / click-to-expand behavior
  const existingBadge = tile.querySelector('.screenshare-badge');
  if (isMe && isScreen) {
    tile.classList.add('clickable');
    if (!existingBadge) tile.append(el('span', { class: 'screenshare-badge', text: 'LIVE' }));
    tile.onclick = () => openScreenOverlay(V.screenStream, DC.session.userId, 'Your');
  } else if (!isMe && wantSrc) {
    tile.classList.add('clickable');
    tile.onclick = () => openScreenOverlay(remote, uid, DC.displayNameIn(info.guildId, uid));
    if (existingBadge) existingBadge.remove();
  } else {
    tile.classList.remove('clickable');
    tile.onclick = null;
    if (existingBadge) existingBadge.remove();
  }

  // remote "LIVE" audio badge
  const remoteBadge = tile.querySelector('.remote-badge');
  const wantRemoteBadge = !isMe && remote && remote.getAudioTracks().length;
  if (wantRemoteBadge && !remoteBadge) tile.append(el('span', { class: 'remote-badge', text: 'LIVE' }));
  else if (!wantRemoteBadge && remoteBadge) remoteBadge.remove();

  // name/mute label — cheap to just replace, holds no media state
  const nameEl = tile.querySelector('.vt-name');
  const freshName = el('span', { class: 'vt-name' },
    el('span', { text: DC.displayNameIn(info.guildId, uid) + (isMe && isScreen ? ' — presenting' : '') }),
    state.muted ? el('span', { html: DC.I.micOff, style: 'color:var(--red)' }) : null);
  if (nameEl) nameEl.replaceWith(freshName); else tile.append(freshName);

  tile.oncontextmenu = e => {
    if (isMe) { DC.userCtxMenu(e, u, { guildId: info.guildId }); return; }
    e.preventDefault();
    const pref = DC.rtc.getPeerPrefs(uid);
    const hasScreenAudio = DC.rtc.hasPeerScreenAudio(uid);
    // volume row: a real slider (0-200%) instead of fixed 50/100/150/200%
    // presets, so it can actually be turned up/down like a real control.
    const volRow = el('div', { class: 'ctx-slider-row', style: 'display:flex;flex-direction:column;gap:4px;padding:6px 12px 8px' });
    const volLabelRow = el('div', { style: 'display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted)' },
      el('span', { text: 'Volume' }), el('span', { text: Math.round((pref.volume ?? 1) * 100) + '%' }));
    const volSlider = el('input', { type: 'range', min: 0, max: 200, step: 5, value: Math.round((pref.volume ?? 1) * 100), style: 'width:180px' });
    volSlider.oninput = () => {
      const pct = +volSlider.value;
      volLabelRow.lastChild.textContent = pct + '%';
      DC.rtc.setPeerVolume(uid, pct / 100);
    };
    volRow.append(volLabelRow, volSlider);
    const soundboardMuted = !!pref.soundboardMuted;
    const items = [
      { label: pref.muted ? 'Unmute' : 'Mute', hint: 'Locally, just for you', action: () => { DC.rtc.setPeerMicMuted(uid, !pref.muted); DC.toast((pref.muted ? 'Unmuted ' : 'Muted ') + DC.displayNameIn(info.guildId, uid), 'success'); } },
      '---',
      { custom: volRow },
      '---',
      { label: soundboardMuted ? "Unmute this user's soundboard sounds" : "Mute this user's soundboard sounds", hint: 'Locally, just for you', action: () => {
        DC.rtc.setPeerSoundboardMuted(uid, !soundboardMuted);
        DC.toast((soundboardMuted ? 'Unmuted ' : 'Muted ') + DC.displayNameIn(info.guildId, uid) + "'s soundboard sounds", 'success');
      } },
    ];
    if (hasScreenAudio) {
      items.push('---', {
        label: pref.screenMuted ? 'Unmute Screen Share Audio' : 'Mute Screen Share Audio',
        hint: "Doesn't affect their mic",
        action: () => { DC.rtc.setPeerScreenMuted(uid, !pref.screenMuted); DC.toast((pref.screenMuted ? 'Unmuted' : 'Muted') + " that person's screen share audio", 'success'); },
      });
    }
    items.push('---', { label: 'View Profile', action: () => DC.userCtxMenu({ preventDefault: () => {}, stopPropagation: () => {}, target: tile, clientX: e.clientX, clientY: e.clientY }, u, { guildId: info.guildId }) });
    DC.ctxMenu(e.clientX, e.clientY, items);
  };
  return tile;
}

function buildVoiceGrid(roomId, info) {
  const grid = el('div', { class: 'voice-grid' });
  const vs = DC.db.voiceStates[roomId] || {};
  const uids = Object.keys(vs).filter(uid => DC.db.users[uid]);
  for (const uid of uids) {
    const tile = buildOrUpdateTile(null, uid, roomId, info, vs);
    if (tile) grid.append(tile);
  }
  if (!uids.length) grid.append(el('div', { class: 'empty-state', style: 'color:#fff' },
    el('div', { class: 'svg-art', html: DC.I.ghost }), el('p', { text: 'Nobody is in this channel.' })));
  return grid;
}

/* Patch the currently-visible voice grid in place: add/remove tiles for
   uids that joined/left, and update existing tiles without touching their
   <video> element unless its stream actually changed. Returns false (and
   does nothing else) if there's no existing grid to patch, so the caller
   can fall back to a full DC.renderMain(). */
DC.updateVoiceGrid = () => {
  const grid = document.querySelector('#main .voice-grid');
  if (!grid || DC.state.view !== 'voice') return false;
  const roomId = V.channelId || DC.myVoiceChannel();
  if (!roomId) return false;
  const info = roomLabel(roomId);
  const vs = DC.db.voiceStates[roomId] || {};
  const uids = Object.keys(vs).filter(uid => DC.db.users[uid]);
  const uidSet = new Set(uids);

  grid.querySelectorAll('.voice-tile').forEach(t => {
    if (!uidSet.has(t.dataset.voiceTile)) t.remove();
  });
  const empty = grid.querySelector('.empty-state');
  if (uids.length && empty) empty.remove();
  if (!uids.length && !empty) {
    grid.append(el('div', { class: 'empty-state', style: 'color:#fff' },
      el('div', { class: 'svg-art', html: DC.I.ghost }), el('p', { text: 'Nobody is in this channel.' })));
  }

  for (const uid of uids) {
    const existing = grid.querySelector(`.voice-tile[data-voice-tile="${uid}"]`);
    const tile = buildOrUpdateTile(existing, uid, roomId, info, vs);
    if (!existing && tile) grid.append(tile);
  }
  return true;
};

DC.renderMain = () => {
if (DC.state.view !== 'voice') {
  if (typeof origRenderMain === 'function') {
    return origRenderMain();
  }
  return;
}
  const main = document.getElementById('main');
  const roomId = V.channelId || DC.myVoiceChannel();
  if (!roomId) {
  DC.state.view = 'friends';

  if (typeof origRenderMain === 'function') {
    return origRenderMain();
  }

  return;
}
  main.innerHTML = '';
  const info = roomLabel(roomId);
  main.append(el('div', { class: 'topbar', style: 'background:#000;color:#fff;box-shadow:none' },
    el('div', { class: 'title', style: 'color:#fff' }, el('span', { class: 'ch-icon', html: DC.I.volume }), el('span', { text: info.name }))));
  const view = el('div', { class: 'voice-view' });
  view.append(buildVoiceGrid(roomId, info));
  const ctl = el('div', { class: 'voice-ctl' });
  const mkC = (html, tip, cls, fn) => { const b = el('button', { class: cls, html, 'aria-label': tip, onclick: fn }); DC.tooltip(b, tip, 'top'); ctl.append(b); };
  mkC(DC.I.video, V.camStream ? 'Turn Off Camera' : 'Turn On Camera', V.camStream ? 'sharing' : '', () => V.toggleCam());
  mkC(DC.I.screen, V.screenStream ? 'Stop Sharing' : 'Share Your Screen', V.screenStream ? 'sharing' : '', () => V.toggleScreen());
  mkC(DC.I.volume, V.audioShareActive() ? 'Stop Sharing Audio' : 'Share Audio Source', V.audioShareActive() ? 'active' : '', e => V.openAudioSharePicker(e.currentTarget || ctl.lastChild));
  mkC(DC.I.megaphone, 'Soundboard', '', e => DC.openSoundboard(e.currentTarget || ctl.lastChild));
  mkC(V.muted ? DC.I.micOff : DC.I.mic, V.muted ? 'Unmute' : 'Mute', V.muted ? 'off' : '', () => { V.toggleMute(); DC.renderAll(); });
  mkC(V.deafened ? DC.I.headphoneOff : DC.I.headphone, V.deafened ? 'Undeafen' : 'Deafen', V.deafened ? 'off' : '', () => { V.toggleDeafen(); DC.renderAll(); });
  mkC(DC.I.phoneEnd, 'Disconnect', 'leave', () => V.leave());
  view.append(ctl);
  main.append(view);
};

/* ---- voice messages: independent mic capture through the SAME noise-
   cancelling chain used in calls (buildProcNodes/wireProcChain above), so a
   voice message gets exactly the same gate/AGC/limiter treatment as your
   voice in a call, not a separately-maintained weaker copy. Fully
   independent of any live call — recording a voice message while connected
   to a voice channel does not touch V.audioCtx/V.micStream at all. */
/* voice messages are recorded as webm/opus (or ogg/opus on Firefox) — what
   MediaRecorder can actually produce natively. This USED to transcode that
   recording to MP3 client-side via lamejs (loaded from a CDN, decoded
   through decodeAudioData, manually re-encoded sample-by-sample). That
   pipeline had a lot of places to quietly go wrong — a CDN hiccup, a
   decodeAudioData edge case with certain webm/opus containers, a channel-
   count mismatch — and because the whole point of that code was "if it
   fails, silently fall back to the original recording", a transcode that
   *partially* succeeded (no thrown error, just wrong/empty audio data)
   could still end up sent as a genuinely silent message with nothing
   surfacing the failure. webm/opus and ogg/opus are both natively supported
   for playback in every current browser, so there's no real upside to the
   extra transcode step versus just sending the recording as-is with its
   real, correct MIME type attached (see audioEl()/guessAudioType() in
   chat.js) — simpler and more reliable. */

let rec = null; // { ctx, raw, procNodes, dest, recorder, chunks, levelAn, peaks, startedAt, peakLoopId }
V.isRecordingVoice = () => !!rec;
V.startRecordingVoice = async () => {
  if (rec) return true;
  let raw;
  try { raw = await navigator.mediaDevices.getUserMedia(micOpts()); }
  catch { DC.toast('Microphone unavailable', 'error'); return false; }
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  resumeCtx(ctx);
  // Wait for the context to actually leave 'suspended' before starting the
  // recorder. ctx.resume() is async — starting MediaRecorder immediately
  // after merely CALLING it (not waiting for it) meant, on a slow resume,
  // the first chunk(s) of a short voice message could be captured while the
  // graph was still suspended and therefore genuinely silent. This is
  // running inside the mic button's click handler, i.e. during a real user
  // gesture, so resume() should settle almost immediately — but waiting on
  // it costs nothing and removes the race entirely.
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch {} }
  const src = ctx.createMediaStreamSource(raw);
  const procNodes = buildProcNodes(ctx);
  const dest = ctx.createMediaStreamDestination();
  wireProcChain(procNodes, src, dest);
  runAgcLoop(ctx, procNodes, () => !!rec);
  runDeEsserLoop(ctx, procNodes, () => !!rec);
  const levelAn = ctx.createAnalyser(); levelAn.fftSize = 512;
  procNodes.limiter.connect(levelAn); // tap post-limiter for the live level meter/waveform
  const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
    .find(t => window.MediaRecorder?.isTypeSupported?.(t)) || '';
  const recorder = new MediaRecorder(dest.stream, mimeType ? { mimeType } : undefined);
  const chunks = [];
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  recorder.start(100);
  rec = { ctx, raw, procNodes, dest, recorder, chunks, levelAn, peaks: [], startedAt: Date.now() };
  // sample a rough amplitude ~20x/sec while recording, to render a waveform
  // on the sent message instead of a plain progress bar
  const data = new Uint8Array(levelAn.fftSize);
  rec.peakLoopId = setInterval(() => {
    if (!rec) return;
    levelAn.getByteTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i] - 128) / 128; if (v > peak) peak = v; }
    rec.peaks.push(peak);
  }, 50);
  return true;
};
V.recordingElapsedMs = () => rec ? Date.now() - rec.startedAt : 0;
V.recordingPeaksTail = n => rec ? rec.peaks.slice(-n) : [];
V.recordingLevel = () => {
  if (!rec) return 0;
  const data = new Uint8Array(rec.levelAn.fftSize);
  rec.levelAn.getByteTimeDomainData(data);
  let sum = 0; for (let i = 0; i < data.length; i++) sum += Math.abs(data[i] - 128) / 128;
  return sum / data.length;
};
function teardownRecording() {
  if (!rec) return;
  clearInterval(rec.peakLoopId);
  try { rec.raw.getTracks().forEach(t => t.stop()); } catch {}
  try { rec.ctx.close(); } catch {}
  rec = null;
}
/* stop and resolve with { blob, duration, peaks } (peaks: ~0-1 amplitude
   samples for a waveform), or null if nothing was captured. */
V.stopRecordingVoice = () => new Promise(resolve => {
  if (!rec) return resolve(null);
  const r = rec;
  const duration = Date.now() - r.startedAt;
  r.recorder.onstop = () => {
    const blob = r.chunks.length ? new Blob(r.chunks, { type: r.recorder.mimeType || 'audio/webm' }) : null;
    const peaks = r.peaks;
    teardownRecording();
    if (!blob || duration <= 250) return resolve(null);
    // Sanity check: if every sampled peak came back essentially at zero,
    // something upstream (wrong input device, OS-level mute, a permission
    // that silently granted a muted/placeholder track) produced a truly
    // silent recording — surface that clearly instead of sending a message
    // that looks fine but plays nothing, so the person can actually fix it
    // (check mic selection/OS mute) rather than wonder why voice messages
    // "don't work".
    const maxPeak = peaks.reduce((m, v) => Math.max(m, v), 0);
    if (maxPeak < 0.01) {
      DC.toast("That recording came out silent — check your microphone isn't muted at the OS level or set to the wrong input device.", 'error');
      return resolve(null);
    }
    resolve({ blob, duration, peaks });
  };
  try { r.recorder.stop(); } catch { teardownRecording(); resolve(null); }
});
V.cancelRecordingVoice = () => { if (rec) { try { rec.recorder.stop(); } catch {} teardownRecording(); } };

window.addEventListener('beforeunload', () => { if (V.channelId) DC.leaveVoice(); });
})();
