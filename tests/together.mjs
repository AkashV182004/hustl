// Replies, reactions, deleting (chats and groups), polls, profile pictures, tasks given to a friend, challenges: on two or three
// phones, also offline and with an older database.   Run: node tests/together.mjs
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
const device = (name, opts = {}) => makeDevice(browser, { name, base, fake, errors, ...pixel, locale: 'en-GB', colorScheme: 'light', ...opts });
const until = (page, fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);
const toast = (page, t) => until(page, x => [...document.querySelectorAll('.toast')].some(e => e.textContent.includes(x)), t);
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= screen.width + 1);
const uid = n => [...db.users.values()].find(u => u.username === n).id;
const has = (page, sel, t) => until(page, ([s, x]) => document.querySelector(s)?.textContent.includes(x), [sel, t]);
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64');

const { page: a } = await device('akash'); await signIn(a, 'akash'); await a.waitForSelector('#acctSignedIn:not([hidden])');
const { page: m } = await device('maya'); await signIn(m, 'maya'); await m.waitForSelector('#acctSignedIn:not([hidden])');
const { page: s } = await device('sam'); await signIn(s, 'sam'); await s.waitForSelector('#acctSignedIn:not([hidden])');
for (const p of [a, m, s]) await until(p, () => !!window.HustlChat.me);
const friends = (x, y) => db.follows.push({ follower_id: uid(x), followee_id: uid(y) }, { follower_id: uid(y), followee_id: uid(x) });
friends('akash', 'maya'); friends('akash', 'sam');
for (const p of [a, m, s]) { await p.evaluate(() => window.HustlChat.refresh()); await p.click('.radio-key[data-screen="chats"]'); }

console.log('\n▶ replies and reactions');
await a.locator('#friendsList .person', { hasText: 'maya' }).locator('.person-open').click(); await m.locator('#friendsList .person-open').click();
await a.fill('#composerText', 'Dinner on Friday?'); await a.click('#composerSend'); await has(m, '#noteList', 'Dinner on Friday?');
await m.locator('.note-msg', { hasText: 'Dinner' }).locator('.msg-more').click();
ok(await m.locator('#msgDlg').isVisible() && await m.locator('#msgDelete').isHidden() && (await m.locator('#msgText').textContent()) === 'akash: Dinner on Friday?' && await wide(m), '⋯ on a message: react, reply, copy; you can’t delete another’s');
await m.screenshot({ path: path.join(shots, 'phone-android-msgmenu.png') });
await m.locator('.msg-emoji', { hasText: '❤️' }).click();
ok(await until(a, () => document.querySelector('#noteList .msg-react')?.textContent === '❤️') && await m.locator('.msg-react[aria-pressed="true"]').count() === 1, 'a reaction shows on both phones at once');
await a.locator('#noteList .msg-react').click(); ok(await until(m, () => document.querySelector('#noteList .msg-react')?.textContent === '❤️ 2'), 'tap it to join in');
await m.locator('#noteList .msg-react').click(); ok(await until(a, () => document.querySelector('#noteList .msg-react')?.textContent === '❤️'), 'and again to take it back');
await m.locator('.note-msg', { hasText: 'Dinner' }).locator('.msg-more').click(); await m.click('#msgReply');
ok((await m.locator('#convo .reply-bar').textContent()).includes('Replying to akash: Dinner on Friday?') && await wide(m), 'reply: says what you answer');
await m.fill('#composerText', '<b>Yes!</b>'); await m.click('#composerSend');
ok(await has(a, '#noteList .msg-quote', 'You') && (await a.locator('.msg-quote').textContent()).includes('Dinner on Friday?') && await m.locator('#convo .reply-bar').isHidden() && await a.locator('#noteList .note-body b').count() === 0, 'the answer shows it (only text)');
await a.screenshot({ path: path.join(shots, 'phone-android-reply.png') });
await a.locator('.msg-quote').click(); ok(await until(a, () => document.querySelector('.note-msg.found')), 'tapping it goes there');
await m.evaluate(() => { const li = [...document.querySelectorAll('.note-msg')][0], t = new Touch({ identifier: 1, target: li, clientX: 50, clientY: 300 }); li.dispatchEvent(new TouchEvent('touchstart', { touches: [t], bubbles: true })); });
ok(await until(m, () => document.querySelector('#msgDlg').open), 'pressing and holding opens the menu too'); await m.click('#msgClose');

