/* Voice mode: talk to Hustl hands-free, like a phone assistant. Say "Open voice mode" into any microphone in Hustl (or type it,
   tap 🎙️ in the AI tab, or press and hold the Hustl icon → Voice mode). Hustl says hello, listens, asks Hustl AI (ai.js, the same
   assistant and the same actions as the AI tab: tasks, reminders, spending…), reads the answer aloud and listens again.
   Say "stop" or "bye", or tap ✕, to finish. Listening uses the phone's own speech service (as voice.js does); Hustl never records
   or keeps the sound. It listens only while this screen is open, never in the background. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis, canSpeak = !!(synth && window.SpeechSynthesisUtterance);
  const HELLO = 'Hi, I am Hustl. What should I do now?';
  // "Open voice mode", "start voice mode", "hey Hustl" — said or typed on its own.
  const OPEN = /^\s*(?:(?:hey|hi|ok|okay)\s+hustl[\s,.!]*)?(?:(?:please\s+)?(?:open|start|turn\s+on|launch)\s+(?:the\s+)?voice\s*mode|voice\s*mode|(?:hey|hi|ok|okay)\s+hustl)[\s.!]*$/i;
  const BYE = /^\s*(?:stop|bye|goodbye|good\s*bye|bye\s*bye|exit|close|cancel|that'?s\s+all|nothing|no(?:thing)?\s+thanks?|close\s+(?:the\s+)?voice\s*mode|stop\s+(?:the\s+)?voice\s*mode|thank\s*you,?\s*(?:bye|that'?s\s+all)?)[\s.!]*$/i;
  // Answers to "Should I go ahead?" (an action in a connected app waits for the person).
  const YES = /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go\s+ahead|do\s+it|please\s+do|confirm|haan?|ha|sari|avunu)\b[\s\w,.!]*$/i;
  const NO = /^\s*(?:no|nope|nah|don'?t|do\s+not|cancel|stop\s+that|wait|nahi|illa|vaddu|kaadu)\b[\s\w,.!']*$/i;
  const els = { dlg: $('#voiceMode'), orb: $('#vmOrb'), state: $('#vmState'), heard: $('#vmHeard'), reply: $('#vmReply'), mic: $('#vmMic'), close: $('#vmClose'), go: $('#vmGo') };
  let H = null, mode = 'off', rec = null, run = 0, misses = 0, greeted = false, asking = null;   // asking: { m, i } an app action waiting for yes/no   // run: changes on every open/close, so late callbacks from an old one do nothing

  const isOpen = () => !!(els.dlg && els.dlg.open);
  function set(m, text) {
    mode = m;
    els.dlg.dataset.mode = m;
    els.state.textContent = text;
    els.mic.setAttribute('aria-pressed', String(m === 'listening'));
    els.mic.setAttribute('aria-label', m === 'listening' ? 'Stop listening' : 'Talk');
    els.mic.disabled = m === 'thinking';
  }
  function goButton(label, fn) {
    els.go.hidden = !fn;
    if (!fn) return;
    els.go.textContent = label;
    els.go.onclick = () => { close(); fn(); };
  }

  /* ---- Speaking ---- */
  let talking = null;
  function quiet() { if (talking) { const t = talking; talking = null; clearTimeout(t.guard); t.done(); } if (canSpeak) synth.cancel(); }
  // Reads it aloud; resolves when finished (or at once without a voice). Some phones never say they finished: a guard timer does.
  function say(text) {
    quiet();
    if (!canSpeak || !String(text).trim()) return Promise.resolve();
    const S = window.HustlSpeak, parts = S ? S.pieces(text) : [String(text)], lang = S ? S.langOf(text) : 'en-IN';
    if (!parts.length) return Promise.resolve();
    return new Promise(done => {
      const t = talking = { done, guard: 0 };
      const voices = synth.getVoices(), pick = voices.find(v => v.lang.replace('_', '-') === lang) || voices.find(v => v.lang.slice(0, 2) === lang.slice(0, 2));
      const finish = () => { if (talking !== t) return; talking = null; clearTimeout(t.guard); done(); };
      t.guard = setTimeout(finish, 2500 + String(text).length * 110);
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p);
        u.lang = lang; if (pick) u.voice = pick;
        if (i === parts.length - 1) { u.onend = finish; u.onerror = finish; }
        synth.speak(u);
      });
    });
  }

  /* ---- Listening ---- */
  function stopListening() { const r = rec; rec = null; if (r) { r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch {} } }
  function listen() {
    if (!isOpen()) return;
    stopListening(); quiet();
    if (!Speech) { set('idle', 'This browser can’t listen. Type to Hustl AI in the AI tab.'); goButton('Open the AI tab', () => H.openScreen('ai')); return; }
    const me = run, r = rec = new Speech();
    let heard = '', err = null;
    r.lang = (window.HustlVoice && window.HustlVoice.lang) || navigator.language || 'en-IN';
    r.continuous = false; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = e => { heard = [...e.results].map(x => x[0] && x[0].transcript || '').join(' ').replace(/\s+/g, ' ').trim(); els.heard.textContent = heard; };
    r.onerror = e => { err = e.error || 'failed'; };
    r.onend = () => {
      if (rec !== r || me !== run) return;
      rec = null;
      if (heard) { misses = 0; return handle(heard); }
      if (err === 'not-allowed' || err === 'service-not-allowed') { set('idle', 'Hustl isn’t allowed to use the microphone. Allow it in your phone’s settings.'); return; }
      if (err === 'network') { set('idle', 'Listening needs an internet connection here.'); return; }
      if (err === 'audio-capture') { set('idle', 'No microphone found.'); return; }
      if (++misses < 2 && (!err || err === 'no-speech')) return listen();   // one more try after a quiet moment
      set('idle', 'Tap the microphone when you want to talk.');
    };
    els.heard.textContent = '';
    set('listening', 'Listening…');
    try { r.start(); if (H.buzz) H.buzz([20]); } catch { rec = null; set('idle', 'Tap the microphone to talk.'); }
  }

  /* ---- Talking to Hustl AI ---- */
  async function handle(text) {
    const me = run;
    if (asking) {
      const { m, i } = asking;
      asking = null;
      if (YES.test(text) && text.trim().split(/\s+/).length <= 4 && !/\b(?:but|not|don'?t|change|instead)\b/i.test(text)) {   // a plain yes only
        set('thinking', 'Doing it…');
        const r = await window.HustlAI.confirmApp(m, i);
        if (me !== run || !isOpen()) return;
        return speakThen(r && r.text ? r.text : 'Sorry, that didn’t work.', m, i + 1);
      }
      if (NO.test(text)) { await window.HustlAI.cancelApp(m, i); return speakThen('Okay, I won’t.', m, i + 1); }
      // anything else: a new request (the action stays as a card in the AI tab)
    }
    if (BYE.test(text)) { set('speaking', 'Bye!'); await say('Okay, bye!'); if (me === run) close(); return; }
    if (OPEN.test(text)) { set('speaking', 'I’m here.'); els.reply.textContent = 'I’m listening. What should I do?'; await say('I’m listening. What should I do?'); if (me === run) listen(); return; }
    set('thinking', 'Thinking…');
    els.reply.textContent = '';
    const r = await window.HustlAI.send(text, { chat: 'main', voice: true });
    if (me !== run || !isOpen()) return;
    const answer = r && r.text ? r.text : 'Sorry, something went wrong. Please try again.';
    els.reply.textContent = answer;
    if (r && r.problem) return trouble(r.problem, answer);
    return speakThen(answer, r, 0);
  }
  // Says it; then asks about the next app action still waiting (from index i), or listens for what's next.
  async function speakThen(text, m, i) {
    const me = run;
    const p = m && m.pending ? m.pending.findIndex((x, k) => k >= i && x.status === 'ask') : -1;
    const q = p >= 0 ? ` Should I go ahead: ${m.pending[p].title} in ${m.pending[p].app_name}?` : '';
    els.reply.textContent = text + q;
    set('speaking', 'Speaking…');
    await say(text + q);
    if (me !== run || !isOpen() || mode !== 'speaking') return;
    if (p >= 0) asking = { m, i: p };
    listen();
  }
  // Hustl AI can't answer yet: say why, and offer the way there.
  async function trouble(problem, text) {
    const me = run;
    set('speaking', text);
    goButton(...{ signin: ['Sign in', () => H.showScreen('settings', { nav: true })], age: ['Open the AI tab', () => H.openScreen('ai')], missing: [] }[problem] || []);
    await say(text);
    if (me === run) set('idle', text);
  }

  /* ---- Opening and closing ---- */
  async function open() {
    if (!els.dlg || isOpen()) return;
    if (window.HustlVoice) window.HustlVoice.stop();
    if (window.HustlSpeak) window.HustlSpeak.stop();
    const me = ++run; misses = 0; greeted = true;
    els.heard.textContent = ''; els.reply.textContent = HELLO; goButton();
    els.dlg.showModal();
    const ready = window.HustlAI ? window.HustlAI.ready() : 'missing';
    if (ready !== 'ok') {
      const why = { signin: 'Hi, I am Hustl. Sign in first, and then I can do things for you.', age: 'Hi, I am Hustl. Open the AI tab once to turn me on, then come back.',
        minor: 'Hi, I am Hustl. Voice mode uses Hustl AI, which is for people 18 and over.', offline: 'Hi, I am Hustl. I need an internet connection to help.' }[ready] || 'Hi, I am Hustl. I’m not set up yet.';
      els.reply.textContent = why;
      return trouble(ready, why);
    }
    // A phone speaks and listens only after a tap on the page (opened from the home-screen icon: not yet).
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) { greeted = false; set('idle', 'Tap the microphone to start.'); return; }
    greet(me);
  }
  async function greet(me = run) {
    greeted = true;
    els.reply.textContent = HELLO;
    set('speaking', 'Hi!');
    await say(HELLO);
    if (me === run) listen();
  }
  function close() {
    run++; asking = null;
    stopListening(); quiet();
    mode = 'off';
    if (isOpen()) els.dlg.close();
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    if (!els.dlg) return;
    els.close.addEventListener('click', close);
    els.dlg.addEventListener('close', () => { if (mode !== 'off') close(); });
    els.mic.addEventListener('click', () => { if (mode === 'listening') { stopListening(); set('idle', 'Tap the microphone when you want to talk.'); } else { misses = 0; goButton(); if (!greeted && window.HustlAI && window.HustlAI.ready() === 'ok') greet(); else listen(); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden && isOpen()) { stopListening(); quiet(); set('idle', 'Tap the microphone when you want to talk.'); } });
    for (const b of document.querySelectorAll('[data-voice-mode]')) b.addEventListener('click', open);
    const o = H.takeOpen && H.takeOpen('voice');
    if (o) open();
  }

  window.HustlVoiceMode = { open, close, wants: text => OPEN.test(String(text || '')), get mode() { return mode; } };
  init();
})();
