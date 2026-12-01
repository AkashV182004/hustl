// Evening check-in, monthly report (and its picture), languages, the welcome tour, reporting a Hustl AI answer, the terms and
// delete pages, the manifest for app stores.   Run: node tests/more.mjs
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots, root } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch();
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1);   // (innerWidth grows along on a phone)
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const { page: a } = await device('akash');
console.log('\n▶ evening check-in');
await a.evaluate(async () => { const H = window.Hustl; await H.addTask('Call the bank'); await H.addTask('<b>Read</b>'); await H.addTask('Walk', { daily: true }); const t = await H.addTask('Done one'); await H.toggleTask(t.id); H.render(); });
await a.click('.radio-key[data-screen="settings"]'); ok(await a.locator('#eveRow').isHidden(), 'signed out: no notification to choose');
await a.click('#eveOpen');
ok((await a.locator('#eveHead').textContent()) === '1 task done today · 🔥 1' && await a.locator('#eveLeft li').count() === 3 && await a.locator('#eveLeft b').count() === 0 && await wide(a), 'what is done and what is left (only text)');
await a.screenshot({ path: path.join(shots, 'phone-android-evening.png') });
await a.getByRole('button', { name: 'Tick: Walk' }).click(); ok(await until(a, () => document.querySelectorAll('#eveLeft li').length === 2) && (await a.locator('#eveHead').textContent()).startsWith('2 tasks'), 'tick it here');
await a.getByRole('button', { name: 'Move to tomorrow: Call the bank' }).click(); ok(await until(a, d => window.Hustl.state.tasks.find(t => t.text === 'Call the bank').day === d, day(1)), 'or move it to tomorrow');
await a.locator('#eveForm [type=submit]').click(); ok(await a.locator('#eveMsg').textContent() === 'Enter how much you spent.', 'spending needs an amount');
await a.fill('#eveAmount', '250'); await a.selectOption('#eveCat', 'food'); await a.fill('#eveWhat', 'Dinner'); await a.locator('#eveForm [type=submit]').click();
ok(await until(a, () => document.querySelector('#eveSpent').textContent === '₹250 today, in 1 entry.'), 'today’s spending is added');
await a.evaluate(async () => { await window.Hustl.addTask('One more'); }); await a.click('#eveAll'); ok(await toast(a, 'Moved 2 to tomorrow') && (await a.locator('#eveNone').textContent()).includes('Well done'), 'the rest moves together');
await a.click('#evePlan'); ok(await until(a, () => document.querySelector('#planDlg').open && document.querySelector('[data-plan-day="tomorrow"]').getAttribute('aria-checked') === 'true'), 'and tomorrow can be planned'); await a.click('#planClose');
await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])'); await until(a, () => !document.querySelector('#eveRow').hidden);
await a.locator('#eveRow').click(); ok(await toast(a, 'Evening check-in on') && db.summary.values().next().value.evening === true && await a.inputValue('#eveTime') === '20:30', 'signed in: a notification each evening');
await a.fill('#eveTime', '21:15'); await a.locator('#eveTime').blur(); ok(await toast(a, 'Every day at 21:15') && db.summary.values().next().value.evening_at === '21:15:00', 'at the time you choose');
await a.evaluate(() => navigator.serviceWorker); await a.goto(base + '?go=evening#tasks'); await a.evaluate(() => window.Hustl.ready); ok(await until(a, () => document.querySelector('#eveDlg').open), 'tapping the notification opens it'); await a.click('#eveClose');
fake.no222 = true; const { page: o } = await device('old'); await signIn(o, 'olduser'); await o.waitForSelector('#acctSignedIn:not([hidden])'); await o.waitForTimeout(400); ok(await o.locator('#eveRow').isHidden() && await o.locator('#eveOpen').isVisible(), 'an older database: no notification, but the check-in works'); fake.no222 = false; await o.context().close();

