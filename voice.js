/* Voice: tap a microphone and speak instead of typing. It uses the phone's own speech service (SpeechRecognition), which
   turns speech into text; Hustl never records or keeps the sound. The words land in the box, for you to check and send.
   A button with data-mic="id of a text box" gets this; without a speech service the buttons stay hidden. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  const LANGS = [['', 'Same as this device'], ['en-IN', 'English (India)'], ['en-GB', 'English (UK)'], ['en-US', 'English (US)'], ['hi-IN', 'हिन्दी · Hindi'], ['ta-IN', 'தமிழ் · Tamil'], ['te-IN', 'తెలుగు · Telugu'], ['ml-IN', 'മലയാളം · Malayalam'],
    ['kn-IN', 'ಕನ್ನಡ · Kannada'], ['mr-IN', 'मराठी · Marathi'], ['bn-IN', 'বাংলা · Bengali'], ['gu-IN', 'ગુજરાતી · Gujarati'], ['pa-IN', 'ਪੰਜਾਬੀ · Punjabi'], ['ur-IN', 'اردو · Urdu']];
  const KEYBOARD = 'You can also use the microphone on your phone’s keyboard.';
  let H = null, lang = '', now = null;   // now: { rec, btn, box, before, heard, err }
  const els = { panel: $('#voicePanel'), lang: $('#voiceLang'), note: $('#voiceNote') };
  const buttons = () => [...document.querySelectorAll('[data-mic]')];

  // What was heard so far. Some Android phones repeat the whole sentence in each result: then the longer one wins.
  function heardText(results) {
    let all = '';
    for (const r of results) {
      const t = String(r[0] && r[0].transcript || '').trim();
      if (!t) continue;
      const a = all.toLowerCase(), b = t.toLowerCase();
      all = !all || b.startsWith(a) ? t : a.startsWith(b) ? all : `${all} ${t}`;
    }
    return all;
  }
  function put(box, before, heard) {
    const gap = !before || /\s$/.test(before) ? '' : box.hasAttribute('data-voice-lines') ? '\n' : ' ';
    const words = !before || gap === '\n' ? heard.charAt(0).toUpperCase() + heard.slice(1) : heard;
    const max = box.maxLength > 0 ? box.maxLength : 5000;
    box.value = (before + gap + words).slice(0, max);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.scrollTop = box.scrollHeight; if (box.tagName === 'INPUT') box.scrollLeft = box.scrollWidth;
  }
  function show() {
    for (const b of buttons()) {
      const on = !!now && now.btn === b;
      b.classList.toggle('listening', on);
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? 'Stop listening' : b.dataset.micLabel || 'Speak');
    }
  }
  function problem(code) {
    if (code === 'not-allowed') return 'Hustl isn’t allowed to use the microphone. Allow it in your phone’s settings. ' + KEYBOARD;
    if (code === 'service-not-allowed') return 'Speech isn’t available here. ' + KEYBOARD;
    if (code === 'audio-capture') return 'No microphone found.';
    if (code === 'network') return 'Speaking needs an internet connection here. ' + KEYBOARD;
    if (code === 'language-not-supported') return 'This phone can’t listen in that language. Choose another in Settings → Voice.';
    return '';
  }
  function stop(cancel = false) {
    const s = now;
    if (!s) return;
    try { if (cancel) s.rec.abort(); else s.rec.stop(); } catch {}
    if (cancel) end(s, true);
  }
  function end(s, quiet = false) {
    if (now !== s) return;
    now = null; show();
    if (quiet) return;
    // "Open voice mode" said into any microphone: voice mode opens, and the box is left as it was.
    if (s.heard && window.HustlVoiceMode && window.HustlVoiceMode.wants(s.heard)) { s.box.value = s.before; s.box.dispatchEvent(new Event('input', { bubbles: true })); window.HustlVoiceMode.open(); return; }
    if (s.err && problem(s.err)) H.toast(problem(s.err), { duration: 7000 });
    else if (!s.heard && s.err !== 'aborted') H.toast('Didn’t catch that. Tap the microphone and try again.');
    else if (s.heard) H.toast('Got it. Check it, then send.', { duration: 2500 });
  }
  function start(btn) {
    const box = document.getElementById(btn.dataset.mic);
    if (!box || box.disabled) return;
    if (now) { const same = now.btn === btn; stop(!same); if (same) return; }
    const rec = new Speech(), s = { rec, btn, box, before: box.value, heard: '', err: null };
    rec.lang = lang || navigator.language || 'en-IN';
    rec.continuous = false; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.onresult = e => {
      if (now !== s) return;
      const t = heardText(e.results);
      if (t) { s.heard = t; put(box, s.before, t); }
    };
    rec.onerror = e => { s.err = e.error || 'failed'; };
    rec.onend = () => end(s);
    now = s; show();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();   // the keyboard would cover what is heard
    try { rec.start(); if (H.buzz) H.buzz([30]); }
    catch { s.err = 'service-not-allowed'; end(s); }
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    const saved = await H.store.get('voiceLang', '');
    lang = LANGS.some(l => l[0] === saved) ? saved : '';
    els.lang.replaceChildren(...LANGS.map(([v, name]) => { const o = document.createElement('option'); o.value = v; o.textContent = name; return o; }));
    els.lang.value = lang;
    els.lang.addEventListener('change', async () => { lang = els.lang.value; await H.store.set('voiceLang', lang); H.toast('Saved ✓'); });
    els.lang.hidden = !Speech;
    els.note.textContent = Speech ? 'Tap a microphone and speak. Your phone’s speech service (Google’s or Apple’s) turns it into text; Hustl doesn’t record or keep the sound.'
      : 'This browser can’t listen. ' + KEYBOARD;
    for (const b of buttons()) {
      b.hidden = !Speech;
      b.dataset.micLabel = b.getAttribute('aria-label') || 'Speak';
      b.addEventListener('mousedown', e => e.preventDefault());   // the box keeps its focus until the tap is done, so nothing moves under the finger
      b.addEventListener('click', () => start(b));
      const box = document.getElementById(b.dataset.mic);
      if (box && box.form) box.form.addEventListener('submit', () => { if (now && now.box === box) stop(true); });   // sent: later words must not refill the box
      if (box) box.addEventListener('keydown', () => { if (now && now.box === box) stop(true); });                     // typing takes over
    }
    show();
    H.on(type => { if (type === 'screen') stop(true); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(true); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') stop(true); });
  }
  window.HustlVoice = { stop, get listening() { return !!now; }, get lang() { return lang; } };
  init();
})();
