/* ===== upload.js — file uploads via public CORS hosts, with fallbacks ===== */
(() => {
// tiny files inline as base64 (instant, no network); everything else is hosted
const INLINE_MAX = 96 * 1024;

// host outages used to be remembered as a permanent flag for the rest of the
// tab's session — one transient Catbox hiccup (rate limit, brief 5xx, a
// dropped connection on a big file) would silently blacklist it forever,
// and every upload after that quietly went to tmpfiles.org (a genuine
// temp/expiring host) instead, with zero indication anything had changed.
// Now a failure is only remembered for a short cooldown.
let deadUntil = {}; // host name -> timestamp
const isDead = name => deadUntil[name] && Date.now() < deadUntil[name];
const markDead = (name, ms = 45000) => { deadUntil[name] = Date.now() + ms; };

/* upload one file; resolves to { url, name, type, size, w, h } or null.
   onProgress(fraction) fires during the network upload. */
DC.uploadFile = async (file, onProgress) => {
  try {
    // Compress large images before upload: downscale very large dimensions and
    // re-encode. Uses high JPEG/WebP quality (0.9) so it stays sharp while cutting
    // size dramatically. PNGs with transparency and GIFs are left untouched.
    if (/^image\/(jpe?g|png|webp)$/.test(file.type) && file.size > 400 * 1024) {
      const compressed = await compressImage(file);
      if (compressed && compressed.size < file.size) file = compressed;
    }
    const meta = await probe(file);
    const finish = url => url ? { url, name: file.name, type: file.type, size: file.size, w: meta.w, h: meta.h } : null;

    if (file.size <= INLINE_MAX) { onProgress?.(1); return finish(await toDataURL(file)); }

  // permanent hosts only — catbox is retried once on its own before moving
  // on to anything else, since it's the one we actually want to succeed.
  for (const host of PERMANENT_HOSTS) {
    if (isDead(host.name)) continue;
    const attempts = host.name === 'catbox' ? 2 : 1;
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      try {
        const url = await host.upload(file, onProgress);
        if (url && /^https?:\/\//.test(url)) return finish(url);
        lastErr = new Error('no url in response');
      } catch (e) { lastErr = e; }
    }
    console.warn(`[upload] ${host.name} failed:`, lastErr && lastErr.message);
    markDead(host.name);
  }
  // Firebase Storage next — still a permanent host (your own project), tried
  // before ever touching a temp/expiring service. Its SDK isn't downloaded
  // until this exact moment (see DC.ensureFirebaseStorage in store.js) —
  // this is normally the first and only time DC.fstorage gets set.
  if (!isDead('firebase') && await DC.ensureFirebaseStorage?.()) {
    try { return finish(await firebaseUpload(file, onProgress)); }
    catch (e) {
      markDead('firebase');
      console.warn('[upload] firebase failed:', e && e.message);
      DC.toast?.(`Firebase Storage upload failed (${e && e.message || 'unknown error'}) — check that Storage rules in the Firebase console allow read/write.`, 'error');
    }
  }
  // last resort: inline if it's not enormous — still not a temp host
  if (file.size <= 8 * 1024 * 1024) { onProgress?.(1); return finish(await toDataURL(file)); }
  // Only NOW touch a genuinely temporary host, and say so explicitly — this
  // used to happen silently, which is exactly what "just use catbox, don't
  // silently fall back to a temp host" was about.
  if (!isDead('tmpfiles')) {
    try {
      const url = await TEMP_FALLBACK.upload(file, onProgress);
      if (url && /^https?:\/\//.test(url)) {
        DC.toast?.('Permanent hosts were unreachable — this file was uploaded to a TEMPORARY host and will expire in about an hour.', 'error');
        return finish(url);
      }
    } catch (e) { console.warn('[upload] tmpfiles failed:', e && e.message); }
  }
  DC.toast?.('All upload hosts are unreachable right now. Try a smaller file or again shortly.', 'error');
  return null;
  } catch (e) {
    // belt-and-suspenders: any unexpected throw anywhere above (a bad
    // canvas context, a rejected probe, etc.) used to leave the caller's
    // promise permanently pending — the upload chip in chat.js never got
    // a resolved/rejected result and just sat there saying "uploading"
    // forever. Now it always settles, even on a genuine bug here.
    console.warn('[upload] unexpected error:', e && e.message);
    DC.toast?.('Upload failed unexpectedly — removed.', 'error');
    return null;
  }
};

const PERMANENT_HOSTS = [
  {
    // catbox.moe: permanent hosting, ~200MB cap, no account needed.
    name: 'catbox',
    upload: (file, onProgress) => xhrUpload('https://catbox.moe/user/api.php', 'fileToUpload', file, onProgress, txt => {
      const url = txt.trim();
      // Catbox occasionally answers with an HTML error/interstitial page
      // instead of a plain URL (rate limit, maintenance, WAF challenge) —
      // treat that as a failure to retry/fall through instead of "succeeding"
      // with a broken link that then fails to embed.
      if (/^</.test(url) || !/^https?:\/\/files\.catbox\.moe\//.test(url)) return null;
      return url;
    }, { reqtype: 'fileupload' }),
  },
  {
    name: 'kappa',
    upload: (file, onProgress) => xhrUpload('https://kappa.lol/api/upload', 'file', file, onProgress, txt => {
      const j = JSON.parse(txt); return j.link || (j.id ? 'https://kappa.lol/' + j.id : null);
    }),
  },
];
const TEMP_FALLBACK = {
  name: 'tmpfiles',
  upload: (file, onProgress) => xhrUpload('https://tmpfiles.org/api/v1/upload', 'file', file, onProgress, txt => {
    const j = JSON.parse(txt);
    return j?.data?.url ? j.data.url.replace('tmpfiles.org/', 'tmpfiles.org/dl/') : null;
  }),
};

function xhrUpload(endpoint, field, file, onProgress, parse, extraFields) {
  return new Promise((res, rej) => {
    const fd = new FormData();
    if (extraFields) for (const k in extraFields) fd.append(k, extraFields[k]);
    fd.append(field, file, file.name || 'file');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', endpoint);
    // scale the timeout to file size instead of a flat 2 minutes — a 100MB+
    // file (which is the whole point of raising the cap) on a modest
    // connection can legitimately take several minutes, and the old flat
    // timeout would abort (and then blacklist the host) mid-transfer.
    xhr.timeout = Math.max(120000, Math.ceil(file.size / (256 * 1024)) * 1000); // ~256KB/s floor assumption
    // idle/stall guard: abort if no progress for a size-scaled grace period,
    // so a stalled connection doesn't hang the upload chip for minutes
    let lastProgress = Date.now();
    const graceMs = Math.max(15000, Math.ceil(file.size / (64 * 1024)) * 1000);
    const stallGuard = setInterval(() => {
      if (Date.now() - lastProgress > graceMs) {
        clearInterval(stallGuard);
        try { xhr.abort(); } catch {}
        rej(new Error('stalled — no progress for too long'));
      }
    }, 2000);
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) { lastProgress = Date.now(); onProgress?.(e.loaded / e.total); }
    };
    xhr.onload = () => {
      clearInterval(stallGuard);
      if (xhr.status < 200 || xhr.status >= 300) return rej(new Error('http ' + xhr.status));
      try { const url = parse(xhr.responseText); url ? res(url) : rej(new Error('no url in response')); }
      catch (e) { rej(e); }
    };
    xhr.onerror = () => { clearInterval(stallGuard); rej(new Error('network/CORS')); };
    xhr.ontimeout = () => { clearInterval(stallGuard); rej(new Error('timeout')); };
    xhr.send(fd);
  });
}

function firebaseUpload(file, onProgress) {
  return new Promise((res, rej) => {
    const uid = DC.session.userId || 'anon';
    const path = `uploads/${uid}/${Date.now()}_${(file.name || 'file').replace(/[^\w.\-]+/g, '_')}`;
    const ref = DC.fstorage.ref(path);
    const task = ref.put(file, { contentType: file.type || 'application/octet-stream' });
    // stall guard: only fires if there's been literally no progress for a
    // while, and the grace period scales with file size instead of a flat
    // 9 seconds — 9s was routinely killing legitimate large uploads that
    // were still transferring fine, just slowly.
    let last = Date.now();
    const graceMs = Math.max(9000, Math.ceil(file.size / (128 * 1024)) * 1000);
    const guard = setInterval(() => { if (Date.now() - last > graceMs) { clearInterval(guard); try { task.cancel(); } catch {} rej(new Error('stalled')); } }, 1000);
    task.on('state_changed',
      snap => { last = Date.now(); onProgress?.(snap.bytesTransferred / Math.max(1, snap.totalBytes)); },
      err => { clearInterval(guard); rej(err); },
      async () => {
        clearInterval(guard);
        try {
          const url = await ref.getDownloadURL();
          res(url);
        } catch (e) {
          // Upload itself succeeded (the file IS in the bucket) but minting
          // a download URL failed — almost always Storage security rules
          // denying read. Surfacing this distinctly instead of a generic
          // failure, since "the file uploaded fine but doesn't show" is
          // exactly this case and isn't fixable from client code — it needs
          // a Storage rules change in the Firebase console (e.g. `allow
          // read: if true;`, or scoped to signed-in users if this app uses
          // real Firebase Auth).
          rej(new Error('uploaded, but could not get a public URL (check Firebase Storage security rules): ' + e.message));
        }
      });
  });
}

/* downscale + re-encode an image at high quality. Preserves PNG transparency. */
function compressImage(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const MAX = 2560; // cap the long edge — plenty sharp, much smaller
      let { naturalWidth: w, naturalHeight: h } = img;
      const scale = Math.min(1, MAX / Math.max(w, h));
      w = Math.round(w * scale); h = Math.round(h * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) { resolve(null); return; }
      ctx.imageSmoothingQuality = 'high';
      try { ctx.drawImage(img, 0, 0, w, h); } catch { resolve(null); return; }
      const isPng = file.type === 'image/png';
      const type = isPng ? 'image/png' : 'image/jpeg';
      canvas.toBlob(blob => {
        if (!blob) return resolve(null);
        const name = file.name.replace(/\.\w+$/, isPng ? '.png' : '.jpg');
        resolve(new File([blob], name, { type }));
      }, type, 0.9);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function toDataURL(file) {
  return new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(''); r.readAsDataURL(file); });
}
function probe(file) {
  return new Promise(res => {
    try {
      const t = file.type || '';
      if (t.startsWith('image/')) {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { res({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(url); };
        img.onerror = () => { res({ w: null, h: null }); URL.revokeObjectURL(url); };
        img.src = url;
      } else if (t.startsWith('video/')) {
        const url = URL.createObjectURL(file);
        const v = document.createElement('video');
        v.preload = 'metadata';
        v.onloadedmetadata = () => { res({ w: v.videoWidth || null, h: v.videoHeight || null }); URL.revokeObjectURL(url); };
        v.onerror = () => { res({ w: null, h: null }); URL.revokeObjectURL(url); };
        v.src = url;
      } else res({ w: null, h: null });
    } catch { res({ w: null, h: null }); }
  });
}

/* generous cap — catbox.moe (primary host) accepts files up to ~200MB */
DC.uploadCapMB = () => 200;
})();
