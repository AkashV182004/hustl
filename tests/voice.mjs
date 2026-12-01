// Voice (with a scripted speech service): speaking into boxes, live words, adding to what is there, stopping, languages,
// problems, sending while listening, no speech service.  Also separate Hustl AI chats.   Run: node tests/voice.mjs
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
const speech = () => {
  window.__recs = [];
  window.SpeechRecognition = undefined;
  window.webkitSpeechRecognition = class { constructor() { window.__recs.push(this); } start() { this.on = true; } stop() { this.on = false; this.onend && this.onend(); } abort() { this.on = false; this.aborted = true; this.onend && this.onend(); } };
  window.__say = (...list) => { const r = window.__recs.at(-1); r.onresult({ results: list.map(t => Object.assign([{ transcript: t }], { isFinal: true })) }); };
  window.__end = err => { const r = window.__recs.at(-1); if (err) r.onerror({ error: err }); r.onend(); };
};
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', init: speech, ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const say = (page, ...w) => page.evaluate(x => window.__say(...x), w);
const end = (page, err) => page.evaluate(e => window.__end(e), err);

const { page } = await device('phone');
console.log('\n▶ speaking');
const mic = id => page.locator(`[data-mic="${id}"]`);
ok(await mic('taskInput').isVisible() && await mic('prioInput').isVisible() && await mic('notesText').isVisible() && await mic('alarmText').isVisible() && await wide(page), 'a microphone at tasks, priorities, notes and reminders; it fits');
await mic('taskInput').click();
ok(await mic('taskInput').getAttribute('aria-pressed') === 'true' && await page.evaluate(() => window.__recs.length === 1 && window.__recs[0].on), 'tap to listen');
await say(page, 'buy'); await say(page, 'buy milk');
ok(await page.inputValue('#taskInput') === 'Buy milk', 'the words appear as they are heard');
await mic('taskInput').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, 'phone-android-voice.png') });
await end(page);
ok(await mic('taskInput').getAttribute('aria-pressed') === 'false' && await toast(page, 'Got it') && await page.evaluate(() => window.Hustl.state.tasks.length === 0), 'nothing is added by itself: you check it first');
await mic('taskInput').click(); await say(page, 'and eggs', 'and eggs and bread'); await end(page);
ok(await page.inputValue('#taskInput') === 'Buy milk and eggs and bread', 'adds to what is there; a repeating phone doesn’t double it');
await page.press('#taskInput', 'Enter'); ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Buy milk and eggs and bread')), 'then it is added like a typed one');
await mic('notesText').click(); await say(page, 'first idea'); await end(page); await mic('notesText').click(); await say(page, 'second idea'); await end(page);
ok(await page.inputValue('#notesText') === 'First idea\nSecond idea', 'notes: each on its own line');
await mic('taskInput').click(); await mic('alarmText').click();
ok(await mic('taskInput').getAttribute('aria-pressed') === 'false' && await mic('alarmText').getAttribute('aria-pressed') === 'true' && await page.evaluate(() => window.__recs.at(-2).aborted), 'one at a time');
await say(page, 'call home'); await mic('alarmText').click(); ok(await mic('alarmText').getAttribute('aria-pressed') === 'false' && await page.inputValue('#alarmText') === 'Call home', 'tap again to stop');
await mic('alarmText').click(); await page.click('.radio-key[data-screen="settings"]');
ok(await page.evaluate(() => window.__recs.at(-1).aborted && !window.HustlVoice.listening), 'leaving the screen stops listening');

