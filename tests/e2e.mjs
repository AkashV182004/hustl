// End-to-end encryption on three devices (two of one person), photos and voice notes, a device added later, someone on an older
// app, groups, reporting; pins, finding and typing; group events; invitation links and codes; challenge photos; colours.
// Run: node tests/e2e.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
fake.e2e = true;
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1);
const uid = n => [...db.users.values()].find(u => u.username === n).id;
const has = (page, sel, t) => until(page, ([s, x]) => document.querySelector(s)?.textContent.includes(x), [sel, t]);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64');
const all = () => JSON.stringify([db.messages, db.group_messages]);
const up = async (page, n) => { await signIn(page, n); await page.waitForSelector('#acctSignedIn:not([hidden])'); await until(page, () => !!window.HustlChat.me && window.HustlE2E.state === 'on'); };

const { page: a } = await device('akash'); await up(a, 'akash');
const { page: a2 } = await device('akash-laptop'); await up(a2, 'akash');
const { page: m } = await device('maya'); await up(m, 'maya');
ok(db.device_keys.length === 3 && db.device_keys.every(d => d.pub.length > 80), 'each device publishes its own public key (and only that)');
ok(await a.evaluate(async () => { const s = await window.Hustl.store.get('e2e:' + window.HustlSync.session.user.id); try { await crypto.subtle.exportKey('pkcs8', s.priv); return false; } catch { return s.priv.extractable === false; } }), 'the private key can’t be read out of the phone');
db.follows.push({ follower_id: uid('akash'), followee_id: uid('maya') }, { follower_id: uid('maya'), followee_id: uid('akash') });
for (const p of [a, a2, m]) { await p.evaluate(() => window.HustlChat.refresh()); await p.click('.radio-key[data-screen="chats"]'); }
const chat = async (p, who) => { await p.locator('#friendsList .person', { hasText: who }).locator('.person-open').click(); };

console.log('\n▶ end-to-end encryption');
await chat(a, 'maya'); await chat(m, 'akash');
ok(await has(a, '#convoSub', '🔒 Encrypted'), 'the chat says it is encrypted');
await a.fill('#composerText', 'The secret is <b>42</b>'); await a.click('#composerSend');
ok(await has(m, '#noteList', 'The secret is <b>42</b>') && await m.locator('#noteList .note-body b').count() === 0, 'the friend reads it (only text)');
const row = db.messages[0];
ok(row.body === null && row.enc && Object.keys(row.enc.keys).length === 3 && !all().includes('secret'), 'the server has only locked bytes, one key for each of the 3 devices');
ok(await m.locator('#noteList .lock-mark').count() === 1, 'marked 🔒');
await a2.evaluate(() => window.HustlChat.refresh()); await chat(a2, 'maya'); ok(await has(a2, '#noteList', 'The secret is'), 'your other device reads it too');
await m.fill('#composerText', 'Got it'); await m.click('#composerSend'); ok(await has(a, '#noteList', 'Got it') && !all().includes('Got it'), 'and the answer is locked the same way');
await m.reload(); await m.evaluate(() => window.Hustl.ready); await m.click('.radio-key[data-screen="chats"]'); await chat(m, 'akash'); ok(await has(m, '#noteList', 'The secret is') && await has(m, '#noteList', 'Got it'), 'still readable after reopening');
await a.click('#convoMenuBtn'); await a.click('#convoLock'); await until(a, () => /^\d{5}( \d{5}){5}$/.test(document.querySelector('#lockCode').textContent));
await m.click('#convoMenuBtn'); await m.click('#convoLock'); await until(m, () => /^\d{5}( \d{5}){5}$/.test(document.querySelector('#lockCode').textContent));
const codeA = await a.locator('#lockCode').textContent();
ok(codeA === await m.locator('#lockCode').textContent(), `both phones show the same code to compare (${codeA})`);
await m.screenshot({ path: path.join(shots, 'phone-android-e2e-code.png') }); await a.click('#lockClose'); await m.click('#lockClose');
await a.setInputFiles('#photoPick', { name: 'p.png', mimeType: 'image/png', buffer: png });
ok(await until(m, () => { const i = document.querySelector('#noteList .polaroid img'); return i && i.naturalWidth > 0; }), 'a photo: the friend sees it');
const file = [...db.files.values()][0], bytes = Buffer.from(file.data, 'base64');
ok(!(bytes[0] === 0xff && bytes[1] === 0xd8) && db.messages.at(-1).enc.miv, 'the stored file is locked (not a picture to anyone else)');
await a.click('#composerVn'); await a.waitForSelector('.vn-bar'); await a.waitForTimeout(1200); await a.locator('.vn-bar button', { hasText: 'Send' }).click();
ok(await until(m, () => document.querySelectorAll('#noteList .vn-play').length === 1), 'a voice note arrives'); await m.locator('#noteList .vn-btn').click(); ok(await until(m, () => document.querySelector('#noteList .vn-btn').textContent === '❚❚'), 'and plays after opening');
await a.evaluate(() => { document.querySelector('#noteList').scrollTop = 1e6; }); await a.screenshot({ path: path.join(shots, 'phone-android-e2e.png') });

