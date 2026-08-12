/* ===== util.js — ids, formatting, markdown, emoji, icons ===== */
window.DC = window.DC || {};

DC.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
DC.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* '#5865f2' + 0.5 -> 'rgba(88,101,242,0.5)'. Used to tint UI elements (e.g.
   the expanded-folder dropdown) at partial opacity of a stored hex color,
   without needing a whole color library. Non-hex input (CSS var/gradient/
   unset) is returned untouched — caller decides the fallback. */
DC.hexToRgba = (hex, alpha = 1) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
};

DC.el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    // null/undefined/false → skip entirely. This prevents bugs like
    // setAttribute('disabled', undefined) which stringifies to "undefined"
    // and wrongly disables the element. Event handlers may legitimately be falsy-guarded.
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid);
  return n;
};

/* ---- time formatting ---- */
DC.use24h = () => { try { return !!DC.getSettings().hour24; } catch { return false; } };
DC.fmtTime = ts => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !DC.use24h() });
DC.fmtDate = ts => new Date(ts).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
DC.fmtFull = ts => {
  const d = new Date(ts), now = new Date();
  const day = new Date(d); day.setHours(0,0,0,0);
  const today = new Date(now); today.setHours(0,0,0,0);
  const diff = (today - day) / 86400000;
  if (diff === 0) return `Today at ${DC.fmtTime(ts)}`;
  if (diff === 1) return `Yesterday at ${DC.fmtTime(ts)}`;
  return d.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: 'numeric' }) + ' ' + DC.fmtTime(ts);
};
DC.sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
DC.fmtBytes = n => n < 1024 ? n + ' B' : n < 1048576 ? (n/1024).toFixed(1) + ' KB' : (n/1048576).toFixed(2) + ' MB';
/* Play a short one-shot sound (soundboard clips) with an explicit MIME type
   declared via <source> rather than relying on `new Audio(url).play()`,
   which depends entirely on the host's Content-Type header — several free
   upload hosts send back a wrong/generic header for OGG/OGA/Opus files,
   which otherwise silently fails to play in Chrome. Falls back to a plain
   `src` once if the typed <source> still errors. */
DC.playAudioSmart = (url, volume = 1) => {
  const a = document.createElement('audio');
  const m = /\.(\w+)(?:\?|$)/.exec(url || '');
  const mime = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', webm: 'audio/webm' }[m && m[1].toLowerCase()];
  const source = document.createElement('source');
  source.src = url;
  if (mime) source.type = mime;
  a.appendChild(source);
  a.volume = volume;
  a.addEventListener('error', function retryPlain() {
    if (a._retried) return;
    a._retried = true; a.removeEventListener('error', retryPlain);
    a.innerHTML = ''; a.src = url; a.load(); a.play().catch(() => {});
  }, true);
  a.play().catch(() => {});
  return a;
};
/* Real "download this file" for attachments hosted on catbox/kappa/tmpfiles/
   Firebase Storage etc. A plain `<a href=url download>` only actually
   triggers a save-as for SAME-ORIGIN urls — for a cross-origin url (every
   uploaded attachment here, since they're hosted on a public CDN, not this
   page's own origin) browsers silently ignore the `download` attribute and
   just navigate the current tab to the raw file instead, which is exactly
   the "clicking download replaces my chat with a wall of binary" bug. This
   fetches the bytes and saves them via a same-origin blob: URL, which the
   `download` attribute DOES honor regardless of where the bytes came from.
   Falls back to opening the file in a new tab (never the current one) if
   the fetch fails, e.g. the host doesn't allow CORS. */
DC.downloadFile = async (url, filename) => {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('http ' + res.status);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl; a.download = filename || 'download';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
};
DC.fmtSince = ts => {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s/60) + 'm ago';
  if (s < 86400) return Math.floor(s/3600) + 'h ago';
  return Math.floor(s/86400) + 'd ago';
};

/* ---- avatar colors ---- */
DC.AV_COLORS = ['#5865f2','#757e8a','#3ba55d','#faa61a','#ed4245','#eb459f'];
DC.avColor = id => DC.AV_COLORS[[...String(id)].reduce((a,c)=>a+c.charCodeAt(0),0) % DC.AV_COLORS.length];

/* ---- markdown ---- */
DC.md = (text, { guildId } = {}) => {
  let src = String(text ?? '');
  const blocks = [];
  // fenced code blocks first
  src = src.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    blocks.push(`<pre><code data-lang="${DC.esc(lang)}">${DC.esc(code.replace(/\n$/,''))}</code></pre>`);
    return `\x00B${blocks.length-1}\x00`;
  });
  // inline code
  src = src.replace(/`([^`\n]+)`/g, (_, c) => {
    blocks.push(`<code>${DC.esc(c)}</code>`);
    return `\x00B${blocks.length-1}\x00`;
  });
  let out = DC.esc(src);
  // Quake-style color codes: ^1apple → red "apple". ^0..^9 = palette, ^r resets.
  // A code colors the run of text up to the next ^code or end of line.
  const CQ = ['#ffffff','#f23f43','#3ba55d','#faa61a','#00a8fc','#1abc9c','#eb459f','#ffffff','#ff7a1a','#b477ff'];
  if (out.includes('^')) {
    out = out.replace(/\^([0-9])((?:(?!\^[0-9r]).)*)/g, (_, n, txt) => `<span style="color:${CQ[+n]}">${txt}</span>`);
    out = out.replace(/\^r/g, '');
  }
  // blockquote
  out = out.replace(/^(?:&gt;|>) (.*)$/gm, '<blockquote>$1</blockquote>');
  out = out.replace(/<\/blockquote>\n<blockquote>/g, '<br>');
  // headers (Discord supports # in messages) — sized to match Discord
  out = out.replace(/^### (.*)$/gm, '<div class="md-h md-h3">$1</div>');
  out = out.replace(/^## (.*)$/gm, '<div class="md-h md-h2">$1</div>');
  out = out.replace(/^# (.*)$/gm, '<div class="md-h md-h1">$1</div>');
  // bold/italic/underline/strike/spoiler
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  out = out.replace(/__([^_]+)__/g, '<u>$1</u>');
  out = out.replace(/(?<![a-zA-Z0-9])_([^_\n]+)_(?![a-zA-Z0-9])/g, '<em>$1</em>');
  out = out.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  out = out.replace(/\|\|([\s\S]+?)\|\|/g, '<span class="spoiler" onclick="this.classList.add(\'revealed\')">$1</span>');
  // Real Discord's own custom emoji tags — <:name:id> or animated <a:name:id> —
  // show up verbatim in message.content when bridged in from real Discord
  // (see bridge-bot/index.js). Render them as actual emoji images straight
  // from Discord's CDN instead of leaving the raw tag as literal text.
  // Pushed through the same \x00B-placeholder mechanism as code blocks above
  // (restored right before the "restore blocks" step below) so the bare-URL
  // auto-linker further down can't reach inside the src="..." we just built
  // and mangle it — it very much did before this was placeholder-protected.
  out = out.replace(/&lt;(a?):(\w+):(\d+)&gt;/g, (_, animated, name, id) => {
    blocks.push(`<img class="custom-emoji" src="https://cdn.discordapp.com/emojis/${id}.${animated ? 'gif' : 'webp'}?size=48&quality=lossless" alt=":${name}:" title=":${name}:">`);
    return `\x00B${blocks.length - 1}\x00`;
  });
  // Markdown links [text](url) — some Discord clients/mods (e.g. Vencord's
  // external-emoji sending) represent an emoji you don't have access to as a
  // literal "[name](https://cdn.discordapp.com/emojis/...)" in the message
  // content rather than a real emoji tag. Bridged in as-is, that used to
  // render as broken-looking literal text with just the URL auto-linked
  // (see the bare-URL rule below) instead of an image. Emoji-CDN links
  // become an actual inline emoji image; any other markdown link becomes a
  // normal clickable link with its label text, same as everywhere else that
  // already supports Markdown.
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/cdn\.discordapp\.com\/emojis\/\d+[^\s)]*)\)/g, (_, name, url) => {
    blocks.push(`<img class="custom-emoji" src="${url}" alt=":${name}:" title=":${name}:">`);
    return `\x00B${blocks.length - 1}\x00`;
  });
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    blocks.push(`<a href="${url}" target="_blank" rel="noreferrer noopener">${label}</a>`);
    return `\x00B${blocks.length - 1}\x00`;
  });
  // links
  out = out.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noreferrer noopener">$1</a>');
  // mentions <@id> <#id> <@&id>
  out = out.replace(/&lt;@&amp;(\w+)&gt;/g, (_, id) => {
    const g = guildId && DC.db.guilds[guildId];
    const role = g && g.roles.find(r => r.id === id);
    return role ? `<span class="mention" style="color:${role.color};background:${role.color}22">@${DC.esc(role.name)}</span>` : '@deleted-role';
  });
  out = out.replace(/&lt;@(\w+)&gt;/g, (_, id) => {
    const u = DC.db.users[id];
    return u ? `<span class="mention" data-mention-user="${id}">@${DC.esc(u.displayName)}</span>` : '@unknown';
  });
  out = out.replace(/&lt;#(\w+)&gt;/g, (_, id) => {
    const c = DC.db.channels[id];
    return c ? `<span class="mention" data-mention-channel="${id}">#${DC.esc(c.name)}</span>` : '#deleted-channel';
  });
  out = out.replace(/@everyone/g, '<span class="mention">@everyone</span>');
  out = out.replace(/@here/g, '<span class="mention">@here</span>');
  // custom emoji :name:
  out = out.replace(/:([a-zA-Z0-9_]+):/g, (m, name) => {
    if (guildId) {
      const g = DC.db.guilds[guildId];
      const ce = g && g.emojis.find(e => e.name === name);
      if (ce) return `<img class="custom-emoji" src="${ce.url}" alt=":${name}:" title=":${name}:">`;
    }
    for (const gid of Object.keys(DC.db.guilds)) {
      const ce = DC.db.guilds[gid].emojis.find(e => e.name === name);
      if (ce) return `<img class="custom-emoji" src="${ce.url}" alt=":${name}:" title=":${name}:">`;
    }
    const uni = DC.EMOJI_BY_NAME[name];
    return uni || m;
  });
  // restore blocks — code blocks/inline code from the very top of this
  // function, plus the emoji-image/link blocks above, were all replaced with
  // \x00B<n>\x00 placeholders specifically so later regexes (the bare-URL
  // linker especially) couldn't reach into and corrupt their generated HTML.
  // This step was previously missing entirely, so every ` `-quoted or
  // ```-fenced code span rendered as a literal "\x00B0\x00" token instead of
  // actual code.
  out = out.replace(/\x00B(\d+)\x00/g, (_, i) => blocks[+i] ?? '');
  // Jumbo emoji (Unicode and custom)
  const htmlOnly = out.trim();

