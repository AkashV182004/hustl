// Account safety on a phone: the recovery code (at sign-up and later), forgot password, change password, deleting the
// account, a database without these functions yet, the lock screen, separate data per account on one phone, and
// downloading only what changed. The database rules themselves are checked in tests/sql.mjs.
// Run: node tests/account.mjs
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
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = (page, sel) => page.locator(sel).textContent();
const shot = (page, n) => page.screenshot({ path: path.join(shots, n) });
const synced = page => until(page, () => document.querySelector('#onair').dataset.state === 'synced');
const fits = (page, sel) => page.evaluate(s => { const d = document.querySelector(s); return d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth; }, sel);
const PW = 'hustl-pass-1';

console.log('\n▶ a database without these functions yet');
const { page: old } = await device('old-db');
await signIn(old, 'oldie'); await old.waitForSelector('#acctSignedIn:not([hidden])');
ok(await synced(old) && await old.locator('#secBox').isHidden() && !(await old.locator('#codeDlg').isVisible()), 'everything else works; these options stay hidden');
fake.accounts = true;

console.log('\n▶ signing up gives a recovery code');
const { page, ctx } = await device('phone', { colorScheme: 'light', permissions: ['clipboard-read', 'clipboard-write'] });
await page.click('.radio-key[data-screen="settings"]');
await page.fill('#acctUser', 'maya'); await page.fill('#acctPassword', PW);
await page.click('#acctCreate');
ok(await until(page, () => document.querySelector('#codeDlg').open), 'after creating an account the code is shown');
const code = await text(page, '#codeText');
ok(/^([0-9A-Z]{5}-){3}[0-9A-Z]{5}$/.test(code) && await text(page, '#codeWho') === 'maya', 'with the username it belongs to');
ok(await fits(page, '#codeDlg'), 'it fits the phone screen');
await shot(page, 'phone-android-code.png');
await page.keyboard.press('Escape');
ok(await page.locator('#codeDlg').isVisible(), 'it can’t be dismissed by accident');
await page.goBack(); await page.waitForTimeout(300);
ok(await page.locator('#codeDlg').isVisible() && await text(page, '#codeText') === code, 'nor with the phone’s Back button');
await page.click('#codeCopy');
ok(await until(page, () => document.querySelector('#codeCopy').textContent === 'Copied ✓') && await page.evaluate(() => navigator.clipboard.readText()) === code, 'Copy copies it');
await page.click('#codeDone');
await page.waitForTimeout(200);
ok(!(await page.locator('#codeDlg').isVisible()), '"I’ve saved it" closes it');
for (let i = 0; i < 6; i++) {   // one pop-up closing while the next opens
  await page.evaluate(() => { const a = document.querySelector('#pwDlg'), b = document.querySelector('#budgetDlg'); a.showModal(); a.close(); b.showModal(); });
  await page.waitForTimeout(250);
  if (!(await page.locator('#budgetDlg').isVisible())) { ok(false, 'a pop-up opened right after another closes stays open'); break; }
  await page.evaluate(() => document.querySelector('#budgetDlg').close()); await page.waitForTimeout(250);
  if (i === 5) ok(true, 'a pop-up opened right after another closes stays open');
}
await page.evaluate(() => document.querySelector('#budgetDlg').showModal()); await page.waitForTimeout(700);
await page.goBack(); await page.waitForTimeout(250);
ok(!(await page.locator('#budgetDlg').isVisible()), 'Back still closes ordinary pop-ups');
await page.click('.radio-key[data-screen="settings"]');
ok(await until(page, () => !document.querySelector('#secBox').hidden) && (await text(page, '#codeText')) === '', 'and it isn’t kept on the device afterwards');
await page.evaluate(() => window.HustlAccount.refresh());
ok(await until(page, () => document.querySelector('#codeStatus').textContent.startsWith('You have a recovery code')) && await text(page, '#secCode') === 'Make a new code', 'Settings says you have one');
await page.locator('#secBox').scrollIntoViewIfNeeded();
await shot(page, 'phone-android-account.png');

console.log('\n▶ an existing account without a code');
const { page: ex } = await device('existing');
await signIn(ex, 'oldie'); await ex.waitForSelector('#acctSignedIn:not([hidden])');
ok(await until(ex, () => document.querySelector('#secBox').dataset.code === 'no'), 'Settings says there is no code yet');
ok(await until(ex, () => [...document.querySelectorAll('.toast')].some(t => t.textContent.includes('Save a recovery code'))), 'and it suggests making one');
await ex.locator('.toast', { hasText: 'Save a recovery code' }).getByRole('button', { name: 'Get it' }).click();
await ex.fill('#codeAskPw', 'wrong-one-1'); await ex.click('#codeAskForm [type=submit]');
ok(await until(ex, () => document.querySelector('#codeAskMsg').textContent === 'That password isn’t right.'), 'a wrong password is refused');
await ex.fill('#codeAskPw', PW); await ex.click('#codeAskForm [type=submit]');
ok(await until(ex, () => document.querySelector('#codeDlg').open && /^([0-9A-Z]{5}-){3}/.test(document.querySelector('#codeText').textContent)), 'the right one shows a code');
await ex.click('#codeDone');
ok(await until(ex, () => document.querySelector('#secBox').dataset.code === 'yes'), 'and it’s done');
await ex.waitForTimeout(500); await ex.reload(); await ex.evaluate(() => window.Hustl.ready); await ex.waitForTimeout(4600);
ok(await ex.locator('.toast', { hasText: 'Save a recovery code' }).count() === 0, 'no more suggestions');

