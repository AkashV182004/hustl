/* Focus timer: 15, 25, 45 or 60 minutes on one task, then a short break. It keeps going if Hustl is closed: the end
   time is saved, and a reminder is set for it (so the phone rings), which is removed when the timer ends here.
   The minutes are kept on this device. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const MINS = [15, 25, 45, 60], BREAK = 5;
  let H = null, now = null, log = {}, mins = 25, task = null, ended = null, tick = null, wake = null, busy = false;
  // now: { kind: 'focus' | 'break', mins, ends: ms, left: ms when paused or null, taskId, text, alarmId }
  const els = { btn: $('#focusBtn'), dlg: $('#focusDlg'), title: $('#focusTitle'), task: $('#focusTask'), ring: $('#focusRing'), time: $('#focusTime'), kind: $('#focusKind'),
    mins: $('#focusMins'), note: $('#focusNote'), btns: $('#focusBtns'), mini: $('#focusMini') };
  const left = () => (!now ? 0 : now.left !== null ? now.left : Math.max(0, now.ends - Date.now()));
  const clock = ms => { const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = n => String(n).padStart(2, '0'); return (h ? h + ':' + p(m) : String(m)) + ':' + p(s % 60); };
  const save = () => H.store.set('focusNow', now);

  function button(text, act, ghost) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn' + (ghost ? ' ghost' : ''); b.textContent = text;
    b.addEventListener('click', async () => { if (busy) return; busy = true; try { await act(); } finally { busy = false; } });
    return b;
  }
  function draw() {
    const ms = left(), full = (now ? now.mins : mins) * 60000;
    els.time.textContent = clock(now ? ms : ended ? 0 : full);
    els.ring.style.setProperty('--p', now ? String((1 - ms / full) * 100) : ended ? '100' : '0');
    els.ring.classList.toggle('break', !!((now || ended) && (now || ended).kind === 'break'));
    els.mini.hidden = !now || els.dlg.open;
    if (now) els.mini.textContent = `${now.left !== null ? '⏸' : now.kind === 'break' ? '☕' : '⏱'} ${clock(ms)}${now.text ? ' · ' + now.text : ''}`;
  }
  // The buttons change only when the state does, so a tap is never lost to a redraw.
  function layout() {
    const s = now || ended, t = s ? s.text : task ? task.text : '';
    els.title.textContent = now ? (now.kind === 'break' ? 'Break' : 'Focus') : ended ? (ended.kind === 'break' ? 'Break over' : 'Well done!') : 'Focus';
    els.task.textContent = (s && s.kind === 'break') || !t ? '' : t;
    els.task.hidden = !els.task.textContent;
    els.kind.textContent = now ? (now.left !== null ? 'Paused' : now.kind === 'break' ? 'Rest your eyes' : 'Stay with it') : '';
    els.mins.hidden = !!s;
    els.mins.replaceChildren(...MINS.map(m => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'tag-btn'; b.textContent = m + ' min'; b.setAttribute('aria-pressed', String(m === mins));
      b.addEventListener('click', () => { mins = m; layout(); });
      return b;
    }));
    const today = log[H.dayKey()] || 0;
    els.note.textContent = ended && ended.kind === 'focus' ? `${ended.mins} minutes done. ${today} minutes of focus today.` : now ? 'You can close Hustl: it rings when the time is up.' : today ? `${today} minutes of focus today.` : 'One task, no distractions.';
    const target = ended && ended.kind === 'focus' && H.state.tasks.find(x => x.id === ended.taskId && !x.deleted);
    els.btns.replaceChildren(...(now
      ? [button('Stop', stop, true), now.left !== null ? button('Carry on', resume) : button('Pause', pause)]
      : ended ? [
        ...(target && !H.isDone(target) ? [button('Tick it off', async () => { await H.toggleTask(target.id); H.render(); layout(); H.toast('Ticked ✓'); }, true)] : []),
        ...(ended.kind === 'focus' ? [button(`Break ${BREAK} min`, () => start('break', BREAK), true)] : []),
        button(ended.kind === 'focus' ? 'Another round' : 'Focus again', () => start('focus', ended.kind === 'focus' ? ended.mins : mins)),
        button('Close', () => els.dlg.close(), true)]
        : [button('Close', () => els.dlg.close(), true), button('Start', () => start('focus', mins))]));
    draw();
  }

  /* ---------------- Running ---------------- */
  async function setAlarm() {
    const text = now.kind === 'break' ? 'Break over' : `Focus finished${now.text ? ': ' + now.text : ''}`;
    const r = await H.addAlarm(text, new Date(now.ends + 8000), {}, { quiet: true });   // a moment later, so ending here removes it first
    now.alarmId = r.alarm ? r.alarm.id : null;
  }
  async function clearAlarm() {
    const id = now && now.alarmId;
    if (!id) return;
    now.alarmId = null;
    const a = H.state.alarms.find(x => x.id === id);
    if (a && !a.deleted) await H.dropAlarm(id);
  }
  async function start(kind, m) {
    const s = kind === 'focus' ? (ended && ended.kind === 'focus' ? ended : ended && ended.before ? ended.before : null) : ended;
    const of = kind === 'focus' ? (s ? { taskId: s.taskId, text: s.text } : { taskId: task ? task.id : null, text: task ? task.text.slice(0, 120) : '' }) : { taskId: null, text: '', before: s && { taskId: s.taskId, text: s.text, kind: 'focus', mins: s.mins } };
    ended = null;
    now = { kind, mins: m, ends: Date.now() + m * 60000, left: null, alarmId: null, ...of };
    if (kind === 'focus') await H.askNotifications();
    await setAlarm();
    await save();
    run(); layout(); lockScreen();
  }
  async function pause() { const ms = left(); await clearAlarm(); now.left = ms; await save(); layout(); release(); }
  async function resume() { now.ends = Date.now() + now.left; now.left = null; await setAlarm(); await save(); layout(); lockScreen(); }
  async function stop() {
    const was = now, done = Math.floor((was.mins * 60000 - left()) / 60000);
    await clearAlarm();
    now = null; await save();
    if (was.kind === 'focus' && done >= 1) await count(done);
    task = H.state.tasks.find(x => x.id === was.taskId && !x.deleted) || null;
    ended = null; release(); layout();
    if (was.kind === 'focus' && done >= 1) H.toast(`${done} ${done === 1 ? 'minute' : 'minutes'} of focus counted`);
  }
  async function count(m, day = H.dayKey()) {
    log[day] = (log[day] || 0) + m;
    const keep = Object.keys(log).sort().slice(-400);
    log = Object.fromEntries(keep.map(k => [k, log[k]]));
    await H.store.set('focusLog', log);
  }
  let finishing = false;
  async function finish() {
    if (finishing || !now) return;
    finishing = true;
    try {
      const was = now, late = Date.now() - was.ends;
      await clearAlarm();
      now = null; await save();
      if (was.kind === 'focus') await count(was.mins, H.dayKey(new Date(was.ends)));
      release();
      if (late > 12 * 3600 * 1000) { ended = null; draw(); return; }   // long ago: just counted
      ended = was;
      if (late < 60000) { H.chime(); H.buzz([200, 100, 200, 100, 400]); }
      layout();
      if (!els.dlg.open && !document.documentElement.classList.contains('locked') && !document.querySelector('dialog[open]')) els.dlg.showModal();
      else if (!els.dlg.open) H.toast(was.kind === 'break' ? 'Break over ☕' : 'Focus finished ✓', { duration: 8000, onTap: () => open() });
      draw();
    } finally { finishing = false; }
  }
  function run() {
    clearInterval(tick);
    tick = setInterval(() => {
      if (!now) { clearInterval(tick); draw(); return; }
      if (now.left === null && Date.now() >= now.ends) { finish(); return; }
      draw();
    }, 500);
  }
  // Keep the screen on while the timer is showing (where the phone supports it).
  async function lockScreen() { try { if (now && now.left === null && els.dlg.open && navigator.wakeLock && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch {} }
  function release() { try { if (wake) wake.release(); } catch {} wake = null; }

  function open(t) {
    if (t && !now) { task = t; ended = null; }
    else if (!now && !ended) task = t || null;
    if (t && now && now.taskId !== t.id) H.toast('A timer is already running.');
    layout();
    if (!els.dlg.open) els.dlg.showModal();
    draw(); lockScreen();
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    const l = await H.store.get('focusLog', {});
    log = l && typeof l === 'object' && !Array.isArray(l) ? l : {};
    const n = await H.store.get('focusNow', null);
    if (n && ['focus', 'break'].includes(n.kind) && Number.isFinite(n.ends) && Number.isFinite(n.mins) && n.mins > 0) now = { ...n, left: Number.isFinite(n.left) ? n.left : null };
    els.btn.addEventListener('click', () => open());
    els.mini.addEventListener('click', () => open());
    els.dlg.addEventListener('close', () => { if (ended) { ended = null; task = null; } release(); draw(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (now && now.left === null && Date.now() >= now.ends) finish(); else { draw(); lockScreen(); } } });
    if (now) run();
    if (now && now.left === null && Date.now() >= now.ends) finish();
    draw();
  }
  window.HustlFocus = { open, get now() { return now; }, get log() { return log; } };
  init();
})();
