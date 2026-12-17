/* Voice mode: talk to Hustl hands-free, like a phone assistant. Say "Open voice mode" into any microphone in Hustl (or type it,
   tap 🎙️ in the AI tab, or press and hold the Hustl icon → Voice mode). Hustl says hello, listens, asks Hustl AI (ai.js, the same
   assistant and the same actions as the AI tab: tasks, reminders, spending…), reads the answer aloud and listens again.
   Say "stop" or "bye", or tap ✕, to finish. 2.28: answers are spoken a sentence at a time as they arrive (no waiting for the
   whole answer), it stops listening as soon as you finish talking, and tapping the microphone while it talks cuts in.
   2.29: live voice first (live.js, Gemini Live): a real two-way call in a natural voice; just talk to cut in, and the
   microphone button mutes. If live voice can't start here, the phone's own speech is used as before. Listening uses the phone's own speech service (as voice.js does); Hustl never records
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
  const els = { note: $('#voiceMode .vm-note'), dlg: $('#voiceMode'), orb: $('#vmOrb'), state: $('#vmState'), heard: $('#vmHeard'), reply: $('#vmReply'), mic: $('#vmMic'), close: $('#vmClose'), go: $('#vmGo') };
  let live = null, liveOffUntil = 0, byeSaid = false, noteText = '';   // live: the live call now (live.js)
  let H = null, mode = 'off', rec = null, hush = 0, run = 0, misses = 0, greeted = false, asking = null;   // asking: { m, i } an app action waiting for yes/no   // run: changes on every open/close, so late callbacks from an old one do nothing

  const isOpen = () => !!(els.dlg && els.dlg.open);
  function set(m, text) {
    mode = m;
    els.dlg.dataset.mode = m;
    els.state.textContent = text;
    els.mic.setAttribute('aria-pressed', String(m === 'listening'));
    els.mic.setAttribute('aria-label', m === 'listening' ? 'Stop listening' : m === 'speaking' ? 'Cut in and talk' : 'Talk');
    els.mic.disabled = m === 'thinking';
  }
  function goButton(label, fn) {
    els.go.hidden = !fn;
    if (!fn) return;
    els.go.textContent = label;
    els.go.onclick = () => { close(); fn(); };
  }

  /* ---- Speaking ---- */
  // A speaker reads an answer aloud while it is still arriving: push() each new piece, end() when it is all there.
  // Every whole sentence is spoken as soon as it is complete. finished resolves when all of it has been said, or it was cut off.
  let talking = null;
  function quiet() { const t = talking; talking = null; if (t) t.stop(); if (canSpeak) synth.cancel(); }
  // The phone's best voice for that language (the natural-sounding ones first)
  function voiceFor(lang) {
    const v = synth.getVoices() || [], same = v.filter(x => x.lang.replace('_', '-') === lang), near = same.length ? same : v.filter(x => x.lang.slice(0, 2) === lang.slice(0, 2));
    return near.find(x => /natural|neural|enhanced|premium|online/i.test(x.name)) || near.find(x => /google/i.test(x.name)) || near[0] || null;
  }
  const STOP = /[.!?।…]+["”’)]*(?=\s)|\n/g;   // where a sentence ends (a stop followed by a space: "3.5" is not one)
  function speaker() {
    quiet();
    let buf = '', open = 0, ended = false, left = 0, guard = 0, done;
    const sp = { finished: new Promise(r => { done = r; }) };
    const finish = () => { if (talking !== sp) return; talking = null; clearTimeout(guard); done(); };
    const check = () => { if (ended && open <= 0) finish(); };
    const speak = text => {
      if (!canSpeak) return;
      const S = window.HustlSpeak;
      for (const p of S ? S.pieces(text) : [String(text).trim()].filter(Boolean)) {
        const lang = S ? S.langOf(p) : 'en-IN', u = new SpeechSynthesisUtterance(p), v = voiceFor(lang);
        u.lang = lang; if (v) u.voice = v; u.rate = 1.05;
        let over = false;
        const end = () => { if (over) return; over = true; open--; left -= p.length; check(); };
        u.onend = end; u.onerror = end;
        open++; left += p.length;
        synth.speak(u);
      }
    };
    sp.push = t => {
      if (talking !== sp || !t) return;
      buf += t;
      let cut = 0, m;
      STOP.lastIndex = 0;
      while ((m = STOP.exec(buf))) cut = m.index + m[0].length;
      if (!cut && buf.length > 160) { const k = Math.max(buf.lastIndexOf(', ', 150), buf.lastIndexOf(' ', 150)); if (k > 40) cut = k + 1; }   // a long run with no stop
      if (cut) { speak(buf.slice(0, cut)); buf = buf.slice(cut); }
    };
    // Some phones never say they finished: a guard timer does.
    sp.end = () => {
      if (talking !== sp) return sp.finished;
      ended = true;
      if (buf.trim()) speak(buf);
      buf = '';
      if (!canSpeak) open = 0;
      check();
      if (talking === sp) guard = setTimeout(finish, 2500 + Math.max(0, left) * 110);
      return sp.finished;
    };
    sp.stop = () => { clearTimeout(guard); done(); };
    talking = sp;
    return sp;
  }
  // Reads it aloud; resolves when finished (or at once without a voice).
  function say(text) { const sp = speaker(); sp.push(String(text || '')); return sp.end(); }

  /* ---- Listening ---- */
  function stopListening() { clearTimeout(hush); const r = rec; rec = null; if (r) { r.onresult = r.onerror = r.onend = null; try { r.abort(); } catch {} } }
  function listen() {
    if (!isOpen()) return;
    stopListening(); quiet();
    if (!Speech) { set('idle', 'This browser can’t listen. Type to Hustl AI in the AI tab.'); goButton('Open the AI tab', () => H.openScreen('ai')); return; }
    const me = run, r = rec = new Speech();
    let heard = '', err = null;
    r.lang = (window.HustlVoice && window.HustlVoice.lang) || navigator.language || 'en-IN';
    r.continuous = false; r.interimResults = true; r.maxAlternatives = 1;
    // Done as soon as the phone marks the words final, or after a short quiet moment: no waiting for the phone to stop listening
    const got = () => { if (rec !== r || me !== run || !heard) return; stopListening(); misses = 0; if (H.buzz) H.buzz([12]); handle(heard); };
    r.onresult = e => {
      heard = [...e.results].map(x => x[0] && x[0].transcript || '').join(' ').replace(/\s+/g, ' ').trim();
      els.heard.textContent = heard;
      clearTimeout(hush);
      const last = e.results[e.results.length - 1];
      if (last && last.isFinal) return got();
      if (heard) hush = setTimeout(got, 1200);
    };
    r.onerror = e => { err = e.error || 'failed'; };
    r.onend = () => {
      if (rec !== r || me !== run) return;
      clearTimeout(hush); rec = null;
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
    // The answer is spoken while it is still arriving: the first sentence starts as soon as it is written.
    const sp = speaker();
    let shown = '';
    const r = await window.HustlAI.send(text, { chat: 'main', voice: true, onText: t => {
      if (me !== run || !isOpen() || talking !== sp) return;   // closed, or cut in on
      if (!shown) set('speaking', 'Speaking…');
      shown += t;
      els.reply.textContent = shown;
      sp.push(t);
    } });
    if (me !== run || !isOpen()) return;
    const answer = r && r.text ? r.text : 'Sorry, something went wrong. Please try again.';
    if (r && r.problem) { quiet(); els.reply.textContent = answer; return trouble(r.problem, answer); }
    if (shown && talking !== sp) return;   // they cut in while it was talking
    // Say whatever wasn't streamed: the rest of it, or a different last word (after a connected app answered)
    const before = shown.trim();
    const rest = !before ? answer : answer.startsWith(before) ? answer.slice(before.length) : '\n' + answer;
    return speakThen(rest, r, 0, sp, before);
  }
  // Says it; then asks about the next app action still waiting (from index i), or listens for what's next.
  // sp/before: a speaker already saying the start of it (streamed), and what it has said.
  async function speakThen(text, m, i, sp = null, before = '') {
    const me = run;
    const p = m && m.pending ? m.pending.findIndex((x, k) => k >= i && x.status === 'ask') : -1;
    const q = p >= 0 ? ` Should I go ahead: ${m.pending[p].title} in ${m.pending[p].app_name}?` : '';
    els.reply.textContent = (before + text + q).trim();
    set('speaking', 'Speaking…');
    const s = sp && talking === sp ? sp : speaker();
    s.push(text + q);
    await s.end();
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
    window.HustlAI.warm();   // wake the server while Hustl says hello
    // A phone speaks and listens only after a tap on the page (opened from the home-screen icon: not yet).
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) { greeted = false; set('idle', 'Tap the microphone to start.'); return; }
    greet(me);
  }
  async function greet(me = run) {
    greeted = true;
    if (canLive()) return goLive(me, HELLO);
    els.reply.textContent = HELLO;
    set('speaking', 'Hi!');
    await say(HELLO);
    if (me === run) listen();
  }
  /* ---- Live voice (live.js) ---- */
  const liveState = { connecting: ['thinking', 'Connecting…'], listening: ['listening', 'Listening… just talk'], speaking: ['speaking', 'Speaking… talk to cut in'] };
  function liveSet(s) {
    const [m, text] = liveState[s] || liveState.listening;
    set(m, live && live.muted ? 'Muted. Tap the microphone to talk.' : text);
    els.mic.disabled = s === 'connecting';
    els.mic.setAttribute('aria-pressed', String(!!(live && !live.muted)));
    els.mic.setAttribute('aria-label', live && live.muted ? 'Unmute' : 'Mute');
  }
  async function goLive(me, greeting) {
    els.heard.textContent = ''; els.reply.textContent = '';
    byeSaid = false;
    liveSet('connecting');
    const call = await window.HustlLive.start({
      greeting,
      onState: s => { if (me !== run) return; if (s === 'listening' && byeSaid) return close(); liveSet(s); },
      onHeard: t => { if (me === run) els.heard.textContent = t; },
      onSaid: t => { if (me === run) els.reply.textContent = t; },
      onLevel: v => { if (me === run) els.orb.style.setProperty('--lvl', v.toFixed(2)); },
      onAction: a => window.HustlAI.doAction(a),
      onTurn: (heard, said, cards) => {
        if (heard || cards.length) window.HustlAI.addTurn(heard, said, cards);   // kept in the AI chat (not the hello)
        if (heard && BYE.test(heard.replace(/[^\p{L}\s']/gu, ' '))) byeSaid = true;
      },
      onEnd: (why, detail) => {
        if (me !== run) return;
        live = null;
        els.orb.style.removeProperty('--lvl');
        if (why === 'failed') {
          if (detail === 'mic') { set('idle', 'Hustl isn’t allowed to use the microphone. Allow it in your phone’s settings.'); return; }
          console.warn('live voice failed:', detail);
          liveOffUntil = Date.now() + 10 * 60000;   // use the phone's own speech for a while
          if (els.note) els.note.textContent = `Live voice couldn’t start (${String(detail).slice(0, 40)}), so Hustl is using the phone’s voice for now.`;   // on this screen (a toast would be hidden behind it)
          greet(me);
          return;
        }
        if (why === 'stopped') return;
        set('idle', why === 'timeup' ? 'That’s the end of this call. Tap the microphone to talk again.' : 'The call ended. Tap the microphone to talk again.');
      },
    });
    if (me !== run) { call.stop(); return; }
    if (!call.why && !call.over) { live = call; liveSet(mode === 'speaking' ? 'speaking' : mode === 'thinking' ? 'connecting' : 'listening'); }
  }
  // Connected apps run on Hustl's server, which a live call doesn't go through: with one switched on, the older way keeps them working.
  const appsOn = () => !!(window.HustlApps && window.HustlApps.apps.some(a => a.enabled));
  const canLive = () => !!(window.HustlLive && window.HustlLive.supported() && Date.now() > liveOffUntil && window.HustlAI && window.HustlAI.ready() === 'ok' && !appsOn());

  function close() {
    run++; asking = null;
    if (els.note && noteText) els.note.textContent = noteText;
    if (live) { const c = live; live = null; c.stop(); }
    if (els.orb) els.orb.style.removeProperty('--lvl');
    stopListening(); quiet();
    mode = 'off';
    if (isOpen()) els.dlg.close();
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    if (!els.dlg) return;
    if (els.note) noteText = els.note.textContent;
    els.close.addEventListener('click', close);
    els.dlg.addEventListener('close', () => { if (mode !== 'off') close(); });
    if (els.orb) els.orb.addEventListener('click', () => { if (mode === 'speaking' && !live) { misses = 0; listen(); } });   // tap Hustl to cut in
    els.mic.addEventListener('click', () => { if (live) { live.mute(!live.muted); liveSet(mode === 'speaking' ? 'speaking' : 'listening'); return; } if (mode === 'listening') { stopListening(); set('idle', 'Tap the microphone when you want to talk.'); } else { misses = 0; goButton(); if (!greeted && window.HustlAI && window.HustlAI.ready() === 'ok') greet(); else if (canLive()) goLive(run, null); else listen(); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden && isOpen()) { if (live) { const c = live; live = null; c.stop(); } stopListening(); quiet(); set('idle', 'Tap the microphone when you want to talk.'); } });   // never in the background
    for (const b of document.querySelectorAll('[data-voice-mode]')) b.addEventListener('click', open);
    const o = H.takeOpen && H.takeOpen('voice');
    if (o) open();
  }

  window.HustlVoiceMode = { open, close, wants: text => OPEN.test(String(text || '')), get mode() { return mode; } };
  init();
})();
