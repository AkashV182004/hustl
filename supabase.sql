-- =====================================================================
-- Hustl — Supabase schema, Row Level Security and storage policies.
-- Run this whole file once in Supabase → SQL Editor → New query → Run.
-- It is safe to run again (everything is "create if not exists" / replace).
-- =====================================================================


-- ---------------------------------------------------------------------
-- PROFILES — one per user, with a public "User ID" handle like vinyl-fox-4821
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  handle       text not null unique check (handle ~ '^[a-z]+-[a-z]+-[0-9]{4}$'),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 40),
  created_at   timestamptz not null default now()
);

-- Creates a profile with a random, unique handle for the given user (no-op if one exists).
create or replace function public.create_profile_for(uid uuid)
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  adj  text[] := array['vinyl','velvet','amber','mellow','groovy','golden','dusty','smoky','electric','acoustic','cosmic','funky','silver','lucky','quiet','wild','rosy','misty','sunny','jazzy'];
  noun text[] := array['fox','owl','tiger','raven','otter','lynx','sparrow','wolf','heron','badger','falcon','panda','whale','moth','hare','crane','finch','bison','koala','gecko'];
  a text; n text; p public.profiles; tries int := 0;
begin
  select * into p from public.profiles where id = uid;
  if found then return p; end if;
  loop
    a := adj[1 + floor(random() * array_length(adj, 1))::int];
    n := noun[1 + floor(random() * array_length(noun, 1))::int];
    begin
      insert into public.profiles (id, handle, display_name)
      values (uid, a || '-' || n || '-' || lpad(floor(random() * 10000)::int::text, 4, '0'), initcap(a || ' ' || n))
      returning * into p;
      return p;
    exception when unique_violation then
      tries := tries + 1;
      if tries > 25 then raise; end if;
    end;
  end loop;
end $$;
revoke all on function public.create_profile_for(uuid) from public, anon, authenticated;

-- New sign-ups get a profile automatically (named after their username, if they have one).
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.create_profile_for(new.id);
  if coalesce(new.raw_user_meta_data ->> 'username', '') <> '' then
    update public.profiles set display_name = new.raw_user_meta_data ->> 'username' where id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- The app calls this after login so users created before this file was run also get a profile.
create or replace function public.ensure_profile()
returns public.profiles language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  return public.create_profile_for(auth.uid());
end $$;
revoke all on function public.ensure_profile() from public, anon;
grant execute on function public.ensure_profile() to authenticated;

-- ---------------------------------------------------------------------
-- USERNAME ACCOUNTS — people sign up and sign in with a username + password.
-- The account is a normal Supabase Auth user, so Supabase checks the password and issues the session,
-- and every security rule in this file keeps working. The username maps to an internal address
-- "<username>@hustl.invalid" (".invalid" can never receive email; nothing is ever sent).
-- The password is stored only as a bcrypt hash, never as plain text.
-- ---------------------------------------------------------------------
create or replace function public.register_user(p_username text, p_password text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  u    text := lower(btrim(coalesce(p_username, '')));
  uid  uuid := gen_random_uuid();
  addr text;
begin
  if u !~ '^[a-z0-9_]{3,20}$' then raise exception 'invalid username' using errcode = '22023'; end if;
  if char_length(coalesce(p_password, '')) not between 8 and 72 then raise exception 'weak password' using errcode = '22023'; end if;
  addr := u || '@hustl.invalid';
  if exists (select 1 from auth.users where lower(email) = addr) then raise exception 'username taken' using errcode = '23505'; end if;

  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', addr,
          extensions.crypt(p_password, extensions.gen_salt('bf', 10)), now(),
          '{"provider":"email","providers":["email"]}', jsonb_build_object('username', u), now(), now(),
          '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text,
          jsonb_build_object('sub', uid::text, 'email', addr, 'email_verified', true), 'email', now(), now(), now());
end $$;
revoke all on function public.register_user(text, text) from public;
grant execute on function public.register_user(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- TASKS — synced between a user's own devices. Last write wins by updated_at.
-- ---------------------------------------------------------------------
create table if not exists public.tasks (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  text              text not null check (char_length(text) between 1 and 500),
  created_at        timestamptz not null,
  done_at           timestamptz,
  updated_at        timestamptz not null,
  deleted           boolean not null default false,
  server_updated_at timestamptz not null default clock_timestamp()  -- set by the server; used as the pull cursor
);
create index if not exists tasks_user_server_updated_idx on public.tasks (user_id, server_updated_at);

-- Top Priorities on the Daily Track page: a task can be marked as a priority.
alter table public.tasks add column if not exists priority boolean not null default false;

-- Daily tasks: a daily task comes back every day until removed; any other task belongs to one day
-- (the "day" it was added for) and is cleared after that day.
alter table public.tasks add column if not exists daily boolean not null default false;
alter table public.tasks add column if not exists day date;

create or replace function public.tasks_before_write()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.updated_at < old.updated_at then
      return null;               -- an older edit arrived late: keep the newer one (last write wins)
    end if;
    new.user_id := old.user_id;  -- a task can never move to another account
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists tasks_before_write on public.tasks;
create trigger tasks_before_write before insert or update on public.tasks
  for each row execute function public.tasks_before_write();

-- ---------------------------------------------------------------------
-- NOTES — the Daily Track page's "Notes & Ideas" and "Important Reminders" (one of each per person).
-- Synced like tasks: last write wins by updated_at.
-- ---------------------------------------------------------------------
create table if not exists public.notes (
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind              text not null check (kind in ('notes', 'reminders')),
  body              text not null default '' check (char_length(body) <= 5000),
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, kind)
);

create or replace function public.notes_before_write()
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
drop trigger if exists notes_before_write on public.notes;
create trigger notes_before_write before insert or update on public.notes
  for each row execute function public.notes_before_write();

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
-- COMPLETION LOG — { day: count } per user. Merged by keeping the larger count.
-- ---------------------------------------------------------------------
create table if not exists public.completion_log (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day        date not null,
  count      integer not null check (count between 0 and 100000),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

create or replace function public.completion_log_before_update()
returns trigger language plpgsql as $$
begin
  new.count := greatest(new.count, old.count);
  new.user_id := old.user_id;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists completion_log_before_update on public.completion_log;
create trigger completion_log_before_update before update on public.completion_log
  for each row execute function public.completion_log_before_update();

-- ---------------------------------------------------------------------
-- FOLLOWS — chatting needs a mutual follow
-- ---------------------------------------------------------------------
create table if not exists public.follows (
  follower_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index if not exists follows_followee_idx on public.follows (followee_id);

-- Limits: each person can follow at most 50 people and have at most 50 followers.
-- The locks stop two follows at the same moment from slipping past the limit together.
create or replace function public.follows_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Always lock the two people in the same order, so two people following each other at once can't deadlock.
  perform pg_advisory_xact_lock(hashtext('hustl-follow:' || least(new.follower_id, new.followee_id)::text));
  perform pg_advisory_xact_lock(hashtext('hustl-follow:' || greatest(new.follower_id, new.followee_id)::text));
  if (select count(*) from public.follows where follower_id = new.follower_id) >= 50 then
    raise exception 'follow limit: you can follow up to 50 people' using errcode = 'P0001';
  end if;
  if (select count(*) from public.follows where followee_id = new.followee_id) >= 50 then
    raise exception 'follower limit: this person already has 50 followers' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists follows_limit on public.follows;
create trigger follows_limit before insert on public.follows
  for each row execute function public.follows_limit();

create or replace function public.is_mutual(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.follows where follower_id = a and followee_id = b)
     and exists (select 1 from public.follows where follower_id = b and followee_id = a);
$$;
revoke all on function public.is_mutual(uuid, uuid) from public, anon;
grant execute on function public.is_mutual(uuid, uuid) to authenticated;

-- Look up someone by their User ID (handle) so you can follow them.
create or replace function public.lookup_profile(p_handle text)
returns table (id uuid, handle text, display_name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.handle, p.display_name from public.profiles p
  where auth.uid() is not null and p.handle = lower(btrim(p_handle));
$$;
revoke all on function public.lookup_profile(text) from public, anon;
grant execute on function public.lookup_profile(text) to authenticated;

-- ---------------------------------------------------------------------
-- MESSAGES — only between two users who follow each other
-- ---------------------------------------------------------------------
create table if not exists public.messages (
  id           uuid primary key default gen_random_uuid(),   -- the app sends its own id so offline retries never duplicate
  sender_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  body         text check (char_length(body) <= 4000),
  media_path   text,
  media_type   text check (media_type in ('image', 'video')),
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  check (sender_id <> recipient_id),
  check (body is not null or media_path is not null),
  check ((media_path is null) = (media_type is null))
);
create index if not exists messages_pair_idx on public.messages (sender_id, recipient_id, created_at desc);
create index if not exists messages_recipient_idx on public.messages (recipient_id, created_at desc);

create or replace function public.messages_before_insert()
returns trigger language plpgsql as $$
begin
  new.created_at := now();   -- server time, never the client's
  new.read_at := null;
  return new;
end $$;
drop trigger if exists messages_before_insert on public.messages;
create trigger messages_before_insert before insert on public.messages
  for each row execute function public.messages_before_insert();

-- Real-time delivery (Supabase Realtime respects the RLS policies below).
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
  -- Tasks and the streak log too, so a change on one device shows up on the others straight away.
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks') then
    alter publication supabase_realtime add table public.tasks;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'completion_log') then
    alter publication supabase_realtime add table public.completion_log;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notes') then
    alter publication supabase_realtime add table public.notes;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'alarms') then
    alter publication supabase_realtime add table public.alarms;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- ROW LEVEL SECURITY
-- ---------------------------------------------------------------------
alter table public.profiles       enable row level security;
alter table public.tasks          enable row level security;
alter table public.completion_log enable row level security;
alter table public.follows        enable row level security;
alter table public.messages       enable row level security;

-- Column-level limits: users may only change their display name, and only mark messages read.
revoke update on public.profiles from anon, authenticated;
grant  update (display_name) on public.profiles to authenticated;
revoke update on public.messages from anon, authenticated;
grant  update (read_at) on public.messages to authenticated;

-- profiles: see yourself, and anyone you follow or who follows you
drop policy if exists "profiles: read self and connections" on public.profiles;
create policy "profiles: read self and connections" on public.profiles for select to authenticated
  using (id = (select auth.uid())
         or exists (select 1 from public.follows f
                    where (f.follower_id = (select auth.uid()) and f.followee_id = profiles.id)
                       or (f.followee_id = (select auth.uid()) and f.follower_id = profiles.id)));
drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- tasks: only your own
drop policy if exists "tasks: own rows" on public.tasks;
create policy "tasks: own rows" on public.tasks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- notes: only your own
alter table public.notes enable row level security;
drop policy if exists "notes: own rows" on public.notes;
create policy "notes: own rows" on public.notes for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- alarms: only your own
alter table public.alarms enable row level security;
drop policy if exists "alarms: own rows" on public.alarms;
create policy "alarms: own rows" on public.alarms for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- completion log: only your own
drop policy if exists "completion_log: own rows" on public.completion_log;
create policy "completion_log: own rows" on public.completion_log for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- follows: see the ones involving you; create/delete only your own
drop policy if exists "follows: read mine" on public.follows;
create policy "follows: read mine" on public.follows for select to authenticated
  using (follower_id = (select auth.uid()) or followee_id = (select auth.uid()));
drop policy if exists "follows: follow" on public.follows;
create policy "follows: follow" on public.follows for insert to authenticated
  with check (follower_id = (select auth.uid()));
drop policy if exists "follows: unfollow" on public.follows;
create policy "follows: unfollow" on public.follows for delete to authenticated
  using (follower_id = (select auth.uid()));

-- messages: read/send only within a mutual follow; recipient may mark as read.
-- Notes last 7 days: older ones are hidden at once and deleted by purge_expired_messages().
drop policy if exists "messages: read mutual" on public.messages;
create policy "messages: read mutual" on public.messages for select to authenticated
  using ((sender_id = (select auth.uid()) or recipient_id = (select auth.uid()))
         and public.is_mutual(sender_id, recipient_id)
         and created_at > now() - interval '7 days');
drop policy if exists "messages: send mutual" on public.messages;
create policy "messages: send mutual" on public.messages for insert to authenticated
  with check (sender_id = (select auth.uid())
              and public.is_mutual(sender_id, recipient_id)
              and (media_path is null
                   or media_path like (sender_id::text || '/' || recipient_id::text || '/%')));
drop policy if exists "messages: mark read" on public.messages;
create policy "messages: mark read" on public.messages for update to authenticated
  using (recipient_id = (select auth.uid()) and public.is_mutual(sender_id, recipient_id)
         and created_at > now() - interval '7 days')
  with check (recipient_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- STORAGE — private bucket "chat-media", files at {sender}/{recipient}/{uuid}.{ext}
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-media', 'chat-media', false, 52428800,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.chat_media_access(object_name text, writing boolean)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  parts text[] := storage.foldername(object_name);
  me uuid := auth.uid();
  a uuid; b uuid;
begin
  if me is null or coalesce(array_length(parts, 1), 0) < 2 then return false; end if;
  begin
    a := parts[1]::uuid; b := parts[2]::uuid;
  exception when others then return false;
  end;
  if writing then return a = me and public.is_mutual(a, b); end if;
  return (me = a or me = b) and public.is_mutual(a, b);
end $$;
revoke all on function public.chat_media_access(text, boolean) from public, anon;
grant execute on function public.chat_media_access(text, boolean) to authenticated;

drop policy if exists "chat-media: read mutual" on storage.objects;
create policy "chat-media: read mutual" on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and public.chat_media_access(name, false)
         and created_at > now() - interval '7 days');   -- photos disappear with their notes
drop policy if exists "chat-media: read own" on storage.objects;   -- you always see your own uploads (needed to delete them)
create policy "chat-media: read own" on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "chat-media: upload mutual" on storage.objects;
create policy "chat-media: upload mutual" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-media' and public.chat_media_access(name, true));
drop policy if exists "chat-media: delete own" on storage.objects;
create policy "chat-media: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'chat-media' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Your own photos that are past 7 days. The app deletes these through the Storage API
-- (deleting rows here with SQL would leave the actual files behind).
create or replace function public.my_expired_media()
returns setof text language sql stable security definer set search_path = public as $$
  select name from storage.objects
  where bucket_id = 'chat-media' and (storage.foldername(name))[1] = auth.uid()::text
    and created_at < now() - interval '7 days'
  order by created_at limit 1000;
$$;
revoke all on function public.my_expired_media() from public, anon;
grant execute on function public.my_expired_media() to authenticated;

-- ---------------------------------------------------------------------
-- DISAPPEARING NOTES — chat messages are deleted 7 days after they're sent.
-- An hourly job does it (pg_cron); the app also calls the function once per session as a backstop.
-- ---------------------------------------------------------------------
create or replace function public.purge_expired_messages()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from public.messages where created_at < now() - interval '7 days';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.purge_expired_messages() from public, anon;
grant execute on function public.purge_expired_messages() to authenticated;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.schedule('hustl-purge-expired-messages', '7 * * * *', 'select public.purge_expired_messages()');
exception when others then
  raise notice 'pg_cron is not available, so old notes are hidden right away and deleted when someone opens the app.';
end $$;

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

-- ---------------------------------------------------------------------
-- REPEATING REMINDERS — due_at is the next time it rings. starts_at (in the time zone tz) is the first time;
-- the others follow from it every day, on chosen weekdays, every month or every year.
-- ---------------------------------------------------------------------
alter table public.alarms add column if not exists repeat text check (repeat in ('day', 'week', 'month', 'year'));
alter table public.alarms add column if not exists weekdays smallint check (weekdays between 1 and 127);
alter table public.alarms add column if not exists starts_at timestamptz;
alter table public.alarms add column if not exists tz text check (char_length(tz) <= 64);

-- The latest time (up to p_now) a repeating reminder was due. The 31st becomes the last day of a shorter month.
create or replace function public.alarm_latest(p_starts timestamptz, p_repeat text, p_weekdays smallint, p_tz text, p_now timestamptz)
returns timestamptz language plpgsql stable set search_path = '' as $$
declare s timestamp := p_starts at time zone p_tz; l timestamp := p_now at time zone p_tz; c timestamp; n integer; step interval;
begin
  if p_now < p_starts then return null; end if;
  if p_repeat in ('day', 'week') then
    for i in 0..7 loop
      c := l::date - i + s::time;
      if c <= l and c >= s and (p_repeat = 'day' or p_weekdays is null or (p_weekdays >> extract(dow from c)::int) & 1 = 1) then return c at time zone p_tz; end if;
    end loop;
    return null;
  end if;
  step := case p_repeat when 'month' then interval '1 month' else interval '1 year' end;
  n := (extract(year from l)::int - extract(year from s)::int) * (case p_repeat when 'month' then 12 else 1 end)
     + (case p_repeat when 'month' then extract(month from l)::int - extract(month from s)::int else 0 end);
  while n >= 0 loop
    c := s + n * step;
    if c <= l then return c at time zone p_tz; end if;
    n := n - 1;
  end loop;
  return null;
end $$;
revoke all on function public.alarm_latest(timestamptz, text, smallint, text, timestamptz) from public, anon, authenticated;

-- Server only: a repeating reminder nobody dismissed moves on to its newest time, so it rings again.
-- updated_at becomes that time (not now), so anything a person does about it afterwards is newer and wins.
create or replace function public.advance_repeating_alarms()
returns integer language plpgsql security definer set search_path = '' as $$
declare a record; l timestamptz; n integer := 0;
begin
  for a in select * from public.alarms x where x.repeat is not null and not x.deleted and x.starts_at is not null and x.tz is not null
             and x.due_at < now() limit 1000 loop
    begin
      l := public.alarm_latest(a.starts_at, a.repeat, a.weekdays, a.tz, now());
      if l is not null and l > a.due_at then
        update public.alarms set due_at = l, done_at = null, updated_at = greatest(a.updated_at, l) where id = a.id and due_at = a.due_at;
        n := n + 1;
      end if;
    exception when others then null;   -- one bad row (say, an unknown time zone) never stops the others
    end;
  end loop;
  return n;
end $$;
revoke all on function public.advance_repeating_alarms() from public, anon, authenticated;
grant execute on function public.advance_repeating_alarms() to service_role;

-- ---------------------------------------------------------------------
-- CHAT NOTIFICATIONS — a new message notifies the other person's devices, even with Hustl closed.
-- message_pushes remembers which messages have been handled, so each goes out once.
-- ---------------------------------------------------------------------
create table if not exists public.notify_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  chat    boolean not null default true,    -- notify me about new messages
  preview boolean not null default true     -- show what they say
);
alter table public.notify_prefs enable row level security;
revoke all on public.notify_prefs from anon, authenticated;
grant select on public.notify_prefs to authenticated;
drop policy if exists "notify_prefs: read own" on public.notify_prefs;
create policy "notify_prefs: read own" on public.notify_prefs for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.notify_save(p_chat boolean, p_preview boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  insert into public.notify_prefs (user_id, chat, preview) values (auth.uid(), coalesce(p_chat, true), coalesce(p_preview, true))
  on conflict (user_id) do update set chat = excluded.chat, preview = excluded.preview;
end $$;
revoke all on function public.notify_save(boolean, boolean) from public, anon;
grant execute on function public.notify_save(boolean, boolean) to authenticated;

create table if not exists public.message_pushes (
  message_id uuid primary key references public.messages (id) on delete cascade,
  at         timestamptz not null default now()
);
alter table public.message_pushes enable row level security;
revoke all on public.message_pushes from public, anon, authenticated;
create index if not exists messages_created_idx on public.messages (created_at);

-- Server only: unread messages of the last 10 minutes that haven't been notified yet (optionally only one sender's).
create or replace function public.claim_message_pushes(p_sender uuid default null)
returns table (sender_id uuid, recipient_id uuid, sender_name text, body text, photo boolean, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.message_pushes (message_id)
    select m.id from public.messages m
    where m.created_at > now() - interval '10 minutes' and m.read_at is null and (p_sender is null or m.sender_id = p_sender)
      and public.is_mutual(m.sender_id, m.recipient_id)
    on conflict do nothing
    returning message_id
  )
  select m.sender_id, m.recipient_id, p.display_name, left(m.body, 300), m.media_path is not null, coalesce(n.preview, true)
  from fresh f join public.messages m on m.id = f.message_id join public.profiles p on p.id = m.sender_id
  left join public.notify_prefs n on n.user_id = m.recipient_id
  where coalesce(n.chat, true) order by m.created_at;
