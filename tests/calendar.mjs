// The calendar on a phone: dots, what a day shows, adding, moving between months, swipe, keys, going to an item, offline.
// Run: node tests/calendar.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const { ok, state } = checker();
const browser = await chromium.launch();
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const { page, ctx } = await makeDevice(browser, { name: 'phone', base, fake, errors, ...pixel, locale: 'en-GB', timezoneId: 'Asia/Kolkata', colorScheme: 'light' });
const until = (fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
await page.clock.install({ time: new Date('2026-11-10T10:00:00+05:30') }); await page.reload(); await page.evaluate(() => window.Hustl.ready);
await page.evaluate(async () => {
  const H = window.Hustl, at = s => new Date(s + '+05:30');
  await H.addTask('Today thing'); await H.addTask('Dentist', { day: '2026-11-20', tag: 'Health', steps: [{ t: 'Card' }, { t: 'Cash' }] }); await H.addTask('Daily water', { daily: true }); await H.addTask('Gym', { weekdays: 2 | 8 }); await H.addTask('<b>Trip</b>', { day: '2026-12-03' });
  await H.addAlarm('Call bank', at('2026-11-12T09:30:00')); await H.addAlarm('Pill', at('2026-11-10T20:00:00'), { repeat: 'day' }); await H.addAlarm('EMI', at('2026-11-30T09:00:00'), { repeat: 'month' });
  await H.addExpense({ amount: 250, category: 'food', note: 'Lunch', spent_on: '2026-11-05' }); await H.addRepeat({ kind: 'expense', amount: 8000, category: 'bills', note: 'Rent', every: 'month', starts_on: '2026-11-25' });
  H.state.log['2026-11-04'] = 3;
  H.render();
});
const cell = k => page.locator(`#calGrid [data-day="${k}"]`);
const dots = async k => (await cell(k).locator('.dot').evaluateAll(l => l.map(i => i.className.replace('dot d-', '')))).join();
const list = async () => (await page.locator('#calList li').allTextContents()).join(' | ');
const open = async () => { await page.click('#calendarBtn'); await page.waitForTimeout(150); };

console.log('\n▶ the month');
await open();
ok(await page.locator('#calDlg').isVisible() && await page.locator('#calMonth').textContent() === 'November 2026' && await page.locator('#calGrid [data-day]').count() === 30, '"Calendar" opens this month, 30 days');
ok(await page.evaluate(() => { const c = [...document.querySelector('#calGrid').children]; return c.findIndex(x => x.dataset.day === '2026-11-01') - 7; }) === 6, 'Monday first: 1 November is a Sunday');
ok(await page.evaluate(() => document.querySelector('#calDlg').scrollWidth <= innerWidth) && (await cell('2026-11-10').boundingBox()).width >= 44, 'fits the phone, with days big enough to tap');
ok((await cell('2026-11-10').getAttribute('class')).includes('today') && await cell('2026-11-10').getAttribute('aria-selected') === 'true', 'today is marked and chosen');
ok(await dots('2026-11-20') === 'task,rem' && await dots('2026-11-12') === 'rem' && await dots('2026-11-05') === 'money' && await dots('2026-11-25') === 'task,rem,money' , `dots for tasks, reminders and money (${await dots('2026-11-20')}; ${await dots('2026-11-12')}; ${await dots('2026-11-05')}; ${await dots('2026-11-25')})`);
ok(await dots('2026-11-13') === 'rem', 'a plain daily task gives no dot (it’s on every day)');
ok(await dots('2026-11-03') === '', 'nothing earlier → no dots');
await page.screenshot({ path: path.join(shots, 'phone-android-calendar.png') });

console.log('\n▶ a day');
ok((await list()).includes('Today thing') && (await list()).includes('Daily water') && (await list()).includes('Pill'), 'today: tasks, daily ones and reminders');
await cell('2026-11-20').click();
const d20 = await list();
ok(d20.includes('Dentist') && d20.includes('Health · 0/2 steps') && d20.includes('Pill') && !d20.includes('Gym') && (await page.locator('#calDay').textContent()).includes('20 November'), 'another day, with tag and steps');
await cell('2026-11-11').click(); ok((await list()).includes('Gym') && (await list()).includes('Mon, Wed'), 'weekly ones on their days (Wednesday)');
await cell('2026-11-12').click(); ok(/Call bank\s*0?9:30/.test(await list()), 'reminders with their time');
await cell('2026-11-25').click(); ok((await list()).includes('Rent') && (await list()).includes('₹8,000 · coming up'), 'bills still to come');
await cell('2026-11-05').click(); ok((await list()).includes('Lunch') && (await list()).includes('₹250') && await page.locator('#calAdd').isHidden(), 'the past: what was spent, and no adding');
await cell('2026-11-04').click(); ok((await list()).includes('3 tasks ticked off'), 'and how much was ticked off');
await cell('2026-11-02').click(); ok((await list()).includes('Nothing on this day'), 'an empty day says so');

console.log('\n▶ moving around');
await page.click('#calNext');
ok(await page.locator('#calMonth').textContent() === 'December 2026' && await page.locator('#calGrid [data-day]').count() === 31, 'next month');
ok(await dots('2026-12-30') === 'task,rem' && await dots('2026-12-25') === 'rem,money' , 'repeating things go on there');
await cell('2026-12-03').click();
ok((await list()).includes('<b>Trip</b>') && await page.locator('#calList b b').count() === 0, 'text is shown as text');
await cell('2026-12-30').click(); ok((await list()).includes('EMI'), 'a monthly reminder on its day');
await page.click('#calToday'); ok(await page.locator('#calMonth').textContent() === 'November 2026' && await cell('2026-11-10').getAttribute('aria-selected') === 'true', '"Today" comes back');
await page.click('#calPrev'); ok(await page.locator('#calMonth').textContent() === 'October 2026', 'previous month');
await page.click('#calToday'); await cell('2026-11-30').focus(); await cell('2026-11-30').click(); await page.keyboard.press('ArrowRight');
ok(await page.locator('#calMonth').textContent() === 'December 2026' && await page.evaluate(() => document.activeElement.dataset.day) === '2026-12-01', 'arrow keys, across months');
const box = await page.locator('#calGrid').boundingBox();
const cdp = await ctx.newCDPSession(page);
const swipe = async (x0, x1) => { const y = box.y + 150; await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] }); for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / 5, y }] }); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(200); };
await swipe(320, 80); ok(await page.locator('#calMonth').textContent() === 'January 2027', 'swipe left → next month');
await swipe(80, 320); ok(await page.locator('#calMonth').textContent() === 'December 2026', 'swipe right → back');