console.log('\n▶ new devices and older apps');
const { page: m2 } = await device('maya-new'); await up(m2, 'maya'); await m2.click('.radio-key[data-screen="chats"]'); await chat(m2, 'akash');
ok(await has(m2, '#noteList', 'can’t be opened on this device'), 'a device added later can’t read what came before');
await a.fill('#composerText', 'Hello new phone'); await a.click('#composerSend'); ok(await has(m2, '#noteList', 'Hello new phone'), 'but reads what comes after');
const k = db.device_keys.length; await m2.click('#convoBack'); await m2.click('.radio-key[data-screen="settings"]'); await m2.click('#acctSignOut'); await m2.waitForSelector('#acctSignin:not([hidden])'); ok(db.device_keys.length === k - 1, 'signing out takes that device’s key off the server');
const { page: s } = await device('sam'); await signIn(s, 'sam'); await s.waitForSelector('#acctSignedIn:not([hidden])'); await until(s, () => !!window.HustlChat.me);
db.device_keys = db.device_keys.filter(d => d.user_id !== uid('sam')); fake.e2eNot = uid('sam');
db.follows.push({ follower_id: uid('akash'), followee_id: uid('sam') }, { follower_id: uid('sam'), followee_id: uid('akash') });
await a.click('#convoBack'); await a.evaluate(() => { window.HustlE2E.refresh(); return window.HustlChat.refresh(); }); await chat(a, 'sam');
await a.fill('#composerText', 'Plain for now'); await a.click('#composerSend');
ok(await until(a, () => !document.querySelector('#noteList').textContent.includes('waiting')) && db.messages.at(-1).body === 'Plain for now' && !(await a.locator('#convoSub').textContent()).includes('🔒'), 'someone whose app has no key yet still gets messages (not locked, and not marked so)');

console.log('\n▶ groups and reports');
await a.click('#convoBack'); await a.click('#groupNew'); await a.fill('#groupName', 'Secret club'); await a.click('#groupNewSave'); await until(a, () => document.querySelector('#groupPeopleDlg').open);
await a.locator('#groupFriends button', { hasText: 'maya' }).click(); await has(a, '#groupPeopleList', 'maya · invited'); await a.click('#groupPeopleClose');
await m.click('#convoBack'); await m.evaluate(() => window.HustlGroups.refresh()); await m.locator('#groupsList').getByRole('button', { name: 'Join' }).click(); await until(m, () => document.querySelector('#groupDlg').open);
await a.evaluate(() => window.HustlGroups.refresh()); await a.fill('#groupText', 'Club secret'); await a.click('#groupSend');
ok(await has(m, '#groupNotes', 'Club secret') && !all().includes('Club secret') && db.group_messages.at(-1).enc, 'group messages are locked for everyone in the group');
await m.fill('#groupText', 'Lol'); await m.click('#groupSend'); await has(a, '#groupNotes', 'Lol');
await m.waitForTimeout(2700); await m.fill('#groupText', 'typing here'); ok(await until(a, () => document.querySelector('#groupTitle').textContent.includes('maya is typing…')), 'typing… shows in groups'); await m.fill('#groupText', '');

