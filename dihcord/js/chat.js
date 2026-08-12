/* ===== chat.js — main view router, message list, composer ===== */
(() => {
const { el, esc } = DC;

let replyTo = null;          // message being replied to
let lastRenderedChannel = null;
/* DC.renderMain()'s fast path skips rebuilding the message list entirely
   when you're still in the same channel (it just patches in new/changed
   messages — see tryAppendMessages below). That's normally exactly what
   you want, but it means a setting that changes how *already-rendered*
   messages should look (e.g. Block NSFW Content) has nothing to trigger
   off of: no message actually changed, so the patch path finds nothing
   to do and the stale spoiler/nsfw overlay just sits there until you
   switch channels or reload. Call this before DC.renderAll() whenever a
   setting like that flips, to force the next renderMain() to do a real
   full rebuild instead of taking the append-only shortcut. */
DC.forceFullChatRerender = () => { lastRenderedChannel = null; };
let editingId = null;        // message id being edited
let pendingFiles = [];       // attachments queued
let lastTypingSent = 0;
let recordingUiTimer = null; // live-updates the recording bar's timer/waveform without a full re-render

/* Spoilers a user has already clicked to reveal, this tab session only.
   Lives in plain module memory (not DC.db/localStorage) so it's never
   persisted or synced — it intentionally resets on an actual page reload,
   but NOTHING short of that (re-renders, patches, switching channels and
   coming back, a remote update arriving) should ever re-hide something
   the user already revealed. Keyed by messageId+attachment index rather
   than the attachment url, since two different attachments can share a
   url (e.g. a re-sent image) but should be revealed independently. */
const revealedSpoilers = new Set();
function spoilerKey(m, idx) { return m.id + ':' + idx; }
/* Same idea, but for attachments marked NSFW rather than Spoiler — kept in
   its own set/key so an attachment marked as both behaves independently
   (revealing one doesn't silently reveal the other). */
const revealedNsfw = new Set();
function nsfwKey(m, idx) { return 'nsfw:' + m.id + ':' + idx; }

/* real download button — see DC.downloadFile in util.js for why a plain
   `<a download>` doesn't work for these cross-origin-hosted attachments. */
function dlBtn(url, name, extraStyle = '') {
  const btn = el('button', { class: 'dl-btn', title: 'Download', 'aria-label': 'Download', html: DC.I.upload, style: 'transform:rotate(180deg)' + (extraStyle ? ';' + extraStyle : '') });
  btn.onclick = () => DC.downloadFile(url, name);
  return btn;
}
/* right-click menu for any already-sent image/video attachment — gives a
   real "Save Image/Video" (routed through DC.downloadFile, same as the
   hover download button, since a bare browser context menu often can't
   save cross-origin-hosted media at all) plus quick link/open actions. */
function mediaCtxMenu(e, url, name) {
  e.preventDefault();
  e.stopPropagation();
  const isVideo = /\.(mp4|webm|mov|mkv|ogv)(\?|$)/i.test(url) || e.target.tagName === 'VIDEO';
  const items = [
    { label: isVideo ? 'Save Video' : 'Save Image', action: () => DC.downloadFile(url, name) },
    { label: 'Open Original', action: () => window.open(url, '_blank', 'noopener,noreferrer') },
    { label: 'Copy Link', action: () => { navigator.clipboard?.writeText(url); DC.toast('Link copied'); } },
  ];
  if (!isVideo && navigator.clipboard?.write && window.ClipboardItem) {
    items.push({
      label: 'Copy Image', action: async () => {
        try {
          const blob = await fetch(url).then(r => r.blob());
          await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
          DC.toast('Image copied');
        } catch { DC.toast('Could not copy image', 'error'); }
      },
    });
  }
  DC.ctxMenu(e.clientX, e.clientY, items);
}
/* Some attachments only get real dimensions after the browser actually
   decodes them. The scroller already has a single, scroller-level listener
   (see compensateMediaLoad in renderChat) that compensates scrollTop for
   any media that resizes post-insert — that one listener is the only place
   this should happen. (An earlier version of this file also attached a
   second, per-element compensation listener here; having both listening
   to the same 'load'/'loadedmetadata' event meant a single resize got
   compensated for TWICE, which is what caused the view to visibly hop —
   most noticeably right after interacting with a video message, since any
   DOM patch near it (e.g. a reaction) could still be racing with that
   video's own late-firing loadedmetadata.) */
/* wraps an attachment in a click-to-reveal spoiler overlay — same idea as
   the text ||spoiler|| markdown, but for whole images/videos. Blurs the
   media itself (so it's not just hidden — a blurred silhouette is what
   Discord shows too) and sits a "SPOILER · click to reveal" pill on top
   until clicked. Video keeps playback paused/muted while hidden so audio
   can't spoil it before the reveal click. */
function markAsSpoilerOverlay(wrap, kind, videoEl, key) {
  wrap.classList.add('spoiler-hidden');
  const pill = el('div', { class: 'spoiler-pill', text: 'Show Spoiler' });
  wrap.append(pill);
  const reveal = e => {
    if (!wrap.classList.contains('spoiler-hidden')) return;
    e.preventDefault(); e.stopPropagation();
    wrap.classList.remove('spoiler-hidden');
    pill.remove();
    // remember this attachment was revealed for the rest of the tab
    // session, so no later re-render/patch/channel-switch hides it again
    if (key) revealedSpoilers.add(key);
  };
  pill.onclick = reveal;
  wrap.addEventListener('click', reveal, { capture: true });
  if (kind === 'video' && videoEl) {
    videoEl.pause?.();
    videoEl.addEventListener('play', () => { if (wrap.classList.contains('spoiler-hidden')) videoEl.pause(); });
  }
}
/* Same blur-and-pill treatment as markAsSpoilerOverlay, but for attachments
   marked NSFW. When the viewer has "Block NSFW Content" on (see
   Settings → Content Filters), no reveal handler is attached at all —
   the content stays permanently hidden behind the pill instead of being
   one click away, which is the whole point of the setting. */
function markAsNsfwOverlay(wrap, kind, videoEl, key, blocked) {
  wrap.classList.add('spoiler-hidden', 'nsfw-hidden');
  const pill = el('div', { class: 'spoiler-pill nsfw-pill', text: blocked ? 'NSFW · Blocked' : 'NSFW · Click to Reveal' });
  if (blocked) pill.title = 'Enable NSFW content in User Settings → Content Filters to view this.';
  wrap.append(pill);
  if (kind === 'video' && videoEl) videoEl.pause?.();
  if (blocked) return; // permanently hidden — no reveal path while the setting is on
  const reveal = e => {
    if (!wrap.classList.contains('nsfw-hidden')) return;
    e.preventDefault(); e.stopPropagation();
    wrap.classList.remove('spoiler-hidden', 'nsfw-hidden');
    pill.remove();
    if (key) revealedNsfw.add(key);
  };
  pill.onclick = reveal;
  wrap.addEventListener('click', reveal, { capture: true });
  if (kind === 'video' && videoEl) videoEl.addEventListener('play', () => { if (wrap.classList.contains('nsfw-hidden')) videoEl.pause(); });
}
// extension -> real MIME type, so <audio>/<source> knows how to decode a
// file even when the hosting CDN sends back a generic/incorrect
// Content-Type header (several of the free upload hosts do this for
// less-common extensions like .ogg/.oga/.opus, which otherwise silently
// fails to play in Chrome since it refuses to guess from the file extension
// alone).
const AUDIO_MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', webm: 'audio/webm' };
function guessAudioType(at) {
  if (at.type && at.type.startsWith('audio/')) return at.type;
  const m = /\.(\w+)(?:\?|$)/.exec(at.url || at.name || '');
  return (m && AUDIO_MIME[m[1].toLowerCase()]) || '';
}
/* build an <audio> element that explicitly declares its MIME type via a
   <source> child instead of relying on the `src` attribute (which falls
   back entirely to whatever Content-Type header the host sends) — this is
   what makes OGG/Opus attachments reliably listenable across hosts instead
   of only working when the host happens to guess the header correctly. */
function audioEl(url, at, attrs = {}) {
  const type = guessAudioType(at);
  const a = el('audio', { controls: '', preload: 'metadata', ...attrs });
  const source = el('source', { src: url, ...(type ? { type } : {}) });
  a.append(source);
  // if the typed <source> still fails (wrong guess, transcoding issue,
  // whatever), retry once with a bare src and no type as a last resort
  // instead of silently showing a dead player.
  a.addEventListener('error', function retryPlain() {
    if (a._retried) return;
    a._retried = true;
    a.removeEventListener('error', retryPlain);
    a.innerHTML = '';
    a.src = url;
  }, true);
  return a;
}

DC.renderMain = () => {
  const main = document.getElementById('main');
  const st = DC.state;

  const currentId =
    st.view === 'dm'
      ? st.dmId
      : st.view === 'channel'
      ? st.channelId
      : st.view === 'thread'
      ? st.threadId
      : null;

  const existingScroller = document.getElementById('msg-scroller');

  // Save scroll + media state
  let savedScroll = null;
  const mediaState = new Map();

  if (existingScroller) {
    savedScroll = {
      top: existingScroller.scrollTop,
      height: existingScroller.scrollHeight
    };

    // NOTE: this used to only look at <video> — any playing <audio> (voice
    // messages, audio-card attachments) had no state saved at all here, so
    // a full rebuild always silently dropped it back to a brand-new,
    // paused-at-0 element, which is what made a playing song "restart"
    // whenever some unrelated UI update forced a full re-render. Audio
    // elements are keyed the same way (by currentSrc, since some of these
    // build their src via a child <source> rather than the src attribute).
    existingScroller.querySelectorAll('video, audio').forEach(v => {
      const src = v.currentSrc || v.src;
      if (!src) return;

      mediaState.set(src, {
        time: v.currentTime,
        paused: v.paused,
        volume: v.volume,
        muted: v.muted,
        rate: v.playbackRate
      });
    });
  }

  // Generic scroll-position preservation for every other scrollable view
  // (friends list, nitro/shop/discover pages, etc). These have no
  // message-append fast path, so any unrelated store update used to
  // rebuild the whole view from scratch and snap it back to the top —
  // e.g. scrolling the friends list and having it jump to the top because
  // someone's presence changed elsewhere. Matched by class list + position
  // among same-class elements, since the DOM is rebuilt fresh each render
  // and has no stable ids to key off of.
  const mainEl = document.getElementById('main');
  const genericScrollState = [];
  if (mainEl) {
    const seenCounts = {};
    mainEl.querySelectorAll('[class]').forEach(elm => {
      if (elm.id === 'msg-scroller') return;
      if (elm.scrollTop > 0) {
        const key = elm.className;
        const idx = seenCounts[key] || 0;
        seenCounts[key] = idx + 1;
        genericScrollState.push({ key, idx, top: elm.scrollTop });
      }
    });
  }

  replyTo =
    replyTo && replyTo.channelId === currentId
      ? replyTo
      : null;

  // IMPORTANT:
  // Don't rerender the entire chat if same channel
  if (
    currentId &&
    lastRenderedChannel === currentId &&
    DC.tryAppendMessages?.(currentId)
  ) {
    return;
  }

  main.innerHTML = '';

  try {
    if (st.view === 'channel' || st.view === 'dm' || st.view === 'thread') {
      renderChat(main);
    } else if (st.view === 'friends') {
      DC.renderFriends(main);
    } else if (st.view === 'nitro') {
      DC.renderNitro(main);
    } else if (st.view === 'shop') {
      DC.renderShop(main);
    } else if (st.view === 'discover') {
      DC.renderDiscover(main);
    }
  } catch (e) {
    // A view throwing used to leave main.innerHTML='' (blank/stuck screen)
    // with zero visible signal — from the outside that's indistinguishable
    // from "this tab doesn't work" with nothing to go on. Now it shows an
    // actual error and logs the real cause instead of just going blank.
    console.error(`[render] "${st.view}" view failed to render:`, e);
    main.innerHTML = '';
    main.append(el('div', { class: 'empty-state' },
      el('div', { class: 'svg-art', html: DC.I.warning }),
      el('p', { text: `Something went wrong loading this page (${st.view}).` }),
      el('p', { style: 'font-size:12px;color:var(--text-muted);max-width:480px;text-align:center', text: String(e && e.message || e) }),
      el('button', { class: 'btn primary', text: 'Retry', style: 'margin-top:12px', onclick: () => DC.renderMain() })));
  }

  // Restore scroll + videos
  requestAnimationFrame(() => {
    // NOTE: #msg-scroller is deliberately NOT touched here. renderChat()
    // (called synchronously above, inside the try block) already restores
    // its own scroll position via scrollMemo/stickBottom — that logic knows
    // per-channel history, whether the user was pinned to the bottom, and
    // keeps re-asserting the bottom across several ticks while late media
    // (images/videos/audio) finishes loading and resizes the pane. Forcing
    // scroller.scrollTop back to `savedScroll.top` (a raw pixel offset
    // captured BEFORE the rebuild, using the OLD layout heights) used to run
    // one frame later here and clobber whatever renderChat() had just
    // correctly set — that's exactly what produced the "jumps up, then
    // snaps back down a moment later" glitch whenever a message with media
    // was involved: this block yanked it to the stale offset, then
    // renderChat's own delayed stick-to-bottom timeouts (which fire after)
    // pulled it back down again. The generic scroll-memory below still
    // applies to every OTHER scrollable panel (friends list, shop, etc.)
    // exactly as before.

    if (genericScrollState.length && mainEl) {
      const seenCounts = {};
      mainEl.querySelectorAll('[class]').forEach(elm => {
        if (elm.id === 'msg-scroller') return;
        const key = elm.className;
        const idx = seenCounts[key] || 0;
        seenCounts[key] = idx + 1;
        const match = genericScrollState.find(s => s.key === key && s.idx === idx);
        if (match) elm.scrollTop = match.top;
      });
    }

    document.querySelectorAll('video, audio').forEach(v => {
      const src = v.currentSrc || v.src;
      const state = mediaState.get(src);

      if (!state) return;

      v.currentTime = state.time;
      v.volume = state.volume;
      v.muted = state.muted;
      v.playbackRate = state.rate;

      if (!state.paused) {
        v.play().catch(() => {});
      }
    });
  });

  lastRenderedChannel = currentId;
};

function currentChannel() {
  const st = DC.state;
  if (st.view === 'dm') return DC.db.dmChannels[st.dmId];
  if (st.view === 'thread') return threadAsChannel(st.threadId);
  return DC.db.channels[st.channelId];
}
/* Wraps a thread record as a channel-shaped object so the entire existing
   message-list/composer/permission machinery (which all just take a "ch"
   with .id/.guildId/.type/.pins/etc) works on a thread completely unchanged
   — see the big comment on DC.createThread in store.js for why threads are
   a separate DC.db.threads record instead of a DC.db.channels entry.
   `pins` reads/creates the array living ON the real thread record (not a
   copy) so DC.togglePin's mutations persist correctly. */
function threadAsChannel(threadId) {
  const t = DC.db.threads[threadId];
  if (!t) return null;
  const parent = DC.db.channels[t.parentChannelId];
  return {
    id: t.id, guildId: t.guildId, name: t.name, type: 'thread',
    topic: parent ? `Thread in #${parent.name}` : '', parentId: null,
    nsfw: parent?.nsfw || false, slowmode: 0,
    pins: t.pins || (t.pins = []),
    _thread: t, _parentChannel: parent,
  };
}

/* ================= chat view ================= */
function renderChat(main) {
  const st = DC.state;
  const ch = currentChannel();
  if (!ch) { main.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.ghost }), el('p', { text: 'No channel selected.' }))); return; }
  const isDM = ch.type === 'dm' || ch.type === 'group';
  const me = DC.me();
  const other = ch.type === 'dm' ? DC.db.users[ch.recipients.find(id => id !== me.id)] : null;

  /* --- topbar --- */
  const title = el('div', { class: 'title' });
  if (isDM) {
    if (other) title.append(DC.avatarEl(other, 24, { status: true }));
    else if (ch.type === 'group' && ch.icon) title.append(el('img', { src: ch.icon, style: 'width:24px;height:24px;border-radius:50%;object-fit:cover' }));
    title.append(el('span', { text: isDM && ch.type === 'group' ? DC.dmTitle(ch) : (other?.displayName || 'Unknown') }));
  } else {
    title.append(el('span', { class: 'ch-icon', html: ch.type === 'voice' ? DC.I.volume : ch.type === 'announcement' ? DC.I.megaphone : ch.type === 'thread' ? DC.I.chat : DC.I.hash }));
    title.append(el('span', { text: ch.name }));
    if (ch.type === 'thread' && ch._parentChannel) {
      const back = el('button', { class: 'thread-back-btn', text: '#' + ch._parentChannel.name, title: 'Back to #' + ch._parentChannel.name });
      back.onclick = () => DC.nav({ view: 'channel', guildId: ch._parentChannel.guildId, channelId: ch._parentChannel.id });
      title.append(back);
    }
    if (ch.nsfw) title.append(el('span', { class: 'nsfw-badge', text: 'NSFW', title: 'Age-restricted channel' }));
  }
  const tools = el('div', { class: 'tools' });
  const mkTool = (icon, tip, fn) => { const b = el('button', { class: 'icon-btn', html: icon, 'aria-label': tip, onclick: fn }); DC.tooltip(b, tip, 'bottom'); tools.append(b); return b; };
  if (!isDM) {
    const muted = DC.isChannelMuted(ch.id);
    const bellBtn = mkTool(DC.I.bell, muted ? 'Unmute Channel' : 'Mute Channel', e => openMuteMenu(e, ch.id, ch.name));
    if (muted) bellBtn.classList.add('off');
    mkTool(DC.I.pin, 'Pinned Messages', e => openPins(ch, e.currentTarget));
    if (ch.type !== 'thread') mkTool(DC.I.chat, 'Threads', e => openThreadsPanel(ch, e.currentTarget));
    mkTool(DC.I.members, st.hideMembers ? 'Show Member List' : 'Hide Member List', () => { st.hideMembers = !st.hideMembers; DC.renderAll(); });
  } else {
    mkTool(DC.I.phone, 'Start Voice Call', () => DC.voice.joinDMCall(ch.id));
    if (ch.type === 'group') mkTool(DC.I.members, 'Manage Group', () => DC.openGroupSettings(ch.id));
    if (other) mkTool(DC.I.people, 'View Profile', e => DC.userPopout(other, e.currentTarget));
    mkTool(DC.I.pin, 'Pinned Messages', e => openPins(ch, e.currentTarget));
  }
  if (ch.type === 'group') title.style.cursor = 'pointer', title.onclick = () => DC.openGroupSettings(ch.id);
  // search
  const searchBox = el('div', { class: 'search-box' },
    el('input', { id: 'chat-search', placeholder: 'Search', 'aria-label': 'Search messages', value: st.searchQuery || '' }),
    el('span', { class: 'search-ico', html: DC.I.search }));
  const sInput = searchBox.querySelector('input');
  sInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { st.searchQuery = sInput.value.trim() || null; DC.renderMain(); }
    if (e.key === 'Escape') { st.searchQuery = null; DC.renderMain(); }
  });
  tools.append(searchBox);
  mkTool(DC.I.inbox, 'Inbox', e => openMentionsInbox(e.currentTarget));
  mkTool(DC.I.help, 'Help', () => DC.toast('This is a Discord clone built with Claude Code 😄'));

  const topbar = el('div', { class: 'topbar' }, DC.mobileNavBtn(), title);
  if (!isDM && ch.topic) {
    const topic = el('div', { class: 'topic', text: ch.topic });
    topic.onclick = () => DC.modal({ title: '#' + ch.name, body: el('p', { text: ch.topic, style: 'font-size:15px' }) });
    topbar.append(topic);
  }
  topbar.append(tools);
  main.append(topbar);

  // age-restricted channel gate — only kicks in when the viewer's Content
  // Filters preference is "Always Block"; otherwise nsfw channels behave
  // like any other (Discord itself only age-gates on first visit, but we
  // don't track that here — this is the simpler always-on-while-the-setting-
  // is-on version).
  if (!isDM && ch.nsfw && DC.nsfwMode() === 'block') {
    main.append(el('div', { class: 'empty-state', style: 'margin:auto' },
      el('div', { class: 'svg-art', html: DC.I.restricted }),
      el('h2', { text: 'Age-Restricted Channel' }),
      el('p', { text: `#${ch.name} is marked NSFW, and NSFW content is currently blocked in your settings.` }),
      el('button', { class: 'btn primary', text: 'Open Content Filters', onclick: () => DC.openUserSettings('Content Filters') })));
    return;
  }

  const contentRow = el('div', { class: 'content-row' });
  const chatCol = el('div', { class: 'chat-col' });
  contentRow.append(chatCol);

  // ongoing DM call bar
  if (isDM) {
    const callRoom = 'call_' + ch.id;
    const inCall = Object.keys(DC.db.voiceStates[callRoom] || {}).filter(uid => DC.db.users[uid]);
    if (inCall.length) {
      const meIn = inCall.includes(me.id);
      chatCol.append(el('div', { class: 'call-bar' },
        el('div', { style: 'display:flex;align-items:center;gap:8px' },
          ...inCall.slice(0, 5).map(uid => DC.avatarEl(DC.db.users[uid], 24)),
          el('strong', { text: meIn ? 'You are in this call' : `${inCall.map(uid => DC.db.users[uid].displayName).join(', ')} started a call` })),
        meIn
          ? el('button', { class: 'btn danger', text: 'Leave', onclick: () => DC.voice.leave() })
          : el('button', { class: 'btn success', text: 'Join Call', onclick: () => DC.voice.joinDMCall(ch.id) })));
    }
  }

  /* --- messages --- */
  const scroller = el('div', { class: 'messages scroller', id: 'msg-scroller' });
  const msgs = (DC.db.messages[ch.id] || []).slice().sort((a,b) => a.ts - b.ts);
  // welcome header
  const welcome = el('div', { class: 'welcome' });
  if (isDM && other) {
    welcome.append(DC.avatarEl(other, 80), el('h1', { text: other.displayName }),
      el('p', { text: `This is the beginning of your direct message history with ${other.displayName}.` }));
  } else if (isDM) {
    welcome.append(el('div', { class: 'big-icon', html: DC.I.people }), el('h1', { text: DC.dmTitle(ch) }),
      el('p', { text: `Welcome to the beginning of the ${DC.dmTitle(ch)} group.` }));
  } else {
    welcome.append(el('div', { class: 'big-icon', html: DC.I.hash }),
      el('h1', { text: 'Welcome to #' + ch.name + '!' }),
      el('p', { text: ch.topic || `This is the start of the #${ch.name} channel.` }));
  }
  scroller.append(welcome);

  const readTs = (DC.db.readStates[me.id] || {})[ch.id] || 0;
  let prev = null, newBarShown = false;
  // merge in locally-logged deleted messages (Vencord MessageLogger)
  let all = msgs;
  const ghosts = DC.deletedIn(ch.id);
  if (ghosts.length) all = [...msgs, ...ghosts.filter(g => !msgs.some(m => m.id === g.id))].sort((a, b) => a.ts - b.ts);
  // hide blocked users' messages (Vencord HideBlockedMessages)
  const rels = DC.db.relationships[me.id] || {};
  if (DC.vencordOn && DC.vencordOn('hideBlocked')) all = all.filter(m => rels[m.authorId] !== 'blocked');
  // "Filter direct messages" — flag spammy links from non-friends in DMs
  if (ch.type === 'dm' && DC.getSettings()._dmSafety !== false) {
    const otherId = (ch.recipients || []).find(id => id !== me.id);
    if (otherId && rels[otherId] !== 'friend' && !DC.db.users[otherId]?.bot) {
      const spam = /https?:\/\/|discord\.gg|free\s+nitro|steamcommunity|click\s+here/i;
      all = all.map(m => (m.authorId !== me.id && spam.test(m.content || '')) ? { ...m, _filtered: true } : m);
    }
  }
  const filtered = st.searchQuery ? all.filter(m => (m.content||'').toLowerCase().includes(st.searchQuery.toLowerCase())) : all;
  if (st.searchQuery) scroller.append(el('div', { class: 'divider', text: `${filtered.length} result${filtered.length===1?'':'s'} for "${st.searchQuery}" — press Esc in search to clear` }));
  for (const m of filtered) {
    if (!prev || !DC.sameDay(prev.ts, m.ts)) scroller.append(el('div', { class: 'divider', text: DC.fmtDate(m.ts) }));
    if (!newBarShown && readTs && m.ts > readTs && m.authorId !== me.id && !st.searchQuery) {
      scroller.append(el('div', { class: 'divider new-bar', text: 'NEW' })); newBarShown = true;
    }
    const grouped = prev && prev.authorId === m.authorId && !prev.system && !m.system && !m.replyTo && (m.ts - prev.ts) < 7 * 60000;
    scroller.append(...renderMessage(m, ch, grouped));
    prev = m;
  }
  chatCol.append(scroller);

  /* --- composer --- */
  chatCol.append(renderComposer(ch));
  main.append(contentRow);

  /* scroll behavior:
     - opening/switching INTO a channel → jump to the bottom (newest messages)
     - same channel, new message, and you were at the bottom → follow to bottom
     - same channel, reaction/edit (no new message) → keep your exact position   */
  const saved = scrollMemo[ch.id] ||= {};
  const jumpBottom = DC._jumpOnce; DC._jumpOnce = false;   // one-shot, set by DC.nav
  if (jumpBottom) saved.atBottom = true;                    // navigating always follows

  const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };
  // Pin to the bottom across several ticks so late-laying-out content (images,
  // embeds, multi-line messages) can't leave us stranded above the newest message.
  // Only a genuine user scroll gesture (wheel/touch/keys) cancels the pin.
  let stickToken;
  const stickBottom = () => {
    const my = stickToken = {};
    toBottom();
    [16, 60, 140, 320, 600, 900].forEach(t => setTimeout(() => { if (stickToken === my) toBottom(); }, t));
  };
  if (saved.atBottom !== false) stickBottom();             // opened/switched or at bottom → follow
  else if (saved.top != null) { const top = saved.top; scroller.scrollTop = top; requestAnimationFrame(() => { scroller.scrollTop = top; }); }

  // passive scroll only records position (used to decide follow vs hold next render)
  scroller.addEventListener('scroll', () => {
    saved.top = scroller.scrollTop; saved.atBottom = nearBottom(scroller); saved.channelId = ch.id;
  }, { passive: true });
  // genuine user scroll gestures cancel the auto-pin so they can read history freely
  const userGesture = () => { stickToken = null; saved.atBottom = nearBottom(scroller); };
  scroller.addEventListener('wheel', userGesture, { passive: true });
  scroller.addEventListener('touchmove', userGesture, { passive: true });
  scroller.addEventListener('keydown', e => { if (['PageUp','ArrowUp','Home','PageDown','ArrowDown','End'].includes(e.key)) userGesture(); });
  /* media without stored dimensions: compensate scroll when it loads above the viewport,
     or stick to bottom if the user was already there — the chat never visibly jumps.
     IMPORTANT: only for media that didn't already reserve its box via a stored
     aspect-ratio (see dimStyle/vidStyle in renderMessage) — a dimensioned
     image/gif never actually shifts anything when it finishes loading (its
     box was sized correctly from the moment it was inserted), so adding its
     height to scrollTop here was pure over-compensation: every attachment
     with known dimensions (which is most of them — photos, GIFs, stickers)
     produced a scroll jump equal to its own height the moment it finished
     loading off-screen, which is exactly what looked like the chat
     "flashing"/glitching while scrolling past media. */
  const compensateMediaLoad = e => {
    const t = e.target;
    if (!t.matches?.('img,video,audio')) return;
    if (nearBottom(scroller)) { scroller.scrollTop = scroller.scrollHeight; return; }
    if (t.style.aspectRatio) return; // space already reserved — nothing actually shifted
    const r = t.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
    if (r.top < sr.top) scroller.scrollTop += r.height;
  };
  // img fires a plain 'load' event when its bytes arrive, but <video>/<audio>
  // never do — they fire 'loadedmetadata' (intrinsic size/duration becomes
  // known, box can resize) and 'loadeddata' (first frame/chunk decoded).
  // Only listening for 'load' meant every video/audio without stored
  // dimensions could resize post-insert with nothing correcting scroll —
  // the chat visibly jumped the moment a video's metadata loaded or an
  // embedded <audio> player expanded from a bare placeholder to its full
  // control strip.
  scroller.addEventListener('load', compensateMediaLoad, true);
  scroller.addEventListener('loadedmetadata', compensateMediaLoad, true);
  scroller.addEventListener('durationchange', compensateMediaLoad, true);
  DC.markRead(ch.id); DC.save(false);
}
const scrollMemo = {};
const nearBottom = sc => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;

