// 2.26: home-screen quick actions, the habit report, countdowns, the Hustl PIN app lock, smart typing in Hindi, Tamil and Telugu.
// Run: node tests/tasks26.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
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
const sync = page => page.evaluate(() => window.HustlSync.syncNow());
// Sync until the fake server shows it (a sync already running makes syncNow() return at once).
const onServer = async (page, fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await sync(page); await new Promise(r => setTimeout(r, 250)); } return !!fn(); };

console.log('\n▶ quick actions on the app icon');
{
  const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  ok(m.shortcuts.map(s => s.short_name).join() === 'Add task,Voice,Reminder,Spending,Hustl AI,Chats', 'six quick actions: add a task, voice mode (2.27), a reminder, spending, Hustl AI, chats');
  ok(m.shortcuts.every(s => s.icons[0].sizes === '96x96' && fs.readFileSync(path.join(root, s.icons[0].src)).readUInt32BE(16) === 96), 'each with its own 96 px picture');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  ok(m.shortcuts.every(s => sw.includes(`'./${s.icons[0].src}'`)), 'kept for offline');
}
{
  const { page, ctx } = await device('icon');
  await signIn(page, 'icons');
  for (const [go, screen, box] of [['task', 'tasks', 'taskInput'], ['spend', 'money', 'moneyAmount'], ['ai', 'ai', 'aiText'], ['reminder', 'tasks', 'alarmText']]) {
    await page.goto(`${base}?go=${go}#${screen}`);
    await page.evaluate(() => window.Hustl.ready);
    ok(await until(page, b => document.activeElement && document.activeElement.id === b, box) && await page.locator(`#screen-${screen}`).isVisible() && !(await page.evaluate(() => location.search)),
      `"${go}" opens ${screen} with the box ready to write in`);
  }
  await ctx.close();
}

const { page: a } = await device('phone');
await signIn(a, 'akash');
await until(a, () => !!window.HustlSync.session);
await a.click('.radio-key[data-screen="tasks"]');

