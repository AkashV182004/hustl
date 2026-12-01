// Voice notes (recording and playing, with a pretend microphone) and group chats on three phones; the chat rules.
// Run: node tests/groups.mjs
import { chromium, devices } from 'playwright';
import path from 'node:path';
import { startServer, checker, device as makeDevice, signIn, shots } from './harness.mjs';
import { createFakeServer } from './fake-server.mjs';

const { server, base } = await startServer();
const fake = createFakeServer();
const db = fake.db;
const { ok, state } = checker();
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const errors = [];
const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
const uid = n => [...db.users.values()].find(u => u.username === n).id;
const fresh = page => page.evaluate(() => window.HustlGroups.refresh());
const has = (page, t, sel = '#groupNotes') => until(page, ([s, x]) => document.querySelector(s).textContent.includes(x), [sel, t]);

console.log('\n▶ chat rules');
const { page: n } = await device('newcomer', { newcomer: true });
ok(await n.locator('#tourCard').isVisible(), 'a newcomer is offered the tour'); await n.click('#tourNo');
await n.click('.radio-key[data-screen="chats"]'); ok(await n.locator('#rulesPanel').isHidden() && await n.locator('#chatsSignedOut').isVisible(), 'signed out: no rules yet');
await signIn(n, 'newbie'); await n.waitForSelector('#acctSignedIn:not([hidden])'); await n.click('.radio-key[data-screen="chats"]');
ok(await n.locator('#rulesPanel').isVisible() && await n.locator('#chatsSignedIn').isHidden() && await wide(n), 'before chatting, the rules');
await n.screenshot({ path: path.join(shots, 'phone-android-rules.png') });
await n.click('#rulesYes'); ok(await n.locator('#chatsSignedIn').isVisible(), '"I agree" opens the chats');
await n.reload(); await n.evaluate(() => window.Hustl.ready); await n.click('.radio-key[data-screen="chats"]'); ok(await until(n, () => !document.querySelector('#chatsSignedIn').hidden) && await n.locator('#rulesPanel').isHidden(), 'asked once');
await n.context().close();

const { page: a } = await device('akash'); await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])');
const { page: m } = await device('maya'); await signIn(m, 'maya'); await m.waitForSelector('#acctSignedIn:not([hidden])');
const { page: s } = await device('sam'); await signIn(s, 'sam'); await s.waitForSelector('#acctSignedIn:not([hidden])');
for (const p of [a, m, s]) await until(p, () => !!window.HustlChat.me);
const friends = (x, y) => db.follows.push({ follower_id: uid(x), followee_id: uid(y) }, { follower_id: uid(y), followee_id: uid(x) });
friends('akash', 'maya'); friends('akash', 'sam');
for (const p of [a, m, s]) { await p.evaluate(() => window.HustlChat.refresh()); await p.click('.radio-key[data-screen="chats"]'); }

