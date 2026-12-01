/* Evening check-in: what is left today (tick it, or move it to tomorrow), and today's spending. Open it from Settings at any time,
   or get one notification in the evening (evening_* in supabase.sql; sent by the "push" function; needs a signed-in account). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, M = null, uid = null, prefs = null, saving = false, busy = false;
  const els = { open: $('#eveOpen'), row: $('#eveRow'), toggle: $('#eveToggle'), timeRow: $('#eveTimeRow'), time: $('#eveTime'), note: $('#eveNote'),
    dlg: $('#eveDlg'), close: $('#eveClose'), head: $('#eveHead'), left: $('#eveLeft'), none: $('#eveNone'), all: $('#eveAll'), spent: $('#eveSpent'), form: $('#eveForm'), amount: $('#eveAmount'), cat: $('#eveCat'), what: $('#eveWhat'), msg: $('#eveMsg'), plan: $('#evePlan') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const tz = () => H.myTz();
  const fmt = t => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(2026, 0, 1, +t.slice(0, 2), +t.slice(3, 5)));
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return H.dayKey(d); };

  /* ---------------- The notification (Settings) ---------------- */
  function renderPrefs() {
    els.row.hidden = !prefs;
    if (!prefs) { els.timeRow.hidden = true; els.note.textContent = ''; return; }
    els.toggle.checked = prefs.on; els.timeRow.hidden = !prefs.on;
    if (document.activeElement !== els.time) els.time.value = prefs.at;
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    els.note.textContent = !prefs.on ? '' : perm === 'granted' ? `Every day at ${fmt(prefs.at)}, on each device where notifications are on. Skipped when everything is done and spending is added.`
      : perm === 'denied' ? 'Notifications are blocked for Hustl on this device. Allow them in your phone’s settings to get it here.' : 'Notifications aren’t on for this device yet, so it won’t arrive here.';
  }
  async function load() {
    prefs = null; renderPrefs();
    if (!S.session || !navigator.onLine) return;
    const who = S.session.user.id;
    let data, error;
    try { ({ data, error } = await S.client.from('summary_prefs').select('evening,evening_at,tz')); } catch { return; }
    if (error || !S.session || S.session.user.id !== who) return;   // database not updated yet: leave it out
    const r = (data || [])[0];
    prefs = { on: !!(r && r.evening), at: r && r.evening_at ? String(r.evening_at).slice(0, 5) : '20:30', tz: r ? r.tz : tz() };
    renderPrefs();
    if (prefs.on && prefs.tz !== tz()) save({});   // travelled: keep it at the local time
  }
  async function save(changes) {
    if (saving || !prefs) return false;
    if (!navigator.onLine) { H.toast('You’re offline. Reconnect and try again.'); renderPrefs(); return false; }
    saving = true;
    const next = { ...prefs, ...changes, tz: tz() };
    try {
      const { error } = await S.client.rpc('evening_save', { p_enabled: next.on, p_at: next.at, p_tz: next.tz });
      if (error) { H.toast('Couldn’t save that. Please try again.'); return false; }
      prefs = next;
      return true;
    } catch { H.toast('Couldn’t reach the server. Please try again.'); return false; }
    finally { saving = false; renderPrefs(); }
  }

  /* ---------------- The check-in ---------------- */
  const left = () => H.state.tasks.filter(t => !t.deleted && H.isToday(t) && !H.isDone(t)).sort((a, b) => (b.priority ? 1 : 0) - (a.priority ? 1 : 0) || H.order(a) - H.order(b));
  const guard = fn => async (...a) => { if (busy) return; busy = true; try { await fn(...a); } finally { busy = false; draw(); } };
  const toTomorrow = async t => { await H.editTask(t.id, { text: t.text, daily: false, day: tomorrow() }); };
  function draw() {
    if (!els.dlg.open) return;
    const list = left(), done = H.state.log[H.dayKey()] || 0, s = H.streakInfo();
    els.head.textContent = done ? `${done} ${done === 1 ? 'task' : 'tasks'} done today${s.streak ? ` · 🔥 ${s.streak}` : ''}` : 'Nothing ticked yet today. One small thing keeps the streak alive.';
    els.none.hidden = list.length > 0;
    els.none.textContent = done ? 'Nothing left. Well done! 🎉' : 'Nothing left for today.';
    els.left.replaceChildren(...list.map(t => {
      const li = el('li', 'plan-row'), tick = el('button', 'plan-tick', '☐'), main = el('span', 'plan-main');
      tick.type = 'button'; tick.setAttribute('aria-label', `Tick: ${t.text}`);
      tick.addEventListener('click', guard(async () => { await H.toggleTask(t.id); H.render(); }));
      main.append(el('span', 'plan-text', `${t.priority ? '⚡ ' : ''}${t.text}`));
      li.append(tick, main);
      if (!t.daily) { const b = el('button', 'btn ghost small', 'Tomorrow'); b.type = 'button'; b.setAttribute('aria-label', `Move to tomorrow: ${t.text}`); b.addEventListener('click', guard(async () => { await toTomorrow(t); H.render(); })); li.append(b); }
      else li.append(el('small', 'muted', '↻'));
      return li;
    }));
    els.all.hidden = list.filter(t => !t.daily).length < 2;
    const today = H.state.expenses.filter(e => !e.deleted && e.spent_on === H.dayKey()), sum = today.reduce((p, e) => p + Math.round(e.amount * 100), 0) / 100;
    els.spent.textContent = today.length ? `${M.rupees(sum)} today, in ${today.length} ${today.length === 1 ? 'entry' : 'entries'}.` : 'Nothing added today.';
  }
  async function addExpense() {
    const amount = H.parseAmount(els.amount.value);
    if (!(amount > 0)) { els.msg.textContent = 'Enter how much you spent.'; els.amount.focus(); return; }
    const r = await H.addMoney('expense', { amount, category: els.cat.value, note: els.what.value.trim(), spent_on: H.dayKey() });
    if (r.error) { els.msg.textContent = r.error; return; }
    els.msg.textContent = ''; els.amount.value = ''; els.what.value = '';
    M.render();
    H.toast(`Added ${M.rupees(amount)} · ${M.label(els.cat.value)[1]}`);
  }
  function open() {
    els.cat.replaceChildren(...Object.entries(M.cats).map(([k, [ic, name]]) => { const o = el('option', '', `${ic} ${name}`); o.value = k; return o; }));
    els.msg.textContent = ''; els.amount.value = ''; els.what.value = '';
    if (!els.dlg.open) els.dlg.showModal();
    draw();
  }
  async function show() { await H.openScreen('tasks'); open(); }

  async function init() {
    H = window.Hustl; S = window.HustlSync; M = window.HustlMoney;
    await H.ready;
    els.open.addEventListener('click', open);
    els.close.addEventListener('click', () => els.dlg.close());
    els.all.addEventListener('click', guard(async () => { const l = left().filter(t => !t.daily); for (const t of l) await toTomorrow(t); H.render(); H.toast(`Moved ${l.length} to tomorrow`); }));
    els.form.addEventListener('submit', e => { e.preventDefault(); guard(addExpense)(); });
    els.plan.addEventListener('click', () => { els.dlg.close(); window.HustlPlanner.open(tomorrow()); });
    els.toggle.addEventListener('change', async () => {
      const on = els.toggle.checked;
      if (on) await H.askNotifications();
      if (await save({ on })) H.toast(on ? `🌙 Evening check-in on, every day at ${fmt(prefs.at)}` : 'Evening check-in off');
    });
    els.time.addEventListener('change', async () => {
      if (!/^\d\d:\d\d$/.test(els.time.value)) { els.time.value = prefs.at; return; }
      if (els.time.value !== prefs.at && await save({ at: els.time.value })) H.toast(`🌙 Every day at ${fmt(prefs.at)}`);
    });
    H.on((type, d) => { if (type === 'open' && d.type === 'evening') show(); else if (type === 'push' && d.kind === 'evening') H.toast(`${d.title}: ${String(d.body || '').split('\n')[0]}`, { duration: 9000, onTap: show }); else draw(); });
    const onAuth = s => { const now = s ? s.user.id : null; if (now === uid) return; uid = now; load(); };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    addEventListener('hustl:notify-allowed', renderPrefs);
    addEventListener('online', () => { if (!prefs) load(); });
    onAuth(S.session);
    if (H.takeOpen('evening')) show();
  }
  window.HustlEvening = { open, load };
  init();
})();
