// Study sets (by hand, by Hustl AI, flashcards with boxes, quizzes, two devices, an older database) and reading answers aloud
// (with a pretend voice).   Run: node tests/study.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const voice = () => {
  window.__said = [];
  const fakeSynth = { speaking: false, getVoices: () => [{ lang: 'en-IN', name: 'E' }, { lang: 'ta_IN', name: 'T' }], cancel() { window.__cancels = (window.__cancels || 0) + 1; clearTimeout(this.t); }, speak(u) { window.__said.push([u.text, u.lang, u.voice && u.voice.name]); this.t = setTimeout(() => u.onend && u.onend(), 60); } };
  Object.defineProperty(window, 'speechSynthesis', { value: fakeSynth, configurable: true });
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
};
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', init: voice, ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1);
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const body = page => page.locator('#studyBody').innerText();

const { page } = await device('phone');
console.log('\n▶ a set by hand');
await page.click('.radio-key[data-screen="ai"]'); await page.locator('[data-study]').click();
ok((await body(page)).includes('Take a photo of your notes') && await page.locator('#studyBack').isHidden() && await wide(page), 'starts empty');
await page.getByRole('button', { name: '＋ New set' }).click(); await page.locator('#deckForm [type=submit]').click(); ok(await page.locator('#deckMsg').textContent() === 'Give it a name.', 'a set needs a name');
await page.fill('#deckName', 'Capitals'); await page.locator('#deckForm [type=submit]').click(); ok(await until(page, () => document.querySelector('#studyTitle').textContent === 'Capitals') && await page.getByRole('button', { name: /^Flashcards/ }).isDisabled(), 'made, still empty');
await page.getByRole('button', { name: '＋ Add a card' }).click(); await page.locator('#cardForm [type=submit]').click(); ok(await page.locator('#cardMsg').textContent() === 'Fill in both sides.', 'a card needs both sides');
for (const [f, b] of [['France', 'Paris'], ['Japan', 'Tokyo'], ['<b>Italy</b>', 'Rome'], ['Peru', 'Lima']]) { await page.fill('#cardFront', f); await page.fill('#cardBack', b); await page.locator('#cardForm [type=submit]').click(); await until(page, t => document.querySelector('#studyBody').textContent.includes(t), f); }
await page.click('#cardCancel'); ok(await page.locator('.study-card').count() === 4 && await page.locator('#studyBody .study-card b b').count() === 0, 'four cards (only text)');
await page.locator('.study-card', { hasText: 'Peru' }).click(); await page.fill('#cardBack', 'Lima!'); await page.locator('#cardForm [type=submit]').click(); ok(await until(page, () => document.querySelector('#studyBody').textContent.includes('Lima!')), 'a card can be changed');

console.log('\n▶ flashcards');
await page.getByRole('button', { name: 'Flashcards (4)' }).click(); ok((await body(page)).includes('1 of 4') && await page.getByRole('button', { name: 'I knew it' }).count() === 0, 'the question first'); await page.screenshot({ path: path.join(shots, 'phone-android-flash.png') });
await page.locator('.flash').click(); ok((await page.locator('.flash').textContent()).includes('Answer') && await page.getByRole('button', { name: 'I knew it' }).isVisible() && await wide(page), 'tap for the answer');
await page.getByRole('button', { name: 'Again' }).click(); await page.waitForTimeout(80);
for (let i = 0; i < 4; i++) { await page.locator('.flash').click(); await page.getByRole('button', { name: 'I knew it' }).click(); await page.waitForTimeout(80); }
ok((await body(page)).includes('Done!') && (await body(page)).includes('4 known, 1 to practise again'), 'one you didn’t know comes once more at the end');
const cards = () => page.evaluate(() => window.Hustl.state.decks[0].cards.map(c => `${c.box} ${c.due}`));
ok((await cards()).every(c => c === `1 ${day(1)}`), 'known: back tomorrow'); await page.getByRole('button', { name: 'Back to the set' }).click(); ok((await body(page)).includes('All done for now'), 'nothing more today');

