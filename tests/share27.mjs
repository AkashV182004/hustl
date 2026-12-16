// 2.27, on two phones: sharing a study set with a friend (add it / no thanks / what became of it), and paying a split back
// with UPI (your UPI ID, the "Pay with UPI" button, marking it paid). The database rules are in tests/sql.mjs.
// Run: node tests/share27.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch();
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-IN', colorScheme: 'light', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const uid = n => [...db.users.values()].find(u => u.username === n).id;
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

const { page: a } = await device('akash');
await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])');
const { page: m } = await device('maya');
await signIn(m, 'maya'); await m.waitForSelector('#acctSignedIn:not([hidden])');
await until(a, () => !!window.HustlChat.me); await until(m, () => !!window.HustlChat.me);
db.follows.push({ follower_id: uid('akash'), followee_id: uid('maya') }, { follower_id: uid('maya'), followee_id: uid('akash') });
for (const p of [a, m]) await p.evaluate(() => window.HustlChat.refresh());

console.log('\n▶ sharing a study set');
await a.evaluate(() => window.Hustl.addDeck('Chemistry <img src=x onerror="window.__p=1">', [
  { f: 'What is H2O?', b: 'Water', w: ['Salt', 'Air', 'Fire'], box: 4, due: '2030-01-01' }, { f: 'NaCl is…', b: 'Salt', box: 2 }]));
await a.evaluate(() => window.HustlStudy.open());
await a.locator('[data-deck]').first().click();
await a.click('#studyShare');
ok(await a.locator('#deckShareDlg').isVisible() && (await a.locator('#deckShareFriends button').allTextContents()).join() === 'maya', 'Share offers friends who follow you back');
await a.click('#deckShareSend');
ok((await a.textContent('#deckShareMsg')) === 'Choose a friend.', 'needs someone to share with');
await a.locator('#deckShareFriends button', { hasText: 'maya' }).click();
await a.screenshot({ path: path.join(shots, 'phone-android-share-set.png') });
await a.click('#deckShareSend');
ok(await toast(a, 'Shared with maya') && !(await a.locator('#deckShareDlg').isVisible()), 'shared, with a word to say so');
const sent = db.deckOffers[0];
ok(sent && sent.to === uid('maya') && sent.cards.length === 2 && sent.cards.every(c => !('box' in c) && !('due' in c) && !('id' in c)) && sent.cards[0].w.length === 3, 'only questions, answers and wrong answers go (not how well you know them)');

ok(await m.evaluate(() => window.HustlDeckShare.refresh().then(() => window.HustlDeckShare.waiting().length)) === 1, 'your friend gets it');
ok(await toast(m, 'akash shared a study set'), 'with a word on their screen');
await m.locator('.toast button', { hasText: 'See it' }).click();
ok(await until(m, () => document.querySelector('#studyDlg').open && document.querySelectorAll('.deck-offer').length === 1), 'which opens Study, where it waits');
const card = await m.textContent('.deck-offer');
ok(card.includes('Chemistry <img') && card.includes('akash shared it with you') && card.includes('2 cards') && !(await m.evaluate(() => window.__p)), `it says who shared what (only text): ${card.replace(/\s+/g, ' ').slice(0, 90)}`);
await m.screenshot({ path: path.join(shots, 'phone-android-set-shared-with-me.png') });
ok(await wide(m), 'it fits');
await m.locator('.deck-offer button', { hasText: 'Add to my sets' }).click();
ok(await until(m, () => document.querySelector('#studyTitle').textContent.startsWith('Chemistry')), 'Add opens it as their own set');
const got = await m.evaluate(id => window.Hustl.state.decks.find(d => d.id === id), sent.id);
ok(got && got.cards.length === 2 && got.cards.every(c => c.box === 0 && !c.due) && got.cards[0].w.length === 3, 'with all the cards, starting fresh');
await m.evaluate(id => window.HustlDeckShare.answer({ id, title: 'x', cards: [], person: { name: 'akash' } }, true), sent.id);
ok(await m.evaluate(() => window.Hustl.state.decks.length) === 1, 'adding twice doesn’t make two');

