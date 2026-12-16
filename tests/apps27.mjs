// 2.27: connected apps (MCP) in the app — Settings → Connected apps, the "Do it" cards for app actions in Hustl AI,
// and saying "yes" in voice mode. The server side is tested in tests/mcpfn.mjs, the database rules in tests/sql.mjs.
// Run: node tests/apps27.mjs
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
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const fakeSpeech = () => {
  window.__spoken = []; let live = null;
  class Rec { start() { if (live) throw new Error('busy'); live = this; } stop() { this.abort(); } abort() { if (live !== this) return; live = null; setTimeout(() => this.onend && this.onend(), 0); } }
  window.SpeechRecognition = window.webkitSpeechRecognition = Rec;
  window.__say = words => { const r = live; if (!r) return false; live = null; r.onresult && r.onresult({ results: [Object.assign([{ transcript: words }], { isFinal: true })] }); setTimeout(() => r.onend && r.onend(), 0); return true; };
  window.__isListening = () => !!live;
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, 'speechSynthesis', { value: { speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 20); }, cancel() {}, getVoices: () => [] }, configurable: true });
};
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-IN', colorScheme: 'light', init: fakeSpeech, ...opts });
const KEY = 'sk-very-secret-123';

let checks = 0, confirms = [];
fake.ai = body => {
  if (body.op === 'apps_check') { checks++; return { json: { ok: true, server: 'notes', tools: [{ name: 'search_notes', title: 'Search notes', reads: true }, { name: 'send_message', reads: false }] } }; }
  if (body.confirm) { confirms.push(body); return { json: { text: `Sent to ${body.confirm.args.to}.`, done: true, remaining: 900 } }; }
  const said = body.messages.at(-1).text;
  if (/message/i.test(said)) return { json: { text: 'I’ll message Asha once you confirm.', actions: [], remaining: 900,
    pending: [{ app: fake.db.mcp[0] ? fake.db.mcp[0].id : 'x', app_name: 'Notes', tool: 'send_message', title: 'Send message', args: { to: 'Asha', text: 'Running late' } }] } };
  return { json: { text: 'Okay.', actions: [], remaining: 900 } };
};

console.log('\n▶ Settings → Connected apps');
const { page } = await device('apps');
await signIn(page, 'appsy');
await page.evaluate(() => window.Hustl.ready);
ok(await until(page, () => !document.getElementById('appsPanel').hidden), 'signed in: the Connected apps panel is in Settings');
await page.click('#appsAdd');
await page.fill('#appsName', 'Notes');
await page.fill('#appsUrl', 'http://notes.example.com/mcp');
await page.click('#appsSave');
ok((await page.textContent('#appsMsg')).includes('https://'), 'an address that isn’t https is refused');
await page.fill('#appsUrl', 'https://mcp.notes.example.com/mcp');
await page.fill('#appsKey', KEY);
await page.click('#appsSave');
ok(await until(page, () => document.querySelectorAll('#appsList .app-item').length === 1), 'the app is connected');
ok(fake.db.mcp[0] && fake.db.mcp[0].key === KEY, 'its key went to the server');
ok(await until(page, () => document.querySelector('.app-status').textContent.includes('Works')) && checks === 1, 'Hustl checks it straight away');
const st = await page.textContent('.app-status');
ok(st.includes('2 tools') && st.includes('1 only read') && st.includes('1 ask you first') && st.includes('Search notes'), `and says what it can do there (${st.trim()})`);
ok((await page.textContent('.app-host')).includes('🔑') && !(await page.content()).includes(KEY) && !(await page.evaluate(k => JSON.stringify(localStorage).includes(k), KEY)), 'it shows there is a key, but the key isn’t kept on the phone or shown');
await page.locator('#screen-settings #appsPanel').screenshot({ path: path.join(shots, 'phone-android-connected-apps.png') });

await page.click('.app-on .toggle-switch');
ok(await until(page, () => window.HustlApps.apps[0] && window.HustlApps.apps[0].enabled === false) && fake.db.mcp[0].key === KEY, 'switching it off keeps the key');
await page.click('.app-on .toggle-switch');
await until(page, () => window.HustlApps.apps[0].enabled === true);

await page.click('.app-btns button:has-text("Edit")');
ok((await page.getAttribute('#appsKey', 'placeholder')).includes('keep the saved key') && (await page.inputValue('#appsKey')) === '', 'editing: the key box is empty, and leaving it empty keeps the key');
await page.fill('#appsName', 'My notes');
await page.click('#appsSave');
ok(await until(page, () => document.querySelector('.app-name').textContent === 'My notes') && fake.db.mcp[0].key === KEY, 'renamed, key kept');
await page.click('.app-btns button:has-text("Edit")');
await page.fill('#appsUrl', 'https://other.example.net/mcp');
await page.click('#appsSave');
ok(await until(page, () => document.getElementById('confirmDlg').open) && (await page.textContent('#confirmText')).includes('saved key will be removed'), 'a new address asks first: the old key won’t be sent there');
await page.click('#confirmOk');
ok(await until(page, () => !document.querySelector('.app-host').textContent.includes('🔑')) && fake.db.mcp[0].key === null, 'and saves it without the key');

