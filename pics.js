/* Profile pictures: yours (Settings), and those of people you know. Small JPEGs, kept on this device and downloaded again only
   when they change (profiles.avatar_at). The server decides who may see whose (profile_pictures in supabase.sql). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const SIDE = 160, MAX = 40000, GOOD = /^\/9j\/[A-Za-z0-9+/]+={0,2}$/;
  let H = null, S = null, uid = null, pics = {}, busy = false, off = false;   // pics: id → { at, data: base64 JPEG or null }
  const els = { box: $('#picBox'), me: $('#picMe'), pick: $('#picPick'), file: $('#picFile'), remove: $('#picRemove') };
  const get = id => { const p = pics[id]; return p && p.data ? 'data:image/jpeg;base64,' + p.data : null; };
  const keep = () => (uid ? H.store.set('pics:' + uid, pics) : null);
  const changed = () => { drawMe(); dispatchEvent(new Event('hustl:pics')); };

  // list: [{ id, at }] with at undefined when it isn't known (then it is asked for once a day).
  let wanting = Promise.resolve();
  function want(list) {
    const run = wanting.then(async () => {
      if (!uid || off || !navigator.onLine) return;
      const who = uid, now = Date.now(), need = [];
      let touched = false;
      for (const { id, at } of list) {
        const p = pics[id];
        if (at === null) { if (p && p.data) { pics[id] = { at: null, data: null }; touched = true; } }
        else if (at === undefined ? !p || now - (p.asked || 0) > 864e5 : !p || p.at !== at) need.push({ id, at });
      }
      for (let i = 0; i < need.length; i += 20) {
        const part = need.slice(i, i + 20);
        const { data, error } = await S.client.from('profile_pictures').select('user_id,data').in('user_id', part.map(x => x.id));
        if (who !== uid) return;
        if (error) { if (error.code === 'PGRST205' || error.code === '42P01' || /not find|does not exist/.test(error.message || '')) off = true; break; }
        for (const x of part) {
          const r = data.find(y => y.user_id === x.id), d = r && typeof r.data === 'string' && r.data.length <= MAX && GOOD.test(r.data) ? r.data : null;
          pics[x.id] = { at: x.at === undefined ? (pics[x.id] || {}).at : x.at, data: d, asked: now }; touched = true;
        }
      }
      if (touched) { await keep(); changed(); }
    }).catch(e => console.warn('Hustl pictures skipped:', e && (e.message || e)));
    return (wanting = run);
  }

  /* ---------------- Mine ---------------- */
  async function read(file) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch { return new Promise((res, rej) => { const img = new Image(), u = URL.createObjectURL(file); img.onload = () => { URL.revokeObjectURL(u); res(img); }; img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('unreadable')); }; img.src = u; }); }
  }
  // The middle of the picture, as a small square JPEG.
  async function square(file) {
    const src = await read(file), w = src.width || src.naturalWidth, h = src.height || src.naturalHeight, s = Math.min(w, h), c = document.createElement('canvas');
    if (!s) throw new Error('empty');
    c.width = c.height = SIDE;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, SIDE, SIDE);
    x.drawImage(src, (w - s) / 2, (h - s) / 2, s, s, 0, 0, SIDE, SIDE);
    if (src.close) src.close();
    for (const q of [0.85, 0.7, 0.5, 0.3]) { const u = c.toDataURL('image/jpeg', q), d = u.slice(u.indexOf(',') + 1); if (d.length <= MAX && GOOD.test(d)) return d; }
    throw new Error('too large');
  }
  async function save(data) {
    if (busy || !uid) return;
    if (!navigator.onLine) return H.toast('You’re offline. Reconnect and try again.');
    busy = true; drawMe();
    const who = uid;
    try {
      const { data: at, error } = await S.client.rpc('picture_save', { p_data: data });
      if (error) { H.toast(/could not find|unknown function/i.test(error.message || '') ? 'Profile pictures aren’t set up on the server yet.' : 'That didn’t work. Please try again.'); return; }
      if (who !== uid) return;
      pics[uid] = { at: at || null, data };
      await keep(); changed();
      H.toast(data ? 'Picture saved' : 'Picture removed');
    } catch { H.toast('Couldn’t reach the server. Please try again.'); }
    finally { busy = false; drawMe(); }
  }
  async function choose(file) {
    if (!file) return;
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '')) return H.toast('Please choose a photo.');
    if (file.size > 30 * 1024 * 1024) return H.toast('That photo is too large (over 30 MB).');
    let d; try { d = await square(file); } catch { return H.toast("Couldn't read that photo. Try a JPEG or PNG."); }
    await save(d);
  }
  function drawMe() {
    const u = uid && get(uid), me = window.HustlChat && window.HustlChat.me;
    els.remove.hidden = !u; els.pick.disabled = els.remove.disabled = busy;
    els.pick.textContent = u ? 'Change picture' : 'Add a picture';
    if (uid && me && window.HustlChat.tools) els.me.replaceChildren(window.HustlChat.tools.avatarEl(me));
  }
  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.pick.addEventListener('click', () => { els.file.value = ''; els.file.click(); });
    els.file.addEventListener('change', () => choose(els.file.files[0]));
    els.remove.addEventListener('click', () => save(null));
    H.on((type, d) => { if (type === 'screen' && d === 'settings') drawMe(); });
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      uid = now; pics = {}; off = false;
      if (now) { const c = await H.store.get('pics:' + now, {}); if (uid !== now) return; pics = c && typeof c === 'object' && !Array.isArray(c) ? c : {}; }
      changed();
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    onAuth(S.session);
  }
  window.HustlPics = { get, want, get all() { return pics; } };
  init();
})();
