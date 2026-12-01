/* Day planner: turns the day's tasks into a timed schedule, around reminders and anything fixed (lunch, a class).
   Works offline; plans sync like tasks (state.plans in app.js). Hustl AI can make one too (the plan_day action).
   A block: { id, task: task id | null, text, at: minutes from midnight, mins, pin: time chosen by hand, bell, alarm: reminder id }. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const DEFAULT = 30, REM = 15, SIZES = [15, 30, 45, 60, 90, 120];
  let H = null, day = null, prefs = { from: 540, to: 1260, gap: 10 }, mins = {}, editing = null, busy = false;
  const els = { btn: $('#planBtn'), dlg: $('#planDlg'), close: $('#planClose'), days: [...document.querySelectorAll('[data-plan-day]')], from: $('#planFrom'), to: $('#planTo'), gap: $('#planGap'), go: $('#planGo'), ai: $('#planAi'), clear: $('#planClear'),
    list: $('#planList'), empty: $('#planEmpty'), restBox: $('#planRestBox'), rest: $('#planRest'), note: $('#planNote'), form: $('#planAdd'), text: $('#planText'), at: $('#planAt'), len: $('#planLen'), now: $('#planNow'), body: $('#planBody'),
    edit: $('#planEditDlg'), eform: $('#planEditForm'), etitle: $('#planEditTitle'), eat: $('#planEditAt'), esizes: $('#planEditSizes'), emins: $('#planEditMins'), ebell: $('#planEditBell'), emsg: $('#planEditMsg'), erm: $('#planEditRemove'), ecancel: $('#planEditCancel'), efocus: $('#planEditFocus') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const pad = n => String(n).padStart(2, '0');
  const hm = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  const toMin = v => { const m = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(String(v || '')); return m ? +m[1] * 60 + +m[2] : null; };
  const dateOf = k => new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
  const when = (k, m) => { const d = dateOf(k); d.setHours(Math.floor(m / 60), m % 60, 0, 0); return d; };
  const fmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const clock = m => fmt.format(when('2026-01-01', m % 1440));
  const long = n => (n < 60 ? `${n} min` : n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n / 60} h`);
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const isToday = k => k === H.dayKey();
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); return H.dayKey(d); };
  const task = id => (id ? H.state.tasks.find(t => t.id === id && !t.deleted) : null);
  const blocks = k => H.planFor(k);   // copies
  const isDone = (b, k) => { const t = task(b.task); return !!t && (t.daily ? isToday(k) && H.isDone(t) : !!t.done_at); };
  const textOf = b => { const t = task(b.task); return t ? t.text : b.text; };
  const bellOn = b => !!b.alarm && H.state.alarms.some(a => a.id === b.alarm && !a.deleted && !a.done_at);

  // How long it takes: chosen before, or said in its words ("Read 45 min", "Gym 1.5 hours").
  function lengthOf(t) {
    if (mins[t.id]) return mins[t.id];
    const m = /(\d{1,3}(?:[.,]\d)?)\s*(hours?|hrs?|h|minutes?|mins?)\b/i.exec(t.text);
    const n = m ? Math.round(parseFloat(m[1].replace(',', '.')) * (/^h/i.test(m[2]) ? 60 : 1)) : 0;
    return n >= 5 && n <= 480 ? n : DEFAULT;
  }
  const dayTasks = k => H.state.tasks.filter(t => !t.deleted && H.isToday(t, dateOf(k)) && !(t.daily ? isToday(k) && H.isDone(t) : t.done_at))
    .sort((a, b) => (b.priority ? 1 : 0) - (a.priority ? 1 : 0) || H.order(a) - H.order(b));
  // Reminders on that day, as { a, at } (not the ones a plan set itself).
  function reminders(k) {
    const own = new Set(H.state.plans.flatMap(p => p.blocks.map(b => b.alarm)).filter(Boolean)), start = dateOf(k).getTime(), end = when(k, 1439).getTime() + 59999, out = [];
    for (const a of H.state.alarms) {
      if (a.deleted || a.done_at || own.has(a.id)) continue;
      let at = Date.parse(a.due_at);
      if (at < start && a.repeat) at = H.repeatTime(a, start - 1, 1);
      if (at !== null && at >= start && at <= end) { const d = new Date(at); out.push({ a, at: d.getHours() * 60 + d.getMinutes() }); }
    }
    return out.sort((x, y) => x.at - y.at);
  }

  // Puts each of `list` (blocks) in the first gap it fits, in order. Returns { placed, left }.
  function place(k, keep, list) {
    const taken = [...keep.map(b => [b.at, b.at + b.mins]), ...reminders(k).map(r => [r.at, r.at + REM])];
    const start = Math.max(prefs.from, isToday(k) ? Math.ceil(nowMin() / 5) * 5 : 0), placed = [], left = [];
    for (const b of list) {
      let s = start;
      for (let hit; (hit = taken.find(([x, y]) => s < y && s + b.mins > x));) s = hit[1];
      if (s + b.mins > prefs.to) { left.push(b); continue; }
      placed.push({ ...b, at: s });
      taken.push([s - prefs.gap, s + b.mins + prefs.gap]);
    }
    return { placed, left };
  }
  const newBlock = t => ({ id: H.uuid().slice(0, 8), task: t.id, text: t.text.slice(0, 120), at: 0, mins: lengthOf(t), pin: false, bell: false, alarm: null });
  // What stays where it is: what was put at a time by hand, anything that isn't a task, what is done, and what is on now.
  const stays = (b, k) => !b.task || b.pin || isDone(b, k) || (isToday(k) && b.at <= nowMin() && b.at + b.mins > nowMin());
  const belongs = (b, k) => !b.task || isDone(b, k) || (!!task(b.task) && H.isToday(task(b.task), dateOf(k)));
  function arrange(k, order = null) {
    const have = blocks(k).filter(b => belongs(b, k)), keep = have.filter(b => stays(b, k)), loose = have.filter(b => !stays(b, k));
    const fresh = dayTasks(k).filter(t => !have.some(b => b.task === t.id));
    const list = order || [...fresh.filter(t => t.priority).map(newBlock), ...loose, ...fresh.filter(t => !t.priority).map(newBlock)];
    const r = place(k, keep, list);
    return { blocks: [...keep, ...r.placed], left: r.left };
  }

  /* ---------------- Saving (and the reminders at the start of a block) ---------------- */
  async function save(k, list) {
    const old = blocks(k), next = [];
    let trouble = '';
    for (const b of list.sort((x, y) => x.at - y.at)) {
      const at = when(k, b.at), live = b.alarm ? H.state.alarms.find(a => a.id === b.alarm && !a.deleted) : null, future = at.getTime() > Date.now() + 5000;
      const was = old.find(o => o.id === b.id), moved = !was || was.at !== b.at;
      if (b.bell && future && !isDone(b, k)) {
        if (live && !live.done_at) { if (moved) await H.editAlarm(live.id, textOf(b), at, { repeat: null }); }
        else if (!live || moved) { const r = await H.addAlarm(textOf(b), at, {}, { quiet: true }); if (r.error) { trouble = r.error; b.bell = false; b.alarm = null; } else b.alarm = r.alarm.id; }
      } else if (live && !live.done_at && (!b.bell || isDone(b, k))) { await H.dropAlarm(live.id); b.alarm = null; b.bell = false; }
      next.push(b);
    }
    for (const o of old) if (o.alarm && !next.some(b => b.alarm === o.alarm) && bellOn(o)) await H.dropAlarm(o.alarm);
    await H.setPlan(k, next);
    if (trouble) H.toast(trouble);
    draw();
  }
  const guard = fn => async (...a) => { if (busy) return; busy = true; try { await fn(...a); } finally { busy = false; } };
  const go = guard(async () => {
    if (isToday(day) && nowMin() >= prefs.to) return H.toast('That time is over for today. Change “Until”, or plan tomorrow.');
    if (!dayTasks(day).length && !blocks(day).length) return H.toast('There are no tasks to plan for this day.');
    const r = arrange(day), n = r.blocks.filter(b => b.task && !isDone(b, day)).length;
    await save(day, r.blocks);
    H.toast(r.left.length ? `Planned ${n}. ${r.left.length} didn’t fit before ${clock(prefs.to)}.` : `Planned ${n} ${n === 1 ? 'task' : 'tasks'} 🗓`);
  });
  const move = guard(async (b, dir) => {
    const loose = blocks(day).filter(x => !stays(x, day)), i = loose.findIndex(x => x.id === b.id), j = i + dir;
    if (i < 0 || j < 0 || j >= loose.length) return;
    [loose[i], loose[j]] = [loose[j], loose[i]];
    const r = arrange(day, loose);
    if (r.left.length) return H.toast('That order doesn’t fit in the day.');
    await save(day, r.blocks);
  });
  const addTask = guard(async t => {
    const have = blocks(day), wide = have.map(b => (stays(b, day) ? b : { ...b, at: b.at - prefs.gap, mins: b.mins + 2 * prefs.gap })), r = place(day, wide, [newBlock(t)]);
    if (!r.placed.length) return H.toast('No room left for it. Change “Until”, or make something shorter.');
    await save(day, [...have, ...r.placed]);
  });
  // Puts a block at its time; loose tasks move out of its way.
  function around(k, list, b) {
    const keep = [...list.filter(x => x !== b && stays(x, k)), b], loose = list.filter(x => x !== b && !stays(x, k));
    const r = loose.some(x => x.at < b.at + b.mins && x.at + x.mins > b.at) ? place(k, keep, loose) : { placed: loose, left: [] };
    return { blocks: [...keep, ...r.placed], left: r.left.length };
  }
  const noFit = n => `${n} no longer ${n === 1 ? 'fits' : 'fit'} in the day.`;
  const addOther = guard(async () => {
    const text = els.text.value.trim().replace(/\s+/g, ' ').slice(0, 120), at = toMin(els.at.value), n = Number(els.len.value);
    if (!text) { els.text.focus(); return H.toast('What is it?'); }
    if (at === null) return H.toast('Choose a time for it.');
    if (at + n > 1440) return H.toast('That runs past midnight.');
    if (blocks(day).length >= 40) return H.toast('A plan can have up to 40 lines.');
    const b = { id: H.uuid().slice(0, 8), task: null, text, at, mins: n, pin: true, bell: false, alarm: null }, r = around(day, blocks(day), b);
    els.text.value = '';
    await save(day, r.blocks);
    if (r.left) H.toast(noFit(r.left));
  });
  const clear = guard(async () => {
    const k = day, old = blocks(k).map(b => ({ ...b, bell: bellOn(b), alarm: null }));
    await save(k, []);
    H.toast('Plan cleared', { actionLabel: 'Undo', action: () => save(k, old) });
  });
  // Hustl AI's plan: times it chose, for tasks on the list or things in its own words. Returns a card for its answer.
  async function fromAi(args) {
    const k = H.cleanDay(String(args.day || H.dayKey())), seen = new Set(), list = [];
    if (!k || k < H.dayKey()) return { ok: false, label: 'Couldn’t plan that day' };
    const old = blocks(k);
    for (const x of (Array.isArray(args.blocks) ? args.blocks : []).slice(0, 40)) {
      const t = x && x.task_id ? task(String(x.task_id)) : null, text = t ? t.text : String((x && x.text) || '').trim().replace(/\s+/g, ' ');
      const at = toMin(x && x.start), n = Math.round(Number(x && x.minutes));
      if (!text || at === null || !(n >= 5 && n <= 720) || at + n > 1440 || (t && seen.has(t.id))) continue;
      if (t) seen.add(t.id);
      const was = t && old.find(b => b.task === t.id);
      list.push({ id: was ? was.id : H.uuid().slice(0, 8), task: t ? t.id : null, text: text.slice(0, 120), at, mins: n, pin: false, bell: !!was && bellOn(was), alarm: was ? was.alarm : null });
    }
    list.sort((a, b) => a.at - b.at);
    const fits = [];
    for (const b of list) { const p = fits.at(-1); if (p && b.at < p.at + p.mins) b.at = p.at + p.mins; if (b.at + b.mins <= 1440) fits.push(b); }
    if (!fits.length) return { ok: false, label: 'Couldn’t make that plan' };
    await save(k, [...old.filter(b => isDone(b, k) && !seen.has(b.task)), ...fits]);
    return { ok: true, label: `🗓 ${H.dayText(k)}’s plan: ${fits.length} ${fits.length === 1 ? 'line' : 'lines'}, ${clock(fits[0].at)} to ${clock(fits.at(-1).at + fits.at(-1).mins)}`, plan: k };
  }

  /* ---------------- Drawing ---------------- */
  function draw() {
    drawNow();
    if (!els.dlg.open || !day) return;
    const list = blocks(day), m = isToday(day) ? nowMin() : -1, loose = list.filter(b => !stays(b, day));
    els.days.forEach(b => b.setAttribute('aria-checked', String(b.dataset.planDay === (isToday(day) ? 'today' : 'tomorrow'))));
    els.go.textContent = list.some(b => b.task) ? 'Plan again' : 'Plan it';
    els.clear.hidden = !list.length;
    els.empty.hidden = list.length > 0;
    const rows = [...list.map(b => ({ at: b.at, b })), ...reminders(day).map(r => ({ at: r.at, r }))].sort((x, y) => x.at - y.at || (x.r ? -1 : 1));
    let end = 0;
    els.list.replaceChildren(...rows.map(x => {
      if (x.r) {
        const li = el('li', 'plan-row rem'), ic = el('span', 'plan-tick', '⏰'), b = el('button', 'plan-main');
        ic.setAttribute('aria-hidden', 'true');
        b.type = 'button'; b.append(el('time', '', clock(x.at)), el('span', 'plan-text', x.r.a.text));
        b.addEventListener('click', () => { els.dlg.close(); H.showAlarm(x.r.a.id); });
        li.append(ic, b);
        return li;
      }
      const b = x.b, t = task(b.task), done = isDone(b, day), on = m >= b.at && m < b.at + b.mins, late = !!t && !done && m >= b.at + b.mins;
      const li = el('li', `plan-row${done ? ' done' : ''}${on && !done ? ' now' : ''}${late ? ' late' : ''}`);
      li.dataset.block = b.id;
      let tick;
      if (t && isToday(day)) {
        tick = el('button', 'plan-tick', done ? '☑' : '☐');
        tick.type = 'button'; tick.setAttribute('aria-label', `${done ? 'Untick' : 'Tick'}: ${textOf(b)}`);
        tick.addEventListener('click', guard(async () => { await H.toggleTask(t.id); H.render(); draw(); }));
      } else { tick = el('span', 'plan-tick', '•'); tick.setAttribute('aria-hidden', 'true'); }
      const main = el('button', 'plan-main'), tx = el('span', 'plan-text', textOf(b));
      main.type = 'button';
      tx.append(el('small', '', [long(b.mins), bellOn(b) ? '🔔' : '', b.pin && t ? '📌' : '', on && !done ? 'now' : '', late ? 'not done' : '', b.at < end ? 'overlaps' : ''].filter(Boolean).join(' · ')));
      end = Math.max(end, b.at + b.mins);
      main.append(el('time', '', `${clock(b.at)} – ${clock(b.at + b.mins)}`), tx);
      main.addEventListener('click', () => openEdit(b));
      li.append(tick, main);
      const i = loose.findIndex(y => y.id === b.id);
      if (i >= 0 && loose.length > 1) {
        const box = el('span', 'plan-moves');
        for (const [dir, sign, word] of [[-1, '↑', 'earlier'], [1, '↓', 'later']]) {
          const mv = el('button', 'icon-plain', sign);
          mv.type = 'button'; mv.setAttribute('aria-label', `Move ${word}: ${textOf(b)}`); mv.disabled = i + dir < 0 || i + dir >= loose.length;
          mv.addEventListener('click', () => move(b, dir));
          box.append(mv);
        }
        li.append(box);
      }
      return li;
    }));
    const rest = dayTasks(day).filter(t => !list.some(b => b.task === t.id));
    els.restBox.hidden = !rest.length || !list.length;
    els.rest.replaceChildren(...rest.map(t => {
      const li = el('li', 'plan-row'), main = el('span', 'plan-main'), add = el('button', 'btn ghost small', 'Add');
      main.append(el('span', 'plan-text', `${t.priority ? '⚡ ' : ''}${t.text}`));
      add.type = 'button'; add.setAttribute('aria-label', `Add to the plan: ${t.text}`);
      add.addEventListener('click', () => addTask(t));
      li.append(main, add);
      return li;
    }));
    const total = list.filter(b => b.task).reduce((p, b) => p + b.mins, 0), gone = list.filter(b => isDone(b, day)).length;
    els.note.textContent = list.length ? `${total ? `${long(total)} of tasks planned${gone ? `, ${gone} done` : ''}. ` : ''}Tap a line to change its time or length.` : '';
  }
  // The line under the task buttons: what is on now, or what comes next.
  function drawNow() {
    const k = H.dayKey(), m = nowMin(), open = blocks(k).filter(b => !isDone(b, k)), on = open.find(b => b.at <= m && b.at + b.mins > m), next = open.find(b => b.at > m);
    els.now.hidden = !on && !next;
    els.now.textContent = on ? `▶ Now: ${textOf(on)} · until ${clock(on.at + on.mins)}` : next ? `Next, ${clock(next.at)}: ${textOf(next)}` : '';
  }

  /* ---------------- Changing one line ---------------- */
  function drawSizes() {
    els.esizes.replaceChildren(...SIZES.map(n => {
      const b = el('button', 'tag-btn', long(n)); b.type = 'button'; b.setAttribute('aria-pressed', String(Number(els.emins.value) === n));
      b.addEventListener('click', () => { els.emins.value = String(n); drawSizes(); });
      return b;
    }));
  }
  function openEdit(b) {
    editing = { id: b.id, day, mins: b.mins };
    els.etitle.textContent = textOf(b);
    els.eat.value = hm(b.at); els.emins.value = String(b.mins); els.ebell.checked = bellOn(b); els.emsg.textContent = '';
    els.efocus.hidden = !task(b.task) || isDone(b, day) || !isToday(day);
    drawSizes();
    els.edit.showModal();
  }
  const saveEdit = guard(async () => {
    const at = toMin(els.eat.value), n = Math.round(Number(els.emins.value)), k = editing.day, list = blocks(k), b = list.find(x => x.id === editing.id), say = t => { els.emsg.textContent = t; };
    if (!b) { els.edit.close(); return; }
    if (at === null) return say('Choose a time.');
    if (!(n >= 5 && n <= 720)) return say('Between 5 minutes and 12 hours.');
    if (at + n > 1440) return say('That runs past midnight.');
    if (els.ebell.checked && when(k, at).getTime() < Date.now()) return say('That time has passed, so there’s nothing to remind you of.');
    if (els.ebell.checked) await H.askNotifications();
    b.mins = n; b.bell = els.ebell.checked;
    if (at !== b.at) { b.at = at; b.pin = true; }
    if (b.task && n !== editing.mins) { delete mins[b.task]; mins[b.task] = n; mins = Object.fromEntries(Object.entries(mins).slice(-300)); await H.store.set('planMins', mins); }
    const r = around(k, list, b);
    await save(k, r.blocks);
    els.edit.close();
    if (r.left) H.toast(noFit(r.left));
  });
  const removeEdit = guard(async () => { const k = editing.day, id = editing.id; els.edit.close(); await save(k, blocks(k).filter(b => b.id !== id)); H.toast('Taken off the plan. The task itself stays.'); });

  function open(k = H.dayKey()) {
    day = k === tomorrow() ? k : H.dayKey();
    els.from.value = hm(prefs.from); els.to.value = hm(prefs.to); els.gap.value = String(prefs.gap);
    els.text.value = ''; if (!els.at.value) els.at.value = '13:00';
    if (!els.dlg.open) els.dlg.showModal();
    draw();
    const now = els.list.querySelector('.now');
    if (now) now.scrollIntoView({ block: 'center' }); else els.body.scrollTop = 0;
  }
  async function savePrefs() {
    const f = toMin(els.from.value), t = toMin(els.to.value);
    if (f === null || t === null || t <= f) { H.toast('“Until” has to be later than “From”.'); els.from.value = hm(prefs.from); els.to.value = hm(prefs.to); return; }
    prefs = { from: f, to: t, gap: Number(els.gap.value) || 0 };
    await H.store.set('planPrefs', prefs);
  }
  async function askAi() {
    const S = window.HustlSync;
    if (!S || !S.session) return H.toast('Sign in to plan with Hustl AI. “Plan it” works without it.', { actionLabel: 'Sign in', action: async () => { els.dlg.close(); await H.openScreen('settings'); } });
    if (!navigator.onLine) return H.toast('Hustl AI needs an internet connection. “Plan it” works without it.');
    const text = `Make a timed plan for ${isToday(day) ? 'the rest of today' : 'tomorrow'}, between ${hm(prefs.from)} and ${hm(prefs.to)}${prefs.gap ? `, with ${prefs.gap} minutes between things` : ''}.`;
    els.dlg.close();
    await H.openScreen('ai');
    window.HustlAI.send(text);
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    const p = await H.store.get('planPrefs', null), m = await H.store.get('planMins', {});
    if (p && Number.isFinite(p.from) && Number.isFinite(p.to) && p.to > p.from) prefs = { from: p.from, to: p.to, gap: [0, 5, 10, 15, 30].includes(p.gap) ? p.gap : 10 };
    mins = m && typeof m === 'object' && !Array.isArray(m) ? m : {};
    els.btn.addEventListener('click', () => open());
    els.now.addEventListener('click', () => open());
    els.close.addEventListener('click', () => els.dlg.close());
    els.days.forEach(b => b.addEventListener('click', () => { day = b.dataset.planDay === 'tomorrow' ? tomorrow() : H.dayKey(); draw(); }));
    [els.from, els.to, els.gap].forEach(x => x.addEventListener('change', savePrefs));
    els.go.addEventListener('click', go);
    els.ai.addEventListener('click', askAi);
    els.clear.addEventListener('click', clear);
    els.form.addEventListener('submit', e => { e.preventDefault(); addOther(); });
    els.eform.addEventListener('submit', e => { e.preventDefault(); saveEdit(); });
    els.emins.addEventListener('input', drawSizes);
    els.erm.addEventListener('click', removeEdit);
    els.ecancel.addEventListener('click', () => els.edit.close());
    els.efocus.addEventListener('click', () => { const b = blocks(editing.day).find(x => x.id === editing.id), t = b && task(b.task); els.edit.close(); els.dlg.close(); if (t) window.HustlFocus.open(t); });
    H.on((type, list) => {
      if (type === 'tasks' && Array.isArray(list)) {   // ticked off (or gone): no need to ring for it
        const k = H.dayKey();
        for (const b of blocks(k)) if (b.alarm && list.some(t => t.id === b.task && (t.deleted || H.isDone(t))) && bellOn(b)) H.dropAlarm(b.alarm);
      }
      draw();
    });
    setInterval(draw, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) draw(); });
    draw();
  }
  window.HustlPlanner = { open, fromAi, context: () => [H.dayKey(), tomorrow()].flatMap(k => blocks(k).map(b => ({ day: k, ...(b.task ? { task_id: b.task } : { text: b.text }), start: hm(b.at), minutes: b.mins }))) };
  init();
})();
