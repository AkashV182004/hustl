// Planning ahead, weekly repeats, unfinished tasks carried over, and the morning summary setting, on a phone with a
// clock the test can move. Run: node tests/plan.mjs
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
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const names = page => page.evaluate(() => [...document.querySelectorAll('#taskList .task .task-text > span:first-child')].map(s => s.textContent));
const tag = (page, t) => page.locator('#taskList .task', { hasText: t }).locator('.daily-tag').textContent();
const task = (page, t) => page.evaluate(x => window.Hustl.state.tasks.find(k => k.text === x && !k.deleted) || null, t);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const tab = (page, f) => page.click(`.ftab[data-filter="${f}"]`);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const clockAt = async (page, d) => { await page.clock.install({ time: d }); await page.reload(); await page.evaluate(() => window.Hustl.ready); };

const { page } = await device('phone', { colorScheme: 'light' });
await clockAt(page, new Date(2026, 10, 6, 10, 0, 0));   // Fri 6 Nov 2026, 10:00

console.log('\n▶ planning ahead');
await page.fill('#taskInput', 'Call the dentist');
ok((await page.locator('.kind-btn').allTextContents()).join('|') === 'Just today|Tomorrow|📅 Pick a date|↻ Daily task|↻ Weekly', 'adding asks: today, tomorrow, a date, daily or weekly');
ok(await wide(page), 'it all fits the phone screen');
await page.screenshot({ path: path.join(shots, 'phone-android-plan-add.png') });
await page.click('.kind-btn[data-kind="tomorrow"]');
ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Call the dentist' && t.day === '2026-11-07' && !t.daily)), '"Tomorrow" adds it for 7 Nov');
ok(!(await names(page)).includes('Call the dentist') && await toast(page, 'Planned for Tomorrow'), 'it isn’t on today’s list, and it says where it went');
ok(await page.locator('#leftCount').textContent() === '0 tasks left', 'nor counted in today’s tasks');
await page.fill('#taskInput', 'Renew passport');
await page.click('.kind-btn[data-kind="date"]');
ok(await page.locator('#kindDate').isVisible() && await page.inputValue('#kindDate') === '2026-11-07' && await page.getAttribute('#kindDate', 'min') === '2026-11-06', '"Pick a date" shows a date box (no past dates)');
await page.fill('#kindDate', '2026-11-05'); await page.click('#kindAdd');
ok(await toast(page, 'Pick today or a later date') && await page.inputValue('#taskInput') === 'Renew passport', 'a past date is refused and your words stay');
await page.fill('#kindDate', '2026-11-20'); await page.click('#kindAdd');
ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Renew passport' && t.day === '2026-11-20')), 'a later date is saved');
ok(await until(page, () => document.querySelector('.kind-btn[data-kind="once"]').getAttribute('aria-checked') === 'true' && document.querySelector('#kindDate').hidden), 'the choice goes back to "Just today"');
await page.fill('#taskInput', 'Today thing'); await page.press('#taskInput', 'Enter');
await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Today thing' && t.day === '2026-11-06'));

