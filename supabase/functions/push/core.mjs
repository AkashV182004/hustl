// The "push" function's logic, kept free of Supabase/Deno specifics so tests/pushfn.mjs can run it in Node.
//
//   POST {"type":"due"}    — from the database's schedule (every 30 s), with the x-cron-secret header:
//                            push every reminder that has just come due to all of its owner's devices,
//                            the morning summaries whose time has come, new chat messages, report alerts,
//                            bills coming up, countdowns, split news and shared list news.
//   POST {"type":"added", "alarm_id", "endpoint"} — from the app, signed in: tell the owner's other devices
//                            that a reminder was added (the device that added it is left out).
//
//   POST {"type":"message"} — from the app, signed in, right after sending a chat message: notify the friend now
//                            (the 30-second run is the backstop).
//
// ctx = { db, send(subscription, message), env: { CRON_SECRET }, now() }
// db  = { advanceAlarms(), claimMessages(senderId | null), claimReports(), claimBills(), claimSplits(), claimLists(), claimGroups(senderId | null), claimFriends(), claimEvenings(), claimCountdowns(), claimSummaries(), dueAlarms(nowISO), markPushed(id, atISO), subscriptionsFor(userId), deleteSubscription(endpoint),
//         userFromToken(jwt), alarmFor(id, userId) }

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// The reminder's time, written the way the person reads it (their device told us its time zone).
export function whenText(iso, tz) {
  try {
    return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz || 'UTC' }).format(new Date(iso));
  } catch {
    return new Date(iso).toUTCString();
  }
}

async function pushToAll(ctx, subs, message) {
  let sent = 0;
  for (const sub of subs) {
    try {
      const r = await ctx.send(sub, { ...message, body: message.due_at ? message.body.replace('{when}', whenText(message.due_at, sub.tz)) : message.body });
      if (r.gone) await ctx.db.deleteSubscription(sub.endpoint);
      else if (r.status >= 200 && r.status < 300) sent++;
    } catch (e) {
      console.error('push failed', e && e.message);
    }
  }
  return sent;
}

export async function sendDue(ctx) {
  const now = ctx.now();
  const due = await ctx.db.dueAlarms(now.toISOString());
  let sent = 0;
  for (const a of due) {
    if (a.pushed_at && a.pushed_at >= a.due_at) continue;           // already sent for this due time (a snooze sets a new one)
    await ctx.db.markPushed(a.id, now.toISOString());                // first, so a slow send can't make it go out twice
    const subs = await ctx.db.subscriptionsFor(a.user_id);
    sent += await pushToAll(ctx, subs, { kind: 'due', title: '⏰ Reminder', body: `${a.text}\n{when}`, due_at: a.due_at, tag: 'alarm-' + a.id, alarm: a.id });
  }
  return { due: due.length, sent };
}

// "5 tasks today, 2 top priorities and 1 reminder" + the first few. null = nothing on, so nothing is sent.
export function summaryMessage(s) {
  const n = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : null);
  const parts = [n(s.tasks, 'task today', 'tasks today'), n(s.priorities, 'top priority', 'top priorities'), n(s.reminders, 'reminder', 'reminders')].filter(Boolean);
  if (!parts.length && !s.unfinished) return null;
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || 'Nothing planned yet';
  const items = (s.first_items || []).slice(0, 3).map(t => `• ${String(t).length > 60 ? String(t).slice(0, 59) + '…' : t}`);
  const left = s.unfinished ? [`${n(s.unfinished, 'unfinished task', 'unfinished tasks')} from earlier`] : [];
  return { kind: 'summary', title: '☀️ Good morning', body: [line, ...items, ...left].join('\n'), tag: 'summary' };
}

export async function sendSummaries(ctx) {
  let sent = 0;
  for (const s of await ctx.db.claimSummaries()) {   // claimed = marked as sent for today, so never twice
    const message = summaryMessage(s);
    if (message) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(s.user_id), message);
  }
  return sent;
}

