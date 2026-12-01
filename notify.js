/* Chat notifications (on or off, and whether they show the text), and, for the person who runs Hustl, the reports.
   The choices live on the server (notify_prefs), which is where notifications are sent from. Reports come from
   admin_reports(), which answers only to admins (see supabase.sql). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, uid = null, prefs = null, saving = false, admin = false, opening = false;
  const els = { panel: $('#notifyPanel'), chat: $('#notifyChat'), preview: $('#notifyPreview'), row: $('#notifyPreviewRow'), note: $('#notifyNote'), allow: $('#notifyAllow'),
    reports: $('#reportsPanel'), list: $('#reportsList'), none: $('#reportsNone'), count: $('#reportsCount') };
  const REASONS = { spam: 'Spam or scam', harassment: 'Bullying or harassment', inappropriate: 'Inappropriate messages or photos', impersonation: 'Pretending to be someone else', other: 'Something else' };

  /* ---------------- Chat notifications ---------------- */
  function render() {
    els.panel.hidden = !prefs;
    if (!prefs) return;
    els.chat.checked = prefs.chat; els.preview.checked = prefs.preview;
    els.row.hidden = !prefs.chat;
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    els.allow.hidden = !(prefs.chat && perm === 'default');
    els.note.textContent = !prefs.chat || perm === 'granted' ? '' : perm === 'denied' ? 'Notifications are blocked for Hustl on this device. Allow them in your phone’s settings to get them here.'
      : perm === 'default' ? 'Notifications aren’t on for this device yet.' : 'This browser can’t show notifications. On iPhone, add Hustl to your Home Screen first.';
  }
  async function load() {
    prefs = null; admin = false; render(); els.reports.hidden = true;
    if (!S.session || !navigator.onLine) return;
    const who = S.session.user.id;
    try {
      const { data, error } = await S.client.from('notify_prefs').select('chat,preview');
      if (!S.session || S.session.user.id !== who) return;
      if (!error) { const r = (data || [])[0]; prefs = r ? { chat: !!r.chat, preview: !!r.preview } : { chat: true, preview: true }; render(); }   // an error: a database without this yet
      const a = await S.client.rpc('am_i_admin');
      if (!S.session || S.session.user.id !== who) return;
      admin = !a.error && a.data === true;
      if (admin) await loadReports();
    } catch {}
  }
  async function save(changes) {
    if (saving || !prefs) return;
    if (!navigator.onLine) { H.toast('You’re offline. Reconnect and try again.'); return render(); }
    saving = true;
    const next = { ...prefs, ...changes };
    try {
      const { error } = await S.client.rpc('notify_save', { p_chat: next.chat, p_preview: next.preview });
      if (error) H.toast('Couldn’t save that. Please try again.');
      else { prefs = next; H.toast('Saved ✓'); }
    } catch { H.toast('Couldn’t reach the server. Please try again.'); }
    finally { saving = false; render(); }
  }

  /* ---------------- Reports (admins only) ---------------- */
  const when = iso => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  async function loadReports() {
    const { data, error } = await S.client.rpc('admin_reports');
    if (error) return;
    const list = Array.isArray(data) ? data : [];
    els.reports.hidden = false;
    els.none.hidden = list.length > 0;
    els.count.textContent = list.length ? `(${list.length})` : '';
    let ai = [];
    try { const r = await S.client.rpc('admin_ai_reports'); if (!r.error && Array.isArray(r.data)) ai = r.data; } catch {}
    els.none.hidden = list.length + ai.length > 0;
    els.count.textContent = list.length + ai.length ? `(${list.length + ai.length})` : '';
    els.list.replaceChildren(...list.map(r => {
      const li = el('li', 'report-item');
      li.append(el('b', '', REASONS[r.reason] || r.reason),
        el('p', '', `${r.reported_name} (${r.reported})${r.total > 1 ? `, reported ${r.total} times` : ''}`),
        el('p', 'note', `By ${r.reporter_name} (${r.reporter}) · ${when(r.at)}`));
      if (r.details) li.append(el('p', 'report-details', r.details));
      if (Array.isArray(r.messages) && r.messages.length) {
        const d = el('details'); d.append(el('summary', '', `Messages (${r.messages.length})`));
        for (const m of r.messages) {
          const p = el('p', 'report-msg' + (m.from === 'reported' ? ' them' : ''));
          p.append(el('b', '', (m.from === 'reported' ? r.reported_name : r.reporter_name) + ': '), document.createTextNode(m.text || (m.photo ? '📷 Photo' : '')), el('small', '', ' ' + when(m.at)));
          d.append(p);
        }
        li.append(d);
      }
      const b = el('button', 'btn ghost small', 'Dealt with'); b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        const { error: e2 } = await S.client.rpc('admin_report_done', { p_id: r.id });
        if (e2) { b.disabled = false; return H.toast('That didn’t work. Please try again.'); }
        await loadReports();
      });
      li.append(b);
      return li;
    }), ...ai.map(r => {
      const li = el('li', 'report-item'), d = el('details'), b = el('button', 'btn ghost small', 'Dealt with');
      li.append(el('b', '', `Hustl AI answer: ${r.reason}`), el('p', 'note', when(r.at)));
      d.append(el('summary', '', 'Read it'), el('p', 'report-msg', r.question || '(no words)'), el('p', 'report-msg them', r.answer));
      b.type = 'button';
      b.addEventListener('click', async () => { b.disabled = true; const { error: e3 } = await S.client.rpc('admin_ai_report_done', { p_id: r.id }); if (e3) { b.disabled = false; return H.toast('That didn’t work. Please try again.'); } await loadReports(); });
      li.append(d, b);
      return li;
    }));
  }
  async function showReports() {
    if (!admin) { opening = true; return; }
    opening = false;
    await H.openScreen('settings');
    await loadReports();
    H.flash(els.reports);
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.chat.addEventListener('change', async () => { const on = els.chat.checked; if (on) await H.askNotifications(); save({ chat: on }); });
    els.preview.addEventListener('change', () => save({ preview: els.preview.checked }));
    els.allow.addEventListener('click', async () => { await H.askNotifications(); render(); });
    H.on((type, d) => {
      if (type === 'push' && d.kind === 'report' && admin) loadReports();
      else if (type === 'open' && d.type === 'reports') showReports();
      else if (type === 'screen' && d === 'settings') { render(); if (admin && navigator.onLine) loadReports(); }
    });
    if (H.takeOpen('reports')) opening = true;
    const onAuth = async s => { const now = s ? s.user.id : null; if (now === uid) return; uid = now; await load(); if (opening && admin) showReports(); };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    addEventListener('hustl:notify-allowed', render);
    addEventListener('online', () => { if (!prefs) load(); });
    onAuth(S.session);
  }
  window.HustlNotify = { load };
  init();
})();