/* cheap fingerprints of everything that can change a message's rendered
   look, without touching identity/order. Stored on the row (as three
   separate data-* attributes) every time it's (re)rendered, and recomputed
   here to spot exactly WHAT changed on a message arriving from another
   tab/user — a reaction-only change patches only the reaction pills, a
   poll vote patches only the poll card, and only a genuine content edit or
   delete touches the rest of the row. This is what keeps images/videos/
   embeds sitting in the same message from reloading/restarting just
   because someone reacted to it. */
function contentSig(m) { return [m.editedTs || 0, m.content ? m.content.length : 0, m.deleted ? 1 : 0].join('~'); }
function reactSig(m) { const r = m.reactions || {}; return Object.keys(r).sort().map(k => k + ':' + r[k].length).join(','); }
function pollSig(m) { return m.poll ? m.poll.options.map(o => o.votes.length).join(',') + '|' + (Date.now() > m.poll.expiresAt ? 1 : 0) : ''; }
function msgSig(m) { return [contentSig(m), reactSig(m), pollSig(m)].join('~'); }
DC.msgSig = msgSig;

function appendTail(scroller, ch, msgs, fromIdx) {
  const stick = nearBottom(scroller);
  let prev = msgs[fromIdx - 1] || null;
  for (const m of msgs.slice(fromIdx)) {
    if (prev && !DC.sameDay(prev.ts, m.ts)) scroller.append(el('div', { class: 'divider', text: DC.fmtDate(m.ts) }));
    const grouped = prev && prev.authorId === m.authorId && !prev.system && !m.system && !m.replyTo && (m.ts - prev.ts) < 7 * 60000;
    const nodes = renderMessage(m, ch, grouped);
    nodes.forEach(n => n.classList?.add('anim-in'));
    scroller.append(...nodes);
    prev = m;
  }
  if (stick) scroller.scrollTop = scroller.scrollHeight;
}

/* fast path: reconcile the active channel's DOM against DC.db.messages
   without ever tearing down the pane. Handles the three things that used
   to force a full DC.renderAll() (and with it, a scroll jump + killed
   media playback): new messages appended at the tail, in-place edits
   (reactions/votes/content edits — same id, different content), and
   deletions. Only bails (returns false → caller does a full render) for
   a genuine structural reorder/insertion in the middle, which shouldn't
   happen in normal use. */
DC.tryAppendMessages = channelId => {
  try {
    return trySyncMessagesInner(channelId);
  } catch (e) {
    console.warn('[chat] message sync patch failed, falling back to full render:', e && e.message);
    return false;
  }
};
function trySyncMessagesInner(channelId) {
  const st = DC.state;
  const activeId = st.view === 'dm' ? st.dmId : st.view === 'channel' ? st.channelId : st.view === 'thread' ? st.threadId : null;
  if (channelId !== activeId) return false;
  const scroller = document.getElementById('msg-scroller');
  if (!scroller) return false;
  const ch = st.view === 'thread' ? threadAsChannel(channelId) : (DC.db.channels[channelId] || DC.db.dmChannels[channelId]);
  const msgs = (DC.db.messages[channelId] || []);
  const domNodes = [...scroller.querySelectorAll('[data-msg-id]')];
  if (!domNodes.length) return false;

  const domIds = domNodes.map(n => n.dataset.msgId);
  const newIds = msgs.map(m => m.id);
  const newSet = new Set(newIds);
  const survivingDomIds = domIds.filter(id => newSet.has(id));

  // the ids still present must appear in the same relative order in the
  // fresh list — anything else is a real reorder, which we don't try to
  // patch around.
  let cursor = 0;
  for (const id of survivingDomIds) {
    const at = newIds.indexOf(id, cursor);
    if (at === -1) return false;
    cursor = at + 1;
  }

  // 1) drop rows for messages that no longer exist (deletes)
  for (const id of domIds) if (!newSet.has(id)) DC.removeMessageDOM(channelId, id);

  // 2) patch rows whose content changed (reactions/edits/votes) — using the
  //    narrowest patcher that covers what actually changed, so e.g. a
  //    reaction from another user never touches (and never restarts) an
  //    image/video/embed sitting in the same message
  for (const id of survivingDomIds) {
    const row = document.querySelector(`[data-msg-id="${id}"]`);
    if (!row) continue;
    const m = msgs.find(x => x.id === id);
    if (!m) continue;
    if (row.dataset.csig !== contentSig(m)) { DC.patchMessageDOM(channelId, id); continue; } // full row: real content/edit/delete change
    if (row.dataset.rsig !== reactSig(m)) DC.patchReactions(channelId, id);
    if (row.dataset.psig !== pollSig(m)) DC.patchPoll(channelId, id);
  }

  // 3) append anything new — either genuinely new messages at the tail, or
  //    nothing at all if the fresh list is exactly the surviving set
  if (survivingDomIds.length !== newIds.length) {
    // survivingDomIds is guaranteed (by the order check above) to be a
    // subsequence of newIds; if it's not a *prefix*, the new stuff isn't
    // purely at the tail — bail to a full render rather than guess.
    const isPrefix = survivingDomIds.every((id, i) => id === newIds[i]);
    if (!isPrefix) return false;
    appendTail(scroller, ch, msgs, survivingDomIds.length);
  }

  DC.markRead(channelId); DC.save(false);
  return true;
};

