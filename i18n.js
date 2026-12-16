/* Languages. English is written in the app itself; other languages are word lists (lang/*.json: English → translation, {0} stands
   for anything). Text that comes from people (tasks, messages, names…) is never touched, and anything without a translation
   stays in English. Dates follow the chosen language too. Choosing a language reloads Hustl. */
(() => {
  'use strict';
  const LANGS = { en: 'English', ta: 'தமிழ் · Tamil', hi: 'हिन्दी · Hindi', te: 'తెలుగు · Telugu' };
  let lang = 'en';
  try { const l = localStorage.getItem('hustl:lang'); if (LANGS[l]) lang = l; } catch {}

  // Dates and numbers written by the app follow the language (code that names its own locale is left alone).
  if (lang !== 'en') {
    const D = Intl.DateTimeFormat, R = Intl.RelativeTimeFormat;
    const wrap = C => { const f = function (l, o) { return new C(l === undefined ? lang + '-IN' : l, o); }; f.prototype = C.prototype; f.supportedLocalesOf = C.supportedLocalesOf; return f; };
    Intl.DateTimeFormat = wrap(D); if (R) Intl.RelativeTimeFormat = wrap(R);
    document.documentElement.lang = lang;
  }

  // Words people wrote, and things with meaning of their own.
  const KEEP = 'script,style,textarea,svg,[translate="no"],.task-text,.task-steps label,.alarm-main b,.note-body,.ai-msg.me,.ai-msg.bot:not(.hello),.person-main b,.person-sub,#convoName,#convoSub,.avatar,.handle,[data-my-handle],.plan-main time,.plan-text,.list-line-tx > span,.list-tx b,.list-card small,#listTitle,#groupTitle,#listWho,.group-from,.ml-txt b,.ml-txt small,.sr-tx,.carry:not(.cd-card) li,.split-person summary b,.split-items .line,.tag-chip,.tag-btn,.focus-task,.focus-mini,.plan-now,#alarmDlgText,#planEditTitle,.report-item,.streak-line b,.goal-name,.ai-chat-tab:not(.new),.money-cat,.report-details,.msg-quote,.msg-react,#msgText,.reply-bar span,.poll-opt,.poll-who,.flash > span,.quiz-q,.quiz-opt,.study-card,#studyTitle,#chalTitle,.chal-person b,.give-text,.given b,#giveCardTitle,.pin-bar span,.lock-code,.invite-link,.event-card > b,.event-place,.chal-photo figcaption,.tpl-head b,.tpl-head small,.tpl-ideas button,#whenSay,#shareWhen,.hb-name,.cd-title,.deck-offer > b,#deckShareTitle,#splitUpiNow,#splitUpiIn,.app-name,.app-host,.app-args,.vm-heard,.vm-reply,.cd-deck,.cd-big b';
  let words = null, shapes = [];
  const done = new WeakMap();   // text node → what we wrote there
  const norm = s => s.replace(/\s+/g, ' ').trim();

  function look(text) {
    const k = norm(text);
    if (!k || !/\p{L}/u.test(k) || k.length > 400) return null;
    let out = Object.prototype.hasOwnProperty.call(words, k) ? words[k] : null;
    if (out === null && k.length < 200) for (const s of shapes) { const m = s.re.exec(k); if (m) { out = s.to.replace(/\{(\d)\}/g, (_, n) => m[+n + 1] ?? ''); break; } }
    if (out === null) {   // without the picture in front, or the dots behind
      const m = /^([^\p{L}\d{]*)(.*?)([^\p{L}\d)?!]*)$/su.exec(k);
      if (m && m[2] !== k && Object.prototype.hasOwnProperty.call(words, m[2])) out = m[1] + words[m[2]] + m[3];
    }
    if (out === null) return null;
    return text.replace(/^(\s*)[\s\S]*?(\s*)$/, (_, a, b) => a + out + b);
  }
  function node(n) {
    if (done.get(n) === n.data) return;
    const p = n.parentElement;
    if (!p || p.closest(KEEP)) return;
    const t = look(n.data);
    if (t !== null) { done.set(n, t); n.data = t; }
  }
  const ATTRS = ['placeholder', 'aria-label', 'title'], doneAttr = new WeakMap();
  function attrs(e) {
    for (const a of ATTRS) {
      const v = e.getAttribute(a);
      if (!v) continue;
      const d = doneAttr.get(e) || {};
      if (d[a] === v) continue;
      const t = look(v);
      if (t !== null) { d[a] = t; doneAttr.set(e, d); e.setAttribute(a, t); }
    }
  }
  function tree(root) {
    if (root.nodeType === 3) return node(root);
    if (root.nodeType !== 1) return;
    attrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.nodeType === 3) node(n); else attrs(n); }
  }
  async function start() {
    if (lang === 'en') return;
    try {
      const res = await fetch(`./lang/${lang}.json`);
      if (!res.ok) return;
      words = await res.json();
    } catch { return; }   // not here yet (offline before it was saved): English
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    shapes = Object.entries(words).filter(([k]) => k.includes('{0}')).map(([k, to]) => ({ re: new RegExp('^' + esc(k).replace(/\\\{\d\\\}/g, '(.+?)') + '$', 'su'), to, n: k.length })).sort((a, b) => b.n - a.n);
    const go = () => {
      tree(document.body);
      new MutationObserver(list => {
        for (const m of list) {
          if (m.type === 'characterData') node(m.target);
          else if (m.type === 'attributes') attrs(m.target);
          else m.addedNodes.forEach(tree);
        }
      }).observe(document.body, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ATTRS });
    };
    if (document.body) go(); else addEventListener('DOMContentLoaded', go);
  }
  addEventListener('DOMContentLoaded', () => {
    const sel = document.querySelector('#langSelect');
    if (!sel) return;
    sel.replaceChildren(...Object.entries(LANGS).map(([k, name]) => { const o = document.createElement('option'); o.value = k; o.textContent = name; return o; }));
    sel.value = lang;
    sel.addEventListener('change', () => { try { localStorage.setItem('hustl:lang', sel.value); } catch {} location.reload(); });
  });
  window.HustlLang = { get lang() { return lang; }, get name() { return LANGS[lang].split(' · ').pop(); }, look: t => (words ? look(t) : null) };
  start();
})();
