/* Study sets: flashcards and quizzes. Hustl AI makes them from a photo of notes or a topic (make_flashcards), or write them
   yourself. Works offline; sets sync like goals (state.decks in app.js). Spaced review: each card has a box (0…5). Again: back
   to the start, and once more today. Hard: the same box, tomorrow. Got it: up a box. Easy: up two. A card comes back after
   1, 3, 7, 14 or 30 days, so the ones you know best come back least. "Review today" mixes what's due from every set. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const GAPS = [0, 1, 3, 7, 14, 30], MAX = 200, REVIEW_MAX = 60;
  let H = null, deckId = null, view = 'list', run = null, editing = null;
  const els = { opens: [...document.querySelectorAll('[data-study]')], dlg: $('#studyDlg'), title: $('#studyTitle'), back: $('#studyBack'), close: $('#studyClose'), body: $('#studyBody'),
    cDlg: $('#cardDlg'), cForm: $('#cardForm'), cTitle: $('#cardTitle'), cFront: $('#cardFront'), cBack: $('#cardBack'), cMsg: $('#cardMsg'), cDel: $('#cardDelete'), cCancel: $('#cardCancel'),
    dDlg: $('#deckDlg'), dForm: $('#deckForm'), dTitle: $('#deckTitle'), dName: $('#deckName'), dMsg: $('#deckMsg'), dCancel: $('#deckCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const button = (text, cls, fn, aria) => { const b = el('button', 'btn ' + cls, text); b.type = 'button'; if (aria) b.setAttribute('aria-label', aria); b.addEventListener('click', fn); return b; };
  const decks = () => H.state.decks.filter(d => !d.deleted).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const deck = () => H.state.decks.find(d => d.id === deckId && !d.deleted);
  const due = d => d.cards.filter(c => !c.due || c.due <= H.dayKey());
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const shuffle = a => { const x = a.slice(); for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };
  const later = n => { const d = new Date(); d.setDate(d.getDate() + n); return H.dayKey(d); };
  const dueAll = () => decks().flatMap(d => due(d).filter(c => c.box > 0 || c.due).map(c => ({ d: d.id, c: c.id })));   // studied before and due again

  /* ---------------- From Hustl AI ---------------- */
  async function fromAi(args) {
    const title = String((args && args.title) || 'Study set').trim().replace(/\s+/g, ' ').slice(0, 80) || 'Study set';
    const cards = (Array.isArray(args && args.cards) ? args.cards : []).slice(0, 40).map(c => c && ({ f: c.front, b: c.back, w: c.wrong }));
    const d = await H.addDeck(title, cards);
    if (!d) return { ok: false, label: 'Couldn’t make a study set from that' };
    return { ok: true, label: `📚 ${d.title}: ${plural(d.cards.length, 'card')}`, deck: d.id };
  }

  /* ---------------- The list ---------------- */
  function draw() {
    if (!els.dlg.open) return;
    const d = deck();
    if (view !== 'list' && !d && !(run && run.all && (view === 'cards' || view === 'done'))) view = 'list';
    els.back.hidden = view === 'list';
    els.title.textContent = view === 'list' ? 'Study' : d ? d.title : 'Review today';
    if (view === 'list') drawList();
    else if (view === 'deck') drawDeck(d);
    else if (view === 'cards') drawCard();
    else if (view === 'quiz') drawQuiz();
    else if (view === 'done') drawDone();
  }
  function drawList() {
    const out = [], list = decks();
    const row = el('div', 'row study-top'), again = dueAll();
    if (again.length) { const r = button(`🔁 Review today (${again.length})`, '', startReview); r.id = 'studyReview'; row.append(r); }
    row.append(button('📷 From a photo', again.length ? 'ghost' : '', fromPhoto), button('＋ New set', 'ghost', () => openDeck(null)));
    out.push(row);
    const DS = window.HustlDeckShare;
    for (const o of DS ? DS.waiting() : []) {
      const box = el('div', 'panel deck-offer'), r = el('div', 'row');
      box.dataset.offer = o.id;
      box.append(el('b', '', `📚 ${o.title}`), el('small', 'muted', `${o.person.name} shared it with you · ${plural(o.cards.length, 'card')}`));
      const add = button('Add to my sets', 'small', async () => { const id = await DS.answer(o, true); if (id) { deckId = id; view = 'deck'; } draw(); }, `Add ${o.title} to my sets`);
      const no = button('No thanks', 'ghost small', async () => { await DS.answer(o, false); draw(); }, `No thanks: ${o.title}`);
      add.disabled = no.disabled = DS.busy || !navigator.onLine;
      r.append(add, no); box.append(r); out.push(box);
    }
    if (!list.length) out.push(el('p', 'note', 'Take a photo of your notes and Hustl AI makes flashcards and a quiz from it. Or make a set yourself.'));
    const ul = el('ul', 'plain-list');
    for (const d of list) {
      const li = el('li'), b = el('button', 'panel list-card'), tx = el('span', 'list-tx'), n = due(d).length;
      b.type = 'button'; b.dataset.deck = d.id;
      tx.append(el('b', '', d.title), el('small', 'muted', plural(d.cards.length, 'card')));
      b.append(el('span', 'list-ic', '📚'), tx, el('span', 'list-n', !d.cards.length ? 'Empty' : n ? `${n} to study` : 'Done for now ✓'));
      b.addEventListener('click', () => { deckId = d.id; view = 'deck'; draw(); els.body.scrollTop = 0; });
      li.append(b); ul.append(li);
    }
    out.push(ul);
    const gave = DS ? DS.mine() : [];
    if (gave.length) {
      out.push(el('h4', 'study-gave', 'Sets you shared'));
      const ul2 = el('ul', 'plain-list');
      for (const o of gave) {
        const li = el('li', 'panel given'), tx = el('span', 'list-tx'), says = { offered: 'waiting for an answer', added: 'added it ✓', declined: 'said no' }[o.status];
        tx.append(el('b', '', o.title), el('small', 'muted', `${o.person.name} · ${says}`));
        const b = button(o.status === 'offered' ? 'Take back' : 'Clear', 'ghost small', async () => { await DS.unsend(o); draw(); }, `${o.status === 'offered' ? 'Take back' : 'Clear'}: ${o.title}, ${o.person.name}`);
        b.disabled = DS.busy || !navigator.onLine;
        li.append(tx, b); ul2.append(li);
      }
      out.push(ul2);
    }
    els.body.replaceChildren(...out);
  }
  function drawDeck(d) {
    const n = due(d).length, out = [], row = el('div', 'row study-top');
    const c = button(n ? `Flashcards (${n})` : 'Flashcards (all)', '', startCards), q = button('Quiz', 'ghost', startQuiz);
    c.disabled = !d.cards.length; q.disabled = d.cards.length < 2;
    row.append(c, q);
    out.push(row, el('p', 'note', !d.cards.length ? 'No cards yet. Add the first one.' : n ? `${n} of ${plural(d.cards.length, 'card')} to study today.` : 'All done for now. They come back later, the ones you know best last.'));
    const ul = el('ul', 'plain-list study-cards');
    for (const x of d.cards) {
      const li = el('li'), b = el('button', 'study-card'), dots = el('span', 'study-box', '●'.repeat(x.box) + '○'.repeat(5 - x.box));
      b.type = 'button'; dots.setAttribute('aria-label', `Known ${x.box} of 5`);
      const tx = el('span', 'list-tx'); tx.append(el('b', '', x.f), el('small', 'muted', x.b));
      b.append(tx, dots);
      b.addEventListener('click', () => openCard(x));
      li.append(b); ul.append(li);
    }
    const row2 = el('div', 'row');
    const share = button('Share', 'ghost small', () => window.HustlDeckShare && window.HustlDeckShare.open(deck()), 'Share this set with friends');
    share.id = 'studyShare'; share.disabled = !d.cards.length;
    row2.append(button('＋ Add a card', 'ghost small', () => openCard(null)), share, button('Change name', 'ghost small', () => openDeck(d)), button('Delete set', 'ghost small', remove));
    out.push(ul, row2);
    els.body.replaceChildren(...out);
  }
  async function remove() {
    const d = deck();
    if (!d || !(await window.HustlChat.confirm(`Delete “${d.title}” and its ${plural(d.cards.length, 'card')}?`, 'Delete'))) return;
    await H.changeDeck(d.id, { deleted: true });
    view = 'list'; draw();
    H.toast('Deleted', { actionLabel: 'Undo', action: async () => { await H.changeDeck(d.id, { deleted: false }); draw(); } });
  }

  /* ---------------- Flashcards ---------------- */
  function startCards() {
    const d = deck(), list = due(d);
    run = { ids: shuffle(list.length ? list : d.cards).map(c => ({ d: d.id, c: c.id })), i: 0, known: 0, again: 0, shown: false };
    view = 'cards'; draw();
  }
  function startReview() {
    const list = shuffle(dueAll()).slice(0, REVIEW_MAX);
    if (!list.length) return;
    run = { ids: list, i: 0, known: 0, again: 0, shown: false, all: true };
    view = 'cards'; draw();
  }
  const back = n => (n === 1 ? 'tomorrow' : `in ${n} days`);
  const setOf = e => e && H.state.decks.find(d => d.id === e.d && !d.deleted);
  const current = () => { const e = run && run.ids[run.i], d = setOf(e); return d && d.cards.find(c => c.id === e.c); };
  function drawCard() {
    const c = current();
    if (!c) { if (run && run.i < run.ids.length) { run.i++; return drawCard(); } view = 'done'; return drawDone(); }
    const card = el('button', 'flash' + (run.shown ? ' back' : '')), row = el('div', 'row study-answer');
    card.type = 'button';
    card.append(el('small', '', run.shown ? 'Answer' : 'Question'), el('span', '', run.shown ? c.b : c.f), el('small', 'muted', run.shown ? '' : 'Tap to see the answer'));
    card.addEventListener('click', () => { run.shown = !run.shown; draw(); });
    if (run.shown) row.append(button('Again', 'ghost', () => answer('again'), 'Again: once more today'), button('Hard', 'ghost', () => answer('hard'), 'Hard: tomorrow'), button('Got it', '', () => answer('good'), `Got it: back ${back(GAPS[Math.min(5, c.box + 1)])}`), button('Easy', 'ghost', () => answer('easy'), `Easy: back ${back(GAPS[Math.min(5, c.box + 2)])}`));
    if (window.HustlSpeak && window.HustlSpeak.supported) row.append(button('🔊', 'ghost small', () => window.HustlSpeak.say(run.shown ? c.b : c.f), 'Read aloud'));
    const from = run.all ? setOf(run.ids[run.i]) : null;
    els.body.replaceChildren(el('p', 'note', `${run.i + 1} of ${run.ids.length}${from ? ' · ' + from.title : ''}`), card, row);
  }
  // again / hard / good / easy (a quiz answer is good or again)
  const next = (c, grade) => {
    if (grade === 'again') return { ...c, box: 0, due: H.dayKey() };
    if (grade === 'hard') return { ...c, box: Math.max(1, c.box), due: later(1) };
    const box = Math.min(5, c.box + (grade === 'easy' ? 2 : 1));
    return { ...c, box, due: later(GAPS[box]) };
  };
  async function mark(setId, id, grade) {
    const d = H.state.decks.find(x => x.id === setId && !x.deleted);
    if (!d) return;
    await H.changeDeck(d.id, { cards: d.cards.map(c => (c.id !== id ? c : next(c, grade))) });
  }
  async function answer(grade) {
    const c = current(), e = run && run.ids[run.i];
    if (!c || run.busy) return;
    run.busy = true;
    await mark(e.d, c.id, grade);
    if (grade !== 'again') run.known++; else { run.again++; if (run.ids.filter(x => x.d === e.d && x.c === c.id).length < 3) run.ids.push(e); }   // once more at the end
    run.i++; run.shown = false; run.busy = false;
    if (run.i >= run.ids.length) view = 'done';
    draw();
  }

  /* ---------------- Quiz ---------------- */
  function startQuiz() {
    const d = deck(), list = shuffle(d.cards).slice(0, 20);
    run = { quiz: true, i: 0, right: 0, wrong: [], picked: null, qs: list.map(c => {
      const others = c.w.length >= 3 ? c.w : [...c.w, ...shuffle(d.cards.filter(x => x.id !== c.id).map(x => x.b))];
      const wrong = [...new Set(others)].filter(x => x.toLowerCase() !== c.b.toLowerCase()).slice(0, 3);
      return { id: c.id, f: c.f, b: c.b, opts: shuffle([c.b, ...wrong]) };
    }) };
    view = 'quiz'; draw();
  }
  function drawQuiz() {
    const q = run.qs[run.i], box = el('div', 'quiz-opts');
    for (const o of q.opts) {
      const b = el('button', 'quiz-opt', o); b.type = 'button';
      if (run.picked !== null) { b.disabled = true; if (o === q.b) { b.classList.add('right'); b.append(el('span', '', ' ✓')); } else if (o === run.picked) { b.classList.add('wrong'); b.append(el('span', '', ' ✗')); } }
      b.addEventListener('click', async () => { if (run.picked !== null) return; run.picked = o; if (o === q.b) run.right++; else run.wrong.push(q); await mark(deckId, q.id, o === q.b ? 'good' : 'again'); draw(); });
      box.append(b);
    }
    const out = [el('p', 'note', `Question ${run.i + 1} of ${run.qs.length} · ${run.right} right`), el('p', 'quiz-q', q.f), box];
    if (run.picked !== null) out.push(button(run.i + 1 < run.qs.length ? 'Next' : 'See the result', '', () => { run.i++; run.picked = null; if (run.i >= run.qs.length) view = 'done'; draw(); }));
    els.body.replaceChildren(...out);
  }
  function drawDone() {
    const out = [];
    if (run.quiz) {
      const pct = Math.round(run.right / run.qs.length * 100);
      out.push(el('p', 'quiz-score', `${run.right} of ${run.qs.length}`), el('p', 'note', pct === 100 ? 'Perfect! 🎉' : pct >= 70 ? 'Well done. A little more and you have it.' : 'Keep going: the ones you missed come back first.'));
      if (run.wrong.length) { out.push(el('h4', '', 'To look at again')); const ul = el('ul', 'plain-list study-cards'); for (const q of run.wrong) { const li = el('li', 'study-card'), tx = el('span', 'list-tx'); tx.append(el('b', '', q.f), el('small', 'muted', q.b)); li.append(tx); ul.append(li); } out.push(ul); }
    } else out.push(el('p', 'quiz-score', 'Done! 🎉'), el('p', 'note', `${run.known} known${run.again ? `, ${run.again} to practise again` : ''}.`));
    const row = el('div', 'row');
    if (run.all) row.append(...(dueAll().length ? [button(`Review the rest (${dueAll().length})`, '', startReview)] : []), button('Back to the sets', dueAll().length ? 'ghost' : '', () => { view = 'list'; draw(); }));
    else row.append(button('Once more', '', run.quiz ? startQuiz : startCards), button('Back to the set', 'ghost', () => { view = 'deck'; draw(); }));
    out.push(row);
    els.body.replaceChildren(...out);
  }

  /* ---------------- Making and changing ---------------- */
  function openDeck(d) {
    editing = { deck: d ? d.id : null };
    els.dTitle.textContent = d ? 'Change name' : 'New study set'; els.dName.value = d ? d.title : ''; els.dMsg.textContent = '';
    els.dDlg.showModal(); els.dName.focus();
  }
  async function saveDeck() {
    const t = els.dName.value.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!t) { els.dMsg.textContent = 'Give it a name.'; return; }
    els.dDlg.close();
    if (editing.deck) await H.changeDeck(editing.deck, { title: t });
    else { const d = await H.addDeck(t, [], { empty: true }); deckId = d.id; view = 'deck'; }
    draw();
  }
  function openCard(c) {
    editing = { card: c ? c.id : null };
    els.cTitle.textContent = c ? 'Change card' : 'New card'; els.cFront.value = c ? c.f : ''; els.cBack.value = c ? c.b : ''; els.cMsg.textContent = ''; els.cDel.hidden = !c;
    els.cDlg.showModal(); els.cFront.focus();
  }
  async function saveCard() {
    const d = deck(), f = els.cFront.value.trim(), b = els.cBack.value.trim();
    if (!f || !b) { els.cMsg.textContent = 'Fill in both sides.'; return; }
    if (!d) return els.cDlg.close();
    if (!editing.card && d.cards.length >= MAX) { els.cMsg.textContent = `A set can have up to ${MAX} cards.`; return; }
    const cards = editing.card ? d.cards.map(c => (c.id === editing.card ? { ...c, f, b, w: c.b === b ? c.w : [] } : c)) : [...d.cards, { f, b, w: [] }];
    await H.changeDeck(d.id, { cards });
    if (editing.card) els.cDlg.close(); else { els.cFront.value = els.cBack.value = ''; els.cMsg.textContent = 'Added. Add another, or close.'; els.cFront.focus(); }
    draw();
  }
  async function delCard() { const d = deck(); els.cDlg.close(); if (d) await H.changeDeck(d.id, { cards: d.cards.filter(c => c.id !== editing.card) }); draw(); }
  async function fromPhoto() {
    els.dlg.close();
    await H.openScreen('ai');
    window.HustlAI.studyPhoto();
  }
  function open(id = null) {
    deckId = id; view = id && deck() ? 'deck' : 'list'; run = null;
    if (!els.dlg.open) els.dlg.showModal();
    draw(); els.body.scrollTop = 0;
    if (window.HustlDeckShare) window.HustlDeckShare.refresh();
  }
  async function init() {
    H = window.Hustl;
    await H.ready;
    els.opens.forEach(b => b.addEventListener('click', () => open()));
    els.close.addEventListener('click', () => els.dlg.close());
    els.back.addEventListener('click', () => { if (window.HustlSpeak) window.HustlSpeak.stop(); view = view === 'deck' || (run && run.all) ? 'list' : 'deck'; if (view === 'list') run = null; draw(); });
    els.dlg.addEventListener('close', () => { if (window.HustlSpeak) window.HustlSpeak.stop(); });
    els.dForm.addEventListener('submit', e => { e.preventDefault(); saveDeck(); });
    els.dCancel.addEventListener('click', () => els.dDlg.close());
    els.cForm.addEventListener('submit', e => { e.preventDefault(); saveCard(); });
    els.cCancel.addEventListener('click', () => els.cDlg.close());
    els.cDel.addEventListener('click', delCard);
    H.on(type => { if (type === 'decks-merged' && (view === 'list' || view === 'deck')) draw(); if (type === 'decks' || type === 'decks-merged') badge(); });
    addEventListener('hustl:deck-offers', () => { if (view === 'list') draw(); });
    H.on((type, d) => { if (type === 'open' && d && d.type === 'study') open(); });
    badge();
    if (H.takeOpen('study')) open();
    else setTimeout(nudge, 4000);
  }
  // How many cards are due, on the Study button; and once a day, a nudge when cards you've studied before are due.
  function badge() {
    const n = dueAll().length;
    els.opens.forEach(b => { let s = b.querySelector('.study-due'); if (!n) { if (s) s.remove(); return; } if (!s) { s = el('span', 'study-due'); b.append(s); } s.textContent = String(n); s.setAttribute('aria-label', `${n} to review`); });
  }
  async function nudge() {
    const n = dueAll().length, today = H.dayKey();
    if (!n || (await H.store.get('studyNudge', null)) === today) return;
    await H.store.set('studyNudge', today);
    H.toast(`📚 ${n} ${n === 1 ? 'card' : 'cards'} to review today`, { actionLabel: 'Review', duration: 6000, action: () => { open(); startReview(); } });
  }
  window.HustlStudy = { open, fromAi, startReview, dueAll, next: (c, g) => next(c, g) };
  init();
})();
