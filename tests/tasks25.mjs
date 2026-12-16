// 2.25: sharing into Hustl, smart typing, templates, photos on tasks, the calendar link, spaced review across sets.
// Run: node tests/tasks25.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { startServer, checker, device as makeDevice, signIn, shots, root } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch();
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-IN', colorScheme: 'light', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1);
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const task = (page, words) => page.evaluate(w => window.Hustl.state.tasks.find(t => !t.deleted && t.text === w) || null, words);
const sync = page => page.evaluate(() => window.HustlSync.syncNow());
const PNG = fs.readFileSync(path.join(root, 'icons', 'icon-192.png'));

console.log('\n▶ the service worker keeps what was shared');
{
  const store = new Map(), handlers = {};
  const sandbox = { self: { addEventListener: (t, f) => { handlers[t] = f; }, location: { origin: 'https://h.test' }, clients: {}, registration: {} },
    caches: { open: async () => ({ put: async (k, r) => store.set(k, r), delete: async k => store.delete(k), match: async k => store.get(k) }), keys: async () => [] },
    Response, Request, URL, FormData, Blob, fetch, console };
  new Function(...Object.keys(sandbox), fs.readFileSync(path.join(root, 'sw.js'), 'utf8'))(...Object.values(sandbox));
  const fd = new FormData();
  fd.set('title', 'Class notes'); fd.set('text', 'Read pages 4-9'); fd.set('url', 'https://example.com/notes');
  fd.append('photo', new Blob([PNG], { type: 'image/png' }), 'notes.png');
  let answer = null;
  handlers.fetch({ request: new Request('https://h.test/hustl/share-target', { method: 'POST', body: fd }), respondWith: p => { answer = p; } });
  const res = await answer;
  ok(res.status === 303 && res.headers.get('location').endsWith('?share=1#tasks'), 'a share opens Hustl to add it');
  const kept = await store.get('./share/text').json();
  ok(kept.title === 'Class notes' && kept.text === 'Read pages 4-9' && kept.url === 'https://example.com/notes' && (await store.get('./share/photo').blob()).size === PNG.length, 'with its words, link and photo');
  const fd2 = new FormData(); fd2.set('text', 'Just words'); fd2.append('photo', new Blob(['<svg/>'], { type: 'text/html' }), 'x.html');
  handlers.fetch({ request: new Request('https://h.test/hustl/share-target', { method: 'POST', body: fd2 }), respondWith: p => { answer = p; } });
  await answer;
  ok(!store.has('./share/photo') && (await store.get('./share/text').json()).text === 'Just words', 'only a photo is kept as a photo');
  let other = false; handlers.fetch({ request: new Request('https://h.test/hustl/other', { method: 'POST', body: 'x' }), respondWith: () => { other = true; } });
  ok(!other, 'other posts are left alone');
}

const { page: a } = await device('phone');
await signIn(a, 'akash');
await until(a, () => !!window.HustlSync.session);
await a.click('.radio-key[data-screen="tasks"]');

