// Supabase Edge Function "cal": a private calendar link (Settings → Phone calendar) for Google Calendar or the iPhone calendar.
// Deploy:  npx supabase functions deploy cal --project-ref <ref> --no-verify-jwt --use-api
// No secrets of its own. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase; the service key stays on the server.
// The link's secret (?t=) is hashed here and looked up with calendar_feed (supabase.sql), which only the service role may call.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { calendar, hashToken, tokenOk } from './core.mjs';

const env = (k: string) => Deno.env.get(k) ?? '';
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
const text = (body: string, status: number) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return text('Not allowed', 405);
  const t = new URL(req.url).searchParams.get('t') ?? '';
  if (!tokenOk(t)) return text('Not found', 404);
  const { data, error } = await sb.rpc('calendar_feed', { p_hash: await hashToken(t) });
  if (error) return text('Try again later', 503);
  if (!data) return text('Not found', 404);   // a stopped or replaced link
  return new Response(req.method === 'HEAD' ? null : calendar(data, new Date()), {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="hustl.ics"', 'Cache-Control': 'private, max-age=300' },
  });
});