console.log('\n▶ weekly repeats');
await page.fill('#taskInput', 'Gym');
await page.click('.kind-btn[data-kind="weekly"]');
ok(await page.locator('#kindDays .day-btn').count() === 7 && await page.getAttribute('#kindDays [data-day="5"]', 'aria-pressed') === 'true' && await wide(page), '"Weekly" shows seven days, starting with today’s (Friday)');
await page.click('#kindDays [data-day="5"]'); await page.click('#kindAdd');
ok(await toast(page, 'Pick at least one day'), 'it needs at least one day');
for (const d of [1, 3, 5]) await page.click(`#kindDays [data-day="${d}"]`);
await page.screenshot({ path: path.join(shots, 'phone-android-plan-weekly.png') });
await page.click('#kindAdd');
ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Gym' && t.daily && t.weekdays === (2 | 8 | 32))), 'saved for Monday, Wednesday, Friday');
ok(await until(page, () => [...document.querySelectorAll('#taskList .task')].some(li => li.textContent.includes('Gym'))) && await tag(page, 'Gym') === '↻ Mon, Wed, Fri', 'today is Friday, so it’s on the list, with its days');
await page.fill('#taskInput', 'Laundry'); await page.click('.kind-btn[data-kind="weekly"]');
await page.click('#kindDays [data-day="5"]'); await page.click('#kindDays [data-day="0"]'); await page.click('#kindAdd');
await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Laundry' && t.weekdays === 1));
ok(!(await names(page)).includes('Laundry'), 'a Sunday task isn’t on Friday’s list');
for (let i = 0; i < 1; i++) { await page.fill('#taskInput', 'Every day'); await page.click('.kind-btn[data-kind="weekly"]'); for (const d of [0, 1, 2, 3, 4, 6]) await page.click(`#kindDays [data-day="${d}"]`); await page.click('#kindAdd'); }
ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Every day' && t.daily && t.weekdays === null)) && await until(page, () => [...document.querySelectorAll('#taskList .task')].some(li => li.textContent.includes('Every day'))) && await tag(page, 'Every day') === '↻ Daily', 'all seven days is simply daily');

console.log('\n▶ the Later list');
ok(await page.locator('.ftab[data-filter="later"]').textContent() === 'Later (3)', 'the tab says how many are coming');
await tab(page, 'later');
ok((await names(page)).join() === 'Call the dentist,Laundry,Renew passport', 'soonest first');
ok(await tag(page, 'Call the dentist') === '📅 Tomorrow' && /20 Nov/.test(await tag(page, 'Renew passport')) && await tag(page, 'Laundry') === '↻ Sun', 'each with its day');
ok(await page.evaluate(() => getComputedStyle(document.querySelector('#taskList .daily-tag.date')).backgroundImage) === 'none', '(readable: nothing painted behind it)');
ok(await page.locator('#taskList .task', { hasText: 'Laundry' }).locator('.task-check').isDisabled(), 'a weekly task is only ticked on its own days');
await page.screenshot({ path: path.join(shots, 'phone-android-plan-later.png') });
await page.locator('#taskList .task', { hasText: 'Renew passport' }).locator('.task-text').click();
ok(await page.getAttribute('[data-edit-kind="once"]', 'aria-checked') === 'true' && await page.inputValue('#taskEditDate') === '2026-11-20', 'editing shows its date');
await page.screenshot({ path: path.join(shots, 'phone-android-plan-edit.png') });
await page.fill('#taskEditDate', '2026-11-01'); await page.click('#taskEditSave');
ok((await page.locator('#taskEditMsg').textContent()).includes('later date'), 'it can’t be moved to the past');
await page.fill('#taskEditDate', '2026-11-08'); await page.click('#taskEditSave');
ok(await until(page, () => window.Hustl.state.tasks.find(t => t.text === 'Renew passport').day === '2026-11-08'), 'but to another day');
await page.locator('#taskList .task', { hasText: 'Laundry' }).locator('.task-text').click();
ok(await page.getAttribute('#taskEditDays [data-day="0"]', 'aria-pressed') === 'true' && await page.locator('#taskEditDays').isVisible(), 'editing a weekly task shows its days');
await page.click('#taskEditDays [data-day="6"]'); await page.click('#taskEditSave');
ok(await until(page, () => window.Hustl.state.tasks.find(t => t.text === 'Laundry').weekdays === 65), 'and changes them');
await page.locator('#taskList .task', { hasText: 'Call the dentist' }).locator('.task-check').click(); await page.waitForTimeout(1300);
ok((await task(page, 'Call the dentist')).day === '2026-11-06' && await page.evaluate(() => window.Hustl.state.log['2026-11-06']) === 1, 'doing a planned task early counts for today');