// Unicode-only emojis
const strip = htmlOnly.replace(/<[^>]+>/g, '').trim();
const onlyUnicode =
  strip &&
  strip.length <= 12 &&
  /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\s️‍]*$/u.test(strip);

// Custom emoji-only messages
const onlyCustom =
  /^(\s*<img class="custom-emoji"[^>]*>\s*){1,10}$/i.test(htmlOnly);

// Mixed Unicode + custom emoji
const mixed =
  /^(\s*(<img class="custom-emoji"[^>]*>|[\p{Extended_Pictographic}️‍])\s*)+$/u.test(strip ? htmlOnly : "");

let bigOK = true;
try { bigOK = DC.getSettings().bigEmoji !== false; } catch {}
if (bigOK && (onlyUnicode || onlyCustom || mixed)) {
  out = `<span class="big-emoji">${out}</span>`;
}
  return out;
};

/* ---- emoji dataset (curated) ---- */
DC.EMOJI = {
  'People': [
    ['grinning','😀'],['smiley','😃'],['smile','😄'],['grin','😁'],['laughing','😆'],['sweat_smile','😅'],['joy','😂'],['rofl','🤣'],
    ['slight_smile','🙂'],['upside_down','🙃'],['wink','😉'],['blush','😊'],['innocent','😇'],['smiling_face_with_3_hearts','🥰'],
    ['heart_eyes','😍'],['star_struck','🤩'],['kissing_heart','😘'],['yum','😋'],['stuck_out_tongue','😛'],['stuck_out_tongue_winking_eye','😜'],
    ['zany_face','🤪'],['money_mouth','🤑'],['hugging','🤗'],['shushing_face','🤫'],['thinking','🤔'],['zipper_mouth','🤐'],
    ['neutral_face','😐'],['expressionless','😑'],['smirk','😏'],['unamused','😒'],['roll_eyes','🙄'],['grimacing','😬'],
    ['relieved','😌'],['pensive','😔'],['sleepy','😪'],['sleeping','😴'],['mask','😷'],['face_with_thermometer','🤒'],
    ['nauseated_face','🤢'],['sneezing_face','🤧'],['hot_face','🥵'],['cold_face','🥶'],['woozy_face','🥴'],['dizzy_face','😵'],
    ['exploding_head','🤯'],['cowboy','🤠'],['partying_face','🥳'],['sunglasses','😎'],['nerd','🤓'],['face_with_monocle','🧐'],
    ['confused','😕'],['worried','😟'],['slight_frown','🙁'],['frowning2','☹️'],['open_mouth','😮'],['hushed','😯'],
    ['astonished','😲'],['flushed','😳'],['pleading_face','🥺'],['frowning','😦'],['anguished','😧'],['fearful','😨'],
    ['cold_sweat','😰'],['disappointed_relieved','😥'],['cry','😢'],['sob','😭'],['scream','😱'],['confounded','😖'],
    ['persevere','😣'],['disappointed','😞'],['sweat','😓'],['weary','😩'],['tired_face','😫'],['yawning_face','🥱'],
    ['triumph','😤'],['rage','😡'],['angry','😠'],['cursing_face','🤬'],['smiling_imp','😈'],['imp','👿'],
    ['skull','💀'],['skull_crossbones','☠️'],['poop','💩'],['clown','🤡'],['ghost','👻'],['alien','👽'],['robot','🤖'],
    ['wave','👋'],['raised_hand','✋'],['ok_hand','👌'],['pinched_fingers','🤌'],['v','✌️'],['crossed_fingers','🤞'],
    ['love_you_gesture','🤟'],['metal','🤘'],['call_me','🤙'],['point_left','👈'],['point_right','👉'],['point_up_2','👆'],
    ['point_down','👇'],['thumbsup','👍'],['thumbsdown','👎'],['fist','✊'],['punch','👊'],['clap','👏'],
    ['raised_hands','🙌'],['open_hands','👐'],['handshake','🤝'],['pray','🙏'],['muscle','💪'],['eyes','👀'],['eye','👁️'],
    ['brain','🧠'],['tongue','👅'],['lips','👄'],['baby','👶'],['child','🧒'],['adult','🧑'],['older_adult','🧓'],
    ['detective','🕵️'],['guard','💂'],['ninja','🥷'],['mage','🧙'],['fairy','🧚'],['vampire','🧛'],['zombie','🧟'],
  ],
  'Nature': [
    ['dog','🐶'],['cat','🐱'],['mouse','🐭'],['hamster','🐹'],['rabbit','🐰'],['fox','🦊'],['bear','🐻'],['panda_face','🐼'],
    ['koala','🐨'],['tiger','🐯'],['lion_face','🦁'],['cow','🐮'],['pig','🐷'],['frog','🐸'],['monkey_face','🐵'],
    ['chicken','🐔'],['penguin','🐧'],['bird','🐦'],['baby_chick','🐤'],['duck','🦆'],['eagle','🦅'],['owl','🦉'],
    ['bat','🦇'],['wolf','🐺'],['boar','🐗'],['horse','🐴'],['unicorn','🦄'],['bee','🐝'],['bug','🐛'],['butterfly','🦋'],
    ['snail','🐌'],['worm','🪱'],['ladybug','🐞'],['ant','🐜'],['spider','🕷️'],['scorpion','🦂'],['turtle','🐢'],
    ['snake','🐍'],['lizard','🦎'],['t_rex','🦖'],['octopus','🐙'],['squid','🦑'],['shrimp','🦐'],['crab','🦀'],
    ['blowfish','🐡'],['tropical_fish','🐠'],['fish','🐟'],['dolphin','🐬'],['whale','🐳'],['shark','🦈'],
    ['crocodile','🐊'],['gorilla','🦍'],['elephant','🐘'],['camel','🐫'],['giraffe','🦒'],['kangaroo','🦘'],
    ['sunflower','🌻'],['rose','🌹'],['tulip','🌷'],['blossom','🌼'],['cherry_blossom','🌸'],['four_leaf_clover','🍀'],
    ['evergreen_tree','🌲'],['palm_tree','🌴'],['cactus','🌵'],['mushroom','🍄'],['earth_americas','🌎'],
    ['full_moon','🌕'],['crescent_moon','🌙'],['star','⭐'],['star2','🌟'],['sparkles','✨'],['zap','⚡'],
    ['fire','🔥'],['boom','💥'],['comet','☄️'],['sunny','☀️'],['cloud','☁️'],['rainbow','🌈'],['snowflake','❄️'],
    ['ocean','🌊'],['droplet','💧'],['tornado','🌪️'],
  ],
  'Food': [
    ['apple','🍎'],['pear','🍐'],['orange','🍊'],['lemon','🍋'],['banana','🍌'],['watermelon','🍉'],['grapes','🍇'],
    ['strawberry','🍓'],['blueberries','🫐'],['melon','🍈'],['cherries','🍒'],['peach','🍑'],['mango','🥭'],['pineapple','🍍'],
    ['coconut','🥥'],['kiwi','🥝'],['tomato','🍅'],['eggplant','🍆'],['avocado','🥑'],['broccoli','🥦'],['corn','🌽'],
    ['hot_pepper','🌶️'],['carrot','🥕'],['potato','🥔'],['croissant','🥐'],['bread','🍞'],['pretzel','🥨'],['cheese','🧀'],
    ['egg','🥚'],['bacon','🥓'],['pancakes','🥞'],['waffle','🧇'],['fries','🍟'],['hamburger','🍔'],['hotdog','🌭'],
    ['pizza','🍕'],['sandwich','🥪'],['taco','🌮'],['burrito','🌯'],['ramen','🍜'],['spaghetti','🍝'],['sushi','🍣'],
    ['bento','🍱'],['dumpling','🥟'],['fried_shrimp','🍤'],['rice','🍚'],['curry','🍛'],['oden','🍢'],['dango','🍡'],
    ['shaved_ice','🍧'],['ice_cream','🍨'],['icecream','🍦'],['doughnut','🍩'],['cookie','🍪'],['cake','🍰'],
    ['birthday','🎂'],['cupcake','🧁'],['pie','🥧'],['chocolate_bar','🍫'],['candy','🍬'],['lollipop','🍭'],
    ['popcorn','🍿'],['coffee','☕'],['tea','🍵'],['milk','🥛'],['beer','🍺'],['beers','🍻'],['wine_glass','🍷'],
    ['cocktail','🍸'],['tropical_drink','🍹'],['champagne','🍾'],['cup_with_straw','🥤'],['bubble_tea','🧋'],
  ],
  'Activities': [
    ['soccer','⚽'],['basketball','🏀'],['football','🏈'],['baseball','⚾'],['softball','🥎'],['tennis','🎾'],
    ['volleyball','🏐'],['rugby_football','🏉'],['8ball','🎱'],['ping_pong','🏓'],['badminton','🏸'],['goal','🥅'],
    ['golf','⛳'],['bow_and_arrow','🏹'],['fishing_pole_and_fish','🎣'],['boxing_glove','🥊'],['martial_arts_uniform','🥋'],
    ['ski','🎿'],['sled','🛷'],['skateboard','🛹'],['medal','🏅'],['trophy','🏆'],['first_place','🥇'],
    ['second_place','🥈'],['third_place','🥉'],['dart','🎯'],['yo_yo','🪀'],['kite','🪁'],['gun','🔫'],
    ['video_game','🎮'],['joystick','🕹️'],['game_die','🎲'],['chess_pawn','♟️'],['jigsaw','🧩'],['teddy_bear','🧸'],
    ['spades','♠️'],['hearts','♥️'],['diamonds','♦️'],['clubs','♣️'],['black_joker','🃏'],['mahjong','🀄'],
    ['performing_arts','🎭'],['art','🎨'],['thread','🧵'],['yarn','🧶'],['musical_note','🎵'],['notes','🎶'],
    ['microphone','🎤'],['headphones','🎧'],['saxophone','🎷'],['guitar','🎸'],['musical_keyboard','🎹'],
    ['trumpet','🎺'],['violin','🎻'],['drum','🥁'],['clapper','🎬'],['ticket','🎫'],['circus_tent','🎪'],
  ],
  'Objects': [
    ['watch','⌚'],['iphone','📱'],['computer','💻'],['keyboard','⌨️'],['desktop','🖥️'],['printer','🖨️'],
    ['mouse_three_button','🖱️'],['cd','💿'],['floppy_disk','💾'],['camera','📷'],['video_camera','📹'],['movie_camera','🎥'],
    ['tv','📺'],['radio','📻'],['alarm_clock','⏰'],['hourglass','⌛'],['battery','🔋'],['electric_plug','🔌'],
    ['bulb','💡'],['flashlight','🔦'],['candle','🕯️'],['wastebasket','🗑️'],['oil','🛢️'],['money_with_wings','💸'],
    ['dollar','💵'],['coin','🪙'],['moneybag','💰'],['credit_card','💳'],['gem','💎'],['scales','⚖️'],
    ['wrench','🔧'],['hammer','🔨'],['tools','🛠️'],['pick','⛏️'],['nut_and_bolt','🔩'],['gear','⚙️'],
    ['chains','⛓️'],['magnet','🧲'],['bomb','💣'],['axe','🪓'],['knife','🔪'],['dagger','🗡️'],
    ['crossed_swords','⚔️'],['shield','🛡️'],['cigarette','🚬'],['coffin','⚰️'],['crystal_ball','🔮'],
    ['telescope','🔭'],['microscope','🔬'],['pill','💊'],['syringe','💉'],['thermometer','🌡️'],['toilet','🚽'],
    ['key','🔑'],['door','🚪'],['chair','🪑'],['bed','🛏️'],['gift','🎁'],['balloon','🎈'],['tada','🎉'],
    ['confetti_ball','🎊'],['envelope','✉️'],['email','📧'],['package','📦'],['label','🏷️'],['mailbox','📫'],
    ['pencil','📝'],['briefcase','💼'],['file_folder','📁'],['calendar','📆'],['chart_with_upwards_trend','📈'],
    ['clipboard','📋'],['pushpin','📌'],['paperclip','📎'],['scissors','✂️'],['lock','🔒'],['unlock','🔓'],
    ['books','📚'],['book','📖'],['newspaper','📰'],['loudspeaker','📢'],['bell','🔔'],['mega','📣'],
  ],
  'Symbols': [
    ['heart','❤️'],['orange_heart','🧡'],['yellow_heart','💛'],['green_heart','💚'],['blue_heart','💙'],
    ['purple_heart','💜'],['black_heart','🖤'],['white_heart','🤍'],['brown_heart','🤎'],['broken_heart','💔'],
    ['heart_exclamation','❣️'],['two_hearts','💕'],['revolving_hearts','💞'],['heartbeat','💓'],['heartpulse','💗'],
    ['sparkling_heart','💖'],['cupid','💘'],['gift_heart','💝'],['peace','☮️'],['cross','✝️'],['star_of_david','✡️'],
    ['yin_yang','☯️'],['om_symbol','🕉️'],['warning','⚠️'],['radioactive','☢️'],['biohazard','☣️'],['no_entry','⛔'],
    ['no_entry_sign','🚫'],['100','💯'],['anger','💢'],['exclamation','❗'],['question','❓'],['bangbang','‼️'],
    ['interrobang','⁉️'],['o','⭕'],['x','❌'],['white_check_mark','✅'],['ballot_box_with_check','☑️'],
    ['heavy_check_mark','✔️'],['heavy_plus_sign','➕'],['heavy_minus_sign','➖'],['heavy_division_sign','➗'],
    ['infinity','♾️'],['recycle','♻️'],['trident','🔱'],['beginner','🔰'],['zzz','💤'],['sos','🆘'],
    ['new','🆕'],['free','🆓'],['up','🆙'],['cool','🆒'],['ok','🆗'],['ab','🆎'],['cl','🆑'],
    ['arrow_right','➡️'],['arrow_left','⬅️'],['arrow_up','⬆️'],['arrow_down','⬇️'],['arrows_counterclockwise','🔄'],
    ['musical_notes','🎼'],['wavy_dash','〰️'],['currency_exchange','💱'],['copyright','©️'],['registered','®️'],['tm','™️'],
  ],
  'Flags': [
    ['checkered_flag','🏁'],['triangular_flag_on_post','🚩'],['crossed_flags','🎌'],['black_flag','🏴'],
    ['white_flag','🏳️'],['rainbow_flag','🏳️‍🌈'],['pirate_flag','🏴‍☠️'],['flag_us','🇺🇸'],['flag_gb','🇬🇧'],
    ['flag_ca','🇨🇦'],['flag_de','🇩🇪'],['flag_fr','🇫🇷'],['flag_jp','🇯🇵'],['flag_kr','🇰🇷'],['flag_br','🇧🇷'],
    ['flag_mx','🇲🇽'],['flag_au','🇦🇺'],['flag_in','🇮🇳'],['flag_ua','🇺🇦'],['flag_eu','🇪🇺'],
  ],
};
DC.EMOJI_BY_NAME = {};
DC.EMOJI_FLAT = [];
for (const [cat, list] of Object.entries(DC.EMOJI)) for (const [name, ch] of list) {
  DC.EMOJI_BY_NAME[name] = ch; DC.EMOJI_FLAT.push({ name, ch, cat });
}
DC.QUICK_REACTIONS = ['👍','❤️','😂','😮','😢','🎉'];

