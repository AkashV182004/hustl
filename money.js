/* Money — the expense tracker tab. Add what you spent (amount, category, note, day), see each month's total,
   a monthly budget with how much is left, spending by category, and a day-by-day list you can edit.
   The data lives in app.js (saved on this device first) and sync.js syncs it to your account. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);

  const CATS = {
    food: ['🍔', 'Food'], groceries: ['🛒', 'Groceries'], transport: ['🚌', 'Travel'], shopping: ['🛍️', 'Shopping'],
    bills: ['💡', 'Bills'], fun: ['🎬', 'Fun'], health: ['💊', 'Health'], study: ['📚', 'Study'], other: ['📦', 'Other'],
  };
  const whole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
  const exact = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const rupees = n => (Math.round(n * 100) % 100 ? exact : whole).format(n);
  const roundRupees = n => whole.format(Math.round(n));   // the small boxes: whole rupees, so big numbers fit
  // Sum in paise, so ₹0.10 + ₹0.20 is exactly ₹0.30.
  const total = list => list.reduce((p, e) => p + Math.round(e.amount * 100), 0) / 100;

  const pad = n => String(n).padStart(2, '0');
  const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const monthDate = key => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
  const shiftMonth = (key, by) => { const d = monthDate(key); d.setMonth(d.getMonth() + by); return monthKey(d); };
  const fmtMonth = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' });
  const fmtMonthShort = new Intl.DateTimeFormat('en-IN', { month: 'long' });
  const fmtDay = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const dayDate = key => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));

  let H = null;
  let view = monthKey();     // the month on screen
  let editing = null;        // id of the expense in the form, or null when adding
  let cat = 'food';

  const els = {
    month: $('#moneyMonth'), prev: $('#moneyPrev'), next: $('#moneyNext'), monthName: $('#moneyMonthName'),
    total: $('#moneyTotal'), bar: $('#moneyBar'), barFill: $('#moneyBarFill'), budgetLine: $('#moneyBudgetLine'),
    today: $('#moneyToday'), todayLabel: $('#moneyTodayLabel'), avg: $('#moneyAvg'), count: $('#moneyCount'), budgetBtn: $('#moneyBudgetBtn'),
    form: $('#moneyForm'), formTitle: $('#moneyFormTitle'), amount: $('#moneyAmount'), cats: $('#moneyCats'), note: $('#moneyNote'),
    date: $('#moneyDate'), msg: $('#moneyMsg'), cancel: $('#moneyCancel'), save: $('#moneySave'),
    breakdownPanel: $('#moneyBreakdownPanel'), breakdown: $('#moneyBreakdown'), list: $('#moneyList'), empty: $('#moneyEmpty'),
    budgetDlg: $('#budgetDlg'), budgetForm: $('#budgetForm'), budgetAmount: $('#budgetAmount'), budgetMsg: $('#budgetMsg'), budgetCancel: $('#budgetCancel'),
  };

  const live = () => H.state.expenses.filter(e => !e.deleted);
  const inMonth = key => live().filter(e => e.spent_on.slice(0, 7) === key);
  const label = c => (CATS[c] || CATS.other);

  /* ---------------- Drawing ---------------- */
  function render() {
    if (!H) return;
    const now = new Date(), today = H.dayKey(now), thisMonth = monthKey(now);
    if (view > thisMonth) view = thisMonth;
    const list = inMonth(view);
    const spent = total(list);

    els.month.textContent = fmtMonth.format(monthDate(view));
    els.monthName.textContent = view === thisMonth ? 'this month' : fmtMonth.format(monthDate(view));
    els.next.disabled = view >= thisMonth;
    els.total.textContent = rupees(spent);

    // Budget
    const budget = H.state.budget.monthly || 0;
    els.bar.hidden = els.budgetLine.hidden = !budget;
    els.budgetBtn.textContent = budget ? `Budget: ${rupees(budget)} a month · Change` : 'Set a monthly budget';
    if (budget) {
      const pct = spent / budget * 100;
      const state = pct > 100 ? 'over' : pct >= 80 ? 'close' : 'ok';
      els.bar.dataset.state = els.budgetLine.dataset.state = state;
      els.barFill.style.width = Math.min(100, pct) + '%';
      els.bar.setAttribute('role', 'progressbar');
      els.bar.setAttribute('aria-label', 'Budget used');
      els.bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      els.budgetLine.textContent = spent > budget
        ? `${rupees(spent - budget)} over your ${rupees(budget)} budget`
        : `${rupees(budget - spent)} left of ${rupees(budget)}${state === 'close' ? ' · getting close' : ''}`;
    }

    // Today / per day / count
    const isNow = view === thisMonth;
    if (isNow) { els.todayLabel.textContent = 'Today'; els.today.textContent = roundRupees(total(list.filter(e => e.spent_on === today))); }
    else {
      const days = {}; list.forEach(e => { days[e.spent_on] = (days[e.spent_on] || 0) + Math.round(e.amount * 100); });
      els.todayLabel.textContent = 'Biggest day';
      els.today.textContent = roundRupees(Math.max(0, ...Object.values(days)) / 100);
    }
    const d = monthDate(view), daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    els.avg.textContent = roundRupees(spent / (isNow ? now.getDate() : daysInMonth));
    els.count.textContent = String(list.length);

    // By category
    const byCat = {};
    list.forEach(e => { byCat[e.category] = (byCat[e.category] || 0) + Math.round(e.amount * 100); });
    const rows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    els.breakdownPanel.hidden = !rows.length;
    const top = rows.length ? rows[0][1] : 1;
    els.breakdown.replaceChildren(...rows.map(([c, paise]) => {
      const li = document.createElement('li');
      li.className = 'mb-row';
      li.dataset.cat = c;
      const name = document.createElement('span'); name.className = 'mb-name'; name.textContent = `${label(c)[0]} ${label(c)[1]}`;
      const amt = document.createElement('span'); amt.className = 'mb-amt';
      amt.textContent = `${rupees(paise / 100)} · ${Math.round(paise / Math.max(1, spent * 100) * 100)}%`;
      const bar = document.createElement('span'); bar.className = 'mb-bar';
      const fill = document.createElement('i'); fill.style.width = Math.max(2, paise / top * 100) + '%';
      bar.appendChild(fill);
      li.append(name, amt, bar);
      return li;
    }));

    // Day by day, newest first
    const days = new Map();
    list.slice().sort((a, b) => (b.spent_on.localeCompare(a.spent_on) || b.updated_at.localeCompare(a.updated_at)))
      .forEach(e => { if (!days.has(e.spent_on)) days.set(e.spent_on, []); days.get(e.spent_on).push(e); });
    const yesterday = H.dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const items = [];
    for (const [day, es] of days) {
      const head = document.createElement('li');
      head.className = 'ml-day';
      const dn = document.createElement('span');
      dn.textContent = day === today ? 'Today' : day === yesterday ? 'Yesterday' : fmtDay.format(dayDate(day));
      const dt = document.createElement('span'); dt.textContent = rupees(total(es));
      head.append(dn, dt);
      items.push(head);
      for (const e of es) items.push(item(e));
    }
    els.list.replaceChildren(...items);
    els.empty.hidden = list.length > 0;
    els.empty.textContent = isNow ? 'Nothing spent this month yet. Add your first expense above.' : 'Nothing spent in this month.';
  }

  function item(e) {
    const li = document.createElement('li');
    li.className = 'ml-item' + (e.id === editing ? ' editing' : '');
    li.dataset.id = e.id;
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'ml-edit';
    edit.setAttribute('aria-label', `Edit ${rupees(e.amount)} ${label(e.category)[1]}${e.note ? ', ' + e.note : ''}`);
    const ic = document.createElement('span'); ic.className = 'ml-ic'; ic.textContent = label(e.category)[0]; ic.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span'); txt.className = 'ml-txt';
    const t1 = document.createElement('b'); t1.textContent = e.note || label(e.category)[1];
    const t2 = document.createElement('small'); t2.textContent = label(e.category)[1];
    txt.append(t1, t2);
    const amt = document.createElement('span'); amt.className = 'ml-amt'; amt.textContent = rupees(e.amount);
    edit.append(ic, txt, amt);
    edit.addEventListener('click', () => startEdit(e.id));
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'icon-plain ml-del';
    del.setAttribute('aria-label', `Delete ${rupees(e.amount)} ${label(e.category)[1]}`);
    del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.addEventListener('click', () => remove(e.id));
    li.append(edit, del);
    return li;
  }

  function drawCats() {
    els.cats.replaceChildren(...Object.entries(CATS).map(([key, [ic, name]]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip money-cat'; b.dataset.cat = key;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(key === cat));
      b.tabIndex = key === cat ? 0 : -1;
      b.textContent = `${ic} ${name}`;
      return b;
    }));
  }
  function pickCat(key, focus = false) {
    if (!CATS[key]) return;
    cat = key;
    els.cats.querySelectorAll('.money-cat').forEach(b => {
      const on = b.dataset.cat === key;
      b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
  }

  /* ---------------- Adding, editing, deleting ---------------- */
  function resetForm() {
    editing = null;
    els.form.reset();
    els.formTitle.textContent = 'Add an expense';
    els.save.textContent = 'Add expense';
    els.cancel.hidden = true;
    els.msg.textContent = '';
    setDate(H.dayKey());
  }
  function setDate(day) { els.date.max = H.dayKey(); els.date.value = day; }

  async function submit() {
    const input = { amount: els.amount.value, category: cat, note: els.note.value, spent_on: els.date.value || H.dayKey() };
    const r = editing ? await H.changeExpense(editing, input) : await H.addExpense(input);
    if (r.error) { els.msg.textContent = r.error; (/amount|spent|large/i.test(r.error) ? els.amount : els.date).focus(); return; }
    const e = r.expense, was = editing;
    view = e.spent_on.slice(0, 7);
    resetForm();
    render();
    H.toast(was ? 'Saved ✓' : `Added ${rupees(e.amount)} · ${label(e.category)[1]}`);
    if (!was) els.amount.focus({ preventScroll: true });
  }
  function startEdit(id) {
    const e = H.state.expenses.find(x => x.id === id && !x.deleted);
    if (!e) return;
    editing = id;
    els.amount.value = String(e.amount);
    els.note.value = e.note;
    setDate(e.spent_on);
    pickCat(e.category);
    els.formTitle.textContent = 'Edit expense';
    els.save.textContent = 'Save changes';
    els.cancel.hidden = false;
    els.msg.textContent = '';
    render();
    els.form.scrollIntoView({ block: 'start', behavior: 'smooth' });
    els.amount.focus({ preventScroll: true });
  }
  async function remove(id) {
    const e = H.state.expenses.find(x => x.id === id);
    if (!e) return;
    if (editing === id) resetForm();
    await H.deleteExpense(id);
    render();
    H.toast(`Deleted ${rupees(e.amount)} · ${label(e.category)[1]}`, { action: async () => { await H.restoreExpense(id); render(); }, actionLabel: 'Undo' });
  }

  /* ---------------- Budget ---------------- */
  function openBudget() {
    const b = H.state.budget.monthly || 0;
    els.budgetAmount.value = b ? String(b) : '';
    els.budgetMsg.textContent = '';
    els.budgetDlg.showModal();
    els.budgetAmount.focus();
  }
  async function saveBudget() {
    const r = await H.setBudget(els.budgetAmount.value.trim() || 0);
    if (r.error) { els.budgetMsg.textContent = r.error; return; }
    els.budgetDlg.close();
    render();
    H.toast(r.budget.monthly ? `Monthly budget: ${rupees(r.budget.monthly)}` : 'Budget removed');
  }

  /* ---------------- Boot ---------------- */
  async function init() {
    H = window.Hustl;
    await H.ready;
    drawCats();
    resetForm();
    els.form.addEventListener('submit', e => { e.preventDefault(); submit(); });
    els.cancel.addEventListener('click', () => { resetForm(); render(); });
    els.cats.addEventListener('click', e => { const b = e.target.closest('.money-cat'); if (b) pickCat(b.dataset.cat); });
    els.cats.addEventListener('keydown', e => {   // arrow keys move between categories, like radio buttons
      const keys = Object.keys(CATS), i = keys.indexOf(cat);
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      pickCat(keys[(i + step + keys.length) % keys.length], true);
    });
    els.prev.addEventListener('click', () => { view = shiftMonth(view, -1); render(); });
    els.next.addEventListener('click', () => { view = shiftMonth(view, 1); render(); });
    els.budgetBtn.addEventListener('click', openBudget);
    els.budgetForm.addEventListener('submit', e => { e.preventDefault(); saveBudget(); });
    els.budgetCancel.addEventListener('click', () => els.budgetDlg.close());
    H.on((type, detail) => {
      if (type === 'expenses-merged' || type === 'budget-merged') {
        if (editing && !H.state.expenses.some(x => x.id === editing && !x.deleted)) resetForm();   // deleted on another device
        render();
      } else if (type === 'screen' && detail === 'money') {
        if (!editing && els.date.value !== H.dayKey() && !els.amount.value) setDate(H.dayKey());   // a new day since last time
        render();
      }
    });
    render();
  }

  // From search: the right month, with the expense pointed out.
  async function show(id) {
    const e = H.state.expenses.find(x => x.id === id && !x.deleted);
    if (!e) return;
    await H.openScreen('money');
    view = e.spent_on.slice(0, 7);
    render();
    H.flash(els.list.querySelector(`[data-id="${CSS.escape(id)}"]`));
  }

  window.HustlMoney = { show, cats: CATS, render, get view() { return view; }, set view(v) { view = v; render(); } };
  init();
})();
