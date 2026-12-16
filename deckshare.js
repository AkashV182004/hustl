/* Share a study set with friends: they get a copy of its questions and answers (not how well you know them) and add it to
   their sets or say no; you see what they did (Study, at the bottom). The rules are on the server (deck_* and my_deck_offers
   in supabase.sql); needs a connection. */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const MAX_TO = 10;
  let H = null, S = null, uid = null, offers = [], state = 'none', loading = null, rerun = false, busy = false, deck = null, picked = new Map();
  const els = { dlg: $('#deckShareDlg'), form: $('#deckShareForm'), title: $('#deckShareTitle'), friends: $('#deckShareFriends'), none: $('#deckShareNone'), msg: $('#deckShareMsg'), send: $('#deckShareSend'), cancel: $('#deckShareCancel') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const cleanCards = v => (Array.isArray(v) ? v : []).filter(c => c && str(c.f, 300) && str(c.b, 300)).slice(0, 200)
    .map(c => ({ f: str(c.f, 300), b: str(c.b, 300), w: (Array.isArray(c.w) ? c.w : []).map(x => str(x, 150)).filter(Boolean).slice(0, 3) }));
  const clean = v => (Array.isArray(v) ? v : []).filter(o => o && typeof o.id === 'string' && str(o.title, 80)).map(o => ({
    id: o.id, title: str(o.title, 80), n: Math.max(0, Math.min(200, Number(o.n) || 0)), mine: !!o.mine,
    status: ['offered', 'added', 'declined'].includes(o.status) ? o.status : 'offered', cards: Array.isArray(o.cards) ? cleanCards(o.cards) : null,
    person: { id: str(o.person && o.person.id, 60), name: str(o.person && o.person.name, 40) || 'Someone' } }));
  const missing = e => e.code === 'PGRST202' || /could not find|unknown function/i.test(e.message || '');
  const friends = () => ((window.HustlChat && window.HustlChat.people) || []).filter(p => p.iFollow && p.followsMe);
  const waiting = () => (uid && state !== 'missing' ? offers.filter(o => !o.mine && o.status === 'offered' && o.cards && o.cards.length) : []);
  const mine = () => (uid && state !== 'missing' ? offers.filter(o => o.mine) : []);

  function refresh() {
    if (!S || !S.session || !uid) return Promise.resolve();
    if (!navigator.onLine) { changed(); return Promise.resolve(); }
    if (loading) { rerun = true; return loading; }
    return (loading = (async () => {
      do {
        rerun = false;
        const who = uid;
        try {
          const { data, error } = await S.client.rpc('my_deck_offers');
          if (who !== uid) continue;
          if (error) state = missing(error) ? 'missing' : 'failed';
          else { offers = clean(data); state = 'ok'; await H.store.set('deckOffers:' + who, offers); }
        } catch { state = 'failed'; }
      } while (rerun && uid);
    })().finally(() => { loading = null; changed(); tellNew(); }));
  }
  function changed() { dispatchEvent(new Event('hustl:deck-offers')); }
  // Once for each new set given to me, unless Study is open (it shows them there).
  async function tellNew() {
    const who = uid, list = waiting();
    if (!who || !list.length) return;
    const seen = await H.store.get('deckSeen:' + who, []), fresh = list.filter(o => !seen.includes(o.id));
    if (!fresh.length || who !== uid) return;
    await H.store.set('deckSeen:' + who, [...list.map(o => o.id), ...seen].slice(0, 200));
    if ($('#studyDlg') && $('#studyDlg').open) return;
    const o = fresh[0];
    H.toast(fresh.length > 1 ? `📚 ${fresh.length} study sets from friends` : `📚 ${o.person.name} shared a study set: ${o.title}`, { actionLabel: 'See it', duration: 7000, action: () => window.HustlStudy && window.HustlStudy.open() });
  }
  async function call(fn, args) {
    if (!navigator.onLine) return { error: 'You’re offline. Reconnect and try again.' };
    try {
      const { data, error } = await S.client.rpc(fn, args);
      if (!error) return { data };
      const m = error.message || '';
      console.warn('[hustl] deck share:', m);
      return { error: /not a friend/.test(m) ? 'You can only share with friends who follow you back.' : /too many/.test(m) ? 'That’s a lot of sets. Wait until they’ve answered some, or try tomorrow.' : /not found/.test(m) ? 'That set isn’t there any more.' : 'That didn’t work. Please try again.' };
    } catch { return { error: 'Couldn’t reach the server. Please try again.' }; }
  }

  /* ---------------- Given to me ---------------- */
  // Add it: the cards come from the server, as a new set of mine with the same id (so asking twice doesn't make two).
  async function answer(o, yes) {
    if (busy) return null;
    busy = true; changed();
    const r = await call('deck_answer', { p_id: o.id, p_add: !!yes });
    let made = null;
    if (!r.error && yes) {
      const old = H.state.decks.find(d => d.id === o.id), got = r.data && Array.isArray(r.data.cards) ? r.data : { title: o.title, cards: o.cards };
      if (old) { if (old.deleted) await H.changeDeck(o.id, { deleted: false }); made = old; }
      else made = await H.addDeck(str(got.title, 80) || o.title, cleanCards(got.cards), { id: o.id });
    }
    busy = false;
    await refresh();
    H.toast(r.error ? r.error : yes ? (made ? `📚 Added: ${made.title}` : 'That set had no cards') : `${o.person.name} will see you said no`);
    return made ? made.id : null;
  }
  async function unsend(o) {
    if (busy) return;
    busy = true; changed();
    const r = await call('deck_unsend', { p_id: o.id });
    busy = false;
    await refresh();
    if (r.error) H.toast(r.error);
  }

  /* ---------------- Sharing ---------------- */
  function open(d) {
    if (!d) return;
    if (!uid) return H.toast('Sign in to share a study set.', { actionLabel: 'Sign in', action: () => { const s = $('#studyDlg'); if (s && s.open) s.close(); H.openScreen('settings'); } });
    if (state === 'missing') return H.toast('Sharing study sets isn’t set up on the server yet.');
    if (!d.cards.length) return H.toast('Add some cards first.');
    deck = d.id; picked = new Map();
    els.title.textContent = `Share “${d.title}”`;
    els.msg.textContent = '';
    draw();
    els.dlg.showModal();
  }
  function draw() {
    const f = friends();
    els.none.hidden = f.length > 0;
    els.friends.replaceChildren(...f.map(p => {
      const b = el('button', 'chip money-cat', p.display_name); b.type = 'button';
      b.setAttribute('aria-pressed', String(picked.has(p.id)));
      b.addEventListener('click', () => {
        if (picked.has(p.id)) picked.delete(p.id);
        else if (picked.size >= MAX_TO) { els.msg.textContent = `Up to ${MAX_TO} friends at a time.`; return; }
        else picked.set(p.id, H.uuid());   // one id per friend, kept for retries
        els.msg.textContent = '';
        draw();
      });
      return b;
    }));
    els.send.textContent = picked.size > 1 ? `Share with ${picked.size}` : 'Share';
  }
  async function send() {
    const d = H.state.decks.find(x => x.id === deck && !x.deleted);
    if (!d) return els.dlg.close();
    if (!picked.size) { els.msg.textContent = 'Choose a friend.'; return; }
    if (busy) return;
    busy = true; els.send.disabled = true; els.msg.textContent = '';
    const cards = d.cards.map(c => ({ f: c.f, b: c.b, w: c.w || [] })), names = [];
    let error = null;
    for (const [to, id] of [...picked]) {
      const r = await call('deck_give', { p_id: id, p_to: to, p_title: d.title, p_cards: cards });
      if (r.error) { error = r.error; break; }
      names.push((friends().find(p => p.id === to) || {}).display_name || 'a friend');
      picked.delete(to);
    }
    busy = false; els.send.disabled = false;
    draw();
    if (error) { els.msg.textContent = names.length ? `Shared with ${names.join(', ')}. ${error}` : error; refresh(); return; }
    els.dlg.close();
    await refresh();
    H.toast(`📚 Shared with ${names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ')}`);
  }

  async function init() {
    H = window.Hustl; S = window.HustlSync;
    await H.ready;
    els.form.addEventListener('submit', e => { e.preventDefault(); send(); });
    els.cancel.addEventListener('click', () => els.dlg.close());
    H.on((type, d) => { if (type === 'push' && d && d.kind === 'friend') refresh(); });
    addEventListener('online', refresh); addEventListener('offline', changed);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    const onAuth = async s => {
      const now = s ? s.user.id : null;
      if (now === uid) return;
      uid = now; offers = []; state = 'none';
      if (els.dlg.open) els.dlg.close();
      if (now) { const c = await H.store.get('deckOffers:' + now, []); if (uid !== now) return; offers = clean(c); }
      changed();
      if (now) await refresh();
    };
    addEventListener('hustl:auth', e => onAuth(e.detail.session));
    onAuth(S.session);
  }
  window.HustlDeckShare = { open, refresh, answer, unsend, waiting, mine, get busy() { return busy; } };
  init();
})();