console.log('\n▶ deleting');
await a.locator('.note-msg', { hasText: 'Dinner' }).first().locator('.msg-more').click(); await a.click('#msgDelete'); await a.locator('#confirmDlg [data-close]').click(); ok(db.messages.every(x => !x.deleted), 'asked first');
await a.locator('.note-msg', { hasText: 'Dinner' }).first().locator('.msg-more').click(); await a.click('#msgDelete'); await a.click('#confirmOk');
ok(await until(m, () => document.querySelector('.note-msg.gone')?.textContent.includes('Message deleted')) && !(await m.locator('#noteList').textContent()).includes('Dinner on Friday') && db.messages[0].body === null && await m.locator('.note-msg.gone .msg-more').count() === 0, 'gone on both phones, also where it was quoted');
await a.context().setOffline(true); await a.locator('.note-msg', { hasText: 'Yes!' }).locator('.msg-more').click(); await a.locator('.msg-emoji').first().click(); ok(await toast(a, 'offline') && await a.locator('.msg-react').count() === 0, 'offline: says so and changes nothing'); await a.context().setOffline(false);
await a.setInputFiles('#photoPick', { name: 'p.png', mimeType: 'image/png', buffer: png }); await until(a, () => document.querySelectorAll('#noteList .polaroid').length === 1 && /Sent/.test(document.querySelector('#noteList').textContent)); await until(a, () => !/sending|waiting/.test(document.querySelector('#noteList').textContent));
ok(db.files.size === 1, 'a photo…'); await a.locator('.note-msg.photo .msg-more').click(); await a.click('#msgDelete'); await a.click('#confirmOk'); for (let i = 0; i < 40 && db.files.size; i++) await a.waitForTimeout(100);
ok(db.files.size === 0 && await until(m, () => document.querySelectorAll('.note-msg.gone').length === 2), '…is deleted with its file');
fake.no223 = true; const { page: o } = await device('old'); await signIn(o, 'maya'); await o.waitForSelector('#acctSignedIn:not([hidden])'); await o.click('.radio-key[data-screen="chats"]'); await o.locator('#friendsList .person-open').first().click();
ok(await has(o, '#noteList', 'Yes!') && await o.locator('.msg-more').count() === 0, 'an older database: chats work, without these'); await o.fill('#composerText', 'old way'); await o.click('#composerSend'); ok(await has(a, '#noteList', 'old way'), 'and sending too'); fake.no223 = false; await o.context().close();
await a.click('#convoBack'); await m.click('#convoBack');