/* ---------- single message ---------- */
function renderMessage(m, ch, grouped) {
  const me = DC.me();
  const author = DC.db.users[m.authorId] || { id: m.authorId, displayName: 'Deleted User', username: 'deleted' };
  const guildId = ch.guildId || null;
  const nodes = [];

  if (m.system) {
    const text = m.system === 'join' ? `${DC.displayNameIn(guildId, m.authorId)} joined the server. Say hi!` :
                 m.system === 'group_create' ? `${author.displayName} created the group.` :
                 m.system === 'pin' ? `${author.displayName} pinned a message to this channel.` : '';
    const row = el('div', { class: 'msg group-start' },
      el('div', { class: 'msg-avatar', style: 'top:6px;left:28px;color:var(--green)', text: '→' }),
      el('div', { class: 'msg-body system', text: text },
        el('span', { class: 'timestamp', text: '  ' + DC.fmtFull(m.ts), style: 'font-size:11px;color:var(--text-muted)' })));
    return [row];
  }

  // reply preview bar
  if (m.replyTo) {
    const orig = (DC.db.messages[ch.id] || []).find(x => x.id === m.replyTo);
    const bar = el('div', { class: 'reply-bar' });
    if (orig) {
      const oAuthor = DC.db.users[orig.authorId];
const replyContent = el('span', { class: 'r-content' });

if (orig.content) {
replyContent.innerHTML = DC.md(orig.content.slice(0, 80), { guildId })
  .replace(/<span class="big-emoji">([\s\S]*?)<\/span>/g, "$1");
} else {
  replyContent.textContent = "[attachment]";
}

bar.append(
  DC.avatarEl(oAuthor, 16),
  el('span', {
    class: 'r-author',
    text: '@' + DC.displayNameIn(guildId, orig.authorId)
  }),
  replyContent
);

      bar.onclick = () => jumpTo(orig.id);
    } else bar.append(el('span', { class: 'r-content', text: 'Original message was deleted' }));
    nodes.push(bar);
    grouped = false;
  }

  // forwarded-message tag — the content/attachments below are a snapshot
  // taken at forward time (see openForwardPicker), so this still shows
  // useful info even if the original was since edited or deleted; "Jump
  // to Original" only works while it still exists.
  if (m.forward) {
    const origCh = DC.db.channels[m.forward.channelId] || DC.db.dmChannels[m.forward.channelId];
    const origAuthor = DC.db.users[m.forward.authorId];
    const bar = el('div', { class: 'reply-bar forward-bar' },
      el('span', { html: DC.I.reply, style: 'transform:scaleX(-1);color:var(--text-muted)' }),
      el('span', { class: 'r-author', text: 'Forwarded from ' + (origAuthor?.displayName || 'Unknown') + (origCh ? (origCh.guildId ? ' in #' + origCh.name : '') : '') }));
    bar.onclick = () => DC.jumpToMessage(m.forward.channelId, m.forward.msgId);
    nodes.push(bar);
    grouped = false;
  }

  const row = el('div', { class: 'msg' + (grouped ? '' : ' group-start') + (DC.isMentioned(m) && m.authorId !== me.id ? ' mentioned' : '') + (m.deleted ? ' deleted-msg' : ''), dataset: { msgId: m.id, sig: msgSig(m), csig: contentSig(m), rsig: reactSig(m), psig: pollSig(m) } });
  if (!grouped) {
    const av = DC.avatarEl(author, 40);
    av.classList.add('msg-avatar');
    av.onclick = e => DC.userPopout(author, av, { guildId });
    av.oncontextmenu = e => DC.userCtxMenu(e, author, { guildId });
    row.append(av);
    const color = guildId ? DC.topRoleColor(guildId, m.authorId) : null;
    const nm = DC.displayNameIn(guildId, m.authorId);
    const authorEl = el('span', { class: 'author', style: color ? `color:${color}` : '' });
    authorEl.innerHTML = DC.colorName(nm);
    authorEl.onclick = e => DC.userPopout(author, authorEl, { guildId });
    authorEl.oncontextmenu = e => DC.userCtxMenu(e, author, { guildId });
    const head = el('div', { class: 'msg-head' }, authorEl,
      author.bot ? el('span', { class: 'bot-tag', html: '✓ BOT' }) : null,
      el('span', { class: 'timestamp', text: DC.fmtFull(m.ts) }));
    row.append(head);
  } else {
    row.append(el('span', { class: 'msg-hover-time', text: DC.fmtTime(m.ts) }));
  }

  // body / edit box
  if (editingId === m.id) {
    const box = el('div', { class: 'msg-edit-box' });
    const ta = el('textarea', { rows: 2 });
    // encrypted messages: edit their decrypted plaintext
    ta.value = m.enc ? (typeof DC.e2e.cache[m.id] === 'string' ? DC.e2e.cache[m.id] : '') : m.content;
    const note = el('small', { html: 'escape to <b data-a="cancel">cancel</b> • enter to <b data-a="save">save</b>' });
    note.querySelector('[data-a=cancel]').onclick = () => { editingId = null; DC.patchMessageDOM(ch.id, m.id); };
    note.querySelector('[data-a=save]').onclick = () => saveEdit();
    const saveEdit = async () => {
      const v = ta.value.trim();
      editingId = null;
      if (!v) { DC.deleteMessage(ch.id, m.id); DC.removeMessageDOM(ch.id, m.id); return; }
      if (m.enc) {
        // re-encrypt the edited plaintext in place
        const otherU = DC.db.users[(ch.recipients || []).find(id => id !== me.id)];
        try {
          m.enc = await DC.e2e.encrypt(otherU, v);
          DC.e2e.cache[m.id] = v; m.editedTs = Date.now(); DC.save();
        } catch { DC.editMessage(ch.id, m.id, v); }
      } else DC.editMessage(ch.id, m.id, v);
      DC.patchMessageDOM(ch.id, m.id);
    };
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(); }
      if (e.key === 'Escape') { editingId = null; DC.patchMessageDOM(ch.id, m.id); }
    });
    box.append(ta, note);
    row.append(box);
    setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 0);
  } else if (m.enc) {
    // legacy message from the removed encryption system — show a neutral placeholder
    row.append(el('div', { class: 'msg-body', style: 'color:var(--text-muted);font-style:italic' }, 'Message unavailable (sent with the old encrypted DMs).'));
  } else if (m._filtered) {
    // DM spam filter: collapse the message behind a reveal
    const body = el('div', { class: 'msg-body filtered-msg' });
    const reveal = el('span', { text: 'This message was filtered as possible spam. ', style: 'color:var(--text-muted);font-style:italic' });
    const show = el('b', { text: 'Show anyway', style: 'color:var(--text-link);cursor:pointer;font-style:normal' });
    show.onclick = () => { body.innerHTML = DC.md(m.content, { guildId }); };
    body.append(reveal, show);
    row.append(body);
  } else if (m.content) {
    const body = el('div', { class: 'msg-body', html: DC.md(m.content, { guildId }) });
    if (m.deleted) body.append(el('span', { class: 'del-tag', text: 'deleted' }));
    if (m.editedTs) body.append(el('span', { class: 'edited', text: ' (edited)', title: DC.fmtFull(m.editedTs) }));
    body.querySelectorAll('[data-mention-user]').forEach(n => n.onclick = ev => { const u = DC.db.users[n.dataset.mentionUser]; if (u) DC.userPopout(u, n, { guildId }); });
    body.querySelectorAll('[data-mention-channel]').forEach(n => n.onclick = () => { const c = DC.db.channels[n.dataset.mentionChannel]; if (c) DC.nav({ view: 'channel', guildId: c.guildId, channelId: c.id }); });
    row.append(body);
  }

  // attachments — always reserve a box via aspect-ratio (falling back to a
  // 16:9 guess when we don't have real dimensions) so nothing ever resizes
  // after it's inserted. This is stronger than compensating scroll after
  // the fact: a resize that happens while the media is already inside the
  // viewport pushes surrounding content around no matter what we do to
  // scrollTop, and that visible reflow *is* the jump. Reserving the final
  // box up front means there's simply nothing left to resize.
  const attachmentList = m.attachments || [];
  for (let atIdx = 0; atIdx < attachmentList.length; atIdx++) {
    const at = attachmentList[atIdx];
    const key = spoilerKey(m, atIdx);
    // once the user has actually clicked to reveal this exact attachment,
    // treat it as permanently un-spoilered for the rest of the tab session
    // — a re-render/patch (reactions, edits, remote updates) or navigating
    // away and back must never re-hide it; only an actual page reload does.
    const stillSpoiler = at.spoiler && !revealedSpoilers.has(key);
    const nKey = nsfwKey(m, atIdx);
    const nsfwMode = DC.nsfwMode(); // 'blur' (default) | 'show' | 'block' — see Settings → Content Filters
    const blockNsfw = nsfwMode === 'block';
    const stillNsfw = at.nsfw && nsfwMode !== 'show' && !revealedNsfw.has(nKey);
    const wrap = el('div', { class: 'msg-attachment' });
    // voice messages are recorded as webm/opus (ogg/opus on Firefox — see
    // sendVoiceMessage), so their hosted URL routinely ends in .webm/.ogg
    // itself. That URL extension also happens to match the video-attachment
    // regex a few lines down, which used to run FIRST — any host that keeps
    // the original filename (many do) meant a real voice message silently
    // rendered as a broken, empty <video> element instead of the actual
    // voice-message player, with the audio effectively unplayable. `at.voice`
    // is authoritative and unambiguous when set, so check it before any
    // URL-extension sniffing gets a chance to misclassify it.
    if (at.voice) { wrap.append(renderVoiceMessage(at)); row.append(wrap); continue; }
    const ratio = (at.w && at.h) ? `${at.w}/${at.h}` : '16/9';
    const knownDims = !!(at.w && at.h);
    const dimStyle = `width:${knownDims ? Math.min(at.sticker ? 160 : 400, at.w) : (at.sticker ? 160 : 320)}px;max-width:100%;aspect-ratio:${ratio};height:auto;max-height:none`;
    if (at.type?.startsWith('image/') || at.url?.startsWith('data:image')) {
      wrap.style.width = knownDims ? Math.min(at.sticker ? 160 : 400, at.w) + 'px' : (at.sticker ? '160px' : '320px');
      wrap.style.maxWidth = '100%';
      wrap.style.aspectRatio = ratio;
      const img = el('img', { src: at.url, alt: at.name || 'image', loading: 'lazy', style: 'width:100%;height:100%;max-width:100%;max-height:none;object-fit:contain', class: at.sticker ? 'sticker-img' : '' });
      img.onclick = () => {
        if (wrap.classList.contains('nsfw-hidden')) {
          if (blockNsfw) { DC.toast?.('NSFW content is blocked — enable it in Settings → Content Filters.', 'error'); return; }
          wrap.classList.remove('spoiler-hidden', 'nsfw-hidden'); wrap.querySelector('.nsfw-pill')?.remove(); revealedNsfw.add(nKey); return;
        }
        if (wrap.classList.contains('spoiler-hidden')) { wrap.classList.remove('spoiler-hidden'); wrap.querySelector('.spoiler-pill')?.remove(); revealedSpoilers.add(key); return; }
        openImageZoom(at.url, at.name);
      };
      img.oncontextmenu = e => mediaCtxMenu(e, at.url, at.name || 'image');
      wrap.append(img);
      if (stillSpoiler) markAsSpoilerOverlay(wrap, 'image', null, key);
      else if (stillNsfw) markAsNsfwOverlay(wrap, 'image', null, nKey, blockNsfw);
    } else if (at.type?.startsWith('video/') || /\.(mp4|webm|mov|mkv|ogv)(\?|$)/i.test(at.url || '')) {
      const vidStyle = `width:${knownDims ? Math.min(480, at.w) : 480}px;max-width:100%;aspect-ratio:${ratio};height:auto;max-height:400px;object-fit:contain`;
      const vid = el('video', { src: at.url, controls: '', preload: 'metadata', playsinline: '', class: 'msg-video', style: vidStyle });
      vid.oncontextmenu = e => mediaCtxMenu(e, at.url, at.name || 'video');
      // if the host can't stream the video inline, fall back to a download card
      vid.onerror = () => {
        vid.replaceWith(el('div', { class: 'file-card' }, el('span', { html: DC.I.file, style: 'color:var(--text-muted)' }),
          el('div', {}, el('div', { class: 'fname', text: at.name || 'video' }), el('small', { text: DC.fmtBytes(at.size || 0) + ' · click to open' })),
          el('a', { href: at.url, target: '_blank', rel: 'noopener noreferrer', class: 'dl-btn', html: DC.I.extLink, title: 'Open in new tab', style: 'margin-left:auto' }),
          dlBtn(at.url, at.name || 'video')));
      };
      wrap.append(vid);
      if (stillSpoiler) markAsSpoilerOverlay(wrap, 'video', vid, key);
      else if (stillNsfw) markAsNsfwOverlay(wrap, 'video', vid, nKey, blockNsfw);
    } else if (at.type?.startsWith('audio/') || /\.(mp3|wav|ogg|oga|m4a|flac|opus)(\?|$)/i.test(at.url || at.name || '')) {
      wrap.append(el('div', { class: 'audio-card' },
        el('div', { class: 'ac-head' }, el('span', { html: DC.I.file, style: 'color:var(--text-muted)' }),
          el('div', {}, el('div', { class: 'fname', text: at.name }), el('small', { text: DC.fmtBytes(at.size || 0) })),
          dlBtn(at.url, at.name || 'audio')),
        audioEl(at.url, at, { style: 'width:100%' })));
    } else {
      wrap.append(el('div', { class: 'file-card' }, el('span', { html: DC.I.file, style: 'color:var(--text-muted)' }),
        el('div', {}, el('div', { class: 'fname', text: at.name }), el('small', { text: DC.fmtBytes(at.size || 0) })),
        el('a', { href: at.url, target: '_blank', rel: 'noopener noreferrer', class: 'dl-btn', html: DC.I.extLink, title: 'Open in new tab', style: 'margin-left:8px' }),
        dlBtn(at.url, at.name || 'file')));
    }
    row.append(wrap);
  }

  // link embeds: image / YouTube / Spotify / generic site card — first
  // recognized link in the message, same one-embed-per-message rule Discord
  // itself uses unless there are several distinct links.
  if (DC.getSettings().linkPreviews !== false && m.content) {
    const embed = renderLinkEmbed(m.content);
    if (embed) row.append(embed);
  }

  // native poll
  if (m.poll) row.append(renderPoll(ch, m));

  // reactions
  const rWrap = buildReactionsEl(ch, m);
  if (rWrap) row.append(rWrap);

  // thread reply pill — messages inside a thread can't themselves branch
  // another thread (no nesting), so only check on non-thread channels
  if (ch.type !== 'thread') {
    const threadPill = buildThreadPill(m);
    if (threadPill) row.append(threadPill);
  }

  // hover actions
  const canManage = ch.guildId ? DC.hasPerm(ch.guildId, me.id, 'MANAGE_MESSAGES') : false;
  const actions = el('div', { class: 'msg-actions' });
  const mkA = (html, tip, fn) => { const b = el('button', { html, 'aria-label': tip, onclick: fn }); DC.tooltip(b, tip, 'top'); actions.append(b); };
  mkA(DC.I.emoji, 'Add Reaction', e => openEmojiPicker(e.currentTarget, emoji => { DC.toggleReaction(ch.id, m.id, emoji); DC.patchReactions(ch.id, m.id); }));
  mkA(DC.I.reply, 'Reply', () => { replyTo = m; refreshComposerOnly(); setTimeout(() => document.getElementById('composer-input')?.focus(), 0); });
  if (m.authorId === me.id) mkA(DC.I.edit, 'Edit', () => { editingId = m.id; DC.patchMessageDOM(ch.id, m.id); });
  if (m.authorId === me.id || canManage) mkA(DC.I.trash, 'Delete', ev => {
    if (ev.shiftKey) { DC.deleteMessage(ch.id, m.id); DC.removeMessageDOM(ch.id, m.id); return; }
    DC.confirm({ title: 'Delete Message', text: 'Are you sure you want to delete this message?', confirmLabel: 'Delete' })
      .then(ok => { if (ok) { DC.deleteMessage(ch.id, m.id); DC.removeMessageDOM(ch.id, m.id); } });
  });
  row.append(actions);

  row.oncontextmenu = e => {
    if (e.target.closest('.spoiler,a,input,textarea')) return;
    e.preventDefault();
    const pinned = (ch.pins || []).includes(m.id);
    const items = [
      { label: 'Add Reaction', action: () => openEmojiPicker(row, emoji => { DC.toggleReaction(ch.id, m.id, emoji); DC.patchReactions(ch.id, m.id); }) },
      { label: 'Reply', action: () => { replyTo = m; refreshComposerOnly(); } },
      { label: 'Copy Text', action: () => { navigator.clipboard?.writeText(m.content || ''); DC.toast('Copied'); } },
      { label: 'Copy Message Link', action: () => { navigator.clipboard?.writeText(DC.messageLink(ch.id, m.id)); DC.toast('Link copied'); } },
      { label: 'Forward Message', action: () => openForwardPicker(m) },
      { label: 'Remind Me About This', action: () => openReminderMenu(e, m) },
    ];
    // threads only branch off real guild channel messages — not DMs, and not
    // off a message that's already inside another thread (no nested threads,
    // matches Discord)
    if (ch.guildId && ch.type !== 'thread') {
      const existing = DC.threadsForMessage(m.id);
      items.push(existing.length
        ? { label: `Open Thread (${existing.length})`, action: () => DC.nav({ view: 'thread', threadId: existing[0].id }) }
        : { label: 'Create Thread', action: () => openCreateThreadPrompt(ch, m) });
    }
    if (m.authorId === me.id) items.push({ label: 'Edit Message', action: () => { editingId = m.id; DC.patchMessageDOM(ch.id, m.id); } });
    if (canManage || !ch.guildId || m.authorId === me.id) items.push({ label: pinned ? 'Unpin Message' : 'Pin Message', action: () => { DC.togglePin(ch.id, m.id); DC.toast(pinned ? 'Unpinned' : 'Pinned!', 'success'); } });
    items.push({ label: 'Mark Unread', action: () => { const rs = DC.db.readStates[me.id] = DC.db.readStates[me.id] || {}; rs[ch.id] = m.ts - 1; DC.save(); DC.renderAll(); } });
    if (m.authorId === me.id || canManage) items.push('---', { label: 'Delete Message', danger: true, action: () => { DC.deleteMessage(ch.id, m.id); DC.removeMessageDOM(ch.id, m.id); } });
    if (DC.getSettings().developerMode) items.push('---', { label: 'Copy Message ID', action: () => { navigator.clipboard?.writeText(m.id); DC.toast('Copied message ID'); } });
    DC.ctxMenu(e.clientX, e.clientY, items);
  };

  if (DC.api) { try { DC.api._runRender(row, m); } catch {} }
  nodes.push(row);
  return nodes;
}