console.log('\n▶ the next day');
await tab(page, 'active');
await page.locator('#taskList .task', { hasText: 'Gym' }).locator('.task-check').click(); await page.waitForTimeout(1300);
await page.fill('#taskInput', 'Also unfinished'); await page.press('#taskInput', 'Enter');
await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Also unfinished'));
await page.clock.fastForward('14:01:00');   // → Sat 7 Nov, 00:01
ok(await until(page, () => !window.Hustl.state.tasks.some(t => t.text === 'Call the dentist' && !t.deleted)), 'finished one-day tasks vanish');
const sat = await names(page);
ok(sat.includes('Laundry') && !sat.includes('Gym') && sat.includes('Every day') && !sat.includes('Renew passport'), 'Saturday: Laundry is here, Gym isn’t');

console.log('\n▶ unfinished tasks');
ok(await page.locator('#carryCard').isVisible() && await page.locator('#carryTitle').textContent() === '2 unfinished tasks from yesterday', 'a card asks about yesterday’s unfinished tasks');
ok(!sat.includes('Today thing') && await page.locator('#carryGo').textContent() === 'Move all to today', 'they aren’t mixed into today until you choose');
await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
await page.screenshot({ path: path.join(shots, 'phone-android-plan-carry.png') });
await page.locator('#carryList label', { hasText: 'Also unfinished' }).locator('input').uncheck();
ok(await page.locator('#carryGo').textContent() === 'Move 1, clear 1', 'untick the ones to drop');
await page.evaluate(() => window.Hustl.render());
ok(await page.locator('#carryGo').textContent() === 'Move 1, clear 1', '(a refresh keeps your choice)');
await page.click('#carryGo');
ok(await until(page, () => window.Hustl.state.tasks.some(t => t.text === 'Today thing' && t.day === '2026-11-07' && !t.deleted) && !window.Hustl.state.tasks.some(t => t.text === 'Also unfinished' && !t.deleted)), 'the ticked one moves to today, the other is cleared');
ok(await until(page, () => document.querySelector('#carryCard').hidden && [...document.querySelectorAll('#taskList .task-text > span:first-child')].some(s => s.textContent === 'Today thing')), 'and the card goes away');
await page.locator('.toast', { hasText: 'moved to today' }).getByRole('button', { name: 'Undo' }).click();
ok(await until(page, () => !document.querySelector('#carryCard').hidden && document.querySelectorAll('#carryList li').length === 2), 'Undo brings the question back');
await page.click('#carryGo');
await until(page, () => document.querySelector('#carryCard').hidden);
await page.clock.fastForward('24:00:00');   // Sun 8 Nov
ok(await until(page, () => [...document.querySelectorAll('#taskList .task-text > span:first-child')].some(s => s.textContent === 'Renew passport')), 'a planned task appears on its day');
await page.clock.fastForward('24:00:00');   // Mon 9 Nov
ok(await until(page, () => { const li = [...document.querySelectorAll('#taskList .task')].find(x => x.textContent.includes('Gym')); return li && !li.classList.contains('done'); }), 'Gym is back on Monday, unticked');
for (let i = 0; i < 8; i++) { await page.clock.fastForward('24:00:00'); await page.waitForTimeout(60); }
ok(await until(page, () => window.Hustl.leftovers().length === 0 && document.querySelector('#carryCard').hidden), 'unanswered ones are cleared after a week');

