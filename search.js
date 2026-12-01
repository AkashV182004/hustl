/* Search: tasks (today, later, done), reminders, notes, spending, chats and Hustl AI, all on this device, so it
   works offline and nothing is sent anywhere. Tap a result to go to it. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const MAX = 20;   // per group
  let H = null, timer = null;
  const els = { open: $('#searchBtn'), dlg: $('#searchDlg'), input: $('#searchInput'), out: $('#searchOut'), close: $('#searchClose'), form: $('#searchForm') };

  // Lower case, without accents: "Café" matches "cafe".
  const plain = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const inr = d => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: d, minimumFractionDigits: d });
  const whole = inr(0), exact = inr(2);
  const rupees = n => (n % 1 ? exact : whole).format(n);
  const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const shortDate = d => dateFmt.format(d);

  // Every place to look: { group, icon, text (shown and searched), sub, more (searched only), go }
  function sources() {
    const st = H.state, out = [];
    for (const t of st.tasks) {
      if (t.deleted) continue;
      const left = !t.daily && !t.done_at && t.day && t.day < H.dayKey();
      const when = t.daily ? (t.weekdays ? '↻ ' + H.maskText(t.weekdays) : '↻ Daily') : left ? 'Unfinished' : H.dayText(t.day || H.dayKey());
      out.push({ group: 'Tasks', icon: H.isDone(t) ? '☑' : '☐', text: t.text, sub: [when, t.tag || '', t.priority ? 'Top priority' : '', H.isDone(t) ? 'Done' : ''].filter(Boolean).join(' · '), more: [t.tag || '', ...(t.subtasks || []).map(s => s.t)].join(' '), at: t.updated_at, go: () => H.showTask(t.id) });
    }
    const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    for (const a of st.alarms) if (!a.deleted) out.push({ group: 'Reminders', icon: '⏰', text: a.text, sub: fmt.format(new Date(a.due_at)) + (a.done_at ? ' · Done' : ''), at: a.due_at, go: () => H.showAlarm(a.id) });
    for (const [kind, name, sel] of [['notes', 'Notes & Ideas', '#notesText'], ['reminders', 'Important Reminders', '#remindText']]) {
      String(st.notes[kind].body || '').split('\n').forEach(line => { if (line.trim()) out.push({ group: 'Notes', icon: '📝', text: line.trim(), sub: name, at: st.notes[kind].updated_at || '', go: async () => { await H.openScreen('tasks'); H.flash($(sel)); } }); });
    }
    const cats = (window.HustlMoney && window.HustlMoney.cats) || {};
    for (const e of st.expenses) if (!e.deleted) {
      const c = cats[e.category] || ['📦', 'Other'];
      out.push({ group: 'Spending', icon: c[0], text: e.note || c[1], sub: () => { const [y, m, d] = e.spent_on.split('-').map(Number); return `${rupees(e.amount)} · ${c[1]} · ${shortDate(new Date(y, m - 1, d))}`; }, more: `${e.amount} ${c[1]}`, at: e.spent_on, go: () => window.HustlMoney.show(e.id) });
    }
    const inCats = (window.HustlMoney && window.HustlMoney.incomeCats) || {};
    for (const e of st.incomes) if (!e.deleted) {
      const c = inCats[e.category] || ['💰', 'Other'];
      out.push({ group: 'Income', icon: c[0], text: e.note || c[1], sub: () => { const [y, m, d] = e.spent_on.split('-').map(Number); return `+${rupees(e.amount)} · ${c[1]} · ${shortDate(new Date(y, m - 1, d))}`; }, more: `${e.amount} ${c[1]}`, at: e.spent_on, go: () => window.HustlMoney.show(e.id, 'income') });
    }
    for (const g of st.goals) if (!g.deleted) out.push({ group: 'Savings', icon: '🎯', text: g.name, sub: `${rupees(H.goalSaved(g.id))} of ${rupees(g.target)}`, at: g.updated_at, go: () => window.HustlGoals.show(g.id) });
    const chat = window.HustlChat, me = chat && chat.me;
    if (me) {
      for (const p of chat.people) out.push({ group: 'Chats', icon: '👤', text: p.display_name, sub: p.handle, more: p.handle, at: '9', go: async () => { await H.openScreen('chats'); chat.open(p.id); } });
      for (const m of chat.messages) {
        if (!m.body) continue;
        const who = m.sender_id === me.id ? m.recipient_id : m.sender_id, p = chat.people.find(x => x.id === who);
        if (p) out.push({ group: 'Chats', icon: '💬', text: m.body, sub: `${m.sender_id === me.id ? 'You to ' : ''}${p.display_name} · ${shortDate(new Date(m.created_at))}`, at: m.created_at, go: async () => { await H.openScreen('chats'); chat.open(p.id); } });
      }
    }
    for (const c of (window.HustlSync && window.HustlSync.session && window.HustlAI && window.HustlAI.logs) || []) for (const m of c.log) if (m.text && !m.error) out.push({ group: 'Hustl AI', icon: '✨', text: m.text, sub: (m.role === 'user' ? 'You' : 'Hustl AI') + (c.id === 'main' ? '' : ` · ${c.name}`), at: m.at || '', go: async () => { await H.openScreen('ai'); await window.HustlAI.pickChat(c.id); H.flash([...document.querySelectorAll('#aiLog .ai-msg')].find(li => li.textContent.includes(m.text.slice(0, 40)))); } });
    return out;
  }

  // Around the first match, so a long message still shows why it was found.
  function snippet(text, words) {
    const one = text.replace(/\s+/g, ' '), p = plain(one);
    const i = p.length === one.length ? Math.min(...words.map(w => p.indexOf(w)).filter(x => x >= 0), one.length) : 0;
    const from = one.length > 110 && i > 50 && i < one.length ? i - 40 : 0;
    return (from ? '…' : '') + one.slice(from, from + 110) + (from + 110 < one.length ? '…' : '');
  }
  function marked(el, text, words) {   // highlights with text nodes only, never HTML
    const p = plain(text);
    if (p.length !== text.length) { el.textContent = text; return; }
    const hit = new Array(text.length).fill(false);
    for (const w of words) for (let i = p.indexOf(w); i >= 0; i = p.indexOf(w, i + w.length)) hit.fill(true, i, i + w.length);
    for (let i = 0; i < text.length;) {
      let j = i; while (j < text.length && hit[j] === hit[i]) j++;
      if (hit[i]) { const m = document.createElement('mark'); m.textContent = text.slice(i, j); el.appendChild(m); }
      else el.appendChild(document.createTextNode(text.slice(i, j)));
      i = j;
    }
  }

  function run() {
    const words = [...new Set(plain(els.input.value).split(/\s+/).filter(Boolean))].slice(0, 8);
    const note = t => { const p = document.createElement('p'); p.className = 'note search-note'; p.textContent = t; els.out.replaceChildren(p); };
    if (!words.length) return note('Find a task, reminder, note, expense or message. Try a word, a name or an amount.');
    const groups = new Map();
    let n = 0;
    for (const s of sources()) {
      const hay = plain(`${s.text} ${s.more || ''}`);
      if (!words.every(w => hay.includes(w))) continue;
      n++;
      if (!groups.has(s.group)) groups.set(s.group, []);
      groups.get(s.group).push(s);
    }
    if (!n) return note(`Nothing found for “${els.input.value.trim().slice(0, 60)}”.`);
    const nodes = [];
    for (const [name, list] of groups) {
      list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const h = document.createElement('h4'); h.textContent = `${name} (${list.length})`;
      const ul = document.createElement('ul');
      for (const s of list.slice(0, MAX)) {
        const li = document.createElement('li'), b = document.createElement('button');
        b.type = 'button'; b.className = 'sr-item';
        const ic = document.createElement('span'); ic.className = 'sr-ic'; ic.textContent = s.icon; ic.setAttribute('aria-hidden', 'true');
        const tx = document.createElement('span'); tx.className = 'sr-tx';
        const t = document.createElement('b'); marked(t, snippet(s.text, words), words);
        const sub = document.createElement('small'); sub.textContent = typeof s.sub === 'function' ? s.sub() : s.sub;   // only worked out for what is shown
        tx.append(t, sub); b.append(ic, tx); li.appendChild(b); ul.appendChild(li);
        b.addEventListener('click', () => { els.dlg.close(); s.go(); });
      }
      nodes.push(h, ul);
      if (list.length > MAX) { const p = document.createElement('p'); p.className = 'note search-note'; p.textContent = `And ${list.length - MAX} more. Add another word to narrow it down.`; nodes.push(p); }
    }
    els.out.replaceChildren(...nodes);
    els.out.scrollTop = 0;
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.open.addEventListener('click', () => { els.input.value = ''; run(); els.dlg.showModal(); els.input.focus(); });
    els.close.addEventListener('click', () => els.dlg.close());
    els.input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
    els.form.addEventListener('submit', e => { e.preventDefault(); clearTimeout(timer); run(); els.input.blur(); });   // "search" on the keyboard puts it away
    document.addEventListener('keydown', e => {   // computers: Ctrl/⌘ + K
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]') && !document.documentElement.classList.contains('locked')) { e.preventDefault(); els.open.click(); }
    });
  }
  window.HustlSearch = { run };
  init();
})();