await a.evaluate(() => window.HustlDeckShare.refresh());
await a.click('#studyBack'); await a.waitForTimeout(100);
ok(await until(a, () => document.querySelector('.study-gave') && document.querySelector('#studyBody').textContent.includes('maya · added it ✓')), 'you see they added it');

await a.evaluate(() => window.Hustl.addDeck('Physics', [{ f: 'F = ?', b: 'ma' }]));
await a.evaluate(() => { window.HustlStudy.open(); });
await a.locator('[data-deck]', { hasText: 'Physics' }).click();
await a.click('#studyShare'); await a.locator('#deckShareFriends button', { hasText: 'maya' }).click(); await a.click('#deckShareSend');
await toast(a, 'Shared with maya');
await m.click('#studyBack');
await m.evaluate(() => window.HustlDeckShare.refresh());
ok(await until(m, () => document.querySelectorAll('.deck-offer').length === 1), 'a second set waits too');
await m.locator('.deck-offer button', { hasText: 'No thanks' }).click();
ok(await until(m, () => !document.querySelector('.deck-offer')) && db.deckOffers.find(o => o.title === 'Physics').status === 'declined' && db.deckOffers.find(o => o.title === 'Physics').cards.length === 0, 'No thanks: it’s gone, and its cards with it');
ok(await m.evaluate(() => window.Hustl.state.decks.length) === 1 && await toast(m, 'akash will see you said no'), 'and nothing is added');
await a.evaluate(() => window.HustlDeckShare.refresh());
await a.click('#studyBack');
ok(await until(a, () => document.querySelector('#studyBody').textContent.includes('Physics') && document.querySelector('#studyBody').textContent.includes('said no')), 'you see they said no');
await a.locator('.given', { hasText: 'Physics' }).getByRole('button', { name: /Clear/ }).click();
ok(await until(a, () => !document.querySelector('#studyBody').textContent.includes('said no')) && !db.deckOffers.some(o => o.title === 'Physics'), 'and can clear it from your list');
await a.click('#studyClose'); await m.click('#studyClose');

console.log('\n▶ a link to Study');
{
  const { page: d } = await device('deeplink');
  await d.goto(base + '?go=study#tasks'); await d.evaluate(() => window.Hustl.ready);
  ok(await until(d, () => document.querySelector('#studyDlg').open), '?go=study (from a notification) opens Study');
  await d.context().close();
}

console.log('\n▶ paying a split back with UPI');
const go = async page => { await page.click('.radio-key[data-screen="money"]'); await page.click('[data-money-tab="split"]'); };
await go(a);
ok(await until(a, () => !document.querySelector('#splitUpi').hidden) && (await a.textContent('#splitUpiNow')) === 'Not set', 'Split has a place for your UPI ID');
await a.locator('#splitUpi summary').click();
await a.fill('#splitUpiIn', 'akash'); await a.locator('#splitUpiForm button').click();
ok((await a.textContent('#splitUpiMsg')).includes('doesn’t look like a UPI ID') && !db.upi.has(uid('akash')), 'a wrong one is refused on the phone');
await a.fill('#splitUpiIn', ' Akash@OKAXIS '); await a.locator('#splitUpiForm button').click();
ok(await toast(a, 'UPI ID saved') && db.upi.get(uid('akash')) === 'akash@okaxis' && (await a.textContent('#splitUpiNow')) === 'akash@okaxis', 'saved (in small letters)');
await a.screenshot({ path: path.join(shots, 'phone-android-upi-id.png') });