// One notification per friend, however many messages: the newest, and how many there are.
export function chatMessages(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.recipient_id}:${r.sender_id}`;
    groups.set(k, { ...r, n: (groups.get(k)?.n || 0) + 1 });
  }
  return [...groups.values()].map(g => {
    const said = g.photo && !g.body ? '📷 Photo' : String(g.body || '').replace(/\s+/g, ' ').trim();
    const text = !g.preview ? (g.n > 1 ? `${g.n} new messages` : 'New message') : (g.n > 1 ? `${g.n} new messages: ` : '') + (said.length > 140 ? said.slice(0, 139) + '…' : said);
    return { to: g.recipient_id, message: { kind: 'chat', title: g.sender_name, body: text, tag: 'chat-' + g.sender_id, chat: g.sender_id } };
  });
}
export async function sendMessages(ctx, sender = null) {
  let sent = 0;
  for (const m of chatMessages(await ctx.db.claimMessages(sender))) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(m.to), m.message);
  return sent;
}

const REASONS = { spam: 'spam or scam', harassment: 'bullying or harassment', inappropriate: 'inappropriate content', impersonation: 'pretending to be someone', other: 'something else' };
export async function sendReportAlerts(ctx) {
  let sent = 0;
  for (const r of await ctx.db.claimReports()) {
    const body = r.reports > 1 ? `${r.reports} new reports to look at` : `For ${REASONS[r.reason] || 'something'}. Open Settings to read it.`;
    sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(r.user_id), { kind: 'report', title: '⚑ New report', body, tag: 'report' });
  }
  return sent;
}

const rupees = n => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: Math.round(n * 100) % 100 ? 2 : 0 });
const BILLS = { food: 'Food', groceries: 'Groceries', transport: 'Travel', shopping: 'Shopping', bills: 'Bill', fun: 'Fun', health: 'Health', study: 'Study', other: 'Bill' };
// "Rent is due tomorrow: ₹8,000". Several for one person become one notification.
export function billMessages(rows) {
  const by = new Map();
  for (const r of rows) by.set(r.user_id, [...(by.get(r.user_id) || []), r]);
  return [...by].map(([to, list]) => {
    const line = r => `${r.note || BILLS[r.category] || 'Bill'}: ${rupees(r.amount)}, due ${r.days === 0 ? 'today' : r.days === 1 ? 'tomorrow' : `in ${r.days} days`}`;
    list.sort((a, b) => a.days - b.days);
    return { to, message: { kind: 'bill', title: list.length > 1 ? `🧾 ${list.length} bills coming up` : '🧾 Bill coming up', body: list.slice(0, 4).map(line).join('\n'), tag: 'bill' } };
  });
}
export async function sendBills(ctx) {
  let sent = 0;
  for (const m of billMessages(await ctx.db.claimBills())) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(m.to), m.message);
  return sent;
}
// "⏳ 7 days: Semester exam". Several for one person become one notification.
export function countdownMessages(rows) {
  const by = new Map();
  for (const r of rows) by.set(r.user_id, [...(by.get(r.user_id) || []), r]);
  return [...by].map(([to, list]) => {
    const line = r => r.days === 0 ? `${r.title}: today is the day` : `${r.title}: ${r.days === 1 ? 'tomorrow' : `in ${r.days} days`}`;
    list.sort((a, b) => a.days - b.days);
    const one = list.length === 1 ? list[0] : null;
    return { to, message: { kind: 'countdown', title: one ? (one.days === 0 ? `⏳ ${one.title} is today` : `⏳ ${one.days === 1 ? 'Tomorrow' : `${one.days} days`}: ${one.title}`) : `⏳ ${list.length} days coming up`,
      body: one ? (one.days === 0 ? 'Good luck! You’ve got this.' : 'Open Hustl to get ready.') : list.slice(0, 4).map(line).join('\n'), tag: 'countdown' } };
  });
}
export async function sendCountdowns(ctx) {
  let sent = 0;
  for (const m of countdownMessages(await ctx.db.claimCountdowns())) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(m.to), m.message);
  return sent;
}
export function splitMessage(e) {
  const what = `${rupees(e.amount)} for ${e.note}`;
  const body = !e.preview ? 'Open Hustl to see it.'
    : e.kind === 'new' ? `Your share: ${what}` : e.kind === 'paid' ? `Says they paid ${what}. Tap to confirm.`
    : e.kind === 'settled' ? `Got your ${what}. You’re settled.` : `Says ${what} isn’t theirs.`;
  return { kind: 'split', title: `${e.from_name} · ${e.kind === 'new' ? 'split a bill with you' : 'split'}`, body, tag: 'split' };
}
export async function sendSplits(ctx) {
  let sent = 0;
  for (const e of await ctx.db.claimSplits()) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(e.user_id), splitMessage(e));
  return sent;
}

export function listMessage(e) {
  const name = `${e.icon} ${e.list_name}`, some = (e.items || []).map(t => (String(t).length > 40 ? String(t).slice(0, 39) + '…' : t));
  const body = !e.preview ? 'Open Hustl to see it.' : e.kind === 'invite' ? `Invites you to ${name}`
    : `Added ${some.join(', ')}${e.n > some.length ? ` and ${e.n - some.length} more` : ''}`;
  return { kind: 'list', title: e.kind === 'invite' ? `${e.from_name} · shared list` : `${e.from_name} · ${e.preview ? name : 'shared list'}`, body, tag: 'list-' + e.list_id };
}
export async function sendLists(ctx) {
  let sent = 0;
  for (const e of await ctx.db.claimLists()) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(e.user_id), listMessage(e));
  return sent;
}

// One notification per group, however many messages: the newest, and how many there are. Invitations separately.
export function groupMessages(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.recipient_id}:${r.group_id}:${r.kind}`;
    groups.set(k, { ...r, n: (groups.get(k)?.n || 0) + 1 });
  }
  return [...groups.values()].map(g => {
    const base = { kind: 'group', tag: 'group-' + g.group_id, group: g.group_id }, name = `${g.icon} ${g.group_name}`;
    if (g.kind === 'invite') return { to: g.recipient_id, message: { ...base, title: `${g.sender_name} · group`, body: g.preview ? `Invites you to ${name}` : 'Open Hustl to see it.' } };
    const said = String(g.body || '').replace(/\s+/g, ' ').trim(), text = said.length > 140 ? said.slice(0, 139) + '…' : said;
    return { to: g.recipient_id, message: { ...base, title: name, body: !g.preview ? (g.n > 1 ? `${g.n} new messages` : 'New message') : `${g.n > 1 ? `${g.n} new messages. ` : ''}${g.sender_name}: ${text}` } };
  });
}
export async function sendGroups(ctx, sender = null) {
  let sent = 0;
  for (const m of groupMessages(await ctx.db.claimGroups(sender))) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(m.to), m.message);
  return sent;
}
export function friendMessage(e) {
  const t = String(e.text || ''), say = { task: `Gave you a task: ${t}`, task_accepted: `Added your task: ${t}`, task_declined: `Can’t do: ${t}`, task_done: `Done ✓ ${t}`, challenge: `Invites you to ${t}`, deck: `Shared a study set: ${t}` }[e.kind] || t;
  const go = e.kind === 'challenge' ? 'challenges' : e.kind === 'deck' ? 'study' : 'given';
  return { kind: 'friend', go, title: e.from_name, body: e.preview ? say : 'Open Hustl to see it.', tag: go === 'challenges' ? 'challenge' : go };
}
export async function sendFriends(ctx) {
  let sent = 0;
  for (const e of await ctx.db.claimFriends()) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(e.user_id), friendMessage(e));
  return sent;
}
// What is left, and a nudge to add the day's spending (never amounts). null = nothing to say.
export function eveningMessage(e) {
  if (!e.tasks_left && (e.spent > 0 || !e.tasks_done)) return null;
  const items = (e.first_items || []).slice(0, 3).map(t => `• ${String(t).length > 60 ? String(t).slice(0, 59) + '…' : t}`);
  const line = e.tasks_left ? `${e.tasks_left} ${e.tasks_left === 1 ? 'task' : 'tasks'} left today${e.tasks_done ? `, ${e.tasks_done} done ✓` : ''}` : `All ${e.tasks_done} done today 🎉`;
  return { kind: 'evening', title: '🌙 Evening check-in', body: [line, ...items, ...(e.spent ? [] : ['Tap to add today’s spending'])].join('\n'), tag: 'evening' };
}
export async function sendEvenings(ctx) {
  let sent = 0;
  for (const e of await ctx.db.claimEvenings()) { const m = eveningMessage(e); if (m) sent += await pushToAll(ctx, await ctx.db.subscriptionsFor(e.user_id), m); }
  return sent;
}

