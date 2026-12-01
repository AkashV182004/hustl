/* Group chats (Chats → Groups): up to 20 people; text, photos and voice notes, gone after 7 days like other chats.
   The rules are on the server (group_* in supabase.sql): the owner invites friends, who join or not; someone who joins sees what
   is written from then on; messages of people you blocked (or who blocked you) are never sent to you. Notes written offline wait
   on this device and go out when there is a connection. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const ICONS = ['💬', '👨‍👩‍👧', '📚', '💼', '🏠', '🎉', '⚽', '🎵', '✈️', '❤️'], BASE = 'id,group_id,sender_id,body,media_path,media_type,created_at', MORE = ',reply_to,reactions,deleted,poll,votes', KEEP = 500, TTL = 7 * 864e5, BUCKET = 'chat-media', MAX_LEN = 4000;
  let noTalk = false;   // a database from before replies, reactions and polls
  let H = null, S = null, uid = null, groups = [], msgs = [], state = 'none', loading = null, rerun = false, live = null, busy = false, openId = null, icon = ICONS[0], making = null, flushing = false, reporting = null, wanted = null, drawVn = () => {};
  const els = { sec: $('#groupsSec'), list: $('#groupsList'), add: $('#groupNew'), note: $('#groupsNote'),
    dlg: $('#groupDlg'), title: $('#groupTitle'), close: $('#groupClose'), people: $('#groupPeople'), notes: $('#groupNotes'), form: $('#groupForm'), text: $('#groupText'), photo: $('#groupPhoto'), pick: $('#groupPick'), vn: $('#groupVn'), send: $('#groupSend'),
    nDlg: $('#groupNewDlg'), nForm: $('#groupNewForm'), nTitle: $('#groupNewTitle'), nName: $('#groupName'), nIcons: $('#groupIcons'), nMsg: $('#groupNewMsg'), nSave: $('#groupNewSave'), nCancel: $('#groupNewCancel'),
    pDlg: $('#groupPeopleDlg'), pList: $('#groupPeopleList'), pBox: $('#groupInviteBox'), pFriends: $('#groupFriends'), pNone: $('#groupFriendsNone'), mute: $('#groupMute'), rename: $('#groupRename'), leave: $('#groupLeave'), pClose: $('#groupPeopleClose'),
    poll: $('#groupPoll'), pollDlg: $('#pollDlg'), pollForm: $('#pollForm'), pollQ: $('#pollQ'), pollOpts: $('#pollOpts'), pollMore: $('#pollMore'), pollMulti: $('#pollMulti'), pollMsg: $('#pollMsg'), pollCancel: $('#pollCancel'),
    view: $('#photoView'), viewImg: $('#photoViewImg') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const iso = v => (v ? new Date(v).toISOString() : null);
  const T = () => window.HustlChat.tools;
  const get = id => groups.find(g => g.id === id && g.status === 'joined');
  const byTime = (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

  /* ---------------- Keeping and loading ---------------- */
  const keep = () => (uid ? H.store.set('groups:' + uid, { groups, msgs: msgs.slice(-KEEP) }) : null);
  const cleanMsg = m => (m && typeof m.id === 'string' && typeof m.group_id === 'string' && m.created_at ? { id: m.id, group_id: m.group_id, sender_id: m.sender_id, body: m.body == null ? null : String(m.body), media_path: m.media_path || null, media_type: ['image', 'audio'].includes(m.media_type) ? m.media_type : null, created_at: iso(m.created_at),
    reply_to: m.reply_to || null, reactions: window.HustlTalk.cleanReactions(m.reactions), deleted: !!m.deleted, poll: cleanPoll(m.poll), votes: cleanVotes(m.votes) } : null);
  const cleanPoll = p => (p && Array.isArray(p.options) && p.options.length >= 2 ? { options: p.options.slice(0, 10).map(o => String(o).slice(0, 100)), multi: !!p.multi, closed: !!p.closed } : null);
  const cleanVotes = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, c]) => Array.isArray(c)).map(([k, c]) => [k, c.filter(Number.isInteger)])) : {});
  const cleanGroups = v => (Array.isArray(v) ? v : []).filter(g => g && typeof g.id === 'string' && g.name).map(g => ({ id: g.id, name: String(g.name).slice(0, 40), icon: ICONS.includes(g.icon) ? g.icon : ICONS[0], status: g.status === 'joined' ? 'joined' : 'invited', mine: !!g.mine, muted: !!g.muted, since: iso(g.since), read_at: iso(g.read_at) || new Date(0).toISOString(),
    owner: { id: String((g.owner && g.owner.id) || ''), name: String((g.owner && g.owner.name) || 'Someone').slice(0, 40) },
    people: (Array.isArray(g.people) ? g.people : []).filter(p => p && p.id).map(p => ({ id: p.id, name: String(p.name || 'Someone').slice(0, 40), status: p.status === 'joined' ? 'joined' : 'invited' })) }));
  function prune() {
    const cut = new Date(Date.now() - TTL).toISOString(), n = msgs.length;
    msgs = msgs.filter(m => m.status === 'pending' || m.created_at > cut);
    return n !== msgs.length;
  }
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
          const { data, error } = await S.client.rpc('my_groups');
          if (who !== uid) continue;
          if (error) { state = missing(error) ? 'missing' : 'failed'; continue; }
          const was = new Map(groups.map(g => [g.id, g.read_at]));
          groups = cleanGroups(data);
          for (const g of groups) if (was.get(g.id) > g.read_at) g.read_at = was.get(g.id);   // read here a moment ago
          if (groups.some(g => g.status === 'joined')) {
            const page = cols => S.client.from('group_messages').select(cols).gt('created_at', new Date(Date.now() - TTL).toISOString()).order('created_at', { ascending: false }).limit(KEEP);
            let { data: rows, error: e2 } = await page(noTalk ? BASE : BASE + MORE);
            if (e2 && !noTalk && /reply_to|reactions|deleted|poll|votes/.test(e2.message || '')) { noTalk = true; ({ data: rows, error: e2 } = await page(BASE)); }
            if (who !== uid) continue;
            if (e2) { state = 'failed'; continue; }
            const got = new Set(rows.map(m => m.id));
            msgs = [...rows.map(cleanMsg).filter(Boolean), ...msgs.filter(m => m.status && !got.has(m.id) && get(m.group_id))].sort(byTime);
          } else msgs = [];
          state = 'ok';
          if (window.HustlPics) window.HustlPics.want(groups.flatMap(g => g.people).filter(p => p.status === 'joined' && p.id !== uid && !window.HustlChat.people.some(x => x.id === p.id)).map(p => ({ id: p.id })));
          prune(); await keep(); goLive(); flush(); markRead();
        } catch { state = 'failed'; }
      } while (rerun && uid);
    })().finally(() => { loading = null; if (openId && state === 'ok' && !get(openId)) { closeAll(); H.toast('That group is gone, or you’re no longer in it.'); } render(); openWanted(); }));
  }
  function goLive() {
    if (live || !uid || typeof S.client.channel !== 'function') return;
    live = S.client.channel('hustl-groups-' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'group_messages' }, ({ new: r }) => {
      const m = cleanMsg(r), g = m && get(m.group_id);   // (the server only sends what I may read)
      if (!g) { if (m) refresh(); return; }
      const i = msgs.findIndex(x => x.id === m.id);
      if (i >= 0) msgs[i] = m; else { msgs.push(m); msgs.sort(byTime); }
      if (i < 0 && m.sender_id !== uid && !g.muted && !m.deleted && (openId !== g.id || document.hidden)) H.toast(`${g.icon} ${nameOf(g, m.sender_id)} · ${g.name}: ${preview(m)}`);
      if (m.sender_id !== uid && !g.people.some(p => p.id === m.sender_id)) refresh();   // someone has joined since
      keep(); markRead(); render();
    }).subscribe();
  }
  function stopLive() { if (live) { S.client.removeChannel(live); live = null; } }

  const nameOf = (g, id) => (id === uid ? 'You' : (g.people.find(p => p.id === id) || {}).name || 'Someone');
  const preview = m => (m.deleted ? '🗑 Message deleted' : m.poll ? '📊 ' + String(m.body || '').slice(0, 80) : m.body ? m.body.replace(/\s+/g, ' ').slice(0, 80) : m.media_type === 'audio' ? '🎤 Voice note' : '📷 Photo');
  const unreadIn = g => msgs.filter(m => m.group_id === g.id && m.sender_id !== uid && !m.deleted && m.created_at > g.read_at).length;
  const unread = () => groups.reduce((n, g) => n + (g.status === 'invited' ? 1 : g.muted ? 0 : unreadIn(g)), 0);
  async function markRead() {
    const g = get(openId);
    if (!g || document.hidden || !unreadIn(g)) return;
    g.read_at = new Date(Math.max(Date.now(), ...msgs.filter(m => m.group_id === g.id).map(m => Date.parse(m.created_at)))).toISOString();
    render(); keep();
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg && reg.getNotifications) (await reg.getNotifications({ tag: 'group-' + g.id })).forEach(n => n.close());
    } catch {}
    if (navigator.onLine) S.client.rpc('group_read', { p_id: g.id }).then(() => {}, () => {});
  }

  /* ---------------- Sending ---------------- */
  const blobKey = id => 'chatblob:' + id;
  async function queue(g, { body = null, blob = null, type = null, ext = '', secs = 0, poll = null }) {
    const id = H.uuid(), m = { id, group_id: g.id, sender_id: uid, body, media_type: type, created_at: new Date().toISOString(), status: 'pending', reply_to: poll ? null : reply.id, reactions: {}, deleted: false, poll, votes: {},
      media_path: blob ? `${uid}/g-${g.id}/${id}${secs ? '_' + secs : ''}.${ext}` : null };
    if (blob) { local.set(id, URL.createObjectURL(blob)); blobs.set(id, blob); try { await H.store.set(blobKey(id), blob); } catch {} }
    if (!poll) reply.clear();
    msgs.push(m);
    render({ scroll: true });
    await keep();
    flush();
  }
  const blobs = new Map(), local = new Map(), signed = new Map();
  async function flush() {
    if (flushing || !uid || !navigator.onLine) return;
    flushing = true;
    const who = uid;
    let sent = false;
    try {
      for (const m of msgs.filter(x => x.status === 'pending')) {
        if (!get(m.group_id)) { m.status = 'failed'; continue; }
        if (m.media_path && !m.uploaded) {
          const b = blobs.get(m.id) || await H.store.get(blobKey(m.id), null).catch(() => null);
          if (!(b instanceof Blob)) { m.status = 'failed'; continue; }
          const { error } = await S.client.storage.from(BUCKET).upload(m.media_path, b, { contentType: b.type.split(';')[0] || 'image/jpeg', upsert: false });
          const why = error ? `${error.statusCode || ''} ${error.message || ''}` : '';
          if (error && !/409|exists|duplicate/i.test(why)) { if (/403|security|policy|unauthori[sz]ed|mime|415/i.test(why)) { m.status = 'failed'; continue; } break; }
          m.uploaded = true;
        }
        const { error } = await S.client.from('group_messages').insert({ id: m.id, group_id: m.group_id, sender_id: m.sender_id, body: m.body, media_path: m.media_path, media_type: m.media_type, ...(m.reply_to && !noTalk ? { reply_to: m.reply_to } : {}), ...(m.poll ? { poll: m.poll } : {}) });
        if (who !== uid) return;
        if (error && /reply_to/.test(error.message || '') && m.reply_to) { noTalk = true; m.reply_to = null; break; }
        if (error && (error.code === '23514' || /'poll'|"poll"/.test(error.message || ''))) { m.status = 'failed'; continue; }
        if (!error || error.code === '23505') { if (!error) sent = true; m.status = undefined; blobs.delete(m.id); H.store.set(blobKey(m.id), null).catch(() => {}); continue; }
        if (error.code === '42501') { m.status = 'failed'; continue; }
        if (/slow down/.test(error.message || '')) { H.toast('That’s a lot of messages at once. Sending the rest in a moment.'); setTimeout(flush, 20000); }
        break;
      }
    } catch {} finally {
      flushing = false;
      if (sent) T().tellServer();
      await keep();
      render();
    }
  }
  async function urlOf(m) {
    if (local.has(m.id)) return local.get(m.id);
    if (m.status === 'pending') {
      const b = await H.store.get(blobKey(m.id), null).catch(() => null);
      if (b instanceof Blob) { local.set(m.id, URL.createObjectURL(b)); return local.get(m.id); }
      return null;
    }
    const c = signed.get(m.media_path);
    if (c && c.until > Date.now()) return c.url;
    if (!navigator.onLine) return null;
    const { data, error } = await S.client.storage.from(BUCKET).createSignedUrl(m.media_path, 3600);
    if (error || !data) return null;
    signed.set(m.media_path, { url: data.signedUrl, until: Date.now() + 50 * 60000 });
    return data.signedUrl;
  }
  function sendText() {
    const g = get(openId), body = els.text.value.replace(/\s+$/, '').replace(/^\s*\n/, '');
    if (!g || !body.trim()) return;
    if (body.length > MAX_LEN) return H.toast(`Notes can be up to ${MAX_LEN} characters.`);
    els.text.value = ''; grow();
    queue(g, { body });
  }
  async function sendPhoto(file) {
    const g = get(openId);
    if (!g || !file) return;
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '')) return H.toast('Please choose a photo.');
    if (file.size > 30 * 1024 * 1024) return H.toast('That photo is too large (over 30 MB).');
    let b; try { b = await T().shrink(file); } catch { return H.toast("Couldn't read that photo. Try a JPEG or PNG."); }
    if (get(g.id)) queue(g, { blob: b, type: 'image', ext: 'jpg' });
  }

  /* ---------------- The list ---------------- */
  function render(opts = {}) {
    if (!H) return;
    const on = !!uid;
    els.sec.hidden = !on || state === 'missing';
    if (!on) return;
    els.add.disabled = busy;
    els.note.hidden = groups.length > 0;
    const lastAt = g => (msgs.filter(m => m.group_id === g.id).at(-1) || {}).created_at || g.since || '';
    const sorted = [...groups.filter(g => g.status === 'invited'), ...groups.filter(g => g.status === 'joined').sort((a, b) => lastAt(b).localeCompare(lastAt(a)))];
    els.list.replaceChildren(...sorted.map(g => {
      const li = el('li');
      if (g.status === 'invited') {
        li.className = 'panel list-invite';
        const row = el('div', 'row'), yes = el('button', 'btn small', 'Join'), no = el('button', 'btn ghost small', 'No thanks');
        for (const [b, v] of [[yes, true], [no, false]]) { b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', async () => { if (await run('group_answer', { p_id: g.id, p_yes: v }, v ? `Joined “${g.name}”` : null) && v) open(g.id); }); row.append(b); }
        li.append(el('p', '', `${g.icon} ${g.owner.name} invites you to the group “${g.name}”`), el('small', 'muted', 'Everyone in a group sees each other’s names and messages.'), row);
        return li;
      }
      const b = el('button', 'panel list-card'), tx = el('span', 'list-tx'), last = msgs.filter(m => m.group_id === g.id).at(-1), n = unreadIn(g);
      b.type = 'button'; b.dataset.group = g.id;
      tx.append(el('b', '', g.name), el('small', 'muted', last ? `${last.status === 'pending' ? '⏳ ' : ''}${nameOf(g, last.sender_id)}: ${preview(last)}` : `${g.people.filter(p => p.status === 'joined').length} in this group`));
      b.append(el('span', 'list-ic', g.icon), tx);
      if (g.muted) b.append(el('span', '', '🔕'));
      if (n) { const u = el('span', 'unread', n > 99 ? '99+' : String(n)); u.setAttribute('aria-label', `${n} unread`); b.append(u); }
      b.addEventListener('click', () => open(g.id));
      li.append(b);
      return li;
    }));
    if (openId) draw(opts);
    if (els.pDlg.open) drawPeople();
    dispatchEvent(new Event('hustl:groups'));   // chat.js shows the number on the Chats button
  }

  /* ---------------- One group ---------------- */
  function open(id) {
    if (!get(id)) return;
    const other = openId !== id;
    openId = id;
    if (other) { els.text.value = ''; grow(); reply.clear(); }
    if (!els.dlg.open) els.dlg.showModal();
    draw({ scroll: true });
    markRead();
    if (matchMedia('(pointer: fine)').matches) els.text.focus(); else els.close.focus();
  }
  function openWanted() { if (wanted && get(wanted)) { const id = wanted; wanted = null; H.openScreen('chats').then(() => { if (window.HustlLists) window.HustlLists.setTab('chats'); open(id); }); } }
  function closeAll() { if (window.HustlVnote) window.HustlVnote.stop(); for (const d of [els.pollDlg, els.pDlg, els.nDlg, els.dlg]) if (d.open) d.close(); openId = null; }
  const fmtTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }), fmtDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const photos = new Map();   // loaded images, so redrawing doesn't flicker
  function noteEl(g, m, showName) {
    const mine = m.sender_id === uid, li = el('li', 'note-msg' + (mine ? ' mine' : '') + (m.status ? ' ' + m.status : ''));
    li.dataset.id = m.id;
    if (showName) { const n = el('b', 'group-from', nameOf(g, m.sender_id)); const av = T().avatarEl({ id: m.sender_id, display_name: nameOf(g, m.sender_id) }); av.classList.add('tiny'); n.prepend(av); li.append(n); }
    if (m.deleted) li.append(el('p', 'note-body', '🗑 Message deleted'));
    else if (m.media_type === 'image') {
      li.classList.add('photo');
      const b = el('button', 'polaroid'); b.type = 'button'; b.setAttribute('aria-label', 'Open photo');
      if (photos.has(m.id)) b.append(photos.get(m.id));
      else {
        const wait = el('span', 'ph-wait', 'Loading photo…'); b.append(wait);
        urlOf(m).then(u => { if (!u) { wait.textContent = navigator.onLine ? 'Photo unavailable' : '📷 Photo: connect to see it'; return; } const img = new Image(); img.alt = `Photo from ${nameOf(g, m.sender_id)}`; img.onload = () => { photos.set(m.id, img); if (wait.isConnected) wait.replaceWith(img); }; img.onerror = () => { wait.textContent = 'Photo unavailable'; }; img.src = u; });
      }
      b.addEventListener('click', () => { const img = b.querySelector('img'); if (img) { els.viewImg.src = img.src; els.viewImg.alt = img.alt; els.view.showModal(); } });
      li.append(b);
    } else if (m.media_type === 'audio') li.append(window.HustlVnote.player(m.id, window.HustlVnote.secsOf(m.media_path), () => urlOf(m)));
    if (m.body) li.append(el('p', 'note-body', m.poll ? '📊 ' + m.body : m.body));
    if (m.poll) li.append(pollEl(g, m));
    const meta = el('span', 'note-meta'), t = el('time', '', fmtTime.format(new Date(m.created_at))); t.dateTime = m.created_at; meta.append(t);
    if (mine && m.status) meta.append(el('span', 'note-status', m.status === 'pending' ? '⏳ waiting to send' : 'Not sent'));
    li.append(meta);
    window.HustlTalk.decorate(li, m, talk);
    return li;
  }
  /* ---------------- Replies, reactions, deleting (talk.js), polls ---------------- */
  let reply = { id: null, clear() {} };
  const talk = {
    get uid() { return uid; }, name: id => nameOf(get(openId) || { people: [] }, id), find: id => msgs.find(m => m.id === id), preview, can: m => !noTalk && !!get(m.group_id),
    reply: m => reply.set(m, talk.name(m.sender_id), preview(m)), report: m => { const n = talk.name(m.sender_id); closeAll(); T().report({ id: m.sender_id, display_name: n }); },
    async react(m, e) { const x = talk.find(m.id), was = x && x.reactions; if (!x) return; x.reactions = { ...was }; if (e) x.reactions[uid] = e; else delete x.reactions[uid]; render(); if (!(await window.HustlTalk.react(S.client, m, e))) { x.reactions = was; render(); } keep(); },
    async remove(m) { if (!(await window.HustlTalk.remove(S.client, m))) return; const x = talk.find(m.id); if (x) Object.assign(x, { deleted: true, body: null, media_path: null, media_type: null, reply_to: null, reactions: {}, poll: null, votes: {} }); await keep(); render(); H.toast('Message deleted'); },
  };
  function pollEl(g, m) {
    const box = el('div', 'poll'), here = new Set(g.people.map(p => p.id)), votes = Object.entries(m.votes).filter(([id]) => here.has(id) || id === uid), mine = m.votes[uid] || [], total = votes.length;
    m.poll.options.forEach((o, i) => {
      const who = votes.filter(([, c]) => c.includes(i)).map(([id]) => id), b = el('button', 'poll-opt'), fill = el('i'), on = mine.includes(i);
      b.type = 'button'; b.disabled = m.poll.closed || !!m.status; b.setAttribute('aria-pressed', String(on));
      fill.style.width = (total ? Math.round(who.length / total * 100) : 0) + '%';
      b.append(fill, el('span', '', `${on ? '✓ ' : ''}${o}`), el('b', '', String(who.length)));
      b.title = who.map(id => nameOf(g, id)).join(', ');
      b.setAttribute('aria-label', `${o}: ${who.length}${who.length ? ' (' + b.title + ')' : ''}`);
      b.addEventListener('click', () => vote(m, on ? mine.filter(x => x !== i) : m.poll.multi ? [...mine, i] : [i]));
      box.append(b);
      if (who.length) box.append(el('small', 'poll-who', who.map(id => nameOf(g, id)).join(', ')));
    });
    box.append(el('small', 'poll-note', `${total} ${total === 1 ? 'vote' : 'votes'}${m.poll.multi ? ' · several answers' : ''}${m.poll.closed ? ' · closed' : ''}`));
    if (m.sender_id === uid && !m.status) { const c = el('button', 'linkish', m.poll.closed ? 'Open again' : 'Close the poll'); c.type = 'button'; c.addEventListener('click', () => closePoll(m, !m.poll.closed)); box.append(c); }
    return box;
  }
  async function vote(m, choices) {
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    const x = talk.find(m.id), was = x && x.votes;
    if (!x) return;
    x.votes = { ...was }; if (choices.length) x.votes[uid] = choices; else delete x.votes[uid];
    render();
    const r = await call('group_vote', { p_id: m.id, p_choices: choices });
    if (r !== true) { x.votes = was; render(); H.toast(r); }
    keep();
  }
  async function closePoll(m, on) { const r = await call('group_poll_close', { p_id: m.id, p_closed: on }); if (r !== true) return H.toast(r); const x = talk.find(m.id); if (x && x.poll) x.poll = { ...x.poll, closed: on }; render(); keep(); }
  function drawPollNew(values) {
    els.pollOpts.replaceChildren(...values.map((v, i) => { const inp = el('input', 'field'); inp.type = 'text'; inp.maxLength = 100; inp.value = v; inp.placeholder = `Answer ${i + 1}`; inp.setAttribute('aria-label', `Answer ${i + 1}`); inp.autocomplete = 'off'; return inp; }));
    els.pollMore.hidden = values.length >= 10;
  }
  const pollValues = () => [...els.pollOpts.children].map(x => x.value);
  function openPoll() { if (noTalk) return H.toast('Polls aren’t set up on the server yet.'); els.pollForm.reset(); els.pollMsg.textContent = ''; drawPollNew(['', '']); els.pollDlg.showModal(); els.pollQ.focus(); }
  async function sendPoll() {
    const g = get(openId), q = els.pollQ.value.trim().replace(/\s+/g, ' ').slice(0, 300), options = pollValues().map(v => v.trim().replace(/\s+/g, ' ')).filter((v, i, l) => v && l.findIndex(x => x.toLowerCase() === v.toLowerCase()) === i);
    if (!q) { els.pollMsg.textContent = 'Ask a question.'; els.pollQ.focus(); return; }
    if (options.length < 2) { els.pollMsg.textContent = 'Give at least two different answers.'; return; }
    if (!g) return;
    els.pollDlg.close();
    await queue(g, { body: q, poll: { options, multi: els.pollMulti.checked, closed: false } });
  }
  function draw(opts = {}) {
    const g = get(openId);
    if (!g) return;
    els.title.textContent = `${g.icon} ${g.name}`;
    const near = els.notes.scrollHeight - els.notes.scrollTop - els.notes.clientHeight < 80, list = msgs.filter(m => m.group_id === g.id), out = [el('li', 'ttl-note', `⏳ Notes disappear after 7 days. ${g.people.filter(p => p.status === 'joined').map(p => (p.id === uid ? 'You' : p.name)).join(', ')}`)];
    let day = '', prev = null;
    const today = H.dayKey(), y = new Date(); y.setDate(y.getDate() - 1);
    for (const m of list) {
      const d = new Date(m.created_at), k = H.dayKey(d);
      if (k !== day) { day = k; prev = null; out.push(el('li', 'day-sep', k === today ? 'Today' : k === H.dayKey(y) ? 'Yesterday' : fmtDay.format(d))); }
      out.push(noteEl(g, m, m.sender_id !== uid && prev !== m.sender_id));
      prev = m.sender_id;
    }
    if (!list.length) out.push(el('li', 'note-hint', 'Nothing here yet. Say hello 👋'));
    els.notes.replaceChildren(...out);
    if (opts.scroll || near) els.notes.scrollTop = els.notes.scrollHeight;
  }
  function grow() { els.text.style.height = 'auto'; els.text.style.height = Math.min(els.text.scrollHeight, 160) + 'px'; drawVn(); }

  /* ---------------- Asking the server ---------------- */
  const why = e => { const m = e.message || ''; return /not a friend/.test(m) ? 'You can only invite friends who follow you back.' : /asked already/.test(m) ? 'They left or said no a moment ago. Try again in an hour.' : /group full/.test(m) ? 'A group can have up to 20 people.' : /too many invites/.test(m) ? 'That’s the most invitations for one day.' : /too many groups/.test(m) ? 'That’s the most groups you can have.' : /closed/.test(m) ? 'That poll is closed.' : /not found/.test(m) ? 'That isn’t there any more.' : 'That didn’t work. Please try again.'; };
  async function call(fn, args) {
    if (!navigator.onLine) return 'You’re offline. Reconnect and try again.';
    try { const { error } = await S.client.rpc(fn, args); if (!error) return true; console.warn('[hustl] group:', error.message); return why(error); }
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

  /* ---------------- A new group, or a new name ---------------- */
  function drawIcons() {
    els.nIcons.replaceChildren(...ICONS.map(i => { const b = el('button', 'chat-icon', i); b.type = 'button'; b.setAttribute('aria-label', 'Picture ' + i); b.setAttribute('aria-pressed', String(i === icon)); b.addEventListener('click', () => { icon = i; drawIcons(); }); return b; }));
  }
  function openNew(g = null) {
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    making = { id: g ? g.id : H.uuid(), edit: !!g }; icon = g ? g.icon : ICONS[0];
    els.nTitle.textContent = g ? 'Change the group' : 'New group'; els.nSave.textContent = g ? 'Save' : 'Make it';
    els.nName.value = g ? g.name : ''; els.nMsg.textContent = '';
    drawIcons(); els.nDlg.showModal(); els.nName.focus();
  }
  async function saveNew() {
    if (busy) return;
    const name = els.nName.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { els.nMsg.textContent = 'Give it a name.'; return; }
    busy = true; els.nSave.disabled = true; els.nMsg.textContent = '';
    const m = making, r = await call(m.edit ? 'group_rename' : 'group_create', { p_id: m.id, p_name: name, p_icon: icon });
    busy = false; els.nSave.disabled = false;
    if (r !== true) { els.nMsg.textContent = r; return; }
    els.nDlg.close();
    await refresh();
    if (!m.edit && get(m.id)) { open(m.id); openPeople(); }
  }

  /* ---------------- The people in it ---------------- */
  function openPeople() { drawPeople(); if (!els.pDlg.open) els.pDlg.showModal(); }
  function drawPeople() {
    const g = get(openId);
    if (!g) return;
    els.pList.replaceChildren(...g.people.map(p => {
      const li = el('li', 'list-person'), tx = el('span', '', p.id === uid ? 'You' : p.name), act = el('span', 'list-person-act');
      const tag = p.id === g.owner.id ? 'made this group' : p.status === 'invited' ? 'invited' : '';
      if (tag) tx.append(el('small', 'muted', ' · ' + tag));
      if (p.id !== uid) {
        const rep = el('button', 'icon-plain', '⚑'); rep.type = 'button'; rep.setAttribute('aria-label', `Report or block ${p.name}`);
        rep.addEventListener('click', () => { const id = p.id, n = p.name; closeAll(); T().report({ id, display_name: n }); });
        act.append(rep);
        if (g.mine) { const b = el('button', 'btn ghost small', 'Take out'); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.setAttribute('aria-label', `Take ${p.name} out`); b.addEventListener('click', () => run('group_remove', { p_id: g.id, p_person: p.id }, `${p.name} is out of the group`)); act.append(b); }
      }
      li.append(tx, act);
      return li;
    }));
    const friends = g.mine ? window.HustlChat.people.filter(p => p.iFollow && p.followsMe && !g.people.some(x => x.id === p.id)) : [];
    els.pBox.hidden = !g.mine;
    els.pFriends.replaceChildren(...friends.map(p => { const b = el('button', 'chip money-cat', '＋ ' + p.display_name); b.type = 'button'; b.disabled = busy || !navigator.onLine; b.addEventListener('click', () => run('group_invite', { p_id: g.id, p_person: p.id }, `${p.display_name} is invited`)); return b; }));
    els.pNone.hidden = friends.length > 0;
    els.mute.checked = !g.muted;
    els.rename.hidden = !g.mine;
    els.leave.textContent = g.mine ? 'Delete this group' : 'Leave this group';
  }
  async function leave() {
    const g = get(openId);
    if (!g) return;
    if (!(await window.HustlChat.confirm(g.mine ? `Delete “${g.name}” and its messages for everyone in it? It can’t be undone.` : `Leave “${g.name}”? ${g.owner.name} can invite you again.`, g.mine ? 'Delete' : 'Leave'))) return;
    closeAll();
    msgs = msgs.filter(m => m.group_id !== g.id);
    await run(g.mine ? 'group_delete' : 'group_remove', g.mine ? { p_id: g.id } : { p_id: g.id, p_person: uid }, g.mine ? `“${g.name}” deleted` : `You left “${g.name}”`);
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.add.addEventListener('click', () => openNew());
    els.close.addEventListener('click', () => els.dlg.close());
    els.dlg.addEventListener('close', () => { if (window.HustlVnote) window.HustlVnote.stop(); openId = null; render(); });
    els.people.addEventListener('click', openPeople);
    els.form.addEventListener('submit', e => { e.preventDefault(); sendText(); });
    els.text.addEventListener('input', grow);
    els.text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); els.form.requestSubmit(); } });
    els.photo.addEventListener('click', () => { els.pick.value = ''; els.pick.click(); });
    els.pick.addEventListener('change', () => sendPhoto(els.pick.files[0]));
    drawVn = window.HustlVnote.attach(els.form, els.text, els.vn, () => !!get(openId), (blob, secs, ext) => { const g = get(openId); if (g) queue(g, { blob, secs, ext, type: 'audio' }); });
    reply = window.HustlTalk.replyBar(els.form, els.text);
    els.poll.addEventListener('click', openPoll);
    els.pollForm.addEventListener('submit', e => { e.preventDefault(); sendPoll(); });
    els.pollCancel.addEventListener('click', () => els.pollDlg.close());
    els.pollMore.addEventListener('click', () => { const v = pollValues(); if (v.length < 10) { drawPollNew([...v, '']); els.pollOpts.lastElementChild.focus(); } });
    addEventListener('hustl:pics', () => render());
    els.nForm.addEventListener('submit', e => { e.preventDefault(); saveNew(); });
    els.nCancel.addEventListener('click', () => els.nDlg.close());
    els.pClose.addEventListener('click', () => els.pDlg.close());
    els.rename.addEventListener('click', () => { const g = get(openId); els.pDlg.close(); if (g) openNew(g); });
    els.leave.addEventListener('click', leave);
    els.mute.addEventListener('change', () => { const g = get(openId); if (g) { g.muted = !els.mute.checked; run('group_mute', { p_id: g.id, p_muted: g.muted }, g.muted ? 'Muted' : 'You’ll be told about new messages'); } });
    const visible = () => !$('#screen-chats').hidden && !document.hidden;
    H.on((type, d) => {
      if (type === 'push' && d.kind === 'group') refresh();
      else if (type === 'open' && d.type === 'groups') { wanted = d.id; refresh(); openWanted(); }
      else if (type === 'screen' && d === 'chats') refresh();
    });
    addEventListener('online', refresh); addEventListener('offline', () => render());
    document.addEventListener('visibilitychange', () => { if (!document.hidden && uid) { markRead(); refresh(); } });
    setInterval(() => { if (prune()) { keep(); render(); } if (visible()) refresh(); }, 60000);
    const o = H.takeOpen('groups'); if (o) wanted = o.id;
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      stopLive(); closeAll();
      uid = now; groups = []; msgs = []; state = 'none'; signed.clear(); photos.clear();
      if (now) { const c = await H.store.get('groups:' + now, null); if (uid !== now) return; if (c) { groups = cleanGroups(c.groups); msgs = (Array.isArray(c.msgs) ? c.msgs : []).map(m => { const x = cleanMsg(m); return x && { ...x, ...(m.status ? { status: m.status, uploaded: !!m.uploaded } : {}) }; }).filter(Boolean); prune(); } }
      render();
      if (now) await refresh();
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    render();
    onAuth(S.session);
  }
  window.HustlGroups = { refresh, open, get groups() { return groups; }, get messages() { return msgs; }, get unread() { return unread(); } };
  init();
})();