console.log('\n▶ monthly report');
const { page: r, ctx } = await device('report', { acceptDownloads: true });
await r.clock.setFixedTime(new Date(2026, 10, 18, 12)); await r.reload(); await r.evaluate(() => window.Hustl.ready);
await r.locator('[data-report="tasks"]').click(); ok((await r.locator('#repBody').textContent()).includes('Nothing in this month yet') && await r.locator('#repShare').isDisabled(), 'an empty month says so');
await r.click('#repClose');
await r.evaluate(async () => {
  const H = window.Hustl, d = x => `2026-11-${String(x).padStart(2, '0')}`;
  for (const [x, n] of [[1, 2], [2, 1], [3, 4], [4, 1], [9, 1], [10, 6]]) H.state.log[d(x)] = n;
  H.state.log['2026-10-31'] = 9; await H.store.set('focusLog', { [d(3)]: 90, '2026-10-01': 500 });
  for (const [am, c, x] of [[500, 'food', d(2)], [250.5, 'food', d(5)], [1200, 'bills', d(6)], [900, 'fun', '2026-10-05'], [4000, 'shopping', '2026-10-28']]) await H.addMoney('expense', { amount: am, category: c, note: 'x', spent_on: x });
  await H.addIncome?.({ amount: 5000, category: 'salary', note: '', spent_on: d(1) }); await H.setBudget(3000);
  const g = await H.addGoal({ name: 'Bike', target: 9000 }); await H.moveGoal(g.goal.id, 700, d(7));
});
await r.reload(); await r.evaluate(() => window.Hustl.ready);
await r.evaluate(async () => { const H = window.Hustl; H.state.log = { '2026-11-01': 2, '2026-11-02': 1, '2026-11-03': 4, '2026-11-04': 1, '2026-11-09': 1, '2026-11-10': 6, '2026-10-31': 9 }; });
await r.locator('[data-report="tasks"]').click();
const body = await r.locator('#repBody').innerText();
ok(/Tasks done\s+15/.test(body) && /Active days\s+6 of 18/.test(body) && /Longest streak\s+4 days/.test(body) && /Focus time\s+1 h 30 min/.test(body), 'tasks, active days, longest streak, focus time');
ok(body.includes('Your busiest day was Tuesday 10: 6 tasks.') || /busiest day was .*10.*6 tasks/.test(body), 'the busiest day');
ok(/Spent\s+₹1,950.50\s+₹1,050.50 more than October by this day/.test(body) && /Budget\s+65% used\s+₹1,049.50 left/.test(body) && /Put in savings\s+₹/.test(body), 'spending against the same days of last month, the budget and savings');
ok(await r.locator('.rep-cats li').count() === 2 && (await r.locator('.rep-cats li').first().textContent()).includes('₹1,200'), 'the biggest categories');
ok(await r.locator('.rep-grid i:not(.out)').count() === 30 && await r.locator('.rep-grid i.future').count() === 12 && await wide(r), 'every day of the month; it fits');
await r.screenshot({ path: path.join(shots, 'phone-android-report.png') });
for (const money of [false, true]) {
  if (money) await r.check('#repMoney');
  const [dl] = await Promise.all([r.waitForEvent('download'), r.click('#repShare')]);
  const f = path.join(shots, `report-picture${money ? '-money' : ''}.png`); await dl.saveAs(f);
  const b = fs.readFileSync(f); ok(dl.suggestedFilename() === 'hustl-2026-11.png' && b.slice(1, 4).toString() === 'PNG' && b.length > 20000, `a picture ${money ? 'with' : 'without'} money`);
}
await r.click('#repPrev'); ok((await r.locator('#repMonth').textContent()) === 'October 2026' && /Tasks done\s+9/.test(await r.locator('#repBody').innerText()), 'earlier months');
await r.click('#repNext'); ok(await r.locator('#repNext').isDisabled(), 'never the future'); await r.click('#repClose');
await r.click('.radio-key[data-screen="money"]'); await r.locator('[data-report="money"]').click(); ok(await r.locator('#reportMonthDlg').isVisible(), 'from Money too'); await r.click('#repClose');
await r.clock.setFixedTime(new Date(2026, 11, 2, 12)); await r.reload(); await r.evaluate(() => window.Hustl.ready); ok(await until(r, () => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes('November report is ready')), null, 9000), 'at the start of a month, last month’s is announced');
await ctx.close();