console.log('\n▶ voice notes');
await a.locator('#friendsList .person-open', { hasText: '' }).first().waitFor();
await a.locator('#friendsList .person', { hasText: 'maya' }).locator('.person-open').click();
ok(await a.locator('#composerVn').isVisible() && await a.locator('#composerSend').isHidden(), 'an empty box: record instead of send');
await a.fill('#composerText', 'hi'); ok(await a.locator('#composerVn').isHidden() && await a.locator('#composerSend').isVisible(), 'with words: send'); await a.fill('#composerText', '');
await a.click('#composerVn'); await a.waitForSelector('.vn-bar'); await a.waitForTimeout(600);
ok(/^0:0\d \/ 2:00$/.test(await a.locator('.vn-bar .vn-time').textContent()) && await wide(a), 'recording, with the time'); await a.screenshot({ path: path.join(shots, 'phone-android-voicenote-rec.png') });
await a.locator('.vn-bar button', { hasText: 'Cancel' }).click(); await a.waitForTimeout(200);
ok(await a.locator('.vn-bar').count() === 0 && db.messages.length === 0, 'cancelled: nothing is sent');
await a.click('#composerVn'); await a.waitForSelector('.vn-bar'); await a.waitForTimeout(1600); await a.locator('.vn-bar button', { hasText: 'Send' }).click();
ok(await until(a, () => document.querySelectorAll('#noteList .vn-play').length === 1 && document.querySelector('#noteList .note-status').textContent.includes('Sent')), 'sent');
const vm = db.messages[0], file = db.files.get(vm.media_path);
ok(vm.media_type === 'audio' && /_[12]\.(webm|m4a)$/.test(vm.media_path) && /^audio\/(webm|mp4)$/.test(file.contentType) && Buffer.from(file.data, 'base64').length > 500, `as a small ${file.contentType} file that knows its length`);
ok(await until(m, () => window.HustlChat.messages.length === 1) && (await m.locator('#friendsList').textContent()).includes('🎤 Voice note'), 'the friend sees there is one');
await m.locator('#friendsList .person-open').click();
await m.locator('#noteList .vn-btn').click();
ok(await until(m, () => document.querySelector('#noteList .vn-btn').textContent === '❚❚'), 'and plays it'); await m.screenshot({ path: path.join(shots, 'phone-android-voicenote.png') });
ok(await until(m, () => document.querySelector('#noteList .vn-btn').textContent === '▶', null, 9000) && await wide(m), 'to the end');
await a.click('#composerVn'); await a.waitForSelector('.vn-bar'); await a.waitForTimeout(400); await a.click('#convoBack'); await a.waitForTimeout(300);
ok(!(await a.evaluate(() => window.HustlVnote.recording)) && db.messages.length === 1, 'leaving the chat stops recording and sends nothing');
await a.locator('#friendsList .person', { hasText: 'maya' }).locator('.person-open').click(); await a.context().setOffline(true); await a.click('#composerVn'); await a.waitForSelector('.vn-bar'); await a.waitForTimeout(1100); await a.locator('.vn-bar button', { hasText: 'Send' }).click();
ok(await until(a, () => document.querySelector('#noteList').textContent.includes('waiting to send')), 'offline: it waits'); await a.context().setOffline(false); await a.evaluate(() => dispatchEvent(new Event('online')));
ok(await until(a, () => !/waiting|sending/.test(document.querySelector('#noteList').textContent)) && db.messages.length === 2, 'and goes out later'); await a.click('#convoBack'); await m.click('#convoBack');

console.log('\n▶ a group');
ok(await a.locator('#groupsSec').isVisible() && await wide(a), 'Groups above the friends');
await a.click('#groupNew'); await a.click('#groupNewSave'); ok(await a.locator('#groupNewMsg').textContent() === 'Give it a name.', 'needs a name');
await a.fill('#groupName', 'Trip <b>'); await a.locator('#groupIcons button', { hasText: '✈️' }).click(); await a.click('#groupNewSave');
ok(await until(a, () => document.querySelector('#groupPeopleDlg').open), 'made; asks who to invite');
await a.locator('#groupFriends button', { hasText: 'maya' }).click(); await until(a, () => document.querySelector('#groupPeopleList').textContent.includes('maya · invited')); await a.locator('#groupFriends button', { hasText: 'sam' }).click(); await until(a, () => document.querySelector('#groupPeopleList').textContent.includes('sam · invited')); await a.click('#groupPeopleClose');
await a.fill('#groupText', 'Early message'); await a.click('#groupSend');
for (const p of [m, s]) await fresh(p);
ok((await m.locator('#groupsList').textContent()).includes('akash invites you to the group “Trip <b>”') && await m.evaluate(() => window.HustlGroups.messages.length) === 0 && await m.locator('.nav-badge').textContent() === '1', 'invited friends see the invitation, not the messages');
await m.getByRole('button', { name: 'Join' }).click(); ok(await until(m, () => document.querySelector('#groupDlg').open) && !(await m.locator('#groupNotes').textContent()).includes('Early'), 'joins; earlier messages stay unseen');
await s.getByRole('button', { name: 'Join' }).click(); await until(s, () => document.querySelector('#groupDlg').open);
await a.fill('#groupText', '<img src=x onerror="window.__p=1"> hello all'); await a.click('#groupSend');
ok(await has(m, 'hello all') && await has(s, 'hello all') && await m.locator('.group-from', { hasText: 'akash' }).count() === 1 && !(await m.evaluate(() => window.__p)), 'a message reaches everyone at once, with the name (only text)');
await m.fill('#groupText', 'Hi from Maya'); await m.click('#groupSend'); await s.fill('#groupText', 'Sam here'); await s.click('#groupSend');
ok(await has(a, 'Sam here') && await has(a, 'Hi from Maya'), 'everyone can write');
ok(fake.pushCalls.some(c => c.device === 'maya' && c.body.type === 'message'), 'and the server is asked to notify');
await a.click('#groupVn'); await a.waitForSelector('#groupForm .vn-bar'); await a.waitForTimeout(1200); await a.locator('#groupForm .vn-bar button', { hasText: 'Send' }).click();
ok(await until(s, () => document.querySelectorAll('#groupNotes .vn-play').length === 1), 'voice notes work in groups'); await s.locator('#groupNotes .vn-btn').click(); ok(await until(s, () => document.querySelector('#groupNotes .vn-btn').textContent === '❚❚'), 'and play');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64');
await m.setInputFiles('#groupPick', { name: 'p.png', mimeType: 'image/png', buffer: png }); ok(await until(a, () => !!document.querySelector('#groupNotes .polaroid img')), 'so do photos');
await a.evaluate(() => { document.querySelector('#groupNotes').scrollTop = 1e6; }); await a.screenshot({ path: path.join(shots, 'phone-android-group.png') }); ok(await wide(a), 'it fits');
await m.click('#groupClose'); await a.fill('#groupText', 'unread one'); await a.click('#groupSend'); ok(await until(m, () => document.querySelector('#groupsList .unread')?.textContent === '1') && await until(m, () => document.querySelector('.nav-badge')?.textContent === '1'), 'unread ones are counted');
await m.locator('#groupsList .list-card').click(); ok(await until(m, () => !document.querySelector('.nav-badge')), 'and cleared when read'); await fresh(m); ok(await m.locator('.nav-badge').count() === 0, 'for good');
await m.context().setOffline(true); await m.fill('#groupText', 'from the train'); await m.click('#groupSend'); ok(await has(m, 'waiting to send'), 'offline: waits'); await m.context().setOffline(false); await m.evaluate(() => dispatchEvent(new Event('online'))); ok(await has(a, 'from the train') && db.group_messages.filter(x => x.body === 'from the train').length === 1, 'and goes out once');

