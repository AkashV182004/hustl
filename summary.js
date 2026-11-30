/* Morning summary: one notification a day with what's on ("5 tasks today, 2 top priorities"), at a time you choose,
   even when Hustl is closed. The choice is kept on the server (summary_prefs in supabase.sql) and the "push" function
   sends it. Needs a signed-in account and notifications allowed on this device. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, uid = null, prefs = null, saving = false;
  const els = { panel: $('#summaryPanel'), toggle: $('#summaryToggle'), time: $('#summaryTime'), row: $('#summaryRow'), note: $('#summaryNote') };
  const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const fmt = t => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(2026, 0, 1, +t.slice(0, 2), +t.slice(3, 5)));

  function render() {
    els.panel.hidden = !prefs;
    if (!prefs) return;
    els.toggle.checked = prefs.enabled;
    els.row.hidden = !prefs.enabled;
    if (document.activeElement !== els.time) els.time.value = prefs.at;
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    els.note.textContent = !prefs.enabled ? ''
      : perm === 'granted' ? `Every day at ${fmt(prefs.at)}, on each device where notifications are on. Days with nothing planned are skipped.`
      : perm === 'denied' ? 'Notifications are blocked for Hustl on this device. Allow them in your phone’s settings to get it here.'
      : 'Notifications aren’t on for this device yet, so it won’t arrive here.';
  }

  async function load() {
    prefs = null; render();
    if (!S.session || !navigator.onLine) return;
    const who = S.session.user.id;
    let data, error;
    try { ({ data, error } = await S.client.from('summary_prefs').select('enabled,send_at,tz')); } catch { return; }
    if (error || !S.session || S.session.user.id !== who) return;   // database not updated yet: leave it out
    const r = (data || [])[0];
    prefs = { enabled: !!(r && r.enabled), at: r ? String(r.send_at).slice(0, 5) : '08:00', tz: r ? r.tz : tz() };
    render();
    if (prefs.enabled && prefs.tz !== tz()) save({});   // travelled: keep it at the local time
  }

  async function save(changes) {
    if (saving || !prefs) return false;
    if (!navigator.onLine) { H.toast('You’re offline. Reconnect and try again.'); render(); return false; }
    saving = true;
    const next = { ...prefs, ...changes, tz: tz() };
    try {
      const { error } = await S.client.rpc('summary_save', { p_enabled: next.enabled, p_at: next.at, p_tz: next.tz });
      if (error) { console.warn('[hustl] summary:', error.message); H.toast('Couldn’t save that. Please try again.'); return false; }
      prefs = next;
      return true;
    } catch { H.toast('Couldn’t reach the server. Please try again.'); return false; }
    finally { saving = false; render(); }
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.toggle.addEventListener('change', async () => {
      const on = els.toggle.checked;
      if (on) await H.askNotifications();   // asked here because it needs a tap
      if (await save({ enabled: on })) H.toast(on ? `☀️ Morning summary on, every day at ${fmt(prefs.at)}` : 'Morning summary off');
    });
    els.time.addEventListener('change', async () => {
      if (!/^\d\d:\d\d$/.test(els.time.value)) { els.time.value = prefs.at; return; }
      if (els.time.value !== prefs.at && await save({ at: els.time.value })) H.toast(`☀️ Every day at ${fmt(prefs.at)}`);
    });
    const onAuth = s => { const now = s ? s.user.id : null; if (now === uid) return; uid = now; load(); };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    addEventListener('hustl:notify-allowed', render);
    addEventListener('online', () => { if (!prefs) load(); });
    onAuth(S.session);
  }
  window.HustlSummary = { load };
  init();
})();
