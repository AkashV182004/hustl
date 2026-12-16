/* Split a bill with friends (Money → Split): who owes whom, from what one person paid for others. It only keeps records;
   no money moves (“Pay with UPI” opens the person's own UPI app, which does). Your UPI ID is shown only to friends who owe
   you on an open split (upi_* in supabase.sql). Splits live on the server (split_* in supabase.sql): the payer sees every share, a friend only their own.
   The last list seen is kept on this device, so it can be read offline; changes need a connection. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, M = null, uid = null, splits = [], state = 'none', loading = null, busy = false, rerun = false;
  let draft = null, myUpi, upiOn = true;   // myUpi: undefined = not known yet, null = none   // the bill being split: { id, how, people: [{ person?, name, amount }] }
  const openPeople = new Set();
  const els = { out: $('#splitOut'), in: $('#splitIn'), signIn: $('#splitSignIn'), owed: $('#splitOwed'), owe: $('#splitOwe'), add: $('#splitNew'), people: $('#splitPeople'), empty: $('#splitEmpty'), note: $('#splitNote'), count: $('#splitCount'),
    dlg: $('#splitDlg'), form: $('#splitForm'), amount: $('#splitAmount'), what: $('#splitWhat'), cat: $('#splitCat'), date: $('#splitDate'), friends: $('#splitFriends'), name: $('#splitName'), addName: $('#splitAddName'),
    upi: $('#splitUpi'), upiNow: $('#splitUpiNow'), upiForm: $('#splitUpiForm'), upiIn: $('#splitUpiIn'), upiMsg: $('#splitUpiMsg'),
    how: document.querySelectorAll('[data-split-how]'), shares: $('#splitShares'), mine: $('#splitMine'), expense: $('#splitExpense'), msg: $('#splitMsg'), save: $('#splitSave'), cancel: $('#splitCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const paise = v => Math.round(Number(v) * 100);
  const fmtDay = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' });
  const dayDate = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const isOpen = h => h.status === 'owed' || h.status === 'paid';

  /* ---------------- Loading ---------------- */
  // Only what is expected, whatever the answer looks like.
  const clean = list => (Array.isArray(list) ? list : []).filter(s => s && typeof s.id === 'string' && Array.isArray(s.shares) && /^\d{4}-\d{2}-\d{2}$/.test(s.day)).map(s => ({
    id: s.id, note: String(s.note || '').slice(0, 100), total: Number(s.total) || 0, category: M.cats[s.category] ? s.category : 'other', day: s.day, mine: !!s.mine,
    payer: { id: String(s.payer && s.payer.id || ''), name: String(s.payer && s.payer.name || 'Someone').slice(0, 40) },
    shares: s.shares.filter(h => h && typeof h.id === 'string').map(h => ({ id: h.id, person: h.person || null, name: String(h.name || 'Someone').slice(0, 40), amount: Number(h.amount) || 0,
      status: ['owed', 'paid', 'settled', 'declined'].includes(h.status) ? h.status : 'owed' })) }));
  function refresh() {
    if (!S || !S.session) return Promise.resolve();
    if (!navigator.onLine) { render(); return Promise.resolve(); }
    if (loading) { rerun = true; return loading; }
    return (loading = (async () => {
      do {
        rerun = false;
        const who = uid;
        try {
          const { data, error } = await S.client.rpc('my_splits');
          if (who !== uid) continue;
          if (error) state = error.code === 'PGRST202' || /could not find|unknown function/i.test(error.message || '') ? 'missing' : 'failed';
          else { splits = clean(data); state = 'ok'; await learnMoney(); await H.store.set('splits:' + who, splits); if (myUpi === undefined && upiOn) await loadUpi(who); }
        } catch { state = 'failed'; }
      } while (rerun);
    })().finally(() => { loading = null; render(); }));
  }

  /* ---------------- Drawing ---------------- */
  // Everyone there is something with: { key, name, items: [{ split, share, mine }], net (paise; + = they owe me) }
  function people() {
    const map = new Map();
    for (const s of splits) for (const h of s.shares) {
      const person = s.mine ? h.person : s.payer.id, name = s.mine ? h.name : s.payer.name, key = person || 'name:' + name.toLowerCase();
      if (!map.has(key)) map.set(key, { key, name, items: [], net: 0 });
      const p = map.get(key);
      p.items.push({ split: s, share: h, mine: s.mine });
      if (isOpen(h)) p.net += (s.mine ? 1 : -1) * paise(h.amount);
    }
    return [...map.values()].sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || a.name.localeCompare(b.name));
  }
  function render() {
    if (!H) return;
    const on = !!(S && S.session);
    els.out.hidden = on; els.in.hidden = !on;
    const all = on ? people() : [];
    let owed = 0, owe = 0, waiting = 0;
    for (const p of all) for (const i of p.items) if (isOpen(i.share)) {
      if (i.mine) { owed += paise(i.share.amount); if (i.share.status === 'paid') waiting++; }
      else { owe += paise(i.share.amount); if (i.share.status === 'owed') waiting++; }
    }
    els.count.hidden = !waiting; els.count.textContent = String(waiting); els.count.setAttribute('aria-label', `${waiting} to look at`);
    els.owed.textContent = M.rupees(owed / 100); els.owe.textContent = M.rupees(owe / 100);
    els.add.disabled = busy;
    els.empty.hidden = all.length > 0;
    els.note.textContent = !on ? '' : !navigator.onLine ? 'You’re offline: this is the last list seen. Changes need a connection.' : state === 'failed' ? 'Couldn’t reach the server. Trying again soon.' : state === 'missing' ? 'Splitting isn’t set up on the server yet.' : '';
    els.people.replaceChildren(...all.map(personEl));
    els.upi.hidden = !on || !upiOn || myUpi === undefined;
    els.upiNow.textContent = myUpi || 'Not set';
  }
  function personEl(p) {
    const d = el('details', 'panel split-person'), sum = el('summary'), ul = el('ul', 'split-items');
    d.dataset.key = p.key;
    d.open = openPeople.has(p.key);
    d.addEventListener('toggle', () => { d.open ? openPeople.add(p.key) : openPeople.delete(p.key); });
    const net = el('span', p.net > 0 ? 'split-owed' : p.net < 0 ? 'split-owes' : '', p.net > 0 ? `owes you ${M.rupees(p.net / 100)}` : p.net < 0 ? `you owe ${M.rupees(-p.net / 100)}` : p.items.some(i => isOpen(i.share)) ? 'even' : 'settled up');
    const more = el('span', 'more', '›'); more.setAttribute('aria-hidden', 'true');
    sum.append(el('b', '', p.name), net, more);
    const list = p.items.slice().sort((a, b) => isOpen(b.share) - isOpen(a.share)), open = list.filter(i => isOpen(i.share));
    const owedToMe = open.filter(i => i.mine), iOwe = open.filter(i => !i.mine && i.share.status === 'owed');
    if (iOwe.length && p.net < 0 && !p.key.startsWith('name:') && upiOn) {
      const li = el('li'), row = el('div', 'row'), sum = iOwe.reduce((x, i) => x + paise(i.share.amount), 0);
      const b = btn(`Pay ${M.rupees(sum / 100)} with UPI`, 'upi-pay', () => payUpi(p, iOwe, sum));
      b.setAttribute('aria-label', `Pay ${p.name} ${M.rupees(sum / 100)} with a UPI app`);
      row.append(b); li.append(row); ul.append(li);
    }
    if (owedToMe.length > 1) {
      const li = el('li'), row = el('div', 'row');
      row.append(btn(`Got it all back (${M.rupees(owedToMe.reduce((x, i) => x + paise(i.share.amount), 0) / 100)})`, '', () => setStatus(owedToMe.map(i => i.share), 'settled', `${p.name}: all settled ✓`)));
      li.append(row); ul.append(li);
    }
    for (const i of [...open, ...list.filter(x => !isOpen(x.share)).slice(0, 10)]) ul.append(itemEl(p, i));
    d.append(sum, ul);
    return d;
  }
  function btn(text, cls, fn) { const b = el('button', 'btn small ' + cls, text); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', fn); return b; }
  function itemEl(p, { split: s, share: h, mine }) {
    const li = el('li', isOpen(h) ? '' : 'done'), line = el('div', 'line'), row = el('div', 'row');
    li.dataset.share = h.id;
    line.append(el('b', '', `${M.label(s.category)[0]} ${s.note}`), el('span', '', M.rupees(h.amount)));
    const says = mine ? { owed: 'Owes you', paid: 'Says it’s paid', settled: 'Paid back ✓', declined: 'Says this isn’t theirs' } : { owed: `You owe ${p.name}`, paid: `Waiting for ${p.name} to confirm`, settled: 'Paid back ✓', declined: 'You said this isn’t yours' };
    li.append(line, el('small', 'muted', `${fmtDay.format(dayDate(s.day))} · ${says[h.status]} · bill of ${M.rupees(s.total)}`));
    if (mine) {
      if (isOpen(h)) row.append(btn(h.status === 'paid' ? 'Confirm' : 'Got it back', '', () => setStatus([h], 'settled', `${M.rupees(h.amount)} back from ${p.name} ✓`)));
      if (h.status === 'paid') row.append(btn('Not yet', 'ghost', () => setStatus([h], 'owed', 'Marked as not paid yet')));
      if (h.status === 'settled') row.append(btn('Not paid after all', 'ghost', () => setStatus([h], 'owed', 'Marked as not paid')));
      row.append(btn('Delete split', 'ghost', () => remove(s)));
    } else {
      if (h.status === 'owed') row.append(btn('I’ve paid', '', () => setStatus([h], 'paid', `${p.name} will be asked to confirm`)), btn('Not mine', 'ghost', () => setStatus([h], 'declined', `${p.name} will see it isn’t yours`)));
      if (h.status === 'paid' || h.status === 'declined') row.append(btn('Undo', 'ghost', () => setStatus([h], 'owed', 'Undone')));
      if (h.status !== 'declined' && !inMoney.has(h.id)) row.append(btn('Add to my expenses', 'ghost', () => addExpense('hustl-split:' + h.id, h.amount, s, h.id)));
    }
    if (row.children.length) li.append(row);
    return li;
  }

  /* ---------------- Changes ---------------- */
  let inMoney = new Set();   // shares already in my expenses
  async function learnMoney() {
    if (!(window.crypto && crypto.subtle)) return;
    const now = new Set(), from = splits;
    for (const s of splits) if (!s.mine) for (const h of s.shares) { const id = await H.madeId('hustl-split:' + h.id); if (H.state.expenses.some(e => e.id === id && !e.deleted)) now.add(h.id); }
    if (from === splits) inMoney = now;
  }
  async function addExpense(from, amount, s, shareId = null) {
    const r = await H.addMoney('expense', { amount, category: s.category, note: s.note, spent_on: s.day > H.dayKey() ? H.dayKey() : s.day }, await H.madeId(from));
    if (r.error) return H.toast(r.error);
    if (shareId) inMoney.add(shareId);
    M.render(); render();
    H.toast(r.already ? 'That is already in your expenses.' : `Added ${M.rupees(r.expense.amount)} · ${M.label(s.category)[1]}`);
  }
  const why = e => (/not a friend/.test(e.message || '') ? 'You can only split with friends who follow you back.' : /too many splits/.test(e.message || '') ? 'That’s the most splits for one day. Try again tomorrow.' : /not found/.test(e.message || '') ? 'That split was removed.' : 'That didn’t work. Please try again.');
  async function call(fn, args) {
    if (!navigator.onLine) { H.toast('You’re offline. Reconnect and try again.'); return false; }
    try {
      const { error } = await S.client.rpc(fn, args);
      if (error) { console.warn('[hustl] split:', error.message); return why(error); }
      return true;
    } catch { return 'Couldn’t reach the server. Please try again.'; }
  }
  async function setStatus(list, status, said) {
    if (busy) return;
    busy = true; render();
    let r = true;
    for (const h of list) { r = await call('split_status', { p_share: h.id, p_status: status }); if (r !== true) break; }
    busy = false;
    await refresh();
    if (r === true) H.toast(said); else if (r) H.toast(r);
  }
  async function remove(s) {
    const n = s.shares.filter(isOpen).length;
    if (!(await window.HustlChat.confirm(`Delete “${s.note}” (${M.rupees(s.total)}) for everyone in it?${n ? ` ${n} ${n === 1 ? 'share isn’t' : 'shares aren’t'} paid back yet.` : ''} It can’t be undone. Your own expense stays.`, 'Delete'))) return;
    busy = true; render();
    const r = await call('split_delete', { p_id: s.id });
    busy = false;
    await refresh();
    if (r) H.toast(r === true ? 'Split deleted' : r);
  }

  /* ---------------- UPI ---------------- */
  const UPI = /^[a-z0-9][a-z0-9._-]{1,98}@[a-z][a-z0-9]{1,63}$/;
  const onPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  async function loadUpi(who) {
    try {
      const { data, error } = await S.client.rpc('upi_mine');
      if (who !== uid) return;
      if (error) { if (error.code === 'PGRST202' || /could not find|unknown function/i.test(error.message || '')) upiOn = false; return; }
      myUpi = typeof data === 'string' && UPI.test(data) ? data : null;
      els.upiIn.value = myUpi || '';
    } catch { /* tried again on the next refresh */ }
  }
  async function saveUpi() {
    const v = els.upiIn.value.trim().toLowerCase();
    els.upiMsg.textContent = '';
    if (v && !UPI.test(v)) { els.upiMsg.textContent = 'That doesn’t look like a UPI ID. It looks like name@bank, e.g. 98765xxxxx@ybl.'; els.upiIn.focus(); return; }
    if (!navigator.onLine) { els.upiMsg.textContent = 'You’re offline. Reconnect and try again.'; return; }
    try {
      const { data, error } = await S.client.rpc('upi_set', { p_upi: v });
      if (error) { console.warn('[hustl] upi:', error.message); els.upiMsg.textContent = /invalid/.test(error.message || '') ? 'That doesn’t look like a UPI ID.' : 'That didn’t work. Please try again.'; return; }
      myUpi = data || null; els.upiIn.value = myUpi || '';
      render();
      H.toast(myUpi ? 'UPI ID saved. Friends who owe you can pay you with it.' : 'UPI ID removed');
    } catch { els.upiMsg.textContent = 'Couldn’t reach the server. Please try again.'; }
  }
  // Opens the phone's UPI app with the amount filled in; the person still checks and pays there, then marks it as paid here.
  async function payUpi(p, items, sum) {
    if (busy) return;
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    let to = null;
    try { const { data, error } = await S.client.rpc('upi_to_pay', { p_person: p.key }); if (!error) to = data; } catch { /* below */ }
    if (typeof to !== 'string' || !UPI.test(to)) return H.toast(`${p.name} hasn’t added a UPI ID yet. Ask them to add it in Money → Split.`);
    const note = (items.length === 1 ? items[0].split.note : `Hustl split, ${items.length} bills`).replace(/[^\p{L}\p{N} .,&'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || 'Hustl split';
    const url = `upi://pay?pa=${encodeURIComponent(to)}&pn=${encodeURIComponent(p.name.slice(0, 40))}&am=${(sum / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
    if (!onPhone()) return H.toast(`UPI apps are on your phone. Open Hustl there to pay ${p.name}, or pay ${to} from your UPI app.`, { duration: 9000 });
    api.openUrl(url);
    setTimeout(() => H.toast(`Paid ${p.name}? Mark it as paid so they can confirm.`, { duration: 15000, actionLabel: 'I’ve paid', action: () => setStatus(items.map(i => i.share), 'paid', `${p.name} will be asked to confirm`) }), 800);
  }

  /* ---------------- A new split ---------------- */
  function open() {
    draft = { id: H.uuid(), how: 'equal', people: [] };
    els.form.reset(); els.msg.textContent = '';
    els.cat.replaceChildren(...Object.entries(M.cats).map(([k, [ic, name]]) => { const o = el('option', '', `${ic} ${name}`); o.value = k; return o; }));
    els.date.max = els.date.value = H.dayKey();
    drawFriends(); drawHow(); drawShares();
    els.dlg.showModal();
    els.amount.focus();
  }
  const myFriends = () => ((window.HustlChat && window.HustlChat.people) || []).filter(p => p.iFollow && p.followsMe);
  function drawFriends() {
    const f = myFriends();
    els.friends.replaceChildren(...f.map(p => {
      const b = el('button', 'chip money-cat', p.display_name); b.type = 'button';
      b.setAttribute('aria-pressed', String(draft.people.some(x => x.person === p.id)));
      b.addEventListener('click', () => {
        const i = draft.people.findIndex(x => x.person === p.id);
        if (i >= 0) draft.people.splice(i, 1);
        else if (draft.people.length >= 20) return H.toast('A split can have up to 20 people.');
        else draft.people.push({ person: p.id, name: p.display_name, amount: '' });
        drawFriends(); drawShares();
      });
      return b;
    }));
    if (!f.length) els.friends.replaceChildren(el('p', 'note', 'Friends you chat with show up here.'));
  }
  function addName() {
    const n = els.name.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!n) return;
    if (draft.people.some(x => !x.person && x.name.toLowerCase() === n.toLowerCase())) { els.name.value = ''; return; }
    if (draft.people.length >= 20) return H.toast('A split can have up to 20 people.');
    draft.people.push({ person: null, name: n, amount: '' });
    els.name.value = '';
    drawShares();
  }
  function drawHow() { els.how.forEach(b => b.setAttribute('aria-checked', String(b.dataset.splitHow === draft.how))); }
  // Who pays what, in paise. Equally: whatever can't be divided stays with the payer (or the first person).
  function work() {
    const total = paise(H.parseAmount(els.amount.value || 0)) || 0, n = draft.people.length, mine = els.mine.checked;
    if (draft.how === 'equal') {
      const each = n ? Math.floor(total / (n + (mine ? 1 : 0))) : 0, shares = draft.people.map(() => each), rest = total - each * n;
      if (!mine && n) shares[0] += rest;
      return { total, shares, me: mine ? rest : 0 };
    }
    const shares = draft.people.map(p => { const v = paise(H.parseAmount(p.amount || 0)); return isFinite(v) ? v : NaN; });
    return { total, shares, me: total - shares.reduce((a, b) => a + b, 0) };
  }
  function drawShares() {
    const w = work();
    els.shares.replaceChildren(...draft.people.map((p, i) => {
      const li = el('li'), rm = el('button', 'icon-plain');
      rm.type = 'button'; rm.setAttribute('aria-label', `Remove ${p.name}`);
      rm.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      rm.addEventListener('click', () => { draft.people.splice(draft.people.indexOf(p), 1); drawFriends(); drawShares(); });
      let v;
      if (draft.how === 'own') {
        v = el('input', 'field'); v.type = 'text'; v.inputMode = 'decimal'; v.maxLength = 14; v.placeholder = '₹'; v.value = p.amount; v.autocomplete = 'off';
        v.setAttribute('aria-label', `${p.name}’s share in rupees`);
        v.addEventListener('input', () => { p.amount = v.value; drawMe(); });
      } else v = el('output', '', M.rupees(w.shares[i] / 100));
      li.append(el('span', '', p.name), v, rm);
      return li;
    }));
    if (draft.people.length) { const li = el('li', 'me'); li.append(el('span', '', 'You'), el('output', ''), el('span')); els.shares.append(li); }
    drawMe();
  }
  function drawMe() {
    const w = work(), li = els.shares.querySelector('.me'), me = w.me;
    if (li) { li.querySelector('output').textContent = isFinite(me) ? M.rupees(me / 100) : '—'; li.hidden = draft.how === 'equal' && !els.mine.checked; }
    els.mine.closest('label').hidden = draft.how !== 'equal';
    els.expense.closest('label').hidden = !(me > 0);
  }
  async function save() {
    if (busy) return;
    const say = (t, f) => { els.msg.textContent = t; if (f) f.focus(); };
    const total = H.parseAmount(els.amount.value), what = els.what.value.trim().replace(/\s+/g, ' ');
    if (!(total > 0)) return say('Enter how much you paid.', els.amount);
    if (total > 9999999.99) return say('That amount is too large.', els.amount);
    if (!what) return say('What was it?', els.what);
    if (els.name.value.trim()) addName();   // typed but not added yet
    if (!draft.people.length) return say('Pick at least one person.');
    const day = H.cleanDay(els.date.value);
    if (!day || day > H.dayKey()) return say('Pick today or an earlier date.', els.date);
    const w = work();
    if (w.shares.some(v => !(v > 0))) return say(draft.how === 'own' ? 'Enter an amount for each person.' : 'That’s too little to share between them.');
    if (w.me < 0) return say(`The shares add up to ${M.rupees(-w.me / 100)} more than the total.`);
    if (!navigator.onLine) return say('You’re offline. Reconnect and try again.');
    busy = true; els.save.disabled = true; els.msg.textContent = '';
    const d = draft, s = { note: what.slice(0, 100), category: els.cat.value, day };
    const r = await call('split_create', { p_id: d.id, p_note: s.note, p_total: w.total / 100, p_category: s.category, p_day: day,
      p_shares: d.people.map((p, i) => (p.person ? { person: p.person, amount: w.shares[i] / 100 } : { name: p.name, amount: w.shares[i] / 100 })) });
    busy = false; els.save.disabled = false;
    if (r !== true) return say(r || 'You’re offline. Reconnect and try again.');
    els.dlg.close();
    if (w.me > 0 && els.expense.checked) await addExpense('hustl-split:' + d.id, w.me / 100, s);
    await refresh();
    H.toast(`Split ${M.rupees(w.total / 100)} with ${d.people.length === 1 ? d.people[0].name : d.people.length + ' people'}`);
  }

  async function show() { await H.openScreen('money'); M.setTab('split'); refresh(); }

  async function init() {
    H = window.Hustl; S = window.HustlSync; M = window.HustlMoney;
    await H.ready;
    els.signIn.addEventListener('click', () => H.openScreen('settings'));
    els.add.addEventListener('click', open);
    els.form.addEventListener('submit', e => { e.preventDefault(); save(); });
    els.cancel.addEventListener('click', () => els.dlg.close());
    els.addName.addEventListener('click', addName);
    els.upiForm.addEventListener('submit', e => { e.preventDefault(); saveUpi(); });
    els.name.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addName(); } });
    els.how.forEach(b => b.addEventListener('click', () => {
      if (b.dataset.splitHow === 'own' && draft.how === 'equal') { const w = work(); draft.people.forEach((p, i) => { p.amount = w.shares[i] > 0 ? String(w.shares[i] / 100) : ''; }); }
      draft.how = b.dataset.splitHow; drawHow(); drawShares();
    }));
    els.amount.addEventListener('input', () => (draft.how === 'equal' ? drawShares() : drawMe()));
    els.mine.addEventListener('change', drawShares);
    const visible = () => !$('#screen-money').hidden && !document.hidden;
    H.on((type, d) => {
      if (type === 'push' && d.kind === 'split') refresh();
      else if (type === 'open' && d.type === 'splits') show();
      else if (type === 'screen' && d === 'money') refresh();
      else if (type === 'expenses-merged' || type === 'expenses') learnMoney().then(render);
    });
    addEventListener('hustl:money-tab', e => { if (e.detail === 'split') refresh(); });
    addEventListener('online', refresh); addEventListener('offline', render);
    document.addEventListener('visibilitychange', () => { if (visible()) refresh(); });
    setInterval(() => { if (visible() && M.tab === 'split') refresh(); }, 45000);
    let wanted = !!H.takeOpen('splits');
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      uid = now; splits = []; state = 'none'; openPeople.clear(); myUpi = undefined; upiOn = true; els.upiIn.value = ''; els.upiMsg.textContent = '';
      if (els.dlg.open) els.dlg.close();
      if (now) { const c = await H.store.get('splits:' + now, []); if (uid !== now) return; splits = clean(c); await learnMoney(); }
      render();
      if (now) { await refresh(); if (wanted) { wanted = false; show(); } }
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    render();
    onAuth(S.session);
  }
  const api = { refresh, show, get splits() { return splits; }, openUrl: url => { location.href = url; } };
  window.HustlSplit = api;
  init();
})();