export async function handle(req, ctx) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'bad request' }, 400); }

  if (body.type === 'due') {
    if (!ctx.env.CRON_SECRET || req.headers.get('x-cron-secret') !== ctx.env.CRON_SECRET) return json({ error: 'forbidden' }, 403);
    const extra = async (name, work) => { try { return await work(); } catch (e) { console.error(name, e && (e.message || e)); return null; } };   // never holds up reminders
    await extra('advance', () => ctx.db.advanceAlarms());     // repeating reminders nobody dismissed come round again
    const out = await sendDue(ctx);
    out.summaries = await extra('summaries', () => sendSummaries(ctx));
    out.messages = await extra('messages', () => sendMessages(ctx));
    out.reports = await extra('reports', () => sendReportAlerts(ctx));
    out.bills = await extra('bills', () => sendBills(ctx));
    out.countdowns = await extra('countdowns', () => sendCountdowns(ctx));
    out.splits = await extra('splits', () => sendSplits(ctx));
    out.lists = await extra('lists', () => sendLists(ctx));
    out.groups = await extra('groups', () => sendGroups(ctx));
    out.friends = await extra('friends', () => sendFriends(ctx));
    out.evenings = await extra('evenings', () => sendEvenings(ctx));
    return json(out);
  }

  if (body.type === 'added') {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const user = token ? await ctx.db.userFromToken(token) : null;
    if (!user) return json({ error: 'sign in first' }, 401);
    const a = typeof body.alarm_id === 'string' ? await ctx.db.alarmFor(body.alarm_id, user.id) : null;
    if (!a) return json({ error: 'not found' }, 404);
    if (a.done_at || a.deleted) return json({ sent: 0 });
    const subs = (await ctx.db.subscriptionsFor(user.id)).filter(s => s.endpoint !== body.endpoint);
    const sent = await pushToAll(ctx, subs, { kind: 'added', title: '⏰ New reminder', body: `${a.text}\n{when}`, due_at: a.due_at, tag: 'alarm-new-' + a.id, alarm: a.id });
    return json({ sent });
  }

  if (body.type === 'message') {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const user = token ? await ctx.db.userFromToken(token) : null;
    if (!user) return json({ error: 'sign in first' }, 401);
    const direct = await sendMessages(ctx, user.id);   // only this person's own messages
    let grouped = 0;
    try { grouped = await sendGroups(ctx, user.id); } catch (e) { console.error('groups', e && (e.message || e)); }
    return json({ sent: direct + grouped });
  }

  return json({ error: 'unknown type' }, 400);
}
