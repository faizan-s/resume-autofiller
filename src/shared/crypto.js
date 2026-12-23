// Encrypted backup: export the whole profile (and optionally the learned map, Q&A bank, application
// log) as one AES-GCM ciphertext blob, unlocked by a passphrase. PBKDF2 derives the key from the
// passphrase + a per-export random salt; the salt and IV travel with the blob. Nothing leaves the
// machine — this is a local file the user saves, never a network call.
(() => {
  const NS = (globalThis.RAF ??= {});

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const PBKDF2_ITERATIONS = 200000;

  const b64 = (buf) => {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  };
  const unb64 = (s) => {
    const bin = atob(String(s || ''));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  };

  async function deriveKey(passphrase, salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  // payload: any JSON-serializable object. Returns { v, salt, iv, data } all base64.
  async function encrypt(payload, passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(passphrase, salt);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(payload)));
    return { v: 1, alg: 'AES-GCM', iter: PBKDF2_ITERATIONS, salt: b64(salt), iv: b64(iv), data: b64(ct) };
  }

  // blob: the object encrypt() produced. Throws on a wrong passphrase (AES-GCM auth fails).
  async function decrypt(blob, passphrase) {
    if (!blob || !blob.data || !blob.salt || !blob.iv) throw new Error('malformed backup');
    const key = await deriveKey(passphrase, unb64(blob.salt));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, key, unb64(blob.data));
    return JSON.parse(dec.decode(pt));
  }

  NS.crypto = { encrypt, decrypt, PBKDF2_ITERATIONS };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();