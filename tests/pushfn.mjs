// The "push" server function's logic (supabase/functions/push/core.mjs) with a stand-in database.
// Run: node tests/pushfn.mjs
import { handle, whenText, summaryMessage, chatMessages, groupMessages, eveningMessage, friendMessage, countdownMessages } from '../supabase/functions/push/core.mjs';

let failures = 0;
const ok = (c, m) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); if (!c) failures++; };

const NOW = new Date('2026-11-07T19:00:30Z');
const iso = (mins) => new Date(NOW.getTime() + mins * 60000).toISOString();
const alarms = [
  { id: 'a1', user_id: 'u1', text: 'Leave for the gig', due_at: iso(-0.5), pushed_at: null, done_at: null, deleted: false },
  { id: 'a2', user_id: 'u1', text: 'Later today', due_at: iso(60), pushed_at: null, done_at: null, deleted: false },
  { id: 'a3', user_id: 'u2', text: 'Maya: call home', due_at: iso(-1), pushed_at: null, done_at: null, deleted: false },
  { id: 'a4', user_id: 'u1', text: 'Snoozed', due_at: iso(-0.2), pushed_at: iso(-10), done_at: null, deleted: false },   // pushed before its snooze
];
let subs = [
  { user_id: 'u1', endpoint: 'https://push.example/laptop', p256dh: 'k', auth: 'a', tz: 'Asia/Kolkata' },
  { user_id: 'u1', endpoint: 'https://push.example/phone', p256dh: 'k', auth: 'a', tz: 'Asia/Kolkata' },
  { user_id: 'u1', endpoint: 'https://push.example/old', p256dh: 'k', auth: 'a', tz: 'UTC' },
  { user_id: 'u2', endpoint: 'https://push.example/maya', p256dh: 'k', auth: 'a', tz: 'Europe/London' },
];
let summaries = [];
let messages = [], reports = [], bills = [], cds = [], splits = [], lists = [], grp = [], eves = [], fr = [], advanced = 0;
const db = {
  async advanceAlarms() { advanced++; },
  async claimMessages(sender) { const m = messages.filter(x => !sender || x.sender_id === sender); messages = messages.filter(x => !m.includes(x)); return m; },
  async claimReports() { const r = reports; reports = []; return r; },
  async claimBills() { const b = bills; bills = []; return b; },
  async claimCountdowns() { const c = cds; cds = []; return c; },
  async claimSplits() { const s = splits; splits = []; return s; },
  async claimFriends() { const s = fr; fr = []; return s; },
  async claimGroups() { const s = grp; grp = []; return s; },
  async claimEvenings() { const s = eves; eves = []; return s; },
  async claimLists() { const s = lists; lists = []; return s; },
  async claimSummaries() { const s = summaries; summaries = []; return s; },
  async dueAlarms(nowISO) { return alarms.filter(a => !a.done_at && !a.deleted && a.due_at <= nowISO).map(a => ({ ...a })); },
  async markPushed(id, at) { alarms.find(a => a.id === id).pushed_at = at; },
  async subscriptionsFor(u) { return subs.filter(s => s.user_id === u); },
  async deleteSubscription(e) { subs = subs.filter(s => s.endpoint !== e); },
  async userFromToken(t) { return t === 'good-token-u1' ? { id: 'u1' } : null; },
  async alarmFor(id, u) { return alarms.find(a => a.id === id && a.user_id === u) || null; },
};
let pushes = [];
const send = async (sub, msg) => { pushes.push({ to: sub.endpoint, ...msg }); return { status: sub.endpoint.endsWith('/old') ? 410 : 201, gone: sub.endpoint.endsWith('/old') }; };
const ctx = { db, send, env: { CRON_SECRET: 's3cret' }, now: () => NOW };
const call = (body, headers = {}) => handle(new Request('https://fn.example/push', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), ctx);