console.log('\n▶ polls and more in a group');
await a.click('#groupNew'); await a.fill('#groupName', 'Trip'); await a.click('#groupNewSave'); await until(a, () => document.querySelector('#groupPeopleDlg').open);
for (const n of ['maya', 'sam']) { await a.locator('#groupFriends button', { hasText: n }).click(); await has(a, '#groupPeopleList', n + ' · invited'); } await a.click('#groupPeopleClose');
for (const p of [m, s]) { await p.evaluate(() => window.HustlGroups.refresh()); await p.locator('#groupsList').getByRole('button', { name: 'Join' }).click(); await until(p, () => document.querySelector('#groupDlg').open); }
await a.evaluate(() => window.HustlGroups.refresh());
await a.click('#groupAdd'); await a.click('#groupPoll'); await a.locator('#pollForm [type=submit]').click(); ok(await a.locator('#pollMsg').textContent() === 'Ask a question.', 'a poll needs a question');
await a.fill('#pollQ', 'Train or bus?'); await a.locator('#pollOpts input').nth(0).fill('Train'); await a.locator('#pollOpts input').nth(1).fill('train '); await a.locator('#pollForm [type=submit]').click(); await a.locator('#pollOpts input').nth(1).fill('Train'); await a.locator('#pollForm [type=submit]').click();
ok((await a.locator('#pollMsg').textContent()).includes('two different'), 'and two different answers'); await a.locator('#pollOpts input').nth(1).fill('<b>Bus</b>'); await a.click('#pollMore'); await a.locator('#pollOpts input').nth(2).fill('Car'); await a.screenshot({ path: path.join(shots, 'phone-android-poll-new.png') }); await a.locator('#pollForm [type=submit]').click();
ok(await until(m, () => document.querySelectorAll('.poll-opt').length === 3) && await m.locator('.poll-opt b').first().textContent() === '0' && await m.locator('.poll-opt span b').count() === 0 && await wide(m), 'everyone sees it (only text)');
await m.locator('.poll-opt').nth(0).click(); await s.locator('.poll-opt').nth(1).click();
ok(await until(a, () => document.querySelector('.poll-note').textContent.startsWith('2 votes')) && (await a.locator('.poll').textContent()).includes('maya'), 'votes show at once, with names'); await s.locator('.poll-opt').nth(0).click();
ok(await until(a, () => document.querySelectorAll('.poll-opt b')[0].textContent === '2' && document.querySelectorAll('.poll-opt b')[1].textContent === '0'), 'one answer each: a new one replaces it');
await a.locator('#groupNotes').evaluate(e => { e.scrollTop = 1e6; }); await a.screenshot({ path: path.join(shots, 'phone-android-poll.png') });
await a.locator('.poll .linkish').click(); ok(await until(s, () => document.querySelector('.poll-note').textContent.includes('closed')) && await s.locator('.poll-opt').first().isDisabled(), 'its maker closes it');
await m.fill('#groupText', 'See you'); await m.click('#groupSend'); await has(s, '#groupNotes', 'See you'); await s.locator('.note-msg', { hasText: 'See you' }).locator('.msg-more').click(); ok(await s.locator('#msgReport').isVisible(), 'a message can be reported'); await s.locator('.msg-emoji', { hasText: '👍' }).click(); ok(await until(m, () => document.querySelector('#groupNotes .msg-react')?.textContent === '👍'), 'reactions in groups');
await s.locator('.note-msg', { hasText: 'See you' }).locator('.msg-more').click(); await s.click('#msgReply'); await s.fill('#groupText', 'Yes'); await s.click('#groupSend'); ok(await has(a, '#groupNotes .msg-quote', 'See you'), 'replies');
await m.locator('.note-msg', { hasText: 'See you' }).first().locator('.msg-more').click(); await m.click('#msgDelete'); await m.click('#confirmOk'); ok(await until(a, () => document.querySelector('#groupNotes .note-msg.gone')) && (await a.locator('#groupNotes .msg-quote').textContent()).includes('Message deleted'), 'deleting');
for (const p of [a, m, s]) await p.click('#groupClose');

console.log('\n▶ profile pictures');
await m.click('.radio-key[data-screen="settings"]'); ok(await m.locator('#picRemove').isHidden() && await m.locator('#picMe .avatar').count() === 1, 'starts with your initials');
await m.setInputFiles('#picFile', { name: 'x.svg', mimeType: 'text/html', buffer: Buffer.from('<svg onload=alert(1)>') }); ok(await toast(m, 'choose a photo') && db.pictures.size === 0, 'only photos');
await m.setInputFiles('#picFile', { name: 'me.png', mimeType: 'image/png', buffer: png }); ok(await toast(m, 'Picture saved') && await until(m, () => !!document.querySelector('#picMe .avatar.pic img')) && db.pictures.get(uid('maya')).startsWith('/9j/') && db.pictures.get(uid('maya')).length < 40000, 'saved as a small JPEG');
await m.locator('#picBox').scrollIntoViewIfNeeded(); await m.screenshot({ path: path.join(shots, 'phone-android-picture.png') }); ok(await wide(m), 'it fits');
await a.evaluate(() => window.HustlChat.refresh()); ok(await until(a, () => !!document.querySelector('#friendsList .avatar.pic img')) && (await a.locator('#friendsList .avatar.pic img').first().getAttribute('src')).startsWith('data:image/jpeg;base64,/9j/'), 'friends see it'); await a.screenshot({ path: path.join(shots, 'phone-android-pictures.png') });
const sent = fake.picsSent; await a.evaluate(() => window.HustlChat.refresh()); await a.waitForTimeout(300); ok(fake.picsSent === sent, 'downloaded once, not every time');
await s.evaluate(async () => { const p = window.HustlPics.all; for (const k in p) p[k].asked = 0; await window.HustlGroups.refresh(); }); ok(await until(s, id => !!window.HustlPics.get(id), uid('maya')), 'people in a group together see it too');
db.pictures.set(uid('akash'), '<script>'); db.profiles.get(uid('akash')).avatar_at = new Date().toISOString(); await m.evaluate(() => window.HustlChat.refresh()); await m.waitForTimeout(400); ok(await m.evaluate(id => window.HustlPics.get(id), uid('akash')) === null, 'anything that isn’t a JPEG is ignored');
await m.click('#picRemove'); ok(await toast(m, 'Picture removed') && db.pictures.size === 1, 'removed'); await a.evaluate(() => window.HustlChat.refresh()); ok(await until(a, () => !document.querySelector('#friendsList .avatar.pic')), 'and gone for friends');