$$;
revoke all on function public.claim_message_pushes(uuid) from public, anon, authenticated;
grant execute on function public.claim_message_pushes(uuid) to service_role;

-- ---------------------------------------------------------------------
-- REPORT ALERTS — the person who runs Hustl is told about new reports, and can read them in the app.
-- Make yourself an admin once, in the SQL Editor (use your own username):
--   insert into public.admins select id from auth.users where email = 'your_username@hustl.invalid' on conflict do nothing;
-- ---------------------------------------------------------------------
create table if not exists public.admins (user_id uuid primary key references auth.users (id) on delete cascade);
alter table public.admins enable row level security;   -- no policies: nobody can read it or add themselves
revoke all on public.admins from public, anon, authenticated;
alter table public.reports add column if not exists alerted_at timestamptz;

create or replace function public.am_i_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
create or replace function public.admin_reports()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.am_i_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x.j) from (
    select jsonb_build_object('id', r.id, 'at', r.created_at, 'reason', r.reason, 'details', r.details, 'messages', r.messages,
      'reporter', a.handle, 'reporter_name', a.display_name, 'reported', b.handle, 'reported_name', b.display_name,
      'total', (select count(*) from public.reports t where t.reported_id = r.reported_id)) as j
    from public.reports r join public.profiles a on a.id = r.reporter_id join public.profiles b on b.id = r.reported_id
    where r.status = 'new' order by r.created_at desc limit 100) x), '[]'::jsonb);
end $$;
create or replace function public.admin_report_done(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.am_i_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.reports set status = 'done' where id = p_id;
end $$;
revoke all on function public.am_i_admin() from public, anon;
revoke all on function public.admin_reports() from public, anon;
revoke all on function public.admin_report_done(uuid) from public, anon;
grant execute on function public.am_i_admin() to authenticated;
grant execute on function public.admin_reports() to authenticated;
grant execute on function public.admin_report_done(uuid) to authenticated;

-- Server only: new reports nobody has been told about, for each admin. Waits until there is an admin.
create or replace function public.claim_report_alerts()
returns table (user_id uuid, reports integer, reason text)
language sql security definer set search_path = '' as $$
  with fresh as (
    update public.reports r set alerted_at = now()
    where r.alerted_at is null and r.status = 'new' and exists (select 1 from public.admins) returning r.reason
  )
  select a.user_id, (select count(*)::int from fresh), (select min(f.reason) from fresh f)
  from public.admins a where exists (select 1 from fresh);
$$;
revoke all on function public.claim_report_alerts() from public, anon, authenticated;
grant execute on function public.claim_report_alerts() to service_role;

-- ---------------------------------------------------------------------
-- HUSTL AI, 18 AND OVER — asked once. Only the answer (adult or not) is kept, never the birth date.
-- The "ai" function refuses anyone without a yes. After a "no" it can be answered again in 30 days.
-- ---------------------------------------------------------------------
create table if not exists public.ai_age (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  adult       boolean not null,
  answered_at timestamptz not null default now()
);
alter table public.ai_age enable row level security;
revoke all on public.ai_age from public, anon, authenticated;

create or replace function public.ai_age_get()
returns text language sql stable security definer set search_path = '' as $$
  select case when a.adult then 'adult' when a.answered_at > now() - interval '30 days' then 'minor' end
  from public.ai_age a where a.user_id = auth.uid();
$$;
create or replace function public.ai_age_set(p_birth text)
returns text language plpgsql security definer set search_path = '' as $$
declare b date; was public.ai_age; ok boolean;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(p_birth, '') !~ '^[12][0-9]{3}-(0[1-9]|1[0-2])$' then raise exception 'invalid month' using errcode = '22023'; end if;
  b := (p_birth || '-01')::date;
  if b > current_date or b < date '1900-01-01' then raise exception 'invalid month' using errcode = '22023'; end if;
  select * into was from public.ai_age where user_id = auth.uid() for update;
  if was.adult then return 'adult'; end if;
  if was.answered_at > now() - interval '30 days' then return 'minor'; end if;   -- no trying again straight away
  ok := b + interval '18 years' + interval '1 month' <= current_date;            -- the whole birth month has passed
  insert into public.ai_age (user_id, adult) values (auth.uid(), ok)
  on conflict (user_id) do update set adult = excluded.adult, answered_at = now();
  return case when ok then 'adult' else 'minor' end;
end $$;
revoke all on function public.ai_age_get() from public, anon;
revoke all on function public.ai_age_set(text) from public, anon;
grant execute on function public.ai_age_get() to authenticated;
grant execute on function public.ai_age_set(text) to authenticated;

-- ---------------------------------------------------------------------
-- TASK DETAILS — steps inside a task, the person's own order, and one tag.
-- A step is { id, t: words, d: the day it was ticked or null } (a repeating task's steps start again each day).
-- pos is only set once a task has been moved; until then its place follows from when it was added.
-- ---------------------------------------------------------------------
alter table public.tasks add column if not exists subtasks jsonb
  check (case when jsonb_typeof(subtasks) = 'array' then jsonb_array_length(subtasks) <= 20 and char_length(subtasks::text) <= 6000 else subtasks is null end);
alter table public.tasks add column if not exists pos double precision;
alter table public.tasks add column if not exists tag text check (char_length(tag) between 1 and 20);

-- ---------------------------------------------------------------------
-- MONEY, part 3 — a budget per category, bill reminders (and one-off bills), savings goals.
-- ---------------------------------------------------------------------
alter table public.money_budget add column if not exists cats jsonb
  check (cats is null or (jsonb_typeof(cats) = 'object' and char_length(cats::text) <= 600));
alter table public.money_repeats add column if not exists remind smallint check (remind in (0, 1, 3, 7));   -- days before; null = no reminder
alter table public.money_repeats add column if not exists tz text check (char_length(tz) <= 64);
alter table public.money_repeats drop constraint if exists money_repeats_every_check;
alter table public.money_repeats add constraint money_repeats_every_check check (every in ('once', 'week', 'month', 'year'));

create table if not exists public.money_goals (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 60),
  target            numeric(12, 2) not null check (target > 0 and target < 10000000),
  due_on            date,
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
-- What's saved is the sum of these, so two devices adding at once both count.
create table if not exists public.money_goal_moves (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  goal_id           uuid not null,
  amount            numeric(12, 2) not null check (amount <> 0 and abs(amount) < 10000000),
  moved_on          date not null,
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists money_goals_user_changed_idx on public.money_goals (user_id, server_updated_at);
create index if not exists money_goal_moves_user_changed_idx on public.money_goal_moves (user_id, server_updated_at);
drop trigger if exists money_goals_before_write on public.money_goals;
create trigger money_goals_before_write before insert or update on public.money_goals
  for each row execute function public.money_before_write();
drop trigger if exists money_goal_moves_before_write on public.money_goal_moves;
create trigger money_goal_moves_before_write before insert or update on public.money_goal_moves
  for each row execute function public.money_before_write();
alter table public.money_goals enable row level security;
drop policy if exists "money_goals: own rows" on public.money_goals;
create policy "money_goals: own rows" on public.money_goals for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
alter table public.money_goal_moves enable row level security;
drop policy if exists "money_goal_moves: own rows" on public.money_goal_moves;
create policy "money_goal_moves: own rows" on public.money_goal_moves for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'money_goals') then
    alter publication supabase_realtime add table public.money_goals;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'money_goal_moves') then
    alter publication supabase_realtime add table public.money_goal_moves;
  end if;
end $$;

-- Is a bill due on this day? The 31st becomes the last day of a shorter month (as in the app).
create or replace function public.bill_on(p_starts date, p_every text, p_day date)
returns boolean language sql immutable set search_path = '' as $$
  select p_day >= p_starts and case p_every
    when 'once' then p_day = p_starts
    when 'week' then (p_day - p_starts) % 7 = 0
    when 'month' then x.same
    when 'year' then x.same and extract(month from p_day) = extract(month from p_starts)
    else false end
  from (select extract(day from p_day) = least(extract(day from p_starts),
    extract(day from date_trunc('month', p_day::timestamp) + interval '1 month' - interval '1 day')) as same) x;
$$;
-- The id the app gives a repeat's entry on one day (madeId in app.js).
create or replace function public.repeat_entry_id(p_repeat uuid, p_day date)
returns uuid language plpgsql immutable set search_path = '' as $$
declare h bytea := substring(sha256(convert_to('hustl-repeat:' || p_repeat || ':' || to_char(p_day, 'YYYY-MM-DD'), 'UTF8')) from 1 for 16);
begin
  h := set_byte(h, 6, (get_byte(h, 6) & 15) | 128);
  h := set_byte(h, 8, (get_byte(h, 8) & 63) | 128);
  return encode(h, 'hex')::uuid;
end $$;
-- Each bill is announced once.
create table if not exists public.bill_pushes (
  repeat_id uuid not null references public.money_repeats (id) on delete cascade,
  due_on    date not null,
  at        timestamptz not null default now(),
  primary key (repeat_id, due_on)
);
alter table public.bill_pushes enable row level security;
revoke all on public.bill_pushes from public, anon, authenticated;

-- Server only: bills coming up that their owner asked to be reminded of, between 9 and 11 in the morning there.
-- One that is already paid is left out.
create or replace function public.claim_bill_reminders()
returns table (user_id uuid, note text, category text, amount numeric, due_on date, days integer)
language plpgsql security definer set search_path = '' as $$
declare r record; l timestamp; d date;
begin
  for r in select x.id, x.user_id, x.note, x.category, x.amount, x.every, x.starts_on, x.remind, x.tz from public.money_repeats x
           where x.remind is not null and x.kind = 'expense' and not x.deleted and x.tz is not null loop
    begin
      l := now() at time zone r.tz;
      continue when l::time < time '09:00' or l::time >= time '11:00';
      for i in 0..r.remind loop
        d := l::date + i;
        continue when not public.bill_on(r.starts_on, r.every, d);
        -- paid early (and that wasn't undone before the day came)
        continue when exists (select 1 from public.expenses e where e.id = public.repeat_entry_id(r.id, d)
                                and (e.spent_on < d or i > 0) and (not e.deleted or (e.updated_at at time zone r.tz)::date >= d));
        insert into public.bill_pushes (repeat_id, due_on) values (r.id, d) on conflict do nothing;
        if found then
          user_id := r.user_id; note := r.note; category := r.category; amount := r.amount; due_on := d; days := i;
          return next;
        end if;
      end loop;
    exception when others then null;   -- one bad row (say, an unknown time zone) never stops the others
    end;
  end loop;
end $$;
revoke all on function public.bill_on(date, text, date) from public, anon, authenticated;
revoke all on function public.repeat_entry_id(uuid, date) from public, anon, authenticated;
revoke all on function public.claim_bill_reminders() from public, anon, authenticated;
grant execute on function public.claim_bill_reminders() to service_role;

-- ---------------------------------------------------------------------
-- SPLITS — a bill one person paid, shared with friends. Only records: no money moves.
-- The payer sees every share; anyone else sees only their own. Only the functions below touch these tables.
-- ---------------------------------------------------------------------
create table if not exists public.splits (
  id         uuid primary key,
  payer_id   uuid not null references public.profiles (id) on delete cascade,
  note       text not null check (char_length(note) between 1 and 100),
  total      numeric(12, 2) not null check (total > 0 and total < 10000000),
  category   text not null check (category in ('food', 'groceries', 'transport', 'shopping', 'bills', 'fun', 'health', 'study', 'other')),
  spent_on   date not null,
  created_at timestamptz not null default now()
);
create table if not exists public.split_shares (
  id         uuid primary key default gen_random_uuid(),
  split_id   uuid not null references public.splits (id) on delete cascade,
  person_id  uuid references public.profiles (id) on delete set null,   -- null: someone who isn't on Hustl
  name       text not null check (char_length(name) between 1 and 40),
  amount     numeric(12, 2) not null check (amount > 0 and amount < 10000000),
  status     text not null default 'owed' check (status in ('owed', 'paid', 'settled', 'declined')),   -- paid: they say so; settled: the payer agrees
  told       text[] not null default '{}',                              -- each kind of news goes out once
  changed_at timestamptz not null default now(),
  unique (split_id, person_id)
);
create index if not exists splits_payer_idx on public.splits (payer_id, created_at);
create index if not exists split_shares_split_idx on public.split_shares (split_id);
create index if not exists split_shares_person_idx on public.split_shares (person_id);
-- News waiting to be sent as notifications; gone once sent.
create table if not exists public.split_events (
  id      bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_id uuid not null references public.profiles (id) on delete cascade,
  kind    text not null,
  note    text not null,
  amount  numeric(12, 2) not null,
  at      timestamptz not null default now()
);
alter table public.splits enable row level security;
alter table public.split_shares enable row level security;
alter table public.split_events enable row level security;
revoke all on public.splits, public.split_shares, public.split_events from public, anon, authenticated;

-- p_shares: [{ person: friend's id, amount }, { name: 'Ravi', amount }]; what is left of the total is the payer's own.
-- Sending the same id again changes nothing, so a lost answer can be retried.
create or replace function public.split_create(p_id uuid, p_note text, p_total numeric, p_category text, p_day date, p_shares jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s jsonb; who uuid; n text; a numeric; used numeric := 0; sid uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-split:' || me::text));
  if exists (select 1 from public.splits where id = p_id) then
    if exists (select 1 from public.splits where id = p_id and payer_id = me) then return; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if jsonb_typeof(p_shares) is distinct from 'array' or jsonb_array_length(p_shares) not between 1 and 20
     or p_day is null or p_day > current_date + 1 or p_total <> round(p_total, 2) then
    raise exception 'invalid split' using errcode = '22023';
  end if;
  if (select count(*) from public.splits where payer_id = me and created_at > now() - interval '1 day') >= 30 then
    raise exception 'too many splits' using errcode = 'P0001';
  end if;
  insert into public.splits (id, payer_id, note, total, category, spent_on)
  values (p_id, me, left(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), 100), p_total, p_category, p_day);
  for s in select value from jsonb_array_elements(p_shares) loop
    a := (s ->> 'amount')::numeric;
    if a is null or a <= 0 or a <> round(a, 2) then raise exception 'invalid split' using errcode = '22023'; end if;
    used := used + a;
    who := nullif(s ->> 'person', '')::uuid;
    if who is not null then
      if who = me or not public.is_mutual(me, who) then raise exception 'not a friend' using errcode = '42501'; end if;
      select p.display_name into n from public.profiles p where p.id = who;
    else
      n := left(btrim(regexp_replace(coalesce(s ->> 'name', ''), '\s+', ' ', 'g')), 40);
    end if;
    insert into public.split_shares (split_id, person_id, name, amount, told) values (p_id, who, n, a, '{new}') returning id into sid;
    if who is not null then
      insert into public.split_events (user_id, from_id, kind, note, amount)
      select who, me, 'new', x.note, a from public.splits x where x.id = p_id;
    end if;
  end loop;
  if used > p_total then raise exception 'invalid split' using errcode = '22023'; end if;
end $$;

-- The payer: 'settled' (got it back) or 'owed' again. The friend: 'paid' (the payer then confirms), 'declined' (not mine), or 'owed' again.
create or replace function public.split_status(p_share uuid, p_status text)
returns text language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); h public.split_shares; s public.splits; tell uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into h from public.split_shares where id = p_share for update;
  select * into s from public.splits where id = h.split_id;
  if s.id is null or p_status is null or not (s.payer_id = me or (h.person_id is not null and h.person_id = me and not public.is_blocked(me, s.payer_id))) then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  if s.payer_id = me then
    if p_status not in ('settled', 'owed') or (h.status = 'declined' and p_status = 'owed') then raise exception 'not allowed' using errcode = '42501'; end if;
    tell := case when p_status = 'settled' then h.person_id end;
  else
    if p_status not in ('paid', 'declined', 'owed') or h.status = 'settled' then raise exception 'not allowed' using errcode = '42501'; end if;
    tell := case when p_status <> 'owed' then s.payer_id end;
  end if;
  if h.status = p_status then return p_status; end if;
  if p_status = any (h.told) or (tell is not null and public.is_blocked(me, tell)) then tell := null; end if;
  update public.split_shares set status = p_status, changed_at = now(),
    told = case when tell is null then told else told || p_status end where id = p_share;
  if tell is not null then
    insert into public.split_events (user_id, from_id, kind, note, amount) values (tell, me, p_status, s.note, h.amount);
  end if;
  return p_status;
end $$;

-- Only the payer can remove a split (their friends' shares go with it).
create or replace function public.split_delete(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.splits where id = p_id and payer_id = auth.uid();
end $$;

-- Everything I paid for others and every share of mine (from people I haven't blocked, and who haven't blocked me):
-- all that is open, and the last year of what is settled.
create or replace function public.my_splits()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(z) - 'created_at' order by z.day desc, z.created_at desc), '[]'::jsonb) from (
    select s.id, s.note, s.total, s.category, s.spent_on as day, s.payer_id = auth.uid() as mine, s.created_at,
      jsonb_build_object('id', s.payer_id, 'name', p.display_name) as payer,
      (select jsonb_agg(jsonb_build_object('id', h.id, 'person', h.person_id, 'name', coalesce(q.display_name, h.name), 'amount', h.amount, 'status', h.status) order by h.name)
         from public.split_shares h left join public.profiles q on q.id = h.person_id
         where h.split_id = s.id and (s.payer_id = auth.uid() or h.person_id = auth.uid())) as shares
    from public.splits s join public.profiles p on p.id = s.payer_id
    where (s.payer_id = auth.uid()
        or (exists (select 1 from public.split_shares h where h.split_id = s.id and h.person_id = auth.uid()) and not public.is_blocked(auth.uid(), s.payer_id)))
      and (s.created_at > now() - interval '1 year'
        or exists (select 1 from public.split_shares h where h.split_id = s.id and h.status in ('owed', 'paid') and (s.payer_id = auth.uid() or h.person_id = auth.uid())))
    order by s.created_at desc limit 500
  ) z;
$$;

-- Server only: split news to send (under the same switch as chat notifications); each is handed out once.
create or replace function public.claim_split_events()
returns table (user_id uuid, kind text, from_name text, note text, amount numeric, preview boolean)
language sql security definer set search_path = '' as $$
  with gone as (delete from public.split_events e where e.id > 0 returning e.*)   -- (a delete without "where" is refused here)
  select g.user_id, g.kind, p.display_name, g.note, g.amount, coalesce(n.preview, true)
  from gone g join public.profiles p on p.id = g.from_id left join public.notify_prefs n on n.user_id = g.user_id
  where g.at > now() - interval '1 hour' and coalesce(n.chat, true) and not public.is_blocked(g.user_id, g.from_id)
  order by g.id;
$$;
revoke all on function public.split_create(uuid, text, numeric, text, date, jsonb) from public, anon;
revoke all on function public.split_status(uuid, text) from public, anon;
revoke all on function public.split_delete(uuid) from public, anon;
revoke all on function public.my_splits() from public, anon;
grant execute on function public.split_create(uuid, text, numeric, text, date, jsonb) to authenticated;
grant execute on function public.split_status(uuid, text) to authenticated;
grant execute on function public.split_delete(uuid) to authenticated;
grant execute on function public.my_splits() to authenticated;
revoke all on function public.claim_split_events() from public, anon, authenticated;
grant execute on function public.claim_split_events() to service_role;

-- ---------------------------------------------------------------------
-- DAY PLANS — the day's tasks as a timed schedule (planner.js); one row per person and day, newer side wins.
-- ---------------------------------------------------------------------
create table if not exists public.day_plans (
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  day               date not null,
  blocks            jsonb not null default '[]'::jsonb
    check (case when jsonb_typeof(blocks) = 'array' then jsonb_array_length(blocks) <= 40 and char_length(blocks::text) <= 20000 else false end),
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, day)
);
create index if not exists day_plans_user_changed_idx on public.day_plans (user_id, server_updated_at);
drop trigger if exists day_plans_before_write on public.day_plans;
create trigger day_plans_before_write before insert or update on public.day_plans
  for each row execute function public.money_before_write();
alter table public.day_plans enable row level security;
drop policy if exists "day_plans: own rows" on public.day_plans;
create policy "day_plans: own rows" on public.day_plans for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.day_plans from anon;

-- ---------------------------------------------------------------------
-- SHARED LISTS — a shopping list or study group several people add to and tick. The owner invites friends (who follow
-- each other); they join or say no. Everyone in a list sees its lines and the names in it. Only the functions below change
-- anything; lines can be read by the people in the list (for live updates).
-- ---------------------------------------------------------------------
create table if not exists public.shared_lists (
  id         uuid primary key,
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 40),
  icon       text not null default '🛒' check (char_length(icon) between 1 and 8),
  created_at timestamptz not null default now()
);
create table if not exists public.shared_list_members (
  list_id uuid not null references public.shared_lists (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  status  text not null check (status in ('invited', 'joined', 'out')),   -- out: said no, left or was taken out
  muted   boolean not null default false,
  at      timestamptz not null default now(),
  primary key (list_id, user_id)
);
create table if not exists public.shared_list_items (
  id                uuid primary key,
  list_id           uuid not null references public.shared_lists (id) on delete cascade,
  text              text not null check (char_length(text) between 1 and 200),
  done_at           timestamptz,
  done_by           uuid references public.profiles (id) on delete set null,
  added_by          uuid references public.profiles (id) on delete set null,
  deleted           boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
-- News waiting to be sent as notifications; gone once sent.
create table if not exists public.shared_list_events (
  id      bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_id uuid not null references public.profiles (id) on delete cascade,
  list_id uuid not null references public.shared_lists (id) on delete cascade,
  item_id uuid references public.shared_list_items (id) on delete cascade,
  kind    text not null check (kind in ('invite', 'added')),
  at      timestamptz not null default now()
);
create index if not exists shared_lists_owner_idx on public.shared_lists (owner_id);
create index if not exists shared_list_members_user_idx on public.shared_list_members (user_id);
create index if not exists shared_list_items_list_idx on public.shared_list_items (list_id);
create index if not exists shared_list_events_user_idx on public.shared_list_events (user_id);
create index if not exists shared_list_events_list_idx on public.shared_list_events (list_id);
alter table public.shared_lists enable row level security;
alter table public.shared_list_members enable row level security;
alter table public.shared_list_items enable row level security;
alter table public.shared_list_events enable row level security;
revoke all on public.shared_lists, public.shared_list_members, public.shared_list_items, public.shared_list_events from public, anon, authenticated;
grant select on public.shared_list_items to authenticated;

create or replace function public.in_list(p_list uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.shared_list_members m where m.list_id = p_list and m.user_id = auth.uid() and m.status = 'joined');
$$;
revoke all on function public.in_list(uuid) from public, anon;
grant execute on function public.in_list(uuid) to authenticated;
drop policy if exists "shared_list_items: read in my lists" on public.shared_list_items;
create policy "shared_list_items: read in my lists" on public.shared_list_items for select to authenticated using (public.in_list(list_id));

-- Making a list. Sending the same id again changes nothing, so a lost answer can be retried.
create or replace function public.list_create(p_id uuid, p_name text, p_icon text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-list:' || me::text));
  if exists (select 1 from public.shared_lists where id = p_id) then
    if exists (select 1 from public.shared_lists where id = p_id and owner_id = me) then return; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if (select count(*) from public.shared_lists where owner_id = me) >= 20 then raise exception 'too many lists' using errcode = 'P0001'; end if;
  insert into public.shared_lists (id, owner_id, name, icon) values (p_id, me, btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), coalesce(p_icon, '🛒'));
  insert into public.shared_list_members (list_id, user_id, status) values (p_id, me, 'joined');
end $$;

create or replace function public.list_rename(p_id uuid, p_name text, p_icon text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update public.shared_lists set name = btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), icon = coalesce(p_icon, icon) where id = p_id and owner_id = auth.uid();
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.list_delete(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.shared_lists where id = p_id and owner_id = auth.uid();
end $$;

-- Only the owner invites, and only friends who follow each other. Up to 20 people in a list, 60 invites a day.
create or replace function public.list_invite(p_id uuid, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform 1 from public.shared_lists where id = p_id and owner_id = me for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_person is null or p_person = me or not public.is_mutual(me, p_person) then raise exception 'not a friend' using errcode = '42501'; end if;
  if exists (select 1 from public.shared_list_members where list_id = p_id and user_id = p_person and status <> 'out') then return; end if;
  if exists (select 1 from public.shared_list_members where list_id = p_id and user_id = p_person and at > now() - interval '1 hour') then   -- no asking over and over
    raise exception 'asked already' using errcode = 'P0001';
  end if;
  if (select count(*) from public.shared_list_members where list_id = p_id and status <> 'out') >= 20 then raise exception 'list full' using errcode = 'P0001'; end if;
  if (select count(*) from public.shared_list_members m join public.shared_lists l on l.id = m.list_id
      where l.owner_id = me and m.user_id <> me and m.at > now() - interval '1 day') >= 60 then raise exception 'too many invites' using errcode = 'P0001'; end if;
  insert into public.shared_list_members (list_id, user_id, status) values (p_id, p_person, 'invited')
  on conflict (list_id, user_id) do update set status = 'invited', muted = false, at = now();
  insert into public.shared_list_events (user_id, from_id, list_id, kind) values (p_person, me, p_id, 'invite');
end $$;

create or replace function public.list_answer(p_id uuid, p_yes boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-list:' || me::text));
  if not exists (select 1 from public.shared_list_members where list_id = p_id and user_id = me and status <> 'out') then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_yes is true then
    if (select count(*) from public.shared_list_members where user_id = me and status = 'joined') >= 50 then raise exception 'too many lists' using errcode = 'P0001'; end if;
    update public.shared_list_members set status = 'joined', at = now() where list_id = p_id and user_id = me and status = 'invited';
  else
    update public.shared_list_members set status = 'out', at = now() where list_id = p_id and user_id = me and status = 'invited';
  end if;
end $$;

-- The owner takes someone out; anyone else can only take themselves out. (The owner deletes the list instead.)
create or replace function public.list_remove(p_id uuid, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); boss uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  select owner_id into boss from public.shared_lists where id = p_id;
  if boss is null or p_person is null or p_person = boss or not (me = boss or p_person = me) then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.shared_list_members set status = 'out', at = now() where list_id = p_id and user_id = p_person and status <> 'out';
end $$;

create or replace function public.list_mute(p_id uuid, p_muted boolean)
returns void language sql security definer set search_path = '' as $$
  update public.shared_list_members set muted = coalesce(p_muted, false) where list_id = p_id and user_id = auth.uid() and status = 'joined';
$$;

-- Lines: [{ id, text, done, deleted, updated_at }]. The newer side wins, line by line. Who added and who ticked is worked out here.
create or replace function public.list_save(p_list uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); x jsonb; i uuid; t text; d boolean; gone boolean; u timestamptz; old public.shared_list_items;
begin
  if me is null then raise exception 'not signed in'; end if;
  if not public.in_list(p_list) then raise exception 'not found' using errcode = 'P0002'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'invalid lines' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-list-items:' || p_list::text));
  for x in select value from jsonb_array_elements(p_items) loop
    i := (x ->> 'id')::uuid;
    t := left(btrim(regexp_replace(coalesce(x ->> 'text', ''), '\s+', ' ', 'g')), 200);
    d := coalesce((x ->> 'done')::boolean, false);
    gone := coalesce((x ->> 'deleted')::boolean, false);
    u := least(coalesce((x ->> 'updated_at')::timestamptz, now()), now() + interval '1 minute');   -- a phone with a wrong clock can't win for ever
    if i is null or t = '' then raise exception 'invalid lines' using errcode = '22023'; end if;
    select * into old from public.shared_list_items where id = i for update;
    if found then
      if old.list_id <> p_list then raise exception 'not allowed' using errcode = '42501'; end if;
      continue when u <= old.updated_at;
      update public.shared_list_items set text = t, deleted = gone, updated_at = u, server_updated_at = clock_timestamp(),
        done_at = case when not d then null else coalesce(old.done_at, now()) end,
        done_by = case when not d then null when old.done_at is null then me else old.done_by end
      where id = i;
    else
      continue when gone;
      if (select count(*) from public.shared_list_items where list_id = p_list and not deleted) >= 300 then raise exception 'list full' using errcode = 'P0001'; end if;
      delete from public.shared_list_items where list_id = p_list and deleted and server_updated_at < now() - interval '30 days';
      insert into public.shared_list_items (id, list_id, text, done_at, done_by, added_by, updated_at)
      values (i, p_list, t, case when d then now() end, case when d then me end, me, u);
      insert into public.shared_list_events (user_id, from_id, list_id, item_id, kind)
      select m.user_id, me, p_list, i, 'added' from public.shared_list_members m
      where m.list_id = p_list and m.user_id <> me and m.status = 'joined' and not m.muted and not d;
    end if;
  end loop;
end $$;

-- My lists with their people and lines, and the invitations I have (those show only the name and who asks).
create or replace function public.my_lists()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(z.j order by z.created_at), '[]'::jsonb) from (
    select l.created_at, case when m.status = 'invited' then
      jsonb_build_object('id', l.id, 'name', l.name, 'icon', l.icon, 'status', 'invited', 'owner', jsonb_build_object('id', l.owner_id, 'name', o.display_name))
    else
      jsonb_build_object('id', l.id, 'name', l.name, 'icon', l.icon, 'status', 'joined', 'muted', m.muted, 'mine', l.owner_id = auth.uid(), 'owner', jsonb_build_object('id', l.owner_id, 'name', o.display_name),
        'people', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'status', q.status) order by (p.id = l.owner_id) desc, p.display_name)
                   from public.shared_list_members q join public.profiles p on p.id = q.user_id where q.list_id = l.id and q.status <> 'out'),
        'items', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'text', i.text, 'done_at', i.done_at, 'done_by', i.done_by, 'added_by', i.added_by, 'created_at', i.created_at, 'updated_at', i.updated_at) order by i.created_at), '[]'::jsonb)
                  from public.shared_list_items i where i.list_id = l.id and not i.deleted))
    end as j
    from public.shared_list_members m join public.shared_lists l on l.id = m.list_id join public.profiles o on o.id = l.owner_id
    where m.user_id = auth.uid() and (m.status = 'joined' or m.status = 'invited' and not public.is_blocked(auth.uid(), l.owner_id))
    limit 80
  ) z;
