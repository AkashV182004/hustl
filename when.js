/* Smart typing: "call mom tomorrow 6pm" → the task "call mom" for tomorrow, and a reminder at 6 pm.
   Understands (in English): today, tonight, tomorrow, day after tomorrow, a weekday ("on friday", "next mon"), "in 3 days",
   "next week", dates ("5 dec", "dec 5th", "5/12" = 5 December), times ("6pm", "6:30", "at 7", "18:00", "noon",
   "morning", "evening"), and repeats ("every day", "daily", "every monday", "weekdays", "weekends").
   A chip under the box shows what was understood; ✕ keeps the words as written. Pure parsing is HustlWhen.parse(text, now). */
(() => {
  'use strict';
  const pad = n => String(n).padStart(2, '0');
  const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
  const WD = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  const FULL_WD = 'sunday|monday|tuesday|wednesday|thursday|friday|saturday';
  const ANY_WD = 'sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat';
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const MON_RE = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec';
  const monthOf = s => MONTHS.indexOf(s.slice(0, 3).toLowerCase());
  const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const PARTS = { morning: 9, afternoon: 14, evening: 18, night: 20 };

  // A real date this year (or next, if it has passed), or null.
  function dateFrom(d, m, y, now) {
    if (!(m >= 0 && m < 12 && d >= 1 && d <= 31)) return null;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let year = y ? (y < 100 ? 2000 + y : y) : now.getFullYear();
    let x = new Date(year, m, d);
    if (x.getMonth() !== m) return null;
    if (!y && x < today) { x = new Date(year + 1, m, d); if (x.getMonth() !== m) return null; }
    return x < today ? null : x;
  }

  function parse(input, now = new Date()) {
    const text = String(input || '');
    if (!text.trim()) return null;
    const taken = [];   // [start, end) of the words that were understood
    const free = (s, e) => taken.every(([a, b]) => e <= a || s >= b);
    const find = (re, fn) => {
      const r = new RegExp(re, 'giu');
      let m;
      while ((m = r.exec(text))) {
        const s = m.index, e = s + m[0].length;
        if (!free(s, e)) continue;
        if (fn(m) !== false) { taken.push([s, e]); return true; }
      }
      return false;
    };
    const B = '(?<![\\p{L}\\p{N}])', E = '(?![\\p{L}\\p{N}])';   // word edges (also for letters beyond English)
    let day = null, time = null, daily = false, weekdays = null, part = null;

    // Repeats first ("every monday" isn't "monday").
    find(`${B}(?:every\\s*day|everyday|daily)${E}`, () => { daily = true; });
    if (!daily) find(`${B}(?:every\\s+)?weekdays${E}`, () => { daily = true; weekdays = 0b0111110; });
    if (!daily) find(`${B}(?:every\\s+)?weekends?${E}`, m => { if (!/every|weekends/i.test(m[0])) return false; daily = true; weekdays = 0b1000001; });
    if (!daily) find(`${B}every\\s+((?:${ANY_WD})(?:\\s*(?:,|and|&)\\s*(?:${ANY_WD}))*)${E}`, m => {
      const mask = m[1].toLowerCase().split(/\s*(?:,|and|&)\s*/).reduce((a, w) => a | (1 << WD[w]), 0);
      daily = true; weekdays = mask;
    });

    // Times.
    const setTime = (h, min, ap) => {
      h = Number(h); min = Number(min || 0);
      if (ap) { ap = ap.toLowerCase(); if (h < 1 || h > 12) return false; if (ap.startsWith('p') && h !== 12) h += 12; if (ap.startsWith('a') && h === 12) h = 0; }
      if (h > 23 || min > 59) return false;
      time = { h, min, sure: !!ap || h > 12 || h === 0 };
    };
    find(`${B}(?:at\\s+|@\\s*)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*([ap]\\.?m\\.?)(?![\\p{L}\\p{N}])`, m => setTime(m[1], m[2], m[3].replace(/\./g, '')))
      || find(`${B}(?:at\\s+|@\\s*)?(\\d{1,2}):(\\d{2})${E}`, m => setTime(m[1], m[2]))
      || find(`${B}(?:at|@)\\s*(\\d{1,2})(?:\\.(\\d{2}))?${E}(?!\\s*(?:%|kg|km|rs|₹|minutes?|mins?|hours?|hrs?|days?|pages?|times?))`, m => setTime(m[1], m[2]))
      || find(`${B}(?:at\\s+)?noon${E}`, () => { time = { h: 12, min: 0, sure: true }; });
    if (!time) find(`${B}(?:in\\s+the\\s+|this\\s+)?(morning|afternoon|evening|night)${E}`, m => { part = m[1].toLowerCase(); });

    // Days.
    if (!daily) {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      find(`${B}(?:the\\s+)?day\\s+after\\s+tomorrow${E}`, () => { day = addDays(today, 2); })
        || find(`${B}(tomorrow|tmrw|tmr)${E}`, () => { day = addDays(today, 1); })
        || find(`${B}tonight${E}`, () => { day = today; if (!time && !part) part = 'night'; })
        || find(`${B}today${E}`, () => { day = today; })
        || find(`${B}in\\s+(\\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(days?|weeks?)${E}`, m => {
          const n = NUM[m[1].toLowerCase()] || Number(m[1]); if (!n || n > 365) return false;
          day = addDays(today, /week/i.test(m[2]) ? 7 * n : n);
        })
        || find(`${B}next\\s+week${E}`, () => { day = addDays(today, ((8 - today.getDay()) % 7) || 7); })   // next Monday
        || find(`${B}(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+(${MON_RE})\\.?(?:\\s+(\\d{4}))?${E}`, m => { day = dateFrom(Number(m[1]), monthOf(m[2]), m[3] && Number(m[3]), now); if (!day) return false; })
        || find(`${B}(?:on\\s+)?(${MON_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?${E}`, m => { day = dateFrom(Number(m[2]), monthOf(m[1]), m[3] && Number(m[3]), now); if (!day) return false; })
        || find(`${B}(?:on\\s+)?(\\d{1,2})/(\\d{1,2})(?:/(\\d{2}|\\d{4}))?${E}`, m => { day = dateFrom(Number(m[1]), Number(m[2]) - 1, m[3] && Number(m[3]), now); if (!day) return false; })
        || find(`${B}(?:(?:on|next|this|coming)\\s+(${ANY_WD})|(${FULL_WD}))${E}`, m => {
          const w = WD[(m[1] || m[2]).toLowerCase()], ahead = (w - today.getDay() + 7) % 7;
          day = addDays(today, ahead || 7);
          if (!ahead && /^this/i.test(m[0])) day = today;
        });
    }

    if (!time && part) time = { h: PARTS[part], min: 0, sure: true };
    if (!day && !time && !daily) return null;
    if (!time && !daily && day && dayKey(day) === dayKey(now)) return null;   // "today" alone changes nothing: keep the words ("Today’s plan")

    // The task's own words: what's left, without stray "at" / "on" / "by" at the edges.
    let words = text;
    taken.sort((a, b) => b[0] - a[0]).forEach(([s, e]) => { words = words.slice(0, s) + ' ' + words.slice(e); });
    words = words.replace(/\s+([,.!?])/g, '$1').replace(/\s+/g, ' ').trim()
      .replace(/(?:^|\s)(?:at|on|by|for|from|in|this|the)$/i, '').replace(/^(?:at|on|by)\s+/i, '').replace(/[\s,;:–-]+$/, '').trim();
    if (!words) return null;

    // A time with no day: today if it's still ahead, otherwise tomorrow. "at 5" (no am/pm) is the next 5 o'clock.
    let when = null;
    if (time && !daily) {
      const base = day || new Date(now.getFullYear(), now.getMonth(), now.getDate());
      let at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), time.h, time.min);
      if (!time.sure && time.h < 12) {
        const pm = new Date(at.getTime() + 12 * 3600000);
        if (day ? time.h < 7 : at <= now) at = pm;   // "tomorrow at 5" is 5 pm; "at 9" when it's 10 am: 9 pm
      }
      if (!day && at <= now) at = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1, at.getHours(), at.getMinutes());
      when = at;
      day = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    } else if (time && daily) {
      let h = time.h; if (!time.sure && h < 7) h += 12;
      time = { h, min: time.min, sure: true };
    }
    return {
      text: words, day: day ? dayKey(day) : null, daily, weekdays: daily ? weekdays : null,
      time: time ? `${pad(when ? when.getHours() : time.h)}:${pad(when ? when.getMinutes() : time.min)}` : null,
      at: when ? when.toISOString() : null,
    };
  }

  // The chip: what was understood, in words.
  const fmtTime = hm => { const [h, m] = hm.split(':').map(Number); return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(2026, 0, 1, h, m)); };
  function describe(r, now = new Date()) {
    const H = window.Hustl, parts = [];
    if (r.daily) parts.push('↻ ' + (r.weekdays ? 'Every ' + H.maskText(r.weekdays) : 'Every day'));
    else if (r.day) parts.push('📅 ' + (r.day === dayKey(now) ? 'Today' : H.dayText(r.day)));
    if (r.time) parts.push('⏰ ' + fmtTime(r.time));
    return parts.join(' · ');
  }

  let off = false, last = null;
  const els = { input: document.getElementById('taskInput'), form: document.getElementById('addForm'), chip: document.getElementById('whenChip'), say: document.getElementById('whenSay'), off: document.getElementById('whenOff') };
  const plain = () => { const b = els.form && els.form.querySelector('[data-kind="once"]'); return !b || b.getAttribute('aria-checked') === 'true'; };
  const enabled = () => !window.Hustl || !window.Hustl.state || window.Hustl.state.settings.smartTyping !== false;
  function show() {
    if (!els.chip) return;
    const v = els.input.value;
    if (!v.trim()) off = false;
    last = !off && plain() && enabled() ? parse(v) : null;
    els.chip.hidden = !last;
    if (last) els.say.textContent = describe(last);
  }
  if (els.input && els.chip) {
    els.input.addEventListener('input', show);
    els.form.addEventListener('click', e => { if (e.target.closest('.kind-btn')) setTimeout(show, 0); });
    els.off.addEventListener('click', () => { off = true; show(); els.input.focus(); });
    els.form.addEventListener('submit', () => setTimeout(() => { off = false; show(); }, 0));
  }

  window.HustlWhen = {
    parse, describe,
    // For adding: what this text means, unless turned off (✕, a chosen day, or Settings).
    take(text) { if (off || !plain() || !enabled()) return null; return parse(text); },
  };
})();
