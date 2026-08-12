/* ===== crypto.js — end-to-end encryption for 1:1 DMs =====
   ECDH (P-256) key agreement + AES-GCM. Private keys never leave this device
   (localStorage); public keys are published on the user record. A message
   encrypted here can only be read by the two participants' devices. */
(() => {
const subtle = window.crypto?.subtle;
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0)).buffer;

const sharedKeys = {};   // otherUserId -> Promise<CryptoKey>
let myPriv = null;       // CryptoKey

DC.e2e = {
  cache: {},             // msgId -> decrypted plaintext (or null on failure)
  available: false,      // encryption disabled — DMs are plaintext
  canEncryptWith() { return false; },
  sweepDM() {},

  async ensureKeys() {
    return; // disabled
    if (!subtle) return;
    const me = DC.me(); if (!me || me.bot) return;
    const lsKey = 'dcclone.keys.' + me.id;
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(lsKey)); } catch {}
    if (!stored) {
      const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
      stored = {
        priv: await subtle.exportKey('jwk', pair.privateKey),
        pub: await subtle.exportKey('jwk', pair.publicKey),
      };
      localStorage.setItem(lsKey, JSON.stringify(stored));
    }
    myPriv = await subtle.importKey('jwk', stored.priv, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
    // publish (or re-publish) public key on the shared user record
    const pubStr = JSON.stringify(stored.pub);
    if (JSON.stringify(me.pubKey || null) !== pubStr) { me.pubKey = stored.pub; DC.save(); }
  },

  canEncryptWith(other) {
    return !!(subtle && myPriv && other && other.pubKey && !other.bot);
  },

  _shared(other) {
    return sharedKeys[other.id] = sharedKeys[other.id] || (async () => {
      const theirPub = await subtle.importKey('jwk', other.pubKey, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      return subtle.deriveKey({ name: 'ECDH', public: theirPub }, myPriv,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    })();
  },

  async encrypt(other, text) {
    const key = await this._shared(other);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
    return { v: 1, iv: b64(iv), ct: b64(ct) };
  },

  async decrypt(other, enc) {
    const key = await this._shared(other);
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(unb64(enc.iv)) }, key, unb64(enc.ct));
    return new TextDecoder().decode(pt);
  },

  /* decrypt a DM message, cache result, patch its DOM node in place */
  hydrate(m, otherUser) {
    if (m.encPending) return m.content || '';
    if (m.id in this.cache) return this.cache[m.id];
    this.cache[m.id] = null; // in flight
    this.decrypt(otherUser, m.enc)
      .then(text => { this.cache[m.id] = text; })
      .catch(() => { this.cache[m.id] = false; })
      .finally(() => {
        const node = document.querySelector(`[data-msg-id="${m.id}"] .msg-body`);
        if (!node) return;
        const text = this.cache[m.id];
        if (text === false) node.innerHTML = `<span class="enc-tag">${DC.I.lock} Encrypted message — this device has no key for it</span>`;
        else if (typeof text === 'string') {
          node.innerHTML = DC.md(text) + ` <span class="enc-tag" title="End-to-end encrypted">${DC.I.lock}</span>`;
        }
      });
    return null;
  },

  preview(m) {
    if (m.encPending) return m.content || '';
    const t = this.cache[m.id];
    return typeof t === 'string' ? t : 'Encrypted message';
  },

  /* Encrypt-at-rest sweep: called when the user navigates away from a DM.
     Any of that DM's messages still sitting in plaintext (encPending) get
     encrypted so they're not readable in the backend while you're away. */
  async sweepDM(dmId) {
    if (!subtle || !myPriv) return;
    const dm = DC.db.dmChannels[dmId];
    if (!dm || dm.type !== 'dm') return;
    const otherId = dm.recipients.find(id => id !== DC.session.userId);
    const other = DC.db.users[otherId];
    if (!other || !this.canEncryptWith(other)) return;
    const list = DC.db.messages[dmId] || [];
    let changed = false;
    for (const m of list) {
      if (!m.encPending || m.enc || !m.content) continue;
      try {
        this.cache[m.id] = m.content;      // keep it readable locally
        m.enc = await this.encrypt(other, m.content);
        m.content = '';
        delete m.encPending;
        changed = true;
      } catch {}
    }
    if (changed) DC.save();
  },
};
})();