$$;

-- Blocking someone takes each out of the other's lists.
create or replace function public.lists_after_block()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.shared_list_members m set status = 'out', at = now() from public.shared_lists l
  where l.id = m.list_id and m.status <> 'out' and ((l.owner_id = new.blocker_id and m.user_id = new.blocked_id) or (l.owner_id = new.blocked_id and m.user_id = new.blocker_id));
  return new;
end $$;
revoke all on function public.lists_after_block() from public, anon, authenticated;
drop trigger if exists blocks_leave_lists on public.blocks;
create trigger blocks_leave_lists after insert on public.blocks for each row execute function public.lists_after_block();

-- Server only: list news to send (under the same switch as chat notifications). Invitations at once; added lines once the
-- person has stopped adding for a moment, as one notification.
create or replace function public.claim_list_events()
returns table (user_id uuid, kind text, from_name text, list_id uuid, list_name text, icon text, n integer, items text[], preview boolean)
language sql security definer set search_path = '' as $$
  with ready as (
    select e.user_id, e.from_id, e.list_id, e.kind from public.shared_list_events e group by e.user_id, e.from_id, e.list_id, e.kind
    having e.kind = 'invite' or max(e.at) < now() - interval '40 seconds' or min(e.at) < now() - interval '5 minutes'
  ), gone as (
    delete from public.shared_list_events e using ready r
    where e.user_id = r.user_id and e.from_id = r.from_id and e.list_id = r.list_id and e.kind = r.kind returning e.*
  )
  select g.user_id, g.kind, p.display_name, l.id, l.name, l.icon, count(*)::integer, (array_agg(i.text order by g.id) filter (where i.text is not null))[1:3], coalesce(bool_and(s.preview), true)
  from gone g join public.profiles p on p.id = g.from_id join public.shared_lists l on l.id = g.list_id
  join public.shared_list_members m on m.list_id = g.list_id and m.user_id = g.user_id
  left join public.shared_list_items i on i.id = g.item_id
  left join public.notify_prefs s on s.user_id = g.user_id
  where g.at > now() - interval '1 hour' and coalesce(s.chat, true) and not m.muted and not public.is_blocked(g.user_id, g.from_id)
    and case when g.kind = 'invite' then m.status = 'invited' else m.status = 'joined' and i.id is not null and not i.deleted and i.done_at is null end
  group by g.user_id, g.kind, p.display_name, l.id, l.name, l.icon;
$$;
revoke all on function public.list_create(uuid, text, text) from public, anon;
revoke all on function public.list_rename(uuid, text, text) from public, anon;
revoke all on function public.list_delete(uuid) from public, anon;
revoke all on function public.list_invite(uuid, uuid) from public, anon;
revoke all on function public.list_answer(uuid, boolean) from public, anon;
revoke all on function public.list_remove(uuid, uuid) from public, anon;
revoke all on function public.list_mute(uuid, boolean) from public, anon;
revoke all on function public.list_save(uuid, jsonb) from public, anon;
revoke all on function public.my_lists() from public, anon;
grant execute on function public.list_create(uuid, text, text) to authenticated;
grant execute on function public.list_rename(uuid, text, text) to authenticated;
grant execute on function public.list_delete(uuid) to authenticated;
grant execute on function public.list_invite(uuid, uuid) to authenticated;
grant execute on function public.list_answer(uuid, boolean) to authenticated;
grant execute on function public.list_remove(uuid, uuid) to authenticated;
grant execute on function public.list_mute(uuid, boolean) to authenticated;
grant execute on function public.list_save(uuid, jsonb) to authenticated;
grant execute on function public.my_lists() to authenticated;
revoke all on function public.claim_list_events() from public, anon, authenticated;
grant execute on function public.claim_list_events() to service_role;

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'day_plans') then
    alter publication supabase_realtime add table public.day_plans;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shared_list_items') then
    alter publication supabase_realtime add table public.shared_list_items;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- STREAK BOARD — friends who chose to share their streak see each other's. Off until switched on; whoever doesn't share
-- sees nobody. Only numbers (streak, best, active days this week, whether today is done), never the tasks.
-- ---------------------------------------------------------------------
create table if not exists public.streak_share (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  share      boolean not null default false,
  tz         text not null default 'UTC' check (char_length(tz) between 1 and 64),
  updated_at timestamptz not null default now()
);
alter table public.streak_share enable row level security;
revoke all on public.streak_share from public, anon, authenticated;

create or replace function public.streak_save(p_on boolean, p_tz text)
returns void language plpgsql security definer set search_path = '' as $$
declare z text := coalesce(p_tz, '');
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names n where n.name = z) then z := 'UTC'; end if;
  insert into public.streak_share (user_id, share, tz) values (auth.uid(), coalesce(p_on, false), z)
  on conflict (user_id) do update set share = excluded.share, tz = excluded.tz, updated_at = now();
end $$;

-- Days in a row with something ticked off, up to today there (yesterday still counts: today isn't over), as in the app.
create or replace function public.streak_of(p_user uuid, p_today date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with days as (select c.day, c.day - (row_number() over (order by c.day))::integer as run from public.completion_log c where c.user_id = p_user and c.count > 0 and c.day <= p_today),
  runs as (select max(day) as last, count(*)::integer as n from days group by run)
  select jsonb_build_object('streak', coalesce((select n from runs where last >= p_today - 1), 0), 'best', coalesce((select max(n) from runs), 0),
    'today', exists (select 1 from days where day = p_today), 'week', (select count(*)::integer from days where day > p_today - 7));
$$;

create or replace function public.streak_board()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); on_ boolean;
begin
  if me is null then raise exception 'not signed in'; end if;
  select s.share into on_ from public.streak_share s where s.user_id = me;
  if on_ is not true then
    return jsonb_build_object('share', false, 'people', '[]'::jsonb,
      'friends', (select count(*) from public.streak_share s where s.share and s.user_id <> me and public.is_mutual(me, s.user_id)));
  end if;
  return jsonb_build_object('share', true, 'people', coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'mine', p.id = me) || public.streak_of(p.id, (now() at time zone s.tz)::date))
    from public.streak_share s join public.profiles p on p.id = s.user_id
    where s.share and (s.user_id = me or public.is_mutual(me, s.user_id))), '[]'::jsonb));