console.log('\n▶ changing the password');
await page.click('#secChange');
const change = async (a, b, c) => { await page.fill('#pwOld', a); await page.fill('#pwNew', b); await page.fill('#pwNew2', c); await page.click('#pwGo'); await page.waitForTimeout(150); return text(page, '#pwMsg'); };
ok((await change(PW, 'short', 'short')).includes('at least 8'), 'too short → says so');
ok((await change(PW, 'second-pass-2', 'second-pass-3')).includes('aren’t the same'), 'the two must match');
ok((await change('not-my-pass', 'second-pass-2', 'second-pass-2')).includes('isn’t right'), 'the current one must be right');
await page.fill('#pwOld', PW); await page.click('#pwGo');
ok(await until(page, () => !document.querySelector('#pwDlg').open && [...document.querySelectorAll('.toast')].some(t => t.textContent.startsWith('Password changed')))
  && db.users.get('maya@hustl.invalid').password === 'second-pass-2', 'then it changes');
ok(await page.evaluate(() => ['#pwOld', '#pwNew', '#pwNew2'].every(s => document.querySelector(s).value === '')), 'no passwords left in the boxes');

console.log('\n▶ forgot password');
const { page: lost } = await device('lost', { colorScheme: 'dark' });
await lost.click('.radio-key[data-screen="settings"]');
await lost.fill('#acctUser', 'maya');
await lost.click('#acctForgot');
ok(await lost.inputValue('#resetUser') === 'maya', '"Forgot password?" opens with your username');
const reset = async (c, n) => { await lost.fill('#resetCode', c); await lost.fill('#resetNew', n); await lost.fill('#resetNew2', n); await lost.click('#resetGo'); await lost.waitForTimeout(200); return text(lost, '#resetMsg'); };
ok((await reset('AAAAA-AAAAA-AAAAA-AAAAA', 'third-pass-3')).includes('don’t match'), 'a wrong code is refused');
ok((await reset(code, 'short')).includes('at least 8'), 'the new password must be long enough');
await shot(lost, 'phone-android-reset.png');
ok(await fits(lost, '#resetDlg'), 'it fits the phone screen');
await reset(code.toLowerCase().replaceAll('-', ' '), 'third-pass-3');
ok(await until(lost, () => document.querySelector('#codeDlg').open) && (await text(lost, '#codeText')) !== code, 'the right code works and shows a fresh one');
await lost.click('#codeDone');
ok(await until(lost, () => !document.querySelector('#acctSignedIn').hidden) && await text(lost, '#acctEmailShow') === 'maya', 'and you’re signed in with the new password');
ok((await fake.handle('password', { email: 'maya@hustl.invalid', password: 'second-pass-2' })).error, 'the old password no longer works');

console.log('\n▶ two accounts on one phone');
await lost.evaluate(async () => { await window.Hustl.addExpense({ amount: 500, category: 'food', note: 'Maya lunch' }); await window.Hustl.addAlarm('Maya dentist', new Date(Date.now() + 36e5)); await window.Hustl.setBudget(9000); });
const mayaId = db.users.get('maya@hustl.invalid').id;
ok(await until(lost, () => window.Hustl.state.expenses.every(e => e.synced) && window.Hustl.state.alarms.every(a => a.synced)) && [...db.expenses.values()].some(e => e.user_id === mayaId), 'Maya’s spending and reminder are saved');
await lost.click('#acctSignOut');
await signIn(lost, 'oldie'); await lost.waitForSelector('#acctSignedIn:not([hidden])');
ok(await synced(lost) && await until(lost, () => !window.Hustl.state.expenses.length && !window.Hustl.state.alarms.length && !window.Hustl.state.budget.monthly), 'someone else signing in doesn’t see them, and syncing isn’t stuck');
ok(![...db.expenses.values()].some(e => e.user_id !== mayaId), 'and they aren’t copied into the other account');
await lost.click('#acctSignOut');
await signIn(lost, 'maya', 'third-pass-3'); await lost.waitForSelector('#acctSignedIn:not([hidden])');
ok(await until(lost, () => window.Hustl.state.expenses.some(e => e.note === 'Maya lunch') && window.Hustl.state.alarms.some(a => a.text === 'Maya dentist') && window.Hustl.state.budget.monthly === 9000), 'Maya’s come back when Maya signs in again');

