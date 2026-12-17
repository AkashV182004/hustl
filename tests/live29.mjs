// 2.29: live voice — voice mode as a real call (Gemini Live): the microphone streams to Google, its voice plays back,
// actions run on the phone, talking over it cuts it off, and it falls back to the phone's own speech when live can't start.
// The browser's microphone is Chromium's fake one (a beep); Google's live server is a stand-in WebSocket in the page.
// Also: the AI tab shows an answer that arrives as it is written.
// Run: node tests/live29.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const { ok, state } = checker();
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

// Google's live server, in the page: window.__srv(msg) sends a message to the app (as a Blob, like Google does);
// window.__sent lists what the app sent. It answers the setup by itself.
const fakeLive = () => {
  window.__sent = []; window.__sock = null; window.__closed = null;
  window.__pcm = ms => { const n = Math.round(24 * ms), b = new Uint8Array(n * 2); for (let i = 0; i < n; i++) { const v = Math.round(Math.sin(i / 8) * 8000); b[2 * i] = v & 255; b[2 * i + 1] = (v >> 8) & 255; } let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
  window.__srv = o => { const s = window.__sock; if (s && s.onmessage) s.onmessage({ data: new Blob([JSON.stringify(o)]) }); };
  window.WebSocket = class {
    constructor(url) { this.url = url; this.readyState = 0; window.__sock = this; setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 10); }
    send(d) { const m = JSON.parse(d); window.__sent.push(m); if (m.setup) setTimeout(() => window.__srv({ setupComplete: {} }), 20); }
    close(code) { if (this.readyState === 3) return; this.readyState = 3; window.__closed = code || 1000; setTimeout(() => this.onclose && this.onclose({ code: code || 1000, reason: '' }), 0); }
  };
  // the phone's own voice, for when it falls back
  window.__spoken = [];
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 20); }, cancel() {}, getVoices: () => [] } });
  class Rec { start() { window.__recOn = true; } stop() { this.abort(); } abort() { window.__recOn = false; } }
  window.SpeechRecognition = Rec; window.webkitSpeechRecognition = Rec;
};
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-IN', colorScheme: 'light', init: fakeLive, ...opts });
const SETUP = { model: 'models/gemini-live-1', generationConfig: { responseModalities: ['AUDIO'] }, systemInstruction: { parts: [{ text: 'You are Hustl AI' }] } };
const mode = page => page.evaluate(() => document.getElementById('voiceMode').dataset.mode);
const audioSent = page => page.evaluate(() => window.__sent.filter(m => m.realtimeInput && m.realtimeInput.audio).length);

