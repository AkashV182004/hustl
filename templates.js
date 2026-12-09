/* Templates: a checklist saved once and used again (packing, morning routine, exam day). Use one as a single task with
   steps, or as separate tasks for today. Make one here, or from a task with steps (📋 Save as template in its pop-up).
   Kept in state.templates (app.js) and synced as task_templates. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const els = { open: $('#tplOpen'), dlg: $('#tplDlg'), body: $('#tplBody'), add: $('#tplNew'), close: $('#tplClose'),
    eDlg: $('#tplEditDlg'), form: $('#tplForm'), title: $('#tplEditTitle'), name: $('#tplName'), items: $('#tplItems'), msg: $('#tplMsg'), del: $('#tplDelete'), cancel: $('#tplCancel'),
    fromTask: $('#taskEditTemplate'), taskDlg: $('#taskEditDlg') };
  const IDEAS = [
    ['🧳 Packing for a trip', ['Phone charger', 'Toothbrush and paste', 'ID card', 'Clothes', 'Medicines', 'Water bottle']],
    ['🌅 Morning routine', ['Drink water', 'Stretch for 10 minutes', 'Shower', 'Breakfast', 'Look at today’s tasks']],
    ['📝 Exam day', ['Hall ticket', 'Two pens and a pencil', 'ID card', 'Water bottle', 'Leave early']],
  ];
  let H = null, editing = null, taskId = null;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const button = (text, cls, fn, aria) => { const b = el('button', 'btn ' + cls, text); b.type = 'button'; if (aria) b.setAttribute('aria-label', aria); b.addEventListener('click', fn); return b; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const list = () => H.liveTemplates().sort((a, b) => a.name.localeCompare(b.name));

  function draw() {
    if (!els.dlg.open) return;
    const out = [], all = list();
    if (!all.length) {
      out.push(el('p', 'note', 'Save a checklist once and add it again whenever you need it. Start from an idea:'));
      const row = el('div', 'tpl-ideas');
      IDEAS.forEach(([name, items]) => row.append(button(name, 'ghost small', async () => { const r = await H.addTemplate(name, items); if (r.error) H.toast(r.error); else draw(); })));
      out.push(row);
    }
    const ul = el('ul', 'plain-list tpl-list');
    for (const t of all) {
      const li = el('li', 'panel tpl-card'), head = el('button', 'tpl-head'), tx = el('span', 'list-tx');
      head.type = 'button'; head.dataset.tpl = t.id; head.setAttribute('aria-label', 'Change: ' + t.name);
      tx.append(el('b', '', t.name), el('small', 'muted', t.items.slice(0, 4).join(' · ') + (t.items.length > 4 ? ' …' : '')));
      head.append(tx, el('span', 'list-n', plural(t.items.length, 'thing')));
      head.addEventListener('click', () => edit(t));
      const row = el('div', 'row tpl-use');
      row.append(button('＋ As one task', 'small', () => use(t, true), `Add “${t.name}” as one task with steps`));
      if (t.items.length > 1) row.append(button(`＋ As ${t.items.length} tasks`, 'ghost small', () => use(t, false), `Add “${t.name}” as separate tasks`));
      li.append(head, row); ul.append(li);
    }
    if (all.length) out.push(ul);
    els.body.replaceChildren(...out);
  }

  async function use(t, together) {
    let n = 0;
    if (together) { if (await H.addTask(t.name.replace(/^\p{Extended_Pictographic}️?\s*/u, ''), { steps: t.items.map(x => ({ t: x })) })) n = 1; }
    else for (const x of t.items.slice().reverse()) if (await H.addTask(x)) n++;   // newest first, so they read in order
    H.render();
    els.dlg.close();
    H.toast(together ? `Added “${t.name}” with ${plural(t.items.length, 'step')}` : `Added ${plural(n, 'task')} from “${t.name}”`);
  }

  function edit(t, preset) {
    editing = t || null;
    els.title.textContent = t ? 'Change template' : 'New template';
    els.name.value = t ? t.name : preset ? preset.name : '';
    els.items.value = (t ? t.items : preset ? preset.items : []).join('\n');
    els.msg.textContent = ''; els.del.hidden = !t;
    els.eDlg.showModal();
    (els.name.value ? els.items : els.name).focus();
  }
  async function submit(e) {
    e.preventDefault();
    const items = els.items.value.split('\n').map(x => x.trim()).filter(Boolean);
    if (items.length > H.TEMPLATE_ITEMS) { els.msg.textContent = `Up to ${H.TEMPLATE_ITEMS} things in a template.`; return; }
    const r = editing ? await H.changeTemplate(editing.id, { name: els.name.value, items }) : await H.addTemplate(els.name.value, items);
    if (r.error) { els.msg.textContent = r.error; return; }
    els.eDlg.close();
    if (!els.dlg.open) open(); else draw();
    H.toast(editing ? 'Saved ✓' : `📋 Template “${r.template.name}” saved`);
  }
  async function remove() {
    const t = editing;
    if (!t || !(await window.HustlChat.confirm(`Delete the template “${t.name}”?`, 'Delete'))) return;
    await H.changeTemplate(t.id, { deleted: true });
    els.eDlg.close(); draw();
    H.toast('Deleted', { actionLabel: 'Undo', action: async () => { await H.changeTemplate(t.id, { deleted: false }); draw(); } });
  }
  function open() { els.dlg.showModal(); draw(); }

  // From a task's pop-up: its words become the name, its steps the things.
  function fromTask() {
    const t = H.state.tasks.find(x => x.id === taskId && !x.deleted);
    if (!t) return;
    const steps = (t.subtasks || []).map(s => s.t);
    if (!steps.length) { H.toast('Add steps to this task first: they become the template’s checklist.'); return; }
    els.taskDlg.close();
    edit(null, { name: t.text.slice(0, 60), items: steps });
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.open.addEventListener('click', open);
    els.add.addEventListener('click', () => edit(null));
    els.close.addEventListener('click', () => els.dlg.close());
    els.form.addEventListener('submit', submit);
    els.cancel.addEventListener('click', () => els.eDlg.close());
    els.del.addEventListener('click', remove);
    els.fromTask.addEventListener('click', fromTask);
    window.addEventListener('hustl:task-edit', e => { taskId = e.detail.id; });
    H.on(type => { if (type === 'templates-merged' || type === 'templates') draw(); });
  }

  window.HustlTemplates = { open, use };
  init();
})();