console.log('\n▶ the schedule (due reminders)');
ok((await call({ type: 'due' })).status === 403, 'without the schedule secret: refused');
ok((await call({ type: 'due' }, { 'x-cron-secret': 'wrong' })).status === 403, 'with a wrong secret: refused');
let r = await (await call({ type: 'due' }, { 'x-cron-secret': 's3cret' })).json();
const to = id => pushes.filter(p => p.alarm === id).map(p => p.to).sort();
ok(JSON.stringify(to('a1')) === JSON.stringify(['https://push.example/laptop', 'https://push.example/old', 'https://push.example/phone']), 'a due reminder goes to every device of its owner');
ok(JSON.stringify(to('a3')) === '["https://push.example/maya"]', "and only theirs (Maya's reminder reaches only Maya)");
ok(to('a2').length === 0, 'reminders not yet due are not sent');
ok(JSON.stringify(to('a4')) === JSON.stringify(['https://push.example/laptop', 'https://push.example/phone']), 'a snoozed reminder is sent again at its new time (the removed device is skipped)');
const msg = pushes.find(p => p.alarm === 'a1' && p.to.endsWith('/phone'));
ok(msg.kind === 'due' && msg.title === '⏰ Reminder' && msg.tag === 'alarm-a1' && msg.body.startsWith('Leave for the gig\n'), 'message: "⏰ Reminder", the text, and a tag that matches the app');
ok(msg.body.includes(whenText(alarms[0].due_at, 'Asia/Kolkata')) && /00:30|0:30/.test(msg.body), `the time is shown in the person's own time zone (${msg.body.split('\n')[1]})`);
ok(!subs.some(s => s.endpoint.endsWith('/old')), 'a device that no longer exists is removed');
ok(r.sent === 5, `count of messages delivered (${r.sent})`);
pushes = [];
r = await (await call({ type: 'due' }, { 'x-cron-secret': 's3cret' })).json();
ok(pushes.length === 0, 'the next run does not send the same reminders again');

console.log('\n▶ morning summaries');
summaries = [{ user_id: 'u1', tasks: 5, priorities: 2, unfinished: 1, reminders: 1, first_items: ['Pay rent', 'Gym', 'x'.repeat(90)] }, { user_id: 'u2', tasks: 0, priorities: 0, unfinished: 0, reminders: 0, first_items: null }];
pushes = [];
r = await (await call({ type: 'due' }, { 'x-cron-secret': 's3cret' })).json();
ok(pushes.length === 2 && pushes.every(x => x.title === '☀️ Good morning' && x.kind === 'summary' && x.tag === 'summary') && pushes.every(x => !x.to.endsWith('/maya')), 'goes to each of the person’s devices; a day with nothing on is skipped');
ok(pushes[0].body.split('\n')[0] === '5 tasks today, 2 top priorities and 1 reminder' && pushes[0].body.includes('\n• Pay rent\n• Gym\n') && pushes[0].body.endsWith('\n1 unfinished task from earlier') && pushes[0].body.length < 240, 'says what’s on, and the first few');
ok(summaryMessage({ tasks: 1, priorities: 0, unfinished: 0, reminders: 0, first_items: ['{when} {x}'] }).body === '1 task today\n• {when} {x}', 'one task; odd text is left alone');
ok(summaryMessage({ tasks: 0, priorities: 0, unfinished: 2, reminders: 0 }).body === 'Nothing planned yet\n2 unfinished tasks from earlier', 'only unfinished ones → mentions them');
const realClaim = db.claimSummaries; db.claimSummaries = async () => { throw new Error('database busy'); };
alarms.push({ id: 'a9', user_id: 'u2', text: 'Still rings', due_at: iso(-0.1), pushed_at: null, done_at: null, deleted: false });
pushes = [];
ok((await call({ type: 'due' }, { 'x-cron-secret': 's3cret' })).status === 200 && pushes.some(x => x.alarm === 'a9'), 'a problem with summaries never holds up reminders');
db.claimSummaries = realClaim;

