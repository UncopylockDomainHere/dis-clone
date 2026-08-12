# Discord Clone ↔ real Discord bridge (zero-dependency `bridge.js`)

A single Node.js script — **no `npm install`, no `node_modules`, no `package.json`** —
that mirrors messages and reactions both ways between a channel in this Discord
Clone and a channel in a real Discord server.

## Run it

```bash
node bridge.js
```

That's it. If the four config files below are in place it connects, and within
a couple of seconds messages/reactions start flowing both directions.

## How each direction works

| Direction | Mechanism |
|---|---|
| **Clone → Discord (messages)** | Webhook POST with `?wait=true` (returns the Discord message id so edits/reactions/deletes can target it) |
| **Clone → Discord (edits)** | Webhook `PATCH .../messages/{id}` — no bot token needed, a webhook can edit its own messages |
| **Clone → Discord (deletes)** | Webhook `DELETE .../messages/{id}` — same, no bot token needed |
| **Clone → Discord (replies)** | Faked as a Discord-style `> **Name**: quoted text` line, since webhooks have no real reply field |
| **Clone → Discord (reactions)** | Bot-token REST `PUT /reactions/{emoji}/@me` — this is the **only** way to add a real Discord reaction; webhooks can't do it |
| **Discord → Clone (messages)** | Raw Discord **Gateway WebSocket** (`MESSAGE_CREATE`), including attachments, embed images, stickers, and replies |
| **Discord → Clone (edits)** | Gateway `MESSAGE_UPDATE` |
| **Discord → Clone (deletes)** | Gateway `MESSAGE_DELETE` |
| **Discord → Clone (reactions)** | Gateway `MESSAGE_REACTION_ADD` / `MESSAGE_REACTION_REMOVE` |

Why one bot token is still needed: Discord's **webhook API has no reaction
endpoint and cannot receive messages at all** — it is strictly a one-way
firehose for posting (plus, as of this bridge, editing/deleting its own
messages). So the bridge keeps a single bot token, used *only* for the
Gateway read socket and the two reaction REST calls. All outgoing messages
stay pure webhook. No `discord.js` library — the Gateway client is implemented
from scratch with Node's built-in `tls`/`crypto` (~120 lines).

### A note on how messages are tracked

The clone client persists each channel's message list as a plain array and
rewrites the *whole* list on every send/edit/delete (see `store.js`). That
means the Firebase key under a given message can silently change any time
something else happens in that channel. This bridge never relies on that key
staying put — every mapping (webhook message id, Discord↔clone reaction
targets, reply targets) is keyed by the message's own stable `id` field
instead, and the current Firebase key is re-resolved on demand. This is also
what makes deletions detectable at all: since the client never sends a
"delete this one message" event, only ever a fresh snapshot of the whole
channel, the bridge diffs each new snapshot against what it saw last to
notice anything that's now missing.

## Config files (next to `bridge.js`)

1. **`.env`**
   ```
   DISCORD_BOT_TOKEN=...
   FIREBASE_SERVICE_ACCOUNT=./serviceAccountKey.json
   FIREBASE_DATABASE_URL=https://your-project-default-rtdb.firebaseio.com
   ```
2. **`serviceAccountKey.json`** — Firebase Console → Project Settings →
   Service Accounts → Generate New Private Key.
3. **`channels.json`** — one entry per bridged channel:
   ```json
   {
     "pairs": [
       { "cloneChannelId": "c_general", "discordChannelId": "123...", "webhookUrl": "https://discord.com/api/webhooks/..." }
     ]
   }
   ```

## Setup (one time)

1. Create a Discord application → Bot → **Reset Token** → put it in `.env`.
2. Enable **MESSAGE CONTENT INTENT** (Bot → Privileged Gateway Intents).
3. Invite the bot to your server (OAuth2 → scope `bot`, perms: View Channels,
   Read Message History, Add Reactions, Attach Files).
