// Editing tasks and reminders on a phone: the words, just today ↔ daily, the time, checks, keyboard, sync, safe text.
// Run: node tests/edit.mjs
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
const row = (page, t) => page.locator('#taskList .task', { hasText: t });
const local = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);

const { page } = await device('phone', { colorScheme: 'light' });
await page.evaluate(async () => {
  const H = window.Hustl;
  await H.addTask('Buy mlik'); await H.addTask('Stretch', { daily: true }); await H.addTask('Top thing', { priority: true });
  await H.addAlarm('Call the bnak', new Date(Date.now() + 2 * 36e5)); H.render();
});

console.log('\n▶ tasks');
await row(page, 'Buy mlik').locator('.task-text').click();
ok(await page.locator('#taskEditDlg').isVisible() && await page.inputValue('#taskEditText') === 'Buy mlik', 'tap a task → a box with its words');
ok(await page.locator('[data-edit-kind="once"]').getAttribute('aria-checked') === 'true', '"Just today" is picked');
await page.screenshot({ path: path.join(shots, 'phone-android-edit-task.png') });
await page.fill('#taskEditText', '   '); await page.click('#taskEditSave');
ok((await page.locator('#taskEditMsg').textContent()).includes('Write something'), 'it can’t be left empty');
await page.fill('#taskEditText', 'Buy milk'); await page.click('#taskEditSave');
ok(await until(page, () => !document.querySelector('#taskEditDlg').open && [...document.querySelectorAll('#taskList .task-text > span:first-child')].some(s => s.textContent === 'Buy milk')), 'the typo is fixed');
ok(await page.evaluate(() => window.Hustl.state.tasks.filter(t => !t.deleted).length) === 3, 'it’s the same task, not a new one');
await row(page, 'Buy milk').locator('.task-text').click();
await page.fill('#taskEditText', 'Nope'); await page.click('#taskEditCancel');
ok(await row(page, 'Buy milk').count() === 1 && await row(page, 'Nope').count() === 0, 'Cancel changes nothing');
await row(page, 'Buy milk').locator('.task-text').click();
await page.click('[data-edit-kind="daily"]'); await page.click('#taskEditSave');
ok(await until(page, () => { const t = window.Hustl.state.tasks.find(x => x.text === 'Buy milk'); return t.daily && t.day === null && [...document.querySelectorAll('#taskList .task.daily')].some(li => li.textContent.includes('Buy milk')); }), 'it can become a daily task');
await row(page, 'Stretch').locator('.task-text').click();
ok(await page.locator('[data-edit-kind="daily"]').getAttribute('aria-checked') === 'true', 'a daily task opens as daily');
await page.evaluate(() => { const t = window.Hustl.state.tasks.find(x => x.text === 'Stretch'); t.done_at = new Date(Date.now() - 3 * 864e5).toISOString(); });
await page.click('[data-edit-kind="once"]'); await page.click('#taskEditSave');
ok(await until(page, () => { const t = window.Hustl.state.tasks.find(x => x.text === 'Stretch'); const d = new Date(); return !t.daily && t.done_at === null && t.day === `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }),
  'and a daily one just today (not counted as done because of an earlier day)');
await page.locator('#prioList .task-text').click();
await page.fill('#taskEditText', 'Top thing, fixed'); await page.press('#taskEditText', 'Enter');
ok(await until(page, () => document.querySelector('#prioList .task-text > span').textContent === 'Top thing, fixed') && await page.evaluate(() => window.Hustl.state.tasks.find(t => t.text === 'Top thing, fixed').priority), 'top priorities too (Enter saves), and it stays a priority');
await row(page, 'Buy milk').locator('.task-text').focus(); await page.keyboard.press('Enter');
ok(await page.locator('#taskEditDlg').isVisible(), 'works from a keyboard');
await page.fill('#taskEditText', '<img src=x onerror="window.__p=1">'); await page.click('#taskEditSave');
ok(await until(page, () => [...document.querySelectorAll('#taskList .task-text > span:first-child')].some(s => s.textContent.startsWith('<img'))) && !(await page.evaluate(() => window.__p)), 'the words are shown as text, never run');
await row(page, 'Stretch').locator('.task-check').click();
ok(!(await page.locator('#taskEditDlg').isVisible()) && await page.evaluate(() => !!window.Hustl.state.tasks.find(t => t.text === 'Stretch').done_at), 'ticking still just ticks');

console.log('\n▶ reminders');
const rem = t => page.locator('#alarmList .alarm', { hasText: t });
await rem('Call the bnak').locator('.alarm-main').click();
ok(await page.locator('#alarmEditDlg').isVisible() && await page.inputValue('#alarmEditText') === 'Call the bnak', 'tap a reminder → its words and time');
await page.screenshot({ path: path.join(shots, 'phone-android-edit-reminder.png') });
await page.fill('#alarmEditText', 'Call the bank');
const due0 = await page.evaluate(() => window.Hustl.state.alarms[0].due_at);
await page.click('#alarmEditSave');
ok(await until(page, () => window.Hustl.state.alarms[0].text === 'Call the bank') && await page.evaluate(() => window.Hustl.state.alarms[0].due_at) === due0, 'fixing the words keeps the exact time');
await rem('Call the bank').locator('.alarm-main').click();
await page.fill('#alarmEditAt', local(new Date(Date.now() - 36e5))); await page.click('#alarmEditSave');
ok((await page.locator('#alarmEditMsg').textContent()).includes('already passed'), 'a time in the past is refused');
const later = new Date(Date.now() + 26 * 36e5);
await page.fill('#alarmEditAt', local(later)); await page.click('#alarmEditSave');
ok(await until(page, l => window.Hustl.state.alarms[0].due_at.slice(0, 16) === l, later.toISOString().slice(0, 16)), 'a new time is saved');
await page.evaluate(async () => { const H = window.Hustl, a = H.state.alarms[0]; a.done_at = new Date().toISOString(); H.render(); });
await rem('Call the bank').locator('.alarm-main').click();
await page.fill('#alarmEditAt', local(new Date(Date.now() + 5 * 36e5))); await page.click('#alarmEditSave');
ok(await until(page, () => window.Hustl.state.alarms[0].done_at === null), 'a finished reminder comes back with a new time');
await page.evaluate(() => { const a = window.Hustl.state.alarms[0]; a.due_at = new Date(Date.now() - 2 * 36e5).toISOString(); a.done_at = new Date().toISOString(); window.Hustl.render(); });
await rem('Call the bank').locator('.alarm-main').click();
await page.fill('#alarmEditText', 'Call the bank (done)'); await page.click('#alarmEditSave');
ok(await until(page, () => window.Hustl.state.alarms[0].text === 'Call the bank (done)' && window.Hustl.state.alarms[0].done_at && Date.parse(window.Hustl.state.alarms[0].due_at) < Date.now()), 'the words of a past one can be fixed without moving it');
await rem('Call the bank').locator('.task-del').click();
ok(await until(page, () => !document.querySelector('#alarmList .alarm')) && !(await page.locator('#alarmEditDlg').isVisible()), '✕ still just deletes');

console.log('\n▶ synced');
await signIn(page, 'akash'); await page.waitForSelector('#acctSignedIn:not([hidden])');
await until(page, () => document.querySelector('#onair').dataset.state === 'synced');
const { page: p2 } = await device('tablet');
await signIn(p2, 'akash'); await p2.waitForSelector('#acctSignedIn:not([hidden])');
await until(p2, () => window.Hustl.state.tasks.some(t => t.text === 'Top thing, fixed'));
await page.evaluate(() => window.Hustl.editTask(window.Hustl.state.tasks.find(t => t.text === 'Top thing, fixed').id, { text: 'Edited on the phone' }));
ok(await until(p2, () => [...document.querySelectorAll('#prioList .task-text > span')].some(s => s.textContent === 'Edited on the phone')), 'an edit shows on your other device');
ok([...db.tasks.values()].some(t => t.text === 'Edited on the phone'), 'and is saved on the server');
await p2.evaluate(async () => { window.__a = (await window.Hustl.addAlarm('Water plants', new Date(Date.now() + 36e5))).alarm.id; });
await until(page, () => window.Hustl.state.alarms.some(a => a.text === 'Water plants'));
await p2.evaluate(() => window.Hustl.editAlarm(window.__a, 'Water the plants', new Date(Date.now() + 3 * 36e5)));
ok(await until(page, () => window.Hustl.state.alarms.some(a => a.text === 'Water the plants' && Date.parse(a.due_at) > Date.now() + 2 * 36e5)), 'edited reminders too');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
