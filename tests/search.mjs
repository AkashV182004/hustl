// Search on a phone: every kind of result, going to it, accents and several words, safe text, offline, big lists.
// Run: node tests/search.mjs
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
const { page, ctx } = await device('phone', { colorScheme: 'light' });
const search = async q => { if (!(await page.locator('#searchDlg').isVisible())) await page.click('#searchBtn'); await page.fill('#searchInput', q); await page.waitForTimeout(220); };
const groups = () => page.locator('#searchOut h4').allTextContents();
const items = () => page.locator('#searchOut .sr-item').allTextContents();
const open = async t => { await page.locator('#searchOut .sr-item', { hasText: t }).first().click(); await page.waitForTimeout(500); };
const found = sel => until(page, s => !!document.querySelector(s + '.found'), sel, 2500);
const pad = n => String(n).padStart(2, '0');
const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const lastMonth = day(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 12));

await signIn(page, 'akash'); await page.waitForSelector('#acctSignedIn:not([hidden])');
const me = [...fake.db.users.values()][0].id;
const maya = fake.addPerson();
fake.db.profiles.get(maya).display_name = 'Maya Café';
fake.db.follows.push({ follower_id: me, followee_id: maya }, { follower_id: maya, followee_id: me });
await page.evaluate(async ([lm]) => {
  const H = window.Hustl, later = new Date(Date.now() + 9 * 864e5);
  await H.addTask('Buy coffee beans'); await H.addTask('Coffee with Sam', { day: H.dayKey(later) }); await H.addTask('Coffee descale', { weekdays: 127 & ~(1 << new Date().getDay()) });
  const done = await H.addTask('Coffee mug wash'); await H.toggleTask(done.id);
  const gone = await H.addTask('Coffee deleted'); await H.deleteTask(gone.id);
  await H.addTask('Pay the <b>coffee</b> bill'); await H.addTask('Crème brûlée recipe');
  await H.addAlarm('Coffee machine service', new Date(Date.now() + 36e5));
  await H.setNote('notes', 'Try the new coffee place\nUnrelated line');
  await H.addExpense({ amount: 250, category: 'food', note: 'Coffee and cake' }); await H.addExpense({ amount: 1499.5, category: 'shopping', note: 'Headphones', spent_on: lm }); await H.addExpense({ amount: 60, category: 'transport' });
  H.render();
}, [lastMonth]);

console.log('\n▶ finding things');
ok(await page.locator('#searchBtn').isVisible() && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'a search button at the top, and everything still fits');
const size = await page.locator('#searchBtn').boundingBox();
ok(size.width >= 44 && size.height >= 44, 'big enough to tap');
await page.click('#searchBtn');
ok(await page.locator('#searchDlg').isVisible() && await page.evaluate(() => document.activeElement.id) === 'searchInput', 'opens full screen, ready to type');
await search('coffee');
ok((await groups()).join() === 'Tasks (5),Reminders (1),Notes (1),Spending (1)', `results by kind (${(await groups()).join(', ')})`);
const all = (await items()).join(' | ');
ok(all.includes('Buy coffee beans') && all.includes('Coffee with Sam') && all.includes('Coffee descale') && all.includes('Coffee mug wash') && !all.includes('deleted') && !all.includes('Unrelated'), 'today, later, weekly and done tasks; nothing deleted or unrelated');
ok(await page.locator('#searchOut mark').first().textContent().then(t => t.toLowerCase()) === 'coffee', 'the match is highlighted');
ok(all.includes('<b>coffee</b>') && await page.locator('#searchOut b b').count() === 0, 'text is shown as text, never as HTML');
await page.screenshot({ path: path.join(shots, 'phone-android-search.png') });
await search('COFFEE sam');
ok((await items()).length === 1 && (await items())[0].includes('Coffee with Sam'), 'several words narrow it down, any case');
await search('creme brulee');
ok((await items()).length === 1 && (await items())[0].includes('Crème brûlée'), 'accents don’t matter');
await search('1499.5');
ok((await items()).length === 1 && (await items())[0].includes('Headphones') && (await items())[0].includes('₹1,499.50'), 'spending by amount');
await search('travel');
ok((await items()).some(t => t.includes('₹60')), 'and by category');
await search('zzzz');
ok((await page.locator('#searchOut').textContent()).includes('Nothing found for “zzzz”'), 'nothing found → says so');
await search('');
ok((await page.locator('#searchOut').textContent()).includes('Find a task'), 'empty → a hint');

