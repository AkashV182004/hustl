/* Live voice (2.29): a real conversation with Hustl AI, like a phone call. The phone streams the microphone straight to
   Google's live voice model (Gemini Live) and plays its voice as it answers, so the reply starts as soon as you stop talking
   and you can talk over it to cut in. Hustl's server only hands out a one-use pass for each conversation (its Gemini key
   stays on the server); the pass is locked to Hustl's instructions and actions. Actions (add a task, set a reminder…) run
   here on the phone, as in the AI tab. Nothing is recorded or kept: the sound only goes to Google while the call is open.
   voicemode.js drives the screen; if live voice can't start, it falls back to the phone's own speech (the older way). */
(() => {
  'use strict';
  const WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=';
  const IN_RATE = 16000, OUT_RATE = 24000;
  const AC = window.AudioContext || window.webkitAudioContext;
  const supported = () => !!(window.WebSocket && AC && window.AudioWorkletNode && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext !== false);

  // The microphone, made 16 kHz 16-bit sound in 100 ms pieces (averaging down from the phone's own rate), plus its loudness.
  const WORKLET = `class HustlMic extends AudioWorkletProcessor {
    constructor() { super(); this.step = sampleRate / ${IN_RATE}; this.acc = 0; this.sum = 0; this.cnt = 0; this.buf = new Int16Array(${IN_RATE / 10}); this.n = 0; this.pow = 0; }
    process(inputs) {
      const ch = inputs[0] && inputs[0][0];
      if (!ch) return true;
      for (let i = 0; i < ch.length; i++) {
        this.sum += ch[i]; this.cnt++; this.acc++;
        if (this.acc >= this.step) {
          this.acc -= this.step;
          const v = Math.max(-1, Math.min(1, this.sum / this.cnt)); this.sum = 0; this.cnt = 0;
          this.pow += v * v;
          this.buf[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
          if (this.n === this.buf.length) { this.port.postMessage({ pcm: this.buf.buffer, level: Math.sqrt(this.pow / this.n) }, [this.buf.buffer]); this.buf = new Int16Array(${IN_RATE / 10}); this.n = 0; this.pow = 0; }
        }
      }
      return true;
    }
  }
  registerProcessor('hustl-mic', HustlMic);`;

  const toB64 = buf => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = s => { const bin = atob(s), b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; };

  /* start(opts) → a call: { stop(), mute(on), get muted }
     opts: greeting (said first), onState('connecting' | 'listening' | 'speaking'), onHeard(text so far), onSaid(text so far),
     onTurn(heard, said, cards) when a turn is over, onAction({ name, args }) → card, onLevel(0…1), onEnd(why, detail):
     why = 'failed' (it never started: fall back), 'closed' (it ended), 'timeup', 'stopped'. */
  async function start(opts = {}) {
    const fire = (name, ...a) => { try { if (opts[name]) return opts[name](...a); } catch (e) { console.error('live', name, e); } };
    let ws = null, ctx = null, stream = null, mic = null, ready = false, over = false, muted = false;
    let heard = '', said = '', cards = [], nextAt = 0, playing = new Set(), turnDone = false, limit = 0, q = Promise.resolve();
    const call = {
      stop: () => end('stopped'),
      mute(on) { muted = !!on; if (stream) stream.getAudioTracks().forEach(t => { t.enabled = !muted; }); },
      get muted() { return muted; },
      get ready() { return ready; },
      get over() { return over; },
    };
    function end(why, detail = '') {
      if (over) return;
      over = true;
      clearTimeout(limit);
      try { if (ws && ws.readyState <= 1) ws.close(1000); } catch {}
      if (stream) stream.getTracks().forEach(t => t.stop());
      for (const s of playing) { try { s.stop(); } catch {} }
      playing.clear();
      if (ctx) ctx.close().catch(() => {});
      fire('onEnd', ready ? why : 'failed', detail);
    }
    const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

    // Its voice: 24 kHz pieces played back to back; dropped at once when it is interrupted.
    function play(b64) {
      const bytes = fromB64(b64), n = bytes.length >> 1;
      if (!n || !ctx) return;
      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, n), f = new Float32Array(n);
      let pow = 0;
      for (let i = 0; i < n; i++) { f[i] = pcm[i] / 32768; pow += f[i] * f[i]; }
      const buf = ctx.createBuffer(1, n, OUT_RATE);
      buf.copyToChannel(f, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      const at = Math.max(ctx.currentTime + 0.03, nextAt);
      src.start(at);
      nextAt = at + buf.duration;
      playing.add(src);
      fire('onLevel', Math.min(1, Math.sqrt(pow / n) * 4));
      src.onended = () => { playing.delete(src); if (!playing.size) idle(); };
      fire('onState', 'speaking');
    }
    function hush() { for (const s of playing) { s.onended = null; try { s.stop(); } catch {} } playing.clear(); nextAt = 0; }
    function idle() { if (turnDone && !over) { turnDone = false; fire('onState', 'listening'); } }
    function turnOver() {
      const h = heard.trim(), s = said.trim(), c = cards;
      heard = ''; said = ''; cards = [];
      if (h || s || c.length) fire('onTurn', h, s, c);
      turnDone = true;
      if (!playing.size) idle();
    }

    async function onMessage(raw) {
      let m;
      try { m = JSON.parse(typeof raw === 'string' ? raw : await (raw.text ? raw.text() : new Response(raw).text())); } catch { return; }
      if (over) return;
      if (m.setupComplete) {
        ready = true;
        fire('onState', 'listening');
        if (opts.greeting) send({ realtimeInput: { text: `(The app: they just opened voice mode. Greet them with exactly: "${opts.greeting}")` } });
        return;
      }
      const sc = m.serverContent;
      if (sc) {
        if (sc.interrupted) { hush(); fire('onState', 'listening'); }
        if (sc.inputTranscription && sc.inputTranscription.text) { heard += sc.inputTranscription.text; fire('onHeard', heard.trim()); }
        if (sc.outputTranscription && sc.outputTranscription.text) { said += sc.outputTranscription.text; fire('onSaid', said.trim()); }
        for (const p of (sc.modelTurn && sc.modelTurn.parts) || []) if (p.inlineData && p.inlineData.data && /audio/.test(p.inlineData.mimeType || 'audio')) play(p.inlineData.data);
        if (sc.turnComplete) turnOver();
      }
      if (m.toolCall && Array.isArray(m.toolCall.functionCalls)) {
        const replies = [];
        for (const fc of m.toolCall.functionCalls.slice(0, 10)) {
          let c;
          try { c = (await fire('onAction', { name: fc.name, args: fc.args || {} })) || { ok: false, label: 'Not available' }; }
          catch { c = { ok: false, label: 'That didn’t work' }; }
          cards.push(c);
          replies.push({ id: fc.id, name: fc.name, response: c.ok ? { result: 'done', shown: c.label } : { error: c.label } });
        }
        send({ toolResponse: { functionResponses: replies } });
      }
      if (m.goAway) end('timeup');
    }

    try {
      fire('onState', 'connecting');
      // Ask for the microphone and the pass at the same time
      const [media, pass] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }),
        window.HustlAI.liveToken(),
      ]);
      stream = media;
      if (over) { stream.getTracks().forEach(t => t.stop()); return call; }
      if (!pass || !pass.token) { end('failed', pass && (pass.problem || pass.error) || 'no pass'); return Object.assign(call, { why: pass }); }
      ctx = new AC({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const src = ctx.createMediaStreamSource(stream);
      mic = new AudioWorkletNode(ctx, 'hustl-mic');
      const sink = ctx.createGain(); sink.gain.value = 0;   // keeps the microphone running without playing it back
      src.connect(mic); mic.connect(sink); sink.connect(ctx.destination);
      mic.port.onmessage = e => {
        if (!ready || over) return;
        if (!playing.size) fire('onLevel', Math.min(1, e.data.level * 6));
        if (!muted) send({ realtimeInput: { audio: { data: toB64(e.data.pcm), mimeType: `audio/pcm;rate=${IN_RATE}` } } });
      };
      ws = new WebSocket(WS + encodeURIComponent(pass.token));
      ws.onopen = () => send({ setup: pass.setup });
      ws.onmessage = e => { q = q.then(() => onMessage(e.data)); };   // in order, even when a message has to be read first
      ws.onerror = () => {};
      ws.onclose = e => end(ready ? 'closed' : 'failed', `${e.code}${e.reason ? ' ' + e.reason : ''}`);
      limit = setTimeout(() => end('timeup'), (Number(pass.minutes) || 15) * 60000);
      setTimeout(() => { if (!ready && !over) end('failed', 'timeout'); }, 10000);   // never got going
    } catch (e) {
      end('failed', e && (e.name === 'NotAllowedError' ? 'mic' : e.message) || 'error');
    }
    return call;
  }

  window.HustlLive = { supported, start };
})();