console.log('\n▶ live voice: a real call');
{
  fake.ai = body => body.op === 'live' ? { json: { token: 'auth_tokens/t1', setup: SETUP, model: SETUP.model, minutes: 15, remaining: 900 } } : { json: { text: 'typed answer', actions: [] } };
  const { page } = await device('live');
  await signIn(page, 'caller');
  await page.evaluate(() => window.Hustl.ready);
  await page.click('.radio-key[data-screen="ai"]').catch(() => page.evaluate(() => window.Hustl.openScreen('ai')));
  await page.click('#screen-ai [data-voice-mode]');
  ok(await until(page, () => window.__sock && window.__sent.some(m => m.setup)), 'opening voice mode starts a live call');
  ok(await page.evaluate(() => window.__sock.url) === 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Ft1', 'straight to Google, with the one-use pass from Hustl’s server');
  ok(JSON.stringify(await page.evaluate(() => window.__sent[0].setup)) === JSON.stringify(SETUP), 'sending the setup Hustl’s server made');
  ok(fake.aiCalls.some(c => c.body.op === 'live' && c.body.context && Array.isArray(c.body.context.tasks)), 'the pass was asked for with their lists (for the instructions)');
  ok(await until(page, () => window.__sent.some(m => m.realtimeInput && m.realtimeInput.text && m.realtimeInput.text.includes('Hi, I am Hustl. What should I do now?'))), 'Hustl is asked to say hello');
  ok(await until(page, () => window.__sent.filter(m => m.realtimeInput && m.realtimeInput.audio).length >= 3), 'the microphone streams to it');
  const a = await page.evaluate(() => window.__sent.find(m => m.realtimeInput && m.realtimeInput.audio).realtimeInput.audio);
  ok(a.mimeType === 'audio/pcm;rate=16000' && atob(a.data).length === 3200, 'as 16 kHz sound in tenth-of-a-second pieces');

  // its hello, in its own voice
  await page.evaluate(() => { window.__srv({ serverContent: { outputTranscription: { text: 'Hi, I am Hustl. ' } } }); window.__srv({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: window.__pcm(400) } }] } } });
    window.__srv({ serverContent: { outputTranscription: { text: 'What should I do now?' } } }); window.__srv({ serverContent: { turnComplete: true } }); });
  ok(await until(page, () => document.getElementById('voiceMode').dataset.mode === 'speaking'), 'its voice plays (speaking)');
  ok(await until(page, () => document.getElementById('vmReply').textContent === 'Hi, I am Hustl. What should I do now?'), 'and its words are shown as it says them');
  ok(await until(page, () => document.getElementById('voiceMode').dataset.mode === 'listening', null, 4000), 'then it listens (no tap needed)');
  await page.screenshot({ path: path.join(shots, 'phone-android-live-voice.png') });

  // a request: it hears it, asks for an action, the phone does it and answers
  await page.evaluate(() => { window.__srv({ serverContent: { inputTranscription: { text: 'Add buy ' } } }); window.__srv({ serverContent: { inputTranscription: { text: 'eggs to my list' } } });
    window.__srv({ toolCall: { functionCalls: [{ id: 'f1', name: 'add_task', args: { text: 'Buy eggs' } }] } }); });
  ok(await until(page, () => document.getElementById('vmHeard').textContent === 'Add buy eggs to my list'), 'what they say is shown as they say it');
  ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Buy eggs' && !t.deleted)), 'the action runs on the phone (task added)');
  ok(await until(page, () => window.__sent.some(m => m.toolResponse && m.toolResponse.functionResponses[0].id === 'f1' && m.toolResponse.functionResponses[0].response.result === 'done')), 'and Google is told it was done');
  await page.evaluate(() => { window.__srv({ serverContent: { outputTranscription: { text: 'Added buy eggs.' } } }); window.__srv({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: window.__pcm(300) } }] } } }); window.__srv({ serverContent: { turnComplete: true } }); });
  ok(await until(page, () => { const l = window.HustlAI.logs.find(c => c.id === 'main').log; const u = l.findIndex(m => m.role === 'user' && m.text === 'Add buy eggs to my list'); return u >= 0 && l[u + 1] && l[u + 1].text === 'Added buy eggs.' && l[u + 1].cards[0].ok; }),
    'the turn is kept in the AI chat (with what was done)');
  ok(await page.evaluate(() => !window.HustlAI.logs.find(c => c.id === 'main').log.some(m => m.text.startsWith('Hi, I am Hustl'))), 'the hello isn’t');
  await until(page, () => document.getElementById('voiceMode').dataset.mode === 'listening', null, 4000);

  // talking over it: Google says it was interrupted, and its voice stops at once
  await page.evaluate(() => { window.__srv({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: window.__pcm(3000) } }] } } }); });
  ok(await until(page, () => document.getElementById('voiceMode').dataset.mode === 'speaking'), 'a long answer plays…');
  const t0 = Date.now();
  await page.evaluate(() => window.__srv({ serverContent: { interrupted: true } }));
  ok(await until(page, () => document.getElementById('voiceMode').dataset.mode === 'listening', null, 1000) && Date.now() - t0 < 1000, '…and stops the moment they talk over it');

  // mute
  await page.click('#vmMic');
  ok(await page.evaluate(() => document.getElementById('vmMic').getAttribute('aria-label')) === 'Unmute' && (await page.textContent('#vmState')).startsWith('Muted'), 'the microphone button mutes');
  await page.waitForTimeout(250);
  const n0 = await audioSent(page);
  await page.waitForTimeout(500);
  ok(await audioSent(page) === n0, 'and nothing is sent while muted');
  await page.click('#vmMic');
  ok(await until(page, n => window.__sent.filter(m => m.realtimeInput && m.realtimeInput.audio).length > n, n0), 'tap again: listening again');

  // "bye": it says goodbye, then the call ends
  await page.evaluate(() => { window.__srv({ serverContent: { inputTranscription: { text: 'Bye.' } } }); window.__srv({ serverContent: { outputTranscription: { text: 'Bye!' } } });
    window.__srv({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: window.__pcm(200) } }] } } }); window.__srv({ serverContent: { turnComplete: true } }); });
  ok(await until(page, () => !document.getElementById('voiceMode').open, null, 5000), '“bye”: it says goodbye and the call ends');
  ok(await page.evaluate(() => window.__closed === 1000), 'the connection is closed');
  const n1 = await audioSent(page);
  await page.waitForTimeout(400);
  ok(await audioSent(page) === n1, 'and the microphone is off');

  // ✕ ends a call too
  await page.click('#screen-ai [data-voice-mode]');
  ok(await until(page, () => window.__sock && window.__sock.readyState === 1 && document.getElementById('voiceMode').dataset.mode === 'listening'), 'a new call');
  await page.click('#vmClose');
  ok(await until(page, () => window.__sock.readyState === 3), '✕ hangs up');

  // the AI tab: an answer streamed as it is written
  fake.ai = body => body.stream ? { lines: [{ t: 'You have ' }, { t: 'one task.' }, { done: true, status: 200, text: 'You have one task.', actions: [], remaining: 900 }] } : { json: { text: 'whole', actions: [] } };
  await page.fill('#aiText', 'What is on today?').catch(() => {});
  await page.click('#aiSend').catch(() => {});
  ok(await until(page, () => [...document.querySelectorAll('#screen-ai .ai-msg.bot')].some(li => li.textContent.includes('You have one task.'))), 'the AI tab asks for a streamed answer and shows it');
  ok(fake.aiCalls.at(-1).body.stream === true, '(stream: true)');
}

