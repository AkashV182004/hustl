/* Hustl AI — an assistant tab, answered by Google Gemini through the "ai" Edge Function
   (supabase/functions/ai). It sees your tasks and reminders and can change them: every change it asks for is
   carried out here on the device (so it works with offline storage and sync) and shown as a card.
   Photos: the camera button opens a live camera (capture, then "Ask about it" or "Search it") or the gallery; the
   photo is shrunk on the device and sent with the next message for Gemini to look at. Only a small copy is kept
   in the chat on this device. "Search it" asks Hustl AI what it is; it answers and gives a Google search button.
   Separate chats (General, Study, Work, Personal and your own): each has its own conversation, kept on this device.
   Needs a connection and a signed-in account (for the daily message limit). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const cfg = window.HUSTL_CONFIG || {};
  const KEEP = 60;   // messages kept on the device

  let H = null, session = null;
  let log = [], partial = '';      // the chat on screen: [{ role: 'user' | 'model', text, photo?: dataURL, cards?: [{ ok, label }], error?, at }]
  const FIRST = [{ id: 'main', name: 'General', icon: '💬' }, { id: 'study', name: 'Study', icon: '📚' }, { id: 'work', name: 'Work', icon: '💼' }, { id: 'personal', name: 'Personal', icon: '🌿' }];
  const ICONS = ['💬', '📚', '💼', '🌿', '🏠', '💪', '🍳', '✈️', '💡', '🎨', '🎮', '❤️'], CHAT_MAX = 12, NAME_MAX = 24;
  let chats = FIRST.map(c => ({ ...c })), current = 'main';
  const logs = new Map();   // chat id → its messages
  let age = 'unknown';      // 'adult' | 'minor' | 'ask' | 'unknown' (not checked yet, or a server without the check: it decides)
  let shareMoney = false;   // may Hustl AI see Money? Off until this account allows it on this device
  let photo = null;  // the photo waiting to be sent: { data: base64 JPEG, thumb: small dataURL }
  let busy = false, waiting = null;   // waiting: the chat an answer is coming to

  const els = {
    screen: $('#screen-ai'), log: $('#aiLog'), form: $('#aiForm'), text: $('#aiText'), send: $('#aiSend'),
    signedOut: $('#aiSignedOut'), chat: $('#aiChat'), left: $('#aiLeft'), suggest: $('#aiSuggest'),
    clear: $('#aiClear'), goSignIn: $('#aiGoSignIn'), offline: $('#aiOffline'),
    camera: $('#aiCamera'), photoInput: $('#aiPhotoInput'), attach: $('#aiAttach'), attachImg: $('#aiAttachImg'),
    attachRemove: $('#aiAttachRemove'), photoView: $('#photoView'), photoImg: $('#photoViewImg'),
    camMenu: $('#aiCamMenu'), camLive: $('#aiCamLive'), camPick: $('#aiCamPick'),
    lens: $('#lensDlg'), lensVideo: $('#lensVideo'), lensShot: $('#lensShot'), lensMsg: $('#lensMsg'), lensClose: $('#lensClose'),
    lensFlip: $('#lensFlip'), lensLive: $('#lensLive'), lensAfter: $('#lensAfter'), lensGallery: $('#lensGallery'), lensSnap: $('#lensSnap'),
    age: $('#aiAge'), ageForm: $('#aiAgeForm'), ageMonth: $('#aiAgeMonth'), ageYear: $('#aiAgeYear'), ageMsg: $('#aiAgeMsg'), ageNo: $('#aiAgeNo'),
    chats: $('#aiChats'), chatDlg: $('#aiChatDlg'), chatForm: $('#aiChatForm'), chatTitle: $('#aiChatTitle'), chatName: $('#aiChatName'), chatIcons: $('#aiChatIcons'), chatMsg: $('#aiChatMsg'), chatDelete: $('#aiChatDelete'), chatCancel: $('#aiChatCancel'),
    flagDlg: $('#aiFlagDlg'), flagForm: $('#aiFlagForm'), flagText: $('#aiFlagText'), flagMsg: $('#aiFlagMsg'), flagCancel: $('#aiFlagCancel'),
    sharePanel: $('#aiSharePanel'), share: $('#aiShareMoney'),
    lensRetake: $('#lensRetake'), lensAsk: $('#lensAsk'), lensSearch: $('#lensSearch'),
  };

  /* ---------------- Saved conversation ---------------- */
  const key = (uid, id) => 'ai:' + uid + (id === 'main' ? '' : ':' + id);   // (General keeps the name from before there were several)
  const cleanChats = v => {
    const seen = new Set(), list = (Array.isArray(v) ? v : []).filter(c => c && /^[a-z0-9-]{1,40}$/.test(c.id) && String(c.name || '').trim() && !seen.has(c.id) && seen.add(c.id))
      .slice(0, CHAT_MAX).map(c => ({ id: c.id, name: String(c.name).trim().slice(0, NAME_MAX), icon: ICONS.includes(c.icon) ? c.icon : '💬' }));
    return list.some(c => c.id === 'main') ? list : [{ ...FIRST[0] }, ...list].slice(0, CHAT_MAX);
  };
  async function load() {
    const uid = session && session.user.id, got = new Map();
    let list = FIRST.map(c => ({ ...c })), cur = 'main';
    if (uid) {
      const s = await H.store.get('aiChats:' + uid, null);
      if (s) { list = cleanChats(s.list); cur = list.some(c => c.id === s.current) ? s.current : 'main'; }
      for (const c of list) { const l = await H.store.get(key(uid, c.id), []); got.set(c.id, Array.isArray(l) ? l : []); }
      if (!session || session.user.id !== uid) return;   // signed out meanwhile
    }
    chats = list; current = cur;
    logs.clear(); got.forEach((l, id) => logs.set(id, l));
    if (!logs.has(current)) logs.set(current, []);
    log = logs.get(current);
    render();
  }
  const warn = e => console.warn('Hustl AI chat not saved:', e && e.message);
  const save = (id = current) => session && Promise.resolve(H.store.set(key(session.user.id, id), (logs.get(id) || []).slice(-KEEP))).catch(warn);
  const saveChats = () => session && Promise.resolve(H.store.set('aiChats:' + session.user.id, { list: chats, current })).catch(warn);
  const chat = () => chats.find(c => c.id === current) || chats[0];
  async function pickChat(id) {
    if (!chats.some(c => c.id === id)) return;
    current = id;
    if (!logs.has(id)) logs.set(id, []);
    log = logs.get(id);
    photo = null; showAttach();
    render({ scroll: true });
    await saveChats();
  }
  let editing = null, icon = '💬';   // the chat being renamed, or null for a new one
  function drawIcons() {
    els.chatIcons.replaceChildren(...ICONS.map(i => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chat-icon'; b.textContent = i; b.setAttribute('aria-label', 'Picture ' + i); b.setAttribute('aria-pressed', String(i === icon));
      b.addEventListener('click', () => { icon = i; drawIcons(); });
      return b;
    }));
  }
  function openChatDlg(c) {
    if (!c && chats.length >= CHAT_MAX) return H.toast(`You can have up to ${CHAT_MAX} chats.`);
    editing = c ? c.id : null; icon = c ? c.icon : '💡';
    els.chatTitle.textContent = c ? 'Change chat' : 'New chat';
    els.chatName.value = c ? c.name : ''; els.chatMsg.textContent = '';
    els.chatDelete.hidden = !c || c.id === 'main';
    drawIcons();
    els.chatDlg.showModal();
    els.chatName.focus();
  }
  async function saveChatDlg() {
    const name = els.chatName.value.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX);
    if (!name) { els.chatMsg.textContent = 'Give it a name.'; return; }
    if (chats.some(c => c.id !== editing && c.name.toLowerCase() === name.toLowerCase())) { els.chatMsg.textContent = 'You already have a chat with that name.'; return; }
    els.chatDlg.close();
    if (editing) { const c = chats.find(x => x.id === editing); if (c) { c.name = name; c.icon = icon; } await saveChats(); render(); return; }
    const c = { id: H.uuid().slice(0, 8), name, icon };
    chats.push(c); logs.set(c.id, []);
    await pickChat(c.id);
  }
  async function deleteChat() {
    const c = chats.find(x => x.id === editing);
    if (!c || c.id === 'main') return;
    els.chatDlg.close();
    const n = (logs.get(c.id) || []).length;
    if (n && !(await window.HustlChat.confirm(`Delete the “${c.name}” chat and its ${n} ${n === 1 ? 'message' : 'messages'} from this device? It can’t be undone.`, 'Delete'))) return;
    chats = chats.filter(x => x.id !== c.id); logs.delete(c.id);
    if (session) await H.store.set(key(session.user.id, c.id), []);
    if (current === c.id) await pickChat('main'); else { await saveChats(); render(); }
    H.toast(`“${c.name}” deleted`);
  }
  function drawChats() {
    const make = (text, label, on, fn, cls = '') => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip ai-chat-tab ' + cls; b.textContent = text;
      if (label) b.setAttribute('aria-label', label);
      if (on !== null) b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', fn);
      return b;
    };
    els.chats.replaceChildren(...chats.map(c => { const b = make(`${c.icon} ${c.name}`, null, c.id === current, () => pickChat(c.id)); b.dataset.chat = c.id; return b; }),
      make('＋ New', 'New chat', null, () => openChatDlg(null), 'new'), make('✎', `Rename or delete ${chat().name}`, null, () => openChatDlg(chat()), 'edit'));
    const on = els.chats.querySelector('[aria-pressed="true"]');
    if (on) els.chats.scrollLeft = Math.max(0, on.offsetLeft - els.chats.offsetLeft - 60);
  }
  const SAY = {
    study: [['🃏 Make flashcards', 'Make flashcards about '], ['💡 Explain something simply', 'Explain this simply: '], ['❓ Quiz me', 'Quiz me on '], ['📅 Make a study plan', 'Make me a study plan for '], ['✍️ Break a topic into steps', 'Break this into small study steps: ']],
    work: [['✉️ Write a short email', 'Write a short, polite email: '], ['📋 Plan my work day', 'Plan my work tasks for today.'], ['🧩 Break a job into steps', 'Break this job into steps: '], ['🎯 What should I do first?', 'Looking at my list, what should I do first and why?']],
    personal: [['🍳 What can I cook?', 'What can I cook with '], ['🌙 Plan a calm evening', 'Help me plan a calm evening.'], ['🎁 Gift ideas', 'Give me gift ideas for '], ['💪 A small habit', 'Suggest one small daily habit for me.']],
  };
  let firstSay = [];
  // Suggestions for an empty chat. One that ends with a space is put in the box to finish.
  function drawSay() {
    if (!firstSay.length) firstSay = [...els.suggest.children];
    els.suggest.replaceChildren(...(SAY[current] ? SAY[current].map(([t, say]) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = t; b.dataset.say = say; return b; }) : firstSay));
  }

  /* ---------------- What the assistant sees ---------------- */
  // Local time with the UTC offset, e.g. 2026-11-06T10:00:00+05:30 — so "at 6 pm" means 6 pm here.
  function localISO(d = new Date()) {
    const off = -d.getTimezoneOffset(), sign = off >= 0 ? '+' : '-', abs = Math.abs(off);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  }
  function context() {
    const tasks = H.state.tasks.filter(t => !t.deleted).map(t => ({ id: t.id, text: t.text, done: H.isDone(t), daily: !!t.daily, priority: !!t.priority,
      when: t.daily ? (t.weekdays ? 'every ' + H.maskText(t.weekdays) : 'every day') : t.day && t.day < H.dayKey() ? 'unfinished from ' + t.day : H.isLater(t) ? t.day : 'today',
      ...(t.tag ? { tag: t.tag } : {}), ...(t.subtasks && t.subtasks.length ? { steps: t.subtasks.map(s => (H.stepDone(t, s) ? '[x] ' : '[ ] ') + s.t) } : {}) }));
    const dayAgo = Date.now() - 864e5;
    const reminders = H.state.alarms.filter(a => !a.deleted && (!a.done_at || Date.parse(a.done_at) > dayAgo))
      .map(a => ({ id: a.id, text: a.text, due_at: localISO(new Date(a.due_at)), done: !!a.done_at, ...(a.repeat ? { repeats: H.repeatText(a) } : {}) }));
    const plan = window.HustlPlanner ? window.HustlPlanner.context() : [];
    const L = window.HustlLang;
    return { now: localISO(), ...(L && L.lang !== 'en' ? { language: L.name } : {}), ...(current === 'main' ? {} : { chat: chat().name }), ...(plan.length ? { plan } : {}), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '', tasks, reminders, money: shareMoney ? moneyContext() : null, money_shared: shareMoney };
  }
  // Totals for this month and the two before, the budget, repeats and the latest entries.
  function moneyContext() {
    const st = H.state, spent = st.expenses.filter(e => !e.deleted), came = st.incomes.filter(e => !e.deleted), repeats = st.repeats.filter(r => !r.deleted);
    if (!spent.length && !came.length && !repeats.length && !st.budget.monthly) return null;
    const sum = l => l.reduce((p, e) => p + Math.round(e.amount * 100), 0) / 100, d = new Date();
    const months = [0, 1, 2].map(i => {
      const month = H.dayKey(new Date(d.getFullYear(), d.getMonth() - i, 1)).slice(0, 7), list = spent.filter(e => e.spent_on.startsWith(month)), by_category = {};
      for (const c of new Set(list.map(e => e.category))) by_category[c] = sum(list.filter(e => e.category === c));
      return { month, spent: sum(list), income: sum(came.filter(e => e.spent_on.startsWith(month))), by_category };
    });
    const recent = spent.slice().sort((a, b) => b.spent_on.localeCompare(a.spent_on) || b.updated_at.localeCompare(a.updated_at)).slice(0, 30)
      .map(e => ({ id: e.id, day: e.spent_on, amount: e.amount, category: e.category, note: e.note }));
    return { budget: st.budget.monthly, category_budgets: st.budget.cats || {}, months, recent, repeats: repeats.filter(r => H.nextDue(r)).slice(0, 30).map(r => ({ note: r.note || r.category, kind: r.kind, amount: r.amount, every: r.every, next: H.nextDue(r) })) };
  }
  // History for the model: plain text, with what was actually done written underneath its own answers.
  // A message that had a photo is sent as "[photo] …" (only the newest photo itself goes to the model).
  // Connected-app actions waiting for a confirm (or answered) are written underneath too.
  const APP_SAID = { ask: 'waiting for them to confirm', running: 'running', done: 'done', failed: 'didn’t work', cancelled: 'they cancelled it' };
  const history = (list = log) => list.filter(m => !m.error).slice(-20).map(m => {
    const notes = [...(m.role === 'model' && m.cards ? m.cards.map(c => c.label) : []),
      ...(m.role === 'model' && m.pending ? m.pending.map(p => `${p.title} in ${p.app_name}: ${APP_SAID[p.status] || p.status}`) : [])];
    return { role: m.role, text: notes.length ? `${m.text}\n[${notes.join('; ')}]` : m.photo ? `[photo] ${m.text || ''}`.trim() : m.text };
  });
  // What came back for the connected apps: only the expected shape.
  const cleanPending = list => (Array.isArray(list) ? list : []).slice(0, 5).filter(p => p && typeof p.app === 'string' && typeof p.tool === 'string' && p.args && typeof p.args === 'object' && !Array.isArray(p.args))
    .map(p => ({ app: p.app.slice(0, 64), tool: p.tool.slice(0, 64), title: String(p.title || p.tool).slice(0, 80), app_name: String(p.app_name || 'an app').slice(0, 40), args: p.args, status: 'ask' }));

  /* ---------------- Carrying out what it asked for ---------------- */
  const fmtWhen = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const taskById = id => H.state.tasks.find(t => t.id === id && !t.deleted);
  async function act({ name, args = {} }) {
    const text = String(args.text || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if (name === 'add_task') {
      if (!text) return { ok: false, label: 'Couldn’t add a task with no text' };
      let priority = !!args.priority;
      const full = priority && H.state.tasks.filter(t => !t.deleted && t.priority && !H.isDone(t) && H.isToday(t)).length >= 6;
      if (full) priority = false;
      const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const weekdays = (Array.isArray(args.weekdays) ? args.weekdays : []).reduce((m, d) => { const i = DAYS.indexOf(String(d).toLowerCase().slice(0, 3)); return i < 0 ? m : m | (1 << i); }, 0);
      if (args.day && !args.daily && !weekdays) {
        const day = H.cleanDay(String(args.day));
        if (!day || day < H.dayKey()) return { ok: false, label: `Couldn’t add “${text}” for that date` };
      }
      const t = await H.addTask(text, { daily: !!args.daily || !!weekdays, weekdays, day: args.day, priority,
        tag: args.tag, steps: (Array.isArray(args.steps) ? args.steps : []).map(s => ({ t: String(s) })) });
      return t ? { ok: true, label: `${priority ? '⚡ Top priority' : t.weekdays ? '↻ Weekly task added' : t.daily ? '↻ Daily task added' : '✓ Task added'}: ${t.text}${t.weekdays ? ` · ${H.maskText(t.weekdays)}` : H.isLater(t) ? ` · ${H.dayText(t.day)}` : ''}${t.subtasks.length ? ` · ${t.subtasks.length} steps` : ''}${t.tag ? ` · ${t.tag}` : ''}${full ? ' (Top Priorities was full)' : ''}` }
        : { ok: false, label: 'Couldn’t add that task' };
    }
    if (name === 'complete_task') {
      const t = taskById(args.task_id);
      if (!t) return { ok: false, label: 'Couldn’t find that task' };
      if (!H.isDone(t)) await H.toggleTask(t.id);
      return { ok: true, label: `☑ Ticked: ${t.text}` };
    }
    if (name === 'set_priority') {
      const t = taskById(args.task_id);
      if (!t) return { ok: false, label: 'Couldn’t find that task' };
      if (!!t.priority !== !!args.priority) {
        const r = await H.togglePriority(t.id);
        if (r && r.full) return { ok: false, label: `Top Priorities is full (6), so “${t.text}” stayed where it is` };
      }
      return { ok: true, label: `${args.priority ? '⚡ Top priority' : 'Moved back to tasks'}: ${t.text}` };
    }
    if (name === 'delete_task') {
      const t = taskById(args.task_id);
      if (!t) return { ok: false, label: 'Couldn’t find that task' };
      await H.deleteTask(t.id);
      return { ok: true, label: `🗑 Removed: ${t.text}` };
    }
    if (name === 'add_reminder') {
      const due = new Date(args.due_at);
      if (!text || isNaN(due)) return { ok: false, label: 'Couldn’t set that reminder (no clear time)' };
      const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const weekdays = (Array.isArray(args.weekdays) ? args.weekdays : []).reduce((m, d) => { const i = WD.indexOf(String(d).toLowerCase().slice(0, 3)); return i < 0 ? m : m | (1 << i); }, 0);
      const r = await H.addAlarm(text, due, { repeat: args.repeat || (weekdays ? 'week' : null), weekdays });
      return r.error ? { ok: false, label: r.error } : { ok: true, label: `⏰ Reminder set: ${r.alarm.text} · ${fmtWhen.format(new Date(r.alarm.due_at))}${r.alarm.repeat ? ` · ↻ ${H.repeatText(r.alarm)}` : ''}` };
    }
    if (name === 'delete_reminder') {
      const a = H.state.alarms.find(x => x.id === args.reminder_id && !x.deleted);
      if (!a) return { ok: false, label: 'Couldn’t find that reminder' };
      await H.deleteAlarm(a.id);
      return { ok: true, label: `🗑 Reminder removed: ${a.text}` };
    }
    if (name === 'add_expense' || name === 'add_income') {
      const kind = name === 'add_income' ? 'income' : 'expense', M = window.HustlMoney;
      const input = { amount: Number(args.amount), category: String(args.category || 'other'), note: String(args.note || ''), spent_on: args.day ? String(args.day) : H.dayKey() };
      const what = e => `${kind === 'income' ? '+' : ''}${M.rupees(e.amount)} · ${M.label(e.category, kind)[1]}${e.note ? ' · ' + e.note : ''}`;
      if (args.repeat) {
        const r = await H.addRepeat({ ...input, kind, every: String(args.repeat), starts_on: input.spent_on });
        return r.error ? { ok: false, label: `Couldn’t add that: ${r.error}` } : { ok: true, label: `↻ ${what(r.repeat)} · every ${r.repeat.every}` };
      }
      const r = await H.addMoney(kind, input);
      if (r.error) return { ok: false, label: `Couldn’t add that: ${r.error}` };
      const e = r[kind];
      return { ok: true, label: `${kind === 'income' ? '💰' : '💸'} ${what(e)}${e.spent_on === H.dayKey() ? '' : ' · ' + H.dayText(e.spent_on)}`, undo: { kind, id: e.id } };
    }
    if (name === 'delete_expense') {
      const e = H.state.expenses.find(x => x.id === args.expense_id && !x.deleted);
      if (!e) return { ok: false, label: 'Couldn’t find that expense' };
      await H.changeMoney('expense', e.id, { deleted: true });
      return { ok: true, label: `🗑 Removed: ${window.HustlMoney.rupees(e.amount)} · ${e.note || window.HustlMoney.label(e.category)[1]}` };
    }
    if (name === 'make_flashcards') return window.HustlStudy ? window.HustlStudy.fromAi(args) : { ok: false, label: 'Couldn’t make a study set' };
    if (name === 'plan_day') return window.HustlPlanner ? window.HustlPlanner.fromAi(args) : { ok: false, label: 'Couldn’t make that plan' };
    if (name === 'search_web') {
      const q = String(args.query || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      return q ? { ok: true, label: `🔍 Search Google: ${q}`, search: q } : { ok: false, label: 'Couldn’t make a search for that' };
    }
    return { ok: false, label: 'Skipped something I can’t do' };
  }

  /* ---------------- Photos ---------------- */
  const MAX_INPUT = 30 * 1024 * 1024;   // what we accept from the phone; it is shrunk well below this
  const SEND_SIDE = 1280, KEEP_SIDE = 640;
  async function readImage(file) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch {
      return new Promise((res, rej) => {
        const img = new Image(); const url = URL.createObjectURL(file);
        img.onload = () => { URL.revokeObjectURL(url); res(img); };
        img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('unreadable image')); };
        img.src = url;
      });
    }
  }
  // The picture as a JPEG data URL no bigger than `side` px on its longest edge.
  function jpeg(src, side, quality) {
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
    if (!w || !h) throw new Error('empty image');
    const k = Math.min(1, side / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);   // transparent PNGs get a white background
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', quality);
  }
  // What gets sent (up to 1280px) and the small copy kept in the chat (640px).
  function makePhoto(src) {
    const big = jpeg(src, SEND_SIDE, 0.82), thumb = jpeg(src, KEEP_SIDE, 0.72);
    return { data: big.slice(big.indexOf(',') + 1), thumb };
  }
  async function usePhoto(file) {
    if (!file) return;
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '')) return H.toast('Please choose a photo.');
    if (file.size > MAX_INPUT) return H.toast('That photo is too large (over 30 MB).');
    try {
      const src = await readImage(file);
      photo = makePhoto(src);
      if (src.close) src.close();
    } catch { photo = null; return H.toast('Couldn’t read that photo. Try a JPEG or PNG.'); }
    showAttach();
    els.text.focus({ preventScroll: true });
  }
  function showAttach() {
    els.attach.hidden = !photo;
    if (photo) els.attachImg.src = photo.thumb; else els.attachImg.removeAttribute('src');
  }
  function viewPhoto(src) {
    if (!els.photoView || !els.photoImg) return;
    els.photoImg.src = src; els.photoImg.alt = 'Your photo';
    els.photoView.showModal();
  }

  /* ---------------- Live camera ---------------- */
  const canLive = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  let lensStream = null, facing = 'environment', shot = null;
  let billMode = false, billPick = false;   // scanning a bill: the photo is sent straight away to be added to Money
  const BILL_TEXT = 'Add this bill to my spending.';
  function menu(open) {
    els.camMenu.hidden = !open;
    els.camera.setAttribute('aria-expanded', String(!!open));
  }
  function stopLens() {
    if (lensStream) { lensStream.getTracks().forEach(t => t.stop()); lensStream = null; }
    els.lensVideo.srcObject = null;
  }
  function lensState(captured) {
    els.lensVideo.hidden = captured; els.lensShot.hidden = !captured;
    els.lensLive.hidden = captured; els.lensAfter.hidden = !captured;
    els.lensFlip.disabled = captured;
  }
  async function startLens() {
    stopLens();
    els.lensMsg.hidden = true; els.lensSnap.disabled = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
      if (!els.lens.open) { stream.getTracks().forEach(t => t.stop()); return; }   // closed while we were asking
      lensStream = stream;
      els.lensVideo.srcObject = stream;
      els.lensVideo.classList.toggle('mirror', facing === 'user');
      await els.lensVideo.play().catch(() => {});
      els.lensSnap.disabled = false;
      const cams = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'videoinput');
      els.lensFlip.hidden = cams.length < 2;
    } catch {
      els.lensMsg.textContent = 'Couldn’t open the camera. Allow camera access for Hustl in your phone’s settings, or choose a photo from the gallery.';
      els.lensMsg.hidden = false;
    }
  }
  async function openLens({ bill = false } = {}) {
    menu(false);
    billMode = bill; billPick = bill;
    els.lensAsk.hidden = bill;
    els.lensSearch.textContent = bill ? '🧾 Add to spending' : '🔍 Search it';
    if (!canLive()) { els.photoInput.value = ''; els.photoInput.click(); return; }
    shot = null; lensState(false);
    els.lens.showModal();
    await startLens();
  }
  function snapLens() {
    const v = els.lensVideo;
    if (!v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);   // as the camera sees it (text stays readable)
    try { shot = makePhoto(c); } catch { return H.toast('Couldn’t take the picture. Please try again.'); }
    els.lensShot.src = shot.thumb;
    lensState(true);
    stopLens();
    els.lensSearch.focus();
  }
  function useShot(then) {
    if (!shot) return;
    photo = shot; shot = null;
    els.lens.close();
    showAttach();
    then();
  }

  function sendBill() {
    const draft = els.text.value;      // keep anything half-written
    els.text.value = BILL_TEXT;
    send();
    els.text.value = draft; grow();
  }
  // From the study sets: photograph notes (or pick a photo), and Hustl AI makes flashcards.
  const STUDY_TEXT = 'Make flashcards from these notes.';
  async function studyPhoto() {
    if (!session) { H.toast('Sign in to make flashcards with Hustl AI.', { actionLabel: 'Sign in', action: () => H.showScreen('settings', { nav: true }) }); return; }
    if (!navigator.onLine) return H.toast('Hustl AI needs an internet connection.');
    if (age === 'ask' || age === 'minor') return;   // the AI tab asks first
    els.text.value = STUDY_TEXT; grow();
    menu(false); billMode = billPick = false;
    if (canLive()) menu(true); else { els.photoInput.value = ''; els.photoInput.click(); }
    H.toast('Take or choose a photo of your notes, then send.');
  }
  // From the Money tab: photograph a bill (or pick one), and Hustl AI records it.
  async function scanBill() {
    if (!session) { H.toast('Sign in to scan bills with Hustl AI.', { actionLabel: 'Sign in', action: () => H.showScreen('settings', { nav: true }) }); return; }
    if (!navigator.onLine) return H.toast('Scanning a bill needs an internet connection.');
    if (busy) return H.toast('Hustl AI is still answering. Try again in a moment.');
    await H.openScreen('ai');
    if (age === 'ask' || age === 'minor') return;   // the AI tab asks first
    await openLens({ bill: true });
  }

  // For the Money form (receipts.js): read a payment screenshot or a bill and say what it shows, without adding anything;
  // the person checks it and saves. One question to Hustl AI, outside the chats. → { amount, category, note, day } or { error }
  const READ_TEXT = 'Read this payment screenshot or bill. Record what I paid as one expense: the final total, with the shop or person paid as the note, and its date if it shows one. Add nothing else.';
  async function readBill(file) {
    if (!session) return { error: 'Sign in to fill this in with Hustl AI.', signIn: true };
    if (!navigator.onLine) return { error: 'Reading a photo needs an internet connection.' };
    if (age === 'ask' || age === 'unknown') await checkAge();
    if (age === 'ask') return { error: 'Open the AI tab once to turn on Hustl AI, then try again.', openAi: true };
    if (age === 'minor') return { error: 'Hustl AI is for people 18 and over.' };
    let pic;
    try { const src = await readImage(file); pic = makePhoto(src); if (src.close) src.close(); } catch { return { error: 'Couldn’t read that photo.' }; }
    try {
      const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ messages: [{ role: 'user', text: READ_TEXT }], context: { now: localISO(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '', tasks: [], reminders: [], money: null, money_shared: false },
          image: { mime: 'image/jpeg', data: pic.data } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { error: data.message || 'Hustl AI had a problem. Please try again.' };
      if (typeof data.remaining === 'number') els.left.textContent = data.remaining <= 50 ? `${data.remaining} left today` : '';
      const a = (Array.isArray(data.actions) ? data.actions : []).find(x => x && x.name === 'add_expense' && x.args);
      const amount = a && Number(a.args.amount);
      if (!a || !isFinite(amount) || amount <= 0) return { error: 'Couldn’t find an amount in that photo. Type it in.' };
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(a.args.day || '')) && a.args.day <= H.dayKey() ? a.args.day : null;
      return { amount: Math.round(amount * 100) / 100, category: String(a.args.category || 'other'), note: String(a.args.note || '').trim().slice(0, 200), day };
    } catch { return { error: 'Couldn’t reach Hustl AI. Check your connection and try again.' }; }
  }

  /* ---------------- Talking to it ---------------- */
  // Whether Hustl AI can answer now: 'ok', or why not (voicemode.js says so out loud).
  function ready() { return !session ? 'signin' : age === 'ask' ? 'age' : age === 'minor' ? 'minor' : !navigator.onLine ? 'offline' : 'ok'; }
  // opts.chat: answer in that chat (voice mode uses the main one); opts.voice: voice mode reads the answer itself.
  // → the answer ({ text, cards, error }), or { problem, text } when it can't be asked, or null.
  async function send(textIn, opts = {}) {
    const text = String(textIn ?? els.text.value).trim().slice(0, 2000);
    const pic = textIn == null ? photo : null;   // suggestion chips never carry the waiting photo
    if (textIn == null && !pic && window.HustlVoiceMode && window.HustlVoiceMode.wants(text)) { els.text.value = ''; grow(); window.HustlVoiceMode.open(); return null; }
    if (busy && opts.voice) return { error: true, text: 'Hold on, I’m still answering the last one.' };
    if ((!text && !pic) || busy) return null;
    const why = ready();
    if (why !== 'ok' && opts.voice) return { problem: why, error: true, text: { signin: 'Sign in first, and then I can do things for you.', age: 'Open the AI tab once to turn me on.', minor: 'Hustl AI is for people 18 and over.', offline: 'I need an internet connection to help.' }[why] };
    if (!session) { render(); return null; }
    if (age === 'ask' || age === 'minor') { render(); return null; }
    if (!navigator.onLine) { H.toast('Hustl AI needs an internet connection.'); return null; }
    if (opts.chat && opts.chat !== current && chats.some(c => c.id === opts.chat)) await pickChat(opts.chat);
    if (textIn == null) { els.text.value = ''; grow(); }
    if (pic) { photo = null; showAttach(); }
    const mine = current;   // the answer goes to this chat, even if another one is opened meanwhile
    log.push({ role: 'user', text, ...(pic ? { photo: pic.thumb } : {}), at: new Date().toISOString() });
    busy = true; waiting = mine; render({ scroll: true });
    let reply;
    try {
      const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ messages: history(), context: context(), ...(pic ? { image: { mime: 'image/jpeg', data: pic.data } } : {}),
          ...(opts.voice ? { voice: true } : {}), stream: true }),
      });
      // The answer arrives as it is written and shows up word by word (an older server just sends it whole)
      const streamed = /ndjson/.test(res.headers.get('content-type') || '');
      const data = streamed ? await readLines(res, t => { partial += t; showPartial(mine); if (opts.onText) opts.onText(t); }) : await res.json().catch(() => ({}));
      const status = streamed ? Number(data.status) || 502 : res.status;
      if (status === 403 && data.error === 'age') { await checkAge(); }
      if (status < 200 || status > 299) reply = { role: 'model', error: true, text: data.message || (status === 404 ? 'Hustl AI isn’t set up yet.' : 'Hustl AI had a problem. Please try again.') };
      else {
        const cards = [];
        for (const a of Array.isArray(data.actions) ? data.actions.slice(0, 10) : []) cards.push(await act(a));
        if (cards.some(c => c.ok)) H.render();
        const pending = cleanPending(data.pending);
        // No words with the actions (voice mode doesn't wait for them): say what was done, from the cards
        const said = cards.filter(c => c.ok).map(c => c.label.replace(/[^\p{L}\p{N}\p{M}\s.,:;'’“”"₹%()+-]/gu, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
        reply = { role: 'model', text: String(data.text || '').trim() || (said.length ? (opts.voice ? 'Done. ' + said.join('. ') + '.' : 'Done.') : cards.length ? 'Done.' : '…'), cards, ...(pending.length ? { pending } : {}) };
        if (typeof data.remaining === 'number') els.left.textContent = data.remaining <= 50 ? `${data.remaining} left today` : '';
      }
    } catch {
      reply = { role: 'model', error: true, text: 'Couldn’t reach Hustl AI. Check your connection and try again.' };
    }
    reply.at = new Date().toISOString();
    busy = false; partial = '';
    if (chats.some(c => c.id === mine)) { if (!logs.has(mine)) logs.set(mine, []); logs.get(mine).push(reply); await save(mine); }
    waiting = null;
    render({ scroll: mine === current });
    if (!opts.voice && !reply.error && mine === current && window.HustlSpeak && window.HustlSpeak.auto && !$('#screen-ai').hidden && !document.hidden) window.HustlSpeak.say(reply.text, reply.at);
    return reply;
  }

  // Reads a streamed answer: { t } lines go to onText as they come; the last line ({ done, status, … }) is the answer.
  async function readLines(res, onText) {
    let last = null, buf = '';
    const take = line => {
      if (!line.trim()) return;
      let o; try { o = JSON.parse(line); } catch { return; }
      if (o && o.done) last = o;
      else if (o && typeof o.t === 'string') { try { onText(o.t); } catch {} }
    };
    const reader = res.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let k;
      while ((k = buf.indexOf('\n')) >= 0) { take(buf.slice(0, k)); buf = buf.slice(k + 1); }
    }
    take(buf);
    return last || { status: 502, message: 'Hustl AI stopped answering. Please try again.' };
  }
  // The answer so far, in place of the "thinking" dots
  function showPartial(chatId) {
    if (chatId !== current) return;
    const li = els.log.querySelector('.ai-msg.typing');
    if (!li) return;
    if (!li.classList.contains('streaming')) { li.classList.add('streaming'); li.removeAttribute('aria-label'); li.replaceChildren(document.createElement('p')); }
    li.firstChild.textContent = partial;
    if (li.getBoundingClientRect().bottom > innerHeight - 40) li.scrollIntoView({ block: 'end' });
  }
  // Live voice (live.js): a one-use pass for a live conversation → { token, setup, minutes } | { problem } | { error, message }
  async function liveToken() {
    const why = ready();
    if (why !== 'ok') return { problem: why };
    try {
      const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ op: 'live', context: context() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403 && data.error === 'age') await checkAge();
      if (typeof data.remaining === 'number') els.left.textContent = data.remaining <= 50 ? `${data.remaining} left today` : '';
      if (!res.ok || !data.token) return { error: data.error || String(res.status), message: data.message || '' };
      return data;
    } catch { return { error: 'offline', message: 'Couldn’t reach Hustl AI.' }; }
  }
  // An action Hustl AI asked for in a live conversation → its card ({ ok, label })
  async function doAction(a) {
    const c = await act({ name: String(a && a.name || ''), args: a && a.args && typeof a.args === 'object' ? a.args : {} });
    if (c.ok) H.render();
    return c;
  }
  // One turn of a live conversation, kept in the main chat like a typed one
  async function addTurn(said, answer, cards = []) {
    said = String(said || '').trim().slice(0, 2000); answer = String(answer || '').trim().slice(0, 4000);
    if (!said && !answer && !cards.length) return;
    if (!logs.has('main')) logs.set('main', []);
    const l = logs.get('main'), at = new Date().toISOString();
    if (said) l.push({ role: 'user', text: said, at });
    l.push({ role: 'model', text: answer || (cards.length ? 'Done.' : '…'), cards, at });
    await save('main');
    if (current === 'main') render({ scroll: true });
  }

  // Wakes the "ai" server function (voice mode opening), so the first question doesn't wait for it to start.
  function warm() { if (cfg && cfg.SUPABASE_URL && navigator.onLine) fetch(cfg.SUPABASE_URL + '/functions/v1/ai', { method: 'OPTIONS' }).catch(() => {}); }

  /* ---------------- Connected apps: "Do it" / "Cancel" ---------------- */
  const chatOf = m => { for (const [id, l] of logs) if (l.includes(m)) return id; return null; };
  // Runs one waiting app action (the person tapped Do it, or said yes in voice mode). → the reply, or null
  async function confirmApp(m, i) {
    const p = m && m.pending && m.pending[i], where = chatOf(m);
    if (!p || p.status !== 'ask' || busy || !where) return null;
    if (!session) { render(); return null; }
    if (!navigator.onLine) { H.toast('Hustl AI needs an internet connection.'); return null; }
    p.status = 'running'; busy = true; waiting = where; render();
    let reply;
    try {
      const res = await fetch(cfg.SUPABASE_URL + '/functions/v1/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token },
        body: JSON.stringify({ confirm: { app: p.app, tool: p.tool, args: p.args }, messages: history(logs.get(where)), context: context() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { p.status = 'ask'; reply = { role: 'model', error: true, text: data.message || 'Hustl AI had a problem. Please try again.' }; }
      else { p.status = data.done ? 'done' : 'failed'; reply = { role: 'model', text: String(data.text || '').trim() || (data.done ? 'Done ✓' : 'That didn’t work.') }; }
      if (typeof data.remaining === 'number') els.left.textContent = data.remaining <= 50 ? `${data.remaining} left today` : '';
    } catch {
      p.status = 'ask';
      reply = { role: 'model', error: true, text: 'Couldn’t reach Hustl AI. Check your connection and try again.' };
    }
    reply.at = new Date().toISOString();
    busy = false; waiting = null;
    logs.get(where).push(reply);
    await save(where);
    render({ scroll: where === current });
    return reply;
  }
  async function cancelApp(m, i) {
    const p = m && m.pending && m.pending[i], where = chatOf(m);
    if (!p || p.status !== 'ask') return;
    p.status = 'cancelled';
    if (where) await save(where);
    render();
  }
  // "to: Asha · text: Running late" — what the app will get, as plain text.
  const argsText = a => Object.entries(a).slice(0, 8).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 160)).join('\n');

  /* ---------------- Drawing ---------------- */
  // Light formatting without HTML: **bold** and "- " / "* " bullets. Everything is set as text.
  function richText(el, text) {
    for (const [i, line] of String(text).split('\n').entries()) {
      if (i) el.appendChild(document.createElement('br'));
      const l = line.replace(/^\s*[-*]\s+/, '• ');
      l.split(/(\*\*[^*]+\*\*)/).forEach(seg => {
        if (/^\*\*[^*]+\*\*$/.test(seg)) { const b = document.createElement('b'); b.textContent = seg.slice(2, -2); el.appendChild(b); }
        else if (seg) el.appendChild(document.createTextNode(seg.replace(/\*\*/g, '')));
      });
    }
  }
  function bubble(m) {
    const li = document.createElement('li');
    li.className = 'ai-msg ' + (m.role === 'user' ? 'me' : 'bot') + (m.error ? ' error' : '');
    if (m.photo) {
      const img = document.createElement('img');
      img.className = 'ai-photo'; img.src = m.photo; img.alt = 'Your photo'; img.loading = 'lazy';
      img.addEventListener('click', () => viewPhoto(m.photo));
      li.appendChild(img);
      if (!m.text) li.classList.add('photo-only');
    }
    if (m.text || !m.photo) {
      const p = document.createElement('p');
      if (m.role === 'user') p.textContent = m.text; else richText(p, m.text);
      li.appendChild(p);
    }
    if (m.role === 'model' && !m.error && m.text) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ai-flag'; b.textContent = '⚑'; b.title = 'Report this answer'; b.setAttribute('aria-label', 'Report this answer');
      b.addEventListener('click', () => openFlag(m));
      const tools = document.createElement('div');
      tools.className = 'ai-tools';
      if (window.HustlSpeak && window.HustlSpeak.supported) {
        const s = document.createElement('button'), key = m.at || m.text, on = window.HustlSpeak.key === key;
        s.type = 'button'; s.className = 'ai-flag ai-say'; s.textContent = on ? '⏹' : '🔊'; s.title = on ? 'Stop reading' : 'Read aloud'; s.setAttribute('aria-label', s.title);
        s.addEventListener('click', () => window.HustlSpeak.say(m.text, key));
        tools.appendChild(s);
      }
      tools.appendChild(b);
      li.appendChild(tools);
    }
    for (const c of m.cards || []) {
      const card = document.createElement('div');
      card.className = 'ai-card' + (c.ok ? '' : ' fail') + (c.ok && c.search ? ' search' : '');
      if (c.ok && c.search) {
        const a = document.createElement('a');
        a.className = 'ai-search-link';
        a.href = 'https://www.google.com/search?q=' + encodeURIComponent(String(c.search).slice(0, 120));
        a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.textContent = '🔍 Search Google: ' + c.search;
        card.appendChild(a);
      } else card.textContent = c.ok ? c.label : '⚠ ' + c.label;
      if (c.ok && c.undo) {   // wrong amount read from a bill? one tap takes it back
        const list = c.undo.kind === 'income' ? H.state.incomes : H.state.expenses, e = list.find(x => x.id === c.undo.id), gone = !e || e.deleted;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ai-undo'; b.textContent = gone ? 'Removed' : 'Undo'; b.disabled = gone;
        b.addEventListener('click', async () => { await H.changeMoney(c.undo.kind, c.undo.id, { deleted: true }); render(); H.toast('Removed from Money'); });
        card.appendChild(b);
      }
      if (c.ok && c.deck) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ai-undo'; b.textContent = 'Study it';
        b.addEventListener('click', () => window.HustlStudy && window.HustlStudy.open(c.deck));
        card.appendChild(b);
      }
      if (c.ok && c.plan) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ai-undo'; b.textContent = 'Open the plan';
        b.addEventListener('click', () => window.HustlPlanner && window.HustlPlanner.open(c.plan));
        card.appendChild(b);
      }
      li.appendChild(card);
    }
    (m.pending || []).forEach((p, i) => {
      const card = document.createElement('div');
      card.className = 'ai-card app-ask';
      const what = document.createElement('b');
      what.textContent = `🔗 ${p.title} — ${p.app_name}`;
      const args = document.createElement('div');
      args.className = 'app-args'; args.textContent = argsText(p.args);
      card.append(what, args);
      if (p.status === 'ask') {
        const row = document.createElement('div'); row.className = 'row';
        const no = document.createElement('button'); no.type = 'button'; no.className = 'btn ghost small'; no.textContent = 'Cancel';
        no.addEventListener('click', () => cancelApp(m, i));
        const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn small'; yes.textContent = 'Do it'; yes.disabled = busy;
        yes.addEventListener('click', () => confirmApp(m, i));
        row.append(no, yes);
        card.appendChild(row);
      } else {
        const st = document.createElement('small');
        st.textContent = { running: 'Working on it…', done: '✓ Done', failed: '⚠ Didn’t work', cancelled: 'Cancelled' }[p.status] || '';
        card.appendChild(st);
      }
      li.appendChild(card);
    });
    return li;
  }
  let flagged = null;   // the answer being reported
  function openFlag(m) {
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    flagged = m; els.flagMsg.textContent = ''; els.flagForm.reset();
    els.flagText.textContent = m.text.slice(0, 200) + (m.text.length > 200 ? '…' : '');
    els.flagDlg.showModal();
  }
  async function sendFlag() {
    const reason = els.flagForm.elements.aiReason.value, m = flagged, i = m ? log.indexOf(m) : -1;
    if (!reason) { els.flagMsg.textContent = 'Choose what’s wrong.'; return; }
    if (!m) return;
    const q = log.slice(0, Math.max(0, i)).reverse().find(x => x.role === 'user'), btn = els.flagForm.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      const { data, error } = await window.HustlSync.client.rpc('ai_report', { p_question: q ? q.text : '', p_answer: m.text.slice(0, 4000), p_reason: reason });
      if (error) { els.flagMsg.textContent = 'That didn’t work. Please try again.'; return; }
      els.flagDlg.close();
      H.toast(data === false ? 'You’ve sent the most reports allowed for today.' : 'Report sent. Thank you.');
    } catch { els.flagMsg.textContent = 'Couldn’t reach the server. Please try again.'; }
    finally { btn.disabled = false; }
  }
  function render(opts = {}) {
    const signedIn = !!session;
    els.signedOut.hidden = signedIn;
    const gate = signedIn && (age === 'ask' || age === 'minor');
    els.age.hidden = !gate;
    els.ageForm.hidden = age !== 'ask'; els.ageNo.hidden = age !== 'minor';
    els.chat.hidden = !signedIn || gate;
    els.offline.hidden = navigator.onLine;
    if (!signedIn) return;
    drawChats(); drawSay();
    const items = log.map(bubble);
    if (!log.length) {
      const hi = document.createElement('li');
      hi.className = 'ai-msg bot hello';
      const p = document.createElement('p');
      p.textContent = current === 'main' ? 'Hi! I’m Hustl AI. I can plan your day, add tasks and daily tasks, set reminders with alarms, and tick things off. Tap 📷 to show me a photo. What do you need?'
        : `This is your ${chat().name} chat. It keeps its own conversation, apart from the others. What do you need?`;
      hi.appendChild(p);
      items.push(hi);
    }
    if (busy && waiting === current) {
      const t = document.createElement('li');
      t.className = 'ai-msg bot typing';
      if (partial) { t.classList.add('streaming'); const p = document.createElement('p'); p.textContent = partial; t.appendChild(p); }
      else { t.setAttribute('aria-label', 'Hustl AI is thinking'); t.innerHTML = '<span></span><span></span><span></span>'; }
      items.push(t);
    }
    els.log.replaceChildren(...items);
    els.suggest.hidden = log.length > 0 || busy;
    els.send.disabled = busy;
    els.camera.disabled = busy;
    if (opts.scroll) requestAnimationFrame(() => els.log.lastElementChild && els.log.lastElementChild.scrollIntoView({ block: 'end', behavior: 'smooth' }));
  }
  function grow() { els.text.style.height = 'auto'; els.text.style.height = Math.min(els.text.scrollHeight, 140) + 'px'; }

  /* ---------------- Boot ---------------- */
  /* ---------------- 18 and over (Google's terms) ---------------- */
  // Asked once per account. The server works out and keeps only yes or no, and refuses without a yes.
  async function checkAge() {
    if (!session) { age = 'unknown'; return; }
    const uid = session.user.id, sb = window.HustlSync && window.HustlSync.client;
    if ((await H.store.get('aiAdult:' + uid, false)) === true) age = 'adult';
    if (!sb || !navigator.onLine) return;
    try {
      const { data, error } = await sb.rpc('ai_age_get');
      if (!session || session.user.id !== uid) return;
      if (error) { if (age !== 'adult') age = 'unknown'; }
      else { age = data === 'adult' || data === 'minor' ? data : 'ask'; await H.store.set('aiAdult:' + uid, age === 'adult'); }
    } catch {}
    render();
  }
  async function answerAge(e) {
    e.preventDefault();
    const m = els.ageMonth.value, y = els.ageYear.value.trim();
    const now = new Date();
    if (!m || !/^\d{4}$/.test(y) || +y < 1900 || +y > now.getFullYear() || (+y === now.getFullYear() && +m > now.getMonth() + 1)) { els.ageMsg.textContent = 'Choose your month and year of birth.'; return; }
    if (!navigator.onLine) { els.ageMsg.textContent = 'You’re offline. Reconnect and try again.'; return; }
    const uid = session && session.user.id, btn = els.ageForm.querySelector('button');
    if (!uid || btn.disabled) return;
    btn.disabled = true;
    try {
      const { data, error } = await window.HustlSync.client.rpc('ai_age_set', { p_birth: `${y}-${m}` });
      if (error || !session || session.user.id !== uid) { els.ageMsg.textContent = 'That didn’t work. Please try again.'; return; }
      age = data === 'adult' ? 'adult' : 'minor';
      await H.store.set('aiAdult:' + uid, age === 'adult');
      els.ageForm.reset(); els.ageMsg.textContent = '';
      render();
    } catch { els.ageMsg.textContent = 'Couldn’t reach the server. Please try again.'; }
    finally { btn.disabled = false; }
  }

  async function onAuth(s) {
    const was = session && session.user.id;
    session = s || null;
    if (session && session.user.id === was) return;
    photo = null; showAttach();
    shareMoney = false; age = 'unknown';
    if (session) { const uid = session.user.id, on = (await H.store.get('aiMoney:' + uid, false)) === true; if (session && session.user.id === uid) shareMoney = on; }
    els.sharePanel.hidden = !session;
    els.share.checked = shareMoney;
    await load();
    await checkAge();
  }
  addEventListener('hustl:auth', e => { if (H) onAuth(e.detail.session); });

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.form.addEventListener('submit', e => { e.preventDefault(); send(); });
    els.text.addEventListener('input', grow);
    els.text.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); }
    });
    els.suggest.addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (!b) return; if (/ $/.test(b.dataset.say)) { els.text.value = b.dataset.say; grow(); els.text.focus(); els.text.setSelectionRange(els.text.value.length, els.text.value.length); } else send(b.dataset.say); });
    els.clear.addEventListener('click', async () => { log = []; logs.set(current, log); await save(); render(); H.toast(`${chat().name} chat cleared`); });
    els.chatForm.addEventListener('submit', e => { e.preventDefault(); saveChatDlg(); });
    els.chatCancel.addEventListener('click', () => els.chatDlg.close());
    els.chatDelete.addEventListener('click', deleteChat);
    els.flagForm.addEventListener('submit', e => { e.preventDefault(); sendFlag(); });
    els.flagCancel.addEventListener('click', () => els.flagDlg.close());
    // Phones offer "Take photo" or the gallery here; computers open a file picker.
    els.camera.setAttribute('aria-haspopup', 'menu');
    els.camera.addEventListener('click', e => {
      e.stopPropagation();
      if (busy) return;
      billPick = false;
      if (!canLive()) { els.photoInput.value = ''; els.photoInput.click(); return; }   // no live camera here: just the picker
      menu(els.camMenu.hidden);
    });
    els.camLive.addEventListener('click', () => openLens());
    els.camPick.addEventListener('click', () => { menu(false); billPick = false; els.photoInput.value = ''; els.photoInput.click(); });
    document.addEventListener('click', e => { if (!els.camMenu.hidden && !els.camMenu.contains(e.target)) menu(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !els.camMenu.hidden) { menu(false); els.camera.focus(); } });
    els.lensSnap.addEventListener('click', snapLens);
    els.lensClose.addEventListener('click', () => els.lens.close());
    els.lens.addEventListener('close', () => { stopLens(); shot = null; });
    els.lensFlip.addEventListener('click', () => { facing = facing === 'environment' ? 'user' : 'environment'; startLens(); });
    els.lensRetake.addEventListener('click', () => { shot = null; lensState(false); startLens(); });
    els.lensGallery.addEventListener('click', () => { billPick = billMode; els.lens.close(); els.photoInput.value = ''; els.photoInput.click(); });
    els.lensAsk.addEventListener('click', () => useShot(() => els.text.focus({ preventScroll: true })));
    els.lensSearch.addEventListener('click', () => useShot(() => {
      if (billMode) { sendBill(); return; }
      if (!els.text.value.trim()) els.text.value = 'What is this? Search it for me.';
      send();
    }));
    els.photoInput.addEventListener('change', async () => {
      const bill = billPick; billPick = false;
      await usePhoto(els.photoInput.files && els.photoInput.files[0]);
      if (bill && photo) sendBill();
    });
    els.ageForm.addEventListener('submit', answerAge);
    addEventListener('online', () => { if (session && age !== 'adult') checkAge(); });
    els.share.addEventListener('change', async () => {
      if (!session) return;
      shareMoney = els.share.checked;
      await H.store.set('aiMoney:' + session.user.id, shareMoney);
      H.toast(shareMoney ? 'Hustl AI can now see your Money' : 'Hustl AI can’t see your Money any more');
    });
    els.attachRemove.addEventListener('click', () => { photo = null; showAttach(); });
    els.goSignIn.addEventListener('click', () => { H.showScreen('settings'); setTimeout(() => $('#accountPanel').scrollIntoView({ block: 'start' }), 50); });
    addEventListener('online', () => render());
    addEventListener('offline', () => render());
    H.on((type, detail) => { if (type === 'screen' && detail === 'ai') render({ scroll: true }); });
    await onAuth(window.HustlSync && window.HustlSync.session);
  }

  addEventListener('hustl:speak', () => { if (H && !$('#screen-ai').hidden) render(); });
  window.HustlAI = { studyPhoto, send, ready, warm, liveToken, doAction, addTurn, confirmApp, cancelApp, usePhoto, openLens, scanBill, readBill, pickChat, get log() { return log; }, get logs() { return chats.map(c => ({ ...c, log: logs.get(c.id) || [] })); }, get photo() { return photo; } };
  init();
})();
