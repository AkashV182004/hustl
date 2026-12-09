/* Phone calendar: a private link that Google Calendar or the iPhone calendar subscribes to. The link holds a random secret
   made on this phone; the server keeps only its SHA-256 (calendar_link_make), and the "cal" server function turns your
   tasks, reminders and group events into a calendar for whoever has the link. "Make a new link" turns the old one off. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const cfg = window.HUSTL_CONFIG || {};
  const els = { need: $('#calNeed'), make: $('#calMake'), on: $('#calOn'), link: $('#calLink'), copy: $('#calCopy'), apple: $('#calApple'), other: $('#calOther'),
    more: $('#calMore'), again: $('#calNew'), stop: $('#calStop'), msg: $('#calMsg') };
  let H = null, state = null, busy = false;
  const S = () => window.HustlSync;
  const uid = () => S() && S().session && S().session.user.id;
  const keyOf = () => 'calToken:' + uid();
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hash = async token => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  const linkFor = token => `${cfg.SUPABASE_URL}/functions/v1/cal?t=${encodeURIComponent(token)}`;

  function show() {
    const signed = !!uid(), on = !!(state && state.on), mine = state && state.mine;
    els.need.hidden = signed;
    els.make.hidden = !signed || !state || on || state.missing;
    els.on.hidden = !mine;
    els.other.hidden = !(on && !mine);
    els.more.hidden = !on;
    if (state && state.missing) els.msg.textContent = 'This needs the 2.25 database update first (supabase-update.sql).';
    if (mine) { const l = linkFor(mine); els.link.value = l; els.apple.href = l.replace(/^https:/, 'webcal:'); }
  }
  async function load() {
    els.msg.textContent = '';
    if (!uid()) { state = null; show(); return; }
    const { data, error } = await S().client.rpc('calendar_link_state');
    if (error) { state = { on: false, missing: /calendar_link_state|schema cache|does not exist/i.test(error.message || '') }; if (!state.missing) els.msg.textContent = 'Couldn’t check your calendar link. Try again later.'; show(); return; }
    const kept = await H.store.get(keyOf(), null);
    const mine = data && data.on && kept && kept.made && Date.parse(kept.made) === Date.parse(data.made) ? kept.token : null;
    state = { on: !!(data && data.on), mine };
    show();
  }
  async function make() {
    if (busy || !uid()) return;
    if (state && state.on && !(await window.HustlChat.confirm('Make a new link? The old one stops working, so a calendar that uses it needs the new one.', 'Make a new link'))) return;
    busy = true; els.msg.textContent = '';
    try {
      const token = b64url(crypto.getRandomValues(new Uint8Array(24)));
      const { data, error } = await S().client.rpc('calendar_link_make', { p_hash: await hash(token) });
      if (error) { els.msg.textContent = navigator.onLine ? 'Couldn’t make the link. Try again later.' : 'You’re offline.'; return; }
      await H.store.set(keyOf(), { token, made: new Date(data).toISOString() });
      state = { on: true, mine: token };
      show();
      H.toast('📅 Calendar link ready');
    } finally { busy = false; }
  }
  async function stop() {
    if (busy || !(await window.HustlChat.confirm('Stop the calendar link? Calendars that use it won’t show your tasks any more.', 'Stop'))) return;
    busy = true;
    try {
      const { error } = await S().client.rpc('calendar_link_drop');
      if (error) { els.msg.textContent = 'Couldn’t stop it. Try again later.'; return; }
      await H.store.set(keyOf(), null);
      state = { on: false, mine: null };
      show();
      H.toast('Calendar link stopped');
    } finally { busy = false; }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(els.link.value); H.toast('Link copied 📋'); }
    catch { els.link.select(); H.toast('Copy the selected link.'); }
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.make.addEventListener('click', make);
    els.again.addEventListener('click', make);
    els.stop.addEventListener('click', stop);
    els.copy.addEventListener('click', copy);
    els.link.addEventListener('focus', () => els.link.select());
    window.addEventListener('hustl:auth', () => load().catch(() => {}));
    show();
    if (uid()) load().catch(() => {});
  }

  window.HustlCal = { hash, linkFor };
  init();
})();
