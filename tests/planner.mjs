// Day planner: planning around reminders and fixed things, lengths, moving, editing, reminders at the start, ticking, tomorrow,
// syncing between devices, Hustl AI's plan, safe text, an older database.   Run: node tests/planner.mjs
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
const NOW = new Date(2026, 10, 18, 9, 32, 0).getTime();   // Wednesday 18 November 2026, 9:32
const device = async (name, opts = {}) => {
  const d = await makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', ...opts });
  await d.page.clock.setFixedTime(NOW);
  await d.page.reload(); await d.page.evaluate(() => window.Hustl.ready);
  return d;
};
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x) && e.checkVisibility()), t);
const plan = page => page.evaluate(() => window.Hustl.planFor(window.Hustl.dayKey()).map(b => { const t = window.Hustl.state.tasks.find(x => x.id === b.task); const h = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; return `${h(b.at)} ${b.mins} ${t ? t.text : b.text}`; }));
const row = (page, t) => page.locator('#planList .plan-row', { hasText: t });
const add = (page, text, o = {}) => page.evaluate(([x, y]) => window.Hustl.addTask(x, y).then(() => window.Hustl.render()), [text, o]);

const { page: a } = await device('akash');
console.log('\n▶ planning a day');
ok(await a.locator('#planNow').isHidden(), 'no plan, no line');
await a.click('#planBtn'); await a.click('#planGo');
ok(await toast(a, 'no tasks to plan'), 'nothing to plan says so (and the message shows above the planner)');
await a.click('#planClose');
for (const t of ['Call the bank', 'Read 45 min', 'Gym 1.5 hours', '<img src=x onerror="window.__p=1">']) await add(a, t);
await add(a, 'Report', { priority: true });
await a.evaluate(() => { const d = new Date(); d.setHours(11, 0, 0, 0); return window.Hustl.addAlarm('Dentist', d); });
await a.click('#planBtn'); await a.click('#planGo');
ok(await toast(a, 'Planned 5'), 'plans everything');
let p = await plan(a);
ok(p[0] === '09:35 30 Report', 'top priorities first, from now on (9:35)');
ok(p.some(x => x.endsWith('45 Read 45 min')) && p.some(x => x.endsWith('90 Gym 1.5 hours')), 'takes the length from the words');
ok(p.every(x => { const s = +x.slice(0, 2) * 60 + +x.slice(3, 5), e = s + +x.split(' ')[1]; return e <= 660 || s >= 675; }), 'keeps clear of the 11:00 reminder');
const starts = p.map(x => [+x.slice(0, 2) * 60 + +x.slice(3, 5), +x.split(' ')[1]]);
ok(starts.every((x, i) => !i || x[0] >= starts[i - 1][0] + starts[i - 1][1] + 10), 'with 10 minutes between');
ok(await row(a, 'Dentist').count() === 1 && !(await a.evaluate(() => window.__p)), 'the reminder shows in the plan; text stays text');
ok(await wide(a), 'it fits the phone'); await a.screenshot({ path: path.join(shots, 'phone-android-plan.png') });

