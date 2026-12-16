/* Share to Hustl: in another app (WhatsApp, Chrome, Photos) tap Share → Hustl. The service worker keeps what was shared
   (sw.js, takeShare) and opens Hustl with ?share=1; here it becomes a task, with the photo on it if there was one.
   Smart typing works here too ("tomorrow 6pm"). Needs Hustl installed on the phone (from Chrome or the Play Store). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const els = { dlg: $('#shareDlg'), form: $('#shareForm'), text: $('#shareText'), when: $('#shareWhen'), photo: $('#sharePhoto'), img: $('#sharePhotoImg'), msg: $('#shareMsg'), cancel: $('#shareCancel'), spend: $('#shareSpend') };
  let H = null, file = null, off = false, url = null;

  // Title, words and link as one line of text, without saying the same thing twice.
  function words({ title = '', text = '', url: link = '' } = {}) {
    const parts = [];
    for (const p of [title, text, link].map(x => String(x || '').trim().replace(/\s+/g, ' ')).filter(Boolean)) if (!parts.some(q => q.includes(p))) parts.push(p);
    return parts.join(' ').slice(0, 500);
  }
  function chip() {
    const W = window.HustlWhen, r = !off && W ? W.parse(els.text.value) : null;
    els.when.hidden = !r;
    if (!r) return null;
    const say = document.createElement('span'), x = document.createElement('button');
    say.textContent = W.describe(r);
    x.type = 'button'; x.className = 'icon-plain'; x.textContent = '✕'; x.setAttribute('aria-label', 'Keep my words as written');
    x.addEventListener('click', () => { off = true; chip(); });
    els.when.replaceChildren(say, x);
    return r;
  }
  async function take() {
    let data = null;
    try {
      const cache = await caches.open('share-inbox');
      const t = await cache.match('./share/text'), p = await cache.match('./share/photo');
      if (t) data = await t.json();
      file = p ? await p.blob() : null;
      await cache.delete('./share/text'); await cache.delete('./share/photo');
    } catch { data = null; }
    if (!data && !file) return;
    open(data || {});
  }
  function open(data) {
    off = false;
    els.text.value = words(data);
    els.msg.textContent = '';
    if (url) URL.revokeObjectURL(url);
    url = file ? URL.createObjectURL(file) : null;
    els.photo.hidden = !url;
    els.spend.hidden = !url;   // a bill or a payment screenshot: spending instead of a task
    if (url) els.img.src = url;
    chip();
    els.dlg.showModal();
    els.text.focus();
  }
  async function add(e) {
    e.preventDefault();
    const text = els.text.value.replace(/\s*\n\s*/g, ' ').trim();
    if (!text && !file) { els.msg.textContent = 'Write what the task is.'; return; }
    let photos = [];
    if (file && window.HustlPhotos) {
      const r = await window.HustlPhotos.save(file);
      if (r.error) { els.msg.textContent = r.error; return; }
      photos = [r.id];
    }
    const when = chip();
    const t = await H.addTask(when ? when.text : text || 'Photo', { photos, daily: when ? when.daily : false, day: when ? when.day : null, weekdays: when ? when.weekdays : null });
    if (!t) { els.msg.textContent = 'Write what the task is.'; return; }
    let rung = null;
    if (when && when.time) {
      const [h, m] = when.time.split(':').map(Number), at = new Date(); at.setHours(h, m, 0, 0);
      if (!when.at && at <= new Date()) at.setDate(at.getDate() + 1);
      const r = await H.addAlarm(t.text, when.at || at, when.daily ? (when.weekdays ? { repeat: 'week', weekdays: when.weekdays } : { repeat: 'day' }) : {}, { quiet: true });
      if (!r.error) rung = r.alarm;
    }
    els.dlg.close(); file = null;
    H.render();
    H.toast(`✓ Added${when ? ': ' + window.HustlWhen.describe(when) : ''}${rung ? ' · reminder set' : ''}`);
    if (window.HustlPhotos) window.HustlPhotos.upload();
  }

  async function init() {
    H = window.Hustl;
    await H.ready;
    els.form.addEventListener('submit', add);
    els.cancel.addEventListener('click', () => { els.dlg.close(); file = null; });
    els.spend.addEventListener('click', () => { const f = file; els.dlg.close(); file = null; if (f && window.HustlReceipts) window.HustlReceipts.start(f); });
    els.text.addEventListener('input', () => { if (!els.text.value.trim()) off = false; chip(); });
    els.text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); els.form.requestSubmit(); } });
    if (H.takeOpen('share')) take();
  }

  window.HustlShare = { words, open: d => { file = d && d.file || null; open(d || {}); } };
  init();
})();