end $$;
revoke all on function public.streak_of(uuid, date) from public, anon, authenticated;
revoke all on function public.streak_save(boolean, text) from public, anon;
revoke all on function public.streak_board() from public, anon;
grant execute on function public.streak_save(boolean, text) to authenticated;
grant execute on function public.streak_board() to authenticated;

-- ---------------------------------------------------------------------
-- VOICE NOTES — short recordings in chats. Kept like photos: private bucket, gone after 7 days.
-- ---------------------------------------------------------------------
alter table public.messages drop constraint if exists messages_media_type_check;
alter table public.messages add constraint messages_media_type_check check (media_type in ('image', 'video', 'audio'));
update storage.buckets set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime', 'audio/webm', 'audio/mp4', 'audio/ogg']
where id = 'chat-media';

-- ---------------------------------------------------------------------
-- GROUP CHATS — up to 20 people. The owner invites friends (who follow each other); they join or say no. Someone who joins
-- sees what is written from then on. Messages last 7 days, like other chats. Files: {sender}/g-{group}/{file} in "chat-media"
-- ("g-" keeps them apart from the folders of two friends, whatever id a group is given).
-- ---------------------------------------------------------------------
create table if not exists public.group_chats (
  id         uuid primary key,
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 40),
  icon       text not null default '💬' check (char_length(icon) between 1 and 8),
  created_at timestamptz not null default now()
);
create table if not exists public.group_members (
  group_id uuid not null references public.group_chats (id) on delete cascade,
  user_id  uuid not null references public.profiles (id) on delete cascade,
  status   text not null check (status in ('invited', 'joined', 'out')),   -- out: said no, left or was taken out
  muted    boolean not null default false,
  at       timestamptz not null default now(),                             -- when they joined (or were asked, or left)
  read_at  timestamptz not null default now(),
  told     boolean not null default false,                                 -- the invitation's notification went out
  primary key (group_id, user_id)
);
create table if not exists public.group_messages (
  id         uuid primary key,
  group_id   uuid not null references public.group_chats (id) on delete cascade,
  sender_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body       text check (char_length(body) <= 4000),
  media_path text,
  media_type text check (media_type in ('image', 'audio')),
  created_at timestamptz not null default now(),
  check (body is not null or media_path is not null),
  check ((media_path is null) = (media_type is null))
);
create table if not exists public.group_message_pushes (
  message_id uuid primary key references public.group_messages (id) on delete cascade,
  at         timestamptz not null default now()
);
create index if not exists group_chats_owner_idx on public.group_chats (owner_id);
create index if not exists group_members_user_idx on public.group_members (user_id);
create index if not exists group_messages_group_idx on public.group_messages (group_id, created_at desc);
create index if not exists group_messages_sender_idx on public.group_messages (sender_id);
create index if not exists group_messages_created_idx on public.group_messages (created_at);
alter table public.group_chats enable row level security;
alter table public.group_members enable row level security;
alter table public.group_messages enable row level security;
alter table public.group_message_pushes enable row level security;
revoke all on public.group_chats, public.group_members, public.group_messages, public.group_message_pushes from public, anon, authenticated;
grant select, insert on public.group_messages to authenticated;

-- Since when I am in this group (null: I'm not).
create or replace function public.group_since(p_group uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select m.at from public.group_members m where m.group_id = p_group and m.user_id = auth.uid() and m.status = 'joined';
$$;
create or replace function public.group_media_since(object_name text)
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare parts text[] := storage.foldername(object_name); s uuid; g uuid;
begin
  if auth.uid() is null or coalesce(array_length(parts, 1), 0) <> 2 or left(parts[2], 2) <> 'g-' then return null; end if;
  begin s := parts[1]::uuid; g := substring(parts[2] from 3)::uuid; exception when others then return null; end;
  if public.is_blocked(auth.uid(), s) then return null; end if;
  return public.group_since(g);
end $$;
-- Is there a block between this person and me, either way?
create or replace function public.group_hides(p_sender uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_sender <> auth.uid() and public.is_blocked(auth.uid(), p_sender);
$$;
revoke all on function public.group_hides(uuid) from public, anon;
grant execute on function public.group_hides(uuid) to authenticated;
revoke all on function public.group_since(uuid) from public, anon;
revoke all on function public.group_media_since(text) from public, anon;
grant execute on function public.group_since(uuid) to authenticated;
grant execute on function public.group_media_since(text) to authenticated;

drop policy if exists "group_messages: read since joining" on public.group_messages;
create policy "group_messages: read since joining" on public.group_messages for select to authenticated
  using (created_at > now() - interval '7 days' and created_at >= public.group_since(group_id)
         and not public.group_hides(sender_id));
drop policy if exists "group_messages: send" on public.group_messages;
create policy "group_messages: send" on public.group_messages for insert to authenticated
  with check (sender_id = (select auth.uid()) and public.group_since(group_id) is not null
              and (media_path is null or media_path like (sender_id::text || '/g-' || group_id::text || '/%')));
drop policy if exists "chat-media: read group" on storage.objects;
create policy "chat-media: read group" on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and created_at > now() - interval '7 days' and created_at >= public.group_media_since(name));
drop policy if exists "chat-media: upload group" on storage.objects;
create policy "chat-media: upload group" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-media' and (storage.foldername(name))[1] = (select auth.uid())::text and public.group_media_since(name) is not null);

create or replace function public.group_messages_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.created_at := now();   -- server time, never the client's
  if (select count(*) from public.group_messages where sender_id = new.sender_id and created_at > now() - interval '1 minute') >= 40 then
    raise exception 'slow down' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.group_messages_before_insert() from public, anon, authenticated;
drop trigger if exists group_messages_before_insert on public.group_messages;
create trigger group_messages_before_insert before insert on public.group_messages
  for each row execute function public.group_messages_before_insert();

create or replace function public.group_create(p_id uuid, p_name text, p_icon text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-group:' || me::text));
  if exists (select 1 from public.group_chats where id = p_id) then
    if exists (select 1 from public.group_chats where id = p_id and owner_id = me) then return; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if (select count(*) from public.group_chats where owner_id = me) >= 20 then raise exception 'too many groups' using errcode = 'P0001'; end if;
  insert into public.group_chats (id, owner_id, name, icon) values (p_id, me, btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), coalesce(p_icon, '💬'));
  insert into public.group_members (group_id, user_id, status) values (p_id, me, 'joined');
end $$;

create or replace function public.group_rename(p_id uuid, p_name text, p_icon text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update public.group_chats set name = btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), icon = coalesce(p_icon, icon) where id = p_id and owner_id = auth.uid();
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.group_delete(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.group_chats where id = p_id and owner_id = auth.uid();
end $$;

-- Only the owner invites, and only friends who follow each other. Up to 20 people, 60 invitations a day, and no asking over and over.
create or replace function public.group_invite(p_id uuid, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform 1 from public.group_chats where id = p_id and owner_id = me for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_person is null or p_person = me or not public.is_mutual(me, p_person) then raise exception 'not a friend' using errcode = '42501'; end if;
  if exists (select 1 from public.group_members where group_id = p_id and user_id = p_person and status <> 'out') then return; end if;
  if exists (select 1 from public.group_members where group_id = p_id and user_id = p_person and at > now() - interval '1 hour') then raise exception 'asked already' using errcode = 'P0001'; end if;
  if (select count(*) from public.group_members where group_id = p_id and status <> 'out') >= 20 then raise exception 'group full' using errcode = 'P0001'; end if;
  if (select count(*) from public.group_members m join public.group_chats g on g.id = m.group_id
      where g.owner_id = me and m.user_id <> me and m.at > now() - interval '1 day') >= 60 then raise exception 'too many invites' using errcode = 'P0001'; end if;
  insert into public.group_members (group_id, user_id, status) values (p_id, p_person, 'invited')
  on conflict (group_id, user_id) do update set status = 'invited', muted = false, told = false, at = now(), read_at = now();
end $$;

create or replace function public.group_answer(p_id uuid, p_yes boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-group:' || me::text));
  if not exists (select 1 from public.group_members where group_id = p_id and user_id = me and status <> 'out') then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_yes is true then
    if (select count(*) from public.group_members where user_id = me and status = 'joined') >= 50 then raise exception 'too many groups' using errcode = 'P0001'; end if;
    update public.group_members set status = 'joined', at = now(), read_at = now() where group_id = p_id and user_id = me and status = 'invited';
  else
    update public.group_members set status = 'out', at = now() where group_id = p_id and user_id = me and status = 'invited';
  end if;
end $$;

-- The owner takes someone out; anyone else can only take themselves out. (The owner deletes the group instead.)
create or replace function public.group_remove(p_id uuid, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); boss uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  select owner_id into boss from public.group_chats where id = p_id;
  if boss is null or p_person is null or p_person = boss or not (me = boss or p_person = me) then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.group_members set status = 'out', at = now() where group_id = p_id and user_id = p_person and status <> 'out';
end $$;

create or replace function public.group_mute(p_id uuid, p_muted boolean)
returns void language sql security definer set search_path = '' as $$
  update public.group_members set muted = coalesce(p_muted, false) where group_id = p_id and user_id = auth.uid() and status = 'joined';
$$;
create or replace function public.group_read(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.group_members set read_at = now() where group_id = p_id and user_id = auth.uid() and status = 'joined';
$$;

create or replace function public.my_groups()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(z.j order by z.created_at), '[]'::jsonb) from (
    select g.created_at, case when m.status = 'invited' then
      jsonb_build_object('id', g.id, 'name', g.name, 'icon', g.icon, 'status', 'invited', 'owner', jsonb_build_object('id', g.owner_id, 'name', o.display_name))
    else
      jsonb_build_object('id', g.id, 'name', g.name, 'icon', g.icon, 'status', 'joined', 'muted', m.muted, 'mine', g.owner_id = auth.uid(), 'since', m.at, 'read_at', m.read_at,
        'owner', jsonb_build_object('id', g.owner_id, 'name', o.display_name),
        'people', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'status', q.status) order by (p.id = g.owner_id) desc, p.display_name)
                   from public.group_members q join public.profiles p on p.id = q.user_id where q.group_id = g.id and q.status <> 'out'))
    end as j
    from public.group_members m join public.group_chats g on g.id = m.group_id join public.profiles o on o.id = g.owner_id
    where m.user_id = auth.uid() and (m.status = 'joined' or m.status = 'invited' and not public.is_blocked(auth.uid(), g.owner_id))
    limit 80
  ) z;
$$;

-- Blocking someone takes each out of the other's groups.
create or replace function public.groups_after_block()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.group_members m set status = 'out', at = now() from public.group_chats g
  where g.id = m.group_id and m.status <> 'out' and ((g.owner_id = new.blocker_id and m.user_id = new.blocked_id) or (g.owner_id = new.blocked_id and m.user_id = new.blocker_id));
  return new;
end $$;
revoke all on function public.groups_after_block() from public, anon, authenticated;
drop trigger if exists blocks_leave_groups on public.blocks;
create trigger blocks_leave_groups after insert on public.blocks for each row execute function public.groups_after_block();

revoke all on function public.group_create(uuid, text, text) from public, anon;
revoke all on function public.group_rename(uuid, text, text) from public, anon;
revoke all on function public.group_delete(uuid) from public, anon;
revoke all on function public.group_invite(uuid, uuid) from public, anon;
revoke all on function public.group_answer(uuid, boolean) from public, anon;
revoke all on function public.group_remove(uuid, uuid) from public, anon;
revoke all on function public.group_mute(uuid, boolean) from public, anon;
revoke all on function public.group_read(uuid) from public, anon;
revoke all on function public.my_groups() from public, anon;
grant execute on function public.group_create(uuid, text, text) to authenticated;
grant execute on function public.group_rename(uuid, text, text) to authenticated;
grant execute on function public.group_delete(uuid) to authenticated;
grant execute on function public.group_invite(uuid, uuid) to authenticated;
grant execute on function public.group_answer(uuid, boolean) to authenticated;
grant execute on function public.group_remove(uuid, uuid) to authenticated;
grant execute on function public.group_mute(uuid, boolean) to authenticated;
grant execute on function public.group_read(uuid) to authenticated;
grant execute on function public.my_groups() to authenticated;

-- Chat messages (and group messages) are deleted 7 days after they're sent.
create or replace function public.purge_expired_messages()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  delete from public.messages where created_at < now() - interval '7 days';
  get diagnostics n = row_count;
  delete from public.group_messages where created_at < now() - interval '7 days';
  return n;
end $$;
revoke all on function public.purge_expired_messages() from public, anon;
grant execute on function public.purge_expired_messages() to authenticated;

-- Server only: unread messages of the last 10 minutes that haven't been notified yet (a voice note says so).
create or replace function public.claim_message_pushes(p_sender uuid default null)
returns table (sender_id uuid, recipient_id uuid, sender_name text, body text, photo boolean, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.message_pushes (message_id)
    select m.id from public.messages m
    where m.created_at > now() - interval '10 minutes' and m.read_at is null and (p_sender is null or m.sender_id = p_sender)
      and public.is_mutual(m.sender_id, m.recipient_id)
    on conflict do nothing
    returning message_id
  )
  select m.sender_id, m.recipient_id, p.display_name, left(coalesce(m.body, case when m.media_type = 'audio' then '🎤 Voice note' end), 300), m.media_path is not null, coalesce(n.preview, true)
  from fresh f join public.messages m on m.id = f.message_id join public.profiles p on p.id = m.sender_id
  left join public.notify_prefs n on n.user_id = m.recipient_id
  where coalesce(n.chat, true) order by m.created_at;
$$;
revoke all on function public.claim_message_pushes(uuid) from public, anon, authenticated;
grant execute on function public.claim_message_pushes(uuid) to service_role;

-- Server only: the same for groups, one row per person and message; and invitations nobody was told about.
create or replace function public.claim_group_pushes(p_sender uuid default null)
returns table (group_id uuid, group_name text, icon text, recipient_id uuid, sender_name text, body text, kind text, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.group_message_pushes (message_id)
    select m.id from public.group_messages m
    where m.created_at > now() - interval '10 minutes' and (p_sender is null or m.sender_id = p_sender)
    on conflict do nothing
    returning message_id
  ), asked as (
    update public.group_members q set told = true where q.status = 'invited' and not q.told and q.at > now() - interval '1 hour' returning q.group_id, q.user_id
  )
  select g.id, g.name, g.icon, r.user_id, p.display_name, left(coalesce(m.body, case when m.media_type = 'audio' then '🎤 Voice note' else '📷 Photo' end), 300), 'message', coalesce(n.preview, true)
  from fresh f join public.group_messages m on m.id = f.message_id join public.group_chats g on g.id = m.group_id join public.profiles p on p.id = m.sender_id
  join public.group_members r on r.group_id = m.group_id and r.user_id <> m.sender_id and r.status = 'joined' and not r.muted and r.at <= m.created_at and r.read_at < m.created_at
  left join public.notify_prefs n on n.user_id = r.user_id
  where coalesce(n.chat, true) and not public.is_blocked(r.user_id, m.sender_id)
  union all
  select g.id, g.name, g.icon, a.user_id, p.display_name, null, 'invite', coalesce(n.preview, true)
  from asked a join public.group_chats g on g.id = a.group_id join public.profiles p on p.id = g.owner_id left join public.notify_prefs n on n.user_id = a.user_id
  where coalesce(n.chat, true) and not public.is_blocked(a.user_id, g.owner_id);
$$;
revoke all on function public.claim_group_pushes(uuid) from public, anon, authenticated;
grant execute on function public.claim_group_pushes(uuid) to service_role;

-- Reporting someone: also from a group you are both in. Their messages there are copied too.
create or replace function public.report_user(p_id uuid, p_reason text, p_details text, p_include boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); chat jsonb := '[]'::jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_id is null or p_id = me then raise exception 'no such person' using errcode = '22023'; end if;
  -- only someone you have actually dealt with: a follow, a chat, a group, or someone you blocked
  if not exists (select 1 from public.follows where (follower_id = me and followee_id = p_id) or (follower_id = p_id and followee_id = me))
     and not exists (select 1 from public.messages where (sender_id = me and recipient_id = p_id) or (sender_id = p_id and recipient_id = me))
     and not exists (select 1 from public.group_members x join public.group_members y on y.group_id = x.group_id where x.user_id = me and y.user_id = p_id and x.status = 'joined' and y.status <> 'invited')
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
      from (select * from (
              select x.sender_id, x.created_at, coalesce(x.body, case when x.media_type = 'audio' then '🎤 Voice note' end) as body, x.media_path
              from public.messages x where (x.sender_id = me and x.recipient_id = p_id) or (x.sender_id = p_id and x.recipient_id = me)
              union all
              select y.sender_id, y.created_at, coalesce(y.body, case when y.media_type = 'audio' then '🎤 Voice note' end), y.media_path
              from public.group_messages y where y.sender_id = p_id and y.created_at >= public.group_since(y.group_id)) both_
            order by created_at desc limit 30) m;
  end if;
  insert into public.reports (reporter_id, reported_id, reason, details, messages)
  values (me, p_id, p_reason, left(btrim(coalesce(p_details, '')), 500), chat);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.report_user(uuid, text, text, boolean) from public, anon;
grant execute on function public.report_user(uuid, text, text, boolean) to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'group_messages') then
    alter publication supabase_realtime add table public.group_messages;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- EVENING CHECK-IN — one notification in the evening: what is left, and a reminder to add the day's spending.
-- ---------------------------------------------------------------------
alter table public.summary_prefs add column if not exists evening boolean not null default false;
alter table public.summary_prefs add column if not exists evening_at time not null default '20:30';
alter table public.summary_prefs add column if not exists evening_sent date;

create or replace function public.evening_save(p_enabled boolean, p_at text, p_tz text)
returns void language plpgsql security definer set search_path = '' as $$
declare t time; l timestamp;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if coalesce(p_at, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'invalid time' using errcode = '22023'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_tz) then raise exception 'invalid time zone' using errcode = '22023'; end if;
  t := p_at::time; l := now() at time zone p_tz;
  insert into public.summary_prefs as s (user_id, evening, evening_at, tz, evening_sent, updated_at)
  values (auth.uid(), coalesce(p_enabled, false), t, p_tz, case when l::time >= t then l::date end, now())
  on conflict (user_id) do update set evening = excluded.evening, evening_at = excluded.evening_at, tz = excluded.tz, updated_at = now(),
    evening_sent = case when s.evening and s.evening_at = excluded.evening_at and excluded.evening then s.evening_sent else coalesce(excluded.evening_sent, s.evening_sent) end;
end $$;
revoke all on function public.evening_save(boolean, text, text) from public, anon;
grant execute on function public.evening_save(boolean, text, text) to authenticated;

-- Server only: marks every check-in that is due now (up to 2 hours late) as sent, and returns what it should say. Never amounts.
create or replace function public.claim_evening_checkins()
returns table (user_id uuid, tasks_left integer, tasks_done integer, spent integer, first_items text[])
language sql security definer set search_path = '' as $$
  with local as (
    select p.user_id, p.tz, p.evening_at, (now() at time zone p.tz) as l from public.summary_prefs p where p.evening
  ), due as (
    update public.summary_prefs p set evening_sent = x.l::date from local x
      where p.user_id = x.user_id and p.evening_sent is distinct from x.l::date
        and x.l >= x.l::date + x.evening_at and x.l < x.l::date + x.evening_at + interval '2 hours'
      returning p.user_id, p.tz, x.l::date as d
  ), open_tasks as (
    select due.user_id, t.text, t.priority, t.created_at from due join public.tasks t on t.user_id = due.user_id and not t.deleted
      where (t.daily and (t.weekdays is null or (t.weekdays >> extract(dow from due.d)::int) & 1 = 1)
                     and (t.done_at is null or (t.done_at at time zone due.tz)::date <> due.d))
         or (not t.daily and t.day = due.d and t.done_at is null)
  )
  select due.user_id,
    (select count(*)::int from open_tasks o where o.user_id = due.user_id),
    coalesce((select c.count from public.completion_log c where c.user_id = due.user_id and c.day = due.d), 0),
    (select count(*)::int from public.expenses e where e.user_id = due.user_id and not e.deleted and e.spent_on = due.d),
    (select array_agg(z.text) from (select o.text from open_tasks o where o.user_id = due.user_id order by o.priority desc, o.created_at limit 3) z)
  from due;
$$;
revoke all on function public.claim_evening_checkins() from public, anon, authenticated;
grant execute on function public.claim_evening_checkins() to service_role;

-- ---------------------------------------------------------------------
-- HUSTL AI ANSWERS — "Report this answer": only the person who runs Hustl reads them.
-- ---------------------------------------------------------------------
create table if not exists public.ai_reports (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  question   text not null default '' check (char_length(question) <= 2000),
  answer     text not null check (char_length(answer) between 1 and 4000),
  reason     text not null check (reason in ('harmful', 'wrong', 'offensive', 'other')),
  status     text not null default 'new',
  created_at timestamptz not null default now()
);
create index if not exists ai_reports_user_idx on public.ai_reports (user_id, created_at desc);
alter table public.ai_reports enable row level security;
revoke all on public.ai_reports from public, anon, authenticated;
create or replace function public.ai_report(p_question text, p_answer text, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-ai-report:' || auth.uid()::text));
  if (select count(*) from public.ai_reports where user_id = auth.uid() and created_at > now() - interval '1 day') >= 20 then return false; end if;
  insert into public.ai_reports (user_id, question, answer, reason) values (auth.uid(), left(coalesce(p_question, ''), 2000), left(coalesce(p_answer, ''), 4000), p_reason);
  return true;
end $$;
create or replace function public.admin_ai_reports()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.am_i_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x.j) from (select jsonb_build_object('id', r.id, 'at', r.created_at, 'reason', r.reason, 'question', r.question, 'answer', r.answer) as j
    from public.ai_reports r where r.status = 'new' order by r.created_at desc limit 100) x), '[]'::jsonb);
