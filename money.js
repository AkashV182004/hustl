/* Money — the expense tracker tab. Add what you spent or what came in (amount, category, note, day), see each month's
   total and balance, a monthly budget with how much is left, spending by category, entries that repeat by themselves
   (rent, salary, subscriptions), and a day-by-day list you can edit.
   The data lives in app.js (saved on this device first) and sync.js syncs it to your account. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);

  const CATS = {
    food: ['🍔', 'Food'], groceries: ['🛒', 'Groceries'], transport: ['🚌', 'Travel'], shopping: ['🛍️', 'Shopping'],
    bills: ['💡', 'Bills'], fun: ['🎬', 'Fun'], health: ['💊', 'Health'], study: ['📚', 'Study'], other: ['📦', 'Other'],
  };
  const IN_CATS = { salary: ['💼', 'Salary'], pocket: ['👛', 'Pocket money'], business: ['🏪', 'Business'], gift: ['🎁', 'Gift'], refund: ['↩️', 'Refund'], other: ['💰', 'Other'] };
  const catsOf = k => (k === 'income' ? IN_CATS : CATS);
  const EVERY = { week: 'Every week', month: 'Every month', year: 'Every year', once: 'Once' };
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
  let kind = 'expense';      // what the form adds: an expense or an income
  let cat = 'food';
  let tab = 'spend';         // spend, goals or split
  let repEditing = null;     // id of the repeat being edited

  const els = {
    month: $('#moneyMonth'), prev: $('#moneyPrev'), next: $('#moneyNext'), monthName: $('#moneyMonthName'),
    total: $('#moneyTotal'), bar: $('#moneyBar'), barFill: $('#moneyBarFill'), budgetLine: $('#moneyBudgetLine'),
    today: $('#moneyToday'), todayLabel: $('#moneyTodayLabel'), avg: $('#moneyAvg'), count: $('#moneyCount'), budgetBtn: $('#moneyBudgetBtn'),
    form: $('#moneyForm'), formTitle: $('#moneyFormTitle'), amount: $('#moneyAmount'), cats: $('#moneyCats'), note: $('#moneyNote'),
    date: $('#moneyDate'), msg: $('#moneyMsg'), cancel: $('#moneyCancel'), save: $('#moneySave'),
    breakdownPanel: $('#moneyBreakdownPanel'), breakdown: $('#moneyBreakdown'), list: $('#moneyList'), empty: $('#moneyEmpty'),
    kinds: document.querySelectorAll('[data-money-kind]'), kindRow: $('#moneyKind'), repeat: $('#moneyRepeat'), scan: $('#moneyScan'),
    balance: $('#moneyBalance'), bIn: $('#moneyIn'), bOut: $('#moneyOut'), bLeft: $('#moneyLeft'), bLeftLabel: $('#moneyLeftLabel'), coming: $('#moneyComing'),
    repPanel: $('#repeatsPanel'), repList: $('#repeatsList'), repDlg: $('#repeatDlg'), repForm: $('#repeatForm'), repTitle: $('#repeatTitle'), repAmount: $('#repeatAmount'),
    repCat: $('#repeatCat'), repNote: $('#repeatNote'), repEvery: $('#repeatEvery'), repDate: $('#repeatDate'), repMsg: $('#repeatMsg'), repCancel: $('#repeatCancel'),
    remind: $('#moneyRemind'), repRemind: $('#repeatRemind'), repRemindRow: $('#repeatRemindRow'), tabs: document.querySelectorAll('[data-money-tab]'), monthPick: $('#screen-money .month-pick'),
    billsPanel: $('#billsPanel'), billsList: $('#billsList'), budgetCats: $('#budgetCats'), budgetSum: $('#budgetSum'),
    cmpPanel: $('#comparePanel'), cmpWith: $('#compareWith'), cmpHead: $('#compareHead'), cmpList: $('#compareList'), bars: $('#monthBars'),
    exp: $('#moneyExport'), expDlg: $('#exportDlg'), expForm: $('#exportForm'), expRange: $('#exportRange'), expCount: $('#exportCount'), expCancel: $('#exportCancel'), expShare: $('#exportShare'),
    budgetDlg: $('#budgetDlg'), budgetForm: $('#budgetForm'), budgetAmount: $('#budgetAmount'), budgetMsg: $('#budgetMsg'), budgetCancel: $('#budgetCancel'),
  };

  const live = () => H.state.expenses.filter(e => !e.deleted);
  const inMonth = key => live().filter(e => e.spent_on.slice(0, 7) === key);
  const incomeIn = key => H.state.incomes.filter(e => !e.deleted && e.spent_on.slice(0, 7) === key);
  const label = (c, k = 'expense') => (catsOf(k)[c] || catsOf(k).other);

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
    els.budgetBtn.textContent = budget ? `Budget: ${rupees(budget)} a month · Change` : Object.keys(H.state.budget.cats || {}).length ? 'Change category budgets' : 'Set a monthly budget';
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

    // Income and balance (once there is any income)
    const inc = incomeIn(view), came = total(inc), left = Math.round((came - spent) * 100) / 100;
    els.balance.hidden = !H.state.incomes.some(e => !e.deleted);
    els.bIn.textContent = roundRupees(came); els.bOut.textContent = roundRupees(spent);
    els.bLeft.textContent = roundRupees(Math.abs(left)); els.bLeftLabel.textContent = left < 0 ? 'Short by' : 'Left';
    els.balance.dataset.state = left < 0 ? 'minus' : 'plus';
    // Repeats still to come this month
    const endOfMonth = H.dayKey(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    const ahead = view !== thisMonth ? [] : H.state.repeats.filter(r => !r.deleted && r.kind === 'expense')
      .flatMap(r => H.repeatDays(r, r.starts_on, endOfMonth).filter(d => d > today && !H.isPaid(r, d)).map(() => r));
    els.coming.hidden = !ahead.length;
    els.coming.textContent = ahead.length ? `↻ Still to come this month: ${rupees(total(ahead))} (${ahead.length === 1 ? ahead[0].note || label(ahead[0].category)[1] : ahead.length + ' repeats'})` : '';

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
    const cats = H.state.budget.cats || {};
    const top = rows.length ? rows[0][1] : 1;
    for (const c of Object.keys(CATS)) if (cats[c] && !byCat[c]) rows.push([c, 0]);   // a budget nothing has been spent from yet
    els.breakdownPanel.hidden = !rows.length;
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
      const b = cats[c];
      if (b) {
        const left = Math.round(b * 100 - paise) / 100, pct = paise / (b * 100), say = document.createElement('span');
        bar.dataset.state = pct > 1 ? 'over' : pct >= .8 ? 'close' : 'ok';
        fill.style.width = Math.min(100, pct * 100) + '%';
        amt.textContent = `${rupees(paise / 100)} of ${rupees(b)}`;
        say.className = 'mb-left' + (left < 0 ? ' over' : '');
        say.textContent = left < 0 ? `${rupees(-left)} over` : `${rupees(left)} left${pct >= .8 ? ' · getting close' : ''}`;
        li.append(say);
      }
      return li;
    }));
    compare(isNow, now);
    renderBills(today);

    // Day by day, newest first
    const days = new Map();
    [...list.map(e => ({ ...e, kind: 'expense' })), ...inc.map(e => ({ ...e, kind: 'income' }))].sort((a, b) => (b.spent_on.localeCompare(a.spent_on) || b.updated_at.localeCompare(a.updated_at)))
      .forEach(e => { if (!days.has(e.spent_on)) days.set(e.spent_on, []); days.get(e.spent_on).push(e); });
    const yesterday = H.dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const items = [];
    for (const [day, es] of days) {
      const head = document.createElement('li');
      head.className = 'ml-day';
      const dn = document.createElement('span');
      dn.textContent = day === today ? 'Today' : day === yesterday ? 'Yesterday' : fmtDay.format(dayDate(day));
      const dt = document.createElement('span'); dt.textContent = rupees(total(es.filter(e => e.kind === 'expense')));
      head.append(dn, dt);
      items.push(head);
      for (const e of es) items.push(item(e));
    }
    els.list.replaceChildren(...items);
    els.empty.hidden = list.length + inc.length > 0;
    els.empty.textContent = isNow ? 'Nothing spent this month yet. Add your first expense above.' : 'Nothing spent in this month.';
    renderRepeats(today);
  }

  /* ---------------- Compared with the month before ---------------- */
  const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
  function compare(isNow, now) {
    const months = [5, 4, 3, 2, 1, 0].map(n => shiftMonth(view, -n)), sums = months.map(m => total(inMonth(m))), prev = months[4];
    els.cmpPanel.hidden = !sums.slice(0, 5).some(Boolean);
    if (els.cmpPanel.hidden) return;
    // this month so far is compared with the same days of the month before
    const upTo = isNow ? now.getDate() : 31, before = inMonth(prev).filter(e => Number(e.spent_on.slice(8)) <= upTo), cur = inMonth(view).filter(e => !isNow || Number(e.spent_on.slice(8)) <= upTo);
    const name = fmtMonthShort.format(monthDate(prev)), diff = Math.round(total(cur) * 100 - total(before) * 100) / 100;
    els.cmpWith.textContent = isNow ? `${name}, day 1 to ${upTo}` : name;
    els.cmpHead.textContent = !before.length ? `Nothing was spent ${isNow ? 'by this day in' : 'in'} ${name}.` : diff === 0 ? `The same as ${name}: ${rupees(total(cur))}.`
      : `${rupees(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${name} (${rupees(total(before))}).`;
    els.cmpHead.className = 'compare-head ' + (!before.length || !diff ? '' : diff > 0 ? 'cmp-more' : 'cmp-less');
    const by = {};
    cur.forEach(e => { by[e.category] = (by[e.category] || 0) + Math.round(e.amount * 100); });
    before.forEach(e => { by[e.category] = (by[e.category] || 0) - Math.round(e.amount * 100); });
    const moved = before.length ? Object.entries(by).filter(([, p]) => p).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5) : [];
    els.cmpList.replaceChildren(...moved.map(([c, p]) => {
      const li = document.createElement('li'), a = document.createElement('span'), b = document.createElement('span');
      a.textContent = `${label(c)[0]} ${label(c)[1]}`;
      b.textContent = `${p > 0 ? '▲' : '▼'} ${rupees(Math.abs(p) / 100)} ${p > 0 ? 'more' : 'less'}`; b.className = p > 0 ? 'cmp-more' : 'cmp-less';
      li.append(a, b);
      return li;
    }));
    const top = Math.max(...sums);
    els.bars.replaceChildren(...months.map((m, i) => {
      const b = document.createElement('button'), bar = document.createElement('i'), mon = document.createElement('span');
      b.type = 'button'; b.dataset.month = m;
      b.title = `${fmtMonth.format(monthDate(m))}: ${rupees(sums[i])}`; b.setAttribute('aria-label', b.title);
      if (m === view) b.setAttribute('aria-current', 'true');
      if (sums[i] && (m === view || sums[i] === top)) { const v = document.createElement('b'); v.textContent = '₹' + compact.format(sums[i]); b.append(v); }
      bar.style.height = Math.round(sums[i] / (top || 1) * 110) + 'px';
      mon.textContent = new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(monthDate(m));
      b.append(bar, mon);
      b.addEventListener('click', () => { view = m; render(); els.monthPick.scrollIntoView({ block: 'start' }); });
      return b;
    }));
  }

  /* ---------------- Bills coming up ---------------- */
  const daysTo = (day, today) => Math.round((dayDate(day) - dayDate(today)) / 864e5);
  const dueText = n => (n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`);
  // Bills with a reminder, from when it starts until the day before they are due (on the day they are added by themselves).
  function soonBills(today) {
    return H.state.repeats.filter(r => !r.deleted && r.kind === 'expense' && r.remind !== null && r.remind !== undefined)
      .map(r => { const day = H.nextDue(r); return day && { r, day, n: daysTo(day, today) }; }).filter(b => b && b.n <= Math.max(1, b.r.remind)).sort((a, b) => a.n - b.n);
  }
  function renderBills(today) {
    const list = soonBills(today);
    els.billsPanel.hidden = !list.length;
    els.billsList.replaceChildren(...list.map(({ r, day, n }) => {
      const li = document.createElement('li'), ic = document.createElement('span'), txt = document.createElement('span'), t1 = document.createElement('b'), t2 = document.createElement('small'), amt = document.createElement('span'), pay = document.createElement('button');
      li.className = 'bill-row';
      ic.className = 'ml-ic'; ic.textContent = label(r.category)[0]; ic.setAttribute('aria-hidden', 'true');
      txt.className = 'ml-txt'; t1.textContent = r.note || label(r.category)[1];
      t2.textContent = `${dueText(n)} · ${fmtDay.format(dayDate(day))}`; if (n <= 1) t2.className = 'soon';
      txt.append(t1, t2);
      amt.className = 'ml-amt'; amt.textContent = rupees(r.amount);
      pay.type = 'button'; pay.className = 'btn ghost small'; pay.textContent = 'Paid'; pay.setAttribute('aria-label', `Paid: ${t1.textContent}`);
      pay.addEventListener('click', async () => {
        pay.disabled = true;
        const x = await H.payRepeat(r.id, day);
        render();
        if (x.error) return H.toast(x.error);
        H.toast(`Paid: ${t1.textContent}, ${rupees(r.amount)}. Added to today.`, { actionLabel: 'Undo', duration: 6000, action: async () => { await H.changeMoney('expense', x.expense.id, { deleted: true }); render(); } });
      });
      li.append(ic, txt, amt, pay);
      return li;
    }));
  }
  // Opening Hustl says so too, once for each bill.
  async function tellBills() {
    const today = H.dayKey(), list = soonBills(today), told = await H.store.get('billsTold', {}), fresh = list.filter(b => !told[b.r.id + ':' + b.day]);
    if (!fresh.length) return;
    const keep = {};
    for (const b of list) keep[b.r.id + ':' + b.day] = 1;
    await H.store.set('billsTold', keep);
    const b = fresh[0];
    H.toast(fresh.length > 1 ? `🧾 ${fresh.length} bills coming up` : `🧾 ${b.r.note || label(b.r.category)[1]}, ${rupees(b.r.amount)}: ${dueText(b.n).toLowerCase()}`,
      { actionLabel: 'See', duration: 7000, action: () => showBills() });
  }
  async function showBills() { await H.openScreen('money'); setTab('spend'); view = monthKey(); render(); H.flash(els.billsPanel.hidden ? els.repPanel : els.billsPanel); }

  /* ---------------- A spreadsheet (CSV) ---------------- */
  function exportRows(range) {
    const key = range === 'all' ? '' : range;
    return [...live().map(e => ({ ...e, kind: 'expense' })), ...H.state.incomes.filter(e => !e.deleted).map(e => ({ ...e, kind: 'income' }))]
      .filter(e => e.spent_on.startsWith(key)).sort((a, b) => a.spent_on.localeCompare(b.spent_on) || a.updated_at.localeCompare(b.updated_at));
  }
  // Quoted when needed; words that a spreadsheet would run as a formula get a ' in front.
  const cell = v => { let s = String(v); if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  function csv(range) {
    const rows = exportRows(range).map(e => [e.spent_on, e.kind === 'income' ? 'Income' : 'Expense', cell(label(e.category, e.kind)[1]), cell(e.note), e.amount.toFixed(2)].join(','));
    return '\ufeff' + ['Date,Type,Category,Note,Amount (INR)', ...rows].join('\r\n') + '\r\n';   // (the mark at the start makes Excel read Tamil and ₹ correctly)
  }
  const csvFile = () => new File([csv(els.expRange.value)], `hustl-money-${els.expRange.value}.csv`, { type: 'text/csv' });
  function openExport() {
    const year = view.slice(0, 4);
    els.expRange.replaceChildren(...[[view, fmtMonth.format(monthDate(view))], [year, `All of ${year}`], ['all', 'Everything']].map(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; return o; }));
    let can = false;
    try { can = !!(navigator.canShare && navigator.canShare({ files: [csvFile()] })); } catch {}
    els.expShare.hidden = !can;
    countExport();
    els.expDlg.showModal();
  }
  function countExport() { const n = exportRows(els.expRange.value).length; els.expCount.textContent = n ? `${n} ${n === 1 ? 'entry' : 'entries'}` : 'Nothing to download for this.'; els.expForm.querySelector('[type="submit"]').disabled = els.expShare.disabled = !n; }
  function download() {
    const f = csvFile(), a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    els.expDlg.close();
    H.toast('Spreadsheet saved to your downloads');
  }

  /* ---------------- Spending / Savings / Split ---------------- */
  function setTab(t) {
    tab = t;
    els.tabs.forEach(b => { const on = b.dataset.moneyTab === t; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; $('#' + b.getAttribute('aria-controls')).hidden = !on; });
    els.monthPick.style.visibility = t === 'spend' ? '' : 'hidden';
    window.dispatchEvent(new CustomEvent('hustl:money-tab', { detail: t }));
  }

  function renderRepeats(today) {
    const list = H.state.repeats.filter(r => !r.deleted).map(r => [H.nextDue(r), r]).filter(([n, r]) => n || r.every !== 'once').sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    els.repPanel.hidden = !list.length;
    els.repList.replaceChildren(...list.map(([next, r]) => {
      const li = document.createElement('li');
      li.className = 'ml-item ' + r.kind; li.dataset.id = r.id;
      const name = r.note || label(r.category, r.kind)[1];
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'ml-edit'; edit.setAttribute('aria-label', `Edit repeat: ${name}`);
      const ic = document.createElement('span'); ic.className = 'ml-ic'; ic.textContent = label(r.category, r.kind)[0]; ic.setAttribute('aria-hidden', 'true');
      const txt = document.createElement('span'); txt.className = 'ml-txt';
      const t1 = document.createElement('b'); t1.textContent = name;
      const t2 = document.createElement('small'); t2.textContent = `${EVERY[r.every]} · ${r.every === 'once' ? '' : 'next '}${next ? fmtDay.format(dayDate(next)) : '—'}${r.remind === null || r.remind === undefined ? '' : ' · 🔔'}`;
      txt.append(t1, t2);
      const amt = document.createElement('span'); amt.className = 'ml-amt'; amt.textContent = (r.kind === 'income' ? '+' : '') + rupees(r.amount);
      edit.append(ic, txt, amt);
      edit.addEventListener('click', () => openRepeat(r.id, next));
      const stop = document.createElement('button');
      stop.type = 'button'; stop.className = 'icon-plain ml-del'; stop.setAttribute('aria-label', `${r.every === 'once' ? 'Remove' : 'Stop repeating'}: ${name}`);
      stop.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      stop.addEventListener('click', async () => {
        await H.stopRepeat(r.id); render();
        H.toast(r.every === 'once' ? `Removed ${name}` : `${name} won’t repeat any more. What’s already added stays.`, { actionLabel: 'Undo', duration: 6000, action: async () => { await H.stopRepeat(r.id, false); render(); } });
      });
      li.append(edit, stop);
      return li;
    }));
  }

  function item(e) {
    const li = document.createElement('li');
    li.className = 'ml-item ' + e.kind + (e.id === editing ? ' editing' : '');
    const label = c => (catsOf(e.kind)[c] || catsOf(e.kind).other);
    li.dataset.id = e.id;
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'ml-edit';
    edit.setAttribute('aria-label', `Edit ${rupees(e.amount)} ${label(e.category)[1]}${e.note ? ', ' + e.note : ''}`);
    const ic = document.createElement('span'); ic.className = 'ml-ic'; ic.textContent = label(e.category)[0]; ic.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span'); txt.className = 'ml-txt';
    const t1 = document.createElement('b'); t1.textContent = e.note || label(e.category)[1];
    const t2 = document.createElement('small'); t2.textContent = label(e.category)[1] + (e.photos && e.photos.length ? ' · 🧾' : '');
    txt.append(t1, t2);
    const amt = document.createElement('span'); amt.className = 'ml-amt'; amt.textContent = (e.kind === 'income' ? '+' : '') + rupees(e.amount);
    edit.append(ic, txt, amt);
    edit.addEventListener('click', () => startEdit(e.id, e.kind));
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'icon-plain ml-del';
    del.setAttribute('aria-label', `Delete ${rupees(e.amount)} ${label(e.category)[1]}`);
    del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    del.addEventListener('click', () => remove(e.id, e.kind));
    li.append(edit, del);
    return li;
  }

  function drawCats() {
    els.cats.replaceChildren(...Object.entries(catsOf(kind)).map(([key, [ic, name]]) => {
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
    if (!catsOf(kind)[key]) return;
    cat = key;
    els.cats.querySelectorAll('.money-cat').forEach(b => {
      const on = b.dataset.cat === key;
      b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
  }

  function setKind(k) {
    const changed = k !== kind;
    kind = k;
    els.kinds.forEach(b => b.setAttribute('aria-checked', String(b.dataset.moneyKind === k)));
    if (changed) { cat = k === 'income' ? 'salary' : 'food'; drawCats(); }
    words();
  }
  function words() {
    const inc = kind === 'income', rep = !editing && els.repeat.value;
    els.formTitle.textContent = editing ? (inc ? 'Edit income' : 'Edit expense') : inc ? 'Add income' : 'Add an expense';
    els.save.textContent = editing ? 'Save changes' : rep ? 'Add repeat' : inc ? 'Add income' : 'Add expense';
    els.note.placeholder = inc ? 'From whom? (optional)' : 'What was it? (optional)';
    els.kindRow.hidden = els.repeat.hidden = !!editing;
    els.scan.hidden = !!editing || inc;
    els.remind.hidden = !rep || inc;
    if (window.HustlReceipts) window.HustlReceipts.show(!inc && !rep);   // receipts: spending only, not repeats
    if (rep === 'once') els.save.textContent = inc ? 'Add income' : 'Add bill';
    els.date.max = rep ? '' : H.dayKey();
  }

  /* ---------------- Adding, editing, deleting ---------------- */
  function resetForm() {
    editing = null;
    if (window.HustlReceipts) window.HustlReceipts.reset(null);
    els.form.reset();
    setKind(kind);
    els.cancel.hidden = true;
    els.msg.textContent = '';
    setDate(H.dayKey());
  }
  function setDate(day) { els.date.max = !editing && els.repeat.value ? '' : H.dayKey(); els.date.value = day; }

  async function submit() {
    const every = editing ? '' : els.repeat.value;
    const input = { amount: els.amount.value, category: cat, note: els.note.value, spent_on: els.date.value || H.dayKey(),
      ...(kind === 'expense' && !every && window.HustlReceipts ? { photos: window.HustlReceipts.ids } : {}) };
    const r = editing ? await H.changeMoney(kind, editing, input) : every ? await H.addRepeat({ ...input, kind, every, starts_on: input.spent_on, remind: els.remind.value }) : await H.addMoney(kind, input);
    if (r.error) { els.msg.textContent = r.error; (/amount|spent|came in|large/i.test(r.error) ? els.amount : els.date).focus(); return; }
    const was = editing;
    if (r.repeat) {
      view = monthKey();
      resetForm(); render();
      const p = r.repeat, next = H.nextDue(p);
      if (p.remind !== null) H.askNotifications();
      H.toast(`↻ ${p.note || label(p.category, p.kind)[1]}: ${rupees(p.amount)} ${p.every === 'once' ? `on ${fmtDay.format(dayDate(p.starts_on))}` : `every ${p.every}${r.added.length ? ' (first one added)' : ''}. Next: ${fmtDay.format(dayDate(next))}`}`, { duration: 5000 });
      return;
    }
    const e = r[kind];
    view = e.spent_on.slice(0, 7);
    if (window.HustlReceipts && kind === 'expense') window.HustlReceipts.saved();
    resetForm();
    render();
    H.toast(was ? 'Saved ✓' : `Added ${kind === 'income' ? '+' : ''}${rupees(e.amount)} · ${label(e.category, kind)[1]}${kind === 'expense' ? catWarning(e) : ''}`);
    if (!was) els.amount.focus({ preventScroll: true });
  }
  // " · Food: ₹200 left" once a category's budget gets close
  function catWarning(e) {
    const b = (H.state.budget.cats || {})[e.category];
    if (!b || e.spent_on.slice(0, 7) !== monthKey()) return '';
    const left = Math.round(b * 100 - total(inMonth(monthKey()).filter(x => x.category === e.category)) * 100) / 100;
    return left < 0 ? `. ${label(e.category)[1]} is ${rupees(-left)} over its budget` : left <= b * .2 ? `. ${rupees(left)} left for ${label(e.category)[1]}` : '';
  }
  const find = (id, k) => (k === 'income' ? H.state.incomes : H.state.expenses).find(x => x.id === id);
  function startEdit(id, k = 'expense') {
    const e = find(id, k);
    if (!e || e.deleted) return;
    editing = id;
    setKind(k);
    els.amount.value = String(e.amount);
    els.note.value = e.note;
    els.repeat.value = '';
    if (window.HustlReceipts) window.HustlReceipts.reset(k === 'expense' ? e : null);
    words();
    setDate(e.spent_on);
    pickCat(e.category);
    els.cancel.hidden = false;
    els.msg.textContent = '';
    render();
    els.form.scrollIntoView({ block: 'start', behavior: 'smooth' });
    els.amount.focus({ preventScroll: true });
  }
  async function remove(id, k = 'expense') {
    const e = find(id, k);
    if (!e) return;
    if (editing === id) resetForm();
    await H.changeMoney(k, id, { deleted: true });
    render();
    H.toast(`Deleted ${rupees(e.amount)} · ${label(e.category, k)[1]}`, { action: async () => { await H.changeMoney(k, id, { deleted: false }); render(); }, actionLabel: 'Undo' });
  }

  /* ---------------- Editing a repeat ---------------- */
  function openRepeat(id, next) {
    const r = H.state.repeats.find(x => x.id === id && !x.deleted);
    if (!r) return;
    repEditing = id;
    els.repTitle.textContent = r.kind === 'income' ? 'Repeating income' : 'Repeating expense';
    els.repAmount.value = String(r.amount); els.repNote.value = r.note; els.repEvery.value = r.every;
    els.repDate.value = next || r.starts_on; els.repDate.dataset.was = els.repDate.value; els.repDate.min = H.dayKey();
    els.repCat.replaceChildren(...Object.entries(catsOf(r.kind)).map(([k, [ic, name]]) => { const o = document.createElement('option'); o.value = k; o.textContent = `${ic} ${name}`; o.selected = k === r.category; return o; }));
    els.repRemindRow.hidden = r.kind !== 'expense';
    els.repRemind.value = r.remind === null || r.remind === undefined ? '' : String(r.remind);
    els.repMsg.textContent = '';
    els.repDlg.showModal();
  }
  async function saveRepeat() {
    const changes = { amount: els.repAmount.value, category: els.repCat.value, note: els.repNote.value, every: els.repEvery.value, remind: els.repRemind.value };
    if (els.repDate.value !== els.repDate.dataset.was) changes.starts_on = els.repDate.value || 'x';   // only when they moved it
    const r = await H.changeRepeat(repEditing, changes);
    if (r.error) { els.repMsg.textContent = r.error; return; }
    els.repDlg.close();
    if (r.repeat.remind !== null) H.askNotifications();
    render();
    H.toast('Saved ✓ From the next one on.');
  }

  /* ---------------- Budget ---------------- */
  function openBudget() {
    const b = H.state.budget.monthly || 0;
    els.budgetAmount.value = b ? String(b) : '';
    els.budgetCats.replaceChildren(...Object.entries(CATS).map(([c, [ic, name]]) => {
      const l = document.createElement('label'), s = document.createElement('span'), i = document.createElement('input');
      s.textContent = `${ic} ${name}`;
      i.className = 'field'; i.type = 'text'; i.inputMode = 'decimal'; i.maxLength = 14; i.autocomplete = 'off'; i.placeholder = 'No budget'; i.dataset.cat = c;
      i.value = (H.state.budget.cats || {})[c] || '';
      l.append(s, i);
      return l;
    }));
    budgetSum();
    els.budgetMsg.textContent = '';
    els.budgetDlg.showModal();
    els.budgetAmount.focus();
  }
  const catBudgets = () => Object.fromEntries([...els.budgetCats.querySelectorAll('input')].map(i => [i.dataset.cat, i.value.trim()]));
  function budgetSum() {
    const sum = Object.values(catBudgets()).reduce((p, v) => p + Math.round((H.parseAmount(v) || 0) * 100), 0) / 100, all = H.parseAmount(els.budgetAmount.value || 0);
    els.budgetSum.textContent = !sum ? '' : `The categories add up to ${rupees(sum)}${all && sum > all ? `, more than your ${rupees(all)} for the month` : ''}.`;
  }
  async function saveBudget() {
    const r = await H.setBudget(els.budgetAmount.value.trim() || 0, catBudgets());
    if (r.error) { els.budgetMsg.textContent = r.error; return; }
    els.budgetDlg.close();
    render();
    const n = Object.keys(r.budget.cats || {}).length;
    H.toast(r.budget.monthly ? `Monthly budget: ${rupees(r.budget.monthly)}` : n ? 'Category budgets saved ✓' : 'Budget removed');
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
      const keys = Object.keys(catsOf(kind)), i = keys.indexOf(cat);
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      pickCat(keys[(i + step + keys.length) % keys.length], true);
    });
    els.kinds.forEach(b => b.addEventListener('click', () => setKind(b.dataset.moneyKind)));
    els.repeat.addEventListener('change', () => { words(); if (!els.repeat.value && els.date.value > H.dayKey()) setDate(H.dayKey()); });
    els.scan.addEventListener('click', () => window.HustlAI && window.HustlAI.scanBill());
    els.repForm.addEventListener('submit', e => { e.preventDefault(); saveRepeat(); });
    els.repCancel.addEventListener('click', () => els.repDlg.close());
    els.prev.addEventListener('click', () => { view = shiftMonth(view, -1); render(); });
    els.next.addEventListener('click', () => { view = shiftMonth(view, 1); render(); });
    els.budgetBtn.addEventListener('click', openBudget);
    els.budgetForm.addEventListener('submit', e => { e.preventDefault(); saveBudget(); });
    els.budgetCancel.addEventListener('click', () => els.budgetDlg.close());
    els.budgetForm.addEventListener('input', budgetSum);
    els.tabs.forEach(b => b.addEventListener('click', () => setTab(b.dataset.moneyTab)));
    $('#moneyTabs').addEventListener('keydown', e => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const all = [...els.tabs], n = all[(all.findIndex(b => b.dataset.moneyTab === tab) + step + all.length) % all.length];
      setTab(n.dataset.moneyTab); n.focus();
    });
    els.exp.addEventListener('click', openExport);
    els.expRange.addEventListener('change', countExport);
    els.expForm.addEventListener('submit', e => { e.preventDefault(); download(); });
    els.expCancel.addEventListener('click', () => els.expDlg.close());
    els.expShare.addEventListener('click', async () => { try { await navigator.share({ files: [csvFile()] }); els.expDlg.close(); } catch (e) { if (e && e.name !== 'AbortError') H.toast('Sharing didn’t work. Try Download.'); } });
    H.on((type, detail) => {
      if (type === 'expenses-merged' || type === 'budget-merged') {
        if (editing && !(find(editing, kind) && !find(editing, kind).deleted)) resetForm();   // deleted on another device
        render();
      } else if (type === 'screen' && detail === 'money') {
        if (!editing && els.date.value !== H.dayKey() && !els.amount.value) setDate(H.dayKey());   // a new day since last time
        render();
      } else if (type === 'open' && detail.type === 'bills') showBills();
    });
    setTab('spend');
    render();
    if (H.takeOpen('bills')) showBills(); else setTimeout(tellBills, 2500);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (!$('#screen-money').hidden) render(); setTimeout(tellBills, 1500); } });
  }

  // From search: the right month, with the expense pointed out.
  async function show(id, k = 'expense') {
    const e = find(id, k);
    if (!e || e.deleted) return;
    await H.openScreen('money');
    setTab('spend');
    view = e.spent_on.slice(0, 7);
    render();
    H.flash(els.list.querySelector(`[data-id="${CSS.escape(id)}"]`));
  }

  // What Hustl AI read from a receipt (receipts.js): into the form, to check before adding.
  function fill({ amount, category, note, day }) {
    if (amount) els.amount.value = String(amount);
    if (CATS[category]) pickCat(category);
    if (note) els.note.value = note;
    if (day) setDate(day);
    els.msg.textContent = '';
    els.amount.focus({ preventScroll: true });
  }
  // A new expense, ready on screen (a shared screenshot starts here).
  async function startExpense() {
    await H.openScreen('money');
    setTab('spend');
    if (editing) resetForm();
    els.repeat.value = '';
    setKind('expense');
    els.form.scrollIntoView({ block: 'start' });
  }

  window.HustlMoney = { show, fill, startExpense, setTab, csv, cats: CATS, incomeCats: IN_CATS, label, rupees, total, monthKey, render, get tab() { return tab; }, get view() { return view; }, set view(v) { view = v; render(); } };
  init();
})();
