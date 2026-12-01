// Repeating reminders on a phone with a movable clock: every day / chosen weekdays / month / year, Done and Snooze,
// nobody answering, editing, time zones, two devices, deletions, Hustl AI, older databases and backups.
// Run: node tests/repeat.mjs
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
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', timezoneId: 'Asia/Kolkata', ...opts });
const until = (page, fn, arg, ms = 9000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const at = iso => new Date(iso + '+05:30');            // clock times in India
const clockAt = async (page, iso) => { await page.clock.install({ time: at(iso) }); await page.reload(); await page.evaluate(() => window.Hustl.ready); };
const go = async (page, ms) => { while (ms > 0) { const s = Math.min(ms, 20 * 864e5); await page.clock.fastForward(s); ms -= s; } await page.waitForTimeout(80); };
const due = (page, t) => page.evaluate(x => { const a = window.Hustl.state.alarms.find(k => k.text === x); if (!a) return null; return new Date(Date.parse(a.due_at) + 19800e3).toISOString().slice(0, 16); }, t);
const row = (page, t) => page.locator('#alarmList .alarm', { hasText: t });

console.log('\n▶ working out the times');
const { page: m } = await device('maths');
const times = (a, from, n, dir = 1) => m.evaluate(([a, from, n, dir]) => { const out = []; let t = Date.parse(from); for (let i = 0; i < n; i++) { const x = window.Hustl.repeatTime(a, dir > 0 ? t : t - (i ? 1 : 0), dir); if (x === null) break; out.push(new Date(x).toISOString().slice(0, 16)); t = x; } return out.join(' '); }, [a, from, n, dir]);
const IN = 'Asia/Kolkata';
ok(await times({ repeat: 'day', starts_at: '2026-11-01T14:30:00Z', tz: IN }, '2026-11-09T15:00:00Z', 3) === '2026-11-10T14:30 2026-11-11T14:30 2026-11-12T14:30', 'every day');
ok(await times({ repeat: 'week', weekdays: 42, starts_at: '2026-11-02T03:00:00Z', tz: IN }, '2026-11-06T04:00:00Z', 3) === '2026-11-09T03:00 2026-11-11T03:00 2026-11-13T03:00', 'Mon, Wed, Fri');
ok(await times({ repeat: 'week', weekdays: 32, starts_at: '2026-11-05T19:00:00Z', tz: IN }, '2026-11-06T00:00:00Z', 2) === '2026-11-12T19:00 2026-11-19T19:00', 'weekdays by the clock in the person’s zone (Fri 00:30 in India)');
ok(await times({ repeat: 'month', starts_at: '2026-01-31T04:00:00Z', tz: IN }, '2026-01-31T04:00:00Z', 4) === '2026-02-28T04:00 2026-03-31T04:00 2026-04-30T04:00 2026-05-31T04:00', 'the 31st of each month');
ok(await times({ repeat: 'year', starts_at: '2024-02-29T04:00:00Z', tz: IN }, '2024-03-01T00:00:00Z', 4) === '2025-02-28T04:00 2026-02-28T04:00 2027-02-28T04:00 2028-02-29T04:00', 'every year from 29 Feb');
ok(await times({ repeat: 'day', starts_at: '2026-03-06T13:00:00Z', tz: 'America/New_York' }, '2026-03-06T14:00:00Z', 3) === '2026-03-07T13:00 2026-03-08T12:00 2026-03-09T12:00', 'same clock time when clocks change, whatever zone the phone is in');
ok(await times({ repeat: 'month', starts_at: '2026-01-31T04:00:00Z', tz: IN }, '2026-03-15T00:00:00Z', 1, -1) === '2026-02-28T04:00' && await times({ repeat: 'day', starts_at: '2026-05-01T00:00:00Z', tz: IN }, '2026-04-01T00:00:00Z', 1, -1) === '', 'and the latest one so far');

const { page } = await device('phone', { colorScheme: 'light' });
await clockAt(page, '2026-11-10T10:00:00');   // Tue
console.log('\n▶ setting them');
const set = async (text, when, repeat, days = []) => {
  await page.fill('#alarmText', text); await page.fill('#alarmAt', when); await page.selectOption('#alarmRepeat', repeat);
  if (repeat === 'week') { for (const b of await page.locator('#alarmDays .day-btn').all()) if ((await b.getAttribute('aria-pressed') === 'true') !== days.includes(Number(await b.getAttribute('data-day')))) await b.click(); }
  await page.click('.alarm-set'); await page.waitForTimeout(150);
};
await page.locator('#alarmForm').scrollIntoViewIfNeeded();
await page.selectOption('#alarmRepeat', 'week');
ok(await page.locator('#alarmDays').isVisible() && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), '"Weekly, on…" shows the days, and it fits the phone');
await page.screenshot({ path: path.join(shots, 'phone-android-repeat-add.png') });
await set('Medicine', '2026-11-10T20:00', 'day');
ok(await toast(page, 'every day') && await due(page, 'Medicine') === '2026-11-10T20:00' && (await row(page, 'Medicine').textContent()).includes('↻ every day'), 'medicine every day at 8 pm');
ok(await page.inputValue('#alarmRepeat') === '' && await page.locator('#alarmDays').isHidden(), 'the form goes back to "No repeat"');
await set('Gym', '2026-11-10T07:00', 'week', [1, 3]);
ok(await toast(page, 'already passed'), 'a first time in the past is refused');
await set('Gym', '2026-11-12T07:00', 'week', [1, 3]);
ok(await due(page, 'Gym') === '2026-11-16T07:00' && (await row(page, 'Gym').textContent()).includes('every Mon, Wed'), 'Mon and Wed, starting Thursday: the first is Monday');
await set('EMI', '2026-11-30T09:00', 'month'); await set('Birthday', '2026-12-25T09:00', 'year'); await set('Once', '2026-11-10T11:00', '');
ok((await row(page, 'EMI').textContent()).includes('every month') && (await row(page, 'Birthday').textContent()).includes('every year') && !(await row(page, 'Once').textContent()).includes('↻'), 'monthly, yearly and ordinary ones');

