// The focus timer on a phone with a movable clock: start, pause, stop, finishing, breaks, closing and reopening Hustl,
// the reminder behind it, the task it's for, minutes counted.  Run: node tests/focus.mjs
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
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = (page, s) => page.locator(s).textContent();
const btn = (page, n) => page.locator('#focusBtns').getByRole('button', { name: n, exact: true });
const alarms = page => page.evaluate(() => window.Hustl.state.alarms.filter(a => !a.deleted).map(a => a.text));
const minutes = page => page.evaluate(() => window.HustlFocus.log[window.Hustl.dayKey()] || 0);
const go = async (page, ms) => { await page.clock.fastForward(ms); await page.waitForTimeout(250); };
const MIN = 60000;
const fresh = async (name, opts) => { const d = await device(name, opts); await d.page.clock.install({ time: new Date(2026, 10, 10, 10, 0, 0) }); await d.page.reload(); await d.page.evaluate(() => window.Hustl.ready); return d.page; };

const page = await fresh('phone', { colorScheme: 'light' });
await page.evaluate(async () => { await window.Hustl.addTask('Read chapter 3'); window.Hustl.render(); });

console.log('\n▶ starting');
await page.click('#focusBtn');
ok(await page.locator('#focusDlg').isVisible() && await text(page, '#focusTime') === '25:00' && (await page.locator('#focusMins .tag-btn').allTextContents()).join() === '15 min,25 min,45 min,60 min', '25 minutes, or 15, 45 or 60');
await page.locator('#focusMins').getByRole('button', { name: '15 min' }).click();
ok(await text(page, '#focusTime') === '15:00', 'choosing another');
await btn(page, 'Close').click(); await page.waitForTimeout(200);
await page.locator('#taskList .task-text').click(); await page.waitForTimeout(150); await page.click('#taskEditFocus'); await page.waitForTimeout(300);
ok(await page.locator('#focusDlg').isVisible() && await text(page, '#focusTask') === 'Read chapter 3' && !(await page.locator('#taskEditDlg').isVisible()), 'or from a task: it’s linked to it');
await page.locator('#focusMins').getByRole('button', { name: '25 min' }).click();
await btn(page, 'Start').click(); await page.waitForTimeout(300);
ok(await page.evaluate(() => window.HustlFocus.now && window.HustlFocus.now.mins === 25) && (await alarms(page)).join() === 'Focus finished: Read chapter 3', 'started, with a reminder for the end (so it rings even with Hustl closed)');
ok(!(await page.evaluate(() => window.Hustl.state.alarms.some(a => a.announce))), 'without telling your other devices about a "new reminder"');
await go(page, 5 * MIN);
ok(await text(page, '#focusTime') === '20:00', 'it counts down');
await page.screenshot({ path: path.join(shots, 'phone-android-focus.png') });
await page.keyboard.press('Escape'); await page.waitForTimeout(300);
ok(await page.locator('#focusMini').isVisible() && (await text(page, '#focusMini')).includes('Read chapter 3'), 'closing the window leaves a small timer at the bottom');
ok(await page.evaluate(() => { const m = document.querySelector('#focusMini').getBoundingClientRect(), n = document.querySelector('.radio-nav').getBoundingClientRect(); return m.bottom <= n.top && m.left >= 0 && m.right <= innerWidth; }), 'above the menu');
await page.screenshot({ path: path.join(shots, 'phone-android-focus-mini.png') });
await page.click('#focusMini'); await page.waitForTimeout(200);

console.log('\n▶ pausing and stopping');
await btn(page, 'Pause').click(); await page.waitForTimeout(250);
const p0 = await text(page, '#focusTime');
ok((await alarms(page)).length === 0 && await text(page, '#focusKind') === 'Paused', 'Pause takes the reminder away');
await go(page, 10 * MIN);
ok(await text(page, '#focusTime') === p0, 'and time stands still');
await btn(page, 'Carry on').click(); await page.waitForTimeout(250);
ok((await alarms(page)).length === 1, 'Carry on sets it again');
await go(page, 3 * MIN);
await btn(page, 'Stop').click(); await page.waitForTimeout(300);
ok((await alarms(page)).length === 0 && await minutes(page) === 8 && !(await page.evaluate(() => window.HustlFocus.now)), `Stop counts what was done (${await minutes(page)} minutes) and removes the reminder`);
ok(await text(page, '#focusTask') === 'Read chapter 3' && await btn(page, 'Start').isVisible(), 'ready to start again on the same task');

