/* Shared challenges (Chats → Streaks): "30 days of walking", together. Everyone ticks their own days and sees how the others do.
   The rules are on the server (challenge_* in supabase.sql). Ticking also works offline (today and the last few days). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const ICONS = ['🏆', '🚶', '💪', '📚', '🧘', '💧', '🏃', '✍️', '🎸', '🥗'], LENGTHS = [7, 21, 30, 60, 100];
  let H = null, S = null, uid = null, list = [], pending = {}, state = 'none', loading = null, rerun = false, busy = false, openId = null, icon = ICONS[0], newId = null, length = 30, wanted = false;
  // pending: 'challenge|day' → true | false, ticks not sent yet
  const els = { photoIn: $('#chalPhotoIn'), view: $('#photoView'), viewImg: $('#photoViewImg'), sec: $('#chalSec'), add: $('#chalNew'), list: $('#chalList'), empty: $('#chalEmpty'), count: $('#chalCount'),
    dlg: $('#chalDlg'), title: $('#chalTitle'), close: $('#chalClose'), body: $('#chalBody'),
    nDlg: $('#chalNewDlg'), nForm: $('#chalNewForm'), nName: $('#chalName'), nIcons: $('#chalIcons'), nDays: $('#chalDays'), nStart: $('#chalStart'), nMsg: $('#chalMsg'), nSave: $('#chalSave'), nCancel: $('#chalCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const date = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const add = (k, n) => { const d = date(k); d.setDate(d.getDate() + n); return H.dayKey(d); };
  const isDay = k => /^\d{4}-\d{2}-\d{2}$/.test(k);
  const get = id => list.find(c => c.id === id && c.status === 'joined');
  const keep = () => (uid ? H.store.set('challenges:' + uid, { list, pending }) : null);
  const clean = v => (Array.isArray(v) ? v : []).filter(c => c && typeof c.id === 'string' && c.name && isDay(c.starts_on) && c.days >= 3 && c.days <= 100).map(c => ({ id: c.id, name: String(c.name).slice(0, 60), icon: ICONS.includes(c.icon) ? c.icon : ICONS[0], starts_on: c.starts_on, days: Math.round(c.days), status: c.status === 'joined' ? 'joined' : 'invited', mine: !!c.mine,
    owner: { id: String((c.owner && c.owner.id) || ''), name: String((c.owner && c.owner.name) || 'Someone').slice(0, 40) },
    people: (Array.isArray(c.people) ? c.people : []).filter(p => p && p.id).map(p => ({ id: p.id, name: String(p.name || 'Someone').slice(0, 40), status: p.status === 'joined' ? 'joined' : 'invited', done: (Array.isArray(p.done) ? p.done : []).filter(isDay),
      photos: Object.fromEntries(Object.entries(p.photos && typeof p.photos === 'object' ? p.photos : {}).filter(([k, v]) => isDay(k) && typeof v === 'string' && v.startsWith(p.id + '/c-' + c.id + '/'))) })) }));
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
          const { data, error } = await S.client.rpc('my_challenges');
          if (who !== uid) continue;
          if (error) state = missing(error) ? 'missing' : 'failed';
          else { list = clean(data); state = 'ok'; for (const k of Object.keys(pending)) if (!get(k.split('|')[0])) delete pending[k]; await keep(); }
        } catch { state = 'failed'; }
      } while (rerun && uid);
    })().finally(() => { loading = null; if (openId && state === 'ok' && !get(openId)) { if (els.dlg.open) els.dlg.close(); H.toast('That challenge is gone, or you’re no longer in it.'); } render(); }));
  }
  async function flush() {
    for (const [k, on] of Object.entries(pending)) {
      const [id, day] = k.split('|'), { error } = await S.client.rpc('challenge_tick', { p_id: id, p_day: day, p_on: on });
      if (error && !/invalid day|not found/.test(error.message || '')) return;   // network trouble: later
      if (pending[k] !== on) continue;
      if (!error) apply(id, day, on);
      delete pending[k];
    }
    await keep();
  }
  function apply(id, day, on) { const c = get(id), me = c && c.people.find(p => p.id === uid); if (me) me.done = on ? [...new Set([...me.done, day])].sort() : me.done.filter(d => d !== day); }
  const doneOf = (c, p) => { const s = new Set(p.done); if (p.id === uid) for (const [k, on] of Object.entries(pending)) { const [id, day] = k.split('|'); if (id === c.id) on ? s.add(day) : s.delete(day); } return s; };
  const lastDay = c => add(c.starts_on, c.days - 1);
  const canTick = (c, k) => k >= c.starts_on && k <= lastDay(c) && k <= H.dayKey() && k >= add(H.dayKey(), -3);
  function streak(c, p) {
    const s = doneOf(c, p); let d = H.dayKey() < lastDay(c) ? H.dayKey() : lastDay(c), n = 0;
    if (!s.has(d)) d = add(d, -1);
    while (s.has(d)) { n++; d = add(d, -1); }
    return n;
  }
  async function tick(c, k) {
    if (!canTick(c, k)) return;
    const me = c.people.find(p => p.id === uid), on = !doneOf(c, me).has(k);
    pending[`${c.id}|${k}`] = on;
    render(); await keep();
    if (on && H.buzz) H.buzz([20]);
    if (navigator.onLine) { try { await flush(); } catch {} render(); }
    if (on && doneOf(c, me).size === c.days) H.toast(`🏆 All ${c.days} days of “${c.name}”. Wonderful!`, { duration: 8000 });
  }

  /* ---------------- The list ---------------- */
  function when(c) {
    const t = H.dayKey();
    return t < c.starts_on ? `starts ${H.dayText(c.starts_on)}` : t > lastDay(c) ? 'finished' : `day ${Math.round((date(t) - date(c.starts_on)) / 864e5) + 1} of ${c.days}`;
  }
  function render() {
    if (!H) return;
    els.sec.hidden = !uid || state === 'missing';
    const asked = list.filter(c => c.status === 'invited'), mine = list.filter(c => c.status === 'joined');
    els.count.hidden = !asked.length; els.count.textContent = String(asked.length); els.count.setAttribute('aria-label', `${asked.length} invitations`);
    els.empty.hidden = list.length > 0;
    els.list.replaceChildren(...asked.map(c => {
      const li = el('li', 'panel list-invite'), row = el('div', 'row'), yes = el('button', 'btn small', 'Join'), no = el('button', 'btn ghost small', 'No thanks');
      for (const [b, v] of [[yes, true], [no, false]]) { b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', async () => { if (await run('challenge_answer', { p_id: c.id, p_yes: v }, v ? `Joined “${c.name}”` : null) && v) open(c.id); }); row.append(b); }
      li.append(el('p', '', `${c.icon} ${c.owner.name} invites you to “${c.name}”, ${c.days} days`), el('small', 'muted', 'Everyone in a challenge sees each other’s names and ticked days.'), row);
      return li;
    }), ...mine.map(c => {
      const li = el('li', 'chal-row'), b = el('button', 'panel list-card'), tx = el('span', 'list-tx'), me = c.people.find(p => p.id === uid), s = me ? doneOf(c, me) : new Set(), today = H.dayKey();
      b.type = 'button'; b.dataset.chal = c.id;
      tx.append(el('b', '', c.name), el('small', 'muted', `${when(c)} · you ${s.size} of ${c.days}`));
      b.append(el('span', 'list-ic', c.icon), tx);
      b.addEventListener('click', () => open(c.id));
      li.append(b);
      if (me && canTick(c, today)) { const t = el('button', 'btn small chal-tick' + (s.has(today) ? ' on' : ' ghost'), s.has(today) ? '✓ Today' : 'Today'); t.type = 'button'; t.setAttribute('aria-pressed', String(s.has(today))); t.setAttribute('aria-label', `${c.name}: today`); t.addEventListener('click', () => tick(c, today)); li.append(t); }
      return li;
    }));
    if (els.dlg.open) draw();
    dispatchEvent(new Event('hustl:challenges'));
  }

  /* ---------------- One challenge ---------------- */
  function open(id) { if (!get(id)) return; openId = id; if (!els.dlg.open) els.dlg.showModal(); draw(); refresh(); }
  function draw() {
    const c = get(openId);
    if (!c) return;
    els.title.textContent = `${c.icon} ${c.name}`;
    const me = c.people.find(p => p.id === uid), mine = me ? doneOf(c, me) : new Set(), out = [el('p', 'note', `${when(c)}. ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(date(c.starts_on))} to ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(date(lastDay(c)))}. You can tick today and the last 3 days.`)];
    const grid = el('div', 'chal-grid');
    for (let i = 0; i < c.days; i++) {
      const k = add(c.starts_on, i), on = mine.has(k), b = el('button', 'chal-day' + (on ? ' on' : '') + (k === H.dayKey() ? ' today' : '') + (k < H.dayKey() && !on ? ' missed' : ''), String(i + 1));
      b.type = 'button'; b.disabled = !canTick(c, k); b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', `Day ${i + 1}, ${H.dayText(k)}${on ? ', done' : ''}`); b.dataset.day = k;
      b.addEventListener('click', () => tick(c, k));
      grid.append(b);
    }
    out.push(grid);
    // photos of the last week
    const today = H.dayKey(), shots = c.people.filter(p => p.status === 'joined').flatMap(p => Object.entries(p.photos).map(([day, path]) => ({ p, day, path }))).sort((x, y) => y.day.localeCompare(x.day)).slice(0, 30);
    if (me && canTick(c, today)) { const b = el('button', 'btn ghost small', mine.has(today) && me.photos[today] ? '📷 Change today’s photo' : '📷 Add a photo for today'); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', () => { photoFor = c.id; els.photoIn.value = ''; els.photoIn.click(); }); out.push(b); }
    if (shots.length) {
      out.push(el('h4', '', 'Photos this week'));
      const wall = el('div', 'chal-photos');
      for (const s of shots) {
        const f = el('figure', 'chal-photo'), b = el('button', 'polaroid'), cap = el('figcaption', '', `${s.p.id === uid ? 'You' : s.p.name} · ${H.dayText(s.day)}`);
        b.type = 'button'; b.setAttribute('aria-label', `Photo from ${s.p.id === uid ? 'you' : s.p.name}, ${H.dayText(s.day)}`);
        const wait = el('span', 'ph-wait', '…'); b.append(wait);
        photoUrl(s.path).then(u => { if (!u) { wait.textContent = navigator.onLine ? 'Gone' : '📷'; return; } const img = new Image(); img.alt = ''; img.onload = () => wait.replaceWith(img); img.src = u; });
        b.addEventListener('click', () => { const img = b.querySelector('img'); if (img) { els.viewImg.src = img.src; els.viewImg.alt = cap.textContent; els.view.showModal(); } });
        f.append(b, cap); wall.append(f);
      }
      out.push(wall, el('p', 'note', 'Photos disappear after 7 days.'));
    }
    out.push(el('h4', '', 'Everyone'));
    const ol = el('ol', 'plain-list'), rows = c.people.filter(p => p.status === 'joined').map(p => ({ p, n: doneOf(c, p).size, s: streak(c, p) })).sort((a, b) => b.n - a.n || b.s - a.s || a.p.name.localeCompare(b.p.name));
    for (const { p, n, s } of rows) {
      const li = el('li', 'chal-person'), bar = el('span', 'rep-bar'), fill = el('i'), name = el('b', '', p.id === uid ? 'You' : p.name);
      fill.style.width = Math.round(n / c.days * 100) + '%'; bar.append(fill);
      li.append(name, el('span', '', `${n} of ${c.days}${s > 1 ? ` · 🔥 ${s}` : ''}`), bar);
      if (c.mine && p.id !== uid) { const b = el('button', 'linkish', 'Take out'); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.setAttribute('aria-label', `Take ${p.name} out`); b.addEventListener('click', () => run('challenge_remove', { p_id: c.id, p_person: p.id }, `${p.name} is out`)); li.append(b); }
      ol.append(li);
    }
    out.push(ol);
    const asked = c.people.filter(p => p.status === 'invited');
    if (asked.length) out.push(el('p', 'note', `Invited: ${asked.map(p => p.name).join(', ')}`));
    if (c.mine) {
      const f = ((window.HustlChat && window.HustlChat.people) || []).filter(p => p.iFollow && p.followsMe && !c.people.some(x => x.id === p.id)), box = el('div', 'money-cats');
      out.push(el('h4', '', 'Invite a friend'));
      if (!f.length) box.append(el('p', 'note', 'Friends who follow you back show up here.'));
      for (const p of f) { const b = el('button', 'chip money-cat', '＋ ' + p.display_name); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', () => run('challenge_invite', { p_id: c.id, p_person: p.id }, `${p.display_name} is invited`)); box.append(b); }
      out.push(box);
    }
    const bye = el('button', 'linkish danger', c.mine ? 'Delete this challenge' : 'Leave this challenge'); bye.type = 'button'; bye.addEventListener('click', () => leave(c));
    out.push(bye);
    const top = els.body.scrollTop;
    els.body.replaceChildren(...out);
    els.body.scrollTop = top;
  }
  async function leave(c) {
    if (!(await window.HustlChat.confirm(c.mine ? `Delete “${c.name}” for everyone in it? It can’t be undone.` : `Leave “${c.name}”?`, c.mine ? 'Delete' : 'Leave'))) return;
    els.dlg.close();
    await run(c.mine ? 'challenge_delete' : 'challenge_remove', c.mine ? { p_id: c.id } : { p_id: c.id, p_person: uid }, c.mine ? `“${c.name}” deleted` : `You left “${c.name}”`);
  }

  /* ---------------- Asking the server, a new one ---------------- */
  const why = e => { const m = e.message || ''; return /not a friend/.test(m) ? 'You can only invite friends who follow you back.' : /asked already/.test(m) ? 'They left or said no a moment ago. Try again in an hour.' : /full/.test(m) ? 'A challenge can have up to 20 people.' : /too many/.test(m) ? 'That’s the most for now. Try again tomorrow.' : /not found/.test(m) ? 'That challenge is gone.' : 'That didn’t work. Please try again.'; };
  async function call(fn, args) {
    if (!navigator.onLine) return 'You’re offline. Reconnect and try again.';
    try { const { error } = await S.client.rpc(fn, args); if (!error) return true; console.warn('[hustl] challenge:', error.message); return why(error); }
    catch { return 'Couldn’t reach the server. Please try again.'; }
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
  function drawNew() {
    els.nIcons.replaceChildren(...ICONS.map(i => { const b = el('button', 'chat-icon', i); b.type = 'button'; b.setAttribute('aria-label', 'Picture ' + i); b.setAttribute('aria-pressed', String(i === icon)); b.addEventListener('click', () => { icon = i; drawNew(); }); return b; }));
    els.nDays.replaceChildren(...LENGTHS.map(n => { const b = el('button', 'tag-btn', `${n} days`); b.type = 'button'; b.setAttribute('aria-pressed', String(n === length)); b.addEventListener('click', () => { length = n; drawNew(); }); return b; }));
  }
  function openNew() {
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    newId = H.uuid(); icon = ICONS[0]; length = 30;
    els.nName.value = ''; els.nMsg.textContent = ''; els.nStart.min = H.dayKey(); els.nStart.max = add(H.dayKey(), 59); els.nStart.value = H.dayKey();
    drawNew(); els.nDlg.showModal(); els.nName.focus();
  }
  async function saveNew() {
    const name = els.nName.value.trim().replace(/\s+/g, ' ').slice(0, 60), start = H.cleanDay(els.nStart.value);
    if (!name) { els.nMsg.textContent = 'Give it a name.'; return; }
    if (!start || start < H.dayKey()) { els.nMsg.textContent = 'Pick today or a later date.'; return; }
    if (busy) return;
    busy = true; els.nSave.disabled = true;
    const id = newId, r = await call('challenge_create', { p_id: id, p_name: name, p_icon: icon, p_starts: start, p_days: length });
    busy = false; els.nSave.disabled = false;
    if (r !== true) { els.nMsg.textContent = r; return; }
    els.nDlg.close();
    await refresh();
    open(id);
  }
  /* ---------------- Photos ---------------- */
  let photoFor = null;
  const urls = new Map();
  async function photoUrl(path) {
    const c = urls.get(path);
    if (c && c.until > Date.now()) return c.url;
    if (!navigator.onLine) return null;
    const { data, error } = await S.client.storage.from('chat-media').createSignedUrl(path, 3600);
    if (error || !data) return null;
    urls.set(path, { url: data.signedUrl, until: Date.now() + 50 * 60000 });
    return data.signedUrl;
  }
  async function addPhoto(file) {
    const c = get(photoFor), today = H.dayKey();
    if (!c || !file) return;
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '')) return H.toast('Please choose a photo.');
    if (file.size > 30 * 1024 * 1024) return H.toast('That photo is too large (over 30 MB).');
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    let blob; try { blob = await window.HustlChat.tools.shrink(file); } catch { return H.toast("Couldn't read that photo. Try a JPEG or PNG."); }
    busy = true; render();
    try {
      const me = c.people.find(p => p.id === uid);
      if (!doneOf(c, me).has(today)) { const { error } = await S.client.rpc('challenge_tick', { p_id: c.id, p_day: today, p_on: true }); if (error) throw error; apply(c.id, today, true); }
      const path = `${uid}/c-${c.id}/${today}-${H.uuid().replace(/-/g, '').slice(0, 10)}.jpg`;
      const up = await S.client.storage.from('chat-media').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw up.error;
      const { error } = await S.client.rpc('challenge_photo', { p_id: c.id, p_day: today, p_path: path });
      if (error) throw error;
      H.toast('Photo added 📷');
    } catch (e) { console.warn('[hustl] challenge photo:', e && e.message); H.toast('That didn’t work. Please try again.'); }
    busy = false;
    await refresh();
  }

  async function show() { await H.openScreen('chats'); window.HustlLists.setTab('streaks'); refresh(); }
  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.add.addEventListener('click', openNew);
    els.photoIn.addEventListener('change', () => addPhoto(els.photoIn.files[0]));
    els.close.addEventListener('click', () => els.dlg.close());
    els.dlg.addEventListener('close', () => { openId = null; });
    els.nForm.addEventListener('submit', e => { e.preventDefault(); saveNew(); });
    els.nCancel.addEventListener('click', () => els.nDlg.close());
    H.on((type, d) => { if (type === 'push' && d.kind === 'friend') refresh(); else if (type === 'open' && d.type === 'challenges') show(); else if (type === 'screen' && d === 'chats') refresh(); });
    addEventListener('hustl:friend-tab', e => { if (e.detail === 'streaks') refresh(); });
    addEventListener('online', refresh); addEventListener('offline', render);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && (els.dlg.open || Object.keys(pending).length || !$('#screen-chats').hidden)) refresh(); });
    wanted = !!H.takeOpen('challenges');
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      for (const d of [els.nDlg, els.dlg]) if (d.open) d.close();
      uid = now; list = []; pending = {}; state = 'none';
      if (now) { const c = await H.store.get('challenges:' + now, null); if (uid !== now) return; if (c) { list = clean(c.list); pending = c.pending && typeof c.pending === 'object' ? c.pending : {}; } }
      render();
      if (now) { await refresh(); if (wanted) { wanted = false; show(); } }
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    render();
    onAuth(S.session);
  }
  window.HustlChallenges = { refresh, open, get list() { return list; }, get pending() { return pending; } };
  init();
})();