/* builds the little pill row of emoji reactions under a message, or null if
   there are none. Pulled out of renderMessage so DC.patchReactions can
   rebuild ONLY this element on a reaction toggle, instead of the whole
   message row — which is what used to restart any video/embed/image sitting
   in the same message every time anyone (de)reacted to it. */
function buildReactionsEl(ch, m) {
  const me = DC.me();
  const rKeys = Object.keys(m.reactions || {});
  if (!rKeys.length) return null;
  const rWrap = el('div', { class: 'reactions' });
  for (const emoji of rKeys) {
    const users = m.reactions[emoji];
    const mine = users.includes(me.id);
    const btn = el('button', { class: 'reaction' + (mine ? ' mine' : '') },
      el('span', { html: DC.emojiHtml(emoji) }), el('span', { class: 'cnt', text: users.length }));
    DC.tooltip(btn, () => users.map(id => DC.db.users[id]?.displayName || '??').join(', ') + ' reacted', 'top');
    btn.onclick = () => { DC.toggleReaction(ch.id, m.id, emoji); DC.patchReactions(ch.id, m.id); };
    rWrap.append(btn);
  }
  const addBtn = el('button', { class: 'reaction add-r', html: DC.I.emoji });
  addBtn.onclick = e => openEmojiPicker(e.currentTarget, emoji => { DC.toggleReaction(ch.id, m.id, emoji); DC.patchReactions(ch.id, m.id); });
  rWrap.append(addBtn);
  return rWrap;
}

/* surgical patch: swap ONLY the .reactions element of a message row (or
   insert/remove it) — never touches attachments, embeds, video, or poll UI
   sitting in the same row, so they never reload/restart just because
   someone added or removed a reaction. */
DC.patchReactions = (channelId, msgId) => {
  const row = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (!row) return false;
  const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId];
  const m = (DC.db.messages[channelId] || []).find(x => x.id === msgId);
  if (!ch || !m) return false;
  // adding/removing the very first reaction pill changes this row's height,
  // which (like any DOM change above/at the current scroll position) can
  // shift everything the user is currently looking at even though scrollTop
  // itself never changes — measure the row's on-screen position before and
  // after, and correct scrollTop by the difference so the viewport never
  // visibly moves, no matter where in the channel the reacted message is.
  const scroller = document.getElementById('msg-scroller');
  const rowTopBefore = scroller ? row.getBoundingClientRect().top : null;
  const oldR = row.querySelector('.reactions');
  const newR = buildReactionsEl(ch, m);
  if (oldR && newR) oldR.replaceWith(newR);
  else if (oldR && !newR) oldR.remove();
  else if (!oldR && newR) {
    const actions = row.querySelector('.msg-actions');
    if (actions) row.insertBefore(newR, actions); else row.append(newR);
  }
  row.dataset.sig = msgSig(m); row.dataset.rsig = reactSig(m);
  if (scroller && rowTopBefore != null) scroller.scrollTop += (row.getBoundingClientRect().top - rowTopBefore);
  return true;
};
/* same idea as patchReactions, for poll votes — swaps only the .poll-card
   element so the rest of the row (any embed/attachment sitting alongside a
   poll) is left completely alone. */
DC.patchPoll = (channelId, msgId) => {
  const row = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (!row) return false;
  const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId];
  const m = (DC.db.messages[channelId] || []).find(x => x.id === msgId);
  if (!ch || !m || !m.poll) return false;
  // same viewport-stability correction as patchReactions — a vote can
  // change the poll card's height (results bars appearing, etc.)
  const scroller = document.getElementById('msg-scroller');
  const rowTopBefore = scroller ? row.getBoundingClientRect().top : null;
  const oldP = row.querySelector('.poll-card');
  const newP = renderPoll(ch, m);
  if (oldP) oldP.replaceWith(newP); else row.append(newP);
  row.dataset.sig = msgSig(m); row.dataset.psig = pollSig(m);
  if (scroller && rowTopBefore != null) scroller.scrollTop += (row.getBoundingClientRect().top - rowTopBefore);
  return true;
};

/* in-place patch: re-render a single message row without touching scroll or
   rebuilding the whole pane. Used for edits/deletes — any change that
   affects a message's actual content, not just reactions or poll votes
   (those have their own narrower patchers above, so they never restart
   video/embeds/images sitting in the same row). Returns true if patched. */
DC.patchMessageDOM = (channelId, msgId) => {
  const oldRow = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (!oldRow) return false;
  const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId];
  if (!ch) return false;
  const msgs = DC.db.messages[channelId] || [];
  const idx = msgs.findIndex(x => x.id === msgId);
  if (idx < 0) return false;
  const m = msgs[idx];
  const prev = idx > 0 ? msgs[idx - 1] : null;
  const grouped = prev && prev.authorId === m.authorId && !prev.system && !m.system && !m.replyTo && (m.ts - prev.ts) < 7 * 60000;
  // preserve any playing audio/video sitting in THIS row (e.g. a song
  // attached to a message that's also getting edited) across the rebuild —
  // same idea as the mediaState save/restore in DC.renderMain, just scoped
  // to this one row instead of the whole scroller.
  const oldMedia = new Map();
  oldRow.querySelectorAll('video, audio').forEach(v => {
    const src = v.currentSrc || v.src;
    if (!src) return;
    oldMedia.set(src, { time: v.currentTime, paused: v.paused, volume: v.volume, muted: v.muted, rate: v.playbackRate });
  });
  // also keep the scroller from visibly shifting: if this row sits above
  // the current viewport, growing/shrinking it (edit, added "(edited)" tag,
  // etc.) shouldn't move whatever's currently on screen.
  const scroller = document.getElementById('msg-scroller');
  const rowTopBefore = oldRow.getBoundingClientRect().top;
  const newNodes = renderMessage(m, ch, grouped);
  // handle reply-bar: check if the old message had one immediately before it
  const oldReply = oldRow.previousElementSibling?.classList?.contains('reply-bar') ? oldRow.previousElementSibling : null;
  const frag = document.createDocumentFragment();
  newNodes.forEach(n => frag.appendChild(n));
  oldRow.parentNode.insertBefore(frag, oldRow);
  if (oldReply) oldReply.remove();
  oldRow.remove();
  if (oldMedia.size) {
    newNodes.forEach(n => n.querySelectorAll?.('video, audio').forEach(v => {
      const src = v.currentSrc || v.src;
      const state = oldMedia.get(src);
      if (!state) return;
      v.currentTime = state.time; v.volume = state.volume; v.muted = state.muted; v.playbackRate = state.rate;
      if (!state.paused) v.play().catch(() => {});
    }));
  }
  if (scroller) {
    const newRow = newNodes.find(n => n.dataset?.msgId === msgId) || newNodes[newNodes.length - 1];
    const rowTopAfter = newRow?.getBoundingClientRect().top;
    if (rowTopAfter != null) scroller.scrollTop += (rowTopAfter - rowTopBefore);
  }
  return true;
};

/* in-place removal: drop a single message row (+ its reply-bar, if any) from
   the DOM without touching scroll position or rebuilding anything else.
   Used for deletes — the data is already gone from DC.db by the time this
   runs, so we can't re-render the row, only remove it. */
DC.removeMessageDOM = (channelId, msgId) => {
  const row = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (!row) return false;
  const reply = row.previousElementSibling?.classList?.contains('reply-bar') ? row.previousElementSibling : null;
  row.remove();
  if (reply) reply.remove();
  return true;
};

/* full-screen image lightbox — fits the whole image on screen, click to zoom 1:1 */
function openImageZoom(url, name) {
  const layer = el('div', { class: 'lightbox-layer' });
  const img = el('img', { src: url, alt: name || 'image', class: 'lightbox-img' });
  const dlLink = el('button', { class: 'lightbox-dl-btn', text: 'Download' });
  dlLink.onclick = e => { e.stopPropagation(); DC.downloadFile(url, name || 'image'); };
  const bar = el('div', { class: 'lightbox-bar' },
    el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text: 'Open Original' }),
    dlLink,
    el('button', { class: 'lightbox-close', html: DC.I.x, 'aria-label': 'Close' }));
  layer.append(img, bar);
  img.onclick = e => { e.stopPropagation(); img.classList.toggle('actual'); };
  const close = () => { layer.remove(); document.removeEventListener('keydown', esc); };
  const esc = e => { if (e.key === 'Escape') close(); };
  layer.addEventListener('click', close);
  bar.querySelector('.lightbox-close').onclick = close;
  bar.addEventListener('click', e => e.stopPropagation());
  document.addEventListener('keydown', esc);
  document.body.append(layer);
}

function jumpTo(msgId) {
  const n = document.querySelector(`[data-msg-id="${msgId}"]`);
  if (n) { n.scrollIntoView({ block: 'center' }); n.classList.add('pinged'); setTimeout(() => n.classList.remove('pinged'), 1600); }
}
DC.jumpTo = jumpTo;

/* Cross-channel/DM message links — "Copy Message Link" builds a real
   https:// URL (so it linkifies normally when pasted into a message, same
   as any other link) encoding channelId:msgId in the hash. Opening it
   (fresh load or same-tab click) switches to the right channel/DM, waits
   for that channel's messages to actually be in the DOM (they render
   async relative to store hydration), then scrolls to and highlights the
   target message — same pill-flash treatment as jumping to a pin. */
DC.messageLink = (channelId, msgId) => `${location.origin}${location.pathname}#msg=${channelId}:${msgId}`;
DC.jumpToMessage = (channelId, msgId) => {
  const gCh = DC.db.channels[channelId];
  const dCh = DC.db.dmChannels[channelId];
  if (!gCh && !dCh) { DC.toast?.('That message\'s channel no longer exists.', 'error'); return; }
  DC.nav(gCh ? { view: 'channel', guildId: gCh.guildId, channelId } : { view: 'dm', dmId: channelId });
  let tries = 0;
  const tryJump = () => {
    if (document.querySelector(`[data-msg-id="${msgId}"]`)) { jumpTo(msgId); return; }
    if (++tries < 40) setTimeout(tryJump, 50); // ~2s ceiling, then give up quietly
  };
  setTimeout(tryJump, 50);
};
/* consume a #msg=channelId:msgId deep link left in the URL (from a pasted
   message link) once at boot — cleared from the address bar right after so
   it doesn't re-fire on an unrelated later reload. */
DC.consumeMessageLinkHash = () => {
  const m = /^#msg=([^:]+):(.+)$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  DC.jumpToMessage(m[1], m[2]);
};

/* ---------- threads ---------- */
async function openCreateThreadPrompt(ch, m) {
  const suggested = (m.content || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Thread';
  const name = await DC.prompt({ title: 'Create Thread', label: 'Thread Name', value: suggested, confirmLabel: 'Create Thread' });
  if (name === null) return;
  const id = DC.createThread(ch.id, m.id, name.trim() || suggested);
  if (!id) return;
  DC.patchMessageDOM(ch.id, m.id); // refresh so the new "X replies" pill shows immediately
  DC.nav({ view: 'thread', threadId: id });
  DC.toast('Thread created', 'success');
}
/* small clickable pill under a message that has one or more threads —
   mirrors the reply-bar/forward-bar visual language already used for
   replies/forwards, since this is the same "context strip under a message"
   pattern. Only the newest thread is offered directly; multiple threads off
   one message is rare enough that a picker would be over-engineering. */
function buildThreadPill(m) {
  const threads = DC.threadsForMessage(m.id);
  if (!threads.length) return null;
  const t = threads[0];
  const count = (DC.db.messages[t.id] || []).length;
  const pill = el('div', { class: 'thread-pill' },
    el('span', { html: DC.I.chat }),
    el('span', { class: 'r-author', text: t.name }),
    el('span', { class: 'r-content', text: `${count} repl${count === 1 ? 'y' : 'ies'}` }));
  pill.onclick = () => DC.nav({ view: 'thread', threadId: t.id });
  return pill;
}

/* ---------- forward message ---------- */
/* Snapshots content + attachments into a brand-new message in the target
   channel/DM (rather than moving/linking the original) — same semantics as
   Discord's own Forward: it survives the source message being edited or
   deleted, and works across servers you're in. Reuses the quick switcher's
   .qs-modal/.ac-row styling instead of inventing a new picker UI. */
function openForwardPicker(m) {
  const me = DC.me();
  const layer = el('div', { class: 'modal-layer' });
  const box = el('div', { class: 'qs-modal' });
  const input = el('input', { placeholder: 'Forward to which channel or DM?' });
  const results = el('div', { class: 'qs-results' });
  box.append(el('div', { class: 'qs-hint', style: 'padding:12px 16px 0', html: '<b>Forward Message</b>' }), input, results);
  layer.append(box);
  document.body.append(layer);
  input.focus();
  const close = () => { layer.remove(); document.removeEventListener('keydown', escH); };
  const escH = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', escH);
  layer.addEventListener('mousedown', e => { if (e.target === layer) close(); });

  const doForward = destChannelId => {
    close();
    DC.addMessage(destChannelId, m.content || '', {
      attachments: (m.attachments || []).map(a => ({ ...a })),
      forward: { channelId: m.channelId, msgId: m.id, authorId: m.authorId },
    });
    if (destChannelId === (DC.state.view === 'channel' ? DC.state.channelId : DC.state.dmId)) DC.renderMain();
    DC.toast('Message forwarded', 'success');
  };

  function collect(q) {
    q = q.trim().toLowerCase();
    const out = [];
    for (const c of Object.values(DC.db.channels)) {
      if (c.type !== 'text' && c.type !== 'announcement') continue;
      const g = DC.db.guilds[c.guildId];
      if (!g || !g.members[me.id] || !DC.canViewChannel(c.id, me.id)) continue;
      if (!q || c.name.toLowerCase().includes(q)) out.push({ icon: DC.I.hash, label: c.name, sub: g.name, go: () => doForward(c.id) });
    }
    for (const dm of Object.values(DC.db.dmChannels)) {
      if (!dm.recipients?.includes(me.id)) continue;
      const other = dm.type === 'group' ? null : DC.db.users[dm.recipients.find(id => id !== me.id)];
      const label = dm.type === 'group' ? DC.dmTitle(dm) : (other?.displayName || 'Unknown');
      if (!q || label.toLowerCase().includes(q)) out.push({ user: dm.type === 'group' ? null : other, label, sub: 'Direct Message', go: () => doForward(dm.id) });
    }
    return out.slice(0, 20);
  }
  const render = () => {
    results.innerHTML = '';
    for (const it of collect(input.value)) {
      const row = el('div', { class: 'ac-row' }, it.user ? DC.avatarEl(it.user, 24) : el('span', { html: it.icon, style: 'color:var(--text-muted)' }),
        el('span', { text: it.label }), el('span', { class: 'ac-sub', text: it.sub }));
      row.onclick = it.go;
      results.append(row);
    }
    if (!results.children.length) results.append(el('div', { class: 'field-note', style: 'padding:8px 12px', text: 'No matches.' }));
  };
  input.addEventListener('input', render);
  render();
}

/* ---------- remind me about a message ---------- */
function openReminderMenu(e, m) {
  const durations = [['30 Minutes', 30 * 60e3], ['1 Hour', 3600e3], ['3 Hours', 3 * 3600e3], ['8 Hours', 8 * 3600e3], ['24 Hours', 86400e3], ['1 Week', 7 * 86400e3]];
  DC.ctxMenu(e.clientX, e.clientY, durations.map(([label, ms]) => ({ label, action: () => {
    const snippet = (m.content || '[attachment]').slice(0, 200);
    DC.addReminder(snippet, Date.now() + ms);
    DC.toast(`Reminder set for ${label} from now`, 'success');
  }})));
}

/* ---------- mute channel/server ---------- */
DC.openMuteMenu = openMuteMenu;
function openMuteMenu(e, channelId, name) {
  e.preventDefault?.(); e.stopPropagation?.();
  const muted = DC.isChannelMuted(channelId);
  if (muted) {
    DC.ctxMenu(e.clientX, e.clientY, [{ label: `Unmute #${name}`, action: () => { DC.setChannelMuted(channelId, false); DC.renderAll(); DC.toast('Unmuted', 'success'); } }]);
    return;
  }
  const durations = [['15 Minutes', 15 * 60e3], ['1 Hour', 3600e3], ['24 Hours', 86400e3], ['Until I turn it back on', true]];
  DC.ctxMenu(e.clientX, e.clientY, durations.map(([label, ms]) => ({ label, action: () => {
    DC.setChannelMuted(channelId, ms === true ? true : Date.now() + ms);
    DC.renderAll();
    DC.toast(`Muted #${name}`, 'success');
  }})));
}

/* ---------- mentions inbox ---------- */
/* Pulls every message across every channel/DM the user can currently see
   that pings them (or @everyone/@here in a guild channel they're in),
   newest first — same idea as Discord's inbox, minus the read/unread
   split (this clone doesn't track per-mention read state, just per-channel
   last-read, so "unread" here means "not yet marked read via that
   channel's own Mark Read/visit"). */
function openMentionsInbox(anchor) {
  const me = DC.me();
  const rs = DC.db.readStates[me.id] || {};
  const results = [];
  for (const [channelId, msgs] of Object.entries(DC.db.messages)) {
    const ch = DC.db.channels[channelId] || DC.db.dmChannels[channelId];
    if (!ch) continue;
    if (ch.guildId && !DC.db.guilds[ch.guildId]?.members[me.id]) continue;
    if (!ch.guildId && ch.type !== 'dm' && ch.type !== 'group') continue;
    if (!ch.guildId && !ch.recipients?.includes(me.id)) continue;
    const last = rs[channelId] || 0;
    for (const m of msgs) {
      if (m.authorId === me.id || !DC.isMentioned(m)) continue;
      results.push({ m, ch, unread: m.ts > last });
    }
  }
  results.sort((a, b) => b.m.ts - a.m.ts);
  const top = results.slice(0, 30);

  const pop = el('div', { class: 'popover' }, el('div', { class: 'pop-head' }, el('span', { text: 'Inbox — @Mentions' }),
    top.some(r => r.unread) ? el('button', { class: 'btn secondary', style: 'padding:2px 8px;font-size:12px', text: 'Mark All Read', onclick: () => { for (const r of top) DC.markRead(r.ch.id); DC.save(); DC.closeLayers(); DC.renderAll(); } }) : null));
  const body = el('div', { class: 'pop-body' });
  if (!top.length) body.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.inbox }), el('p', { text: "You're all caught up. Nice!" })));
  for (const { m, ch, unread } of top) {
    const author = DC.db.users[m.authorId];
    const where = ch.guildId ? `#${ch.name}` : (ch.type === 'group' ? DC.dmTitle(ch) : 'Direct Message');
    const card = el('div', { class: 'pin-card' + (unread ? ' unread' : '') },
      el('div', { class: 'pc-head' }, DC.avatarEl(author, 24), el('strong', { text: author?.displayName || '?' }), el('small', { text: where + ' · ' + DC.fmtFull(m.ts) })),
      el('div', { class: 'pc-body', html: DC.md((m.content || '[attachment]').slice(0, 160), { guildId: ch.guildId }) }),
      el('button', { class: 'jump', text: 'Jump', onclick: () => { DC.closeLayers(); DC.jumpToMessage(ch.id, m.id); } }));
    body.append(card);
  }
  pop.append(body);
  DC.openLayer(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = r.bottom + 8 + 'px';
  pop.style.left = Math.max(8, Math.min(r.right - 420, innerWidth - 430)) + 'px';
}

