/* Habits: how each daily task is going. A daily task keeps the days it was ticked (task.habit, app.js: { from, days }),
   so here are its run, its best run, the share of days this month and in the last 30, and a grid of the last 18 weeks.
   Only the days a task is meant for count (a Mon/Thu task isn't "missed" on a Tuesday), and today isn't missed until it's over.
   All worked out on the device. HustlHabits.stats(task, now) is pure, for the tests. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const WEEKS = 18;
  const pad = n => String(n).padStart(2, '0');
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const add = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const say = s => (window.HustlLang && window.HustlLang.look(s)) || s;   // for words put next to a name or a date
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  let H = null, focusId = null, jump = false;   // the task it was opened for stays marked while it's open
  const els = { dlg: $('#habitDlg'), body: $('#habitBody'), close: $('#habitClose'), open: $('#habitsOpen'), fromTask: $('#taskEditHabit'), taskDlg: $('#taskEditDlg') };

  // What a daily task's ticks add up to. state(k): 'done' | 'miss' | 'open' (today, not yet) | 'off' (not its day, or before counting began) | 'future'.
  function stats(t, now = new Date()) {
    const today = key(now), h = t.habit && t.habit.from ? t.habit : { from: today, days: [] };
    const done = new Set(h.days || []);
    const from = h.from < today ? h.from : today;
    const on = k => !t.weekdays || !!(t.weekdays & (1 << parse(k).getDay()));
    const state = k => k > today ? 'future' : k < from || !on(k) ? 'off' : done.has(k) ? 'done' : k === today ? 'open' : 'miss';
    // Runs: days it was meant for, in a row, all ticked (days it wasn't meant for don't break a run; today not yet ticked doesn't either).
    let run = 0, best = 0, cur = 0;
    for (let d = parse(from); key(d) <= today; d = add(d, 1)) {
      const s = state(key(d));
      if (s === 'done') { cur++; best = Math.max(best, cur); } else if (s === 'miss') cur = 0;
    }
    run = cur;
    const share = since => {   // ticked days / days it was meant for, from `since` to today (today counts once ticked)
      let n = 0, of = 0;
      for (let d = parse(since > from ? since : from); key(d) <= today; d = add(d, 1)) {
        const s = state(key(d));
        if (s === 'done') { n++; of++; } else if (s === 'miss') of++;
      }
      return { n, of, pct: of ? Math.round(n / of * 100) : null };
    };
    return { from, run, best, month: share(today.slice(0, 8) + '01'), last30: share(key(add(now, -29))), state, total: done.size };
  }

  // The grid: WEEKS columns (Monday first), the newest week on the right.
  function grid(t, s, now) {
    const box = el('div', 'hb-grid');
    const mon = add(now, -((now.getDay() + 6) % 7));            // this week's Monday
    const start = add(mon, -7 * (WEEKS - 1));
    for (let w = 0; w < WEEKS; w++) {
      const col = el('div', 'hb-week');
      for (let i = 0; i < 7; i++) {
        const k = key(add(start, w * 7 + i));
        const c = el('i', 'hb-cell ' + s.state(k));
        c.title = `${say(H.dayText(k))}: ${say({ done: 'done ✓', miss: 'missed', open: 'not yet', off: '–', future: '' }[s.state(k)])}`;
        col.append(c);
      }
      box.append(col);
    }
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', s.last30.of ? `Done on ${s.last30.n} of ${s.last30.of} ${s.last30.of === 1 ? 'day' : 'days'} in the last 30 days` : 'Nothing to show yet');
    return box;
  }

  function card(t, now) {
    const s = stats(t, now), li = el('li', 'panel hb-card');
    li.dataset.task = t.id;
    const head = el('div', 'hb-head');
    head.append(el('b', 'hb-name', t.text), el('small', 'muted', t.weekdays ? '↻ ' + H.maskText(t.weekdays) : '↻ Every day'));
    const nums = el('div', 'hb-nums');
    const num = (v, label) => { const d = el('div', 'hb-num'); d.append(el('b', '', v), el('span', '', label)); return d; };
    nums.append(num(`${s.run}`, s.run === 1 ? 'day in a row' : 'days in a row'), num(`${s.best}`, 'best run'),
      num(s.month.pct === null ? '–' : `${s.month.pct}%`, 'this month'));
    const line = el('p', 'note hb-line', s.last30.of > 1 ? `Done on ${s.last30.n} of the last ${s.last30.of} days it was meant for.`
      : s.last30.of === 1 ? `Counting from ${say(H.dayText(s.from))}.` : `Counting from ${say(H.dayText(s.from))}. Tick it to start.`);
    li.append(head, nums, grid(t, s, now), line);
    return li;
  }

  function draw() {
    if (!els.dlg.open) return;
    const now = new Date();
    const list = H.state.tasks.filter(t => !t.deleted && t.daily).sort((a, b) => H.order(a) - H.order(b));
    if (!list.length) { els.body.replaceChildren(el('p', 'note', 'Daily tasks show here: add one with ↻ Daily task or ↻ Weekly, and tick it each day.')); return; }
    const ul = el('ul', 'plain-list hb-list');
    list.forEach(t => ul.append(card(t, now)));
    const legend = el('p', 'hb-key muted');
    for (const [c, w] of [['done', 'Done'], ['miss', 'Missed'], ['off', 'Not its day']]) { const k = el('span', ''); k.append(el('i', 'hb-cell ' + c), el('span', '', w)); legend.append(k); }
    els.body.replaceChildren(legend, ul);
    const c = focusId && els.body.querySelector(`[data-task="${CSS.escape(focusId)}"]`);
    if (c) { c.classList.add('hb-focus'); if (jump) c.scrollIntoView({ block: 'nearest' }); }
    jump = false;
  }
  function open(id = null) { focusId = id; jump = !!id; els.dlg.showModal(); draw(); }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.open.addEventListener('click', () => open());
    els.close.addEventListener('click', () => els.dlg.close());
    els.dlg.addEventListener('close', () => { focusId = null; });
    let taskId = null;
    window.addEventListener('hustl:task-edit', e => {
      taskId = e.detail.id;
      const t = H.state.tasks.find(x => x.id === taskId);
      els.fromTask.hidden = !(t && t.daily);
    });
    els.fromTask.addEventListener('click', () => { els.taskDlg.close(); open(taskId); });
    H.on(type => { if (type === 'tasks' || type === 'tasks-merged') draw(); });
  }

  window.HustlHabits = { open, stats };
  init();
})();
