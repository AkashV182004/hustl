/* Photos on tasks: up to three per task (a notice, a bill, a whiteboard). Each is shrunk to a JPEG on the phone and kept here
   first (works offline and without an account). With an account it is uploaded to the private bucket "task-photos" at
   {user}/{task}/{photo}.jpg, so your other devices can see it; nobody else can. tasks.photos lists the photo ids.
   Receipt photos on spending (receipts.js, expenses.photos) are kept the same way, at {user}/{expense}/{photo}.jpg. */
(() => {
  'use strict';
  const MAX = 3, MAX_SIDE = 1280, QUALITY = 0.8, BIG = 25 * 1024 * 1024;
  const $ = s => document.querySelector(s);
  const els = { box: $('#taskEditPhotos'), input: $('#taskEditPhotoIn'), view: $('#photoView'), img: $('#photoViewImg') };   // the photo viewer chat.js also uses
  let H = null, taskId = null, tidied = false;
  const urls = new Map();   // photo id → object URL for showing
  const key = id => 'tphoto:' + id;
  const S = () => window.HustlSync;
  const signedIn = () => !!(S() && S().client && S().session);

  async function shrink(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch {
      src = await new Promise((res, rej) => {
        const img = new Image(), u = URL.createObjectURL(file);
        img.onload = () => { URL.revokeObjectURL(u); res(img); };
        img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('unreadable image')); };
        img.src = u;
      });
    }
    const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight, k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0, c.width, c.height);
    if (src.close) src.close();
    return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('could not encode'))), 'image/jpeg', QUALITY));
  }

  // A picked or shared file → a saved photo id (or an error to show).
  async function save(file) {
    if (!file || !/^image\//.test(file.type || '')) return { error: 'That isn’t a photo.' };
    if (file.size > BIG) return { error: 'That photo is too large.' };
    let blob;
    try { blob = await shrink(file); } catch { return { error: 'Couldn’t open that photo.' }; }
    const id = H.shortId();
    await H.store.set(key(id), blob);
    return { id };
  }

  const pathOf = (uid, task, id) => `${uid}/${task}/${id}.jpg`;
  // The photo as a Blob: from this device, or downloaded (and kept) when it was added on another one.
  async function blobOf(task, id) {
    const b = await H.store.get(key(id), null).catch(() => null);
    if (b instanceof Blob) return b;
    if (!signedIn()) return null;
    try {
      const { data, error } = await S().client.storage.from('task-photos').createSignedUrl(pathOf(S().session.user.id, task, id), 120);
      if (error || !data) return null;
      const r = await fetch(data.signedUrl);
      if (!r.ok) return null;
      const got = await r.blob();
      await H.store.set(key(id), got);
      await track([id]);
      return got;
    } catch { return null; }
  }
  async function urlOf(task, id) {
    if (urls.has(id)) return urls.get(id);
    const b = await blobOf(task, id);
    if (!b) return null;
    const u = URL.createObjectURL(b);
    urls.set(id, u);
    return u;
  }

  /* ---------------- In a task's pop-up ---------------- */
  const task = () => H.state.tasks.find(t => t.id === taskId && !t.deleted);
  async function draw() {
    const t = task();
    if (!els.box || !t) return;
    const ids = t.photos || [], out = [];
    for (const id of ids) {
      const fig = document.createElement('div'), open = document.createElement('button'), x = document.createElement('button');
      fig.className = 'task-photo';
      open.type = 'button'; open.className = 'task-photo-open'; open.setAttribute('aria-label', 'Show the photo');
      const u = await urlOf(t.id, id);
      if (u) { const img = document.createElement('img'); img.src = u; img.alt = ''; open.append(img); } else open.textContent = '📷';
      open.addEventListener('click', () => show(t.id, id));
      x.type = 'button'; x.className = 'task-photo-x'; x.textContent = '✕'; x.setAttribute('aria-label', 'Remove the photo');
      x.addEventListener('click', () => remove(id));
      fig.append(open, x);
      out.push(fig);
    }
    if (ids.length < MAX) {
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'task-photo-add'; add.id = 'taskEditPhotoAdd'; add.textContent = '📷 Add a photo';
      add.addEventListener('click', () => els.input.click());
      out.push(add);
    }
    if (taskId === (task() || {}).id) els.box.replaceChildren(...out);
  }
  async function add(file) {
    const t = task();
    if (!t) return;
    if ((t.photos || []).length >= MAX) { H.toast(`Up to ${MAX} photos on a task.`); return; }
    const r = await save(file);
    if (r.error) { H.toast(r.error); return; }
    await H.setTaskPhotos(t.id, [...(t.photos || []), r.id]);
    H.render(); draw(); upload();
  }
  async function remove(id) {
    const t = task();
    if (!t) return;
    const before = (t.photos || []).slice();
    await H.setTaskPhotos(t.id, before.filter(x => x !== id));
    H.render(); draw();
    H.toast('Photo removed', { actionLabel: 'Undo', action: async () => { const now = task(); if (now) { await H.setTaskPhotos(now.id, before); H.render(); draw(); } } });
  }
  async function show(task, id) {   // task: the task's or the expense's id
    const u = await urlOf(task, id);
    if (!u) { H.toast('That photo isn’t on this device yet. Try again when you’re online.'); return; }
    els.img.src = u;
    els.view.showModal();
  }

  /* ---------------- Uploading and tidying (with an account) ---------------- */
  let uploading = false;
  async function upload() {
    if (uploading || !signedIn() || !navigator.onLine) return;
    uploading = true;
    try {
      const uid = S().session.user.id, doneKey = 'tphotoUp:' + uid, done = new Set(await H.store.get(doneKey, []));
      let changed = false;
      for (const t of [...H.state.tasks, ...H.state.expenses]) {   // tasks and receipts
        if (t.deleted || !t.photos || !t.photos.length) continue;
        for (const id of t.photos) {
          if (done.has(id)) continue;
          const b = await H.store.get(key(id), null).catch(() => null);
          if (!(b instanceof Blob)) continue;   // added on another device: it uploads it
          const { error } = await S().client.storage.from('task-photos').upload(pathOf(uid, t.id, id), b, { contentType: 'image/jpeg', upsert: false });
          if (!error || /exists|duplicate/i.test(error.message || '') || String(error.statusCode) === '409') { done.add(id); changed = true; }
        }
      }
      if (changed) await H.store.set(doneKey, [...done].slice(-2000));
    } catch {} finally { uploading = false; }
  }
  // Once a session: photos no task uses any more go from the server.
  async function tidy() {
    if (tidied || !signedIn()) return;
    tidied = true;
    try {
      const { data, error } = await S().client.rpc('my_orphan_task_photos');
      const names = !error && Array.isArray(data) ? data.map(x => (typeof x === 'string' ? x : x.my_orphan_task_photos || x.name)).filter(Boolean) : [];
      for (let i = 0; i < names.length; i += 100) await S().client.storage.from('task-photos').remove(names.slice(i, i + 100));
    } catch {}
  }
  // The photos kept on this device are remembered, so the ones no task (not even a deleted one) uses can go.
  async function track(ids) {
    const kept = new Set(await H.store.get('tphotoKept', []));
    if (ids.some(id => !kept.has(id))) { ids.forEach(id => kept.add(id)); await H.store.set('tphotoKept', [...kept]); }
  }
  async function tidyHere() {
    const used = new Set([...H.state.tasks, ...H.state.expenses].flatMap(t => t.photos || []));
    const kept = await H.store.get('tphotoKept', []);
    for (const id of kept) if (!used.has(id)) await H.store.set(key(id), null).catch(() => {});
    await H.store.set('tphotoKept', kept.filter(id => used.has(id)));
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    window.addEventListener('hustl:task-edit', e => { taskId = e.detail.id; if (els.box) { els.box.replaceChildren(); draw(); } });
    if (els.input) els.input.addEventListener('change', () => { const f = els.input.files && els.input.files[0]; els.input.value = ''; if (f) add(f); });
    H.on(type => { if (type === 'tasks-merged' && taskId && els.box && els.box.closest('dialog').open) draw(); });
    window.addEventListener('hustl:synced', () => { upload(); tidy(); });
    window.addEventListener('hustl:auth', e => { if (!e.detail.session) tidied = false; });
    H.on((type, detail) => { if ((type === 'tasks' || type === 'expenses') && Array.isArray(detail)) { const ids = detail.flatMap(t => t.photos || []); if (ids.length) track(ids); } });
    setTimeout(() => tidyHere().catch(() => {}), 5000);
  }

  window.HustlPhotos = { save, urlOf, upload, shrink, show, blobOf, MAX };
  init();
})();