end $$;
create or replace function public.admin_ai_report_done(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.am_i_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.ai_reports set status = 'done' where id = p_id;
end $$;
revoke all on function public.ai_report(text, text, text) from public, anon;
revoke all on function public.admin_ai_reports() from public, anon;
revoke all on function public.admin_ai_report_done(uuid) from public, anon;
grant execute on function public.ai_report(text, text, text) to authenticated;
grant execute on function public.admin_ai_reports() to authenticated;
grant execute on function public.admin_ai_report_done(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- STUDY SETS — flashcards; synced like goals: newer side wins, set by set. Only you can see yours.
-- A card is { id, f: front, b: back, w: [wrong answers], box: 0…5, due: day or null }.
-- ---------------------------------------------------------------------
create table if not exists public.study_decks (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 80),
  cards             jsonb not null default '[]'::jsonb
    check (case when jsonb_typeof(cards) = 'array' then jsonb_array_length(cards) <= 200 and char_length(cards::text) <= 200000 else false end),
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists study_decks_user_changed_idx on public.study_decks (user_id, server_updated_at);
drop trigger if exists study_decks_before_write on public.study_decks;
create trigger study_decks_before_write before insert or update on public.study_decks
  for each row execute function public.money_before_write();
alter table public.study_decks enable row level security;
drop policy if exists "study_decks: own rows" on public.study_decks;
create policy "study_decks: own rows" on public.study_decks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.study_decks from anon;

-- ---------------------------------------------------------------------
-- REPLIES, REACTIONS, DELETING — on chat and group messages; POLLS in groups.
-- reactions: { user id: emoji }. A deleted message keeps its place, without its words or files.
-- ---------------------------------------------------------------------
alter table public.messages add column if not exists reply_to uuid;
alter table public.messages add column if not exists reactions jsonb not null default '{}'::jsonb;
alter table public.messages add column if not exists deleted boolean not null default false;
alter table public.group_messages add column if not exists reply_to uuid;
alter table public.group_messages add column if not exists reactions jsonb not null default '{}'::jsonb;
alter table public.group_messages add column if not exists deleted boolean not null default false;
alter table public.group_messages add column if not exists poll jsonb;    -- { options: [words], multi, closed }; the question is the message
alter table public.group_messages add column if not exists votes jsonb not null default '{}'::jsonb;   -- { user id: [option numbers] }
-- (these checks got their names from Postgres: find whichever one still insists on words or a file)
do $$ declare t text; c text; begin
  foreach t in array array['messages', 'group_messages'] loop
    for c in select conname from pg_constraint where conrelid = ('public.' || t)::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%body IS NOT NULL%' and pg_get_constraintdef(oid) not ilike '%deleted%' loop
      execute format('alter table public.%I drop constraint %I', t, c);
    end loop;
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_something_check');
    execute format('alter table public.%I add constraint %I check (deleted or body is not null or media_path is not null)', t, t || '_something_check');
  end loop;
end $$;
create or replace function public.poll_ok(p jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare o jsonb; s text;
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p -> 'options') is distinct from 'array' or char_length(p::text) > 2000 then return false; end if;
  if jsonb_array_length(p -> 'options') not between 2 and 10 then return false; end if;
  for o in select value from jsonb_array_elements(p -> 'options') loop
    if jsonb_typeof(o) <> 'string' then return false; end if;
    s := o #>> '{}';
    if char_length(btrim(s)) not between 1 and 100 then return false; end if;
  end loop;
  return true;
end $$;
alter table public.group_messages drop constraint if exists group_messages_poll_check;
alter table public.group_messages add constraint group_messages_poll_check check (public.poll_ok(poll) and (poll is null or body is not null or deleted));

-- A new message starts without reactions, votes or a deleted mark, whatever a client sends.
create or replace function public.messages_before_insert()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.created_at := now();   -- server time, never the client's
  new.read_at := null; new.reactions := '{}'::jsonb; new.deleted := false;
  return new;
end $$;
create or replace function public.group_messages_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.created_at := now();   -- server time, never the client's
  new.reactions := '{}'::jsonb; new.votes := '{}'::jsonb; new.deleted := false;
  if new.poll is not null then new.poll := jsonb_build_object('options', new.poll -> 'options', 'multi', coalesce(new.poll -> 'multi' = 'true'::jsonb, false), 'closed', false); end if;
  if (select count(*) from public.group_messages where sender_id = new.sender_id and created_at > now() - interval '1 minute') >= 40 then
    raise exception 'slow down' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.group_messages_before_insert() from public, anon, authenticated;

create or replace function public.message_react(p_id uuid, p_emoji text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_emoji is not null and p_emoji not in ('👍', '❤️', '😂', '😮', '😢', '🙏') then raise exception 'invalid reaction' using errcode = '22023'; end if;
  update public.messages m set reactions = case when p_emoji is null then m.reactions - me::text else m.reactions || jsonb_build_object(me::text, p_emoji) end
  where m.id = p_id and not m.deleted and (m.sender_id = me or m.recipient_id = me) and m.created_at > now() - interval '7 days' and public.is_mutual(m.sender_id, m.recipient_id);
  if found then return; end if;
  update public.group_messages m set reactions = case when p_emoji is null then m.reactions - me::text else m.reactions || jsonb_build_object(me::text, p_emoji) end
  where m.id = p_id and not m.deleted and m.created_at > now() - interval '7 days' and m.created_at >= public.group_since(m.group_id) and not public.group_hides(m.sender_id);
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;

-- Only its sender. Returns the file to remove, if there was one (the app removes it through the Storage API).
create or replace function public.message_delete(p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); f text;
begin
  if me is null then raise exception 'not signed in'; end if;
  select media_path into f from public.messages where id = p_id and sender_id = me for update;
  if found then
    update public.messages set deleted = true, body = null, media_path = null, media_type = null, reply_to = null, reactions = '{}'::jsonb where id = p_id;
    return f;
  end if;
  select media_path into f from public.group_messages where id = p_id and sender_id = me for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  update public.group_messages set deleted = true, body = null, media_path = null, media_type = null, reply_to = null, reactions = '{}'::jsonb, poll = null, votes = '{}'::jsonb where id = p_id;
  return f;
end $$;

create or replace function public.group_vote(p_id uuid, p_choices integer[])
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); m public.group_messages; c integer[];
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into m from public.group_messages x where x.id = p_id and x.poll is not null and not x.deleted and x.created_at > now() - interval '7 days'
    and x.created_at >= public.group_since(x.group_id) and not public.group_hides(x.sender_id) for update;
  if m.id is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if (m.poll ->> 'closed')::boolean then raise exception 'closed' using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into c from unnest(coalesce(p_choices, '{}')) x where x >= 0 and x < jsonb_array_length(m.poll -> 'options');
  if coalesce(array_length(c, 1), 0) <> coalesce(array_length(p_choices, 1), 0) or (not (m.poll ->> 'multi')::boolean and coalesce(array_length(c, 1), 0) > 1) then raise exception 'invalid vote' using errcode = '22023'; end if;
  update public.group_messages set votes = case when coalesce(array_length(c, 1), 0) = 0 then votes - me::text else votes || jsonb_build_object(me::text, to_jsonb(c)) end where id = p_id;
end $$;
create or replace function public.group_poll_close(p_id uuid, p_closed boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update public.group_messages set poll = poll || jsonb_build_object('closed', coalesce(p_closed, true)) where id = p_id and sender_id = auth.uid() and poll is not null and not deleted;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.poll_ok(jsonb) from public, anon;
grant execute on function public.poll_ok(jsonb) to authenticated, service_role;
revoke all on function public.message_react(uuid, text) from public, anon;
revoke all on function public.message_delete(uuid) from public, anon;
revoke all on function public.group_vote(uuid, integer[]) from public, anon;
revoke all on function public.group_poll_close(uuid, boolean) from public, anon;
grant execute on function public.message_react(uuid, text) to authenticated;
grant execute on function public.message_delete(uuid) to authenticated;
grant execute on function public.group_vote(uuid, integer[]) to authenticated;
grant execute on function public.group_poll_close(uuid, boolean) to authenticated;

-- Server only: the same as before, without deleted messages; a poll says so.
create or replace function public.claim_message_pushes(p_sender uuid default null)
returns table (sender_id uuid, recipient_id uuid, sender_name text, body text, photo boolean, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.message_pushes (message_id)
    select m.id from public.messages m
    where m.created_at > now() - interval '10 minutes' and m.read_at is null and not m.deleted and (p_sender is null or m.sender_id = p_sender)
      and public.is_mutual(m.sender_id, m.recipient_id)
    on conflict do nothing
    returning message_id
  )
  select m.sender_id, m.recipient_id, p.display_name, left(coalesce(m.body, case when m.media_type = 'audio' then '🎤 Voice note' end), 300), m.media_path is not null, coalesce(n.preview, true)
  from fresh f join public.messages m on m.id = f.message_id join public.profiles p on p.id = m.sender_id
  left join public.notify_prefs n on n.user_id = m.recipient_id
  where coalesce(n.chat, true) order by m.created_at;
$$;
create or replace function public.claim_group_pushes(p_sender uuid default null)
returns table (group_id uuid, group_name text, icon text, recipient_id uuid, sender_name text, body text, kind text, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.group_message_pushes (message_id)
    select m.id from public.group_messages m
    where m.created_at > now() - interval '10 minutes' and not m.deleted and (p_sender is null or m.sender_id = p_sender)
    on conflict do nothing
    returning message_id
  ), asked as (
    update public.group_members q set told = true where q.status = 'invited' and not q.told and q.at > now() - interval '1 hour' returning q.group_id, q.user_id
  )
  select g.id, g.name, g.icon, r.user_id, p.display_name, left(case when m.poll is not null then '📊 ' else '' end || coalesce(m.body, case when m.media_type = 'audio' then '🎤 Voice note' else '📷 Photo' end), 300), 'message', coalesce(n.preview, true)
  from fresh f join public.group_messages m on m.id = f.message_id join public.group_chats g on g.id = m.group_id join public.profiles p on p.id = m.sender_id
  join public.group_members r on r.group_id = m.group_id and r.user_id <> m.sender_id and r.status = 'joined' and not r.muted and r.at <= m.created_at and r.read_at < m.created_at
  left join public.notify_prefs n on n.user_id = r.user_id
  where coalesce(n.chat, true) and not public.is_blocked(r.user_id, m.sender_id)
  union all
  select g.id, g.name, g.icon, a.user_id, p.display_name, null, 'invite', coalesce(n.preview, true)
  from asked a join public.group_chats g on g.id = a.group_id join public.profiles p on p.id = g.owner_id left join public.notify_prefs n on n.user_id = a.user_id
  where coalesce(n.chat, true) and not public.is_blocked(a.user_id, g.owner_id);
$$;

-- ---------------------------------------------------------------------
-- TASKS GIVEN TO A FRIEND — they add it to their list or say no; the giver sees whether it's done. Only the functions touch this.
-- ---------------------------------------------------------------------
create table if not exists public.task_offers (
  id         uuid primary key,                                              -- also the id of the task once it's accepted
  from_id    uuid not null references public.profiles (id) on delete cascade,
  to_id      uuid not null references public.profiles (id) on delete cascade,
  text       text not null check (char_length(text) between 1 and 200),
  day        date not null,
  status     text not null default 'offered' check (status in ('offered', 'accepted', 'declined', 'done')),
  told       text[] not null default '{}',
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  check (from_id <> to_id)
);
create index if not exists task_offers_from_idx on public.task_offers (from_id, created_at);
create index if not exists task_offers_to_idx on public.task_offers (to_id, created_at);

-- ---------------------------------------------------------------------
-- CHALLENGES — "30 days of walking", together: each ticks their own days. Only the functions touch these tables.
-- ---------------------------------------------------------------------
create table if not exists public.challenges (
  id         uuid primary key,
  owner_id   uuid not null references public.profiles (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  icon       text not null default '🏆' check (char_length(icon) between 1 and 8),
  starts_on  date not null,
  days       integer not null check (days between 3 and 100),
  created_at timestamptz not null default now()
);
create table if not exists public.challenge_members (
  challenge_id uuid not null references public.challenges (id) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  status       text not null check (status in ('invited', 'joined', 'out')),
  at           timestamptz not null default now(),
  primary key (challenge_id, user_id)
);
create table if not exists public.challenge_days (
  challenge_id uuid not null,
  user_id      uuid not null,
  day          date not null,
  primary key (challenge_id, user_id, day),
  foreign key (challenge_id, user_id) references public.challenge_members (challenge_id, user_id) on delete cascade
);
create index if not exists challenges_owner_idx on public.challenges (owner_id);
create index if not exists challenge_members_user_idx on public.challenge_members (user_id);
-- News waiting to be sent as notifications; gone once sent.
create table if not exists public.friend_events (
  id      bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  from_id uuid not null references public.profiles (id) on delete cascade,
  kind    text not null check (kind in ('task', 'task_accepted', 'task_declined', 'task_done', 'challenge', 'deck')),
  text    text not null,
  at      timestamptz not null default now()
);
create index if not exists friend_events_user_idx on public.friend_events (user_id);
create index if not exists friend_events_from_idx on public.friend_events (from_id);
alter table public.task_offers enable row level security;
alter table public.challenges enable row level security;
alter table public.challenge_members enable row level security;
alter table public.challenge_days enable row level security;
alter table public.friend_events enable row level security;
revoke all on public.task_offers, public.challenges, public.challenge_members, public.challenge_days, public.friend_events from public, anon, authenticated;

create or replace function public.task_give(p_id uuid, p_to uuid, p_text text, p_day date)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); t text := left(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), 200);
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-give:' || me::text));
  if exists (select 1 from public.task_offers where id = p_id) then
    if exists (select 1 from public.task_offers where id = p_id and from_id = me) then return; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if exists (select 1 from public.tasks where id = p_id) then raise exception 'not allowed' using errcode = '42501'; end if;   -- its id becomes the task's
  if p_to is null or p_to = me or not public.is_mutual(me, p_to) then raise exception 'not a friend' using errcode = '42501'; end if;
  if t = '' or p_day is null or p_day < current_date - 1 or p_day > current_date + 366 then raise exception 'invalid task' using errcode = '22023'; end if;
  if (select count(*) from public.task_offers where from_id = me and created_at > now() - interval '1 day') >= 30
     or (select count(*) from public.task_offers where from_id = me and to_id = p_to and status = 'offered') >= 10 then raise exception 'too many' using errcode = 'P0001'; end if;
  insert into public.task_offers (id, from_id, to_id, text, day, told) values (p_id, me, p_to, t, p_day, '{task}');
  insert into public.friend_events (user_id, from_id, kind, text) values (p_to, me, 'task', t);
end $$;
-- The friend: 'accepted', 'declined', 'done' (or 'accepted' again, if it was unticked).
create or replace function public.task_answer(p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); o public.task_offers; k text := 'task_' || p_status;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into o from public.task_offers where id = p_id and to_id = me for update;
  if o.id is null or p_status is null or p_status not in ('accepted', 'declined', 'done') then raise exception 'not found' using errcode = 'P0002'; end if;
  if o.status = p_status then return; end if;
  if o.status = 'declined' or (p_status = 'declined' and o.status = 'done') or (p_status = 'done' and o.status = 'offered') then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.task_offers set status = p_status, changed_at = now(), told = case when k = any (told) then told else told || k end where id = p_id;
  if not (k = any (o.told)) and public.is_mutual(me, o.from_id) then
    insert into public.friend_events (user_id, from_id, kind, text) values (o.from_id, me, k, o.text);
  end if;
end $$;
-- The giver takes it back while nobody has answered, or clears it from their list.
create or replace function public.task_unsend(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.task_offers where id = p_id and from_id = auth.uid() and status <> 'accepted';
end $$;
create or replace function public.my_offers()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text, 'day', o.day, 'status', o.status, 'mine', o.from_id = auth.uid(), 'at', o.created_at,
      'person', jsonb_build_object('id', p.id, 'name', p.display_name)) order by o.created_at desc), '[]'::jsonb)
  from (select * from public.task_offers x where (x.from_id = auth.uid() or x.to_id = auth.uid()) and x.created_at > now() - interval '60 days' order by x.created_at desc limit 200) o
  join public.profiles p on p.id = case when o.from_id = auth.uid() then o.to_id else o.from_id end
  where not public.is_blocked(auth.uid(), p.id);
