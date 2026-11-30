// Chat notifications (asking the server, the choices, opening the right chat), report alerts and the reports list for
// admins, and the 18+ check for Hustl AI. Push messages themselves: tests/push.mjs; database rules: tests/sql.mjs.
// Run: node tests/notify.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
fake.notify = true;
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch();
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, ...opts });
const until = (page, fn, arg, ms = 9000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const id = u => db.users.get(u + '@hustl.invalid').id;
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const settings = page => page.click('.radio-key[data-screen="settings"]');

console.log('\n▶ chat notifications');
const { page: A, ctx: actx } = await device('ann', { colorScheme: 'light' });
const { page: B } = await device('ben');
await signIn(A, 'ann'); await A.waitForSelector('#acctSignedIn:not([hidden])');
await signIn(B, 'ben'); await B.waitForSelector('#acctSignedIn:not([hidden])');
const ann = id('ann'), ben = id('ben');
db.follows.push({ follower_id: ann, followee_id: ben }, { follower_id: ben, followee_id: ann });
await A.click('.radio-key[data-screen="chats"]'); await A.evaluate(() => window.HustlChat.refresh()); await until(A, () => window.HustlChat.people.length === 1);
fake.pushCalls = [];
await A.locator('#friendsList .person-open').click(); await A.fill('#composerText', 'hello'); await A.click('#composerSend');
ok(await until(A, () => window.HustlChat.messages.some(m => m.body === 'hello' && !m.status)), '(a message is sent)');
await A.waitForTimeout(300);
const asked = fake.pushCalls.filter(c => c.body.type === 'message');
ok(asked.length === 1 && asked[0].auth === 'Bearer tok-' + ann && Object.keys(asked[0].body).join() === 'type', 'sending one asks the server to notify the friend (the server reads the message itself)');
await actx.setOffline(true);
await A.fill('#composerText', 'offline one'); await A.click('#composerSend'); await A.waitForTimeout(300);
ok(fake.pushCalls.filter(c => c.body.type === 'message').length === 1, 'nothing while offline');
await actx.setOffline(false); await A.evaluate(() => window.HustlChat.refresh());
ok(await until(A, () => window.HustlChat.messages.some(m => m.body === 'offline one' && !m.status)), '(sent when back)');
await A.waitForTimeout(300);
ok(fake.pushCalls.filter(c => c.body.type === 'message').length === 2, 'then it asks');

await settings(B);
ok(await until(B, () => !document.querySelector('#notifyPanel').hidden) && await B.isChecked('#notifyChat') && await B.isChecked('#notifyPreview') && await fits(B), 'Settings has the choices, on at first');
await B.locator('#notifyPreviewRow').click();
ok(await toast(B, 'Saved') && db.notify.get(ben).preview === false && db.notify.get(ben).chat === true, '"Show what they say" can be turned off');
await B.locator('#notifyPanel').scrollIntoViewIfNeeded();
await B.screenshot({ path: path.join(shots, 'phone-android-chat-notify.png') });
await B.locator('#notifyPanel .toggle').first().click();
ok(await until(B, () => document.querySelector('#notifyPreviewRow').hidden) && db.notify.get(ben).chat === false, 'or all of it');
await B.reload(); await B.evaluate(() => window.Hustl.ready); await settings(B);
ok(await until(B, () => !document.querySelector('#notifyPanel').hidden && !document.querySelector('#notifyChat').checked), 'and it’s remembered');
fake.notify = false;
const { page: O } = await device('old-db'); await signIn(O, 'oldie'); await O.waitForSelector('#acctSignedIn:not([hidden])'); await O.waitForTimeout(400);
ok(await O.locator('#notifyPanel').isHidden() && await O.locator('#reportsPanel').isHidden(), 'a database without the update: left out');
fake.notify = true;

console.log('\n▶ tapping a notification');
await B.goto(base + '?chat=' + ann + '#chats'); await B.evaluate(() => window.Hustl.ready);
ok(await until(B, () => !document.querySelector('#convo').hidden && document.querySelector('#convoName').textContent === 'ann') && !B.url().includes('chat='), 'Hustl was closed: it opens that chat');
await B.evaluate(() => window.Hustl.showScreen('settings')); await B.waitForTimeout(400);
await B.evaluate(a => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'chat', id: a } })), ann);
ok(await until(B, () => !document.querySelector('#screen-chats').hidden && !document.querySelector('#convo').hidden), 'Hustl was open on another screen: goes to the chat');
await B.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'chat', id: 'nobody' } })));
await B.waitForTimeout(300);
ok(errors.length === 0, 'an unknown one does nothing');
db.messages.push({ id: crypto.randomUUID(), sender_id: ann, recipient_id: ben, body: 'came by push', media_path: null, media_type: null, created_at: new Date().toISOString(), read_at: null });
await B.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'push', data: { kind: 'chat', title: 'ann', body: 'x' } } })));
ok(await until(B, () => document.querySelector('#noteList').textContent.includes('came by push')), 'arriving while Hustl is in front: the chat updates');