console.log('\n▶ adding and opening');
await page.click('#calToday'); await cell('2026-11-27').click();
ok((await page.getAttribute('#calText', 'placeholder')).includes('27 Nov'), 'add to the day you’re looking at');
await page.fill('#calText', 'Party'); await page.press('#calText', 'Enter');
ok(await until(() => window.Hustl.state.tasks.some(t => t.text === 'Party' && t.day === '2026-11-27')) && await until(() => document.querySelector('#calList').textContent.includes('Party')) && (await dots('2026-11-27')).startsWith('task'), 'it’s saved and shown at once');
await page.fill('#calText', '   '); await page.press('#calText', 'Enter');
ok(await page.locator('#calList', { hasText: 'Party' }).count() === 1, 'an empty one adds nothing');
await page.locator('#calList .sr-item', { hasText: 'Party' }).click();
ok(await until(() => !document.querySelector('#calDlg').open && !!document.querySelector('#taskList .task.found')), 'tap a task → the list, with it pointed out');
await open(); await cell('2026-11-12').click(); await page.locator('#calList .sr-item', { hasText: 'Call bank' }).click();
ok(await until(() => !!document.querySelector('#alarmList .alarm.found')), 'tap a reminder → there');
await open(); await cell('2026-11-05').click(); await page.locator('#calList .sr-item', { hasText: 'Lunch' }).click();
ok(await until(() => !document.querySelector('#screen-money').hidden && !!document.querySelector('#moneyList .ml-item.found')), 'tap an expense → Money');
await page.click('.radio-key[data-screen="tasks"]'); await page.waitForTimeout(300);
await ctx.setOffline(true); await open(); ok(await page.locator('#calGrid [data-day]').count() === 30, 'works offline'); await ctx.setOffline(false);
await page.evaluate(() => { for (let i = 0; i < 2000; i++) window.Hustl.state.expenses.push({ id: 'e' + i, amount: 1, category: 'food', note: '', spent_on: '2026-11-01', deleted: false, updated_at: '2026-11-01T00:00:00.000Z', synced: '2026-11-01T00:00:00.000Z' }); });
const ms = await page.evaluate(() => { const t = performance.now(); document.querySelector('#calNext').click(); document.querySelector('#calPrev').click(); return performance.now() - t; });
ok(ms < 600, `stays quick with a lot in it (${Math.round(ms)} ms)`);
await page.goBack(); await page.waitForTimeout(200);
ok(!(await page.locator('#calDlg').isVisible()), 'Back closes it');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
