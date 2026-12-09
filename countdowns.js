/* Countdowns: "Semester exam, 12 Feb" → "64 days left" at the top of the Tasks page (the nearest three).
   A notification 30, 7 and 1 day before and on the day (sent by the server, from 9 to 11 in the morning; needs sync),
   and a study set to get through before then: how many cards are learned (box 3 or more) and how many a day that leaves.
   Kept in state.countdowns (app.js) and synced as the "countdowns" table. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const SHOW = 3, LEARNED = 3;
  const els = { card: $('#cdCard'), list: $('#cdList'), more: $('#cdMore'), open: $('#cdOpen'),
    dlg: $('#cdDlg'), body: $('#cdBody'), add: $('#cdNew'), close: $('#cdClose'),
    eDlg: $('#cdEditDlg'), form: $('#cdForm'), title: $('#cdEditTitle'), name: $('#cdName'), day: $('#cdDay'), deck: $('#cdDeck'), warn: $('#cdWarn'),
    msg: $('#cdMsg'), del: $('#cdDelete'), cancel: $('#cdCancel') };
  let H = null, editing = null;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const parse = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const daysTo = (k, now = new Date()) => Math.round((parse(k) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const all = () => H.liveCountdowns().slice().sort((a, b) => a.on_day.localeCompare(b.on_day) || a.title.localeCompare(b.title));
  const ahead = () => all().filter(c => daysTo(c.on_day) >= 0);
  const deckOf = c => c.deck && H.state.decks.find(d => d.id === c.deck && !d.deleted);

  // "28 cards to go · about 2 a day"
  function studyLine(c, left) {
    const d = deckOf(c);
    if (!d || !d.cards.length) return null;
    const known = d.cards.filter(x => (x.box || 0) >= LEARNED).length, rest = d.cards.length - known;
    // [the set's name (never translated), how far through it]
    if (!rest) return [`📚 ${d.title}: `, d.cards.length === 1 ? 'the 1 card learned ✓' : `all ${d.cards.length} cards learned ✓`];
    const days = Math.max(1, left), of = d.cards.length === 1 ? `${known} of 1 card learned` : `${known} of ${d.cards.length} cards learned`;
    return [`📚 ${d.title}: `, `${of} · ${rest} to go${left > 0 ? `, about ${Math.ceil(rest / days)} a day` : ''}`];
  }
  const leftText = n => n === 0 ? 'Today!' : n === 1 ? 'Tomorrow' : n > 0 ? `${n} days left` : n === -1 ? 'Yesterday' : `${-n} days ago`;
  const say = s => (window.HustlLang && window.HustlLang.look(s)) || s;   // for words put next to a name

  function row(c, inCard) {
    const n = daysTo(c.on_day), li = el('li', 'cd-row' + (n === 0 ? ' cd-today' : n < 0 ? ' cd-past' : ''));
    const main = el('button', 'cd-main');
    main.type = 'button'; main.setAttribute('aria-label', `${c.title}: ${say(leftText(n))}. ${say('Change it')}`);
    const big = el('span', 'cd-big');
    big.append(el('b', '', n > 1 ? String(n) : n === 1 ? '1' : n === 0 ? '🎉' : '✓'), el('small', '', n > 1 ? 'days' : n === 1 ? 'day' : n === 0 ? 'today' : 'done'));
    const tx = el('span', 'cd-tx');
    const when = el('small', 'muted');
    when.append(el('span', '', fmt.format(parse(c.on_day))), ' · ', el('span', '', leftText(n)));
    if (c.warn) when.append(' · 🔔');
    tx.append(el('b', 'cd-title', c.title), when);
    main.append(big, tx);
    main.addEventListener('click', () => edit(c));
    li.append(main);
    const s = n >= 0 && studyLine(c, n);
    if (s) {
      const b = el('button', 'cd-study');
      b.append(el('span', 'cd-deck', s[0]), el('span', '', s[1]));
      b.type = 'button';
      b.addEventListener('click', () => { if (els.dlg.open) els.dlg.close(); window.HustlStudy && window.HustlStudy.open(c.deck); });
      li.append(b);
    }
    return li;
  }

  function drawCard() {
    const list = ahead();
    els.card.hidden = !list.length;
    if (!list.length) return;
    els.list.replaceChildren(...list.slice(0, SHOW).map(c => row(c, true)));
    els.more.textContent = list.length > SHOW ? `All ${list.length} countdowns` : '＋ Countdown';
  }
  function draw() {
    drawCard();
    if (!els.dlg.open) return;
    const list = all().filter(c => daysTo(c.on_day) >= -7);   // gone from the list a week after the day
    if (!list.length) { els.body.replaceChildren(el('p', 'note', 'Count down to an exam, a trip or a birthday. Hustl shows the days left on the Tasks page and can remind you 30, 7 and 1 day before.')); return; }
    const ul = el('ul', 'plain-list cd-list');
    list.forEach(c => ul.append(row(c, false)));
    els.body.replaceChildren(ul);
  }

  function decksInto(sel, chosen) {
    const opts = [new Option('No study set', '')];
    H.state.decks.filter(d => !d.deleted).sort((a, b) => a.title.localeCompare(b.title)).forEach(d => opts.push(new Option(`📚 ${d.title} (${plural(d.cards.length, 'card')})`, d.id)));
    sel.replaceChildren(...opts);
    sel.value = chosen && opts.some(o => o.value === chosen) ? chosen : '';
    sel.closest('.cd-deck-row').hidden = opts.length < 2;
  }
  function edit(c) {
    editing = c || null;
    els.title.textContent = c ? 'Change countdown' : 'New countdown';
    els.name.value = c ? c.title : '';
    els.day.min = H.dayKey();
    els.day.value = c ? c.on_day : '';
    els.warn.checked = c ? c.warn !== false : true;
    decksInto(els.deck, c && c.deck);
    els.msg.textContent = ''; els.del.hidden = !c;
    els.eDlg.showModal();
    (c ? els.day : els.name).focus();
  }
  async function submit(e) {
    e.preventDefault();
    const fields = { title: els.name.value, on_day: els.day.value, deck: els.deck.value || null, warn: els.warn.checked };
    const r = editing ? await H.changeCountdown(editing.id, fields) : await H.addCountdown(fields);
    if (r.error) { els.msg.textContent = r.error; return; }
    els.eDlg.close();
    draw();
    const n = daysTo(r.countdown.on_day);
    H.toast(editing ? 'Saved ✓' : `⏳ ${r.countdown.title}: ${say(leftText(n))}`);
  }
  async function remove() {
    const c = editing;
    if (!c || !(await window.HustlChat.confirm(`${say('Delete this countdown?')} “${c.title}”`, 'Delete'))) return;
    await H.changeCountdown(c.id, { deleted: true });
    els.eDlg.close(); draw();
    H.toast('Deleted', { actionLabel: 'Undo', action: async () => { await H.changeCountdown(c.id, { deleted: false }); draw(); } });
  }
  function open() { els.dlg.showModal(); draw(); }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.open.addEventListener('click', open);
    els.more.addEventListener('click', () => (ahead().length > SHOW ? open() : edit(null)));
    els.add.addEventListener('click', () => edit(null));
    els.close.addEventListener('click', () => els.dlg.close());
    els.form.addEventListener('submit', submit);
    els.cancel.addEventListener('click', () => els.eDlg.close());
    els.del.addEventListener('click', remove);
    H.on(type => { if (['countdowns', 'countdowns-merged', 'decks', 'decks-merged', 'day'].includes(type)) draw(); });
    addEventListener('focus', drawCard);   // the days left move on at midnight
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') drawCard(); });
    draw();
  }

  window.HustlCountdowns = { open, edit, daysTo };
  init();
})();
