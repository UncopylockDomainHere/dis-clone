/* ===== rtc.js — real peer-to-peer voice via WebRTC mesh =====
   Signaling: Firebase RTDB (rtcsig/<room>) in firebase mode, or a
   BroadcastChannel in local mode (two tabs on one machine).
   Audio flows directly between browsers (P2P, Google STUN for NAT). */
(() => {
let cloudflareIce = null; // fetched short-lived Cloudflare TURN creds

/* Fetch Cloudflare Realtime TURN credentials (once per call). These relay media
   through Cloudflare's global edge, so essentially any ISP/NAT can connect. */
async function ensureCloudflareIce() {
  if (cloudflareIce || !window.CLOUDFLARE_TURN_TOKEN_ID || !window.CLOUDFLARE_TURN_API_TOKEN) return;
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${window.CLOUDFLARE_TURN_TOKEN_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + window.CLOUDFLARE_TURN_API_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error('cf turn http ' + res.status);
    const json = await res.json();
    // generate-ice-servers returns { iceServers: [{urls, username, credential}] }
    cloudflareIce = Array.isArray(json.iceServers) ? json.iceServers : [json.iceServers];
    console.info('[rtc] Cloudflare TURN credentials acquired');
  } catch (e) {
    console.warn('[rtc] Cloudflare TURN unavailable, using fallback servers:', e && e.message);
  }
}

function iceConfig(forceRelay) {
  const base = window.RTC_ICE_SERVERS || [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  return {
    // Cloudflare first (most reliable), then the static OpenRelay/STUN fallbacks
    iceServers: cloudflareIce ? [...cloudflareIce, ...base] : base,
    iceCandidatePoolSize: 4,
    iceTransportPolicy: (forceRelay || window.RTC_FORCE_RELAY) ? 'relay' : 'all',
  };
}

/* ---- per-peer local audio preferences (mute/volume for their mic, and a
   SEPARATE mute for their screenshare/system audio) — purely local to this
   browser, like Discord's own per-user volume slider: it doesn't affect
   what anyone else hears, only what you hear. Persisted so it survives a
   reload/reconnect. */
function peerPrefs() {
  const s = DC.getSettings ? DC.getSettings() : null;
  if (!s) return {};
  if (!s.voice) s.voice = {};
  if (!s.voice.peerPrefs) s.voice.peerPrefs = {};
  return s.voice.peerPrefs;
}
function getPeerPref(uid) {
  const p = peerPrefs()[uid];
  // 1.4 (140%), not 1.0 — plain unity gain read as noticeably quiet next to
  // everything else in the chain (sender-side default inputVolume is
  // already 130% for the same reason). The shared limiter downstream
  // (outLimiter in ensureOutGraph) has headroom to catch anyone this pushes
  // too loud, so this is safe to raise per-peer instead of just at the
  // master bus, which would've boosted noise/silence right along with voice.
  return { muted: !!p?.muted, volume: p?.volume ?? 1.4, screenMuted: !!p?.screenMuted };
}
function setPeerPref(uid, patch) {
  const all = peerPrefs();
  all[uid] = { ...getPeerPref(uid), ...patch };
  DC.save?.();
}

let room = null;             // current room id
let peers = {};              // peerUid -> RTCPeerConnection
let localStream = null;
let localScreenAudioTrack = null;  // my own current screenshare/system-audio track, if sharing one
const peerScreenAudioTrackId = {}; // uid -> the id of THAT peer's screenshare-audio track (told to us via signaling)
let signal = null;           // active signaling adapter
let deafened = false;

/* See the matching comment in voice.js: a freshly-created AudioContext can
   come up `suspended` under Chrome's autoplay policy, which silently drops
   all audio flowing through it (no error, just silence). */
function resumeCtxRtc(ctx) {
  if (!ctx) return;
  const tryResume = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  tryResume();
  document.addEventListener('visibilitychange', tryResume);
  document.addEventListener('pointerdown', tryResume, { once: true, capture: true });
}

/* ---- shared receive-side audio graph ----
   Every peer's incoming audio used to get its own bare <audio autoplay>
   element with zero processing. That meant a quiet talker was hard to hear,
   a loud/hot mic could distort, and several people talking over each other
   could clip since nothing tamed the combined level. Instead, each peer's
   track is run through a small per-peer leveling compressor (evens out how
   loud different people's setups are) before all of them are summed into one
   master bus and a final limiter — then played through a single shared
   output element (which is also what setSinkId/output-device selection now
   targets). */
let outCtx = null, outMaster = null, outLimiter = null, outDest = null, outEl = null, outAnalyser = null;
const peerAudio = {}; // uid -> { src, hp, comp, gain }  (mic)
const peerScreenAudio = {}; // uid -> { src, gain }  (screenshare/system audio — kept unprocessed, see routePeerScreenAudio)

function ensureOutGraph() {
  if (outCtx) return;
  outCtx = new AudioContext({ latencyHint: 'interactive' });
  resumeCtxRtc(outCtx);
  outMaster = outCtx.createGain(); outMaster.gain.value = 1;
  outLimiter = outCtx.createDynamicsCompressor();
  // safety-only ceiling now that the per-peer chain above no longer runs its
  // own compressor too — a higher threshold gives normal single-speaker
  // audio more headroom before this engages at all, so it stays out of the
  // way until several people are actually talking over each other at once.
  outLimiter.threshold.value = -6; outLimiter.knee.value = 6; outLimiter.ratio.value = 12;
  outLimiter.attack.value = 0.003; outLimiter.release.value = 0.2;
  outDest = outCtx.createMediaStreamDestination();
  // tap for remoteLevel() below — reading everyone else's actual combined
  // signal, not a guess reconstructed from whatever a screen capture picked
  // up off the speakers. Connecting to an analyser doesn't affect the real
  // signal path to outLimiter/outDest at all.
  outAnalyser = outCtx.createAnalyser(); outAnalyser.fftSize = 512; outAnalyser.smoothingTimeConstant = 0.6;
  outMaster.connect(outAnalyser);
  outMaster.connect(outLimiter); outLimiter.connect(outDest);
  outEl = document.createElement('audio');
  outEl.autoplay = true; outEl.playsInline = true;
  outEl.srcObject = outDest.stream;
  outEl.muted = deafened;
  document.body.append(outEl);
  outEl.play?.().catch(() => {});
}
/* remoteLevel() lives on DC.rtc — see below, after DC.rtc itself is created. */

/* THE fix for "I can hear no one in Chrome, but Firefox works."
   Chrome (and Chromium/Edge/Brave) has a long-standing WebRTC bug: a REMOTE
   peer's MediaStreamTrack fed into Web Audio via createMediaStreamSource()
   produces pure silence — the audio engine simply never pulls samples from
   that track — UNLESS the very same track is ALSO sunk to a playing
   HTMLMediaElement. Firefox has no such quirk, which is exactly why calls
   "only worked in Firefox": the entire receive-side processing graph below
   (createMediaStreamSource -> filters -> gain -> outMaster -> outEl) was dead
   silent in Chrome the whole time, no error anywhere.
   The standard workaround is to attach each incoming remote track to its own
   hidden, MUTED <audio> element and play() it. Muted so it produces no sound
   of its own (the audible, processed path is still outEl further down); its
   only job is to make Chrome actually pull the track, after which the samples
   also flow through the Web Audio graph. We keep the element referenced (so
   it isn't garbage-collected) and paused/removed on unroute. */
function makeTrackSink(track) {
  const a = document.createElement('audio');
  a.muted = true;              // silent — audible path is the processed graph via outEl
  a.autoplay = true;
  a.playsInline = true;
  a.srcObject = new MediaStream([track]);
  a.style.display = 'none';
  document.body.appendChild(a);
  a.play?.().catch(() => {});
  return a;
}
function destroyTrackSink(sink) {
  if (!sink) return;
  try { sink.pause(); sink.srcObject = null; sink.remove(); } catch {}
}

/* Route one peer's MIC audio track into the shared graph: high-pass to drop
   any rumble their own processing missed, a presence compressor so quiet
   and loud speakers land at a similar level once mixed, then into the
   master bus (shared limiter catches any peaks from the combined mix). A
   final per-peer gain node applies this browser's local mute/volume
   preference for that person. */
function routePeerAudio(uid, track) {
  unroutePeerAudio(uid);
  ensureOutGraph();
  try {
    const pref = getPeerPref(uid);
    const src = outCtx.createMediaStreamSource(new MediaStream([track]));
    const hp = outCtx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 80;
    // ---- NOTE: this used to ALSO run its own de-mud/clarity/presence EQ
    // boost + a second dynamics compressor here, on top of the identical
    // chain voice.js already runs on every sender's own mic before it's
    // even encoded. Every call in this app is between clients running this
    // same code, so that meant every peer's voice got the same EQ boosts
    // and compression applied TWICE (stacking to roughly +8dB at 2.2kHz,
    // -11dB at 300Hz, and two compressors + two limiters in series) — that
    // double-processing is what made calls sound harsh/thin/pumped instead
    // of "way better". The sender-side chain (voice.js) is the right place
    // for that shaping since it only has to happen once per source; this
    // receive side now just does gentle, safe cleanup: a highpass for any
    // rumble/DC offset the network path introduced, and this listener's own
    // per-peer volume/mute preference, before the shared master limiter
    // (below, in ensureOutGraph) catches anything that clips when several
    // people talk over each other.
    const gain = outCtx.createGain(); gain.gain.value = pref.muted ? 0 : pref.volume;
    src.connect(hp); hp.connect(gain); gain.connect(outMaster);
    // muted sink so Chrome actually pulls this remote track (see makeTrackSink)
    const sink = makeTrackSink(track);
    peerAudio[uid] = { src, hp, gain, sink, track };
  } catch (e) { console.warn('[rtc] peer audio routing failed', e); }
}
function unroutePeerAudio(uid) {
  const n = peerAudio[uid]; if (!n) return;
  try { n.src.disconnect(); n.hp.disconnect(); n.gain.disconnect(); } catch {}
  destroyTrackSink(n.sink);
  delete peerAudio[uid];
}

/* Route one peer's SCREENSHARE/system-audio track. Deliberately a much
   shorter chain than routePeerAudio above: no high-pass, no leveling
   compressor — none of the voice-focused processing that's appropriate for
   a mic is appropriate for someone's game/movie/music audio, so this is
   just a straight gain stage (for this browser's local mute/volume
   preference for that person's screenshare specifically) straight into the
   shared master bus. Kept as an entirely separate node set/uid-keyed map
   from routePeerAudio so muting someone's screenshare never touches their
   mic and vice versa. */
function routePeerScreenAudio(uid, track) {
  unroutePeerScreenAudio(uid);
  ensureOutGraph();
  try {
    const pref = getPeerPref(uid);
    const src = outCtx.createMediaStreamSource(new MediaStream([track]));
    const gain = outCtx.createGain(); gain.gain.value = pref.screenMuted ? 0 : 1;
    src.connect(gain); gain.connect(outMaster);
    // muted sink so Chrome actually pulls this remote track (see makeTrackSink)
    const sink = makeTrackSink(track);
    peerScreenAudio[uid] = { src, gain, sink, track };
  } catch (e) { console.warn('[rtc] peer screenshare audio routing failed', e); }
}
function unroutePeerScreenAudio(uid) {
  const n = peerScreenAudio[uid]; if (!n) return;
  try { n.src.disconnect(); n.gain.disconnect(); } catch {}
  destroyTrackSink(n.sink);
  delete peerScreenAudio[uid];
}
function teardownOutGraph() {
  for (const uid of Object.keys(peerAudio)) unroutePeerAudio(uid);
  for (const uid of Object.keys(peerScreenAudio)) unroutePeerScreenAudio(uid);
  try { outMaster?.disconnect(); outLimiter?.disconnect(); } catch {}
  outEl?.remove();
  try { outCtx?.close(); } catch {}
  outCtx = outMaster = outLimiter = outDest = outEl = null;
}

/* ---- signaling adapters ---- */
function firebaseSignal(roomId, myId, onMsg) {
  const base = DC.store.signalRef(roomId);
  if (!base) return null;
  const inbox = base.child('msg');
  const startTs = Date.now();
  const cb = inbox.on('child_added', s => {
    const m = s.val();
    if (!m || m.to !== myId || m.ts < startTs - 15000) return;
    onMsg(m);
    s.ref.remove().catch(() => {});
  });
  // presence: announce myself; auto-clean when the tab dies
  const meRef = base.child('peers/' + myId);
  meRef.set({ ts: Date.now() });
  meRef.onDisconnect().remove();
  const peerCb = base.child('peers').on('value', s => {
    const ids = Object.keys(s.val() || {}).filter(id => id !== myId);
    onPeers(ids);
  });
  return {
    send: m => inbox.push({ ...m, ts: Date.now() }).catch(() => {}),
    stop: () => { inbox.off('child_added', cb); base.child('peers').off('value', peerCb); meRef.remove().catch(() => {}); },
  };
}
function localSignal(roomId, myId, onMsg) {
  const ch = new BroadcastChannel('dcclone-rtc');
  const present = new Set();
  ch.onmessage = e => {
    const m = e.data;
    if (m.room !== roomId) return;
    if (m.kind === 'hello') {
      if (m.from !== myId && !present.has(m.from)) { present.add(m.from); onPeers([...present]); ch.postMessage({ room: roomId, kind: 'hello-back', from: myId }); }
      return;
    }
    if (m.kind === 'hello-back') { if (m.from !== myId) { present.add(m.from); onPeers([...present]); } return; }
    if (m.kind === 'bye') { present.delete(m.from); onPeers([...present]); return; }
    if (m.to === myId) onMsg(m);
  };
  ch.postMessage({ room: roomId, kind: 'hello', from: myId });
  return {
    send: m => ch.postMessage({ ...m, room: roomId }),
    stop: () => { ch.postMessage({ room: roomId, kind: 'bye', from: myId }); ch.close(); },
  };
}

/* ---- peer management (Perfect Negotiation pattern) ---- */
function onPeers(ids) {
  for (const id of ids) if (!peers[id]) makePeer(id);   // connect to everyone; glare handled below
  for (const id of Object.keys(peers)) if (!ids.includes(id)) dropPeer(id);
}

/* Dispatch an incoming audio track to the right receive-side graph. A peer
   who is sharing their screen/system audio sends it as a SECOND, separate
   audio track (see DC.rtc.setScreenAudioStream / makePeer below) — kept
   entirely apart from their mic track rather than mixed together, which is
   what makes it possible to mute/adjust one without touching the other.
   Which incoming track IS the screenshare one is announced out-of-band via
   a small 'meta' signaling message (RTCRtpReceiver.track.id survives the
   trip across the connection unchanged, same as the msid track-id in the
   SDP, so it's a reliable key) — that message can arrive slightly before
   or after the track itself, so both this function and the meta handler
   below re-evaluate routing for any already-known track. */
const pendingPeerAudioTracks = {}; // uid -> Set<MediaStreamTrack> currently received from this peer
function routeIncomingAudioTrack(uid, track) {
  (pendingPeerAudioTracks[uid] ||= new Set()).add(track);
  track.addEventListener('ended', () => { pendingPeerAudioTracks[uid]?.delete(track); reconcilePeerAudioRouting(uid); });
  reconcilePeerAudioRouting(uid);
}
/* Single source of truth for which of a peer's audio tracks goes to the mic
   graph vs the screenshare graph. Re-run whenever a track arrives/ends OR a
   'meta' message (re)identifies the screenshare-audio track id — the two can
   arrive in any order, so this must be fully order-independent and idempotent.
   A peer has at most one mic track and one screen-audio track.

   The OLD version had a real bug: before the meta message arrived, BOTH
   incoming tracks fell through to routePeerAudio(), which overwrites the
   single mic slot — so the first track got orphaned (removed from the graph,
   its only remaining sink muted → silent). The reconcile pass then only
   filled a slot if it was empty, so a peer's mic could stay permanently
   silent whenever their screenshare-audio track happened to arrive/route
   first. This version assigns every currently-live track to exactly the slot
   its id says it belongs in, and moves it if it's in the wrong one. */
function reconcilePeerAudioRouting(uid) {
  const set = pendingPeerAudioTracks[uid];
  if (!set) return;
  const tracks = [...set].filter(t => t.readyState !== 'ended');
  const screenId = peerScreenAudioTrackId[uid];
  let micTrack = null, screenTrack = null;
  // 1) the track meta explicitly identifies as screenshare audio (if known)
  if (screenId) screenTrack = tracks.find(t => t.id === screenId) || null;
  // 2) assign the rest: first leftover → mic; any additional leftover →
  //    screen slot PROVISIONALLY (a peer has at most 1 mic + 1 screen track,
  //    so a second audio track can only be the screenshare one — routing it
  //    provisionally keeps it audible even before the meta message lands,
  //    instead of orphaning it into silence; meta then pins it correctly).
  for (const t of tracks) {
    if (t === screenTrack) continue;
    if (!micTrack) micTrack = t;
    else if (!screenTrack) screenTrack = t;
  }
  // apply mic slot
  if (micTrack) { if (peerAudio[uid]?.track !== micTrack) routePeerAudio(uid, micTrack); }
  else if (peerAudio[uid]) unroutePeerAudio(uid);
  // apply screen slot
  if (screenTrack) { if (peerScreenAudio[uid]?.track !== screenTrack) routePeerScreenAudio(uid, screenTrack); }
  else if (peerScreenAudio[uid]) unroutePeerScreenAudio(uid);
}

function makePeer(uid, forceRelay) {
  const myId = DC.session.userId;
  const pc = new RTCPeerConnection(iceConfig(forceRelay));
  peers[uid] = pc;
  // "polite" peer yields on collisions; pick by id so exactly one side is polite
  pc._polite = myId > uid;
  pc._makingOffer = false;
  pc._ignoreOffer = false;
  pc._relayed = !!forceRelay;
  if (localStream) for (const t of localStream.getTracks()) { const s = pc.addTrack(t, localStream); tuneVideoSender(s, t.kind); }
  if (localScreenAudioTrack) {
    const s = pc.addTrack(localScreenAudioTrack, new MediaStream([localScreenAudioTrack]));
    s._screenAudio = true; tuneVideoSender(s, 'audio');
    // let them know which track id is the screenshare one as soon as the
    // connection can carry signaling messages
    signal?.send({ from: myId, to: uid, kind: 'meta', screenAudioTrackId: localScreenAudioTrack.id });
  }

  pc.onicecandidate = e => { if (e.candidate && signal) signal.send({ from: myId, to: uid, kind: 'ice', cand: JSON.stringify(e.candidate) }); };
  pc.ontrack = e => {
    let stream = DC.rtc.streams[uid];
    if (!stream) stream = DC.rtc.streams[uid] = new MediaStream();
    if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track);
    if (e.track.kind === 'audio') {
      routeIncomingAudioTrack(uid, e.track);
      const sink = DC.getSettings?.().voice?.outputId;
      if (sink) outEl?.setSinkId?.(sink).catch(() => {});
    }
    e.track.onended = () => {
      try { stream.removeTrack(e.track); } catch {}
      if (e.track.kind === 'audio') { unroutePeerAudio(uid); unroutePeerScreenAudio(uid); }
      DC.rtc.onPeersChanged?.();
    };
    // when the sender replaces a video track with null (stops screenshare/cam),
    // the receiver gets 'mute' not 'ended' — treat it the same so the tile
    // reverts to the person's avatar for everyone.
    if (e.track.kind === 'video') {
      e.track.onmute = () => { try { stream.removeTrack(e.track); } catch {} DC.rtc.onPeersChanged?.(); DC.closeScreenOverlay?.(); };
      e.track.onunmute = () => { if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track); DC.rtc.onPeersChanged?.(); };
    }
    if (e.track.kind === 'audio') {
      attachRemoteSpeaking(uid, pc);
      // Ask the receiver to hold the smallest jitter buffer it safely can.
      // The default target favors smoothness over latency; on good P2P
      // connections this trims real, perceptible delay off incoming voice.
      try { if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0; } catch {}
      try { if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 20; } catch {}
    }
    DC.rtc.onPeersChanged?.();
  };
  pc.onnegotiationneeded = async () => {
    try {
      pc._makingOffer = true;
      const offer = await pc.createOffer();
      offer.sdp = tuneOpusSdp(offer.sdp);             // stereo + 128kbps FEC audio
      await pc.setLocalDescription(offer);
      signal?.send({ from: myId, to: uid, kind: 'sdp', sdp: JSON.stringify(pc.localDescription) });
    } catch (e) { console.warn('[rtc] offer failed', e); }
    finally { pc._makingOffer = false; }
  };
  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'failed') { try { pc.restartIce(); } catch {} }
  };
  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === 'connected') attachRemoteSpeaking(uid, pc);
    if (st === 'closed') dropPeer(uid);
    else if (st === 'failed') {
      // First failure: restart ICE. If it was already restarted and still fails,
      // rebuild the peer forcing TURN-relay only — punches through blocked ISPs.
      if (!pc._relayed && !pc._triedRestart) {
        pc._triedRestart = true;
        try { pc.restartIce(); } catch {}
        clearTimeout(pc._failTimer);
        pc._failTimer = setTimeout(() => {
          if (pc.connectionState === 'failed') { dropPeer(uid); makePeer(uid, true); nudge(uid); }
        }, 4000);
      } else if (!pc._relayed) {
        dropPeer(uid); makePeer(uid, true); nudge(uid);
      }
    }
    DC.rtc.onPeersChanged?.();
  };
  return pc;
}