/* ---------- pins popover ---------- */
function openPins(ch, anchor) {
  const pins = (ch.pins || []).map(id => (DC.db.messages[ch.id] || []).find(m => m.id === id)).filter(Boolean);
  const pop = el('div', { class: 'popover' }, el('div', { class: 'pop-head', text: 'Pinned Messages' }));
  const body = el('div', { class: 'pop-body' });
  if (!pins.length) body.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.pin }), el('p', { text: 'This channel doesn\'t have any pinned messages... yet.' })));
  for (const m of pins) {
    const u = DC.db.users[m.authorId];
    const card = el('div', { class: 'pin-card' },
      el('div', { class: 'pc-head' }, DC.avatarEl(u, 24), el('strong', { text: u?.displayName || '?' }), el('small', { text: DC.fmtFull(m.ts) })),
      el('div', { class: 'pc-body', html: DC.md(m.content, { guildId: ch.guildId }) }),
      el('button', { class: 'jump', text: 'Jump', onclick: () => { DC.closeLayers(); jumpTo(m.id); } }));
    body.append(card);
  }
  pop.append(body);
  DC.openLayer(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = r.bottom + 8 + 'px';
  pop.style.left = Math.max(8, Math.min(r.right - 420, innerWidth - 430)) + 'px';
}

/* ---------- threads popover ---------- */
function openThreadsPanel(ch, anchor) {
  const threads = DC.threadsForChannel(ch.id);
  const pop = el('div', { class: 'popover' }, el('div', { class: 'pop-head', text: 'Threads' }));
  const body = el('div', { class: 'pop-body' });
  if (!threads.length) body.append(el('div', { class: 'empty-state' }, el('div', { class: 'svg-art', html: DC.I.chat }), el('p', { text: 'No threads yet — right-click a message and pick Create Thread to start one.' })));
  for (const t of threads) {
    const u = DC.db.users[t.createdBy];
    const count = (DC.db.messages[t.id] || []).length;
    const card = el('div', { class: 'pin-card' },
      el('div', { class: 'pc-head' }, DC.avatarEl(u, 24), el('strong', { text: t.name }), t.archived ? el('small', { text: 'Archived', style: 'color:var(--text-muted)' }) : null),
      el('div', { class: 'pc-body', text: `Started by ${u?.displayName || '?'} · ${count} repl${count === 1 ? 'y' : 'ies'}` }),
      el('button', { class: 'jump', text: 'Open', onclick: () => { DC.closeLayers(); DC.nav({ view: 'thread', threadId: t.id }); } }));
    body.append(card);
  }
  pop.append(body);
  DC.openLayer(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = r.bottom + 8 + 'px';
  pop.style.left = Math.max(8, Math.min(r.right - 420, innerWidth - 430)) + 'px';
}

/* ================= composer ================= */
function renderComposer(ch) {
  const me = DC.me();
  const isDM = ch.type === 'dm' || ch.type === 'group';
  const guildId = ch.guildId || null;
  const wrap = el('div', { class: 'composer-wrap' });

  // permission / blocked checks
  if (ch.type === 'dm') {
    const other = DC.db.users[ch.recipients.find(id => id !== me.id)];
    if (other && (DC.rel(me.id, other.id) === 'blocked')) {
      wrap.append(el('div', { class: 'composer', style: 'padding:12px 16px;color:var(--text-muted)' }, 'You cannot send messages to a user you have blocked.'));
      return wrap;
    }
  }
  const canSend = isDM || (DC.hasPerm(guildId, me.id, 'SEND_MESSAGES') && DC.channelAccess(ch.id, me.id, 'send'));
  if (!canSend) {
    wrap.append(el('div', { class: 'composer', style: 'padding:12px 16px;color:var(--text-muted)' }, 'You do not have permission to send messages in this channel.'));
    return wrap;
  }
  if (ch.type === 'announcement' && !DC.hasPerm(guildId, me.id, 'MANAGE_GUILD')) {
    wrap.append(el('div', { class: 'composer', style: 'padding:12px 16px;color:var(--text-muted)' }, 'Only moderators can post in announcement channels.'));
    return wrap;
  }
  if (guildId) {
    const until = DC.db.guilds[guildId]?.members[me.id]?.timeoutUntil;
    if (until && until > Date.now()) {
      wrap.append(el('div', { class: 'composer', style: 'padding:12px 16px;color:var(--text-muted)' },
        `You're timed out in this server until ${DC.fmtFull(until)}.`));
      return wrap;
    }
  }
  if (DC.voice.isRecordingVoice()) return renderRecordingBar(wrap, ch);

  // reply bar
  if (replyTo) {
    const bar = el('div', { class: 'replying-bar' },
      el('span', { html: `Replying to <b>${esc(DC.displayNameIn(guildId, replyTo.authorId))}</b>` }),
      el('button', { text: '✕', onclick: () => { replyTo = null; refreshComposerOnly(); } }));
    wrap.append(bar);
  }
  // upload previews
  if (pendingFiles.length) {
    const up = el('div', { class: 'upload-preview' });
    pendingFiles.forEach((f, i) => up.append(buildUploadPreviewItem(f, i)));
    wrap.append(up);
  }

  const composer = el('div', { class: 'composer' });
  // attach
  const fileInput = el('input', { type: 'file', class: 'hidden', multiple: '' });
  const queueFiles = files => {
    const maxMB = DC.uploadCapMB ? DC.uploadCapMB() : 8;
    for (const f of files) {
      if (f.size > maxMB * 1048576) { DC.toast(`File too large (${maxMB} MB max)`, 'error'); continue; }
      // placeholder entry with an upload progress bar; resolves to a real URL.
      // upId is unique per entry (not the filename) so two files with the same
      // name — e.g. two pasted screenshots both called "pasted-image.png" —
      // get independent progress bars instead of both fighting over the
      // first DOM match for that name.
      const entry = { upId: DC.uid(), name: f.name || 'pasted-image.png', type: f.type, size: f.size, uploading: true, progress: 0 };
      pendingFiles.push(entry);
      DC.patchUploadPreviews();
      DC.uploadFile(f, frac => {
        entry.progress = frac;
        const bar = document.querySelector(`[data-up="${entry.upId}"] .up-progress div`);
        if (bar) bar.style.width = Math.round(frac * 100) + '%';
      }).then(result => {
        const i = pendingFiles.indexOf(entry);
        if (i < 0) return; // user removed it while uploading
        if (!result) { pendingFiles.splice(i, 1); DC.toast(`"${entry.name}" failed to upload — removed`, 'error'); DC.patchUploadPreviews(); return; }
        Object.assign(entry, result, { uploading: false });
        DC.patchUploadPreviews();
      }).catch(() => {
        // shouldn't happen (DC.uploadFile always resolves), but never let a
        // stray rejection leave the chip stuck forever
        const i = pendingFiles.indexOf(entry);
        if (i >= 0) pendingFiles.splice(i, 1);
        DC.toast(`"${entry.name}" failed to upload — removed`, 'error');
        DC.patchUploadPreviews();
      });
    }
  };
  fileInput.addEventListener('change', () => queueFiles(fileInput.files));
  const attach = el('button', { class: 'c-btn', html: DC.I.attach, 'aria-label': 'Upload a file', onclick: () => fileInput.click() });
  DC.tooltip(attach, 'Upload a File', 'top');
  composer.append(attach, fileInput);
  // drag & drop anywhere in the chat column
  const chatColEl = wrap.closest ? null : null;
  wrap.addEventListener('dragover', e => { e.preventDefault(); composer.style.outline = '2px dashed var(--brand)'; });
  wrap.addEventListener('dragleave', () => { composer.style.outline = ''; });
  wrap.addEventListener('drop', e => {
    e.preventDefault(); composer.style.outline = '';
    if (e.dataTransfer?.files?.length) queueFiles(e.dataTransfer.files);
  });

  const placeholder = isDM ? `Message ${ch.type === 'group' ? DC.dmTitle(ch) : '@' + (DC.db.users[ch.recipients.find(id => id !== me.id)]?.displayName || '')}` : `Message #${ch.name}`;
  const ta = el('textarea', { id: 'composer-input', rows: 1, placeholder, maxlength: 4000 });
  composer.append(ta);

  const gifBtn = el('button', { class: 'c-btn' }, el('span', { class: 'gif-label', text: 'GIF' }));
  const emojiBtn = el('button', { class: 'c-btn', html: DC.I.emoji });
  const giftBtn = el('button', { class: 'c-btn', html: DC.I.gift, onclick: () => DC.toast('Gifting requires real money, which this clone politely declines.') });
  DC.tooltip(gifBtn, 'GIF picker', 'top'); DC.tooltip(emojiBtn, 'Emoji', 'top');
  composer.append(giftBtn, gifBtn, emojiBtn);
  emojiBtn.onclick = () => openEmojiPicker(emojiBtn, em => { insertAtCursor(ta, em); ta.focus(); }, { keepOpen: true });
  gifBtn.onclick = () => openGifPicker(gifBtn, g => {
    const at = typeof g === 'string' ? { url: g } : g;
    sendMessage(ch, '', [{ name: 'gif', type: 'image/gif', url: at.url, w: at.w || 320, h: at.h || 200 }]);
  });
  const stickerBtn = el('button', { class: 'c-btn', html: DC.I.sparkle, 'aria-label': 'Stickers' });
  DC.tooltip(stickerBtn, 'Stickers', 'top');
  stickerBtn.onclick = () => openStickerPicker(stickerBtn, s => {
    sendMessage(ch, '', [{ name: s.name, type: 'image/png', url: s.url, w: 160, h: 160, sticker: true }]);
  });
  composer.insertBefore(stickerBtn, emojiBtn);

  // voice message — runs mic capture through the exact same noise-cancelling
  // chain (gate/AGC/limiter) as a live call, see voice.js buildProcNodes()
  const micBtn = el('button', { class: 'c-btn', html: DC.I.mic, 'aria-label': 'Record a voice message' });
  DC.tooltip(micBtn, 'Send Voice Message', 'top');
  micBtn.onclick = async () => {
    micBtn.disabled = true;
    const ok = await DC.voice.startRecordingVoice();
    micBtn.disabled = false;
    if (ok) DC.renderMain();
  };
  composer.append(micBtn);

  // typing indicator — sits ABOVE the input as its own row (no overlap)
  const typingRow = buildTypingRow(ch, guildId);
  if (typingRow) wrap.append(typingRow);

  wrap.append(composer);

  // slowmode note
  if (ch.slowmode) wrap.append(el('div', { class: 'slowmode-note', text: `Slowmode is on: 1 message every ${ch.slowmode}s` }));

  /* autocomplete state */
  let ac = null; // {type:'user'|'channel'|'emoji', items, sel, start}
  const acBox = el('div', { class: 'autocomplete hidden' });
  wrap.append(acBox);

  function updateAC() {
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    let m;
    // only at the very start of the message (matches Discord's own slash
    // command trigger — "hey /shrug" doesn't open the menu, only "/shrug" does)
    if ((m = /^\/(\w*)$/.exec(before))) {
      const q = m[1].toLowerCase();
      const items = collectSlashCommands(ch).filter(c => c.name.startsWith(q)).slice(0, 8)
        .map(c => ({ label: '/' + c.name, sub: c.usage ? `${c.desc} — /${c.usage}` : c.desc, insert: '/' + c.name + ' ' }));
      ac = { start: pos - m[0].length, items, sel: 0, head: 'Commands matching /' + q };
    } else if ((m = before.match(/@([\w]*)$/)) && !isDM) {
      const g = DC.db.guilds[guildId];
      const q = m[1].toLowerCase();
      const items = Object.keys(g.members).map(id => DC.db.users[id]).filter(Boolean)
        .filter(u => u.username.includes(q) || u.displayName.toLowerCase().includes(q)).slice(0, 8)
        .map(u => ({ label: DC.displayNameIn(guildId, u.id), sub: u.username, insert: `<@${u.id}> `, avatar: u }));
      const roleItems = g.roles.filter(r => r.mentionable && r.name.toLowerCase().includes(q))
        .map(r => ({ label: '@' + r.name, sub: 'role', insert: `<@&${r.id}> ` }));
      ac = { start: pos - m[0].length, items: [...items, ...roleItems], sel: 0, head: 'Members' };
    } else if ((m = before.match(/#([\w-]*)$/)) && !isDM) {
      const q = m[1].toLowerCase();
      const items = DC.guildChannels(guildId).filter(c => c.type === 'text' && c.name.includes(q)).slice(0, 8)
        .map(c => ({ label: '#' + c.name, insert: `<#${c.id}> ` }));
      ac = { start: pos - m[0].length, items, sel: 0, head: 'Channels' };
    } else if ((m = before.match(/:([\w]{2,})$/))) {
      const q = m[1].toLowerCase();
      const uni = DC.EMOJI_FLAT.filter(e => e.name.includes(q)).slice(0, 8).map(e => ({ label: `:${e.name}:`, pre: e.ch, insert: e.ch + ' ' }));
      const custom = guildId ? (DC.db.guilds[guildId].emojis || []).filter(e => e.name.includes(q)).map(e => ({ label: `:${e.name}:`, img: e.url, insert: `:${e.name}: ` })) : [];
      ac = { start: pos - m[0].length, items: [...custom, ...uni], sel: 0, head: 'Emoji matching :' + q };
    } else ac = null;
    if (ac && !ac.items.length) ac = null;
    renderAC();
  }
  function renderAC() {
    acBox.innerHTML = '';
    if (!ac) { acBox.classList.add('hidden'); return; }
    acBox.classList.remove('hidden');
    acBox.append(el('div', { class: 'ac-head', text: ac.head }));
    ac.items.forEach((it, i) => {
      const row = el('div', { class: 'ac-row' + (i === ac.sel ? ' selected' : '') },
        it.avatar ? DC.avatarEl(it.avatar, 24) : it.img ? el('img', { src: it.img, style: 'width:24px;height:24px' }) : it.pre ? el('span', { text: it.pre, style: 'font-size:20px' }) : null,
        el('span', { text: it.label }), it.sub ? el('span', { class: 'ac-sub', text: it.sub }) : null);
      row.onclick = () => applyAC(i);
      acBox.append(row);
    });
  }
  function applyAC(i) {
    const it = ac.items[i ?? ac.sel];
    ta.value = ta.value.slice(0, ac.start) + it.insert + ta.value.slice(ta.selectionStart);
    const p = ac.start + it.insert.length;
    ta.setSelectionRange(p, p);
    ac = null; renderAC(); ta.focus(); autosize();
  }

  // clipboard paste uploads (screenshots etc.)
  ta.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); queueFiles(files); }
  });
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, innerHeight / 2) + 'px'; };
  ta.addEventListener('input', () => {
    autosize(); updateAC();
    if (Date.now() - lastTypingSent > 3000 && ta.value) { lastTypingSent = Date.now(); DC.setTyping(ch.id); }
  });
  ta.addEventListener('keydown', e => {
    if (ac) {
      if (e.key === 'ArrowDown') { e.preventDefault(); ac.sel = (ac.sel + 1) % ac.items.length; renderAC(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel - 1 + ac.items.length) % ac.items.length; renderAC(); return; }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); applyAC(); return; }
      if (e.key === 'Escape') { ac = null; renderAC(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (pendingFiles.some(f => f.uploading)) { DC.toast('Hang on — still uploading…'); return; }
      const v = ta.value;
      // bare "/poll" (no arguments) opens the real creation UI instead of
      // sending as text — /poll with a "question | opt | opt" argument still
      // goes through as a quick-create slash command (see sendMessage).
      if (v.trim() === '/poll') { ta.value = ''; autosize(); DC.openPollModal(ch); return; }
      ta.value = ''; autosize();
      sendMessage(ch, v, pendingFiles.splice(0));
    } else if (e.key === 'ArrowUp' && !ta.value) {
      const myMsgs = (DC.db.messages[ch.id] || []).filter(m => m.authorId === me.id && !m.system);
      if (myMsgs.length) { editingId = myMsgs[myMsgs.length - 1].id; DC.patchMessageDOM(ch.id, editingId); }
    } else if (e.key === 'Escape' && replyTo) { replyTo = null; refreshComposerOnly(); }
  });
  setTimeout(() => ta.focus(), 0);
  return wrap;
}

