// Steps inside a task, dragging tasks into your own order, and tags, on a phone: adding, ticking, repeating tasks,
// touch / keyboard moves, filters, "#tag", sync, older devices and databases, backup, safe text.
// Run: node tests/tasks.mjs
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
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const row = (page, t) => page.locator('#taskList .task, #prioList .task').filter({ hasText: t });
const names = (page, ul = '#taskList') => page.evaluate(u => [...document.querySelectorAll(u + ' .task-text > span:first-child')].map(s => s.textContent), ul);
const add = async (page, t) => { await page.fill('#taskInput', t); await page.press('#taskInput', 'Enter'); await until(page, x => window.Hustl.state.tasks.some(k => k.text === x), t.replace(/\s#\w+$/, '')); };
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const openEdit = async (page, t) => { await row(page, t).locator('.task-text').click(); await page.waitForTimeout(200); };
const save = async page => { await page.click('#taskEditSave'); await until(page, () => !document.querySelector('#taskEditDlg').open); await page.waitForTimeout(250); };

const { page } = await device('phone', { colorScheme: 'light' });
await page.clock.install({ time: new Date(2026, 10, 6, 10, 0, 0) }); await page.reload(); await page.evaluate(() => window.Hustl.ready);

console.log('\n▶ steps');
await add(page, 'Clean room');
await openEdit(page, 'Clean room');
for (const s of ['Dust', 'Vacuum']) { await page.fill('#taskEditNewStep', s); await page.press('#taskEditNewStep', 'Enter'); }
ok(await page.locator('#taskEditSteps li').count() === 2 && await page.locator('#taskEditDlg').isVisible(), 'steps are added in the edit box (Enter adds another, it doesn’t close)');
await page.fill('#taskEditNewStep', '<img src=x onerror="window.__p=1">');
await page.evaluate(() => document.querySelector('#taskEditDlg').scrollTo(0, 400)); await page.waitForTimeout(100);
await page.screenshot({ path: path.join(shots, 'phone-android-steps-edit.png') });
await save(page);
ok(await row(page, 'Clean room').locator('.steps-head').textContent() === '▸ 0/3 steps', 'one typed but not added yet is kept too; the task shows 0/3 steps');
await row(page, 'Clean room').locator('.steps-head').click();
ok(await row(page, 'Clean room').locator('.step-check').count() === 3 && !(await page.evaluate(() => window.__p)) && await row(page, 'Clean room').locator('img').count() === 0, 'tap to unfold them (text, never run)');
ok(await wide(page), 'fits the phone');
await row(page, 'Clean room').locator('label', { hasText: 'Dust' }).click(); await page.waitForTimeout(150);
ok((await row(page, 'Clean room').locator('.steps-head').textContent()).includes('1/3') && await page.evaluate(() => window.Hustl.state.tasks[0].subtasks[0].d) === '2026-11-06', 'ticking one counts');
ok(!(await page.evaluate(() => !!window.Hustl.state.tasks[0].done_at)) && await page.locator('#taskEditDlg').isHidden(), 'without ticking the task or opening it');
await page.screenshot({ path: path.join(shots, 'phone-android-steps.png') });
for (const l of ['Vacuum', '<img']) { await row(page, 'Clean room').locator('label', { hasText: l }).click(); await page.waitForTimeout(150); }
ok(await toast(page, 'All steps done'), 'all ticked → offers to tick the task');
await page.locator('.toast', { hasText: 'All steps done' }).getByRole('button', { name: 'Tick the task' }).click();
ok(await until(page, () => !!window.Hustl.state.tasks.find(t => t.text === 'Clean room').done_at), 'and does');
await page.evaluate(async () => { const H = window.Hustl; await H.addTask('Workout', { daily: true, steps: [{ t: 'Squats' }, { t: 'Plank' }] }); H.render(); });
await row(page, 'Workout').locator('.steps-head').click(); await row(page, 'Workout').locator('label', { hasText: 'Squats' }).click(); await page.waitForTimeout(150);
await page.clock.fastForward('24:00:00');
ok(await until(page, () => [...document.querySelectorAll('.task')].some(l => l.textContent.includes('Workout') && l.textContent.includes('0/2 steps'))), 'a daily task’s steps start again the next day');
await openEdit(page, 'Workout');
await page.locator('#taskEditSteps li').first().getByRole('button').click();
await page.locator('#taskEditSteps input').first().fill('Plank 60 seconds'); await save(page);
ok(await page.evaluate(() => JSON.stringify(window.Hustl.state.tasks.find(t => t.text === 'Workout').subtasks.map(s => s.t))) === '["Plank 60 seconds"]', 'steps can be changed and removed');
await openEdit(page, 'Workout');
await page.evaluate(() => { const i = document.querySelector('#taskEditNewStep'), b = document.querySelector('#taskEditAddStep'); for (let k = 0; k < 30; k++) { i.value = 'S' + k; b.click(); } });
ok(await page.locator('#taskEditSteps li').count() === 20 && await page.locator('#taskEditNewStep').isHidden(), 'at most 20');
await page.click('#taskEditCancel'); await page.waitForTimeout(150);
ok(await page.evaluate(() => window.Hustl.state.tasks.find(t => t.text === 'Workout').subtasks.length) === 1, 'Cancel changes nothing');

console.log('\n▶ tags');
ok(await page.locator('#tagRow').isHidden(), 'no tags yet → no filter row');
await add(page, 'Read chapter 3 #study');
ok(await page.evaluate(() => window.Hustl.state.tasks.find(t => t.text === 'Read chapter 3').tag) === 'Study' && await row(page, 'Read chapter 3').locator('.tag-chip').textContent() === 'Study', '"#study" at the end tags it Study');
await add(page, 'Issue #42 is open'); await page.evaluate(() => window.Hustl.addTask('C# homework'));
ok(await page.evaluate(() => window.Hustl.state.tasks.some(t => t.text === 'Issue #42 is open' && !t.tag) && window.Hustl.state.tasks.some(t => t.text === 'C# homework' && !t.tag)), 'other uses of # are left alone');
await openEdit(page, 'Issue #42'); await page.locator('#taskEditTags').getByRole('button', { name: 'Work', exact: true }).click(); await save(page);
await openEdit(page, 'Clean').catch(() => {}); if (await page.locator('#taskEditDlg').isVisible()) { await page.click('#taskEditCancel'); await page.waitForTimeout(150); }
await openEdit(page, 'Workout'); await page.fill('#taskEditNewTag', '  STUDY '); await save(page);
ok(await page.evaluate(() => window.Hustl.state.tasks.find(t => t.text === 'Workout').tag) === 'Study', 'the same tag in other letters is the same tag');
await add(page, 'வீட்டுப்பாடம் #தமிழ்');
ok(await page.evaluate(() => window.Hustl.state.tasks.some(t => t.tag === 'தமிழ்')), 'tags work in Tamil too');
ok((await page.locator('#tagRow .tag-btn').allTextContents()).join() === 'All,Study,தமிழ்,Work' || (await page.locator('#tagRow .tag-btn').count()) === 4, 'a filter row appears');
const cols = await page.evaluate(() => [...document.querySelectorAll('.tag-chip')].map(c => [c.textContent, getComputedStyle(c).backgroundColor, getComputedStyle(c).backgroundImage]));
ok(new Set(cols.map(c => c[0] + c[1])).size === new Set(cols.map(c => c[0])).size && new Set(cols.map(c => c[1])).size === 3 && cols.every(c => c[2] === 'none'), 'each tag has its own colour');
await page.locator('#tagRow').getByRole('button', { name: 'Study', exact: true }).click();
ok((await names(page)).sort().join() === 'Read chapter 3,Workout', 'tap Study → only those');
ok(await wide(page), 'it all fits');
await page.screenshot({ path: path.join(shots, 'phone-android-tags.png') });
await add(page, 'Buy milk');
ok(await until(page, () => { const l = [...document.querySelectorAll('#taskList .task-text > span:first-child')].map(s => s.textContent); return l.includes('Buy milk') && l.length > 2; }), 'adding something else shows everything again');
await page.locator('#tagRow').getByRole('button', { name: 'Work', exact: true }).click();
await openEdit(page, 'Issue #42'); await page.locator('#taskEditTags').getByRole('button', { name: 'None', exact: true }).click(); await save(page);
ok(await page.locator('#tagRow').getByRole('button', { name: 'Work', exact: true }).count() === 0 && (await names(page)).includes('Buy milk'), 'when its last task loses the tag, the filter goes back to All');

console.log('\n▶ your own order');
const { page: o } = await device('order', { colorScheme: 'light' });
for (const t of ['One', 'Two', 'Three', 'Four']) await add(o, t);
ok(await until(o, () => [...document.querySelectorAll('#taskList .task-text > span:first-child')].map(s => s.textContent).join() === 'Four,Three,Two,One'), 'newest first, as before');
await o.click('#reorderBtn');
ok(await o.locator('#taskList .task-grip').count() === 4 && await row(o, 'One').locator('.task-del').isHidden() && await wide(o), '"Reorder" shows handles');
const g = await row(o, 'One').locator('.task-grip').boundingBox();
ok(g.width >= 44 && g.height >= 40, 'big enough to grab');
await row(o, 'One').scrollIntoViewIfNeeded(); await o.waitForTimeout(200);
await o.screenshot({ path: path.join(shots, 'phone-android-reorder.png') });
// touch drag: One up to the second place
const drag = async (t, over, after = false) => {
  await until(o, () => !document.querySelector('.toast'));
  await row(o, t).evaluate(e => e.scrollIntoView({ block: 'center' })); await o.waitForTimeout(150);
  const a = await row(o, t).locator('.task-grip').boundingBox(), b = await row(o, over).boundingBox();
  const x = a.x + a.width / 2, y0 = a.y + a.height / 2, y1 = after ? b.y + b.height - 4 : b.y + 4;
  const cdp = await o.context().newCDPSession(o);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * i / 8 }] }); await o.waitForTimeout(25); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await o.waitForTimeout(350);
};
await drag('One', 'Three');
ok((await names(o)).join() === 'Four,One,Three,Two', `dragging with a finger moves it (${(await names(o)).join()})`);
await drag('Four', 'Two', true);
ok((await names(o)).join() === 'One,Three,Two,Four', `down to the end too (${(await names(o)).join()})`);
await row(o, 'Two').locator('.task-grip').focus(); await o.keyboard.press('ArrowUp'); await o.waitForTimeout(250); await o.keyboard.press('ArrowUp'); await o.waitForTimeout(250);
ok((await names(o)).join() === 'Two,One,Three,Four' && await o.evaluate(() => document.activeElement.className) === 'task-grip', 'arrow keys move it as well');
await o.evaluate(() => { const li = document.querySelector('#taskList .task'); const grip = li.querySelector('.task-grip'); grip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, clientX: 10, clientY: 10 })); window.Hustl.render(); window.__same = document.querySelector('#taskList .task') === li; window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 9 })); });
ok(await o.evaluate(() => window.__same), 'a refresh in the middle of a drag waits');
await o.click('#reorderBtn');
ok(await o.locator('.task-grip').count() === 0, '"Finish" puts the handles away');
await o.reload(); await o.evaluate(() => window.Hustl.ready);
ok((await names(o)).join() === 'Two,One,Three,Four', 'the order is kept');
await add(o, 'Brand new');
ok((await names(o))[0] === 'Brand new', 'new tasks still go on top');
for (let i = 0; i < 60; i++) await o.evaluate(() => { const l = window.Hustl.state.tasks.filter(t => !t.deleted); return window.Hustl.moveTask(l[2].id, l[0].id, l[1].id); });
ok(await o.evaluate(() => { const l = window.Hustl.state.tasks.filter(t => !t.deleted).map(window.Hustl.order); return l.every((v, i) => !i || v > l[i - 1]); }), 'moved over and over, every task still has its own place');
await o.evaluate(async () => { const H = window.Hustl; for (const t of ['P1', 'P2', 'P3']) await H.addTask(t, { priority: true }); H.render(); });
await o.click('#reorderBtn'); await drag('P1', 'P3');
ok((await names(o, '#prioList')).join() === 'P1,P3,P2', 'top priorities can be ordered too');
await o.click('.ftab[data-filter="done"]');
ok(await o.locator('#reorderBtn').isHidden(), 'not offered for Done or Later');

