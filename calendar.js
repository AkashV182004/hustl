/* Calendar: a month at a glance. Dots mark days with tasks, reminders and money; tap a day to see and add things.
   Everything comes from this device, so it works offline. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, month = null, day = null;   // month: 'YYYY-MM', day: 'YYYY-MM-DD'
  const els = { open: $('#calendarBtn'), dlg: $('#calDlg'), prev: $('#calPrev'), next: $('#calNext'), title: $('#calMonth'), today: $('#calToday'), close: $('#calClose'),
    grid: $('#calGrid'), dayName: $('#calDay'), list: $('#calList'), form: $('#calAdd'), text: $('#calText') };
  const pad = n => String(n).padStart(2, '0');
  const date = key => new Date(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10) || 1);
  const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
  const fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

  // Everything in one month: day → { tasks, rem, money }. Plain daily tasks are listed but get no dot (they are on every day).
  function collect(key) {
    const first = date(key + '-01'), last = new Date(first.getFullYear(), first.getMonth() + 1, 0), today = H.dayKey(), st = H.state;
    const days = new Map();
    for (let d = 1; d <= last.getDate(); d++) days.set(`${key}-${pad(d)}`, { tasks: [], rem: [], money: [], dot: false });
    const lastKey = `${key}-${pad(last.getDate())}`;
    for (const t of st.tasks) {
      if (t.deleted) continue;
      if (!t.daily) { const x = days.get(t.day); if (x) { x.tasks.push(t); x.dot = true; } continue; }
      for (const [k, x] of days) if (k >= today && H.isToday(t, date(k))) { x.tasks.push(t); if (t.weekdays) x.dot = true; }
    }
    for (const a of st.alarms) {
      if (a.deleted) continue;
      let at = Date.parse(a.due_at);
      for (let i = 0; i < 400 && at !== null; i++) {
        const k = H.dayKey(new Date(at));
        if (k > lastKey) break;
        const x = days.get(k);
        if (x) x.rem.push({ a, at });
        at = a.repeat && !a.done_at ? H.repeatTime(a, at, 1) : null;
      }
    }
    const M = window.HustlMoney;
    for (const [list, kind] of [[st.expenses, 'expense'], [st.incomes, 'income']]) for (const e of list) if (!e.deleted) { const x = days.get(e.spent_on); if (x) x.money.push({ ...e, kind }); }
    for (const r of st.repeats) if (!r.deleted && M) for (const k of H.repeatDays(r, r.starts_on, lastKey)) { const x = k > today && !H.isPaid(r, k) ? days.get(k) : null; if (x) x.money.push({ ...r, coming: true }); }
    return days;
  }

  function draw() {
    const first = date(month + '-01'), today = H.dayKey(), days = collect(month);
    els.title.textContent = fmtMonth.format(first);
    const cells = [];
    for (let i = 0; i < 7; i++) { const w = document.createElement('span'); w.className = 'cal-wd'; w.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(new Date(2026, 1, 2 + i)); cells.push(w); }   // 2 Feb 2026 is a Monday
    for (let i = 0; i < (first.getDay() + 6) % 7; i++) { const s = document.createElement('span'); s.className = 'cal-cell out'; cells.push(s); }
    for (const [k, x] of days) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'cal-cell' + (k === today ? ' today' : '') + (k < today ? ' past' : ''); b.dataset.day = k;
      b.setAttribute('role', 'gridcell'); b.setAttribute('aria-selected', String(k === day));
      const n = document.createElement('span'); n.textContent = String(+k.slice(8));
      const dots = document.createElement('span'); dots.className = 'dots';
      for (const [on, c] of [[x.dot, 'd-task'], [x.rem.length, 'd-rem'], [x.money.length, 'd-money']]) if (on) { const i = document.createElement('i'); i.className = 'dot ' + c; dots.appendChild(i); }
      b.append(n, dots);
      b.setAttribute('aria-label', [fmtDay.format(date(k)), x.tasks.length && `${x.tasks.length} tasks`, x.rem.length && `${x.rem.length} reminders`, x.money.length && `${x.money.length} money entries`].filter(Boolean).join(', '));
      cells.push(b);
    }
    els.grid.replaceChildren(...cells);
    drawDay(days.get(day));
  }

  function row(icon, text, sub, go) {
    const li = document.createElement('li'), b = document.createElement('button'), ic = document.createElement('span'), tx = document.createElement('span'), t = document.createElement('b'), s = document.createElement('small');
    b.type = 'button'; b.className = 'sr-item';
    ic.className = 'sr-ic'; ic.textContent = icon; tx.className = 'sr-tx'; t.textContent = text; s.textContent = sub;   // text, never HTML
    tx.append(t, s); b.append(ic, tx); li.appendChild(b);
    b.addEventListener('click', () => { els.dlg.close(); go(); });
    return li;
  }
  function drawDay(x) {
    const today = H.dayKey(), M = window.HustlMoney, out = [];
    els.dayName.textContent = (day === today ? 'Today · ' : '') + fmtDay.format(date(day));
    if (x) {
      for (const t of x.tasks.slice().sort((a, b) => H.order(a) - H.order(b))) {
        const n = H.stepCount(t), done = t.daily ? day === today && H.isDone(t) : !!t.done_at;
        out.push(row(done ? '☑' : '☐', t.text, [t.daily ? (t.weekdays ? '↻ ' + H.maskText(t.weekdays) : '↻ Daily') : day < today && !done ? 'Unfinished' : '', t.priority ? 'Top priority' : '', t.tag || '', n.all ? `${n.done}/${n.all} steps` : ''].filter(Boolean).join(' · '), () => H.showTask(t.id)));
      }
      for (const r of x.rem.sort((a, b) => a.at - b.at)) out.push(row('⏰', r.a.text, fmtTime.format(new Date(r.at)) + (r.a.done_at ? ' · Done' : '') + (r.a.repeat ? ' · ↻ ' + H.repeatText(r.a) : ''), () => H.showAlarm(r.a.id)));
      if (M) for (const e of x.money) out.push(row(M.label(e.category, e.kind)[0], e.note || M.label(e.category, e.kind)[1], `${e.kind === 'income' ? '+' : ''}${M.rupees(e.amount)}${e.coming ? ' · coming up' : ''}`, () => (e.coming ? H.openScreen('money') : M.show(e.id, e.kind))));
      const ticks = H.state.log[day] || 0;
      if (day <= today && ticks) { const p = document.createElement('li'); p.className = 'note'; p.textContent = `✓ ${ticks} ${ticks === 1 ? 'task' : 'tasks'} ticked off that day`; out.push(p); }
    }
    if (!out.length) { const p = document.createElement('li'); p.className = 'note'; p.textContent = 'Nothing on this day.'; out.push(p); }
    els.list.replaceChildren(...out);
    els.form.hidden = day < today;
    els.text.placeholder = day === today ? 'Add a task for today…' : `Add a task for ${H.dayText(day)}…`;
  }

  function go(by) {
    const d = date(month + '-01'); d.setMonth(d.getMonth() + by);
    month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    const today = H.dayKey();
    day = today.startsWith(month) ? today : month + '-01';
    draw();
  }
  function toToday() { day = H.dayKey(); month = day.slice(0, 7); draw(); }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.open.addEventListener('click', () => { els.text.value = ''; toToday(); els.dlg.showModal(); els.grid.querySelector('[aria-selected="true"]').focus(); });
    els.close.addEventListener('click', () => els.dlg.close());
    els.prev.addEventListener('click', () => go(-1));
    els.next.addEventListener('click', () => go(1));
    els.today.addEventListener('click', toToday);
    els.grid.addEventListener('click', e => { const b = e.target.closest('[data-day]'); if (b) { day = b.dataset.day; draw(); els.grid.querySelector(`[data-day="${day}"]`).focus(); } });
    els.grid.addEventListener('keydown', e => {
      const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (!by || !e.target.closest('[data-day]')) return;
      e.preventDefault();
      const d = date(day); d.setDate(d.getDate() + by);
      day = H.dayKey(d); month = day.slice(0, 7);
      draw();
      els.grid.querySelector(`[data-day="${day}"]`).focus();
    });
    let x0 = null, y0 = null;   // swipe left / right on the month
    els.grid.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    els.grid.addEventListener('touchend', e => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 2) go(dx < 0 ? 1 : -1);
    }, { passive: true });
    els.form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!els.text.value.trim() || day < H.dayKey()) return;
      await H.addTask(els.text.value, { day });
      els.text.value = '';
      H.render(); draw();
    });
    H.on(type => { if (els.dlg.open && ['tasks', 'alarms', 'expenses', 'expenses-merged'].includes(type)) draw(); });
  }
  window.HustlCalendar = { open: () => els.open.click() };
  init();
})();
