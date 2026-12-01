/* Shared lists (Chats → Lists): a shopping list or study group that several friends add to and tick, live.
   The rules are on the server (list_* and my_lists in supabase.sql). Lines also work offline: changes wait on this device
   and go out when there is a connection. Making a list and inviting people need one. Also looks after the tabs on that screen. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const ICONS = ['🛒', '📚', '🏠', '🎉', '✈️', '💼', '🍳', '🎁', '⚽', '💡'], MAX_LINES = 300;
  let H = null, S = null, uid = null, lists = [], pending = {}, state = 'none', loading = null, rerun = false, live = null, busy = false, openId = null, icon = ICONS[0], making = null, lineId = null, tab = 'chats', flushing = null;
  // lists: as the server last said. pending: list id → { line id → { id, text, done, deleted, updated_at } } not sent yet.
  const els = { tabs: [...document.querySelectorAll('[data-friend-tab]')], chats: $('#friendsChats'), panel: $('#friendsLists'), streaks: $('#friendsStreaks'), count: $('#listsCount'), add: $('#listNew'), invites: $('#listInvites'), all: $('#listAll'), empty: $('#listEmpty'), note: $('#listNote'), goTasks: $('#sharedBtn'),
    dlg: $('#listDlg'), title: $('#listTitle'), close: $('#listClose'), people: $('#listPeople'), items: $('#listItems'), none: $('#listNone'), doneBox: $('#listDoneBox'), done: $('#listDone'), clear: $('#listClear'), form: $('#listAdd'), text: $('#listText'), off: $('#listOff'), who: $('#listWho'),
    nDlg: $('#listNewDlg'), nForm: $('#listNewForm'), nTitle: $('#listNewTitle'), nName: $('#listName'), nIcons: $('#listIcons'), nMsg: $('#listNewMsg'), nSave: $('#listNewSave'), nCancel: $('#listNewCancel'),
    pDlg: $('#listPeopleDlg'), pList: $('#listPeopleList'), pBox: $('#listInviteBox'), pFriends: $('#listFriends'), pNone: $('#listFriendsNone'), mute: $('#listMute'), rename: $('#listRename'), leave: $('#listLeave'), pClose: $('#listPeopleClose'), pMsg: $('#listPeopleMsg'),
    lDlg: $('#listLineDlg'), lForm: $('#listLineForm'), lText: $('#listLineText'), lInfo: $('#listLineInfo'), lRemove: $('#listLineRemove'), lCancel: $('#listLineCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const iso = v => (v ? new Date(v).toISOString() : null);
  const get = id => lists.find(l => l.id === id && l.status === 'joined');

  /* ---------------- Keeping and loading ---------------- */
  const keep = () => (uid ? H.store.set('lists:' + uid, { lists, pending }) : null);
  const cleanLine = i => (i && typeof i.id === 'string' && String(i.text || '').trim() && i.updated_at ? { id: i.id, text: String(i.text).slice(0, 200), done_at: iso(i.done_at), done_by: i.done_by || null, added_by: i.added_by || null, created_at: iso(i.created_at) || iso(i.updated_at), updated_at: iso(i.updated_at) } : null);
  const clean = v => (Array.isArray(v) ? v : []).filter(l => l && typeof l.id === 'string' && l.name).map(l => ({ id: l.id, name: String(l.name).slice(0, 40), icon: ICONS.includes(l.icon) ? l.icon : ICONS[0], status: l.status === 'joined' ? 'joined' : 'invited', mine: !!l.mine, muted: !!l.muted,
    owner: { id: String((l.owner && l.owner.id) || ''), name: String((l.owner && l.owner.name) || 'Someone').slice(0, 40) },
    people: (Array.isArray(l.people) ? l.people : []).filter(p => p && p.id).map(p => ({ id: p.id, name: String(p.name || 'Someone').slice(0, 40), status: p.status === 'joined' ? 'joined' : 'invited' })),
    items: (Array.isArray(l.items) ? l.items : []).map(cleanLine).filter(Boolean) }));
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
          await flush();
          const { data, error } = await S.client.rpc('my_lists');
          if (who !== uid) continue;
          if (error) state = missing(error) ? 'missing' : 'failed';
          else {
            lists = clean(data); state = 'ok';
            for (const id of Object.keys(pending)) if (!get(id)) delete pending[id];   // no longer in that list
            await keep(); goLive();
          }
        } catch { state = 'failed'; }
      } while (rerun && uid);
    })().finally(() => { loading = null; if (openId && state === 'ok' && !get(openId)) { closeList(); H.toast('That list is gone, or you’re no longer in it.'); } render(); }));
  }
  // Sends what is waiting. Anything changed again meanwhile stays waiting.
  function flush() {
    if (flushing) return flushing;
    if (!uid || !navigator.onLine || state === 'missing') return Promise.resolve();
    return (flushing = (async () => {
      const who = uid;
      for (const id of Object.keys(pending)) {
        const part = Object.values(pending[id]).sort((a, b) => a.updated_at.localeCompare(b.updated_at)).slice(0, 100);
        if (!part.length) { delete pending[id]; continue; }
        const { error } = await S.client.rpc('list_save', { p_list: id, p_items: part });
        if (who !== uid) return;
        if (error && !/not found|list full|invalid lines|not allowed/.test(error.message || '')) { if (!missing(error)) console.warn('[hustl] list:', error.message); break; }   // network trouble: later
        if (error && /list full/.test(error.message)) H.toast('That list is full (300 lines). Clear some ticked ones first.');
        for (const x of part) {
          const now = pending[id] && pending[id][x.id];
          if (!now || now.updated_at !== x.updated_at) continue;
          const l = get(id);
          if (!error && l) apply(l, now);
          delete pending[id][x.id];
        }
        if (pending[id] && !Object.keys(pending[id]).length) delete pending[id]; else if (pending[id]) rerun = true;
      }
      await keep();
    })().catch(() => {}).finally(() => { flushing = null; }));
  }
  // A change of mine, as the server will have it.
  function apply(l, x) {
    const old = l.items.find(i => i.id === x.id);
    if (x.deleted) { l.items = l.items.filter(i => i.id !== x.id); return; }
    const done = { done_at: x.done ? (old && old.done_at) || new Date().toISOString() : null, done_by: x.done ? (old && old.done_at ? old.done_by : uid) : null };
    if (old) Object.assign(old, { text: x.text, updated_at: x.updated_at }, done);
    else l.items.push({ id: x.id, text: x.text, added_by: uid, created_at: x.updated_at, updated_at: x.updated_at, ...done });
  }
  // What to show: the server's lines with the waiting changes on top.
  function lines(l) {
    const view = { items: l.items.map(i => ({ ...i })) };
    for (const x of Object.values(pending[l.id] || {})) {
      const s = view.items.find(i => i.id === x.id);
      if (s && s.updated_at > x.updated_at) continue;
      apply(view, x);
      const n = view.items.find(i => i.id === x.id); if (n) n.waiting = true;
    }
    return view.items;
  }
  async function change(id, line) {
    const l = get(id);
    if (!l) return;
    (pending[id] ||= {})[line.id] = { id: line.id, text: line.text, done: !!line.done, deleted: !!line.deleted, updated_at: new Date().toISOString() };
    render();
    await keep();
    clearTimeout(change.t); change.t = setTimeout(() => flush().then(render), 250);
  }

  /* ---------------- Live ---------------- */
  function goLive() {
    if (live || !uid || typeof S.client.channel !== 'function') return;
    live = S.client.channel('hustl-lists-' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'shared_list_items' }, ({ new: r }) => {
      const l = r && r.list_id && get(r.list_id);   // (the server only sends lines of lists I'm in)
      if (!l) { if (r && r.list_id) refresh(); return; }
      const old = l.items.find(i => i.id === r.id), at = iso(r.updated_at);
      if (old && old.updated_at > at) return;
      l.items = l.items.filter(i => i.id !== r.id);
      const c = r.deleted ? null : cleanLine(r);
      if (c) { l.items.push(c); l.items.sort((a, b) => a.created_at.localeCompare(b.created_at)); }
      keep(); render();
      const joined = new Set(l.people.filter(p => p.status === 'joined').map(p => p.id));
      if ([r.added_by, r.done_by].some(id => id && !joined.has(id))) refresh();   // someone has joined since
    }).subscribe();
  }
  function stopLive() { if (live) { S.client.removeChannel(live); live = null; } }

  /* ---------------- The lists ---------------- */
  function setTab(t) {
    tab = ['chats', 'lists', 'streaks'].includes(t) ? t : 'chats';
    els.tabs.forEach(b => b.setAttribute('aria-selected', String(b.dataset.friendTab === tab)));
    els.chats.hidden = tab !== 'chats'; els.panel.hidden = tab !== 'lists'; els.streaks.hidden = tab !== 'streaks';
    if (tab === 'lists') refresh();
    dispatchEvent(new CustomEvent('hustl:friend-tab', { detail: tab }));
  }
  const left = l => lines(l).filter(i => !i.done_at).length;
  const names = l => l.people.filter(p => p.status === 'joined').map(p => (p.id === uid ? 'You' : p.name)).join(', ');
  function render() {
    if (!H) return;
    const asked = lists.filter(l => l.status === 'invited'), joined = lists.filter(l => l.status === 'joined');
    els.count.hidden = !asked.length; els.count.textContent = String(asked.length); els.count.setAttribute('aria-label', `${asked.length} invitations`);
    els.add.disabled = busy || state === 'missing';
    els.empty.hidden = lists.length > 0;
    els.note.textContent = !navigator.onLine ? 'You’re offline. You can still tick and add lines; they’re sent when you reconnect.' : state === 'failed' ? 'Couldn’t reach the server. Trying again soon.' : state === 'missing' ? 'Shared lists aren’t set up on the server yet.' : '';
    els.note.hidden = !els.note.textContent;
    els.invites.replaceChildren(...asked.map(l => {
      const li = el('li', 'panel list-invite'), row = el('div', 'row'), yes = el('button', 'btn small', 'Join'), no = el('button', 'btn ghost small', 'No thanks');
      for (const [b, v] of [[yes, true], [no, false]]) { b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', () => answer(l, v)); row.append(b); }
      li.append(el('p', '', `${l.icon} ${l.owner.name} invites you to “${l.name}”`), el('small', 'muted', 'Everyone in a list sees its lines and each other’s names.'), row);
      return li;
    }));
    els.all.replaceChildren(...joined.map(l => {
      const li = el('li'), b = el('button', 'panel list-card'), tx = el('span', 'list-tx'), n = left(l);
      b.type = 'button'; b.dataset.list = l.id;
      tx.append(el('b', '', l.name), el('small', 'muted', names(l) + (l.muted ? ' · 🔕' : '')));
      b.append(el('span', 'list-ic', l.icon), tx, el('span', 'list-n', n ? `${n} left` : lines(l).length ? 'All done ✓' : 'Empty'));
      b.addEventListener('click', () => openList(l.id));
      li.append(b);
      return li;
    }));
    if (openId) drawList();
    if (els.pDlg.open) drawPeople();
  }

  /* ---------------- One list ---------------- */
  function openList(id) {
    if (!get(id)) return;
    openId = id; els.text.value = '';
    drawList();
    if (!els.dlg.open) els.dlg.showModal();
    refresh();
  }
  function closeList() { for (const d of [els.lDlg, els.pDlg, els.nDlg, els.dlg]) if (d.open) d.close(); openId = null; }
  const nameOf = (l, id) => (id === uid ? 'you' : (l.people.find(p => p.id === id) || {}).name || 'someone');
  function drawList() {
    const l = get(openId);
    if (!l) return;
    const all = lines(l), open = all.filter(i => !i.done_at), done = all.filter(i => i.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at));
    els.title.textContent = `${l.icon} ${l.name}`;
    els.who.textContent = names(l) + (l.people.some(p => p.status === 'invited') ? ` · invited: ${l.people.filter(p => p.status === 'invited').map(p => p.name).join(', ')}` : '');
    els.off.hidden = navigator.onLine && !Object.keys(pending[l.id] || {}).length;
    els.off.textContent = navigator.onLine ? 'Sending…' : 'Offline: your changes are sent when you reconnect.';
    els.none.hidden = all.length > 0;
    const row = i => {
      const li = el('li', 'list-line' + (i.done_at ? ' done' : '')), box = el('input'), b = el('button', 'list-line-tx'), lab = el('label', 'list-check');
      li.dataset.line = i.id;
      box.type = 'checkbox'; box.checked = !!i.done_at; box.setAttribute('aria-label', i.text);
      box.addEventListener('change', () => change(l.id, { id: i.id, text: i.text, done: box.checked }));
      lab.append(box);
      b.type = 'button'; b.append(el('span', '', i.text));
      const sub = i.waiting && !navigator.onLine ? 'not sent yet' : i.done_at ? `${i.done_by ? 'ticked by ' + nameOf(l, i.done_by) : 'ticked'}` : l.people.length > 1 && i.added_by && i.added_by !== uid ? nameOf(l, i.added_by) : '';
      if (sub) b.append(el('small', '', sub));
      b.addEventListener('click', () => openLine(l, i));
      li.append(lab, b);
      return li;
    };
    els.items.replaceChildren(...open.map(row));
    els.doneBox.hidden = !done.length;
    els.done.replaceChildren(...done.slice(0, 60).map(row));
    els.clear.textContent = `Clear ${done.length} ticked`;
  }
  async function add() {
    const l = get(openId), text = els.text.value.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!l || !text) return;
    if (lines(l).length >= MAX_LINES) return H.toast('That list is full (300 lines). Clear some ticked ones first.');
    const same = lines(l).find(i => i.text.toLowerCase() === text.toLowerCase());
    els.text.value = '';
    if (same && !same.done_at) return H.toast(`“${same.text}” is already on the list.`);
    await change(l.id, same ? { id: same.id, text: same.text, done: false } : { id: H.uuid(), text, done: false });   // a ticked one comes back
    const last = els.items.lastElementChild; if (last) last.scrollIntoView({ block: 'nearest' });
  }
  function openLine(l, i) {
    lineId = i.id;
    els.lText.value = i.text;
    els.lInfo.textContent = [i.added_by ? `Added by ${nameOf(l, i.added_by)}` : '', i.done_at && i.done_by ? `ticked by ${nameOf(l, i.done_by)}` : ''].filter(Boolean).join(', ');
    els.lDlg.showModal();
  }
  async function saveLine() {
    const l = get(openId), i = l && lines(l).find(x => x.id === lineId), t = els.lText.value.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!t) return els.lText.focus();
    els.lDlg.close();
    if (i && t !== i.text) await change(l.id, { id: i.id, text: t, done: !!i.done_at });
  }
  async function removeLine() {
    const l = get(openId), i = l && lines(l).find(x => x.id === lineId);
    els.lDlg.close();
    if (!i) return;
    await change(l.id, { id: i.id, text: i.text, done: !!i.done_at, deleted: true });
    H.toast('Removed', { actionLabel: 'Undo', action: () => change(l.id, { id: i.id, text: i.text, done: !!i.done_at }) });
  }
  async function clearDone() {
    const l = get(openId), done = l ? lines(l).filter(i => i.done_at) : [];
    for (const i of done) await change(l.id, { id: i.id, text: i.text, done: true, deleted: true });
    if (done.length) H.toast(`Cleared ${done.length}`, { actionLabel: 'Undo', action: async () => { for (const i of done) await change(l.id, { id: i.id, text: i.text, done: true }); } });
  }

  /* ---------------- Asking the server ---------------- */
  const why = e => { const m = e.message || ''; return /not a friend/.test(m) ? 'You can only invite friends who follow you back.' : /asked already/.test(m) ? 'They left or said no a moment ago. Try again in an hour.' : /list full/.test(m) ? 'A list can have up to 20 people.' : /too many invites/.test(m) ? 'That’s the most invitations for one day.' : /too many lists/.test(m) ? 'That’s the most lists you can have.' : /not found/.test(m) ? 'That list is gone.' : 'That didn’t work. Please try again.'; };
  async function call(fn, args) {
    if (!navigator.onLine) return 'You’re offline. Reconnect and try again.';
    try {
      const { error } = await S.client.rpc(fn, args);
      if (!error) return true;
      console.warn('[hustl] list:', error.message);
      return why(error);
    } catch { return 'Couldn’t reach the server. Please try again.'; }
  }
  async function run(fn, args, said) {
    if (busy) return false;
    busy = true; render();
    const r = await call(fn, args);
    busy = false;
    await refresh(); render();
    if (r !== true) H.toast(r); else if (said) H.toast(said);
    return r === true;
  }
  async function answer(l, yes) { if (await run('list_answer', { p_id: l.id, p_yes: yes }, yes ? `Joined “${l.name}”` : null) && yes) openList(l.id); }

  /* ---------------- A new list, or a new name ---------------- */
  function drawIcons() {
    els.nIcons.replaceChildren(...ICONS.map(i => {
      const b = el('button', 'chat-icon', i); b.type = 'button'; b.setAttribute('aria-label', 'Picture ' + i); b.setAttribute('aria-pressed', String(i === icon));
      b.addEventListener('click', () => { icon = i; drawIcons(); });
      return b;
    }));
  }
  function openNew(l = null) {
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    making = { id: l ? l.id : H.uuid(), edit: !!l };
    icon = l ? l.icon : ICONS[0];
    els.nTitle.textContent = l ? 'Change the list' : 'New shared list'; els.nSave.textContent = l ? 'Save' : 'Make it';
    els.nName.value = l ? l.name : ''; els.nMsg.textContent = '';
    drawIcons();
    els.nDlg.showModal(); els.nName.focus();
  }
  async function saveNew() {
    if (busy) return;
    const name = els.nName.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { els.nMsg.textContent = 'Give it a name.'; return; }
    busy = true; els.nSave.disabled = true; els.nMsg.textContent = '';
    const m = making, r = await call(m.edit ? 'list_rename' : 'list_create', { p_id: m.id, p_name: name, p_icon: icon });
    busy = false; els.nSave.disabled = false;
    if (r !== true) { els.nMsg.textContent = r; return; }
    els.nDlg.close();
    await refresh();
    if (!m.edit && get(m.id)) { openList(m.id); openPeople(); }
  }

  /* ---------------- The people in it ---------------- */
  function openPeople() { els.pMsg.textContent = ''; drawPeople(); if (!els.pDlg.open) els.pDlg.showModal(); }
  function drawPeople() {
    const l = get(openId);
    if (!l) return;
    els.pList.replaceChildren(...l.people.map(p => {
      const li = el('li', 'list-person'), tx = el('span', '', p.id === uid ? 'You' : p.name);
      const tag = p.id === l.owner.id ? 'made this list' : p.status === 'invited' ? 'invited' : '';
      if (tag) tx.append(el('small', 'muted', ' · ' + tag));
      li.append(tx);
      if (l.mine && p.id !== uid) {
        const b = el('button', 'btn ghost small', 'Take out'); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.setAttribute('aria-label', `Take ${p.name} out`);
        b.addEventListener('click', () => run('list_remove', { p_id: l.id, p_person: p.id }, `${p.name} is out of the list`));
        li.append(b);
      }
      return li;
    }));
    const friends = l.mine ? ((window.HustlChat && window.HustlChat.people) || []).filter(p => p.iFollow && p.followsMe && !l.people.some(x => x.id === p.id)) : [];
    els.pBox.hidden = !l.mine;
    els.pFriends.replaceChildren(...friends.map(p => {
      const b = el('button', 'chip money-cat', '＋ ' + p.display_name); b.type = 'button'; b.disabled = busy || !navigator.onLine;
      b.addEventListener('click', () => run('list_invite', { p_id: l.id, p_person: p.id }, `${p.display_name} is invited`));
      return b;
    }));
    els.pNone.hidden = friends.length > 0;
    els.mute.checked = !l.muted;
    els.rename.hidden = !l.mine;
    els.leave.textContent = l.mine ? 'Delete this list' : 'Leave this list';
  }
  async function leave() {
    const l = get(openId);
    if (!l) return;
    const n = lines(l).length;
    if (!(await window.HustlChat.confirm(l.mine ? `Delete “${l.name}” and its ${n} ${n === 1 ? 'line' : 'lines'} for everyone in it? It can’t be undone.` : `Leave “${l.name}”? ${l.owner.name} can invite you again.`, l.mine ? 'Delete' : 'Leave'))) return;
    const id = l.id, name = l.name;
    closeList(); delete pending[id];
    await run(l.mine ? 'list_delete' : 'list_remove', l.mine ? { p_id: id } : { p_id: id, p_person: uid }, l.mine ? `“${name}” deleted` : `You left “${name}”`);
  }

  async function show() { await H.openScreen('chats'); setTab('lists'); }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.tabs.forEach(b => b.addEventListener('click', () => setTab(b.dataset.friendTab)));
    els.goTasks.addEventListener('click', show);
    els.add.addEventListener('click', () => openNew());
    els.close.addEventListener('click', () => els.dlg.close());
    els.dlg.addEventListener('close', () => { openId = null; render(); });
    els.people.addEventListener('click', openPeople);
    els.form.addEventListener('submit', e => { e.preventDefault(); add(); });
    els.clear.addEventListener('click', clearDone);
    els.nForm.addEventListener('submit', e => { e.preventDefault(); saveNew(); });
    els.nCancel.addEventListener('click', () => els.nDlg.close());
    els.pClose.addEventListener('click', () => els.pDlg.close());
    els.rename.addEventListener('click', () => { const l = get(openId); els.pDlg.close(); if (l) openNew(l); });
    els.leave.addEventListener('click', leave);
    els.mute.addEventListener('change', () => { const l = get(openId); if (l) l.muted = !els.mute.checked; run('list_mute', { p_id: openId, p_muted: !els.mute.checked }, els.mute.checked ? 'You’ll be told about new lines' : 'Muted'); });
    els.lForm.addEventListener('submit', e => { e.preventDefault(); saveLine(); });
    els.lRemove.addEventListener('click', removeLine);
    els.lCancel.addEventListener('click', () => els.lDlg.close());
    const visible = () => !$('#screen-chats').hidden && !document.hidden && (tab === 'lists' || openId);
    H.on((type, d) => {
      if (type === 'push' && d.kind === 'list') refresh();
      else if (type === 'open' && d.type === 'lists') show();
      else if (type === 'screen' && d === 'chats' && tab === 'lists') refresh();
    });
    addEventListener('online', refresh); addEventListener('offline', render);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && (visible() || Object.keys(pending).length)) refresh(); });
    setInterval(() => { if (visible()) refresh(); }, 30000);
    let wanted = !!H.takeOpen('lists');
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      stopLive(); closeList();
      uid = now; lists = []; pending = {}; state = 'none';
      if (now) {
        const c = await H.store.get('lists:' + now, null);
        if (uid !== now) return;
        if (c) { lists = clean(c.lists); pending = c.pending && typeof c.pending === 'object' ? c.pending : {}; }
      }
      render();
      if (now) { await refresh(); if (wanted) { wanted = false; show(); } }
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    render();
    onAuth(S.session);
  }
  window.HustlLists = { refresh, show, setTab, open: openList, get lists() { return lists; }, get pending() { return pending; }, get tab() { return tab; } };
  init();
})();
