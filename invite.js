/* Invite a friend without typing: a link and a QR code with your User ID (…/hustl/?add=vinyl-fox-4821). Opening the link (or
   scanning the code, where the phone can) fills in Add friend; nothing happens until you tap Follow. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const HANDLE = /^[a-z]+-[a-z]+-\d{4}$/;
  let H = null, wanted = null, stream = null, timer = null;
  const els = { open: $('#inviteBtn'), dlg: $('#inviteDlg'), canvas: $('#inviteQr'), link: $('#inviteLink'), share: $('#inviteShare'), copy: $('#inviteCopy'), close: $('#inviteClose'),
    scan: $('#friendScan'), sDlg: $('#scanDlg'), video: $('#scanVideo'), sMsg: $('#scanMsg'), sClose: $('#scanClose'), friendId: $('#friendId'), addDlg: $('#addFriendDlg'), addBtn: $('#addFriendBtn') };
  const base = () => new URL('./', location.href).href;
  const linkFor = handle => `${base()}?add=${encodeURIComponent(handle)}`;
  // A User ID from a link, a code or plain text; null if there isn't one.
  function handleIn(text) {
    const t = String(text || '').trim();
    try { const u = new URL(t); const h = (u.searchParams.get('add') || '').toLowerCase(); return HANDLE.test(h) ? h : null; } catch {}
    const h = t.toLowerCase().replace(/^@/, '');
    return HANDLE.test(h) ? h : null;
  }

  function open() {
    const me = window.HustlChat && window.HustlChat.me;
    if (!me) return;
    const link = linkFor(me.handle);
    els.link.textContent = link;
    try { window.HustlQR.draw(link, els.canvas, 6); els.canvas.hidden = false; } catch { els.canvas.hidden = true; }
    els.share.hidden = !navigator.share;
    els.dlg.showModal();
  }
  async function share() {
    const me = window.HustlChat.me;
    try { await navigator.share({ title: 'Hustl', text: `Add me on Hustl: ${me.display_name} (${me.handle})`, url: linkFor(me.handle) }); } catch {}
  }
  async function copy() {
    try { await navigator.clipboard.writeText(linkFor(window.HustlChat.me.handle)); H.toast('Link copied 📋'); } catch { H.toast('This phone doesn’t allow copying here.'); }
  }
  // Fills in Add friend (signed in) once the chats are ready; Follow is still yours to tap.
  async function fill(handle) {
    const chat = window.HustlChat;
    if (!chat.me) { wanted = handle; return; }
    wanted = null;
    if (handle === chat.me.handle) return H.toast('That’s your own invitation link.');
    await H.openScreen('chats');
    if (window.HustlLists) window.HustlLists.setTab('chats');
    if (els.addBtn.hidden) { wanted = handle; return; }   // the chat rules first
    els.addBtn.click();
    els.friendId.value = handle;
    els.friendId.dispatchEvent(new Event('input'));
  }

  /* ---------------- Scanning (phones whose browser can read codes) ---------------- */
  const canScan = () => 'BarcodeDetector' in window && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  function stop() { clearInterval(timer); timer = null; if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } els.video.srcObject = null; }
  async function scan() {
    let detector;
    try { detector = new BarcodeDetector({ formats: ['qr_code'] }); } catch { return H.toast('This phone can’t read codes here. Ask for the link instead.'); }
    els.sMsg.textContent = 'Point at the code on your friend’s phone.';
    els.sDlg.showModal();
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }); }
    catch { els.sMsg.textContent = 'Couldn’t open the camera. Allow camera access for Hustl in your phone’s settings.'; return; }
    if (!els.sDlg.open) return stop();
    els.video.srcObject = stream; await els.video.play().catch(() => {});
    timer = setInterval(async () => {
      if (!els.video.videoWidth) return;
      try {
        const found = await detector.detect(els.video);
        for (const f of found) { const h = handleIn(f.rawValue); if (h) { els.sDlg.close(); els.friendId.value = h; els.friendId.dispatchEvent(new Event('input')); H.buzz && H.buzz([40]); return; } }
        if (found.length) els.sMsg.textContent = 'That isn’t a Hustl invitation.';
      } catch {}
    }, 400);
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.open.addEventListener('click', open);
    els.share.addEventListener('click', share);
    els.copy.addEventListener('click', copy);
    els.close.addEventListener('click', () => els.dlg.close());
    els.scan.hidden = !canScan();
    els.scan.addEventListener('click', scan);
    els.sClose.addEventListener('click', () => els.sDlg.close());
    els.sDlg.addEventListener('close', stop);
    els.friendId.addEventListener('paste', () => setTimeout(() => { const h = handleIn(els.friendId.value); if (h) els.friendId.value = h; }, 0));   // a pasted link becomes the ID
    const q = new URLSearchParams(location.search), h = handleIn(q.get('add') ? `${base()}?add=${q.get('add')}` : '');
    if (q.has('add')) history.replaceState(null, '', location.pathname + location.hash);
    if (h) { wanted = h; H.toast('Opening an invitation…', { duration: 2500 }); }
    const tryWanted = () => { if (wanted) fill(wanted); };
    addEventListener('hustl:chat-ready', tryWanted);
    addEventListener('hustl:auth', () => setTimeout(tryWanted, 500));
    if (wanted && !(window.HustlSync && window.HustlSync.session)) H.toast('Sign in (or create an account) to add your friend.', { duration: 6000, actionLabel: 'Sign in', action: () => H.openScreen('settings') });
    setTimeout(tryWanted, 800);
  }
  window.HustlInvite = { handleIn, linkFor, fill, get wanted() { return wanted; } };
  init();
})();