const today = await a.evaluate(() => window.Hustl.dayKey());
db.splits.push({ id: '11111111-aaaa-4aaa-8aaa-111111111111', payer: uid('akash'), note: 'Dinner & drinks', total: 900, category: 'food', day: today, shares: [{ id: 's1', person: uid('maya'), name: '', amount: 300, status: 'owed' }] });
db.splits.push({ id: '22222222-aaaa-4aaa-8aaa-222222222222', payer: uid('akash'), note: 'Cab', total: 250.5, category: 'transport', day: today, shares: [{ id: 's2', person: uid('maya'), name: '', amount: 120.25, status: 'owed' }] });
await go(m);
await m.evaluate(() => window.HustlSplit.refresh());
const p = m.locator('.split-person', { hasText: 'akash' });
if (!(await p.evaluate(e => e.open))) await p.locator('summary').click();
const pay = p.getByRole('button', { name: /with a UPI app/ });
ok(await pay.isVisible() && (await pay.textContent()) === 'Pay ₹420.25 with UPI', 'what you owe a friend has a Pay with UPI button, for all of it');
await m.evaluate(() => { window.__urls = []; window.HustlSplit.openUrl = u => window.__urls.push(u); });
await m.screenshot({ path: path.join(shots, 'phone-android-pay-upi.png') });
await pay.click();
ok(await until(m, () => window.__urls.length === 1), 'it opens the UPI app');
const url = await m.evaluate(() => window.__urls[0]);
ok(url === 'upi://pay?pa=akash%40okaxis&pn=akash&am=420.25&cu=INR&tn=Hustl%20split%2C%202%20bills', `with their UPI ID, name and the amount filled in: ${url}`);
ok(await toast(m, 'Paid akash?'), 'then asks whether you paid');
await m.locator('.toast button', { hasText: 'I’ve paid' }).click();
ok(await until(m, () => true) && await until(m, () => window.HustlSplit.splits.every(s => s.shares.every(h => h.status === 'paid'))), 'I’ve paid marks both as paid, for akash to confirm');
ok(await until(m, () => !document.querySelector('.upi-pay')), 'and the button goes');

db.splits[0].shares[0].status = 'owed';
await m.evaluate(() => window.HustlSplit.refresh());
if (!(await p.evaluate(e => e.open))) await p.locator('summary').click();
await m.evaluate(() => { window.__urls = []; });
ok((await p.getByRole('button', { name: /with a UPI app/ }).textContent()) === 'Pay ₹300 with UPI', 'only what is still owed');
await p.getByRole('button', { name: /with a UPI app/ }).click();
ok(await until(m, () => window.__urls[0] && window.__urls[0].includes('am=300.00') && window.__urls[0].endsWith('tn=Dinner%20%26%20drinks')), 'one bill: its name goes as the note');

await a.fill('#splitUpiIn', ''); await a.locator('#splitUpiForm button').click();
ok(await toast(a, 'UPI ID removed') && !db.upi.has(uid('akash')), 'an empty one removes it');
await m.evaluate(() => { window.__urls = []; });
await p.getByRole('button', { name: /with a UPI app/ }).click();
ok(await toast(m, 'akash hasn’t added a UPI ID yet') && await m.evaluate(() => window.__urls.length === 0), 'without one: it says to ask them, and opens nothing');
ok(await a.locator('.upi-pay').count() === 0, 'you never get a Pay button for what others owe you');

console.log('\n▶ an older server');
fake.no227 = true;
{
  const { page: o } = await device('older');
  await signIn(o, 'older'); await o.waitForSelector('#acctSignedIn:not([hidden])');
  await go(o);
  await o.evaluate(() => window.HustlSplit.refresh());
  await o.waitForTimeout(300);
  ok(await o.locator('#splitUpi').isHidden(), 'no UPI ID setting when the server doesn’t have it yet');
  await o.evaluate(() => window.Hustl.addDeck('Old', [{ f: 'a', b: 'b' }]));
  await o.evaluate(() => window.HustlDeckShare.refresh());
  await o.evaluate(() => window.HustlStudy.open());
  await o.locator('[data-deck]').first().click();
  await o.click('#studyShare');
  ok(await toast(o, 'isn’t set up on the server yet') && !(await o.locator('#deckShareDlg').isVisible()), 'Share says it isn’t set up yet');
  await o.context().close();
}
fake.no227 = false;

ok(!errors.length, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close(); server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