console.log('\n▶ smart typing');
await a.fill('#taskInput', 'call mom tomorrow 6pm');
ok(await until(a, () => !document.querySelector('#whenChip').hidden) && /Tomorrow · ⏰ 6:00\s?pm/i.test(await a.locator('#whenSay').textContent()) && await wide(a), 'what it understood shows under the box');
await a.evaluate(() => document.querySelector('#whenChip').scrollIntoView({ block: 'center' })); await a.screenshot({ path: path.join(shots, 'phone-android-smart.png') });
await a.press('#taskInput', 'Enter');
const mom = await (async () => { await until(a, () => window.Hustl.state.tasks.some(t => t.text === 'call mom')); return task(a, 'call mom'); })();
await until(a, () => window.Hustl.state.alarms.some(x => x.text === 'call mom'));
const al = await a.evaluate(() => window.Hustl.state.alarms.find(x => x.text === 'call mom'));
const at = al && new Date(al.due_at);
ok(mom && mom.day === day(1) && !mom.daily, 'the task, for tomorrow');
ok(at && at.getHours() === 18 && at.getMinutes() === 0 && `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}` === day(1) && await toast(a, 'reminder set'), 'and a reminder at 6 pm');
ok(await a.locator('#whenChip').isHidden() && await a.inputValue('#taskInput') === '', 'ready for the next one');
await a.fill('#taskInput', 'gym every day at 7am'); await a.press('#taskInput', 'Enter');
await until(a, () => window.Hustl.state.alarms.some(t => t.text === 'gym'));
ok((await task(a, 'gym')).daily && await a.evaluate(() => window.Hustl.state.alarms.find(x => x.text === 'gym').repeat) === 'day', 'every day: a daily task with a daily reminder');
await a.fill('#taskInput', 'water plants every mon and thu'); await a.press('#taskInput', 'Enter');
await until(a, () => window.Hustl.state.tasks.some(t => t.text === 'water plants'));
ok((await task(a, 'water plants')).weekdays === 18 && !(await a.evaluate(() => window.Hustl.state.alarms.some(x => x.text === 'water plants'))), 'chosen weekdays (no time, no reminder)');
await a.fill('#taskInput', 'Read Monday Night Football recap');
await until(a, () => !document.querySelector('#whenChip').hidden); await a.click('#whenOff');
ok(await a.locator('#whenChip').isHidden() && await a.evaluate(() => document.activeElement.id) === 'taskInput', '✕ keeps the words as written');
await a.press('#taskInput', 'Enter'); await until(a, () => window.Hustl.state.tasks.some(t => t.text === 'Read Monday Night Football recap'));
ok((await task(a, 'Read Monday Night Football recap')).day === day(0), '(and it stays today)');
await a.fill('#taskInput', 'Read chapter 5'); ok(await a.locator('#whenChip').isHidden(), 'nothing to understand: no chip');
await a.fill('#taskInput', 'Today’s plan'); await a.waitForTimeout(50); ok(await a.locator('#whenChip').isHidden(), '“today” alone changes nothing: the words stay');
await a.fill('#taskInput', 'exam on <b>Friday</b>'); await a.waitForTimeout(50);
ok(await a.locator('#whenSay b').count() === 0, 'the chip is only text');
await a.fill('#taskInput', '');

console.log('\n▶ templates');
await a.locator('#taskInput').blur(); await a.click('#tplOpen');
ok(await a.locator('#tplDlg').isVisible() && (await a.locator('#tplBody').innerText()).includes('Start from an idea') && await wide(a), 'empty at first, with ideas');
await a.getByRole('button', { name: '🧳 Packing for a trip' }).click();
ok(await until(a, () => document.querySelectorAll('.tpl-card').length === 1), 'an idea becomes a template');
await a.getByRole('button', { name: /as one task with steps/ }).click();
const pack = await (async () => { await until(a, () => window.Hustl.state.tasks.some(t => t.text === 'Packing for a trip')); return task(a, 'Packing for a trip'); })();
ok(pack && pack.subtasks.length === 6 && pack.subtasks[0].t === 'Phone charger' && await toast(a, 'with 6 steps'), 'used as one task with steps');
await a.click('#tplOpen'); await a.getByRole('button', { name: /as separate tasks/ }).click();
ok(await until(a, () => ['Phone charger', 'Water bottle'].every(w => window.Hustl.state.tasks.some(t => t.text === w))) && await a.evaluate(() => { const l = [...document.querySelectorAll('#taskList .task-text span')].map(e => e.textContent); return l.indexOf('Phone charger') < l.indexOf('Toothbrush and paste'); }), 'or as separate tasks, in order');
await a.click('#tplOpen'); await a.click('#tplNew'); await a.locator('#tplForm [type=submit]').click();
ok(await a.locator('#tplMsg').textContent() === 'Give it a name.', 'a template needs a name');
await a.fill('#tplName', 'Sunday <b>reset</b>'); await a.locator('#tplForm [type=submit]').click();
ok(await a.locator('#tplMsg').textContent() === 'Add at least one thing to it.', 'and something in it');
await a.fill('#tplItems', 'Laundry\n\n  Plan the week  \nClean desk'); await a.locator('#tplForm [type=submit]').click();
ok(await until(a, () => document.querySelectorAll('.tpl-card').length === 2) && await a.locator('.tpl-card b b').count() === 0 && (await a.locator('#tplBody').innerText()).includes('Sunday <b>reset</b>'), 'made by hand (only text)');
ok(JSON.stringify(await a.evaluate(() => window.Hustl.state.templates.find(t => t.name.startsWith('Sunday')).items)) === '["Laundry","Plan the week","Clean desk"]', 'one thing per line, blanks left out');
await a.screenshot({ path: path.join(shots, 'phone-android-templates.png') });
await a.locator('.tpl-head', { hasText: 'Sunday' }).click(); await a.fill('#tplItems', 'Laundry\nClean desk'); await a.locator('#tplForm [type=submit]').click();
ok(await until(a, () => window.Hustl.state.templates.find(t => t.name.startsWith('Sunday')).items.length === 2), 'changed');
await a.locator('.tpl-head', { hasText: 'Sunday' }).click(); await a.click('#tplDelete'); await a.click('#confirmOk');
ok(await until(a, () => document.querySelectorAll('.tpl-card').length === 1) && await toast(a, 'Deleted'), 'deleted (with Undo)');
await a.locator('.toast button', { hasText: 'Undo' }).click(); ok(await until(a, () => document.querySelectorAll('.tpl-card').length === 2), 'and back');
await a.click('#tplClose');
await a.locator('#taskList .task-text', { hasText: 'gym' }).click(); await a.click('#taskEditTemplate');
ok(await toast(a, 'Add steps to this task first'), 'a task needs steps to become a template');
await a.click('#taskEditCancel').catch(() => {});
await a.locator('#taskList .task-text', { hasText: 'Packing for a trip' }).click(); await a.click('#taskEditTemplate');
ok(await a.locator('#tplEditDlg').isVisible() && await a.inputValue('#tplName') === 'Packing for a trip' && (await a.inputValue('#tplItems')).split('\n').length === 6, 'a task with steps becomes a template');
await a.fill('#tplName', 'Weekend trip'); await a.locator('#tplForm [type=submit]').click(); await a.click('#tplClose');
await sync(a);
const tplCount = () => [...db.task_templates.values()].filter(t => !t.deleted).length;
for (let i = 0; i < 50 && tplCount() !== 3; i++) { await a.waitForTimeout(200); if (i % 10 === 9) await sync(a); }
ok(tplCount() === 3, 'templates sync');

