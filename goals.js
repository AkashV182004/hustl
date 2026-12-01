/* Savings goals (Money → Savings): name what you're saving for, put money in or take some out, and see how far you are.
   It only keeps count: nothing here is spending. The data lives in app.js (saved on this device first) and sync.js syncs it. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, M = null, editing = null, moving = null, sign = 1;
  const els = { total: $('#goalsTotal'), list: $('#goalsList'), empty: $('#goalsEmpty'), add: $('#goalNew'),
    dlg: $('#goalDlg'), form: $('#goalForm'), title: $('#goalTitle'), name: $('#goalName'), target: $('#goalTarget'), due: $('#goalDue'), msg: $('#goalMsg'), del: $('#goalDelete'), cancel: $('#goalCancel'),
    mDlg: $('#moveDlg'), mForm: $('#moveForm'), mTitle: $('#moveTitle'), mNote: $('#moveNote'), mAmount: $('#moveAmount'), mMsg: $('#moveMsg'), mSave: $('#moveSave'), mCancel: $('#moveCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const dayDate = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const fmt = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const button = (text, cls, fn, aria) => { const b = el('button', 'btn small ' + cls, text); b.type = 'button'; if (aria) b.setAttribute('aria-label', aria); b.addEventListener('click', fn); return b; };

  // "₹2,000 a month gets you there by 1 Jun 2027"
  function pace(g, left) {
    if (!g.due_on) return '';
    const days = Math.round((dayDate(g.due_on) - dayDate(H.dayKey())) / 864e5);
    if (days < 0) return `The date was ${fmt.format(dayDate(g.due_on))}. Tap Edit to change it.`;
    if (days === 0) return `Today is the day. ${M.rupees(left)} to go.`;
    if (days <= 14) return `${M.rupees(Math.ceil(left / days))} a day gets you there by ${fmt.format(dayDate(g.due_on))}.`;
    if (days <= 60) return `${M.rupees(Math.ceil(left / (days / 7)))} a week gets you there by ${fmt.format(dayDate(g.due_on))}.`;
    return `${M.rupees(Math.ceil(left / (days / 30.44)))} a month gets you there by ${fmt.format(dayDate(g.due_on))}.`;
  }

  function card(g) {
    const saved = H.goalSaved(g.id), done = saved >= g.target, pct = Math.min(100, saved / g.target * 100), left = Math.round((g.target - saved) * 100) / 100;
    const li = el('li', 'panel goal'); li.dataset.id = g.id;
    const top = el('div', 'goal-top'); top.append(el('h3', '', g.name), button('Edit', 'ghost', () => open(g), `Edit ${g.name}`));
    const sum = el('p', 'goal-sum'); sum.append(el('b', '', M.rupees(saved)), document.createTextNode(` of ${M.rupees(g.target)} · ${Math.floor(pct)}%`));
    const bar = el('div', 'money-bar'), fill = el('span'); fill.style.width = pct + '%'; bar.dataset.state = done ? 'done' : 'ok'; bar.append(fill);
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', g.name); bar.setAttribute('aria-valuenow', String(Math.floor(pct))); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    const note = el('p', 'note', done ? '🎉 You’ve reached it!' : pace(g, left) || `${M.rupees(left)} to go.`);
    const row = el('div', 'row');
    row.append(button('＋ Add money', '', () => openMove(g, 1), `Add money to ${g.name}`));
    if (saved > 0) row.append(button('Take out', 'ghost', () => openMove(g, -1), `Take money out of ${g.name}`));
    li.append(top, sum, bar, note, row);
    const moves = H.state.goalMoves.filter(m => m.goal_id === g.id && !m.deleted).sort((a, b) => b.moved_on.localeCompare(a.moved_on) || b.updated_at.localeCompare(a.updated_at));
    if (moves.length) {
      const d = el('details', 'goal-moves'), ul = el('ul');
      d.open = openMoves.has(g.id);
      d.addEventListener('toggle', () => { d.open ? openMoves.add(g.id) : openMoves.delete(g.id); });
      d.append(el('summary', '', `History (${moves.length})`));
      for (const m of moves.slice(0, 50)) {
        const x = el('li'), rm = el('button', 'icon-plain'); rm.type = 'button'; rm.setAttribute('aria-label', `Remove ${M.rupees(Math.abs(m.amount))} from the history`);
        rm.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        rm.addEventListener('click', async () => { if (m.amount > 0 && m.amount > H.goalSaved(g.id)) return H.toast('Some of that was taken out. Remove that first.'); await H.undoMove(m.id); render(); H.toast('Removed', { actionLabel: 'Undo', action: async () => { await H.undoMove(m.id, false); render(); } }); });
        x.append(el('span', '', fmt.format(dayDate(m.moved_on))), el('span', '', `${m.amount > 0 ? '+' : '−'}${M.rupees(Math.abs(m.amount))}`), rm);
        ul.append(x);
      }
      d.append(ul); li.append(d);
    }
    return li;
  }
  const openMoves = new Set();

  function render() {
    if (!H) return;
    const list = H.state.goals.filter(g => !g.deleted).map(g => [g, H.goalSaved(g.id) >= g.target])
      .sort((a, b) => a[1] - b[1] || String(a[0].due_on || '9').localeCompare(String(b[0].due_on || '9')) || a[0].name.localeCompare(b[0].name)).map(x => x[0]);
    els.total.textContent = M.rupees(list.reduce((p, g) => p + Math.round(H.goalSaved(g.id) * 100), 0) / 100);
    els.list.replaceChildren(...list.map(card));
    els.empty.hidden = list.length > 0;
  }

  function open(g) {
    editing = g ? g.id : null;
    els.title.textContent = g ? 'Edit goal' : 'New goal';
    els.name.value = g ? g.name : ''; els.target.value = g ? String(g.target) : ''; els.due.value = (g && g.due_on) || '';
    els.due.min = H.dayKey(); els.del.hidden = !g; els.msg.textContent = '';
    els.dlg.showModal();
    if (!g) els.name.focus();
  }
  async function save() {
    const input = { name: els.name.value, target: els.target.value, due_on: els.due.value || null };
    const r = editing ? await H.changeGoal(editing, input) : await H.addGoal(input);
    if (r.error) { els.msg.textContent = r.error; return; }
    els.dlg.close(); render();
    H.toast(editing ? 'Saved ✓' : `Saving for ${r.goal.name} 🎯`);
  }
  async function remove() {
    const id = editing, g = H.state.goals.find(x => x.id === id);
    els.dlg.close();
    await H.changeGoal(id, { deleted: true }); render();
    H.toast(`Deleted ${g.name}`, { actionLabel: 'Undo', duration: 6000, action: async () => { await H.changeGoal(id, { deleted: false }); render(); } });
  }

  function openMove(g, dir) {
    moving = g.id; sign = dir;
    const saved = H.goalSaved(g.id), left = Math.round((g.target - saved) * 100) / 100;
    els.mTitle.textContent = dir > 0 ? `Add to ${g.name}` : `Take out of ${g.name}`;
    els.mNote.textContent = dir > 0 ? (left > 0 ? `${M.rupees(left)} to go.` : 'Already reached; you can still add more.') : `${M.rupees(saved)} saved.`;
    els.mSave.textContent = dir > 0 ? 'Add' : 'Take out';
    els.mAmount.value = ''; els.mMsg.textContent = '';
    els.mDlg.showModal(); els.mAmount.focus();
  }
  async function saveMove() {
    const a = H.parseAmount(els.mAmount.value);
    if (!(a > 0)) { els.mMsg.textContent = 'Enter an amount.'; return; }
    const g = H.state.goals.find(x => x.id === moving), before = H.goalSaved(moving);
    const r = await H.moveGoal(moving, sign * a);
    if (r.error) { els.mMsg.textContent = r.error; return; }
    els.mDlg.close(); render();
    const after = H.goalSaved(moving), reached = before < g.target && after >= g.target;
    if (reached) H.buzz(60);
    H.toast(reached ? `🎉 ${g.name}: you’ve reached it!` : `${sign > 0 ? 'Added' : 'Took out'} ${M.rupees(a)}`, { actionLabel: 'Undo', action: async () => { await H.undoMove(r.move.id); render(); } });
  }

  async function init() {
    H = window.Hustl; M = window.HustlMoney;
    await H.ready;
    els.add.addEventListener('click', () => open(null));
    els.form.addEventListener('submit', e => { e.preventDefault(); save(); });
    els.cancel.addEventListener('click', () => els.dlg.close());
    els.del.addEventListener('click', remove);
    els.mForm.addEventListener('submit', e => { e.preventDefault(); saveMove(); });
    els.mCancel.addEventListener('click', () => els.mDlg.close());
    H.on((type, d) => { if (type === 'expenses-merged' || (type === 'screen' && d === 'money')) render(); });
    render();
  }
  async function show(id) {
    await H.openScreen('money');
    M.setTab('goals'); render();
    H.flash(els.list.querySelector(`[data-id="${CSS.escape(id)}"]`));
  }
  window.HustlGoals = { render, show };
  init();
})();