console.log('\n▶ people');
await m.click('#groupPeople'); ok(await m.locator('#groupInviteBox').isHidden() && await m.locator('#groupPeopleList .btn').count() === 0 && await m.locator('#groupLeave').textContent() === 'Leave this group', 'a member can’t invite or take out');
await m.screenshot({ path: path.join(shots, 'phone-android-group-people.png') });
await m.uncheck('#groupMute'); ok(await toast(m, 'Muted'), 'but can mute');
await m.getByRole('button', { name: 'Report or block sam' }).click(); ok(await until(m, () => document.querySelector('#reportDlg').open) && (await m.locator('#reportWho').textContent()) === 'sam', 'and report someone who isn’t a friend');
await m.check('#reportForm input[value="spam"]'); await m.check('#reportBlock'); await m.locator('#reportForm [type=submit]').click(); ok(await toast(m, 'Report sent') && db.blocks.length === 1, 'and block them');
await fresh(m); await m.locator('#groupsList .list-card').click(); ok(await until(m, () => !document.querySelector('#groupNotes').textContent.includes('Sam here')), 'whose messages are then gone for you');
await m.click('#groupPeople'); await m.click('#groupLeave'); await m.click('#confirmOk'); ok(await until(m, () => window.HustlGroups.groups.length === 0) && await m.locator('#groupDlg').isHidden(), 'leave');
await fresh(a); await a.click('#groupPeople'); await a.click('#groupRename'); await a.fill('#groupName', 'Goa'); await a.click('#groupNewSave'); ok(await until(a, () => document.querySelector('#groupTitle').textContent === '✈️ Goa'), 'the owner renames it');
await a.click('#groupPeople'); await a.getByRole('button', { name: 'Take sam out' }).click(); await until(a, () => !document.querySelector('#groupPeopleList').textContent.includes('sam')); await fresh(s); ok(await toast(s, 'no longer in it'), 'and takes someone out');
await a.click('#groupLeave'); await a.click('#confirmOk'); ok(await until(a, () => window.HustlGroups.groups.length === 0) && db.groups.length === 0 && db.group_messages.length === 0, 'and deletes it (asked first)');
fake.no222 = true; await s.evaluate(() => window.HustlGroups.refresh()); ok(await until(s, () => document.querySelector('#groupsSec').hidden), 'a database without groups: not offered');
fake.no222 = false;

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