console.log('\n▶ chat messages');
const msgOf = (o = {}) => ({ sender_id: 'u2', recipient_id: 'u1', sender_name: 'Maya', body: 'Hi there', photo: false, preview: true, ...o });
messages = [msgOf()];
pushes = [];
await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 2 && pushes.every(p => p.kind === 'chat' && p.title === 'Maya' && p.body === 'Hi there' && p.tag === 'chat-u2' && p.chat === 'u2') && !pushes.some(p => p.to.endsWith('/maya')), 'a new message notifies the other person’s devices, with who and what');
pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 0, 'once');
ok(chatMessages([msgOf(), msgOf({ body: 'second' }), msgOf({ sender_id: 'u3', sender_name: 'Sam' })]).map(m => m.message.body).join('|') === '2 new messages: second|Hi there', 'several from one friend are one notification');
ok(chatMessages([msgOf({ body: 'secret', preview: false })])[0].message.body === 'New message' && chatMessages([msgOf({ body: 'secret', preview: false }), msgOf({ body: 'x', preview: false })])[0].message.body === '2 new messages', 'with the text hidden if they chose that');
ok(chatMessages([msgOf({ body: null, photo: true })])[0].message.body === '📷 Photo' && chatMessages([msgOf({ body: 'x'.repeat(500) })])[0].message.body.length === 140, 'photos say so; long ones are shortened');
ok((await call({ type: 'message' })).status === 401, 'not signed in: refused');
messages = [msgOf({ sender_id: 'u1', recipient_id: 'u2', sender_name: 'Akash', body: 'from me' }), msgOf({ sender_id: 'u9', recipient_id: 'u2', body: 'someone else’s' })];
pushes = [];
r = await (await call({ type: 'message' }, { authorization: 'Bearer good-token-u1' })).json();
ok(r.sent === 1 && pushes.length === 1 && pushes[0].to.endsWith('/maya') && pushes[0].body === 'from me' && messages.length === 1, 'sending one notifies straight away, and only your own messages');

console.log('\n▶ report alerts and repeating reminders');
reports = [{ user_id: 'u1', reports: 1, reason: 'harassment' }]; messages = [];
pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 2 && pushes[0].title === '⚑ New report' && pushes[0].body.includes('bullying or harassment') && pushes[0].kind === 'report', 'you are told about a new report, without its contents');
reports = [{ user_id: 'u1', reports: 3, reason: 'spam' }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes[0].body === '3 new reports to look at', 'several at once are one notification');
ok(advanced > 0, 'each run also brings repeating reminders round');