console.log('\n▶ events');
await a.click('#groupAdd'); await a.click('#groupEvent'); await a.click('#eventForm [type=submit]'); ok(await a.locator('#eventMsg').textContent() === 'What is it?', 'an event needs a name');
await a.fill('#eventTitle', 'Movie <i>night</i>'); await a.fill('#eventPlace', 'My house'); await a.screenshot({ path: path.join(shots, 'phone-android-event-new.png') }); await a.click('#eventForm [type=submit]');
ok(await until(m, () => !!document.querySelector('.event-card')) && (await m.locator('.event-card').textContent()).includes('Movie <i>night</i>') && (await m.locator('.event-card').textContent()).includes('📍 My house') && await m.locator('.event-card i').count() === 0, 'the group sees it (only text)');
ok(db.group_messages.at(-1).event && db.group_messages.at(-1).body === 'Movie <i>night</i>', '(events aren’t locked, as the pop-up says)');
await m.locator('.event-rsvp button', { hasText: 'Going' }).click(); ok(await until(a, () => document.querySelector('.event-rsvp button').textContent === 'Going 1') && (await a.locator('.event-card').textContent()).includes('Going: maya'), 'who is coming shows at once');
await m.locator('.event-rsvp button', { hasText: 'Maybe' }).click(); ok(await until(a, () => document.querySelectorAll('.event-rsvp button')[1].textContent === 'Maybe 1' && document.querySelector('.event-rsvp button').textContent === 'Going 0'), 'and can change');
await m.locator('.event-card .linkish').click(); ok(await toast(m, 'Reminder set') && await m.evaluate(() => window.Hustl.state.alarms.some(x => x.text.startsWith('Movie'))), '"Remind me" sets a reminder');
await m.evaluate(() => { document.querySelector('#groupNotes').scrollTop = 1e6; }); await m.screenshot({ path: path.join(shots, 'phone-android-event.png') }); ok(await wide(m), 'it fits');

console.log('\n▶ pins, finding, typing in a chat');
await m.locator('.note-msg', { hasText: 'Club secret' }).locator('.msg-more').click(); await m.click('#msgPin');
ok(await until(a, () => !document.querySelector('#groupDlg .pin-bar').hidden && document.querySelector('#groupDlg .pin-bar').textContent.includes('Club secret')), 'a pinned message shows at the top for everyone');
await a.locator('#groupDlg .pin-bar').click(); ok(await until(a, () => document.querySelector('#groupNotes .note-msg.found')), 'tap it to go there');
await a.click('#groupFind'); await a.fill('#groupDlg .find-bar input', 'lol'); ok(await until(a, () => document.querySelector('#groupDlg .find-bar .muted').textContent === '1 of 1' && document.querySelectorAll('#groupNotes .hit-now').length === 1), 'finding words in a chat (also locked ones, opened on the phone)');
await a.screenshot({ path: path.join(shots, 'phone-android-find.png') }); await a.fill('#groupDlg .find-bar input', 'zzz'); ok(await a.locator('#groupDlg .find-bar .muted').textContent() === 'None', 'none found says so');
await a.click('#groupClose'); await m.click('#groupClose');
await chat(a, 'maya'); await chat(m, 'akash');
await m.waitForTimeout(2700); await m.fill('#composerText', 'hmm'); ok(await until(a, () => document.querySelector('#convoSub').textContent === 'typing…'), 'typing… in a chat'); await m.fill('#composerText', '');
ok(await until(a, () => document.querySelector('#convoSub').textContent.includes('🔒'), null, 9000), 'and goes away');
await a.locator('.note-msg', { hasText: 'Got it' }).locator('.msg-more').click(); await a.click('#msgPin'); ok(await until(m, () => !document.querySelector('#convo .pin-bar').hidden), 'pins in chats too');
await m.click('#convoMenuBtn'); await m.click('#convoReport'); await m.check('#reportForm input[value="spam"]'); await m.uncheck('#reportBlock'); await m.locator('#reportForm [type=submit]').click(); await toast(m, 'Report sent');
ok((db.reports.at(-1).messages || []).some(x => x.text === 'The secret is <b>42</b>' && x.from === 'reported'), 'a report carries what the reporter’s phone shows of locked messages');

console.log('\n▶ invitations');
await a.click('#convoBack'); await a.click('#inviteBtn');
const link = await a.locator('#inviteLink').textContent(), handle = db.profiles.get(uid('akash')).handle;
ok(link === `${base}?add=${handle}` && await a.locator('#inviteQr').isVisible() && await a.evaluate(() => document.querySelector('#inviteQr').width > 100), 'a link and a QR code with your User ID');
await a.screenshot({ path: path.join(shots, 'phone-android-invite.png') }); ok(await wide(a), 'it fits'); await a.click('#inviteClose');
ok(await a.evaluate(h => window.HustlQR.make(location.origin + '/hustl/?add=' + h).length === 33, handle), 'the code is a real QR code (version 4)');
const { page: n } = await device('newbie'); await up(n, 'newbie');
await n.goto(link); await n.evaluate(() => window.Hustl.ready);
ok(await until(n, h => document.querySelector('#addFriendDlg').open && document.querySelector('#friendId').value === h, handle) && db.follows.filter(f => f.follower_id === uid('newbie')).length === 0, 'opening the link fills in Add friend; nothing happens until you tap Follow');
await n.click('#addFriendGo'); ok(await until(n, () => !document.querySelector('#addFriendDlg').open) && db.follows.some(f => f.follower_id === uid('newbie') && f.followee_id === uid('akash')), 'then you follow them');
await n.click('.radio-key[data-screen="chats"]'); await n.click('#addFriendBtn'); await n.locator('#friendId').fill(''); await n.locator('#friendId').focus();
await n.evaluate(h => { const i = document.querySelector('#friendId'); i.value = location.origin + '/hustl/?add=' + h; i.dispatchEvent(new Event('paste')); }, handle); await n.waitForTimeout(50);
ok(await n.inputValue('#friendId') === handle, 'a pasted link becomes the User ID'); await n.locator('#addFriendDlg [data-close]').click();