/* Boost Opus audio quality in the SDP: stereo, 128 kbps average, in-band FEC
   for packet-loss resilience, and no DTX so audio stays smooth. Applied to every
   offer/answer so both directions sound rich and clear. */
function tuneOpusSdp(sdp) {
  if (!sdp) return sdp;
  try {
    // find opus payload type
    const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/);
    if (!m) return sdp;
    const pt = m[1];
    const fmtpRe = new RegExp(`a=fmtp:${pt} (.*)`);
    // 192kbps is comfortably above what stereo music-quality opus needs
    // (WhatsApp/Discord's own high-quality voice tops out well under this),
    // and minptime=10 shaves a bit of algorithmic latency off every frame.
    const extra = 'stereo=1;sprop-stereo=1;maxaveragebitrate=192000;maxplaybackrate=48000;useinbandfec=1;usedtx=0;minptime=10';
    if (fmtpRe.test(sdp)) {
      sdp = sdp.replace(fmtpRe, (full, params) => {
        // strip any of our keys already present, then append
        const kept = params.split(';').filter(p => !/^(stereo|sprop-stereo|maxaveragebitrate|maxplaybackrate|useinbandfec|usedtx)=/.test(p.trim())).join(';');
        return `a=fmtp:${pt} ${kept ? kept + ';' : ''}${extra}`;
      });
    } else {
      sdp = sdp.replace(new RegExp(`(a=rtpmap:${pt} opus/48000(?:/2)?\\r?\\n)`), `$1a=fmtp:${pt} ${extra}\r\n`);
    }
    // raise the audio bandwidth cap
    sdp = sdp.replace(/(m=audio .*\r?\n)/, `$1b=AS:196\r\n`);
  } catch {}
  return sdp;
}

