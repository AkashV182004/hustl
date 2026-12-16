/* Receipt photos on spending: up to three on an expense (the bill, a UPI payment screenshot), kept like photos on tasks
   (photos.js: on this device first, then in your private folder once you sign in). "✨ Fill in from the photo" asks Hustl AI
   to read the amount, shop and date (ai.js, readBill); nothing is added until you check it and tap Add expense.
   Sharing a screenshot to Hustl (share.js) can start here too. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const els = { row: $('#moneyReceipt'), box: $('#moneyPhotos'), input: $('#moneyPhotoIn') };
  let H = null, ids = [], kept = new Set(), owner = 'new', editing = false, reading = false, shown = true;
  const P = () => window.HustlPhotos;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML

  // The form starts again: empty (adding) or with an expense's own photos (editing).
  // Photos picked for an expense that was never saved don't stay on the device.
  function reset(expense = null) {
    const pending = ids.filter(id => !kept.has(id));
    if (H) pending.forEach(id => H.store.set('tphoto:' + id, null).catch(() => {}));
    editing = !!expense;
    owner = expense ? expense.id : 'new';
    ids = expense && Array.isArray(expense.photos) ? expense.photos.slice(0, P().MAX) : [];
    kept = new Set(ids);
    draw();
  }
  // Saved with the expense: they stay.
  function saved() { kept = new Set(ids); ids = []; owner = 'new'; editing = false; draw(); P().upload(); }
  function show(on) { shown = !!on; if (els.row) els.row.hidden = !shown; }

  async function draw() {
    if (!els.box) return;
    const out = [];
    for (const id of ids) {
      const fig = el('div', 'task-photo'), open = el('button', 'task-photo-open'), x = el('button', 'task-photo-x', '✕');
      open.type = 'button'; open.setAttribute('aria-label', 'Show the receipt');
      const u = await P().urlOf(owner, id);
      if (u) { const img = el('img'); img.src = u; img.alt = ''; open.append(img); } else open.textContent = '🧾';
      open.addEventListener('click', () => P().show(owner, id));
      x.type = 'button'; x.setAttribute('aria-label', 'Remove the receipt');
      x.addEventListener('click', () => { ids = ids.filter(i => i !== id); draw(); });
      fig.append(open, x);
      out.push(fig);
    }
    if (ids.length < P().MAX) {
      const add = el('button', 'task-photo-add', ids.length ? '🧾 Another photo' : '🧾 Add a receipt photo');
      add.type = 'button'; add.id = 'moneyPhotoAdd';
      add.addEventListener('click', () => els.input.click());
      out.push(add);
    }
    if (ids.length && !editing) {
      const fill = el('button', 'btn ghost small receipt-fill', reading ? 'Reading…' : '✨ Fill in from the photo');
      fill.type = 'button'; fill.id = 'moneyFill'; fill.disabled = reading;
      fill.addEventListener('click', () => fillIn(ids[ids.length - 1]));
      out.push(fill);
    }
    els.box.replaceChildren(...out);
  }

  async function add(file, { read = false } = {}) {
    if (ids.length >= P().MAX) { H.toast(`Up to ${P().MAX} photos on an expense.`); return; }
    const r = await P().save(file);
    if (r.error) { H.toast(r.error); return; }
    ids.push(r.id);
    await draw();
    if (read) await fillIn(r.id);
  }
  async function fillIn(id) {
    if (reading || !window.HustlAI) return;
    const blob = await P().blobOf(owner, id);
    if (!blob) return H.toast('That photo isn’t on this device yet.');
    reading = true; draw();
    let r;
    try { r = await window.HustlAI.readBill(new File([blob], 'receipt.jpg', { type: 'image/jpeg' })); } finally { reading = false; draw(); }
    if (r.error) {
      H.toast(r.error, r.signIn ? { actionLabel: 'Sign in', action: () => H.showScreen('settings', { nav: true }) } : r.openAi ? { actionLabel: 'Open', action: () => H.openScreen('ai') } : {});
      return;
    }
    window.HustlMoney.fill(r);
    H.toast('Filled in. Check it, then tap Add expense.');
  }

  // From Share (share.js) or anywhere else: start a new expense with this photo and read it.
  async function start(file) {
    await window.HustlMoney.startExpense();
    await add(file, { read: true });
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    if (els.input) els.input.addEventListener('change', () => { const f = els.input.files && els.input.files[0]; els.input.value = ''; if (f) add(f); });
    draw();
  }

  window.HustlReceipts = { reset, saved, show, start, add, get ids() { return ids.slice(); } };
  init();
})();