console.log('\n▶ languages');
const { page: l } = await device('tamil');
await l.evaluate(async () => { const H = window.Hustl; await H.addTask('Settings'); await H.addTask('Money', { priority: true }); H.render(); });
await l.click('.radio-key[data-screen="settings"]'); await Promise.all([l.waitForNavigation(), l.selectOption('#langSelect', 'ta')]); await l.evaluate(() => window.Hustl.ready);
ok(await until(l, () => document.querySelector('.radio-key[data-screen="tasks"] span').textContent === 'பணிகள்') && await l.getAttribute('html', 'lang') === 'ta', 'Tamil: the app changes');
ok((await l.locator('#taskList .task-text').first().textContent()).startsWith('Settings') && (await l.locator('#prioList .task-text').first().textContent()).startsWith('Money'), 'what you wrote is never translated');
ok(await l.locator('#taskInput').getAttribute('placeholder') === 'ஒரு பணியை எழுதுங்கள்…' && (await l.locator('#calendarBtn').textContent()) === '📅 காலண்டர்' && (await l.locator('#leftCount').textContent()) === '2 பணிகள் மீதம்', 'boxes, buttons with pictures and counts too');
ok(await l.locator('#jMonth').textContent().then(t => /[஀-௿]/.test(t)), 'and dates');
ok(await wide(l), 'it fits'); await l.evaluate(() => scrollTo(0, 0)); await l.screenshot({ path: path.join(shots, 'phone-android-tamil.png') });
for (const sc of ['chats', 'ai', 'money', 'settings']) { await l.click(`.radio-key[data-screen="${sc}"]`); ok(await wide(l), `${sc} fits`); }
await l.screenshot({ path: path.join(shots, 'phone-android-tamil-settings.png') });
for (const [code, word] of [['hi', 'काम'], ['te', 'పనులు']]) { await Promise.all([l.waitForNavigation(), l.selectOption('#langSelect', code)]); await l.evaluate(() => window.Hustl.ready); ok(await until(l, w => document.querySelector('.radio-key[data-screen="tasks"] span').textContent === w, word) && await wide(l), `${code} works and fits`); await l.click('.radio-key[data-screen="money"]'); ok(await wide(l), 'Money too'); await l.click('.radio-key[data-screen="settings"]'); }
await signIn(l, 'ravi'); await l.waitForSelector('#acctSignedIn:not([hidden])'); fake.ai = () => ({ json: { text: 'నమస్తే', actions: [] } }); await l.click('.radio-key[data-screen="ai"]'); await l.fill('#aiText', 'hello'); await l.click('#aiSend'); await until(l, () => document.querySelector('#aiLog').textContent.includes('నమస్తే')); ok(fake.aiCalls.at(-1).body.context.language === 'Telugu', 'Hustl AI is told the language');
await l.click('.radio-key[data-screen="settings"]'); await Promise.all([l.waitForNavigation(), l.selectOption('#langSelect', 'en')]); await l.evaluate(() => window.Hustl.ready); ok(await l.locator('.radio-key[data-screen="tasks"] span').textContent() === 'Tasks', 'back to English');
const dicts = ['ta', 'hi', 'te'].map(x => JSON.parse(fs.readFileSync(path.join(root, 'lang', x + '.json'), 'utf8')));
ok(dicts.every(d => Object.keys(d).join() === Object.keys(dicts[0]).join()) && dicts.every(d => Object.entries(d).every(([k, v]) => v && (k.match(/\{\d\}/g) || []).sort().join() === (v.match(/\{\d\}/g) || []).sort().join())), 'the word lists are complete, with the same blanks');