/* tune sender parameters for high-quality audio and video/screenshare.
   Audio: 128kbps opus for crisp voice.
   Video: high bitrate + 60fps for sharp screenshare. */
function tuneVideoSender(sender, kind) {
  if (!sender || !sender.getParameters) return;
  try {
    if (kind === 'audio') {
      // prefer high-quality opus audio (128kbps) for clear voice
      const p = sender.getParameters();
      const codecs = RTCRtpSender.getCapabilities('audio')?.codecs || [];
      const opus = codecs.find(c => c.mimeType === 'audio/opus');
      if (opus) {
        p.codecs = [opus]; // ensure opus is the only codec
      }
      // reinforce the SDP-level bitrate cap at the encoding level, and mark
      // voice as high priority so it's never starved of bandwidth by video/
      // screenshare on the same connection
      p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
      p.encodings[0].maxBitrate = 192_000;
      p.encodings[0].priority = 'high';
      p.encodings[0].networkPriority = 'high';
      sender.setParameters(p).catch(() => {});
      return;
    }
    if (kind !== 'video') return;
    const p = sender.getParameters();
    p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
    p.encodings[0].maxBitrate = 5_000_000;      // 5 Mbps for crisp high-res screenshare
    p.encodings[0].maxFramerate = 60;
    p.degradationPreference = 'maintain-framerate';
    // prefer high-quality video codecs
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs || [];
    const preferred = ['video/VP9', 'video/VP8', 'video/H264'];
    const sorted = [];
    for (const pref of preferred) {
      const c = codecs.find(co => co.mimeType === pref);
      if (c) sorted.push(c);
    }
    if (sorted.length) p.codecs = sorted;
    sender.setParameters(p).catch(() => {});
  } catch {}
}