console.log('\n▶ changing it');
const first = p[0], second = p[1];
await row(a, 'Report').getByRole('button', { name: /Move later/ }).click();
ok(await until(a, () => !document.querySelector('#planList .plan-row:first-child').textContent.includes('Report')), '↓ moves it later');
await row(a, 'Call the bank').locator('.plan-main').click();
await a.fill('#planEditAt', '15:00'); await a.locator('#planEditSizes button', { hasText: '1 h' }).first().click(); await a.check('#planEditBell');
await a.screenshot({ path: path.join(shots, 'phone-android-plan-edit.png') });
await a.locator('#planEditForm [type=submit]').click(); await until(a, () => !document.querySelector('#planEditDlg').open);
ok((await plan(a)).includes('15:00 60 Call the bank') && (await row(a, 'Call the bank').textContent()).includes('🔔') && (await row(a, 'Call the bank').textContent()).includes('📌'), 'a chosen time, length and reminder');
const alarms = () => a.evaluate(() => window.Hustl.state.alarms.filter(x => !x.deleted && !x.done_at).map(x => `${x.text} ${new Date(x.due_at).getHours()}:${String(new Date(x.due_at).getMinutes()).padStart(2, '0')}`));
ok((await alarms()).join() === 'Dentist 11:00,Call the bank 15:00', 'the reminder is set (once)');
ok(await row(a, 'Call the bank').count() === 1, 'and isn’t shown twice');
await row(a, 'Call the bank').locator('.plan-main').click(); await a.fill('#planEditAt', '16:30'); await a.locator('#planEditForm [type=submit]').click(); await until(a, () => !document.querySelector('#planEditDlg').open);
ok((await alarms()).join() === 'Dentist 11:00,Call the bank 16:30', 'moving it moves the reminder');
await row(a, 'Call the bank').locator('.plan-main').click(); await a.fill('#planEditMins', '3'); await a.locator('#planEditForm [type=submit]').click();
ok((await a.locator('#planEditMsg').textContent()).includes('5 minutes'), 'too short says so');
await a.fill('#planEditMins', '60'); await a.fill('#planEditAt', '08:00'); await a.locator('#planEditForm [type=submit]').click();
ok((await a.locator('#planEditMsg').textContent()).includes('has passed'), 'no reminder for a time that has passed');
await a.click('#planEditCancel');
await a.fill('#planText', 'Lunch'); await a.fill('#planAt', '13:00'); await a.selectOption('#planLen', '60'); await a.locator('#planAdd [type=submit]').click();
ok(await until(a, () => document.querySelector('#planList').textContent.includes('Lunch')), 'something at a set time');
p = await plan(a);
ok(p.includes('13:00 60 Lunch') && p.every(x => { const s = +x.slice(0, 2) * 60 + +x.slice(3, 5), e = s + +x.split(' ')[1]; return x.includes('Lunch') || e <= 780 || s >= 840; }), 'the others make room for it');
await a.click('#planGo'); await a.waitForTimeout(200);
p = await plan(a); ok(p.includes('13:00 60 Lunch') && p.includes('16:30 60 Call the bank'), 'planning again leaves fixed and pinned things alone');
await add(a, 'Late extra');
ok(await until(a, () => !document.querySelector('#planRestBox').hidden && document.querySelector('#planRest').textContent.includes('Late extra')), 'a new task shows under "Not in the plan"');
await a.locator('#planRest button').click(); ok(await until(a, () => document.querySelector('#planRestBox').hidden) && (await plan(a)).some(x => x.endsWith('Late extra')), 'and can be added');
await a.fill('#planTo', '10:00'); await a.locator('#planTo').blur(); await add(a, 'No room'); await a.click('#planGo');
ok(await toast(a, 'didn’t fit'), 'what doesn’t fit is said'); await a.fill('#planTo', '21:00'); await a.locator('#planTo').blur(); await a.click('#planGo'); await a.waitForTimeout(150);

console.log('\n▶ during the day');
await a.click('#planClose');
ok(/^Next, 9:35: /.test(await a.locator('#planNow').textContent()), 'the tasks page says what is next');
await a.clock.setFixedTime(NOW + 8 * 60000); await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
ok(/^▶ Now: .* until/.test(await a.locator('#planNow').textContent()) && await wide(a), 'and what is on now');
await a.screenshot({ path: path.join(shots, 'phone-android-plan-now.png') });
await a.click('#planNow');
ok(await a.locator('#planList .plan-row.now').count() === 1, 'marked in the plan');
await row(a, 'Call the bank').locator('.plan-tick').click();
ok(await until(a, () => [...document.querySelectorAll('#planList .plan-row')].find(r => r.textContent.includes('Call the bank')).classList.contains('done')), 'ticking it here ticks the task');
ok(await until(a, () => window.Hustl.state.alarms.filter(x => !x.deleted && !x.done_at).length === 1), 'and it won’t ring for it any more');
await row(a, 'Lunch').locator('.plan-main').click(); await a.click('#planEditRemove'); ok(await until(a, () => !document.querySelector('#planList').textContent.includes('Lunch')), 'taken off the plan');
await a.click('#planClear'); ok(await until(a, () => !document.querySelector('#planEmpty').hidden) && await a.evaluate(() => window.Hustl.state.tasks.filter(t => !t.deleted).length) === 7, 'clearing keeps the tasks');
await a.locator('.toast button', { hasText: 'Undo' }).click(); ok(await until(a, () => document.querySelector('#planEmpty').hidden), 'Undo brings it back');
await a.click('[data-plan-day="tomorrow"]'); ok(await a.locator('#planEmpty').isVisible(), 'tomorrow is its own day');
await a.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1); return window.Hustl.addTask('Exam', { day: window.Hustl.dayKey(d) }); });
await a.evaluate(() => window.Hustl.addTask('Walk', { daily: true }));
await a.click('#planGo'); ok(await until(a, () => document.querySelector('#planList').textContent.includes('9:00')) && await row(a, 'Exam').count() === 1 && await row(a, 'Walk').count() === 1 && await row(a, 'Report').count() === 0, 'planned from 9:00 with that day’s tasks and daily ones');
await a.click('#planAi'); ok(await toast(a, 'Sign in'), 'Hustl AI needs signing in; the planner doesn’t'); await a.click('#planClose');
await a.reload(); await a.evaluate(() => window.Hustl.ready);
ok((await plan(a)).length > 3, 'kept after reopening');

