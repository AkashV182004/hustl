// The Money tab (expense tracker) on a phone: adding, checks, totals in rupees, category breakdown, editing,
// deleting with Undo, the monthly budget, other months, saved on the device, synced to the account and to another
// device, and a database without the Money tables yet.
// Run: node tests/money.mjs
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
const until = (page, fn, arg, ms = 6000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const text = (page, sel) => page.locator(sel).textContent();
const pad = n => String(n).padStart(2, '0');
const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const now = new Date();
const today = day(now);
const lastMonthDay = day(new Date(now.getFullYear(), now.getMonth() - 1, 15));
const tomorrow = day(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
async function add(page, amount, cat, note = '', date = null) {
  await page.fill('#moneyAmount', String(amount));
  if (cat) await page.click(`.money-cat[data-cat="${cat}"]`);
  await page.fill('#moneyNote', note);
  await page.fill('#moneyDate', date || today);
  await page.click('#moneySave');
  await page.waitForTimeout(120);
}

const { page } = await device('phone', { colorScheme: 'light' });

console.log('\n▶ the Money tab');
ok(await page.locator('.radio-key').count() === 5 && await page.locator('.radio-key[data-screen="money"]').isVisible(), 'a "Money" button in the bottom menu (five buttons now)');
const fit = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1
  && [...document.querySelectorAll('.radio-key span')].every(s => s.scrollWidth <= s.parentElement.clientWidth + 1));
ok(fit, 'all five buttons and their labels fit the phone screen');
await page.click('.radio-key[data-screen="money"]');
ok(await page.locator('#screen-money').isVisible(), 'it opens the Money tab');
const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(now);
ok(await text(page, '#moneyMonth') === monthName && await text(page, '#moneyTotal') === '₹0', `starts on ${monthName} with ₹0 spent`);
ok(await page.locator('#moneyEmpty').isVisible() && await page.locator('#moneyNext').isDisabled(), 'says nothing is spent yet; no going into future months');
ok(await page.locator('#moneyDate').inputValue() === today && await page.locator('.money-cat[aria-checked="true"]').getAttribute('data-cat') === 'food', 'the date is today and Food is picked');
ok(await page.evaluate(() => document.querySelector('#moneyAmount').inputMode) === 'decimal', 'the phone shows the number keypad for the amount');

console.log('\n▶ adding');
await add(page, 250, null, 'Lunch');
ok(await text(page, '#moneyTotal') === '₹250' && await text(page, '#moneyToday') === '₹250' && await text(page, '#moneyCount') === '1', 'add ₹250 Lunch → this month ₹250, today ₹250');
ok(await until(page, () => [...document.querySelectorAll('.toast')].some(t => t.textContent.includes('Added ₹250 · Food'))), 'a toast confirms it');
ok((await page.locator('#moneyList .ml-item').allTextContents())[0].includes('Lunch') && await page.locator('#moneyList .ml-day').first().textContent().then(t => t.startsWith('Today')),
  'it shows under "Today" in the list');
ok(await page.locator('#moneyAmount').inputValue() === '' && await page.evaluate(() => document.activeElement.id) === 'moneyAmount', 'the form clears, ready for the next one');
await add(page, '1,250.50', 'groceries', 'Big shop');
ok(await text(page, '#moneyTotal') === '₹1,500.50', 'amounts with commas and paise work (₹1,500.50)');
await add(page, 125000, 'bills', 'Rent');
ok(await text(page, '#moneyTotal') === '₹1,26,500.50', 'Indian number format: ₹1,26,500.50');
ok(await text(page, '#moneyToday') === '₹1,26,501' && await page.evaluate(() => { const b = document.querySelector('#moneyToday'); return b.scrollWidth <= b.clientWidth + 1; }), 'the small boxes show whole rupees on one line (₹1,26,501)');
const cats = await page.locator('#moneyBreakdown .mb-name').allTextContents();
ok(cats.join('|') === '💡 Bills|🛒 Groceries|🍔 Food', 'by category, biggest first');
ok((await page.locator('#moneyBreakdown .mb-amt').first().textContent()) === '₹1,25,000 · 99%', 'with amount and share');
await page.screenshot({ path: path.join(shots, 'phone-android-money.png'), fullPage: true });

console.log('\n▶ checks');
const before = await page.evaluate(() => window.Hustl.state.expenses.length);
await add(page, '', null);
ok(await text(page, '#moneyMsg') === 'Enter how much you spent.', 'no amount → "Enter how much you spent."');
await add(page, '-40', null);
ok(await text(page, '#moneyMsg') === 'Enter how much you spent.', 'a negative amount is refused');
await add(page, 'abc', null);
ok(await text(page, '#moneyMsg') === 'Enter how much you spent.', 'letters are refused');
await add(page, '99999999', null);
ok(await text(page, '#moneyMsg') === 'That amount is too large.', 'a silly amount is refused');
await add(page, '50', null, '', tomorrow);
ok(await text(page, '#moneyMsg') === 'That date is in the future.', 'a future date is refused');
ok(await page.evaluate(() => window.Hustl.state.expenses.length) === before, 'and nothing was saved');
await add(page, '<img src=x onerror="window.__pwned=1">', null);
await add(page, '30', 'other', '<img src=x onerror="window.__pwned=1">');
ok(!(await page.evaluate(() => window.__pwned)) && (await page.locator('#moneyList .ml-txt b').allTextContents()).some(t => t.startsWith('<img')), 'a note is shown as text, never run');

console.log('\n▶ editing and deleting');
await page.locator('#moneyList .ml-edit', { hasText: 'Lunch' }).click();
ok(await text(page, '#moneyFormTitle') === 'Edit expense' && await page.locator('#moneyAmount').inputValue() === '250' && await page.locator('#moneyCancel').isVisible(), 'tap an expense → the form fills in to edit it');
await page.fill('#moneyAmount', '300');
await page.click('.money-cat[data-cat="fun"]');
await page.click('#moneySave');
await page.waitForTimeout(120);
ok((await page.locator('#moneyList .ml-item', { hasText: 'Lunch' }).textContent()).includes('₹300') && (await page.locator('#moneyList .ml-item', { hasText: 'Lunch' }).textContent()).includes('Fun')
  && await text(page, '#moneyFormTitle') === 'Add an expense', 'saving changes it (₹300, Fun) and the form goes back to adding');
const n = await page.locator('#moneyList .ml-item').count();
await page.locator('#moneyList .ml-item', { hasText: 'Big shop' }).locator('.ml-del').click();
ok(await until(page, n => document.querySelectorAll('#moneyList .ml-item').length === n - 1, n) && await text(page, '#moneyTotal') === '₹1,25,330', 'delete removes it from the list and the total');
await page.locator('.toast', { hasText: 'Deleted' }).getByRole('button', { name: 'Undo' }).click();
ok(await until(page, n => document.querySelectorAll('#moneyList .ml-item').length === n, n) && await text(page, '#moneyTotal') === '₹1,26,580.50', 'Undo brings it back');

console.log('\n▶ monthly budget');
await page.click('#moneyBudgetBtn');
ok(await page.locator('#budgetDlg').isVisible(), '"Set a monthly budget" asks how much');
await page.fill('#budgetAmount', 'lots');
await page.click('#budgetSave');
ok(await text(page, '#budgetMsg') === 'Enter an amount, or 0 for no budget.', 'it needs a number');
await page.fill('#budgetAmount', '2,00,000');
await page.click('#budgetSave');
await until(page, () => !document.querySelector('#budgetDlg').open);
ok(await page.locator('#moneyBar').isVisible() && await text(page, '#moneyBudgetLine') === '₹73,419.50 left of ₹2,00,000' && await page.locator('#moneyBar').getAttribute('data-state') === 'ok',
  'budget ₹2,00,000 → a bar and "₹73,419.50 left"');
await add(page, 40000, 'shopping', 'Phone');
ok(await page.locator('#moneyBar').getAttribute('data-state') === 'close' && (await text(page, '#moneyBudgetLine')).includes('getting close'), 'over 80% → "getting close"');
await add(page, 50000, 'transport', 'Flights');
ok(await page.locator('#moneyBar').getAttribute('data-state') === 'over' && (await text(page, '#moneyBudgetLine')).startsWith('₹16,580.50 over your ₹2,00,000 budget'), 'over the budget → says by how much');
await page.screenshot({ path: path.join(shots, 'phone-android-money-budget.png') });

console.log('\n▶ other months');
await add(page, 999, 'health', 'Dentist', lastMonthDay);
const lastName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(new Date(now.getFullYear(), now.getMonth() - 1, 1));
ok(await text(page, '#moneyMonth') === lastName && await text(page, '#moneyTotal') === '₹999' && await text(page, '#moneyTodayLabel') === 'Biggest day',
  `an expense for last month shows that month (${lastName}: ₹999)`);
ok(await page.locator('#moneyNext').isEnabled(), 'and you can go forward again');
await page.click('#moneyNext');
ok(await text(page, '#moneyMonth') === monthName && await text(page, '#moneyTotal') === '₹2,16,580.50', 'this month is unchanged');
await page.click('#moneyPrev'); await page.click('#moneyPrev');
ok(await page.locator('#moneyEmpty').isVisible() && await text(page, '#moneyTotal') === '₹0', 'an empty month says so');
await page.click('#moneyNext'); await page.click('#moneyNext');

console.log('\n▶ saved on the device');
await page.reload(); await page.evaluate(() => window.Hustl.ready);
await page.click('.radio-key[data-screen="money"]');
ok(await text(page, '#moneyTotal') === '₹2,16,580.50' && await page.locator('#moneyBar').isVisible(), 'everything is still there after reopening (works offline, no account needed)');

console.log('\n▶ synced to your account');
await signIn(page, 'akash');
await page.waitForSelector('#acctSignedIn:not([hidden])');
ok(await until(page, () => document.querySelector('#onair').dataset.state === 'synced'), 'synced');
await page.click('.radio-key[data-screen="money"]');
const mine = [...db.expenses.values()];
ok(mine.length === 7 && mine.every(r => r.user_id === mine[0].user_id) && mine.some(r => r.note === 'Dentist' && r.spent_on === lastMonthDay && r.amount === 999), 'all expenses are saved on the server (amount, category, note, day)');
ok([...db.budgets.values()][0].monthly === 200000, 'and the budget');
const { page: p2 } = await device('tablet', { colorScheme: 'dark' });
await signIn(p2, 'akash');
await p2.waitForSelector('#acctSignedIn:not([hidden])');
await p2.click('.radio-key[data-screen="money"]');
ok(await until(p2, () => document.querySelector('#moneyTotal').textContent === '₹2,16,580.50' && !document.querySelector('#moneyBar').hidden), 'another device shows the same spending and budget');
await p2.screenshot({ path: path.join(shots, 'phone-android-money-dark.png') });
await p2.locator('#moneyList .ml-item', { hasText: 'Flights' }).locator('.ml-del').click();
ok(await until(page, () => document.querySelector('#moneyTotal').textContent === '₹1,66,580.50', null, 8000), 'deleting on one device updates the other straight away');
await add(page, 120, 'transport', 'Auto');
ok(await until(p2, () => [...document.querySelectorAll('#moneyList .ml-item')].some(li => li.textContent.includes('Auto')), null, 8000), 'and adding too');
await p2.click('#moneyBudgetBtn'); await p2.fill('#budgetAmount', '0'); await p2.click('#budgetSave');
ok(await until(page, () => document.querySelector('#moneyBar').hidden, null, 8000), 'removing the budget on one device removes it on the other');

console.log('\n▶ a database without the Money tables yet');
fake.oldSchema = true;
const { page: p3 } = await device('old-db');
await signIn(p3, 'oldie');
await p3.waitForSelector('#acctSignedIn:not([hidden])');
await p3.click('.radio-key[data-screen="money"]');
await add(p3, 75, 'food', 'Chai');
ok(await text(p3, '#moneyTotal') === '₹75', 'the Money tab still works on the phone');
ok(await until(p3, () => document.querySelector('#onair').dataset.state === 'synced'), 'and the rest still syncs');
fake.oldSchema = false;

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