$$;

create or replace function public.challenge_create(p_id uuid, p_name text, p_icon text, p_starts date, p_days integer)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-challenge:' || me::text));
  if exists (select 1 from public.challenges where id = p_id) then
    if exists (select 1 from public.challenges where id = p_id and owner_id = me) then return; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if (select count(*) from public.challenges where owner_id = me) >= 20 then raise exception 'too many challenges' using errcode = 'P0001'; end if;
  if p_starts is null or p_starts < current_date - 2 or p_starts > current_date + 60 then raise exception 'invalid start' using errcode = '22023'; end if;
  insert into public.challenges (id, owner_id, name, icon, starts_on, days) values (p_id, me, btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), coalesce(p_icon, '🏆'), p_starts, p_days);
  insert into public.challenge_members (challenge_id, user_id, status) values (p_id, me, 'joined');
end $$;
create or replace function public.challenge_delete(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.challenges where id = p_id and owner_id = auth.uid();
end $$;
create or replace function public.challenge_invite(p_id uuid, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); c public.challenges;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into c from public.challenges where id = p_id and owner_id = me for update;
  if c.id is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_person is null or p_person = me or not public.is_mutual(me, p_person) then raise exception 'not a friend' using errcode = '42501'; end if;
  if exists (select 1 from public.challenge_members where challenge_id = p_id and user_id = p_person and status <> 'out') then return; end if;
  if exists (select 1 from public.challenge_members where challenge_id = p_id and user_id = p_person and at > now() - interval '1 hour') then raise exception 'asked already' using errcode = 'P0001'; end if;
  if (select count(*) from public.challenge_members where challenge_id = p_id and status <> 'out') >= 20 then raise exception 'challenge full' using errcode = 'P0001'; end if;
  if (select count(*) from public.challenge_members m join public.challenges x on x.id = m.challenge_id where x.owner_id = me and m.user_id <> me and m.at > now() - interval '1 day') >= 60 then raise exception 'too many invites' using errcode = 'P0001'; end if;
  insert into public.challenge_members (challenge_id, user_id, status) values (p_id, p_person, 'invited') on conflict (challenge_id, user_id) do update set status = 'invited', at = now();
  insert into public.friend_events (user_id, from_id, kind, text) values (p_person, me, 'challenge', c.icon || ' ' || c.name);
end $$;
create or replace function public.challenge_answer(p_id uuid, p_yes boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-challenge:' || me::text));
  if not exists (select 1 from public.challenge_members where challenge_id = p_id and user_id = me and status <> 'out') then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_yes is true and (select count(*) from public.challenge_members where user_id = me and status = 'joined') >= 50 then raise exception 'too many challenges' using errcode = 'P0001'; end if;
  update public.challenge_members set status = case when p_yes is true then 'joined' else 'out' end, at = now() where challenge_id = p_id and user_id = me and status = 'invited';
end $$;
create or replace function public.challenge_remove(p_id uuid, p_person uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); boss uuid;
begin
  if me is null then raise exception 'not signed in'; end if;
  select owner_id into boss from public.challenges where id = p_id;
  if boss is null or p_person is null or p_person = boss or not (me = boss or p_person = me) then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.challenge_members set status = 'out', at = now() where challenge_id = p_id and user_id = p_person and status <> 'out';
end $$;
-- My own day, ticked or not: today or the few days before (a phone can have been offline), inside the challenge.
create or replace function public.challenge_tick(p_id uuid, p_day date, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); c public.challenges;
begin
  if me is null then raise exception 'not signed in'; end if;
  select x.* into c from public.challenges x join public.challenge_members m on m.challenge_id = x.id where x.id = p_id and m.user_id = me and m.status = 'joined';
  if c.id is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_day is null or p_day < c.starts_on or p_day >= c.starts_on + c.days or p_day > current_date + 1 or p_day < current_date - 4 then raise exception 'invalid day' using errcode = '22023'; end if;
  if p_on is true then insert into public.challenge_days (challenge_id, user_id, day) values (p_id, me, p_day) on conflict do nothing;
  else delete from public.challenge_days where challenge_id = p_id and user_id = me and day = p_day; end if;
end $$;
create or replace function public.my_challenges()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(z.j order by z.starts_on desc, z.created_at desc), '[]'::jsonb) from (
    select c.starts_on, c.created_at, case when m.status = 'invited' then
      jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon, 'starts_on', c.starts_on, 'days', c.days, 'status', 'invited', 'owner', jsonb_build_object('id', c.owner_id, 'name', o.display_name))
    else
      jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon, 'starts_on', c.starts_on, 'days', c.days, 'status', 'joined', 'mine', c.owner_id = auth.uid(), 'owner', jsonb_build_object('id', c.owner_id, 'name', o.display_name),
        'people', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'status', q.status,
            'done', (select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) from public.challenge_days d where d.challenge_id = c.id and d.user_id = p.id)) order by (p.id = c.owner_id) desc, p.display_name)
          from public.challenge_members q join public.profiles p on p.id = q.user_id where q.challenge_id = c.id and q.status <> 'out' and (p.id = auth.uid() or not public.is_blocked(auth.uid(), p.id))))
    end as j
    from public.challenge_members m join public.challenges c on c.id = m.challenge_id join public.profiles o on o.id = c.owner_id
    where m.user_id = auth.uid() and c.starts_on + c.days > current_date - 60 and (m.status = 'joined' or m.status = 'invited' and not public.is_blocked(auth.uid(), c.owner_id))
    limit 80
  ) z;
$$;

-- Blocking someone: out of each other's challenges, and unanswered tasks are gone.
create or replace function public.friends_after_block()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.challenge_members m set status = 'out', at = now() from public.challenges c
  where c.id = m.challenge_id and m.status <> 'out' and ((c.owner_id = new.blocker_id and m.user_id = new.blocked_id) or (c.owner_id = new.blocked_id and m.user_id = new.blocker_id));
  update public.task_offers o set status = 'declined', changed_at = now()
  where o.status = 'offered' and ((o.from_id = new.blocker_id and o.to_id = new.blocked_id) or (o.from_id = new.blocked_id and o.to_id = new.blocker_id));
  return new;
end $$;
revoke all on function public.friends_after_block() from public, anon, authenticated;
drop trigger if exists blocks_leave_challenges on public.blocks;
create trigger blocks_leave_challenges after insert on public.blocks for each row execute function public.friends_after_block();

-- Server only: news about tasks and challenges to send (under the same switch as chat notifications); each is handed out once.
create or replace function public.claim_friend_events()
returns table (user_id uuid, kind text, from_name text, text text, preview boolean)
language sql security definer set search_path = '' as $$
  with gone as (delete from public.friend_events e where e.id > 0 returning e.*)
  select g.user_id, g.kind, p.display_name, g.text, coalesce(n.preview, true)
  from gone g join public.profiles p on p.id = g.from_id left join public.notify_prefs n on n.user_id = g.user_id
  where g.at > now() - interval '1 hour' and coalesce(n.chat, true) and not public.is_blocked(g.user_id, g.from_id)
  order by g.id;
$$;
revoke all on function public.claim_friend_events() from public, anon, authenticated;
grant execute on function public.claim_friend_events() to service_role;
revoke all on function public.task_give(uuid, uuid, text, date) from public, anon;
revoke all on function public.task_answer(uuid, text) from public, anon;
revoke all on function public.task_unsend(uuid) from public, anon;
revoke all on function public.my_offers() from public, anon;
revoke all on function public.challenge_create(uuid, text, text, date, integer) from public, anon;
revoke all on function public.challenge_delete(uuid) from public, anon;
revoke all on function public.challenge_invite(uuid, uuid) from public, anon;
revoke all on function public.challenge_answer(uuid, boolean) from public, anon;
revoke all on function public.challenge_remove(uuid, uuid) from public, anon;
revoke all on function public.challenge_tick(uuid, date, boolean) from public, anon;
revoke all on function public.my_challenges() from public, anon;
grant execute on function public.task_give(uuid, uuid, text, date) to authenticated;
grant execute on function public.task_answer(uuid, text) to authenticated;
grant execute on function public.task_unsend(uuid) to authenticated;
grant execute on function public.my_offers() to authenticated;
grant execute on function public.challenge_create(uuid, text, text, date, integer) to authenticated;
grant execute on function public.challenge_delete(uuid) to authenticated;
grant execute on function public.challenge_invite(uuid, uuid) to authenticated;
grant execute on function public.challenge_answer(uuid, boolean) to authenticated;
grant execute on function public.challenge_remove(uuid, uuid) to authenticated;
grant execute on function public.challenge_tick(uuid, date, boolean) to authenticated;
grant execute on function public.my_challenges() to authenticated;

-- ---------------------------------------------------------------------
-- PROFILE PICTURES — one small JPEG each. Seen by you, people you follow or who follow you, and people in a group, list or
-- challenge with you; never across a block. profiles.avatar_at says when it last changed, so it is downloaded only then.
-- ---------------------------------------------------------------------
alter table public.profiles add column if not exists avatar_at timestamptz;
create table if not exists public.profile_pictures (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  data    text not null check (char_length(data) between 100 and 40000 and data ~ '^/9j/[A-Za-z0-9+/]+={0,2}$')   -- base64 of a JPEG
);
alter table public.profile_pictures enable row level security;
revoke all on public.profile_pictures from public, anon, authenticated;
grant select on public.profile_pictures to authenticated;
create or replace function public.sees_picture(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user = auth.uid() or (not public.is_blocked(auth.uid(), p_user) and (
    exists (select 1 from public.follows f where (f.follower_id = auth.uid() and f.followee_id = p_user) or (f.follower_id = p_user and f.followee_id = auth.uid()))
    or exists (select 1 from public.group_members x join public.group_members y on y.group_id = x.group_id where x.user_id = auth.uid() and y.user_id = p_user and x.status = 'joined' and y.status = 'joined')
    or exists (select 1 from public.shared_list_members x join public.shared_list_members y on y.list_id = x.list_id where x.user_id = auth.uid() and y.user_id = p_user and x.status = 'joined' and y.status = 'joined')
    or exists (select 1 from public.challenge_members x join public.challenge_members y on y.challenge_id = x.challenge_id where x.user_id = auth.uid() and y.user_id = p_user and x.status = 'joined' and y.status = 'joined')));
$$;
revoke all on function public.sees_picture(uuid) from public, anon;
grant execute on function public.sees_picture(uuid) to authenticated;
drop policy if exists "profile_pictures: people I know" on public.profile_pictures;
create policy "profile_pictures: people I know" on public.profile_pictures for select to authenticated using (public.sees_picture(user_id));
create or replace function public.picture_save(p_data text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); t timestamptz := clock_timestamp();
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_data is null then
    delete from public.profile_pictures where user_id = me;
    update public.profiles set avatar_at = null where id = me;
    return null;
  end if;
  insert into public.profile_pictures (user_id, data) values (me, p_data) on conflict (user_id) do update set data = excluded.data;
  update public.profiles set avatar_at = t where id = me;
  return t;
end $$;
revoke all on function public.picture_save(text) from public, anon;
grant execute on function public.picture_save(text) to authenticated;

-- Reporting someone: also from a challenge you are both in; without deleted messages.
create or replace function public.report_user(p_id uuid, p_reason text, p_details text, p_include boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); chat jsonb := '[]'::jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_id is null or p_id = me then raise exception 'no such person' using errcode = '22023'; end if;
  -- only someone you have actually dealt with: a follow, a chat, a group, a challenge, a task, or someone you blocked
  if not exists (select 1 from public.follows where (follower_id = me and followee_id = p_id) or (follower_id = p_id and followee_id = me))
     and not exists (select 1 from public.messages where (sender_id = me and recipient_id = p_id) or (sender_id = p_id and recipient_id = me))
     and not exists (select 1 from public.group_members x join public.group_members y on y.group_id = x.group_id where x.user_id = me and y.user_id = p_id and x.status = 'joined' and y.status <> 'invited')
     and not exists (select 1 from public.challenge_members x join public.challenge_members y on y.challenge_id = x.challenge_id where x.user_id = me and y.user_id = p_id and x.status = 'joined' and y.status <> 'invited')
     and not exists (select 1 from public.task_offers where to_id = me and from_id = p_id)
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
      from (select * from (
              select x.sender_id, x.created_at, coalesce(x.body, case when x.media_type = 'audio' then '🎤 Voice note' end) as body, x.media_path
              from public.messages x where not x.deleted and ((x.sender_id = me and x.recipient_id = p_id) or (x.sender_id = p_id and x.recipient_id = me))
              union all
              select y.sender_id, y.created_at, coalesce(y.body, case when y.media_type = 'audio' then '🎤 Voice note' end), y.media_path
              from public.group_messages y where not y.deleted and y.sender_id = p_id and y.created_at >= public.group_since(y.group_id)) both_
            order by created_at desc limit 30) m;
  end if;
  insert into public.reports (reporter_id, reported_id, reason, details, messages)
  values (me, p_id, p_reason, left(btrim(coalesce(p_details, '')), 500), chat);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.report_user(uuid, text, text, boolean) from public, anon;
grant execute on function public.report_user(uuid, text, text, boolean) to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'study_decks') then
    alter publication supabase_realtime add table public.study_decks;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- END-TO-END ENCRYPTION — each device has its own key pair; only the public half is kept here. A message (and its photo or
-- voice note) is locked on the sender's phone with a new key, and that key is locked for each device of the people in the
-- chat. The server only ever sees enc = { v, epk, iv, ct, keys: { device: wrapped key }, media_iv? }, never the words.
-- ---------------------------------------------------------------------
create table if not exists public.device_keys (
  device_id  uuid primary key,
  user_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  pub        text not null check (char_length(pub) between 80 and 120 and pub ~ '^[A-Za-z0-9+/]+={0,2}$'),   -- raw P-256 public key, base64
  created_at timestamptz not null default now(),
  seen_at    timestamptz not null default now()
);
create index if not exists device_keys_user_idx on public.device_keys (user_id);
alter table public.device_keys enable row level security;
revoke all on public.device_keys from public, anon, authenticated;
grant select on public.device_keys to authenticated;
drop policy if exists "device_keys: people I know" on public.device_keys;
create policy "device_keys: people I know" on public.device_keys for select to authenticated using (public.sees_picture(user_id));

