/* Monthly report: tasks, streak, focus time and money of one month on one page, and a picture of it to share.
   Everything comes from this device, so it works offline; nothing is sent unless you share the picture yourself. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, M = null, month = null;
  const els = { opens: [...document.querySelectorAll('[data-report]')], dlg: $('#reportMonthDlg'), prev: $('#repPrev'), next: $('#repNext'), title: $('#repMonth'), close: $('#repClose'), body: $('#repBody'), share: $('#repShare'), money: $('#repMoney') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const pad = n => String(n).padStart(2, '0');
  const date = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +(k.slice(8, 10) || 1));
  const shift = (m, n) => { const d = date(m); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const fmtMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }), fmtShort = new Intl.DateTimeFormat(undefined, { month: 'long' });
  const sum = l => l.reduce((p, e) => p + Math.round(e.amount * 100), 0) / 100;
  const hours = m => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);
  const thisMonth = () => H.dayKey().slice(0, 7);

  // Every number of one month.
  function collect(m) {
    const st = H.state, last = new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate(), today = H.dayKey(), days = [];
    for (let d = 1; d <= last; d++) { const k = `${m}-${pad(d)}`; days.push({ k, n: st.log[k] || 0, future: k > today }); }
    const ticks = days.reduce((p, d) => p + d.n, 0), active = days.filter(d => d.n > 0).length, past = days.filter(d => !d.future).length;
    let best = 0, run = 0;
    for (const d of days) { run = d.n > 0 ? run + 1 : 0; best = Math.max(best, run); }
    const top = days.reduce((p, d) => (d.n > (p ? p.n : 0) ? d : p), null);
    const flog = (window.HustlFocus && window.HustlFocus.log) || {}, focus = Object.entries(flog).reduce((p, [k, v]) => (k.startsWith(m) ? p + (Number(v) || 0) : p), 0);
    const inM = l => l.filter(e => !e.deleted && e.spent_on.startsWith(m)), spentL = inM(st.expenses), spent = sum(spentL), income = sum(inM(st.incomes)), by = {};
    spentL.forEach(e => { by[e.category] = (by[e.category] || 0) + Math.round(e.amount * 100); });
    const cats = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, p]) => ({ c, amount: p / 100 }));
    const prevL = st.expenses.filter(e => !e.deleted && e.spent_on.startsWith(shift(m, -1)) && (m !== thisMonth() || e.spent_on.slice(8) <= today.slice(8)));
    const saved = Math.round(st.goalMoves.reduce((p, x) => (!x.deleted && x.moved_on.startsWith(m) && st.goals.some(g => g.id === x.goal_id && !g.deleted) ? p + x.amount * 100 : p), 0)) / 100;
    return { m, days, ticks, active, past, best, top, focus, spent, income, cats, prev: sum(prevL), hasPrev: prevL.length > 0, saved, budget: st.budget.monthly || 0, entries: spentL.length };
  }
  const empty = r => !r.ticks && !r.focus && !r.entries && !r.income && !r.saved;

  function tile(name, value, sub) { const d = el('div', 'rep-tile'); d.append(el('span', '', name), el('b', '', value)); if (sub) d.append(el('small', '', sub)); return d; }
  function draw() {
    const r = collect(month), now = month === thisMonth(), out = [];
    els.title.textContent = fmtMonth.format(date(month));
    els.next.disabled = now;
    els.share.disabled = empty(r);
    if (empty(r)) { els.body.replaceChildren(el('p', 'note', now ? 'Nothing in this month yet. Tick off a task or add an expense, and it shows up here.' : 'Nothing was recorded in this month.')); return; }
    const t = el('section', 'rep-sec'); t.append(el('h4', '', 'Tasks and streak'));
    const g1 = el('div', 'rep-tiles');
    g1.append(tile('Tasks done', String(r.ticks)), tile('Active days', `${r.active} of ${r.past}`), tile('Longest streak', `${r.best} ${r.best === 1 ? 'day' : 'days'}`), tile('Focus time', r.focus ? hours(r.focus) : '—'));
    const grid = el('div', 'rep-grid'), max = Math.max(1, ...r.days.map(d => d.n));
    grid.setAttribute('role', 'img'); grid.setAttribute('aria-label', `${r.ticks} tasks on ${r.active} days`);
    for (let i = 0; i < (date(month).getDay() + 6) % 7; i++) grid.append(el('i', 'out'));
    for (const d of r.days) { const c = el('i', d.future ? 'future' : d.n ? 'l' + Math.min(4, Math.ceil(d.n / max * 4)) : '', String(+d.k.slice(8))); c.title = `${+d.k.slice(8)}: ${d.n}`; grid.append(c); }
    t.append(g1, grid);
    if (r.top) t.append(el('p', 'note', `Your busiest day was ${new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric' }).format(date(r.top.k))}: ${r.top.n} ${r.top.n === 1 ? 'task' : 'tasks'}.`));
    out.push(t);
    if (r.entries || r.income || r.saved) {
      const m = el('section', 'rep-sec'); m.append(el('h4', '', 'Money'));
      const g2 = el('div', 'rep-tiles');
      const diff = Math.round((r.spent - r.prev) * 100) / 100, pname = fmtShort.format(date(shift(month, -1)));
      g2.append(tile('Spent', M.rupees(r.spent), r.hasPrev ? (diff === 0 ? `same as ${pname}` : `${M.rupees(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${pname}${now ? ' by this day' : ''}`) : ''));
      if (r.income) g2.append(tile('Came in', M.rupees(r.income), r.income >= r.spent ? `${M.rupees(Math.round((r.income - r.spent) * 100) / 100)} left` : `${M.rupees(Math.round((r.spent - r.income) * 100) / 100)} over`));
      if (r.budget) g2.append(tile('Budget', `${Math.round(r.spent / r.budget * 100)}% used`, r.spent > r.budget ? `${M.rupees(Math.round((r.spent - r.budget) * 100) / 100)} over` : `${M.rupees(Math.round((r.budget - r.spent) * 100) / 100)} left`));
      if (r.saved) g2.append(tile('Put in savings', M.rupees(r.saved)));
      m.append(g2);
      if (r.cats.length) {
        const ul = el('ul', 'rep-cats');
        for (const c of r.cats) { const li = el('li'), bar = el('i'); bar.style.width = Math.max(2, Math.round(c.amount / r.cats[0].amount * 100)) + '%'; const b = el('span', 'rep-bar'); b.append(bar); li.append(el('span', '', `${M.label(c.c)[0]} ${M.label(c.c)[1]}`), el('b', '', M.rupees(c.amount)), b); ul.append(li); }
        m.append(ul);
      }
      out.push(m);
    }
    els.body.replaceChildren(...out);
    els.body.scrollTop = 0;
  }

  /* ---------------- A picture to share ---------------- */
  function picture(r, withMoney) {
    const W = 1080, c = document.createElement('canvas');
    const money = withMoney && (r.entries || r.income || r.saved), h = 1060 + (money ? 250 + r.cats.length * 64 : 0);
    c.width = W; c.height = h;
    const x = c.getContext('2d'), font = (px, w = 600) => { x.font = `${w} ${px}px Inter, system-ui, sans-serif`; };
    x.fillStyle = '#3a2414'; x.fillRect(0, 0, W, h);
    x.fillStyle = '#f3e9d2'; x.fillRect(40, 40, W - 80, h - 80);
    ['#c9a227', '#c8642b', '#8a4a2c', '#6b7a3a'].forEach((col, i) => { x.fillStyle = col; x.fillRect(40 + i * (W - 80) / 4, 40, (W - 80) / 4, 18); });
    x.fillStyle = '#2b1d14'; x.textBaseline = 'top';
    x.font = "900 68px 'Playfair Display', Georgia, serif"; x.fillText(fmtMonth.format(date(r.m)), 90, 100, W - 180);
    font(30, 500); x.fillStyle = '#6b5640'; x.fillText('My month in Hustl', 90, 190);
    const box = (px, py, name, value) => { x.fillStyle = '#e8d9b5'; x.fillRect(px, py, 435, 130); x.fillStyle = '#6b5640'; font(28, 500); x.fillText(name, px + 24, py + 18); x.fillStyle = '#2b1d14'; font(48, 800); x.fillText(value, px + 24, py + 60, 390); };
    box(90, 260, 'Tasks done', String(r.ticks)); box(555, 260, 'Active days', `${r.active} of ${r.past}`);
    box(90, 410, 'Longest streak', `${r.best} ${r.best === 1 ? 'day' : 'days'}`); box(555, 410, 'Focus time', r.focus ? hours(r.focus) : '—');
    const cell = 118, max = Math.max(1, ...r.days.map(d => d.n)), off = (date(r.m).getDay() + 6) % 7, cols = ['#e8d9b5', '#d3cf9f', '#aeb273', '#8a9450', '#5f6d2f'];
    r.days.forEach((d, i) => { const p = i + off, px = 90 + (p % 7) * 129, py = 580 + Math.floor(p / 7) * 66, l = d.n ? Math.min(4, Math.ceil(d.n / max * 4)) : 0; x.fillStyle = d.future ? '#efe4cb' : cols[l]; x.fillRect(px, py, cell, 56); x.fillStyle = l > 2 ? '#fff' : '#6b5640'; font(24, 600); x.fillText(String(+d.k.slice(8)), px + 12, py + 14); });
    if (money) {
      let y = 1000;
      x.fillStyle = '#2b1d14'; font(34, 800); x.fillText('Money', 90, y); y += 60;
      font(32, 600);
      x.fillText(`Spent ${M.rupees(r.spent)}${r.income ? `   ·   Came in ${M.rupees(r.income)}` : ''}${r.saved ? `   ·   Saved ${M.rupees(r.saved)}` : ''}`, 90, y, W - 180); y += 64;
      for (const k of r.cats) { x.fillStyle = '#e8d9b5'; x.fillRect(90, y + 40, W - 180, 12); x.fillStyle = '#c8642b'; x.fillRect(90, y + 40, Math.max(6, (W - 180) * k.amount / r.cats[0].amount), 12); x.fillStyle = '#2b1d14'; font(28, 600); x.fillText(M.label(k.c)[1], 90, y); const v = M.rupees(k.amount); x.fillText(v, W - 90 - x.measureText(v).width, y); y += 64; }
    }
    return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('no picture'))), 'image/png'));
  }
  async function share() {
    const r = collect(month);
    els.share.disabled = true;
    try {
      const blob = await picture(r, els.money.checked), name = `hustl-${r.m}.png`, file = new File([blob], name, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
        try { await navigator.share({ files: [file], title: 'Hustl' }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      H.toast('Picture saved');
    } catch { H.toast('Couldn’t make the picture. Please try again.'); }
    finally { els.share.disabled = false; }
  }
  function open(m = thisMonth()) { month = m; els.money.checked = false; if (!els.dlg.open) els.dlg.showModal(); draw(); }

  // In the first days of a month: last month's report is ready (said once).
  async function announce() {
    if (new Date().getDate() > 5) return;
    const last = shift(thisMonth(), -1);
    if ((await H.store.get('reportTold', null)) === last || empty(collect(last))) return;
    await H.store.set('reportTold', last);
    H.toast(`📊 Your ${fmtShort.format(date(last))} report is ready`, { duration: 9000, actionLabel: 'Open', action: () => open(last) });
  }
  async function init() {
    H = window.Hustl; M = window.HustlMoney;
    await H.ready;
    els.opens.forEach(b => b.addEventListener('click', () => open(b.dataset.report === 'money' && M.view ? M.view : thisMonth())));
    els.close.addEventListener('click', () => els.dlg.close());
    els.prev.addEventListener('click', () => { month = shift(month, -1); draw(); });
    els.next.addEventListener('click', () => { if (month < thisMonth()) { month = shift(month, 1); draw(); } });
    els.share.addEventListener('click', share);
    setTimeout(announce, 4000);
  }
  window.HustlReport = { open, collect, picture };
  init();
})();
