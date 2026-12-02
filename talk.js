/* Replies, reactions, copying and deleting, for chats and groups (chat.js and groups.js use this). Tap ⋯ on a message, or press
   and hold it. The server checks every step (message_react / message_delete in supabase.sql). */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  let open = null;   // { m, ctx }
  const els = { pin: $('#msgPin'), dlg: $('#msgDlg'), emoji: $('#msgEmoji'), text: $('#msgText'), reply: $('#msgReply'), copy: $('#msgCopy'), speak: $('#msgSpeak'), del: $('#msgDelete'), report: $('#msgReport'), close: $('#msgClose') };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };   // text, never HTML
  const H = () => window.Hustl;
  // Only what is expected from the server.
  const cleanReactions = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, e]) => EMOJI.includes(e))) : {});

  // ctx: { uid, name(id), find(id), preview(m), can(m), reply(m), react(m, emoji | null), remove(m), report?(m) }
  function menu(m, ctx) {
    if (m.deleted || m.status || !ctx.can(m)) return;
    open = { m, ctx };
    const mine = m.sender_id === ctx.uid, was = m.reactions && m.reactions[ctx.uid];
    els.text.textContent = `${ctx.name(m.sender_id)}: ${ctx.preview(m)}`;
    els.emoji.replaceChildren(...EMOJI.map(e => {
      const b = el('button', 'msg-emoji', e); b.type = 'button'; b.setAttribute('aria-label', `React ${e}`); b.setAttribute('aria-pressed', String(was === e));
      b.addEventListener('click', () => { const o = open; els.dlg.close(); o.ctx.react(o.m, was === e ? null : e); });
      return b;
    }));
    els.pin.hidden = !ctx.pin; els.pin.textContent = m.pinned ? '📌 Unpin' : '📌 Pin';
    els.copy.hidden = !m.body; els.del.hidden = !mine; els.report.hidden = mine || !ctx.report;
    els.speak.hidden = !m.body || !window.HustlSpeak || !window.HustlSpeak.supported;
    els.dlg.showModal();
  }
  // Adds the quoted message, the reactions and the ⋯ button to a message's bubble.
  function decorate(li, m, ctx) {
    if (m.deleted) { li.classList.add('gone'); return; }
    if (m.reply_to) {
      const r = ctx.find(m.reply_to), q = el('button', 'msg-quote'); q.type = 'button';
      q.append(el('b', '', r ? ctx.name(r.sender_id) : ''), el('span', '', r ? (r.deleted ? 'Message deleted' : ctx.preview(r)) : 'An earlier message'));
      q.addEventListener('click', () => { const t = li.parentElement && li.parentElement.querySelector(`[data-id="${m.reply_to}"]`); if (t) H().flash(t); });
      const from = li.querySelector('.group-from'); if (from) from.after(q); else li.prepend(q);
    }
    const all = Object.entries(m.reactions || {});
    if (all.length) {
      const box = el('div', 'msg-reacts');
      for (const e of EMOJI) {
        const who = all.filter(([, x]) => x === e).map(([id]) => id);
        if (!who.length) continue;
        const b = el('button', 'msg-react', who.length > 1 ? `${e} ${who.length}` : e); b.type = 'button';
        b.setAttribute('aria-pressed', String(who.includes(ctx.uid))); b.title = who.map(id => ctx.name(id)).join(', '); b.setAttribute('aria-label', `${e} ${b.title}`);
        b.addEventListener('click', () => { if (ctx.can(m)) ctx.react(m, who.includes(ctx.uid) ? null : e); });
        box.append(b);
      }
      li.append(box);
    }
    if (m.status || !ctx.can(m)) return;
    const meta = li.querySelector('.note-meta'), more = el('button', 'msg-more', '⋯');
    more.type = 'button'; more.setAttribute('aria-label', 'React, reply or more');
    more.addEventListener('click', () => menu(m, ctx));
    if (meta) meta.append(more);
    let t = null, x = 0, y = 0;   // press and hold
    li.addEventListener('touchstart', e => { x = e.touches[0].clientX; y = e.touches[0].clientY; t = setTimeout(() => { t = null; H().buzz([20]); menu(m, ctx); }, 500); }, { passive: true });
    const off = () => { clearTimeout(t); t = null; };
    li.addEventListener('touchmove', e => { if (t && (Math.abs(e.touches[0].clientX - x) > 10 || Math.abs(e.touches[0].clientY - y) > 10)) off(); }, { passive: true });
    li.addEventListener('touchend', off); li.addEventListener('touchcancel', off);
    li.addEventListener('contextmenu', e => { if (matchMedia('(pointer: coarse)').matches || e.target.closest('a')) e.preventDefault(); });
  }
  // The line above a message box that says what is being answered.
  function replyBar(form, text) {
    const bar = el('div', 'reply-bar'), tx = el('span'), no = el('button', 'icon-plain', '✕');
    let id = null;
    no.type = 'button'; no.setAttribute('aria-label', 'Don’t reply to it');
    bar.hidden = true; bar.append(tx, no); form.before(bar);
    const clear = () => { id = null; bar.hidden = true; };
    no.addEventListener('click', clear);
    return { clear, get id() { return id; }, set(m, name, preview) { id = m.id; tx.replaceChildren(el('b', '', `Replying to ${name}: `), document.createTextNode(preview)); bar.hidden = false; text.focus(); } };
  }
  // Asks, then the server; returns true when it's gone. The file (if any) is removed from storage too.
  async function remove(client, m) {
    if (!navigator.onLine) { H().toast('You’re offline. Reconnect and try again.'); return false; }
    if (!(await window.HustlChat.confirm('Delete this message for everyone? It can’t be undone. Someone may already have read it.', 'Delete'))) return false;
    try {
      const { data, error } = await client.rpc('message_delete', { p_id: m.id });
      if (error) { H().toast('That didn’t work. Please try again.'); return false; }
      if (data) client.storage.from('chat-media').remove([data]).then(() => {}, () => {});
      return true;
    } catch { H().toast('Couldn’t reach the server. Please try again.'); return false; }
  }
  async function react(client, m, emoji) {
    if (!navigator.onLine) { H().toast('You’re offline. Reconnect and try again.'); return false; }
    try { const { error } = await client.rpc('message_react', { p_id: m.id, p_emoji: emoji }); if (error) { H().toast('That didn’t work. Please try again.'); return false; } return true; }
    catch { H().toast('Couldn’t reach the server. Please try again.'); return false; }
  }
  const act = (btn, fn) => btn.addEventListener('click', () => { const o = open; els.dlg.close(); if (o) fn(o.m, o.ctx); });
  act(els.reply, (m, ctx) => ctx.reply(m));
  act(els.pin, (m, ctx) => ctx.pin(m, !m.pinned));
  act(els.copy, async m => { try { await navigator.clipboard.writeText(m.body); H().toast('Copied'); } catch { H().toast('This phone doesn’t allow copying here.'); } });
  act(els.speak, m => window.HustlSpeak.say(m.body, m.id));
  act(els.del, (m, ctx) => ctx.remove(m));
  act(els.report, (m, ctx) => ctx.report(m));
  els.close.addEventListener('click', () => els.dlg.close());
  async function pin(client, m, on) {
    if (!navigator.onLine) { H().toast('You’re offline. Reconnect and try again.'); return false; }
    try { const { error } = await client.rpc('message_pin', { p_id: m.id, p_on: on }); if (error) { H().toast('That didn’t work. Please try again.'); return false; } return true; }
    catch { H().toast('Couldn’t reach the server. Please try again.'); return false; }
  }
  // The pinned messages, at the top of a chat. Tap to go to one; with several, each tap shows the next.
  function pinBar(list) {
    const bar = el('button', 'pin-bar'), tx = el('span'), n = el('small');
    let pins = [], i = 0;
    bar.type = 'button'; bar.hidden = true; bar.append(el('b', '', '📌'), tx, n); list.before(bar);
    bar.addEventListener('click', () => {
      const m = pins[i % pins.length], t = m && list.querySelector(`[data-id="${m.id}"]`);
      if (t) H().flash(t);
      i++; draw(pins, bar.preview);
    });
    function draw(list_, preview) {
      pins = list_; bar.preview = preview; bar.hidden = !pins.length;
      if (!pins.length) return;
      const m = pins[i % pins.length];
      tx.textContent = preview(m);
      n.textContent = pins.length > 1 ? `${(i % pins.length) + 1} of ${pins.length}` : '';
      bar.setAttribute('aria-label', `Pinned: ${preview(m)}. Go to it`);
    }
    return { draw, reset() { i = 0; } };
  }
  // Find words in the open chat: the messages that have them are marked; ↑ ↓ go from one to the next.
  function searchBar(list, button) {
    const bar = el('form', 'find-bar'), inp = el('input', 'field'), count = el('span', 'muted'), up = el('button', 'icon-plain', '↑'), down = el('button', 'icon-plain', '↓'), no = el('button', 'icon-plain', '✕');
    inp.type = 'search'; inp.placeholder = 'Find in this chat'; inp.setAttribute('aria-label', 'Find in this chat'); inp.autocomplete = 'off'; inp.enterKeyHint = 'search';
    up.type = down.type = no.type = 'button'; up.setAttribute('aria-label', 'Earlier'); down.setAttribute('aria-label', 'Later'); no.setAttribute('aria-label', 'Close search');
    bar.hidden = true; bar.append(inp, count, up, down, no); list.before(bar);
    let hits = [], at = -1;
    const plain = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    function run(keep = false) {
      list.querySelectorAll('.hit').forEach(x => x.classList.remove('hit', 'hit-now'));
      const w = plain(inp.value.trim());
      hits = w ? [...list.querySelectorAll('.note-msg:not(.gone)')].filter(li => plain([...li.querySelectorAll('.note-body, .poll-opt span, .event-card b')].map(x => x.textContent).join(' ')).includes(w)) : [];
      hits.forEach(li => li.classList.add('hit'));
      if (!keep) at = hits.length - 1;
      at = Math.min(at, hits.length - 1);
      show();
    }
    function show() {
      count.textContent = inp.value.trim() ? (hits.length ? `${at + 1} of ${hits.length}` : 'None') : '';
      up.disabled = at <= 0; down.disabled = at < 0 || at >= hits.length - 1;
      hits.forEach((li, k) => li.classList.toggle('hit-now', k === at));
      if (hits[at]) hits[at].scrollIntoView({ block: 'center' });
    }
    const close = () => { bar.hidden = true; inp.value = ''; run(); button.setAttribute('aria-pressed', 'false'); };
    inp.addEventListener('input', () => run());
    bar.addEventListener('submit', e => { e.preventDefault(); if (at > 0) { at--; show(); } });
    up.addEventListener('click', () => { if (at > 0) { at--; show(); } });
    down.addEventListener('click', () => { if (at < hits.length - 1) { at++; show(); } });
    no.addEventListener('click', close);
    button.addEventListener('click', () => { if (!bar.hidden) return close(); bar.hidden = false; button.setAttribute('aria-pressed', 'true'); inp.focus(); });
    return { close, again: () => { if (!bar.hidden && inp.value.trim()) run(true); } };
  }
  // "typing…": a short signal to the others in the chat (never stored). onTyping(fromId).
  function typing(client, name, meId, allowed, onTyping) {
    if (!client || typeof client.channel !== 'function') return { ping() {}, stop() {} };
    let last = 0, gone = false;
    const ch = client.channel(name, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, ({ payload }) => { if (!gone && payload && typeof payload.from === 'string' && payload.from !== meId && allowed(payload.from)) onTyping(payload.from); })
      .subscribe();
    return {
      ping() { if (gone || Date.now() - last < 2500) return; last = Date.now(); try { ch.send({ type: 'broadcast', event: 'typing', payload: { from: meId } }); } catch {} },
      stop() { gone = true; try { client.removeChannel(ch); } catch {} },
    };
  }
  window.HustlTalk = { EMOJI, cleanReactions, decorate, replyBar, remove, react, pin, pinBar, searchBar, typing };
})();
