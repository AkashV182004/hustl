/* Settings → Connected apps (2.27): other apps with an MCP server that Hustl AI may use for you. Add one with its address
   and, if it has one, an access key. The key goes straight to Hustl's server, where it is kept encrypted (Supabase Vault,
   supabase.sql mcp_save) and only ever sent to that app; the phone can't read it back. Hustl AI can look things up in
   the app, and asks before it changes anything there (supabase/functions/ai/mcp.mjs; the confirm cards are in ai.js). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const els = { panel: $('#appsPanel'), list: $('#appsList'), add: $('#appsAdd'), form: $('#appsForm'), name: $('#appsName'), url: $('#appsUrl'), key: $('#appsKey'),
    keyNote: $('#appsKeyNote'), msg: $('#appsMsg'), cancel: $('#appsCancel'), save: $('#appsSave'), old: $('#appsOld') };
  const cfg = window.HUSTL_CONFIG || {};
  let H = null, session = null, apps = [], editing = null, missing = false, busy = false;
  const status = new Map();   // id → what Check found
  const say = s => (window.HustlLang && window.HustlLang.look(s)) || s;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const sb = () => window.HustlSync && window.HustlSync.client;
  const host = u => { try { return new URL(u).host; } catch { return u; } };
  // Same rules as the server (mcp.mjs checkUrl): https, a real name, the normal port.
  const goodUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && !x.username && !x.password && (!x.port || x.port === '443') && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(x.hostname) && !/^[\d.]+$/.test(x.hostname) && !/\s/.test(u) && u.length <= 300; } catch { return false; } };

  function reason(error) {
    const m = String(error && error.message || '');
    if (/at most 5/.test(m)) return 'You can connect up to 5 apps.';
    if (/key again/.test(m)) return 'The address changed: enter the access key again (or clear it if the app needs none).';
    if (/check|violates/.test(m)) return 'Check the name and the address (it must start with https://).';
    return navigator.onLine ? 'Couldn’t save. Please try again.' : 'You’re offline. Reconnect and try again.';
  }

  async function load() {
    if (!session || !sb()) return draw();
    const uid = session.user.id;
    const { data, error } = await sb().rpc('mcp_list');
    if (!session || session.user.id !== uid) return;
    missing = !!error && /mcp_list|function|schema/i.test(error.message || '');
    apps = error ? [] : data || [];
    draw();
  }

  function draw() {
    els.panel.hidden = !session;
    if (!session) return;
    els.old.hidden = !missing;
    els.add.hidden = missing || apps.length >= 5 || !els.form.hidden;
    els.list.replaceChildren(...apps.map(a => {
      const li = el('li', 'app-item');
      const top = el('div', 'app-top');
      const who = el('div', 'app-who');
      who.append(el('span', 'app-name', a.name), el('small', 'app-host', host(a.url) + (a.has_key ? ' · 🔑' : '')));
      const tog = el('label', 'toggle app-on');
      const box = el('input'); box.type = 'checkbox'; box.checked = !!a.enabled; box.setAttribute('aria-label', `${say('Use')} ${a.name}`);
      box.addEventListener('change', () => setOn(a, box.checked));
      const sw = el('span', 'toggle-switch'); sw.setAttribute('aria-hidden', 'true');
      tog.append(box, sw);
      top.append(who, tog);
      const st = status.get(a.id);
      const line = el('p', 'app-status' + (st && !st.ok ? ' bad' : ''), st ? st.text : a.enabled ? '' : say('Switched off: Hustl AI won’t use it.'));
      const row = el('div', 'row app-btns');
      const check = el('button', 'btn ghost small', say('Check')); check.type = 'button';
      check.addEventListener('click', () => test(a, check));
      const edit = el('button', 'btn ghost small', say('Edit')); edit.type = 'button';
      edit.addEventListener('click', () => open(a));
      const del = el('button', 'btn ghost small', say('Remove')); del.type = 'button';
      del.addEventListener('click', () => remove(a));
      row.append(check, edit, del);
      li.append(top, line, row);
      return li;
    }));
  }

  function open(a = null) {
    editing = a;
    els.form.hidden = false; els.add.hidden = true;
    els.name.value = a ? a.name : ''; els.url.value = a ? a.url : ''; els.key.value = '';
    els.key.placeholder = a && a.has_key ? say('Leave empty to keep the saved key') : '';
    els.msg.textContent = '';
    els.name.focus();
  }
  function closeForm() { editing = null; els.form.hidden = true; els.form.reset(); draw(); }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const name = els.name.value.trim().replace(/\s+/g, ' '), url = els.url.value.trim(), key = els.key.value.trim();
    if (!name) { els.msg.textContent = say('Give it a name.'); return els.name.focus(); }
    if (!goodUrl(url)) { els.msg.textContent = say('Enter the app’s MCP server address. It starts with https://'); return els.url.focus(); }
    if (!navigator.onLine) { els.msg.textContent = say('You’re offline. Reconnect and try again.'); return; }
    const a = editing;
    const pKey = key ? key : a ? (a.url !== url && a.has_key ? '' : null) : null;   // a new address without a new key: the old key is dropped
    if (a && a.url !== url && a.has_key && !key && !(await window.HustlChat.confirm(say('The address changed, so the saved key will be removed. Save without a key?'), say('Save')))) return;
    busy = true; els.save.disabled = true;
    try {
      const { data, error } = await sb().rpc('mcp_save', { p_id: a ? a.id : null, p_name: name, p_url: url, p_key: pKey, p_enabled: a ? a.enabled : true });
      if (error) { els.msg.textContent = say(reason(error)); return; }
      els.key.value = '';
      status.delete(data);
      closeForm();
      await load();
      H.toast(a ? say('Saved ✓') : `${say('Connected')} ${name} ✓`);
      const fresh = apps.find(x => x.id === data);
      if (fresh) test(fresh);
    } finally { busy = false; els.save.disabled = false; }
  }

  async function setOn(a, on) {
    const { error } = await sb().rpc('mcp_save', { p_id: a.id, p_name: a.name, p_url: a.url, p_key: null, p_enabled: on });
    if (error) H.toast(say(reason(error)));
    await load();
  }

  async function remove(a) {
    if (!(await window.HustlChat.confirm(`${say('Remove this app?')} “${a.name}” — ${say('Hustl AI stops using it, and its saved key is deleted.')}`, say('Remove')))) return;
    const { error } = await sb().rpc('mcp_delete', { p_id: a.id });
    if (error) return H.toast(say(reason(error)));
    status.delete(a.id);
    await load();
    H.toast(say('Removed'));
  }

  // Can Hustl reach it, and what can it do there? (No Hustl AI message is used.)
  async function test(a, btn) {
    if (!navigator.onLine) return H.toast(say('You’re offline. Reconnect and try again.'));
    status.set(a.id, { ok: true, text: say('Checking…') }); draw();
    if (btn) btn.disabled = true;
    let st;
    try {
      const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/ai', { method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ op: 'apps_check', app: a.id }) });
      const d = await res.json().catch(() => ({}));
      if (d.ok) {
        const tools = Array.isArray(d.tools) ? d.tools : [], reads = tools.filter(t => t.reads).length;
        st = { ok: true, text: `✓ ${say('Works')} · ${tools.length} ${say(tools.length === 1 ? 'tool' : 'tools')}${tools.length ? ` (${reads} ${say('only read')}, ${tools.length - reads} ${say('ask you first')})` : ''}`
          + (tools.length ? `: ${tools.slice(0, 6).map(t => t.title || t.name).join(', ')}${tools.length > 6 ? '…' : ''}` : '') };
      } else st = { ok: false, text: `⚠ ${say('Couldn’t connect')}: ${d.reason || d.message || res.status}` };
    } catch { st = { ok: false, text: `⚠ ${say('Couldn’t reach Hustl’s server.')}` }; }
    status.set(a.id, st);
    draw();
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    if (!els.panel) return;
    els.add.addEventListener('click', () => open());
    els.cancel.addEventListener('click', closeForm);
    els.form.addEventListener('submit', submit);
    addEventListener('hustl:auth', e => { const s = e.detail.session || null, was = session && session.user.id; session = s; if (!s || s.user.id !== was) { apps = []; status.clear(); missing = false; closeForm(); } load(); });
    session = window.HustlSync && window.HustlSync.session || null;
    load();
  }
  window.HustlApps = { load, get apps() { return apps.slice(); } };
  init();
})();
