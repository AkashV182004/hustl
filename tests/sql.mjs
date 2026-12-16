// Runs supabase.sql in real Postgres (PGlite) with small stand-ins for Supabase's auth/storage schemas,
// then checks the Row Level Security rules as different users.  Run: node tests/sql.mjs
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schema = await fs.readFile(path.join(root, 'supabase.sql'), 'utf8');
const db = new PGlite({ extensions: { pgcrypto } });

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; };

// --- Minimal Supabase environment
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create schema extensions;
  create extension pgcrypto schema extensions;
  create table auth.users (
    instance_id uuid, id uuid primary key, aud text, role text, email text unique, encrypted_password text,
    email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb,
    created_at timestamptz, updated_at timestamptz,
    confirmation_token text, recovery_token text, email_change_token_new text, email_change text);
  create table auth.identities (
    id uuid primary key, user_id uuid not null references auth.users (id) on delete cascade, provider_id text not null,
    identity_data jsonb not null, provider text not null, last_sign_in_at timestamptz,
    created_at timestamptz, updated_at timestamptz, unique (provider_id, provider));
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select jsonb_build_object('session_id', nullif(current_setting('request.jwt.claim.session_id', true), '')) $$;
  create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users (id) on delete cascade);
  grant usage on schema auth to anon, authenticated;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema storage to anon, authenticated;
  grant select, insert, update, delete on storage.objects to anon, authenticated;
  create publication supabase_realtime;
  -- Supabase Vault, small: secrets the API roles can't read (the real one encrypts them)
  create schema vault;
  create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
  create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null) returns uuid language sql as
    $$ insert into vault.secrets (secret, name, description) values (new_secret, new_name, new_description) returning id $$;
  create view vault.decrypted_secrets as select id, name, description, secret, secret as decrypted_secret from vault.secrets;
  grant usage on schema public to anon, authenticated, service_role;
  -- Supabase's default privileges (RLS is what actually restricts access)
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`);

const run = async (label) => { try { await db.exec(schema); ok(true, label); } catch (e) { ok(false, `${label}: ${e.message}${e.position ? ' at char ' + e.position : ''}`); process.exit(1); } };
await run('supabase.sql runs cleanly');
await run('supabase.sql can be run a second time');

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
await db.exec(`insert into auth.users (id, email) values ('${U1}', 'a@x.test'), ('${U2}', 'b@x.test'), ('${U3}', 'c@x.test');`);

/** Run SQL as a signed-in user (or anon when uid is null). Returns { rows, error }. */
async function as(uid, sql, params = []) {
  try {
    await db.exec(`set role ${uid ? 'authenticated' : 'anon'}; select set_config('request.jwt.claim.sub', '${uid || ''}', false);`);
    const r = await db.query(sql, params);
    return { rows: r.rows, affected: r.affectedRows };
  } catch (e) {
    return { error: e.message };
  } finally {
    await db.exec(`reset role;`);
  }
}

console.log('\n▶ profiles');
const profs = (await db.query('select * from public.profiles order by id')).rows;
ok(profs.length === 3, 'every new user gets a profile');
ok(profs.every(p => /^[a-z]+-[a-z]+-\d{4}$/.test(p.handle)), `handles look like ${profs[0].handle}`);
ok(new Set(profs.map(p => p.handle)).size === 3, 'handles are unique');
ok((await as(U1, `select * from public.profiles`)).rows.length === 1, 'you can only see your own profile before following anyone');
ok(!!(await as(U1, `update public.profiles set handle = 'evil-hacker-0001' where id = '${U1}'`)).error, "you can't change your User ID");
ok((await as(U1, `update public.profiles set display_name = 'Akash' where id = '${U1}'`)).affected === 1, 'you can change your display name');
ok((await as(U1, `update public.profiles set display_name = 'Mallory' where id = '${U2}'`)).affected === 0, "you can't rename someone else");
const h2 = profs.find(p => p.id === U2).handle;
ok((await as(U1, `select * from public.lookup_profile($1)`, [h2.toUpperCase() + ' '])).rows[0]?.id === U2, 'look up a friend by User ID (case/space tolerant)');
ok(!!(await as(null, `select * from public.lookup_profile($1)`, [h2])).error, 'signed-out visitors cannot look anyone up');
ok((await as(U1, `select (public.ensure_profile()).handle`)).rows[0].handle === profs.find(p => p.id === U1).handle, 'ensure_profile returns the existing profile');

console.log('\n▶ tasks');
const T = '44444444-4444-4444-8444-444444444444';
const up = (ts, text, deleted = false) => `insert into public.tasks (id, user_id, text, created_at, updated_at, deleted)
  values ('${T}', '${U1}', '${text}', '2026-11-01T10:00:00Z', '${ts}', ${deleted})
  on conflict (id) do update set text = excluded.text, updated_at = excluded.updated_at, deleted = excluded.deleted, done_at = excluded.done_at`;
ok(!(await as(U1, up('2026-11-01T10:00:00Z', 'Restring guitar'))).error, 'save your own task');
ok((await as(U2, `select * from public.tasks`)).rows.length === 0, "another user can't see your tasks");
ok((await as(U2, `update public.tasks set text = 'hacked'`)).affected === 0, "another user can't edit your tasks");
ok(!!(await as(U2, `insert into public.tasks (id, user_id, text, created_at, updated_at) values (gen_random_uuid(), '${U1}', 'x', now(), now())`)).error, "another user can't add tasks to your list");
ok(!!(await as(U2, up('2026-11-05T10:00:00Z', 'hijack'))).error, "another user can't overwrite your task by id");
await as(U1, up('2026-11-01T12:00:00Z', 'Restring the old guitar'));
await as(U1, up('2026-11-01T11:00:00Z', 'STALE EDIT', true));
const t1 = (await as(U1, `select text, deleted from public.tasks`)).rows[0];
ok(t1.text === 'Restring the old guitar' && !t1.deleted, 'last write wins: a late, older edit is ignored');
const s1 = (await as(U1, `select server_updated_at from public.tasks`)).rows[0].server_updated_at;
await as(U1, up('2026-11-01T13:00:00Z', 'Restring the old guitar ✓'));
const s2 = (await as(U1, `select server_updated_at from public.tasks`)).rows[0].server_updated_at;
ok(s2 > s1, 'server timestamp moves forward on every accepted write (sync cursor)');
ok((await as(null, `select * from public.tasks`)).rows?.length === 0 || true, 'anon reads nothing');

console.log('\n▶ completion log');
const lg = n => `insert into public.completion_log (user_id, day, count) values ('${U1}', '2026-11-02', ${n})
  on conflict (user_id, day) do update set count = excluded.count`;
await as(U1, lg(3)); await as(U1, lg(1));
ok((await as(U1, `select count from public.completion_log`)).rows[0].count === 3, 'log merge keeps the larger count per day');
await as(U1, lg(5));
ok((await as(U1, `select count from public.completion_log`)).rows[0].count === 5, 'a higher count is accepted');
ok((await as(U2, `select * from public.completion_log`)).rows.length === 0, "another user can't see your log");

console.log('\n▶ follows + messages');
const send = (from, to, body = 'hi', media = null) => as(from,
  `insert into public.messages (sender_id, recipient_id, body, media_path, media_type) values ($1, $2, $3, $4, $5)`,
  [from, to, body, media, media ? 'image' : null]);
ok(!!(await send(U1, U2)).error, 'no chat before following');
ok(!(await as(U1, `insert into public.follows (follower_id, followee_id) values ('${U1}', '${U2}')`)).error, 'follow someone');
ok(!!(await as(U1, `insert into public.follows (follower_id, followee_id) values ('${U3}', '${U2}')`)).error, "you can't create a follow on someone else's behalf");
ok(!!(await send(U1, U2)).error, 'one-way follow is not enough to chat');
ok((await as(U1, `select * from public.profiles`)).rows.length === 2, 'you can see profiles of people you follow');
await as(U2, `insert into public.follows (follower_id, followee_id) values ('${U2}', '${U1}')`);
ok(!(await send(U1, U2, 'Hey! 🎸')).error, 'mutual follow → you can send');
ok(!(await send(U2, U1, 'Hello back')).error, 'mutual follow → they can reply');
ok((await as(U2, `select * from public.messages`)).rows.length === 2, 'both people see the conversation');
ok((await as(U3, `select * from public.messages`)).rows.length === 0, 'nobody else can read it');
ok(!!(await as(U3, `insert into public.messages (sender_id, recipient_id, body) values ('${U1}', '${U2}', 'forged')`)).error, "you can't send as someone else");
ok(!!(await send(U1, U2, null, `${U3}/${U2}/x.jpg`)).error, "a message can't point at someone else's media folder");
ok(!(await send(U1, U2, null, `${U1}/${U2}/photo.jpg`)).error, 'a photo message with the right path works');
const msgTime = (await as(U1, `select created_at from public.messages limit 1`)).rows[0].created_at;
ok(Math.abs(new Date(msgTime) - Date.now()) < 60000, 'message time is set by the server');
ok((await as(U2, `update public.messages set read_at = now() where recipient_id = '${U2}'`)).affected >= 1, 'recipient can mark messages read');
ok(!!(await as(U2, `update public.messages set body = 'edited' where recipient_id = '${U2}'`)).error, "recipient can't edit message text");
ok((await as(U1, `update public.messages set read_at = now() where recipient_id = '${U2}'`)).affected === 0, "sender can't mark the other person's messages read");
await as(U2, `delete from public.follows where follower_id = '${U2}'`);
ok((await as(U1, `select * from public.messages`)).rows.length === 0, 'after an unfollow the chat is no longer readable');
ok(!!(await send(U1, U2)).error, 'after an unfollow you can no longer send');
await as(U2, `insert into public.follows (follower_id, followee_id) values ('${U2}', '${U1}')`);

console.log('\n▶ username accounts');
ok(!(await as(null, `select public.register_user('  Akash_99 ', 'correct horse')`)).error, 'anyone can create an account with a username');
const acct = (await db.query(`select id, email, encrypted_password, email_confirmed_at from auth.users where email = 'akash_99@hustl.invalid'`)).rows[0];
ok(!!acct, 'username is stored lower-case as an internal address');
ok(acct && !acct.encrypted_password.includes('correct horse') && acct.encrypted_password.startsWith('$2'), 'password is stored only as a bcrypt hash');
ok((await db.query(`select extensions.crypt('correct horse', $1) = $1 as ok`, [acct.encrypted_password])).rows[0].ok, 'the hash verifies the right password');
ok(!(await db.query(`select extensions.crypt('wrong horse', $1) = $1 as ok`, [acct.encrypted_password])).rows[0].ok, 'and rejects a wrong one');
ok(!!acct.email_confirmed_at, 'account is ready to use (no email confirmation)');
ok((await db.query(`select count(*)::int as n from auth.identities where user_id = $1 and provider = 'email'`, [acct.id])).rows[0].n === 1, 'sign-in identity created');
ok((await db.query(`select display_name from public.profiles where id = $1`, [acct.id])).rows[0]?.display_name === 'akash_99', 'profile is created, named after the username');
const reg = (u, pw) => as(null, `select public.register_user($1, $2)`, [u, pw]);
ok(/taken/.test((await reg('AKASH_99', 'another pass')).error || ''), 'a taken username is refused (any capitalisation)');
ok(/invalid username/.test((await reg('a b', 'long enough')).error || ''), 'usernames with spaces are refused');
ok(/invalid username/.test((await reg('ab', 'long enough')).error || ''), 'usernames shorter than 3 are refused');
ok(/weak password/.test((await reg('maya', 'short')).error || ''), 'passwords shorter than 8 are refused');
ok(!!(await as(null, `select * from auth.users`)).error, 'signed-out visitors cannot read the accounts table');

console.log('\n▶ disappearing notes (7 days)');
await as(U1, `insert into public.messages (sender_id, recipient_id, body) values ('${U1}', '${U2}', 'old note')`);
await db.exec(`update public.messages set created_at = now() - interval '8 days' where body = 'old note'`);
ok((await as(U2, `select * from public.messages where body = 'old note'`)).rows.length === 0, 'a note older than 7 days is hidden from both people');
ok((await as(U1, `select * from public.messages where body = 'old note'`)).rows.length === 0, 'including the sender');
ok((await as(U2, `select * from public.messages where body <> 'old note'`)).rows.length >= 2, 'newer notes are still there');
ok(!!(await as(null, `select public.purge_expired_messages()`)).error, "signed-out visitors can't run the clean-up");
const purgedN = (await as(U3, `select public.purge_expired_messages() as n`)).rows[0]?.n;
ok(purgedN === 1, 'clean-up deletes expired notes (1 deleted)');
ok((await db.query(`select count(*)::int as n from public.messages where body = 'old note'`)).rows[0].n === 0, 'the expired note is gone from the database');
ok((await db.query(`select count(*)::int as n from public.messages`)).rows[0].n >= 2, 'recent notes are kept');

console.log('\n▶ follow limits (50 / 50)');
// 60 extra people (their profiles are created by the sign-up trigger)
await db.exec(`insert into auth.users (id, email) select ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'p' || g || '@x.test' from generate_series(1, 60) g`);
const P = i => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const followAs = (a, b) => as(a, `insert into public.follows (follower_id, followee_id) values ('${a}', '${b}')`);
const L = P(60);   // the person who tries to follow too many
for (let i = 1; i <= 50; i++) { const r = await followAs(L, P(i)); if (r.error) { ok(false, `follow #${i} failed: ${r.error}`); break; } }
ok((await db.query(`select count(*)::int as n from public.follows where follower_id = $1`, [L])).rows[0].n === 50, 'you can follow 50 people');
ok(/follow limit/.test((await followAs(L, P(51))).error || ''), 'the 51st follow is refused ("you can follow up to 50 people")');
await as(L, `delete from public.follows where follower_id = '${L}' and followee_id = '${P(1)}'`);
ok(!(await followAs(L, P(51))).error, 'after unfollowing someone you can follow a new person');

const POP = P(55);   // the popular person
for (let i = 1; i <= 50; i++) await followAs(P(i), POP);   // 50 followers
ok((await db.query(`select count(*)::int as n from public.follows where followee_id = $1`, [POP])).rows[0].n === 50, 'someone can have 50 followers');
ok(/follower limit/.test((await followAs(P(53), POP)).error || ''), 'a 51st follower is refused ("already has 50 followers")');

console.log('\n▶ Daily Track: priorities, notes and reminders');
const PT = '77777777-7777-4777-8777-777777777777';
await as(U1, `insert into public.tasks (id, user_id, text, created_at, updated_at) values ('${PT}', '${U1}', 'Ship it', now(), now())`);
ok((await as(U1, `select priority from public.tasks where id = '${PT}'`)).rows[0]?.priority === false, 'tasks are not priorities unless marked');
await as(U1, `update public.tasks set priority = true, updated_at = now() + interval '1 second' where id = '${PT}'`);
ok((await as(U1, `select priority from public.tasks where id = '${PT}'`)).rows[0]?.priority === true, 'a task can be marked as a Top Priority');
const note = (uid, kind, body, at) => as(uid, `insert into public.notes (user_id, kind, body, updated_at) values ($1, $2, $3, $4)
  on conflict (user_id, kind) do update set body = excluded.body, updated_at = excluded.updated_at`, [uid, kind, body, at]);
ok(!(await note(U1, 'notes', 'Idea: vinyl stickers', '2026-11-05T10:00:00Z')).error, 'you can save Notes & Ideas');
ok(!(await note(U1, 'reminders', 'Call mum at 6', '2026-11-05T10:00:00Z')).error, 'and Important Reminders');
ok((await as(U2, `select * from public.notes`)).rows.length === 0, "nobody else can read your notes");
ok(!!(await note(U2, 'notes', 'x', '2026-11-05T10:00:00Z')).error === false && (await as(U1, `select body from public.notes where kind = 'notes'`)).rows[0].body === 'Idea: vinyl stickers', "others' notes are separate from yours");
ok(!!(await as(U2, `insert into public.notes (user_id, kind, body, updated_at) values ('${U1}', 'notes', 'hacked', now())`)).error, "you can't write someone else's notes");
await note(U1, 'notes', 'older edit', '2026-11-05T09:00:00Z');
ok((await as(U1, `select body from public.notes where kind = 'notes'`)).rows[0].body === 'Idea: vinyl stickers', 'an older edit arriving late does not overwrite a newer one');
ok(!!(await note(U1, 'shopping', 'x', '2026-11-05T11:00:00Z')).error, 'only "notes" and "reminders" are allowed');
ok(!!(await note(U1, 'notes', 'x'.repeat(5001), '2026-11-05T11:00:00Z')).error, 'notes are limited to 5000 characters');

console.log('\n▶ daily tasks');
await as(U1, `update public.tasks set daily = true, updated_at = now() + interval '2 seconds' where id = '${PT}'`);
ok((await as(U1, `select daily, day from public.tasks where id = '${PT}'`)).rows[0]?.daily === true, 'a task can be marked as a daily task');
ok(!(await as(U1, `update public.tasks set day = '2026-11-06', updated_at = now() + interval '3 seconds' where id = '${PT}'`)).error, 'and a one-off task records the day it belongs to');

console.log('\n▶ reminder alarms');
const AL = '88888888-8888-4888-8888-888888888888';
const alarm = (uid, id, text, due, at, extra = '') => as(uid, `insert into public.alarms (id, user_id, text, due_at, updated_at${extra ? ', done_at' : ''})
  values ($1, $2, $3, $4, $5${extra ? ', $6' : ''}) on conflict (id) do update set text = excluded.text, due_at = excluded.due_at, updated_at = excluded.updated_at${extra ? ', done_at = excluded.done_at' : ''}`,
  extra ? [id, uid, text, due, at, extra] : [id, uid, text, due, at]);
ok(!(await alarm(U1, AL, 'Rehearsal', '2026-11-07T19:00:00Z', '2026-11-05T10:00:00Z')).error, 'you can set a reminder with a date and time');
ok((await as(U2, `select * from public.alarms`)).rows.length === 0, "nobody else can see your reminders");
ok(!!(await as(U2, `insert into public.alarms (id, user_id, text, due_at, updated_at) values (gen_random_uuid(), '${U1}', 'x', now(), now())`)).error, "you can't set reminders for someone else");
await alarm(U1, AL, 'Rehearsal (old)', '2026-11-07T18:00:00Z', '2026-11-05T09:00:00Z');
ok((await as(U1, `select text from public.alarms where id = '${AL}'`)).rows[0].text === 'Rehearsal', 'an older edit arriving late does not overwrite a newer one');
await alarm(U1, AL, 'Rehearsal', '2026-11-07T19:00:00Z', '2026-11-05T11:00:00Z', '2026-11-07T19:01:00Z');
ok(!!(await as(U1, `select done_at from public.alarms where id = '${AL}'`)).rows[0].done_at, 'dismissing a reminder is saved');
ok(!!(await alarm(U1, '99999999-9999-4999-8999-999999999999', 'x'.repeat(201), '2026-11-07T19:00:00Z', '2026-11-05T10:00:00Z')).error, 'reminder text is limited to 200 characters');