console.log('\n▶ welcome tour');
const { page: t } = await device('new', { newcomer: true });
ok(await t.locator('#tourCard').isVisible(), 'offered to a newcomer'); await t.click('#tourGo'); await until(t, () => document.querySelector('#tourCount').textContent);
const steps = await t.evaluate(() => window.HustlTour.steps.length); let seen = 0;
for (let i = 0; i < steps; i++) {
  const st = await t.evaluate(() => { const b = document.querySelector('#tourBox').getBoundingClientRect(), h = document.querySelector('#tourHole'), r = h.hidden ? null : h.getBoundingClientRect(); return { in: b.top >= 0 && b.bottom <= innerHeight + 1 && b.left >= 0 && b.right <= innerWidth + 1, hole: r ? r.width > 20 && r.height > 18 && r.top >= 0 && r.bottom <= innerHeight + 1 : true, has: !h.hidden }; });
  if (!st.in || !st.hole) console.log('   step', i, st);
  seen += st.in && st.hole ? 1 : 0;
  if (i === 2) await t.screenshot({ path: path.join(shots, 'phone-android-tour.png') });
  if (i === 7) await t.screenshot({ path: path.join(shots, 'phone-android-tour-ai.png') });
  await t.click('#tourNext');
}
ok(seen === steps && await t.locator('#tourDlg').isHidden(), `all ${steps} steps show their place, on the screen`);
await t.reload(); await t.evaluate(() => window.Hustl.ready); ok(await t.locator('#tourCard').isHidden(), 'offered once');
await t.click('.radio-key[data-screen="settings"]'); await t.click('#tourAgain'); ok(await until(t, () => document.querySelector('#tourDlg').open && !document.querySelector('#screen-tasks').hidden), 'again from Settings'); await t.click('#tourNext'); await t.click('#tourBack'); ok((await t.locator('#tourCount').textContent()) === `1 / ${steps}`, 'back and forth'); await t.click('#tourSkip'); ok(await t.locator('#tourDlg').isHidden(), 'skip');

console.log('\n▶ reporting an answer');
fake.ai = () => ({ json: { text: 'Something bad', actions: [] } });
await a.click('.radio-key[data-screen="ai"]'); await a.fill('#aiText', 'my question'); await a.click('#aiSend'); await until(a, () => document.querySelector('#aiLog').textContent.includes('Something bad'));
await a.locator('.ai-flag[aria-label="Report this answer"]').click(); await a.locator('#aiFlagForm [type=submit]').click(); ok(await a.locator('#aiFlagMsg').textContent() === 'Choose what’s wrong.', 'needs a reason');
await a.check('#aiFlagForm input[value="harmful"]'); await a.screenshot({ path: path.join(shots, 'phone-android-ai-flag.png') }); await a.locator('#aiFlagForm [type=submit]').click(); ok(await toast(a, 'Report sent') && db.ai_reports[0].p_question === 'my question' && db.ai_reports[0].p_answer === 'Something bad', 'sent with the question');
fake.notify = true; db.admins.add([...db.users.values()].find(u => u.username === 'akash').id); await a.reload(); await a.evaluate(() => window.Hustl.ready); await a.click('.radio-key[data-screen="settings"]');
ok(await until(a, () => document.querySelector('#reportsList').textContent.includes('Hustl AI answer: harmful')) && await a.locator('#reportsCount').textContent() === '(1)', 'an admin sees it'); await a.locator('#reportsList button', { hasText: 'Dealt with' }).click(); ok(await until(a, () => document.querySelector('#reportsNone') && !document.querySelector('#reportsNone').hidden), 'and marks it done');

console.log('\n▶ pages and stores');
for (const [f, words] of [['terms.html', 'Chat rules'], ['delete.html', 'Delete your Hustl account'], ['privacy.html', 'privacy']]) { const { page: x } = await device(f); await x.goto(base + f); ok((await x.locator('body').innerText()).toLowerCase().includes(words.toLowerCase()) && await wide(x), `${f} opens and fits`); await x.context().close(); }
const man = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
ok(man.screenshots?.length >= 4 && man.screenshots.every(x => fs.existsSync(path.join(root, x.src))) && man.lang === 'en', 'the manifest has screenshots for the install page');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