console.log('\n▶ a quiz');
await page.getByRole('button', { name: 'Quiz' }).click(); ok(await page.locator('.quiz-opt').count() === 4, 'four answers, from the other cards'); await page.screenshot({ path: path.join(shots, 'phone-android-quiz.png') });
const ANS = { France: 'Paris', Japan: 'Tokyo', '<b>Italy</b>': 'Rome', Peru: 'Lima!' };
for (let i = 0; i < 4; i++) {
  const right = ANS[await page.locator('.quiz-q').textContent()], opts = await page.locator('.quiz-opt').allTextContents();
  if (new Set(opts).size !== 4 || !opts.includes(right)) ok(false, 'four different answers, one right');
  await page.locator('.quiz-opt', { hasText: i === 0 ? opts.find(o => o !== right) : right }).first().click(); await page.waitForTimeout(80);
  if (i === 0) ok(await page.locator('.quiz-opt.wrong').count() === 1 && (await page.locator('.quiz-opt.right').textContent()).includes(right), 'a wrong one shows the right answer');
  await page.getByRole('button', { name: i < 3 ? 'Next' : 'See the result' }).click();
}
ok((await body(page)).includes('3 of 4') && (await body(page)).includes('To look at again') && await wide(page), 'the result, and what to look at again'); await page.screenshot({ path: path.join(shots, 'phone-android-quiz-done.png') });
ok((await cards()).filter(c => c.startsWith('0')).length === 1 && (await cards()).filter(c => c === `2 ${day(2)}`).length === 3, 'the quiz counts for the cards too'); await page.click('#studyBack'); await page.click('#studyBack'); ok((await body(page)).includes('1 to study'), 'and the list says what’s due'); await page.click('#studyClose');

console.log('\n▶ Hustl AI makes one');
await signIn(page, 'akash'); await page.waitForSelector('#acctSignedIn:not([hidden])'); await page.click('.radio-key[data-screen="ai"]');
fake.ai = () => ({ json: { text: 'Your set is ready.', actions: [{ name: 'make_flashcards', args: { title: 'Photosynthesis', cards: [{ front: 'What gas do plants take in?', back: 'Carbon dioxide', wrong: ['Oxygen', 'Nitrogen', 'Helium', 'Extra'] }, { front: '', back: 'x', wrong: [] }, { front: 'Where?', back: 'Chloroplast', wrong: 'bad' }, null] } }] } });
await page.locator('[data-study]').click(); await page.getByRole('button', { name: '📷 From a photo' }).click();
ok(await until(page, () => !document.querySelector('#aiCamMenu').hidden && document.querySelector('#aiText').value === 'Make flashcards from these notes.'), '"From a photo" offers the camera');
await page.setInputFiles('#aiPhotoInput', { name: 'n.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64') }); await until(page, () => !document.querySelector('#aiAttach').hidden); await page.keyboard.press('Escape'); await page.click('#aiSend');
ok(await until(page, () => [...document.querySelectorAll('.ai-card')].some(c => c.textContent.includes('📚 Photosynthesis: 2 cards'))) && !!fake.aiCalls.at(-1).body.image, 'the photo is sent, and the set is made (only good cards)');
await page.locator('.ai-card button', { hasText: 'Study it' }).click(); ok(await until(page, () => document.querySelector('#studyTitle').textContent === 'Photosynthesis'), '"Study it" opens it');
await page.getByRole('button', { name: 'Quiz' }).click(); await until(page, () => document.querySelector('.quiz-q')); for (let i = 0; i < 2 && !(await page.locator('.quiz-q').textContent()).includes('gas'); i++) { await page.locator('.quiz-opt').first().click(); await page.getByRole('button', { name: /Next|result/ }).click(); }
ok((await page.locator('.quiz-opt').allTextContents()).sort().join() === 'Carbon dioxide,Helium,Nitrogen,Oxygen', 'with its own wrong answers'); await page.click('#studyClose');
await page.locator('[data-study]').click(); await page.evaluate(() => window.HustlSync.syncNow()); ok(db.study_decks.size === 2, 'kept in your account');
const { page: p2 } = await device('tablet'); await signIn(p2, 'akash'); await p2.waitForSelector('#acctSignedIn:not([hidden])'); ok(await until(p2, () => window.Hustl.state.decks.length === 2), 'and on your other device');
await page.locator('[data-deck]', { hasText: 'Capitals' }).click(); await page.getByRole('button', { name: 'Delete set' }).click(); await page.click('#confirmOk'); await page.evaluate(() => window.HustlSync.syncNow()); ok(await until(p2, () => window.Hustl.state.decks.filter(d => !d.deleted).length === 1), 'deleted on both'); await page.locator('.toast button', { hasText: 'Undo' }).click(); ok(await until(page, () => document.querySelectorAll('[data-deck]').length === 2), 'Undo brings it back'); await page.click('#studyClose');
fake.no223 = true; const { page: o } = await device('old'); await signIn(o, 'oldie'); await o.waitForSelector('#acctSignedIn:not([hidden])'); await o.evaluate(async () => { await window.Hustl.addDeck('X', [{ f: 'a', b: 'b' }]); await window.Hustl.addTask('t'); await window.HustlSync.syncNow(); }); ok(await until(o, () => document.querySelector('#onair').dataset.state === 'synced') && await o.evaluate(() => window.Hustl.state.decks.length === 1), 'an older database: sets stay on the device, the rest syncs'); fake.no223 = false; await o.context().close();