function insertAtCursor(ta, text) {
  const s = ta.selectionStart, e = ta.selectionEnd;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  ta.setSelectionRange(s + text.length, s + text.length);
}

/* a voice-message attachment: play/pause + a clickable waveform (seek) built
   from the amplitude peaks captured live while recording (see
   sendVoiceMessage), instead of a plain native <audio> control. */
function renderVoiceMessage(at) {
  const box = el('div', { class: 'voice-msg' });
  const playBtn = el('button', { class: 'vm-play', html: DC.I.play, 'aria-label': 'Play voice message' });
  const wave = el('div', { class: 'vm-wave' });
  const peaks = (at.waveform && at.waveform.length) ? at.waveform : new Array(40).fill(0.3);
  const bars = peaks.map(v => el('span', { style: `height:${Math.max(3, Math.round(v * 22))}px` }));
  wave.append(...bars);
  const time = el('span', { class: 'vm-time', text: fmtDuration(at.duration || 0) });
  const dl = dlBtn(at.url, at.name || 'voice-message');
  box.append(playBtn, wave, time, dl);
  // Built with an explicit <source type="..."> instead of `new Audio(url)`
  // (which just sets `src` and relies entirely on the host's Content-Type
  // response header). Several of the free upload hosts send back a generic
  // or wrong header for less-common containers, which made some voice
  // messages silently fail to decode/play — a "dead silent" player with no
  // visible error. Declaring the real MIME type up front fixes that, and a
  // single automatic retry with a bare `src` covers hosts that are picky
  // about <source> for range-request seeking.
  const audio = document.createElement('audio');
  audio.preload = 'metadata';
  const type = guessAudioType(at);
  const source = document.createElement('source');
  source.src = at.url;
  if (type) source.type = type;
  audio.appendChild(source);
  let retried = false;
  audio.addEventListener('error', () => {
    if (retried) { console.warn('[voice-msg] failed to play after retry:', at.url); return; }
    retried = true;
    audio.innerHTML = '';
    audio.src = at.url; // last-resort plain src, no declared type
    audio.load();
  }, true);
  // Chrome's MediaRecorder-produced webm blobs notoriously omit duration in
  // the container header (audio.duration comes back null/Infinity/NaN even
  // once playable) — the standard workaround is forcing a seek far past the
  // end, which makes Chrome backfill the real duration. Fall back to our own
  // recorded wall-clock duration (at.duration, in ms) either way, so
  // progress still works correctly even if this quirk shows up differently
  // on some browser/host combination.
  audio.addEventListener('loadedmetadata', () => {
    if (!isFinite(audio.duration)) { audio.currentTime = 1e9; setTimeout(() => { audio.currentTime = 0; }, 0); }
  });
  const totalMs = () => (isFinite(audio.duration) && audio.duration > 0 ? audio.duration * 1000 : at.duration || 0);
  // Swallow play() rejections silently instead of a toast — the overwhelming
  // majority are benign AbortErrors from a quick play/pause double-click
  // (the browser aborting the previous play() request), not a real failure.
  // Genuine unplayable files are still caught by the 'error' listener above.
  playBtn.onclick = () => { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); };
  wave.onclick = e => {
    const r = wave.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const total = totalMs();
    if (total) audio.currentTime = (frac * total) / 1000;
  };
  audio.addEventListener('play', () => { playBtn.innerHTML = DC.I.pause; box.classList.add('playing'); });
  const reset = () => { playBtn.innerHTML = DC.I.play; box.classList.remove('playing'); };
  audio.addEventListener('pause', reset);
  audio.addEventListener('ended', () => { reset(); audio.currentTime = 0; time.textContent = fmtDuration(at.duration || 0); bars.forEach(b => b.classList.remove('played')); });
  audio.addEventListener('timeupdate', () => {
    const total = totalMs();
    if (!total) return;
    time.textContent = fmtDuration(audio.currentTime * 1000);
    const frac = Math.min(1, (audio.currentTime * 1000) / total);
    const litCount = Math.round(frac * bars.length);
    bars.forEach((b, i) => b.classList.toggle('played', i < litCount));
  });
  return box;
}
function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/* Rich link embeds for message content — YouTube and Spotify get real,
   playable inline embeds (both platforms allow this with no API key, via
   their public embed/oEmbed iframes); a plain image URL still auto-embeds
   as before; anything else gets a lightweight favicon+domain link card.
   Full Discord-style metadata scraping (og:title/og:image from arbitrary
   sites) needs a server-side fetch to dodge CORS — there's no backend here
   to do that, so "other websites" get the link-card treatment rather than a
   fake/broken rich preview. */
function renderLinkEmbed(content) {
  const yt = content.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([\w-]{11})/);
  if (yt) return renderYouTubeEmbed(yt[1]);

  const sp = content.match(/https?:\/\/open\.spotify\.com\/(track|album|playlist|episode|show)\/([A-Za-z0-9]+)/);
  if (sp) return renderSpotifyEmbed(sp[1], sp[2]);

  const img = content.match(/https?:\/\/\S+\.(png|jpe?g|gif|webp)\S*/i);
  if (img) return el('div', { class: 'msg-attachment' }, el('img', { src: img[0], loading: 'lazy', decoding: 'async', style: 'width:320px;max-width:100%;aspect-ratio:16/9;height:auto;object-fit:contain;background:var(--bg-secondary)', onerror: function () { this.parentNode.remove(); } }));

  const audioLink = content.match(/https?:\/\/\S+\.(mp3|wav|ogg|oga|m4a|flac|opus)\S*/i);
  if (audioLink) return el('audio', { class: 'msg-audio-embed', controls: '', preload: 'none', src: audioLink[0] });

  const generic = content.match(/https?:\/\/[^\s<]+/);
  if (generic) return renderGenericLinkCard(generic[0]);

  return null;
}
function renderYouTubeEmbed(videoId) {
  const box = el('div', { class: 'yt-embed' });
  const thumb = el('img', { src: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`, alt: 'YouTube video thumbnail', loading: 'lazy', decoding: 'async' });
  const play = el('button', { class: 'yt-play', 'aria-label': 'Play video' }, el('span', { html: DC.I.play }));
  box.append(thumb, play);
  box.onclick = () => {
    const iframe = el('iframe', {
      src: `https://www.youtube.com/embed/${videoId}?autoplay=1`,
      allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture',
      allowfullscreen: '', frameborder: '0',
    });
    box.innerHTML = ''; box.append(iframe); box.onclick = null; box.classList.add('playing');
  };
  return box;
}
function renderSpotifyEmbed(kind, id) {
  const height = kind === 'track' ? 152 : 352;
  return el('div', { class: 'spotify-embed' },
    el('iframe', {
      src: `https://open.spotify.com/embed/${kind}/${id}`, width: '100%', height: String(height),
      frameborder: '0', allow: 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture', loading: 'lazy',
    }));
}
function renderGenericLinkCard(url) {
  let host;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
  return el('a', { class: 'link-card', href: url, target: '_blank', rel: 'noreferrer' },
    el('img', { class: 'link-card-favicon', src: `https://www.google.com/s2/favicons?domain=${host}&sz=32`, alt: '', loading: 'lazy', decoding: 'async' }),
    el('span', { class: 'link-card-host', text: host }));
}

/* native poll card: question, clickable answer rows with a live percentage
   fill bar, vote counts, and an auto-locking closed state once expiresAt
   passes — created via /poll (see openPollModal in modals.js) or the inline
   `/poll question | opt1 | opt2` quick-create syntax in sendMessage below. */
function renderPoll(ch, m) {
  const poll = m.poll;
  const me = DC.me();
  const closed = Date.now() > poll.expiresAt;
  const totalVotes = poll.options.reduce((s, o) => s + o.votes.length, 0);
  const box = el('div', { class: 'poll-card' + (closed ? ' closed' : '') });
  box.append(el('div', { class: 'poll-header' },
    el('span', { class: 'poll-icon', html: DC.I.poll }),
    el('strong', { class: 'poll-question', text: poll.question }),
    poll.multiple ? el('span', { class: 'poll-multi-tag', text: 'Pick one or more' }) : null));
  const optsWrap = el('div', { class: 'poll-options' });
  poll.options.forEach((opt, i) => {
    const voted = opt.votes.includes(me.id);
    const pct = totalVotes ? Math.round((opt.votes.length / totalVotes) * 100) : 0;
    const row = el('div', { class: 'poll-option' + (voted ? ' voted' : '') + (closed ? ' locked' : '') });
    row.append(
      el('div', { class: 'poll-fill', style: `width:${pct}%` }),
      el('span', { class: 'poll-check' + (voted ? ' on' : '') }),
      el('span', { class: 'poll-opt-text', text: opt.text }),
      el('span', { class: 'poll-pct', text: totalVotes ? pct + '%' : '' }));
    if (!closed) row.onclick = () => { DC.votePoll(ch.id, m.id, i); DC.patchPoll(ch.id, m.id); };
    optsWrap.append(row);
  });
  box.append(optsWrap);
  box.append(el('div', { class: 'poll-footer' },
    el('span', { text: `${totalVotes} vote${totalVotes === 1 ? '' : 's'}` }),
    el('span', { text: closed ? 'Poll closed · Final results' : 'Ends ' + DC.fmtDate(poll.expiresAt) })));
  return box;
}

/* the composer swaps to this bar while a voice message is being recorded —
   see DC.voice.startRecordingVoice() in voice.js, which runs the mic through
   the same noise-cancelling chain used for calls. */
function renderRecordingBar(wrap, ch) {
  clearInterval(recordingUiTimer);
  const bar = el('div', { class: 'composer voice-recording-bar' });
  const timer = el('span', { class: 'rec-timer', text: '0:00' });
  const wave = el('div', { class: 'rec-wave' });
  const NBARS = 28;
  for (let i = 0; i < NBARS; i++) wave.append(el('span'));
  const cancelBtn = el('button', { class: 'c-btn', html: DC.I.trash, 'aria-label': 'Cancel recording' });
  DC.tooltip(cancelBtn, 'Cancel', 'top');
  cancelBtn.onclick = () => { DC.voice.cancelRecordingVoice(); clearInterval(recordingUiTimer); DC.renderMain(); };
  const sendBtn = el('button', { class: 'c-btn send', html: DC.I.check, 'aria-label': 'Send voice message' });
  DC.tooltip(sendBtn, 'Send', 'top');
  sendBtn.onclick = async () => {
    sendBtn.disabled = true; cancelBtn.disabled = true;
    const result = await DC.voice.stopRecordingVoice();
    clearInterval(recordingUiTimer);
    DC.renderMain();
    if (!result) { DC.toast('Recording too short', 'error'); return; }
    sendVoiceMessage(ch, result);
  };
  bar.append(el('span', { class: 'rec-dot' }), timer, wave, cancelBtn, sendBtn);
  wrap.append(bar);
  const bars = [...wave.children];
  recordingUiTimer = setInterval(() => {
    const ms = DC.voice.recordingElapsedMs();
    const s = Math.floor(ms / 1000);
    timer.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    const tail = DC.voice.recordingPeaksTail(NBARS);
    bars.forEach((b, i) => {
      const v = tail[tail.length - NBARS + i] ?? 0;
      b.style.height = Math.max(3, Math.round(v * 22)) + 'px';
    });
  }, 100);
  return wrap;
}

/* upload a recorded voice message and send it like any other attachment,
   marked so render.js draws a waveform player instead of a generic file. */
async function sendVoiceMessage(ch, { blob, duration, peaks }) {
  const extByType = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/webm': 'webm', 'audio/ogg': 'ogg' };
  const ext = extByType[blob.type.split(';')[0]] || 'webm';
  const file = new File([blob], `voice-message.${ext}`, { type: blob.type });
  DC.toast('Sending voice message…');
  const result = await DC.uploadFile(file);
  if (!result) return; // DC.uploadFile already toasts on failure
  // downsample peaks to a fixed small resolution for a compact stored waveform
  const RES = 40;
  const waveform = [];
  for (let i = 0; i < RES; i++) {
    const lo = Math.floor((i / RES) * peaks.length), hi = Math.floor(((i + 1) / RES) * peaks.length);
    let max = 0; for (let j = lo; j < hi; j++) if (peaks[j] > max) max = peaks[j];
    waveform.push(Math.round(max * 100) / 100);
  }
  sendMessage(ch, '', [{ name: file.name, type: file.type, size: file.size, url: result.url, voice: true, duration, waveform }]);
}

/* ---------- send + slash commands ---------- */
/* Metadata for the built-in table below — kept as a separate list (rather
   than deriving labels from the table's function bodies) so the slash
   command UI can show a human description/usage without having to parse
   or run anything. Keep this in sync with the `table` object in
   sendMessage() whenever a built-in command is added/removed/renamed. */
const BUILTIN_SLASH_COMMANDS = [
  { name: 'shrug', desc: 'Appends ¯\\_(ツ)_/¯ to your message' },
  { name: 'tableflip', desc: 'Appends (╯°□°）╯︵ ┻━┻ to your message' },
  { name: 'unflip', desc: 'Appends ┬─┬ ノ( ゜-゜ノ) to your message' },
  { name: 'me', desc: 'Sends an italicized action message', usage: 'me <text>' },
  { name: 'spoiler', desc: 'Wraps your message in a spoiler', usage: 'spoiler <text>' },
  { name: 'nick', desc: 'Change your nickname in this server', usage: 'nick <new nickname>', guildOnly: true },
  { name: 'status', desc: 'Set your custom status', usage: 'status <text>' },
  { name: 'clear', desc: 'Delete every message in this channel', guildOnly: true, perm: 'MANAGE_MESSAGES' },
  { name: 'remind', desc: 'Set a reminder — delivered as a DM from Clyde', usage: 'remind <10m|1h|2d> <text>' },
  { name: 'poll', desc: 'Create a poll', usage: 'poll Question | option 1 | option 2' },
];
/* Combines built-ins with this guild's custom commands (Server Settings →
   Commands) and any commands a loaded plugin registered — the single
   source of truth for both the slash command autocomplete menu and (if
   ever needed elsewhere) anything that wants to list "what can I type
   here". Guild-only / permission-gated built-ins are filtered out for DMs
   or members who couldn't actually run them. */
