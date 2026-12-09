// The "cal" server function's logic (supabase/functions/cal/core.mjs): tasks, reminders and group events as a calendar.
// Run: node tests/calfn.mjs
import { createHash } from 'node:crypto';
import { calendar, hashToken, tokenOk, esc, fold } from '../supabase/functions/cal/core.mjs';

let failures = 0;
const ok = (c, m) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); if (!c) failures++; };
const id = n => `${n}1111111-1111-4111-8111-111111111111`;
const NOW = new Date('2026-12-09T05:00:00Z');

console.log('\n▶ the link');
ok(await hashToken('hello') === createHash('sha256').update('hello').digest('hex'), 'the secret is hashed with SHA-256 (as the phone does)');
ok(tokenOk('a'.repeat(32)) && tokenOk('Ab_-'.repeat(8)) && !tokenOk('short') && !tokenOk('x'.repeat(65)) && !tokenOk("a'; drop table--aaaaaaaaaaaaaaa") && !tokenOk(null), 'only a sensible secret is looked up');

console.log('\n▶ the calendar');
const feed = {
  tasks: [
    { id: id(1), text: 'Pay rent, today; really', day: '2026-12-10', daily: false, done_at: null },
    { id: id(2), text: 'Gym', daily: true, weekdays: 18, created_at: '2026-12-01T10:00:00Z' },
    { id: id(3), text: 'Water plants', daily: true, weekdays: null, created_at: '2026-12-02T10:00:00Z' },
    { id: id(4), text: 'Old one', day: '2026-12-05', daily: false, done_at: '2026-12-05T10:00:00Z' },
    { id: 'not-a-uuid', text: 'skipped', day: '2026-12-10' },
    { id: id(5), text: 'Sneaky\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:injected', day: '2026-12-11', daily: false },
  ],
  alarms: [
    { id: id(6), text: 'Call mom', due_at: '2026-12-10T12:30:00Z', repeat: null },
    { id: id(7), text: 'Standup', due_at: '2026-12-10T04:00:00Z', repeat: 'week', weekdays: 0b0111110, tz: 'Asia/Kolkata' },
    { id: id(8), text: 'Rent', due_at: '2026-12-31T04:30:00Z', repeat: 'month', tz: 'Asia/Kolkata' },
  ],
  events: [{ id: id(9), title: 'Movie night with everyone from college, the long version of the name', at: '2026-12-12T18:00:00+05:30', place: 'PVR, Forum Mall', grp: 'College', answer: 'yes' }],
  countdowns: [{ id: id('a'), title: 'Semester exam', on_day: '2027-02-12' }, { id: id('b'), title: 'Bad day', on_day: '12 Feb' }],
};
const out = calendar(feed, NOW), lines = out.split('\r\n');
ok(out.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n') && out.endsWith('END:VCALENDAR\r\n') && !/[^\r]\n/.test(out), 'a calendar file, with CRLF line ends');
ok(lines.every(l => new TextEncoder().encode(l).length <= 75), 'no line longer than 75 bytes');
const ev = lines.filter(l => l === 'BEGIN:VEVENT');
ok(ev.length === 10 && !out.includes('not-a-uuid') && !out.includes('Bad day'), 'every task, reminder, event and countdown (nothing odd)');
const unfold = out.replace(/\r\n /g, '');
ok(unfold.includes('SUMMARY:☐ Pay rent\\, today\\; really') && unfold.includes('DTSTART;VALUE=DATE:20261210') && unfold.includes('DTEND;VALUE=DATE:20261211'), 'a task is an all-day event on its day');
ok(unfold.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,TH') && unfold.includes('SUMMARY:☐ Water plants') && /UID:task-3[\s\S]*?RRULE:FREQ=DAILY/.test(unfold), 'daily and weekly tasks repeat');
ok(unfold.includes('SUMMARY:✓ Old one'), 'a finished one shows ✓');
ok(unfold.includes('SUMMARY:☐ Sneaky\\nEND:VEVENT\\nBEGIN:VEVENT\\nSUMMARY:injected') && (out.match(/^BEGIN:VEVENT$/gm) || []).length === 10, 'words can’t break out of their line');
ok(unfold.includes('DTSTART:20261210T123000Z') && unfold.includes('SUMMARY:⏰ Call mom'), 'a reminder at its time');
ok(unfold.includes('DTSTART;TZID=Asia/Kolkata:20261210T093000') && unfold.includes('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR') && unfold.includes('RRULE:FREQ=MONTHLY'), 'repeating reminders keep their clock time where they were set');
ok(unfold.includes('DTSTART:20261212T123000Z') && unfold.includes('LOCATION:PVR\\, Forum Mall') && unfold.includes('(College)') && unfold.includes('You’re going'), 'a group event, with its place and your answer');
ok(/UID:countdown-[^\r]*\r\nDTSTART;VALUE=DATE:20270212\r\nDTEND;VALUE=DATE:20270213\r\nSUMMARY:⏳ Semester exam/.test(out.replace(/DTSTAMP:[^\r]*\r\n/g, '')), 'a countdown is an all-day event on its day');
ok(calendar({}, NOW).includes('X-WR-CALNAME:Hustl') && calendar(null, NOW).split('BEGIN:VEVENT').length === 1, 'an empty calendar is still a calendar');
ok(esc('a\\b') === 'a\\\\b' && fold('x'.repeat(200)).split('\r\n').every(l => l.length <= 75) && fold('é'.repeat(60)).split('\r\n ').join('') === 'é'.repeat(60), 'escaping and folding (never inside a letter)');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