-- This device's public key: added, or seen again. Up to 10 devices; ones not seen for 90 days are dropped.
create or replace function public.device_key_save(p_device uuid, p_pub text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if exists (select 1 from public.device_keys where device_id = p_device and user_id <> me) then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.device_keys where user_id = me and seen_at < now() - interval '90 days';
  if exists (select 1 from public.device_keys where device_id = p_device) then
    update public.device_keys set seen_at = now() where device_id = p_device and pub = p_pub;
    if not found then raise exception 'key changed' using errcode = '42501'; end if;   -- a device keeps its key; a new key is a new device
    return;
  end if;
  if (select count(*) from public.device_keys where user_id = me) >= 10 then
    delete from public.device_keys where device_id = (select device_id from public.device_keys where user_id = me order by seen_at limit 1);
  end if;
  insert into public.device_keys (device_id, user_id, pub) values (p_device, me, p_pub);
end $$;
create or replace function public.device_key_drop(p_device uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.device_keys where device_id = p_device and user_id = auth.uid();
$$;
revoke all on function public.device_key_save(uuid, text) from public, anon;
revoke all on function public.device_key_drop(uuid) from public, anon;
grant execute on function public.device_key_save(uuid, text) to authenticated;
grant execute on function public.device_key_drop(uuid) to authenticated;

create or replace function public.enc_ok(e jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select e is null or (jsonb_typeof(e) = 'object' and char_length(e::text) <= 30000 and (e ->> 'v') = '1'
    and jsonb_typeof(e -> 'keys') = 'object' and jsonb_typeof(e -> 'ct') = 'string' and jsonb_typeof(e -> 'iv') = 'string' and jsonb_typeof(e -> 'epk') = 'string');
$$;
revoke all on function public.enc_ok(jsonb) from public, anon;
grant execute on function public.enc_ok(jsonb) to authenticated, service_role;
alter table public.messages add column if not exists enc jsonb;
alter table public.group_messages add column if not exists enc jsonb;
alter table public.messages drop constraint if exists messages_enc_check;
alter table public.messages add constraint messages_enc_check check (public.enc_ok(enc));
alter table public.group_messages drop constraint if exists group_messages_enc_check;
alter table public.group_messages add constraint group_messages_enc_check check (public.enc_ok(enc));
alter table public.messages drop constraint if exists messages_something_check;
alter table public.messages add constraint messages_something_check check (deleted or body is not null or media_path is not null or enc is not null);
alter table public.group_messages drop constraint if exists group_messages_something_check;
alter table public.group_messages add constraint group_messages_something_check check (deleted or body is not null or media_path is not null or enc is not null);

-- ---------------------------------------------------------------------
-- GROUP EVENTS — a date, a place and who is coming. The title is the message; event = { at, place }; rsvps = { user: yes|maybe|no }.
-- ---------------------------------------------------------------------
alter table public.group_messages add column if not exists event jsonb;
alter table public.group_messages add column if not exists rsvps jsonb not null default '{}'::jsonb;
-- ---------------------------------------------------------------------
-- PINNED MESSAGES — either person in a chat, or anyone in a group, can pin one.
-- ---------------------------------------------------------------------
alter table public.messages add column if not exists pinned boolean not null default false;
alter table public.group_messages add column if not exists pinned boolean not null default false;
create or replace function public.message_pin(p_id uuid, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  update public.messages m set pinned = coalesce(p_on, false)
  where m.id = p_id and not m.deleted and (m.sender_id = me or m.recipient_id = me) and m.created_at > now() - interval '7 days' and public.is_mutual(m.sender_id, m.recipient_id);
  if found then return; end if;
  update public.group_messages m set pinned = coalesce(p_on, false)
  where m.id = p_id and not m.deleted and m.created_at > now() - interval '7 days' and m.created_at >= public.group_since(m.group_id) and not public.group_hides(m.sender_id);
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.message_pin(uuid, boolean) from public, anon;
grant execute on function public.message_pin(uuid, boolean) to authenticated;

-- A new message starts unpinned, whatever a client sends; deleting clears what it locked away.
create or replace function public.messages_before_insert()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.created_at := now();   -- server time, never the client's
  new.read_at := null; new.reactions := '{}'::jsonb; new.deleted := false; new.pinned := false;
  return new;
end $$;
create or replace function public.group_messages_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.created_at := now();   -- server time, never the client's
  new.reactions := '{}'::jsonb; new.votes := '{}'::jsonb; new.deleted := false; new.pinned := false; new.rsvps := '{}'::jsonb;
  if new.poll is not null then new.poll := jsonb_build_object('options', new.poll -> 'options', 'multi', coalesce(new.poll -> 'multi' = 'true'::jsonb, false), 'closed', false); end if;
  if (select count(*) from public.group_messages where sender_id = new.sender_id and created_at > now() - interval '1 minute') >= 40 then
    raise exception 'slow down' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.group_messages_before_insert() from public, anon, authenticated;

alter table public.group_messages drop constraint if exists group_messages_event_check;
alter table public.group_messages add constraint group_messages_event_check check (event is null or (jsonb_typeof(event) = 'object' and char_length(event::text) <= 600
  and (event ->> 'at') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}' and (event -> 'place' is null or jsonb_typeof(event -> 'place') = 'string') and (body is not null or deleted)));
-- (recreated, so the trigger above can set rsvps)
create or replace function public.group_rsvp(p_id uuid, p_answer text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_answer is not null and p_answer not in ('yes', 'maybe', 'no') then raise exception 'invalid answer' using errcode = '22023'; end if;
  update public.group_messages m set rsvps = case when p_answer is null then m.rsvps - me::text else m.rsvps || jsonb_build_object(me::text, p_answer) end
  where m.id = p_id and m.event is not null and not m.deleted and m.created_at > now() - interval '7 days' and m.created_at >= public.group_since(m.group_id) and not public.group_hides(m.sender_id);
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.group_rsvp(uuid, text) from public, anon;
grant execute on function public.group_rsvp(uuid, text) to authenticated;
create or replace function public.message_delete(p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); f text;
begin
  if me is null then raise exception 'not signed in'; end if;
  select media_path into f from public.messages where id = p_id and sender_id = me for update;
  if found then
    update public.messages set deleted = true, body = null, media_path = null, media_type = null, reply_to = null, reactions = '{}'::jsonb, enc = null, pinned = false where id = p_id;
    return f;
  end if;
  select media_path into f from public.group_messages where id = p_id and sender_id = me for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  update public.group_messages set deleted = true, body = null, media_path = null, media_type = null, reply_to = null, reactions = '{}'::jsonb, poll = null, votes = '{}'::jsonb,
    enc = null, pinned = false, event = null, rsvps = '{}'::jsonb where id = p_id;
  return f;
end $$;

-- Notifications can't say what a locked message says.
create or replace function public.claim_message_pushes(p_sender uuid default null)
returns table (sender_id uuid, recipient_id uuid, sender_name text, body text, photo boolean, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.message_pushes (message_id)
    select m.id from public.messages m
    where m.created_at > now() - interval '10 minutes' and m.read_at is null and not m.deleted and (p_sender is null or m.sender_id = p_sender)
      and public.is_mutual(m.sender_id, m.recipient_id)
    on conflict do nothing
    returning message_id
  )
  select m.sender_id, m.recipient_id, p.display_name,
    left(case when m.enc is not null then '🔒 New message' else coalesce(m.body, case when m.media_type = 'audio' then '🎤 Voice note' end) end, 300), m.media_path is not null and m.enc is null, coalesce(n.preview, true)
  from fresh f join public.messages m on m.id = f.message_id join public.profiles p on p.id = m.sender_id
  left join public.notify_prefs n on n.user_id = m.recipient_id
  where coalesce(n.chat, true) order by m.created_at;
$$;
create or replace function public.claim_group_pushes(p_sender uuid default null)
returns table (group_id uuid, group_name text, icon text, recipient_id uuid, sender_name text, body text, kind text, preview boolean)
language sql security definer set search_path = '' as $$
  with fresh as (
    insert into public.group_message_pushes (message_id)
    select m.id from public.group_messages m
    where m.created_at > now() - interval '10 minutes' and not m.deleted and (p_sender is null or m.sender_id = p_sender)
    on conflict do nothing
    returning message_id
  ), asked as (
    update public.group_members q set told = true where q.status = 'invited' and not q.told and q.at > now() - interval '1 hour' returning q.group_id, q.user_id
  )
  select g.id, g.name, g.icon, r.user_id, p.display_name,
    left(case when m.enc is not null then '🔒 New message' when m.poll is not null then '📊 ' || m.body when m.event is not null then '📅 ' || m.body
      else coalesce(m.body, case when m.media_type = 'audio' then '🎤 Voice note' else '📷 Photo' end) end, 300), 'message', coalesce(n.preview, true)
  from fresh f join public.group_messages m on m.id = f.message_id join public.group_chats g on g.id = m.group_id join public.profiles p on p.id = m.sender_id
  join public.group_members r on r.group_id = m.group_id and r.user_id <> m.sender_id and r.status = 'joined' and not r.muted and r.at <= m.created_at and r.read_at < m.created_at
  left join public.notify_prefs n on n.user_id = r.user_id
  where coalesce(n.chat, true) and not public.is_blocked(r.user_id, m.sender_id)
  union all
  select g.id, g.name, g.icon, a.user_id, p.display_name, null, 'invite', coalesce(n.preview, true)
  from asked a join public.group_chats g on g.id = a.group_id join public.profiles p on p.id = g.owner_id left join public.notify_prefs n on n.user_id = a.user_id
  where coalesce(n.chat, true) and not public.is_blocked(a.user_id, g.owner_id);
$$;

-- Reporting with locked messages: the server can't read them, so the reporter's phone sends what it shows (marked as such).
create or replace function public.report_user(p_id uuid, p_reason text, p_details text, p_include boolean, p_messages jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb; extra jsonb;
begin
  r := public.report_user(p_id, p_reason, p_details, p_include);
  if (r ->> 'ok')::boolean and p_include and jsonb_typeof(p_messages) = 'array' then
    select coalesce(jsonb_agg(jsonb_build_object('from', case when x ->> 'from' = 'reported' then 'reported' else 'reporter' end, 'at', left(x ->> 'at', 40), 'text', left(x ->> 'text', 2000), 'phone', true)), '[]'::jsonb)
      into extra from (select value as x from jsonb_array_elements(p_messages) limit 30) q where jsonb_typeof(x) = 'object';
    update public.reports set messages = messages || extra
    where id = (select id from public.reports where reporter_id = auth.uid() and reported_id = p_id order by created_at desc limit 1);
  end if;
  return r;
end $$;
revoke all on function public.report_user(uuid, text, text, boolean, jsonb) from public, anon;
grant execute on function public.report_user(uuid, text, text, boolean, jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- CHALLENGE PHOTOS — one photo for a ticked day; seen by the others in the challenge; gone after 7 days, like chat photos.
-- Files: {me}/c-{challenge}/{day}-{random}.jpg in "chat-media".
-- ---------------------------------------------------------------------
alter table public.challenge_days add column if not exists photo text;
create or replace function public.challenge_media_ok(object_name text, writing boolean)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare parts text[] := storage.foldername(object_name); s uuid; c uuid;
begin
  if auth.uid() is null or coalesce(array_length(parts, 1), 0) <> 2 or left(parts[2], 2) <> 'c-' then return false; end if;
  begin s := parts[1]::uuid; c := substring(parts[2] from 3)::uuid; exception when others then return false; end;
  if writing and s <> auth.uid() then return false; end if;
  return exists (select 1 from public.challenge_members m where m.challenge_id = c and m.user_id = auth.uid() and m.status = 'joined')
    and exists (select 1 from public.challenge_members m where m.challenge_id = c and m.user_id = s and m.status = 'joined')
    and (s = auth.uid() or not public.is_blocked(auth.uid(), s));
end $$;
revoke all on function public.challenge_media_ok(text, boolean) from public, anon;
grant execute on function public.challenge_media_ok(text, boolean) to authenticated;
drop policy if exists "chat-media: read challenge" on storage.objects;
create policy "chat-media: read challenge" on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and created_at > now() - interval '7 days' and public.challenge_media_ok(name, false));
drop policy if exists "chat-media: upload challenge" on storage.objects;
create policy "chat-media: upload challenge" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-media' and public.challenge_media_ok(name, true));
create or replace function public.challenge_photo(p_id uuid, p_day date, p_path text)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); pre text := auth.uid()::text || '/c-' || p_id::text || '/' || to_char(p_day, 'YYYY-MM-DD') || '-';
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_path is not null and (left(p_path, length(pre)) <> pre or substr(p_path, length(pre) + 1) !~ '^[A-Za-z0-9]{1,16}[.]jpg$') then raise exception 'invalid photo' using errcode = '22023'; end if;
  update public.challenge_days set photo = p_path where challenge_id = p_id and user_id = me and day = p_day;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
end $$;
revoke all on function public.challenge_photo(uuid, date, text) from public, anon;
grant execute on function public.challenge_photo(uuid, date, text) to authenticated;
create or replace function public.my_challenges()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(z.j order by z.starts_on desc, z.created_at desc), '[]'::jsonb) from (
    select c.starts_on, c.created_at, case when m.status = 'invited' then
      jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon, 'starts_on', c.starts_on, 'days', c.days, 'status', 'invited', 'owner', jsonb_build_object('id', c.owner_id, 'name', o.display_name))
    else
      jsonb_build_object('id', c.id, 'name', c.name, 'icon', c.icon, 'starts_on', c.starts_on, 'days', c.days, 'status', 'joined', 'mine', c.owner_id = auth.uid(), 'owner', jsonb_build_object('id', c.owner_id, 'name', o.display_name),
        'people', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.display_name, 'status', q.status,
            'done', (select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) from public.challenge_days d where d.challenge_id = c.id and d.user_id = p.id),
            'photos', (select coalesce(jsonb_object_agg(d.day, d.photo), '{}'::jsonb) from public.challenge_days d where d.challenge_id = c.id and d.user_id = p.id and d.photo is not null and d.day > current_date - 8))
            order by (p.id = c.owner_id) desc, p.display_name)
          from public.challenge_members q join public.profiles p on p.id = q.user_id where q.challenge_id = c.id and q.status <> 'out' and (p.id = auth.uid() or not public.is_blocked(auth.uid(), p.id))))
    end as j
    from public.challenge_members m join public.challenges c on c.id = m.challenge_id join public.profiles o on o.id = c.owner_id
    where m.user_id = auth.uid() and c.starts_on + c.days > current_date - 60 and (m.status = 'joined' or m.status = 'invited' and not public.is_blocked(auth.uid(), c.owner_id))
    limit 80
  ) z;
$$;

-- =====================================================================
-- Hustl update 2.25 (photos on tasks, task templates, a calendar link). Safe to run more than once.
-- =====================================================================

-- ---------------------------------------------------------------------
-- PHOTOS ON TASKS — up to three per task, in the private bucket "task-photos" at {me}/{task id}/{photo id}.jpg.
-- Only their owner sees them. tasks.photos lists the photo ids; the files themselves go through the Storage API.
-- ---------------------------------------------------------------------
alter table public.tasks add column if not exists photos jsonb;
alter table public.tasks drop constraint if exists tasks_photos_check;
alter table public.tasks add constraint tasks_photos_check check (photos is null or (jsonb_typeof(photos) = 'array'
  and jsonb_array_length(photos) <= 3 and char_length(photos::text) <= 60));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-photos', 'task-photos', false, 2097152, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "task-photos: read own" on storage.objects;
create policy "task-photos: read own" on storage.objects for select to authenticated
  using (bucket_id = 'task-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "task-photos: upload own" on storage.objects;
create policy "task-photos: upload own" on storage.objects for insert to authenticated
  with check (bucket_id = 'task-photos' and (storage.foldername(name))[1] = (select auth.uid())::text
    and array_length(storage.foldername(name), 1) = 2 and split_part(name, '/', 3) ~ '^[0-9a-f]{8}[.]jpg$');
drop policy if exists "task-photos: delete own" on storage.objects;
create policy "task-photos: delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'task-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Your photos that no task uses any more (taken off, or the task deleted over a day ago). The app removes them.
create or replace function public.my_orphan_task_photos()
returns setof text language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'task-photos' and (storage.foldername(o.name))[1] = auth.uid()::text
    and o.created_at < now() - interval '1 hour'
    and not exists (select 1 from public.tasks t
      where t.user_id = auth.uid() and t.id::text = (storage.foldername(o.name))[2]
        and coalesce(t.photos, '[]'::jsonb) ? split_part(split_part(o.name, '/', 3), '.', 1)
        and (not t.deleted or t.server_updated_at > now() - interval '1 day'))
  order by o.created_at limit 500;
$$;
revoke all on function public.my_orphan_task_photos() from public, anon;
grant execute on function public.my_orphan_task_photos() to authenticated;

-- Deleting an account also lists (and waits for) the task photos.
create or replace function public.account_delete_check(p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text; me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  e := public.account_check(me, p_password);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  return jsonb_build_object('ok', true, 'files', coalesce((
    select jsonb_agg(f.name) from (select o.name from storage.objects o
      where o.bucket_id = 'chat-media' and (storage.foldername(o.name))[1] = me::text limit 1000) f), '[]'::jsonb),
    'task_files', coalesce((
    select jsonb_agg(f.name) from (select o.name from storage.objects o
      where o.bucket_id = 'task-photos' and (storage.foldername(o.name))[1] = me::text limit 1000) f), '[]'::jsonb));
end $$;
create or replace function public.account_delete(p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e text; me uuid := auth.uid();
begin
  if me is null then raise exception 'not signed in'; end if;
  e := public.account_check(me, p_password);
  if e is not null then return jsonb_build_object('ok', false, 'error', e); end if;
  if exists (select 1 from storage.objects o where o.bucket_id in ('chat-media', 'task-photos') and (storage.foldername(o.name))[1] = me::text) then
    return jsonb_build_object('ok', false, 'error', 'files_left');
  end if;
  delete from auth.users where id = me;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.account_delete_check(text) from public, anon;
revoke all on function public.account_delete(text) from public, anon;
grant execute on function public.account_delete_check(text) to authenticated;
grant execute on function public.account_delete(text) to authenticated;

-- ---------------------------------------------------------------------
-- TASK TEMPLATES — a named checklist to reuse (packing, morning routine). Synced like study sets.
-- ---------------------------------------------------------------------
create table if not exists public.task_templates (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 60),
  items             jsonb not null default '[]'::jsonb
    check (case when jsonb_typeof(items) = 'array' then jsonb_array_length(items) <= 30 and char_length(items::text) <= 6000 else false end),
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists task_templates_user_changed_idx on public.task_templates (user_id, server_updated_at);
drop trigger if exists task_templates_before_write on public.task_templates;
create trigger task_templates_before_write before insert or update on public.task_templates
  for each row execute function public.money_before_write();
alter table public.task_templates enable row level security;
drop policy if exists "task_templates: own rows" on public.task_templates;
create policy "task_templates: own rows" on public.task_templates for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.task_templates from anon;
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'task_templates') then
    alter publication supabase_realtime add table public.task_templates;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- CALENDAR LINK — a private web address a calendar app (Google Calendar, iPhone) subscribes to.
-- The phone makes a random secret and keeps it; only its SHA-256 is stored here. The "cal" server function
-- (supabase/functions/cal) looks the hash up with calendar_feed and turns the result into an .ics calendar.
-- ---------------------------------------------------------------------
create table if not exists public.calendar_feeds (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  used_at    timestamptz
);
alter table public.calendar_feeds enable row level security;
revoke all on public.calendar_feeds from public, anon, authenticated;

create or replace function public.calendar_link_make(p_hash text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); at timestamptz := now();
begin
  if me is null then raise exception 'not signed in'; end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid link' using errcode = '22023'; end if;
  insert into public.calendar_feeds (user_id, token_hash, created_at) values (me, p_hash, at)
  on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = excluded.created_at, used_at = null;
  return at;
end $$;
create or replace function public.calendar_link_state()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('on', true, 'made', f.created_at, 'used', f.used_at) from public.calendar_feeds f where f.user_id = auth.uid()),
                  jsonb_build_object('on', false));
$$;
create or replace function public.calendar_link_drop()
returns void language sql security definer set search_path = '' as $$
  delete from public.calendar_feeds where user_id = auth.uid();
$$;
revoke all on function public.calendar_link_make(text) from public, anon;
revoke all on function public.calendar_link_state() from public, anon;
revoke all on function public.calendar_link_drop() from public, anon;
grant execute on function public.calendar_link_make(text) to authenticated;
grant execute on function public.calendar_link_state() to authenticated;
grant execute on function public.calendar_link_drop() to authenticated;

-- What the calendar shows: tasks (not finished ones from the past), reminders, and events in your groups.
-- For the server function only (service role).
create or replace function public.calendar_feed(p_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid;
begin
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then return null; end if;
  update public.calendar_feeds set used_at = now() where token_hash = p_hash returning user_id into me;
  if me is null then return null; end if;
  return jsonb_build_object(
    'tasks', coalesce((select jsonb_agg(x) from (
      select t.id, t.text, t.day, t.daily, t.weekdays, t.created_at, t.done_at from public.tasks t
      where t.user_id = me and not t.deleted
        and (t.daily or (t.day is not null and t.day >= current_date - 30 and (t.done_at is null or t.day >= current_date - 7)))
      order by t.daily desc, t.day limit 500) x), '[]'::jsonb),
    'alarms', coalesce((select jsonb_agg(x) from (
      select a.id, a.text, a.due_at, a.repeat, a.weekdays, a.tz from public.alarms a
      where a.user_id = me and not a.deleted and (a.repeat is not null or (a.done_at is null and a.due_at > now() - interval '30 days'))
      order by a.due_at limit 300) x), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(x) from (
      select m.id, m.body as title, m.event ->> 'at' as at, m.event ->> 'place' as place, g.name as grp, m.rsvps ->> me::text as answer
      from public.group_messages m join public.group_chats g on g.id = m.group_id
      join public.group_members gm on gm.group_id = m.group_id and gm.user_id = me and gm.status = 'joined'
      where m.event is not null and not m.deleted and m.body is not null
      order by m.created_at desc limit 100) x), '[]'::jsonb),
    'countdowns', coalesce((select jsonb_agg(x) from (
      select c.id, c.title, c.on_day from public.countdowns c
      where c.user_id = me and not c.deleted and c.on_day >= current_date - 7
      order by c.on_day limit 50) x), '[]'::jsonb));