console.log('\n▶ ringing');
await go(page, 36e5 + 2000);   // 11:00: Once
await until(page, () => document.querySelector('#alarmDlg').open);
await page.click('#alarmDone'); await page.waitForTimeout(300);
ok(await page.evaluate(() => !!window.Hustl.state.alarms.find(a => a.text === 'Once').done_at), 'an ordinary one is finished by Done');
await go(page, 9 * 36e5);      // 20:00
ok(await until(page, () => document.querySelector('#alarmDlg').open && document.querySelector('#alarmDlgText').textContent === 'Medicine'), 'it rings at 8 pm');
await page.click('#alarmSnooze'); await page.waitForTimeout(250);
const snoozed = await due(page, 'Medicine');
ok(snoozed.startsWith('2026-11-10T20:1'), 'Snooze moves only this one');
await go(page, 11 * 6e4);
await until(page, () => document.querySelector('#alarmDlg').open);
await page.click('#alarmDone');
ok(await toast(page, 'Done ✓ Next:') && await due(page, 'Medicine') === '2026-11-11T20:00', 'Done → tomorrow at 8 pm again (not 8:10)');
ok(!(await row(page, 'Medicine').getAttribute('class')).includes('done'), 'it stays on the list');

console.log('\n▶ nobody answers');
await go(page, 24 * 36e5);     // 11 Nov evening: rings
await until(page, () => document.querySelector('#alarmDlg').open);
await page.goBack(); await page.waitForTimeout(300);
ok(!(await page.locator('#alarmDlg').isVisible()) && (await row(page, 'Medicine').textContent()).includes('overdue'), 'Back leaves it overdue in the list');
await go(page, 3 * 24 * 36e5);
ok(await due(page, 'Medicine') === '2026-11-14T20:00', 'days later it has moved to the newest time, not piled up');
ok(await until(page, () => document.querySelector('#alarmDlg').open) , 'and rang again');
await page.evaluate(() => document.querySelector('#alarmDlg').close());