/* built-in "GIF" picker set (SVG data-URI animations so it works offline) */
DC.GIFS = (() => {
  const mk = (label, bg, emoji) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${bg}"/><text x="160" y="105" font-size="64" text-anchor="middle">${emoji}</text><text x="160" y="170" font-size="20" fill="#fff" text-anchor="middle" font-family="sans-serif" font-weight="bold">${label}<animate attributeName="opacity" values="1;.3;1" dur="1s" repeatCount="indefinite"/></text></svg>`;
    return { label, url: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg) };
  };
  return [
    mk('excited','#5865f2','🎉'), mk('lol','#eb459f','😂'), mk('hello','#3ba55d','👋'),
    mk('sad','#4e5058','😭'), mk('deal with it','#111','😎'), mk('rage','#ed4245','😡'),
    mk('thinking','#faa61a','🤔'), mk('dance','#8547c6','🕺'), mk('cat vibes','#00a8fc','🐱'),
    mk('fire','#f0b232','🔥'), mk('facepalm','#757e8a','🤦'), mk('heart','#ed4245','❤️'),
    mk('shrug','#5865f2','🤷'), mk('popcorn','#b845c1','🍿'), mk('sleep','#23272a','😴'),
    mk('this is fine','#e67e22','🔥🐶'),
  ];
})();