/* kick a fresh negotiation for a rebuilt peer (both sides eventually offer) */
function nudge(uid) {
  const pc = peers[uid];
  if (pc && DC.session.userId < uid) setTimeout(() => pc.onnegotiationneeded?.(), 200);
}

/* ---- remote speaking detection (green ring around a talking peer) ---- */
let speakingCtx = null;
function attachRemoteSpeaking(uid, pc) {
  if (pc._spk) return;
  const stream = DC.rtc.streams[uid];
  if (!stream || !stream.getAudioTracks().length) return;
  try {
    speakingCtx = speakingCtx || new AudioContext();
    resumeCtxRtc(speakingCtx);
    const src = speakingCtx.createMediaStreamSource(stream);
    const an = speakingCtx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    // dB-based detection with hangover (see DC.makeSpeakingDetector) — the
    // old version compared a diluted full-spectrum average against a flat
    // 0.05 threshold every 120ms with no hold time at all, so the ring would
    // flicker off during completely normal quieter syllables or micro-pauses
    // instead of staying lit through the sentence.
    const detect = DC.makeSpeakingDetector(an, { enterDb: -50, holdMs: 450 });
    let speaking = false;
    pc._spk = setInterval(() => {
      const now = detect().speaking && !deafened;
      if (now !== speaking) {
        speaking = now;
        document.querySelectorAll(`[data-voice-user="${uid}"]`).forEach(n => n.classList.toggle('speaking', now));
        document.querySelectorAll(`[data-voice-tile="${uid}"]`).forEach(n => n.classList.toggle('speaking', now));
      }
    }, 100);
  } catch {}
}

