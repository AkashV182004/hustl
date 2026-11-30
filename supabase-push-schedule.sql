-- Hustl: check for due reminders every 30 seconds and push them (Edge Function "push").
-- Needs the "push" function deployed with the same CRON_SECRET. Replace the two placeholders, then run it once
-- in Supabase → SQL Editor. Safe to run again (it replaces the old schedule).
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

select cron.schedule(
  'hustl-push-alarms',
  '30 seconds',
  $$ select net.http_post(
       url := 'https://__PROJECT_REF__.supabase.co/functions/v1/push',
       headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '__CRON_SECRET__'),
       body := '{"type":"due"}'::jsonb,
       timeout_milliseconds := 20000) $$
);

-- The scheduler writes a log line for every run and never deletes them (about 1.4 MB a day at this pace),
-- so once a day drop the lines older than 2 days.
select cron.schedule('hustl-clean-timer-log', '23 3 * * *',
  $$ delete from cron.job_run_details where start_time < now() - interval '2 days' $$);
