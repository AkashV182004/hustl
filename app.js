/* Hustl — core app: local storage, tasks, streak, UI. Works with no network and no account. */
(() => {
  'use strict';

  const APP_VERSION = '2.28.0';
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---------------- Utilities ---------------- */
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
        return (c === 'x' ? r : (r & 3) | 8).toString(16);
      }));
  const nowISO = () => new Date().toISOString();
  const pad = n => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const escapeHTML = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------------- Storage: IndexedDB with localStorage fallback ---------------- */
  const store = (() => {
    let db = null, wiped = false;
    const LS = 'hustl:';
    const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const lsGet = (k, d) => { try { const v = localStorage.getItem(LS + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
    const lsSet = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch {} };

    async function init() {
      if (!('indexedDB' in window)) return;
      try {
        db = await new Promise((res, rej) => {
          const r = indexedDB.open('hustl', 1);
          r.onupgradeneeded = () => {
            const d = r.result;
            if (!d.objectStoreNames.contains('tasks')) d.createObjectStore('tasks', { keyPath: 'id' });
            if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
            if (!d.objectStoreNames.contains('messages')) d.createObjectStore('messages', { keyPath: 'id' });
          };
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
          r.onblocked = () => rej(new Error('blocked'));
        });
      } catch (e) { db = null; }
    }
    const os = (name, mode = 'readonly') => db.transaction(name, mode).objectStore(name);

    return {
      init,
      get usingIDB() { return !!db; },
      async allTasks() {
        if (db) return req(os('tasks').getAll());
        return Object.values(lsGet('tasks', {}));
      },
      async putTasks(list) {
        if (!list.length || wiped) return;
        if (db) {
          const tx = db.transaction('tasks', 'readwrite');
          list.forEach(t => tx.objectStore('tasks').put(t));
          return new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        }
        const all = lsGet('tasks', {}); list.forEach(t => { all[t.id] = t; }); lsSet('tasks', all);
      },
      async replaceTasks(list) {
        if (wiped) return;
        if (db) {
          const tx = db.transaction('tasks', 'readwrite'), s = tx.objectStore('tasks');
          s.clear(); list.forEach(t => s.put(t));
          return new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        }
        lsSet('tasks', Object.fromEntries(list.map(t => [t.id, t])));
      },
      async get(key, fallback) {
        if (db) { const v = await req(os('kv').get(key)); return v === undefined ? fallback : v; }
        return lsGet('kv:' + key, fallback);
      },
      async set(key, val) {
        if (wiped) return;
        if (db) return req(os('kv', 'readwrite').put(val, key));
        lsSet('kv:' + key, val);
      },
      // raw access for sync/chat modules
      os: name => (db ? os(name, 'readwrite') : null),
      // Deleting the account: forget everything on this device, and ignore late writes until the page reloads.
      async wipe() {
        wiped = true;
        if (db) {
          const tx = db.transaction(['tasks', 'kv', 'messages'], 'readwrite');
          ['tasks', 'kv', 'messages'].forEach(n => tx.objectStore(n).clear());
          await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        }
        try { Object.keys(localStorage).filter(k => k.startsWith('hustl')).forEach(k => localStorage.removeItem(k)); } catch {}
      },
    };
  })();

  /* ---------------- State ---------------- */
  const state = {
    tasks: [],          // includes soft-deleted
    log: {},            // { 'YYYY-MM-DD': count }
    settings: { theme: 'auto', sound: false },
    filter: 'active',
    notes: { notes: { body: '', updated_at: null }, reminders: { body: '', updated_at: null } },  // Daily Track text boxes
    alarms: [],         // Important Reminders with a date & time: { id, text, due_at, done_at, deleted, updated_at }
    expenses: [],       // Money tab: { id, amount, category, note, spent_on: 'YYYY-MM-DD', deleted, updated_at }
    incomes: [],        // money that came in: the same shape as expenses
    repeats: [],        // entries that repeat: { id, kind: 'expense' | 'income', amount, category, note, every, starts_on, deleted, updated_at }
    budget: { monthly: 0, updated_at: null },   // monthly spending budget (0 = none); cats: { food: 5000 } per category
    goals: [],          // savings goals: { id, name, target, due_on, deleted, updated_at }
    goalMoves: [],      // money put into a goal or taken out: { id, goal_id, amount (+/-), moved_on, deleted, updated_at }
    decks: [],          // study sets: { id, title, cards, deleted, updated_at } (study.js)
    plans: [],          // day plans: { day: 'YYYY-MM-DD', blocks, updated_at } (planner.js)
    templates: [],      // reusable checklists: { id, name, items: [text], deleted, updated_at } (templates.js)
    countdowns: [],     // days to look forward to: { id, title, on_day, deck, warn, tz, deleted, updated_at } (countdowns.js)
  };
  const PRIORITY_MAX = 6;   // Top Priorities has six lines
  const NOTE_KINDS = ['notes', 'reminders'];
  const listeners = new Set();
  const emit = (type, detail) => listeners.forEach(fn => { try { fn(type, detail); } catch (e) { console.error(e); } });

  const visibleTasks = () => state.tasks.filter(t => !t.deleted);

  /* ---------------- Which day a task belongs to ---------------- */
  // A repeating task (daily) has either every day, or chosen weekdays as a bit mask (1 = Sunday … 64 = Saturday).
  // Any other task belongs to one day: today, or a later one (planned ahead).
  const cleanMask = m => { m = Number(m) | 0; return m > 0 && m < 127 ? m : null; };   // none or all seven = every day
  const maskHas = (m, d) => !!(m & (1 << d.getDay()));
  const isToday = (t, d = new Date()) => (t.daily ? !t.weekdays || maskHas(t.weekdays, d) : !t.day || t.day === dayKey(d));
  const isLater = t => !t.deleted && !isToday(t) && (t.daily || t.day > dayKey());
  const isLeftover = t => !t.deleted && !t.daily && !t.done_at && !!t.day && t.day < dayKey();   // not finished on its day
  const todayTasks = () => visibleTasks().filter(t => isToday(t));
  const leftovers = () => state.tasks.filter(isLeftover).sort((a, b) => a.day.localeCompare(b.day));
  /** The next day a task is due after today, as YYYY-MM-DD. */
  function nextDay(t) {
    if (!t.daily) return t.day;
    for (let i = 1; i <= 7; i++) { const d = addDays(new Date(), i); if (isToday(t, d)) return dayKey(d); }
    return dayKey(addDays(new Date(), 1));
  }
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];   // Monday first
  const dayName = (n, style = 'short') => new Intl.DateTimeFormat(undefined, { weekday: style }).format(new Date(2026, 1, 1 + n));   // 1 Feb 2026 is a Sunday
  const maskText = m => DAY_ORDER.filter(n => m & (1 << n)).map(n => dayName(n)).join(', ');
  function dayText(key) {
    if (key === dayKey()) return 'Today';
    if (key === dayKey(addDays(new Date(), 1))) return 'Tomorrow';
    const d = parseDay(key), opts = { weekday: 'short', day: 'numeric', month: 'short' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return new Intl.DateTimeFormat(undefined, opts).format(d);
  }
  const cleanDay = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(parseDay(v)) && dayKey(parseDay(v)) === v ? v : null);
  // Newest first, unless the person has moved a task (pos). Smaller = higher.
  const order = t => (t.pos ?? -Date.parse(t.created_at) / 1000);
  const sortTasks = () => state.tasks.sort((a, b) => order(a) - order(b) || (b.created_at > a.created_at ? 1 : b.created_at < a.created_at ? -1 : 0));

  /* ---------------- Steps and tags ---------------- */
  const STEP_MAX = 20, STEP_LEN = 100;
  const shortId = () => uuid().replace(/-/g, '').slice(0, 8);
  // A step: { id, t: words, d: the day it was ticked, or null }.
  const cleanSteps = v => (Array.isArray(v) ? v : []).filter(s => s && typeof s.t === 'string' && s.t.trim()).slice(0, STEP_MAX)
    .map(s => ({ id: typeof s.id === 'string' && s.id ? s.id.slice(0, 12) : shortId(), t: s.t.trim().replace(/\s+/g, ' ').slice(0, STEP_LEN), d: /^\d{4}-\d{2}-\d{2}$/.test(s.d) ? s.d : null }));
  const cleanPhotos = v => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && /^[0-9a-f]{8}$/.test(x)).slice(0, 3);   // photo ids (photos.js)
  // A daily task's habit: { from: the day counting started, days: the days it was ticked } (the last HABIT_KEEP of them).
  const HABIT_KEEP = 370;
  function cleanHabit(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const ok = k => typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k);
    const days = [...new Set((Array.isArray(v.days) ? v.days : []).filter(ok))].sort().slice(-HABIT_KEEP);
    const from = ok(v.from) ? v.from : days[0];
    return from ? { from: days[0] && days[0] < from ? days[0] : from, days } : null;
  }
  const stepDone = (t, s) => !!s.d && (!t.daily || s.d === dayKey());   // a repeating task's steps start again each day
  const stepCount = t => { const l = t.subtasks || []; return { done: l.filter(s => stepDone(t, s)).length, all: l.length }; };
  const TAGS = { Study: '#3f6aa0', Work: '#a8507a', Home: '#66753a', Health: '#b4442a', Personal: '#6a5aa8' };
  const TAG_COLORS = ['#2f7470', '#8a5a1f', '#8c3f5f', '#4a6a2f', '#5b4b9a', '#a0522d', '#2f5f8a', '#7a4a7a'];
  const tagColor = t => TAGS[t] || TAG_COLORS[[...t.toLowerCase()].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7) % TAG_COLORS.length];
  const cleanNum = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Math.abs(v) < 1e15 ? Number(v) : null);
  // One spelling per tag: "study" and "Study" are the same.
  function cleanTag(v) {
    const s = [...String(v ?? '').replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').trim().replace(/\s+/g, ' ')].slice(0, 20).join('').slice(0, 20).trim();
    if (!s) return null;
    const known = [...Object.keys(TAGS), ...state.tasks.filter(t => !t.deleted && t.tag).map(t => t.tag)].find(k => k.toLowerCase() === s.toLowerCase());
    return known || s[0].toUpperCase() + s.slice(1);
  }
  // "Read chapter 3 #study" → the words and the tag.
  function splitTag(text) {
    const m = String(text).match(/^(.*\S)\s+#(\p{L}[\p{L}\p{N}\p{M}_-]{0,19})\s*$/u);
    return m ? { text: m[1], tag: cleanTag(m[2]) } : { text, tag: null };
  }
  const usedTags = () => [...new Set(state.tasks.filter(t => !t.deleted && t.tag).map(t => t.tag))].sort((a, b) => a.localeCompare(b));

  /* ---------------- Streak math ---------------- */
  function currentStreak(log, now = new Date()) {
    let d = new Date(now);
    if (!(log[dayKey(d)] > 0)) d = addDays(d, -1);
    let n = 0;
    while (log[dayKey(d)] > 0) { n++; d = addDays(d, -1); }
    return n;
  }
  function bestStreak(log) {
    const days = Object.keys(log).filter(k => log[k] > 0).sort();
    let best = 0, run = 0, prev = null;
    for (const k of days) {
      run = prev && dayKey(addDays(parseDay(prev), 1)) === k ? run + 1 : 1;
      best = Math.max(best, run); prev = k;
    }
    return best;
  }
  function streakInfo(now = new Date()) {
    const streak = currentStreak(state.log, now);
    const best = Math.max(bestStreak(state.log), streak);
    const doneToday = (state.log[dayKey(now)] || 0) > 0;
    const status = streak > 0 ? (doneToday ? 'active' : 'at-risk') : 'lost';
    const midnight = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1);
    const hoursLeft = Math.max(1, Math.ceil((midnight - now) / 3600000));
    return { streak, best, status, hoursLeft, hadStreak: bestStreak(state.log) > 0 };
  }

  /* ---------------- Mutations (save locally first, always) ---------------- */
  async function saveLog() { await store.set('log', state.log); }

  // A daily task comes back unticked every day: it only counts as done on the day it was ticked.
  const isDone = t => !!t.done_at && (!t.daily || dayKey(new Date(t.done_at)) === dayKey());
  const openPriorities = () => todayTasks().filter(t => t.priority && !isDone(t)).length;

  async function addTask(text, { priority = false, daily = false, day = null, weekdays = null, tag = null, steps = null, id = null, photos = null } = {}) {
    if (id) { const had = state.tasks.find(x => x.id === id); if (had) return had; }   // a task from a friend keeps its id
    text = String(text || '').trim().slice(0, 500);
    if (!text) return null;
    const mask = cleanMask(weekdays);
    if (mask) daily = true;
    day = cleanDay(day);
    if (!day || day < dayKey()) day = dayKey();
    const ts = nowISO();
    const t = { id: id || uuid(), text, created_at: ts, done_at: null, updated_at: ts, deleted: false, priority: !!priority,
      daily: !!daily, day: daily ? null : day, weekdays: daily ? mask : null, subtasks: cleanSteps(steps), pos: null, tag: cleanTag(tag), photos: cleanPhotos(photos),
      habit: daily ? { from: dayKey(), days: [] } : null };
    state.tasks.unshift(t);
    sortTasks();
    await store.putTasks([t]);
    emit('tasks', [t]);
    return t;
  }

  // Fix a task's words, or change when it is: one day, every day, or chosen weekdays.
  async function editTask(id, { text, daily, day, weekdays, steps, tag }) {
    const t = state.tasks.find(x => x.id === id && !x.deleted);
    if (!t) return { error: 'That task is gone.' };
    text = String(text || '').trim().slice(0, 500);
    if (!text) return { error: 'Write something, or close this and tap ✕ to remove the task.' };
    if (daily !== undefined) {
      if (daily) {
        if (!isDone(t)) t.done_at = null;        // a daily task ticked on an earlier day isn't done today
        t.daily = true; t.day = null; t.weekdays = cleanMask(weekdays);
        if (!t.habit) t.habit = { from: dayKey(), days: isDone(t) ? [dayKey()] : [] };
      } else {
        const d = day === undefined || day === null ? (t.daily ? dayKey() : t.day || dayKey()) : cleanDay(day);
        if (!d) return { error: 'Pick a date.' };
        if (d < dayKey() && d !== t.day) return { error: 'Pick today or a later date.' };
        if (!isDone(t) || d > dayKey()) t.done_at = null;
        t.daily = false; t.day = d; t.weekdays = null;
      }
    }
    if (steps !== undefined) t.subtasks = cleanSteps(steps);
    if (tag !== undefined) t.tag = cleanTag(tag);
    t.text = text; t.updated_at = nowISO();
    await store.putTasks([t]);
    emit('tasks', [t]);
    return { task: t };
  }

  // Photos on a task change at once (not with Save): the files themselves are kept by photos.js.
  async function setTaskPhotos(id, photos) {
    const t = state.tasks.find(x => x.id === id && !x.deleted);
    if (!t) return null;
    t.photos = cleanPhotos(photos); t.updated_at = nowISO();
    await store.putTasks([t]);
    emit('tasks', [t]);
    return t;
  }

  async function toggleStep(id, stepId) {
    const t = state.tasks.find(x => x.id === id && !x.deleted), s = t && (t.subtasks || []).find(x => x.id === stepId);
    if (!s) return null;
    s.d = stepDone(t, s) ? null : dayKey();
    t.updated_at = nowISO();
    await store.putTasks([t]);
    emit('tasks', [t]);
    return { task: t, step: s };
  }

  // Put a task between two others of its list (either may be missing: the top or the end).
  async function moveTask(id, afterId, beforeId) {
    const t = state.tasks.find(x => x.id === id), a = state.tasks.find(x => x.id === afterId), b = state.tasks.find(x => x.id === beforeId);
    if (!t || (!a && !b)) return null;
    const changed = [t], now = -Date.now() / 1000;
    let lo = a ? order(a) : null, hi = b ? order(b) : null;
    if (lo !== null && hi !== null && hi - lo < 1e-6) {   // no room left between them: spread the list out again
      const list = state.tasks.filter(x => !x.deleted && x.id !== id);
      list.forEach((x, i) => { x.pos = order(list[0]) + i; x.updated_at = nowISO(); if (!changed.includes(x)) changed.push(x); });
      lo = order(a); hi = order(b);
    }
    t.pos = lo === null ? (hi > now ? (hi + now) / 2 : hi - .5) : hi === null ? lo + 1 : (lo + hi) / 2;   // the top stays below anything added later
    t.updated_at = nowISO();
    sortTasks();
    await store.putTasks(changed);
    emit('tasks', changed);
    return { task: t };
  }

  // Unfinished tasks from earlier days: move the chosen ones to today, clear the others.
  async function carryOver(moveIds) {
    const move = new Set(moveIds), ts = nowISO(), today = dayKey();
    const list = leftovers();
    list.forEach(t => { if (move.has(t.id)) t.day = today; else t.deleted = true; t.updated_at = ts; });
    await store.putTasks(list);
    if (list.length) emit('tasks', list);
    return list.filter(t => !t.deleted).length;
  }

  async function toggleTask(id) {
    const t = state.tasks.find(x => x.id === id);
    if (!t) return null;
    const before = currentStreak(state.log);
    const ts = nowISO();
    if (!isDone(t)) {
      t.done_at = ts;
      if (!t.daily && t.day > dayKey()) t.day = dayKey();   // planned for later, done today
      const k = dayKey();
      state.log[k] = (state.log[k] || 0) + 1;
      if (t.daily) { const h = cleanHabit(t.habit) || { from: k, days: [] }; h.days.push(k); t.habit = cleanHabit(h); }
    } else {
      const k = dayKey(new Date(t.done_at));
      state.log[k] = Math.max(0, (state.log[k] || 0) - 1);
      if (!state.log[k]) delete state.log[k];
      if (t.habit) t.habit = cleanHabit({ ...t.habit, days: (t.habit.days || []).filter(d => d !== k) });
      t.done_at = null;
    }
    t.updated_at = ts;
    await Promise.all([store.putTasks([t]), saveLog()]);
    emit('tasks', [t]); emit('log', state.log);
    return { task: t, streakUp: currentStreak(state.log) > before };
  }

  // Move a task onto (or off) the Top Priorities list. Returns { full: true } when all six lines are taken.
  async function togglePriority(id) {
    const t = state.tasks.find(x => x.id === id);
    if (!t) return null;
    if (!t.priority && !isDone(t) && openPriorities() >= PRIORITY_MAX) return { full: true };
    t.priority = !t.priority; t.updated_at = nowISO();
    await store.putTasks([t]);
    emit('tasks', [t]);
    return { task: t };
  }

  // Notes & Ideas / Important Reminders: saved on the device at once, synced like tasks (last write wins).
  async function setNote(kind, body) {
    if (!NOTE_KINDS.includes(kind)) return;
    body = String(body || '').slice(0, 5000);
    if (state.notes[kind].body === body) return;
    state.notes[kind] = { body, updated_at: nowISO() };
    await store.set('notes', state.notes);
    emit('notes', kind);
  }

  async function mergeNotes(rows = []) {
    let changed = false;
    for (const r of rows) {
      if (!r || !NOTE_KINDS.includes(r.kind) || typeof r.body !== 'string' || !r.updated_at) continue;
      const at = new Date(r.updated_at).toISOString(), local = state.notes[r.kind];
      if (!local.updated_at || at > local.updated_at) {
        if (r.kind === 'reminders' && Date.now() - Date.parse(at) < RECENT_MS) {
          const had = new Set(local.body.split('\n').map(l => l.trim()));
          const added = r.body.split('\n').map(l => l.trim()).filter(l => l && !had.has(l));
          if (added.length) notifyAdded('📝 Important Reminders', added.slice(0, 3).join('\n'), 'reminders-text', `📝 Added to Important Reminders: ${added[0]}`);
        }
        state.notes[r.kind] = { body: r.body.slice(0, 5000), updated_at: at }; changed = true;
      }
    }
    if (changed) { await store.set('notes', state.notes); renderNotes(); }
    return changed;
  }

  /* ---------------- Alarms: Important Reminders with a date & time ---------------- */
  // They ring on every device where Hustl is open (or running in the background): a chime, a vibration,
  // a pop-up with Snooze / Done, and a system notification when allowed. Dismissing one syncs, so the
  // other devices stop too. (A closed web app can't ring without a push server.)
  const ALARM_MAX = 30, SNOOZE_MIN = 10, MISSED_MS = 24 * 3600 * 1000;
  const liveAlarms = () => state.alarms.filter(a => !a.deleted);
  const ringKey = a => a.id + '@' + a.due_at;        // a snoozed alarm gets a new due time, so it can ring again
  let rung = new Set(), alarmTimer = null, ringing = null;
  const alarmQueue = [];
  const saveAlarms = () => store.set('alarms', state.alarms);
  const saveRung = () => store.set('alarmsRung', [...rung].slice(-300));

  function checkAlarm(text, due) {
    text = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const at = due instanceof Date ? due : new Date(due);
    if (!text) return { error: 'What should we remind you about?' };
    if (isNaN(at)) return { error: 'Pick a date and time.' };
    if (at.getTime() < Date.now() - 30 * 1000) return { error: 'That time has already passed. Pick a time in the future.' };
    return { text, at };
  }
  /* ---- Repeating reminders ---- */
  // due_at is the next time it rings. Every time follows from the first one (starts_at), by the clock in its time zone (tz):
  // every day, on chosen weekdays (a mask, 1 = Sunday … 64 = Saturday), every month or every year. The same rules run on the
  // server (alarm_latest in supabase.sql) for phones that are closed.
  const REPEATS = ['day', 'week', 'month', 'year'];
  const myTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const wallFmt = new Map();
  function wall(ms, tz) {   // the clock there: { y, m, d, h, i, s }
    if (!wallFmt.has(tz)) wallFmt.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
    const p = Object.fromEntries(wallFmt.get(tz).formatToParts(new Date(ms)).map(x => [x.type, Number(x.value)]));
    return { y: p.year, m: p.month, d: p.day, h: p.hour, i: p.minute, s: p.second };
  }
  function fromWall(y, m, d, w, tz) {   // a clock time there → the moment
    const want = Date.UTC(y, m - 1, d, w.h, w.i, w.s);
    let t = want;
    for (let k = 0; k < 2; k++) { const c = wall(t, tz); t += want - Date.UTC(c.y, c.m - 1, c.d, c.h, c.i, c.s); }
    return t;
  }
  function nthTime(a, n, s) {   // the nth month or year; the 31st becomes the last day of a shorter month
    const first = new Date(Date.UTC(s.y, s.m - 1 + (a.repeat === 'year' ? 12 * n : n), 1));
    const y = first.getUTCFullYear(), m = first.getUTCMonth() + 1, last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return fromWall(y, m, Math.min(s.d, last), s, a.tz);
  }
  function repeatTime(a, at, dir) {   // dir -1: the latest time up to `at`; 1: the first time after it
    if (!a.repeat || !a.starts_at) return null;
    const tz = a.tz || myTz(), x = { ...a, tz }, start = Date.parse(a.starts_at), s = wall(start, tz);
    if (dir > 0 && start > at) return (a.repeat !== 'week' || !a.weekdays || a.weekdays & (1 << new Date(Date.UTC(s.y, s.m - 1, s.d)).getUTCDay())) ? start : repeatTime(a, start, 1);
    if (dir < 0 && start > at) return null;
    if (a.repeat === 'day' || a.repeat === 'week') {
      const n = wall(at, tz);
      for (let k = 0; k <= 8; k++) {
        const d = new Date(Date.UTC(n.y, n.m - 1, n.d + dir * k));
        if (a.repeat === 'week' && a.weekdays && !(a.weekdays & (1 << d.getUTCDay()))) continue;
        const t = fromWall(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), s, tz);
        if (t >= start && (dir > 0 ? t > at : t <= at)) return t;
      }
      return null;
    }
    const n = wall(at, tz), base = a.repeat === 'year' ? n.y - s.y : (n.y - s.y) * 12 + n.m - s.m;
    const near = [base - 1, base, base + 1].filter(k => k >= 0).map(k => nthTime(x, k, s));
    return dir > 0 ? near.find(t => t > at) ?? null : near.filter(t => t <= at).pop() ?? null;
  }
  function repeatText(a) {
    if (!a.repeat) return '';
    if (a.repeat === 'week') return a.weekdays === 127 ? 'every day' : a.weekdays === 62 ? 'Mon–Fri' : a.weekdays ? 'every ' + maskText(a.weekdays) : 'every week';
    return 'every ' + a.repeat;
  }
  const mask7 = m => { m = Number(m) | 0; return m > 0 && m < 128 ? m : null; };
  // { repeat, weekdays } as chosen → the fields to save, with the first time.
  function repeatFields({ repeat, weekdays } = {}, at) {
    if (!REPEATS.includes(repeat)) return { repeat: null, weekdays: null, starts_at: null, tz: null };
    const f = { repeat, weekdays: repeat === 'week' ? mask7(weekdays) || (1 << at.getDay()) : null, starts_at: at.toISOString(), tz: myTz() };
    const first = repeatTime(f, at.getTime() - 1, 1);
    return first ? { ...f, starts_at: new Date(first).toISOString() } : f;
  }
  // A repeating reminder nobody dismissed moves on to its newest time (and one an older version ticked off comes back).
  // Only this device's copy moves: it isn't an edit (updated_at stays), so it can never undo what another device did since.
  // The server moves the shared one.
  function advanceAlarms() {
    const now = Date.now(), moved = [];
    for (const a of state.alarms) {
      if (!a.repeat || a.deleted) continue;
      const t = a.done_at ? repeatTime(a, Math.max(Date.parse(a.done_at), Date.parse(a.due_at)), 1) : repeatTime(a, now, -1);
      if (t === null || (!a.done_at && t <= Date.parse(a.due_at))) continue;
      a.due_at = new Date(t).toISOString(); a.done_at = null;
      moved.push(a);
    }
    if (moved.length) saveAlarms();
  }

  async function addAlarm(textIn, due, rep = {}, { quiet = false } = {}) {
    const c = checkAlarm(textIn, due);
    if (c.error) return c;
    const { text } = c, again = repeatFields(rep, c.at), at = again.starts_at ? new Date(again.starts_at) : c.at;
    if (liveAlarms().filter(a => !a.done_at).length >= ALARM_MAX) return { error: `You can have up to ${ALARM_MAX} alarms set.` };
    const ts = nowISO();
    const a = { id: uuid(), text, due_at: at.toISOString(), done_at: null, deleted: false, updated_at: ts, ...(quiet ? {} : { announce: true }), ...again };
    state.alarms.push(a);
    await saveAlarms();
    emit('alarms', [a]);
    renderAlarms(); scheduleAlarms();
    if (!quiet) notifyAdded('⏰ Reminder set', `${a.text}\n${fmtAlarmTime(a.due_at)}`, 'alarm-set-' + a.id);
    return { alarm: a };
  }

  async function changeAlarm(id, changes) {
    const a = state.alarms.find(x => x.id === id);
    if (!a) return null;
    Object.assign(a, changes, { updated_at: nowISO() });
    await saveAlarms();
    emit('alarms', [a]);
    renderAlarms(); scheduleAlarms();
    return a;
  }
  // Change a reminder's text and time. A finished one comes back when it gets a new time.
  async function editAlarm(id, textIn, due, rep) {
    const a = state.alarms.find(x => x.id === id && !x.deleted);
    if (!a) return { error: 'That reminder is gone.' };
    const at = due instanceof Date ? due : new Date(due);
    const sameTime = !isNaN(at) && Math.floor(at / 60000) === Math.floor(Date.parse(a.due_at) / 60000);   // the box has no seconds
    const c = checkAlarm(textIn, sameTime ? new Date(Math.max(Date.now(), Date.parse(a.due_at))) : at);   // only fixing the words of an old one is fine
    if (c.error) return c;
    const sameRepeat = !rep || ((rep.repeat || null) === (a.repeat || null) && (rep.repeat !== 'week' || mask7(rep.weekdays) === (a.weekdays || null)));
    if (!sameTime && a.done_at && liveAlarms().filter(x => !x.done_at).length >= ALARM_MAX) return { error: `You can have up to ${ALARM_MAX} alarms set.` };
    if (sameTime && sameRepeat) return { alarm: await changeAlarm(id, { text: c.text }) };
    const base = sameTime ? new Date(a.due_at) : c.at;
    const again = repeatFields(rep || { repeat: a.repeat, weekdays: a.weekdays }, base);
    let next = again.starts_at ? Date.parse(again.starts_at) : base.getTime();
    if (again.repeat && next < Date.now() - 30000) next = repeatTime(again, Date.now(), 1) || next;
    return { alarm: await changeAlarm(id, { text: c.text, due_at: new Date(next).toISOString(), ...again, ...(sameTime && !again.repeat ? {} : { done_at: null }) }) };
  }
  // Done: a repeating one waits for its next time.
  const completeAlarm = id => {
    const a = state.alarms.find(x => x.id === id), next = a && a.repeat ? repeatTime(a, Math.max(Date.now(), Date.parse(a.starts_at) - 1), 1) : null;
    return changeAlarm(id, next ? { done_at: null, due_at: new Date(next).toISOString() } : { done_at: nowISO() });
  };
  const deleteAlarm = id => changeAlarm(id, { deleted: true });
  // Removes a reminder, and its pop-up if it is ringing right now.
  const dropAlarm = async id => { if (ringing === id) closeAlarm(); return changeAlarm(id, { deleted: true }); };
  const snoozeAlarm = (id, minutes = SNOOZE_MIN) => changeAlarm(id, { done_at: null, due_at: new Date(Date.now() + minutes * 60000).toISOString() });

  // Rows that came from the server get `synced` = their updated_at; a row whose synced differs still has to be uploaded.
  const markSynced = (local, at) => { if (local.updated_at !== at || local.synced === at) return false; local.synced = at; return true; };

  /** Alarms from the server (or a backup): last write wins by updated_at. */
  async function mergeAlarms(rows = [], { server = false } = {}) {
    const byId = new Map(state.alarms.map(a => [a.id, a]));
    let changed = false, marked = false;
    const arrived = [];
    for (const r of rows) {
      if (!r || typeof r.id !== 'string' || typeof r.text !== 'string' || !r.due_at || !r.updated_at) continue;
      const clean = { id: r.id, text: r.text.slice(0, 200), due_at: new Date(r.due_at).toISOString(), done_at: r.done_at ? new Date(r.done_at).toISOString() : null,
        deleted: !!r.deleted, updated_at: new Date(r.updated_at).toISOString() };
      if (r.repeat !== undefined) {   // a database or backup from before repeating reminders has none of these
        const good = REPEATS.includes(r.repeat) && !!r.starts_at && !isNaN(Date.parse(r.starts_at));
        let tz = good ? String(r.tz || '') : null;
        if (good) { try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { tz = myTz(); } }
        Object.assign(clean, { repeat: good ? r.repeat : null, weekdays: good ? mask7(r.weekdays) : null, starts_at: good ? new Date(r.starts_at).toISOString() : null, tz: good ? tz || myTz() : null });
      }
      const local = byId.get(clean.id);
      if (!local) {
        state.alarms.push(clean); byId.set(clean.id, clean); changed = true;
        if (!clean.done_at && !clean.deleted && Date.parse(clean.due_at) > Date.now() && Date.now() - Date.parse(clean.updated_at) < RECENT_MS) arrived.push(clean);
      }
      else if (clean.updated_at > local.updated_at) { Object.assign(local, clean); changed = true; }
      else if (clean.updated_at === local.updated_at && local.repeat === undefined && clean.repeat !== undefined) { Object.assign(local, clean); changed = true; }
      if (server && markSynced(byId.get(clean.id), clean.updated_at)) marked = true;
    }
    if (marked && !changed) await saveAlarms();
    if (changed) {
      await saveAlarms();
      // a reminder dismissed on another device stops ringing here too
      if (ringing) { const a = byId.get(ringing); if (!a || a.done_at || a.deleted || ringKey(a) !== els.alarmDlg.dataset.key) closeAlarm(); }
      renderAlarms(); scheduleAlarms();
      applyPendingAlarmAction();
      for (const a of arrived.slice(0, 3)) {
        notifyAdded('⏰ New reminder', `${a.text}\n${fmtAlarmTime(a.due_at)}`, 'alarm-new-' + a.id, `⏰ New reminder: ${a.text} · ${fmtAlarmTime(a.due_at)}`);
      }
    }
    return changed;
  }

  /* ---------------- Money: the expense tracker ---------------- */
  // Spending, saved on this device first and synced like reminders (last write wins by updated_at).
  const EXPENSE_CATS = ['food', 'groceries', 'transport', 'shopping', 'bills', 'fun', 'health', 'study', 'other'];
  const MAX_AMOUNT = 9999999.99;
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const INCOME_CATS = ['salary', 'pocket', 'business', 'gift', 'refund', 'other'];
  const EVERY = ['once', 'week', 'month', 'year'];   // once: one bill on a later date
  const REMIND = [0, 1, 3, 7];   // days before a bill is due
  const saveExpenses = () => store.set('expenses', state.expenses);
  const saveIncomes = () => store.set('incomes', state.incomes);
  const saveRepeats = () => store.set('repeats', state.repeats);
  const saveBudget = () => store.set('budget', state.budget);
  const saveGoals = () => store.set('goals', state.goals);
  const saveGoalMoves = () => store.set('goalMoves', state.goalMoves);
  const money = v => Math.round(Number(v) * 100) / 100;
  // Expenses and incomes work the same way; only the list, the categories and the words differ.
  const MONEY = {
    expense: { list: () => state.expenses, cats: EXPENSE_CATS, save: saveExpenses, ask: 'Enter how much you spent.', gone: 'That expense is gone.' },
    income: { list: () => state.incomes, cats: INCOME_CATS, save: saveIncomes, ask: 'Enter how much came in.', gone: 'That income is gone.' },
  };
  // An amount typed by a person ("1,250.50", "₹ 80") → a number, or NaN.
  const parseAmount = v => (typeof v === 'number' ? v : Number(String(v ?? '').replace(/[₹,\s]/g, '')));
  function checkMoney(kind, { amount, category, note, spent_on, photos }, { future = false } = {}) {   // photos: receipt photo ids (expenses only)
    const a = money(parseAmount(amount));
    if (!isFinite(a) || a <= 0) return { error: MONEY[kind].ask };
    if (a > MAX_AMOUNT) return { error: 'That amount is too large.' };
    const day = cleanDay(spent_on || dayKey());
    if (!day) return { error: 'Pick a date.' };
    if (!future && day > dayKey()) return { error: 'That date is in the future.' };
    return { ok: { amount: a, category: MONEY[kind].cats.includes(category) ? category : 'other',
      note: String(note || '').trim().replace(/\s+/g, ' ').slice(0, 200), spent_on: day, ...(kind === 'expense' ? { photos: cleanPhotos(photos) } : {}) } };
  }
  // With an id made from something else (a split, a bill), the same thing is never added twice: it says `already`.
  async function addMoney(kind, input = {}, id = null) {
    const c = checkMoney(kind, input);
    if (c.error) return c;
    const old = id && MONEY[kind].list().find(x => x.id === id);
    if (old && !old.deleted) return { [kind]: old, already: true };
    const e = Object.assign(old || { id: id || uuid() }, c.ok, { deleted: false, updated_at: nowISO() });
    if (!old) MONEY[kind].list().push(e);
    await MONEY[kind].save();
    emit('expenses', [e]);
    return { [kind]: e };
  }
  async function changeMoney(kind, id, changes = {}) {
    const e = MONEY[kind].list().find(x => x.id === id);
    if (!e) return { error: MONEY[kind].gone };
    if (!('deleted' in changes) || Object.keys(changes).length > 1) {
      const c = checkMoney(kind, { ...e, ...changes });
      if (c.error) return c;
      Object.assign(e, c.ok);
    }
    if ('deleted' in changes) e.deleted = !!changes.deleted;
    e.updated_at = nowISO();
    await MONEY[kind].save();
    emit('expenses', [e]);
    return { [kind]: e };
  }
  /** Rows from the server (or a backup): last write wins by updated_at. */
  async function mergeMoney(kind, rows = [], { server = false } = {}) {
    const list = MONEY[kind].list(), byId = new Map(list.map(e => [e.id, e]));
    let changed = false, marked = false;
    for (const r of rows) {
      if (!r || typeof r.id !== 'string' || !r.updated_at) continue;
      const a = money(r.amount), day = String(r.spent_on || '').slice(0, 10);
      if (!isFinite(a) || a <= 0 || a > MAX_AMOUNT || !DAY_RE.test(day)) continue;
      const clean = { id: r.id, amount: a, category: MONEY[kind].cats.includes(r.category) ? r.category : 'other',
        note: String(r.note || '').slice(0, 200), spent_on: day, deleted: !!r.deleted, updated_at: new Date(r.updated_at).toISOString() };
      const local = byId.get(clean.id);
      if (kind === 'expense') clean.photos = r.photos === undefined ? (local ? cleanPhotos(local.photos) : []) : cleanPhotos(r.photos);   // an older server has no receipts: keep this device's
      if (!local) { list.push(clean); byId.set(clean.id, clean); changed = true; }
      else if (clean.updated_at > local.updated_at) { Object.assign(local, clean); changed = true; }
      if (server && markSynced(byId.get(clean.id), clean.updated_at)) marked = true;
    }
    if (changed || marked) await MONEY[kind].save();
    if (changed) emit('expenses-merged', null);
    return changed;
  }
  const addExpense = input => addMoney('expense', input), addIncome = input => addMoney('income', input);
  const changeExpense = (id, c) => changeMoney('expense', id, c);
  const deleteExpense = id => changeMoney('expense', id, { deleted: true });
  const restoreExpense = id => changeMoney('expense', id, { deleted: false });
  const mergeExpenses = (rows, o) => mergeMoney('expense', rows, o), mergeIncomes = (rows, o) => mergeMoney('income', rows, o);

  /* ---------------- Money that repeats (rent, salary, subscriptions) ---------------- */
  // The nth date of a repeat. The 31st becomes the last day of a shorter month; 29 Feb becomes 28 Feb.
  function repeatDay(r, n) {
    const d = parseDay(r.starts_on);
    if (r.every === 'once') return n ? '9999-12-31' : r.starts_on;
    if (r.every === 'week') return dayKey(addDays(d, 7 * n));
    const first = new Date(d.getFullYear(), d.getMonth() + (r.every === 'year' ? 12 * n : n), 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return dayKey(new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last)));
  }
  /** Every date of a repeat from one day to another (both included). */
  function repeatDays(r, from, to) {
    const out = [];
    for (let n = 0; n < (r.every === 'once' ? 1 : 1200); n++) { const k = repeatDay(r, n); if (k > to) break; if (k >= from) out.push(k); }
    return out;
  }
  const nextRepeat = (r, after = dayKey()) => { for (let n = 0; n < (r.every === 'once' ? 1 : 1200); n++) { const k = repeatDay(r, n); if (k > after) return k; } return null; };
  // A bill can be paid before its day: its entry is then already there (with the id its day would have given it).
  const entryIds = new Map();   // 'repeat id:day' → entry id, for days coming up
  async function learnIds() {
    if (!(window.crypto && crypto.subtle)) return;
    const today = dayKey();
    for (const r of state.repeats.slice()) {
      if (r.deleted) continue;
      for (const day of repeatDays(r, today, dayKey(addDays(new Date(), 400))).slice(0, 9)) {
        const k = r.id + ':' + day;
        if (!entryIds.has(k)) entryIds.set(k, await repeatId(r, day));
      }
    }
  }
  const isPaid = (r, day) => { const id = entryIds.get(r.id + ':' + day); return !!id && MONEY[r.kind].list().some(e => e.id === id && !e.deleted); };
  /** The next day a repeat is still to come (one paid early is skipped), or null. */
  const nextDue = r => { for (let after = dayKey(), i = 0; i < 12; i++) { const k = nextRepeat(r, after); if (!k || !isPaid(r, k)) return k; after = k; } return null; };
  /** Records the next bill now, dated today, so it isn't added again on its day. */
  async function payRepeat(id, day) {
    const r = state.repeats.find(x => x.id === id && !x.deleted);
    if (!r || !nextRepeat(r, dayKey(addDays(parseDay(day), -1)))) return { error: 'That bill is gone.' };
    await learnIds();
    const entry = entryIds.get(r.id + ':' + day);
    if (!entry) return { error: 'That didn’t work. Please try again.' };
    return addMoney(r.kind, { amount: r.amount, category: r.category, note: r.note, spent_on: dayKey() }, entry);
  }
  const cleanRemind = (v, kind) => (kind === 'expense' && v !== null && v !== '' && v !== undefined && REMIND.includes(Number(v)) ? Number(v) : null);
  function checkRepeat({ kind, every, starts_on, remind, ...rest }, { edit = null } = {}) {
    if (!MONEY[kind]) return { error: 'That didn’t work. Please try again.' };
    if (!EVERY.includes(every)) return { error: 'Choose how often it repeats.' };
    const c = checkMoney(kind, { ...rest, spent_on: starts_on }, { future: true });
    if (c.error) return c;
    const { spent_on, ...fields } = c.ok, today = dayKey();
    if (edit) { if (spent_on !== edit.starts_on && spent_on < today) return { error: 'Pick today or a later date.' }; }
    else if (every === 'once' && spent_on <= today) return { error: 'Pick a later date.' };
    else if (spent_on.slice(0, 7) < today.slice(0, 7)) return { error: 'For a repeat, pick a date this month or later.' };
    if (spent_on > dayKey(addDays(new Date(), 366))) return { error: 'Pick a date within a year.' };
    return { ok: { kind, every, starts_on: spent_on, remind: cleanRemind(remind, kind), tz: myTz(), ...fields } };
  }
  async function addRepeat(input = {}) {
    const c = checkRepeat(input);
    if (c.error) return c;
    const r = { id: uuid(), ...c.ok, deleted: false, updated_at: nowISO() };
    state.repeats.push(r);
    await saveRepeats();
    emit('expenses', [r]);
    return { repeat: r, added: await runRepeats({ quiet: true }) };
  }
  // Changes what comes next; entries already added stay as they are.
  async function changeRepeat(id, changes = {}) {
    const r = state.repeats.find(x => x.id === id && !x.deleted);
    if (!r) return { error: 'That repeat is gone.' };
    const c = checkRepeat({ ...r, ...changes }, { edit: r });
    if (c.error) return c;
    await runRepeats({ quiet: true });                  // anything already due keeps the old details
    let { starts_on } = c.ok;
    if (starts_on === r.starts_on && c.ok.every !== r.every) starts_on = nextRepeat(r) || starts_on;   // a new rhythm starts from the next date
    Object.assign(r, c.ok, { starts_on, updated_at: nowISO() });
    await saveRepeats();
    emit('expenses', [r]);
    return { repeat: r, added: await runRepeats({ quiet: true }) };
  }
  async function stopRepeat(id, deleted = true) {
    const r = state.repeats.find(x => x.id === id);
    if (!r) return { error: 'That repeat is gone.' };
    if (!deleted) { const n = r.starts_on < dayKey() ? nextRepeat(r, dayKey(addDays(new Date(), -1))) : null; if (n) r.starts_on = n; }   // brought back: carry on from now
    r.deleted = deleted; r.updated_at = nowISO();
    await saveRepeats();
    emit('expenses', [r]);
    return { repeat: r };
  }
  async function mergeRepeats(rows = [], { server = false } = {}) {
    const byId = new Map(state.repeats.map(r => [r.id, r]));
    let changed = false, marked = false;
    for (const r of rows) {
      const a = money(r && r.amount), day = r && cleanDay(String(r.starts_on || '').slice(0, 10));
      if (!r || typeof r.id !== 'string' || !r.updated_at || !MONEY[r.kind] || !EVERY.includes(r.every) || !day || !isFinite(a) || a <= 0 || a > MAX_AMOUNT) continue;
      const clean = { id: r.id, kind: r.kind, amount: a, category: MONEY[r.kind].cats.includes(r.category) ? r.category : 'other', note: String(r.note || '').slice(0, 200),
        every: r.every, starts_on: day, deleted: !!r.deleted, updated_at: new Date(r.updated_at).toISOString() };
      if (r.remind !== undefined) Object.assign(clean, { remind: cleanRemind(r.remind, r.kind), tz: String(r.tz || '').slice(0, 64) || null });   // a database or backup from before bill reminders has none
      const local = byId.get(clean.id);
      if (!local) { state.repeats.push(clean); byId.set(clean.id, clean); changed = true; }
      else if (clean.updated_at > local.updated_at) { Object.assign(local, clean); changed = true; }
      else if (clean.updated_at === local.updated_at && local.remind === undefined && clean.remind !== undefined) { Object.assign(local, clean); changed = true; }
      if (server && markSynced(byId.get(clean.id), clean.updated_at)) marked = true;
    }
    if (changed || marked) await saveRepeats();
    if (changed) { await learnIds(); emit('expenses-merged', null); }
    return changed;
  }
  // The same id on every device for one repeat on one day, so it can never be added twice (or come back once deleted).
  const repeatId = (r, day) => madeId(`hustl-repeat:${r.id}:${day}`);
  async function madeId(text) {   // (the same rule is in repeat_entry_id in supabase.sql)
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).slice(0, 16);
    h[6] = (h[6] & 15) | 128; h[8] = (h[8] & 63) | 128;
    const x = [...h].map(v => v.toString(16).padStart(2, '0')).join('');
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
  }
  // Signed in and online: the next sync adds what's due (after hearing what other devices already did). Otherwise now.
  function repeatsSoon() {
    let signedIn = false;
    try { signedIn = !!localStorage.getItem('hustl-auth'); } catch {}
    if (signedIn && navigator.onLine) setTimeout(() => runRepeats(), 15000); else runRepeats();
  }
  let repeating = Promise.resolve();
  /** Adds every repeat that has come due. Returns the new entries. */
  function runRepeats({ quiet = false } = {}) {
    const run = repeating.then(async () => {
      if (!(window.crypto && crypto.subtle)) return [];
      const today = dayKey(), added = [], repeats = state.repeats;
      for (const r of repeats.slice()) {
        if (r.deleted) continue;
        const list = MONEY[r.kind].list();
        for (const day of repeatDays(r, r.starts_on, today)) {
          const id = await repeatId(r, day);
          if (state.repeats !== repeats) return [];              // another account signed in meanwhile
          const had = list.find(e => e.id === id);
          if (had) {
            if (!had.deleted || dayKey(new Date(had.updated_at)) >= day) continue;
            // paid early, and that was undone before the day came: now it is due
            Object.assign(had, { amount: r.amount, category: r.category, note: r.note, spent_on: day, deleted: false, updated_at: new Date(Date.parse(had.updated_at) + 1).toISOString() });
            added.push({ kind: r.kind, ...had });
            continue;
          }
          // dated the day before: any change a person makes to it, on any device, is newer and wins
          const e = { id, amount: r.amount, category: r.category, note: r.note, spent_on: day, deleted: false, updated_at: new Date(Date.parse(day + 'T00:00:00Z') - 864e5).toISOString() };
          list.push(e); added.push({ kind: r.kind, ...e });
        }
      }
      await learnIds();
      if (added.length) {
        await Promise.all([saveExpenses(), saveIncomes()]);
        emit('expenses', added); emit('expenses-merged', null);
        if (!quiet) toast(added.length === 1 ? `↻ Added ${added[0].note || 'a repeating entry'}: ₹${added[0].amount.toLocaleString('en-IN')}` : `↻ Added ${added.length} repeating entries`);
      }
      return added;
    });
    repeating = run.catch(e => { console.warn('Hustl repeats:', e && e.message); });
    return run;
  }

  // { food: '5,000', fun: '' } → { food: 5000 }, or null when an amount isn't one.
  function cleanCats(o, strict = false) {
    const out = {};
    for (const c of EXPENSE_CATS) {
      const v = o && o[c];
      if (v === undefined || v === null || String(v).trim() === '') continue;
      const m = money(parseAmount(v));
      if (!isFinite(m) || m < 0 || m > MAX_AMOUNT) { if (strict) return null; continue; }
      if (m) out[c] = m;
    }
    return out;
  }
  async function setBudget(monthly, catsIn) {
    const m = money(parseAmount(monthly || 0));
    if (!isFinite(m) || m < 0) return { error: 'Enter an amount, or 0 for no budget.' };
    if (m > MAX_AMOUNT) return { error: 'That amount is too large.' };
    const cats = catsIn === undefined ? state.budget.cats : cleanCats(catsIn, true);
    if (cats === null) return { error: 'One of the category budgets isn’t an amount.' };
    state.budget = { monthly: m, ...(cats === undefined ? {} : { cats }), updated_at: nowISO() };
    await saveBudget();
    emit('budget', state.budget);
    return { budget: state.budget };
  }
  async function mergeBudget(row) {
    if (!row || !row.updated_at) return false;
    const m = money(row.monthly), at = new Date(row.updated_at).toISOString(), b = state.budget;
    // a database, device or backup from before category budgets says nothing about them: they stay
    const cats = row.cats === undefined ? b.cats : cleanCats(row.cats);
    if (!isFinite(m) || m < 0) return false;
    if (b.updated_at && (at < b.updated_at || (at === b.updated_at && !(b.cats === undefined && cats !== undefined)))) return false;
    state.budget = { monthly: m, ...(cats === undefined ? {} : { cats }), updated_at: at };
    await saveBudget();
    emit('budget-merged', null);
    return true;
  }

  /* ---------------- Savings goals ---------------- */
  // What's saved is the sum of what was put in and taken out, so two devices adding at once both count.
  const GOAL_MAX = 30;
  const goalSaved = id => state.goalMoves.reduce((p, m) => (m.goal_id === id && !m.deleted ? p + Math.round(m.amount * 100) : p), 0) / 100;
  function checkGoal({ name, target, due_on }) {
    const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60), t = money(parseAmount(target));
    if (!n) return { error: 'What are you saving for?' };
    if (!isFinite(t) || t <= 0) return { error: 'Enter how much you need.' };
    if (t > MAX_AMOUNT) return { error: 'That amount is too large.' };
    const due = due_on ? cleanDay(due_on) : null;
    if (due_on && !due) return { error: 'Pick a date, or leave it empty.' };
    return { ok: { name: n, target: t, due_on: due } };
  }
  async function addGoal(input = {}) {
    const c = checkGoal(input);
    if (c.error) return c;
    if (c.ok.due_on && c.ok.due_on <= dayKey()) return { error: 'Pick a later date, or leave it empty.' };
    if (state.goals.filter(g => !g.deleted).length >= GOAL_MAX) return { error: `You can have up to ${GOAL_MAX} goals.` };
    const g = { id: uuid(), ...c.ok, deleted: false, updated_at: nowISO() };
    state.goals.push(g);
    await saveGoals();
    emit('expenses', [g]);
    return { goal: g };
  }
  async function changeGoal(id, changes = {}) {
    const g = state.goals.find(x => x.id === id);
    if (!g) return { error: 'That goal is gone.' };
    if (Object.keys(changes).some(k => k !== 'deleted')) {
      const c = checkGoal({ ...g, ...changes });
      if (c.error) return c;
      if (c.ok.due_on && c.ok.due_on !== g.due_on && c.ok.due_on <= dayKey()) return { error: 'Pick a later date, or leave it empty.' };
      Object.assign(g, c.ok);
    }
    if ('deleted' in changes) g.deleted = !!changes.deleted;
    g.updated_at = nowISO();
    await saveGoals();
    emit('expenses', [g]);
    return { goal: g };
  }
  /** Put money into a goal (amount > 0) or take some out (amount < 0). */
  async function moveGoal(id, amountIn) {
    const g = state.goals.find(x => x.id === id && !x.deleted);
    if (!g) return { error: 'That goal is gone.' };
    const a = money(parseAmount(amountIn));
    if (!isFinite(a) || !a) return { error: 'Enter an amount.' };
    if (Math.abs(a) > MAX_AMOUNT) return { error: 'That amount is too large.' };
    if (a < 0 && -a > goalSaved(id)) return { error: 'There isn’t that much in this goal.' };
    const m = { id: uuid(), goal_id: id, amount: a, moved_on: dayKey(), deleted: false, updated_at: nowISO() };
    state.goalMoves.push(m);
    await saveGoalMoves();
    emit('expenses', [m]);
    return { move: m };
  }
  async function undoMove(id, deleted = true) {
    const m = state.goalMoves.find(x => x.id === id);
    if (!m) return { error: 'That is gone.' };
    m.deleted = deleted; m.updated_at = nowISO();
    await saveGoalMoves();
    emit('expenses', [m]);
    return { move: m };
  }
  async function mergeRows(list, rows, clean, save, server) {
    const byId = new Map(list.map(x => [x.id, x]));
    let changed = false, marked = false;
    for (const r of rows) {
      const c = r && typeof r.id === 'string' && r.updated_at ? clean(r) : null;
      if (!c) continue;
      Object.assign(c, { id: r.id, deleted: !!r.deleted, updated_at: new Date(r.updated_at).toISOString() });
      const local = byId.get(c.id);
      if (!local) { list.push(c); byId.set(c.id, c); changed = true; }
      else if (c.updated_at > local.updated_at) { Object.assign(local, c); changed = true; }
      if (server && markSynced(byId.get(c.id), c.updated_at)) marked = true;
    }
    if (changed || marked) await save();
    if (changed) emit('expenses-merged', null);
    return changed;
  }
  const mergeGoals = (rows = [], { server = false } = {}) => mergeRows(state.goals, rows, r => {
    const t = money(r.target), name = String(r.name || '').trim().slice(0, 60);
    return name && isFinite(t) && t > 0 && t <= MAX_AMOUNT ? { name, target: t, due_on: cleanDay(String(r.due_on || '').slice(0, 10)) } : null;
  }, saveGoals, server);
  const mergeGoalMoves = (rows = [], { server = false } = {}) => mergeRows(state.goalMoves, rows, r => {
    const a = money(r.amount), day = cleanDay(String(r.moved_on || '').slice(0, 10));
    return typeof r.goal_id === 'string' && isFinite(a) && a && Math.abs(a) <= MAX_AMOUNT && day ? { goal_id: r.goal_id, amount: a, moved_on: day } : null;
  }, saveGoalMoves, server);

  /* ---------------- Study sets ---------------- */
  // A card: { id, f: front, b: back, w: [wrong answers], box: 0…5, due: day or null }.
  const saveDecks = () => store.set('decks', state.decks);
  const cleanCards = v => (Array.isArray(v) ? v : []).filter(c => c && String(c.f ?? '').trim() && String(c.b ?? '').trim()).slice(0, 200).map(c => ({ id: typeof c.id === 'string' && c.id ? c.id.slice(0, 12) : shortId(), f: String(c.f).trim().slice(0, 300), b: String(c.b).trim().slice(0, 300),
    w: (Array.isArray(c.w) ? c.w : []).map(x => String(x ?? '').trim().slice(0, 150)).filter(Boolean).slice(0, 3), box: Math.min(5, Math.max(0, Math.round(Number(c.box)) || 0)), due: cleanDay(c.due) }));
  async function addDeck(title, cards, { empty = false, id = null } = {}) {
    const d = { id: typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) && !state.decks.some(x => x.id === id) ? id : uuid(), title: String(title || '').trim().slice(0, 80) || 'Study set', cards: cleanCards(cards), deleted: false, updated_at: nowISO() };
    if (!d.cards.length && !empty) return null;
    state.decks.push(d);
    await saveDecks(); emit('decks', [d]);
    return d;
  }
  async function changeDeck(id, changes) {
    const d = state.decks.find(x => x.id === id);
    if (!d) return null;
    Object.assign(d, changes, changes.cards ? { cards: cleanCards(changes.cards) } : {}, { updated_at: nowISO() });
    await saveDecks(); emit('decks', [d]);
    return d;
  }
  async function mergeDecks(rows = [], { server = false } = {}) {
    let changed = false, marked = false;
    for (const r of rows) {
      if (!r || typeof r.id !== 'string' || !r.updated_at || !String(r.title || '').trim()) continue;
      const c = { id: r.id, title: String(r.title).trim().slice(0, 80), cards: cleanCards(r.cards), deleted: !!r.deleted, updated_at: new Date(r.updated_at).toISOString() };
      let d = state.decks.find(x => x.id === c.id);
      if (!d) { state.decks.push(d = c); changed = true; } else if (c.updated_at > d.updated_at) { Object.assign(d, c); changed = true; }
      if (server && markSynced(d, c.updated_at)) marked = true;
    }
    if (changed || marked) await saveDecks();
    if (changed) emit('decks-merged', null);
    return changed;
  }

  /* ---------------- Templates ---------------- */
  // A named checklist to reuse: packing, morning routine, exam day. Synced like study sets.
  const TEMPLATE_MAX = 30, TEMPLATE_ITEMS = 20;
  const saveTemplates = () => store.set('templates', state.templates);
  const cleanItems = v => (Array.isArray(v) ? v : []).map(x => String(x ?? '').trim().replace(/\s+/g, ' ').slice(0, STEP_LEN)).filter(Boolean).slice(0, TEMPLATE_ITEMS);
  const cleanTemplateName = v => String(v || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const liveTemplates = () => state.templates.filter(t => !t.deleted);
  async function addTemplate(name, items) {
    name = cleanTemplateName(name); items = cleanItems(items);
    if (!name) return { error: 'Give it a name.' };
    if (!items.length) return { error: 'Add at least one thing to it.' };
    if (liveTemplates().length >= TEMPLATE_MAX) return { error: `You can keep up to ${TEMPLATE_MAX} templates.` };
    const t = { id: uuid(), name, items, deleted: false, updated_at: nowISO() };
    state.templates.push(t);
    await saveTemplates(); emit('templates', [t]);
    return { template: t };
  }
  async function changeTemplate(id, changes) {
    const t = state.templates.find(x => x.id === id);
    if (!t) return { error: 'That template is gone.' };
    const next = { ...changes };
    if ('name' in next) { next.name = cleanTemplateName(next.name); if (!next.name) return { error: 'Give it a name.' }; }
    if ('items' in next) { next.items = cleanItems(next.items); if (!next.items.length) return { error: 'Add at least one thing to it.' }; }
    Object.assign(t, next, { updated_at: nowISO() });
    await saveTemplates(); emit('templates', [t]);
    return { template: t };
  }
  const mergeTemplates = async (rows = [], { server = false } = {}) => {
    const changed = await mergeRows(state.templates, rows, r => {
      const name = cleanTemplateName(r.name), items = cleanItems(r.items);
      return name && items.length ? { name, items } : null;
    }, saveTemplates, server);
    if (changed) emit('templates-merged', null);
    return changed;
  };

  /* ---------------- Countdowns ---------------- */
  // "Semester exam, 12 Feb": days left on the Tasks page, a notification 30, 7 and 1 day before (warn), and a study set to
  // get through before then (deck). Synced like templates; the server sends the notifications in the person's time zone (tz).
  const COUNTDOWN_MAX = 20;
  const saveCountdowns = () => store.set('countdowns', state.countdowns);
  const liveCountdowns = () => state.countdowns.filter(c => !c.deleted);
  const cleanCountdown = r => {
    const title = String(r.title || '').trim().replace(/\s+/g, ' ').slice(0, 60), on_day = cleanDay(String(r.on_day || '').slice(0, 10));
    return title && on_day ? { title, on_day, deck: UUID_RE.test(r.deck) ? r.deck : null, warn: r.warn !== false, tz: typeof r.tz === 'string' && r.tz ? r.tz.slice(0, 64) : null } : null;
  };
  async function addCountdown(fields) {
    if (!String(fields.title || '').trim()) return { error: 'Give it a name.' };
    const c = cleanCountdown({ ...fields, tz: myTz() });
    if (!c) return { error: 'Pick the day.' };
    if (c.on_day < dayKey()) return { error: 'Pick today or a later day.' };
    if (liveCountdowns().length >= COUNTDOWN_MAX) return { error: `You can keep up to ${COUNTDOWN_MAX} countdowns.` };
    Object.assign(c, { id: uuid(), deleted: false, updated_at: nowISO() });
    state.countdowns.push(c);
    await saveCountdowns(); emit('countdowns', [c]);
    return { countdown: c };
  }
  async function changeCountdown(id, changes) {
    const c = state.countdowns.find(x => x.id === id);
    if (!c) return { error: 'That countdown is gone.' };
    if (changes.deleted) { c.deleted = true; c.updated_at = nowISO(); await saveCountdowns(); emit('countdowns', [c]); return { countdown: c }; }
    const next = cleanCountdown({ ...c, ...changes, tz: myTz() });
    if (!next) return { error: changes.title !== undefined && !String(changes.title).trim() ? 'Give it a name.' : 'Pick the day.' };
    if (next.on_day < dayKey() && next.on_day !== c.on_day) return { error: 'Pick today or a later day.' };
    Object.assign(c, next, { deleted: false, updated_at: nowISO() });
    await saveCountdowns(); emit('countdowns', [c]);
    return { countdown: c };
  }
  const mergeCountdowns = async (rows = [], { server = false } = {}) => {
    const changed = await mergeRows(state.countdowns, rows, cleanCountdown, saveCountdowns, server);
    if (changed) emit('countdowns-merged', null);
    return changed;
  };

  /* ---------------- Day plans ---------------- */
  // One per day, saved here first and synced as a whole (last write wins by updated_at). Blocks are described in planner.js.
  const PLAN_MAX = 40, UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const savePlans = () => store.set('plans', state.plans);
  const cleanBlocks = v => (Array.isArray(v) ? v : []).filter(b => b && typeof b === 'object').map(b => ({
    id: typeof b.id === 'string' && b.id ? b.id.slice(0, 12) : shortId(), task: UUID_RE.test(b.task) ? b.task : null, text: String(b.text || '').trim().replace(/\s+/g, ' ').slice(0, 120),
    at: Math.round(Number(b.at)), mins: Math.round(Number(b.mins)), pin: !!b.pin, bell: !!b.bell, alarm: UUID_RE.test(b.alarm) ? b.alarm : null }))
    .filter(b => b.text && b.at >= 0 && b.mins >= 5 && b.mins <= 720 && b.at + b.mins <= 1440).sort((a, b) => a.at - b.at).slice(0, PLAN_MAX);
  const planFor = day => { const p = state.plans.find(x => x.day === day); return p ? p.blocks.map(b => ({ ...b })) : []; };
  const oldPlan = day => day < dayKey(addDays(new Date(), -30));
  async function setPlan(day, blocks) {
    if (!cleanDay(day)) return;
    let p = state.plans.find(x => x.day === day);
    if (!p) state.plans.push(p = { day });
    p.blocks = cleanBlocks(blocks); p.updated_at = nowISO();
    state.plans = state.plans.filter(x => !oldPlan(x.day));
    await savePlans();
    emit('plans', [p]);
  }
  async function mergePlans(rows = [], { server = false } = {}) {
    let changed = false, marked = false;
    for (const r of rows) {
      const day = r && cleanDay(String(r.day || '').slice(0, 10));
      if (!day || !r.updated_at || oldPlan(day)) continue;
      const at = new Date(r.updated_at).toISOString();
      let p = state.plans.find(x => x.day === day);
      if (!p) { state.plans.push(p = { day, blocks: cleanBlocks(r.blocks), updated_at: at }); changed = true; }
      else if (at > p.updated_at) { p.blocks = cleanBlocks(r.blocks); p.updated_at = at; changed = true; }
      if (server && markSynced(p, at)) marked = true;
    }
    if (changed || marked) await savePlans();
    if (changed) emit('plans-merged', null);
    return changed;
  }

  // Reminders, spending and plans are private to one account. When a different account signs in on this device they are put
  // away under the old account (nothing is lost) and the new account starts with its own.
  async function useAccount(uid) {
    const owner = (await store.get('privateOwner', null)) || (await store.get('syncOwner', null));
    if (owner === uid) { if (!(await store.get('privateOwner', null))) await store.set('privateOwner', uid); return false; }
    if (owner) {
      await store.set('stash:' + owner, { alarms: state.alarms, expenses: state.expenses, incomes: state.incomes, repeats: state.repeats, budget: state.budget, goals: state.goals, goalMoves: state.goalMoves, plans: state.plans, decks: state.decks, templates: state.templates, countdowns: state.countdowns });
      const mine = await store.get('stash:' + uid, null) || {};
      state.alarms = Array.isArray(mine.alarms) ? mine.alarms : [];
      state.expenses = Array.isArray(mine.expenses) ? mine.expenses : [];
      state.incomes = Array.isArray(mine.incomes) ? mine.incomes : [];
      state.repeats = Array.isArray(mine.repeats) ? mine.repeats : [];
      state.budget = mine.budget && typeof mine.budget.monthly === 'number' ? mine.budget : { monthly: 0, updated_at: null };
      state.goals = Array.isArray(mine.goals) ? mine.goals : [];
      state.goalMoves = Array.isArray(mine.goalMoves) ? mine.goalMoves : [];
      state.plans = Array.isArray(mine.plans) ? mine.plans : [];
      state.decks = Array.isArray(mine.decks) ? mine.decks : [];
      state.templates = Array.isArray(mine.templates) ? mine.templates : [];
      state.countdowns = Array.isArray(mine.countdowns) ? mine.countdowns : [];
      await Promise.all([saveAlarms(), saveExpenses(), saveIncomes(), saveRepeats(), saveBudget(), saveGoals(), saveGoalMoves(), savePlans(), saveDecks(), saveTemplates(), saveCountdowns()]);
      await learnIds();
      if (ringing) closeAlarm();
      renderAlarms(); scheduleAlarms();
      emit('expenses-merged', null); emit('plans-merged', null); emit('decks-merged', null); emit('templates-merged', null); emit('countdowns-merged', null);
    }
    await store.set('privateOwner', uid);
    return !!owner;
  }

  // Check for due alarms now, then again when the next one is due (at least every minute).
  function scheduleAlarms() {
    clearTimeout(alarmTimer);
    advanceAlarms();
    const now = Date.now();
    let next = Infinity;
    for (const a of liveAlarms()) {
      if (a.done_at) continue;
      const due = Date.parse(a.due_at);
      if (due > now) { next = Math.min(next, due); continue; }
      if (rung.has(ringKey(a))) continue;
      rung.add(ringKey(a));
      if (now - due > MISSED_MS) continue;   // long gone: just show it as overdue in the list
      ring(a, now - due > 60 * 1000);
    }
    saveRung();
    alarmTimer = setTimeout(scheduleAlarms, Math.max(250, Math.min(next - now, 60 * 1000)));
    renderAlarms();
  }

  function ring(a, missed) {
    alarmQueue.push({ id: a.id, missed });
    chime();
    try { if (navigator.vibrate && canBuzz()) navigator.vibrate([300, 150, 300, 150, 600]); } catch {}
    notifyAlarm(a, missed);
    showNextAlarm();
  }

  function showNextAlarm() {
    if (ringing || els.alarmDlg.open) return;
    while (alarmQueue.length) {
      const { id, missed } = alarmQueue.shift();
      const a = state.alarms.find(x => x.id === id);
      if (!a || a.done_at || a.deleted || Date.parse(a.due_at) > Date.now() + 1000) continue;   // dealt with meanwhile
      ringing = id;
      els.alarmDlg.dataset.key = ringKey(a);
      els.alarmKind.textContent = missed ? 'Missed reminder' : '⏰ Reminder';
      els.alarmDlgText.textContent = a.text;
      els.alarmWhen.textContent = fmtAlarmTime(a.due_at);
      els.alarmDlg.showModal();
      els.alarmDone.focus();
      return;
    }
  }
  function closeAlarm() {
    ringing = null;
    if (els.alarmDlg.open) els.alarmDlg.close();
    setTimeout(showNextAlarm, 0);
  }

  // A system notification (when the person has allowed them). alarmId adds Snooze / Done buttons.
  async function systemNotify(title, body, { tag, alarmId = null, sticky = false } = {}) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const opts = { body, tag, renotify: true, requireInteraction: sticky, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
      data: alarmId ? { alarm: alarmId } : {} };
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg) return await reg.showNotification(title, alarmId
        ? { ...opts, actions: [{ action: 'snooze', title: `Snooze ${SNOOZE_MIN} min` }, { action: 'done', title: 'Done' }] } : opts);
    } catch {}
    try { const n = new Notification(title, opts); n.onclick = () => { window.focus(); n.close(); }; } catch {}
  }

  function notifyAlarm(a, missed) {
    if (document.visibilityState === 'visible' && document.hasFocus()) return;   // the pop-up is already in front of you
    systemNotify(missed ? 'Missed reminder' : '⏰ Reminder', `${a.text}\n${fmtAlarmTime(a.due_at)}`, { tag: 'alarm-' + a.id, alarmId: a.id, sticky: true });
  }

  // Something new in Important Reminders: say so (here, or when it arrives from another device).
  const RECENT_MS = 10 * 60 * 1000;   // only things added in the last few minutes, not old ones arriving at sign-in
  function notifyAdded(title, body, tag, inApp) {
    if (inApp) toast(inApp);
    systemNotify(title, body, { tag });
  }

  // A soft three-note bell, three times. Alarms ring even with sound effects switched off.
  let alarmAudio = null;
  function chime() {
    try {
      const c = alarmAudio ||= new (window.AudioContext || window.webkitAudioContext)();
      c.resume?.();
      const t0 = c.currentTime + .05;
      for (let r = 0; r < 3; r++) [880, 1108.7, 1318.5].forEach((f, i) => {
        const t = t0 + r * 1.1 + i * .18, o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.22, t + .01); g.gain.exponentialRampToValueAtTime(.001, t + .9);
        o.connect(g).connect(c.destination); o.start(t); o.stop(t + 1);
      });
    } catch {}
  }

  const fmtAlarm = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const fmtAlarmTime = iso => fmtAlarm.format(new Date(iso));
  function relAlarm(iso) {
    const mins = Math.round((Date.parse(iso) - Date.now()) / 60000);
    if (Math.abs(mins) < 1) return 'now';
    if (Math.abs(mins) < 60) return rtf.format(mins, 'minute');
    const h = Math.round(mins / 60);
    if (Math.abs(h) < 48) return rtf.format(h, 'hour');
    return rtf.format(Math.round(h / 24), 'day');
  }
  const localInputValue = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

  const ICON_BELL = '<path d="M12 3.5a5.5 5.5 0 0 0-5.5 5.5v4L4.5 16.5h15L17.5 13V9A5.5 5.5 0 0 0 12 3.5z"/><path d="M10 19a2 2 0 0 0 4 0"/>';
  function renderAlarms() {
    if (!els.alarmList) return;
    const now = Date.now(), dayAgo = now - MISSED_MS;
    const open = liveAlarms().filter(a => !a.done_at).sort((a, b) => a.due_at.localeCompare(b.due_at));
    const done = liveAlarms().filter(a => a.done_at && Date.parse(a.done_at) > dayAgo).sort((a, b) => b.done_at.localeCompare(a.done_at)).slice(0, 3);
    els.alarmList.replaceChildren(...[...open, ...done].map(a => {
      const li = document.createElement('li');
      const due = !a.done_at && Date.parse(a.due_at) <= now;
      li.className = 'alarm' + (a.done_at ? ' done' : '') + (due ? ' due' : '');
      li.dataset.id = a.id;
      li.innerHTML = `<svg class="alarm-ico" viewBox="0 0 24 24" aria-hidden="true">${ICON_BELL}</svg>
        <span class="alarm-main" role="button" tabindex="0" title="Tap to edit"><b></b><time></time></span>
        <button class="task-del" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg></button>`;
      $('b', li).textContent = a.text;
      const t = $('time', li);
      t.dateTime = a.due_at;
      t.textContent = (a.done_at ? `Done · ${fmtAlarmTime(a.due_at)}` : `${fmtAlarmTime(a.due_at)} · ${due ? 'overdue' : relAlarm(a.due_at)}`) + (a.repeat ? ` · ↻ ${repeatText(a)}` : '');
      $('.task-del', li).setAttribute('aria-label', 'Delete reminder: ' + a.text);
      $('.alarm-main', li).setAttribute('aria-label', `Edit reminder: ${a.text}, ${t.textContent}`);
      return li;
    }));
    // date & time box: never in the past, and suggest the next whole hour
    const minVal = localInputValue(new Date());
    els.alarmAt.min = minVal;
    if (!els.alarmAt.value || (document.activeElement !== els.alarmAt && els.alarmAt.value < minVal)) {
      const d = new Date(); d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1);
      els.alarmAt.value = localInputValue(d);
    }
    renderAlarmHint();
    setBadge('alarms', open.filter(a => Date.parse(a.due_at) <= now).length);
  }

  function renderAlarmHint() {
    const has = 'Notification' in window, perm = has ? Notification.permission : 'unsupported';
    els.alarmHintText.textContent = isIOS() && !isStandalone() ? 'On iPhone, add Hustl to your Home Screen so reminders can reach you when it’s closed.'
      : perm === 'granted' && pushActive ? 'Alarms reach you even when Hustl is closed.'
      : perm === 'granted' ? 'Alarms ring while Hustl is open or in the background, with a notification.'
      : perm === 'denied' ? 'Alarms ring while Hustl is open. Notifications are blocked in your browser settings.'
      : perm === 'unsupported' ? 'Alarms ring while Hustl is open.'
      : 'Alarms ring while Hustl is open or in the background.';
    els.alarmAllow.hidden = perm !== 'default';
  }
  async function askNotifications() {
    if (!('Notification' in window) || Notification.permission !== 'default') return;
    try { await Notification.requestPermission(); } catch {}
    renderAlarmHint(); renderPhoneCard();
    if (Notification.permission === 'granted') dispatchEvent(new Event('hustl:notify-allowed'));   // sync.js registers this device for push
  }
  let pushActive = false;
  function setPushActive(on) { pushActive = !!on; renderAlarmHint(); }

  // Snooze / Done tapped on a notification while Hustl was closed: it opens with ?alarm=…&do=…
  let pendingAlarmAction = null;
  let openLater = null;   // a notification opened Hustl: chat.js / notify.js pick this up once they're ready
  function takeUrlAction() {
    const q = new URLSearchParams(location.search);
    // Home-screen shortcuts (long-press the icon): straight to the box to write in
    const box = { reminder: ['tasks', 'alarmText'], task: ['tasks', 'taskInput'], spend: ['money', 'moneyAmount'], ai: ['ai', 'aiText'] }[q.get('go')];
    if (box) {
      history.replaceState(null, '', location.pathname + '#' + box[0]);
      if (box[0] !== 'tasks') showScreen(box[0]);
      setTimeout(() => { const i = document.getElementById(box[1]); if (i) { i.scrollIntoView({ block: 'center' }); i.focus(); } }, 300);
      return;
    }
    if (q.get('chat')) { const id = q.get('chat'); history.replaceState(null, '', location.pathname + '#tasks'); openLater = { type: 'chat', id }; return; }
    if (q.get('group')) { const id = q.get('group'); history.replaceState(null, '', location.pathname + '#tasks'); openLater = { type: 'groups', id }; return; }
    if (['splits', 'bills', 'lists', 'evening', 'given', 'challenges', 'study'].includes(q.get('go'))) { const type = q.get('go'); history.replaceState(null, '', location.pathname + '#tasks'); openLater = { type }; return; }
    if (q.get('share') === '1') { history.replaceState(null, '', location.pathname + '#tasks'); openLater = { type: 'share' }; return; }   // share.js
    if (q.get('go') === 'voice') { history.replaceState(null, '', location.pathname + '#tasks'); openLater = { type: 'voice' }; return; }   // voicemode.js
    if (q.get('go') === 'reports') { history.replaceState(null, '', location.pathname + '#tasks'); openLater = { type: 'reports' }; return; }
    if (!q.get('alarm') || !['done', 'snooze'].includes(q.get('do'))) return;
    pendingAlarmAction = { id: q.get('alarm'), action: q.get('do') };
    history.replaceState(null, '', location.pathname + '#tasks');
    applyPendingAlarmAction();
  }
  async function applyPendingAlarmAction() {
    const p = pendingAlarmAction;
    if (!p || !state.alarms.some(a => a.id === p.id)) return;   // not here yet: tried again when the reminders arrive
    pendingAlarmAction = null;
    if (ringing === p.id) closeAlarm();
    if (p.action === 'done') { await completeAlarm(p.id); toast('Reminder done ✓'); }
    else { await snoozeAlarm(p.id); toast(`Snoozed for ${SNOOZE_MIN} minutes 💤`); }
  }

  async function deleteTask(id) {
    const t = state.tasks.find(x => x.id === id);
    if (!t) return;
    t.deleted = true; t.updated_at = nowISO();
    await store.putTasks([t]);
    emit('tasks', [t]);
  }

  async function clearCompleted() {
    const ts = nowISO();
    const changed = state.tasks.filter(t => !t.deleted && !t.daily && t.done_at);
    changed.forEach(t => { t.deleted = true; t.updated_at = ts; });
    await store.putTasks(changed);
    if (changed.length) emit('tasks', changed);
    return changed.length;
  }

  /** Merge tasks/log from elsewhere (sync or backup): last-write-wins by updated_at, log = max per day. */
  async function mergeData({ tasks = [], log = {} } = {}) {
    const byId = new Map(state.tasks.map(t => [t.id, t]));
    const changed = [];
    for (const r of tasks) {
      if (!r || typeof r.id !== 'string' || typeof r.text !== 'string') continue;
      const clean = {
        id: r.id, text: r.text.slice(0, 500), created_at: r.created_at || nowISO(),
        done_at: r.done_at || null, updated_at: r.updated_at || r.created_at || nowISO(), deleted: !!r.deleted,
        daily: !!r.daily, day: r.day ? String(r.day).slice(0, 10) : null, weekdays: cleanMask(r.weekdays),
      };
      const local = byId.get(clean.id);
      // a server without these newer columns sends none: keep what this device has
      clean.priority = r.priority === undefined ? !!(local && local.priority) : !!r.priority;
      if (r.daily === undefined && local) clean.daily = !!local.daily;
      if (r.weekdays === undefined) clean.weekdays = local ? local.weekdays || null : null;
      for (const [k, fix] of [['subtasks', cleanSteps], ['pos', cleanNum], ['tag', cleanTag], ['photos', cleanPhotos], ['habit', cleanHabit]]) clean[k] = r[k] === undefined ? (local ? local[k] ?? (k === 'subtasks' || k === 'photos' ? [] : null) : k === 'subtasks' || k === 'photos' ? [] : null) : fix(r[k]);
      if (r.day === undefined) clean.day = local ? local.day || null : (clean.daily ? null : dayKey(new Date(clean.created_at)));
      if (!local) { state.tasks.push(clean); byId.set(clean.id, clean); changed.push(clean); }
      else if (clean.updated_at === local.updated_at && ['weekdays', 'subtasks', 'pos', 'tag'].some(k => local[k] === undefined)) {   // from before this device knew about these
        for (const k of ['weekdays', 'subtasks', 'pos', 'tag']) if (local[k] === undefined) local[k] = clean[k];
        changed.push(local);
      }
      else if (clean.updated_at > local.updated_at) { Object.assign(local, clean); changed.push(local); }
    }
    let logChanged = false;
    for (const [k, v] of Object.entries(log || {})) {
      const n = Number(v) | 0;
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && n > (state.log[k] || 0)) { state.log[k] = n; logChanged = true; }
    }
    sortTasks();
    await store.putTasks(changed);
    if (logChanged) await saveLog();
    await rollOver();
    render();
    emit('tasks-merged', null);
    return { tasks: changed.length, logChanged };
  }

  // Give every task a fresh id. Used when a different account signs in on this device:
  // the old ids belong to the previous account on the server, so the list is copied under new ones.
  async function rekeyTasks() {
    state.tasks.forEach(t => { t.id = uuid(); });
    await store.replaceTasks(state.tasks);
    render();
  }

  /* ---------------- Sound (Web Audio, synthesized — no files) ---------------- */
  const sound = (() => {
    let ctx = null;
    const ac = () => (ctx ||= new (window.AudioContext || window.webkitAudioContext)());
    function pluck(c, freq, t0, gain) {
      const sr = c.sampleRate, N = Math.floor(sr * 1.8), p = Math.round(sr / freq);
      const buf = c.createBuffer(1, N, sr), out = buf.getChannelData(0);
      const ring = new Float32Array(p).map(() => Math.random() * 2 - 1);
      for (let i = 0, j = 0; i < N; i++) {
        const nxt = (j + 1) % p;
        out[i] = ring[j];
        ring[j] = (ring[j] + ring[nxt]) * 0.4985; // Karplus–Strong string
        j = nxt;
      }
      const src = c.createBufferSource(); src.buffer = buf;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
      const g = c.createGain(); g.gain.value = gain;
      src.connect(lp).connect(g).connect(c.destination); src.start(t0);
    }
    function crackle(c, t0, dur = .7, level = .05) {
      const sr = c.sampleRate, N = Math.floor(sr * dur);
      const buf = c.createBuffer(1, N, sr), d = buf.getChannelData(0);
      for (let i = 0; i < N; i++) {
        const hiss = (Math.random() * 2 - 1) * 0.08;
        d[i] = (Math.random() < 0.0009 ? (Math.random() * 2 - 1) : hiss) * (1 - i / N);
      }
      const src = c.createBufferSource(); src.buffer = buf;
      const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
      const g = c.createGain(); g.gain.value = level;
      src.connect(hp).connect(g).connect(c.destination); src.start(t0);
    }
    return {
      strum() {
        if (!state.settings.sound) return;
        try {
          const c = ac(); c.resume?.(); const t = c.currentTime + .02;
          [196.0, 246.94, 293.66, 392.0, 493.88, 587.33].forEach((f, i) => pluck(c, f, t + i * .03, .11)); // G major
          crackle(c, t, .6, .04);
        } catch {}
      },
      needleDrop() {
        if (!state.settings.sound) return;
        try {
          const c = ac(); c.resume?.(); const t = c.currentTime + .01;
          const o = c.createOscillator(), g = c.createGain();
          o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(50, t + .15);
          g.gain.setValueAtTime(.25, t); g.gain.exponentialRampToValueAtTime(.001, t + .2);
          o.connect(g).connect(c.destination); o.start(t); o.stop(t + .22);
          crackle(c, t + .05, 1.2, .07);
        } catch {}
      },
    };
  })();

  /* ---------------- Rendering ---------------- */
  const els = {};
  const SVG_BOX = 'M4.5 4.5h15v15h-15z';
  const SVG_TICK = 'M7.5 12.5l3.2 3.2 6.3-7.4';
  const SVG_BOLT = 'M13.5 2L5 13.5h6L9.5 22 19 9.5h-6.2z';

  let dragging = false, redrawAfterDrag = false;
  let foundId = null;   // the task search has just pointed out
  function taskEl(t) {
    const li = document.createElement('li');
    const done = isDone(t);
    li.className = 'task' + (done ? ' done' : '') + (t.daily ? ' daily' : '') + (t.id === foundId ? ' found' : '');
    li.dataset.id = t.id;
    li.innerHTML = `
      <button class="task-check" type="button" aria-pressed="${done ? 'true' : 'false'}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="box" d="${SVG_BOX}"/><path class="tick" d="${SVG_TICK}"/></svg>
      </button>
      <div class="task-text"><span></span></div>
      <button class="task-prio" type="button" aria-pressed="${t.priority ? 'true' : 'false'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SVG_BOLT}"/></svg></button>
      <button class="task-del" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg></button>`;
    $('.task-text span', li).textContent = t.text; // textContent: never interpreted as HTML
    const words = $('.task-text', li);
    words.tabIndex = 0; words.setAttribute('role', 'button'); words.title = 'Tap to edit';
    words.setAttribute('aria-label', 'Edit: ' + t.text);
    const later = isLater(t);
    if (t.daily || later) {
      const tag = document.createElement('span');
      tag.className = 'daily-tag' + (t.daily ? '' : ' date');
      tag.textContent = !t.daily ? `📅 ${dayText(t.day)}` : t.weekdays ? `↻ ${maskText(t.weekdays)}` : '↻ Daily';
      tag.title = !t.daily ? 'Planned ahead' : t.weekdays ? 'Comes back on these days' : 'Comes back every day';
      $('.task-text', li).appendChild(tag);
    }
    if (t.tag) {
      const chip = document.createElement('span');
      chip.className = 'daily-tag tag-chip'; chip.textContent = t.tag; chip.style.setProperty('--tc', tagColor(t.tag));
      $('.task-text', li).appendChild(chip);
    }
    if (t.photos && t.photos.length) {
      const pic = document.createElement('span');
      pic.className = 'daily-tag photo-chip'; pic.textContent = `📷 ${t.photos.length}`; pic.title = t.photos.length === 1 ? 'A photo' : `${t.photos.length} photos`;
      $('.task-text', li).appendChild(pic);
    }
    if (t.subtasks && t.subtasks.length) li.appendChild(stepsEl(t));
    if (state.reorder) {
      const grip = document.createElement('button');
      grip.type = 'button'; grip.className = 'task-grip';
      grip.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8.5h14M5 12h14M5 15.5h14"/></svg>';
      grip.setAttribute('aria-label', `Move: ${t.text}. Drag, or use the up and down arrow keys.`);
      li.classList.add('reorder');
      li.appendChild(grip);
    }
    if (later && t.daily) $('.task-check', li).disabled = true;   // a weekly task is ticked on its own days
    $('.task-check', li).setAttribute('aria-label', (done ? 'Mark not done: ' : 'Mark done: ') + t.text);
    const prio = $('.task-prio', li);
    prio.setAttribute('aria-label', (t.priority ? 'Move back to tasks: ' : 'Make top priority: ') + t.text);
    prio.title = t.priority ? 'Move back to tasks' : 'Make it a top priority';
    $('.task-del', li).setAttribute('aria-label', 'Delete: ' + t.text);
    return li;
  }

  const openSteps = new Set();   // tasks whose steps are unfolded
  function stepsEl(t) {
    const box = document.createElement('div'), n = stepCount(t), open = openSteps.has(t.id);
    box.className = 'task-steps';
    const head = document.createElement('button');
    head.type = 'button'; head.className = 'steps-head' + (n.done === n.all ? ' all' : ''); head.setAttribute('aria-expanded', String(open));
    head.textContent = `${open ? '▾' : '▸'} ${n.done}/${n.all} steps`;
    box.appendChild(head);
    if (open) {
      const ul = document.createElement('ul');
      for (const s of t.subtasks) {
        const li = document.createElement('li'), label = document.createElement('label'), c = document.createElement('input'), w = document.createElement('span');
        c.type = 'checkbox'; c.className = 'step-check'; c.dataset.step = s.id; c.checked = stepDone(t, s); c.disabled = isLater(t) && t.daily;
        w.textContent = s.t;
        label.append(c, w); li.appendChild(label); ul.appendChild(li);
      }
      box.appendChild(ul);
    }
    return box;
  }

  function matchesFilter(t) {
    return state.filter === 'all' || (state.filter === 'done' ? isDone(t) : !isDone(t));
  }

  // Empty ruled lines, so the page always looks like a journal page.
  const blankRows = n => Array.from({ length: Math.max(0, n) }, () => {
    const li = document.createElement('li'); li.className = 'j-blank'; li.setAttribute('aria-hidden', 'true'); return li;
  });
  const withFlip = flipId => t => {
    const li = taskEl(t);
    if (t.id === flipId && !reducedMotion()) li.classList.add('flip-in');
    return li;
  };

  function renderList(flipId) {
    // Tasks to Complete: everything that isn't a top priority (filtered); Top Priorities: open ones first, then done.
    if (dragging) { redrawAfterDrag = true; return; }   // never under someone's finger
    const tags = usedTags();
    if (state.tagFilter && !tags.includes(state.tagFilter)) state.tagFilter = null;
    const tagged = t => !state.tagFilter || t.tag === state.tagFilter;
    renderTags(tags);
    const canMove = state.filter === 'active' || state.filter === 'all';
    if (!canMove) state.reorder = false;
    els.reorder.hidden = !canMove; els.reorder.setAttribute('aria-pressed', String(!!state.reorder));
    els.reorder.textContent = state.reorder ? '✓ Finish' : '⇅ Reorder';
    const later = visibleTasks().filter(isLater);
    const list = ( state.filter === 'later' ? later.map(t => [nextDay(t), t]).sort((a, b) => a[0].localeCompare(b[0])).map(x => x[1])
      : todayTasks().filter(t => !t.priority).filter(matchesFilter)).filter(tagged);
    const prio = todayTasks().filter(t => t.priority).filter(tagged).sort((a, b) => isDone(a) - isDone(b));
    els.laterTab.textContent = later.length ? `Later (${later.length})` : 'Later';
    renderCarry();
    els.list.replaceChildren(...list.map(withFlip(flipId)), ...blankRows(4 - list.length));
    const open = openPriorities();
    els.prioList.replaceChildren(...prio.map(withFlip(flipId)), ...blankRows(PRIORITY_MAX - 1 - prio.length));
    els.prioForm.hidden = open >= PRIORITY_MAX;
    els.prioHint.textContent = open >= PRIORITY_MAX ? 'All six lines are taken. Finish one, or tap ⚡ to move it back.'
      : 'Tap ⚡ on any task to make it a top priority (up to 6).';
    const total = todayTasks().filter(t => !t.priority).length;
    els.empty.hidden = list.length > 0;
    els.empty.textContent = state.tagFilter ? `Nothing tagged ${state.tagFilter} here.` : state.filter === 'later' ? 'Nothing planned ahead. Add a task for tomorrow or any date 📅' : total === 0 ? 'Quiet page… write your first task above ✒️'
      : state.filter === 'done' ? 'Nothing ticked off yet. You’ve got this ✒️'
      : state.filter === 'active' ? 'Every task done. Encore? 🎸' : 'Quiet page… write your first task above ✒️';
    renderFooter();
  }

  function renderTags(tags) {
    els.tagRow.hidden = !tags.length;
    els.tagRow.replaceChildren(...(tags.length ? [null, ...tags] : []).map(t => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'tag-btn'; b.textContent = t || 'All'; b.dataset.tag = t || '';
      b.setAttribute('aria-pressed', String((state.tagFilter || null) === t));
      if (t) b.style.setProperty('--tc', tagColor(t));
      return b;
    }));
  }

  // Not finished yesterday (or earlier this week): ask what to do, instead of clearing them.
  function renderCarry() {
    const list = leftovers(), was = new Map([...els.carryList.querySelectorAll('input')].map(i => [i.value, i.checked]));
    els.carry.hidden = !list.length;
    els.carryTitle.textContent = `${list.length} unfinished ${list.length === 1 ? 'task' : 'tasks'} from ${list.every(t => t.day === dayKey(addDays(new Date(), -1))) ? 'yesterday' : 'earlier'}`;
    els.carryList.replaceChildren(...list.map(t => {
      const li = document.createElement('li'), label = document.createElement('label'), box = document.createElement('input'), span = document.createElement('span');
      box.type = 'checkbox'; box.value = t.id; box.checked = was.has(t.id) ? was.get(t.id) : true;
      span.textContent = t.text;
      label.append(box, span); li.appendChild(label);
      return li;
    }));
    carryButton();
  }
  function carryButton() {
    const boxes = [...els.carryList.querySelectorAll('input')], n = boxes.filter(b => b.checked).length;
    els.carryGo.textContent = !n ? 'Clear them' : n === boxes.length ? (n === 1 ? 'Move to today' : 'Move all to today') : `Move ${n}, clear ${boxes.length - n}`;
  }

  // Leave a text box alone while someone is typing in it.
  function renderNotes() {
    for (const [kind, el] of [['notes', els.notesText], ['reminders', els.remindText]]) {
      if (document.activeElement !== el && el.value !== state.notes[kind].body) el.value = state.notes[kind].body;
    }
  }

  function renderFooter() {
    const left = todayTasks().filter(t => !isDone(t)).length;
    els.left.textContent = `${left} task${left === 1 ? '' : 's'} left`;
    els.clear.disabled = !visibleTasks().some(t => !t.daily && t.done_at);
  }

  function renderStreak() {
    const s = streakInfo();
    els.card.dataset.state = s.status;
    els.streakNum.textContent = s.streak;
    els.streakUnit.textContent = s.streak === 1 ? 'day' : 'days';
    els.best.textContent = s.best;
    let msg;
    if (s.status === 'active') msg = s.streak >= 2 && s.streak >= s.best ? 'New personal best! 💪' : 'Streak safe for today ✅';
    else if (s.status === 'at-risk') msg = `⌛ Complete a task today or lose it! (${s.hoursLeft}h left)`;
    else msg = s.hadStreak ? 'Streak lost. Drop the needle again!' : 'Finish a task today to start a streak.';
    els.streakMsg.textContent = msg;
    els.heroStreak.dataset.state = s.status;
    els.heroStreakText.textContent = s.status === 'active' ? `${s.streak}-day streak · safe`
      : s.status === 'at-risk' ? `${s.streak}-day streak · ${s.hoursLeft}h left` : 'Start a streak';
  }

  function renderStats() {
    const today = state.log[dayKey()] || 0;
    const daysActive = Object.values(state.log).filter(n => n > 0).length;
    const vis = todayTasks();
    const pct = vis.length ? Math.round(vis.filter(isDone).length / vis.length * 100) : 0;
    els.statToday.textContent = today;
    els.statDays.textContent = daysActive;
    els.statPct.textContent = pct + '%';

    // 7-day VU meter
    const SEGS = 10;
    const days = Array.from({ length: 7 }, (_, i) => addDays(new Date(), i - 6));
    const counts = days.map(d => state.log[dayKey(d)] || 0);
    const max = Math.max(5, ...counts);
    const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
    els.vu.replaceChildren(...days.map((d, i) => {
      const col = document.createElement('div');
      col.className = 'vu-col' + (i === 6 ? ' today' : '');
      const lit = counts[i] ? Math.max(1, Math.round(counts[i] / max * SEGS)) : 0;
      const segs = Array.from({ length: SEGS }, (_, s) => `<span class="vu-seg${s < lit ? ' on' : ''}${s < lit && s >= SEGS - 2 ? ' hot' : ''}"></span>`).join('');
      col.innerHTML = `<span class="vu-count">${counts[i] || ''}</span><div class="vu-bar">${segs}</div><span class="vu-day">${escapeHTML(fmt.format(d).slice(0, 2))}</span>`;
      return col;
    }));
    els.vu.setAttribute('aria-label', 'Tasks completed, last 7 days: ' + days.map((d, i) => `${fmt.format(d)} ${counts[i]}`).join(', '));
  }

  function renderDate() {
    const d = new Date();
    els.ticketDay.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(d).toUpperCase();
    els.ticketDate.textContent = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(d);
    els.jMonth.textContent = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(d);
    els.jDate.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric' }).format(d);
  }

  function render(flipId) {
    renderDate(); renderList(flipId); renderNotes(); renderAlarms(); renderStreak(); renderStats();
  }

  function popStreak() {
    if (reducedMotion()) return;
    els.card.classList.remove('pop'); void els.card.offsetWidth; els.card.classList.add('pop');
    setTimeout(() => els.card.classList.remove('pop'), 800);
    sound.needleDrop();
  }

  function inkSplash(li) {
    if (reducedMotion()) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('class', 'splash'); svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<path d="M50 28C60 18 66 34 74 30C84 26 86 40 78 46C90 52 84 66 72 62C70 76 58 80 52 70C44 82 30 76 34 64C20 66 16 52 28 48C18 38 28 26 38 34C40 22 46 22 50 28Z" opacity=".55"/>'
      + '<circle cx="18" cy="22" r="4"/><circle cx="84" cy="30" r="3"/><circle cx="80" cy="80" r="5"/><circle cx="22" cy="78" r="3"/><circle cx="52" cy="10" r="2.5"/>';
    li.appendChild(svg);
    setTimeout(() => svg.remove(), 800);
  }

  /* ---------------- Toasts ---------------- */
  function toast(msg, { action, actionLabel, sticky = false, duration = 3500, onTap } = {}) {
    const el = document.createElement('div');
    el.className = 'toast' + (onTap ? ' tap' : '');
    el.setAttribute('role', 'status');
    const span = document.createElement('span'); span.textContent = msg; el.appendChild(span);
    if (action) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = actionLabel || 'OK';
      b.addEventListener('click', e => { e.stopPropagation(); action(); el.remove(); });
      el.appendChild(b);
    }
    if (onTap) el.addEventListener('click', () => { onTap(); el.remove(); });
    const top = [...document.querySelectorAll('dialog[open]')].pop();   // a pop-up covers the page: show it on top of that
    if (top && !top.contains(els.toasts)) top.appendChild(els.toasts);
    els.toasts.appendChild(el);
    if (!sticky) setTimeout(() => el.remove(), duration);
    return el;
  }

  /* ---------------- Theme ---------------- */
  const darkMQ = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => state.settings.theme === 'dark' || (state.settings.theme === 'auto' && darkMQ.matches);
  function applyTheme() {
    const t = state.settings.theme;
    if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
    try { localStorage.setItem('hustl:theme', t); } catch {}
    const dark = isDark();
    $('meta[name="theme-color"]').setAttribute('content', dark ? '#1d1510' : '#f7f0df');
    els.lamp.setAttribute('aria-pressed', String(dark));
    els.lamp.setAttribute('aria-label', dark ? 'Switch to daylight mode' : 'Switch to late night mode');
    $$('[data-theme-choice]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.themeChoice === t)));
  }
  const COLORS = [['amber', 'Amber', '#c8642b'], ['ocean', 'Ocean', '#2f6fa3'], ['forest', 'Forest', '#3f7a46'], ['rose', 'Rose', '#b4466e'], ['plum', 'Plum', '#7a4fa0'], ['slate', 'Slate', '#546170']];
  function applyColor() {
    const c = COLORS.some(x => x[0] === state.settings.color) ? state.settings.color : 'amber';
    if (c === 'amber') delete document.documentElement.dataset.color; else document.documentElement.dataset.color = c;
    try { localStorage.setItem('hustl:color', c); } catch {}
    $$('#colorRow [data-color]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.color === c)));
  }
  async function setSettings(patch) {
    Object.assign(state.settings, patch);
    await store.set('settings', state.settings);
    applyTheme(); applyColor();
  }

  /* ---------------- Navigation ---------------- */
  // Back (Android button / gesture) works like an app: Chats or Settings → back to the to-do list.
  let screenPushed = false;
  function showScreen(name, { nav = false } = {}) {
    if (!['tasks', 'chats', 'ai', 'money', 'settings'].includes(name)) name = 'tasks';
    if (nav && name === 'tasks' && screenPushed && history.state && history.state.screen) { screenPushed = false; history.back(); return; }
    if (nav && name !== 'tasks' && !screenPushed && location.hash !== '#' + name) {
      history.pushState({ screen: name }, '', '#' + name);
      screenPushed = true;
    }
    if (name === 'tasks') screenPushed = false;
    $$('.screen').forEach(s => { s.hidden = s.id !== 'screen-' + name; });
    $$('.radio-key').forEach(b => {
      if (b.dataset.screen === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    window.scrollTo(0, 0);
    emit('screen', name);
  }

  /* ---------------- Backup ---------------- */
  function exportJSON() {
    const data = { app: 'hustl', version: 2, exported_at: nowISO(), tasks: state.tasks, log: state.log, notes: state.notes, alarms: state.alarms,
      expenses: state.expenses, incomes: state.incomes, repeats: state.repeats, budget: state.budget, goals: state.goals, goalMoves: state.goalMoves, plans: state.plans, decks: state.decks, templates: state.templates, countdowns: state.countdowns };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `hustl-backup-${dayKey()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Backup saved 📼');
  }
  async function importJSON(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return toast('That file is too large for a backup.');
    try {
      const data = JSON.parse(await file.text());
      if (!data || !Array.isArray(data.tasks) || typeof data.log !== 'object') throw new Error('bad');
      const r = await mergeData(data);
      if (Array.isArray(data.alarms)) await mergeAlarms(data.alarms);
      if (Array.isArray(data.expenses)) await mergeExpenses(data.expenses);
      if (Array.isArray(data.incomes)) await mergeIncomes(data.incomes);
      if (Array.isArray(data.repeats)) { await mergeRepeats(data.repeats); await runRepeats({ quiet: true }); }
      if (data.budget && typeof data.budget === 'object') await mergeBudget(data.budget);
      if (Array.isArray(data.goals)) await mergeGoals(data.goals);
      if (Array.isArray(data.goalMoves)) await mergeGoalMoves(data.goalMoves);
      if (Array.isArray(data.plans)) await mergePlans(data.plans);
      if (Array.isArray(data.decks)) await mergeDecks(data.decks);
      if (Array.isArray(data.templates)) await mergeTemplates(data.templates);
      if (Array.isArray(data.countdowns)) await mergeCountdowns(data.countdowns);
      if (data.notes && typeof data.notes === 'object') await mergeNotes(NOTE_KINDS.map(kind => ({ kind, ...(data.notes[kind] || {}) })));
      toast(`Imported ${r.tasks} task${r.tasks === 1 ? '' : 's'} 🎶`);
    } catch { toast("Couldn't read that backup file."); }
  }

  /* ---------------- Install experience ---------------- */
  let deferredPrompt = null;
  const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function updateInstallUI() {
    const can = !!deferredPrompt && !isStandalone();
    els.install.hidden = !can; els.install2.hidden = !can;
    if (isStandalone()) els.installNote.textContent = 'Installed — you\'re running Hustl as an app. 🎧';
    else if (isIOS()) els.installNote.textContent = 'On iPhone/iPad: tap Share → Add to Home Screen.';
  }
  async function promptInstall() {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    try { await deferredPrompt.userChoice; } catch {}
    deferredPrompt = null; updateInstallUI();
  }
  function setupInstall() {
    addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; updateInstallUI(); });
    addEventListener('appinstalled', () => { deferredPrompt = null; updateInstallUI(); toast('Installed. Find "Hustl" with your apps 🎧'); });
    els.install.addEventListener('click', promptInstall);
    els.install2.addEventListener('click', promptInstall);
    updateInstallUI();
  }

  /* ---------------- Phone app: install card, Back button, keyboard, badge, haptics ---------------- */
  const isPhone = () => matchMedia('(pointer: coarse)').matches || /android|iphone|ipad|ipod/i.test(navigator.userAgent);
  const canBuzz = () => !navigator.userActivation || navigator.userActivation.hasBeenActive;   // browsers refuse before the first tap
  const buzz = ms => { try { if (isPhone() && canBuzz()) navigator.vibrate?.(ms); } catch {} };

  // The card at the top of Tasks: first install Hustl (phones), then allow notifications so alarms
  // reach you even when it's closed. "Not now" hides that step for a week.
  function phoneStep() {
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    if (isPhone() && !isStandalone()) {
      if (isIOS()) return { key: 'install-ios', title: 'Add Hustl to your Home Screen', go: 'How?',
        text: 'It opens like an app and works offline. On iPhone, reminders can only reach you when Hustl is closed if it’s installed.' };
      return { key: 'install', title: 'Install Hustl on your phone', go: deferredPrompt ? 'Install' : 'How?',
        text: 'It opens like an app, works offline, and reminder alarms reach you even when it’s closed.' };
    }
    if (perm === 'default') return { key: 'notify', title: 'Turn on reminder alarms', go: 'Turn on',
      text: 'Allow notifications so your reminders ring even when Hustl is closed.' };
    if (perm === 'denied') return { key: 'denied', title: 'Reminder alarms are blocked', go: 'OK',
      text: isPhone() ? 'Turn on notifications for Hustl in your phone’s Settings → Apps → Notifications.' : 'Allow notifications for this site in your browser’s settings.' };
    return null;
  }
  function renderPhoneCard() {
    if (!els.phoneCard) return;
    const step = phoneStep();
    let hidden = !step;
    if (step) { try { hidden = Date.now() < Number(localStorage.getItem('hustl:card:' + step.key) || 0); } catch {} }
    els.phoneCard.hidden = hidden;
    if (hidden) return;
    els.phoneCard.dataset.step = step.key;
    els.phoneTitle.textContent = step.title;
    els.phoneText.textContent = step.text;
    els.phoneGo.textContent = step.go;
  }
  async function phoneCardGo() {
    const key = els.phoneCard.dataset.step;
    if (key === 'install' && deferredPrompt) await promptInstall();
    else if (key === 'install') toast('In Chrome, tap ⋮ (top right) → Install app (or Add to Home screen).', { sticky: true, actionLabel: 'Got it', action: () => {} });
    else if (key === 'install-ios') toast('In Safari, tap Share (the square with ↑), scroll down, tap Add to Home Screen, then Add.', { sticky: true, actionLabel: 'Got it', action: () => {} });
    else if (key === 'notify') await askNotifications();
    else if (key === 'denied') hidePhoneCard();
    renderPhoneCard();
  }
  function hidePhoneCard() {
    try { localStorage.setItem('hustl:card:' + els.phoneCard.dataset.step, String(Date.now() + 7 * 864e5)); } catch {}
    renderPhoneCard();
  }

  // App icon badge: unread chats + overdue reminders (where the phone supports it).
  const badgeParts = {};
  function setBadge(part, n) {
    badgeParts[part] = n || 0;
    const total = Object.values(badgeParts).reduce((a, b) => a + b, 0);
    try { if (total) navigator.setAppBadge?.(total); else navigator.clearAppBadge?.(); } catch {}
  }

  function setupPhone() {
    els.phoneGo.addEventListener('click', phoneCardGo);
    els.phoneClose.addEventListener('click', hidePhoneCard);
    addEventListener('appinstalled', renderPhoneCard);
    addEventListener('beforeinstallprompt', () => setTimeout(renderPhoneCard, 0));
    renderPhoneCard();

    // Back closes the open pop-up first (instead of leaving the app).
    // Closing a pop-up goes back itself, a moment later: that one must not close a pop-up opened in between.
    let ourBacks = 0;
    const show = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      show.call(this);
      if (this.dataset.hist) return;
      this.dataset.hist = '1';
      history.pushState({ ...(history.state || {}), dlg: this.id }, '');
      this.addEventListener('close', () => {
        delete this.dataset.hist;
        if (this.contains(els.toasts)) ([...document.querySelectorAll('dialog[open]')].pop() || document.body).appendChild(els.toasts);
        if (history.state && history.state.dlg === this.id) { ourBacks++; setTimeout(() => { ourBacks = 0; }, 600); history.back(); }
      }, { once: true });
    };
    addEventListener('popstate', () => {
      if (ourBacks) { ourBacks--; return; }
      const top = [...document.querySelectorAll('dialog[open]')].pop();
      if (top && top.dataset.hist && 'keep' in top.dataset) { history.pushState({ ...(history.state || {}), dlg: top.id }, ''); return; }   // a code shown only once: Back leaves it open
      if (top && top.dataset.hist && !(history.state && history.state.dlg === top.id)) top.close();
    });

    // On-screen keyboard open → hide the bottom menu so the box you type in stays visible.
    const vv = window.visualViewport;
    if (vv) {
      const kb = () => document.body.classList.toggle('kb-open', isPhone() && innerHeight - vv.height > 150);
      vv.addEventListener('resize', kb);
      addEventListener('focusout', () => setTimeout(kb, 300));
    }
  }

  /* ---------------- Service worker + update toast ---------------- */
  function setupSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    // Reload only when the user accepted an update (not when the first SW claims the page).
    let updateAccepted = false, refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (updateAccepted && !refreshing) { refreshing = true; location.reload(); }
    });
    navigator.serviceWorker.register('./sw.js').then(reg => {
      const offer = w => toast('Update available, tap to refresh', { sticky: true, onTap: () => { updateAccepted = true; w.postMessage('SKIP_WAITING'); } });
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw && nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) offer(nw);
        });
      });
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(err => console.warn('SW registration failed', err));
  }

  /* ---------------- Day rollover ---------------- */
  let midnightTimer = null;
  function scheduleMidnight() {
    clearTimeout(midnightTimer);
    const now = new Date();
    const next = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1);
    midnightTimer = setTimeout(() => { rollOver(); repeatsSoon(); render(); scheduleMidnight(); emit('day', null); }, next - now + 1000);
  }

  // A new day: finished one-day tasks from earlier days vanish (repeating ones come back unticked by themselves).
  // Unfinished ones wait in the "unfinished" card for up to a week.
  // Removed with a sync-able delete, so every device agrees. The streak log is untouched.
  async function rollOver() {
    const today = dayKey(), weekAgo = dayKey(addDays(new Date(), -7)), ts = nowISO();
    const gone = state.tasks.filter(t => !t.deleted && !t.daily && t.day && t.day < today && (t.done_at || t.day < weekAgo));
    gone.forEach(t => { t.deleted = true; t.updated_at = ts; });
    if (gone.length) { await store.putTasks(gone); emit('tasks', gone); }
    return gone.length;
  }

  // Tasks from before daily tasks existed have no day: give them today, so the update clears nothing.
  async function giveTasksADay() {
    const today = dayKey();
    const old = state.tasks.filter(t => !t.deleted && !t.daily && !t.day);
    old.forEach(t => { t.day = today; });
    if (old.length) await store.putTasks(old);
  }

  /* ---------------- Events ---------------- */
  let openTaskEdit = () => {}, openAlarmEdit = () => {};   // set in bind()

  // Seven day buttons (Monday first). .mask reads or sets the chosen days.
  function weekdayPicker(box) {
    let mask = 0;
    const btns = DAY_ORDER.map(n => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'day-btn'; b.textContent = dayName(n, 'narrow'); b.dataset.day = n;
      b.setAttribute('aria-label', dayName(n, 'long')); b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => set(mask ^ (1 << n)));
      return b;
    });
    const set = m => { mask = m; btns.forEach(b => b.setAttribute('aria-pressed', String(!!(m & (1 << b.dataset.day))))); };
    box.replaceChildren(...btns);
    return { get mask() { return mask; }, set mask(m) { set(m); } };
  }

  function bind() {
    const onAdd = (form, input, opts) => form.addEventListener('submit', async e => {
      e.preventDefault();
      const { text, tag } = splitTag(input.value);
      input.value = '';
      if (opts.priority && openPriorities() >= PRIORITY_MAX) { toast('Top Priorities holds six. Finish one first ✒️'); return; }
      const when = opts.smart && window.HustlWhen ? window.HustlWhen.take(text) : null;   // "call mom tomorrow 6pm" (when.js)
      const t = await addTask(when ? when.text : text, { priority: !!opts.priority, daily: when ? when.daily : !!opts.daily, day: when ? when.day : opts.day, weekdays: when ? when.weekdays : opts.weekdays, tag });
      if (!t) { input.focus(); return; }
      if (when) {
        let rung = null;
        if (when.time) {
          const [h, m] = when.time.split(':').map(Number), at = new Date(); at.setHours(h, m, 0, 0);
          if (!when.at && at <= new Date()) at.setDate(at.getDate() + 1);
          const r = await addAlarm(t.text, when.at || at, when.daily ? (when.weekdays ? { repeat: 'week', weekdays: when.weekdays } : { repeat: 'day' }) : {}, { quiet: true });
          if (r.error) toast(r.error); else rung = r.alarm;
        }
        toast(`${window.HustlWhen.describe(when)}${rung ? ' · reminder set' : ''}`, { duration: 4500 });
      } else if (opts.added) opts.added(t);
      if (t.tag && state.tagFilter && t.tag !== state.tagFilter) state.tagFilter = null;   // show what was just added
      else if (!t.tag && state.tagFilter) state.tagFilter = null;
      if (state.filter === 'done' || (state.filter === 'later' && !isLater(t))) setFilter('active', false);
      render(t.id);
      // ready for the next one, unless you've already moved on to another box
      if (document.activeElement === document.body || form.contains(document.activeElement)) input.focus();
    });
    // Adding a task asks when: today, tomorrow, a date, every day, or chosen weekdays.
    let kind = 'once';
    const addDaysPick = weekdayPicker(els.kindDays);
    const setKind = k => {
      kind = k;
      els.kinds.forEach(b => b.setAttribute('aria-checked', String(b.dataset.kind === k)));
      els.kindDate.hidden = k !== 'date'; els.kindDays.hidden = k !== 'weekly'; els.kindAdd.hidden = k !== 'date' && k !== 'weekly';
      if (k === 'date') { els.kindDate.min = dayKey(); if (!els.kindDate.value || els.kindDate.value < dayKey()) els.kindDate.value = dayKey(addDays(new Date(), 1)); }
      if (k === 'weekly' && !addDaysPick.mask) addDaysPick.mask = 1 << new Date().getDay();
    };
    els.kinds.forEach(b => b.addEventListener('click', () => {
      setKind(b.dataset.kind);
      if (kind === 'date' || kind === 'weekly') { els.form.classList.add('picking'); return; }   // choose the date or days first
      if (els.input.value.trim()) els.form.requestSubmit(); else els.input.focus();
    }));
    const addOpts = {
      get smart() { return kind === 'once'; },
      get daily() { return kind === 'daily' || kind === 'weekly'; },
      get weekdays() { return kind === 'weekly' ? addDaysPick.mask : null; },
      get day() { return kind === 'tomorrow' ? dayKey(addDays(new Date(), 1)) : kind === 'date' ? els.kindDate.value : null; },
      added: t => {
        if (!t.daily) { if (t.day > dayKey()) toast(`📅 Planned for ${dayText(t.day)}. It’s under Later until then.`); }
        else if (t.weekdays) toast(`↻ Added for every ${maskText(t.weekdays)}.`);
        else toast('↻ Daily task added: it’ll be here every day until you remove it.');
      },
    };
    const problem = () => (kind === 'weekly' && !addDaysPick.mask ? 'Pick at least one day.'
      : kind === 'date' && !(cleanDay(els.kindDate.value) >= dayKey()) ? 'Pick today or a later date.' : '');
    els.form.addEventListener('submit', e => {
      // "Open voice mode" typed (or said) as a task: voice mode opens instead (voicemode.js)
      if (window.HustlVoiceMode && window.HustlVoiceMode.wants(els.input.value)) { e.preventDefault(); e.stopImmediatePropagation(); els.input.value = ''; els.input.dispatchEvent(new Event('input', { bubbles: true })); window.HustlVoiceMode.open(); return; }
      const bad = els.input.value.trim() && problem();
      if (bad) { e.preventDefault(); e.stopImmediatePropagation(); toast(bad); return; }
      setTimeout(() => { setKind('once'); els.form.classList.remove('picking'); addDaysPick.mask = 0; els.kindDate.value = ''; }, 0);   // back to "Just today" for the next one (after the task is saved)
    });
    onAdd(els.form, els.input, addOpts);
    els.carryList.addEventListener('change', carryButton);
    els.carryGo.addEventListener('click', async () => {
      const ids = [...els.carryList.querySelectorAll('input')].filter(b => b.checked).map(b => b.value);
      const before = leftovers().map(t => ({ ...t }));
      const n = await carryOver(ids);
      render();
      toast(n ? `${n} ${n === 1 ? 'task' : 'tasks'} moved to today` : 'Cleared', { actionLabel: 'Undo', duration: 6000, action: async () => {
        const ts = nowISO(), back = before.map(o => { const t = state.tasks.find(x => x.id === o.id); if (t) Object.assign(t, o, { updated_at: ts }); return t; }).filter(Boolean);
        await store.putTasks(back); emit('tasks', back); render();
      } });
    });
    // keep the choice on screen while there's text (a tap on it can take focus away on iPhone)
    els.input.addEventListener('input', () => els.form.classList.toggle('has-text', !!els.input.value.trim()));
    els.form.addEventListener('submit', () => setTimeout(() => els.form.classList.toggle('has-text', !!els.input.value.trim()), 0));
    onAdd(els.prioForm, els.prioInput, { priority: true });

    const onListClick = async e => {
      const li = e.target.closest('.task'); if (!li) return;
      const id = li.dataset.id;
      if (e.target.closest('.task-grip')) return;
      if (e.target.closest('.steps-head')) { if (openSteps.has(id)) openSteps.delete(id); else openSteps.add(id); renderList(); return; }
      const stepBox = e.target.closest('.step-check');
      if (stepBox) {
        const r = await toggleStep(id, stepBox.dataset.step);
        if (!r) return;
        const n = stepCount(r.task);
        renderList();
        buzz(8);
        if (n.done === n.all && !isDone(r.task)) toast('All steps done ✓', { actionLabel: 'Tick the task', action: async () => { if (!isDone(r.task)) { await toggleTask(id); render(); } } });
        return;
      }
      if (e.target.closest('.task-steps')) return;
      const inPrio = !!li.closest('#prioList');
      if (e.target.closest('.task-check')) {
        const r = await toggleTask(id); if (!r) return;
        const nowDone = isDone(r.task);
        li.classList.toggle('done', nowDone);
        const btn = $('.task-check', li);
        btn.setAttribute('aria-pressed', String(nowDone));
        btn.setAttribute('aria-label', (nowDone ? 'Mark not done: ' : 'Mark done: ') + r.task.text);
        if (nowDone) { inkSplash(li); sound.strum(); buzz(12); }
        renderStreak(); renderStats();
        if (r.streakUp) popStreak();
        if (inPrio || !matchesFilter(r.task)) {
          // let the tick and the ink show, then tidy the list (done priorities move below open ones)
          const delay = reducedMotion() ? 0 : 750;
          setTimeout(() => {
            if (!inPrio && !reducedMotion()) li.classList.add('fade-out');
            setTimeout(() => renderList(), inPrio || reducedMotion() ? 0 : 420);
          }, delay);
        } else renderFooter();
      } else if (e.target.closest('.task-prio')) {
        const r = await togglePriority(id);
        if (r && r.full) return toast('Top Priorities holds six. Finish one, or move one back first ✒️');
        render(id);
      } else if (e.target.closest('.task-del')) {
        const t = state.tasks.find(x => x.id === id);
        await deleteTask(id);
        if (t && t.daily) toast(t.weekdays ? 'Repeating task removed: it won’t come back.' : 'Daily task removed: it won’t come back tomorrow.', { actionLabel: 'Undo', duration: 6000, action: async () => {
          t.deleted = false; t.updated_at = nowISO(); await store.putTasks([t]); emit('tasks', [t]); render(t.id);
        } });
        if (reducedMotion()) { render(); return; }
        li.classList.add('leaving');
        setTimeout(render, 430);
      } else if (e.target.closest('.task-text')) openTaskEdit(id);
    };
    els.tagRow.addEventListener('click', e => { const b = e.target.closest('.tag-btn'); if (!b) return; state.tagFilter = b.dataset.tag || null; renderList(); });
    els.reorder.addEventListener('click', () => { state.reorder = !state.reorder; renderList(); if (state.reorder) toast('Drag a task by its handle ≡'); });
    // Dragging by the handle (touch, pen or mouse), or the arrow keys on it.
    const drop = async li => {
      const near = dir => { let n = li[dir]; while (n && !n.classList.contains('task')) n = n[dir]; return n ? n.dataset.id : null; };
      await moveTask(li.dataset.id, near('previousElementSibling'), near('nextElementSibling'));
    };
    const onGrip = e => {
      const grip = e.target.closest('.task-grip'); if (!grip || (e.pointerType === 'mouse' && e.button)) return;
      e.preventDefault();
      const li = grip.closest('.task'), ul = li.parentElement;
      let moved = false, y = e.clientY, raf = 0;
      dragging = true; li.classList.add('dragging'); buzz(10);
      const place = () => {
        const others = [...ul.querySelectorAll('.task')].filter(x => x !== li);
        const next = others.find(x => { const r = x.getBoundingClientRect(); return y < r.top + r.height / 2; });
        const want = next || null, last = others[others.length - 1];
        if (want) { if (li.nextElementSibling !== want) { ul.insertBefore(li, want); moved = true; } }
        else if (last && last.nextElementSibling !== li) { last.after(li); moved = true; }
      };
      const scroll = () => {
        const top = 90, bottom = innerHeight - 120, d = y < top ? -(top - y) / 6 : y > bottom ? (y - bottom) / 6 : 0;
        if (d) { scrollBy(0, d); place(); }
        raf = requestAnimationFrame(scroll);
      };
      raf = requestAnimationFrame(scroll);
      const move = ev => { if (ev.pointerId !== e.pointerId) return; y = ev.clientY; place(); };
      const end = async ev => {
        if (ev.pointerId !== e.pointerId) return;
        removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
        cancelAnimationFrame(raf);
        li.classList.remove('dragging');
        if (moved && ev.type === 'pointerup') await drop(li);
        dragging = false;
        if (moved || redrawAfterDrag) { redrawAfterDrag = false; renderList(); }
      };
      addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
    };
    const onGripKey = async e => {
      const grip = e.target.closest('.task-grip'), dir = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!grip || !dir) return;
      e.preventDefault();
      const li = grip.closest('.task'), all = [...li.parentElement.querySelectorAll('.task')], i = all.indexOf(li), to = all[i + dir];
      if (!to) return;
      if (dir < 0) to.before(li); else to.after(li);
      await drop(li);
      renderList();
      const again = $$('#taskList .task, #prioList .task').find(x => x.dataset.id === li.dataset.id);
      if (again) $('.task-grip', again).focus();
    };
    for (const ul of [els.list, els.prioList]) { ul.addEventListener('pointerdown', onGrip); ul.addEventListener('keydown', onGripKey); }
    els.list.addEventListener('click', onListClick);
    els.prioList.addEventListener('click', onListClick);
    // Enter or Space on a task's or reminder's words opens it, like a button
    const keyOpens = (sel) => e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches(sel)) { e.preventDefault(); e.target.click(); } };
    els.list.addEventListener('keydown', keyOpens('.task-text'));
    els.prioList.addEventListener('keydown', keyOpens('.task-text'));
    els.alarmList.addEventListener('keydown', keyOpens('.alarm-main'));

    // Editing a task
    const te = { dlg: $('#taskEditDlg'), form: $('#taskEditForm'), text: $('#taskEditText'), msg: $('#taskEditMsg'), date: $('#taskEditDate'), dateRow: $('#taskEditDateRow'), days: $('#taskEditDays'), kinds: $$('#taskEditForm [data-edit-kind]'),
      steps: $('#taskEditSteps'), newStep: $('#taskEditNewStep'), addStep: $('#taskEditAddStep'), tags: $('#taskEditTags'), newTag: $('#taskEditNewTag'), focus: $('#taskEditFocus') };
    const teDays = weekdayPicker(te.days);
    let teId = null, teNow = 'once', teSteps = [], teTag = null;
    const teDrawSteps = () => {
      te.steps.replaceChildren(...teSteps.map((s, i) => {
        const li = document.createElement('li'), inp = document.createElement('input'), x = document.createElement('button');
        inp.type = 'text'; inp.className = 'field'; inp.maxLength = STEP_LEN; inp.value = s.t; inp.setAttribute('aria-label', `Step ${i + 1}`);
        inp.addEventListener('input', () => { s.t = inp.value; });
        inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); te.newStep.focus(); } });
        x.type = 'button'; x.className = 'icon-plain'; x.textContent = '✕'; x.setAttribute('aria-label', `Remove step ${i + 1}`);
        x.addEventListener('click', () => { teSteps.splice(i, 1); teDrawSteps(); });
        li.append(inp, x);
        return li;
      }));
      te.newStep.parentElement.hidden = teSteps.length >= STEP_MAX;
    };
    const teAddStep = () => {
      const v = te.newStep.value.trim();
      if (v && teSteps.length < STEP_MAX) { teSteps.push({ id: shortId(), t: v.slice(0, STEP_LEN), d: null }); te.newStep.value = ''; teDrawSteps(); }
      te.newStep.focus();
    };
    te.addStep.addEventListener('click', teAddStep);
    te.newStep.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); teAddStep(); } });
    const teDrawTags = () => {
      const all = [...new Set([...Object.keys(TAGS), ...usedTags(), ...(teTag ? [teTag] : [])])];
      te.tags.replaceChildren(...[null, ...all].map(t => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'tag-btn'; b.textContent = t || 'None'; b.setAttribute('aria-pressed', String(teTag === t));
        if (t) b.style.setProperty('--tc', tagColor(t));
        b.addEventListener('click', () => { teTag = t; te.newTag.value = ''; teDrawTags(); });
        return b;
      }));
    };
    te.newTag.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); const t = cleanTag(te.newTag.value); if (t) { teTag = t; te.newTag.value = ''; teDrawTags(); } } });
    $('#taskEditGive').addEventListener('click', () => { const t = state.tasks.find(x => x.id === teId); te.dlg.close(); if (t && window.HustlGive) window.HustlGive.open(t); });
    te.focus.addEventListener('click', () => { const t = state.tasks.find(x => x.id === teId); te.dlg.close(); if (t && window.HustlFocus) window.HustlFocus.open(t); });
    const teKind = k => {
      teNow = k;
      te.kinds.forEach(b => b.setAttribute('aria-checked', String(b.dataset.editKind === k)));
      te.dateRow.hidden = k !== 'once'; te.days.hidden = k !== 'weekly';
      if (k === 'weekly' && !teDays.mask) teDays.mask = 1 << new Date().getDay();
    };
    openTaskEdit = id => {
      const t = state.tasks.find(x => x.id === id && !x.deleted);
      if (!t) return;
      teId = id; te.text.value = t.text; te.msg.textContent = '';
      te.date.value = t.daily ? dayKey() : t.day || dayKey(); te.date.min = te.date.value < dayKey() ? te.date.value : dayKey();
      teDays.mask = t.weekdays || 0;
      teSteps = (t.subtasks || []).map(s => ({ ...s })); te.newStep.value = ''; teDrawSteps();
      teTag = t.tag || null; te.newTag.value = ''; teDrawTags();
      teKind(!t.daily ? 'once' : t.weekdays ? 'weekly' : 'daily');
      te.dlg.showModal();
      window.dispatchEvent(new CustomEvent('hustl:task-edit', { detail: { id } }));   // photos.js, templates.js
    };
    te.kinds.forEach(b => b.addEventListener('click', () => teKind(b.dataset.editKind)));
    te.text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); te.form.requestSubmit(); } });
    $('#taskEditCancel').addEventListener('click', () => te.dlg.close());
    te.form.addEventListener('submit', async e => {
      e.preventDefault();
      if (teNow === 'weekly' && !teDays.mask) { te.msg.textContent = 'Pick at least one day.'; return; }
      const r = await editTask(teId, { text: te.text.value.replace(/\s*\n\s*/g, ' '), daily: teNow !== 'once', weekdays: teNow === 'weekly' ? teDays.mask : null, day: te.date.value,
        steps: te.newStep.value.trim() ? [...teSteps, { t: te.newStep.value }] : teSteps, tag: te.newTag.value.trim() ? te.newTag.value : teTag });
      if (r.error) { te.msg.textContent = r.error; te.text.focus(); return; }
      te.dlg.close(); render(); toast('Saved ✓');
    });

    // Editing a reminder
    const ae = { dlg: $('#alarmEditDlg'), form: $('#alarmEditForm'), text: $('#alarmEditText'), at: $('#alarmEditAt'), msg: $('#alarmEditMsg'), repeat: $('#alarmEditRepeat'), days: $('#alarmEditDays') };
    const aeDays = weekdayPicker(ae.days);
    let aeId = null;
    const aeShow = () => { ae.days.hidden = ae.repeat.value !== 'week'; if (ae.repeat.value === 'week' && !aeDays.mask) aeDays.mask = 1 << (isNaN(new Date(ae.at.value)) ? new Date() : new Date(ae.at.value)).getDay(); };
    ae.repeat.addEventListener('change', aeShow);
    openAlarmEdit = id => {
      const a = state.alarms.find(x => x.id === id && !x.deleted);
      if (!a) return;
      aeId = id; ae.text.value = a.text; ae.at.value = localInputValue(new Date(a.due_at)); ae.msg.textContent = '';
      ae.repeat.value = a.repeat || ''; aeDays.mask = a.weekdays || 0; aeShow();
      ae.dlg.showModal();
    };
    $('#alarmEditCancel').addEventListener('click', () => ae.dlg.close());
    ae.form.addEventListener('submit', async e => {
      e.preventDefault();
      if (ae.repeat.value === 'week' && !aeDays.mask) { ae.msg.textContent = 'Pick at least one day.'; return; }
      const r = await editAlarm(aeId, ae.text.value, ae.at.value, { repeat: ae.repeat.value || null, weekdays: aeDays.mask });
      if (r.error) { ae.msg.textContent = r.error; return; }
      ae.dlg.close(); toast(r.alarm.done_at ? 'Saved ✓' : `⏰ Saved: ${fmtAlarmTime(r.alarm.due_at)}`);
    });

    // Notes & Ideas / Important Reminders: save shortly after typing stops, and straight away on leaving the box.
    for (const [kind, el, saved] of [['notes', els.notesText, els.notesSaved], ['reminders', els.remindText, els.remindSaved]]) {
      let timer = null, hide = null;
      const save = async () => {
        clearTimeout(timer); timer = null;
        await setNote(kind, el.value);
        saved.textContent = 'Saved ✓'; saved.classList.add('on');
        clearTimeout(hide); hide = setTimeout(() => saved.classList.remove('on'), 1600);
      };
      el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(save, 600); });
      el.addEventListener('blur', () => { if (timer) save(); else renderNotes(); });
    }

    $$('.ftab').forEach(b => b.addEventListener('click', () => setFilter(b.dataset.filter)));
    // Important Reminders: set an alarm
    const alarmDays = weekdayPicker(els.alarmDays);
    els.alarmRepeat.addEventListener('change', () => {
      els.alarmDays.hidden = els.alarmRepeat.value !== 'week';
      if (els.alarmRepeat.value === 'week' && !alarmDays.mask) alarmDays.mask = 1 << (isNaN(new Date(els.alarmAt.value)) ? new Date() : new Date(els.alarmAt.value)).getDay();
    });
    els.alarmForm.addEventListener('submit', async e => {
      e.preventDefault();
      if (!els.alarmText.value.trim()) { els.alarmText.focus(); return toast('What should we remind you about?'); }
      await askNotifications();   // the first reminder is a good moment to ask (it needs a tap)
      const r = await addAlarm(els.alarmText.value, els.alarmAt.value, { repeat: els.alarmRepeat.value, weekdays: alarmDays.mask });
      if (r.error) return toast(r.error);
      els.alarmText.value = ''; els.alarmRepeat.value = ''; alarmDays.mask = 0; els.alarmDays.hidden = true;
      toast(`⏰ Alarm set for ${fmtAlarmTime(r.alarm.due_at)}${r.alarm.repeat ? `, ${repeatText(r.alarm)}` : ''}`);
      buzz(20);
      renderPhoneCard();
    });
    els.alarmText.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); els.alarmForm.requestSubmit(); } });
    els.alarmAllow.addEventListener('click', askNotifications);
    els.alarmList.addEventListener('click', async e => {
      const li = e.target.closest('.alarm');
      if (li && e.target.closest('.task-del')) { await deleteAlarm(li.dataset.id); toast('Reminder deleted'); }
      else if (li && e.target.closest('.alarm-main')) openAlarmEdit(li.dataset.id);
    });
    els.alarmDone.addEventListener('click', async () => { const id = ringing; closeAlarm(); if (!id) return; const a = await completeAlarm(id); if (a && a.repeat) toast(`Done ✓ Next: ${fmtAlarmTime(a.due_at)}`); });
    els.alarmSnooze.addEventListener('click', async () => {
      const id = ringing; closeAlarm();
      if (id) { await snoozeAlarm(id); toast(`Snoozed for ${SNOOZE_MIN} minutes 💤`); }
    });
    // Closed with Esc or the phone's Back: leave it overdue in the list, and show the next one. (While locked it is only put away.)
    els.alarmDlg.addEventListener('close', () => {
      if (!ringing || document.documentElement.classList.contains('locked')) return;
      ringing = null; setTimeout(showNextAlarm, 0);
    });
    // Snooze / Done tapped on a system notification (sent here by the service worker)
    navigator.serviceWorker?.addEventListener('message', async e => {
      const m = e.data || {};
      if (m.type === 'push') {   // a push arrived while Hustl is open and in front: ring here / fetch the new reminder
        if (m.data && m.data.kind === 'summary') toast(`${m.data.title}: ${String(m.data.body || '').split('\n')[0]}`, { duration: 8000 });
        if (m.data && ['chat', 'group', 'evening'].includes(m.data.kind)) { emit('push', m.data); return; }   // chat.js fetches it (and shows it, unless that chat is open)
        if (m.data && m.data.kind === 'report') { toast('⚑ ' + m.data.body, { duration: 8000 }); emit('push', m.data); return; }
        if (m.data && ['bill', 'split', 'list', 'friend'].includes(m.data.kind)) { toast(`${m.data.title}: ${m.data.body}`, { duration: 8000 }); emit('push', m.data); return; }
        scheduleAlarms();
        if (window.HustlSync) window.HustlSync.syncNow();
        return;
      }
      if (['chat', 'reports', 'splits', 'bills', 'lists', 'groups', 'evening', 'given', 'challenges', 'study'].includes(m.type)) { emit('open', { type: m.type, id: m.id }); return; }
      if (m.type !== 'alarm' || !m.id) return;
      if (ringing === m.id) closeAlarm();
      if (m.action === 'done') await completeAlarm(m.id);
      else if (m.action === 'snooze') await snoozeAlarm(m.id);
    });
    // Unlock audio on the first tap, so an alarm can sound later.
    addEventListener('pointerdown', () => { try { (alarmAudio ||= new (window.AudioContext || window.webkitAudioContext)()).resume?.(); } catch {} }, { once: true });

    els.clear.addEventListener('click', async () => {
      const n = await clearCompleted();
      render();
      if (n) toast(`Cleared ${n} finished task${n === 1 ? '' : 's'}. Your streak is untouched.`);
    });

    $$('.radio-key').forEach(b => b.addEventListener('click', () => showScreen(b.dataset.screen, { nav: true })));
    addEventListener('hashchange', () => showScreen(location.hash.slice(1)));
    els.heroStreak.addEventListener('click', () => els.card.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' }));

    els.lamp.addEventListener('click', () => setSettings({ theme: isDark() ? 'light' : 'dark' }));
    $$('[data-theme-choice]').forEach(b => b.addEventListener('click', () => setSettings({ theme: b.dataset.themeChoice })));
    $('#colorRow').replaceChildren(...COLORS.map(([k, name, hex]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'color-dot'; b.dataset.color = k; b.setAttribute('role', 'radio'); b.setAttribute('aria-label', name); b.title = name;
      b.style.setProperty('--c', hex); b.append(document.createElement('i'), Object.assign(document.createElement('span'), { textContent: name }));
      b.addEventListener('click', () => setSettings({ color: k }));
      return b;
    }));
    applyColor();
    darkMQ.addEventListener?.('change', applyTheme);
    els.sound.addEventListener('change', () => { setSettings({ sound: els.sound.checked }); if (els.sound.checked) sound.strum(); });

    $('#exportBtn').addEventListener('click', exportJSON);
    $('#importFile').addEventListener('change', e => { importJSON(e.target.files[0]); e.target.value = ''; });

    document.addEventListener('visibilitychange', async () => { if (document.visibilityState === 'visible') { await rollOver(); repeatsSoon(); render(); scheduleMidnight(); scheduleAlarms(); } });
    setInterval(renderStreak, 60 * 1000); // keep "Xh left" fresh
  }

  function setFilter(f, rerender = true) {
    state.filter = f;
    $$('.ftab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.filter === f)));
    if (rerender) renderList();
  }

  /* ---------------- Going to a search result ---------------- */
  function flash(el) {
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    el.classList.remove('found'); void el.offsetWidth; el.classList.add('found');
    setTimeout(() => el.classList.remove('found'), 2200);
    return true;
  }
  // Closing a pop-up and leaving a screen both go "back" in the browser history, which happens a moment later:
  // wait for that to finish, so the screen we open isn't undone or scrolled away.
  const settle = async ok => { for (let i = 0; i < 40 && !ok(); i++) await new Promise(r => setTimeout(r, 20)); };
  async function openScreen(name) {
    const screen = $('#screen-' + name);
    await settle(() => !(history.state && history.state.dlg) && !document.querySelector('dialog[open]'));
    if (screen.hidden) {
      showScreen(name, { nav: true });
      await settle(() => !screen.hidden);
    }
    await new Promise(r => setTimeout(r, 80));
  }
  let foundTimer = null;
  async function showTask(id) {
    const t = state.tasks.find(x => x.id === id && !x.deleted);
    if (!t) return;
    await openScreen('tasks');
    setFilter(isLater(t) ? 'later' : isDone(t) ? 'all' : 'active');
    foundId = id; clearTimeout(foundTimer); foundTimer = setTimeout(() => { foundId = null; }, 2200);   // keeps its highlight if the list redraws
    const row = $$('#taskList .task, #prioList .task').find(li => li.dataset.id === id) || (isLeftover(t) ? els.carry : null);
    if (!flash(row)) openTaskEdit(id);
  }
  async function showAlarm(id) {
    await openScreen('tasks');
    if (!flash($$('#alarmList .alarm').find(li => li.dataset.id === id))) openAlarmEdit(id);
  }

  /* ---------------- Boot ---------------- */
  async function boot() {
    Object.assign(els, {
      laterTab: $('.ftab[data-filter="later"]'), kindDate: $('#kindDate'), kindDays: $('#kindDays'), kindAdd: $('#kindAdd'),
      tagRow: $('#tagRow'), reorder: $('#reorderBtn'),
      alarmRepeat: $('#alarmRepeat'), alarmDays: $('#alarmDays'),
      carry: $('#carryCard'), carryTitle: $('#carryTitle'), carryList: $('#carryList'), carryGo: $('#carryGo'),
      form: $('#addForm'), input: $('#taskInput'), list: $('#taskList'), empty: $('#emptyState'),
      prioForm: $('#prioForm'), prioInput: $('#prioInput'), prioList: $('#prioList'), prioHint: $('#prioHint'),
      notesText: $('#notesText'), remindText: $('#remindText'), notesSaved: $('#notesSaved'), remindSaved: $('#remindSaved'),
      alarmList: $('#alarmList'), alarmForm: $('#alarmForm'), alarmText: $('#alarmText'), alarmAt: $('#alarmAt'),
      alarmHintText: $('#alarmHintText'), alarmAllow: $('#alarmAllow'), alarmDlg: $('#alarmDlg'), alarmKind: $('#alarmDlgKind'),
      alarmDlgText: $('#alarmDlgText'), alarmWhen: $('#alarmDlgWhen'), alarmDone: $('#alarmDone'), alarmSnooze: $('#alarmSnooze'),
      jMonth: $('#jMonth'), jDate: $('#jDate'), kinds: $$('#addForm .kind-btn'),
      phoneCard: $('#phoneCard'), phoneTitle: $('#phoneCardTitle'), phoneText: $('#phoneCardText'), phoneGo: $('#phoneCardGo'), phoneClose: $('#phoneCardClose'),
      left: $('#leftCount'), clear: $('#clearDone'), card: $('#streakCard'), streakNum: $('#streakNum'),
      streakUnit: $('#streakUnit'), streakMsg: $('#streakMsg'), best: $('#bestNum'), heroStreak: $('#heroStreak'), heroStreakText: $('#heroStreakText'),
      statToday: $('#statToday'), statDays: $('#statDays'), statPct: $('#statPct'), vu: $('#vuMeter'),
      ticketDay: $('#ticketDay'), ticketDate: $('#ticketDate'), toasts: $('#toasts'), lamp: $('#lampBtn'),
      sound: $('#soundToggle'), install: $('#installBtn'), install2: $('#installBtn2'), installNote: $('#installNote'),
    });
    $('#appVersion').textContent = APP_VERSION;

    await store.init();
    const [tasks, log, settings, notes] = await Promise.all([store.allTasks(), store.get('log', {}), store.get('settings', null), store.get('notes', null)]);
    state.tasks = tasks || [];
    state.log = log || {};
    if (notes) NOTE_KINDS.forEach(k => { if (notes[k] && typeof notes[k].body === 'string') state.notes[k] = notes[k]; });
    const [alarms, rungList] = await Promise.all([store.get('alarms', []), store.get('alarmsRung', [])]);
    state.alarms = Array.isArray(alarms) ? alarms : [];
    const [expenses, budget] = await Promise.all([store.get('expenses', []), store.get('budget', null)]);
    state.expenses = Array.isArray(expenses) ? expenses : [];
    const [incomes, repeats] = await Promise.all([store.get('incomes', []), store.get('repeats', [])]);
    state.incomes = Array.isArray(incomes) ? incomes : [];
    state.repeats = Array.isArray(repeats) ? repeats : [];
    if (budget && typeof budget.monthly === 'number') state.budget = budget;
    const [goals, goalMoves] = await Promise.all([store.get('goals', []), store.get('goalMoves', [])]);
    state.goals = Array.isArray(goals) ? goals : [];
    state.goalMoves = Array.isArray(goalMoves) ? goalMoves : [];
    const decks = await store.get('decks', []);
    state.decks = Array.isArray(decks) ? decks : [];
    const templates = await store.get('templates', []);
    state.templates = Array.isArray(templates) ? templates : [];
    const countdowns = await store.get('countdowns', []);
    state.countdowns = Array.isArray(countdowns) ? countdowns : [];
    const plans = await store.get('plans', []);
    state.plans = (Array.isArray(plans) ? plans : []).filter(p => p && cleanDay(p.day) && Array.isArray(p.blocks) && p.updated_at && !oldPlan(p.day));
    await learnIds();
    rung = new Set(Array.isArray(rungList) ? rungList : []);
    if (settings) Object.assign(state.settings, settings);
    else { try { const t = localStorage.getItem('hustl:theme'); if (t) state.settings.theme = t; } catch {} }
    sortTasks();
    await giveTasksADay();
    await rollOver();

    els.sound.checked = !!state.settings.sound;
    applyTheme();
    bind();
    showScreen('tasks'); // the app always opens on the to-do list
    render();
    scheduleMidnight();
    scheduleAlarms();
    repeatsSoon();
    takeUrlAction();
    setupInstall();
    setupPhone();
    setupSW();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    window.dispatchEvent(new CustomEvent('hustl:ready'));
  }

  /* Public API for sync.js / chat.js (and debugging). */
  window.Hustl = {
    version: APP_VERSION, store, state, toast, render, mergeData, mergeNotes, setNote, togglePriority, mergeAlarms, addAlarm, editAlarm, completeAlarm, repeatTime, repeatText, deleteAlarm, editTask, toggleStep, moveTask, stepCount, stepDone, tagColor, cleanTag, usedTags, order, dropAlarm, chime, buzz, setFilter, carryOver, leftovers, isToday, isLater, nextDay, dayText, maskText, cleanMask, cleanDay, showTask, showAlarm, openScreen, flash, askNotifications, useAccount, saveAlarms, saveExpenses, setPushActive, setBadge, rollOver, isDone, addTask, toggleTask, deleteTask, rekeyTasks, showScreen, escapeHTML, uuid, dayKey,
    streakInfo, currentStreak, bestStreak,
    EXPENSE_CATS, INCOME_CATS, addMoney, changeMoney, addIncome, mergeIncomes, addRepeat, changeRepeat, stopRepeat, mergeRepeats, runRepeats, repeatDays, nextRepeat, saveIncomes, saveRepeats, addExpense, changeExpense, deleteExpense, restoreExpense, mergeExpenses, setBudget, mergeBudget, parseAmount, payRepeat, isPaid, nextDue, madeId, myTz,
    addGoal, changeGoal, moveGoal, undoMove, goalSaved, mergeGoals, mergeGoalMoves, saveGoals, saveGoalMoves, planFor, setPlan, mergePlans, savePlans, addDeck, changeDeck, mergeDecks, saveDecks, addTemplate, changeTemplate, mergeTemplates, saveTemplates, liveTemplates, TEMPLATE_ITEMS, addCountdown, changeCountdown, mergeCountdowns, saveCountdowns, liveCountdowns, cleanHabit, STEP_MAX, shortId, setTaskPhotos, cleanPhotos, openTaskEdit: id => openTaskEdit && openTaskEdit(id),
    takeOpen: type => { const o = openLater; if (!o || o.type !== type) return null; openLater = null; return o; },
    on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    ready: new Promise(res => addEventListener('hustl:ready', res, { once: true })),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