console.log('\n▶ bills and splits');
bills = [{ user_id: 'u1', note: 'Rent', category: 'bills', amount: '8000.00', due_on: '2026-11-10', days: 3 }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 2 && pushes.every(p => p.kind === 'bill' && p.title === '🧾 Bill coming up' && p.body === 'Rent: ₹8,000, due in 3 days'), 'a bill coming up goes to every device of its owner');
bills = [{ user_id: 'u1', note: 'Rent', category: 'bills', amount: 8000, days: 3 }, { user_id: 'u1', note: '', category: 'health', amount: 99.5, days: 0 }, { user_id: 'u2', note: 'Wifi', category: 'bills', amount: 5, days: 1 }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.find(p => p.to.endsWith('/phone')).body === 'Health: ₹99.50, due today\nRent: ₹8,000, due in 3 days' && pushes.find(p => p.to.endsWith('/phone')).title === '🧾 2 bills coming up' && pushes.find(p => p.to.endsWith('/maya')).body === 'Wifi: ₹5, due tomorrow', 'several are one notification, soonest first');
cds = [{ user_id: 'u1', title: 'Semester exam', on_day: '2026-12-16', days: 7 }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 2 && pushes.every(p => p.kind === 'countdown' && p.title === '⏳ 7 days: Semester exam' && p.body === 'Open Hustl to get ready.'), 'a countdown: 7 days to go, to every device');
cds = [{ user_id: 'u2', title: 'Trip', days: 0 }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 1 && pushes[0].title === '⏳ Trip is today' && pushes[0].body.startsWith('Good luck'), 'and on the day');
const many = countdownMessages([{ user_id: 'a', title: 'Exam', days: 30 }, { user_id: 'a', title: 'Party', days: 1 }, { user_id: 'b', title: 'Trip', days: 1 }]);
ok(many.length === 2 && many[0].message.title === '⏳ 2 days coming up' && many[0].message.body === 'Party: tomorrow\nExam: in 30 days' && many[1].message.title === '⏳ Tomorrow: Trip', 'several for one person are one notification, soonest first');
splits = [{ user_id: 'u2', kind: 'new', from_name: 'Akash', note: 'Dinner', amount: '333.33', preview: true }, { user_id: 'u1', kind: 'paid', from_name: 'Maya', note: 'Dinner', amount: 333.33, preview: false }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes[0].to.endsWith('/maya') && pushes[0].title === 'Akash · split a bill with you' && pushes[0].body === 'Your share: ₹333.33 for Dinner' && pushes[0].kind === 'split', 'a friend is told about their share');
ok(pushes[1].title === 'Maya · split' && !/333|Dinner/.test(pushes[1].body), 'without the details for people who hide them');
lists = [{ user_id: 'u2', kind: 'invite', from_name: 'Akash', list_id: 'l1', list_name: 'Shopping', icon: '🛒', n: 1, items: null, preview: true }, { user_id: 'u2', kind: 'added', from_name: 'Akash', list_id: 'l1', list_name: 'Shopping', icon: '🛒', n: 5, items: ['Milk', 'Eggs', 'x'.repeat(60)], preview: true }, { user_id: 'u2', kind: 'added', from_name: 'Akash', list_id: 'l1', list_name: 'Shopping', icon: '🛒', n: 1, items: ['Milk'], preview: false }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 3 && pushes[0].title === 'Akash · shared list' && pushes[0].body === 'Invites you to 🛒 Shopping' && pushes[0].kind === 'list', 'an invitation to a shared list');
ok(pushes[1].title === 'Akash · 🛒 Shopping' && pushes[1].body === `Added Milk, Eggs, ${'x'.repeat(39)}… and 2 more`, 'what was added to one');
ok(!/Milk|Shopping/.test(pushes[2].title + pushes[2].body), 'without the details for people who hide them');
grp = [{ group_id: 'g1', group_name: 'Trip', icon: '✈️', recipient_id: 'u2', sender_name: 'Akash', body: 'Hi', kind: 'message', preview: true }, { group_id: 'g1', group_name: 'Trip', icon: '✈️', recipient_id: 'u2', sender_name: 'Sam', body: '🎤 Voice note', kind: 'message', preview: true }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 1 && pushes[0].title === '✈️ Trip' && pushes[0].body === '2 new messages. Sam: 🎤 Voice note' && pushes[0].kind === 'group' && pushes[0].group === 'g1', 'a group: one notification, the newest message and how many');
ok(groupMessages([{ group_id: 'g', group_name: 'T', icon: 'x', recipient_id: 'a', sender_name: 'S', body: 'secret', kind: 'message', preview: false }])[0].message.body === 'New message' && groupMessages([{ group_id: 'g', group_name: 'T', icon: 'x', recipient_id: 'a', sender_name: 'S', body: null, kind: 'invite', preview: true }])[0].message.body === 'Invites you to x T', 'hidden if they chose that; invitations too');
eves = [{ user_id: 'u2', tasks_left: 2, tasks_done: 3, spent: 0, first_items: ['Call', 'Read'] }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 1 && pushes[0].kind === 'evening' && pushes[0].body === '2 tasks left today, 3 done ✓\n• Call\n• Read\nTap to add today’s spending', 'the evening check-in');
ok(eveningMessage({ tasks_left: 0, tasks_done: 2, spent: 3 }) === null && eveningMessage({ tasks_left: 0, tasks_done: 0, spent: 0 }) === null && eveningMessage({ tasks_left: 0, tasks_done: 2, spent: 0 }).body.startsWith('All 2 done') && !/spending/.test(eveningMessage({ tasks_left: 1, tasks_done: 0, spent: 1 }).body), 'nothing to say → nothing sent; spending only mentioned if none was added');
fr = [{ user_id: 'u2', kind: 'task', from_name: 'Akash', text: 'Bring cake', preview: true }, { user_id: 'u2', kind: 'challenge', from_name: 'Akash', text: '🚶 Walk', preview: false }]; pushes = []; await call({ type: 'due' }, { 'x-cron-secret': 's3cret' });
ok(pushes.length === 2 && pushes[0].title === 'Akash' && pushes[0].body === 'Gave you a task: Bring cake' && pushes[0].kind === 'friend' && pushes[0].go === 'given' && pushes[1].go === 'challenges' && pushes[1].body === 'Open Hustl to see it.', 'tasks from friends and challenges');
ok(friendMessage({ kind: 'task_done', from_name: 'M', text: 'x', preview: true }).body === 'Done ✓ x' && friendMessage({ kind: 'task_declined', from_name: 'M', text: 'x', preview: true }).body === 'Can’t do: x', 'and what became of them');
{ const d = friendMessage({ kind: 'deck', from_name: 'M', text: 'Chemistry', preview: true }); ok(d.body === 'Shared a study set: Chemistry' && d.go === 'study' && d.tag === 'study' && friendMessage({ kind: 'deck', from_name: 'M', text: 'x', preview: false }).body === 'Open Hustl to see it.', 'a shared study set opens Study'); }
const keep = { ...db };
for (const k of ['advanceAlarms', 'claimMessages', 'claimReports', 'claimBills', 'claimCountdowns', 'claimSplits', 'claimLists', 'claimGroups', 'claimFriends', 'claimEvenings']) db[k] = async () => { throw new Error('busy'); };
alarms.push({ id: 'a10', user_id: 'u2', text: 'Rings anyway', due_at: iso(-0.1), pushed_at: null, done_at: null, deleted: false });
pushes = [];
ok((await call({ type: 'due' }, { 'x-cron-secret': 's3cret' })).status === 200 && pushes.some(p => p.alarm === 'a10'), 'trouble with any of these never holds up reminders');
Object.assign(db, keep);

console.log('\n▶ "new reminder" for your other devices');
ok((await call({ type: 'added', alarm_id: 'a2' })).status === 401, 'not signed in: refused');
ok((await call({ type: 'added', alarm_id: 'a3' }, { authorization: 'Bearer good-token-u1' })).status === 404, "someone else's reminder: not found");
pushes = [];
r = await (await call({ type: 'added', alarm_id: 'a2', endpoint: 'https://push.example/laptop' }, { authorization: 'Bearer good-token-u1' })).json();
ok(JSON.stringify(pushes.map(p => p.to)) === '["https://push.example/phone"]', 'goes to your other devices, not the one that added it');
ok(pushes[0].title === '⏰ New reminder' && pushes[0].kind === 'added' && pushes[0].body.startsWith('Later today'), 'message: "⏰ New reminder" with the text and time');

console.log('\n▶ browsers calling it');
const pre = await handle(new Request('https://fn.example/push', { method: 'OPTIONS' }), ctx);
ok(pre.status === 200 && pre.headers.get('Access-Control-Allow-Origin') === '*', 'answers the browser pre-flight (CORS)');
ok((await handle(new Request('https://fn.example/push'), ctx)).status === 405, 'only POST');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