console.log('\n▶ languages and problems');
await page.selectOption('#voiceLang', 'ta-IN'); await page.locator('#voicePanel').scrollIntoViewIfNeeded();
await page.click('.radio-key[data-screen="tasks"]'); await mic('taskInput').click();
ok(await page.evaluate(() => window.__recs.at(-1).lang) === 'ta-IN', 'listens in the language chosen in Settings'); await end(page);
ok(await toast(page, 'Didn’t catch that'), 'silence says so');
for (const [code, words] of [['not-allowed', 'isn’t allowed to use the microphone'], ['network', 'internet connection'], ['service-not-allowed', 'isn’t available here'], ['language-not-supported', 'can’t listen in that language']]) {
  await mic('taskInput').click(); await end(page, code); ok(await toast(page, words), `"${code}" is explained`);
}
await page.reload(); await page.evaluate(() => window.Hustl.ready); await page.waitForTimeout(150);
ok(await page.inputValue('#voiceLang') === 'ta-IN', 'the language is kept');
await page.locator('#taskInput').fill('Typed'); await mic('taskInput').click(); await page.evaluate(() => { window.__old = window.__recs.at(-1); }); await page.press('#taskInput', 'Enter');
await page.evaluate(() => window.__old.onresult({ results: [Object.assign([{ transcript: 'late words' }], { isFinal: true })] }));
ok(await page.inputValue('#taskInput') === '', 'sending stops it: late words don’t come back into the box');

const { page: p2 } = await device('plain', { init: () => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; } });
ok(await p2.locator('[data-mic]:visible').count() === 0 && (await p2.locator('#voiceNote').textContent()).includes('can’t listen') && await p2.locator('#taskInput').isVisible(), 'a browser without it: no microphones, and Settings says why');
const box = await p2.locator('#addForm .j-addbtn').boundingBox(), inp = await p2.locator('#taskInput').boundingBox();
ok(box.x >= inp.x + inp.width - 1, 'and the add button stays in its place');