console.log('\n▶ editing');
const open = async t => { await row(page, t).locator('.alarm-main').click(); await page.waitForTimeout(150); };
await open('Gym');
ok(await page.inputValue('#alarmEditRepeat') === 'week' && await page.getAttribute('#alarmEditDays [data-day="1"]', 'aria-pressed') === 'true' && await page.locator('#alarmEditDays').isVisible(), 'shows how it repeats');
await page.screenshot({ path: path.join(shots, 'phone-android-repeat-edit.png') });
await page.fill('#alarmEditText', 'Gym session'); await page.click('#alarmEditSave'); await page.waitForTimeout(200);
ok(await due(page, 'Gym session') === '2026-11-16T07:00', 'fixing the words changes nothing else');
await open('Gym session'); await page.click('#alarmEditDays [data-day="1"]'); await page.click('#alarmEditDays [data-day="5"]'); await page.click('#alarmEditSave'); await page.waitForTimeout(200);
ok(await due(page, 'Gym session') === '2026-11-18T07:00' && (await row(page, 'Gym session').textContent()).includes('every Wed, Fri'), 'changing the days moves it to the next of them');
await open('Gym session'); await page.click('#alarmEditDays [data-day="3"]'); await page.click('#alarmEditDays [data-day="5"]'); await page.click('#alarmEditSave');
ok(await page.locator('#alarmEditMsg').textContent() === 'Pick at least one day.', 'at least one day');
await page.click('#alarmEditCancel'); await page.waitForTimeout(150);
await open('Medicine'); await page.fill('#alarmEditAt', '2026-11-15T21:30'); await page.click('#alarmEditSave'); await page.waitForTimeout(200);
await page.evaluate(async () => { const a = window.Hustl.state.alarms.find(x => x.text === 'Medicine'); window.__n = window.Hustl.repeatTime(a, Date.parse(a.due_at), 1); });
ok(await due(page, 'Medicine') === '2026-11-15T21:30' && await page.evaluate(() => new Date(window.__n + 19800e3).toISOString().slice(0, 16)) === '2026-11-16T21:30', 'a new time is the new time every day');
await open('EMI'); await page.selectOption('#alarmEditRepeat', ''); await page.click('#alarmEditSave'); await page.waitForTimeout(200);
ok(!(await row(page, 'EMI').textContent()).includes('↻') && await due(page, 'EMI') === '2026-11-30T09:00', 'and it can stop repeating');

console.log('\n▶ two devices');
const { page: a } = await device('a'); const { page: b } = await device('b');
await clockAt(a, '2026-11-10T10:00:00'); await clockAt(b, '2026-11-10T10:00:00');
await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])');
await signIn(b, 'akash'); await b.waitForSelector('#acctSignedIn:not([hidden])');
const add = (p, t, when, r) => p.evaluate(([t, w, r]) => window.Hustl.addAlarm(t, new Date(w), r), [t, at(when).toISOString(), r]);
await add(a, 'Pills', '2026-11-10T20:00:00', { repeat: 'day' }); await add(a, 'Stays deleted', '2026-11-10T20:00:00', { repeat: 'day' });
ok(await until(b, () => window.Hustl.state.alarms.some(x => x.text === 'Pills' && x.repeat === 'day' && x.tz)), 'how it repeats reaches the other device');
ok([...db.alarms.values()].some(x => x.text === 'Pills' && x.repeat === 'day' && x.starts_at), 'and the server');
await b.context().setOffline(true);
await a.evaluate(() => { const H = window.Hustl, id = t => H.state.alarms.find(x => x.text === t).id; H.deleteAlarm(id('Stays deleted')); H.editAlarm(id('Pills'), 'Pills (new words)', H.state.alarms.find(x => x.text === 'Pills').due_at); });
await a.waitForTimeout(600);
await go(b, 3 * 864e5 + 11 * 36e5);   // b, offline, passes several times and moves its own copies on
ok(await due(b, 'Pills') === '2026-11-13T20:00', '(an offline phone moves its own copy)');
await b.evaluate(() => { const d = document.querySelector('#alarmDlg'); if (d.open) d.close(); });
await b.context().setOffline(false); await b.evaluate(() => window.HustlSync.syncNow());
ok(await until(b, () => window.Hustl.state.alarms.find(x => x.text === 'Stays deleted').deleted && window.Hustl.state.alarms.some(x => x.text === 'Pills (new words)')), 'back online: a deleted one stays deleted and an edit isn’t undone');
await b.waitForTimeout(500);
ok([...db.alarms.values()].find(x => x.text === 'Stays deleted').deleted && [...db.alarms.values()].some(x => x.text === 'Pills (new words)'), '(on the server too)');
await b.evaluate(() => window.Hustl.completeAlarm(window.Hustl.state.alarms.find(x => x.text.startsWith('Pills')).id));
ok(await until(a, () => { const x = window.Hustl.state.alarms.find(k => k.text.startsWith('Pills')); return x && x.due_at.startsWith('2026-11-14'); }), 'Done on one device moves it on the other');
// an older version of Hustl ticks it off
const srv = [...db.alarms.values()].find(x => x.text.startsWith('Pills'));
db.alarms.set(srv.id, { ...srv, done_at: at('2026-11-14T20:01:00').toISOString(), updated_at: at('2026-11-14T20:01:00').toISOString(), server_updated_at: new Date(Date.now() + 1000).toISOString() });
await b.evaluate(() => window.HustlSync.syncNow());
ok(await until(b, () => { const x = window.Hustl.state.alarms.find(k => k.text.startsWith('Pills')); return !x.done_at && x.due_at.startsWith('2026-11-15'); }), 'ticked off by an older version: it still comes back');