/* ---- SVG icons ---- */
DC.I = {
  hash: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M9.14 21.06l.62-3.06H5.7l.4-2h4.06l1.02-5H7.11l.4-2h4.07l.66-3.27a1 1 0 0 1 1.96.4L13.62 9h5.02l.66-3.27a1 1 0 1 1 1.96.4L20.68 9H24l-.4 2h-3.72l-1.02 5h4.07l-.4 2h-4.07l-.62 3.06a1 1 0 0 1-1.96-.4L16.4 18h-5.03l-.62 3.06a1 1 0 1 1-1.96-.4l.35-.6zM12.2 11l-1.02 5h5.02l1.02-5H12.2z" transform="scale(.9)"/></svg>',
  volume: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M11.383 3.07904C11.009 2.92504 10.579 3.01004 10.293 3.29604L6 8.00204H3C2.45 8.00204 2 8.45304 2 9.00204V15.002C2 15.552 2.45 16.002 3 16.002H6L10.293 20.71C10.579 20.996 11.009 21.082 11.383 20.927C11.757 20.772 12 20.407 12 20.002V4.00204C12 3.59904 11.757 3.23204 11.383 3.07904ZM14 5.00195V7.00195C16.757 7.00195 19 9.24595 19 12.002C19 14.759 16.757 17.002 14 17.002V19.002C17.86 19.002 21 15.863 21 12.002C21 8.14295 17.86 5.00195 14 5.00195ZM14 9.00195C15.654 9.00195 17 10.349 17 12.002C17 13.657 15.654 15.002 14 15.002V13.002C14.551 13.002 15 12.553 15 12.002C15 11.451 14.551 11.002 14 11.002V9.00195Z"/></svg>',
  megaphone: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M3.9 8.26H2V15.2941H3.9V8.26Z"/><path fill="currentColor" d="M19.1 4V5.12659L4.85 8.26447V15.2941L8.65 16.1305V19.7647C8.65 20.9863 9.501 22 10.55 22H12.45C13.499 22 14.35 20.9863 14.35 19.7647V17.3853L19.1 18.4306V19.5572H21V4H19.1ZM12.45 19.7647H10.55V16.5482L12.45 16.9665V19.7647Z"/></svg>',
  people: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M14 8.00598C14 10.211 12.206 12.006 10 12.006C7.795 12.006 6 10.211 6 8.00598C6 5.80098 7.794 4.00598 10 4.00598C12.206 4.00598 14 5.80098 14 8.00598ZM2 19.006C2 15.473 5.29 13.006 10 13.006C14.711 13.006 18 15.473 18 19.006V20.006H2V19.006Z"/><path fill="currentColor" d="M14 8.00598C14 10.211 12.206 12.006 10 12.006C7.795 12.006 6 10.211 6 8.00598C6 5.80098 7.794 4.00598 10 4.00598C12.206 4.00598 14 5.80098 14 8.00598ZM2 19.006C2 15.473 5.29 13.006 10 13.006C14.711 13.006 18 15.473 18 19.006V20.006H2V19.006Z"/><path fill="currentColor" d="M20.0001 20.006H22.0001V19.006C22.0001 16.4433 20.2697 14.4415 17.5213 13.5352C19.0621 14.9127 20.0001 16.8059 20.0001 19.006V20.006Z"/><path fill="currentColor" d="M14.8834 11.9077C16.6657 11.5044 18.0001 9.9077 18.0001 8.00598C18.0001 5.96916 16.4693 4.28218 14.4971 4.0367C15.4322 5.09511 16.0001 6.48524 16.0001 8.00598C16.0001 9.44888 15.4889 10.7742 14.6378 11.8102C14.7203 11.8418 14.8022 11.8743 14.8834 11.9077Z"/></svg>',
  mic: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M14.99 11C14.99 12.66 13.66 14 12 14C10.34 14 9 12.66 9 11V5C9 3.34 10.34 2 12 2C13.66 2 15 3.34 15 5L14.99 11ZM12 16.1C14.76 16.1 17.3 14 17.3 11H19C19 14.42 16.28 17.24 13 17.72V21H11V17.72C7.72 17.23 5 14.41 5 11H6.7C6.7 14 9.24 16.1 12 16.1Z"/></svg>',
  micOff: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M6.7 11H5C5 12.19 5.34 13.3 5.9 14.28L7.13 13.05C6.86 12.43 6.7 11.74 6.7 11ZM9.01 11.085C9.015 11.1125 9.02 11.14 9.02 11.17L15 5.18V5C15 3.34 13.66 2 12 2C10.34 2 9 3.34 9 5V11C9 11.03 9.005 11.0575 9.01 11.085ZM11.7237 16.0927L10.9632 16.8531L10.2533 17.5688C10.4978 17.633 10.747 17.6839 11 17.72V22H13V17.72C16.28 17.23 19 14.41 19 11H17.3C17.3 14 14.76 16.1 12 16.1C11.9076 16.1 11.8155 16.0975 11.7237 16.0927ZM21 4.27L19.73 3L3 19.73L4.27 21L8.46 16.82L9.69 15.58L11.35 13.92L14.99 10.28L21 4.27Z"/></svg>',
  headphone: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2.00305C6.486 2.00305 2 6.48805 2 12.0031V20.0031C2 21.1071 2.895 22.0031 4 22.0031H6C7.104 22.0031 8 21.1071 8 20.0031V17.0031C8 15.8991 7.104 15.0031 6 15.0031H4V12.0031C4 7.59105 7.589 4.00305 12 4.00305C16.411 4.00305 20 7.59105 20 12.0031V15.0031H18C16.896 15.0031 16 15.8991 16 17.0031V20.0031C16 21.1071 16.896 22.0031 18 22.0031H20C21.104 22.0031 22 21.1071 22 20.0031V12.0031C22 6.48805 17.514 2.00305 12 2.00305Z"/></svg>',
  headphoneOff: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M21 4.27L19.73 3L3 19.73L4.27 21L21 4.27ZM6.815 12.0031H4V12.0031C4 7.59105 7.589 4.00305 12 4.00305C13.746 4.00305 15.36 4.56905 16.676 5.52405L18.107 4.09305C16.421 2.78705 14.305 2.00305 12 2.00305C6.486 2.00305 2 6.48805 2 12.0031V16.8181L6.815 12.0031ZM22 12.0031V20.0031C22 21.1071 21.104 22.0031 20 22.0031H18C16.896 22.0031 16 21.1071 16 20.0031V17.0031C16 15.8991 16.896 15.0031 18 15.0031H20V12.0031C20 11.2641 19.884 10.5561 19.694 9.88005L21.302 8.27205C21.748 9.42905 22 10.6851 22 12.0031Z"/></svg>',
  settings: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M19.738 10H22V14H19.739C19.498 14.931 19.1 15.798 18.565 16.564L20 18L18 20L16.565 18.564C15.797 19.099 14.932 19.498 14 19.738V22H10V19.738C9.069 19.498 8.203 19.099 7.436 18.564L6 20L4 18L5.436 16.564C4.901 15.799 4.502 14.932 4.262 14H2V10H4.262C4.502 9.068 4.9 8.202 5.436 7.436L4 6L6 4L7.436 5.436C8.202 4.9 9.068 4.502 10 4.262V2H14V4.261C14.932 4.502 15.797 4.9 16.565 5.435L18 3.999L20 5.999L18.564 7.436C19.099 8.202 19.498 9.069 19.738 10ZM12 16C14.2091 16 16 14.2091 16 12C16 9.79086 14.2091 8 12 8C9.79086 8 8 9.79086 8 12C8 14.2091 9.79086 16 12 16Z"/></svg>',
  pin: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M22 12L12.101 2.10101L10.686 3.51401L12.101 4.92901L7.15096 9.87801V9.88001L5.73596 8.46501L4.32196 9.87901L8.56596 14.122L2.90796 19.778L4.32196 21.192L9.97996 15.536L14.222 19.778L15.636 18.364L14.222 16.95L19.171 12H19.172L20.586 13.414L22 12Z"/></svg>',
  bell: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M18 9V14C18 15.657 19.344 17 21 17V18H3V17C4.656 17 6 15.657 6 14V9C6 5.686 8.686 3 12 3C15.314 3 18 5.686 18 9ZM11.9999 21C10.5239 21 9.24793 20.19 8.55493 19H15.4449C14.7519 20.19 13.4759 21 11.9999 21Z"/></svg>',
  inbox: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M19 3H4.99C3.88 3 3.01 3.89 3.01 5L3 19C3 20.1 3.88 21 4.99 21H19C20.1 21 21 20.1 21 19V5C21 3.89 20.1 3 19 3ZM19 15H15C15 16.66 13.65 18 12 18C10.35 18 9 16.66 9 15H4.99V5H19V15Z"/></svg>',
  help: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C6.486 2 2 6.487 2 12C2 17.515 6.486 22 12 22C17.514 22 22 17.515 22 12C22 6.487 17.514 2 12 2ZM12 18.25C11.31 18.25 10.75 17.691 10.75 17C10.75 16.31 11.31 15.75 12 15.75C12.69 15.75 13.25 16.31 13.25 17C13.25 17.691 12.69 18.25 12 18.25ZM13 13.875V15H11V12H12C13.104 12 14 11.103 14 10C14 8.896 13.104 8 12 8C10.896 8 10 8.896 10 10H8C8 7.795 9.795 6 12 6C14.205 6 16 7.795 16 10C16 11.861 14.723 13.429 13 13.875Z"/></svg>',
  members: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M14 8.00598C14 10.211 12.206 12.006 10 12.006C7.795 12.006 6 10.211 6 8.00598C6 5.80098 7.794 4.00598 10 4.00598C12.206 4.00598 14 5.80098 14 8.00598ZM2 19.006C2 15.473 5.29 13.006 10 13.006C14.711 13.006 18 15.473 18 19.006V20.006H2V19.006Z"/><path fill="currentColor" d="M20.0001 20.006H22.0001V19.006C22.0001 16.4433 20.2697 14.4415 17.5213 13.5352C19.0621 14.9127 20.0001 16.8059 20.0001 19.006V20.006Z"/><path fill="currentColor" d="M14.8834 11.9077C16.6657 11.5044 18.0001 9.9077 18.0001 8.00598C18.0001 5.96916 16.4693 4.28218 14.4971 4.0367C15.4322 5.09511 16.0001 6.48524 16.0001 8.00598C16.0001 9.44888 15.4889 10.7742 14.6378 11.8102C14.7203 11.8418 14.8022 11.8743 14.8834 11.9077Z"/></svg>',
  plus: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M20 11.1111H12.8889V4H11.1111V11.1111H4V12.8889H11.1111V20H12.8889V12.8889H20V11.1111Z"/></svg>',
  video: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M21.526 8.149C21.231 7.966 20.862 7.951 20.553 8.105L18 9.382V7C18 5.897 17.103 5 16 5H4C2.897 5 2 5.897 2 7V17C2 18.104 2.897 19 4 19H16C17.103 19 18 18.104 18 17V14.618L20.553 15.894C20.694 15.965 20.847 16 21 16C21.183 16 21.365 15.949 21.526 15.851C21.82 15.668 22 15.347 22 15V9C22 8.653 21.82 8.332 21.526 8.149Z"/></svg>',
  screen: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M2 4.5C2 3.397 2.897 2.5 4 2.5H20C21.103 2.5 22 3.397 22 4.5V15.5C22 16.604 21.103 17.5 20 17.5H13V19.5H17V21.5H7V19.5H11V17.5H4C2.897 17.5 2 16.604 2 15.5V4.5ZM13.2 14.3375V11.6C9.864 11.6 7.668 12.6625 6 15C6.672 11.6625 8.532 8.3375 13.2 7.6625V5L18 9.6625L13.2 14.3375Z"/></svg>',
  search: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M21.707 20.293L16.314 14.9C17.403 13.504 18 11.799 18 10C18 7.863 17.167 5.854 15.656 4.344C14.146 2.832 12.137 2 10 2C7.863 2 5.854 2.832 4.344 4.344C2.833 5.854 2 7.863 2 10C2 12.137 2.833 14.146 4.344 15.656C5.854 17.168 7.863 18 10 18C11.799 18 13.504 17.404 14.9 16.314L20.293 21.706L21.707 20.293ZM10 16C8.397 16 6.891 15.376 5.758 14.243C4.624 13.11 4 11.603 4 10C4 8.398 4.624 6.891 5.758 5.758C6.891 4.624 8.397 4 10 4C11.603 4 13.109 4.624 14.242 5.758C15.376 6.891 16 8.398 16 10C16 11.603 15.376 13.11 14.242 14.243C13.109 15.376 11.603 16 10 16Z"/></svg>',
  discord: '<svg width="28" height="20" viewBox="0 0 28 20"><path fill="currentColor" d="M23.0212 1.67671C21.3107 0.879656 19.5079 0.318797 17.6584 0C17.4062 0.461742 17.1749 0.934541 16.9708 1.4184C15.003 1.12145 12.9974 1.12145 11.0283 1.4184C10.819 0.934541 10.589 0.461744 10.3368 0.00546311C8.48074 0.324393 6.67795 0.885118 4.96746 1.68231C1.56727 6.77853 0.649666 11.7538 1.11108 16.652C3.10102 18.1418 5.3262 19.2743 7.69177 20C8.22338 19.2743 8.69519 18.4993 9.09812 17.691C8.32996 17.3997 7.58522 17.0424 6.87684 16.6135C7.06531 16.4762 7.24726 16.3387 7.42403 16.1847C11.5911 18.1749 16.408 18.1749 20.5763 16.1847C20.7531 16.3332 20.9351 16.4762 21.1171 16.6135C20.41 17.0369 19.6639 17.3997 18.8958 17.691C19.2987 18.4993 19.7705 19.2689 20.3021 19.9945C22.6677 19.2689 24.8929 18.1364 26.8828 16.6466H26.8893C27.43 10.9731 25.9665 6.04728 23.0212 1.67671ZM9.68041 13.6383C8.39754 13.6383 7.34085 12.4453 7.34085 10.994C7.34085 9.54272 8.37155 8.34973 9.68041 8.34973C10.9893 8.34973 12.0395 9.54272 12.0187 10.994C12.0187 12.4453 10.9828 13.6383 9.68041 13.6383ZM18.3161 13.6383C17.0332 13.6383 15.9765 12.4453 15.9765 10.994C15.9765 9.54272 17.0072 8.34973 18.3161 8.34973C19.6184 8.34973 20.6751 9.54272 20.6543 10.994C20.6543 12.4453 19.6249 13.6383 18.3161 13.6383Z"/></svg>',
  compass: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 10.9C11.39 10.9 10.9 11.39 10.9 12C10.9 12.61 11.39 13.1 12 13.1C12.61 13.1 13.1 12.61 13.1 12C13.1 11.39 12.61 10.9 12 10.9ZM12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM14.19 14.19L6 18L9.81 9.81L18 6L14.19 14.19Z"/></svg>',
  extLink: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7ZM5 5h5V3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-5h-2v5H5V5Z"/></svg>',
  nitro: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M15.06 6C18.61 6 21.5 8.68 21.5 12C21.5 15.31 18.61 18 15.06 18C13.19 18 11.5 17.25 10.32 16.06L11.79 14.68C12.63 15.5 13.78 16 15.06 16C17.5 16 19.5 14.2 19.5 12C19.5 9.79 17.5 8 15.06 8C13.78 8 12.63 8.5 11.79 9.31L10.32 7.93C11.5 6.74 13.19 6 15.06 6ZM2.5 8H8.5V10H2.5V8ZM4.5 11H9.5V13H4.5V11ZM3.5 14H8.5V16H3.5V14ZM15 10.5C15.83 10.5 16.5 11.17 16.5 12C16.5 12.83 15.83 13.5 15 13.5C14.17 13.5 13.5 12.83 13.5 12C13.5 11.17 14.17 10.5 15 10.5Z"/></svg>',
  edit: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M19.2929 9.8299L19.9409 9.18278C21.353 7.77064 21.353 5.47197 19.9409 4.05892C18.5287 2.64678 16.2292 2.64678 14.817 4.05892L14.1699 4.70694L19.2929 9.8299ZM12.8962 5.97688L5.18469 13.6906L10.3085 18.813L18.0201 11.0992L12.8962 5.97688ZM4.11851 20.9704L8.75906 19.8112L4.18692 15.239L3.02678 19.8796C2.95028 20.1856 3.04028 20.5105 3.26349 20.7337C3.48669 20.9569 3.8116 21.046 4.11851 20.9704Z"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M15 3.999V2H9V3.999H3V5.999H21V3.999H15ZM5 6.99902V18.999C5 20.101 5.897 20.999 7 20.999H17C18.103 20.999 19 20.101 19 18.999V6.99902H5ZM11 17H9V11H11V17ZM15 17H13V11H15V17Z"/></svg>',
  reply: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M10 8.26667V4L3 11.4667L10 18.9333V14.56C15 14.56 18.5 16.2667 21 20C20 14.6667 17 9.33333 10 8.26667Z"/></svg>',
  emoji: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C6.477 2 2 6.477 2 12C2 17.522 6.477 22 12 22C17.523 22 22 17.522 22 12C22 6.477 17.523 2 12 2ZM8 6.938C9.036 6.938 9.875 7.777 9.875 8.812C9.875 9.848 9.036 10.688 8 10.688C6.964 10.688 6.125 9.848 6.125 8.812C6.125 7.777 6.964 6.938 8 6.938ZM12 17.5C8.5 17.5 6.5 14.5 6.5 13.5H17.5C17.5 14.5 15.5 17.5 12 17.5ZM16 10.688C14.964 10.688 14.125 9.848 14.125 8.812C14.125 7.777 14.964 6.938 16 6.938C17.036 6.938 17.875 7.777 17.875 8.812C17.875 9.848 17.036 10.688 16 10.688Z"/></svg>',
  gift: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M16.886 7.999H20C21.104 7.999 22 8.896 22 9.999V11.999H2V9.999C2 8.896 2.897 7.999 4 7.999H7.114C6.663 7.764 6.236 7.477 5.879 7.121C4.709 5.951 4.709 4.048 5.879 2.879C7.012 1.746 8.986 1.746 10.121 2.877C11.758 4.514 11.979 7.595 11.998 7.941C11.9991 7.9525 11.9966 7.96279 11.9941 7.97304C11.992 7.98151 11.99 7.98995 11.99 7.999H12.01C12.01 7.98986 12.0079 7.98134 12.0058 7.97287C12.0033 7.96282 12.0009 7.95286 12.002 7.942C12.021 7.596 12.242 4.515 13.879 2.878C15.014 1.745 16.988 1.746 18.121 2.878C19.29 4.049 19.29 5.952 18.121 7.121C17.764 7.477 17.337 7.764 16.886 7.999ZM7.293 5.707C6.903 5.317 6.903 4.683 7.293 4.293C7.481 4.104 7.732 4 8 4C8.268 4 8.519 4.104 8.707 4.293C9.297 4.882 9.641 5.94 9.825 6.822C8.945 6.639 7.879 6.293 7.293 5.707ZM14.174 6.824C14.359 5.941 14.702 4.883 15.293 4.293C15.481 4.104 15.732 4 16 4C16.268 4 16.519 4.104 16.706 4.292C17.096 4.683 17.097 5.317 16.707 5.707C16.116 6.297 15.057 6.642 14.174 6.824ZM3 13.999V19.999C3 21.102 3.897 21.999 5 21.999H11V13.999H3ZM13 13.999V21.999H19C20.104 21.999 21 21.102 21 19.999V13.999H13Z"/></svg>',
  attach: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2.00098C6.486 2.00098 2 6.48698 2 12.001C2 17.515 6.486 22.001 12 22.001C17.514 22.001 22 17.515 22 12.001C22 6.48698 17.514 2.00098 12 2.00098ZM17 13.001H13V17.001H11V13.001H7V11.001H11V7.00098H13V11.001H17V13.001Z"/></svg>',
  x: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z"/></svg>',
  crown: '<svg width="14" height="14" viewBox="0 0 16 16"><path fill="currentColor" d="M13.6572 5.42868C13.8879 5.29002 14.1806 5.30402 14.3973 5.46468C14.6133 5.62602 14.7119 5.90068 14.6473 6.16202L13.3139 11.4954C13.2393 11.7927 12.9726 12.0007 12.6666 12.0007H3.33325C3.02725 12.0007 2.76058 11.792 2.68592 11.4954L1.35258 6.16202C1.28792 5.90068 1.38658 5.62602 1.60258 5.46468C1.81992 5.30468 2.11192 5.29068 2.34325 5.42868L5.13192 7.10202L7.44592 3.63068C7.68992 3.26068 8.30992 3.26068 8.55392 3.63068L10.8679 7.10202L13.6572 5.42868ZM2.66667 12.6673H13.3333V14.0007H2.66667V12.6673Z"/></svg>',
  play: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14Z"/></svg>',
  folder: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M20 6H12L10.59 4.59C10.21 4.21 9.7 4 9.17 4H4C2.9 4 2.01 4.9 2.01 6L2 18C2 19.1 2.9 20 4 20H20C21.1 20 22 19.1 22 18V8C22 6.9 21.1 6 20 6Z"/></svg>',
  pause: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M7 4h4v16H7zM13 4h4v16h-4z"/></svg>',
  boost: '<svg width="16" height="16" viewBox="0 0 8 12"><path d="M4 0L0 4V8L4 12L8 8V4L4 0ZM7 7.59L4 10.59L1 7.59V4.41L4 1.41L7 4.41V7.59Z" fill="currentColor"/><path d="M2 4.83V7.17L4 9.17L6 7.17V4.83L4 2.83L2 4.83Z" fill="currentColor"/></svg>',
  verified: '<svg width="16" height="16" viewBox="0 0 16 15.2"><path d="M7.4,11.17,4,8.62,5,7.26l2,1.53L10.64,4l1.36,1Z" fill="#fff"/><path fill="#23a559" d="M16,7.6a2.9,2.9,0,0,0-1.77-2.53,2.83,2.83,0,0,0-.53-3,2.9,2.9,0,0,0-3-.53,2.87,2.87,0,0,0-5.06,0,2.83,2.83,0,0,0-3,.53,2.9,2.9,0,0,0-.53,3A2.87,2.87,0,0,0,0,7.6,2.9,2.9,0,0,0,1.77,10.13a2.83,2.83,0,0,0,.53,3,2.9,2.9,0,0,0,3,.53,2.87,2.87,0,0,0,5.06,0,2.83,2.83,0,0,0,3-.53,2.9,2.9,0,0,0,.53-3A2.87,2.87,0,0,0,16,7.6ZM7.4,11.17,4,8.62,5,7.26l2,1.53L10.64,4l1.36,1Z"/></svg>',
  chevron: '<svg width="12" height="12" viewBox="0 0 24 24"><path fill="currentColor" d="M16.59 8.59004L12 13.17L7.41 8.59004L6 10L12 16L18 10L16.59 8.59004Z"/></svg>',
  lock: '<svg width="12" height="12" viewBox="0 0 24 24"><path fill="currentColor" d="M17 11V7C17 4.243 14.756 2 12 2C9.242 2 7 4.243 7 7V11C5.897 11 5 11.896 5 13V20C5 21.103 5.897 22 7 22H17C18.103 22 19 21.103 19 20V13C19 11.896 18.103 11 17 11ZM12 18C11.172 18 10.5 17.328 10.5 16.5C10.5 15.672 11.172 15 12 15C12.828 15 13.5 15.672 13.5 16.5C13.5 17.328 12.828 18 12 18ZM15 11H9V7C9 5.346 10.346 4 12 4C13.654 4 15 5.346 15 7V11Z"/></svg>',
  phone: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M6.62 10.79c1.44 2.83 3.76 5.15 6.59 6.59l2.2-2.2c.28-.28.67-.36 1.02-.25 1.12.37 2.32.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1C10.61 21 3 13.39 3 4c0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg>',
  phoneEnd: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08c-.18-.17-.29-.42-.29-.7 0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.7l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.1-.7-.28-.79-.73-1.68-1.36-2.66-1.85-.33-.16-.56-.51-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z"/></svg>',
  camera: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M9 3L7.17 5H4C2.9 5 2 5.9 2 7V19C2 20.1 2.9 21 4 21H20C21.1 21 22 20.1 22 19V7C22 5.9 21.1 5 20 5H16.83L15 3H9ZM12 18C9.24 18 7 15.76 7 13C7 10.24 9.24 8 12 8C14.76 8 17 10.24 17 13C17 15.76 14.76 18 12 18ZM12 16C13.66 16 15 14.66 15 13C15 11.34 13.66 10 12 10C10.34 10 9 11.34 9 13C9 14.66 10.34 16 12 16Z"/></svg>',
  kebab: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M12 7.5C13.1 7.5 14 6.6 14 5.5C14 4.4 13.1 3.5 12 3.5C10.9 3.5 10 4.4 10 5.5C10 6.6 10.9 7.5 12 7.5ZM12 10C10.9 10 10 10.9 10 12C10 13.1 10.9 14 12 14C13.1 14 14 13.1 14 12C14 10.9 13.1 10 12 10ZM12 16.5C10.9 16.5 10 17.4 10 18.5C10 19.6 10.9 20.5 12 20.5C13.1 20.5 14 19.6 14 18.5C14 17.4 13.1 16.5 12 16.5Z"/></svg>',
  chat: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M4.79805 3C3.80445 3 2.99805 3.8055 2.99805 4.8V15.6C2.99805 16.5936 3.80445 17.4 4.79805 17.4H7.49805V21L11.098 17.4H19.198C20.1925 17.4 20.998 16.5936 20.998 15.6V4.8C20.998 3.8055 20.1925 3 19.198 3H4.79805Z"/></svg>',
  check: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M8.99991 16.17L4.82991 12L3.40991 13.41L8.99991 19L20.9999 7.00003L19.5899 5.59003L8.99991 16.17Z"/></svg>',
  file: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M14 2H6C4.9 2 4 2.9 4 4V20C4 21.1 4.9 22 6 22H18C19.1 22 20 21.1 20 20V8L14 2ZM13 9V3.5L18.5 9H13Z"/></svg>',
  gem: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M6 3H18L22 9L12 21L2 9L6 3ZM8.2 5L5.6 8.9L12 17.6L18.4 8.9L15.8 5H8.2Z"/><path fill="currentColor" d="M9 9L12 15L15 9H9Z"/></svg>',
  rocket: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C12 2 17 3.5 17 10.5C17 13.2 16.2 15.2 15.3 16.5H8.7C7.8 15.2 7 13.2 7 10.5C7 3.5 12 2 12 2ZM12 10C12.83 10 13.5 9.33 13.5 8.5C13.5 7.67 12.83 7 12 7C11.17 7 10.5 7.67 10.5 8.5C10.5 9.33 11.17 10 12 10ZM7.5 17.5L5.5 21.5L9.5 20.5L10 18H7.5ZM16.5 17.5H14L14.5 20.5L18.5 21.5L16.5 17.5Z"/></svg>',
  wrench: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M22.7 19L13.6 9.9C14.5 7.6 14 4.9 12.1 3C10.1 1 7.1 0.6 4.7 1.7L9 6L6 9L1.6 4.7C0.4 7.1 0.9 10.1 2.9 12.1C4.8 14 7.5 14.5 9.8 13.6L18.9 22.7C19.3 23.1 19.9 23.1 20.3 22.7L22.6 20.4C23.1 20 23.1 19.3 22.7 19Z"/></svg>',
  controller: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M7 6H17C20 6 22 8.5 22 11.5C22 14.5 20 17 17.5 17C16.3 17 15.2 16.5 14.5 15.6L14 15H10L9.6 15.6C8.8 16.5 7.7 17 6.5 17C4 17 2 14.5 2 11.5C2 8.5 4 6 7 6ZM6 9V11H4V13H6V15H8V13H10V11H8V9H6ZM18 9C17.17 9 16.5 9.67 16.5 10.5C16.5 11.33 17.17 12 18 12C18.83 12 19.5 11.33 19.5 10.5C19.5 9.67 18.83 9 18 9ZM15 12C14.17 12 13.5 12.67 13.5 13.5C13.5 14.33 14.17 15 15 15C15.83 15 16.5 14.33 16.5 13.5C16.5 12.67 15.83 12 15 12Z"/></svg>',
  cap: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 3L1 9L12 15L21 10.09V17H23V9L12 3ZM5 13.18V17.18C5 18.72 8.13 20 12 20C15.87 20 19 18.72 19 17.18V13.18L12 17L5 13.18Z"/></svg>',
  book: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M18 2H6C4.9 2 4 2.9 4 4V20C4 21.1 4.9 22 6 22H18C19.1 22 20 21.1 20 20V4C20 2.9 19.1 2 18 2ZM11 4H13V12L12 10.5L11 12V4Z"/></svg>',
  palette: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C6.49 2 2 6.49 2 12C2 17.51 6.49 22 12 22C13.1 22 14 21.1 14 20C14 19.5 13.82 19.04 13.5 18.68C13.19 18.32 13 17.86 13 17.35C13 16.25 13.9 15.35 15 15.35H17.4C20.49 15.35 23 12.84 23 9.75C23 5.47 18.06 2 12 2ZM6.5 12C5.67 12 5 11.33 5 10.5C5 9.67 5.67 9 6.5 9C7.33 9 8 9.67 8 10.5C8 11.33 7.33 12 6.5 12ZM9.5 8C8.67 8 8 7.33 8 6.5C8 5.67 8.67 5 9.5 5C10.33 5 11 5.67 11 6.5C11 7.33 10.33 8 9.5 8ZM14.5 8C13.67 8 13 7.33 13 6.5C13 5.67 13.67 5 14.5 5C15.33 5 16 5.67 16 6.5C16 7.33 15.33 8 14.5 8ZM17.5 12C16.67 12 16 11.33 16 10.5C16 9.67 16.67 9 17.5 9C18.33 9 19 9.67 19 10.5C19 11.33 18.33 12 17.5 12Z"/></svg>',
  globe: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM19.93 11H16.97C16.86 8.61 16.28 6.42 15.35 4.74C17.79 5.85 19.58 8.2 19.93 11ZM12 4C13.03 5.39 13.83 7.87 13.94 11H10.06C10.17 7.87 10.97 5.39 12 4ZM4.07 13H7.03C7.14 15.39 7.72 17.58 8.65 19.26C6.21 18.15 4.42 15.8 4.07 13ZM7.03 11H4.07C4.42 8.2 6.21 5.85 8.65 4.74C7.72 6.42 7.14 8.61 7.03 11ZM12 20C10.97 18.61 10.17 16.13 10.06 13H13.94C13.83 16.13 13.03 18.61 12 20ZM15.35 19.26C16.28 17.58 16.86 15.39 16.97 13H19.93C19.58 15.8 17.79 18.15 15.35 19.26Z"/></svg>',
  sparkle: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 1L14 7L20 9L14 11L12 17L10 11L4 9L10 7L12 1ZM19 13L20 16L23 17L20 18L19 21L18 18L15 17L18 16L19 13ZM6 16L6.75 18.25L9 19L6.75 19.75L6 22L5.25 19.75L3 19L5.25 18.25L6 16Z"/></svg>',
  moon: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M20 12.5C15.3 12.5 11.5 8.7 11.5 4C11.5 3.1 11.64 2.26 11.9 1.5C6.86 2.05 3 6.32 3 11.5C3 17.02 7.48 21.5 13 21.5C18.18 21.5 22.45 17.64 23 12.6C22.24 12.86 21.4 12.5 20 12.5Z" transform="scale(.92)"/></svg>',
  ghost: '<svg width="64" height="64" viewBox="0 0 24 24"><path fill="currentColor" opacity=".5" d="M12 2C7.58 2 4 5.58 4 10V22L7 20L9.5 22L12 20L14.5 22L17 20L20 22V10C20 5.58 16.42 2 12 2ZM9 11.5C8.17 11.5 7.5 10.83 7.5 10C7.5 9.17 8.17 8.5 9 8.5C9.83 8.5 10.5 9.17 10.5 10C10.5 10.83 9.83 11.5 9 11.5ZM15 11.5C14.17 11.5 13.5 10.83 13.5 10C13.5 9.17 14.17 8.5 15 8.5C15.83 8.5 16.5 9.17 16.5 10C16.5 10.83 15.83 11.5 15 11.5Z"/></svg>',
  shield: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2L20 5V11C20 16 16.6 20.4 12 22C7.4 20.4 4 16 4 11V5L12 2ZM11 14.6L16.3 9.3L14.9 7.9L11 11.8L9.1 9.9L7.7 11.3L11 14.6Z"/></svg>',
  plug: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M16 7V3H14V7H10V3H8V7H6V13C6 15.79 7.91 18.14 10.5 18.87V22H13.5V18.87C16.09 18.14 18 15.79 18 13V7H16Z"/></svg>',
  home: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 3L2 12H5V21H10V15H14V21H19V12H22L12 3Z"/></svg>',
  upload: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M9 16H15V10H19L12 3L5 10H9V16ZM5 18H19V20H5V18Z"/></svg>',
  star: '<svg width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M12 17.27L18.18 21L16.54 13.97L22 9.24L14.81 8.62L12 2L9.19 8.62L2 9.24L7.45 13.97L5.82 21L12 17.27Z"/></svg>',
  menu: '<svg width="22" height="22" viewBox="0 0 24 24"><path fill="currentColor" d="M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z"/></svg>',
  robot: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C13.1 2 14 2.9 14 4C14 4.74 13.6 5.39 13 5.73V7H16C17.66 7 19 8.34 19 10V19C19 20.66 17.66 22 16 22H8C6.34 22 5 20.66 5 19V10C5 8.34 6.34 7 8 7H11V5.73C10.4 5.39 10 4.74 10 4C10 2.9 10.9 2 12 2ZM7.5 12C7.5 13.1 8.4 14 9.5 14C10.6 14 11.5 13.1 11.5 12C11.5 10.9 10.6 10 9.5 10C8.4 10 7.5 10.9 7.5 12ZM12.5 12C12.5 13.1 13.4 14 14.5 14C15.6 14 16.5 13.1 16.5 12C16.5 10.9 15.6 10 14.5 10C13.4 10 12.5 10.9 12.5 12ZM8 17V19H16V17H8ZM2 11H4V16H2C1.45 16 1 15.55 1 15V12C1 11.45 1.45 11 2 11ZM22 11C22.55 11 23 11.45 23 12V15C23 15.55 22.55 16 22 16H20V11H22Z"/></svg>',
  // Added so genuine UI chrome (nav rows, empty states, badges) never has to
  // fall back to a raw emoji glyph — emoji render as fixed multi-color
  // pictographs the app's CSS/theme can't touch (color, sizing consistency,
  // dark/AMOLED contrast); an inline SVG with fill="currentColor" is a real
  // themeable icon like every other entry in this object.
  calendar: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M19 4H18V2H16V4H8V2H6V4H5C3.9 4 3 4.9 3 6V20C3 21.1 3.9 22 5 22H19C20.1 22 21 21.1 21 20V6C21 4.9 20.1 4 19 4ZM19 20H5V10H19V20ZM19 8H5V6H19V8Z"/></svg>',
  clock: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM13 12.41L16.71 16.12L15.29 17.54L11 13.24V6.99998H13V12.41Z"/></svg>',
  warning: '<svg width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2L1 21H23L12 2ZM13 18H11V16H13V18ZM13 14H11V9.99998H13V14Z"/></svg>',
  restricted: '<svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12C2 17.52 6.48 22 12 22C17.52 22 22 17.52 22 12C22 6.48 17.52 2 12 2ZM4 12C4 7.58 7.58 4 12 4C13.85 4 15.55 4.63 16.9 5.69L5.69 16.9C4.63 15.55 4 13.85 4 12ZM12 20C10.15 20 8.45 19.37 7.1 18.31L18.31 7.1C19.37 8.45 20 10.15 20 12C20 16.42 16.42 20 12 20Z"/></svg>',
  poll: '<svg width="18" height="18" viewBox="0 0 24 24"><path fill="currentColor" d="M4 9H8V21H4V9ZM10 3H14V21H10V3ZM16 13H20V21H16V13Z"/></svg>',
};
/* colored status dot for menus (pure CSS, no emoji) */
DC.dotIco = cls => `<span class="dot-ico ${cls}"></span>`;