4. In the real Discord channel: Settings → Integrations → Webhooks →
   New Webhook → Copy URL → paste into `channels.json`.
5. Drop your Firebase service-account JSON next to `bridge.js` as
   `serviceAccountKey.json`.
6. `node bridge.js`

## Running 24/7

Use any always-on host (VPS / Railway / Render / a Raspberry Pi at home). Copy
this folder, set the same `.env`, run `node bridge.js`. `pm2 start bridge.js`
restarts it automatically if it crashes.

## Live call bridging (voice-bridge.js)

`bridge.js` above only handles text messages + reactions. Real-time audio is
a separate, optional process: `node voice-bridge.js`. It joins a real Discord
voice channel and a clone voice channel at the same time and relays audio
both ways, so people in either one hear everyone in both.

Unlike `bridge.js` this one isn't zero-dependency — real audio needs an
actual WebRTC + Opus + Discord-voice-protocol stack, which isn't realistic to
hand-roll. Install once:

```bash
npm install @roamhq/wrtc @discordjs/voice @discordjs/opus prism-media libsodium-wrappers ws discord.js
```

Then add a `voicePairs` array to `channels.json` (see `channels.example.json`)
with `cloneChannelId` (the clone's voice channel), `discordGuildId`, and
`discordVoiceChannelId`. Your bot needs the **Connect** and **Speak**
permissions in that Discord channel. Run it alongside the text bridge:

```bash
node bridge.js
node voice-bridge.js
```

The bot joins the clone call as an ordinary participant over the same
Firebase signaling the browser client already uses (`js/rtc.js`), so no
client-side changes were needed for this to work. This is a first cut — audio
mixing on both sides is a simple sum-and-clamp, not a proper limiter, so with
many simultaneous speakers on one side it's worth keeping an ear out for
clipping.

## What changed recently

- **Reactions now sync in both directions fully.** Previously a reaction
  removed on the clone side (down to zero) never removed the bot's mirrored
  reaction on Discord — reactions could only ever accumulate on the Discord
  side. `syncCloneReactionsToDiscord` in `bridge.js` now removes the bot's
  Discord reaction too when it disappears from the clone message.
- **Discord-side changes survive bridge restarts.** Imported messages now
  retain their original Discord channel/message identity in Firebase. After
  restarting `bridge.js`, later Discord edits, deletes, and reaction changes
  still resolve to the correct clone message.
- **Screen-share audio stays faithful by default.** It is sent as a separate
  track and never goes through microphone denoising, AGC, or voice EQ. The
  optional **Screen Share Echo Guard** can duck it while another caller speaks,
  but is off by default because it can make games and video sound unnaturally
  quiet. For whole-desktop capture on speakers, use headphones: browsers
  cannot reliably subtract a call from an OS-mixed system-audio capture.
- **Faster loads.** `index.html` used to cache-bust every script with
  `Date.now()`, which forced a full re-download of all 18 app JS files on
  *every single page load*, and used blocking `document.write` to inject
  them one at a time. It now `<link rel=preload>`s them all up front and
  loads them with `defer` under a pinned build-version string, so repeat
  visits are served from the browser cache instead of refetching everything.
- **Higher voice quality.** Opus bitrate raised from 128kbps to 192kbps
  (`js/rtc.js`), with a shorter minimum packet time for lower latency.

## Troubleshooting

| Error | Fix |
|---|---|
| `Missing DISCORD_BOT_TOKEN` | `.env` missing or that line is blank |
| `Service account key not found` | put `serviceAccountKey.json` next to `bridge.js` |
| `channels.json has no pairs` | copy `channels.example.json` → `channels.json`, fill in ids |
| `An invalid token was provided` | re-reset the bot token in the dev portal, update `.env` |
| Bot shows "Offline" | the `node bridge.js` process isn't running |
| Reactions don't appear on Discord | bot needs **Add Reactions** permission in the channel |
