/* Smart typing: "call mom tomorrow 6pm" → the task "call mom" for tomorrow, and a reminder at 6 pm.
   Understands (in English): today, tonight, tomorrow, day after tomorrow, a weekday ("on friday", "next mon"), "in 3 days",
   "next week", dates ("5 dec", "dec 5th", "5/12" = 5 December), times ("6pm", "6:30", "at 7", "18:00", "noon",
   "morning", "evening"), and repeats ("every day", "daily", "every monday", "weekdays", "weekends").
   Also Hindi, Tamil and Telugu, in their own letters or in English letters: "kal shaam 6 baje gym", "कल शाम 6 बजे",
   "நாளை மாலை 6 மணிக்கு", "naalaikku 7 manikku", "రేపు సాయంత్రం 6 గంటలకు", "roz subah 7 baje", "har somvar",
   "parso", "3 din mein", "agle hafte", and the digits of those scripts.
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

  // Hindi, Tamil, Telugu. Words in their own letters may carry endings (நாளைக்கு, సోమవారంనాడు): T = any letters after.
  const T = '[\\p{L}\\p{M}]*';
  const IN = {
    daily: `रोज़ाना|रोजाना|रोज़|रोज|हर\\s*(?:दिन|रोज़?)|roz(?:ana|aana)?|har\\s+(?:din|roz)|தினமும்|தினம்தோறும்|ஒவ்வொரு\\s*நாளும்|dhinamum|thinamum|dinamum|ప్రతి\\s*రోజూ?|ప్రతిరోజూ?|రోజూ|pra(?:th|t)i\\s*roju`,
    every: 'हर|har|ஒவ்வொரு|ovvoru|ప్రతి|prathi|prati',
    next: 'अगले|अगला|agle|agla|அடுத்த|adutha|aduththa|వచ్చే|vachche|vacche|vache',
    after2: `परसों|parso[no]?|parsoon|parsun|நாளை\\s*மறுநாள்${T}|நாளன்னைக்கு|நாளன்றைக்கு|naalai\\s+marunaal|naalanaikku|nalanaiku|ఎల్లుండి|ellundi`,
    tomorrow: `कल|kal|நாளை${T}|naa?la(?:i|ikku|iku|akki|aki)|రేపు|repu`,
    today: `आज|aaj|இன்று|இன்னைக்கு|இன்றைக்கு|indru|inniki|innaikku|innaiku|ఈ\\s*రోజు|ఇవాళ|ఈవేళ|eeroju|ee\\s+roju|ivala|ivaala`,
    nextWeek: `(?:अगले|agle)\\s+(?:हफ्ते|हफ़्ते|सप्ताह|hafte|haftey|week)|அடுத்த\\s*வாரம்${T}|adu(?:th|tth)a\\s+va?aram|వచ్చే\\s*వారం|vac?che\\s+va?aram`,
    inDays: `(\\d{1,3})\\s*(?:(?:दिन|din)\\s*(?:में|मे|me|mein|men|बाद|bad|baad)|(?:நாள்|நாட்கள்|நாளில்|நாட்களில்|naal|naatkal|naalil|naatkalil)(?:\\s*(?:கழித்து|kazhithu))?|(?:రోజుల్లో|రోజులలో|రోజుల\\s*తర్వాత|rojullo|rojula\\s+tharvatha))`,
    unit: 'बजे|baje|bajey|மணிக்கு|மணி|man(?:i|ikku|iku)|గంటలకు|గంటలకి|గంటకు|గంటలు|ganta(?:laku|laki|ki|ku|lu)',
    parts: [
      ['morning', 'सुबह|सवेरे|subah|subha|savere|காலை|kaalai|ఉదయం|పొద్దున్నే|పొద్దున|udayam|poddunne'],
      ['afternoon', 'दोपहर|dopahar|dopehar|மதியம்|madhiyam|mathiyam|మధ్యాహ్నం|madhyahnam|madhyanam'],
      ['evening', 'शाम|shaam|sham|மாலை|maalai|சாயங்காலம்|saayangalam|sayangalam|సాయంత్రం|sayantram|saayantram'],
      ['night', 'रात|raat|இரவு|iravu|రాత్రి|ratri|raatri'],
    ],
    // Weekdays, Sunday first. Tamil வெள்ளி and சனி (also "silver", "Saturn") count only as கிழமை days.
    wd: [
      `रविवार|इतवार|ravivaa?r|itwaa?r|itvaa?r|ஞாயிற்${T}|ஞாயிறு${T}|(?:gn|ny)aayi(?:ru|tru)(?:kizhamai)?|ఆదివారం${T}|aa?divaa?ram`,
      `सोमवार|somwaa?r|somvaa?r|திங்கள்${T}|திங்கட்${T}|thinga[lt](?:kizhamai)?|సోమవారం${T}|somavaa?ram`,
      `मंगलवार|mangalwaa?r|mangalvaa?r|செவ்வாய்${T}|(?:s|ch)evvaa?i(?:kizhamai)?|మంగళవారం${T}|mangalavaa?ram`,
      `बुधवार|budhwaa?r|budhvaa?r|புதன்${T}|(?:b|p)u(?:d|t)han(?:kizhamai)?|బుధవారం${T}|budhavaa?ram`,
      `गुरुवार|बृहस्पतिवार|guruwaa?r|guruvaa?r|வியாழன்${T}|வியாழக்${T}|vi?yaa?(?:zh|l)an(?:kizhamai)?|గురువారం${T}|guruvaa?ram`,
      `शुक्रवार|shukrawaa?r|shukravaa?r|வெள்ளிக்கிழமை${T}|vellikizhamai|శుక్రవారం${T}|(?:s|sh)ukravaa?ram`,
      `शनिवार|shaniwaa?r|shanivaa?r|சனிக்கிழமை${T}|sanikizhamai|శనివారం${T}|(?:s|sh)anivaa?ram`,
    ],
    on: `(?:\\s+(?:को|ko|నాడు|naadu|nadu))?`,
  };
  const IN_WD = IN.wd.join('|');
  const wdOf = w => IN.wd.findIndex(re => new RegExp(`^(?:${re})$`, 'iu').test(w.trim()));
  const partOf = w => (IN.parts.find(([, re]) => new RegExp(`^(?:${re})$`, 'iu').test(w)) || [])[0] || w.toLowerCase();
  // 1 o'clock in the evening is 13:00 and so on.
  const apFor = (part, h) => part === 'morning' ? 'am' : part === 'afternoon' ? (h === 12 || h <= 6 ? 'pm' : 'am')
    : part === 'evening' ? 'pm' : h >= 6 && h <= 11 ? 'pm' : 'am';
  // ० १ २ … (Devanagari), ௦ ௧ … (Tamil), ౦ ౧ … (Telugu) → 0 1 2 …; one letter each, so places in the words stay the same.
  const digits = s => s.replace(/[\u0966-\u096F\u0BE6-\u0BEF\u0C66-\u0C6F]/g, c => String((c.charCodeAt(0) - 6) & 15));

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
    const text = String(input || ''), norm = digits(text);
    if (!text.trim()) return null;
    const taken = [];   // [start, end) of the words that were understood
    const free = (s, e) => taken.every(([a, b]) => e <= a || s >= b);
    const find = (re, fn) => {
      const r = new RegExp(re, 'giu');
      let m;
      while ((m = r.exec(norm))) {
        const s = m.index, e = s + m[0].length;
        if (!free(s, e)) continue;
        if (fn(m) !== false) { taken.push([s, e]); return true; }
      }
      return false;
    };
    const B = '(?<![\\p{L}\\p{N}\\p{M}])', E = '(?![\\p{L}\\p{N}\\p{M}])';   // word edges (also for letters beyond English: \p{M} are vowel signs)
    let day = null, time = null, daily = false, weekdays = null, part = null;

    // Repeats first ("every monday" isn't "monday").
    find(`${B}(?:every\\s*day|everyday|daily|${IN.daily})${E}`, () => { daily = true; });
    if (!daily) find(`${B}(?:every\\s+)?weekdays${E}`, () => { daily = true; weekdays = 0b0111110; });
    if (!daily) find(`${B}(?:every\\s+)?weekends?${E}`, m => { if (!/every|weekends/i.test(m[0])) return false; daily = true; weekdays = 0b1000001; });
    if (!daily) find(`${B}every\\s+((?:${ANY_WD})(?:\\s*(?:,|and|&)\\s*(?:${ANY_WD}))*)${E}`, m => {
      const mask = m[1].toLowerCase().split(/\s*(?:,|and|&)\s*/).reduce((a, w) => a | (1 << WD[w]), 0);
      daily = true; weekdays = mask;
    });
    if (!daily) find(`${B}(?:${IN.every})\\s+((?:${IN_WD})(?:\\s*(?:,|and|&|और|aur|மற்றும்|matrum|మరియు|mariyu)\\s*(?:${IN_WD}))*)${E}`, m => {
      const mask = m[1].split(/\s*(?:,|and|&|और|aur|மற்றும்|matrum|మరియు|mariyu)\s*/iu).reduce((a, w) => a | (1 << wdOf(w)), 0);
      if (!mask) return false;
      daily = true; weekdays = mask;
    });

    // Times.
    const setTime = (h, min, ap) => {
      h = Number(h); min = Number(min || 0);
      if (ap) { ap = ap.toLowerCase(); if (h < 1 || h > 12) return false; if (ap.startsWith('p') && h !== 12) h += 12; if (ap.startsWith('a') && h === 12) h = 0; }
      if (h > 23 || min > 59) return false;
      time = { h, min, sure: !!ap || h > 12 || h === 0 };
    };
    const PART_IN = IN.parts.map(p => p[1]).join('|');
    // "शाम 6 बजे", "maalai 6 manikku", "సాయంత్రం 6", then "6 baje"
    find(`${B}(${PART_IN})\\s*(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(?:${IN.unit}))?${E}`, m => setTime(m[2], m[3], apFor(partOf(m[1]), Number(m[2]))))
      || find(`${B}(\\d{1,2})(?:[:.](\\d{2}))?\\s*(?:${IN.unit})${E}`, m => setTime(m[1], m[2]))
      || find(`${B}(?:at\\s+|@\\s*)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*([ap]\\.?m\\.?)(?![\\p{L}\\p{N}])`, m => setTime(m[1], m[2], m[3].replace(/\./g, '')))
      || find(`${B}(?:at\\s+|@\\s*)?(\\d{1,2}):(\\d{2})${E}`, m => setTime(m[1], m[2]))
      || find(`${B}(?:at|@)\\s*(\\d{1,2})(?:\\.(\\d{2}))?${E}(?!\\s*(?:%|kg|km|rs|₹|minutes?|mins?|hours?|hrs?|days?|pages?|times?))`, m => setTime(m[1], m[2]))
      || find(`${B}(?:at\\s+)?noon${E}`, () => { time = { h: 12, min: 0, sure: true }; });
    if (!time) find(`${B}(?:in\\s+the\\s+|this\\s+)?(morning|afternoon|evening|night|${PART_IN})${E}`, m => { part = partOf(m[1]); });

    // Days.
    if (!daily) {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      find(`${B}(?:(?:the\\s+)?day\\s+after\\s+tomorrow|${IN.after2})${IN.on}${E}`, () => { day = addDays(today, 2); })
        || find(`${B}(?:tomorrow|tmrw|tmr|${IN.tomorrow})${IN.on}${E}`, () => { day = addDays(today, 1); })
        || find(`${B}tonight${E}`, () => { day = today; if (!time && !part) part = 'night'; })
        || find(`${B}(?:today|${IN.today})${E}`, () => { day = today; })
        || find(`${B}${IN.inDays}${E}`, m => { const n = Number(m[1]); if (!n || n > 365) return false; day = addDays(today, n); })
        || find(`${B}(?:${IN.nextWeek})${E}`, () => { day = addDays(today, ((8 - today.getDay()) % 7) || 7); })
        || find(`${B}(?:(?:${IN.next})\\s+)?(${IN_WD})${IN.on}${E}`, m => {
          const w = wdOf(m[1]); if (w < 0) return false;
          day = addDays(today, ((w - today.getDay() + 7) % 7) || 7);
        })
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
  // In the language Hustl is shown in (lang/*.json), when there are words for it.
  const say = s => (window.HustlLang && window.HustlLang.look(s)) || s;
  function describe(r, now = new Date()) {
    const H = window.Hustl, parts = [];
    if (r.daily) parts.push('↻ ' + say(r.weekdays ? 'Every ' + H.maskText(r.weekdays) : 'Every day'));
    else if (r.day) parts.push('📅 ' + say(r.day === dayKey(now) ? 'Today' : H.dayText(r.day)));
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