console.log('\n▶ reports');
ok(await A.locator('#reportsPanel').isHidden() && !(await A.evaluate(() => window.HustlSync.client.rpc('admin_reports').then(r => !!r.data))), 'ordinary people don’t see reports');
db.admins.add(ann);
fake.adminReports = [{ id: 'r1', at: new Date().toISOString(), reason: 'harassment', details: '<img src=x onerror="window.__p=1">', reporter: 'a-b-1', reporter_name: 'Cat', reported: 'c-d-2', reported_name: 'Dog', total: 3,
  messages: [{ from: 'reported', at: new Date().toISOString(), text: 'nasty <b>words</b>', photo: null }, { from: 'reporter', at: new Date().toISOString(), text: null, photo: 'x/y.jpg' }] },
  { id: 'r2', at: new Date().toISOString(), reason: 'spam', details: '', reporter: 'a', reporter_name: 'Eel', reported: 'b', reported_name: 'Fox', total: 1, messages: [] }];
await A.goto(base + '?go=reports#settings'); await A.evaluate(() => window.Hustl.ready);
ok(await until(A, () => !document.querySelector('#screen-settings').hidden && document.querySelector('#reportsList').children.length === 2) && await A.locator('#reportsCount').textContent() === '(2)', 'the person who runs Hustl sees them; a report notification opens Settings there');
const txt = await A.locator('#reportsList').textContent();
ok(txt.includes('Bullying or harassment') && txt.includes('Dog (c-d-2), reported 3 times') && txt.includes('By Cat') && txt.includes('nasty <b>words</b>') && txt.includes('📷 Photo'), 'who, why, and the messages');
ok(!(await A.evaluate(() => window.__p)) && await A.locator('#reportsList img').count() === 0 && await fits(A), 'shown as text, never run, and it fits');
await A.locator('#reportsList summary').first().click(); await A.locator('#reportsPanel').scrollIntoViewIfNeeded(); await A.waitForTimeout(300);
await A.screenshot({ path: path.join(shots, 'phone-android-reports.png') });
await A.locator('#reportsList .report-item').first().getByRole('button', { name: 'Dealt with' }).click();
ok(await until(A, () => document.querySelector('#reportsList').children.length === 1) && fake.adminReports.length === 1, '"Dealt with" removes it from the list');
await A.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'push', data: { kind: 'report', title: 'x', body: 'For spam. Open Settings to read it.' } } })));
ok(await toast(A, '⚑ For spam'), 'a new one while Hustl is open says so');
await A.click('#acctSignOut'); await signIn(A, 'ben'); await A.waitForSelector('#acctSignedIn:not([hidden])');
ok(await until(A, () => document.querySelector('#reportsPanel').hidden) && await A.evaluate(() => document.querySelector('#reportsPanel').hidden), 'someone else signing in on that phone doesn’t see them');