/* render a display name with ^N color codes (e.g. "^1Red^2Green"). Returns safe HTML.
   Names with no codes just return the escaped text. */
DC.CQ_COLORS = ['#ffffff','#f23f43','#3ba55d','#faa61a','#00a8fc','#1abc9c','#eb459f','#ffffff','#ff7a1a','#b477ff'];
DC.colorName = name => {
  name = String(name ?? '');
  if (!name.includes('^')) return DC.esc(name);
  let out = '', color = null, i = 0;
  while (i < name.length) {
    const c = name[i];
    if (c === '^' && /[0-9]/.test(name[i + 1])) { color = DC.CQ_COLORS[+name[i + 1]]; i += 2; continue; }
    if (c === '^' && name[i + 1] === 'r') { color = null; i += 2; continue; }
    out += color ? `<span style="color:${color}">${DC.esc(c)}</span>` : DC.esc(c);
    i++;
  }
  return out;
};
/* plain-text version of a name (strips color codes) — for titles, previews, etc. */
DC.plainName = name => String(name ?? '').replace(/\^[0-9r]/g, '');

/* ---------------------------------------------------------------------------
   Voice-activity helper: dB-based level detection with fast attack + a
   hangover on release, shared by the local mic meter (voice.js) and remote
   peer "speaking" rings (rtc.js).
   Previously each caller rolled its own detector off getByteFrequencyData()
   averaged across ALL fft bins (most of which sit empty above speech's
   ~4-8kHz range, which drags the average down and makes quieter talkers
   under-register) compared against a threshold with no hold time at all —
   so the indicator would flicker off during completely normal micro-pauses
   or quieter trailing words instead of staying lit for the whole sentence.
   This instead measures actual RMS in dBFS off the waveform, and only drops
   back to "not speaking" after `holdMs` of sustained quiet. */
DC.makeSpeakingDetector = (analyser, { enterDb = -50, holdMs = 400 } = {}) => {
  const data = new Uint8Array(analyser.fftSize);
  let lastLoud = 0;
  return () => {
    analyser.getByteTimeDomainData(data);
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) { const s = (data[i] - 128) / 128; sumSq += s * s; }
    const db = 20 * Math.log10(Math.sqrt(sumSq / data.length) + 1e-8);
    const now = performance.now();
    if (db > enterDb) lastLoud = now;
    return { speaking: (now - lastLoud) < holdMs, db };
  };
};

/* render a reaction/emoji key: unicode passes through, :name: resolves to the custom image */
DC.emojiHtml = key => {
  const m = /^:([a-zA-Z0-9_]+):$/.exec(key);
  if (m) {
    for (const g of Object.values(DC.db.guilds)) {
      const ce = (g.emojis || []).find(e => e.name === m[1]);
      if (ce) return `<img class="custom-emoji" src="${ce.url}" alt="${DC.esc(key)}" title="${DC.esc(key)}">`;
    }
  }
  return DC.esc(key);
};