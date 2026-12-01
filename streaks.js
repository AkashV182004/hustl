/* Streak board (Chats → Streaks): friends who share their streak see each other's. Off until switched on.
   The numbers are worked out on the server from ticked days (streak_board in supabase.sql); never the tasks themselves. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, uid = null, board = null, state = 'none', busy = false;
  const els = { panel: $('#friendsStreaks'), toggle: $('#streakShare'), list: $('#streakBoard'), note: $('#streakNote'), intro: $('#streakIntro') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const int = v => Math.max(0, Math.round(Number(v)) || 0);
  const clean = d => (d && typeof d === 'object' ? { share: d.share === true, friends: int(d.friends), people: (Array.isArray(d.people) ? d.people : []).filter(p => p && p.id).map(p => ({ id: p.id, name: String(p.name || 'Someone').slice(0, 40), mine: !!p.mine, streak: int(p.streak), best: int(p.best), today: !!p.today, week: Math.min(7, int(p.week)) })) } : null);

  async function load() {
    if (!uid || !navigator.onLine) return render();
    const who = uid;
    try {
      const { data, error } = await S.client.rpc('streak_board');
      if (who !== uid) return;
      if (error) state = error.code === 'PGRST202' || /could not find|unknown function/i.test(error.message || '') ? 'missing' : 'failed';
      else { board = clean(data); state = 'ok'; await H.store.set('streaks:' + who, board); if (board.share) keepZone(who); }
    } catch { state = 'failed'; }
    render();
  }
  // "Today" follows this phone's time zone: tell the server when it changes.
  async function keepZone(who) {
    const tz = H.myTz();
    if ((await H.store.get('streakTz:' + who, null)) === tz || uid !== who) return;
    const { error } = await S.client.rpc('streak_save', { p_on: true, p_tz: tz });
    if (!error) await H.store.set('streakTz:' + who, tz);
  }
  async function share(on) {
    if (busy || !uid) return;
    if (!navigator.onLine) { H.toast('You’re offline. Reconnect and try again.'); return render(); }
    busy = true; render();
    const who = uid, tz = H.myTz();
    let ok = false;
    try {
      if (on && window.HustlSync.syncNow) await window.HustlSync.syncNow();   // today's ticks first
      const { error } = await S.client.rpc('streak_save', { p_on: on, p_tz: tz });
      ok = !error;
    } catch {}
    busy = false;
    if (who !== uid) return;
    if (ok) { await H.store.set('streakTz:' + who, on ? tz : null); await load(); H.toast(on ? 'Friends who share theirs can now see your streak' : 'Your streak is private again'); }
    else { H.toast('Couldn’t save that. Please try again.'); render(); }
  }

  function rows() {
    const me = H.streakInfo(), today = H.dayKey();
    return board.people.map(p => {
      if (!p.mine) return p;
      let week = 0;   // this phone knows its own days best (even before they are synced)
      for (let i = 0; i < 7; i++) { const d = new Date(); d.setDate(d.getDate() - i); if (H.state.log[H.dayKey(d)] > 0) week++; }
      return { ...p, name: 'You', streak: me.streak, best: Math.max(p.best, me.best), today: (H.state.log[today] || 0) > 0, week };
    }).sort((a, b) => b.streak - a.streak || b.week - a.week || b.best - a.best || (b.mine ? 1 : 0) - (a.mine ? 1 : 0) || a.name.localeCompare(b.name));
  }
  function render() {
    if (!H) return;
    const on = !!(board && board.share);
    els.toggle.checked = on; els.toggle.disabled = busy || state === 'missing' || !navigator.onLine;
    els.intro.hidden = on;
    els.intro.textContent = board && !on && board.friends ? `${board.friends} of your friends ${board.friends === 1 ? 'shares a streak' : 'share their streaks'}. Share yours to see ${board.friends === 1 ? 'it' : 'them'}.` : 'See who keeps the longest streak. You see friends who share theirs, and they see yours.';
    els.note.textContent = state === 'missing' ? 'The streak board isn’t set up on the server yet.' : !navigator.onLine ? 'You’re offline: this is the last board seen.' : state === 'failed' ? 'Couldn’t reach the server. Please try again later.'
      : on && board.people.length < 2 ? 'Only you so far. When a friend who follows you back shares their streak too, they show up here.' : '';
    els.list.hidden = !on;
    if (!on) { els.list.replaceChildren(); return; }
    let rank = 0, prev = null;
    els.list.replaceChildren(...rows().map((p, i) => {
      if (prev === null || p.streak !== prev) { rank = i + 1; prev = p.streak; }
      const li = el('li', 'streak-row' + (p.mine ? ' mine' : '')), b = el(p.mine ? 'div' : 'button', 'streak-line'), tx = el('span', 'list-tx');
      const medal = p.streak > 0 ? ['🥇', '🥈', '🥉'][rank - 1] : null, r = el('span', 'streak-rank', medal || String(rank));
      r.setAttribute('aria-label', `Place ${rank}`);
      tx.append(el('b', '', p.name), el('small', 'muted', [`best ${p.best}`, `${p.week} of the last 7 days`, p.streak === 0 ? '' : p.today ? 'done today ✓' : 'not yet today'].filter(Boolean).join(' · ')));
      const av = window.HustlChat.tools.avatarEl({ id: p.id, display_name: p.mine ? (window.HustlChat.me || {}).display_name || 'You' : p.name }); av.classList.add('small');
      b.append(r, av, tx, el('span', 'streak-n', `${p.streak > 0 ? '🔥 ' : ''}${p.streak} ${p.streak === 1 ? 'day' : 'days'}`));
      if (!p.mine) { b.type = 'button'; b.setAttribute('aria-label', `${p.name}: ${p.streak} days. Open chat`); b.addEventListener('click', () => { window.HustlLists.setTab('chats'); window.HustlChat.open(p.id); }); }
      li.append(b);
      return li;
    }));
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.toggle.addEventListener('change', () => share(els.toggle.checked));
    const shown = () => !$('#screen-chats').hidden && !els.panel.hidden;
    addEventListener('hustl:friend-tab', e => { if (e.detail === 'streaks') load(); });
    H.on((type, d) => { if (type === 'screen' && d === 'chats' && !els.panel.hidden) load(); else if (type === 'log') render(); });
    addEventListener('online', () => { if (shown()) load(); else render(); }); addEventListener('offline', render);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && shown()) load(); });
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      uid = now; board = null; state = 'none'; busy = false;
      if (now) { const c = await H.store.get('streaks:' + now, null); if (uid !== now) return; board = clean(c); }
      render();
      if (now && shown()) load();
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    render();
    onAuth(S.session);
  }
  window.HustlStreaks = { load, get board() { return board; } };
  init();
})();