console.log('\n▶ separate Hustl AI chats');
await signIn(page, 'akash'); await page.waitForSelector('#acctSignedIn:not([hidden])');
await page.click('.radio-key[data-screen="ai"]');
const tabs = () => page.locator('#aiChats [data-chat]').allTextContents();
ok((await tabs()).join() === '💬 General,📚 Study,💼 Work,🌿 Personal' && await wide(page), 'General, Study, Work and Personal');
fake.ai = b => ({ json: { text: 'Answer to ' + b.messages.at(-1).text, actions: [], remaining: 900 } });
const ask = async t => { await page.fill('#aiText', t); await page.click('#aiSend'); await until(page, x => document.querySelector('#aiLog').textContent.includes('Answer to ' + x), t); };
await ask('general question');
ok(!('chat' in fake.aiCalls.at(-1).body.context), 'General is as before');
await page.click('#aiChats [data-chat="study"]');
ok(!(await page.locator('#aiLog').textContent()).includes('general question') && (await page.locator('#aiLog').textContent()).includes('your Study chat'), 'Study is its own conversation');
await page.screenshot({ path: path.join(shots, 'phone-android-ai-chats.png') });
await page.locator('#aiSuggest .chip', { hasText: 'Quiz me' }).click(); ok(await page.inputValue('#aiText') === 'Quiz me on ' && fake.aiCalls.length === 1, 'its own suggestions; one to finish goes in the box'); await page.fill('#aiText', '');
await mic('aiText').click(); await say(page, 'what is gravity'); await end(page); await page.click('#aiSend');
ok(await until(page, () => document.querySelector('#aiLog').textContent.includes('Answer to What is gravity')), 'you can speak to it');
let body = fake.aiCalls.at(-1).body; ok(body.context.chat === 'Study' && body.messages.length === 1, 'it gets the chat’s name and only its own messages');
fake.ai = async b => { await new Promise(r => setTimeout(r, 600)); return { json: { text: 'Slow ' + b.messages.at(-1).text, actions: [{ name: 'add_task', args: { text: 'From study' } }] } }; };
await page.fill('#aiText', 'slow one'); await page.click('#aiSend'); await page.click('#aiChats [data-chat="work"]');
ok(await page.locator('.ai-msg.typing').count() === 0, 'another chat doesn’t show the waiting dots');
await page.waitForTimeout(900);
ok(!(await page.locator('#aiLog').textContent()).includes('Slow'), 'a late answer doesn’t land in the wrong chat');
await page.click('#aiChats [data-chat="study"]'); ok((await page.locator('#aiLog').textContent()).includes('Slow slow one') && await page.locator('.ai-card').count() === 1, 'but in its own, with what it did');
await page.locator('#aiChats .new').click(); await page.locator('#aiChatForm [type=submit]').click(); ok((await page.locator('#aiChatMsg').textContent()) === 'Give it a name.', 'a new chat needs a name');
await page.fill('#aiChatName', 'study'); await page.locator('#aiChatForm [type=submit]').click(); ok((await page.locator('#aiChatMsg').textContent()).includes('already'), 'of its own');
await page.fill('#aiChatName', '<b>Trip</b>'); await page.locator('#aiChatIcons button', { hasText: '✈️' }).click(); await page.screenshot({ path: path.join(shots, 'phone-android-ai-newchat.png') }); await page.locator('#aiChatForm [type=submit]').click();
ok(await until(page, () => document.querySelectorAll('#aiChats [data-chat]').length === 5) && (await tabs()).at(-1) === '✈️ <b>Trip</b>' && await page.locator('#aiChats b').count() === 0, 'made, with its picture (only text)');
fake.ai = b => ({ json: { text: 'Answer to ' + b.messages.at(-1).text, actions: [] } }); await ask('pack');
await page.reload(); await page.evaluate(() => window.Hustl.ready); await page.click('.radio-key[data-screen="ai"]');
ok(await until(page, () => document.querySelector('#aiLog').textContent.includes('Answer to pack')) && (await tabs()).length === 5, 'kept after reopening, on the chat you left');
await page.click('#searchBtn', { force: true }).catch(() => {});
if (!(await page.locator('#searchDlg').isVisible())) { await page.click('.radio-key[data-screen="tasks"]'); await page.click('#searchBtn'); }
await page.fill('#searchInput', 'gravity'); await page.waitForTimeout(300); ok((await page.locator('#searchOut').textContent()).includes('· Study'), 'search looks in every chat');
await page.locator('#searchOut .sr-item', { hasText: 'Answer to' }).first().click();
ok(await until(page, () => !document.querySelector('#screen-ai').hidden && document.querySelector('[data-chat="study"]').getAttribute('aria-pressed') === 'true'), 'and opens the right one');
await page.click('#aiChats [data-chat="main"]'); await page.locator('#aiChats .edit').click(); ok(await page.locator('#aiChatDelete').isHidden(), 'General can’t be deleted'); await page.click('#aiChatCancel');
await page.locator('#aiChats [data-chat]').last().click(); await page.locator('#aiChats .edit').click(); await page.fill('#aiChatName', 'Holiday'); await page.locator('#aiChatForm [type=submit]').click(); ok(await until(page, () => document.querySelector('#aiChats').textContent.includes('✈️ Holiday')), 'renamed');
await page.locator('#aiChats .edit').click(); await page.click('#aiChatDelete'); await page.locator('#confirmOk').click();
ok(await until(page, () => document.querySelectorAll('#aiChats [data-chat]').length === 4) && (await page.locator('#aiLog').textContent()).includes('general question'), 'deleted (asked first), back to General');
await page.click('#aiClear'); await page.click('#aiChats [data-chat="study"]'); ok((await page.locator('#aiLog').textContent()).includes('gravity'), 'clearing one chat leaves the others');
await page.click('.radio-key[data-screen="settings"]'); await page.click('#acctSignOut'); await page.waitForSelector('#acctSignin:not([hidden])'); await signIn(page, 'maya'); await page.waitForSelector('#acctSignedIn:not([hidden])'); await page.click('.radio-key[data-screen="ai"]');
ok(await until(page, () => window.HustlAI.logs.every(c => c.log.length === 0)), 'another account sees none of them');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