console.log('\n▶ challenge photos');
await a.click('[data-friend-tab="streaks"]'); await a.click('#chalNew'); await a.fill('#chalName', 'Walk'); await a.click('#chalSave'); await until(a, () => document.querySelector('#chalDlg').open);
await a.locator('#chalBody .money-cat', { hasText: 'maya' }).click(); await toast(a, 'invited');
await m.evaluate(() => window.HustlChat.close()); await m.click('[data-friend-tab="streaks"]'); await m.evaluate(() => window.HustlChallenges.refresh()); await m.locator('#chalList').getByRole('button', { name: 'Join' }).click(); await until(m, () => document.querySelector('#chalDlg').open);
await a.evaluate(() => window.HustlChallenges.refresh());
const [chooser] = await Promise.all([a.waitForEvent('filechooser'), a.getByRole('button', { name: '📷 Add a photo for today' }).click()]); await chooser.setFiles({ name: 'w.png', mimeType: 'image/png', buffer: png });
ok(await toast(a, 'Photo added') && db.challenges[0].members[0].done.size === 1, 'a photo for today (and the day is ticked)');
await m.evaluate(() => window.HustlChallenges.refresh()); ok(await until(m, () => { const i = document.querySelector('.chal-photo img'); return i && i.naturalWidth > 0; }) && (await m.locator('.chal-photo figcaption').textContent()).startsWith('akash'), 'the others in it see it');
await m.screenshot({ path: path.join(shots, 'phone-android-chal-photos.png') });

console.log('\n▶ colours');
await a.click('#chalClose'); await m.click('#chalClose'); await a.waitForTimeout(300); await a.click('.radio-key[data-screen="settings"]'); const btnBefore = await a.evaluate(() => getComputedStyle(document.querySelector('#acctSyncNow')).backgroundImage);
await a.locator('#colorRow [data-color="ocean"]').click();
ok(await until(a, b => document.documentElement.dataset.color === 'ocean' && getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#2f6fa3' && getComputedStyle(document.querySelector('#acctSyncNow')).backgroundImage !== b, btnBefore), 'a colour changes the app');
await a.locator('#colorRow').scrollIntoViewIfNeeded(); await a.screenshot({ path: path.join(shots, 'phone-android-colours.png') }); ok(await wide(a), 'it fits');
await a.reload(); ok(await a.getAttribute('html', 'data-color') === 'ocean', 'kept, from the very first moment'); await a.evaluate(() => window.Hustl.ready);
await a.click('.radio-key[data-screen="settings"]'); await a.click('[data-theme-choice="dark"]'); ok(await until(a, () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#6aa8dc'), 'with a lighter shade at night');
await a.click('.radio-key[data-screen="tasks"]'); await a.screenshot({ path: path.join(shots, 'phone-android-colours-dark.png') }); await a.click('.radio-key[data-screen="settings"]');
await a.locator('#colorRow [data-color="amber"]').click(); ok(await until(a, () => !document.documentElement.dataset.color), 'and back');

console.log('\n▶ an older database');
fake.no224 = true; fake.e2e = false;
const { page: o } = await device('old'); await signIn(o, 'oldie'); await o.waitForSelector('#acctSignedIn:not([hidden])'); await until(o, () => !!window.HustlChat.me);
db.follows.push({ follower_id: uid('oldie'), followee_id: uid('akash') }, { follower_id: uid('akash'), followee_id: uid('oldie') }); await o.evaluate(() => window.HustlChat.refresh()); await o.click('.radio-key[data-screen="chats"]'); await chat(o, 'akash');
await o.fill('#composerText', 'old db'); await o.click('#composerSend'); ok(await until(o, () => !/waiting|sending/.test(document.querySelector('#noteList').textContent)) && db.messages.at(-1).body === 'old db', 'chats still work, unlocked');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