console.log('\n▶ the habit report');
{
  const stats = (t, now) => a.evaluate(([t, now]) => { const s = window.HustlHabits.stats(t, new Date(now)); return { run: s.run, best: s.best, month: s.month, last30: s.last30, from: s.from }; }, [t, now]);
  const NOW = new Date(2026, 11, 20, 15).getTime();   // Sunday 20 December 2026
  const ks = (...d) => d.map(n => `2026-12-${String(n).padStart(2, '0')}`);
  let s = await stats({ daily: true, weekdays: null, habit: { from: '2026-12-01', days: ks(1, 2, 3, 5, 6, 7, 8, 9, 15, 16, 17, 18, 19) } }, NOW);
  ok(s.run === 5 && s.best === 5 && s.month.n === 13 && s.month.of === 19 && s.month.pct === 68, `every day: a run of 5 (today isn't missed yet), best 5, 13 of 19 days (${JSON.stringify(s)})`);
  s = await stats({ daily: true, weekdays: null, habit: { from: '2026-12-01', days: ks(1, 2, 3, 5, 6, 7, 8, 9, 15, 16, 17, 18, 19, 20) } }, NOW);
  ok(s.run === 6 && s.best === 6 && s.month.of === 20, 'ticked today: the run grows and today counts');
  s = await stats({ daily: true, weekdays: 0b0010010, habit: { from: '2026-12-01', days: ks(3, 7, 10, 14, 17) } }, NOW);   // Mon and Thu
  ok(s.run === 5 && s.best === 5 && s.month.n === 5 && s.month.of === 5 && s.month.pct === 100, 'Mon and Thu only: other days don’t break the run or count as missed');
  s = await stats({ daily: true, weekdays: null, habit: null }, NOW);
  ok(s.run === 0 && s.month.of === 0 && s.from === '2026-12-20', 'a daily task from before 2.26 starts counting today');
  s = await stats({ daily: true, habit: { from: '2026-11-01', days: ks(19) } }, NOW);
  ok(s.month.of === 19 && s.last30.of === 29 && s.last30.n === 1, 'this month and the last 30 days');

  const gym = await a.evaluate(async () => (await window.Hustl.addTask('Gym', { daily: true })).id);
  ok(await a.evaluate(id => { const t = window.Hustl.state.tasks.find(x => x.id === id); return t.habit && t.habit.from === window.Hustl.dayKey() && t.habit.days.length === 0; }, gym), 'a new daily task starts counting today');
  await a.click(`#taskList [data-id="${gym}"] .tick, #taskList [data-id="${gym}"] input[type=checkbox]`).catch(async () => a.evaluate(id => window.Hustl.toggleTask(id), gym));
  await until(a, id => (window.Hustl.state.tasks.find(x => x.id === id).habit.days || []).length === 1, gym);
  ok(await a.evaluate(id => window.Hustl.state.tasks.find(x => x.id === id).habit.days[0] === window.Hustl.dayKey(), gym), 'ticking it keeps today');
  await a.evaluate(id => window.Hustl.toggleTask(id), gym);
  ok(await a.evaluate(id => window.Hustl.state.tasks.find(x => x.id === id).habit.days.length === 0, gym), 'unticking takes today off again');
  await a.evaluate(id => window.Hustl.toggleTask(id), gym);
  const read = await a.evaluate(async () => (await window.Hustl.addTask('Read 20 pages', { weekdays: 0b0101010 })).id);
  await a.evaluate(() => window.Hustl.addTask('Just once'));
  await a.evaluate(id => window.Hustl.openTaskEdit(id), gym);
  ok(await a.locator('#taskEditHabit').isVisible(), 'a daily task’s pop-up has 📈 Habit');
  await a.click('#taskEditHabit');
  ok(await until(a, () => document.querySelector('#habitDlg').open) && await a.locator('#habitBody .hb-card').count() === 2 && await a.locator('.hb-card.hb-focus').getAttribute('data-task') === gym, 'it opens the habit report at that task; only daily tasks are there');
  const card = a.locator(`.hb-card[data-task="${gym}"]`);
  ok(await card.locator('.hb-cell').count() === 18 * 7 && await card.locator('.hb-cell.done').count() === 1 && /1\s*day in a row/.test(await card.textContent()) && /100%\s*this month/.test(await card.textContent()), 'a grid of 18 weeks, the run and the month');
  ok(/Every Mon, Wed, Fri|Mon, Wed, Fri/.test(await a.locator(`.hb-card[data-task="${read}"]`).textContent()), 'weekly tasks say which days');
  ok(await wide(a), 'it fits the phone');
  await a.screenshot({ path: path.join(shots, 'phone-android-habits.png') });
  await a.click('#habitClose');
  await a.evaluate(() => window.Hustl.addTask('Plain one'));
  const plain = await a.evaluate(() => window.Hustl.state.tasks.find(t => t.text === 'Plain one').id);
  await a.evaluate(id => window.Hustl.openTaskEdit(id), plain);
  ok(await a.locator('#taskEditHabit').isHidden(), 'a one-day task has no habit button');
  await a.click('#taskEditCancel');
  ok(await a.locator('#habitsOpen').isVisible(), '📈 Habits sits under the stats');

  await onServer(a, () => db.tasks.get(gym) && db.tasks.get(gym).habit && db.tasks.get(gym).habit.days.length === 1);
  ok(JSON.stringify(db.tasks.get(gym).habit) === JSON.stringify(await a.evaluate(id => window.Hustl.state.tasks.find(x => x.id === id).habit, gym)), 'the ticked days sync');
  const { page: b, ctx: bctx } = await device('laptop', { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
  await signIn(b, 'akash');
  ok(await until(b, id => { const t = window.Hustl.state.tasks.find(x => x.id === id); return t && t.habit && t.habit.days.length === 1; }, gym), 'another device gets them');
  await bctx.close();
}

console.log('\n▶ countdowns');
{
  ok(await a.locator('#cdCard').isHidden(), 'no countdowns: no card');
  await a.click('#cdOpen');
  ok(await until(a, () => document.querySelector('#cdDlg').open) && /Count down to an exam/.test(await a.locator('#cdBody').textContent()), '⏳ Countdowns explains itself');
  await a.click('#cdNew');
  await a.click('#cdEditDlg button[type=submit]');
  ok(await a.locator('#cdMsg').textContent() === 'Give it a name.', 'it needs a name');
  await a.fill('#cdName', 'Semester exam');
  await a.click('#cdEditDlg button[type=submit]');
  ok(await a.locator('#cdMsg').textContent() === 'Pick the day.', 'and a day');
  await a.fill('#cdDay', day(-2));
  await a.click('#cdEditDlg button[type=submit]');
  ok(await a.locator('#cdMsg').textContent() === 'Pick today or a later day.', 'not one that has passed');
  ok(await a.locator('.cd-deck-row').isHidden(), 'no study sets yet: no study set to pick');
  await a.fill('#cdDay', day(64));
  ok(await a.locator('#cdWarn').isChecked(), 'reminders are on to begin with');
  await a.click('#cdEditDlg button[type=submit]');
  ok(await toast(a, 'Semester exam: 64 days left'), 'saved: “64 days left”');
  await a.click('#cdClose');
  ok(await a.locator('#cdCard').isVisible() && /64\s*days/.test(await a.locator('#cdList').textContent()) && /🔔/.test(await a.locator('#cdList').textContent()), 'the card at the top of Tasks shows the days left');
  const deck = await a.evaluate(async () => {
    const d = await window.Hustl.addDeck('Physics', Array.from({ length: 10 }, (_, i) => ({ f: 'Q' + i, b: 'A' + i })));
    d.cards.slice(0, 4).forEach(c => { c.box = 3; }); await window.Hustl.saveDecks();
    return d.id;
  });
  await a.locator('#cdList .cd-main').first().click();
  ok(await a.locator('.cd-deck-row').isVisible() && await a.locator('#cdDeck option').count() === 2, 'with a study set, it can be picked');
  await a.selectOption('#cdDeck', deck);
  await a.fill('#cdName', 'Physics exam');
  await a.click('#cdEditDlg button[type=submit]');
  const study = await a.locator('#cdList .cd-study').textContent().catch(() => '');
  ok(/^📚 Physics: 4 of 10 cards learned · 6 to go, about 1 a day$/.test(study), `how far through the set (${study})`);
  await a.locator('#cdList .cd-study').click();
  ok(await until(a, () => document.querySelector('#studyDlg').open && document.querySelector('#studyTitle').textContent === 'Physics'), 'tapping it opens the study set');
  await a.click('#studyClose');
  await a.evaluate(async () => { for (const [t, n] of [['Trip', 3], ['Party', 0], ['Birthday', 20]]) { const d = new Date(); d.setDate(d.getDate() + n); await window.Hustl.addCountdown({ title: t, on_day: window.Hustl.dayKey(d) }); } });
  ok(await until(a, () => document.querySelectorAll('#cdList .cd-row').length === 3) && /Party[\s\S]*Trip[\s\S]*Birthday/.test(await a.locator('#cdList').textContent()) && /Today!/.test(await a.locator('#cdList').textContent())
    && (await a.locator('#cdMore').textContent()).includes('All 4'), 'the nearest three first, today’s marked; the rest behind “All 4 countdowns”');
  await a.evaluate(() => scrollTo(0, 0));
  ok(await wide(a), 'it fits the phone');
  await a.screenshot({ path: path.join(shots, 'phone-android-countdowns.png') });
  const tz = await a.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await onServer(a, () => [...db.countdowns.values()].some(r => r.title === 'Physics exam'));
  const row = [...db.countdowns.values()].find(r => r.title === 'Physics exam');
  ok(row && row.on_day === day(64) && row.deck === deck && row.warn === true && row.tz === tz && db.countdowns.size === 4, `countdowns sync, with the time zone for the morning reminders (${JSON.stringify(row)})`);
  await a.click('#cdMore');
  await a.locator('#cdBody .cd-main', { hasText: 'Trip' }).click();
  await a.click('#cdDelete');
  await a.click('#confirmOk');
  ok(await toast(a, 'Deleted') && !(await a.locator('#cdBody').textContent()).includes('Trip'), 'a countdown can be deleted');
  await a.locator('.toast button', { hasText: 'Undo' }).click();
  ok(await until(a, () => /Trip/.test(document.querySelector('#cdBody').textContent)), '…and brought back');
  await a.click('#cdClose');
  const { page: b, ctx: bctx } = await device('laptop2', { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
  await signIn(b, 'akash');
  ok(await until(b, () => window.Hustl.liveCountdowns().length === 4 && !document.querySelector('#cdCard').hidden), 'another device shows them');
  await bctx.close();
}

console.log('\n▶ app lock with a Hustl PIN');
{
  const { page: p, ctx } = await device('pin');
  const passkey = await p.evaluate(async () => !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()));
  await p.evaluate(() => window.Hustl.addTask('Secret plan'));
  await p.click('.radio-key[data-screen="settings"]');
  ok(await p.locator('#lockPinSet').isVisible(), 'Settings → App lock offers a Hustl PIN');
  if (!passkey) ok(/doesn’t offer fingerprint/.test(await p.locator('#lockNote').textContent()), 'and says why when there’s no fingerprint or face here');
  await (passkey ? p.click('#lockPinSet') : p.locator('#lockPanel .toggle').click());
  ok(await until(p, () => document.querySelector('#pinDlg').open), 'it asks for a PIN');
  for (const [one, two, say] of [['12', '12', 'Use 4 to 8 numbers.'], ['1111', '1111', 'That one is easy to guess. Pick another.'], ['1234', '1234', 'That one is easy to guess. Pick another.'], ['2580', '2581', 'The two PINs aren’t the same.']]) {
    await p.fill('#pinNew', one); await p.fill('#pinAgain', two); await p.click('#pinOk');
    ok(await p.locator('#pinMsg').textContent() === say, `${one}/${two}: “${say}”`);
  }
  await p.fill('#pinNew', '2580'); await p.fill('#pinAgain', '2580'); await p.click('#pinOk');
  ok(await toast(p, 'App lock is on') && await p.locator('#lockToggle').isChecked(), 'a good PIN turns the lock on');
  const kept = await p.evaluate(() => localStorage.getItem('hustl:lock'));
  ok(!kept.includes('2580') && JSON.parse(kept).pin.hash.length > 40 && JSON.parse(kept).pin.iter >= 200000, 'only a slow salted hash of it is kept');
  ok(await p.evaluate(async () => !!(await (await caches.open('app-flags')).match('./flags/lock'))), 'the service worker is told (chat words stay out of notifications)');
  await p.reload();
  await p.evaluate(() => window.Hustl.ready);
  ok((await p.locator('html').getAttribute('class')).includes('locked') && await p.locator('#pinForm').isVisible() && await until(p, () => document.activeElement && document.activeElement.id === 'pinIn'), 'reopened: locked, the PIN box ready');
  ok(await p.evaluate(() => document.querySelectorAll('#lockScreenTitle').length === 1 && document.querySelectorAll('[id="lockTitle"]').length === 1), 'every id once');
  await p.screenshot({ path: path.join(shots, 'phone-android-pin-lock.png') });
  await p.fill('#pinIn', '0000'); await p.press('#pinIn', 'Enter');
  ok(await until(p, () => /not your PIN/.test(document.querySelector('#lockError').textContent)) && (await p.locator('html').getAttribute('class')).includes('locked'), 'a wrong PIN: still locked');
  for (let i = 0; i < 4; i++) { await p.fill('#pinIn', '000' + i); await p.click('#unlockBtn'); await p.waitForTimeout(150); await until(p, () => !document.querySelector('#unlockBtn').disabled || /Too many/.test(document.querySelector('#lockError').textContent), null, 3000); }
  ok(await until(p, () => /Too many wrong tries. Try again in 30 s/.test(document.querySelector('#lockError').textContent)) && await p.locator('#pinIn').isDisabled(), 'five wrong: a 30-second wait');
  await p.reload();
  await p.evaluate(() => window.Hustl.ready);
  ok(await until(p, () => /Too many wrong tries/.test(document.querySelector('#lockError').textContent)) && await p.locator('#pinIn').isDisabled(), 'reloading doesn’t skip the wait');
  await p.evaluate(() => { const c = JSON.parse(localStorage.getItem('hustl:lock')); c.waitUntil = Date.now() - 1; localStorage.setItem('hustl:lock', JSON.stringify(c)); });
  await p.reload();
  await p.evaluate(() => window.Hustl.ready);
  await p.fill('#pinIn', '2580'); await p.press('#pinIn', 'Enter');
  ok(await until(p, () => !document.documentElement.classList.contains('locked')) && await p.evaluate(() => JSON.parse(localStorage.getItem('hustl:lock')).fails === 0), 'the right PIN opens it (and the count starts again)');
  await p.click('.radio-key[data-screen="settings"]');
  ok((await p.locator('#lockPinSet').textContent()).includes('Change PIN'), 'it can be changed');
  await p.locator('#lockPanel .toggle').click();
  ok(await until(p, () => document.querySelector('#pinDlg').open && document.querySelector('#pinTitle').textContent === 'Your Hustl PIN'), 'turning it off asks for the PIN first');
  await p.click('#pinCancel');
  ok(await toast(p, 'App lock is still on') && await p.locator('#lockToggle').isChecked(), 'without it, the lock stays');

  // The service worker hides chat words while locked.
  const shown = [], handlers = {};
  const flags = new Map([['./flags/lock', new Response('1')]]);
  const sandbox = { self: { addEventListener: (t, f) => { handlers[t] = f; }, location: { origin: 'https://h.test' }, clients: { matchAll: async () => [] }, registration: { showNotification: async (t, o) => shown.push([t, o.body]) } },
    caches: { open: async n => ({ match: async k => (n === 'app-flags' ? flags.get(k) : undefined) }), keys: async () => [] }, Response, Request, URL, FormData, Blob, fetch, console };
  new Function(...Object.keys(sandbox), fs.readFileSync(path.join(root, 'sw.js'), 'utf8'))(...Object.values(sandbox));
  const push = async d => { let w; handlers.push({ data: { json: () => d }, waitUntil: x => { w = x; } }); await w; };
  await push({ kind: 'chat', title: 'Maya', body: 'the secret' }); await push({ kind: 'group', title: '✈️ Trip', body: 'Sam: hi' }); await push({ kind: 'due', title: '⏰ Gym', body: 'now' });
  flags.clear(); await push({ kind: 'chat', title: 'Maya', body: 'hello' });
  ok(shown[0][1] === 'New message. Open Hustl to read it.' && shown[1][1] === 'New message. Open Hustl to read it.' && shown[0][0] === 'Maya' && shown[2][1] === 'now' && shown[3][1] === 'hello', 'locked: chat and group notifications don’t show the words (reminders do); unlocked: as before');

  // Forgot it: clear this device.
  await p.reload();
  await p.evaluate(() => window.Hustl.ready);
  await p.click('#lockForgot');
  ok(await p.locator('#lockForget').isVisible() && /not synced yet is lost/.test(await p.locator('#lockForget').textContent()), 'forgot it: it says what clearing means');
  await p.click('#lockKeep');
  ok(await p.locator('#lockForget').isHidden() && await p.locator('#pinForm').isVisible(), '“Go back” goes back');
  await p.click('#lockForgot');
  await Promise.all([p.waitForEvent('load'), p.click('#lockWipe')]);
  await p.evaluate(() => window.Hustl.ready);
  ok(await until(p, () => !document.documentElement.classList.contains('locked') && !localStorage.getItem('hustl:lock') && !window.Hustl.state.tasks.some(t => t.text === 'Secret plan')), 'cleared: no lock, nothing left on the device');
  ok(await toast(p, 'Hustl was cleared from this device'), 'and it says so');
  ok(await p.evaluate(async () => !(await (await caches.open('app-flags')).match('./flags/lock'))), 'notifications go back to normal');
  await ctx.close();
}

console.log('\n▶ smart typing in Hindi, Tamil and Telugu');
{
  const now = new Date(2026, 11, 9, 10, 0).getTime();   // Wednesday 9 December 2026, 10 am
  const parse = s => a.evaluate(([s, now]) => window.HustlWhen.parse(s, new Date(now)), [s, now]);
  const cases = [
    ['kal shaam 6 baje gym', 'gym', '2026-12-10', '18:00'], ['कल शाम 6 बजे जिम जाना', 'जिम जाना', '2026-12-10', '18:00'], ['माँ को कल फोन करना', 'माँ को फोन करना', '2026-12-10', null],
    ['parso doctor', 'doctor', '2026-12-11', null], ['3 din mein bill bharna', 'bill bharna', '2026-12-12', null], ['agle hafte trip plan', 'trip plan', '2026-12-14', null], ['somvar ko meeting', 'meeting', '2026-12-14', null],
    ['शाम ७:३० बजे दवा', 'दवा', '2026-12-09', '19:30'], ['raat 10 baje padhai', 'padhai', '2026-12-09', '22:00'], ['dopahar 2 baje lunch', 'lunch', '2026-12-09', '14:00'],
    ['நாளை மாலை 6 மணிக்கு அம்மாவை அழை', 'அம்மாவை அழை', '2026-12-10', '18:00'], ['naalaikku 7 manikku gym', 'gym', '2026-12-10', '07:00'], ['வெள்ளிக்கிழமை தேர்வு', 'தேர்வு', '2026-12-11', null], ['நாளை மறுநாள் பயணம்', 'பயணம்', '2026-12-11', null], ['அடுத்த வாரம் கட்டணம்', 'கட்டணம்', '2026-12-14', null],
    ['రేపు సాయంత్రం 6 గంటలకు అమ్మకు ఫోన్', 'అమ్మకు ఫోన్', '2026-12-10', '18:00'], ['repu 7 gantalaku gym', 'gym', '2026-12-10', '07:00'], ['ఎల్లుండి పరీక్ష', 'పరీక్ష', '2026-12-11', null], ['సోమవారం నాడు మీటింగ్', 'మీటింగ్', '2026-12-14', null], ['౩ రోజుల్లో బిల్లు', 'బిల్లు', '2026-12-12', null],
  ];
  const bad = [];
  for (const [s, text, d, t] of cases) { const r = await parse(s); if (!r || r.text !== text || r.day !== d || r.time !== t) bad.push(`${s} → ${JSON.stringify(r)}`); }
  ok(!bad.length, `days and times: ${cases.length} phrases${bad.length ? ' — ' + bad.join(' | ') : ''}`);
  const rep = [['roz subah 7 baje yoga', 'yoga', null, '07:00'], ['तमिल रोज़ पढ़ना', 'तमिल पढ़ना', null, null], ['har somvar aur guruvar class', 'class', 0b0010010, null], ['हर सोमवार पढ़ाई', 'पढ़ाई', 0b10, null],
    ['தினமும் காலை 6 மணிக்கு நடை', 'நடை', null, '06:00'], ['ஒவ்வொரு திங்கள் வகுப்பு', 'வகுப்பு', 0b10, null], ['ప్రతిరోజూ ఉదయం 6 గంటలకు నడక', 'నడక', null, '06:00'], ['ప్రతి శనివారం శుభ్రం', 'శుభ్రం', 0b1000000, null]];
  for (const [s, text, mask, t] of rep) { const r = await parse(s); if (!r || !r.daily || r.text !== text || r.weekdays !== mask || r.time !== t) bad.push(`${s} → ${JSON.stringify(r)}`); }
  ok(!bad.length, `repeats: ${rep.length} phrases${bad.length ? ' — ' + bad.join(' | ') : ''}`);
  const none = ['buy sanitizer', 'वेल्ली', 'வெள்ளி நகை வாங்கு', 'Kalam book', 'rat poison', 'kalash pooja', 'repurpose old shelf', 'aaj ka plan', 'இன்று'];
  const wrong = [];
  for (const s of none) if (await parse(s)) wrong.push(s);
  ok(!wrong.length, `words that only look like days are left alone${wrong.length ? ': ' + wrong.join(', ') : ''}`);
  await a.click('.radio-key[data-screen="tasks"]');
  await a.fill('#taskInput', 'kal shaam 6 baje gym');
  ok(await until(a, () => !document.querySelector('#whenChip').hidden) && /Tomorrow · ⏰ 6:00\s?pm/i.test(await a.locator('#whenSay').textContent()), 'the chip shows what it understood');
  await a.press('#taskInput', 'Enter');
  ok(await until(a, () => window.Hustl.state.tasks.some(t => t.text === 'gym' && t.day > window.Hustl.dayKey()) && window.Hustl.state.alarms.some(x => x.text === 'gym')), 'and it becomes a task for tomorrow with a reminder at 6 pm');
  const { page: t, ctx } = await device('tamil', { init: () => localStorage.setItem('hustl:lang', 'ta') });
  await t.fill('#taskInput', 'நாளை மாலை 6 மணிக்கு அம்மாவை அழை');
  const chip = await (async () => { await until(t, () => !document.querySelector('#whenChip').hidden); return t.locator('#whenSay').textContent(); })();
  ok(/நாளை/.test(chip) && !/Tomorrow/.test(chip), `in Tamil, the chip is in Tamil (${chip})`);
  await ctx.close();
}

console.log('\n▶ an older database');
{
  fake.no226 = true;
  const { page: o, ctx } = await device('old');
  await signIn(o, 'oldie');
  const id = await o.evaluate(async () => { const t = await window.Hustl.addTask('Stretch', { daily: true }); await window.Hustl.toggleTask(t.id); await window.Hustl.addCountdown({ title: 'Old trip', on_day: '2027-01-30' }); return t.id; });
  await onServer(o, () => db.tasks.has(id));
  ok(db.tasks.get(id) && !('habit' in db.tasks.get(id)) && ![...db.countdowns.values()].some(r => r.title === 'Old trip'), 'without the 2.26 update the task still syncs; its ticked days and countdowns stay on the device');
  ok(await o.evaluate(i => window.Hustl.state.tasks.find(t => t.id === i).habit.days.length === 1 && window.Hustl.liveCountdowns().length === 1, id), 'and still work there');
  fake.no226 = false;
  await ctx.close();
}

ok(!errors.length, 'no errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
