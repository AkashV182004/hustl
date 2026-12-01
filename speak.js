/* Read aloud: the phone's own voice reads Hustl AI's answers (a 🔊 under each, or every new one if switched on in Settings).
   Uses speechSynthesis; nothing is recorded. The voice follows the script the answer is written in. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const synth = window.speechSynthesis, supported = !!(synth && window.SpeechSynthesisUtterance);
  let H = null, auto = false, now = null;   // now: { key, parts, i }
  const els = { row: $('#speakRow'), toggle: $('#speakToggle') };
  const langOf = t => (/[஀-௿]/.test(t) ? 'ta-IN' : /[ఀ-౿]/.test(t) ? 'te-IN' : /[ऀ-ॿ]/.test(t) ? 'hi-IN' : /[ഀ-ൿ]/.test(t) ? 'ml-IN' : /[ಀ-೿]/.test(t) ? 'kn-IN' : /[ঀ-৿]/.test(t) ? 'bn-IN' : 'en-IN');
  // Plain words, in pieces short enough for every phone (some stop after about 15 seconds of one piece).
  function pieces(text) {
    const t = String(text).replace(/\*\*/g, '').replace(/^\s*[-*•]\s+/gm, '').replace(/https?:\/\/\S+/g, '').replace(/\p{Extended_Pictographic}|️/gu, '').trim();
    const out = [];
    for (const s of t.split(/(?<=[.!?।\n])\s+|\n+/)) {
      let r = s.trim();
      while (r.length > 180) { let k = r.lastIndexOf(' ', 180); if (k < 60) k = 180; out.push(r.slice(0, k)); r = r.slice(k).trim(); }
      if (r) out.push(r);
    }
    return out;
  }
  function changed() { dispatchEvent(new Event('hustl:speak')); }
  function stop() { const was = now; now = null; if (supported) synth.cancel(); if (was) changed(); }
  function next(s) {
    if (now !== s) return;
    if (s.i >= s.parts.length) { now = null; changed(); return; }
    const text = s.parts[s.i++], u = new SpeechSynthesisUtterance(text);
    u.lang = s.lang;
    const v = synth.getVoices(), base = s.lang.slice(0, 2);
    const pick = v.find(x => x.lang.replace('_', '-') === s.lang) || v.find(x => x.lang.slice(0, 2) === base);
    if (pick) u.voice = pick;
    u.onend = () => next(s);
    u.onerror = e => { if (now !== s) return; now = null; changed(); if (e.error !== 'canceled' && e.error !== 'interrupted') H.toast('This phone couldn’t read that aloud.'); };
    synth.speak(u);
  }
  // Reads it, or stops if it is being read.
  function say(text, key = text) {
    if (!supported) return;
    if (now && now.key === key) return stop();
    stop();
    const parts = pieces(text);
    if (!parts.length) return;
    const lang = langOf(text), v = synth.getVoices();
    if (lang !== 'en-IN' && v.length && !v.some(x => x.lang.slice(0, 2) === lang.slice(0, 2))) H.toast('This phone has no voice for that language. You can add one in its text-to-speech settings.', { duration: 6000 });
    const s = now = { key, parts, i: 0, lang };
    changed(); next(s);
  }
  async function init() {
    H = window.Hustl;
    await H.ready;
    auto = supported && (await H.store.get('speakAuto', false)) === true;
    els.row.hidden = !supported;
    els.toggle.checked = auto;
    els.toggle.addEventListener('change', async () => { auto = els.toggle.checked; await H.store.set('speakAuto', auto); if (!auto) stop(); H.toast(auto ? 'New answers are read aloud' : 'Answers aren’t read aloud any more'); });
    H.on(type => { if (type === 'screen') stop(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
    addEventListener('pagehide', stop);
  }
  window.HustlSpeak = { supported, say, stop, pieces, langOf, get key() { return now && now.key; }, get auto() { return auto; } };
  init();
})();
