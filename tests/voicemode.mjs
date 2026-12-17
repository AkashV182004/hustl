// 2.27: voice mode — "Open voice mode", a spoken hello, listening, Hustl AI doing things, answers read aloud, "bye" to finish.
// The phone's microphone and voice are faked: window.__say(words) is what the person says; window.__spoken lists what Hustl said.
// Run: node tests/voicemode.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const { ok, state } = checker();
const browser = await chromium.launch();
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

// A fake speech service: recognition waits for __say(); speech "finishes" after a moment.
const fakeSpeech = () => {
  delete window.AudioWorkletNode;   // these checks are about the phone's own speech (live voice: tests/live29.mjs)
  window.__spoken = []; window.__listening = 0; let live = null;
  class Rec {
    start() { if (live) throw new Error('busy'); live = this; window.__listening++; window.__lang = this.lang; }
    stop() { this.abort(); }
    abort() { if (live !== this) return; live = null; setTimeout(() => this.onend && this.onend(), 0); }
  }
  window.SpeechRecognition = Rec; window.webkitSpeechRecognition = Rec;
  window.__say = words => { const r = live; if (!r) return false; live = null;
    if (words) r.onresult && r.onresult({ results: [Object.assign([{ transcript: words }], { isFinal: true })] });
    else r.onerror && r.onerror({ error: 'no-speech' });
    setTimeout(() => r.onend && r.onend(), 0); return true; };
  // words heard so far, not yet final (the phone is still listening)
  window.__hear = words => { const r = live; if (!r) return false; r.onresult && r.onresult({ results: [Object.assign([{ transcript: words }], { isFinal: false })] }); return true; };
  window.__isListening = () => !!live;
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  // speech takes __speakMs a piece, one piece after another; cancel() cuts it all off
  window.__speakMs = 30; const queue = []; let timer = 0;
  const next = () => { timer = 0; const u = queue[0]; if (!u) return; timer = setTimeout(() => { queue.shift(); window.__done = (window.__done || []).concat(u.text); u.onend && u.onend(); next(); }, window.__speakMs); };
  const synth = { speak(u) { window.__spoken.push(u.text); queue.push(u); if (!timer) next(); }, cancel() { queue.length = 0; clearTimeout(timer); timer = 0; }, getVoices: () => [], speaking: false };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
};
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-IN', colorScheme: 'light', init: fakeSpeech, ...opts });
const listening = page => until(page, () => window.__isListening());
const spoke = (page, t) => until(page, x => window.__spoken.join(' ').includes(x), t);

fake.ai = body => {
  const said = body.messages[body.messages.length - 1].text;
  if (/milk/i.test(said)) return { json: { text: 'Added “Buy milk” to today.', actions: [{ name: 'add_task', args: { text: 'Buy milk' } }], remaining: 900 } };
  return { json: { text: 'You have 1 task today.', actions: [], remaining: 900 } };
};