function collectSlashCommands(ch) {
  const me = DC.me();
  const out = BUILTIN_SLASH_COMMANDS
    .filter(c => !c.guildOnly || ch.guildId)
    .filter(c => !c.perm || (ch.guildId && DC.hasPerm(ch.guildId, me.id, c.perm)))
    .map(c => ({ name: c.name, desc: c.desc, usage: c.usage }));
  if (ch.guildId) {
    for (const c of DC.db.guilds[ch.guildId].customCommands || []) out.push({ name: c.name, desc: 'Custom command', usage: c.response.includes('{arg}') ? `${c.name} <text>` : null });
  }
  for (const [name, c] of Object.entries(DC.api?._commands || {})) out.push({ name, desc: c.desc || 'Plugin command' });
  return out;
}
let lastSent = 0;
function sendMessage(ch, raw, files = []) {
  const me = DC.me();
  let content = raw.trim();
  // plugin hook: lets a custom plugin transform outgoing text before
  // anything else (slash commands, mention checks) sees it
  if (DC.api) { try { content = DC.api._runMessageSend(content, ch); } catch {} }
  if (!content && !files.length) return;
  if (ch.slowmode && Date.now() - lastSent < ch.slowmode * 1000 && !DC.hasPerm(ch.guildId, me.id, 'MANAGE_MESSAGES')) {
    DC.toast(`Slowmode! Wait ${Math.ceil((ch.slowmode * 1000 - (Date.now() - lastSent)) / 1000)}s`, 'error'); return;
  }
  // slash commands
  if (content.startsWith('/')) {
    const [cmd, ...rest] = content.slice(1).split(' ');
    const arg = rest.join(' ');
    const table = {
      shrug: () => content = (arg ? arg + ' ' : '') + '¯\\_(ツ)_/¯',
      tableflip: () => content = (arg ? arg + ' ' : '') + '(╯°□°）╯︵ ┻━┻',
      unflip: () => content = (arg ? arg + ' ' : '') + '┬─┬ ノ( ゜-゜ノ)',
      me: () => content = '*' + arg + '*',
      spoiler: () => content = '||' + arg + '||',
      nick: () => {
        if (ch.guildId) { DC.db.guilds[ch.guildId].members[me.id].nick = arg || null; DC.save(); DC.toast('Nickname updated', 'success'); }
        content = null;
      },
      status: () => { me.customStatus = arg; DC.save(); DC.toast('Status updated', 'success'); content = null; },
      clear: () => {
        if (ch.guildId && DC.hasPerm(ch.guildId, me.id, 'MANAGE_MESSAGES')) { DC.db.messages[ch.id] = []; DC.save(); DC.toast('Channel cleared'); }
        content = null;
      },
      remind: () => {
        const m = /^(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)\s+([\s\S]+)$/i.exec(arg.trim());
        if (!m) { DC.toast('Usage: /remind 10m Check the oven (s/m/h/d/w)', 'error'); content = null; return; }
        const n = +m[1], unit = m[2][0].toLowerCase();
        const ms = n * (unit === 's' ? 1e3 : unit === 'm' ? 6e4 : unit === 'h' ? 36e5 : unit === 'd' ? 864e5 : 6048e5);
        if (ms > 7 * 864e5) { DC.toast('Reminders can be at most 1 week out', 'error'); content = null; return; }
        DC.addReminder(m[3].trim(), Date.now() + ms);
        DC.toast(`Reminder set for ${m[1]}${unit} from now`, 'success');
        content = null;
      },
      // quick-create syntax for people who'd rather not use the /poll modal:
      // /poll Question | option 1 | option 2 [| option 3 ...] — bare `/poll`
      // with no arguments opens the real creation UI instead (see the Enter
      // keydown handler in renderComposer, which intercepts it before this
      // table ever runs).
      poll: () => {
        const parts = arg.split('|').map(s => s.trim()).filter(Boolean);
        if (parts.length < 3) { DC.toast('Usage: /poll Question | option 1 | option 2 (up to 10 options)', 'error'); content = null; return; }
        const [question, ...options] = parts;
        DC.createPollMessage(ch, { question, options: options.slice(0, 10), durationMs: 86400000, multiple: false });
        content = null;
      },
    };
    const guildCmd = ch.guildId && (DC.db.guilds[ch.guildId].customCommands || []).find(c => c.name === cmd);
    const pluginCmd = DC.api?._commands[cmd];
    if (table[cmd]) table[cmd]();
    else if (pluginCmd) {
      let result;
      try { result = pluginCmd.handler(arg, ch); } catch (e) { console.warn(`[plugin] /${cmd} failed`, e); DC.toast(`/${cmd} failed: ${e.message}`, 'error'); return; }
      content = typeof result === 'string' ? result : null;
    } else if (guildCmd) content = guildCmd.response.replace(/\{arg\}/g, arg);
    else { DC.toast(`Unknown command: /${cmd}`, 'error'); return; }
    if (content === null) { DC.renderAll(); return; }
  }
  // mention everyone permission check
  if (ch.guildId && /@everyone|@here/.test(content) && !DC.hasPerm(ch.guildId, me.id, 'MENTION_EVERYONE')) {
    content = content.replace(/@(everyone|here)/g, '@​$1');
  }
  lastSent = Date.now();
  const extra = { attachments: files.map(f => ({ name: f.name, type: f.type, size: f.size, url: f.url, w: f.w, h: f.h, sticker: f.sticker, voice: f.voice, duration: f.duration, waveform: f.waveform, spoiler: f.spoiler || false, nsfw: f.nsfw || false })) };
  if (replyTo) { extra.replyTo = replyTo.id; replyTo = null; }
  // DMs are plaintext now (encryption disabled per request).
  DC.addMessage(ch.id, content, extra);
  maybeBotReply(ch, content);
  maybeBotCommand(ch, content);
  DC.maybeCloneBotCommand?.(ch, content);
  DC.renderMain();
  renderAfterSend();
}
function renderAfterSend() {
  const sc = document.getElementById('msg-scroller');

  if (!sc) return;

  const nearBottom =
    sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120;

  // Only autoscroll if already near bottom
  if (nearBottom) {
    sc.scrollTop = sc.scrollHeight;
  }
}

/* lightweight refresh: rebuild only the composer row (reply bar, upload
   previews, input) without touching the message scroller or sidebar.
   Used for reply-set/cancel and other composer-only state changes so the
   message list and scroll position stay completely untouched. */
function buildUploadPreviewItem(f, i) {
  const isMedia = f.type.startsWith('image/') || f.type.startsWith('video/');
  const item = el('div', { class: 'up-item' + (f.spoiler ? ' up-spoiler' : '') + (f.nsfw ? ' up-nsfw' : ''), dataset: { up: f.upId } });
  if (f.type.startsWith('image/') && f.url) item.append(el('img', { src: f.url }));
  else if (f.type.startsWith('video/') && f.url) item.append(el('video', { src: f.url, muted: '', playsinline: '', preload: 'metadata' }));
  else item.append(el('div', { class: 'svg-art', style: 'padding:24px 0', html: DC.I.file }));
  if (isMedia) item.append(el('div', { class: 'up-spoiler-tag', text: 'SPOILER' }));
  if (isMedia) item.append(el('div', { class: 'up-nsfw-tag', text: 'NSFW' }));
  item.append(el('div', { class: 'up-name', text: f.name }));
  if (f.uploading) {
    item.append(el('div', { class: 'up-progress' }, el('div', { style: `width:${Math.round((f.progress || 0) * 100)}%` })));
  }
  item.append(el('button', { class: 'rm', html: DC.I.trash, 'aria-label': 'Remove attachment', onclick: () => { pendingFiles.splice(i, 1); DC.patchUploadPreviews(); } }));
  // right-click a staged image/video to mark it as a spoiler and/or NSFW
  // before sending — matches Discord's own "click media, click Spoiler"
  // flow instead of requiring ||...|| markdown, which only ever worked on
  // text. NSFW sits right alongside Spoiler since they're the same
  // "hide behind a click-to-reveal overlay" mechanic, just gated by a
  // different setting on the receiving end (Content Filters vs nothing).
  if (isMedia) {
    item.oncontextmenu = e => {
      e.preventDefault();
      DC.ctxMenu(e.clientX, e.clientY, [
        { label: f.spoiler ? 'Remove Spoiler' : 'Mark as Spoiler', action: () => { f.spoiler = !f.spoiler; DC.patchUploadPreviews(); } },
        { label: f.nsfw ? 'Remove NSFW' : 'Mark as NSFW', action: () => { f.nsfw = !f.nsfw; DC.patchUploadPreviews(); } },
      ]);
    };
  }
  return item;
}
/* Patch the upload-preview strip in place: add/remove items for files that
   were queued/removed, and refresh an item's own progress/thumbnail only
   when that specific file changed. Never touches sibling items — this is
   what stops an in-progress GIF/video preview from flashing/reloading just
   because a *different* attachment in the same batch finished uploading
   or failed (previously every progress/finish/fail tick called
   refreshComposerOnly(), which rebuilt every preview thumbnail at once).
   Falls back to refreshComposerOnly() if the composer/preview strip isn't
   there yet to patch (e.g. this is the first file being added). */
DC.patchUploadPreviews = () => {
  const wrap = document.querySelector('.composer-wrap');
  if (!wrap) return;
  let up = wrap.querySelector('.upload-preview');
  if (!pendingFiles.length) { if (up) up.remove(); return; }
  if (!up) { refreshComposerOnly(); return; }

  const existing = new Map([...up.querySelectorAll('.up-item')].map(n => [n.dataset.up, n]));
  const seen = new Set();
  let prevNode = null;
  pendingFiles.forEach((f, i) => {
    seen.add(f.upId);
    let node = existing.get(f.upId);
    if (!node) {
      node = buildUploadPreviewItem(f, i);
    } else {
      // update progress bar width without touching the thumbnail element
      const bar = node.querySelector('.up-progress div');
      if (f.uploading && bar) bar.style.width = Math.round((f.progress || 0) * 100) + '%';
      // only rebuild this one item if it transitioned states (e.g. finished
      // uploading, so the icon becomes a real image/video thumbnail)
      const hadProgress = !!node.querySelector('.up-progress');
      if (hadProgress !== !!f.uploading || node.dataset.upSig !== `${f.type}~${!!f.url}~${!!f.spoiler}~${!!f.nsfw}`) {
        const fresh = buildUploadPreviewItem(f, i);
        node.replaceWith(fresh);
        node = fresh;
      }
      node.dataset.upSig = `${f.type}~${!!f.url}~${!!f.spoiler}~${!!f.nsfw}`;
    }
    if (!node.dataset.upSig) node.dataset.upSig = `${f.type}~${!!f.url}~${!!f.spoiler}~${!!f.nsfw}`;
    if (prevNode) prevNode.after(node); else if (node.parentNode !== up) up.prepend(node); else if (up.firstChild !== node) up.prepend(node);
    prevNode = node;
  });
  for (const [upId, node] of existing) if (!seen.has(upId)) node.remove();
};
function buildTypingRow(ch, guildId) {
  const typers = DC.typersIn(ch.id).map(uid => DC.displayNameIn(guildId, uid));
  if (!typers.length) return null;
  return el('div', { class: 'typing-row' },
    el('span', { class: 'dots' }, el('span'), el('span'), el('span')),
    el('span', { html: `<b>${esc(typers.join(', '))}</b> ${typers.length === 1 ? 'is' : 'are'} typing...` }));
}
/* surgical patch: update ONLY the typing indicator row above the composer.
   Used by the typing poller in app.js instead of refreshComposerOnly —
   rebuilding the whole composer on every typing state change used to tear
   down any open emoji/GIF picker (anchored to a button that just got
   replaced) and cause a visible flash, for something that's purely
   cosmetic and has nothing to do with the rest of the composer. */
DC.patchTypingRow = () => {
  const st = DC.state;
  const currentId = st.view === 'dm' ? st.dmId : st.view === 'channel' ? st.channelId : st.view === 'thread' ? st.threadId : null;
  if (!currentId) return false;
  const ch = st.view === 'thread' ? threadAsChannel(currentId) : (DC.db.channels[currentId] || DC.db.dmChannels[currentId]);
  const wrap = document.querySelector('.composer-wrap');
  if (!ch || !wrap) return false;
  const guildId = ch.guildId || null;
  const oldRow = wrap.querySelector('.typing-row');
  const newRow = buildTypingRow(ch, guildId);
  if (oldRow && newRow) oldRow.replaceWith(newRow);
  else if (oldRow && !newRow) oldRow.remove();
  else if (!oldRow && newRow) {
    const composer = wrap.querySelector('.composer');
    if (composer) wrap.insertBefore(newRow, composer); else wrap.append(newRow);
  }
  return true;
};

function refreshComposerOnly() {
  const st = DC.state;
  const currentId = st.view === 'dm' ? st.dmId : st.view === 'channel' ? st.channelId : st.view === 'thread' ? st.threadId : null;
  if (!currentId) return;
  const ch = st.view === 'thread' ? threadAsChannel(currentId) : (currentId ? (DC.db.channels[currentId] || DC.db.dmChannels[currentId]) : null);
  if (!ch) return;
  const oldWrap = document.querySelector('.composer-wrap');
  if (!oldWrap) return;
  const ta = document.getElementById('composer-input');
  const savedText = ta && document.activeElement === ta ? ta.value : '';
  const savedSel = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
  const newWrap = renderComposer(ch);
  oldWrap.replaceWith(newWrap);
  if (savedText) {
    const nta = document.getElementById('composer-input');
    if (nta) { nta.value = savedText; nta.focus(); if (savedSel) try { nta.setSelectionRange(...savedSel); } catch {} }
  }
}
DC.refreshComposerOnly = refreshComposerOnly;

/* Clyde replies when mentioned */
function maybeBotReply(ch, content) {
  if (!content) return;
  if (content.includes('<@clyde>') || /\bclyde\b/i.test(content)) {
    setTimeout(() => {
      const replies = [
        'Beep boop! You called? 🤖',
        "I'm just a bot, but I appreciate the attention.",
        'Did somebody say... Clyde? :wump:',
        'Processing... just kidding, I have no idea.',
        `Fun fact: this entire app lives in your browser's localStorage.`,
      ];
      botSay(ch, 'clyde', replies[Math.floor(Math.random() * replies.length)]);
    }, 900 + Math.random() * 1200);
  }
}

/* post a message as a bot (only the sender's client drives the bot, to avoid dupes) */
function botSay(ch, botId, content, extra = {}) {
  DC.db.messages[ch.id] = DC.db.messages[ch.id] || [];
  DC.db.messages[ch.id].push({ id: DC.uid(), channelId: ch.id, authorId: botId, content, ts: Date.now(), reactions: {}, attachments: [], ...extra });
  ch.lastMsgTs = Date.now();
  DC.save();
  if (DC.state.channelId === ch.id || DC.state.dmId === ch.id) { DC.renderMain(); renderAfterSend(); }
}

/* ---------- bot commands (!prefix) ---------- */
DC.BOT_COMMANDS = [
  ['!help', 'Show this command list'],
  ['!ping', 'Check if the bots are awake'],
  ['!roll [n]', 'Roll a dNN die (default d6)'],
  ['!8ball <question>', 'Ask the magic 8-ball'],
  ['!flip', 'Flip a coin'],
  ['!choose a | b | c', 'Pick one option at random'],
  ['!userinfo [@user]', 'Show info about a user'],
  ['!serverinfo', 'Show info about this server'],
  ['!avatar [@user]', 'Post someone\'s avatar'],
  ['!poll <question>', 'Start a 👍/👎 reaction poll'],
];
function maybeBotCommand(ch, content) {
  if (!content || !content.startsWith('!')) return;
  const me = DC.me();
  const [cmd, ...rest] = content.slice(1).split(' ');
  const arg = rest.join(' ').trim();
  const guildId = ch.guildId;
  const firstMention = () => {
    const m = /<@(\w+)>/.exec(content);
    return m ? DC.db.users[m[1]] : me;
  };
  const reply = (text, extra) => setTimeout(() => botSay(ch, 'mystic', text, extra), 500 + Math.random() * 500);
  switch (cmd.toLowerCase()) {
    case 'help':
      reply('**Bot Commands**\n' + DC.BOT_COMMANDS.map(([c, d]) => `\`${c}\` — ${d}`).join('\n')); break;
    case 'ping':
      reply(`🏓 Pong! Backend: **${DC.store.mode}**. Everything's online.`); break;
    case 'roll': {
      const sides = Math.max(2, parseInt(arg) || 6);
      reply(`🎲 ${me.displayName} rolled a **${1 + Math.floor(Math.random() * sides)}** (d${sides})`); break;
    }
    case '8ball': {
      if (!arg) { reply('Ask me a question! e.g. `!8ball will it rain?`'); break; }
      const a = ['It is certain.', 'Without a doubt.', 'Yes, definitely.', 'Ask again later.', 'Cannot predict now.', "Don't count on it.", 'My reply is no.', 'Very doubtful.', 'Signs point to yes.', 'Absolutely not.'];
      reply(`🎱 ${a[Math.floor(Math.random() * a.length)]}`); break;
    }
    case 'flip':
      reply(`🪙 **${Math.random() < 0.5 ? 'Heads' : 'Tails'}**!`); break;
    case 'choose': {
      const opts = arg.split('|').map(s => s.trim()).filter(Boolean);
      if (opts.length < 2) { reply('Give me at least two options: `!choose pizza | tacos`'); break; }
      reply(`🤔 I choose: **${opts[Math.floor(Math.random() * opts.length)]}**`); break;
    }
    case 'userinfo': {
      const u = firstMention();
      const m = guildId && DC.db.guilds[guildId]?.members[u.id];
      reply(`**${u.displayName}** (${u.username})\nCreated: ${DC.fmtDate(u.createdAt)}${m ? `\nJoined server: ${DC.fmtDate(m.joinedAt)}` : ''}${u.bot ? '\n🤖 This is a bot.' : ''}`); break;
    }
    case 'serverinfo': {
      if (!guildId) { reply('Run this in a server channel!'); break; }
      const g = DC.db.guilds[guildId];
      reply(`**${g.name}**\nMembers: ${Object.keys(g.members).length}\nChannels: ${DC.guildChannels(guildId).filter(c => c.type !== 'category').length}\nRoles: ${g.roles.length}\nBoosts: ${g.boosts}\nCreated: ${DC.fmtDate(g.createdAt)}`); break;
    }
    case 'avatar': {
      const u = firstMention();
      if (u.avatar) reply(`${u.displayName}'s avatar:`, { attachments: [{ name: 'avatar.png', type: 'image/png', url: u.avatar, w: 256, h: 256 }] });
      else reply(`${u.displayName} uses a default avatar (a lovely solid color).`); break;
    }
    case 'poll': {
      if (!arg) { reply('What are we voting on? `!poll pineapple on pizza?`'); break; }
      setTimeout(() => {
        // seed with the bot's own votes so the reactions render (RTDB drops empty arrays)
        botSay(ch, 'mystic', `📊 **Poll:** ${arg}\nReact 👍 or 👎 below!`, { reactions: { '👍': ['mystic'], '👎': ['mystic'] } });
      }, 500);
      break;
    }
    default: break; // unknown ! — stay quiet, it might just be excitement
  }
}