console.log('\n▶ giving a task');
await a.click('.radio-key[data-screen="tasks"]'); await a.evaluate(async () => { await window.Hustl.addTask('Bring the <b>projector</b>'); window.Hustl.render(); });
await a.locator('#taskList .task-text', { hasText: 'projector' }).click(); ok(await wide(a), 'Give is in a task’s pop-up'); await a.screenshot({ path: path.join(shots, 'phone-android-taskedit.png') }); await a.click('#taskEditGive');
ok(await a.inputValue('#giveText') === 'Bring the <b>projector</b>', 'with its words'); await a.click('#giveSend'); ok(await a.locator('#giveMsg').textContent() === 'Choose a friend.', 'to whom?');
await a.locator('#giveFriends button', { hasText: 'maya' }).click(); await a.fill('#giveDay', day(1)); await a.click('#giveSend'); ok(await toast(a, 'Given to maya'), 'given'); await a.locator('.toast button', { hasText: 'Remove from my list' }).click(); ok(await until(a, () => window.Hustl.state.tasks.every(t => t.deleted || !t.text.includes('projector'))), 'and taken off your own list if you like');
await m.click('.radio-key[data-screen="tasks"]'); ok(await until(m, () => !document.querySelector('#giveCard').hidden) && (await m.locator('#giveCardTitle').textContent()) === 'akash gave you a task' && await m.locator('#giveCardList b').count() === 0 && await wide(m), 'the friend gets a card on Tasks (only text)'); await m.screenshot({ path: path.join(shots, 'phone-android-given.png') });
await m.getByRole('button', { name: /^Add it/ }).click(); ok(await until(m, d => window.Hustl.state.tasks.filter(t => t.text.includes('projector') && t.day === d).length === 1, day(1)) && await m.locator('#giveCard').isHidden(), 'adds it, for that day');
await a.click('.radio-key[data-screen="chats"]'); await a.click('[data-friend-tab="lists"]'); ok(await has(a, '#givenList', 'maya · added it'), 'the giver sees that'); await a.locator('#givenSec').scrollIntoViewIfNeeded(); await a.screenshot({ path: path.join(shots, 'phone-android-given-list.png') });
await m.evaluate(async () => { const t = window.Hustl.state.tasks.find(x => x.text.includes('projector')); await window.Hustl.toggleTask(t.id); }); for (let i = 0; i < 40 && db.offers[0].status !== 'done'; i++) await m.waitForTimeout(100); await a.evaluate(() => window.HustlGive.refresh());
ok(db.offers[0].status === 'done' && await has(a, '#givenList', 'done ✓'), 'and when it’s done');
await a.click('#givenNew'); await a.fill('#giveText', 'Second'); await a.locator('#giveFriends button', { hasText: 'maya' }).click(); await a.click('#giveSend'); await until(a, () => !document.querySelector('#giveDlg').open); await m.evaluate(() => window.HustlGive.refresh()); await m.getByRole('button', { name: /^No thanks/ }).click(); await until(m, () => document.querySelector('#giveCard').hidden); await a.evaluate(() => window.HustlGive.refresh()); ok(await has(a, '#givenList', 'said no') && await m.evaluate(() => !window.Hustl.state.tasks.some(t => t.text === 'Second')), '"No thanks" adds nothing'); await a.getByRole('button', { name: 'Clear: Second' }).click(); ok(await until(a, () => !document.querySelector('#givenList').textContent.includes('Second')), 'and can be cleared');
await a.goto(base + '?go=given#tasks'); await a.evaluate(() => window.Hustl.ready); ok(await until(a, () => !document.querySelector('#screen-tasks').hidden), 'its notification opens Tasks');