console.log('\n▶ "Do it" in Hustl AI');
await page.click('.radio-key[data-screen="ai"]');
await page.fill('#aiText', 'Message Asha that I am running late');
await page.click('#aiForm [type=submit]');
ok(await until(page, () => !!document.querySelector('.ai-card.app-ask')), 'an action in another app comes as a card to confirm');
ok((await page.textContent('.ai-card.app-ask')).includes('Send message — Notes') && (await page.textContent('.app-args')).includes('to: Asha'), 'showing what, where and with what');
ok(!confirms.length, 'nothing runs until you tap');
await page.locator('.ai-card.app-ask').screenshot({ path: path.join(shots, 'phone-android-app-confirm.png') });
await page.click('.ai-card.app-ask button:has-text("Do it")');
ok(await until(page, () => [...document.querySelectorAll('.ai-msg.bot')].some(e => e.textContent.includes('Sent to Asha.'))), '“Do it” runs it and shows what happened');
ok(confirms.length === 1 && confirms[0].confirm.tool === 'send_message' && confirms[0].confirm.args.text === 'Running late' && confirms[0].messages.length >= 2, 'with exactly what was shown');
ok((await page.textContent('.ai-card.app-ask')).includes('✓ Done') && !(await page.locator('.ai-card.app-ask button').count()), 'the card then says Done (no second tap)');
await page.fill('#aiText', 'Message Asha again');
await page.click('#aiForm [type=submit]');
await until(page, () => document.querySelectorAll('.ai-card.app-ask').length === 2);
await page.locator('.ai-card.app-ask').nth(1).locator('button:has-text("Cancel")').click();
ok(await until(page, () => document.querySelectorAll('.ai-card.app-ask')[1].textContent.includes('Cancelled')) && confirms.length === 1, 'Cancel doesn’t run it');
await page.fill('#aiText', 'ok');
await page.click('#aiForm [type=submit]');
await until(page, () => [...document.querySelectorAll('.ai-msg.bot')].some(e => e.textContent === 'Okay.' || e.textContent.includes('Okay.')));
const hist = fake.aiCalls.at(-1).body.messages.map(m => m.text).join('\n');
ok(hist.includes('Send message in Notes: done') && hist.includes('Send message in Notes: they cancelled it'), 'Hustl AI knows what was done and what was cancelled');

console.log('\n▶ saying yes in voice mode');
await page.click('#screen-ai [data-voice-mode]');
await until(page, () => window.__isListening());
await page.evaluate(() => window.__say('Message Asha that I am late'));
ok(await until(page, () => window.__spoken.join(' ').includes('Should I go ahead: Send message in Notes?')), 'voice mode asks “Should I go ahead?”');
await until(page, () => window.__isListening());
await page.evaluate(() => window.__say('no'));
ok(await until(page, () => window.__spoken.join(' ').includes('Okay, I won’t.')) && confirms.length === 1, '“no” doesn’t run it');
await until(page, () => window.__isListening());
await page.evaluate(() => window.__say('Message Asha that I am late'));
await until(page, () => window.__spoken.filter(t => t.includes('Should I go ahead')).length === 2);
await until(page, () => window.__isListening());
await page.evaluate(() => window.__say('yes but change the text'));
ok(await until(page, () => window.__isListening()) && confirms.length === 1, '“yes but…” isn’t taken as a yes');
await page.evaluate(() => window.__say('Message Asha that I am late'));
await until(page, () => window.__spoken.filter(t => t.includes('Should I go ahead')).length === 3);
await until(page, () => window.__isListening());
await page.evaluate(() => window.__say('Yes, go ahead'));
ok(await until(page, () => window.__spoken.join(' ').includes('Sent to Asha.')) && confirms.length === 2, 'a plain “yes, go ahead” runs it and says what happened');
await page.click('#vmClose');

console.log('\n▶ removing, and an older server');
await page.click('.radio-key[data-screen="settings"]');
await page.click('.app-btns button:has-text("Remove")');
ok(await until(page, () => document.getElementById('confirmDlg').open) && (await page.textContent('#confirmText')).includes('saved key is deleted'), 'removing asks first');
await page.click('#confirmOk');
ok(await until(page, () => !document.querySelector('#appsList .app-item')) && fake.db.mcp.length === 0, 'and removes it');
fake.no227 = true;
await page.reload();
await page.evaluate(() => window.Hustl.ready);
ok(await until(page, () => !document.getElementById('appsOld').hidden && document.getElementById('appsAdd').hidden), 'a server without the update: the panel says so');
fake.no227 = false;
ok(await page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1), 'nothing wider than the phone');

ok(!errors.length, 'no errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
