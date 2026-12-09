// The "cal" server function's logic: your tasks, reminders, group events and countdowns as an .ics calendar (RFC 5545),
// for Google Calendar or the iPhone calendar to subscribe to. Plain JavaScript, so tests/calfn.mjs can run it in Node.

export async function hashToken(token) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token)));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export const tokenOk = t => typeof t === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(t);

const pad = n => String(n).padStart(2, '0');
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const utc = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const dateOnly = k => String(k).slice(0, 10).replace(/-/g, '');
const nextDate = k => { const [y, m, d] = String(k).slice(0, 10).split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d + 1)); return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}`; };
const byDay = mask => DAYS.filter((_, i) => mask & (1 << i)).join(',');
// Text in a calendar: backslash, ; , and new lines are escaped; anything that could end the line is gone.
export const esc = s => String(s ?? '').replace(/\r?\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/[\\;,]/g, c => '\\' + c).replace(/\n/g, '\\n');
// Lines longer than 75 bytes are folded (a new line starting with a space), never inside a character.
export function fold(line) {
  const out = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}
// The clock in a time zone, as 20261210T183000 (for TZID=…).
function wall(ms, tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return `${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
  } catch { return null; }
}
const RULE = { day: 'FREQ=DAILY', week: 'FREQ=WEEKLY', month: 'FREQ=MONTHLY', year: 'FREQ=YEARLY' };

export function calendar(feed, now = new Date()) {
  const stamp = utc(now), L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hustl//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Hustl', 'X-WR-CALDESC:Tasks\\, reminders and group events from Hustl', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  const ev = lines => L.push('BEGIN:VEVENT', `DTSTAMP:${stamp}`, ...lines, 'END:VEVENT');
  const idOk = id => /^[0-9a-f-]{36}$/i.test(String(id));
  for (const t of (feed && feed.tasks) || []) {
    if (!idOk(t.id) || !t.text) continue;
    const first = t.daily ? String(t.created_at || now.toISOString()).slice(0, 10) : t.day;
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(first || ''))) continue;
    const done = !t.daily && t.done_at;
    const rule = t.daily ? (t.weekdays && byDay(t.weekdays) ? `RRULE:FREQ=WEEKLY;BYDAY=${byDay(t.weekdays)}` : 'RRULE:FREQ=DAILY') : null;
    ev([`UID:task-${t.id}@hustl`, `DTSTART;VALUE=DATE:${dateOnly(first)}`, `DTEND;VALUE=DATE:${nextDate(first)}`, `SUMMARY:${esc((done ? '✓ ' : '☐ ') + t.text)}`,
      ...(rule ? [rule] : []), 'TRANSP:TRANSPARENT', 'CATEGORIES:Task']);
  }
  for (const a of (feed && feed.alarms) || []) {
    const at = Date.parse(a.due_at);
    if (!idOk(a.id) || !a.text || isNaN(at)) continue;
    let rule = RULE[a.repeat] || null;
    if (a.repeat === 'week' && a.weekdays && byDay(a.weekdays)) rule += `;BYDAY=${byDay(a.weekdays)}`;
    const local = rule && a.tz ? wall(at, a.tz) : null;
    const start = local ? `DTSTART;TZID=${a.tz}:${local}` : `DTSTART:${utc(new Date(at))}`;
    ev([`UID:reminder-${a.id}@hustl`, start, 'DURATION:PT15M', `SUMMARY:${esc('⏰ ' + a.text)}`, ...(rule ? [`RRULE:${rule}`] : []), 'CATEGORIES:Reminder']);
  }
  const SAY = { yes: 'You’re going', maybe: 'You might go', no: 'You can’t go' };
  for (const e of (feed && feed.events) || []) {
    const at = Date.parse(e.at);
    if (!idOk(e.id) || !e.title || isNaN(at)) continue;
    ev([`UID:event-${e.id}@hustl`, `DTSTART:${utc(new Date(at))}`, 'DURATION:PT2H', `SUMMARY:${esc('📅 ' + e.title + (e.grp ? ` (${e.grp})` : ''))}`,
      ...(e.place ? [`LOCATION:${esc(e.place)}`] : []), `DESCRIPTION:${esc([e.grp ? `Group: ${e.grp}` : '', SAY[e.answer] || 'Answer in Hustl'].filter(Boolean).join('\n'))}`, 'CATEGORIES:Event']);
  }
  for (const c of (feed && feed.countdowns) || []) {   // "Semester exam": the day itself, all day
    if (!idOk(c.id) || !c.title || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.on_day || ''))) continue;
    ev([`UID:countdown-${c.id}@hustl`, `DTSTART;VALUE=DATE:${dateOnly(c.on_day)}`, `DTEND;VALUE=DATE:${nextDate(c.on_day)}`, `SUMMARY:${esc('⏳ ' + c.title)}`,
      'TRANSP:TRANSPARENT', 'CATEGORIES:Countdown']);
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}
