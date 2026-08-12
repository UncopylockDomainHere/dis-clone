/* ===== config.js — backend + API keys ===== */

/* Firebase project (reused from the original Shockacord prototype).
   If Firebase is unreachable (offline, rules not deployed, auth disabled),
   the app automatically falls back to local mode (localStorage + BroadcastChannel).

   To make Firebase mode fully work:
   1. firebase deploy --only database   (deploys database.rules.json with the v1 block)
   2. Enable Email/Password sign-in in Firebase Console → Authentication. */
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyB3p_I755NNcgAIkpUXTCrI3E6HWifjegA",
  authDomain: "shockacord.firebaseapp.com",
  databaseURL: "https://shockacord-default-rtdb.firebaseio.com",
  projectId: "shockacord",
  storageBucket: "shockacord.firebasestorage.app",
  messagingSenderId: "69234877869",
  appId: "1:69234877869:web:91453d4311afffa615ed24",
};

/* KLIPY GIF API (https://klipy.com/developers).
   Get a free app key and paste it here. Empty string = the picker tries the
   sandbox key, then falls back to the built-in offline GIF set. */
window.KLIPY_APP_KEY = "7jyASD31RsCI3TWZLhKiBE91I4UAgmyhpgSQrD03qEVZVOGIAEhk5nnuNb367rZS";

/* Optional GIF fallback provider (https://developers.giphy.com — free key).
   Used automatically if KLIPY is unreachable. */
window.GIPHY_KEY = "";

/* Catbox file host userhash (from your catbox.moe account). */
window.CATBOX_USERHASH = "08f3c3e7043940b3c027a0688";

/* Cloudflare Realtime TURN (https://dash.cloudflare.com → Realtime → TURN).
   The app fetches short-lived ICE credentials at call time so ANY network can
   connect — this is what lets a blocked ISP into voice/screenshare.
   NOTE: this API token is visible in client code; keep this key scoped to TURN
   only, and rotate it in the Cloudflare dashboard if it's ever abused. */
window.CLOUDFLARE_TURN_TOKEN_ID = "e1aa684a7ee47e88a4d54b4d7b2c02be";
window.CLOUDFLARE_TURN_API_TOKEN = "e311b8b6d991afa7e122cc99523d3783099ad9b4f36a27fc8690e12ce6e4d77d";

/* TURN/STUN servers for WebRTC. STUN alone fails behind symmetric NAT / CGNAT
   (lots of mobile + some home ISPs) — that's why a call can connect but you
   hear nothing. TURN relays the media through a public server so essentially
   any network reaches any other. Multiple providers + the :443 and TCP/TLS
   variants below get through almost every firewall (they look like HTTPS). */
window.RTC_ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
  // Metered OpenRelay (free, no signup)
  { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turns:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  // Global relay endpoint (newer OpenRelay hostname)
  { urls: "turn:global.relay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:global.relay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
];

/* Forces ALL media through TURN relays (drops direct P2P attempts). Slightly
   higher latency, but it punches through blocked ISPs / CGNAT that reject peer
   traffic — which is why you couldn't talk before. Left ON by default for
   maximum compatibility. Set to false if everyone's on cooperative networks and
   you want the lowest latency. Either way, the app auto-falls-back to relay when
   a direct connection fails, so calls connect regardless. */
window.RTC_FORCE_RELAY = true;
