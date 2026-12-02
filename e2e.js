/* End-to-end encryption for chats and groups (WebCrypto only, no outside code).
   Each device makes its own key pair (P-256); the private half never leaves the device (it can't even be read out of the
   browser), the public half is published (device_keys). A message gets a new random key; its words (and photo or voice note)
   are locked with it (AES-GCM), and that key is locked again for every device of everyone in the chat, with a one-off key pair
   (ECDH → HKDF → AES-GCM). The server stores only the locked parts. A device added later can't read what came before it.
   enc = { v: 1, epk, iv, ct, keys: { device id: iv + locked key }, miv? } (all base64). */
(() => {
  'use strict';
  const C = window.crypto && crypto.subtle, enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = buf => { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const EC = { name: 'ECDH', namedCurve: 'P-256' }, INFO = enc.encode('hustl-e2e-v1');
  let H = null, S = null, uid = null, me = null, state = 'off', keyCache = new Map();   // me: { device, priv, pub }; state: off | on | none (this browser can't) | missing (server can't)
  const opened = new Map();   // message id → { text, key } (so it is worked out once)

  async function wrapKey(priv, pubRaw, salt) {   // the shared secret of two keys, as an AES key
    const shared = await C.deriveBits({ name: 'ECDH', public: await C.importKey('raw', pubRaw, EC, false, []) }, priv, 256);
    const hk = await C.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return C.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  const rand = n => crypto.getRandomValues(new Uint8Array(n));

  /* ---------------- This device ---------------- */
  async function setUp(who) {
    me = null; state = 'off'; keyCache.clear(); opened.clear();
    if (!who || !C) { state = C ? 'off' : 'none'; return; }
    if (!H.store.usingIDB) { state = 'none'; return; }   // nowhere safe to keep a private key
    let saved = await H.store.get('e2e:' + who, null);
    if (uid !== who) return;
    if (!saved || !saved.priv || !saved.device || !saved.pub) {
      const pair = await C.generateKey(EC, false, ['deriveBits']);   // the private half can never be read out
      saved = { device: H.uuid(), priv: pair.privateKey, pub: b64(await C.exportKey('raw', pair.publicKey)) };
      await H.store.set('e2e:' + who, saved);
      if (!(await H.store.get('e2e:' + who, null))) { state = 'none'; return; }   // couldn't keep it
    }
    if (uid !== who) return;
    me = saved;
    const { error } = await S.client.rpc('device_key_save', { p_device: me.device, p_pub: me.pub });
    if (uid !== who) return;
    if (error && /key changed|not allowed/.test(error.message || '')) { await H.store.set('e2e:' + who, null); return setUp(who); }   // a new key needs a new device
    state = error ? (/could not find|unknown function/i.test(error.message || '') ? 'missing' : 'on') : 'on';   // (offline: try again next time; locking still works)
    dispatchEvent(new Event('hustl:e2e'));
  }
  async function forget(who) {   // signing out: this device's key goes, and so does its place on the server
    if (!who) return;
    const s = await H.store.get('e2e:' + who, null);
    if (s && s.device && S.client) await S.client.rpc('device_key_drop', { p_device: s.device }).then(() => {}, () => {});
  }

  /* ---------------- Keys of the people in a chat ---------------- */
  async function devicesOf(ids, fresh = false) {   // fresh: always ask (when locking, so a device added a moment ago isn't left out)
    const want = [...new Set(ids)], now = Date.now(), missing = want.filter(id => fresh || !(keyCache.get(id) && now - keyCache.get(id).at < 120000));
    if (missing.length) {
      const { data, error } = await S.client.from('device_keys').select('device_id,user_id,pub').in('user_id', missing);
      if (error) throw error;
      for (const id of missing) keyCache.set(id, { at: now, list: data.filter(d => d.user_id === id && /^[A-Za-z0-9+/]+={0,2}$/.test(d.pub)) });
    }
    return want.map(id => ({ id, list: keyCache.get(id).list }));
  }
  // Can a message to these people be locked? (everyone else has at least one device with a key)
  async function ready(ids) {
    if (state !== 'on' && state !== 'none') return false;
    try { return (await devicesOf(ids)).every(x => x.id === uid || x.list.length > 0); } catch { return false; }
  }

  /* ---------------- Locking and opening ---------------- */
  // text (and optionally the bytes of a file) for these people → { enc, file? } or null when it can't be locked for all of them.
  async function lock(text, ids, withFile = false) {
    if (!(await ready(ids))) return null;
    const devices = (await devicesOf(ids, true)).flatMap(x => x.list);
    if (!devices.length) return null;
    const raw = rand(32), key = await C.importKey('raw', raw, 'AES-GCM', false, ['encrypt']), iv = rand(12);
    const out = { v: 1, iv: b64(iv), ct: b64(await C.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify({ t: text || '' })))), keys: {} };
    const eph = await C.generateKey(EC, true, ['deriveBits']), epk = new Uint8Array(await C.exportKey('raw', eph.publicKey));
    out.epk = b64(epk);
    for (const d of devices) {
      const k = await wrapKey(eph.privateKey, unb64(d.pub), epk), wiv = rand(12), locked = new Uint8Array(await C.encrypt({ name: 'AES-GCM', iv: wiv }, k, raw));
      const both = new Uint8Array(12 + locked.length); both.set(wiv); both.set(locked, 12);
      out.keys[d.device_id] = b64(both);
    }
    if (withFile) out.miv = b64(rand(12));
    return { enc: out, key: b64(raw) };
  }
  // → { text, key } or null (not for this device, or damaged)
  async function open(id, e) {
    if (opened.has(id)) return opened.get(id);
    if (!me || !e || e.v !== 1 || !e.keys || typeof e.keys[me.device] !== 'string') return null;
    try {
      const both = unb64(e.keys[me.device]), epk = unb64(e.epk), k = await wrapKey(me.priv, epk, epk);
      const raw = await C.decrypt({ name: 'AES-GCM', iv: both.slice(0, 12) }, k, both.slice(12));
      const key = await C.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
      const body = JSON.parse(dec.decode(await C.decrypt({ name: 'AES-GCM', iv: unb64(e.iv) }, key, unb64(e.ct))));
      const r = { text: typeof body.t === 'string' ? body.t.slice(0, 4000) : '', key: b64(raw) };
      opened.set(id, r);
      return r;
    } catch { return null; }
  }
  // Every row of a list, opened where possible: body ← the words; locked ones that can't be read here say so.
  async function openAll(rows) {
    for (const r of rows) {
      if (!r || !r.enc) continue;
      const o = await open(r.id, r.enc);
      if (o) { r.body = o.text || null; r.mkey = o.key; r.miv = r.enc.miv || null; r.e2e = true; }
      else { r.body = null; r.e2e = true; r.unreadable = true; }
      delete r.enc;
    }
    return rows;
  }
  // The file of a message, locked with its key (the same key and iv always give the same bytes, so a retry matches).
  async function lockFile(keyB64, mivB64, bytes) {
    const key = await C.importKey('raw', unb64(keyB64), 'AES-GCM', false, ['encrypt']);
    return C.encrypt({ name: 'AES-GCM', iv: unb64(mivB64) }, key, bytes);
  }
  async function openFile(m, bytes) {
    const key = await C.importKey('raw', unb64(m.mkey), 'AES-GCM', false, ['decrypt']);
    return C.decrypt({ name: 'AES-GCM', iv: unb64(m.miv) }, key, bytes);
  }

  /* ---------------- A code to compare in person ---------------- */
  // The same 30 digits on both phones means nobody has slipped in a key of their own.
  async function code(a, b) {
    const all = (await devicesOf([a, b])).flatMap(x => x.list.map(d => `${x.id}:${d.pub}`)).sort();
    const h = new Uint8Array(await C.digest('SHA-256', enc.encode(all.join('\n'))));
    let digits = '';
    for (let i = 0; i < 30; i += 5) digits += String(((h[i] << 24 | h[i + 1] << 16 | h[i + 2] << 8 | h[i + 3]) >>> 0) % 100000).padStart(5, '0') + ' ';
    return { digits: digits.trim(), devices: all.length };
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    const onAuth = async s => { const now = s ? s.user.id : null; if (now === uid) return; const was = uid; uid = now; if (was && !now) await forget(was); try { await setUp(now); } catch (e) { console.warn('Hustl encryption not set up:', e && e.message); state = 'off'; } };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    addEventListener('online', () => { if (uid && state === 'on' && me) S.client.rpc('device_key_save', { p_device: me.device, p_pub: me.pub }).then(() => {}, () => {}); });
    onAuth(S.session);
  }
  async function leave() { if (uid) await forget(uid); }
  window.HustlE2E = { lock, lockFile, leave, open, openAll, openFile, ready, code, b64, get state() { return state; }, get device() { return me && me.device; }, refresh: () => keyCache.clear() };
  if (C) init();
})();