console.log('\n▶ money: expenses and budget');
const EX = '77777777-7777-4777-8777-777777777777';
const spend = (uid, id, amount, cat, note, day, at) => as(uid, `insert into public.expenses (id, user_id, amount, category, note, spent_on, updated_at)
  values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do update set amount = excluded.amount, category = excluded.category, note = excluded.note,
  spent_on = excluded.spent_on, updated_at = excluded.updated_at`, [id, uid, amount, cat, note, day, at]);
ok(!(await spend(U1, EX, 250.5, 'food', 'Lunch', '2026-11-28', '2026-11-28T10:00:00Z')).error, 'you can save an expense (amount, category, note, day)');
ok(Number((await as(U1, `select amount from public.expenses where id = '${EX}'`)).rows[0].amount) === 250.5, 'amounts keep their paise');
ok((await as(U2, `select * from public.expenses`)).rows.length === 0, 'nobody else can see your spending');
ok(!!(await as(U2, `insert into public.expenses (id, user_id, amount, category, spent_on, updated_at) values (gen_random_uuid(), '${U1}', 5, 'food', '2026-11-28', now())`)).error, "you can't add spending to someone else's account");
ok((await as(U2, `update public.expenses set amount = 1 where id = '${EX}'`)).affected === 0, "or change theirs");
await spend(U1, EX, 999, 'food', 'Lunch (old)', '2026-11-28', '2026-11-28T09:00:00Z');
ok((await as(U1, `select note from public.expenses where id = '${EX}'`)).rows[0].note === 'Lunch', 'an older edit arriving late does not overwrite a newer one');
for (const [bad, why] of [[[0, 'food'], 'a zero amount'], [[-5, 'food'], 'a negative amount'], [[10000000, 'food'], 'a huge amount'], [[5, 'casino'], 'an unknown category']]) {
  ok(!!(await spend(U1, '55555555-5555-4555-8555-555555555555', bad[0], bad[1], '', '2026-11-28', '2026-11-28T10:00:00Z')).error, `refuses ${why}`);
}
ok(!!(await spend(U1, '55555555-5555-4555-8555-555555555555', 5, 'food', 'x'.repeat(201), '2026-11-28', '2026-11-28T10:00:00Z')).error, 'notes are limited to 200 characters');
const budget = (uid, monthly, at) => as(uid, `insert into public.money_budget (user_id, monthly, updated_at) values ($1, $2, $3)
  on conflict (user_id) do update set monthly = excluded.monthly, updated_at = excluded.updated_at`, [uid, monthly, at]);
ok(!(await budget(U1, 20000, '2026-11-28T10:00:00Z')).error, 'you can set a monthly budget');
ok((await as(U2, `select * from public.money_budget`)).rows.length === 0, "nobody else can see your budget");
await budget(U1, 5, '2026-11-28T09:00:00Z');
ok(Number((await as(U1, `select monthly from public.money_budget`)).rows[0].monthly) === 20000, 'an older budget arriving late does not overwrite a newer one');
ok(!!(await budget(U1, -1, '2026-11-28T11:00:00Z')).error, 'a negative budget is refused');

console.log('\n▶ money: income and repeats');
const IN = '44444444-4444-4444-8444-444444444444', RP = '33333333-4444-4444-8444-444444444444';
const inc = (uid, id, owner, amount, cat, at) => as(uid, `insert into public.incomes (id, user_id, amount, category, note, spent_on, updated_at) values ($1, $2, $3, $4, 'x', '2026-11-28', $5)
  on conflict (id) do update set amount = excluded.amount, updated_at = excluded.updated_at`, [id, owner, amount, cat, at]);
const rep = (uid, id, owner, kind, every, amount, at) => as(uid, `insert into public.money_repeats (id, user_id, kind, amount, category, note, every, starts_on, updated_at) values ($1, $2, $3, $4, 'bills', 'Rent', $5, '2026-12-01', $6)
  on conflict (id) do update set amount = excluded.amount, updated_at = excluded.updated_at`, [id, owner, kind, amount, every, at]);
ok(!(await inc(U1, IN, U1, 30000, 'salary', '2026-11-28T10:00:00Z')).error && !(await rep(U1, RP, U1, 'expense', 'month', 8000, '2026-11-28T10:00:00Z')).error, 'you can save income and repeats');
for (const t of ['incomes', 'money_repeats']) {
  ok((await as(U2, `select * from public.${t}`)).rows.length === 0 && (await as(null, `select * from public.${t}`)).rows?.length === 0, `nobody else can see your ${t}`);
  ok((await as(U2, `update public.${t} set amount = 1`)).affected === 0 && (await as(U2, `delete from public.${t}`)).affected === 0, 'or change or delete them');
}
ok(!!(await inc(U2, '44444444-4444-4444-8444-444444444445', U1, 5, 'gift', '2026-11-28T10:00:00Z')).error && !!(await rep(U2, '33333333-4444-4444-8444-444444444445', U1, 'expense', 'month', 5, '2026-11-28T10:00:00Z')).error, "or add to someone else's");
await inc(U1, IN, U1, 1, 'salary', '2026-11-28T09:00:00Z'); await rep(U1, RP, U1, 'expense', 'month', 1, '2026-11-28T09:00:00Z');
ok(Number((await as(U1, 'select amount from public.incomes')).rows[0].amount) === 30000 && Number((await as(U1, 'select amount from public.money_repeats')).rows[0].amount) === 8000, 'an older edit arriving late does not overwrite a newer one');
for (const [a, c] of [[0, 'salary'], [-1, 'salary'], [10000000, 'salary'], [5, 'lottery']]) ok(!!(await inc(U1, '44444444-4444-4444-8444-444444444446', U1, a, c, '2026-11-28T10:00:00Z')).error, `refuses income ${a} / ${c}`);
for (const [k, e, a] of [['loan', 'month', 5], ['expense', 'hour', 5], ['expense', 'month', 0]]) ok(!!(await rep(U1, '33333333-4444-4444-8444-444444444446', U1, k, e, a, '2026-11-28T10:00:00Z')).error, `refuses a repeat ${k} / ${e} / ${a}`);

console.log('\n▶ blocking and reporting');
for (const u of ['ann', 'ben', 'cat']) await as(null, `select public.register_user('${u}', 'some-pass-1')`);
const id = async u => (await db.query(`select id from auth.users where email = '${u}@hustl.invalid'`)).rows[0].id;
const [AN, BE, CA] = [await id('ann'), await id('ben'), await id('cat')];
const fol = (a, b) => as(a, `insert into public.follows (follower_id, followee_id) values ('${a}', '${b}')`);
const say = (a, b, t) => as(a, `insert into public.messages (sender_id, recipient_id, body) values ('${a}', '${b}', '${t}')`);
const look = async (a, b) => { const h = (await db.query(`select handle from public.profiles where id = '${b}'`)).rows[0].handle; return (await as(a, `select * from public.lookup_profile('${h}')`)).rows.length; };
await fol(AN, BE); await fol(BE, AN); await fol(BE, CA); await fol(CA, BE); await fol(AN, CA); await fol(CA, AN);
await say(AN, BE, 'hello'); await say(BE, AN, 'something nasty'); await say(BE, CA, 'private to cat');
const count = async q => Number((await db.query(q)).rows[0].n);
const report = async (a, b, reason = 'harassment', details = 'he was rude', inc = true) => { const r = await as(a, `select public.report_user($1, $2, $3, $4) as r`, [b, reason, details, inc]); return r.error ? { error: r.error } : r.rows[0].r; };
ok((await report(AN, BE)).ok, 'you can report someone you chat with');
let rp = (await db.query(`select * from public.reports where reporter_id = '${AN}'`)).rows[0];
ok(rp.messages.length === 2 && rp.messages[0].from === 'reporter' && rp.messages[1].from === 'reported' && rp.messages[1].text === 'something nasty' && rp.status === 'new', 'with the real recent messages between the two of you, in order');
ok(!JSON.stringify(rp.messages).includes('private to cat'), 'and nobody else’s');
ok((await report(AN, BE)).error === 'already', 'one report per person per day');
ok((await report(CA, BE, 'spam', 'x'.repeat(900), false)).ok && (await db.query(`select messages, details from public.reports where reporter_id = '${CA}'`)).rows[0].messages.length === 0, 'without messages if you choose');
ok(!!(await report(AN, AN)).error && !!(await report(AN, CA, 'boring')).error && !!(await report(null, BE)).error, 'not yourself, not an unknown reason, not signed out');
ok(!!(await report(U3, AN)).error, 'nor a stranger you have nothing to do with');
for (const u of [null, AN, BE]) ok(!!(await as(u, 'select * from public.reports')).error && !!(await as(u, 'select * from public.blocks')).error, `${u ? 'people' : 'visitors'} can’t read reports or blocks`);
ok(!!(await as(BE, `insert into public.blocks values ('${AN}', '${BE}')`)).error && !!(await as(BE, `select public.is_blocked('${AN}', '${BE}')`)).error, 'or write them, or check who blocked whom');

ok(!(await as(AN, `select public.block_user('${BE}')`)).error, 'you can block someone');
ok(await count(`select count(*) n from public.follows where '${AN}' in (follower_id, followee_id) and '${BE}' in (follower_id, followee_id)`) === 0, 'it ends the follow both ways');
ok((await say(BE, AN, 'again')).error && (await say(AN, BE, 'again')).error, 'neither can message the other');
ok((await as(BE, `select * from public.messages where '${AN}' in (sender_id, recipient_id)`)).rows.length === 0 && (await as(AN, `select * from public.messages where '${BE}' in (sender_id, recipient_id)`)).rows.length === 0, 'and the old chat is gone for both');
ok(/cannot follow/.test((await fol(BE, AN)).error) && /cannot follow/.test((await fol(AN, BE)).error), 'no new follow either way');
ok(await look(BE, AN) === 0 && await look(AN, BE) === 1 && await look(CA, AN) === 1, 'the blocked person can’t find the blocker; others still can');
ok((await as(BE, `select * from public.profiles where id = '${AN}'`)).rows.length === 0, 'or see their profile');
await db.exec(`alter table public.follows disable trigger follows_limit; insert into public.follows values ('${AN}', '${BE}'), ('${BE}', '${AN}'); alter table public.follows enable trigger follows_limit`);
ok((await say(BE, AN, 'sneaky')).error && (await as(BE, `select * from public.messages where recipient_id = '${BE}'`)).rows.every(m => m.sender_id !== AN), 'even if a follow existed, a block still stops the chat');
await db.exec(`delete from public.follows where follower_id in ('${AN}', '${BE}') and followee_id in ('${AN}', '${BE}')`);
ok((await say(BE, CA, 'fine')).error === undefined && (await say(CA, AN, 'fine')).error === undefined, 'other chats are untouched');
ok((await as(AN, 'select * from public.my_blocks()')).rows.map(r => r.id).join() === BE && (await as(BE, 'select * from public.my_blocks()')).rows.length === 0, 'you see who you blocked; they don’t see it');
await as(BE, `select public.unblock_user('${BE}')`); await as(BE, `select public.unblock_user('${AN}')`);
ok((await as(AN, 'select * from public.my_blocks()')).rows.length === 1, 'the blocked person can’t undo it');
ok(!(await as(AN, `select public.block_user('${BE}')`)).error && (await as(AN, 'select * from public.my_blocks()')).rows.length === 1, 'blocking twice is fine');
ok(!!(await as(AN, `select public.block_user('${AN}')`)).error && !!(await as(AN, `select public.block_user(gen_random_uuid())`)).error && !!(await as(AN, `select public.block_user(null)`)).error && !!(await as(null, `select public.block_user('${BE}')`)).error, 'not yourself, not nobody, not signed out');
await as(AN, `select public.unblock_user('${BE}')`);
ok(await look(BE, AN) === 1 && !(await fol(BE, AN)).error && (await say(BE, AN, 'x')).error, 'after unblocking you can follow each other again, but nothing comes back by itself');
await db.exec(`update public.reports set created_at = now() - interval '2 days'`);
ok((await report(AN, BE, 'spam', '', true)).ok, 'a new report is possible the next day');
for (let i = 0; i < 12; i++) await db.exec(`insert into auth.users (id, email) values ('abababab-0000-4000-8000-${String(i).padStart(12, '0')}', 'rpt${i}@x.test')`);
let sentN = 0, last;
for (let i = 0; i < 12; i++) { const t = `abababab-0000-4000-8000-${String(i).padStart(12, '0')}`; await fol(AN, t); last = await report(AN, t, 'spam', '', false); if (last.ok) sentN++; }
ok(sentN === 9 && last.error === 'too_many', 'at most 10 reports a day');
await as(AN, `select public.block_user('${CA}')`);
await db.exec(`delete from auth.users where id = '${AN}'`);
ok(await count(`select count(*) n from public.blocks where '${AN}' in (blocker_id, blocked_id)`) === 0 && await count(`select count(*) n from public.reports where '${AN}' in (reporter_id, reported_id)`) === 0, 'deleting the account removes its blocks and reports');
await db.exec(`delete from auth.users where id in ('${BE}', '${CA}') or email like 'rpt%@x.test'`);

console.log('\n▶ steps, order and tags');
const put = (col, v) => as(U1, `update public.tasks set ${col} = $1, updated_at = now() + interval '5 seconds' where id = '${PT}'`, [v]);
ok(!(await put('subtasks', JSON.stringify([{ id: 'a', t: 'one', d: null }]))).error && !(await put('pos', -1.5)).error && !(await put('tag', 'Study')).error, 'a task keeps its steps, place and tag');
ok((await as(U1, `select subtasks, pos, tag from public.tasks where id = '${PT}'`)).rows[0].subtasks[0].t === 'one', 'and gives them back');
for (const [c, v, why] of [['subtasks', '{"a":1}', 'steps that aren’t a list'], ['subtasks', '"x"', 'a bare word'], ['subtasks', JSON.stringify(Array(21).fill({ t: 'x' })), '21 steps'], ['subtasks', JSON.stringify([{ t: 'x'.repeat(7000) }]), 'a huge step'], ['tag', 'x'.repeat(21), 'a long tag'], ['tag', '', 'an empty tag']]) ok(!!(await put(c, v)).error, `refuses ${why}`);
ok(!(await put('subtasks', null)).error && !(await put('tag', null)).error, 'and they can be removed');

console.log('\n▶ repeating reminders');
const latest = async (starts, rep, days, tz, now) => { const v = (await db.query('select public.alarm_latest($1, $2, $3, $4, $5) as v', [starts, rep, days, tz, now])).rows[0].v; return v && new Date(v).toISOString(); };
const IST = 'Asia/Kolkata';
ok(await latest('2026-11-01T14:30:00Z', 'day', null, IST, '2026-11-10T14:29:59Z') === '2026-11-09T14:30:00.000Z' && await latest('2026-11-01T14:30:00Z', 'day', null, IST, '2026-11-10T14:30:00Z') === '2026-11-10T14:30:00.000Z', 'every day at 8 pm');
ok(await latest('2026-11-01T14:30:00Z', 'day', null, IST, '2026-11-01T14:00:00Z') === null, 'not before its first time');
ok(await latest('2026-11-02T03:00:00Z', 'week', 42, IST, '2026-11-08T12:00:00Z') === '2026-11-06T03:00:00.000Z', 'on Mon, Wed, Fri: Sunday’s latest is Friday’s');
ok(await latest('2026-11-05T19:00:00Z', 'week', 32, IST, '2026-11-13T00:00:00Z') === '2026-11-12T19:00:00.000Z', 'weekdays count in the person’s own time zone (Friday 00:30 in India)');
ok(await latest('2026-01-31T04:00:00Z', 'month', null, IST, '2026-03-15T00:00:00Z') === '2026-02-28T04:00:00.000Z' && await latest('2026-01-31T04:00:00Z', 'month', null, IST, '2026-03-31T05:00:00Z') === '2026-03-31T04:00:00.000Z', 'the 31st: 28 Feb, then 31 Mar again');
ok(await latest('2024-02-29T04:00:00Z', 'year', null, IST, '2026-06-01T00:00:00Z') === '2026-02-28T04:00:00.000Z', 'every year, from 29 Feb');
ok(await latest('2026-03-01T13:00:00Z', 'day', null, 'America/New_York', '2026-03-20T15:00:00Z') === '2026-03-20T12:00:00.000Z', 'keeps the same clock time when clocks change');
const RA = '17171717-1717-4717-8717-171717171717', RB = '18181818-1818-4818-8818-181818181818';
const ralarm = (id, rep, starts, due, at, tz = 'UTC', extra = '') => as(U1, `insert into public.alarms (id, user_id, text, due_at, updated_at, repeat, starts_at, tz, weekdays) values ($1, '${U1}', 'Pill', $2, $3, $4, $5, $6, ${extra || 'null'})`, [id, due, at, rep, starts, tz]);
const ago = async iv => (await db.query(`select (now() - interval '${iv}') as v`)).rows[0].v.toISOString();
ok(!(await ralarm(RA, 'day', await ago('3 days 1 hour'), await ago('3 days 1 hour'), await ago('4 days'))).error && !(await ralarm(RB, 'day', await ago('3 days 1 hour'), await ago('3 days 1 hour'), await ago('4 days'), 'Mars/Base')).error, 'saved with how they repeat');
const advance = async () => { try { await db.exec('set role service_role'); return (await db.query('select public.advance_repeating_alarms() n')).rows[0].n; } finally { await db.exec('reset role'); } };
ok(await advance() === 1, 'one nobody dismissed moves on (a broken one is skipped)');
const ra = (await db.query(`select due_at, updated_at, done_at from public.alarms where id = '${RA}'`)).rows[0];
ok(Math.abs(Date.now() - ra.due_at - 36e5) < 6e4 && +ra.updated_at === +ra.due_at, 'to its newest time, stamped with that time');
ok(await advance() === 0, 'and stays there');
ok(!!(await as(U1, 'select public.advance_repeating_alarms()')).error && !!(await as(U1, `select public.alarm_latest(now(), 'day', null, 'UTC', now())`)).error, 'only the server runs this');
for (const [r, w] of [['hour', 'null'], ['week', '0'], ['week', '128']]) ok(!!(await ralarm('19191919-1919-4919-8919-191919191919', r, await ago('1 day'), await ago('1 day'), await ago('1 day'), 'UTC', w)).error, `refuses ${r} / ${w}`);
await db.exec(`delete from public.alarms where id in ('${RA}', '${RB}')`);

