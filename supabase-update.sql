-- Hustl update 2.16 (block and report; income and repeating money; weekly repeats, morning summary; account: recovery code, change password, delete account; the Money tab; Hustl AI; daily tasks, reminder alarms, push): run once in Supabase → SQL Editor → New query → Run. Safe to run again.
-- Adds: the expense tracker (expenses and a monthly budget, synced between your devices); daily tasks; "Important Reminders"
-- with a date and time (alarms); the device list for notifications that arrive even when Hustl is closed; and live updates.
-- (Already in supabase.sql for new projects. The every-30-seconds schedule is in supabase-push-schedule.sql.)

-- ---------------------------------------------------------------------
-- MONEY — the expense tracker: what you spent (amount, category, note, day) and your monthly budget.
-- Synced like reminders: last write wins by updated_at. Only you can see or change yours.
-- ---------------------------------------------------------------------
create table if not exists public.expenses (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  amount            numeric(12, 2) not null check (amount > 0 and amount < 10000000),
  category          text not null check (category in ('food', 'groceries', 'transport', 'shopping', 'bills', 'fun', 'health', 'study', 'other')),
  note              text not null default '' check (char_length(note) <= 200),
  spent_on          date not null,
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists expenses_user_day_idx on public.expenses (user_id, spent_on);

create table if not exists public.money_budget (
  user_id           uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  monthly           numeric(12, 2) not null default 0 check (monthly >= 0 and monthly < 10000000),
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);

-- An older edit arriving late never overwrites a newer one, and a row can't be moved to someone else.
create or replace function public.money_before_write()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.updated_at < old.updated_at then
      return null;
    end if;
    new.user_id := old.user_id;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists expenses_before_write on public.expenses;
create trigger expenses_before_write before insert or update on public.expenses
  for each row execute function public.money_before_write();
drop trigger if exists money_budget_before_write on public.money_budget;
create trigger money_budget_before_write before insert or update on public.money_budget
  for each row execute function public.money_before_write();

alter table public.expenses enable row level security;
drop policy if exists "expenses: own rows" on public.expenses;
create policy "expenses: own rows" on public.expenses for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter table public.money_budget enable row level security;
drop policy if exists "money_budget: own row" on public.money_budget;
create policy "money_budget: own row" on public.money_budget for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'expenses') then
    alter publication supabase_realtime add table public.expenses;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'money_budget') then
    alter publication supabase_realtime add table public.money_budget;
  end if;
end $$;



-- Daily tasks: a daily task comes back every day until removed; any other task belongs to one day
-- (the "day" it was added for) and is cleared after that day.
alter table public.tasks add column if not exists daily boolean not null default false;
alter table public.tasks add column if not exists day date;


-- ---------------------------------------------------------------------
-- HUSTL AI — how many assistant messages each person sent today (the "ai" Edge Function enforces a daily limit).
-- Only the server function (service key) can use this; the app has no access.
-- ---------------------------------------------------------------------
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null,
  count   integer not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;

-- Counts one message for today (UTC) and returns the new count, or null when the limit is already reached.
create or replace function public.ai_take_message(p_user uuid, p_limit integer)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into public.ai_usage as u (user_id, day, count) values (p_user, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update set count = u.count + 1
    where u.count < p_limit
  returning u.count into n;
  delete from public.ai_usage where day < (now() at time zone 'utc')::date - 7;   -- keep a week
  return n;
end $$;
revoke all on function public.ai_take_message(uuid, integer) from public, anon, authenticated;
grant execute on function public.ai_take_message(uuid, integer) to service_role;

-- ---------------------------------------------------------------------
-- ALARMS — "Important Reminders" with a date and time. Synced like tasks: last write wins by updated_at.
-- ---------------------------------------------------------------------
create table if not exists public.alarms (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text              text not null check (char_length(text) between 1 and 200),
  due_at            timestamptz not null,
  done_at           timestamptz,
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists alarms_user_idx on public.alarms (user_id);

create or replace function public.alarms_before_write()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.updated_at < old.updated_at then
      return null;               -- an older edit arrived late: keep the newer one
    end if;
    new.user_id := old.user_id;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists alarms_before_write on public.alarms;
create trigger alarms_before_write before insert or update on public.alarms
  for each row execute function public.alarms_before_write();

-- alarms: only your own
alter table public.alarms enable row level security;
drop policy if exists "alarms: own rows" on public.alarms;
create policy "alarms: own rows" on public.alarms for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));