console.log('\n▶ finishing');
await btn(page, 'Start').click(); await page.waitForTimeout(250);
await go(page, 25 * MIN + 1000);
ok(await until(page, () => document.querySelector('#focusTitle').textContent === 'Well done!') && await minutes(page) === 33 && (await text(page, '#focusNote')).includes('33 minutes of focus today'), 'the end: 25 minutes counted');
ok((await alarms(page)).length === 0, 'the reminder is gone');
await go(page, 15000);
ok(!(await page.locator('#alarmDlg').isVisible()), 'so it doesn’t ring twice');
await page.screenshot({ path: path.join(shots, 'phone-android-focus-done.png') });
await btn(page, 'Tick it off').click(); await page.waitForTimeout(300);
ok(await page.evaluate(() => !!window.Hustl.state.tasks[0].done_at) && !(await btn(page, 'Tick it off').count()), 'and the task can be ticked right there');
await btn(page, 'Break 5 min').click(); await page.waitForTimeout(250);
ok(await text(page, '#focusTitle') === 'Break' && (await alarms(page)).join() === 'Break over', 'then a break');
await go(page, 5 * MIN + 1000);
ok(await until(page, () => document.querySelector('#focusTitle').textContent === 'Break over') && await minutes(page) === 33, 'which isn’t counted as focus');
await btn(page, 'Focus again').click(); await page.waitForTimeout(250);
ok(await page.evaluate(() => window.HustlFocus.now.text) === 'Read chapter 3', 'and back to the same task');
await btn(page, 'Stop').click(); await page.waitForTimeout(250);
ok(await minutes(page) === 33, 'stopped within a minute → nothing counted');
await btn(page, 'Close').click(); await page.waitForTimeout(200);

console.log('\n▶ closing Hustl');
await page.click('#focusBtn'); await page.locator('#focusMins').getByRole('button', { name: '45 min' }).click(); await btn(page, 'Start').click(); await page.waitForTimeout(300);
await go(page, 10 * MIN);
await page.reload(); await page.evaluate(() => window.Hustl.ready);
ok(await until(page, () => !document.querySelector('#focusMini').hidden) && /35:0|34:5/.test(await text(page, '#focusMini')), `reopened in the middle: still running (${await text(page, '#focusMini')})`);
await page.evaluate(async () => { const H = window.Hustl, n = await H.store.get('focusNow', null); n.ends = Date.now() - 20 * 60000; await H.store.set('focusNow', n); const a = H.state.alarms.find(x => x.id === n.alarmId); a.due_at = new Date(n.ends + 8000).toISOString(); await H.saveAlarms(); });
await page.reload(); await page.evaluate(() => window.Hustl.ready);
ok(await until(page, () => (window.HustlFocus.log[window.Hustl.dayKey()] || 0) === 78) && (await alarms(page)).length === 0, 'it ended while Hustl was closed: the 45 minutes are counted and the reminder is cleared');
await page.waitForTimeout(400);
ok(!(await page.locator('#alarmDlg').isVisible()), 'with no old alarm left ringing');
await page.evaluate(() => { const d = document.querySelector('#focusDlg'); if (d.open) d.close(); }); await page.waitForTimeout(500);   // (closing goes back in the history a moment later)
await page.evaluate(async () => window.Hustl.store.set('focusNow', { kind: 'focus', mins: 15, ends: Date.now() - 3 * 864e5, left: null, text: 'x', taskId: null, alarmId: null }));
await page.reload(); await page.evaluate(() => window.Hustl.ready); await page.waitForTimeout(500);
ok(!(await page.locator('#focusDlg').isVisible()) && await page.evaluate(() => window.HustlFocus.log['2026-11-07'] === 15), 'from days ago: just counted, on its own day');
for (const bad of ['{"kind":"evil"}', '[]', '"x"', '{"kind":"focus","mins":-5,"ends":1}', '{"kind":"focus","mins":25,"ends":"soon"}']) await page.evaluate(b => window.Hustl.store.set('focusNow', JSON.parse(b)), bad).then(() => page.reload()).then(() => page.evaluate(() => window.Hustl.ready));
ok(await page.evaluate(() => window.HustlFocus.now) === null, 'damaged saved data is ignored');

console.log('\n▶ with an account, and a lock screen');
const p = await fresh('signed-in');
await signIn(p, 'akash'); await p.waitForSelector('#acctSignedIn:not([hidden])');
await p.click('.radio-key[data-screen="tasks"]'); await p.click('#focusBtn'); await btn(p, 'Start').click(); await p.waitForTimeout(800);
ok([...fake.db.alarms.values()].some(a => a.text === 'Focus finished' && !a.deleted), 'the end is on the server, so it can ring with Hustl closed');
ok(!(fake.pushCalls || []).some(c => c.body.type === 'added'), 'and isn’t announced as a new reminder');
await btn(p, 'Stop').click(); await p.waitForTimeout(900);
ok(![...fake.db.alarms.values()].some(a => !a.deleted), 'stopping removes it there too');
await btn(p, 'Start').click(); await p.waitForTimeout(300);
await p.evaluate(() => document.querySelector('#focusDlg').close());
await p.evaluate(() => document.documentElement.classList.add('locked'));
ok(await p.evaluate(() => getComputedStyle(document.querySelector('#focusMini')).visibility) === 'hidden', 'the small timer is hidden while locked');
await go(p, 25 * MIN + 1000);
ok(!(await p.locator('#focusDlg').isVisible()) && await minutes(p) === 25, 'and finishing while locked shows nothing over the lock');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