console.log('\n▶ downloading only what changed');
await synced(lost);
for (let i = 0; i < 300; i++) db.expenses.set('bulk-' + i, { id: 'bulk-' + i, user_id: mayaId, amount: 10, category: 'food', note: 'old ' + i, spent_on: '2026-10-01', deleted: false, updated_at: '2026-10-01T10:00:00.000Z', server_updated_at: '2026-10-01T10:00:00.000Z' });
for (let i = 0; i < 700; i++) { const at = new Date(Date.now() - 9e6 + i).toISOString(); db.expenses.set('mid-' + i, { id: 'mid-' + i, user_id: mayaId, amount: 10, category: 'food', note: 'mid ' + i, spent_on: '2026-10-02', deleted: false, updated_at: at, server_updated_at: at }); }
const { page: fresh } = await device('fresh');
fake.rowsSent.expenses = 0;
await signIn(fresh, 'maya', 'third-pass-3'); await fresh.waitForSelector('#acctSignedIn:not([hidden])');
ok(await until(fresh, () => window.Hustl.state.expenses.length === 1001, null, 15000), 'a new phone gets all 1,001 expenses (in pages)');
await synced(fresh);
await fresh.waitForTimeout(500);
fake.rowsSent.expenses = 0; fake.rowsSent.alarms = 0;
for (let i = 0; i < 5; i++) { await fresh.evaluate(() => window.HustlSync.syncNow()); await fresh.waitForTimeout(80); }
ok(fake.rowsSent.expenses <= 10 && fake.rowsSent.alarms <= 10, `five more syncs download ${fake.rowsSent.expenses} expense rows, not 5,005`);
await fresh.evaluate(() => window.Hustl.addExpense({ amount: 77, category: 'fun', note: 'From the new phone' }));
ok(await until(lost, () => window.Hustl.state.expenses.some(e => e.note === 'From the new phone')), 'new ones still reach the other phone');
await fresh.context().setOffline(true);
await fresh.evaluate(async () => { const e = window.Hustl.state.expenses.find(x => x.note === 'Maya lunch'); await window.Hustl.changeExpense(e.id, { amount: 555 }); });
await fresh.reload().catch(() => {});
await fresh.context().setOffline(false);
await fresh.goto(base); await fresh.evaluate(() => window.Hustl.ready);
ok(await until(lost, () => window.Hustl.state.expenses.some(e => e.note === 'Maya lunch' && e.amount === 555)), 'a change made offline is uploaded later, even after closing the app');
const backup = { app: 'hustl', version: 2, tasks: [], log: {}, expenses: [{ id: 'restored-1', amount: 42, category: 'study', note: 'From a backup', spent_on: '2026-09-09', deleted: false, updated_at: '2026-09-09T10:00:00.000Z', synced: '2026-09-09T10:00:00.000Z' }] };
await fresh.setInputFiles('#importFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
await fresh.evaluate(() => window.HustlSync.syncNow());
ok(await until(lost, () => window.Hustl.state.expenses.some(e => e.note === 'From a backup'), null, 20000), 'spending restored from a backup is uploaded too');

console.log('\n▶ deleting the account');
db.files.set(`${mayaId}/someone/a.jpg`, { data: '', contentType: 'image/jpeg', created_at: new Date().toISOString() });
const usersBefore = db.users.size;
await lost.click('.radio-key[data-screen="settings"]');
await lost.click('#secDelete');
ok(await text(lost, '#delWho') === 'maya' && await fits(lost, '#delDlg'), 'it says which account, and fits the screen');
await shot(lost, 'phone-android-delete.png');
await lost.fill('#delPw', 'third-pass-3'); await lost.click('#delGo'); await lost.waitForTimeout(150);
ok(await text(lost, '#delMsg') === 'Tick the box to confirm.' && db.users.size === usersBefore, 'it needs the box ticked');
await lost.check('#delSure'); await lost.fill('#delPw', 'wrong-pass-9'); await lost.click('#delGo'); await lost.waitForTimeout(200);
ok((await text(lost, '#delMsg')).includes('isn’t right') && db.files.size === 1 && db.users.size === usersBefore, 'and the right password (nothing is touched before that)');
await lost.fill('#delPw', 'third-pass-3'); await lost.click('#delGo');
ok(await until(lost, () => [...document.querySelectorAll('.toast')].some(t => t.textContent.includes('has been deleted')), null, 15000), 'then the account is deleted');
ok(db.users.size === usersBefore - 1 && !db.files.size && ![...db.expenses.values(), ...db.alarms.values(), ...db.tasks.values()].some(r => r.user_id === mayaId), 'with its photos and data on the server');
await lost.evaluate(() => window.Hustl.ready);
const leftover = await lost.evaluate(async () => ({ n: window.Hustl.state.tasks.length + window.Hustl.state.expenses.length + window.Hustl.state.alarms.length, s: !!window.HustlSync.session, ls: Object.keys(localStorage).filter(k => k.startsWith('hustl') && k !== 'hustl:theme'),
  kv: await new Promise(r => { const q = indexedDB.open('hustl'); q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').getAllKeys(); g.onsuccess = () => r(g.result); }; }) }));
ok(leftover.n === 0 && !leftover.s && !leftover.ls.includes('hustl-auth') && !leftover.kv.some(k => /^(expenses|alarms$|stash|cursor|social|ai:|log$|notes$)/.test(k)), 'and this phone is cleared and signed out' + (leftover.kv.length ? ` (kept: ${leftover.kv.join(', ')})` : ''));

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