console.log('\n▶ synced');
await signIn(o, 'akash'); await o.waitForSelector('#acctSignedIn:not([hidden])');
await o.evaluate(() => window.Hustl.editTask(window.Hustl.state.tasks.find(t => t.text === 'Two').id, { text: 'Two', steps: [{ t: 'a' }, { t: 'b' }], tag: 'Home' }));
ok(await until(o, () => window.HustlSync.pending === 0 && document.querySelector('#onair').dataset.state === 'synced'), 'synced');
const srv = [...db.tasks.values()].find(t => t.text === 'Two');
ok(srv.tag === 'Home' && srv.subtasks.length === 2 && typeof srv.pos === 'number', 'steps, tag and place are saved on the server');
const { page: p2 } = await device('tablet');
await signIn(p2, 'akash'); await p2.waitForSelector('#acctSignedIn:not([hidden])'); await p2.click('.radio-key[data-screen="tasks"]');
const same = await o.evaluate(() => window.Hustl.state.tasks.filter(t => !t.deleted).map(t => t.text).join());
ok(await until(p2, s => window.Hustl.state.tasks.filter(t => !t.deleted).map(t => t.text).join() === s, same), 'another device has the same order');
await p2.evaluate(() => { const t = window.Hustl.state.tasks.find(x => x.text === 'Two'); return window.Hustl.toggleStep(t.id, t.subtasks[1].id); });
ok(await until(o, () => !!window.Hustl.state.tasks.find(t => t.text === 'Two').subtasks[1].d), 'a step ticked there is ticked here');
// a device from before this update: has the task without these, and its place in the sync is past it
await p2.evaluate(async () => { const H = window.Hustl, t = H.state.tasks.find(x => x.text === 'Two'); delete t.subtasks; delete t.tag; delete t.pos; await H.store.putTasks([t]); await H.store.set('taskCols:' + window.HustlSync.session.user.id, 2); });
await p2.reload(); await p2.evaluate(() => window.Hustl.ready);
ok(await until(p2, () => { const t = window.Hustl.state.tasks.find(x => x.text === 'Two'); return t.subtasks && t.subtasks.length === 2 && t.tag === 'Home' && t.pos !== null; }), 'a device that updates later picks them up');
db.tasks.set('evil', { id: 'evil', user_id: srv.user_id, text: 'Odd data', created_at: new Date().toISOString(), done_at: null, updated_at: new Date().toISOString(), deleted: false, priority: false, daily: false, day: await p2.evaluate(() => window.Hustl.dayKey()), weekdays: null, subtasks: [{ t: 5 }, null, { t: ' ok ', d: 'yesterday' }], pos: 'abc', tag: '<b>x</b>'.repeat(9), server_updated_at: new Date(Date.now() + 2000).toISOString() });
await p2.evaluate(() => window.HustlSync.syncNow());
ok(await until(p2, () => { const t = window.Hustl.state.tasks.find(x => x.text === 'Odd data'); return t && t.subtasks.length === 1 && t.subtasks[0].t === 'ok' && t.subtasks[0].d === null && t.pos === null && !/[<>]/.test(t.tag) && t.tag.length <= 20; }), 'odd data is made safe');
fake.oldSchema = true;
const { page: old } = await device('old-db');
await signIn(old, 'oldie'); await old.waitForSelector('#acctSignedIn:not([hidden])');
await old.evaluate(() => window.Hustl.addTask('Old db', { steps: [{ t: 's' }], tag: 'Work' }));
ok(await until(old, () => window.HustlSync.pending === 0) && [...db.tasks.values()].some(t => t.text === 'Old db') && await old.evaluate(() => window.Hustl.state.tasks.find(t => t.text === 'Old db').tag) === 'Work', 'a database without the update: works here, and syncing isn’t stuck');
fake.oldSchema = false;

console.log('\n▶ search and backup');
await o.click('#searchBtn'); await o.fill('#searchInput', 'home'); await o.waitForTimeout(250);
ok((await o.locator('#searchOut').textContent()).includes('Two'), 'search finds a task by its tag');
await o.click('#searchClose'); await o.waitForTimeout(150);
const bk = await o.evaluate(() => JSON.stringify({ app: 'hustl', version: 2, log: {}, tasks: window.Hustl.state.tasks }));
const { page: rs } = await device('restore');
await rs.click('.radio-key[data-screen="settings"]');
await rs.setInputFiles('#importFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(bk) });
ok(await until(rs, s => window.Hustl.state.tasks.filter(t => !t.deleted && t.text !== 'Odd data').map(t => t.text).join() === s && window.Hustl.state.tasks.find(t => t.text === 'Two').subtasks.length === 2, same), 'a backup keeps the order, steps and tags');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
