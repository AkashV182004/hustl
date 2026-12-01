/* Give a task to a friend: from a task's edit pop-up, or a new one. They get a card on Tasks and add it or say no; the giver sees
   what became of it (Chats → Lists). The rules are on the server (task_* and my_offers in supabase.sql); needs a connection. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  let H = null, S = null, uid = null, offers = [], state = 'none', loading = null, rerun = false, busy = false, sendId = null, to = null, fromTask = null;
  const els = { card: $('#giveCard'), cardTitle: $('#giveCardTitle'), cardList: $('#giveCardList'), sec: $('#givenSec'), list: $('#givenList'), none: $('#givenNone'), add: $('#givenNew'), count: $('#listsCount'),
    dlg: $('#giveDlg'), form: $('#giveForm'), text: $('#giveText'), day: $('#giveDay'), friends: $('#giveFriends'), noFriends: $('#giveNoFriends'), msg: $('#giveMsg'), send: $('#giveSend'), cancel: $('#giveCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const clean = v => (Array.isArray(v) ? v : []).filter(o => o && typeof o.id === 'string' && o.text && /^\d{4}-\d{2}-\d{2}$/.test(o.day)).map(o => ({ id: o.id, text: String(o.text).slice(0, 200), day: o.day, mine: !!o.mine, status: ['offered', 'accepted', 'declined', 'done'].includes(o.status) ? o.status : 'offered',
    person: { id: String((o.person && o.person.id) || ''), name: String((o.person && o.person.name) || 'Someone').slice(0, 40) } }));
  const missing = e => e.code === 'PGRST202' || /could not find|unknown function/i.test(e.message || '');

  function refresh() {
    if (!S || !S.session || !uid) return Promise.resolve();
    if (!navigator.onLine) { render(); return Promise.resolve(); }
    if (loading) { rerun = true; return loading; }
    return (loading = (async () => {
      do {
        rerun = false;
        const who = uid;
        try {
          const { data, error } = await S.client.rpc('my_offers');
          if (who !== uid) continue;
          if (error) state = missing(error) ? 'missing' : 'failed';
          else { offers = clean(data); state = 'ok'; await H.store.set('offers:' + who, offers); await report(); }
        } catch { state = 'failed'; }
      } while (rerun && uid);
    })().finally(() => { loading = null; render(); }));
  }
  // Tell the giver what happened to tasks I accepted: ticked, or unticked again.
  async function report() {
    for (const o of offers.filter(x => !x.mine && (x.status === 'accepted' || x.status === 'done'))) {
      const t = H.state.tasks.find(x => x.id === o.id && !x.deleted);
      if (!t) continue;
      const want = t.done_at ? 'done' : 'accepted';
      if (want === o.status) continue;
      const { error } = await S.client.rpc('task_answer', { p_id: o.id, p_status: want });
      if (!error) o.status = want;
    }
  }
  async function call(fn, args) {
    if (!navigator.onLine) return 'You’re offline. Reconnect and try again.';
    try {
      const { error } = await S.client.rpc(fn, args);
      if (!error) return true;
      const m = error.message || '';
      console.warn('[hustl] give:', m);
      return /not a friend/.test(m) ? 'You can only give tasks to friends who follow you back.' : /too many/.test(m) ? 'That’s a lot of tasks. Wait until they’ve answered some, or try tomorrow.' : 'That didn’t work. Please try again.';
    } catch { return 'Couldn’t reach the server. Please try again.'; }
  }
  async function answer(o, yes) {
    if (busy) return;
    busy = true; render();
    const r = await call('task_answer', { p_id: o.id, p_status: yes ? 'accepted' : 'declined' });
    if (r === true && yes) { await H.addTask(o.text, { day: o.day, id: o.id }); H.render(); }
    busy = false;
    await refresh();
    H.toast(r !== true ? r : yes ? `Added: ${o.text}` : `${o.person.name} will see you can’t`);
  }
  async function unsend(o) {
    if (busy) return;
    busy = true; render();
    const r = await call('task_unsend', { p_id: o.id });
    busy = false;
    await refresh();
    if (r !== true) H.toast(r);
  }

  function render() {
    if (!H) return;
    const on = !!uid && state !== 'missing', asked = on ? offers.filter(o => !o.mine && o.status === 'offered') : [];
    els.card.hidden = !asked.length;
    els.cardTitle.textContent = asked.length === 1 ? `${asked[0].person.name} gave you a task` : `${asked.length} tasks from friends`;
    els.cardList.replaceChildren(...asked.map(o => {
      const li = el('li', 'give-row'), row = el('div', 'row'), yes = el('button', 'btn small', 'Add it'), no = el('button', 'btn ghost small', 'No thanks');
      li.append(el('span', 'give-text', o.text), el('small', '', `${o.person.name} · ${H.dayText(o.day < H.dayKey() ? H.dayKey() : o.day)}`));
      for (const [b, v] of [[yes, true], [no, false]]) { b.type = 'button'; b.disabled = busy || !navigator.onLine; b.setAttribute('aria-label', `${b.textContent}: ${o.text}`); b.addEventListener('click', () => answer(o, v)); row.append(b); }
      li.append(row);
      return li;
    }));
    els.sec.hidden = !on;
    const mine = offers.filter(o => o.mine);
    els.none.hidden = mine.length > 0;
    els.list.replaceChildren(...mine.map(o => {
      const li = el('li', 'panel given'), tx = el('span', 'list-tx'), says = { offered: 'waiting for an answer', accepted: 'added it', declined: 'said no', done: 'done ✓' }[o.status];
      tx.append(el('b', '', o.text), el('small', 'muted', `${o.person.name} · ${says} · ${H.dayText(o.day)}`));
      li.append(tx);
      if (o.status !== 'accepted') { const b = el('button', 'btn ghost small', o.status === 'offered' ? 'Take back' : 'Clear'); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.setAttribute('aria-label', `${b.textContent}: ${o.text}`); b.addEventListener('click', () => unsend(o)); li.append(b); }
      return li;
    }));
    dispatchEvent(new Event('hustl:offers'));
  }

  /* ---------------- Giving ---------------- */
  function open(t = null) {
    if (!uid) return H.toast('Sign in to give a task to a friend.', { actionLabel: 'Sign in', action: () => H.openScreen('settings') });
    if (state === 'missing') return H.toast('Giving tasks isn’t set up on the server yet.');
    sendId = H.uuid(); to = null; fromTask = t ? t.id : null;
    els.msg.textContent = '';
    els.text.value = t ? t.text.slice(0, 200) : '';
    els.day.min = H.dayKey(); els.day.value = t && !t.daily && t.day > H.dayKey() ? t.day : H.dayKey();
    drawFriends();
    els.dlg.showModal();
    if (!t) els.text.focus();
  }
  function drawFriends() {
    const f = ((window.HustlChat && window.HustlChat.people) || []).filter(p => p.iFollow && p.followsMe);
    els.noFriends.hidden = f.length > 0;
    els.friends.replaceChildren(...f.map(p => { const b = el('button', 'chip money-cat', p.display_name); b.type = 'button'; b.setAttribute('aria-pressed', String(to === p.id)); b.addEventListener('click', () => { to = p.id; drawFriends(); }); return b; }));
  }
  async function send() {
    const text = els.text.value.trim().replace(/\s+/g, ' ').slice(0, 200), day = H.cleanDay(els.day.value);
    if (!text) { els.msg.textContent = 'What should they do?'; els.text.focus(); return; }
    if (!day || day < H.dayKey()) { els.msg.textContent = 'Pick today or a later date.'; return; }
    if (!to) { els.msg.textContent = 'Choose a friend.'; return; }
    if (busy) return;
    busy = true; els.send.disabled = true; els.msg.textContent = '';
    const r = await call('task_give', { p_id: sendId, p_to: to, p_text: text, p_day: day });
    busy = false; els.send.disabled = false;
    if (r !== true) { els.msg.textContent = r; return; }
    const name = (window.HustlChat.people.find(p => p.id === to) || {}).display_name || 'your friend', gone = fromTask;
    els.dlg.close();
    await refresh();
    H.toast(`Given to ${name}`, gone ? { duration: 7000, actionLabel: 'Remove from my list', action: async () => { await H.deleteTask(gone); H.render(); } } : {});
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.add.addEventListener('click', () => open());
    els.form.addEventListener('submit', e => { e.preventDefault(); send(); });
    els.cancel.addEventListener('click', () => els.dlg.close());
    let soon = null;
    H.on((type, d) => {
      if (type === 'push' && d.kind === 'friend') refresh();
      else if (type === 'open' && d.type === 'given') { H.openScreen('tasks').then(() => { refresh(); if (window.HustlLists && !offers.some(o => !o.mine && o.status === 'offered')) { H.openScreen('chats').then(() => window.HustlLists.setTab('lists')); } }); }
      else if (type === 'tasks' && Array.isArray(d) && d.some(t => offers.some(o => !o.mine && o.id === t.id))) { clearTimeout(soon); soon = setTimeout(refresh, 800); }
      else if (type === 'screen' && (d === 'tasks' || d === 'chats')) refresh();
    });
    addEventListener('hustl:friend-tab', e => { if (e.detail === 'lists') refresh(); });
    addEventListener('online', refresh); addEventListener('offline', render);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    const wanted = H.takeOpen('given');
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      uid = now; offers = []; state = 'none';
      if (els.dlg.open) els.dlg.close();
      if (now) { const c = await H.store.get('offers:' + now, []); if (uid !== now) return; offers = clean(c); }
      render();
      if (now) await refresh();
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    render();
    onAuth(S.session);
    if (wanted) H.openScreen('tasks');
  }
  window.HustlGive = { open, refresh, get offers() { return offers; } };
  init();
})();
