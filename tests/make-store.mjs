// Makes the pictures for app stores (and the install page) with sample data only: store/phone-1…6.png (1080 × 2400) and
// store/feature.png (1024 × 500).   Run: node tests/make-store.mjs
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer, device as makeDevice, signIn, root } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const browser = await chromium.launch();
const errors = [], out = path.join(root, 'store');
await fs.mkdir(out, { recursive: true });
const { page } = await makeDevice(browser, { name: 'store', base, fake, errors, viewport: { width: 360, height: 800 }, screen: { width: 360, height: 800 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'en-IN', colorScheme: 'light',
  init: () => { for (const k of ['install', 'install-ios', 'notify', 'denied']) localStorage.setItem('hustl:card:' + k, String(Date.now() + 9e11)); } });
await page.clock.setFixedTime(new Date(2026, 10, 18, 9, 41));
await page.reload(); await page.evaluate(() => window.Hustl.ready);
await signIn(page, 'priya'); await page.waitForSelector('#acctSignedIn:not([hidden])');
const { page: f } = await makeDevice(browser, { name: 'friend', base, fake, errors }); await signIn(f, 'ravi'); await f.waitForSelector('#acctSignedIn:not([hidden])');
const uid = n => [...fake.db.users.values()].find(u => u.username === n).id, A = uid('priya'), B = uid('ravi');
fake.db.profiles.get(A).display_name = 'Priya'; fake.db.profiles.get(B).display_name = 'Ravi';
fake.db.follows.push({ follower_id: A, followee_id: B }, { follower_id: B, followee_id: A });
await page.evaluate(async () => {
  const H = window.Hustl, d = n => { const x = new Date(); x.setDate(x.getDate() - n); return H.dayKey(x); };
  for (const t of [['Finish the history notes', { priority: true, tag: 'Study' }], ['Pay the electricity bill', { priority: true }], ['Morning walk 30 min', { daily: true, tag: 'Health' }], ['Call Grandma', {}], ['Buy vegetables', { tag: 'Home' }], ['Read 20 min', { daily: true, tag: 'Personal' }]]) await H.addTask(t[0], t[1]);
  for (let i = 1; i < 12; i++) H.state.log[d(i)] = 2 + (i * 7) % 5;
  const w = H.state.tasks.find(t => t.text.startsWith('Morning')); await H.toggleTask(w.id);
  const due = new Date(); due.setHours(18, 0, 0, 0); await H.addAlarm('Dentist', due, {}, { quiet: true });
  for (const [a, c, n, k] of [[1200, 'bills', 'Electricity', 2], [340, 'food', 'Lunch', 1], [860, 'groceries', 'Vegetables and rice', 3], [220, 'transport', 'Metro card', 4], [499, 'fun', 'Movie', 6], [150, 'food', 'Tea and snacks', 0]]) await H.addMoney('expense', { amount: a, category: c, note: n, spent_on: d(k) });
  await H.setBudget(12000); await H.addMoney('income', { amount: 9000, category: 'salary', note: '', spent_on: d(10) });
  H.render(); await window.HustlSync.syncNow();
});
const shot = n => page.screenshot({ path: path.join(out, `phone-${n}.png`) });
const calm = () => page.evaluate(() => { document.querySelectorAll('.toast').forEach(t => t.remove()); scrollTo(0, 0); });
await page.click('.radio-key[data-screen="tasks"]'); await calm(); await page.waitForTimeout(400); await shot(1);
await page.click('#planBtn'); await page.click('#planGo'); await page.waitForTimeout(300); await calm(); await shot(2); await page.click('#planClose');
fake.ages = true; fake.db.ages.set(A, 'adult');
await page.evaluate(async () => { const H = window.Hustl; await H.store.set('ai:' + window.HustlSync.session.user.id, [{ role: 'user', text: 'Plan my evening', at: new Date().toISOString() }, { role: 'model', text: 'Here is a calm plan:\n- **6:00** Dentist\n- **7:15** Finish the history notes\n- **8:30** Call Grandma\nShall I remind you before each?', at: new Date().toISOString() }, { role: 'user', text: 'Yes. And add: pack my bag', at: new Date().toISOString() }, { role: 'model', text: 'Done!', cards: [{ ok: true, label: '✓ Task added: Pack my bag' }, { ok: true, label: '⏰ Reminder set: History notes · Wed 18 Nov, 7:10 pm' }], at: new Date().toISOString() }]); });
await page.reload(); await page.evaluate(() => window.Hustl.ready); await page.click('.radio-key[data-screen="ai"]'); await page.waitForTimeout(700); await calm(); await shot(3);
await page.click('.radio-key[data-screen="money"]'); await page.waitForTimeout(300); await calm(); await shot(4);
await page.evaluate(() => window.HustlReport.open('2026-11')); await page.waitForTimeout(300); await calm(); await shot(5); await page.click('#repClose');
const G = 'ab111111-1111-4111-8111-111111111111', at = n => new Date(2026, 10, 18, 9, n).toISOString();
fake.db.groups.push({ id: G, owner: A, name: 'Weekend trip', icon: '✈️', members: [{ id: A, status: 'joined', muted: false, at: at(0), read_at: at(0) }, { id: B, status: 'joined', muted: false, at: at(0), read_at: at(0) }] });
[[B, 'Train or bus on Saturday?'], [A, 'Train! I’ll check the times 🚆'], [B, 'Great. I’ll bring snacks'], [A, 'Added “pack tent” to our shared list']].forEach(([s, body], i) => fake.db.group_messages.push({ id: 'ac111111-1111-4111-8111-11111111111' + i, group_id: G, sender_id: s, body, media_path: null, media_type: null, created_at: new Date(Date.now() - (10 - i) * 60000).toISOString() }));
fake.db.groups.at(-1).members.forEach(m => { m.at = new Date(Date.now() - 3600e3).toISOString(); });
await page.clock.setFixedTime(new Date()); await page.reload(); await page.evaluate(() => window.Hustl.ready); await page.click('.radio-key[data-screen="chats"]'); await page.evaluate(() => window.HustlGroups.refresh()); await page.evaluate(g => window.HustlGroups.open(g), G); await page.waitForTimeout(400); await calm(); await shot(6);

const p = await browser.newPage({ viewport: { width: 1024, height: 500 } });
const b64 = async x => 'data:image/png;base64,' + (await fs.readFile(path.join(root, x))).toString('base64');
const font = async x => 'data:font/woff2;base64,' + (await fs.readFile(path.join(root, 'fonts', x))).toString('base64');
await p.setContent(`<style>@font-face{font-family:P;src:url(${await font('playfair.woff2')});font-weight:400 900}@font-face{font-family:I;src:url(${await font('inter.woff2')});font-weight:400 700}
 body{margin:0;width:1024px;height:500px;overflow:hidden;background:repeating-conic-gradient(from 0deg at 72% 55%,#4a2c1a 0 10deg,#3a2414 10deg 20deg);color:#fbf2dc;font-family:I;position:relative}
 .s{position:absolute;bottom:0;left:0;right:0;height:16px;display:flex}.s i{flex:1}h1{font:900 104px P;margin:0}p{font:600 30px/1.35 I;margin:10px 0 0;color:#f0d9a8}
 .t{position:absolute;left:64px;top:112px;width:520px}.ph{position:absolute;right:70px;top:30px;width:230px;border-radius:30px;border:9px solid #1a0f08;transform:rotate(5deg);box-shadow:0 30px 60px rgba(0,0,0,.5)}.ph2{right:270px;top:90px;width:195px;transform:rotate(-7deg)}</style>
 <div class="t"><h1>Hustl</h1><p>Tasks, reminders, money<br>and friends in one place.</p></div><img class="ph ph2" src="${await b64('store/phone-4.png')}"><img class="ph" src="${await b64('store/phone-1.png')}">
 <div class="s"><i style="background:#c9a227"></i><i style="background:#c8642b"></i><i style="background:#8a4a2c"></i><i style="background:#6b7a3a"></i></div>`);
await p.waitForTimeout(500);
await p.screenshot({ path: path.join(out, 'feature.png') });
await browser.close(); server.close();
if (errors.length) console.log(errors.join('\n'));
console.log('done'); process.exit(0);