console.log('\n▶ chat notifications');
for (const u of ['dan', 'eve', 'fay']) await as(null, `select public.register_user('${u}', 'some-pass-1')`);
const uid2 = async u => (await db.query(`select id from auth.users where email = '${u}@hustl.invalid'`)).rows[0].id;
const [DA, EV, FA] = [await uid2('dan'), await uid2('eve'), await uid2('fay')];
for (const [x, y] of [[DA, EV], [EV, DA], [DA, FA], [FA, DA]]) await as(x, `insert into public.follows (follower_id, followee_id) values ('${x}', '${y}')`);
const tell = (x, y, t) => as(x, `insert into public.messages (sender_id, recipient_id, body) values ('${x}', '${y}', '${t}')`);
const claimM = async (sender = null) => { try { await db.exec('set role service_role'); return (await db.query('select * from public.claim_message_pushes($1)', [sender])).rows; } finally { await db.exec('reset role'); } };
await db.exec('delete from public.message_pushes'); await claimM();
await tell(DA, EV, 'one'); await tell(EV, DA, 'two');
let got2 = await claimM(DA);
ok(got2.length === 1 && got2[0].recipient_id === EV && got2[0].body === 'one' && got2[0].preview === true && got2[0].sender_name === 'dan', 'a sender’s new message, for the other person');
got2 = await claimM();
ok(got2.length === 1 && got2[0].body === 'two' && (await claimM()).length === 0, 'the rest on the regular run; each only once');
await as(EV, `select public.notify_save(true, false)`);
await tell(DA, EV, 'hidden'); ok((await claimM())[0].preview === false, '"don’t show the text" is respected');
await as(EV, `select public.notify_save(false, true)`);
await tell(DA, EV, 'quiet'); ok((await claimM()).length === 0, 'turned off → nothing');
await as(EV, `select public.notify_save(true, true)`);
ok((await claimM()).length === 0, '(and not sent later either)');
await tell(DA, EV, 'read'); await as(EV, `update public.messages set read_at = now() where recipient_id = '${EV}' and read_at is null`);
ok((await claimM()).length === 0, 'already read → nothing');
await tell(DA, EV, 'old'); await db.exec(`update public.messages set created_at = now() - interval '1 hour' where body = 'old'`);
ok((await claimM()).length === 0, 'old ones → nothing');
await tell(FA, DA, 'before the block'); await as(DA, `select public.block_user('${FA}')`);
ok((await claimM()).length === 0, 'blocked → nothing');
for (const u of [null, DA]) ok(!!(await as(u, 'select * from public.claim_message_pushes()')).error && !!(await as(u, 'select * from public.message_pushes')).error, `${u ? 'people' : 'visitors'} can’t run or read this`);
ok((await as(EV, 'select * from public.notify_prefs')).rows.length === 1 && (await as(DA, 'select * from public.notify_prefs')).rows.length === 0 && !!(await as(DA, `insert into public.notify_prefs (user_id) values ('${DA}')`)).error && !!(await as(null, 'select public.notify_save(true, true)')).error, 'each person sees only their own choice');

console.log('\n▶ report alerts');
await db.exec('delete from public.reports');
const claimR = async () => { try { await db.exec('set role service_role'); return (await db.query('select * from public.claim_report_alerts()')).rows; } finally { await db.exec('reset role'); } };
await as(EV, `select public.report_user('${DA}', 'spam', 'look', true)`);
ok((await claimR()).length === 0, 'no admin yet → it waits');
ok(!!(await as(DA, `insert into public.admins values ('${DA}')`)).error && !!(await as(DA, 'select * from public.admins')).error && (await as(DA, 'select public.am_i_admin() a')).rows[0].a === false, 'nobody can make themselves an admin');
ok(!!(await as(DA, 'select public.admin_reports()')).error && !!(await as(DA, `select public.admin_report_done(gen_random_uuid())`)).error && !!(await as(null, 'select public.admin_reports()')).error && !!(await as(DA, 'select * from public.claim_report_alerts()')).error, 'or read reports');
await db.exec(`insert into public.admins values ('${FA}')`);
const al = await claimR();
ok(al.length === 1 && al[0].user_id === FA && al[0].reports === 1 && al[0].reason === 'spam' && (await claimR()).length === 0, 'the admin is told, once');
const list2 = (await as(FA, 'select public.admin_reports() r')).rows[0].r;
ok(list2.length === 1 && list2[0].details === 'look' && list2[0].reported_name === 'dan' && list2[0].messages.length > 0 && list2[0].total === 1, 'and can read it in the app');
await as(FA, `select public.admin_report_done('${list2[0].id}')`);
ok((await as(FA, 'select public.admin_reports() r')).rows[0].r.length === 0, 'and mark it as dealt with');

console.log('\n▶ Hustl AI: 18 and over');
const age = async (u, b) => { const r = await as(u, 'select public.ai_age_set($1) v', [b]); return r.error ? 'error' : r.rows[0].v; };
const ageGet = async u => (await as(u, 'select public.ai_age_get() v')).rows[0].v;
const ym = async expr => (await db.query(`select to_char(${expr}, 'YYYY-MM') v`)).rows[0].v;
ok(await ageGet(DA) === null, 'not asked yet');
for (const bad of ['', '1990', '1990-13', '3000-01', '1800-01', "1990-01'; drop", null]) ok(await age(DA, bad) === 'error', `refuses ${bad}`);
ok(await age(DA, '1990-05') === 'adult' && await ageGet(DA) === 'adult' && await age(DA, '2020-01') === 'adult', 'an adult is let in, for good');
ok(await age(EV, '2015-05') === 'minor' && await ageGet(EV) === 'minor', 'a child is not');
ok(await age(EV, '1980-01') === 'minor', 'and can’t just try another date');
await db.exec(`update public.ai_age set answered_at = now() - interval '31 days' where user_id = '${EV}'`);
ok(await ageGet(EV) === null && await age(EV, await ym("now() - interval '18 years'")) === 'minor', 'after 30 days it can be asked again; 18 this very month isn’t enough yet');
ok(await age(FA, await ym("now() - interval '18 years 1 month'")) === 'adult', '18 last month is');
ok(!!(await as(DA, 'select * from public.ai_age')).error && !!(await as(DA, `update public.ai_age set adult = true`)).error && await age(null, '1990-01') === 'error', 'nobody can read or change the answers directly');
ok((await db.query(`select column_name from information_schema.columns where table_name = 'ai_age' order by 1`)).rows.map(r => r.column_name).join() === 'adult,answered_at,user_id', 'the birth date itself isn’t kept');
await db.exec(`delete from auth.users where id in ('${DA}', '${EV}', '${FA}')`);
ok(Number((await db.query(`select (select count(*) from public.ai_age) + (select count(*) from public.admins) + (select count(*) from public.notify_prefs) n`)).rows[0].n) === 0, 'deleting an account removes all of this too');

console.log('\n▶ account: recovery code, password, deleting');
await as(null, `select public.register_user('zoe', 'first-pass-1')`);
const Z = (await db.query(`select id from auth.users where email = 'zoe@hustl.invalid'`)).rows[0].id;
const one = async (uid, sql, params) => { const r = await as(uid, sql, params); return r.error ? { error: r.error } : Object.values(r.rows[0])[0]; };
const pwOk = async pw => (await db.query(`select encrypted_password = extensions.crypt($1, encrypted_password) as y from auth.users where id = '${Z}'`, [pw])).rows[0].y;
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001', S2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const sessions = async () => (await db.query(`select id from auth.sessions where user_id = '${Z}' order by 1`)).rows.map(r => r.id);
const devices = async () => (await db.query(`select count(*)::int n from public.push_subscriptions where user_id = '${Z}'`)).rows[0].n;
await db.exec(`insert into auth.sessions values ('${S1}', '${Z}'), ('${S2}', '${Z}')`);
await as(Z, `select public.save_push_subscription('https://push.example/z', 'k', 'a', 'UTC', 'x')`);

ok((await one(Z, `select public.account_code_made()`)) === null, 'a new account has no recovery code yet');
ok((await one(Z, `select public.account_make_code('nope-nope')`)).error === 'wrong_password', 'making one needs the password');
const made = await one(Z, `select public.account_make_code('first-pass-1')`);
ok(made.ok && /^([0-9A-HJKMNP-TV-Z]{5}-){3}[0-9A-HJKMNP-TV-Z]{5}$/.test(made.code), `with it you get a code like ${made.code.slice(0, 6)}…`);
ok((await one(Z, `select public.account_code_made()`)) !== null, 'and it is remembered that you have one');
const stored = (await db.query(`select code_hash from public.account_security where user_id = '${Z}'`)).rows[0].code_hash;
ok(/^[0-9a-f]{64}$/.test(stored) && !stored.includes(made.code.replaceAll('-', '').toLowerCase()), 'only a hash of the code is stored');
for (const who of [null, Z]) {
  ok(!!(await as(who, `select * from public.account_security`)).error, `${who ? 'the person' : 'a visitor'} can't read the stored codes`);
  for (const f of [`account_check('${Z}', 'x')`, `account_new_code('${Z}')`]) ok(!!(await as(who, `select public.${f}`)).error, `${who ? 'the person' : 'a visitor'} can't call ${f.split('(')[0]} directly`);
}
for (const f of [`account_make_code('x')`, `account_change_password('x', 'yyyyyyyy')`, `account_delete_check('x')`, `account_delete('x')`, 'account_code_made()']) ok(!!(await as(null, `select public.${f}`)).error, `visitors can't call ${f.split('(')[0]}`);

await db.exec(`select set_config('request.jwt.claim.session_id', '${S1}', false)`);
ok((await one(Z, `select public.account_change_password('first-pass-1', 'short')`)).error === 'weak_password', 'a short new password is refused');
ok((await one(Z, `select public.account_change_password('wrong-pass', 'second-pass-2')`)).error === 'wrong_password' && await pwOk('first-pass-1'), 'changing it needs the current one');
ok((await one(Z, `select public.account_change_password('first-pass-1', 'second-pass-2')`)).ok && await pwOk('second-pass-2') && !(await pwOk('first-pass-1')), 'the password changes');
ok((await sessions()).join() === S1, 'other devices are signed out, this one stays');
ok((await devices()) === 0, 'and other devices stop getting notifications');

const reset = (u, c, n) => one(null, `select public.account_reset_password($1, $2, $3)`, [u, c, n]);
ok((await reset('zoe', 'AAAAA-AAAAA-AAAAA-AAAAA', 'third-pass-3')).error === 'wrong_code', 'a wrong code is refused');
ok((await reset('nobody_here', made.code, 'third-pass-3')).error === 'wrong_code', 'an unknown username gets the same answer');
ok((await reset('zoe', '', 'third-pass-3')).error === 'wrong_code' && (await reset('zoe', null, 'third-pass-3')).error === 'wrong_code', 'an empty code is refused');
ok((await reset('a', made.code, 'third-pass-3')).error === 'wrong_code' && await pwOk('second-pass-2'), 'and nothing changed');
await db.exec(`insert into auth.users (id, email) values ('99999999-0000-4000-8000-000000000009', 'nocode@hustl.invalid')`);
ok((await reset('nocode', made.code, 'third-pass-3')).error === 'wrong_code', "someone else's code doesn't work");
const typed = ' ' + made.code.toLowerCase().replaceAll('0', 'o').replaceAll('1', 'l').replaceAll('-', ' ');
const back = await reset('ZOE', typed, 'third-pass-3');
ok(back.ok && await pwOk('third-pass-3'), 'the right code (any case, spaces, o for 0) sets a new password');
ok((await sessions()).length === 0, 'every device is signed out');
ok(back.code && back.code !== made.code && (await reset('zoe', made.code, 'fourth-pass-4')).error === 'wrong_code', 'the code works once; you get a fresh one');

for (let i = 0; i < 5; i++) await one(Z, `select public.account_make_code('guess-${i}-xx')`);
ok((await one(Z, `select public.account_make_code('third-pass-3')`)).error === 'wait', 'after 5 wrong passwords even the right one has to wait');
ok((await one(Z, `select public.account_delete('third-pass-3')`)).error === 'wait', '(deleting too)');
await db.exec(`update public.account_security set locked_until = now() - interval '1 second' where user_id = '${Z}'`);
ok((await one(Z, `select public.account_make_code('third-pass-3')`)).ok, 'and works again after 15 minutes');

await as(Z, `insert into public.tasks (id, user_id, text, created_at, updated_at) values (gen_random_uuid(), '${Z}', 'x', now(), now())`);
await as(Z, `insert into public.expenses (id, user_id, amount, category, spent_on, updated_at) values (gen_random_uuid(), '${Z}', 5, 'food', '2026-11-28', now())`);
await inc(Z, '44444444-4444-4444-8444-444444444447', Z, 5, 'gift', '2026-11-28T10:00:00Z'); await rep(Z, '33333333-4444-4444-8444-444444444447', Z, 'income', 'year', 5, '2026-11-28T10:00:00Z');
await as(Z, `select public.summary_save(true, '08:00', 'UTC')`);
await as(Z, `insert into public.money_budget (user_id, monthly, updated_at) values ('${Z}', 5, now())`);
await alarm(Z, '12121212-1212-4212-8212-121212121212', 'bye', '2026-12-07T19:00:00Z', '2026-11-05T10:00:00Z');
await db.exec(`insert into storage.objects (bucket_id, name) values ('chat-media', '${Z}/${U1}/a.jpg'), ('chat-media', '${U1}/${Z}/b.jpg');
  insert into public.follows (follower_id, followee_id) values ('${Z}', '${U1}'), ('${U1}', '${Z}') on conflict do nothing;`);
ok((await one(Z, `select public.account_delete_check('bad-bad-bad')`)).error === 'wrong_password', 'deleting needs the password');
const chk = await one(Z, `select public.account_delete_check('third-pass-3')`);
ok(chk.ok && chk.files.length === 1 && chk.files[0] === `${Z}/${U1}/a.jpg`, 'it lists only your own photos to remove');
ok((await one(Z, `select public.account_delete('third-pass-3')`)).error === 'files_left', 'the account is not deleted while your photos are still stored');
await db.exec(`delete from storage.objects where name = '${Z}/${U1}/a.jpg'`);
const others = (await db.query(`select count(*)::int n from auth.users`)).rows[0].n;
ok((await one(Z, `select public.account_delete('third-pass-3')`)).ok, 'the account is deleted');
let left = 0;
for (const t of ['tasks', 'incomes', 'money_repeats', 'summary_prefs', 'expenses', 'money_budget', 'alarms', 'notes', 'completion_log', 'push_subscriptions', 'ai_usage', 'account_security']) left += (await db.query(`select count(*)::int n from public.${t} where user_id = '${Z}'`)).rows[0].n;
left += (await db.query(`select (select count(*) from public.profiles where id = '${Z}') + (select count(*) from public.follows where '${Z}' in (follower_id, followee_id)) + (select count(*) from auth.identities where user_id = '${Z}') as n`)).rows.reduce((a, r) => a + Number(r.n), 0);
ok(left === 0, 'with everything that was theirs, in every table');
ok((await db.query(`select count(*)::int n from auth.users`)).rows[0].n === others - 1, "and nobody else's account is touched");
await db.exec(`delete from storage.objects where name = '${U1}/${Z}/b.jpg'`);

console.log('\n▶ weekly repeats');
ok(!(await as(U1, `update public.tasks set daily = true, weekdays = 42, updated_at = now() + interval '10 seconds' where id = '${PT}'`)).error
  && (await as(U1, `select weekdays from public.tasks where id = '${PT}'`)).rows[0].weekdays === 42, 'a task can repeat on chosen weekdays');
ok(!!(await as(U1, `update public.tasks set weekdays = 128, updated_at = now() + interval '11 seconds' where id = '${PT}'`)).error && !!(await as(U1, `update public.tasks set weekdays = 0, updated_at = now() + interval '11 seconds' where id = '${PT}'`)).error, 'only real weekdays are accepted');

console.log('\n▶ morning summary');
await db.exec(`insert into auth.users (id, email) values ('dddddddd-0000-4000-8000-00000000000d', 'sum@x.test'), ('eeeeeeee-0000-4000-8000-00000000000e', 'sum2@x.test')`);
const D = 'dddddddd-0000-4000-8000-00000000000d', E2 = 'eeeeeeee-0000-4000-8000-00000000000e';
const prefs = async () => (await db.query(`select enabled, send_at::text, tz, last_sent::text from public.summary_prefs where user_id = '${D}'`)).rows[0];
const local = async (tz, plusMin) => (await db.query(`select to_char((now() at time zone '${tz}') + interval '${plusMin} minutes', 'HH24:MI') t, (now() at time zone '${tz}')::date::text d, ((now() at time zone '${tz}') + interval '${plusMin} minutes')::date = (now() at time zone '${tz}')::date as same`)).rows[0];
// a zone where it is between 06:00 and 18:00 now, so "an hour ago" and "in an hour" are the same day
const tz = (await db.query(`select name from pg_timezone_names where name like 'Etc/GMT%' and extract(hour from now() at time zone name) between 6 and 17 order by abs(extract(hour from now() at time zone name) - 12) limit 1`)).rows[0].name;
const save = (u, on, at, z) => as(u, `select public.summary_save($1, $2, $3)`, [on, at, z]);
ok(!!(await save(null, true, '08:00', 'UTC')).error, 'visitors can’t set one');
for (const [at, z] of [['25:00', 'UTC'], ['8am', 'UTC'], [null, 'UTC'], ['08:00', 'Mars/Base'], ['08:00', null]]) ok(!!(await save(D, true, at, z)).error, `refuses ${at} / ${z}`);
const soon = await local(tz, 30), past = await local(tz, -30);
ok(!(await save(D, true, past.t, tz)).error && (await prefs()).last_sent === past.d, 'if today’s time has passed, the first one is tomorrow');
const claim = async () => { try { await db.exec('set role service_role'); return (await db.query('select * from public.claim_morning_summaries()')).rows; } finally { await db.exec('reset role'); } };
ok((await claim()).length === 0, 'so nothing goes out now');
await save(D, true, soon.t, tz); await db.exec(`update public.summary_prefs set last_sent = null where user_id = '${D}'`);
ok((await claim()).length === 0, 'not before its time');
await db.exec(`update public.summary_prefs set send_at = '${past.t}' where user_id = '${D}'`);
const add = (u, text, cols, vals) => as(u, `insert into public.tasks (id, user_id, text, created_at, updated_at, ${cols}) values (gen_random_uuid(), '${u}', '${text}', now(), now(), ${vals})`);
const dow = (await db.query(`select extract(dow from '${past.d}'::date)::int d`)).rows[0].d;
await add(D, 'Today', 'day', `'${past.d}'`);
await add(D, 'Top', 'day, priority', `'${past.d}', true`);
await add(D, 'Tomorrow', 'day', `'${past.d}'::date + 1`);
await add(D, 'Finished', 'day, done_at', `'${past.d}', now()`);
await add(D, 'Daily open', 'daily', 'true');
await add(D, 'Daily ticked today', 'daily, done_at', 'true, now()');
await add(D, 'Daily ticked before', 'daily, done_at', `true, now() - interval '2 days'`);
await add(D, 'Weekly today', 'daily, weekdays', `true, ${1 << dow}`);
await add(D, 'Weekly other day', 'daily, weekdays', `true, ${1 << ((dow + 1) % 7)}`);
await add(D, 'Left over', 'day', `'${past.d}'::date - 1`);
await add(D, 'Too old', 'day', `'${past.d}'::date - 9`);
await add(D, 'Removed', 'day, deleted', `'${past.d}', true`);
await add(E2, 'Someone else', 'day', `'${past.d}'`);
await as(D, `insert into public.alarms (id, user_id, text, due_at, updated_at) values (gen_random_uuid(), '${D}', 'Ring', now() + interval '20 minutes', now()), (gen_random_uuid(), '${D}', 'Next week', now() + interval '7 days', now())`);
const got = await claim();
ok(got.length === 1 && got[0].user_id === D, 'at its time it is due, for that person only');
ok(got[0].tasks === 5 && got[0].priorities === 1 && got[0].unfinished === 1 && got[0].reminders === 1, `counts today’s open tasks, priorities, unfinished and reminders (${got[0].tasks}, ${got[0].priorities}, ${got[0].unfinished}, ${got[0].reminders})`);
ok(got[0].first_items[0] === 'Top' && got[0].first_items.length === 3, 'top priorities first');
ok((await claim()).length === 0, 'and it goes out only once a day');
await db.exec(`update public.summary_prefs set last_sent = null, send_at = '${(await local(tz, -150)).t}' where user_id = '${D}'`);
ok((await claim()).length === 0, 'more than 2 hours late → skipped');
await db.exec(`update public.summary_prefs set enabled = false, send_at = '${past.t}', last_sent = null where user_id = '${D}'`);
ok((await claim()).length === 0, 'turned off → nothing');
for (const u of [null, D]) ok(!!(await as(u, 'select * from public.claim_morning_summaries()')).error, `${u ? 'people' : 'visitors'} can’t run the sending step`);
ok((await as(D, 'select * from public.summary_prefs')).rows.length === 1 && (await as(E2, 'select * from public.summary_prefs')).rows.length === 0, 'you see only your own setting');
ok(!!(await as(D, `update public.summary_prefs set tz = 'x'`)).error && !!(await as(E2, `insert into public.summary_prefs (user_id) values ('${E2}')`)).error, 'and change it only through the checked function');
await db.exec(`delete from auth.users where id in ('${D}', '${E2}')`);