console.log('\n▶ Hustl AI: 18 and over');
fake.ages = true;
const { page: C } = await device('cat', { colorScheme: 'dark' });
await signIn(C, 'cat'); await C.waitForSelector('#acctSignedIn:not([hidden])');
await C.click('.radio-key[data-screen="ai"]');
ok(await until(C, () => !document.querySelector('#aiAge').hidden && !document.querySelector('#aiAgeForm').hidden && document.querySelector('#aiChat').hidden) && await fits(C), 'the first time, it asks when you were born');
ok(!(await C.locator('#aiAgeForm').textContent()).includes('18'), 'without saying which answer lets you in');
await C.screenshot({ path: path.join(shots, 'phone-android-ai-age.png') });
for (const [m, y] of [['', '1990'], ['05', ''], ['05', '90'], ['05', '1800'], ['12', '2999'], ['05', 'abcd']]) { await C.selectOption('#aiAgeMonth', m); await C.fill('#aiAgeYear', y); await C.click('#aiAgeForm button'); }
ok(await C.locator('#aiAgeMsg').textContent() === 'Choose your month and year of birth.' && !fake.births, 'it needs a real month and year');
const n0 = (fake.aiCalls || []).length;
await C.evaluate(() => window.HustlAI.send('let me in')); await C.waitForTimeout(200);
ok((fake.aiCalls || []).length === n0, 'nothing is sent before answering');
await C.click('.radio-key[data-screen="money"]'); await C.click('#moneyScan'); await C.waitForTimeout(400);
ok(!(await C.locator('#lensDlg').isVisible()) && await C.locator('#aiAge').isVisible(), 'scanning a bill asks first too');
await C.selectOption('#aiAgeMonth', '05'); await C.fill('#aiAgeYear', '2012'); await C.click('#aiAgeForm button');
ok(await until(C, () => !document.querySelector('#aiAgeNo').hidden) && await C.locator('#aiChat').isHidden() && JSON.stringify(fake.births) === '["2012-05"]', 'under 18 → a kind no');
ok((await C.locator('#aiAgeNo').textContent()).includes('Everything else in Hustl works'), 'and everything else still works');
await C.reload(); await C.evaluate(() => window.Hustl.ready); await C.click('.radio-key[data-screen="ai"]');
ok(await until(C, () => !document.querySelector('#aiAgeNo').hidden) && await C.locator('#aiAgeForm').isHidden(), 'it isn’t asked again straight away');
const { page: D } = await device('dan');
await signIn(D, 'dan'); await D.waitForSelector('#acctSignedIn:not([hidden])'); await D.click('.radio-key[data-screen="ai"]');
await until(D, () => !document.querySelector('#aiAge').hidden);
await D.selectOption('#aiAgeMonth', '05'); await D.fill('#aiAgeYear', '1990'); await D.click('#aiAgeForm button');
ok(await until(D, () => document.querySelector('#aiAge').hidden && !document.querySelector('#aiChat').hidden), 'an adult goes straight in');
await D.reload(); await D.evaluate(() => window.Hustl.ready); await D.click('.radio-key[data-screen="ai"]');
ok(await until(D, () => !document.querySelector('#aiChat').hidden) && await D.locator('#aiAge').isHidden(), 'and isn’t asked again');
ok(!(await D.evaluate(async () => JSON.stringify(await new Promise(r => { const q = indexedDB.open('hustl'); q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').getAll(); g.onsuccess = () => r(g.result); }; })))).includes('1990'), 'the date isn’t kept on the device');
fake.ai = () => ({ status: 403, json: { error: 'age', message: 'Hustl AI is for people aged 18 and over.' } });
db.ages.delete(id('dan'));
await D.fill('#aiText', 'hi'); await D.click('#aiSend');
ok(await until(D, () => !document.querySelector('#aiAge').hidden && !document.querySelector('#aiAgeForm').hidden), 'if the server has no yes, it asks');
await D.click('.radio-key[data-screen="settings"]'); await D.click('#acctSignOut'); await signIn(D, 'cat'); await D.waitForSelector('#acctSignedIn:not([hidden])'); await D.click('.radio-key[data-screen="ai"]');
ok(await until(D, () => !document.querySelector('#aiAgeNo').hidden), 'the answer follows the account, not the phone');

const real = errors.filter(e => !/status of 403/.test(e));   // scripted on purpose
ok(real.length === 0, 'no console errors' + (real.length ? ': ' + real.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