console.log('\n▶ live voice can’t start → the phone’s own voice');
{
  fake.ai = body => body.op === 'live' ? { status: 502, json: { error: 'live_unavailable', message: 'Live voice isn’t available right now.' } } : { json: { text: 'ok', actions: [] } };
  const { page } = await device('live-down');
  await signIn(page, 'caller2');
  await page.evaluate(() => window.Hustl.ready);
  await page.click('.radio-key[data-screen="ai"]').catch(() => page.evaluate(() => window.Hustl.openScreen('ai')));
  await page.click('#screen-ai [data-voice-mode]');
  ok(await until(page, () => window.__spoken.join(' ').includes('Hi, I am Hustl. What should I do now?')), 'it says hello in the phone’s voice instead');
  ok(await until(page, () => window.__recOn === true), 'and listens the older way');
  ok(await until(page, () => /Live voice couldn’t start \(live_unavailable\)/.test(document.querySelector('#voiceMode .vm-note').textContent)), 'with a note on the voice screen saying why');
  ok(!(await page.evaluate(() => window.__sock)), 'no call was tried without a pass');
  await page.click('#vmClose');
  ok(await page.evaluate(() => document.querySelector('#voiceMode .vm-note').textContent.startsWith('Just talk')), 'the usual note is back after closing');
}

const real = errors.filter(e => !/status of 502/.test(e));   // the pass refused (502) above is on purpose
ok(!real.length, 'no errors' + (real.length ? ': ' + real.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