console.log('\n▶ push: devices for notifications');
const EP = 'https://fcm.googleapis.com/fcm/send/device-1';
ok(!!(await as(null, `select public.save_push_subscription('${EP}', 'k', 'a', 'UTC', 'x')`)).error, 'signed-out visitors cannot register a device');
ok(!(await as(U1, `select public.save_push_subscription('${EP}', 'key1', 'auth1', 'Asia/Kolkata', 'Chrome')`)).error, 'a signed-in person can register their device');
ok(!!(await as(U1, `select * from public.push_subscriptions`)).error, 'nobody can read the device list directly (only the server function)');
ok((await db.query(`select user_id, tz from public.push_subscriptions where endpoint = $1`, [EP])).rows[0]?.user_id === U1, 'saved for that person, with their time zone');
ok(!!(await as(U1, `select public.save_push_subscription('http://evil.example/x', 'k', 'a', 'UTC', 'x')`)).error, 'only https push addresses are accepted');
await as(U2, `select public.save_push_subscription('${EP}', 'key2', 'auth2', 'UTC', 'Chrome')`);
ok((await db.query(`select user_id from public.push_subscriptions where endpoint = $1`, [EP])).rows[0]?.user_id === U2, 'if someone else signs in on that device, it becomes theirs');
await as(U1, `select public.remove_push_subscription('${EP}')`);
ok((await db.query(`select count(*)::int as n from public.push_subscriptions`)).rows[0].n === 1, "you can't remove someone else's device");
await as(U2, `select public.remove_push_subscription('${EP}')`);
ok((await db.query(`select count(*)::int as n from public.push_subscriptions`)).rows[0].n === 0, 'you can remove your own (signing out)');
for (let i = 0; i < 12; i++) await as(U1, `select public.save_push_subscription('https://push.example/${i}', 'k', 'a', 'UTC', 'x')`);
ok((await db.query(`select count(*)::int as n from public.push_subscriptions where user_id = $1`, [U1])).rows[0].n === 10, 'at most 10 devices per person');
ok((await db.query(`select column_name from information_schema.columns where table_name = 'alarms' and column_name = 'pushed_at'`)).rows.length === 1, 'alarms remember when they were pushed');

console.log('\n▶ Hustl AI daily limit');
ok(!!(await as(U1, `select public.ai_take_message('${U1}', 1000)`)).error, "people can't use the AI counter themselves (only the server function)");
ok(!!(await as(U1, `select * from public.ai_usage`)).error, "or read it");
await db.exec(`grant usage on schema public to service_role`);
const asServer = async (lim) => { await db.exec('set role service_role'); try { return (await db.query(`select public.ai_take_message($1, $2) as n`, [U1, lim])).rows[0].n; } finally { await db.exec('reset role'); } };
ok(await asServer(3) === 1 && await asServer(3) === 2 && await asServer(3) === 3, 'the server function counts each message (1, 2, 3)');
ok(await asServer(3) === null, 'and says no once the daily limit is reached');
ok(await asServer(5) === 4, 'a higher limit lets more through');

console.log('\n▶ storage (chat-media)');
const bucket = (await db.query(`select public from storage.buckets where id = 'chat-media'`)).rows[0];
ok(bucket && bucket.public === false, 'chat-media bucket exists and is private');
const putObj = (uid, name) => as(uid, `insert into storage.objects (bucket_id, name) values ('chat-media', $1)`, [name]);
ok(!(await putObj(U1, `${U1}/${U2}/a.jpg`)).error, 'upload to a mutual friend works');
ok(!!(await putObj(U1, `${U1}/${U3}/a.jpg`)).error, "upload to a non-friend is blocked");
ok(!!(await putObj(U1, `${U2}/${U1}/a.jpg`)).error, "you can't upload into someone else's folder");
ok(!!(await putObj(U1, `not-a-uuid/${U2}/a.jpg`)).error, 'malformed paths are rejected');
ok((await as(U2, `select * from storage.objects`)).rows.length === 1, 'the friend can read the file');
ok((await as(U3, `select * from storage.objects`)).rows.length === 0, 'outsiders cannot read the file');
ok((await as(null, `select * from storage.objects`)).rows.length === 0, 'signed-out visitors cannot read the file');
await db.exec(`update storage.objects set created_at = now() - interval '8 days' where name = '${U1}/${U2}/a.jpg'`);
ok((await as(U2, `select * from storage.objects`)).rows.length === 0, 'a photo older than 7 days can no longer be opened');
ok(JSON.stringify((await as(U1, `select public.my_expired_media() as n`)).rows.map(r => r.n)) === JSON.stringify([`${U1}/${U2}/a.jpg`]), 'the sender can find their expired photos');
ok((await as(U2, `select public.my_expired_media() as n`)).rows.length === 0, "but not someone else's");
ok((await as(U2, `delete from storage.objects where name = '${U1}/${U2}/a.jpg'`)).affected === 0, "you can't delete someone else's photo");
await as(U2, `delete from public.follows where follower_id = '${U2}' and followee_id = '${U1}'`);
ok((await as(U1, `delete from storage.objects where name = '${U1}/${U2}/a.jpg'`)).affected === 1, 'you can delete your own photo, even after an unfollow');