function dropPeer(uid) {
  const pc = peers[uid];
  if (pc?._spk) clearInterval(pc._spk);
  pc?.close();
  delete peers[uid];
  delete DC.rtc.streams[uid];
  unroutePeerAudio(uid);
  unroutePeerScreenAudio(uid);
  delete pendingPeerAudioTracks[uid];
  delete peerScreenAudioTrackId[uid];
  DC.rtc.onPeersChanged?.();
}

async function handleMsg(m) {
  const myId = DC.session.userId;
  let pc = peers[m.from] || makePeer(m.from);
  try {
    if (m.kind === 'sdp') {
      const desc = JSON.parse(m.sdp);
      const offerCollision = desc.type === 'offer' && (pc._makingOffer || pc.signalingState !== 'stable');
      pc._ignoreOffer = !pc._polite && offerCollision;
      if (pc._ignoreOffer) return;                    // impolite peer ignores colliding offers
      await pc.setRemoteDescription(desc);            // polite peer rolls back automatically
      if (desc.type === 'offer') {
        const answer = await pc.createAnswer();
        answer.sdp = tuneOpusSdp(answer.sdp);         // stereo + 128kbps FEC audio
        await pc.setLocalDescription(answer);
        signal?.send({ from: myId, to: m.from, kind: 'sdp', sdp: JSON.stringify(pc.localDescription) });
      }
    } else if (m.kind === 'ice') {
      try { await pc.addIceCandidate(JSON.parse(m.cand)); }
      catch (e) { if (!pc._ignoreOffer) throw e; }
    } else if (m.kind === 'sound') {
      // a peer played a soundboard clip → play it here too, unless we've
      // locally muted that specific person's soundboard sounds
      if (!getPeerPref(m.from).soundboardMuted) {
        try { DC.playAudioSmart(m.url, (m.volume ?? 100) / 100); } catch {}
      }
    } else if (m.kind === 'stop-sounds') {
      // a peer left VC or stopped all sounds → stop any remote sounds from them
      DC.stopAllSounds?.();
    } else if (m.kind === 'meta') {
      // peer telling us which (if any) of their audio tracks is their
      // screenshare/system audio, so we can route it separately from mic
      peerScreenAudioTrackId[m.from] = m.screenAudioTrackId || null;
      reconcilePeerAudioRouting(m.from);
    }
  } catch (e) { console.warn('[rtc]', m.kind, 'failed:', e.message); }
}