-- ---------------------------------------------------------------------
-- PUSH — devices that get reminder alarms even when Hustl is closed (Web Push).
-- The app saves its device through save_push_subscription(); only the "push" Edge Function
-- (server side, service key) reads this table. pushed_at stops a reminder going out twice.
-- ---------------------------------------------------------------------
alter table public.alarms add column if not exists pushed_at timestamptz;

create table if not exists public.push_subscriptions (
  endpoint   text primary key,                       -- the browser's push address (unique per device + browser)
  user_id    uuid not null references auth.users (id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  tz         text,                                   -- so the notification shows the person's own time
  user_agent text,
  updated_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;   -- no policies: no direct access from the app
revoke all on public.push_subscriptions from anon, authenticated;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_tz text, p_user_agent text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000
     or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'invalid subscription' using errcode = '22023';
  end if;
  -- the device now belongs to whoever is signed in on it
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, tz, user_agent, updated_at)
  values (p_endpoint, auth.uid(), left(p_p256dh, 200), left(p_auth, 100), left(p_tz, 64), left(p_user_agent, 200), now())
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        tz = excluded.tz, user_agent = excluded.user_agent, updated_at = now();
  -- keep at most 10 devices per person (drop the oldest)
  delete from public.push_subscriptions where endpoint in (
    select endpoint from public.push_subscriptions where user_id = auth.uid() order by updated_at desc offset 10);
end $$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;
revoke all on function public.save_push_subscription(text, text, text, text, text) from public, anon;
revoke all on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text, text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'alarms') then
    alter publication supabase_realtime add table public.alarms;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks') then
    alter publication supabase_realtime add table public.tasks;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'completion_log') then
    alter publication supabase_realtime add table public.completion_log;
  end if;
end $$;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- ACCOUNT — recovery code (for a forgotten password), changing the password, deleting the account.
-- There is no email, so a recovery code (100 random bits, shown once, stored only as a hash) is the way back in.
-- Every change asks for the password again, with at most 5 wrong tries per 15 minutes.
-- ---------------------------------------------------------------------
create table if not exists public.account_security (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  code_hash    text,
  code_made_at timestamptz,
  fails        integer not null default 0,
  locked_until timestamptz
);
alter table public.account_security enable row level security;   -- no policies: only the functions below use it
revoke all on public.account_security from public, anon, authenticated;

-- Internal: is this the person's password? null = yes, otherwise 'wrong_password' or 'wait'.
create or replace function public.account_check(p_uid uuid, p_password text)
returns text language plpgsql security definer set search_path = '' as $$
declare s public.account_security; h text;
begin
  insert into public.account_security (user_id) values (p_uid) on conflict (user_id) do nothing;
  select * into s from public.account_security where user_id = p_uid for update;   -- one try at a time
  if s.locked_until > now() then return 'wait'; end if;
  select encrypted_password into h from auth.users where id = p_uid;
  if coalesce(h, '') <> '' and extensions.crypt(coalesce(p_password, ''), h) = h then
    update public.account_security set fails = 0, locked_until = null where user_id = p_uid;
    return null;
  end if;
  update public.account_security
    set locked_until = case when fails + 1 >= 5 then now() + interval '15 minutes' end,
        fails = case when fails + 1 >= 5 then 0 else fails + 1 end
    where user_id = p_uid;
  return 'wrong_password';
end $$;