console.log('\n▶ read aloud');
fake.ai = () => ({ json: { text: '**First** do this 😀.\n- Then that. https://x.test/y\n- ' + 'Long words go on and on '.repeat(14), actions: [] } });
await page.fill('#aiText', 'plan'); await page.click('#aiSend'); await until(page, () => document.querySelector('#aiLog').textContent.includes('Then that')); ok(await page.evaluate(() => window.__said.length) === 0, 'not by itself');
await page.locator('.ai-say').last().click(); ok(await until(page, () => window.__said.length >= 4) && await page.evaluate(() => window.__said[0][0] === 'First do this .' || window.__said[0][0] === 'First do this.') && await page.evaluate(() => window.__said.every(x => x[0].length <= 181 && !/\*|https|😀/.test(x[0]) && x[1] === 'en-IN' && x[2] === 'E')), '🔊 reads it, in plain words and short pieces');
ok(await until(page, () => document.querySelectorAll('.ai-say')[document.querySelectorAll('.ai-say').length - 1].textContent === '🔊'), 'to the end'); await page.evaluate(() => { window.__said = []; }); await page.locator('.ai-say').last().click(); await until(page, () => window.__said.length >= 1); await page.locator('.ai-say').last().click(); await page.waitForTimeout(300); ok(await page.evaluate(() => window.__said.length) < 4, 'tap again to stop');
await page.click('.radio-key[data-screen="settings"]'); await page.locator('#speakRow').click(); ok(await toast(page, 'read aloud'), 'or every answer (Settings)'); await page.click('.radio-key[data-screen="ai"]'); await page.evaluate(() => { window.__said = []; });
fake.ai = () => ({ json: { text: 'வணக்கம். நல்ல நாள்.', actions: [] } }); await page.fill('#aiText', 'hi'); await page.click('#aiSend'); ok(await until(page, () => window.__said.length === 2) && await page.evaluate(() => window.__said.every(x => x[1] === 'ta-IN' && x[2] === 'T')), 'in the voice of its language');
await page.evaluate(() => { window.__said = []; }); fake.ai = () => ({ json: { text: 'నమస్తే', actions: [] } }); await page.fill('#aiText', 'hi'); await page.click('#aiSend'); ok(await toast(page, 'no voice for that language'), 'a missing voice is said'); await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, 'phone-android-speak.png') });
const { page: q } = await device('quiet', { init: () => { Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true }); } }); await q.click('.radio-key[data-screen="settings"]'); ok(await q.locator('#speakRow').isHidden(), 'a browser without a voice doesn’t offer it');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