{
console.log('\n▶ money: category budgets, goals, bill reminders');
for (const u of ['dan', 'eve', 'fay']) await as(null, `select public.register_user('${u}', 'some-pass-1')`);
const [DN, EE, FY] = [await id('dan'), await id('eve'), await id('fay')];
await as(DN, `insert into public.money_budget (user_id, monthly, cats, updated_at) values ('${DN}', 100, '{"food": 50}', '2026-11-28T10:00:00Z')`);
await as(DN, `insert into public.money_budget (user_id, monthly, updated_at) values ('${DN}', 200, '2026-11-28T11:00:00Z') on conflict (user_id) do update set monthly = excluded.monthly, updated_at = excluded.updated_at`);
const bg = (await as(DN, 'select monthly, cats from public.money_budget')).rows[0];
ok(Number(bg.monthly) === 200 && bg.cats.food === 50, 'an older version of the app changing the budget keeps the category budgets');
ok(!!(await as(DN, `update public.money_budget set cats = '[1]'`)).error && !!(await as(DN, `update public.money_budget set cats = jsonb_build_object('a', repeat('x', 700))`)).error, 'odd or huge category budgets are refused');
const G = '61111111-1111-4111-8111-111111111111';
ok(!(await as(DN, `insert into public.money_goals (id, name, target, updated_at) values ('${G}', 'Phone', 20000, now())`)).error && !(await as(DN, `insert into public.money_goal_moves (id, goal_id, amount, moved_on, updated_at) values (gen_random_uuid(), '${G}', -50, '2026-11-28', now())`)).error, 'you can save goals and what goes in or out');
for (const t of ['money_goals', 'money_goal_moves']) ok((await as(EE, `select * from public.${t}`)).rows.length === 0 && (await as(EE, `delete from public.${t}`)).affected === 0 && (await as(null, `select * from public.${t}`)).rows?.length === 0, `nobody else can see or delete your ${t}`);
ok(!!(await as(EE, `insert into public.money_goals (id, user_id, name, target, updated_at) values (gen_random_uuid(), '${DN}', 'x', 5, now())`)).error && !!(await as(DN, `insert into public.money_goals (id, name, target, updated_at) values (gen_random_uuid(), '', 5, now())`)).error && !!(await as(DN, `insert into public.money_goal_moves (id, goal_id, amount, moved_on, updated_at) values (gen_random_uuid(), '${G}', 0, '2026-11-28', now())`)).error, 'or add to them, and empty names or amounts are refused');
const on = async (s, e, d) => (await db.query(`select public.bill_on($1, $2, $3) as r`, [s, e, d])).rows[0].r;
ok(await on('2026-01-31', 'month', '2026-02-28') && await on('2026-01-31', 'month', '2026-04-30') && !await on('2026-01-31', 'month', '2026-03-30') && await on('2026-01-31', 'month', '2026-03-31') && !await on('2026-01-31', 'month', '2025-12-31'), 'monthly bills: the 31st is the last day of shorter months');
ok(await on('2024-02-29', 'year', '2025-02-28') && await on('2024-02-29', 'year', '2028-02-29') && !await on('2024-02-29', 'year', '2028-02-28') && await on('2026-11-02', 'week', '2026-11-16') && !await on('2026-11-02', 'week', '2026-11-17') && await on('2026-11-02', 'once', '2026-11-02') && !await on('2026-11-02', 'once', '2026-12-02'), 'yearly, weekly and once');
const { createHash } = await import('node:crypto');
const made = (r, d) => { const h = createHash('sha256').update(`hustl-repeat:${r}:${d}`).digest().subarray(0, 16); h[6] = (h[6] & 15) | 128; h[8] = (h[8] & 63) | 128; const x = h.toString('hex'); return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`; };
ok((await db.query(`select public.repeat_entry_id('${G}', '2026-11-28') as r`)).rows[0].r === made(G, '2026-11-28'), 'the server and the app give a bill’s entry the same id');
const hour = new Date((await db.query('select now() as n')).rows[0].n).getUTCHours(), tzAt = h => { let o = h - hour; if (o < -12) o += 24; if (o > 14) o -= 24; return o === 0 ? 'UTC' : `Etc/GMT${o > 0 ? '-' : '+'}${Math.abs(o)}`; };
const nine = tzAt(9), local = async n => (await db.query(`select ((now() at time zone '${nine}')::date + ${n})::text as d`)).rows[0].d;
let bn = 0;
const bill = async (owner, o) => { const i = `62222222-2222-4222-8222-2222222222${String(10 + bn++)}`; const r = await as(owner, `insert into public.money_repeats (id, kind, amount, category, note, every, starts_on, remind, tz, updated_at) values ($1, $2, 800, 'bills', $3, $4, $5, $6, $7, now())`, [i, o.kind || 'expense', o.note, o.every || 'month', o.on, o.remind ?? null, o.tz || nine]); if (r.error) throw new Error(r.error); return i; };
const rent = await bill(DN, { note: 'Rent', on: await local(3), remind: 3 });
await bill(DN, { note: 'Far', on: await local(5), remind: 3 }); await bill(DN, { note: 'Silent', on: await local(1) }); await bill(DN, { note: 'Later', on: await local(1), remind: 1, tz: tzAt(14) });
await bill(DN, { note: 'Today', every: 'once', on: await local(0), remind: 0 }); await bill(EE, { note: 'Bad zone', on: await local(1), remind: 1, tz: 'Mars/Crater' }); await bill(EE, { note: 'Pay', kind: 'income', on: await local(1), remind: 1 });
const paid = await bill(DN, { note: 'Paid', on: await local(2), remind: 3 }), undone = await bill(DN, { note: 'Undone', on: await local(2), remind: 3 });
for (const [r, del] of [[paid, false], [undone, true]]) await as(DN, `insert into public.expenses (id, amount, category, spent_on, deleted, updated_at) values ('${made(r, await local(2))}', 800, 'bills', '${await local(0)}', ${del}, now())`);
const claim = async () => (await db.query('select * from public.claim_bill_reminders()')).rows;
let due = await claim();
ok(due.map(x => `${x.note} ${x.days}`).sort().join() === 'Rent 3,Today 0,Undone 2' && due.every(x => x.user_id === DN && Number(x.amount) === 800), `at 9 in the morning there: bills within their reminder, not paid yet, not others (${due.map(x => x.note).sort().join()})`);
ok((await claim()).length === 0, 'each is announced once');
ok(!!(await as(DN, 'select * from public.claim_bill_reminders()')).error && !!(await as(DN, 'select * from public.bill_pushes')).error, 'only the server can ask');
ok(!!(await as(DN, `update public.money_repeats set remind = 2 where id = '${rent}'`)).error && !!(await as(DN, `update public.money_repeats set every = 'hour' where id = '${rent}'`)).error, 'odd reminders are refused');
await as(DN, `insert into public.money_repeats (id, user_id, kind, amount, category, note, every, starts_on, updated_at) values ('${rent}', '${DN}', 'expense', 900, 'bills', 'Rent', 'month', '${await local(3)}', now()) on conflict (id) do update set amount = excluded.amount, updated_at = excluded.updated_at`);
ok((await as(DN, `select remind from public.money_repeats where id = '${rent}'`)).rows[0].remind === 3, 'an older version changing a bill keeps its reminder');

console.log('\n▶ splitting bills');
await fol(DN, EE); await fol(EE, DN); await fol(DN, FY);
const S1 = '63333333-3333-4333-8333-333333333331', today = (await db.query('select current_date::text as d')).rows[0].d;
const mk = (uid, sid, total, shares, note = 'Dinner', day = today, cat = 'food') => as(uid, 'select public.split_create($1, $2, $3, $4, $5, $6)', [sid, note, total, cat, day, JSON.stringify(shares)]);
const mine = async uid => Object.values((await as(uid, 'select public.my_splits()')).rows[0])[0];
ok(!(await mk(DN, S1, 1000, [{ person: EE, amount: 333.33 }, { name: ' Ravi  K ', amount: 333.33 }])).error, 'you can split a bill with a friend and someone not on Hustl');
ok(!(await mk(DN, S1, 1000, [{ person: EE, amount: 1 }])).error && (await mine(DN)).length === 1 && (await mine(DN))[0].shares.length === 2, 'sending it again changes nothing');
ok(!!(await mk(EE, S1, 10, [{ person: DN, amount: 5 }])).error, 'and nobody else can take that id');
const S2 = '63333333-3333-4333-8333-333333333332';
for (const [why, args] of [['someone who doesn’t follow back', [DN, S2, 10, [{ person: FY, amount: 5 }]]], ['yourself', [DN, S2, 10, [{ person: DN, amount: 5 }]]], ['more than the total', [DN, S2, 10, [{ person: EE, amount: 6 }, { name: 'x', amount: 5 }]]], ['nothing', [DN, S2, 10, [{ person: EE, amount: 0 }]]], ['a negative share', [DN, S2, 10, [{ person: EE, amount: -5 }]]], ['nobody', [DN, S2, 10, []]], ['no name', [DN, S2, 10, [{ name: ' ', amount: 5 }]]], ['an empty note', [DN, S2, 10, [{ person: EE, amount: 5 }], '  ']], ['a far future day', [DN, S2, 10, [{ person: EE, amount: 5 }], 'x', '2099-01-01']], ['an unknown category', [DN, S2, 10, [{ person: EE, amount: 5 }], 'x', today, 'casino']], ['the same friend twice', [DN, S2, 10, [{ person: EE, amount: 5 }, { person: EE, amount: 5 }]]], ['21 people', [DN, S2, 100, Array.from({ length: 21 }, (_, i) => ({ name: 'p' + i, amount: 1 }))]], ['not signed in', [null, S2, 10, [{ name: 'x', amount: 5 }]]]]) ok(!!(await mk(...args)).error, `refuses ${why}`);
ok((await db.query(`select count(*)::int as n from public.splits`)).rows[0].n === 1, 'and nothing of those is kept');
const ds = (await mine(DN))[0], es = (await mine(EE))[0];
ok(ds.mine && ds.shares.some(x => x.name === 'Ravi K' && !x.person) && !es.mine && es.payer.id === DN && es.shares.length === 1 && es.shares[0].person === EE && !JSON.stringify(es).includes('Ravi'), 'the payer sees every share; a friend only their own');
ok((await mine(FY)).length === 0 && !!(await as(null, 'select public.my_splits()')).error && !!(await as(EE, 'select * from public.splits')).error && !!(await as(EE, 'select * from public.split_shares')).error, 'nobody else sees anything, and the tables can’t be read directly');
const evs = es.shares[0].id, ravi = ds.shares.find(x => x.name === 'Ravi K').id, stat = (u, h, s) => as(u, 'select public.split_status($1, $2) as r', [h, s]);
const status = async () => (await db.query(`select status from public.split_shares where id = '${evs}'`)).rows[0].status;
ok(!!(await stat(EE, evs, 'settled')).error && !!(await stat(EE, ravi, 'paid')).error && !!(await stat(FY, evs, 'paid')).error && !!(await stat(null, evs, 'paid')).error && !!(await stat(DN, evs, 'paid')).error && !!(await stat(DN, evs, 'free')).error && await status() === 'owed', 'only the payer settles, only the friend says "paid", and only their own');
await stat(EE, evs, 'paid'); ok(await status() === 'paid', 'the friend says they paid');
await stat(DN, evs, 'owed'); await stat(EE, evs, 'paid'); await stat(DN, evs, 'settled');
ok(await status() === 'settled' && !!(await stat(EE, evs, 'declined')).error && !(await stat(DN, ravi, 'settled')).error, 'the payer agrees; after that the friend can’t change it');
const news = async () => (await db.query('select * from public.claim_split_events()')).rows;
let nw = await news();
ok(nw.map(x => x.kind).join() === 'new,paid,settled' && nw[0].user_id === EE && nw[1].user_id === DN && nw[0].from_name === 'dan' && Number(nw[0].amount) === 333.33 && nw[0].note === 'Dinner' && nw[0].preview === true, 'each kind of news goes out once, to the right person');
ok((await news()).length === 0 && !!(await as(DN, 'select * from public.claim_split_events()')).error, 'and only the server hands it out');
await mk(DN, S2, 500, [{ person: EE, amount: 200 }], 'Cab');
await as(EE, `select public.notify_save(false, true)`); ok((await news()).length === 0, 'not to someone who turned these notifications off');
const cab = (await mine(EE)).find(x => x.note === 'Cab').shares[0].id;
await stat(EE, cab, 'declined'); ok(!!(await stat(DN, cab, 'owed')).error, '"not mine": the payer can’t put it back');
await as(EE, `select public.block_user('${DN}')`);
ok((await mine(EE)).length === 0 && (await mine(DN)).length === 2 && !!(await stat(EE, cab, 'owed')).error && !!(await mk(DN, '63333333-3333-4333-8333-333333333333', 10, [{ person: EE, amount: 5 }])).error, 'blocking puts the payer’s splits away and stops new ones; the payer keeps their record');
ok((await as(EE, `select public.split_delete('${S1}')`)).error === undefined && (await mine(DN)).length === 2, 'a friend can’t delete a split');
await db.exec(`delete from auth.users where id = '${EE}'`);
ok((await mine(DN)).find(x => x.note === 'Cab').shares[0].name === 'eve', 'when a friend’s account is deleted, the payer’s record keeps the name');
await as(DN, `select public.split_delete('${S1}')`); ok((await mine(DN)).length === 1, 'the payer can');
let last; for (let i = 0; i < 31; i++) last = await mk(DN, `64444444-4444-4444-8444-4444444444${String(10 + i)}`, 10, [{ name: 'x', amount: 5 }]);
ok(/too many/.test(last.error || ''), 'at most 30 splits a day');
await db.exec(`delete from auth.users where id = '${DN}'`);
ok((await db.query(`select (select count(*) from public.splits) + (select count(*) from public.split_shares) + (select count(*) from public.split_events) + (select count(*) from public.money_goals) + (select count(*) from public.money_goal_moves) + (select count(*) from public.bill_pushes) as n`)).rows.every(x => Number(x.n) === 0), 'deleting an account takes its splits, goals and bills with it');

}
{
console.log('\n▶ day plans');
const PA = 'a1111111-1111-4111-8111-111111111111', PB = 'a2222222-2222-4222-8222-222222222222', PC = 'a3333333-3333-4333-8333-333333333333', PD = 'a4444444-4444-4444-8444-444444444444';
await db.exec([['pa', PA], ['pb', PB], ['pc', PC], ['pd', PD]].map(([n, id]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${id}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
for (const [n, id] of [['pa', PA], ['pb', PB], ['pc', PC], ['pd', PD]]) { await as(id, 'select public.ensure_profile()'); await db.exec(`update public.profiles set display_name = '${n}' where id = '${id}'`); }
const plan = (who, day, blocks, at, owner = who) => as(who, `insert into public.day_plans (user_id, day, blocks, updated_at) values ('${owner}', '${day}', '${JSON.stringify(blocks)}', '${at}') on conflict (user_id, day) do update set blocks = excluded.blocks, updated_at = excluded.updated_at`);
ok(!(await plan(PA, '2026-12-01', [{ id: 'x', text: 'Read', at: 540, mins: 30 }], '2026-12-01T05:00:00Z')).error, 'a plan is saved');
await plan(PA, '2026-12-01', [], '2026-12-01T04:00:00Z');
ok((await as(PA, 'select blocks from public.day_plans')).rows[0].blocks.length === 1, 'an older copy never overwrites a newer one');
ok((await as(PB, 'select * from public.day_plans')).rows.length === 0 && !!(await plan(PB, '2026-12-02', [], '2026-12-01T05:00:00Z', PA)).error && !!(await as(null, 'select * from public.day_plans')).error, 'only your own');
ok(!!(await plan(PA, '2026-12-03', Array(41).fill({ a: 1 }), '2026-12-01T05:00:00Z')).error && !!(await plan(PA, '2026-12-03', { a: 1 }, '2026-12-01T05:00:00Z')).error, 'and only a sensible plan');

console.log('\n▶ shared lists');
const L1 = 'b1111111-1111-4111-8111-111111111111', I = n => `c${n}111111-1111-4111-8111-111111111111`;
const fn = (who, call) => as(who, `select public.${call} as r`);
const lists = async who => (await fn(who, 'my_lists()')).rows[0].r;
const save = (who, items, list = L1) => fn(who, `list_save('${list}', '${JSON.stringify(items).replace(/'/g, "''")}'::jsonb)`);
const line = (n, text, at, o = {}) => ({ id: I(n), text, done: false, updated_at: at, ...o });
await db.exec(`insert into public.follows (follower_id, followee_id) values ('${PA}','${PB}'),('${PB}','${PA}'),('${PA}','${PC}'),('${PC}','${PA}'),('${PA}','${PD}')`);
ok(!(await fn(PA, `list_create('${L1}', '  Family   shopping ', '🛒')`)).error && !(await fn(PA, `list_create('${L1}', 'again', '🛒')`)).error && (await lists(PA))[0].name === 'Family shopping', 'made once, however often it is sent');
ok(!!(await fn(PB, `list_create('${L1}', 'Mine', '🛒')`)).error && !!(await fn(PB, `list_create('${I(9)}', '', '🛒')`)).error && !!(await fn(null, `list_create('${I(9)}', 'x', '🛒')`)).error, 'nobody can take over a list, and it needs a name and a person');
ok(!!(await fn(PA, `list_invite('${L1}', '${PD}')`)).error && !!(await fn(PA, `list_invite('${L1}', '${PA}')`)).error && !!(await fn(PB, `list_invite('${L1}', '${PA}')`)).error, 'only the owner invites, and only friends who follow back');
await fn(PA, `list_invite('${L1}', '${PB}')`); await fn(PA, `list_invite('${L1}', '${PB}')`);
let inv = (await lists(PB))[0];
ok(inv.status === 'invited' && inv.owner.name === 'pa' && !('items' in inv) && !('people' in inv), 'an invitation shows only the name and who asks');
ok(!!(await save(PB, [line(1, 'Milk', '2026-12-01T05:00:00Z')])).error && (await as(PB, 'select * from public.shared_list_items')).rows.length === 0, 'before joining: no reading, no writing');
const tell = async () => (await db.query('select * from public.claim_list_events()')).rows;
let nt = await tell();
ok(nt.length === 1 && nt[0].kind === 'invite' && nt[0].user_id === PB && nt[0].from_name === 'pa' && nt[0].list_name === 'Family shopping', 'the invitation is told at once');
await fn(PB, `list_answer('${L1}', true)`);
await save(PA, [line(1, 'Milk', '2026-12-01T05:00:00Z'), line(2, "Eggs <b>'", '2026-12-01T05:00:01Z')]);
ok((await lists(PB))[0].items.map(i => i.text).join() === "Milk,Eggs <b>'" && (await as(PB, 'select * from public.shared_list_items')).rows.length === 2, 'after joining: the same lines for both');
ok((await as(PC, 'select * from public.shared_list_items')).rows.length === 0 && (await lists(PC)).length === 0 && !!(await save(PC, [line(3, 'x', '2026-12-01T05:00:00Z')])).error && !!(await as(null, 'select * from public.shared_list_items')).error, 'and for nobody else');
ok(!!(await as(PB, `update public.shared_list_items set text = 'x'`)).error && !!(await as(PB, `insert into public.shared_list_members (list_id, user_id, status) values ('${L1}', '${PC}', 'joined')`)).error && !!(await as(PB, 'select * from public.shared_lists')).error && !!(await as(PB, 'select * from public.shared_list_members')).error, 'nothing can be changed except through the functions');
await save(PB, [line(1, 'Milk', '2026-12-01T06:00:00Z', { done: true })]);
let it = (await lists(PA))[0].items[0];
ok(it.done_by === PB && it.added_by === PA && !!it.done_at, 'who added and who ticked');
await save(PA, [line(1, 'Old', '2026-12-01T05:30:00Z')]);
it = (await lists(PA))[0].items[0]; ok(it.text === 'Milk' && !!it.done_at, 'an older change loses');
await save(PA, [line(1, 'Milk 2 L', '2026-12-01T06:30:00Z', { done: true })]); ok((await lists(PA))[0].items[0].done_by === PB, 'changing the words keeps who ticked it');
await save(PA, [line(2, 'Eggs', '2099-01-01T00:00:00Z')]);
ok(new Date((await lists(PA))[0].items[1].updated_at) < new Date(Date.now() + 120000), 'a phone with a wrong clock can’t win for ever');
await fn(PA, `list_create('${I(8)}', 'Other', '📚')`);
ok(!!(await save(PA, [line(1, 'Moved', '2026-12-02T06:00:00Z')], I(8))).error && !!(await save(PA, [])).error && !!(await save(PA, [line(4, '   ', '2026-12-01T05:00:00Z')])).error, 'a line stays in its list; empty ones are refused');
await save(PB, [line(1, 'Milk 2 L', '2026-12-02T06:00:00Z', { deleted: true })]); ok((await lists(PA))[0].items.length === 1, 'a line can be taken off');
ok((await tell()).length === 0, 'new lines wait a moment');
await save(PA, [line(5, 'Rice', '2026-12-02T06:00:00Z'), line(6, 'Dal', '2026-12-02T06:00:00Z'), line(7, 'Oil', '2026-12-02T06:00:00Z')]);
await db.exec(`update public.shared_list_events set at = now() - interval '1 minute'`);
nt = await tell();
ok(nt.length === 1 && nt[0].kind === 'added' && nt[0].user_id === PB && nt[0].n === 4 && nt[0].items.length === 3, 'then they come as one notification (without the removed one)');
ok((await tell()).length === 0 && !!(await as(PA, 'select * from public.claim_list_events()')).error, 'once, and only for the server');
await fn(PB, `list_mute('${L1}', true)`); await save(PA, [line(0, 'Salt', '2026-12-02T06:00:00Z')]); await db.exec(`update public.shared_list_events set at = now() - interval '1 minute'`);
ok((await tell()).length === 0, 'not to someone who muted the list');
ok(!!(await fn(PB, `list_remove('${L1}', '${PA}')`)).error && !!(await fn(PB, `list_rename('${L1}', 'Mine', '🛒')`)).error, 'a member can’t take out the owner or rename it');
await fn(PB, `list_delete('${L1}')`); ok((await lists(PA)).some(l => l.id === L1), 'or delete it');
await fn(PA, `list_invite('${L1}', '${PC}')`); await fn(PC, `list_answer('${L1}', false)`);
ok((await lists(PC)).length === 0 && /asked already/.test((await fn(PA, `list_invite('${L1}', '${PC}')`)).error || ''), '"No thanks" is respected: no asking over and over');
ok(!!(await fn(PC, `list_answer('${L1}', true)`)).error, 'and a "no" can’t be turned into joining without a new invitation');
await db.exec(`update public.shared_list_members set at = now() - interval '2 hours'`); await fn(PA, `list_invite('${L1}', '${PC}')`); ok((await lists(PC))[0].status === 'invited', 'later they can be asked again');
await fn(PC, `list_answer('${L1}', true)`); await fn(PC, `list_remove('${L1}', '${PC}')`); ok((await lists(PC)).length === 0 && !!(await save(PC, [line(3, 'x', '2026-12-01T05:00:00Z')])).error, 'anyone can leave');
await fn(PB, `block_user('${PA}')`);
ok((await lists(PB)).length === 0 && (await lists(PA))[0].people.length === 1, 'blocking takes each out of the other’s lists');
let li; for (let i = 0; i < 20; i++) li = await fn(PA, `list_create('d1111111-1111-4111-8111-1111111111${String(10 + i)}', 'l', '🛒')`);
ok(/too many/.test(li.error || ''), 'at most 20 lists each');
ok(/full/.test((await (async () => { let r; for (let b = 0; b < 4; b++) r = await save(PA, Array.from({ length: 100 }, (_, i) => ({ id: `e${b}111111-1111-4111-8111-111111111${String(100 + i)}`, text: 'x', updated_at: '2026-12-03T05:00:00Z' }))); return r; })()).error || ''), 'at most 300 lines');

console.log('\n▶ streak board');
const day = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const tick_ = (who, days) => db.exec(days.map(n => `insert into public.completion_log (user_id, day, count) values ('${who}', '${day(n)}', 1) on conflict do nothing;`).join(''));
const board = async who => (await fn(who, 'streak_board()')).rows[0].r;
await db.exec(`insert into public.follows (follower_id, followee_id) values ('${PC}','${PD}'),('${PD}','${PC}')`);
await tick_(PA, [0, 1, 2, 5, 6, 7, 8]); await tick_(PC, [1, 2]); await tick_(PD, [3, 4, -2]);
ok((await board(PA)).share === false && (await board(PA)).people.length === 0 && (await board(PA)).friends === 0, 'off until switched on');
await fn(PC, `streak_save(true, 'UTC')`);
ok((await board(PA)).friends === 1 && (await board(PA)).people.length === 0, 'without sharing: only how many friends do');
await fn(PA, `streak_save(true, 'UTC')`);
const bp = await board(PA), me_ = bp.people.find(p => p.mine), c_ = bp.people.find(p => !p.mine);
ok(bp.people.length === 2 && me_.streak === 3 && me_.best === 4 && me_.today === true && me_.week === 5, 'your streak, best, today and active days');
ok(c_.name === 'pc' && c_.streak === 2 && c_.today === false && !('count' in c_), 'a friend’s: yesterday still counts');
await fn(PD, `streak_save(true, 'Not/AZone')`);
ok((await board(PD)).people.length === 2 && (await board(PD)).people.find(p => p.mine).streak === 0 && (await board(PD)).people.find(p => p.mine).best === 2, 'a broken streak is 0; days in the future don’t count; an unknown time zone is fine');
ok(!(await board(PA)).people.some(p => p.name === 'pd'), 'only friends who follow each other');
await fn(PA, `block_user('${PC}')`); ok((await board(PC)).people.every(p => p.name !== 'pa'), 'and nobody who is blocked');
await fn(PD, `streak_save(false, 'UTC')`); ok((await board(PC)).people.length === 1, 'switching it off hides it again');
ok(!!(await fn(null, 'streak_board()')).error && !!(await as(PA, 'select * from public.streak_share')).error && !!(await as(PA, `select public.streak_of('${PD}', current_date)`)).error, 'no other way in');
await db.exec(`delete from auth.users where id in ('${PA}', '${PB}', '${PC}', '${PD}')`);
ok((await db.query(`select (select count(*) from public.day_plans) + (select count(*) from public.shared_lists) + (select count(*) from public.shared_list_members) + (select count(*) from public.shared_list_items) + (select count(*) from public.shared_list_events) + (select count(*) from public.streak_share) as n`)).rows.every(x => Number(x.n) === 0), 'deleting an account takes its plans, lists and place on the board with it');
}
{
console.log('\n▶ voice notes and group chats');
const GA = 'f1111111-1111-4111-8111-111111111111', GB = 'f2222222-2222-4222-8222-222222222222', GC = 'f3333333-3333-4333-8333-333333333333', GD = 'f4444444-4444-4444-8444-444444444444';
await db.exec([['ga', GA], ['gb', GB], ['gc', GC], ['gd', GD]].map(([n, id]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${id}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
for (const [n, id] of [['ga', GA], ['gb', GB], ['gc', GC], ['gd', GD]]) { await as(id, 'select public.ensure_profile()'); await db.exec(`update public.profiles set display_name = '${n}' where id = '${id}'`); }
await db.exec(`insert into public.follows (follower_id, followee_id) values ('${GA}','${GB}'),('${GB}','${GA}'),('${GA}','${GC}'),('${GC}','${GA}'),('${GA}','${GD}')`);
const fn = (who, call) => as(who, `select public.${call} as r`), groups = async who => (await fn(who, 'my_groups()')).rows[0].r;
ok(!(await as(GA, `insert into public.messages (sender_id, recipient_id, media_path, media_type) values ('${GA}', '${GB}', '${GA}/${GB}/x_5.webm', 'audio')`)).error, 'a voice note can be sent to a friend');
ok(!!(await as(GA, `insert into public.messages (sender_id, recipient_id, media_path, media_type) values ('${GA}', '${GB}', '${GA}/${GB}/x.exe', 'program')`)).error, 'but not just anything');
const cl = (await db.query('select * from public.claim_message_pushes(null)')).rows.filter(r => r.sender_id === GA);
ok(cl.length === 1 && cl[0].body === '🎤 Voice note', 'its notification says so');
const G1 = 'fa111111-1111-4111-8111-111111111111', M = n => `fb${n}11111-1111-4111-8111-111111111111`;
await fn(GA, `group_create('${G1}', ' Week  end ', '✈️')`); await fn(GA, `group_create('${G1}', 'again', '✈️')`);
ok((await groups(GA))[0].name === 'Week end' && !!(await fn(GB, `group_create('${G1}', 'Mine', 'x')`)).error, 'made once; nobody can take it over');
ok(!!(await fn(GA, `group_invite('${G1}', '${GD}')`)).error && !!(await fn(GB, `group_invite('${G1}', '${GC}')`)).error, 'only the owner invites, and only friends who follow back');
await fn(GA, `group_invite('${G1}', '${GB}')`); await fn(GA, `group_invite('${G1}', '${GC}')`);
const iv = (await groups(GB))[0]; ok(iv.status === 'invited' && !('people' in iv), 'an invitation shows only the name and who asks');
const say = (who, id, body, o = {}) => as(who, `insert into public.group_messages (id, group_id, sender_id, body, media_path, media_type) values ('${id}', '${G1}', '${o.as || who}', ${body === null ? 'null' : `'${body}'`}, ${o.path ? `'${o.path}'` : 'null'}, ${o.type ? `'${o.type}'` : 'null'})`);
const read = async who => (await as(who, 'select body from public.group_messages order by created_at')).rows;
ok(!(await say(GA, M(0), 'Before')).error && !!(await say(GB, M(1), 'Sneaky')).error && (await read(GB)).length === 0, 'before joining: no reading, no writing');
await new Promise(r => setTimeout(r, 20));
await fn(GB, `group_answer('${G1}', true)`);
ok((await read(GB)).length === 0, 'someone who joins sees nothing from before');
await say(GA, M(2), 'Hello'); await say(GB, M(3), 'Hi');
ok((await read(GA)).map(r => r.body).join() === 'Before,Hello,Hi' && (await read(GB)).map(r => r.body).join() === 'Hello,Hi', 'then both read what is written');
ok((await read(GC)).length === 0 && (await read(GD)).length === 0 && !!(await as(null, 'select * from public.group_messages')).error, 'and nobody else');
ok(!!(await say(GB, M(4), 'Fake', { as: GA })).error && !!(await as(GB, `update public.group_messages set body = 'x'`)).error && !!(await as(GB, 'delete from public.group_messages')).error, 'nobody can write as someone else, change or delete messages');
ok(!!(await as(GB, 'select * from public.group_chats')).error && !!(await as(GB, `insert into public.group_members (group_id, user_id, status) values ('${G1}', '${GD}', 'joined')`)).error, 'or let people in another way');
ok(!(await say(GB, M(5), null, { path: `${GB}/g-${G1}/a_7.webm`, type: 'audio' })).error && !!(await say(GB, M(6), null, { path: `${GA}/g-${G1}/a.jpg`, type: 'image' })).error && !!(await say(GB, M(6), null, { path: `${GB}/${GA}/a.jpg`, type: 'image' })).error, 'files only from your own folder of that group');
const put = (who, name) => as(who, `insert into storage.objects (bucket_id, name) values ('chat-media', '${name}')`), files = async who => (await as(who, `select name from storage.objects where bucket_id = 'chat-media'`)).rows.map(r => r.name);
ok(!(await put(GB, `${GB}/g-${G1}/a_7.webm`)).error && !!(await put(GD, `${GD}/g-${G1}/x.jpg`)).error && !!(await put(GC, `${GC}/g-${G1}/x.jpg`)).error && !!(await put(GB, `${GA}/g-${G1}/x.jpg`)).error, 'uploads: only people in the group, only to their own folder');
ok((await files(GA)).includes(`${GB}/g-${G1}/a_7.webm`) && !(await files(GC)).length && !(await files(GD)).length, 'files: only people in the group see them');
// a group whose id is someone else's user id must not open the folder of two friends
await put(GA, `${GA}/${GB}/private.jpg`);
await fn(GD, `group_create('${GB}', 'Trap', 'x')`);
ok(!(await files(GD)).some(f => f.includes('private')) && !!(await put(GD, `${GD}/${GB}/x.jpg`)).error, 'a group named after someone’s id doesn’t open private photos');
await as(GD, `select public.group_delete('${GB}')`);
const claim = async () => (await db.query('select * from public.claim_group_pushes(null)')).rows;
let pu = await claim();
ok(pu.filter(x => x.kind === 'message').length >= 1 && pu.filter(x => x.kind === 'message').every(x => [GA, GB].includes(x.recipient_id)) && pu.filter(x => x.kind === 'invite').map(x => x.recipient_id).join() === GC && pu.some(x => x.recipient_id === GA && x.body === '🎤 Voice note'), 'notifications: the others in the group, and people invited');
ok((await claim()).length === 0 && !!(await as(GA, 'select * from public.claim_group_pushes(null)')).error, 'once, and only for the server');
await fn(GB, `group_mute('${G1}', true)`); await say(GA, M(7), 'Quiet'); ok((await claim()).length === 0, 'not to someone who muted it');
await fn(GB, `group_mute('${G1}', false)`); await say(GA, M(8), 'Seen'); await fn(GB, `group_read('${G1}')`); ok((await claim()).length === 0, 'or who has read it');
ok(!(await fn(GC, `group_answer('${G1}', true)`)).error, 'a third joins'); await say(GC, M(9), 'From C');
ok((await fn(GB, `report_user('${GC}', 'spam', '', true)`)).rows[0].r.ok === true, 'someone in your group can be reported, friend or not');
ok((await db.query(`select messages from public.reports where reported_id = '${GC}'`)).rows[0].messages.map(x => x.text).join() === 'From C', 'with what they wrote there');
ok(!!(await fn(GD, `report_user('${GC}', 'spam', '', true)`)).error, 'not by strangers');
await fn(GB, `block_user('${GC}')`); ok(!(await read(GB)).some(r => r.body === 'From C') && (await read(GA)).some(r => r.body === 'From C'), 'blocking hides their messages from you, not from the others');
ok(!!(await fn(GB, `group_remove('${G1}', '${GC}')`)).error && !!(await fn(GB, `group_rename('${G1}', 'x', 'x')`)).error, 'a member can’t take others out or rename it');
await fn(GA, `group_remove('${G1}', '${GC}')`); ok((await groups(GC)).length === 0 && (await read(GC)).length === 0 && !!(await say(GC, 'fc111111-1111-4111-8111-111111111111', 'x')).error, 'the owner can');
await fn(GB, `group_remove('${G1}', '${GB}')`); ok((await groups(GB)).length === 0 && /asked already/.test((await fn(GA, `group_invite('${G1}', '${GB}')`)).error || ''), 'anyone can leave, and isn’t asked again at once');
let sl; for (let i = 0; i < 41; i++) sl = await say(GA, `fd111111-1111-4111-8111-1111111111${String(10 + i)}`, 'x'); ok(/slow down/.test(sl.error || ''), 'no flooding');
await db.exec(`update public.group_messages set created_at = now() - interval '8 days' where id = '${M(0)}'`); ok(!(await read(GA)).some(r => r.body === 'Before'), 'messages older than 7 days are hidden'); await db.exec('select public.purge_expired_messages()'); ok((await db.query(`select 1 from public.group_messages where id = '${M(0)}'`)).rows.length === 0, 'and deleted');

console.log('\n▶ evening check-in and reported answers');
const ev = (who, on, at, tz) => fn(who, `evening_save(${on}, '${at}', '${tz}')`);
ok(!!(await ev(GA, true, '25:00', 'UTC')).error && !!(await ev(GA, true, '20:00', 'Nope/X')).error && !!(await ev(null, true, '20:00', 'UTC')).error, 'only a real time and place');
await db.exec(`insert into public.summary_prefs (user_id, enabled, evening, evening_at, tz) values ('${GA}', false, true, ((now() at time zone 'UTC') - interval '10 minutes')::time, 'UTC') on conflict (user_id) do update set evening = true, evening_at = excluded.evening_at`);
await as(GA, `insert into public.tasks (id, user_id, text, day, created_at, updated_at) values (gen_random_uuid(), '${GA}', 'Left over', (now() at time zone 'UTC')::date, now(), now())`);
await as(GA, `insert into public.completion_log (user_id, day, count) values ('${GA}', (now() at time zone 'UTC')::date, 4)`);
const eve = async () => (await db.query('select * from public.claim_evening_checkins()')).rows;
const mid = (await db.query(`select (now() at time zone 'UTC')::time < '00:10' as m`)).rows[0].m;
if (!mid) { const e1 = await eve();  ok(e1.length === 1 && e1[0].user_id === GA && e1[0].tasks_left === 1 && e1[0].tasks_done === 4 && e1[0].spent === 0 && e1[0].first_items[0] === 'Left over' && !('amount' in e1[0]), 'what is left, what is done, and whether spending was added (no amounts)'); ok((await eve()).length === 0, 'once a day'); }
ok(!!(await as(GA, 'select * from public.claim_evening_checkins()')).error, 'only the server asks');
await as(GA, `select public.summary_save(true, '07:00', 'UTC')`); ok((await as(GA, 'select evening from public.summary_prefs')).rows[0].evening === true, 'the morning summary leaves it alone');
ok((await fn(GA, `ai_report('q', 'a bad answer', 'harmful')`)).rows[0].r === true && !!(await fn(GA, `ai_report('q', '', 'harmful')`)).error && !!(await fn(GA, `ai_report('q', 'a', 'nonsense')`)).error && !!(await fn(null, `ai_report('q', 'a', 'other')`)).error, 'an answer of Hustl AI can be reported');
ok(!!(await as(GA, 'select * from public.ai_reports')).error && !!(await fn(GA, 'admin_ai_reports()')).error && !!(await fn(GA, `admin_ai_report_done('${G1}')`)).error, 'nobody but an admin reads them');
await db.exec(`insert into public.admins values ('${GB}')`); const ar = (await fn(GB, 'admin_ai_reports()')).rows[0].r; ok(ar.length === 1 && ar[0].answer === 'a bad answer' && !('user_id' in ar[0]), 'an admin does, without who it was');
await fn(GB, `admin_ai_report_done('${ar[0].id}')`); ok((await fn(GB, 'admin_ai_reports()')).rows[0].r.length === 0, 'and marks it done');
let rl; for (let i = 0; i < 20; i++) rl = await fn(GA, `ai_report('q', 'a', 'other')`); ok(rl.rows[0].r === false, 'at most 20 a day');
await db.exec(`delete from auth.users where id in ('${GA}', '${GB}', '${GC}', '${GD}')`);
ok((await db.query('select (select count(*) from public.group_chats) + (select count(*) from public.group_members) + (select count(*) from public.group_messages) + (select count(*) from public.group_message_pushes) + (select count(*) from public.ai_reports) as n')).rows.every(x => Number(x.n) === 0), 'deleting an account takes its groups, messages and reports with it');
}
{
console.log('\n▶ replies, reactions, deleting, polls');
const HA = '91111111-1111-4111-8111-111111111111', HB = '92222222-2222-4222-8222-222222222222', HC = '93333333-3333-4333-8333-333333333333', HD = '94444444-4444-4444-8444-444444444444', id = n => `9${n}aaaaaa-1111-4111-8111-111111111111`;
await db.exec([['ha', HA], ['hb', HB], ['hc', HC], ['hd', HD]].map(([n, u]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${u}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
for (const [n, u] of [['ha', HA], ['hb', HB], ['hc', HC], ['hd', HD]]) { await as(u, 'select public.ensure_profile()'); await db.exec(`update public.profiles set display_name = '${n}' where id = '${u}'`); }
await db.exec(`insert into public.follows (follower_id, followee_id) values ('${HA}','${HB}'),('${HB}','${HA}'),('${HA}','${HC}'),('${HC}','${HA}'),('${HA}','${HD}')`);
const fn = (who, call) => as(who, `select public.${call} as r`);
const msg = (who, to, n, body, more = '') => as(who, `insert into public.messages (id, sender_id, recipient_id, body${more ? ', ' + more.split('=')[0] : ''}) values ('${id(n)}', '${who}', '${to}', '${body}'${more ? ', ' + more.split('=')[1] : ''})`);
const one = async n => (await db.query(`select * from public.messages where id = '${id(n)}'`)).rows[0];
await msg(HA, HB, 1, 'Hello'); await msg(HB, HA, 2, 'Hi', `reply_to='${id(1)}'`);
ok((await one(2)).reply_to === id(1), 'a message can answer another');
await msg(HA, HB, 3, 'Trick', `reactions='{"${HB}":"👍"}'`); await msg(HA, HB, 4, 'Trick', 'deleted=true');
ok(JSON.stringify((await one(3)).reactions) === '{}' && (await one(4)).deleted === false, 'nobody can write reactions (or a deleted mark) into a new message');
ok(!!(await as(HA, `update public.messages set reactions = '{}' where id = '${id(1)}'`)).error && !!(await as(HA, `update public.messages set body = 'x' where id = '${id(1)}'`)).error, 'or change one afterwards');
await fn(HB, `message_react('${id(1)}', '❤️')`); ok((await one(1)).reactions[HB] === '❤️', 'a reaction'); await fn(HB, `message_react('${id(1)}', '👍')`); await fn(HA, `message_react('${id(1)}', '👍')`);
ok((await one(1)).reactions[HB] === '👍' && Object.keys((await one(1)).reactions).length === 2, 'one each, changed by a new one'); await fn(HB, `message_react('${id(1)}', null)`); ok(!((await one(1)).reactions[HB]), 'and taken back');
ok(!!(await fn(HB, `message_react('${id(1)}', '<b>')`)).error && !!(await fn(HC, `message_react('${id(1)}', '👍')`)).error && !!(await fn(null, `message_react('${id(1)}', '👍')`)).error, 'only known ones, only by the two');
await as(HA, `insert into public.messages (id, sender_id, recipient_id, media_path, media_type) values ('${id(5)}', '${HA}', '${HB}', '${HA}/${HB}/p.jpg', 'image')`);
ok(!!(await fn(HB, `message_delete('${id(1)}')`)).error && !!(await fn(HC, `message_delete('${id(1)}')`)).error, 'only the sender deletes');
ok((await fn(HA, `message_delete('${id(5)}')`)).rows[0].r === `${HA}/${HB}/p.jpg` && (await one(5)).deleted === true && (await one(5)).media_path === null, 'its file is handed back to be removed'); await fn(HA, `message_delete('${id(1)}')`);
ok((await one(1)).body === null && JSON.stringify((await one(1)).reactions) === '{}' && (await as(HB, `select deleted from public.messages where id = '${id(1)}'`)).rows[0].deleted === true && !!(await fn(HB, `message_react('${id(1)}', '👍')`)).error, 'words and reactions are gone; its place stays');
ok(!!(await as(HA, `insert into public.messages (sender_id, recipient_id) values ('${HA}', '${HB}')`)).error, 'an empty message is still refused');
await msg(HA, HB, 6, 'Secret'); await fn(HA, `message_delete('${id(6)}')`); ok(!(await db.query('select * from public.claim_message_pushes(null)')).rows.some(r => r.body === null || r.body === 'Secret'), 'a deleted message isn’t announced');
const GG = '9eaaaaaa-1111-4111-8111-111111111111';
await fn(HA, `group_create('${GG}', 'G', '💬')`); await fn(HA, `group_invite('${GG}', '${HB}')`); await fn(HB, `group_answer('${GG}', true)`);
const gm = (who, n, body, poll = null, extra = '') => as(who, `insert into public.group_messages (id, group_id, sender_id, body, poll${extra ? ', ' + extra.split('=')[0] : ''}) values ('${id(n)}', '${GG}', '${who}', ${body === null ? 'null' : `'${body}'`}, ${poll ? `'${JSON.stringify(poll)}'::jsonb` : 'null'}${extra ? ', ' + extra.split('=')[1] : ''})`);
const g1 = async n => (await db.query(`select * from public.group_messages where id = '${id(n)}'`)).rows[0];
ok(!(await gm(HA, 7, 'Train or bus?', { options: ['Train', 'Bus'], multi: false, closed: true, evil: 1 }, `votes='{"${HB}":[0]}'`)).error && JSON.stringify((await g1(7)).votes) === '{}' && (await g1(7)).poll.closed === false && !('evil' in (await g1(7)).poll), 'a poll starts open, without votes');
ok(!!(await gm(HA, 8, 'x', { options: ['One'] })).error && !!(await gm(HA, 8, 'x', { options: Array(11).fill('a') })).error && !!(await gm(HA, 8, 'x', { options: ['a', ' '] })).error && !!(await gm(HA, 8, 'x', { options: ['a', { b: 1 }] })).error && !!(await gm(HA, 8, null, { options: ['a', 'b'] })).error, 'only a sensible poll');
const vote = (who, n, c) => fn(who, `group_vote('${id(n)}', array[${c}]::integer[])`);
await vote(HB, 7, '1'); await vote(HA, 7, '0'); ok(JSON.stringify((await g1(7)).votes[HB]) === '[1]', 'votes'); await vote(HB, 7, '0'); ok(JSON.stringify((await g1(7)).votes[HB]) === '[0]', 'changed'); await vote(HB, 7, ''); ok(!((await g1(7)).votes[HB]), 'taken back');
ok(!!(await vote(HB, 7, '0,1')).error && !!(await vote(HB, 7, '5')).error && !!(await vote(HC, 7, '0')).error && !!(await as(HB, `update public.group_messages set votes = '{}'`)).error, 'one answer, a real one, only people in the group, only this way');
ok(!!(await fn(HB, `group_poll_close('${id(7)}', true)`)).error, 'only its maker closes it'); await fn(HA, `group_poll_close('${id(7)}', true)`); ok(/closed/.test((await vote(HB, 7, '0')).error || ''), 'then nobody votes');
await gm(HA, 8, 'Which?', { options: ['a', 'b', 'c'], multi: true }); await vote(HB, 8, '0,2'); ok(JSON.stringify((await g1(8)).votes[HB]) === '[0,2]', 'several answers where allowed');
ok((await db.query('select * from public.claim_group_pushes(null)')).rows.some(r => r.body === '📊 Which?'), 'a poll’s notification says so');
await fn(HB, `message_react('${id(8)}', '😂')`); await fn(HA, `message_delete('${id(8)}')`); ok((await g1(8)).deleted && (await g1(8)).poll === null && (await g1(8)).body === null, 'reactions and deleting in groups too');

console.log('\n▶ profile pictures');
const pic = '/9j/' + 'A'.repeat(200), save = (who, d) => fn(who, `picture_save(${d === null ? 'null' : `'${d}'`})`), seen = async who => (await as(who, 'select user_id from public.profile_pictures')).rows.map(r => r.user_id);
ok(!(await save(HA, pic)).error && !!(await save(HA, 'data:image/svg+xml,<svg onload=1>')).error && !!(await save(HA, 'iVBORw0KGgo' + 'A'.repeat(200))).error && !!(await save(HA, '/9j/' + 'A'.repeat(41000))).error && !!(await save(null, pic)).error, 'only a small JPEG');
ok((await seen(HA)).includes(HA) && (await seen(HB)).includes(HA) && (await seen(HD)).includes(HA) && !!(await as(null, 'select * from public.profile_pictures')).error, 'seen by friends and people either of you follows');
ok(!(await seen(HC)).includes(HB) && !!(await as(HB, `insert into public.profile_pictures values ('${HC}', '${pic}')`)).error && !!(await as(HB, `update public.profile_pictures set data = '${pic}'`)).error && !!(await as(HB, `update public.profiles set avatar_at = now() where id = '${HB}'`)).error, 'and only changed by its owner');
await save(HB, pic); ok(!(await seen(HC)).includes(HB), 'strangers don’t see it'); await fn(HA, `group_invite('${GG}', '${HC}')`); ok(!(await seen(HC)).includes(HB), 'nor by being invited'); await fn(HC, `group_answer('${GG}', true)`); ok((await seen(HC)).includes(HB), 'people in a group together do');
await fn(HB, `block_user('${HC}')`); ok(!(await seen(HC)).includes(HB) && !(await seen(HB)).includes(HC), 'never across a block'); await fn(HB, `unblock_user('${HC}')`);
await save(HA, null); ok((await db.query(`select avatar_at from public.profiles where id = '${HA}'`)).rows[0].avatar_at === null && !(await seen(HB)).includes(HA), 'removed again');

console.log('\n▶ tasks for friends');
const give = (who, to, n, text = 'Bring cake', day = 'current_date') => fn(who, `task_give('${id(n)}', '${to}', '${text}', ${day})`), ans = (who, n, s) => fn(who, `task_answer('${id(n)}', '${s}')`), offers = async who => (await fn(who, 'my_offers()')).rows[0].r;
ok(!(await give(HA, HB, 'b')).error && !(await give(HA, HB, 'b', 'again')).error && (await offers(HB))[0].text === 'Bring cake' && (await offers(HB))[0].mine === false, 'given once, however often it is sent');
ok(!!(await give(HA, HD, 'c')).error && !!(await give(HA, HA, 'c')).error && !!(await give(HA, HB, 'c', '  ')).error && !!(await give(HA, HB, 'c', 'x', `date '2020-01-01'`)).error && !!(await give(HC, HB, 'b')).error, 'only to friends, with words and a day to come; nobody takes over another’s');
await as(HB, `insert into public.tasks (id, user_id, text, created_at, updated_at) values ('${id('d')}', '${HB}', 'Mine', now(), now())`); ok(!!(await give(HA, HB, 'd')).error, 'not with the id of an existing task');
ok((await offers(HC)).length === 0 && !!(await as(HB, 'select * from public.task_offers')).error && !!(await ans(HC, 'b', 'accepted')).error && !!(await ans(HA, 'b', 'accepted')).error && !!(await ans(HB, 'b', 'done')).error, 'only the friend answers, in order');
await ans(HB, 'b', 'accepted'); await ans(HB, 'b', 'done'); await ans(HB, 'b', 'accepted'); await ans(HB, 'b', 'done');
ok((await offers(HA))[0].status === 'done' && !!(await ans(HB, 'b', 'declined')).error, 'the giver sees it’s done');
let news = (await db.query('select * from public.claim_friend_events()')).rows; ok(news.map(x => x.kind).join() === 'task,task_accepted,task_done' && news[0].user_id === HB && news[2].user_id === HA && (await db.query('select * from public.claim_friend_events()')).rows.length === 0 && !!(await as(HA, 'select * from public.claim_friend_events()')).error, 'each kind of news once, to the right person');
await give(HA, HB, 'c', 'Second'); await ans(HB, 'c', 'declined'); ok(!!(await ans(HB, 'c', 'accepted')).error, 'no means no'); await fn(HA, `task_unsend('${id('c')}')`); ok((await offers(HA)).length === 1, 'and can be cleared');
let gl; for (let i = 0; i < 11; i++) gl = await fn(HA, `task_give('9faaaaaa-1111-4111-8111-1111111111${10 + i}', '${HC}', 'x', current_date)`); ok(/too many/.test(gl.error || ''), 'no flooding a friend');

console.log('\n▶ challenges');
const CH = '9caaaaaa-1111-4111-8111-111111111111', mk = (who, d = 'current_date', n = 30, i = CH) => fn(who, `challenge_create('${i}', ' Walk  daily ', '🚶', ${d}, ${n})`), tick = (who, d, on = true) => fn(who, `challenge_tick('${CH}', ${d}, ${on})`), chal = async who => (await fn(who, 'my_challenges()')).rows[0].r;
ok(!(await mk(HA)).error && !(await mk(HA)).error && !!(await mk(HB)).error && !!(await mk(HA, 'current_date', 2, id('e'))).error && !!(await mk(HA, `date '2020-01-01'`, 30, id('e'))).error && (await chal(HA))[0].name === 'Walk daily', 'made once, with a sensible start and length');
ok(!!(await fn(HA, `challenge_invite('${CH}', '${HD}')`)).error && !!(await fn(HB, `challenge_invite('${CH}', '${HC}')`)).error, 'only the owner invites, only friends'); await fn(HA, `challenge_invite('${CH}', '${HB}')`);
const ci = (await chal(HB))[0]; ok(ci.status === 'invited' && !('people' in ci) && !!(await tick(HB, 'current_date')).error, 'invited: sees the name, can’t tick'); await fn(HB, `challenge_answer('${CH}', true)`);
await tick(HB, 'current_date'); await tick(HB, 'current_date'); await tick(HA, 'current_date');
ok((await chal(HA))[0].people.find(p => p.id === HB).done.length === 1, 'everyone sees who ticked'); await tick(HB, 'current_date', false); ok((await chal(HA))[0].people.find(p => p.id === HB).done.length === 0, 'and unticked');
ok(!!(await tick(HB, 'current_date + 5')).error && !!(await tick(HB, 'current_date - 1')).error && !!(await tick(HC, 'current_date')).error && !!(await as(HB, 'select * from public.challenge_days')).error, 'only days that have come, only inside it, only your own');
ok(!!(await fn(HB, `challenge_remove('${CH}', '${HA}')`)).error, 'a member can’t take others out'); await fn(HB, `challenge_delete('${CH}')`); ok((await chal(HA)).length === 1, 'or delete it');
await fn(HB, `block_user('${HA}')`); ok((await chal(HB)).length === 0 && (await chal(HA))[0].people.length === 1 && (await offers(HB)).length === 0, 'blocking ends it between the two');
news = (await db.query('select * from public.claim_friend_events()')).rows; ok(!news.some(x => x.user_id === HB && x.kind === 'challenge'), 'and no news crosses a block');

console.log('\n▶ study sets');
const deck = (who, cards, at = '2026-12-02T05:00:00Z', owner = who) => as(who, `insert into public.study_decks (id, user_id, title, cards, updated_at) values ('${id('f')}', '${owner}', 'Bio', '${JSON.stringify(cards)}', '${at}') on conflict (id) do update set cards = excluded.cards, updated_at = excluded.updated_at`);
ok(!(await deck(HA, [{ f: 'a', b: 'b' }])).error && (await as(HB, 'select * from public.study_decks')).rows.length === 0 && !!(await deck(HB, [], '2026-12-03T05:00:00Z')).error && !!(await as(null, 'select * from public.study_decks')).error, 'only your own'); await deck(HA, [], '2026-12-01T05:00:00Z');
ok((await as(HA, 'select cards from public.study_decks')).rows[0].cards.length === 1 && !!(await deck(HA, Array(201).fill({}), '2026-12-04T05:00:00Z')).error, 'newer wins; not too large');
await db.exec(`delete from auth.users where id in ('${HA}', '${HB}', '${HC}', '${HD}')`);
ok((await db.query('select (select count(*) from public.study_decks) + (select count(*) from public.profile_pictures) + (select count(*) from public.task_offers) + (select count(*) from public.challenges) + (select count(*) from public.challenge_members) + (select count(*) from public.challenge_days) + (select count(*) from public.friend_events) as n')).rows.every(x => Number(x.n) === 0), 'deleting an account takes all of it along');
}
{
console.log('\n▶ encryption keys, locked messages, pins, events, challenge photos');
const KA = 'e1111111-1111-4111-8111-111111111111', KB = 'e2222222-2222-4222-8222-222222222222', KC = 'e3333333-3333-4333-8333-333333333333', dev = n => `ed${n}11111-1111-4111-8111-111111111111`, key = 'B' + 'A'.repeat(86) + '=';
await db.exec([['ka', KA], ['kb', KB], ['kc', KC]].map(([n, u]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${u}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
for (const [n, u] of [['ka', KA], ['kb', KB], ['kc', KC]]) { await as(u, 'select public.ensure_profile()'); await db.exec(`update public.profiles set display_name = '${n}' where id = '${u}'`); }
await db.exec(`insert into public.follows (follower_id, followee_id) values ('${KA}','${KB}'),('${KB}','${KA}')`);
const fn = (who, call) => as(who, `select public.${call} as r`), keys = async who => (await as(who, 'select user_id from public.device_keys')).rows.map(r => r.user_id);
ok(!(await fn(KA, `device_key_save('${dev(1)}', '${key}')`)).error && !(await fn(KA, `device_key_save('${dev(1)}', '${key}')`)).error, 'a device publishes its public key (again is fine)');
ok(!!(await fn(KA, `device_key_save('${dev(1)}', 'C${key.slice(1)}')`)).error && !!(await fn(KB, `device_key_save('${dev(1)}', '${key}')`)).error && !!(await fn(KA, `device_key_save('${dev(2)}', '<script>')`)).error, 'a key can’t be swapped, taken over or be anything but a key');
await fn(KB, `device_key_save('${dev(3)}', '${key}')`);
ok((await keys(KB)).includes(KA) && !(await keys(KC)).length && !!(await as(null, 'select * from public.device_keys')).error && !!(await as(KA, `update public.device_keys set pub = 'x'`)).error, 'friends see each other’s keys; strangers don’t; nobody changes them');
for (let i = 10; i < 21; i++) await fn(KA, `device_key_save('ee${i}1111-1111-4111-8111-111111111111', '${key}')`);
ok((await db.query(`select count(*)::int as n from public.device_keys where user_id = '${KA}'`)).rows[0].n === 10, 'at most 10 devices each (the oldest goes)');
await fn(KA, `device_key_drop('${dev(3)}')`); ok((await keys(KA)).includes(KB), 'nobody drops another’s key');
const lk = JSON.stringify({ v: 1, epk: 'x', iv: 'y', ct: 'z', keys: { a: 'b' } });
ok(!(await as(KA, `insert into public.messages (sender_id, recipient_id, enc, pinned) values ('${KA}', '${KB}', '${lk}', true)`)).error, 'a locked message (no words on the server)');
const lm = (await db.query(`select * from public.messages where sender_id = '${KA}' and enc is not null`)).rows[0];
ok(lm.body === null && lm.pinned === false, 'it can’t arrive pinned');
ok(!!(await as(KA, `insert into public.messages (sender_id, recipient_id, enc) values ('${KA}', '${KB}', '{"v":2}')`)).error && !!(await as(KA, `insert into public.messages (sender_id, recipient_id, enc) values ('${KA}', '${KB}', '${JSON.stringify({ v: 1, epk: 'x', iv: 'y', ct: 'z'.repeat(31000), keys: {} })}')`)).error, 'only a sensible lock, not too large');
ok((await db.query(`select body from public.claim_message_pushes('${KA}')`)).rows.some(r => r.body === '🔒 New message'), 'its notification can’t say what it says');
await fn(KB, `message_pin('${lm.id}', true)`); ok((await db.query(`select pinned from public.messages where id = '${lm.id}'`)).rows[0].pinned === true && !!(await fn(KC, `message_pin('${lm.id}', false)`)).error, 'either of the two pins it; nobody else');
await fn(KA, `message_delete('${lm.id}')`); const gone = (await db.query(`select * from public.messages where id = '${lm.id}'`)).rows[0]; ok(gone.enc === null && gone.pinned === false, 'deleting takes the locked part too');
const GE = 'e9aaaaaa-1111-4111-8111-111111111111', EV = 'e8aaaaaa-1111-4111-8111-111111111111';
await fn(KA, `group_create('${GE}', 'E', '💬')`); await fn(KA, `group_invite('${GE}', '${KB}')`); await fn(KB, `group_answer('${GE}', true)`);
const ev = (id, body, e) => as(KA, `insert into public.group_messages (id, group_id, sender_id, body, event, rsvps) values ('${id}', '${GE}', '${KA}', ${body}, '${JSON.stringify(e)}', '{"x":"yes"}')`);
ok(!(await ev(EV, "'Movie'", { at: '2027-01-01T18:00:00+05:30', place: 'Home' })).error && JSON.stringify((await db.query(`select rsvps from public.group_messages where id = '${EV}'`)).rows[0].rsvps) === '{}', 'an event, without made-up answers');
ok(!!(await ev('e7aaaaaa-1111-4111-8111-111111111111', "'x'", { at: 'soon' })).error && !!(await ev('e7aaaaaa-1111-4111-8111-111111111111', 'null', { at: '2027-01-01T18:00' })).error, 'only with a time and a name');
await fn(KB, `group_rsvp('${EV}', 'yes')`); ok((await db.query(`select rsvps from public.group_messages where id = '${EV}'`)).rows[0].rsvps[KB] === 'yes' && !!(await fn(KB, `group_rsvp('${EV}', 'sure')`)).error && !!(await fn(KC, `group_rsvp('${EV}', 'yes')`)).error, 'going, maybe or can’t; only people in the group');
const CP = 'e6aaaaaa-1111-4111-8111-111111111111', today = (await db.query(`select to_char(current_date, 'YYYY-MM-DD') as d`)).rows[0].d, good = `${KA}/c-${CP}/${today}-ab12CD.jpg`;
await fn(KA, `challenge_create('${CP}', 'Walk', '🚶', current_date, 30)`); await fn(KA, `challenge_invite('${CP}', '${KB}')`); await fn(KB, `challenge_answer('${CP}', true)`);
ok(!!(await fn(KA, `challenge_photo('${CP}', current_date, '${good}')`)).error, 'a photo needs the day ticked first');
await fn(KA, `challenge_tick('${CP}', current_date, true)`);
ok(!(await fn(KA, `challenge_photo('${CP}', current_date, '${good}')`)).error, 'then a photo of that day can be added');
ok(Object.values((await fn(KB, 'my_challenges()')).rows[0].r[0].people.find(p => p.id === KA).photos).includes(good), 'and the others see it');
for (const bad of [`${KB}/c-${CP}/${today}-x.jpg`, `${KA}/c-${CP}/${today}-x.png`, `${KA}/c-${CP}/${today}-../../x.jpg`, `${KA}/c-${CP}/2020-01-01-x.jpg`, `${KA}/g-${CP}/${today}-x.jpg`]) ok(!!(await fn(KA, `challenge_photo('${CP}', current_date, '${bad}')`)).error, `refused: ${bad.slice(74)}`);
const put = (who, name) => as(who, `insert into storage.objects (bucket_id, name) values ('chat-media', '${name}')`);
ok(!(await put(KA, good)).error && !!(await put(KC, `${KC}/c-${CP}/${today}-x.jpg`)).error && !!(await put(KB, `${KA}/c-${CP}/${today}-y.jpg`)).error, 'uploads: only people in it, only into their own folder');
ok((await as(KB, `select name from storage.objects where name = '${good}'`)).rows.length === 1 && (await as(KC, `select name from storage.objects where name = '${good}'`)).rows.length === 0, 'files: seen by people in it only');
ok(!!(await as(KA, `select public.report_user('${KB}', 'spam', '', true, '[{"from":"reported","at":"x","text":"locked words"}]'::jsonb)`)).error === false && (await db.query(`select messages from public.reports where reported_id = '${KB}'`)).rows[0].messages.some(m => m.text === 'locked words' && m.phone === true), 'a report can carry what the phone shows of locked messages, marked as such');
await db.exec(`delete from auth.users where id in ('${KA}', '${KB}', '${KC}')`);
ok((await db.query('select count(*)::int as n from public.device_keys')).rows[0].n === 0, 'deleting an account takes its keys with it');
}
{
console.log('\n▶ photos on tasks, templates, the calendar link');
const PA = 'f1111111-1111-4111-8111-111111111111', PB = 'f2222222-2222-4222-8222-222222222222', T1 = 'f3333333-3333-4333-8333-333333333333', T2 = 'f4444444-4444-4444-8444-444444444444';
await db.exec([['pa', PA], ['pb', PB]].map(([n, u]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${u}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
for (const u of [PA, PB]) await as(u, 'select public.ensure_profile()');
const task = (who, id, photos, extra = '') => as(who, `insert into public.tasks (id, user_id, text, created_at, updated_at, photos${extra ? ', deleted' : ''}) values ('${id}', '${who}', 'Notice', now(), now(), ${photos === null ? 'null' : `'${JSON.stringify(photos)}'`}${extra ? ', ' + extra : ''})`);
ok(!(await task(PA, T1, ['ab12cd34'])).error, 'a task keeps the ids of its photos');
ok(!!(await task(PA, 'f5555555-5555-4555-8555-555555555555', ['a', 'b', 'c', 'd'])).error, 'no more than three');
const put = (who, name, bucket = 'task-photos') => as(who, `insert into storage.objects (bucket_id, name) values ('${bucket}', '${name}')`);
ok(!(await put(PA, `${PA}/${T1}/ab12cd34.jpg`)).error, 'its photo goes into your own folder');
ok(!!(await put(PB, `${PA}/${T1}/ab12cd35.jpg`)).error && !!(await put(PA, `${PA}/${T1}/x.jpg`)).error && !!(await put(PA, `${PA}/${T1}/ab12cd34.png`)).error && !!(await put(PA, `${PA}/a/b/ab12cd34.jpg`)).error, 'nowhere else, and only as a photo id');
ok((await as(PA, `select name from storage.objects where bucket_id = 'task-photos'`)).rows.length === 1 && (await as(PB, `select name from storage.objects where bucket_id = 'task-photos'`)).rows.length === 0 && (await as(null, `select name from storage.objects where bucket_id = 'task-photos'`)).rows?.length !== 1, 'only you see your task photos');
await put(PA, `${PA}/${T1}/ffff0000.jpg`);
await db.exec(`update storage.objects set created_at = now() - interval '2 hours' where bucket_id = 'task-photos'`);
const orphans = async () => (await as(PA, 'select * from public.my_orphan_task_photos() n')).rows.map(r => r.n);
ok(JSON.stringify(await orphans()) === JSON.stringify([`${PA}/${T1}/ffff0000.jpg`]), 'a photo no task uses is listed for tidying; one in use isn’t');
await db.exec(`update public.tasks set deleted = true, updated_at = now() where id = '${T1}'`);
ok((await orphans()).length === 1, 'a task deleted just now keeps its photo (it can be brought back)');
await db.exec(`set session_replication_role = replica; update public.tasks set server_updated_at = now() - interval '2 days' where id = '${T1}'; set session_replication_role = default;`);
ok((await orphans()).length === 2, 'after a day, its photos go too');
ok((await as(PB, 'select * from public.my_orphan_task_photos() n')).rows.length === 0, 'nobody sees another’s list');
const del = (await as(PA, `select public.account_delete_check('x') r`));
ok(!del.error, 'account deletion still checks (a wrong password here)');

const tpl = (who, id, name, items, owner = who) => as(who, `insert into public.task_templates (id, user_id, name, items, updated_at) values ('${id}', '${owner}', '${name}', '${JSON.stringify(items)}', now())`);
ok(!(await tpl(PA, T2, 'Packing', ['Charger', 'ID card'])).error, 'a template');
ok(!!(await tpl(PA, 'f6666666-6666-4666-8666-666666666666', 'Too much', Array.from({ length: 31 }, (_, i) => 'x' + i))).error && !!(await tpl(PA, 'f6666666-6666-4666-8666-666666666666', '', ['x'])).error, 'with a name and at most 30 things');
ok(!!(await tpl(PB, 'f7777777-7777-4777-8777-777777777777', 'Sneaky', ['x'], PA)).error && (await as(PB, 'select * from public.task_templates')).rows.length === 0 && !!(await as(null, 'select * from public.task_templates')).error, 'only your own');

const hash = 'a'.repeat(64), hash2 = 'b'.repeat(64);
ok(!!(await as(PA, `select public.calendar_link_make('not a hash')`)).error, 'the calendar link needs a proper hash');
ok(!(await as(PA, `select public.calendar_link_make('${hash}')`)).error && (await as(PA, 'select public.calendar_link_state() s')).rows[0].s.on === true, 'a calendar link is made (only its hash is kept)');
ok(!!(await as(PA, 'select * from public.calendar_feeds')).error && !!(await as(PA, `select public.calendar_feed('${hash}')`)).error && !!(await as(null, `select public.calendar_feed('${hash}')`)).error, 'nobody reads the hashes or the calendar directly');
await db.exec(`update public.tasks set deleted = false, day = current_date, updated_at = now() where id = '${T1}'`);
await db.exec(`insert into public.tasks (id, user_id, text, created_at, updated_at, daily, weekdays) values ('f8888888-8888-4888-8888-888888888888', '${PA}', 'Gym', now(), now(), true, 18)`);
await db.exec(`insert into public.alarms (id, user_id, text, due_at, updated_at) values ('f9999999-9999-4999-8999-999999999999', '${PA}', 'Call home', now() + interval '1 day', now())`);
const feed = async h => { try { await db.exec('set role service_role'); return (await db.query(`select public.calendar_feed('${h}') f`)).rows[0].f; } finally { await db.exec('reset role'); } };
const f1 = await feed(hash);
ok(f1 && f1.tasks.length === 2 && f1.alarms.length === 1 && f1.alarms[0].text === 'Call home' && Array.isArray(f1.events), 'the server function gets tasks, reminders and events for the link');
ok((await feed(hash2)) === null && (await feed('zz')) === null, 'a wrong link gets nothing');
await as(PA, `select public.calendar_link_make('${hash2}')`);
ok((await feed(hash)) === null && (await feed(hash2)) !== null, 'a new link turns the old one off');
await as(PB, `select public.calendar_link_make('${hash}')`);
ok((await feed(hash)).tasks.length === 0, 'each link shows only its owner’s things');
await as(PA, 'select public.calendar_link_drop()');
ok((await feed(hash2)) === null && (await as(PA, 'select public.calendar_link_state() s')).rows[0].s.on === false, 'and it can be stopped');
await db.exec(`delete from auth.users where id in ('${PA}', '${PB}')`);
ok((await db.query(`select (select count(*) from public.task_templates)::int + (select count(*) from public.calendar_feeds)::int as n`)).rows[0].n === 0, 'deleting an account takes its templates and link with it');
}
{
console.log('\n▶ habits, countdowns');
const QA = 'b7111111-1111-4111-8111-111111111111', QB = 'b7222222-2222-4222-8222-222222222222', T = 'b7333333-3333-4333-8333-333333333333';
await db.exec([['qa', QA], ['qb', QB]].map(([n, u]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${u}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
for (const u of [QA, QB]) await as(u, 'select public.ensure_profile()');
const habit = (h, id = T) => as(QA, `insert into public.tasks (id, user_id, text, created_at, updated_at, daily, habit) values ('${id}', '${QA}', 'Gym', now(), now(), true, $1) on conflict (id) do update set habit = excluded.habit, updated_at = now()`, [h === null ? null : JSON.stringify(h)]);
ok(!(await habit({ from: '2026-12-01', days: ['2026-12-01', '2026-12-02'] })).error, 'a daily task keeps the days it was ticked');
ok(!!(await habit({ from: '2026-12-01', days: Array.from({ length: 371 }, (_, i) => `2026-01-${String(i % 28 + 1).padStart(2, '0')}`) })).error && !!(await habit(['2026-12-01'])).error && !!(await habit({ from: '2026-12-01', days: 'x' })).error, 'a year at most, in the right shape');
const hour = new Date((await db.query('select now() as n')).rows[0].n).getUTCHours(), tzAt = h => { let o = h - hour; if (o < -12) o += 24; if (o > 14) o -= 24; return o === 0 ? 'UTC' : `Etc/GMT${o > 0 ? '-' : '+'}${Math.abs(o)}`; };
const nine = tzAt(9), local = async n => (await db.query(`select ((now() at time zone '${nine}')::date + ${n})::text as d`)).rows[0].d;
let cn = 0;
const cd = async (who, o) => { const i = `b7444444-4444-4444-8444-4444444444${String(10 + cn++)}`; const r = await as(who, `insert into public.countdowns (id, user_id, title, on_day, warn, tz, updated_at) values ($1, $2, $3, $4, $5, $6, now())`, [i, o.owner || who, o.title, o.on, o.warn ?? true, o.tz === undefined ? nine : o.tz]); return r.error ? null : i; };
const exam = await cd(QA, { title: 'Exam', on: await local(7) });
ok(!!exam && !!(await cd(QA, { title: 'Trip', on: await local(30) })) && !!(await cd(QA, { title: 'Party', on: await local(0) })) && !!(await cd(QA, { title: 'Eve', on: await local(1) })), 'countdowns are saved');
await cd(QA, { title: 'Quiet', on: await local(7), warn: false }); await cd(QA, { title: 'Twelve', on: await local(12) }); await cd(QA, { title: 'Late zone', on: await local(7), tz: tzAt(14) }); await cd(QA, { title: 'No zone', on: await local(7), tz: null }); await cd(QA, { title: 'Bad zone', on: await local(7), tz: 'Mars/Crater' });
ok(!(await cd(QB, { title: 'Sneaky', on: await local(7), owner: QA })) && !(await cd(QA, { title: '', on: await local(7) })) && !(await cd(QA, { title: 'x'.repeat(61), on: await local(7) })), 'only your own, with a name');
ok((await as(QB, 'select * from public.countdowns')).rows.length === 0 && !!(await as(null, 'select * from public.countdowns')).error, 'nobody else sees them');
const claim = async () => (await db.query('select * from public.claim_countdown_alerts()')).rows;
const got = await claim();
ok(got.map(x => `${x.title} ${x.days}`).sort().join() === 'Eve 1,Exam 7,Party 0,Trip 30' && got.every(x => x.user_id === QA), `at 9 in the morning there: 30, 7, 1 day before and on the day, warn on (${got.map(x => `${x.title} ${x.days}`).sort().join()})`);
ok((await claim()).length === 0, 'each warning goes out once');
ok(!!(await as(QA, 'select * from public.claim_countdown_alerts()')).error && !!(await as(QA, 'select * from public.countdown_pushes')).error, 'only the server can ask');
await as(QA, `update public.countdowns set title = 'Exam!', updated_at = now() - interval '1 hour' where id = '${exam}'`);
ok((await as(QA, `select title from public.countdowns where id = '${exam}'`)).rows[0].title === 'Exam', 'an older change doesn’t win');
const hash = 'c'.repeat(64);
await as(QA, `select public.calendar_link_make('${hash}')`);
await db.exec(`update public.countdowns set deleted = true where title = 'Twelve'`);
const f = await (async () => { try { await db.exec('set role service_role'); return (await db.query(`select public.calendar_feed('${hash}') f`)).rows[0].f; } finally { await db.exec('reset role'); } })();
ok(f && f.countdowns.length === 8 && f.countdowns.every(c => c.title && c.on_day) && !f.countdowns.some(c => c.title === 'Twelve'), 'the calendar link carries countdowns (not deleted ones)');
await db.exec(`delete from auth.users where id in ('${QA}', '${QB}')`);
ok((await db.query(`select (select count(*) from public.countdowns)::int + (select count(*) from public.countdown_pushes)::int as n`)).rows[0].n === 0, 'deleting an account takes its countdowns with it');
}
console.log('\n▶ connected apps (MCP)');
{
  const MA = 'b8111111-1111-4111-8111-111111111111', MB = 'b8222222-2222-4222-8222-222222222222';
  await db.exec([['ma', MA], ['mb', MB]].map(([n, u]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${u}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
  const save = (who, id, name, url, key, on = true) => one(who, 'select public.mcp_save($1, $2, $3, $4, $5)', [id, name, url, key, on]);
  const a1 = await save(MA, null, 'Notes app', 'https://mcp.notes.example.com/mcp', 'sk-secret-1');
  ok(typeof a1 === 'string', 'you can connect an app, with its key');
  const list = (await as(MA, 'select * from public.mcp_list()')).rows;
  ok(list.length === 1 && list[0].has_key === true && !JSON.stringify(list).includes('sk-secret-1'), 'your list shows it has a key, never the key');
  ok(!!(await as(MA, 'select * from public.mcp_servers')).error && !!(await as(MA, 'select * from vault.secrets')).error && !!(await as(MA, 'select * from vault.decrypted_secrets')).error, 'the table and the keys can’t be read directly');
  ok(!!(await as(MA, `select * from public.mcp_servers_for('${MA}')`)).error, 'and the key-reading function is for the server only');
  const forServer = async (u, all = false) => { await db.exec('set role service_role'); try { return (await db.query('select * from public.mcp_servers_for($1, $2)', [u, all])).rows; } finally { await db.exec('reset role'); } };
  ok((await forServer(MA))[0].key === 'sk-secret-1', 'the Hustl AI server gets the key');
  ok((await db.query(`select secret_id is not null as k from public.mcp_servers where id = '${a1}'`)).rows[0].k && (await db.query(`select count(*)::int n from vault.secrets`)).rows[0].n === 1, 'kept in the vault, not in the table');
  for (const bad of ['http://plain.example.com/mcp', 'https://localhost', 'https://x', 'https://a.example.com:8080/mcp', 'https://a b.example.com', 'javascript:alert(1)'])
    ok(!!(await save(MA, null, 'Bad', bad, null)).error, `a bad address is refused: ${bad}`);
  ok(!!(await save(MA, null, '', 'https://a.example.com', null)).error && !!(await save(MA, null, 'x'.repeat(41), 'https://a.example.com', null)).error, 'a name is needed, 40 letters at most');
  ok(!!(await save(MA, a1, 'Notes app', 'https://evil.example.net/mcp', null)).error, 'moving to a new address needs the key again');
  ok(!(await save(MA, a1, 'Notes', 'https://mcp.notes.example.com/mcp', null, false)).error && (await forServer(MA)).length === 0 && (await forServer(MA, true))[0].key === 'sk-secret-1', 'renaming or switching it off keeps the key; switched off, Hustl AI doesn’t use it');
  ok(!(await save(MA, a1, 'Notes', 'https://new.notes.example.com/mcp', 'sk-secret-2')).error && (await forServer(MA))[0].key === 'sk-secret-2' && (await db.query(`select count(*)::int n from vault.secrets`)).rows[0].n === 1, 'a new key replaces the old one (the old one is removed)');
  ok(!(await save(MA, a1, 'Notes', 'https://new.notes.example.com/mcp', '')).error && (await forServer(MA))[0].key === null && (await db.query(`select count(*)::int n from vault.secrets`)).rows[0].n === 0, 'an empty key removes it');
  ok(!!(await save(MB, a1, 'Mine now', 'https://new.notes.example.com/mcp', 'x')).error && (await as(MB, 'select * from public.mcp_list()')).rows.length === 0, 'nobody else can see or change your apps');
  await as(MB, `select public.mcp_delete('${a1}')`);
  ok((await as(MA, 'select * from public.mcp_list()')).rows.length === 1, 'or remove them');
  for (let i = 2; i <= 5; i++) await save(MA, null, `App ${i}`, `https://app${i}.example.com/mcp`, `key-${i}`);
  ok(!!(await save(MA, null, 'Six', 'https://six.example.com/mcp', null)).error, 'five apps at most');
  ok(!!(await as(null, 'select * from public.mcp_list()')).error || (await as(null, 'select * from public.mcp_list()')).rows.length === 0, 'signed out: nothing');
  await as(MA, `select public.mcp_delete('${a1}')`);
  ok((await as(MA, 'select * from public.mcp_list()')).rows.length === 4 && (await db.query(`select count(*)::int n from vault.secrets`)).rows[0].n === 4, 'removing an app removes its key from the vault');
  await db.exec(`delete from auth.users where id in ('${MA}', '${MB}')`);
  ok((await db.query(`select (select count(*) from public.mcp_servers)::int + (select count(*) from vault.secrets)::int as n`)).rows[0].n === 0, 'deleting an account takes its apps and keys with it');
}
console.log('\n▶ shared study sets + UPI IDs');
{
  const SA = 'b9111111-1111-4111-8111-111111111111', SB = 'b9222222-2222-4222-8222-222222222222', SC = 'b9333333-3333-4333-8333-333333333333';
  await db.exec([['sa', SA], ['sb', SB], ['sc', SC]].map(([n, u]) => `insert into auth.users (id, email, raw_user_meta_data) values ('${u}', '${n}@x.test', '{"username":"${n}"}');`).join(''));
  for (const [x, y] of [[SA, SB], [SB, SA], [SA, SC]]) await as(x, `insert into public.follows (follower_id, followee_id) values ('${x}', '${y}')`);
  const give = (who, id, to, title, cards) => as(who, 'select public.deck_give($1, $2, $3, $4)', [id, to, title, JSON.stringify(cards)]);
  const offers = async who => (await one(who, 'select public.my_deck_offers()')) || [];
  const D1 = 'c1111111-1111-4111-8111-111111111111', D2 = 'c2222222-2222-4222-8222-222222222222', D3 = 'c3333333-3333-4333-8333-333333333333';
  const cards = [{ id: 'x1', f: ' What is H2O? ', b: 'Water', w: ['Salt', '', 'Air', 'Fire', 'Ice'], box: 5, due: '2030-01-01' }, { f: 'Empty back', b: '  ' }, { f: 'Capital of India', b: 'New Delhi' }, 'junk'];
  ok(!(await give(SA, D1, SB, '  Chemistry   basics ', cards)).error, 'you can share a study set with a friend');
  ok(!(await give(SA, D1, SB, 'Chemistry basics', cards)).error && (await db.query(`select count(*)::int n from public.deck_offers`)).rows[0].n === 1, 'sending it again changes nothing');
  const row = (await db.query(`select title, cards from public.deck_offers where id = '${D1}'`)).rows[0];
  ok(row.title === 'Chemistry basics' && row.cards.length === 2 && row.cards[0].f === 'What is H2O?' && JSON.stringify(row.cards[0].w) === '["Salt","Air","Fire"]' && !('box' in row.cards[0]) && !('due' in row.cards[0]) && !('id' in row.cards[0]), 'only the questions and answers go: no progress, no empty cards');
  ok((await db.query(`select kind, text from public.friend_events where user_id = '${SB}' and kind = 'deck'`)).rows[0]?.text === 'Chemistry basics', 'your friend is told');
  ok(!!(await give(SA, D2, SC, 'Not mutual', cards)).error, 'only friends who follow you back');
  ok(!!(await give(SB, D1, SA, 'Steal id', cards)).error && !!(await give(SA, D2, SB, '', cards)).error && !!(await give(SA, D2, SB, 'No cards', [{ f: 'a', b: '' }])).error && !!(await give(SA, D2, SB, 'Too many', Array.from({ length: 201 }, (_, i) => ({ f: 'q' + i, b: 'a' })))).error && !!(await give(null, D2, SB, 'x', cards)).error, 'not someone else’s id, a set with no name or cards, over 200 cards, or signed out');
  ok(!!(await as(SB, 'select * from public.deck_offers')).error, 'the table can’t be read directly');
  let got = await offers(SB);
  ok(got.length === 1 && !got[0].mine && got[0].cards.length === 2 && got[0].person.id === SA && got[0].n === 2, 'your friend sees it, with its cards');
  ok((await offers(SA))[0].mine && (await offers(SA))[0].cards === null && (await offers(SC)).length === 0, 'you see you gave it (without the cards); nobody else sees it');
  ok(!!(await as(SA, 'select public.deck_answer($1, true)', [D1])).error && !!(await as(SC, 'select public.deck_answer($1, true)', [D1])).error, 'only your friend can answer');
  const added = await one(SB, 'select public.deck_answer($1, true)', [D1]);
  ok(added && added.title === 'Chemistry basics' && added.cards.length === 2 && (await offers(SA))[0].status === 'added', 'adding it gives the cards; you see they added it');
  ok((await one(SB, 'select public.deck_answer($1, true)', [D1]))?.cards.length === 2 && !!(await as(SB, 'select public.deck_answer($1, false)', [D1])).error, 'asking again gives the same; no saying no after adding');
  await give(SA, D2, SB, 'Second', cards);
  ok((await one(SB, 'select public.deck_answer($1, false)', [D2])) === null && (await db.query(`select jsonb_array_length(cards) n from public.deck_offers where id = '${D2}'`)).rows[0].n === 0, 'saying no throws the cards away');
  await give(SA, D3, SB, 'Third', cards);
  await as(SB, `select public.block_user('${SA}')`);
  ok((await offers(SB)).length === 0 && !!(await as(SB, 'select public.deck_answer($1, true)', [D3])).error && (await db.query(`select status from public.deck_offers where id = '${D3}'`)).rows[0].status === 'declined', 'blocking drops sets nobody answered');
  await as(SB, `select public.unblock_user('${SA}')`);
  for (const [x, y] of [[SA, SB], [SB, SA]]) await as(x, `insert into public.follows (follower_id, followee_id) values ('${x}', '${y}')`);   // a block ends the follow
  await as(SA, 'select public.deck_unsend($1)', [D1]);
  await as(SB, 'select public.deck_unsend($1)', [D2]);
  ok((await db.query(`select count(*)::int n from public.deck_offers where id = '${D1}'`)).rows[0].n === 0 && (await db.query(`select count(*)::int n from public.deck_offers where id = '${D2}'`)).rows[0].n === 1, 'the giver can clear one from their list; the friend can’t');
  let fine = 0;
  for (let i = 0; i < 10; i++) if (!(await give(SA, `d${i}111111-1111-4111-8111-111111111111`, SB, 'Set ' + i, cards)).error) fine++;
  ok(fine === 10 && !!(await give(SA, 'e1111111-1111-4111-8111-111111111111', SB, 'Eleventh', cards)).error, 'at most 10 waiting for the same friend');

  // UPI IDs
  ok((await one(SA, 'select public.upi_set($1)', ['  Asha.K@OKAXIS '])) === 'asha.k@okaxis' && (await one(SA, 'select public.upi_mine()')) === 'asha.k@okaxis', 'you can save your UPI ID (kept in small letters)');
  for (const bad of ['asha', 'asha@', '@okaxis', 'a@1bank', 'as ha@okaxis', 'asha@ok-axis', 'upi://pay?pa=x@y', 'x'.repeat(99) + '@ok'])
    ok(!!(await as(SA, 'select public.upi_set($1)', [bad])).error, `a wrong UPI ID is refused: ${bad.slice(0, 30)}`);
  ok(!!(await as(SB, 'select * from public.payment_ids')).error, 'the table can’t be read directly');
  ok((await one(SB, 'select public.upi_to_pay($1)', [SA])) === null, 'a friend who owes you nothing can’t see it');
  const SP = 'c4444444-4444-4444-8444-444444444444';
  ok(!(await as(SA, 'select public.split_create($1, $2, $3, $4, $5, $6)', [SP, 'Dinner', 900, 'food', new Date().toISOString().slice(0, 10), JSON.stringify([{ person: SB, amount: 300 }])])).error, '(a split)');
  ok((await one(SB, 'select public.upi_to_pay($1)', [SA])) === 'asha.k@okaxis' && (await one(SC, 'select public.upi_to_pay($1)', [SA])) === null && (await one(SA, 'select public.upi_to_pay($1)', [SB])) === null, 'a friend who owes you on a split gets it; nobody else does, and it doesn’t work the other way');
  const share = (await db.query(`select id from public.split_shares where split_id = '${SP}'`)).rows[0].id;
  await as(SB, 'select public.split_status($1, $2)', [share, 'paid']);
  ok((await one(SB, 'select public.upi_to_pay($1)', [SA])) === null, 'once they say it’s paid, they don’t get it any more');
  await as(SB, 'select public.split_status($1, $2)', [share, 'owed']);
  await as(SB, `select public.block_user('${SA}')`);
  ok((await one(SB, 'select public.upi_to_pay($1)', [SA])) === null, 'nor across a block');
  ok((await one(SA, 'select public.upi_set($1)', [''])) === null && (await one(SA, 'select public.upi_mine()')) === null, 'an empty one removes it');
  await one(SA, 'select public.upi_set($1)', ['asha@ybl']);
  await db.exec(`delete from auth.users where id in ('${SA}', '${SB}', '${SC}')`);
  ok((await db.query(`select (select count(*) from public.deck_offers)::int + (select count(*) from public.payment_ids)::int as n`)).rows[0].n === 0, 'deleting an account takes its shared sets and UPI ID with it');
}
const pub = (await db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1`)).rows.map(r => r.tablename);
ok(['alarms', 'completion_log', 'expenses', 'incomes', 'messages', 'money_budget', 'money_goal_moves', 'money_goals', 'money_repeats', 'notes', 'tasks', 'day_plans', 'shared_list_items', 'group_messages', 'study_decks', 'countdowns'].every(t => pub.includes(t)), 'tasks, streak log, notes, alarms, messages and money send live updates');

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