end $$;
revoke all on function public.calendar_feed(text) from public, anon, authenticated;
grant execute on function public.calendar_feed(text) to service_role;

-- =====================================================================
-- Hustl update 2.26 (a habit report for daily tasks, countdowns). Safe to run more than once.
-- =====================================================================

-- ---------------------------------------------------------------------
-- HABITS — a daily task remembers which days it was ticked: { "from": "2026-12-09", "days": ["2026-12-09", …] }
-- (about the last year). The app works out the runs and the share of days from it.
-- ---------------------------------------------------------------------
alter table public.tasks add column if not exists habit jsonb;
alter table public.tasks drop constraint if exists tasks_habit_check;
alter table public.tasks add constraint tasks_habit_check check (habit is null or (jsonb_typeof(habit) = 'object'
  and jsonb_typeof(habit -> 'days') = 'array' and jsonb_array_length(habit -> 'days') <= 370 and char_length(habit::text) <= 6000));

-- ---------------------------------------------------------------------
-- COUNTDOWNS — "Semester exam, 12 Feb": days left on the Tasks page. With warn on, a notification comes 30, 7 and
-- 1 day before and on the day, between 9 and 11 in the morning in the person's time zone (claim_countdown_alerts,
-- sent by the "push" function). deck: a study set to get through before then (study_decks.id), or null.
-- ---------------------------------------------------------------------
create table if not exists public.countdowns (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 60),
  on_day            date not null,
  deck              uuid,
  warn              boolean not null default true,
  tz                text check (char_length(tz) <= 64),
  deleted           boolean not null default false,
  updated_at        timestamptz not null,
  server_updated_at timestamptz not null default clock_timestamp()
);
create index if not exists countdowns_user_changed_idx on public.countdowns (user_id, server_updated_at);
create index if not exists countdowns_soon_idx on public.countdowns (on_day) where warn and not deleted;
drop trigger if exists countdowns_before_write on public.countdowns;
create trigger countdowns_before_write before insert or update on public.countdowns
  for each row execute function public.money_before_write();
alter table public.countdowns enable row level security;
drop policy if exists "countdowns: own rows" on public.countdowns;
create policy "countdowns: own rows" on public.countdowns for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.countdowns from anon;
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'countdowns') then
    alter publication supabase_realtime add table public.countdowns;
  end if;
end $$;

-- Each warning goes out once.
create table if not exists public.countdown_pushes (
  countdown_id uuid not null references public.countdowns (id) on delete cascade,
  days         integer not null,
  primary key (countdown_id, days)
);
alter table public.countdown_pushes enable row level security;
revoke all on public.countdown_pushes from public, anon, authenticated;

create or replace function public.claim_countdown_alerts()
returns table (user_id uuid, title text, on_day date, days integer)
language plpgsql security definer set search_path = '' as $$
declare r record; l timestamp; n integer;
begin
  for r in select c.id, c.user_id, c.title, c.on_day, c.tz from public.countdowns c
           where c.warn and not c.deleted and c.tz is not null
             and c.on_day between current_date - 1 and current_date + 31 loop
    begin
      l := now() at time zone r.tz;
      continue when l::time < time '09:00' or l::time >= time '11:00';
      n := r.on_day - l::date;
      continue when n not in (30, 7, 1, 0);
      insert into public.countdown_pushes (countdown_id, days) values (r.id, n) on conflict do nothing;
      if found then
        user_id := r.user_id; title := r.title; on_day := r.on_day; days := n;
        return next;
      end if;
    exception when others then null;   -- one bad row (say, an unknown time zone) never stops the others
    end;
  end loop;
end $$;
revoke all on function public.claim_countdown_alerts() from public, anon, authenticated;
grant execute on function public.claim_countdown_alerts() to service_role;

notify pgrst, 'reload schema';

-- =====================================================================
-- Hustl update 2.27 (receipt photos on spending). Safe to run more than once.
-- =====================================================================
-- RECEIPTS — up to three photo ids on an expense; the files live in the private "task-photos" bucket at {me}/{expense}/{photo}.jpg.
alter table public.expenses add column if not exists photos jsonb;
alter table public.expenses drop constraint if exists expenses_photos_check;
alter table public.expenses add constraint expenses_photos_check check (photos is null or (jsonb_typeof(photos) = 'array'
  and jsonb_array_length(photos) <= 3 and char_length(photos::text) <= 60));
-- A photo is kept while a task or an expense uses it.
create or replace function public.my_orphan_task_photos()
returns setof text language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'task-photos' and (storage.foldername(o.name))[1] = auth.uid()::text
    and o.created_at < now() - interval '1 hour'
    and not exists (select 1 from public.tasks t
      where t.user_id = auth.uid() and t.id::text = (storage.foldername(o.name))[2]
        and coalesce(t.photos, '[]'::jsonb) ? split_part(split_part(o.name, '/', 3), '.', 1)
        and (not t.deleted or t.server_updated_at > now() - interval '1 day'))
    and not exists (select 1 from public.expenses e
      where e.user_id = auth.uid() and e.id::text = (storage.foldername(o.name))[2]
        and coalesce(e.photos, '[]'::jsonb) ? split_part(split_part(o.name, '/', 3), '.', 1)
        and (not e.deleted or e.server_updated_at > now() - interval '1 day'))
  order by o.created_at limit 500;
$$;
revoke all on function public.my_orphan_task_photos() from public, anon;
grant execute on function public.my_orphan_task_photos() to authenticated;

-- CONNECTED APPS (2.27) — other apps with an MCP server that Hustl AI may use for you (supabase/functions/ai/mcp.mjs).
-- At most 5 each. The access key is kept encrypted in Supabase Vault; nobody can read it back through the API, not even
-- its owner: only the "ai" server function (service role) gets it, to send it to that app's own address.
create table if not exists public.mcp_servers (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 40),
  url         text not null check (char_length(url) <= 300 and url ~ '^https://[A-Za-z0-9.-]+\.[A-Za-z0-9-]+(:443)?(/[^[:space:]]*)?$'),
  secret_id   uuid,              -- the key in vault.secrets (null: no key)
  enabled     boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists mcp_servers_user on public.mcp_servers (user_id);
alter table public.mcp_servers enable row level security;   -- no policies: only through the functions below
revoke all on public.mcp_servers from public, anon, authenticated;

-- Your connected apps, without the keys.
create or replace function public.mcp_list()
returns table (id uuid, name text, url text, enabled boolean, has_key boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.url, s.enabled, s.secret_id is not null, s.created_at
  from public.mcp_servers s where s.user_id = auth.uid() order by s.created_at;
$$;

-- Add (p_id null) or change one. p_key: null = keep the saved key, '' = no key, text = a new key.
-- A new address needs the key again (or ''), so a key is never sent somewhere other than where it was given for.
create or replace function public.mcp_save(p_id uuid, p_name text, p_url text, p_key text default null, p_enabled boolean default true)
returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); v_row public.mcp_servers; v_id uuid; v_secret uuid;
begin
  if me is null then raise exception 'sign in first' using errcode = '42501'; end if;
  p_name := btrim(coalesce(p_name, '')); p_url := btrim(coalesce(p_url, ''));
  if p_key is not null and char_length(p_key) > 4000 then raise exception 'key too long' using errcode = '22023'; end if;
  if p_id is null then
    perform pg_advisory_xact_lock(hashtext('mcp_save'), hashtext(me::text));
    if (select count(*) from public.mcp_servers where user_id = me) >= 5 then raise exception 'at most 5 connected apps' using errcode = '22023'; end if;
    insert into public.mcp_servers (user_id, name, url, enabled) values (me, p_name, p_url, coalesce(p_enabled, true)) returning id into v_id;
  else
    select * into v_row from public.mcp_servers where id = p_id and user_id = me for update;
    if not found then raise exception 'not found' using errcode = 'P0002'; end if;
    if v_row.url is distinct from p_url and p_key is null and v_row.secret_id is not null then
      raise exception 'enter the key again for the new address' using errcode = '22023';
    end if;
    update public.mcp_servers set name = p_name, url = p_url, enabled = coalesce(p_enabled, v_row.enabled), updated_at = now() where id = p_id;
    v_id := p_id; v_secret := v_row.secret_id;
  end if;
  if p_key is not null then
    if v_secret is not null then delete from vault.secrets where id = v_secret; v_secret := null; end if;
    if p_key <> '' then v_secret := vault.create_secret(p_key, null, 'Hustl connected app key'); end if;
    update public.mcp_servers set secret_id = v_secret where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public.mcp_delete(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.mcp_servers where id = p_id and user_id = auth.uid();
$$;

-- A removed app (or a deleted account) takes its key with it.
create or replace function public.mcp_forget_key()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.secret_id is not null then delete from vault.secrets where id = old.secret_id; end if;
  return old;
end $$;
drop trigger if exists mcp_servers_forget_key on public.mcp_servers;
create trigger mcp_servers_forget_key after delete on public.mcp_servers for each row execute function public.mcp_forget_key();
revoke all on function public.mcp_forget_key() from public, anon, authenticated;

-- For the "ai" server function only: the apps with their keys.
create or replace function public.mcp_servers_for(p_user uuid, p_all boolean default false)
returns table (id uuid, name text, url text, key text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.url, d.decrypted_secret
  from public.mcp_servers s left join vault.decrypted_secrets d on d.id = s.secret_id
  where s.user_id = p_user and (s.enabled or p_all) order by s.created_at limit 5;
$$;

revoke all on function public.mcp_list() from public, anon;
revoke all on function public.mcp_save(uuid, text, text, text, boolean) from public, anon;
revoke all on function public.mcp_delete(uuid) from public, anon;
grant execute on function public.mcp_list() to authenticated;
grant execute on function public.mcp_save(uuid, text, text, text, boolean) to authenticated;
grant execute on function public.mcp_delete(uuid) to authenticated;
revoke all on function public.mcp_servers_for(uuid, boolean) from public, anon, authenticated;
grant execute on function public.mcp_servers_for(uuid, boolean) to service_role;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- SHARED STUDY SETS (2.27) — a copy of a study set for a friend (none of your progress goes with it); they add it to
-- their sets or say no. Only the functions touch this table.
-- ---------------------------------------------------------------------
create table if not exists public.deck_offers (
  id         uuid primary key,                                              -- also the id of their set once it's added
  from_id    uuid not null references public.profiles (id) on delete cascade,
  to_id      uuid not null references public.profiles (id) on delete cascade,
  title      text not null check (char_length(title) between 1 and 80),
  cards      jsonb not null default '[]'::jsonb
    check (case when jsonb_typeof(cards) = 'array' then jsonb_array_length(cards) <= 200 and char_length(cards::text) <= 200000 else false end),
  status     text not null default 'offered' check (status in ('offered', 'added', 'declined')),
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  check (from_id <> to_id)
);
create index if not exists deck_offers_from_idx on public.deck_offers (from_id, created_at);
create index if not exists deck_offers_to_idx on public.deck_offers (to_id, created_at);
alter table public.deck_offers enable row level security;
revoke all on public.deck_offers from public, anon, authenticated;
alter table public.friend_events drop constraint if exists friend_events_kind_check;
alter table public.friend_events add constraint friend_events_kind_check check (kind in ('task', 'task_accepted', 'task_declined', 'task_done', 'challenge', 'deck'));

-- p_cards: [{ f, b, w: [wrong answers] }]; anything else in a card (how well you know it) is left out.
create or replace function public.deck_give(p_id uuid, p_to uuid, p_title text, p_cards jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); t text := left(btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g')), 80); c jsonb;
begin
  if me is null then raise exception 'not signed in'; end if;
  perform pg_advisory_xact_lock(hashtext('hustl-deck:' || me::text));
  if exists (select 1 from public.deck_offers where id = p_id) then
    if exists (select 1 from public.deck_offers where id = p_id and from_id = me) then return; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_to is null or p_to = me or not public.is_mutual(me, p_to) then raise exception 'not a friend' using errcode = '42501'; end if;
  if jsonb_typeof(p_cards) is distinct from 'array' or jsonb_array_length(p_cards) > 200 then raise exception 'invalid set' using errcode = '22023'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('f', left(btrim(e ->> 'f'), 300), 'b', left(btrim(e ->> 'b'), 300),
      'w', coalesce((select jsonb_agg(left(btrim(x), 150)) from (select x from jsonb_array_elements_text(case when jsonb_typeof(e -> 'w') = 'array' then e -> 'w' else '[]'::jsonb end) x where btrim(x) <> '' limit 3) w), '[]'::jsonb)) order by n), '[]'::jsonb)
    into c from jsonb_array_elements(p_cards) with ordinality as a (e, n)
    where jsonb_typeof(e) = 'object' and btrim(coalesce(e ->> 'f', '')) <> '' and btrim(coalesce(e ->> 'b', '')) <> '';
  if t = '' or jsonb_array_length(c) = 0 then raise exception 'invalid set' using errcode = '22023'; end if;
  if (select count(*) from public.deck_offers where from_id = me and created_at > now() - interval '1 day') >= 30
     or (select count(*) from public.deck_offers where from_id = me and to_id = p_to and status = 'offered') >= 10 then raise exception 'too many' using errcode = 'P0001'; end if;
  insert into public.deck_offers (id, from_id, to_id, title, cards) values (p_id, me, p_to, t, c);
  insert into public.friend_events (user_id, from_id, kind, text) values (p_to, me, 'deck', t);
end $$;
-- The friend: add it (its cards come back, to be added on the phone) or say no (the cards are thrown away).
create or replace function public.deck_answer(p_id uuid, p_add boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); o public.deck_offers; want text := case when p_add then 'added' else 'declined' end;
begin
  if me is null then raise exception 'not signed in'; end if;
  select * into o from public.deck_offers where id = p_id and to_id = me for update;
  if o.id is null or p_add is null or (o.status = 'offered' and public.is_blocked(me, o.from_id)) then raise exception 'not found' using errcode = 'P0002'; end if;
  if o.status = 'offered' then
    update public.deck_offers set status = want, changed_at = now(), cards = case when p_add then cards else '[]'::jsonb end where id = p_id;
  elsif o.status <> want then raise exception 'not allowed' using errcode = '42501';
  end if;
  return case when p_add then jsonb_build_object('title', o.title, 'cards', o.cards) end;
end $$;
-- The giver takes it back, or clears it from their list (a set that was added stays with the friend).
create or replace function public.deck_unsend(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.deck_offers where id = p_id and from_id = auth.uid();
end $$;
-- Sets I gave and sets given to me (the last 60 days); the cards only of the ones waiting for my answer.
create or replace function public.my_deck_offers()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'n', jsonb_array_length(o.cards), 'status', o.status, 'mine', o.from_id = auth.uid(), 'at', o.created_at,
      'cards', case when o.to_id = auth.uid() and o.status = 'offered' then o.cards end,
      'person', jsonb_build_object('id', p.id, 'name', p.display_name)) order by o.created_at desc), '[]'::jsonb)
  from (select * from public.deck_offers x where (x.from_id = auth.uid() or x.to_id = auth.uid()) and x.created_at > now() - interval '60 days' order by x.created_at desc limit 100) o
  join public.profiles p on p.id = case when o.from_id = auth.uid() then o.to_id else o.from_id end
  where not public.is_blocked(auth.uid(), p.id);
$$;
-- Blocking someone: sets between you that nobody has answered are gone.
create or replace function public.decks_after_block()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.deck_offers o set status = 'declined', cards = '[]'::jsonb, changed_at = now()
  where o.status = 'offered' and ((o.from_id = new.blocker_id and o.to_id = new.blocked_id) or (o.from_id = new.blocked_id and o.to_id = new.blocker_id));
  return new;
end $$;
revoke all on function public.decks_after_block() from public, anon, authenticated;
drop trigger if exists blocks_drop_decks on public.blocks;
create trigger blocks_drop_decks after insert on public.blocks for each row execute function public.decks_after_block();
revoke all on function public.deck_give(uuid, uuid, text, jsonb) from public, anon;
revoke all on function public.deck_answer(uuid, boolean) from public, anon;
revoke all on function public.deck_unsend(uuid) from public, anon;
revoke all on function public.my_deck_offers() from public, anon;
grant execute on function public.deck_give(uuid, uuid, text, jsonb) to authenticated;
grant execute on function public.deck_answer(uuid, boolean) to authenticated;
grant execute on function public.deck_unsend(uuid) to authenticated;
grant execute on function public.my_deck_offers() to authenticated;

-- ---------------------------------------------------------------------
-- UPI IDs (2.27) — yours, so friends who owe you on a split can pay you back from their UPI app. Nobody else sees it:
-- a friend gets it only while they owe you on an open split. Hustl never moves money; the UPI app does.
-- ---------------------------------------------------------------------
create table if not exists public.payment_ids (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  upi        text not null check (char_length(upi) <= 100 and upi ~ '^[a-z0-9][a-z0-9._-]{1,98}@[a-z][a-z0-9]{1,63}$'),
  updated_at timestamptz not null default now()
);
alter table public.payment_ids enable row level security;
revoke all on public.payment_ids from public, anon, authenticated;
-- p_upi: 'name@bank'; null or '' removes it.
create or replace function public.upi_set(p_upi text)
returns text language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); v text := lower(btrim(coalesce(p_upi, '')));
begin
  if me is null then raise exception 'not signed in'; end if;
  if v = '' then delete from public.payment_ids where user_id = me; return null; end if;
  if char_length(v) > 100 or v !~ '^[a-z0-9][a-z0-9._-]{1,98}@[a-z][a-z0-9]{1,63}$' then raise exception 'invalid upi id' using errcode = '22023'; end if;
  insert into public.payment_ids (user_id, upi) values (me, v) on conflict (user_id) do update set upi = excluded.upi, updated_at = now();
  return v;
end $$;
create or replace function public.upi_mine()
returns text language sql stable security definer set search_path = '' as $$
  select upi from public.payment_ids where user_id = auth.uid();
$$;
-- The UPI ID of someone I owe money to on an open split (nothing otherwise).
create or replace function public.upi_to_pay(p_person uuid)
returns text language sql stable security definer set search_path = '' as $$
  select i.upi from public.payment_ids i
  where i.user_id = p_person and p_person <> auth.uid() and not public.is_blocked(auth.uid(), p_person)
    and exists (select 1 from public.split_shares h join public.splits s on s.id = h.split_id where s.payer_id = p_person and h.person_id = auth.uid() and h.status = 'owed');
$$;
revoke all on function public.upi_set(text) from public, anon;
revoke all on function public.upi_mine() from public, anon;
revoke all on function public.upi_to_pay(uuid) from public, anon;
grant execute on function public.upi_set(text) to authenticated;
grant execute on function public.upi_mine() to authenticated;
grant execute on function public.upi_to_pay(uuid) to authenticated;

notify pgrst, 'reload schema';