console.log('\n▶ your other devices');
const { page: a } = await device('a'); const { page: b } = await device('b');
const t0 = new Date(2026, 10, 6, 10, 0, 0);
await clockAt(a, t0); await clockAt(b, t0);
await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])');
await signIn(b, 'akash'); await b.waitForSelector('#acctSignedIn:not([hidden])');
await a.evaluate(async () => { const H = window.Hustl; await H.addTask('Yoga', { weekdays: 2 | 16 }); await H.addTask('Trip', { day: '2026-12-01' }); });
ok(await until(b, () => window.Hustl.state.tasks.some(t => t.text === 'Yoga' && t.weekdays === 18 && t.daily) && window.Hustl.state.tasks.some(t => t.text === 'Trip' && t.day === '2026-12-01')), 'days and dates reach the other device');
ok([...db.tasks.values()].some(t => t.text === 'Yoga' && t.weekdays === 18), 'and the server');
// a device that synced before this update: it has the task without its days, and its place in the sync is already past it
await b.evaluate(async () => { const H = window.Hustl, t = H.state.tasks.find(x => x.text === 'Yoga'); delete t.weekdays; await H.store.putTasks([t]); await H.store.set('taskCols:' + window.HustlSync.session.user.id, 0); });
await b.reload(); await b.evaluate(() => window.Hustl.ready);
ok(await until(b, () => { const t = window.Hustl.state.tasks.find(x => x.text === 'Yoga'); return t && t.weekdays === 18; }), 'a device that updates later picks up the chosen days');
fake.oldSchema = true;
const { page: old } = await device('old-db');
await signIn(old, 'maya'); await old.waitForSelector('#acctSignedIn:not([hidden])');
await old.evaluate(() => window.Hustl.addTask('Swim', { weekdays: 4 }));
ok(await until(old, () => document.querySelector('#onair').dataset.state === 'synced') && await until(old, () => window.HustlSync.pending === 0) && [...db.tasks.values()].some(t => t.text === 'Swim'), 'a database without the update still syncs');
ok(await old.locator('#summaryPanel').isHidden(), 'and leaves the morning summary out');
fake.oldSchema = false;

console.log('\n▶ morning summary setting');
const { page: s } = await device('summary', { permissions: ['notifications'], timezoneId: 'Asia/Kolkata' });
ok(await s.locator('#summaryPanel').isHidden(), 'signed out → not shown');
await signIn(s, 'zoe'); await s.waitForSelector('#acctSignedIn:not([hidden])');
ok(await until(s, () => !document.querySelector('#summaryPanel').hidden) && !(await s.isChecked('#summaryToggle')) && await s.locator('#summaryRow').isHidden(), 'signed in → there, and off');
await s.locator('#summaryPanel .toggle').click();
const IN = await s.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);   // Chrome says Asia/Calcutta
const zoe = db.users.get('zoe@hustl.invalid').id;
ok(await toast(s, 'Morning summary on') && await until(s, () => document.querySelector('#summaryToggle').checked && !document.querySelector('#summaryRow').hidden), 'turning it on');
ok(JSON.stringify(db.summary.get(zoe)) === JSON.stringify({ user_id: zoe, enabled: true, send_at: '08:00:00', tz: IN }), 'saves 8:00 in your time zone');
await s.fill('#summaryTime', '06:30'); await s.locator('#summaryTime').blur();
ok(await until(s, () => [...document.querySelectorAll('.toast')].some(e => /Every day at 0?6:30/.test(e.textContent))) && db.summary.get(zoe).send_at === '06:30:00', 'the time can be changed');
await s.locator('#summaryPanel').scrollIntoViewIfNeeded();
await s.screenshot({ path: path.join(shots, 'phone-android-summary.png') });
await s.reload(); await s.evaluate(() => window.Hustl.ready);
ok(await until(s, () => document.querySelector('#summaryToggle').checked && document.querySelector('#summaryTime').value === '06:30'), 'and is remembered');
db.summary.get(zoe).tz = 'Europe/London';
await s.evaluate(() => window.HustlSummary.load());
await s.waitForTimeout(400);
ok(db.summary.get(zoe).tz === IN && db.summary.get(zoe).send_at === '06:30:00', 'travelling: it follows your local time');
await s.click('.radio-key[data-screen="settings"]');
await s.locator('#summaryPanel .toggle').click();
ok(await toast(s, 'Morning summary off') && db.summary.get(zoe).enabled === false, 'and turned off again');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
