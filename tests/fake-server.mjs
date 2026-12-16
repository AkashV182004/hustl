// In-memory stand-in for the Supabase backend, used by tests/fake-supabase.js through Playwright.
// It mirrors the rules in supabase.sql (which tests/sql.mjs checks against real Postgres):
// own rows only, last write wins for tasks, larger count wins for the log, profiles visible only to connections,
// messages only within a mutual follow. Realtime events go to every subscribed page (see harness.mjs).
import { randomUUID } from 'node:crypto';

const ADJ = ['vinyl', 'velvet', 'amber', 'mellow', 'groovy', 'golden', 'dusty', 'smoky'];
const NOUN = ['fox', 'owl', 'tiger', 'raven', 'otter', 'lynx', 'sparrow', 'wolf'];
const pick = a => a[Math.floor(Math.random() * a.length)];
const WEEK = 7 * 24 * 60 * 60 * 1000;
const pg = v => (v ? new Date(v).toISOString().replace('Z', '+00:00') : v); // Postgres-style timestamps

export function createFakeServer() {
  const db = { users: new Map(), profiles: new Map(), tasks: new Map(), log: new Map(), notes: new Map(), alarms: new Map(), expenses: new Map(), budgets: new Map(), incomes: new Map(), money_repeats: new Map(), money_goals: new Map(), money_goal_moves: new Map(), splits: [], day_plans: new Map(), lists: [], groups: [], group_messages: [], ai_reports: [], study_decks: new Map(), task_templates: new Map(), countdowns: new Map(), taskFiles: new Map(), calendar: new Map(), offers: [], challenges: [], pictures: new Map(), device_keys: [], streak_share: new Map(), summary: new Map(), notify: new Map(), ages: new Map(), mcp: [], deckOffers: [], upi: new Map(), admins: new Set(), blocks: [], reports: [], follows: [], messages: [], files: new Map() };
  const subscribers = new Set();
  const emit = (table, eventType, row) => subscribers.forEach(fn => fn({ table, eventType, new: { ...row } }));
  let clock = 0;
  const tick = () => { clock = Math.max(Date.now(), clock + 1); return new Date(clock).toISOString(); };
  const rls = { error: { code: '42501', message: 'new row violates row-level security policy' } };

  const connected = (uid, other) => db.follows.some(f =>
    (f.follower_id === uid && f.followee_id === other) || (f.followee_id === uid && f.follower_id === other));
  const isBlocked = (a, b) => db.blocks.some(x => (x.blocker === a && x.blocked === b) || (x.blocker === b && x.blocked === a));
  const mutual = (a, b) => !isBlocked(a, b) && db.follows.some(f => f.follower_id === a && f.followee_id === b)
    && db.follows.some(f => f.follower_id === b && f.followee_id === a);
  const match = (row, filters) => filters.every(([op, col, val]) =>
    op === 'eq' ? row[col] === val
      : op === 'in' ? val.includes(row[col])
        : op === 'is' ? (row[col] ?? null) === val
          : op === 'gt' ? new Date(row[col]) > new Date(val) : true);

  // "changed since" queries, like the server: filtered, oldest change first, limited. Rows sent are counted (api.rowsSent).
  const changed = (table, rows, p) => {
    const out = rows.filter(r => match(r, p.filters || [])).sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at)).slice(0, p.limit || 1000);
    api.rowsSent[table] = (api.rowsSent[table] || 0) + out.length;
    return out;
  };

  function newProfile(uid) {
    let handle;
    do { handle = `${pick(ADJ)}-${pick(NOUN)}-${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`; }
    while ([...db.profiles.values()].some(p => p.handle === handle));
    const [a, n] = handle.split('-');
    db.profiles.set(uid, { id: uid, handle, display_name: `${a[0].toUpperCase()}${a.slice(1)} ${n[0].toUpperCase()}${n.slice(1)}` });
  }

  async function handle(op, p) {
    if (op === 'broadcast') { if (!api.down && p.uid) { api.broadcasts = (api.broadcasts || 0) + 1; subscribers.forEach(fn => fn({ table: '__broadcast', name: p.name, event: p.event, payload: p.payload, from: p.from })); } return { data: null }; }
    if (api.down) return { error: { message: "TypeError: Failed to fetch" } };   // tests can make the server unreachable
    if (op === 'rpc' && p.fn === 'register_user') {   // mirrors supabase.sql: username → "<name>@hustl.invalid"
      const u = String(p.args.p_username || '').trim().toLowerCase(), pw = String(p.args.p_password || '');
      if (!/^[a-z0-9_]{3,20}$/.test(u)) return { error: { message: 'invalid username' } };
      if (pw.length < 8) return { error: { message: 'weak password' } };
      const email = u + '@hustl.invalid';
      if (db.users.has(email)) return { error: { message: 'username taken', code: '23505' } };
      const user = { id: randomUUID(), email, password: pw, username: u };
      db.users.set(email, user); newProfile(user.id);
      db.profiles.get(user.id).display_name = u;
      return { data: null };
    }
    // account_* functions (supabase.sql; tests/sql.mjs checks the real rules). Off unless a test sets fake.accounts.
    if (api.accounts && op === 'rpc' && p.fn.startsWith('account_')) {
      api.calls.push(p.fn);
      const a = p.args, me = [...db.users.values()].find(u => u.id === p.uid);
      const newCode = u => { u.code = [0, 1, 2, 3].map(() => Array.from({ length: 5 }, () => pick([...'0123456789ABCDEFGHJKMNPQRSTVWXYZ'])).join('')).join('-'); u.code_made = tick(); return u.code; };
      if (p.fn === 'account_reset_password') {
        const u = db.users.get(String(a.p_username) + '@hustl.invalid');
        const norm = c => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
        if (!u || !u.code || norm(u.code) !== norm(a.p_code)) return { data: { ok: false, error: 'wrong_code' } };
        u.password = a.p_new;
        return { data: { ok: true, code: newCode(u) } };
      }
      if (!me) return { error: { message: 'not signed in' } };
      if (p.fn === 'account_code_made') return { data: me.code_made ? pg(me.code_made) : null };
      if ((me.fails || 0) >= 5) return { data: { ok: false, error: 'wait' } };
      if ((a.p_password ?? a.p_current) !== me.password) { me.fails = (me.fails || 0) + 1; return { data: { ok: false, error: 'wrong_password' } }; }
      me.fails = 0;
      if (p.fn === 'account_make_code') return { data: { ok: true, code: newCode(me) } };
      if (p.fn === 'account_change_password') { me.password = a.p_new; return { data: { ok: true } }; }
      const files = [...db.files.keys()].filter(n => n.split('/')[0] === me.id), task_files = [...db.taskFiles.keys()].filter(n => n.split('/')[0] === me.id);
      if (p.fn === 'account_delete_check') return { data: { ok: true, files, ...(api.no225 ? {} : { task_files }) } };
      if (p.fn === 'account_delete') {
        if (files.length || task_files.length) return { data: { ok: false, error: 'files_left' } };
        db.users.delete(me.email); db.profiles.delete(me.id); db.budgets.delete(me.id);
        for (const t of ['tasks', 'log', 'notes', 'alarms', 'expenses', 'incomes', 'money_repeats', 'money_goals', 'money_goal_moves']) for (const [k, r] of db[t]) if (r.user_id === me.id) db[t].delete(k);
        db.messages = db.messages.filter(m => m.sender_id !== me.id && m.recipient_id !== me.id);
        db.follows = db.follows.filter(x => x.follower_id !== me.id && x.followee_id !== me.id);
        return { data: { ok: true } };
      }
    }
    if (op === 'password') {
      const u = db.users.get(p.email);
      if (!u || u.password !== p.password) return { error: { message: 'Invalid login credentials' } };
      return { user: { id: u.id, email: u.email, user_metadata: { username: u.username } } };
    }
    const uid = p.uid;
    if (!uid) return { error: { message: 'JWT expired' } };

    if (op === 'rpc') {
      if (p.fn === 'ensure_profile') { if (!db.profiles.has(uid)) newProfile(uid); return { data: { ...db.profiles.get(uid) } }; }
      if (p.fn === 'lookup_profile') {
        const h = String(p.args.p_handle || '').trim().toLowerCase();
        return { data: [...db.profiles.values()].filter(x => x.handle === h && !db.blocks.some(b => b.blocker === x.id && b.blocked === uid)).map(x => ({ ...x })) };
      }
      if (!api.noBlocks && ['block_user', 'unblock_user', 'my_blocks', 'report_user'].includes(p.fn)) {   // rules checked for real in tests/sql.mjs
        const t = p.args.p_id;
        if (p.fn === 'my_blocks') return { data: db.blocks.filter(b => b.blocker === uid).map(b => ({ ...db.profiles.get(b.blocked) })) };
        if (p.fn === 'unblock_user') { db.blocks = db.blocks.filter(b => !(b.blocker === uid && b.blocked === t)); return { data: null }; }
        if (!db.profiles.has(t) || t === uid) return { error: { message: 'no such person' } };
        if (p.fn === 'block_user') {
          if (!db.blocks.some(b => b.blocker === uid && b.blocked === t)) db.blocks.push({ blocker: uid, blocked: t });
          db.follows = db.follows.filter(f => !((f.follower_id === uid && f.followee_id === t) || (f.follower_id === t && f.followee_id === uid)));
          return { data: null };
        }
        if (db.reports.some(r => r.reporter === uid && r.reported === t)) return { data: { ok: false, error: 'already' } };
        if (api.reportsFull) return { data: { ok: false, error: 'too_many' } };
        db.reports.push({ reporter: uid, reported: t, reason: p.args.p_reason, details: p.args.p_details, include: p.args.p_include, messages: p.args.p_messages });
        return { data: { ok: true } };
      }
      // 2.27 connected apps (rules checked for real in tests/sql.mjs); keys kept apart, never returned
      if (['mcp_list', 'mcp_save', 'mcp_delete'].includes(p.fn)) {
        if (api.no227) return { error: { code: 'PGRST202', message: `Could not find the function public.${p.fn} in the schema cache` } };
        const a = p.args || {};
        if (p.fn === 'mcp_list') return { data: db.mcp.filter(x => x.user_id === uid).map(({ key, user_id, ...x }) => ({ ...x, has_key: !!key })) };
        if (p.fn === 'mcp_delete') { db.mcp = db.mcp.filter(x => !(x.id === a.p_id && x.user_id === uid)); return { data: null }; }
        if (!String(a.p_name || '').trim() || !/^https:\/\/[a-z0-9.-]+\.[a-z0-9-]+(\/\S*)?$/i.test(a.p_url || '')) return { error: { code: '23514', message: 'new row violates check constraint' } };
        let row = a.p_id ? db.mcp.find(x => x.id === a.p_id && x.user_id === uid) : null;
        if (a.p_id && !row) return { error: { message: 'not found' } };
        if (!row) { if (db.mcp.filter(x => x.user_id === uid).length >= 5) return { error: { message: 'at most 5 connected apps' } }; row = { id: randomUUID(), user_id: uid, key: null, created_at: tick() }; db.mcp.push(row); }
        else if (row.url !== a.p_url && a.p_key == null && row.key) return { error: { message: 'enter the key again for the new address' } };
        Object.assign(row, { name: a.p_name, url: a.p_url, enabled: a.p_enabled !== false });
        if (a.p_key != null) row.key = a.p_key || null;
        return { data: row.id };
      }
      // 2.27 shared study sets and UPI IDs (rules checked for real in tests/sql.mjs)
      if (['deck_give', 'deck_answer', 'deck_unsend', 'my_deck_offers', 'upi_set', 'upi_mine', 'upi_to_pay'].includes(p.fn)) {
        if (api.no227) return { error: { code: 'PGRST202', message: `Could not find the function public.${p.fn} in the schema cache` } };
        const a = p.args || {}, o = db.deckOffers.find(x => x.id === a.p_id), nm = id => db.profiles.get(id).display_name;
        (api.deckCalls ||= []).push({ uid, fn: p.fn, args: a });
        if (p.fn === 'my_deck_offers') return { data: db.deckOffers.filter(x => (x.from === uid || x.to === uid) && !isBlocked(x.from, x.to)).map(x => ({ id: x.id, title: x.title, n: x.cards.length, status: x.status, mine: x.from === uid,
          cards: x.to === uid && x.status === 'offered' ? x.cards : null, person: { id: x.from === uid ? x.to : x.from, name: nm(x.from === uid ? x.to : x.from) } })).reverse() };
        if (p.fn === 'deck_give') {
          if (!mutual(uid, a.p_to)) return { error: { code: '42501', message: 'not a friend' } };
          if (!o) db.deckOffers.push({ id: a.p_id, from: uid, to: a.p_to, title: a.p_title, cards: a.p_cards.map(c => ({ f: c.f, b: c.b, w: c.w || [] })), status: 'offered' });
          return { data: null };
        }
        if (p.fn === 'deck_unsend') { db.deckOffers = db.deckOffers.filter(x => !(x.id === a.p_id && x.from === uid)); return { data: null }; }
        if (p.fn === 'deck_answer') {
          if (!o || o.to !== uid) return { error: { code: 'P0002', message: 'not found' } };
          if (o.status === 'offered') { o.status = a.p_add ? 'added' : 'declined'; if (!a.p_add) o.cards = []; }
          return { data: a.p_add ? { title: o.title, cards: o.cards } : null };
        }
        if (p.fn === 'upi_mine') return { data: db.upi.get(uid) || null };
        if (p.fn === 'upi_set') {
          const v = String(a.p_upi || '').trim().toLowerCase();
          if (!v) { db.upi.delete(uid); return { data: null }; }
          if (!/^[a-z0-9][a-z0-9._-]{1,98}@[a-z][a-z0-9]{1,63}$/.test(v)) return { error: { code: '22023', message: 'invalid upi id' } };
          db.upi.set(uid, v); return { data: v };
        }
        const owes = db.splits.some(x => x.payer === a.p_person && x.shares.some(h => h.person === uid && h.status === 'owed'));
        return { data: owes && !isBlocked(uid, a.p_person) ? db.upi.get(a.p_person) || null : null };
      }
      if (api.notify && p.fn === 'notify_save') { db.notify.set(uid, { chat: p.args.p_chat, preview: p.args.p_preview }); return { data: null }; }
      if (api.ages && p.fn === 'ai_age_get') return { data: db.ages.get(uid) || null };
      if (api.ages && p.fn === 'ai_age_set') { if (!/^\d{4}-\d{2}$/.test(p.args.p_birth)) return { error: { message: 'invalid month' } }; (api.births ||= []).push(p.args.p_birth); if (!db.ages.has(uid)) db.ages.set(uid, p.args.p_birth < '2008' ? 'adult' : 'minor'); return { data: db.ages.get(uid) }; }
      if (api.notify && p.fn === 'am_i_admin') return { data: db.admins.has(uid) };
      if (api.notify && p.fn === 'admin_reports') return db.admins.has(uid) ? { data: api.adminReports || [] } : { error: { message: 'not allowed' } };
      if (api.notify && p.fn === 'admin_report_done') { if (!db.admins.has(uid)) return { error: { message: 'not allowed' } }; api.adminReports = (api.adminReports || []).filter(r => r.id !== p.args.p_id); return { data: null }; }
      if (p.fn === 'summary_save' && !api.oldSchema) {
        const { p_enabled, p_at, p_tz } = p.args;
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(p_at)) return { error: { message: 'invalid time' } };
        db.summary.set(uid, { ...(db.summary.get(uid) || {}), user_id: uid, enabled: p_enabled, send_at: p_at + ':00', tz: p_tz });
        return { data: null };
      }
      if (!api.noMoney3 && p.fn.startsWith('split_') || p.fn === 'my_splits' && !api.noMoney3) {   // rules checked for real in tests/sql.mjs
        const a = p.args, name = id => db.profiles.get(id).display_name;
        if (p.fn === 'my_splits') {
          return { data: db.splits.filter(s => s.payer === uid || (s.shares.some(h => h.person === uid) && !isBlocked(uid, s.payer))).map(s => ({ id: s.id, note: s.note, total: s.total, category: s.category, day: s.day, mine: s.payer === uid,
            payer: { id: s.payer, name: name(s.payer) }, shares: s.shares.filter(h => s.payer === uid || h.person === uid).map(h => ({ ...h, name: h.person ? name(h.person) : h.name })) })).reverse() };
        }
        if (p.fn === 'split_create') {
          if (db.splits.some(s => s.id === a.p_id)) return { data: null };
          if (a.p_shares.some(h => h.person && !mutual(uid, h.person))) return { error: { code: '42501', message: 'not a friend' } };
          if (a.p_shares.reduce((x, h) => x + Math.round(h.amount * 100), 0) > Math.round(a.p_total * 100)) return { error: { message: 'invalid split' } };
          db.splits.push({ id: a.p_id, payer: uid, note: a.p_note, total: a.p_total, category: a.p_category, day: a.p_day, shares: a.p_shares.map(h => ({ id: randomUUID(), person: h.person || null, name: h.name || '', amount: h.amount, status: 'owed' })) });
          return { data: null };
        }
        if (p.fn === 'split_delete') { db.splits = db.splits.filter(s => !(s.id === a.p_id && s.payer === uid)); return { data: null }; }
        const s = db.splits.find(x => x.shares.some(h => h.id === a.p_share)), h = s && s.shares.find(x => x.id === a.p_share);
        if (!s || (s.payer !== uid && h.person !== uid)) return { error: { message: 'not found' } };
        if (!(s.payer === uid ? ['settled', 'owed'] : ['paid', 'declined', 'owed']).includes(a.p_status) || (s.payer !== uid && h.status === 'settled')) return { error: { message: 'not allowed' } };
        h.status = a.p_status;
        return { data: a.p_status };
      }
      if (!api.no221 && (p.fn.startsWith('list_') || p.fn === 'my_lists')) {   // rules checked for real in tests/sql.mjs
        const a = p.args, name = id => db.profiles.get(id).display_name, l = db.lists.find(x => x.id === (a.p_id || a.p_list)), me = l && l.members.find(m => m.id === uid && m.status !== 'out'), no = m => ({ error: { code: 'P0001', message: m } });
        (api.listCalls ||= []).push({ uid, fn: p.fn, args: a });
        if (p.fn === 'my_lists') {
          return { data: db.lists.map(x => ({ x, m: x.members.find(m => m.id === uid && m.status !== 'out') })).filter(({ x, m }) => m && !(m.status === 'invited' && isBlocked(uid, x.owner))).map(({ x, m }) => (m.status === 'invited'
            ? { id: x.id, name: x.name, icon: x.icon, status: 'invited', owner: { id: x.owner, name: name(x.owner) } }
            : { id: x.id, name: x.name, icon: x.icon, status: 'joined', muted: m.muted, mine: x.owner === uid, owner: { id: x.owner, name: name(x.owner) },
              people: x.members.filter(q => q.status !== 'out').map(q => ({ id: q.id, name: name(q.id), status: q.status })), items: x.items.filter(i => !i.deleted).map(i => ({ ...i, done_at: pg(i.done_at), updated_at: pg(i.updated_at), created_at: pg(i.created_at) })) })) };
        }
        if (p.fn === 'list_create') { if (!l) db.lists.push({ id: a.p_id, owner: uid, name: a.p_name, icon: a.p_icon, members: [{ id: uid, status: 'joined', muted: false }], items: [] }); return { data: null }; }
        if (!l || !me) return no('not found');
        if (p.fn === 'list_rename') { if (l.owner !== uid) return no('not found'); l.name = a.p_name; l.icon = a.p_icon; return { data: null }; }
        if (p.fn === 'list_delete') { if (l.owner === uid) db.lists = db.lists.filter(x => x !== l); return { data: null }; }
        if (p.fn === 'list_invite') {
          if (l.owner !== uid) return no('not found');
          if (!mutual(uid, a.p_person)) return no('not a friend');
          const q = l.members.find(m => m.id === a.p_person);
          if (q && q.status !== 'out') return { data: null };
          if (q && Date.now() - q.at < 3600e3) return no('asked already');
          if (q) Object.assign(q, { status: 'invited', at: Date.now() }); else l.members.push({ id: a.p_person, status: 'invited', muted: false, at: Date.now() });
          return { data: null };
        }
        if (p.fn === 'list_answer') { Object.assign(me, { status: a.p_yes ? 'joined' : 'out', at: Date.now() }); return { data: null }; }
        if (p.fn === 'list_remove') {
          const q = l.members.find(m => m.id === a.p_person);
          if (!q || a.p_person === l.owner || !(l.owner === uid || a.p_person === uid)) return no('not allowed');
          Object.assign(q, { status: 'out', at: Date.now() }); return { data: null };
        }
        if (p.fn === 'list_mute') { me.muted = !!a.p_muted; return { data: null }; }
        if (p.fn === 'list_save') {
          if (me.status !== 'joined') return no('not found');
          for (const x of a.p_items) {
            let i = l.items.find(y => y.id === x.id);
            if (i && x.updated_at <= i.updated_at) continue;
            if (!i) { if (x.deleted) continue; i = { id: x.id, done_at: null, done_by: null, added_by: uid, created_at: tick() }; l.items.push(i); }
            Object.assign(i, { text: x.text, deleted: !!x.deleted, updated_at: x.updated_at, done_by: !x.done ? null : i.done_at ? i.done_by : uid, done_at: !x.done ? null : i.done_at || tick() });
            emit('shared_list_items', 'UPDATE', { ...i, list_id: l.id, done_at: pg(i.done_at), updated_at: pg(i.updated_at), created_at: pg(i.created_at) });
          }
          return { data: null };
        }
      }
      if (!api.no224 && api.e2e && api.e2eNot !== uid && p.fn === 'device_key_save') {
        const a = p.args, ex = db.device_keys.find(d => d.device_id === a.p_device);
        if (ex && ex.user_id !== uid) return { error: { message: 'not allowed' } };
        if (ex && ex.pub !== a.p_pub) return { error: { message: 'key changed' } };
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(a.p_pub) || a.p_pub.length < 80) return { error: { code: '23514', message: 'check constraint' } };
        if (!ex) db.device_keys.push({ device_id: a.p_device, user_id: uid, pub: a.p_pub });
        return { data: null };
      }
      if (!api.no224 && p.fn === 'device_key_drop') { db.device_keys = db.device_keys.filter(d => !(d.device_id === p.args.p_device && d.user_id === uid)); return { data: null }; }
      if (!api.no224 && p.fn === 'message_pin') {
        const m = db.messages.find(x => x.id === p.args.p_id && (x.sender_id === uid || x.recipient_id === uid)), g = m || db.group_messages.find(x => x.id === p.args.p_id && db.groups.some(q => q.id === x.group_id && q.members.some(w => w.id === uid && w.status === 'joined')));
        if (!g || g.deleted) return { error: { message: 'not found' } };
        g.pinned = !!p.args.p_on; emit(m ? 'messages' : 'group_messages', 'UPDATE', { ...g, created_at: pg(g.created_at), read_at: pg(g.read_at) }); return { data: null };
      }
      if (!api.no224 && p.fn === 'group_rsvp') {
        const g = db.group_messages.find(x => x.id === p.args.p_id && x.event && db.groups.some(q => q.id === x.group_id && q.members.some(w => w.id === uid && w.status === 'joined')));
        if (!g) return { error: { message: 'not found' } };
        g.rsvps = { ...g.rsvps }; if (p.args.p_answer) g.rsvps[uid] = p.args.p_answer; else delete g.rsvps[uid];
        emit('group_messages', 'UPDATE', { ...g, created_at: pg(g.created_at) }); return { data: null };
      }
      if (!api.no224 && p.fn === 'challenge_photo') {
        const c = db.challenges.find(x => x.id === p.args.p_id), me = c && c.members.find(m => m.id === uid && m.status === 'joined');
        if (!me || !me.done.has(p.args.p_day)) return { error: { message: 'not found' } };
        if (!String(p.args.p_path).startsWith(`${uid}/c-${c.id}/${p.args.p_day}-`)) return { error: { message: 'invalid photo' } };
        (me.photos ||= {})[p.args.p_day] = p.args.p_path; return { data: null };
      }
      if (!api.no223 && p.fn === 'message_react') {
        const m = db.messages.find(x => x.id === p.args.p_id && (x.sender_id === uid || x.recipient_id === uid)), g = m || db.group_messages.find(x => x.id === p.args.p_id && db.groups.some(q => q.id === x.group_id && q.members.some(w => w.id === uid && w.status === 'joined')));
        if (!g || g.deleted) return { error: { message: 'not found' } };
        g.reactions = { ...(g.reactions || {}) }; if (p.args.p_emoji) g.reactions[uid] = p.args.p_emoji; else delete g.reactions[uid];
        emit(m ? 'messages' : 'group_messages', 'UPDATE', { ...g, created_at: pg(g.created_at), read_at: pg(g.read_at) });
        return { data: null };
      }
      if (!api.no223 && p.fn === 'message_delete') {
        const m = db.messages.find(x => x.id === p.args.p_id && x.sender_id === uid), g = m || db.group_messages.find(x => x.id === p.args.p_id && x.sender_id === uid);
        if (!g) return { error: { message: 'not found' } };
        const f = g.media_path;
        Object.assign(g, { deleted: true, body: null, media_path: null, media_type: null, reply_to: null, reactions: {}, enc: null, pinned: false, ...(m ? {} : { poll: null, votes: {}, event: null, rsvps: {} }) });
        emit(m ? 'messages' : 'group_messages', 'UPDATE', { ...g, created_at: pg(g.created_at), read_at: pg(g.read_at) });
        return { data: f };
      }
      if (!api.no223 && (p.fn === 'group_vote' || p.fn === 'group_poll_close')) {
        const g = db.group_messages.find(x => x.id === p.args.p_id && x.poll);
        if (!g) return { error: { message: 'not found' } };
        if (p.fn === 'group_poll_close') { if (g.sender_id !== uid) return { error: { message: 'not found' } }; g.poll = { ...g.poll, closed: p.args.p_closed }; }
        else { if (g.poll.closed) return { error: { message: 'closed' } }; g.votes = { ...g.votes }; if (p.args.p_choices.length) g.votes[uid] = p.args.p_choices; else delete g.votes[uid]; }
        emit('group_messages', 'UPDATE', { ...g, created_at: pg(g.created_at) });
        return { data: null };
      }
      if (!api.no223 && p.fn === 'picture_save') { const x = db.profiles.get(uid); if (p.args.p_data) { db.pictures.set(uid, p.args.p_data); x.avatar_at = pg(tick()); } else { db.pictures.delete(uid); x.avatar_at = null; } return { data: x.avatar_at }; }
      if (!api.no223 && (p.fn.startsWith('task_') || p.fn === 'my_offers')) {
        const a = p.args, o = db.offers.find(x => x.id === a.p_id), nm = id => db.profiles.get(id).display_name;
        if (p.fn === 'my_offers') return { data: db.offers.filter(x => (x.from === uid || x.to === uid) && !isBlocked(x.from, x.to)).map(x => ({ id: x.id, text: x.text, day: x.day, status: x.status, mine: x.from === uid, person: { id: x.from === uid ? x.to : x.from, name: nm(x.from === uid ? x.to : x.from) } })).reverse() };
        if (p.fn === 'task_give') { if (!mutual(uid, a.p_to)) return { error: { message: 'not a friend' } }; if (!o) db.offers.push({ id: a.p_id, from: uid, to: a.p_to, text: a.p_text, day: a.p_day, status: 'offered' }); return { data: null }; }
        if (p.fn === 'task_unsend') { db.offers = db.offers.filter(x => !(x.id === a.p_id && x.from === uid && x.status !== 'accepted')); return { data: null }; }
        if (!o || o.to !== uid) return { error: { message: 'not found' } };
        o.status = a.p_status; return { data: null };
      }
      if (!api.no223 && (p.fn.startsWith('challenge_') || p.fn === 'my_challenges')) {
        const a = p.args, c = db.challenges.find(x => x.id === a.p_id), me = c && c.members.find(m => m.id === uid && m.status !== 'out'), nm = id => db.profiles.get(id).display_name;
        if (p.fn === 'my_challenges') return { data: db.challenges.map(x => ({ x, m: x.members.find(m => m.id === uid && m.status !== 'out') })).filter(q => q.m).map(({ x, m }) => ({ id: x.id, name: x.name, icon: x.icon, starts_on: x.starts_on, days: x.days, status: m.status, owner: { id: x.owner, name: nm(x.owner) }, ...(m.status === 'joined' ? { mine: x.owner === uid, people: x.members.filter(q => q.status !== 'out').map(q => ({ id: q.id, name: nm(q.id), status: q.status, done: [...q.done].sort(), photos: api.no224 ? undefined : { ...(q.photos || {}) } })) } : {}) })) };
        if (p.fn === 'challenge_create') { if (!c) db.challenges.push({ id: a.p_id, owner: uid, name: a.p_name, icon: a.p_icon, starts_on: a.p_starts, days: a.p_days, members: [{ id: uid, status: 'joined', done: new Set() }] }); return { data: null }; }
        if (!c || !me) return { error: { message: 'not found' } };
        if (p.fn === 'challenge_delete') { if (c.owner === uid) db.challenges = db.challenges.filter(x => x !== c); return { data: null }; }
        if (p.fn === 'challenge_invite') { if (!mutual(uid, a.p_person)) return { error: { message: 'not a friend' } }; if (!c.members.some(m => m.id === a.p_person)) c.members.push({ id: a.p_person, status: 'invited', done: new Set() }); return { data: null }; }
        if (p.fn === 'challenge_answer') { me.status = a.p_yes ? 'joined' : 'out'; return { data: null }; }
        if (p.fn === 'challenge_remove') { c.members.find(m => m.id === a.p_person).status = 'out'; return { data: null }; }
        if (p.fn === 'challenge_tick') { if (a.p_on) me.done.add(a.p_day); else me.done.delete(a.p_day); return { data: null }; }
      }
      if (!api.no222 && (p.fn.startsWith('group_') || p.fn === 'my_groups')) {   // rules checked for real in tests/sql.mjs
        const a = p.args, name = id => db.profiles.get(id).display_name, g = db.groups.find(x => x.id === a.p_id), me = g && g.members.find(m => m.id === uid && m.status !== 'out'), no = m => ({ error: { code: 'P0001', message: m } });
        if (p.fn === 'my_groups') return { data: db.groups.map(x => ({ x, m: x.members.find(m => m.id === uid && m.status !== 'out') })).filter(({ x, m }) => m && !(m.status === 'invited' && isBlocked(uid, x.owner))).map(({ x, m }) => (m.status === 'invited'
          ? { id: x.id, name: x.name, icon: x.icon, status: 'invited', owner: { id: x.owner, name: name(x.owner) } }
          : { id: x.id, name: x.name, icon: x.icon, status: 'joined', muted: m.muted, mine: x.owner === uid, since: pg(m.at), read_at: pg(m.read_at), owner: { id: x.owner, name: name(x.owner) }, people: x.members.filter(q => q.status !== 'out').map(q => ({ id: q.id, name: name(q.id), status: q.status })) })) };
        const fresh = () => ({ muted: false, at: tick(), read_at: tick() });
        if (p.fn === 'group_create') { if (!g) db.groups.push({ id: a.p_id, owner: uid, name: a.p_name, icon: a.p_icon, members: [{ id: uid, status: 'joined', ...fresh() }] }); return { data: null }; }
        if (!g || !me) return no('not found');
        if (p.fn === 'group_rename') { if (g.owner !== uid) return no('not found'); g.name = a.p_name; g.icon = a.p_icon; return { data: null }; }
        if (p.fn === 'group_delete') { if (g.owner === uid) { db.groups = db.groups.filter(x => x !== g); db.group_messages = db.group_messages.filter(m => m.group_id !== g.id); } return { data: null }; }
        if (p.fn === 'group_invite') {
          if (g.owner !== uid) return no('not found');
          if (!mutual(uid, a.p_person)) return no('not a friend');
          const q = g.members.find(m => m.id === a.p_person);
          if (q && q.status !== 'out') return { data: null };
          if (q && Date.now() - Date.parse(q.at) < 3600e3) return no('asked already');
          if (q) Object.assign(q, { status: 'invited', ...fresh() }); else g.members.push({ id: a.p_person, status: 'invited', ...fresh() });
          return { data: null };
        }
        if (p.fn === 'group_answer') { Object.assign(me, { status: a.p_yes ? 'joined' : 'out' }, fresh()); return { data: null }; }
        if (p.fn === 'group_remove') { const q = g.members.find(m => m.id === a.p_person); if (!q || a.p_person === g.owner || !(g.owner === uid || a.p_person === uid)) return no('not allowed'); Object.assign(q, { status: 'out', at: tick() }); return { data: null }; }
        if (p.fn === 'group_mute') { me.muted = !!a.p_muted; return { data: null }; }
        if (p.fn === 'group_read') { me.read_at = tick(); return { data: null }; }
      }
      if (!api.no222 && p.fn === 'evening_save') { const r = db.summary.get(uid) || { user_id: uid, enabled: false, send_at: '08:00:00', tz: p.args.p_tz }; db.summary.set(uid, { ...r, tz: p.args.p_tz, evening: p.args.p_enabled, evening_at: p.args.p_at + ':00' }); return { data: null }; }
      if (!api.no222 && p.fn === 'ai_report') { db.ai_reports.push({ id: randomUUID(), uid, ...p.args }); return { data: true }; }
      if (!api.no222 && p.fn === 'admin_ai_reports') return db.admins.has(uid) ? { data: db.ai_reports.map(r => ({ id: r.id, at: new Date().toISOString(), reason: r.p_reason, question: r.p_question, answer: r.p_answer })) } : { error: { message: 'not allowed' } };
      if (!api.no222 && p.fn === 'admin_ai_report_done') { db.ai_reports = db.ai_reports.filter(r => r.id !== p.args.p_id); return { data: null }; }
      if (!api.no221 && p.fn === 'streak_save') { db.streak_share.set(uid, { share: !!p.args.p_on, tz: p.args.p_tz }); return { data: null }; }
      if (!api.no221 && p.fn === 'streak_board') {
        const on = id => !!(db.streak_share.get(id) || {}).share;
        const others = [...db.profiles.keys()].filter(id => id !== uid && on(id) && mutual(uid, id));
        if (!on(uid)) return { data: { share: false, people: [], friends: others.length } };
        const one = id => { const days = [...db.log.values()].filter(r => r.user_id === id && r.count > 0).map(r => r.day).sort(), key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, back = n => { const d = new Date(); d.setDate(d.getDate() - n); return key(d); };
          let streak = 0, n = days.includes(back(0)) ? 0 : 1; while (days.includes(back(n))) { streak++; n++; }
          return { id, name: db.profiles.get(id).display_name, mine: id === uid, streak, best: Math.max(streak, (api.bests || {})[id] || 0), today: days.includes(back(0)), week: days.filter(d => d > back(7)).length }; };
        return { data: { share: true, people: [uid, ...others].map(one) } };
      }
      // 2.25: task photos, the calendar link
      if (['my_orphan_task_photos', 'calendar_link_state', 'calendar_link_make', 'calendar_link_drop'].includes(p.fn) && api.no225) return { error: { code: 'PGRST202', message: `Could not find the function public.${p.fn} in the schema cache` } };
      if (p.fn === 'my_orphan_task_photos') {
        return { data: [...db.taskFiles.entries()].filter(([name, f]) => {
          const [owner, task, file] = name.split('/'), t = db.tasks.get(task);
          return owner === uid && Date.parse(f.created_at) < Date.now() - 3600e3 && !(t && t.user_id === uid && ((!t.deleted && (t.photos || []).includes(file.replace(/\.jpg$/, ''))) || (t.deleted && Date.parse(t.server_updated_at) > Date.now() - 86400e3)));
        }).map(([name]) => name) };
      }
      if (p.fn === 'calendar_link_state') { const c = db.calendar.get(uid); return { data: c ? { on: true, made: pg(c.made), used: null } : { on: false } }; }
      if (p.fn === 'calendar_link_make') { if (!/^[0-9a-f]{64}$/.test(p.args.p_hash || '')) return { error: { code: '22023', message: 'invalid link' } }; const made = tick(); db.calendar.set(uid, { hash: p.args.p_hash, made }); return { data: pg(made) }; }
      if (p.fn === 'calendar_link_drop') { db.calendar.delete(uid); return { data: null }; }
      if (p.fn === 'my_expired_media') {
        return { data: [...db.files.entries()].filter(([name, f]) => name.split('/')[0] === uid && Date.parse(f.created_at) < Date.now() - WEEK).map(([name]) => name) };
      }
      if (p.fn === 'purge_expired_messages') {
        const before = db.messages.length;
        db.messages = db.messages.filter(m => Date.parse(m.created_at) > Date.now() - WEEK);
        return { data: before - db.messages.length };
      }
      return { error: { message: 'unknown function' } };
    }

    // Storage bucket "chat-media" (same rules as the storage policies in supabase.sql)
    if (op === 'storage' && p.bucket === 'task-photos') {   // only the owner, in their own folder
      if (api.no225) return { error: { statusCode: '404', message: 'Bucket not found' } };
      const [a, b, c] = String(p.path || '').split('/');
      if (p.action === 'upload') {
        if (a !== uid || !b || !/^[0-9a-f]{8}\.jpg$/.test(c || '')) return { error: { statusCode: '403', message: 'new row violates row-level security policy' } };
        if (db.taskFiles.has(p.path)) return { error: { statusCode: '409', message: 'The resource already exists' } };
        if (p.contentType !== 'image/jpeg') return { error: { statusCode: '415', message: 'mime type not supported' } };
        db.taskFiles.set(p.path, { data: p.data, contentType: p.contentType, created_at: tick() });
        api.taskUploads = (api.taskUploads || 0) + 1;
        return { data: { path: p.path } };
      }
      if (p.action === 'sign') {
        const f = db.taskFiles.get(p.path);
        if (!f || a !== uid) return { error: { statusCode: '400', message: 'Object not found' } };
        return { data: { signedUrl: `data:${f.contentType};base64,${f.data}` } };
      }
      if (p.action === 'remove') return { data: p.paths.filter(x => x.split('/')[0] === uid && db.taskFiles.delete(x)).map(name => ({ name })) };
    }
    if (op === 'storage') {
      const [a, b] = String(p.path || '').split('/');
      if (p.action === 'upload') {
        const grp = /^g-/.test(b || '') && db.groups.find(g => 'g-' + g.id === b && g.members.some(m => m.id === uid && m.status === 'joined'));
        const chl = /^c-/.test(b || '') && db.challenges.find(c => 'c-' + c.id === b && c.members.some(m => m.id === uid && m.status === 'joined'));
        if (a !== uid || !(mutual(a, b) || grp || chl)) return { error: { statusCode: '403', message: 'new row violates row-level security policy' } };
        if (db.files.has(p.path)) return { error: { statusCode: '409', message: 'The resource already exists' } };
        if (!/^(image\/(jpeg|png|webp|gif)|audio\/(webm|mp4|ogg))$/.test(p.contentType) || (api.no222 && /^audio/.test(p.contentType))) return { error: { statusCode: '415', message: 'mime type not supported' } };
        db.files.set(p.path, { data: p.data, contentType: p.contentType, created_at: tick() });
        return { data: { path: p.path } };
      }
      if (p.action === 'sign') {
        const f = db.files.get(p.path);
        const grp = /^g-/.test(b || '') && db.groups.find(g => 'g-' + g.id === b && g.members.some(m => m.id === uid && m.status === 'joined' && m.at <= f?.created_at));
        const chl = /^c-/.test(b || '') && db.challenges.find(c => 'c-' + c.id === b && [uid, a].every(x => c.members.some(m => m.id === x && m.status === 'joined')));
        const ok = f && (((uid === a || uid === b) && mutual(a, b)) || (grp && !isBlocked(uid, a)) || (chl && !isBlocked(uid, a))) && Date.parse(f.created_at) > Date.now() - WEEK;
        if (!ok) return { error: { statusCode: '400', message: 'Object not found' } };
        return { data: { signedUrl: `data:${f.contentType};base64,${f.data}` } };
      }
      if (p.action === 'remove') {
        const gone = p.paths.filter(x => x.split('/')[0] === uid && db.files.delete(x));
        return { data: gone.map(name => ({ name })) };
      }
    }

    const { table, filters = [] } = p;
    if (table === 'tasks') {
      if (api.oldSchema) {   // a database from before the priority / daily-task updates
        const col = ['priority', 'daily', 'day', 'weekdays', 'subtasks', 'pos', 'tag', 'photos', 'habit'].find(c => new RegExp('\\b' + c + '\\b').test(p.columns || '') || (p.rows || []).some(r => c in r));
        if (col) return { error: { code: 'PGRST204', message: `Could not find the '${col}' column of 'tasks' in the schema cache` } };
      }
      if (api.no225 && (/\bphotos\b/.test(p.columns || '') || (p.rows || []).some(r => 'photos' in r))) return { error: { code: 'PGRST204', message: "Could not find the 'photos' column of 'tasks' in the schema cache" } };
      if ((api.no225 || api.no226) && (/\bhabit\b/.test(p.columns || '') || (p.rows || []).some(r => 'habit' in r))) return { error: { code: 'PGRST204', message: "Could not find the 'habit' column of 'tasks' in the schema cache" } };
      if (p.op === 'select') {
        let rows = [...db.tasks.values()].filter(r => r.user_id === uid && match(r, filters));
        rows.sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at));
        if (p.limit) rows = rows.slice(0, p.limit);
        return { data: rows.map(r => ({ ...r, created_at: pg(r.created_at), done_at: pg(r.done_at), updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      }
      if (p.op === 'upsert') {
        for (const r of p.rows) {
          const ex = db.tasks.get(r.id);
          if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
          if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue; // last write wins
          if ((r.habit && (typeof r.habit !== 'object' || !Array.isArray(r.habit.days) || r.habit.days.length > 370 || JSON.stringify(r.habit).length > 6000)) || (r.photos && (!Array.isArray(r.photos) || r.photos.length > 3)) || (r.tag || '').length > 20 || (r.subtasks && (!Array.isArray(r.subtasks) || r.subtasks.length > 20 || JSON.stringify(r.subtasks).length > 6000))) return { error: { code: '23514', message: 'check constraint' } };
          db.tasks.set(r.id, { ...(ex || {}), ...r, server_updated_at: tick() });
          emit('tasks', 'UPDATE', db.tasks.get(r.id));
        }
        return { data: null };
      }
    }
    // Daily Track notes (supabase.sql "notes" table). api.oldSchema = a database from before that update.
    if (table === 'notes') {
      if (api.oldSchema) return { error: { code: 'PGRST205', message: "Could not find the table 'public.notes' in the schema cache" } };
      if (p.op === 'select') return { data: [...db.notes.values()].filter(r => r.user_id === uid).map(({ kind, body, updated_at }) => ({ kind, body, updated_at: pg(updated_at) })) };
      if (p.op === 'upsert') {
        for (const r of p.rows) {
          if (r.user_id !== uid) return rls;
          if (!['notes', 'reminders'].includes(r.kind) || String(r.body).length > 5000) return { error: { code: '23514', message: 'check constraint' } };
          const k = uid + ':' + r.kind, ex = db.notes.get(k);
          if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;   // last write wins
          db.notes.set(k, { user_id: uid, kind: r.kind, body: r.body, updated_at: r.updated_at });
          emit('notes', 'UPDATE', db.notes.get(k));
        }
        return { data: null };
      }
    }
    // Reminder alarms (supabase.sql "alarms" table)
    if (table === 'alarms') {
      if (api.oldSchema) return { error: { code: 'PGRST205', message: "Could not find the table 'public.alarms' in the schema cache" } };
      if (api.noRepeatAlarms && (/repeat/.test(p.columns || '') || (p.rows || []).some(r => 'repeat' in r))) return { error: { code: '42703', message: 'column alarms.repeat does not exist' } };
      if (p.op === 'select') return { data: changed('alarms', [...db.alarms.values()].filter(r => r.user_id === uid), p).map(r => ({ ...r, due_at: pg(r.due_at), done_at: pg(r.done_at), updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      if (p.op === 'upsert') {
        for (const r of p.rows) {
          const ex = db.alarms.get(r.id);
          if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
          if (!r.text || r.text.length > 200) return { error: { code: '23514', message: 'check constraint' } };
          if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;   // last write wins
          db.alarms.set(r.id, { ...r, server_updated_at: tick() });
          emit('alarms', 'UPDATE', db.alarms.get(r.id));
        }
        return { data: null };
      }
    }
    // Money: expenses and the monthly budget (supabase.sql "expenses" / "money_budget")
    if (table === 'expenses') {
      if (api.oldSchema) return { error: { code: 'PGRST205', message: "Could not find the table 'public.expenses' in the schema cache" } };
      if (p.op === 'select') {
        return { data: changed('expenses', [...db.expenses.values()].filter(r => r.user_id === uid), p)
          .map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      }
      if (p.op === 'upsert') {
        for (const r of [].concat(p.rows)) {
          const ex = db.expenses.get(r.id);
          if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
          if (!(r.amount > 0 && r.amount < 10000000) || (r.note || '').length > 200 || !/^\d{4}-\d{2}-\d{2}$/.test(r.spent_on)
            || !['food', 'groceries', 'transport', 'shopping', 'bills', 'fun', 'health', 'study', 'other'].includes(r.category)) return { error: { code: '23514', message: 'check constraint' } };
          if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;   // last write wins
          db.expenses.set(r.id, { ...r, server_updated_at: tick() });
          emit('expenses', 'UPDATE', db.expenses.get(r.id));
        }
        return { data: null };
      }
    }
    if (table === 'device_keys') {
      if (api.no224 || !api.e2e) return { error: { code: 'PGRST205', message: "Could not find the table 'public.device_keys' in the schema cache" } };
      const ids = (filters.find(f => f[0] === 'in') || [])[2] || [], together = id => db.groups.some(g => [uid, id].every(x => g.members.some(m => m.id === x && m.status === 'joined')));
      return { data: db.device_keys.filter(d => ids.includes(d.user_id) && (d.user_id === uid || ((connected(uid, d.user_id) || together(d.user_id)) && !isBlocked(uid, d.user_id)))).map(d => ({ ...d })) };
    }
    if (table === 'profile_pictures') {
      if (api.no223) return { error: { code: 'PGRST205', message: "Could not find the table 'public.profile_pictures' in the schema cache" } };
      const ids = (filters.find(f => f[0] === 'in') || [])[2] || [], together = id => db.groups.some(g => [uid, id].every(x => g.members.some(m => m.id === x && m.status === 'joined')));
      api.picsSent = (api.picsSent || 0) + ids.length;
      return { data: [...db.pictures].filter(([id]) => ids.includes(id) && (id === uid || ((connected(uid, id) || together(id)) && !isBlocked(uid, id)))).map(([user_id, data]) => ({ user_id, data })) };
    }
    if (table === 'study_decks') {
      if (api.oldSchema || api.no223) return { error: { code: 'PGRST205', message: "Could not find the table 'public.study_decks' in the schema cache" } };
      if (p.op === 'select') return { data: changed(table, [...db.study_decks.values()].filter(r => r.user_id === uid), p).map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      for (const r of [].concat(p.rows)) {
        const ex = db.study_decks.get(r.id);
        if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
        if (!Array.isArray(r.cards) || r.cards.length > 200) return { error: { code: '23514', message: 'check constraint' } };
        if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
        db.study_decks.set(r.id, { ...r, server_updated_at: tick() }); emit(table, 'UPDATE', db.study_decks.get(r.id));
      }
      return { data: null };
    }
    if (table === 'task_templates') {
      if (api.oldSchema || api.no223 || api.no225) return { error: { code: 'PGRST205', message: "Could not find the table 'public.task_templates' in the schema cache" } };
      if (p.op === 'select') return { data: changed(table, [...db.task_templates.values()].filter(r => r.user_id === uid), p).map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      for (const r of [].concat(p.rows)) {
        const ex = db.task_templates.get(r.id);
        if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
        if (!Array.isArray(r.items) || r.items.length > 30 || !r.name || r.name.length > 60) return { error: { code: '23514', message: 'check constraint' } };
        if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
        db.task_templates.set(r.id, { ...r, server_updated_at: tick() }); emit(table, 'UPDATE', db.task_templates.get(r.id));
      }
      return { data: null };
    }
    if (table === 'countdowns') {
      if (api.oldSchema || api.no223 || api.no225 || api.no226) return { error: { code: 'PGRST205', message: "Could not find the table 'public.countdowns' in the schema cache" } };
      if (p.op === 'select') return { data: changed(table, [...db.countdowns.values()].filter(r => r.user_id === uid), p).map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      for (const r of [].concat(p.rows)) {
        const ex = db.countdowns.get(r.id);
        if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
        if (!r.title || r.title.length > 60 || !/^\d{4}-\d{2}-\d{2}$/.test(r.on_day || '') || (r.tz && r.tz.length > 64)) return { error: { code: '23514', message: 'check constraint' } };
        if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
        db.countdowns.set(r.id, { ...r, server_updated_at: tick() }); emit(table, 'UPDATE', db.countdowns.get(r.id));
      }
      return { data: null };
    }
    if (table === 'group_messages') {
      if (api.no224 && (/pinned|enc|event|rsvps/.test(p.columns || '') || (p.row && ('enc' in p.row || 'event' in p.row)))) return { error: { code: '42703', message: 'column group_messages.enc does not exist' } };
      if (api.no223 && (/reply_to|poll/.test(p.columns || '') || (p.row && ('poll' in p.row || 'reply_to' in p.row)))) return { error: { code: '42703', message: 'column group_messages.reply_to does not exist' } };
      if (api.no222) return { error: { code: 'PGRST205', message: "Could not find the table 'public.group_messages' in the schema cache" } };
      const mine = g => { const x = db.groups.find(y => y.id === g); return x && x.members.find(m => m.id === uid && m.status === 'joined'); };
      const out = m => ({ ...m, created_at: pg(m.created_at) });
      if (p.op === 'select') {
        const rows = db.group_messages.filter(m => { const q = mine(m.group_id); return q && m.created_at >= q.at && !isBlocked(uid, m.sender_id) && match(m, filters); }).sort((a, b) => a.created_at.localeCompare(b.created_at));
        if (p.order && p.order.ascending === false) rows.reverse();
        return { data: rows.slice(0, p.limit || 1000).map(out) };
      }
      if (p.op === 'insert') {
        const r = p.row;
        if (r.sender_id !== uid || !mine(r.group_id) || (r.media_path && !r.media_path.startsWith(`${uid}/g-${r.group_id}/`))) return rls;
        if (db.group_messages.some(m => m.id === r.id)) return { error: { code: '23505', message: 'duplicate key' } };
        const m = { id: r.id, group_id: r.group_id, sender_id: uid, body: r.body ?? null, media_path: r.media_path ?? null, media_type: r.media_type ?? null, created_at: tick(), reply_to: r.reply_to ?? null, reactions: {}, deleted: false, poll: r.poll ? { ...r.poll, closed: false } : null, votes: {}, enc: r.enc ?? null, pinned: false, event: r.event ?? null, rsvps: {} };
        db.group_messages.push(m);
        emit('group_messages', 'INSERT', out(m));
        return { data: null };
      }
    }
    if (table === 'day_plans') {
      if (api.oldSchema || api.no221) return { error: { code: 'PGRST205', message: "Could not find the table 'public.day_plans' in the schema cache" } };
      if (p.op === 'select') return { data: changed(table, [...db.day_plans.values()].filter(r => r.user_id === uid), p).map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      for (const r of [].concat(p.rows)) {
        const k = r.user_id + r.day, ex = db.day_plans.get(k);
        if (r.user_id !== uid) return rls;
        if (!Array.isArray(r.blocks) || r.blocks.length > 40 || JSON.stringify(r.blocks).length > 20000) return { error: { code: '23514', message: 'check constraint' } };
        if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
        db.day_plans.set(k, { ...r, server_updated_at: tick() });
        emit(table, 'UPDATE', db.day_plans.get(k));
      }
      return { data: null };
    }
    if (table === 'money_goals' || table === 'money_goal_moves') {
      if (api.oldSchema || api.noMoney3) return { error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } };
      if (p.op === 'select') return { data: changed(table, [...db[table].values()].filter(r => r.user_id === uid), p).map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      for (const r of [].concat(p.rows)) {
        const ex = db[table].get(r.id);
        if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
        if (table === 'money_goals' ? !(r.target > 0 && r.target < 1e7 && r.name.length >= 1 && r.name.length <= 60) : !(r.amount && Math.abs(r.amount) < 1e7)) return { error: { code: '23514', message: 'check constraint' } };
        if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
        db[table].set(r.id, { ...r, server_updated_at: tick() });
        emit(table, 'UPDATE', db[table].get(r.id));
      }
      return { data: null };
    }
    if (table === 'incomes' || table === 'money_repeats') {
      if (table === 'money_repeats' && api.noMoney3 && (/remind/.test(p.columns || '') || [].concat(p.rows || []).some(r => 'remind' in r))) return { error: { code: '42703', message: 'column money_repeats.remind does not exist' } };
      if (table === 'money_repeats' && api.noMoney3 && [].concat(p.rows || []).some(r => r.every === 'once')) return { error: { code: '23514', message: 'check constraint' } };
      if (api.oldSchema || api.noMoney2) return { error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } };
      if (p.op === 'select') {
        return { data: changed(table, [...db[table].values()].filter(r => r.user_id === uid), p).map(({ user_id, ...r }) => ({ ...r, updated_at: pg(r.updated_at), server_updated_at: pg(r.server_updated_at) })) };
      }
      if (p.op === 'upsert') {
        for (const r of [].concat(p.rows)) {
          const ex = db[table].get(r.id);
          if (r.user_id !== uid || (ex && ex.user_id !== uid)) return rls;
          const good = r.amount > 0 && r.amount < 1e7 && (r.note || '').length <= 200 && (table === 'incomes'
            ? ['salary', 'pocket', 'business', 'gift', 'refund', 'other'].includes(r.category) && /^\d{4}-\d{2}-\d{2}$/.test(r.spent_on)
            : ['expense', 'income'].includes(r.kind) && ['once', 'week', 'month', 'year'].includes(r.every) && [undefined, null, 0, 1, 3, 7].includes(r.remind) && /^\d{4}-\d{2}-\d{2}$/.test(r.starts_on));
          if (!good) return { error: { code: '23514', message: 'check constraint' } };
          if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
          db[table].set(r.id, { ...(ex || (table === 'money_repeats' && !api.noMoney3 ? { remind: null, tz: null } : {})), ...r, server_updated_at: tick() });
          emit(table, 'UPDATE', db[table].get(r.id));
        }
        return { data: null };
      }
    }
    if (table === 'notify_prefs') {
      if (!api.notify) return { error: { code: 'PGRST205', message: "Could not find the table 'public.notify_prefs' in the schema cache" } };
      return { data: db.notify.has(uid) ? [{ ...db.notify.get(uid) }] : [] };
    }
    if (table === 'summary_prefs') {
      if (api.oldSchema) return { error: { code: 'PGRST205', message: "Could not find the table 'public.summary_prefs' in the schema cache" } };
      if (api.no222 && /evening/.test(p.columns || '')) return { error: { code: '42703', message: 'column summary_prefs.evening does not exist' } };
      if (p.op === 'select') return { data: [...db.summary.values()].filter(r => r.user_id === uid).map(({ user_id, ...r }) => r) };
    }
    if (table === 'money_budget') {
      if (api.oldSchema) return { error: { code: 'PGRST205', message: "Could not find the table 'public.money_budget' in the schema cache" } };
      if (api.noMoney3 && (/cats/.test(p.columns || '') || [].concat(p.rows || []).some(r => 'cats' in r))) return { error: { code: '42703', message: 'column money_budget.cats does not exist' } };
      if (p.op === 'select') { const b = db.budgets.get(uid); return { data: b ? [{ monthly: b.monthly, updated_at: pg(b.updated_at), ...(api.noMoney3 ? {} : { cats: b.cats ?? null }) }] : [] }; }
      if (p.op === 'upsert') {
        for (const r of [].concat(p.rows)) {
          if (r.user_id !== uid) return rls;
          const ex = db.budgets.get(uid);
          if (ex && new Date(r.updated_at) < new Date(ex.updated_at)) continue;
          db.budgets.set(uid, { ...(ex || {}), ...r });
          emit('money_budget', 'UPDATE', db.budgets.get(uid));
        }
        return { data: null };
      }
    }
    if (table === 'completion_log') {
      if (p.op === 'select') return { data: [...db.log.values()].filter(r => r.user_id === uid).map(({ day, count }) => ({ day, count })) };
      if (p.op === 'upsert') {
        for (const r of p.rows) {
          if (r.user_id !== uid) return rls;
          const k = r.user_id + r.day, ex = db.log.get(k);
          db.log.set(k, { ...r, count: Math.max(r.count, ex ? ex.count : 0) });
        }
        return { data: null };
      }
    }
    if (table === 'profiles') {
      if (api.no223 && /avatar_at/.test(p.columns || '')) return { error: { code: '42703', message: 'column profiles.avatar_at does not exist' } };
      if (p.op === 'select') {
        return { data: [...db.profiles.values()].filter(x => (x.id === uid || connected(uid, x.id)) && match(x, filters)).map(x => ({ ...x })) };
      }
      if (p.op === 'update') {
        const keys = Object.keys(p.values);
        if (keys.some(k => k !== 'display_name')) return { error: { code: '42501', message: 'permission denied' } };
        const name = String(p.values.display_name || '').trim();
        if (name.length < 1 || name.length > 40) return { error: { code: '23514', message: 'check constraint' } };
        [...db.profiles.values()].filter(x => x.id === uid && match(x, filters)).forEach(x => { x.display_name = name; });
        return { data: null };
      }
    }
    if (table === 'follows') {
      if (p.op === 'select') return { data: db.follows.filter(f => f.follower_id === uid || f.followee_id === uid).map(f => ({ ...f })) };
      if (p.op === 'insert') {
        const r = p.row;
        if (r.follower_id !== uid) return rls;
        if (r.follower_id === r.followee_id) return { error: { code: '23514', message: 'check constraint' } };
        if (isBlocked(r.follower_id, r.followee_id)) return { error: { code: 'P0001', message: 'cannot follow' } };
        if (db.follows.some(f => f.follower_id === r.follower_id && f.followee_id === r.followee_id)) return { error: { code: '23505', message: 'duplicate key' } };
        // same limits as supabase.sql: follow at most 50 people, have at most 50 followers
        if (db.follows.filter(f => f.follower_id === r.follower_id).length >= 50) return { error: { code: 'P0001', message: 'follow limit: you can follow up to 50 people' } };
        if (db.follows.filter(f => f.followee_id === r.followee_id).length >= 50) return { error: { code: 'P0001', message: 'follower limit: this person already has 50 followers' } };
        db.follows.push({ follower_id: r.follower_id, followee_id: r.followee_id, created_at: tick() });
        return { data: null };
      }
      if (p.op === 'delete') {
        db.follows = db.follows.filter(f => !(f.follower_id === uid && match(f, filters)));
        return { data: null };
      }
    }
    if (table === 'messages') {
      if (api.no224 && (/pinned|enc/.test(p.columns || '') || (p.row && 'enc' in p.row))) return { error: { code: '42703', message: 'column messages.enc does not exist' } };
      if (api.no223 && (/reply_to/.test(p.columns || '') || (p.row && 'reply_to' in p.row))) return { error: { code: '42703', message: 'column messages.reply_to does not exist' } };
      const fresh = m => Date.parse(m.created_at) > Date.now() - WEEK;   // notes last 7 days
      const visible = m => (m.sender_id === uid || m.recipient_id === uid) && mutual(m.sender_id, m.recipient_id) && fresh(m);
      const out = m => ({ ...m, created_at: pg(m.created_at), read_at: pg(m.read_at) });
      if (p.op === 'select') {
        let rows = db.messages.filter(m => visible(m) && match(m, filters));
        rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
        if (p.order && p.order.ascending === false) rows.reverse();
        if (p.limit) rows = rows.slice(0, p.limit);
        return { data: rows.map(out) };
      }
      if (p.op === 'insert') {
        const r = p.row;
        if (r.sender_id !== uid || !mutual(r.sender_id, r.recipient_id)) return rls;
        if (r.media_path && !r.media_path.startsWith(`${r.sender_id}/${r.recipient_id}/`)) return rls;
        if (db.messages.some(m => m.id === r.id)) return { error: { code: '23505', message: 'duplicate key value violates unique constraint "messages_pkey"' } };
        const m = { id: r.id, sender_id: r.sender_id, recipient_id: r.recipient_id, body: r.body ?? null,
          media_path: r.media_path ?? null, media_type: r.media_type ?? null, created_at: tick(), read_at: null, reply_to: r.reply_to ?? null, reactions: {}, deleted: false, enc: r.enc ?? null, pinned: false };
        if (m.body == null && m.media_path == null && m.enc == null) return { error: { code: '23514', message: 'check constraint' } };
        db.messages.push(m);
        emit('messages', 'INSERT', out(m));
        return { data: null };
      }
      if (p.op === 'update') {
        if (Object.keys(p.values).some(k => k !== 'read_at')) return { error: { code: '42501', message: 'permission denied' } };
        for (const m of db.messages.filter(x => x.recipient_id === uid && mutual(x.sender_id, x.recipient_id) && match(x, filters))) {
          m.read_at = p.values.read_at;
          emit('messages', 'UPDATE', out(m));
        }
        return { data: null };
      }
    }
    return { error: { message: `unsupported query ${table}.${p.op}` } };
  }

  // Test helper: a profile with no account behind it (for filling up follow lists).
  const addPerson = () => { const id = randomUUID(); newProfile(id); return id; };
  const api = { db, handle, accounts: false, rowsSent: {}, calls: [], addPerson, down: false, oldSchema: false, subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); } };
  return api;
}