console.log('\n▶ photos on a task');
await a.evaluate(async () => { await window.Hustl.addTask('Electricity bill'); window.Hustl.render(); });
await a.locator('#taskList .task-text', { hasText: 'Electricity bill' }).click();
ok(await a.locator('#taskEditPhotoAdd').isVisible() && await a.locator('.task-photo').count() === 0, 'a task’s pop-up can take a photo');
await a.setInputFiles('#taskEditPhotoIn', { name: 'bill.png', mimeType: 'image/png', buffer: PNG });
ok(await until(a, () => document.querySelectorAll('#taskEditPhotos .task-photo img').length === 1), 'it shows');
const momNow = await task(a, 'Electricity bill');
ok(momNow.photos.length === 1 && /^[0-9a-f]{8}$/.test(momNow.photos[0]), 'and is saved on the task');
await a.screenshot({ path: path.join(shots, 'phone-android-taskphoto.png') });
await a.setInputFiles('#taskEditPhotoIn', { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
ok(await toast(a, 'That isn’t a photo.'), 'only photos');
await a.setInputFiles('#taskEditPhotoIn', { name: 'b.png', mimeType: 'image/png', buffer: PNG });
await a.setInputFiles('#taskEditPhotoIn', { name: 'c.png', mimeType: 'image/png', buffer: PNG });
ok(await until(a, () => document.querySelectorAll('#taskEditPhotos .task-photo').length === 3) && await a.locator('#taskEditPhotoAdd').count() === 0, 'up to three');
await a.locator('.task-photo-open').first().click();
ok(await a.locator('#photoView').isVisible() && await a.evaluate(() => document.querySelector('#photoViewImg').naturalWidth > 0), 'tap one to see it large');
await a.click('#photoViewClose');
await a.locator('.task-photo-x').nth(2).click(); await a.locator('.task-photo-x').nth(1).click();
ok(await until(a, () => document.querySelectorAll('#taskEditPhotos .task-photo').length === 1), 'a photo can be taken off');
await a.click('#taskEditCancel');
ok(await a.locator('#taskList .task', { hasText: 'Electricity bill' }).locator('.photo-chip').textContent() === '📷 1', 'the list shows 📷');
await sync(a);
const uid = await a.evaluate(() => window.HustlSync.session.user.id);
const upKey = `${uid}/${momNow.id}/${momNow.photos[0]}.jpg`;
for (let i = 0; i < 50 && !db.taskFiles.has(upKey); i++) { await a.waitForTimeout(200); if (i % 10 === 9) await sync(a); }
ok([...db.taskFiles.keys()].some(k => k === `${uid}/${momNow.id}/${momNow.photos[0]}.jpg`) && db.tasks.get(momNow.id).photos.length === 1, 'with an account it is uploaded into your own folder');
ok([...db.taskFiles.values()].every(f => f.contentType === 'image/jpeg'), 'as a JPEG');

const { page: b } = await device('laptop', { viewport: { width: 1280, height: 860 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
await signIn(b, 'akash');
await until(b, () => window.Hustl.state.tasks.some(t => t.text === 'Electricity bill' && t.photos && t.photos.length === 1), null, 10000);
await b.click('.radio-key[data-screen="tasks"]');
await b.locator('#taskList .task-text', { hasText: 'Electricity bill' }).click();
ok(await until(b, () => { const i = document.querySelector('#taskEditPhotos .task-photo img'); return i && i.complete && i.naturalWidth > 0; }), 'your other device downloads it');
ok(await until(b, () => window.Hustl.state.templates.filter(t => !t.deleted).length === 3), 'and has the templates');
await b.click('#taskEditCancel');

// a photo taken off goes from the server later (an hour old, after the next session's first sync)
await a.locator('#taskList .task-text', { hasText: 'Electricity bill' }).click(); await a.locator('.task-photo-x').click(); await a.click('#taskEditCancel');
await sync(a);
for (const f of db.taskFiles.values()) f.created_at = new Date(Date.now() - 2 * 3600e3).toISOString();
const filesBefore = db.taskFiles.size;
await b.reload(); await b.evaluate(() => window.Hustl.ready); await sync(b);
ok(filesBefore >= 1 && await until(b, () => true) && await (async () => { for (let i = 0; i < 40 && db.taskFiles.size; i++) await b.waitForTimeout(100); return db.taskFiles.size === 0; })(), 'photos no task uses are tidied away');

console.log('\n▶ shared into Hustl');
await a.evaluate(async png => {
  const c = await caches.open('share-inbox');
  await c.put('./share/text', new Response(JSON.stringify({ title: 'Class notes', text: 'Class notes', url: 'https://example.com/n' })));
  await c.put('./share/photo', new Response(new Blob([new Uint8Array(png)], { type: 'image/png' })));
}, [...PNG]);
await a.goto(base + '?share=1#tasks'); await a.evaluate(() => window.Hustl.ready);
ok(await until(a, () => document.querySelector('#shareDlg').open) && await a.inputValue('#shareText') === 'Class notes https://example.com/n' && await a.locator('#sharePhoto').isVisible() && await wide(a), 'Hustl opens with what was shared (said once)');
ok(!(await a.evaluate(() => location.search)), 'the address is tidied');
await a.fill('#shareText', 'Print class notes tomorrow 5pm');
ok(await until(a, () => !document.querySelector('#shareWhen').hidden) && (await a.locator('#shareWhen').textContent()).includes('Tomorrow'), 'smart typing works here too');
await a.screenshot({ path: path.join(shots, 'phone-android-share.png') });
await a.click('#shareAdd');
await until(a, () => window.Hustl.state.tasks.some(t => t.text === 'Print class notes'));
const shared = await task(a, 'Print class notes');
ok(shared && shared.day === day(1) && shared.photos.length === 1 && await a.evaluate(() => window.Hustl.state.alarms.some(x => x.text === 'Print class notes' && new Date(x.due_at).getHours() === 17)), 'added with its photo, for tomorrow, with a reminder');
ok(await a.evaluate(async () => !(await (await caches.open('share-inbox')).match('./share/text'))), 'and it isn’t offered again');

console.log('\n▶ phone calendar');
await a.click('.radio-key[data-screen="settings"]');
await until(a, () => !document.querySelector('#calMake').hidden);
ok(await a.locator('#calNeed').isHidden() && await a.locator('#calOn').isHidden(), 'signed in: a link can be made');
await a.click('#calMake');
ok(await until(a, () => !document.querySelector('#calOn').hidden), 'made');
const link = await a.inputValue('#calLink'), token = new URL(link).searchParams.get('t');
ok(link.startsWith('https://example.supabase.co/functions/v1/cal?t=') && /^[A-Za-z0-9_-]{32}$/.test(token), 'a private link with a long random secret');
ok(db.calendar.get(uid).hash === createHash('sha256').update(token).digest('hex') && !JSON.stringify([...db.calendar.values()]).includes(token), 'the server keeps only its hash');
ok((await a.getAttribute('#calApple', 'href')).startsWith('webcal://example.supabase.co/functions/v1/cal?t='), 'iPhone: a webcal link');
await a.locator('#calPanel').scrollIntoViewIfNeeded(); await a.screenshot({ path: path.join(shots, 'phone-android-calendar.png') });
await b.click('.radio-key[data-screen="settings"]'); await b.evaluate(() => window.dispatchEvent(new CustomEvent('hustl:auth', { detail: { session: window.HustlSync.session } })));
ok(await until(b, () => !document.querySelector('#calOther').hidden) && await b.locator('#calOn').isHidden(), 'another device says it was made elsewhere');
await b.click('#calNew'); await b.click('#confirmOk');
ok(await until(b, () => !document.querySelector('#calOn').hidden) && db.calendar.get(uid).hash !== createHash('sha256').update(token).digest('hex'), 'a new link there turns the old one off');
await a.reload(); await a.evaluate(() => window.Hustl.ready); await a.click('.radio-key[data-screen="settings"]');
ok(await until(a, () => !document.querySelector('#calOther').hidden), 'so this device no longer shows the old one');
await b.click('#calStop'); await b.click('#confirmOk');
ok(await until(b, () => !document.querySelector('#calMake').hidden) && !db.calendar.has(uid), 'and it can be stopped');

console.log('\n▶ spaced review');
await a.evaluate(async d => {
  const H = window.Hustl, past = d;
  await H.addDeck('Biology', [{ f: 'Cell', b: 'Unit of life', box: 2, due: past }, { f: 'DNA', b: 'Genes', box: 1, due: past }, { f: 'New', b: 'Not studied' }]);
  await H.addDeck('History', [{ f: '1947', b: 'Independence', box: 3, due: past }, { f: 'Later', b: 'x', box: 2, due: '2099-01-01' }]);
}, day(-1));
await a.click('.radio-key[data-screen="ai"]');
ok(await until(a, () => (document.querySelector('[data-study] .study-due') || {}).textContent === '3'), 'the Study button says how many are due');
await a.locator('[data-study]').click();
ok(await a.locator('#studyReview').textContent() === '🔁 Review today (3)', 'review today mixes the sets');
await a.click('#studyReview');
const grades = ['Easy', 'Hard', 'Again'];
for (let i = 0; i < 3; i++) { await a.locator('.flash').click(); await a.getByRole('button', { name: new RegExp('^' + grades[i]) }).click(); await a.waitForTimeout(60); }
await a.locator('.flash').click(); await a.getByRole('button', { name: /^Got it/ }).click();
ok(await until(a, () => document.querySelector('#studyBody').textContent.includes('Done!')), 'done (the “again” one came back once more)');
const boxes = await a.evaluate(() => Object.fromEntries(window.Hustl.state.decks.flatMap(d => d.cards).map(c => [c.f, [c.box, c.due]])));
const moved = Object.entries(boxes).filter(([f]) => ['Cell', 'DNA', '1947'].includes(f)).map(([, v]) => v);
ok(moved.filter(([bx, du]) => du === day(1) && bx >= 1).length === 2 && moved.filter(([bx, du]) => du > day(1) && bx >= 3).length === 1 && boxes.New[0] === 0 && boxes.Later[1] === '2099-01-01', 'each answer sets when it comes back (Easy furthest; Hard, and Again then Got it, tomorrow)');
ok(await a.locator('#studyReview').count() === 0 && await until(a, () => !document.querySelector('[data-study] .study-due')), 'nothing due: no badge');
await a.click('#studyClose');

console.log('\n▶ an older database');
fake.no225 = true;
const { page: o } = await device('old');
await signIn(o, 'oldie');
await until(o, () => !!window.HustlSync.session);
await o.click('.radio-key[data-screen="tasks"]');
await o.evaluate(async () => { await window.Hustl.addTemplate('Old', ['x']); });
await o.locator('#taskInput').fill('pay bills friday'); await o.press('#taskInput', 'Enter');
await until(o, () => window.Hustl.state.tasks.some(t => t.text === 'pay bills'));
await sync(o);
const oid = await o.evaluate(() => window.HustlSync.session.user.id);
for (let t = Date.now(); Date.now() - t < 5000 && ![...db.tasks.values()].some(x => x.user_id === oid && x.text === 'pay bills');) await new Promise(r => setTimeout(r, 50));   // an older database takes a few more round trips
ok([...db.tasks.values()].some(t => t.user_id === oid && t.text === 'pay bills') && ![...db.task_templates.values()].some(t => t.user_id === oid), 'tasks still sync; templates stay on the phone');
await o.click('.radio-key[data-screen="settings"]');
ok(await until(o, () => document.querySelector('#calMsg').textContent.includes('2.25 database update')) && await o.locator('#calMake').isHidden(), 'the calendar link says it needs the update');
fake.no225 = false;

ok(errors.filter(e => !/Failed to load resource/.test(e)).length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
