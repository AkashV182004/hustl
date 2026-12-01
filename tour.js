/* Welcome tour: points at the main parts of Hustl, one at a time. Offered once on a card at the top of Tasks; again from Settings. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const STEPS = [
    { at: null, title: 'Welcome to Hustl 🎶', text: 'A one-minute look around. Tap Next, or Skip at any time.' },
    { at: '#addForm', title: 'Your tasks', text: 'Write a task here and choose when: just today, tomorrow, a date, every day or on some weekdays. Tap a task to change it, add steps or a tag.' },
    { at: '.j-tools', title: 'Calendar, Plan, Focus, Lists', text: 'See the month, turn your list into a timed day, start a focus timer, or share a list with friends.' },
    { at: '.j-prio', title: 'Top priorities', text: 'Tap ⚡ on a task to put it here. Up to six.' },
    { at: '.j-remind', title: 'Reminders that ring', text: 'Pick a date and time. With notifications on, it rings even when Hustl is closed.' },
    { at: '#streakCard', title: 'Your streak', text: 'Tick off at least one task a day and the record keeps spinning.' },
    { at: '.radio-key[data-screen="chats"]', title: 'Chats', text: 'Follow a friend with their User ID. Then chat, make groups, share lists and compare streaks.' },
    { at: '.radio-key[data-screen="ai"]', title: 'Hustl AI', text: 'Ask it to plan your day, add tasks and reminders, or look at a photo. For people aged 18 and over.' },
    { at: '.radio-key[data-screen="money"]', title: 'Money', text: 'Track spending and income, set budgets, save for a goal and split bills.' },
    { at: '.radio-key[data-screen="settings"]', title: 'Settings', text: 'Sign in to sync your devices, choose a language, lock the app, and turn on the morning summary or evening check-in.' },
  ];
  let H = null, i = 0;
  const els = { card: $('#tourCard'), go: $('#tourGo'), no: $('#tourNo'), again: $('#tourAgain'), dlg: $('#tourDlg'), hole: $('#tourHole'), box: $('#tourBox'), title: $('#tourTitle'), text: $('#tourText'), count: $('#tourCount'), skip: $('#tourSkip'), back: $('#tourBack'), next: $('#tourNext') };
  const seen = () => { try { return !!localStorage.getItem('hustl:tour'); } catch { return true; } };
  const mark = () => { try { localStorage.setItem('hustl:tour', '1'); } catch {} els.card.hidden = true; };

  function draw() {
    const s = STEPS[i], t = s.at && [...document.querySelectorAll(s.at)].find(e => e.offsetParent !== null || getComputedStyle(e).position === 'fixed');
    els.title.textContent = s.title; els.text.textContent = s.text;
    els.count.textContent = `${i + 1} / ${STEPS.length}`;
    els.back.disabled = i === 0;
    els.next.textContent = i === STEPS.length - 1 ? 'Done' : 'Next';
    els.hole.hidden = !t;
    if (t) {
      if (!t.closest('.radio-nav')) t.scrollIntoView({ block: 'center', behavior: 'auto' });
      const r = t.getBoundingClientRect(), p = 6, top = Math.max(4, r.top - p), bottom = Math.min(innerHeight - 4, r.bottom + p);
      Object.assign(els.hole.style, { left: Math.max(4, r.left - p) + 'px', top: top + 'px', width: Math.min(innerWidth - 8, r.width + 2 * p) + 'px', height: Math.max(20, bottom - top) + 'px' });
      const h = els.box.offsetHeight, below = innerHeight - bottom > h + 24, above = top > h + 24;
      els.box.style.top = (below ? bottom + 14 : above ? top - h - 14 : Math.max(12, innerHeight - h - 24)) + 'px';
    } else els.box.style.top = Math.max(12, (innerHeight - els.box.offsetHeight) / 2) + 'px';
    els.next.focus({ preventScroll: true });
  }
  async function start() {
    mark();
    await H.openScreen('tasks');
    i = 0;
    els.dlg.showModal();
    draw();
  }
  function go(n) {
    if (i + n >= STEPS.length) { els.dlg.close(); window.scrollTo(0, 0); return; }
    i = Math.max(0, i + n);
    draw();
  }
  async function init() {
    H = window.Hustl;
    await H.ready;
    els.card.hidden = seen();
    els.go.addEventListener('click', start);
    els.no.addEventListener('click', mark);
    els.again.addEventListener('click', start);
    els.next.addEventListener('click', () => go(1));
    els.back.addEventListener('click', () => go(-1));
    els.skip.addEventListener('click', () => els.dlg.close());
    els.dlg.addEventListener('keydown', e => { if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); });
    addEventListener('resize', () => { if (els.dlg.open) draw(); });
  }
  window.HustlTour = { start, steps: STEPS };
  init();
})();