console.log('\n▶ challenges');
await a.click('.radio-key[data-screen="chats"]'); await a.click('[data-friend-tab="streaks"]'); await a.click('#chalNew'); await a.click('#chalSave'); ok(await a.locator('#chalMsg').textContent() === 'Give it a name.', 'needs a name');
await a.fill('#chalName', 'Walk <i>30</i> min'); await a.locator('#chalIcons button', { hasText: '🚶' }).click(); await a.locator('#chalDays button', { hasText: '7 days' }).click(); await a.screenshot({ path: path.join(shots, 'phone-android-chal-new.png') }); await a.click('#chalSave');
ok(await until(a, () => document.querySelector('#chalDlg').open && document.querySelectorAll('.chal-day').length === 7) && await a.locator('#chalTitle i').count() === 0, 'made: a week to tick'); await a.locator('#chalBody .money-cat', { hasText: 'maya' }).click(); ok(await toast(a, 'maya is invited'), 'invite a friend');
await a.locator('.chal-day.today').click(); await a.waitForTimeout(300);
ok(await until(a, () => document.querySelector('.chal-day.today.on') && document.querySelector('.chal-person').textContent.includes('1 of 7')) && db.challenges[0].members[0].done.size === 1 && await a.locator('.chal-day').nth(3).isDisabled(), 'tick today; not the future');
await m.click('.radio-key[data-screen="chats"]'); await m.evaluate(() => window.HustlChallenges.refresh()); await m.click('[data-friend-tab="streaks"]'); ok(await m.locator('#chalCount').textContent() === '1' && (await m.locator('#chalList').textContent()).includes('akash invites you to “Walk <i>30</i> min”, 7 days'), 'the friend is asked'); await m.locator('#chalList').getByRole('button', { name: 'Join' }).click(); ok(await until(m, () => document.querySelector('#chalDlg').open && document.querySelectorAll('.chal-person').length === 2) && await wide(m), 'joins and sees everyone'); await m.screenshot({ path: path.join(shots, 'phone-android-chal.png') });
await m.context().setOffline(true); await m.locator('.chal-day.today').click(); ok(await until(m, () => document.querySelector('.chal-day.today.on')) && db.challenges[0].members[1].done.size === 0, 'ticking works offline'); await m.context().setOffline(false); await m.evaluate(() => dispatchEvent(new Event('online'))); for (let i = 0; i < 40 && !db.challenges[0].members[1].done.size; i++) await m.waitForTimeout(100); ok(db.challenges[0].members[1].done.size === 1, 'and goes out later');
await m.click('#chalClose'); await m.getByRole('button', { name: 'Walk <i>30</i> min: today' }).click(); ok(await until(m, () => document.querySelector('.chal-tick').getAttribute('aria-pressed') === 'false'), 'or from the list, also untick');
await m.locator('#chalList .list-card').click(); await m.locator('#chalBody .linkish.danger').click(); await m.click('#confirmOk'); ok(await until(m, () => window.HustlChallenges.list.length === 0), 'leave'); await a.locator('#chalBody .linkish.danger').click(); await a.click('#confirmOk'); ok(await until(a, () => window.HustlChallenges.list.length === 0) && db.challenges.length === 0, 'delete');
fake.no223 = true; for (const p of [s]) { await p.evaluate(() => Promise.all([window.HustlChallenges.refresh(), window.HustlGive.refresh()])); ok(await until(p, () => document.querySelector('#chalSec').hidden && document.querySelector('#givenSec').hidden), 'an older database: not offered'); } fake.no223 = false;
await a.click('.radio-key[data-screen="settings"]'); await a.click('#acctSignOut'); await a.waitForSelector('#acctSignin:not([hidden])'); ok(await a.evaluate(() => window.HustlGive.offers.length === 0 && window.HustlChallenges.list.length === 0 && Object.keys(window.HustlPics.all).length === 0), 'signing out puts it all away');

ok(errors.length === 0, 'no console errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.close();
console.log(state.failures ? `\n${state.failures} check(s) failed` : '\nAll checks passed');
process.exit(state.failures ? 1 : 0);