console.log('\n▶ voice mode');
{
  const { page } = await device('voice');
  await signIn(page, 'talker');
  await page.evaluate(() => window.Hustl.ready);

  // Said into the task box's microphone
  await page.click('.radio-key[data-screen="tasks"]');
  await page.click('#taskInput');
  const mic = page.locator('[data-mic="taskInput"]');
  if (await mic.isVisible()) {
    await mic.click();
    await listening(page);
    await page.evaluate(() => window.__say('Open voice mode'));
    ok(await until(page, () => document.getElementById('voiceMode').open), '"Open voice mode" said into a microphone opens voice mode');
    ok(await page.inputValue('#taskInput') === '', 'and the words don’t stay in the box');
  } else ok(false, 'the task box has a microphone');
  ok(await spoke(page, 'Hi, I am Hustl. What should I do now?'), 'Hustl says hello: “Hi, I am Hustl. What should I do now?”');
  ok(await listening(page), 'then listens');
  await page.screenshot({ path: path.join(shots, 'phone-android-voicemode.png') });

  await page.evaluate(() => window.__say('Add buy milk to my list'));
  ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Buy milk' && !t.deleted)), 'Hustl AI does what was asked (adds the task)');
  ok(await spoke(page, 'Added “Buy milk” to today.'), 'reads the answer aloud');
  ok(await until(page, () => document.getElementById('vmReply').textContent.includes('Buy milk')), 'and shows it');
  ok(fake.aiCalls.at(-1).body.messages.at(-1).text === 'Add buy milk to my list', 'what was heard went to Hustl AI');
  ok(await listening(page), 'and listens again for the next thing');
  await page.screenshot({ path: path.join(shots, 'phone-android-voicemode-answer.png') });

  await page.evaluate(() => window.__say('Bye'));
  ok(await spoke(page, 'Okay, bye!'), '“bye” ends it with a goodbye');
  ok(await until(page, () => !document.getElementById('voiceMode').open), 'and voice mode closes');
  ok(!(await page.evaluate(() => window.__isListening())), 'nothing is listening after it closes');

  // Typed as a task
  await page.fill('#taskInput', 'open voice mode');
  await page.press('#taskInput', 'Enter');
  ok(await until(page, () => document.getElementById('voiceMode').open), '"open voice mode" typed in the task box opens it too');
  ok(!(await page.evaluate(() => window.Hustl.state.tasks.some(t => /voice mode/i.test(t.text)))), 'without adding it as a task');
  await listening(page);
  await page.click('#vmClose');
  ok(await until(page, () => !document.getElementById('voiceMode').open && !window.__isListening()), '✕ closes it and stops listening');

  // The 🎙️ button in the AI tab; staying quiet twice → waits for a tap
  await page.click('.radio-key[data-screen="ai"]').catch(() => page.evaluate(() => window.Hustl.openScreen('ai')));
  await page.click('#screen-ai [data-voice-mode]');
  ok(await listening(page), 'the 🎙️ Voice mode button in the AI tab opens it');
  const before = await page.evaluate(() => window.__listening);
  await page.evaluate(() => window.__say(''));
  await listening(page);
  await page.evaluate(() => window.__say(''));
  ok(await until(page, () => document.getElementById('voiceMode').dataset.mode === 'idle'), 'when nobody speaks, it stops listening and waits');
  ok(await page.evaluate(b => window.__listening - b, before) === 1, 'after one more try, not forever');
  await page.click('#vmMic');
  ok(await listening(page), 'tapping the microphone listens again');
  await page.click('#vmClose');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1), 'nothing wider than the phone');
}
{
  // 2.28: the answer is spoken while it arrives, a sentence at a time; tapping the microphone cuts in
  const { page } = await device('voice-live');
  await signIn(page, 'live');
  await page.evaluate(() => window.Hustl.ready);
  fake.ai = body => body.stream
    ? { lines: [{ t: 'You have two ' }, { t: 'tasks left today. Buy ' }, { t: 'eggs and call the bank. ' }, { t: 'Want me to plan them?' },
        { done: true, status: 200, text: 'You have two tasks left today. Buy eggs and call the bank. Want me to plan them?', actions: [], remaining: 900 }] }
    : { json: { text: 'Old server answer.', actions: [], remaining: 900 } };
  await page.evaluate(() => window.HustlVoiceMode.open());
  ok(await spoke(page, 'Hi, I am Hustl'), 'opens with the hello');
  await listening(page);
  await page.evaluate(() => window.__say('What is left today?'));
  ok(await until(page, () => window.__spoken.includes('You have two tasks left today.') && window.__spoken.includes('Buy eggs and call the bank.') && window.__spoken.includes('Want me to plan them?')),
    'the answer is spoken a sentence at a time as it arrives');
  const sent = fake.aiCalls.at(-1).body;
  ok(sent.stream === true && sent.voice === true, 'voice mode asks for a streamed, spoken-style answer');
  ok(await page.evaluate(() => window.__spoken.filter(t => /two tasks/.test(t)).length === 1), 'nothing is said twice');
  ok(await listening(page), 'then listens again');
  ok(await page.evaluate(() => window.HustlAI.log.at(-1).text.startsWith('You have two tasks')), 'the answer is kept in the AI chat as usual');

  // a quiet moment after the words: answered without waiting for the phone to stop listening
  await page.evaluate(() => window.__hear('Add eggs to my list'));
  const t0 = Date.now();
  fake.ai = body => ({ lines: [{ done: true, status: 200, text: '', actions: [{ name: 'add_task', args: { text: 'Eggs' } }], remaining: 900 }] });
  ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Eggs' && !t.deleted), null, 4000) && Date.now() - t0 < 3000, 'a short quiet moment after the words is enough (the phone hasn’t stopped listening yet)');
  ok(await spoke(page, 'Task added: Eggs'), 'only actions and no words: it says what it did, from the card');
  await listening(page);

  // cutting in: slow speech, then a tap on the microphone while it talks
  await page.evaluate(() => { window.__speakMs = 800; });
  fake.ai = () => ({ lines: [{ t: 'First sentence here. ' }, { t: 'Second sentence here. ' }, { t: 'Third sentence here.' }, { done: true, status: 200, text: 'First sentence here. Second sentence here. Third sentence here.', actions: [], remaining: 900 }] });
  await page.evaluate(() => window.__say('Tell me three things'));
  ok(await until(page, () => document.getElementById('voiceMode').dataset.mode === 'speaking'), 'speaking…');
  ok(await page.evaluate(() => document.getElementById('vmMic').getAttribute('aria-label')) === 'Cut in and talk', 'the microphone says it cuts in');
  await page.click('#vmMic');
  ok(await listening(page), 'a tap while it talks: it stops and listens at once');
  await page.waitForTimeout(1200);
  ok(await page.evaluate(() => !(window.__done || []).includes('Third sentence here.')), 'and doesn’t carry on talking');
  await page.evaluate(() => { window.__speakMs = 30; });

  // an older server sends the whole answer at once: still spoken
  fake.ai = () => ({ json: { text: 'Old server answer.', actions: [], remaining: 900 } });
  await page.evaluate(() => window.__say('Hello?'));
  ok(await spoke(page, 'Old server answer.'), 'an older server (whole answer at once): still read aloud');
  await page.click('#vmClose');
}
{
  // Signed out: it says why instead of listening
  const { page } = await device('voice-out');
  await page.goto(base + '#tasks');
  await page.evaluate(() => window.Hustl.ready);
  await page.evaluate(() => window.HustlVoiceMode.open());
  ok(await spoke(page, 'Sign in first'), 'signed out: Hustl says to sign in first');
  ok(await page.locator('#vmGo').isVisible() && (await page.textContent('#vmGo')) === 'Sign in', 'with a Sign in button');
  ok(!(await page.evaluate(() => window.__isListening())), 'and doesn’t listen');
  await page.click('#vmGo');
  ok(await until(page, () => !document.getElementById('voiceMode').open && !document.getElementById('screen-settings').hidden), 'Sign in opens Settings');
}
{
  // From the home-screen icon (?go=voice): opens, and waits for a tap before talking (phones need one)
  const { page } = await device('voice-icon');
  await page.goto(base + '?go=voice#tasks');
  ok(await until(page, () => document.getElementById('voiceMode').open), 'the Voice quick action opens voice mode');
  ok(!(await page.evaluate(() => location.search)), 'and tidies the address');
}

ok(!errors.length, 'no errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