console.log('\n▶ Hustl AI');
fake.ai = () => ({ json: { text: 'Set.', actions: [{ name: 'add_reminder', args: { text: 'Water', due_at: at('2026-11-20T09:00:00').toISOString(), repeat: 'day' } }, { name: 'add_reminder', args: { text: 'Class', due_at: at('2026-11-20T09:00:00').toISOString(), repeat: 'week', weekdays: ['mon', 'Friday', 'x'] } }] } });
await a.click('.radio-key[data-screen="ai"]'); await a.fill('#aiText', 'water daily, class mon and fri'); await a.click('#aiSend');
ok(await until(a, () => window.Hustl.state.alarms.some(x => x.text === 'Water' && x.repeat === 'day') && window.Hustl.state.alarms.some(x => x.text === 'Class' && x.repeat === 'week' && x.weekdays === 34)), 'it can set repeating ones');
ok(await until(a, () => [...document.querySelectorAll('#aiLog .ai-card')].some(c => c.textContent.includes('↻ every Mon, Fri'))), 'and the card says so');

console.log('\n▶ older databases and backups');
fake.noRepeatAlarms = true;
const { page: old } = await device('old-db');
await signIn(old, 'oldie'); await old.waitForSelector('#acctSignedIn:not([hidden])');
await old.evaluate(() => window.Hustl.addAlarm('Old db', new Date(Date.now() + 36e5), { repeat: 'day' }));
ok(await until(old, () => window.Hustl.state.alarms[0].synced) && [...db.alarms.values()].some(x => x.text === 'Old db') && await old.evaluate(() => window.Hustl.state.alarms[0].repeat) === 'day', 'a database without the update: it repeats on this device and syncing isn’t stuck');
fake.noRepeatAlarms = false;
await old.reload(); await old.evaluate(() => window.Hustl.ready); await old.waitForTimeout(600);
ok(await old.evaluate(() => window.Hustl.state.alarms[0].repeat) === 'day', '(and keeps repeating after the update)');
const bk = await page.evaluate(() => JSON.parse(JSON.stringify(window.Hustl.state.alarms)));
const { page: rs } = await device('restore'); await clockAt(rs, '2026-11-15T10:00:00');
await rs.click('.radio-key[data-screen="settings"]');
await rs.setInputFiles('#importFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'hustl', version: 2, tasks: [], log: {}, alarms: [...bk, { id: 'bad1', text: 'Bad zone', due_at: at('2026-11-16T10:00:00').toISOString(), updated_at: at('2026-11-01T10:00:00').toISOString(), repeat: 'day', starts_at: at('2026-11-01T10:00:00').toISOString(), tz: 'Mars/Base' }, { id: 'bad2', text: 'Bad repeat', due_at: at('2026-11-16T10:00:00').toISOString(), updated_at: at('2026-11-01T10:00:00').toISOString(), repeat: 'hour' }] })) });
ok(await until(rs, () => window.Hustl.state.alarms.some(x => x.text === 'Medicine' && x.repeat === 'day') && window.Hustl.state.alarms.find(x => x.text === 'Bad zone').tz !== 'Mars/Base' && window.Hustl.state.alarms.find(x => x.text === 'Bad repeat').repeat === null), 'backups bring them back; odd values are made safe');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
