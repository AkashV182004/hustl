// Supabase Edge Function "ai": Hustl AI, answered by Google Gemini.
// Deploy:  npx supabase functions deploy ai --remote=<ref> --no-verify-jwt --use-api
// Secrets: GEMINI_API_KEY (required), GEMINI_MODELS (optional, comma-separated order; default in core.mjs), AI_DAILY_LIMIT (optional, default 1000),
//          LIVE_MODEL / LIVE_VOICE (optional, live voice; defaults in core.mjs), LIVE_OFF=1 (optional, turns live voice off), AI_HEDGE_MS (optional)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase; the keys stay on the server.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { handle } from './core.mjs';

const env = (k: string) => Deno.env.get(k) ?? '';
const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve(req => handle(req, {
  env: { GEMINI_API_KEY: env('GEMINI_API_KEY'), GEMINI_MODELS: env('GEMINI_MODELS'), DAILY_LIMIT: env('AI_DAILY_LIMIT'), LIVE_MODEL: env('LIVE_MODEL'), LIVE_VOICE: env('LIVE_VOICE'), LIVE_OFF: env('LIVE_OFF'), HEDGE_MS: env('AI_HEDGE_MS') },
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  async userFromToken(jwt: string) { const { data } = await sb.auth.getUser(jwt); return data?.user ?? null; },
  // has this person said they are 18 or over? null = couldn't check
  async isAdult(userId: string) {
    const { data, error } = await sb.from('ai_age').select('adult').eq('user_id', userId).maybeSingle();
    if (error) { console.error('ai_age', error.message); return null; }
    return data?.adult === true;
  },
  // counts one message; null when today's limit is already used up
  async takeMessage(userId: string, limit: number) {
    const { data, error } = await sb.rpc('ai_take_message', { p_user: userId, p_limit: limit });
    if (error) { console.error('ai_take_message', error.message); return 1; }   // counting failed: don't block the person
    return data ?? null;
  },
  // Connected apps (2.27): the person's apps with their access keys, read from Supabase Vault by a service-only function.
  // opts.all: switched-off apps too (Settings → Check). Keys stay here; they are only sent to that app's own address.
  async apps(userId: string, opts: { all?: boolean } = {}) {
    const { data, error } = await sb.rpc('mcp_servers_for', { p_user: userId, p_all: !!opts.all });
    if (error) { if (!/mcp_servers_for/.test(error.message)) console.error('mcp_servers_for', error.message); return []; }
    return (data ?? []).map((r: { id: string; name: string; url: string; key: string | null }) => ({ id: r.id, name: r.name, url: r.url, key: r.key || '' }));
  },
  // The addresses a name points to, to keep away from private networks (null if it can't be looked up here).
  async resolve(host: string) {
    try {
      const a = await Deno.resolveDns(host, 'A').catch(() => [] as string[]);
      const b = await Deno.resolveDns(host, 'AAAA').catch(() => [] as string[]);
      return [...a, ...b].length ? [...a, ...b] : null;
    } catch { return null; }
  },
}));
