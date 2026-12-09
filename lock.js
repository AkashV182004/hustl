/* Hustl — app lock. Two ways to unlock:
   - the device's own fingerprint, face or screen lock (WebAuthn platform authenticator): the passkey never leaves the
     device's secure hardware; we only keep its credential ID so we can ask the device to verify you;
   - a Hustl PIN (4 to 8 numbers), for phones and computers without that: only a PBKDF2 hash of it is kept (with a random salt).
     After 5 wrong tries it waits 30 seconds, then twice as long after each wrong try (up to 15 minutes), even after a reload.
   Forgot it? "Clear this phone" signs out and clears Hustl from this device; everything that synced comes back on sign-in.
   While the lock is on, notifications about chat messages don't show the words (sw.js reads a flag in the "app-flags" cache).

   Note: this is a privacy lock screen, not encryption. It stops someone who picks up your phone or laptop
   from opening your list, but the data itself is stored unencrypted in this browser's storage. */
(() => {
  'use strict';
  const KEY = 'hustl:lock';
  const ITER = 210000, PIN_RE = /^\d{4,8}$/, FREE_TRIES = 5, MAX_WAIT = 15 * 60e3;
  const root = document.documentElement;
  const $ = s => document.querySelector(s);
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const save = v => { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch {} tellWorker(); };
  const toast = (msg) => window.Hustl && window.Hustl.toast(msg);

  let cfg = load();            // { credId, after: seconds } or { pin: { salt, hash, iter }, after, fails, waitUntil }
  if (cfg && !cfg.credId && !(cfg.pin && cfg.pin.hash)) cfg = null;
  let hiddenAt = null;
  let busy = false, canPasskey = false;
  const usesPin = () => !!(cfg && cfg.pin);

  const els = {
    app: $('.app'), screen: $('#lockScreen'), unlock: $('#unlockBtn'), error: $('#lockError'), say: $('#lockScreenSay'),
    pinForm: $('#pinForm'), pinIn: $('#pinIn'), forgot: $('#lockForgot'), forget: $('#lockForget'), wipe: $('#lockWipe'), keep: $('#lockKeep'),
    toggle: $('#lockToggle'), note: $('#lockNote'), pinSet: $('#lockPinSet'), after: Array.from(document.querySelectorAll('[data-lock-after]')),
    dlg: $('#pinDlg'), dForm: $('#pinDlgForm'), dTitle: $('#pinTitle'), dSay: $('#pinSay'), dNew: $('#pinNew'), dNewLabel: $('#pinNewLabel'),
    dAgainRow: $('#pinAgainRow'), dAgain: $('#pinAgain'), dMsg: $('#pinMsg'), dCancel: $('#pinCancel'), dOk: $('#pinOk'),
  };

  // The service worker can't read localStorage: leave it a flag so notifications keep chat words private while locked.
  async function tellWorker() {
    try {
      const c = await caches.open('app-flags');
      if (load()) await c.put('./flags/lock', new Response('1')); else await c.delete('./flags/lock');
    } catch {}
  }

  // Open pop-ups would sit on top of the lock screen: put them away, and bring back the ones worth keeping
  // (a recovery code is shown only once; a ringing reminder; something being edited).
  const KEEP_OPEN = ['codeDlg', 'alarmDlg', 'taskEditDlg', 'alarmEditDlg', 'budgetDlg'];
  let putAway = [];
  function setLocked(on) {
    root.classList.toggle('locked', on);
    if (on) document.querySelectorAll('dialog[open]').forEach(d => { d.close(); if (KEEP_OPEN.includes(d.id)) putAway.push(d); });
    else { putAway.forEach(d => { if (!d.open) d.showModal(); }); putAway = []; }
    els.app.inert = on;
    if (on) {
      els.forget.hidden = true; els.forgot.hidden = false; els.error.textContent = '';
      els.pinForm.hidden = !usesPin(); els.pinIn.value = '';
      els.say.textContent = usesPin() ? 'Type your Hustl PIN to open your list.' : 'Use your fingerprint, face or device PIN to open your list.';
      showWait();
      setTimeout(() => (usesPin() ? els.pinIn : els.unlock).focus(), 50);
    }
  }

  async function supported() {
    try {
      return !!(window.PublicKeyCredential && window.isSecureContext
        && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
    } catch { return false; }
  }

  /* ---------------- Passkey ---------------- */
  /** Ask the device to verify the user with the saved passkey. Resolves true, or throws. */
  async function verify() {
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: rand(32),
        allowCredentials: [{ type: 'public-key', id: unb64(cfg.credId), transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60000,
      },
    });
    if (!cred) throw new Error('cancelled');
    // authenticatorData byte 32 holds the flags; bit 2 (UV) means the user was verified (biometric / PIN).
    const flags = new Uint8Array(cred.response.authenticatorData)[32];
    if (!(flags & 0x04)) throw new Error('not-verified');
    return true;
  }
  async function enable() {
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: rand(32),
        rp: { name: 'Hustl' },
        user: { id: rand(16), name: 'Hustl app lock', displayName: 'Hustl app lock' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        attestation: 'none',
        timeout: 60000,
      },
    });
    cfg = { credId: b64(cred.rawId), after: cfg ? cfg.after : 60 };
    save(cfg);
  }

  /* ---------------- PIN ---------------- */
  async function pinHash(pin, salt, iter) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: iter }, key, 256));
  }
  async function setPin(pin) {
    const salt = b64(rand(16));
    cfg = { pin: { salt, hash: await pinHash(pin, salt, ITER), iter: ITER }, after: cfg ? cfg.after : 60, fails: 0, waitUntil: 0 };
    save(cfg);
  }
  const waitLeft = () => Math.max(0, (cfg && cfg.waitUntil || 0) - Date.now());
  // true if right. Wrong tries count (and wait) even across reloads.
  async function checkPin(pin) {
    if (!usesPin() || waitLeft()) return false;
    const right = PIN_RE.test(pin) && await pinHash(pin, cfg.pin.salt, cfg.pin.iter || ITER) === cfg.pin.hash;
    if (right) { cfg.fails = 0; cfg.waitUntil = 0; save(cfg); return true; }
    cfg.fails = (cfg.fails || 0) + 1;
    if (cfg.fails >= FREE_TRIES) cfg.waitUntil = Date.now() + Math.min(MAX_WAIT, 30e3 * 2 ** (cfg.fails - FREE_TRIES));
    save(cfg);
    return false;
  }
  let waitTimer = null;
  function showWait() {
    clearTimeout(waitTimer);
    const ms = usesPin() ? waitLeft() : 0;
    els.pinIn.disabled = els.unlock.disabled = ms > 0;
    if (ms > 0) {
      const s = Math.ceil(ms / 1000);
      els.error.textContent = `Too many wrong tries. Try again in ${s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`}.`;
      waitTimer = setTimeout(showWait, Math.min(ms, 1000));
    } else if (/^Too many/.test(els.error.textContent)) { els.error.textContent = ''; els.pinIn.focus(); }
  }

  // The PIN pop-up: 'set' (twice), or 'check' (the PIN you have). Resolves with the PIN, or null if put away.
  function askPin(mode) {
    return new Promise(resolve => {
      const set = mode === 'set';
      els.dTitle.textContent = set ? (usesPin() ? 'New Hustl PIN' : 'Hustl PIN') : 'Your Hustl PIN';
      els.dSay.textContent = set ? 'Pick 4 to 8 numbers. You’ll type it to open Hustl on this device.' : 'Type your PIN first.';
      els.dNewLabel.textContent = set ? 'PIN (4 to 8 numbers)' : 'PIN';
      els.dAgainRow.hidden = !set;
      els.dOk.textContent = set ? 'Save' : 'OK';
      els.dNew.value = els.dAgain.value = ''; els.dMsg.textContent = '';
      let answer = null;
      const submit = async e => {
        e.preventDefault();
        const pin = els.dNew.value.trim();
        if (set) {
          if (!PIN_RE.test(pin)) { els.dMsg.textContent = 'Use 4 to 8 numbers.'; return; }
          if (/^(\d)\1+$/.test(pin) || '0123456789012345678'.includes(pin) || '9876543210987654321'.includes(pin)) { els.dMsg.textContent = 'That one is easy to guess. Pick another.'; return; }
          if (pin !== els.dAgain.value.trim()) { els.dMsg.textContent = 'The two PINs aren’t the same.'; return; }
        } else {
          if (waitLeft()) { els.dMsg.textContent = `Too many wrong tries. Try again in ${Math.ceil(waitLeft() / 1000)} s.`; return; }
          if (!(await checkPin(pin))) { els.dMsg.textContent = waitLeft() ? `Too many wrong tries. Try again in ${Math.ceil(waitLeft() / 1000)} s.` : 'That’s not your PIN.'; els.dNew.select(); return; }
        }
        answer = pin; els.dlg.close();
      };
      const cancel = () => els.dlg.close();
      els.dForm.addEventListener('submit', submit);
      els.dCancel.addEventListener('click', cancel);
      els.dlg.addEventListener('close', () => {
        els.dForm.removeEventListener('submit', submit); els.dCancel.removeEventListener('click', cancel);
        els.dNew.value = els.dAgain.value = '';   // no PIN left behind
        resolve(answer);
      }, { once: true });
      els.dlg.showModal();
      els.dNew.focus();
    });
  }

  /* ---------------- Unlock ---------------- */
  async function unlock(auto = false) {
    if (busy || !cfg) return;
    if (usesPin()) { if (!auto) await unlockPin(); return; }
    busy = true;
    els.error.textContent = '';
    try {
      await verify();
      hiddenAt = null;
      setLocked(false);
    } catch (e) {
      if (!auto) els.error.textContent = e && e.name === 'NotAllowedError'
        ? 'Unlock was cancelled or timed out. Tap Unlock to try again.'
        : "Couldn't verify it's you. Tap Unlock to try again.";
    } finally { busy = false; }
  }
  async function unlockPin() {
    if (busy || waitLeft()) return showWait();
    const pin = els.pinIn.value.trim();
    if (!pin) { els.error.textContent = 'Type your PIN.'; els.pinIn.focus(); return; }
    busy = true;
    try {
      if (await checkPin(pin)) { hiddenAt = null; els.pinIn.value = ''; els.error.textContent = ''; setLocked(false); return; }
      els.pinIn.value = '';
      els.error.textContent = waitLeft() ? '' : `That’s not your PIN.${cfg.fails >= FREE_TRIES - 2 ? ` ${FREE_TRIES - cfg.fails} ${FREE_TRIES - cfg.fails === 1 ? 'try' : 'tries'} before a wait.` : ''}`;
      showWait();
      els.pinIn.focus();
    } finally { busy = false; }
  }

  // Forgot the PIN, or the fingerprint no longer works: sign out and clear this device.
  async function wipe() {
    els.wipe.disabled = true;
    const S = window.HustlSync, H = window.Hustl;
    try {
      if (S && S.client) {
        S.stopLive();
        await Promise.race([S.dropPush(), new Promise(r => setTimeout(r, 3000))]).catch(() => {});
        await S.client.auth.signOut({ scope: 'local' }).catch(() => {});
      }
      if (H) await H.store.wipe();
      else Object.keys(localStorage).filter(k => k.startsWith('hustl')).forEach(k => localStorage.removeItem(k));
    } catch (e) { console.warn('[hustl] could not clear this device:', e && e.message); }
    try { localStorage.removeItem(KEY); sessionStorage.setItem('hustl:cleared', '1'); } catch {}
    await tellWorker();
    location.replace(location.pathname);
  }

  /* ---------------- Settings ---------------- */
  function renderSettings() {
    els.toggle.checked = !!cfg;
    els.pinSet.textContent = usesPin() ? '🔢 Change PIN' : canPasskey ? '🔢 Use a Hustl PIN instead' : '🔢 Lock with a Hustl PIN';
    els.after.forEach(b => {
      b.disabled = !cfg;
      b.setAttribute('aria-checked', String(!!cfg && Number(b.dataset.lockAfter) === cfg.after));
    });
    els.note.textContent = usesPin() ? 'Locked with a Hustl PIN. While the lock is on, chat notifications don’t show the words.'
      : cfg ? 'Locked with this device’s fingerprint, face or screen lock. While the lock is on, chat notifications don’t show the words.'
      : canPasskey ? '' : window.isSecureContext ? 'This device doesn’t offer fingerprint or face unlock here: use a Hustl PIN.' : 'App lock needs the secure (https) version of the app.';
  }
  // Prove it's you before changing the lock.
  async function proveIt() {
    if (!cfg) return true;
    if (usesPin()) return (await askPin('check')) !== null;
    try { await verify(); return true; } catch { return false; }
  }

  async function onToggle() {
    const want = els.toggle.checked;
    els.toggle.disabled = true;
    try {
      if (want) {
        if (canPasskey) { await enable(); toast('App lock is on 🔒'); }
        else { const pin = await askPin('set'); if (pin) { await setPin(pin); toast('App lock is on 🔒'); } }
      } else if (await proveIt()) {
        cfg = null; save(null);
        toast('App lock is off');
      } else toast('App lock is still on.');
    } catch (e) {
      toast(want ? "App lock wasn't turned on." : 'App lock is still on.');
    } finally {
      els.toggle.disabled = false;
      renderSettings();
    }
  }
  async function onPinSet() {
    els.pinSet.disabled = true;
    try {
      if (!(await proveIt())) { if (cfg) toast('Nothing changed.'); return; }
      const had = usesPin(), pin = await askPin('set');
      if (!pin) return;
      await setPin(pin);
      toast(had ? 'PIN changed 🔒' : 'App lock is on, with your Hustl PIN 🔒');
    } finally { els.pinSet.disabled = false; renderSettings(); }
  }

  async function init() {
    els.unlock.addEventListener('click', () => unlock(false));
    els.pinForm.addEventListener('submit', e => { e.preventDefault(); unlockPin(); });
    els.forgot.addEventListener('click', () => { els.forget.hidden = false; els.forgot.hidden = true; els.keep.focus(); });
    els.keep.addEventListener('click', () => { els.forget.hidden = true; els.forgot.hidden = false; (usesPin() ? els.pinIn : els.unlock).focus(); });
    els.wipe.addEventListener('click', wipe);
    els.toggle.addEventListener('change', onToggle);
    els.pinSet.addEventListener('click', onPinSet);
    els.after.forEach(b => b.addEventListener('click', () => {
      if (!cfg) return;
      cfg.after = Number(b.dataset.lockAfter); save(cfg); renderSettings();
    }));

    document.addEventListener('visibilitychange', () => {
      if (!cfg) return;
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        if (cfg.after === 0) setLocked(true); // hide content before the app-switcher snapshot
      } else if (hiddenAt && Date.now() - hiddenAt >= cfg.after * 1000) {
        setLocked(true);
        if (!isIOS) unlock(true);
      }
    });

    canPasskey = await supported();
    renderSettings();
    tellWorker();
    try { if (sessionStorage.getItem('hustl:cleared')) { sessionStorage.removeItem('hustl:cleared'); window.Hustl.ready.then(() => toast('Hustl was cleared from this device. Sign in to get your synced lists back.')); } } catch {}

    if (cfg) {
      setLocked(true);
      if (!isIOS) unlock(true); // iOS needs a tap before it shows Face ID / Touch ID
    } else {
      setLocked(false);
    }
  }

  window.HustlLock = { lock: () => setLocked(true), unlock, get enabled() { return !!cfg; }, get pin() { return usesPin(); } };
  init();
})();
