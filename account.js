/* Account: the recovery code (the way back in after a forgotten password; there is no email), changing the password,
   and deleting the account. The checks happen in the database (account_* functions in supabase.sql): it asks for the
   password again, limits wrong tries, and keeps only a hash of the code. Needs a connection. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, uid = null;

  const els = {
    box: $('#secBox'), status: $('#codeStatus'), makeCode: $('#secCode'), change: $('#secChange'), del: $('#secDelete'), forgot: $('#acctForgot'),
    ask: $('#codeAskDlg'), askForm: $('#codeAskForm'), askPw: $('#codeAskPw'), askMsg: $('#codeAskMsg'), askNote: $('#codeAskNote'),
    code: $('#codeDlg'), codeText: $('#codeText'), codeCopy: $('#codeCopy'), codeDone: $('#codeDone'), codeWho: $('#codeWho'),
    pw: $('#pwDlg'), pwForm: $('#pwForm'), pwOld: $('#pwOld'), pwNew: $('#pwNew'), pwNew2: $('#pwNew2'), pwMsg: $('#pwMsg'),
    reset: $('#resetDlg'), resetForm: $('#resetForm'), rUser: $('#resetUser'), rCode: $('#resetCode'), rNew: $('#resetNew'), rNew2: $('#resetNew2'), rMsg: $('#resetMsg'),
    dele: $('#delDlg'), delForm: $('#delForm'), delPw: $('#delPw'), delSure: $('#delSure'), delMsg: $('#delMsg'), delGo: $('#delGo'), delWho: $('#delWho'),
  };

  const MESSAGES = {
    wrong_password: 'That password isn’t right.',
    wait: 'Too many wrong tries. Please wait 15 minutes, then try again.',
    weak_password: 'The new password needs 8 to 72 characters.',
    wrong_code: 'That username and recovery code don’t match. Check both and try again.',
    files_left: 'Some of your photos couldn’t be removed yet. Please try again.',
  };
  const notReady = e => e && (e.code === 'PGRST202' || /could not find the function|unknown function/i.test(e.message || ''));
  // Runs a database function; returns { ok, ... } or { ok: false, message }.
  async function call(fn, args) {
    if (!navigator.onLine) return { ok: false, message: 'You’re offline. Reconnect and try again.' };
    try {
      const { data, error } = await S.client.rpc(fn, args);
      if (error) {
        console.warn('[hustl] account:', error.code, error.message);
        return { ok: false, message: notReady(error) ? 'This isn’t set up on the server yet.' : 'That didn’t work. Please try again.' };
      }
      if (data && data.ok === false) return { ok: false, message: MESSAGES[data.error] || 'That didn’t work. Please try again.' };
      return data && typeof data === 'object' ? data : { ok: true, value: data };
    } catch { return { ok: false, message: 'Couldn’t reach the server. Check your connection and try again.' }; }
  }
  // One form at a time: no double taps, and passwords never stay in the boxes.
  async function busy(form, work) {
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    const btn = form.querySelector('[type="submit"]'); btn.disabled = true;
    try { await work(); } finally { delete form.dataset.busy; btn.disabled = false; }
  }
  const newPasswordProblem = (a, b) => (a.length < 8 ? 'The new password needs at least 8 characters.'
    : new TextEncoder().encode(a).length > 72 ? 'That password is too long.'
    : a !== b ? 'The two new passwords aren’t the same.' : '');

  /* ---------------- Recovery code ---------------- */
  async function refresh({ nudge = false } = {}) {
    els.box.hidden = true;
    if (!S.session || !navigator.onLine) return;
    const who = S.session.user.id;
    let data, error;
    try { ({ data, error } = await S.client.rpc('account_code_made')); } catch { return; }
    if (error || !S.session || S.session.user.id !== who) return;   // database not updated yet: leave these out
    els.box.hidden = false;
    els.box.dataset.code = data ? 'yes' : 'no';
    els.status.textContent = data
      ? `You have a recovery code, made on ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(data))}.`
      : 'You don’t have a recovery code yet. Without one, a forgotten password can’t be reset.';
    els.makeCode.textContent = data ? 'Make a new code' : 'Get a recovery code';
    if (nudge && !data && !(await H.store.get('codeNudge:' + who, false))) setTimeout(() => suggest(who), 4000);
  }
  // Once per account on this device, when nothing else is in the way (a new account gets its code straight away instead).
  async function suggest(who) {
    if (uid !== who || els.box.dataset.code !== 'no' || els.box.hidden || document.querySelector('dialog[open]') || document.documentElement.classList.contains('locked')) return;
    await H.store.set('codeNudge:' + who, true);
    H.toast('Save a recovery code, so a forgotten password can’t lock you out.', { actionLabel: 'Get it', duration: 10000, action: () => { H.showScreen('settings', { nav: true }); openAsk(); } });
  }
  function openAsk() {
    els.askForm.reset(); els.askMsg.textContent = '';
    els.askNote.textContent = els.box.dataset.code === 'yes'
      ? 'Your old code stops working. Enter your password to make a new one.'
      : 'This code lets you set a new password if you forget yours. Enter your password to get it.';
    els.ask.showModal(); els.askPw.focus();
  }
  function showCode(code) {
    els.codeText.textContent = code;
    els.codeWho.textContent = S.session ? S.usernameOf(S.session.user) : '';
    els.codeCopy.textContent = 'Copy';
    els.code.showModal();
    els.codeCopy.focus();
  }
  function hideCode() { els.code.close(); els.codeText.textContent = ''; refresh(); }

  // Right after signing up: the password was just typed, so make the code and show it once.
  async function created(password) {
    const r = await call('account_make_code', { p_password: password });
    if (r.ok && r.code) showCode(r.code);
  }

  /* ---------------- Forgot password ---------------- */
  function openReset() {
    els.resetForm.reset(); els.rMsg.textContent = '';
    els.rUser.value = $('#acctUser').value.trim().toLowerCase();
    els.reset.showModal();
    (els.rUser.value ? els.rCode : els.rUser).focus();
  }
  async function doReset() {
    const user = els.rUser.value.trim().toLowerCase(), pw = els.rNew.value;
    const bad = !/^[a-z0-9_]{3,20}$/.test(user) ? 'Enter your username.' : !els.rCode.value.trim() ? 'Enter your recovery code.' : newPasswordProblem(pw, els.rNew2.value);
    if (bad) { els.rMsg.textContent = bad; return; }
    const r = await call('account_reset_password', { p_username: user, p_code: els.rCode.value, p_new: pw });
    if (!r.ok) { els.rMsg.textContent = r.message; return; }
    els.reset.close(); els.resetForm.reset();
    const { error } = await S.client.auth.signInWithPassword({ email: user + S.DOMAIN, password: pw });
    if (error) H.toast('Your password is changed. Sign in with the new one.');
    showCode(r.code);
    els.codeWho.textContent = user;
  }

  /* ---------------- Change password ---------------- */
  async function doChange() {
    const bad = !els.pwOld.value ? 'Enter your current password.' : newPasswordProblem(els.pwNew.value, els.pwNew2.value);
    if (bad) { els.pwMsg.textContent = bad; return; }
    const r = await call('account_change_password', { p_current: els.pwOld.value, p_new: els.pwNew.value });
    if (!r.ok) { els.pwMsg.textContent = r.message; return; }
    els.pw.close(); els.pwForm.reset();
    H.toast('Password changed. Your other devices are signed out.');
    S.syncNow();   // registers this device for notifications again
  }

  /* ---------------- Delete account ---------------- */
  async function doDelete() {
    if (!els.delSure.checked) { els.delMsg.textContent = 'Tick the box to confirm.'; return; }
    const password = els.delPw.value;
    if (!password) { els.delMsg.textContent = 'Enter your password.'; return; }
    els.delMsg.textContent = 'Deleting…';
    const fail = m => { els.delMsg.textContent = m; };
    // Photos first: their files can only be removed through the Storage API.
    for (let round = 0; ; round++) {
      const r = await call('account_delete_check', { p_password: password });
      if (!r.ok) return fail(r.message);
      const lots = [['chat-media', r.files || []], ['task-photos', r.task_files || []]].filter(([, f]) => f.length);
      if (!lots.length) break;
      if (round >= 20) return fail(MESSAGES.files_left);
      for (const [bucket, files] of lots) for (let i = 0; i < files.length; i += 100) {
        try {
          const { error } = await S.client.storage.from(bucket).remove(files.slice(i, i + 100));
          if (error) return fail(MESSAGES.files_left);
        } catch { return fail('Couldn’t reach the server. Check your connection and try again.'); }
      }
    }
    const r = await call('account_delete', { p_password: password });
    if (!r.ok) return fail(r.message);
    S.stopLive();
    await S.dropPush();
    try { sessionStorage.setItem('hustl:bye', '1'); } catch {}
    await S.client.auth.signOut({ scope: 'local' }).catch(() => {});
    try { await H.store.wipe(); } catch (e) { console.warn('[hustl] could not clear this device:', e && e.message); }
    location.replace(location.pathname);
  }

  /* ---------------- Boot ---------------- */
  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    try {
      if (sessionStorage.getItem('hustl:bye')) { sessionStorage.removeItem('hustl:bye'); H.toast('Your account and everything in it has been deleted.', { duration: 8000 }); }
    } catch {}
    const onSubmit = (form, work) => form.addEventListener('submit', e => { e.preventDefault(); busy(form, work); });
    document.querySelectorAll('[data-acct-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
    for (const d of [els.ask, els.pw, els.reset, els.dele]) d.addEventListener('close', () => d.querySelector('form').reset());   // no passwords left behind
    els.dele.addEventListener('cancel', e => { if (els.delForm.dataset.busy) e.preventDefault(); });
    els.code.addEventListener('cancel', e => e.preventDefault());   // it is shown only once: close it with the button
    els.codeDone.addEventListener('click', hideCode);
    els.codeCopy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(els.codeText.textContent); els.codeCopy.textContent = 'Copied ✓'; }
      catch {
        const r = document.createRange(); r.selectNodeContents(els.codeText);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        els.codeCopy.textContent = 'Selected: copy it';
      }
    });
    els.makeCode.addEventListener('click', openAsk);
    onSubmit(els.askForm, async () => {
      if (!els.askPw.value) { els.askMsg.textContent = 'Enter your password.'; return; }
      const r = await call('account_make_code', { p_password: els.askPw.value });
      if (!r.ok) { els.askMsg.textContent = r.message; return; }
      els.ask.close();
      showCode(r.code);
    });
    els.forgot.addEventListener('click', openReset);
    onSubmit(els.resetForm, doReset);
    els.change.addEventListener('click', () => { els.pwForm.reset(); els.pwMsg.textContent = ''; els.pw.showModal(); els.pwOld.focus(); });
    onSubmit(els.pwForm, doChange);
    els.del.addEventListener('click', () => {
      els.delForm.reset(); els.delMsg.textContent = '';
      els.delWho.textContent = S.session ? S.usernameOf(S.session.user) : '';
      els.dele.showModal();
    });
    onSubmit(els.delForm, doDelete);

    const onAuth = s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      uid = now;
      refresh({ nudge: !!now });
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    addEventListener('online', () => refresh());
    onAuth(S.session);
  }

  window.HustlAccount = { created, refresh };
  init();
})();