console.log('\n▶ going to a result');
await search('beans'); await open('Buy coffee beans');
ok(!(await page.locator('#searchDlg').isVisible()) && await page.locator('#screen-tasks').isVisible() && await found('#taskList .task'), 'a task: the list, with it pointed out');
await search('sam'); await open('Coffee with Sam');
ok(await page.getAttribute('.ftab[data-filter="later"]', 'aria-selected') === 'true' && await found('#taskList .task'), 'a planned one: under Later');
await search('mug'); await open('Coffee mug wash');
ok(await page.getAttribute('.ftab[data-filter="all"]', 'aria-selected') === 'true' && await found('#taskList .task'), 'a finished one: under All');
await search('service'); await open('Coffee machine service');
ok(await found('#alarmList .alarm'), 'a reminder');
await search('place'); await open('Try the new coffee place');
ok(await found('#notesText'), 'a note');
await search('headphones'); await open('Headphones');
ok(await page.locator('#screen-money').isVisible() && await found('#moneyList .ml-item') && await page.evaluate(() => window.HustlMoney.view) === lastMonth.slice(0, 7), 'an expense: Money, in its own month');

for (const from of ['settings', 'ai', 'chats', 'money', 'tasks']) {
  await page.click(`.radio-key[data-screen="${from}"]`); await page.waitForTimeout(200);
  await search('beans'); await open('Buy coffee beans');
  const inView = await page.evaluate(() => { const r = document.querySelector('#taskList .task.found')?.getBoundingClientRect(); return !!r && r.top > 0 && r.bottom < innerHeight; });
  await page.waitForTimeout(900);
  const still = await page.evaluate(() => { const r = [...document.querySelectorAll('#taskList .task')].find(l => l.textContent.includes('beans')).getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; });
  ok(await page.locator('#screen-tasks').isVisible() && still, `from ${from}: lands on the task and stays there${inView ? '' : ' (smooth scroll)'}`);
}
await page.click('.radio-key[data-screen="settings"]'); await page.waitForTimeout(150);
await search('headphones'); await open('Headphones'); await page.waitForTimeout(400);
ok(await page.locator('#screen-money').isVisible(), 'from Settings to an expense');
await page.goBack(); await page.waitForTimeout(300);
ok(await page.locator('#screen-tasks').isVisible(), 'Back then returns to the list');

console.log('\n▶ chats and Hustl AI');
ok(!!maya, '(a friend to chat with)');
await page.evaluate(() => window.HustlChat.refresh && window.HustlChat.refresh());
await until(page, () => window.HustlChat.people.length > 0);
await search('cafe');
ok((await items()).some(t => t.includes('Maya Café')), 'people by name');
fake.ai = () => ({ json: { text: 'The capital of Peru is Lima.', actions: [] } });
await page.click('#searchClose');
await page.click('.radio-key[data-screen="ai"]'); await page.fill('#aiText', 'Capital of Peru?'); await page.click('#aiSend');
await until(page, () => window.HustlAI.log.length === 2);
await search('lima'); ok((await groups()).join() === 'Hustl AI (1)', 'what Hustl AI said');
await open('Lima');
ok(await page.locator('#screen-ai').isVisible(), 'opens the chat with it');

console.log('\n▶ offline, big lists, closing');
await ctx.setOffline(true);
await search('headphones');
ok((await items()).length === 1, 'works offline');
await ctx.setOffline(false);
await page.evaluate(() => { for (let i = 0; i < 3000; i++) window.Hustl.state.expenses.push({ id: 'x' + i, amount: 10, category: 'food', note: 'Samosa ' + i, spent_on: '2026-01-01', deleted: false, updated_at: '2026-01-01T00:00:00.000Z', synced: '2026-01-01T00:00:00.000Z' }); });
const ms = await page.evaluate(() => { document.querySelector('#searchInput').value = 'samosa'; const t = performance.now(); window.HustlSearch.run(); return performance.now() - t; });
ok(ms < 400 && (await items()).length === 20 && (await page.locator('#searchOut').textContent()).includes('And 2980 more'), `3,000 expenses searched in ${Math.round(ms)} ms, first 20 shown`);
await page.keyboard.press('Escape');
ok(!(await page.locator('#searchDlg').isVisible()), 'Back / Esc closes it');

const { page: desk } = await device('desktop', { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false, colorScheme: 'dark' });
await desk.keyboard.press('Control+k');
ok(await desk.locator('#searchDlg').isVisible(), 'on a computer: Ctrl+K');
await desk.screenshot({ path: path.join(shots, 'desktop-dark-search.png') });

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