/* ---------- emoji picker (favorites, recents, per-server sections) ---------- */
const pickerPrefs = {
  key: kind => `dcclone.${kind}.${DC.session.userId}`,
  get(kind) { try { return JSON.parse(localStorage.getItem(this.key(kind))) || []; } catch { return []; } },
  set(kind, list) { try { localStorage.setItem(this.key(kind), JSON.stringify(list)); } catch {} },
  toggleFav(kind, val) {
    const list = this.get(kind);
    const i = list.indexOf(val);
    i >= 0 ? list.splice(i, 1) : list.unshift(val);
    this.set(kind, list.slice(0, 50));
    return i < 0;
  },
  pushRecent(kind, val) {
    const list = this.get(kind).filter(v => v !== val);
    list.unshift(val);
    this.set(kind, list.slice(0, 30));
  },
};

function openEmojiPicker(anchor, onPick, { keepOpen } = {}) {
  const pop = el('div', { class: 'picker-pop' });
  const search = el('input', { placeholder: 'Find the perfect emoji', 'aria-label': 'Search emoji' });
  pop.append(el('div', { class: 'p-search' }, search));
  const body = el('div', { class: 'picker-body' });
  pop.append(body);
  const currentGuild = DC.state.guildId;

  const pick = val => {
    pickerPrefs.pushRecent('emoji.recent', val);
    onPick(val);
    if (!keepOpen) DC.closeLayers();
  };
  const cell = (display, val, tip) => {
    const c = typeof display === 'string'
      ? el('div', { class: 'emoji-cell', text: display })
      : el('div', { class: 'emoji-cell' }, display);
    if (tip) DC.tooltip(c, tip, 'top');
    c.onclick = () => pick(val);
    c.oncontextmenu = e => {
      e.preventDefault();
      const fav = pickerPrefs.toggleFav('emoji.fav', val);
      DC.toast(fav ? 'Added to favorites' : 'Removed from favorites', 'success');
      renderGrid(search.value);
    };
    return c;
  };
  const section = (label, cells) => {
    if (!cells.length) return;
    body.append(el('div', { class: 'picker-cat', text: label }));
    const grid = el('div', { class: 'emoji-grid' });
    cells.forEach(c => grid.append(c));
    body.append(grid);
  };
  const customCell = e => cell(el('img', { src: e.url, alt: e.name }), ':' + e.name + ':', ':' + e.name + ':');

  function renderGrid(q) {
    body.innerHTML = '';
    q = (q || '').toLowerCase();
    const allCustom = {};
    for (const g of Object.values(DC.db.guilds)) if (g.members[DC.session.userId]) allCustom[g.id] = (g.emojis || []).filter(e => !q || e.name.includes(q));
    const findVal = val => {
      if (val.startsWith(':')) {
        for (const list of Object.values(allCustom)) { const e = list.find(x => ':' + x.name + ':' === val); if (e) return customCell(e); }
        return null;
      }
      return cell(val, val);
    };
    if (!q) {
      section('Favorites', pickerPrefs.get('emoji.fav').map(findVal).filter(Boolean));
      section('Recently Used', pickerPrefs.get('emoji.recent').slice(0, 18).map(findVal).filter(Boolean));
    }
    // current server first, then other servers
    if (currentGuild && allCustom[currentGuild]?.length)
      section(DC.db.guilds[currentGuild].name, allCustom[currentGuild].map(customCell));
    for (const [gid, list] of Object.entries(allCustom)) {
      if (gid === currentGuild || !list.length) continue;
      section(DC.db.guilds[gid].name, list.map(customCell));
    }
    for (const [cat, list] of Object.entries(DC.EMOJI)) {
      const filtered = q ? list.filter(([name]) => name.includes(q)) : list;
      section(cat, filtered.map(([name, chr]) => cell(chr, chr, ':' + name + ':')));
    }
    if (!body.children.length) body.append(el('div', { class: 'picker-loading', text: 'No emoji found.' }));
  }
  renderGrid('');
  search.addEventListener('input', () => renderGrid(search.value));
  DC.openLayer(pop);
  positionPicker(pop, anchor);
  search.focus();
}
DC.openEmojiPicker = openEmojiPicker;

/* ---------- GIF picker (KLIPY API with offline fallback) ---------- */
const KLIPY_BASE = 'https://api.klipy.com/api/v1';
const klipyKey = () => (window.KLIPY_APP_KEY || 'test').trim();
let klipyDead = false; // remember failures for this session

async function klipyFetch(endpoint, params = {}) {
  const q = new URLSearchParams({ per_page: 24, page: 1, ...params });
  const res = await fetch(`${KLIPY_BASE}/${klipyKey()}/gifs/${endpoint}?${q}`, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error('klipy http ' + res.status);
  const json = await res.json();
  const items = json?.data?.data || json?.data || [];
  if (!Array.isArray(items)) throw new Error('klipy shape');
  return items.map(it => {
    // defensively walk the file object: sizes (md/sm/hd/xs) × formats (gif/webp/jpg)
    const f = it.file || it.files || {};
    const size = f.md || f.sm || f.hd || f.xs || f;
    const fmt = size.gif || size.webp || size.jpg || size;
    const url = typeof fmt === 'string' ? fmt : fmt?.url;
    const w = (typeof fmt === 'object' && (fmt.width || fmt.w)) || it.width || null;
    const h = (typeof fmt === 'object' && (fmt.height || fmt.h)) || it.height || null;
    return url ? { url, title: it.title || it.slug || 'gif', w, h } : null;
  }).filter(Boolean);
}

function openGifPicker(anchor, onPick) {
  const pop = el('div', { class: 'picker-pop' });
  const search = el('input', { placeholder: 'Search KLIPY for GIFs', 'aria-label': 'Search GIFs' });
  pop.append(el('div', { class: 'p-search' }, search));
  const cats = el('div', { class: 'gif-cats' });
  const body = el('div', { class: 'picker-body' });
  pop.append(cats, body);

  const CATEGORIES = ['Trending', 'Favorites', 'Recent', 'hello', 'lol', 'wow', 'dance', 'sad', 'hype', 'cat'];
  let activeCat = 'Trending', catBtns = {};
  for (const c of CATEGORIES) {
    const b = catBtns[c] = el('button', { text: c });
    b.onclick = () => { setCat(c); };
    cats.append(b);
  }
  function setCat(c) {
    catBtns[activeCat]?.classList.remove('active');
    activeCat = c; catBtns[c].classList.add('active');
    search.value = ['Trending', 'Favorites', 'Recent'].includes(c) ? '' : c;
    page = 1; items = []; done = false;
    load();
  }

  const pickGif = g => {
    pickerPrefs.pushRecent('gif.recent', g.url);
    DC.closeLayers();
    onPick(g);
  };
  const gifNode = g => {
    const isFav = () => pickerPrefs.get('gif.fav').includes(g.url);
    const item = el('div', { class: 'gif-item', style: g.w && g.h ? `aspect-ratio:${g.w}/${g.h}` : '' }, el('img', { src: g.url, alt: g.title || 'gif', loading: 'lazy' }));
    const star = el('button', { class: 'gif-star' + (isFav() ? ' on' : ''), html: DC.I.star, 'aria-label': 'Favorite GIF', title: 'Favorite' });
    star.onclick = e => {
      e.stopPropagation();
      const fav = pickerPrefs.toggleFav('gif.fav', g.url);
      star.classList.toggle('on', fav);
      DC.toast(fav ? 'GIF added to favorites' : 'Removed from favorites', 'success');
    };
    item.append(star);
    item.onclick = () => pickGif(g);
    item.oncontextmenu = e => { e.preventDefault(); star.click(); };
    return item;
  };

  let page = 1, items = [], done = false, loading = false, reqSeq = 0;
  const grid = el('div', { class: 'gif-grid' });
  const note = el('div', { class: 'gif-note' });
  body.append(grid, note);

  function renderLocal(list, msg) {
    grid.innerHTML = '';
    list.forEach(g => grid.append(gifNode(g)));
    note.innerHTML = msg || '';
    if (!list.length) note.innerHTML = msg || 'Nothing here yet. Right-click any GIF to favorite it.';
  }

  async function load(append = false) {
    if (activeCat === 'Favorites') return renderLocal(pickerPrefs.get('gif.fav').map(url => ({ url })), 'Right-click any GIF to add or remove it here.');
    if (activeCat === 'Recent') return renderLocal(pickerPrefs.get('gif.recent').map(url => ({ url })), 'GIFs you have sent recently.');
    const q = search.value.trim();
    if (loading || done) return;
    loading = true;
    const seq = ++reqSeq;
    if (!append) { grid.innerHTML = ''; note.textContent = 'Loading GIFs…'; }
    try {
      let fresh = [], provider = 'KLIPY';
      if (!klipyDead) {
        try { fresh = q ? await klipyFetch('search', { q, page }) : await klipyFetch('trending', { page }); }
        catch { klipyDead = true; }
      }
      if (klipyDead) {
        // fallback provider: GIPHY (optional key in config.js), then the built-in offline set
        if (window.GIPHY_KEY) {
          try { fresh = await giphyFetch(q, page); provider = 'GIPHY'; }
          catch { fresh = []; }
        }
        if (!fresh.length && page === 1) {
          renderLocal(DC.GIFS.filter(g => !q || g.label.includes(q.toLowerCase())).map(g => ({ url: g.url, title: g.label, w: 320, h: 200 })),
            `Offline set — no GIF provider reachable. Free keys: <a href="https://klipy.com/developers" target="_blank" rel="noreferrer">KLIPY</a> or GIPHY → <code>js/config.js</code>.`);
          done = true;
          return;
        }
      }
      if (seq !== reqSeq) return;
      if (!fresh.length) { done = true; note.textContent = items.length ? `Powered by ${provider}` : 'No results. Try another search.'; return; }
      items = items.concat(fresh);
      fresh.forEach(g => grid.append(gifNode(g)));
      note.textContent = `Powered by ${provider} — scroll for more`;
    } finally { loading = false; }
  }
  async function giphyFetch(q, page) {
    const offset = (page - 1) * 24;
    const url = q
      ? `https://api.giphy.com/v1/gifs/search?api_key=${window.GIPHY_KEY}&q=${encodeURIComponent(q)}&limit=24&offset=${offset}`
      : `https://api.giphy.com/v1/gifs/trending?api_key=${window.GIPHY_KEY}&limit=24&offset=${offset}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error('giphy http ' + res.status);
    const json = await res.json();
    return (json.data || []).map(it => {
      const f = it.images?.fixed_width || it.images?.original;
      return f ? { url: f.url, title: it.title || 'gif', w: +f.width || null, h: +f.height || null } : null;
    }).filter(Boolean);
  }
  // infinite scroll
  body.addEventListener('scroll', () => {
    if (body.scrollHeight - body.scrollTop - body.clientHeight < 200 && !loading && !done && !['Favorites', 'Recent'].includes(activeCat)) {
      page++; load(true);
    }
  }, { passive: true });

  let deb = null;
  search.addEventListener('input', () => {
    clearTimeout(deb);
    deb = setTimeout(() => { page = 1; items = []; done = false; if (['Favorites','Recent'].includes(activeCat)) setCat('Trending'); else load(); }, 350);
  });
  setCat('Trending');
  DC.openLayer(pop);
  positionPicker(pop, anchor);
  search.focus();
}
/* ---------- sticker picker ---------- */
function openStickerPicker(anchor, onPick) {
  const pop = el('div', { class: 'picker-pop' });
  const search = el('input', { placeholder: 'Search stickers', 'aria-label': 'Search stickers' });
  pop.append(el('div', { class: 'p-search' }, search));
  const body = el('div', { class: 'picker-body' });
  pop.append(body);

  const pick = s => {
    pickerPrefs.pushRecent('sticker.recent', JSON.stringify({ name: s.name, url: s.url }));
    DC.closeLayers();
    onPick(s);
  };
  const node = s => {
    const c = el('div', { class: 'sticker-cell' }, el('img', { src: s.url, alt: s.name, loading: 'lazy' }));
    DC.tooltip(c, s.name, 'top');
    c.onclick = () => pick(s);
    c.oncontextmenu = e => {
      e.preventDefault();
      const fav = pickerPrefs.toggleFav('sticker.fav', JSON.stringify({ name: s.name, url: s.url }));
      DC.toast(fav ? 'Sticker added to favorites' : 'Removed from favorites', 'success');
      render(search.value);
    };
    return c;
  };
  const section = (label, items) => {
    if (!items.length) return;
    body.append(el('div', { class: 'picker-cat', text: label }));
    const grid = el('div', { class: 'sticker-grid' });
    items.forEach(s => grid.append(node(s)));
    body.append(grid);
  };
  const parse = j => { try { return JSON.parse(j); } catch { return null; } };

  function render(q) {
    body.innerHTML = '';
    q = (q || '').toLowerCase();
    const match = s => !q || s.name.toLowerCase().includes(q);
    if (!q) {
      section('Favorites', pickerPrefs.get('sticker.fav').map(parse).filter(Boolean));
      section('Recently Used', pickerPrefs.get('sticker.recent').slice(0, 8).map(parse).filter(Boolean));
    }
    const cur = DC.state.guildId;
    const guilds = Object.values(DC.db.guilds).filter(g => g.members[DC.session.userId]);
    guilds.sort((a, b) => (a.id === cur ? -1 : 0) - (b.id === cur ? -1 : 0));
    let any = false;
    for (const g of guilds) {
      const list = (g.stickers || []).filter(match);
      if (list.length) { any = true; section(g.name, list); }
    }
    if (!body.children.length) body.append(el('div', { class: 'empty-state' },
      el('div', { class: 'svg-art', html: DC.I.ghost }),
      el('p', { text: any ? 'No stickers match that search.' : 'No stickers yet. Upload some in Server Settings → Stickers!' })));
  }
  render('');
  search.addEventListener('input', () => render(search.value));
  DC.openLayer(pop);
  positionPicker(pop, anchor);
  search.focus();
}

function positionPicker(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  pop.style.position = 'fixed';
  pop.style.bottom = 'auto';
  pop.style.right = 'auto';
  pop.style.left = Math.max(8, Math.min(r.right - 424, innerWidth - 432)) + 'px';
  pop.style.top = Math.max(8, r.top - 420) + 'px';
}

// Auto-pause videos when they leave the message scroller.
// After 90 seconds off-screen, restart them from the beginning.
(() => {
    const restartTimers = new WeakMap();

    const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const video = entry.target;

            // Consider the video "off-screen" once essentially none of it is visible.
            const offScreen = entry.intersectionRatio < 0.05;

            if (offScreen) {
                if (!video.paused) {
                    video.pause();
                }

                if (!restartTimers.has(video)) {
                    const timer = setTimeout(() => {
                        video.pause();
                        video.currentTime = 0;
                        restartTimers.delete(video);
                    }, 90000); // 1 minute 30 seconds

                    restartTimers.set(video, timer);
                }
            } else {
                // Came back into view before the timer finished.
                const timer = restartTimers.get(video);
                if (timer) {
                    clearTimeout(timer);
                    restartTimers.delete(video);
                }
            }
        }
    }, {
        root: document.querySelector(".messages.scroller") ||
              document.querySelector(".messages .scroller") ||
              document.querySelector(".messages"),
        threshold: 0.05
    });

    function watchVideos(root = document) {
        root.querySelectorAll("video.msg-video").forEach(video => {
            observer.observe(video);
        });
    }

    // Watch existing videos.
    watchVideos();

    // Watch videos added later.
    new MutationObserver((mutations) => {
        for (const m of mutations) {
            m.addedNodes.forEach(node => {
                if (!(node instanceof Element)) return;

                if (node.matches?.("video.msg-video")) {
                    observer.observe(node);
                } else {
                    watchVideos(node);
                }
            });
        }
    }).observe(
        document.querySelector(".messages.scroller") ||
        document.body,
        {
            childList: true,
            subtree: true
        }
    );
})();
})();