-- Internal: make a new code for this person (replacing any old one), keep its hash, return it once.
create or replace function public.account_new_code(p_uid uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  letters constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   -- 32 characters, none easily confused
  b bytea := extensions.gen_random_bytes(20);
  code text := '';
begin
  for i in 0..19 loop
    code := code || substr(letters, (get_byte(b, i) & 31) + 1, 1);
  end loop;
  insert into public.account_security (user_id, code_hash, code_made_at)
  values (p_uid, encode(extensions.digest(code, 'sha256'), 'hex'), now())
  on conflict (user_id) do update set code_hash = excluded.code_hash, code_made_at = excluded.code_made_at;
  return substr(code, 1, 5) || '-' || substr(code, 6, 5) || '-' || substr(code, 11, 5) || '-' || substr(code, 16, 5);
end $$;

create or replace function public.account_bad_password(p_new text)
returns boolean language sql immutable set search_path = '' as $$
  select char_length(coalesce(p_new, '')) < 8 or octet_length(coalesce(p_new, '')) > 72;
$$;
revoke all on function public.account_check(uuid, text) from public, anon, authenticated;
revoke all on function public.account_new_code(uuid) from public, anon, authenticated;
revoke all on function public.account_bad_password(text) from public, anon, authenticated;

-- When my recovery code was made (null = I don't have one).
create or replace function public.account_code_made()
returns timestamptz language sql stable security definer set search_path = '' as $$
  select code_made_at from public.account_security where user_id = auth.uid();
$$;

-- A new recovery code, shown once. → { ok, code } or { ok: false, error }
create or replace function public.account_make_code(p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  e := public.account_check(auth.uid(), p_password);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  return jsonb_build_object('ok', true, 'code', public.account_new_code(auth.uid()));
end $$;

-- Change the password. Other devices are signed out and stop getting notifications (this one registers again).
create or replace function public.account_change_password(p_current text, p_new text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text; me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if public.account_bad_password(p_new) then return jsonb_build_object('ok', false, 'error', 'weak_password'); end if;
  e := public.account_check(me, p_current);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  update auth.users set encrypted_password = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), updated_at = now() where id = me;
  delete from auth.sessions where user_id = me and id::text <> coalesce(auth.jwt() ->> 'session_id', '');
  delete from public.push_subscriptions where user_id = me;
  return jsonb_build_object('ok', true);
end $$;

-- Forgot the password: username + recovery code → a new password, every device signed out, and a fresh code.
-- The answer is the same for an unknown username and a wrong code.
create or replace function public.account_reset_password(p_username text, p_code text, p_new text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  u text := lower(btrim(coalesce(p_username, '')));
  c text := translate(regexp_replace(upper(left(coalesce(p_code, ''), 100)), '[^0-9A-Z]', '', 'g'), 'OIL', '011');
  who uuid;
begin
  if public.account_bad_password(p_new) then return jsonb_build_object('ok', false, 'error', 'weak_password'); end if;
  if u !~ '^[a-z0-9_]{3,20}$' or char_length(c) <> 20 then return jsonb_build_object('ok', false, 'error', 'wrong_code'); end if;
  select s.user_id into who
    from auth.users a join public.account_security s on s.user_id = a.id
    where a.email = u || '@hustl.invalid' and s.code_hash = encode(extensions.digest(c, 'sha256'), 'hex')
    for update of s;   -- a code works once
  if who is null then return jsonb_build_object('ok', false, 'error', 'wrong_code'); end if;
  update auth.users set encrypted_password = extensions.crypt(p_new, extensions.gen_salt('bf', 10)), updated_at = now() where id = who;
  delete from auth.sessions where user_id = who;
  delete from public.push_subscriptions where user_id = who;
  update public.account_security set fails = 0, locked_until = null where user_id = who;
  return jsonb_build_object('ok', true, 'code', public.account_new_code(who));
end $$;

-- Deleting an account, step 1: check the password and list this person's own photos
-- (the app removes the files through the Storage API; SQL can't delete the actual files).
create or replace function public.account_delete_check(p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text; me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  e := public.account_check(me, p_password);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  return jsonb_build_object('ok', true, 'files', coalesce((
    select jsonb_agg(f.name) from (select o.name from storage.objects o
      where o.bucket_id = 'chat-media' and (storage.foldername(o.name))[1] = me::text limit 1000) f), '[]'::jsonb));
end $$;

-- Step 2: everything this person has goes with the account (tasks, streak, notes, reminders, spending, chats, follows…).
create or replace function public.account_delete(p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text; me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  e := public.account_check(me, p_password);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if exists (select 1 from storage.objects o where o.bucket_id = 'chat-media' and (storage.foldername(o.name))[1] = me::text) then
    return jsonb_build_object('ok', false, 'error', 'files_left');
  end if;
  delete from auth.users where id = me;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.account_code_made() from public, anon;
revoke all on function public.account_make_code(text) from public, anon;
revoke all on function public.account_change_password(text, text) from public, anon;
revoke all on function public.account_delete_check(text) from public, anon;
revoke all on function public.account_delete(text) from public, anon;
grant execute on function public.account_code_made() to authenticated;
grant execute on function public.account_make_code(text) to authenticated;
grant execute on function public.account_change_password(text, text) to authenticated;
grant execute on function public.account_delete_check(text) to authenticated;
grant execute on function public.account_delete(text) to authenticated;
revoke all on function public.account_reset_password(text, text, text) from public;
grant execute on function public.account_reset_password(text, text, text) to anon, authenticated;

-- Syncing only what changed since last time looks rows up by owner and server time.
create index if not exists expenses_user_changed_idx on public.expenses (user_id, server_updated_at);
create index if not exists alarms_user_changed_idx on public.alarms (user_id, server_updated_at);

-- ---------------------------------------------------------------------
-- WEEKLY REPEATS — a daily task can come back only on chosen weekdays:
-- a bit mask (1 = Sunday, 2 = Monday … 64 = Saturday); null = every day.
-- ---------------------------------------------------------------------
alter table public.tasks add column if not exists weekdays smallint check (weekdays between 1 and 127);

-- ---------------------------------------------------------------------
-- MORNING SUMMARY — one notification a day with what's on, at the time the person chose (their own time zone).
-- The "push" Edge Function claims the ones that are due on its 30-second run, so each goes out once.
-- ---------------------------------------------------------------------
create table if not exists public.summary_prefs (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  enabled    boolean not null default false,
  send_at    time not null default '08:00',
  tz         text not null default 'UTC',
  last_sent  date,
  updated_at timestamptz not null default now()
);
alter table public.summary_prefs enable row level security;
revoke all on public.summary_prefs from anon, authenticated;
grant select on public.summary_prefs to authenticated;
drop policy if exists "summary_prefs: read own" on public.summary_prefs;
create policy "summary_prefs: read own" on public.summary_prefs for select to authenticated
  using (user_id = (select auth.uid()));

-- Saves my choice (checked here). If today's time has already passed, the first one comes tomorrow.
create or replace function public.summary_save(p_enabled boolean, p_at text, p_tz text)
returns void language plpgsql security definer set search_path = '' as $$
declare t time; local_now timestamp;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(p_at, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'invalid time' using errcode = '22023'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_tz) then raise exception 'invalid time zone' using errcode = '22023'; end if;
  t := p_at::time;
  local_now := now() at time zone p_tz;
  insert into public.summary_prefs as s (user_id, enabled, send_at, tz, last_sent, updated_at)
  values (auth.uid(), coalesce(p_enabled, false), t, p_tz, case when local_now::time >= t then local_now::date end, now())
  on conflict (user_id) do update set enabled = excluded.enabled, send_at = excluded.send_at, tz = excluded.tz, updated_at = now(),
    last_sent = case when s.enabled and s.send_at = excluded.send_at and excluded.enabled then s.last_sent else coalesce(excluded.last_sent, s.last_sent) end;
end $$;
revoke all on function public.summary_save(boolean, text, text) from public, anon;
grant execute on function public.summary_save(boolean, text, text) to authenticated;

-- Server only: marks every summary that is due now (up to 2 hours late) as sent, and returns what it should say.
create or replace function public.claim_morning_summaries()
returns table (user_id uuid, tasks integer, priorities integer, unfinished integer, reminders integer, first_items text[])
language sql security definer set search_path = '' as $$
  with local as (
    select p.user_id, p.tz, p.send_at, (now() at time zone p.tz) as l from public.summary_prefs p where p.enabled
  ), due as (
    update public.summary_prefs p set last_sent = x.l::date
      from local x
      where p.user_id = x.user_id and p.last_sent is distinct from x.l::date
        and x.l >= x.l::date + x.send_at and x.l < x.l::date + x.send_at + interval '2 hours'
      returning p.user_id, p.tz, x.l::date as d
  ), open_tasks as (
    select due.user_id, t.text, t.priority, t.created_at
      from due join public.tasks t on t.user_id = due.user_id and not t.deleted
      where (t.daily and (t.weekdays is null or (t.weekdays >> extract(dow from due.d)::int) & 1 = 1)
                     and (t.done_at is null or (t.done_at at time zone due.tz)::date <> due.d))
         or (not t.daily and t.day = due.d and t.done_at is null)
  )
  select due.user_id,
    (select count(*)::int from open_tasks o where o.user_id = due.user_id),
    (select count(*)::int from open_tasks o where o.user_id = due.user_id and o.priority),
    (select count(*)::int from public.tasks t where t.user_id = due.user_id and not t.deleted and not t.daily and t.done_at is null
       and t.day < due.d and t.day >= due.d - 7),
    (select count(*)::int from public.alarms a where a.user_id = due.user_id and not a.deleted and a.done_at is null
       and (a.due_at at time zone due.tz)::date = due.d),
    (select array_agg(z.text) from (select o.text from open_tasks o where o.user_id = due.user_id
       order by o.priority desc, o.created_at limit 3) z)
  from due;
$$;
revoke all on function public.claim_morning_summaries() from public, anon, authenticated;
grant execute on function public.claim_morning_summaries() to service_role;

-- ---------------------------------------------------------------------
-- MONEY, part 2 — income, and entries that repeat every week, month or year (rent, salary, subscriptions).
-- The app adds each repeat's entry on its day, with an id made from the repeat and the date, so several
-- devices can never add the same one twice. Only you can see or change yours.
-- ---------------------------------------------------------------------
create table if not exists public.incomes (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  amount            numeric(12, 2) not null check (amount > 0 and amount < 10000000),
  category          text not null check (category in ('salary', 'pocket', 'business', 'gift', 'refund', 'other')),
  note              text not null default '' check (char_length(note) <= 200),
  spent_on          date not null,                    -- the day it came in (same name as in expenses, so both sync alike)
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create table if not exists public.money_repeats (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind              text not null check (kind in ('expense', 'income')),
  amount            numeric(12, 2) not null check (amount > 0 and amount < 10000000),
  category          text not null check (char_length(category) between 1 and 20),
  note              text not null default '' check (char_length(note) <= 200),
  every             text not null check (every in ('week', 'month', 'year')),
  starts_on         date not null,
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists incomes_user_changed_idx on public.incomes (user_id, server_updated_at);
create index if not exists money_repeats_user_changed_idx on public.money_repeats (user_id, server_updated_at);

drop trigger if exists incomes_before_write on public.incomes;
create trigger incomes_before_write before insert or update on public.incomes
  for each row execute function public.money_before_write();
drop trigger if exists money_repeats_before_write on public.money_repeats;
create trigger money_repeats_before_write before insert or update on public.money_repeats
  for each row execute function public.money_before_write();

alter table public.incomes enable row level security;
drop policy if exists "incomes: own rows" on public.incomes;
create policy "incomes: own rows" on public.incomes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter table public.money_repeats enable row level security;
drop policy if exists "money_repeats: own rows" on public.money_repeats;
create policy "money_repeats: own rows" on public.money_repeats for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'incomes') then
    alter publication supabase_realtime add table public.incomes;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'money_repeats') then
    alter publication supabase_realtime add table public.money_repeats;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- CHAT SAFETY — blocking and reporting.
-- Blocking ends the follow both ways, and neither can follow, find or message the other until it is undone.
-- The blocked person isn't told: they can't read this table, and looking the blocker up finds no one.
-- ---------------------------------------------------------------------
create table if not exists public.blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index if not exists blocks_blocked_idx on public.blocks (blocked_id);
alter table public.blocks enable row level security;   -- no policies: only the functions below use it
revoke all on public.blocks from public, anon, authenticated;

-- Internal: has either of these two people blocked the other?
create or replace function public.is_blocked(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blocks where (blocker_id = a and blocked_id = b) or (blocker_id = b and blocked_id = a));
$$;
revoke all on function public.is_blocked(uuid, uuid) from public, anon, authenticated;

create or replace function public.block_user(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_id is null or p_id = me or not exists (select 1 from public.profiles where id = p_id) then raise exception 'no such person' using errcode = '22023'; end if;
  -- the same locks as follows_limit, so a follow at this very moment can't slip past
  perform pg_advisory_xact_lock(hashtext('hustl-follow:' || least(me, p_id)::text));
  perform pg_advisory_xact_lock(hashtext('hustl-follow:' || greatest(me, p_id)::text));
  if (select count(*) from public.blocks where blocker_id = me) >= 500 then raise exception 'block limit' using errcode = 'P0001'; end if;
  insert into public.blocks (blocker_id, blocked_id) values (me, p_id) on conflict do nothing;
  delete from public.follows where (follower_id = me and followee_id = p_id) or (follower_id = p_id and followee_id = me);
end $$;

create or replace function public.unblock_user(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.blocks where blocker_id = auth.uid() and blocked_id = p_id;
$$;

create or replace function public.my_blocks()
returns table (id uuid, handle text, display_name text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.handle, p.display_name from public.blocks b join public.profiles p on p.id = b.blocked_id
  where b.blocker_id = auth.uid() order by b.created_at desc;
$$;

-- A block stops new follows either way…
create or replace function public.follows_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Always lock the two people in the same order, so two people following each other at once can't deadlock.
  perform pg_advisory_xact_lock(hashtext('hustl-follow:' || least(new.follower_id, new.followee_id)::text));
  perform pg_advisory_xact_lock(hashtext('hustl-follow:' || greatest(new.follower_id, new.followee_id)::text));
  if public.is_blocked(new.follower_id, new.followee_id) then
    raise exception 'cannot follow' using errcode = 'P0001';
  end if;
  if (select count(*) from public.follows where follower_id = new.follower_id) >= 50 then
    raise exception 'follow limit: you can follow up to 50 people' using errcode = 'P0001';
  end if;
  if (select count(*) from public.follows where followee_id = new.followee_id) >= 50 then
    raise exception 'follower limit: this person already has 50 followers' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- …and chatting, whatever the follows say…
create or replace function public.is_mutual(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.follows where follower_id = a and followee_id = b)
     and exists (select 1 from public.follows where follower_id = b and followee_id = a)
     and not public.is_blocked(a, b);
$$;

-- …and someone who blocked you can't be found (it looks like nobody has that User ID).
create or replace function public.lookup_profile(p_handle text)
returns table (id uuid, handle text, display_name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.handle, p.display_name from public.profiles p
  where auth.uid() is not null and p.handle = lower(btrim(p_handle))
    and not exists (select 1 from public.blocks b where b.blocker_id = p.id and b.blocked_id = auth.uid());
$$;

-- Reports: only the person who runs Hustl reads them (Supabase → Table Editor → reports).
-- The messages are copied here by the server from the real conversation, so they can't be made up or changed,
-- and they are still there after the chat's 7 days.
create table if not exists public.reports (
  id          uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reported_id uuid not null references public.profiles (id) on delete cascade,
  reason      text not null check (reason in ('spam', 'harassment', 'inappropriate', 'impersonation', 'other')),
  details     text not null default '' check (char_length(details) <= 500),
  messages    jsonb not null default '[]'::jsonb,
  status      text not null default 'new',
  created_at  timestamptz not null default now()
);
create index if not exists reports_reporter_idx on public.reports (reporter_id, created_at desc);
alter table public.reports enable row level security;   -- no policies: the app can send reports, never read them
revoke all on public.reports from public, anon, authenticated;

create or replace function public.report_user(p_id uuid, p_reason text, p_details text, p_include boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); chat jsonb := '[]'::jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_id is null or p_id = me then raise exception 'no such person' using errcode = '22023'; end if;
  -- only someone you have actually dealt with: a follow, a chat, or someone you blocked
  if not exists (select 1 from public.follows where (follower_id = me and followee_id = p_id) or (follower_id = p_id and followee_id = me))
     and not exists (select 1 from public.messages where (sender_id = me and recipient_id = p_id) or (sender_id = p_id and recipient_id = me))
     and not exists (select 1 from public.blocks where blocker_id = me and blocked_id = p_id) then
    raise exception 'no such person' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('hustl-report:' || me::text));
  if exists (select 1 from public.reports where reporter_id = me and reported_id = p_id and created_at > now() - interval '1 day') then
    return jsonb_build_object('ok', false, 'error', 'already');
  end if;
  if (select count(*) from public.reports where reporter_id = me and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'error', 'too_many');
  end if;
  if p_include then
    select coalesce(jsonb_agg(jsonb_build_object('from', case when m.sender_id = me then 'reporter' else 'reported' end,
             'at', m.created_at, 'text', m.body, 'photo', m.media_path) order by m.created_at), '[]'::jsonb) into chat
      from (select * from public.messages x where (x.sender_id = me and x.recipient_id = p_id) or (x.sender_id = p_id and x.recipient_id = me)
            order by x.created_at desc limit 30) m;
  end if;
  insert into public.reports (reporter_id, reported_id, reason, details, messages)
  values (me, p_id, p_reason, left(btrim(coalesce(p_details, '')), 500), chat);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.block_user(uuid) from public, anon;
revoke all on function public.unblock_user(uuid) from public, anon;
revoke all on function public.my_blocks() from public, anon;
revoke all on function public.report_user(uuid, text, text, boolean) from public, anon;
grant execute on function public.block_user(uuid) to authenticated;
grant execute on function public.unblock_user(uuid) to authenticated;
grant execute on function public.my_blocks() to authenticated;
grant execute on function public.report_user(uuid, text, text, boolean) to authenticated;

notify pgrst, 'reload schema';