console.log('\n▶ two devices');
await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])'); await a.evaluate(() => window.HustlSync.syncNow());
const { page: b } = await device('tablet'); await b.clock.setFixedTime(NOW + 9 * 60000);
await signIn(b, 'akash'); await b.waitForSelector('#acctSignedIn:not([hidden])'); await b.evaluate(() => window.HustlSync.syncNow());
ok(await until(b, () => window.Hustl.planFor(window.Hustl.dayKey()).length > 3) && (await plan(b)).join('|') === (await plan(a)).join('|'), 'the plan is on the other device');
await b.click('.radio-key[data-screen="tasks"]'); await b.click('#planBtn'); await b.fill('#planText', 'Tea'); await b.fill('#planAt', '17:45'); await b.locator('#planAdd [type=submit]').click(); await b.evaluate(() => window.HustlSync.syncNow());
ok(await until(a, () => window.Hustl.planFor(window.Hustl.dayKey()).some(x => x.text === 'Tea')), 'and changes there arrive here');

console.log('\n▶ Hustl AI');
fake.ages = true; fake.db.ages.set([...fake.db.users.values()][0].id, 'adult');
const ids = await a.evaluate(() => Object.fromEntries(window.Hustl.state.tasks.map(t => [t.text, t.id])));
fake.ai = () => ({ json: { text: 'Here is your day.', actions: [{ name: 'plan_day', args: { day: '2026-11-18', blocks: [
  { task_id: ids.Report, start: '10:00', minutes: 60 }, { text: 'Coffee', start: '10:30', minutes: 15 }, { task_id: 'nope', start: '12:00', minutes: 30 }, { task_id: ids.Report, start: '14:00', minutes: 30 },
  { text: 'Night', start: '23:50', minutes: 60 }, { text: 'Bad', start: '99:99', minutes: 10 }] } }], remaining: 900 } });
await a.click('.radio-key[data-screen="tasks"]'); await a.click('#planBtn'); await a.click('#planAi');
ok(await until(a, () => [...document.querySelectorAll('.ai-card')].some(c => c.textContent.includes('Today’s plan: 2 lines, 10:00 to 11:15'))), '"Ask Hustl AI" sends the request and makes the plan');
ok((await plan(a)).filter(x => !x.includes('Call the bank')).join() === '10:00 60 Report,11:00 15 Coffee', 'only what makes sense: no unknown tasks, doubles, overlaps or past midnight');
const sent = fake.aiCalls.at(-1).body; ok(/Make a timed plan for the rest of today, between 09:00 and 21:00/.test(sent.messages.at(-1).text) && Array.isArray(sent.context.plan) && sent.context.plan.some(x => x.text === 'Tea'), 'it is told the hours and the plan so far');
await a.locator('.ai-card button', { hasText: 'Open the plan' }).click(); ok(await a.locator('#planDlg').isVisible() && await row(a, 'Coffee').count() === 1, '"Open the plan" opens it');
fake.ai = () => ({ json: { text: 'x', actions: [{ name: 'plan_day', args: { day: '2020-01-01', blocks: [{ text: 'x', start: '10:00', minutes: 10 }] } }] } }); await a.click('#planClose');
await a.evaluate(() => window.HustlAI.send('plan the past')); ok(await until(a, () => document.querySelector('#aiLog').textContent.includes('Couldn’t plan that day')), 'a day gone by is refused');

console.log('\n▶ an older database');
fake.no221 = true;
const { page: c } = await device('old'); await signIn(c, 'olduser'); await c.waitForSelector('#acctSignedIn:not([hidden])');
await add(c, 'Still works'); await c.click('.radio-key[data-screen="tasks"]'); await c.click('#planBtn'); await c.click('#planGo'); await c.evaluate(() => window.HustlSync.syncNow());
ok((await plan(c)).length === 1 && await until(c, () => document.querySelector('#onair').dataset.state === 'synced') && [...fake.db.tasks.values()].some(t => t.text === 'Still works'), 'plans stay on the device and everything else syncs');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