/* ---- public API ---- */
DC.rtc = {
  streams: {},              // peerUid -> MediaStream
  onPeersChanged: null,     // UI hook
  connectedCount: () => Object.values(peers).filter(p => p.connectionState === 'connected').length,

  // call once at boot so TURN creds are already in hand by the time the user
  // actually joins a call — start() below still awaits this, but it'll
  // resolve instantly instead of costing a network round-trip on the join path.
  prewarm: () => ensureCloudflareIce(),

  async start(roomId, stream) {
    // NOTE: intentionally stopPeers(), not stop() — stop() also tears down
    // the shared receive-audio graph (outCtx/outEl), which is exactly the
    // thing primeOutputAudio() just created+resumed from the Join Voice
    // click a moment ago. Calling full stop() here silently threw that away
    // again on every single join, forcing ensureOutGraph() to recreate a
    // FRESH (suspended-in-Chrome) context later from pc.ontrack — right back
    // to the original "no audio in Chrome" bug despite primeOutputAudio
    // existing. The output graph should only ever be torn down on a real
    // hangup (V.leave) or page unload, not as part of "starting a new room."
    this.stopPeers();
    room = roomId;
    localStream = stream || null;
    // grab Cloudflare TURN creds before peers connect (best reliability across ISPs)
    await ensureCloudflareIce();
    const myId = DC.session.userId;
    signal = DC.store.mode === 'firebase'
      ? firebaseSignal(roomId, myId, handleMsg)
      : localSignal(roomId, myId, handleMsg);
    if (!signal) console.warn('[rtc] no signaling available');
  },

  setStream(stream) {
    localStream = stream;
    const tracks = stream ? stream.getTracks() : [];
    for (const pc of Object.values(peers)) {
      const senders = pc.getSenders();
      for (const kind of ['audio', 'video']) {
        const t = tracks.find(x => x.kind === kind);
      // Screen/system audio is intentionally a second audio sender.  Never
      // let the normal mic/video updater select it just because it is also an
      // `audio` track: doing so can replace screen audio with the mic (or null)
      // whenever a camera/share state changes, which is why shares appeared to
      // lose audio at random.
      const s = senders.find(x => !x._screenAudio && (x.track?.kind === kind || (x._kind === kind)));
        if (t) {
          if (s) { s._kind = kind; s.replaceTrack(t); }
          else { const ns = pc.addTrack(t, stream); if (ns) { ns._kind = kind; tuneVideoSender(ns, kind); } }
          tuneVideoSender(s, kind);
        } else if (s && s.track) {
          s._kind = kind; s.replaceTrack(null);   // stop sending this kind (e.g. screenshare ended)
        }
      }
    }
  },

  setDeafened(v) {
    deafened = v;
    if (outEl) outEl.muted = v;
  },

  /* Chrome (not Firefox) refuses to let an AudioContext actually render audio
     unless it was resumed from inside a real user-gesture call stack. The
     shared receive-side graph used to only get created lazily inside
     ensureOutGraph(), which is first called from routePeerAudio() — itself
     only ever invoked from pc.ontrack, a signaling callback with no gesture
     behind it at all. That left outCtx permanently 'suspended' in Chrome:
     every peer's audio silently renders as pure silence, with zero errors
     anywhere — exactly "can't hear anyone in a call" while the same build
     works fine in Firefox, which doesn't enforce this as strictly. Call this
     synchronously from the actual Join Voice / Join Call click handler
     (before any `await`, so it's still within the gesture's call stack) to
     create + resume the context while it's still allowed to. */
  primeOutputAudio() {
    ensureOutGraph();
    if (outCtx && outCtx.state === 'suspended') outCtx.resume().catch(() => {});
    outEl?.play?.().catch(() => {});
  },

  setSink(deviceId) {
    if (!deviceId) return;
    outEl?.setSinkId?.(deviceId).catch(() => {});
  },

  // drops every peer connection + signaling channel, but leaves the shared
  // receive-audio graph (outCtx/outEl) alone — see the comment in start()
  stopPeers() {
    for (const id of Object.keys(peers)) dropPeer(id);
    signal?.stop();
    signal = null; room = null;
    localScreenAudioTrack = null;
  },

  // full stop, for an actual hangup: peers + signaling + the output graph itself
  stop() {
    this.stopPeers();
    teardownOutGraph();
  },

  /* broadcast a soundboard clip to everyone in the room via the signaling channel */
  broadcastSound(sound) {
    if (!signal) return;
    const myId = DC.session.userId;
    for (const uid of Object.keys(peers)) signal.send({ from: myId, to: uid, kind: 'sound', url: sound.url, volume: sound.volume ?? 100 });
  },

  /* broadcast a stop-all-sounds signal when leaving VC or manually stopping */
  broadcastStopSounds() {
    if (!signal) return;
    const myId = DC.session.userId;
    for (const uid of Object.keys(peers)) signal.send({ from: myId, to: uid, kind: 'stop-sounds' });
  },

  /* Send my current screenshare/system-audio as a SEPARATE audio track from
     my mic (or stop sending one, if stream is falsy). Kept apart from
     setStream()/localStream on purpose: mixing it into the mic track (the
     old approach) meant a listener could never mute/adjust someone's
     screenshare without also muting their voice, since it was physically
     the same track by the time it reached them. Every connected peer is
     told (via a small signaling message) which track id this is, so they
     can route it through their own separate, unprocessed screenshare-audio
     graph — see routePeerScreenAudio/routeIncomingAudioTrack above. */
  setScreenAudioStream(stream) {
    const track = stream ? stream.getAudioTracks()[0] : null;
    localScreenAudioTrack = track || null;
    const myId = DC.session.userId;
    for (const uid of Object.keys(peers)) {
      const pc = peers[uid];
      const senders = pc.getSenders();
      const s = senders.find(x => x._screenAudio);
      if (track) {
        if (s) s.replaceTrack(track);
        else { const ns = pc.addTrack(track, new MediaStream([track])); if (ns) { ns._screenAudio = true; tuneVideoSender(ns, 'audio'); } }
      } else if (s) {
        s.replaceTrack(null);
      }
      signal?.send({ from: myId, to: uid, kind: 'meta', screenAudioTrackId: track ? track.id : null });
    }
  },

  /* ---- local-only per-peer controls (right-click a call tile) ---- */
  setPeerMicMuted(uid, muted) {
    setPeerPref(uid, { muted });
    if (peerAudio[uid]) peerAudio[uid].gain.gain.value = muted ? 0 : getPeerPref(uid).volume;
  },
  setPeerVolume(uid, volume) { // 0 .. 2 (0%..200%)
    setPeerPref(uid, { volume });
    if (peerAudio[uid] && !getPeerPref(uid).muted) peerAudio[uid].gain.gain.value = volume;
  },
  setPeerScreenMuted(uid, muted) {
    setPeerPref(uid, { screenMuted: muted });
    if (peerScreenAudio[uid]) peerScreenAudio[uid].gain.gain.value = muted ? 0 : 1;
  },
  // local-only: skip playing soundboard clips this specific person triggers,
  // without muting their mic or anything else about them
  setPeerSoundboardMuted(uid, muted) { setPeerPref(uid, { soundboardMuted: muted }); },
  getPeerPrefs: getPeerPref,
  hasPeerScreenAudio: uid => !!peerScreenAudio[uid],
};
/* Real-time RMS (0..1) of every other call participant's combined voice
   right now. Used by voice.js to duck screenshare/system audio while someone
   else is actually talking — see the comment on mixScreenAudio there for why
   this reference-based approach works where relying on getDisplayMedia's own
   echoCancellation often doesn't. Attached here (not up near ensureOutGraph)
   because it has to come after the `DC.rtc = {...}` assignment above — this
   was previously assigned before DC.rtc existed at all, throwing on every
   single page load. */
DC.rtc.remoteLevel = () => {
  if (!outAnalyser) return 0;
  const buf = new Uint8Array(outAnalyser.fftSize);
  outAnalyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
  return Math.sqrt(sum / buf.length);
};
window.addEventListener('beforeunload', () => DC.rtc.stop());
})();
