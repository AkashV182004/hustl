/* Voice notes: record up to two minutes in a chat (a button that takes the place of Send while the box is empty), and play them.
   chat.js and groups.js send them like photos. Nothing is recorded before the button is tapped and the phone allows it. */
(() => {
  'use strict';
  const MAX = 120;   // seconds
  const TYPES = [['audio/mp4;codecs=mp4a.40.2', 'm4a'], ['audio/webm;codecs=opus', 'webm'], ['audio/webm', 'webm'], ['audio/mp4', 'm4a'], ['audio/ogg;codecs=opus', 'ogg']];
  const type = window.MediaRecorder ? TYPES.find(([t]) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) : null;
  const supported = !!(type && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const H = () => window.Hustl;
  let now = null;   // { rec, stream, chunks, bar, from, timer, send, done }

  function cleanup(s) {
    clearInterval(s.timer);
    s.stream.getTracks().forEach(t => t.stop());
    s.bar.remove();
    s.form.classList.remove('recording');
    if (now === s) now = null;
  }
  function finish(send) {
    const s = now;
    if (!s || s.ended) return;
    s.ended = true; s.send = send;
    s.secs = Math.max(1, Math.round((Date.now() - s.from) / 1000));
    try { s.rec.stop(); } catch { cleanup(s); }
  }
  async function start(form, done) {
    if (now || form.classList.contains('asking')) return;
    if (window.HustlVoice) window.HustlVoice.stop(true);
    form.classList.add('asking');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { H().toast('Hustl isn’t allowed to use the microphone. Allow it in your phone’s settings.', { duration: 6000 }); return; }
    finally { form.classList.remove('asking'); }
    if (!form.isConnected || form.hidden || form.offsetParent === null || document.hidden) { stream.getTracks().forEach(t => t.stop()); return; }   // left while we were asking
    stopPlaying();
    const rec = new MediaRecorder(stream, { mimeType: type[0], audioBitsPerSecond: 32000 });
    const bar = el('div', 'vn-bar'), dot = el('i', 'vn-dot'), time = el('span', 'vn-time', '0:00'), no = el('button', 'btn ghost small', 'Cancel'), yes = el('button', 'btn small', 'Send');
    no.type = yes.type = 'button';
    time.setAttribute('role', 'timer'); bar.setAttribute('aria-label', 'Recording');
    bar.append(dot, time, no, yes);
    const s = now = { rec, stream, bar, form, chunks: [], from: Date.now(), send: false };
    rec.ondataavailable = e => { if (e.data && e.data.size) s.chunks.push(e.data); };
    rec.onerror = () => { H().toast('The recording didn’t work. Please try again.'); finish(false); };
    rec.onstop = () => {
      const blob = new Blob(s.chunks, { type: type[0].split(';')[0] }), secs = s.secs || 1;
      const ok = s.send && blob.size > 0;
      cleanup(s);
      if (ok) done(blob, secs, type[1]);
      else if (s.send) H().toast('Nothing was recorded.');
    };
    no.addEventListener('click', () => finish(false));
    yes.addEventListener('click', () => finish(true));
    s.timer = setInterval(() => {
      const t = (Date.now() - s.from) / 1000;
      time.textContent = `${clock(t)} / ${clock(MAX)}`;
      if (t >= MAX) { finish(true); H().toast('That’s the longest a voice note can be (2 minutes). Sent.'); }
    }, 250);
    form.classList.add('recording');
    form.append(bar);
    rec.start(1000);
    if (H().buzz) H().buzz([30]);
    yes.focus({ preventScroll: true });
  }

  // Puts the record button on a message box. can(): may something be sent here now?
  function attach(form, text, btn, can, done) {
    const show = () => { const on = supported && !text.value.trim(); form.classList.toggle('can-record', on); btn.hidden = !on; };
    btn.addEventListener('click', () => { if (can()) start(form, done); });
    text.addEventListener('input', show);
    show();
    return show;
  }

  /* ---------------- Playing ---------------- */
  let audio = null, playing = null;   // one at a time
  function stopPlaying() { if (audio) { audio.pause(); } if (playing) { const p = playing; playing = null; p.draw(); } }
  const places = new Map();   // note id → seconds heard, so redrawing the chat doesn't lose the place
  function player(id, secs, getUrl) {
    const box = el('div', 'vn-play'), b = el('button', 'vn-btn'), track = el('input', 'vn-track'), t = el('span', 'vn-time');
    b.type = 'button'; track.type = 'range'; track.min = '0'; track.max = String(secs); track.step = '0.1'; track.setAttribute('aria-label', 'Place in the voice note');
    box.append(b, track, t);
    const me = { id, draw() {
      const on = playing === me || (playing && playing.id === id), at = on && audio ? audio.currentTime : places.get(id) || 0;
      b.textContent = on && audio && !audio.paused ? '❚❚' : '▶'; b.setAttribute('aria-label', on && audio && !audio.paused ? 'Pause' : `Play voice note, ${secs} seconds`);
      track.value = String(Math.min(at, secs)); t.textContent = on || at ? `${clock(at)} / ${clock(secs)}` : clock(secs);
    } };
    if (playing && playing.id === id) playing = me;   // the chat was redrawn while it plays
    b.addEventListener('click', async () => {
      if (playing === me && audio && !audio.paused) { audio.pause(); places.set(id, audio.currentTime); me.draw(); return; }
      if (playing === me && audio) { audio.play().catch(() => {}); me.draw(); return; }
      stopPlaying();
      b.disabled = true;
      const url = await getUrl().catch(() => null);
      b.disabled = false;
      if (!url) return H().toast(navigator.onLine ? 'That voice note can’t be played any more.' : 'Reconnect to listen to it.');
      audio = new Audio(url); playing = me;
      audio.addEventListener('timeupdate', () => { if (playing && playing.id === id) { places.set(id, audio.currentTime); playing.draw(); } });
      audio.addEventListener('ended', () => { places.delete(id); const p = playing; playing = null; if (p) p.draw(); });
      audio.addEventListener('error', () => { const p = playing; playing = null; if (p) p.draw(); H().toast('This phone can’t play that voice note.'); });
      try { if (places.get(id)) audio.currentTime = places.get(id); await audio.play(); } catch {}
      me.draw();
    });
    track.addEventListener('input', () => { places.set(id, Number(track.value)); if (playing === me && audio) audio.currentTime = Number(track.value); me.draw(); });
    me.draw();
    return box;
  }
  // …/{id}_{seconds}.webm
  const secsOf = path => { const m = /_(\d{1,3})\.\w+$/.exec(String(path || '')); return m ? Math.min(MAX, Math.max(1, +m[1])) : 1; };

  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(false); });
  addEventListener('popstate', () => { if (now && now.form.offsetParent === null) finish(false); });
  window.HustlVnote = { supported, attach, player, secsOf, stop: () => { finish(false); stopPlaying(); }, get recording() { return !!now; } };
})();
