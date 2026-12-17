# Hustl · My To-Do

An offline-first to-do list with a vinyl-record daily streak, in an "acoustic vintage" style.
It installs on desktop and mobile, works fully offline, and syncs between your devices when you sign in.

- Plain HTML + CSS + JavaScript, no build step.
- Data is saved on the device first (IndexedDB), then synced to Supabase when online.
- Optional app lock with your device's fingerprint, face or PIN.

## Live app
**https://akashv182004.github.io/hustl/**

## Made for phones
Hustl is built to be used as an app on your phone (and works in a computer browser too):
- Install it to your home screen (steps below); it opens full screen in portrait, works offline, and has
  long-press shortcuts (**Tasks**, **Set a reminder**, **Chats**).
- The card at the top of Tasks walks you through installing, then **Turn on reminder alarms**.
- The phone's **Back** button closes pop-ups and returns to your to-do list instead of leaving the app;
  the bottom menu steps aside while the keyboard is open; the app icon shows a badge for unread chats and
  overdue reminders (where the phone supports badges); a light vibration confirms ticks and alarms.
- **Reminders reach you even when Hustl is closed** (push notifications with Snooze / Done), once the
  `push` server function is set up (see *Push notifications* below). On iPhone this needs Hustl installed
  from Safari (Share → Add to Home Screen, iOS 16.4+).

## Install it
The app installs like a normal app (its own icon and window) and keeps working offline.

**Windows or Mac: Chrome or Edge**
1. Open the link above.
2. Click the **install icon** at the right end of the address bar (a screen with a ↓ arrow), or use
   **Settings → Install** inside the app.
   - Chrome menu: **⋮ → Cast, save and share → Install page as app…**
   - Edge menu: **⋯ → Apps → Install this site as an app**
3. Click **Install**. It appears in the Start menu / Applications and can be pinned to the taskbar or Dock.

**Android: Chrome**
1. Open the link in **Chrome**.
2. Tap **Install** on the banner, or **⋮ → Install app** (on some phones: **Add to Home screen**).
3. Tap **Install**. The **Hustl** icon appears on your home screen.

**iPhone or iPad: Safari**
1. Open the link in **Safari** (other browsers on iPhone can't install apps).
2. Tap the **Share** button (square with an ↑ arrow).
3. Scroll down and tap **Add to Home Screen** (on newer iOS it may be under **More**), then **Add**.
4. Open it from the **Hustl** icon. Sign in inside the installed app; it doesn't share sign-ins with Safari.

**Updates:** when a new version is published, the app shows **"Update available"**; tap it to refresh.

## Publish a change
Edit the files, bump the version (see *Releasing an update* below), then:
```bash
git add -A && git commit -m "Describe the change" && git push
```
GitHub Pages republishes the site within a minute or two.

## Set up sync (Supabase)

The to-do list works without any of this. You need it only for syncing between devices (and, later, for chat).

### 1. Create a Supabase project
1. Go to <https://supabase.com>, sign in, and click **New project**.
2. Pick a name (e.g. `hustl`), set a database password (save it somewhere safe), choose the region closest to you, and create the project.

### 2. Run the database script
1. In the project, open **SQL Editor → New query**.
2. Paste the whole of [`supabase.sql`](supabase.sql) and click **Run**. It should say "Success. No rows returned".
   It creates the tables (profiles, tasks, completion_log, follows, messages), Row Level Security policies,
   and the private `chat-media` storage bucket. It's safe to run again.

### 3. Sign-in: username + password
Nothing to switch on. People pick a **username** and **password** in the app (**Create account**), then **Sign in**.

- `register_user` in `supabase.sql` creates a normal Supabase Auth account for the username.
  The password is stored only as a **bcrypt hash**, never as plain text.
- **Sign in** sends the username and password to Supabase Auth, which checks the password against the hash
  and only then gives the app a session. Every Row Level Security rule uses that session.
- Usernames are 3–20 letters, numbers or `_` (not case-sensitive). Passwords are at least 8 characters.
- Supabase Auth limits repeated failed sign-ins, which slows down password guessing.
- There's no email, so a forgotten password can't be reset by the user. You can delete the account under
  **Authentication → Users** in Supabase and they can create it again (their synced list is lost).
- Make sure **Authentication → Sign In / Providers → Email** stays **enabled** (it's what checks passwords).

### 4. Paste your project details into `config.js`
Open **Project Settings → API** (or **Data API**) and copy:
- **Project URL** → `SUPABASE_URL`
- **anon / public** key (labelled "publishable" in newer projects) → `SUPABASE_ANON_KEY`

```js
window.HUSTL_CONFIG = {
  SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi…',
};
```

The anon key is designed to be public: Row Level Security is what protects the data.
**Never** put the `service_role` / secret key in this file.

### 5. Try it
Open the app → **Settings → Sync & account** → type a username and password → **Create account**
the first time (**Sign in** after that, on any device) → the **ON AIR** light turns green.

| ON AIR light | Meaning |
|---|---|
| Green "Synced" | Everything is saved on the server |
| Amber "Syncing" / "Queued" | Changes are being sent |
| Grey "Offline" / "Local" / "Paused" | Saved on this device; it will sync when it can |

## The Daily Track page (Tasks tab)
A leather-bound journal page with today's **Month** and **Date** filled in, and four sections:
- **Tasks to Complete:** write on the *Write a list item…* line; it asks **Add as: Just today / ↻ Daily task**.
  A **daily task** comes back unticked every day until you remove it (✕, with Undo). A **just today** task
  is cleared at midnight. Ticks count towards your streak either way; your streak history is kept.
- (Enter adds a *Just today* task.) Tick the box when it's done
  (it counts towards your daily streak). Filter with *To do / Done / All*.
- **Top Priorities:** up to six. Write on its own line, or tap ⚡ on any task to move it up (tap again to move it back).
- **Notes & Ideas:** a free-writing box, saved as you type.
- **Important Reminders:** type *Remind me to…*, pick a **date and time**, and tap **Set alarm**. When it's due it
  rings: a chime, a vibration on phones, a pop-up with **Snooze 10 min** / **Done**, and a system notification if you
  tap *Allow notifications*. Reminders sync between your devices; *Done* on one stops it ringing on the others.
  A reminder missed in the last day rings the next time you open the app. Below it is a free box for other notes.
  Adding a reminder sends a **"Reminder set"** notification; your other devices get a **"New reminder"** notification
  (also for new lines in the free reminders box).
  *Limit:* a web app can only ring while it's open or running in the background, not when it's fully closed.

Everything is saved on the device first and synced to your other devices (priorities and notes need
`supabase-update.sql` on projects set up before version 2.4; until then they stay on the device).
Your vinyl streak record, stats and 7-day meter sit below the page.

## Notifications
The `push` function runs every 30 seconds (and right after a chat message) and sends: reminders due (repeating ones move on by
themselves, `advance_repeating_alarms`), morning summaries, new chat messages (`claim_message_pushes`; each person's choices are in
`notify_prefs`), and report alerts for admins. Make yourself an admin once, in the SQL Editor:
`insert into public.admins select id from auth.users where email = 'your_username@hustl.invalid' on conflict do nothing;`
Admins also see the reports in Settings. Hustl AI asks each account once for its month and year of birth; only adult yes/no is
kept (`ai_age`), and the `ai` function refuses without a yes.

## Chat safety and privacy
- In a chat, ⋮ → **Block** ends the follow both ways; neither can find, follow or message the other until **Unblock** (bottom of
  Chats). The blocked person isn't told. ⋮ → **Report** sends a reason, an optional note and, if ticked, the last 30 messages,
  copied by the server so they can't be altered.
- Reading reports (only you can): Supabase → Table Editor → `reports`, or in the SQL Editor:
  `select r.created_at, r.reason, r.details, a.handle as reporter, b.handle as reported, r.messages from reports r
  join profiles a on a.id = r.reporter_id join profiles b on b.id = r.reported_id where r.status = 'new' order by 1 desc;`
- `privacy.html` says what is stored and who can see it. Update it, and its date, when that changes.

## Account safety
There is no email, so a **recovery code** is the way back in after a forgotten password.
- A new account gets its code straight away (shown once, only a hash is stored); others get one in Settings.
- **Forgot password?** username + code → a new password, every device signed out, and a fresh code (a code works once).
- **Change password** signs out your other devices. **Delete my account** removes everything on the server and this device.
- All of these ask for the password (or the code); 5 wrong passwords mean a 15-minute wait. See `account_*` in `supabase.sql`.

## Planning, repeats and search
- Adding a task asks **Just today**, **Tomorrow**, **Pick a date**, **Daily** or **Weekly** (chosen weekdays). Planned tasks wait under **Later**.
- **Steps** inside a task (edit box; unfold to tick), one **tag** per task ("Read #study" or the edit box) with a filter row, and
  **Reorder** (drag the handles, or arrow keys). Stored as `subtasks`, `tag` and `pos` on the task.
- **Calendar**: a month with dots for tasks, reminders and money; tap a day to see it or add to it.
- **Focus**: 15–60 minutes on one task, then a break. A reminder behind it rings if Hustl is closed. Minutes stay on the device.
- Unfinished tasks from earlier days wait in a card: move the ticked ones to today, clear the rest (cleared by themselves after a week).
- **Search** (top right, Ctrl+K on computers) covers tasks, reminders, notes, spending, chats and Hustl AI, on the device.
- **Morning summary** (Settings): one notification a day at the time you choose, in your own time zone. `summary_prefs` and
  `claim_morning_summaries` in `supabase.sql`; sent by the `push` function's 30-second run.
- Tap a task to change its words, date or repeat; tap a reminder to change its words or time.

## Money (the expense tracker tab)
Track what you spend each month, in rupees.
- **Add an expense:** amount, category (Food, Groceries, Travel, Shopping, Bills, Fun, Health, Study, Other), an optional
  note and the day (today by default; past days allowed, future days not). Tap an expense to edit it; ✕ deletes it, with Undo.
- **Each month:** the total spent, today (or the biggest day for past months), the average per day, spending by category
  (biggest first, with its share), and a day-by-day list. ‹ › moves between months.
- **Monthly budget:** set one amount; a bar shows how much is left, turns yellow from 80% and red when you go over.
- **Income:** switch the form to Income (salary, pocket money, business, gift, refund). Once there is any, each month shows
  came in, spent, and what's left (or "Short by").
- **Repeats:** choose every week, month or year when adding. Each entry adds itself on its day (missed ones are caught up), and
  one repeat on one date always gets the same id, so several devices never add it twice. Tap a repeat to change it, ✕ stops it.
- **Category budgets:** in the same box as the monthly budget (`money_budget.cats`). By category then shows what's left; adding an
  expense says so from 80%.
- **Compared with last month:** this month so far against the same days of last month, the categories that changed most, six months of bars.
- **Bills:** a repeating expense, or one **Once, on a later date**, can remind you on the day or 1, 3 or 7 days before. Money lists
  them, **Paid** adds one early (and it isn't added again on its day). `claim_bill_reminders` sends a notification between 9 and 11 in
  the morning in the person's time zone, once per bill.
- **Spreadsheet:** a month, a year or everything as a CSV file (words that could run as a formula get a ' in front).
- **Savings:** goals with money put in or taken out (`money_goals`, `money_goal_moves`); never counted as spending.
- **Split:** bills shared with Hustl friends or just names. The friend says "I've paid", the payer confirms. Only records, no payments.
  The payer sees every share, a friend only their own. `split_*` functions and `my_splits` in `supabase.sql`; needs a connection.
- **Hustl AI:** "spent 250 on lunch" or **Scan a bill** in Money; each card has Undo. It sees totals and past entries (to answer
  "how much on food this month?") only if the person turns on **Let Hustl AI see my Money** in Settings (off by default, per account).
- Saved on the device first (works offline and signed out), synced to your account and other devices when signed in
  (`expenses`, `incomes`, `money_repeats` and `money_budget` in `supabase.sql`; only you can see yours). Included in Backup / Restore.

## Voice, day planner, AI chats, shared lists, streak board (2.21)

- **Voice** (`voice.js`): a microphone at tasks, reminders, notes, chats, lists and Hustl AI. It uses the browser's speech service
  (`SpeechRecognition`); hidden where there is none. Language in Settings → Voice.
- **Day planner** (`planner.js`, table `day_plans`): gives the day's tasks a time around reminders and fixed things; works offline.
  Hustl AI can make one too (`plan_day`).
- **Hustl AI chats** (`ai.js`): General, Study, Work, Personal and your own, each with its own conversation on the device.
- **Shared lists** (`lists.js`, `shared_list*` tables, `list_*` functions): the owner invites friends, who join or not. Lines work
  offline and are live. Nothing is written except through the functions; only people who joined can read the lines.
- **Streak board** (`streaks.js`, `streak_share`, `streak_board()`): off until switched on; you see friends who share, they see you.

## Voice notes, groups, evening check-in, report, languages, tour, stores (2.22)

- **Voice notes** (`vnote.js`): up to 2 minutes, recorded in the chat, kept like photos (private bucket, 7 days).
- **Group chats** (`groups.js`, `group_*` in `supabase.sql`): up to 20 people, invited by the owner. Someone who joins sees what is
  written from then on. Files live in `{sender}/g-{group}/…`; blocking hides people from each other there too.
- **Chat rules** (`terms.html`): agreed to once before chatting. `delete.html` explains deleting an account from the web.
- **Evening check-in** (`evening.js`) and **monthly report** (`report.js`): on the device; the notification comes from the "push" function.
- **Languages** (`i18n.js`, `lang/*.json`): English text → translation, `{0}` stands for anything. What people write is never touched.
  To add a language: add a file, list it in `i18n.js` and `sw.js`.
- **Welcome tour** (`tour.js`). **Reporting a Hustl AI answer:** ⚑ under it; admins read them in Settings.
- **App stores:** see `store/PLAY-STORE.md`. Pictures: `node tests/make-store.mjs`.

## Read aloud, study sets, pictures, replies, polls, given tasks, challenges (2.23)

- **Read aloud** (`speak.js`): the phone's own voice (`speechSynthesis`).
- **Study sets** (`study.js`, `study_decks`): flashcards with boxes and quizzes; `make_flashcards` lets Hustl AI make them from a photo.
- **Profile pictures** (`pics.js`, `profile_pictures`): one small JPEG, downloaded only when `profiles.avatar_at` changes.
- **Replies, reactions, deleting** (`talk.js`, `message_react`, `message_delete`) and **polls** in groups (`group_vote`).
- **Tasks for friends** (`give.js`, `task_offers`) and **challenges** (`challenges.js`): nothing is written except through the functions.

## Encryption, pins, finding, typing, events, invitations, challenge photos, colours (2.24)

- **End-to-end encryption** (`e2e.js`, `device_keys`, `enc` on messages): a P-256 key pair per device (the private key can't be
  exported); each message gets a new AES-GCM key, locked for every device in the chat (ECDH → HKDF). Photos and voice notes are
  locked with it. A 30-digit code (🔒 Encryption in a chat's ⋮ menu) lets two people check nobody swapped a key. Falls back to
  unlocked messages for someone whose app has no key yet. Polls, events, reactions and pins aren't locked.
- **Pins and finding** (`talk.js`), **typing…** (Realtime broadcast, never stored), **events** in groups (`event`, `rsvps`).
- **Invitations** (`invite.js`, `qr.js`): `?add=<User ID>` links and a QR code made here (`tests/qr.mjs` checks it against the
  Python `qrcode` library's output, saved in `tests/qr-reference.json`).
- **Challenge photos** (`challenge_photo`, files `{me}/c-{challenge}/…`, gone after 7 days). **Colours**: Settings → Lighting.

## Share to Hustl, smart typing, templates, task photos, phone calendar, spaced review (2.25)

- **Share to Hustl** (`share.js`, `share_target` in the manifest, `takeShare` in `sw.js`): on Android, once Hustl is installed,
  it shows in the Share menu. The service worker keeps the words/link/photo in the `share-inbox` cache and opens `?share=1`.
- **Smart typing** (`when.js`): "call mom tomorrow 6pm", "gym every day at 7am", "water plants every mon and thu", "exam on
  friday". Worked out on the phone (Hindi, Tamil and Telugu too since 2.26); a chip shows what it understood, ✕ keeps the words as written. A time also
  sets a reminder.
- **Templates** (`templates.js`, table `task_templates`): checklists to add as one task with steps or as separate tasks;
  "📋 Save as template" in a task's pop-up.
- **Photos on tasks** (`photos.js`, `tasks.photos`, private bucket `task-photos`, files `{me}/{task}/{photo}.jpg`): up to 3,
  shrunk to 1280px JPEG. Kept on the device first, uploaded after a sync; files no task uses are removed
  (`my_orphan_task_photos`).
- **Phone calendar** (`calfeed.js`, function `cal`, table `calendar_feeds`): a private `.ics` link. The phone makes a random
  secret and sends only its SHA-256; the `cal` function looks it up with `calendar_feed()` (service role only). Deploy with
  `npx supabase functions deploy cal --remote=<project-ref> --no-verify-jwt --use-api` (calendar apps can't sign in, the
  secret in the link is the key).
- **Spaced review** (`study.js`): Again / Hard / Got it / Easy set when a card comes back (1, 3, 7, 14, 30 days), and
  "🔁 Review today" mixes what's due from every set. The Study button shows how many are due.

## Quick actions, habit report, countdowns, Hustl PIN, smart typing in Indian languages (2.26)

- **Quick actions** (`shortcuts` in the manifest, `icons/sc-*.png`, `takeUrlAction` in `app.js`): press and hold the
  installed app's icon for Add a task, Set a reminder, Add spending, Ask Hustl AI and Chats. `?go=task|reminder|spend|ai`
  opens the page with the box ready to type in.
- **Habit report** (`habits.js`, column `tasks.habit`): a daily or weekly task keeps the days it was ticked
  (`{from, days}`, up to 370). 📈 Habits under the stats (or 📈 Habit in a daily task's pop-up) shows the run, the best
  run, this month and an 18-week grid. Days a task isn't meant for don't break a run; today, not yet ticked, doesn't either.
- **Countdowns** (`countdowns.js`, table `countdowns`): "Semester exam, 12 Feb" shows the days left at the top of Tasks
  (the nearest three). A study set can be linked: "4 of 10 cards learned · about 1 a day". The `push` function sends a
  morning reminder 30, 7 and 1 day before and on the day (`claim_countdown_alerts()`, 9–11 am in the person's time zone),
  and the calendar link shows them as all-day events.
- **Hustl PIN** (`lock.js`): the app lock can use a 4–8 digit PIN where there's no fingerprint or face unlock, or instead
  of it. Only a PBKDF2-SHA256 hash (210,000 rounds, random salt) is kept, on the device. Five wrong tries, then a wait that
  doubles (30 s up to 15 min), kept across reloads. "Forgot it?" clears this device and signs out; synced data comes
  back on sign-in. While locked, chat and group notifications say only "New message" (the service worker reads the
  `app-flags` cache).
- **Smart typing in Hindi, Tamil and Telugu** (`when.js`): "kal shaam 6 baje gym", "कल शाम 6 बजे", "நாளை மாலை 6 மணிக்கு",
  "రేపు సాయంత్రం 6 గంటలకు", "har somvar", "தினமும்", "ప్రతి శనివారం"; Indian digits work too. Words that only look like a
  day ("வெள்ளி நகை") are left alone.
- After `supabase-update.sql`, redeploy both functions:
  `npx supabase functions deploy push --project-ref <project-ref> --no-verify-jwt --use-api` and the same for `cal`.

## Live voice, faster Hustl AI (2.29)

- **Live voice** (`live.js`): voice mode is now a real call with Google's live voice model (`gemini-live-1`, Gemini Live).
  The phone streams the microphone (16 kHz) straight to Google over a WebSocket and plays its voice (24 kHz) as it answers,
  so it replies as soon as you stop talking, in a natural voice, and you can talk over it to cut it off. The `ai` function
  only makes a one-use pass for each call (`POST { op: 'live', context }`, Google's ephemeral tokens), locked to Hustl's
  model, instructions and actions; the Gemini key never leaves the server. Actions run on the phone as in the AI tab, and
  each turn is kept in the AI chat. A call counts as one Hustl AI message and lasts up to 15 minutes. If live voice can't
  start (an older browser, Google down, `LIVE_OFF=1`), voice mode uses the phone's own speech as before and says why.
  Optional secrets: `LIVE_MODEL`, `LIVE_VOICE` (default Kore), `LIVE_OFF`.
- **No more 30-second waits:** the function's logs showed answers taking 29–32 s, because a slow model had to run out its
  whole time limit (10 s, then 14 s) before the next was tried, and a restarted function forgot which models were slow. Now
  every model answers as a stream; if one hasn't started within a few seconds (2.5 s in voice, 4 s in the AI tab), the next
  is asked as well and the first to start wins. Each attempt's time is written to the function's log (`ai: …`).
- **The AI tab shows answers as they are written** instead of the thinking dots until the end.
- Redeploy the `ai` function (no database change).

## Faster voice mode (2.28)

- **Spoken as it is written** (`voicemode.js`, `ai.js`, `supabase/functions/ai/core.mjs`): voice mode asks the `ai` function for a
  streamed answer (`stream: true`, lines of JSON: `{ t }` for each piece, then `{ done, status, …the usual answer }`). Gemini is
  called with `streamGenerateContent`, and the phone speaks each whole sentence as soon as it is complete instead of waiting for
  the whole answer. An older server sends the answer whole and it is still read aloud.
- **Thinks less, says less:** voice requests use Gemini's MINIMAL thinking level (LOW if a model refuses it) and a short,
  answer-first, spoken style. When it only does things (adds a task…), it doesn't wait for a second Gemini answer: the phone
  says what it did from its own cards.
- **Hears you sooner:** it answers as soon as the phone marks the words final, or after 1.2 s of quiet, without waiting for the
  phone to stop listening. Tapping the microphone (or the orb) while Hustl talks cuts in.
- **Less waiting on the server:** connected apps are looked up while the account is checked, and opening voice mode wakes the
  function while Hustl says hello.
- Redeploy the `ai` function (no database change): `npx supabase functions deploy ai --project-ref <project-ref> --no-verify-jwt --use-api`.

## Voice mode, receipts, connected apps, shared study sets, UPI (2.27)

- **Voice mode** (`voicemode.js`): say “Open voice mode” into any microphone in Hustl (or type it in the task or AI box, tap
  🎙️ Voice mode in the AI tab, or press and hold the icon → Voice). Hustl says “Hi, I am Hustl. What should I do now?”,
  listens, asks Hustl AI (the same actions as the AI tab), reads the answer aloud and listens again; “stop” or “bye” ends it.
  It listens only while open. Opened from the home-screen icon it waits for one tap first (phones need one before speaking).
- **Receipt photos** (`receipts.js`): up to 3 on an expense, kept like task photos (`expenses.photos`, same private bucket).
  “✨ Fill in from the photo” asks Hustl AI to read the amount, shop and date into the form; sharing a screenshot to Hustl
  offers “🧾 Add to spending”.
- **Connected apps (MCP)** (`apps.js`, `supabase/functions/ai/mcp.mjs`): Settings → Connected apps takes another app’s MCP
  server address (Streamable HTTP) and optional access key. The key is stored with `vault.create_secret` (Supabase Vault)
  by `mcp_save`; the table has no API access at all, `mcp_list` never returns keys, and only the `ai` function reads them
  (`mcp_servers_for`, service role). On each Hustl AI message the function connects to the person’s enabled apps (at most
  5, 40 tools), offers their tools to Gemini, runs tools marked `readOnlyHint` and returns every other call as `pending`
  for a “Do it” tap (`POST { confirm }`). Once anything has been read from an app, later tool calls in that answer wait for
  a confirm too, and Hustl deletes are dropped, so text inside an app can’t steer Hustl. Addresses must be https on port
  443 with a real host name (no IPs, no local names, no private DNS answers); redirects aren’t followed; answers are
  limited in time and size. OAuth-only servers aren’t supported yet: they need an access key or a link with one in it.
- **Share a study set** (`deckshare.js`): Study → a set → Share, with one or more friends who follow you back. They get a
  copy of the questions, answers and wrong answers (never how well you know them) and add it or say no; the giver sees
  which (`deck_give`, `deck_answer`, `deck_unsend`, `my_deck_offers`; a `deck` friend event sends the notification).
- **Pay back with UPI** (`split.js`): save your UPI ID in Money → Split (`upi_set`). A friend who owes you on an open
  split gets “Pay ₹… with UPI”, which asks `upi_to_pay` for your UPI ID (only given while they owe you) and opens their
  UPI app with `upi://pay?pa=…&pn=…&am=…&cu=INR&tn=…`; they pay there and tap “I’ve paid”. Hustl never moves money.
- After `supabase-update.sql` (needs Supabase Vault, on by default), redeploy the `ai` and `push` functions:
  `npx supabase functions deploy ai --project-ref <project-ref> --no-verify-jwt --use-api` (and the same for `push`).

## Hustl AI (the AI tab)
An assistant powered by **Google Gemini** (`gemini-3.8-flash`). It sees your tasks and reminders and can add tasks,
daily tasks and top priorities, tick things off, and set or remove reminders with alarms; every change shows as a card.
Tap 📷 for the **live camera** (capture, then "Ask about it" or "🔍 Search it") or the gallery. The photo is shrunk on the phone (1280px JPEG) and Gemini looks at it with your question
(read a handwritten list, a bill, a timetable…). "Search it" identifies what it is and gives a "🔍 Search Google" button with a good query
(free; Gemini's own Google Search grounding needs billing). Only the newest photo is sent; a small copy stays in the chat on the device.
- `supabase/functions/ai/`: the Edge Function. It checks you're signed in, counts the message (**1000 per person
  per day**, `ai_take_message` in `supabase.sql`), and asks Gemini. The app carries out the actions on the device.
- **Model chain:** `gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`. Each model
  has its own free allowance, so when one is used up (or busy) the next answers. A used-up model is skipped until
  Google resets it (midnight US Pacific, about 1:30 pm IST). Change the order with the `GEMINI_MODELS` secret
  (comma-separated).
- Set up once: create a key at **https://aistudio.google.com/apikey** (with billing enabled; on the free tier Google
  may use what you send to improve its products), then
  `npx supabase secrets set GEMINI_API_KEY=your-key --remote=<project-ref>` and deploy with
  `npx supabase functions deploy ai --remote=<project-ref> --no-verify-jwt --use-api`.
  Optional secrets: `GEMINI_MODELS`, `AI_DAILY_LIMIT`.
- Your messages, photos and lists are sent to Google to answer. Needs a connection and a signed-in account.

## Push notifications (alarms when the app is closed)
- `supabase/functions/push/`: the Edge Function. Every 30 seconds the database (pg_cron + pg_net) asks it to send
  reminders that just came due; the app also asks it to tell your other devices about a new reminder.
  Messages are encrypted to each device (Web Push, RFC 8291) and signed with your VAPID key (RFC 8292).
- Set up once: deploy the function, store its secrets (VAPID private key, contact, schedule password) in Supabase,
  run `supabase-update.sql`, then run `supabase-push-schedule.sql` with your project ref and schedule password.
  The VAPID **public** key is in `config.js`; the private key never leaves Supabase.
- On phones: Android (Chrome) works with Hustl closed; iPhone needs Hustl installed to the Home Screen.
  On a computer the browser must be running (it can be in the background).

## How sync works
- Every change is saved on the device instantly and added to an outbox.
- The outbox is sent when you come back online, every 60 seconds, when you return to the app, and shortly after each change.
- **Tasks:** the most recent edit wins (by `updated_at`); the server enforces this too. Deleted tasks are kept as "deleted" so the deletion syncs.
- **Streak log:** for each day, the larger count wins. (So un-ticking a task on one device may not lower the count on another.)
- Signing out keeps your list on the device.

## How chat works
- Add a friend by their **User ID** (Chats → Add friend). You can chat once you **follow each other**;
  the database enforces this, so nobody else can read or send to your conversations.
- Notes arrive instantly through Supabase Realtime. Unread notes show a badge on **Chats** and in the list.
- Sent notes show **✓ Sent**, then **✓✓ Read** once your friend opens the chat.
- Offline, a note shows **⏳ waiting to send** and goes out by itself when you reconnect (never twice).
  Your recent chats are saved on the device, so they open without a connection.
- On a computer the chat (and its message box) sits beside your friends list; on a phone, tap a friend
  (or the 💬 button) to open the chat full screen. **Follow back** opens the chat with your new friend.
- **Photos:** tap the 📷 camera button next to Send. On a phone it opens the phone's camera; on a computer it opens
  the webcam (Capture → Send photo), or *Choose a photo instead*. Photos are shrunk to 1600px JPEG, stored in the
  private `chat-media` bucket, and opened through short-lived private links; tap one to see it full screen.
  Taken offline, a photo waits and sends itself later. Photos disappear after 7 days, like notes.
- **Limits:** you can follow up to **50** people and have up to **50** followers (the database enforces both).
  Chats shows your counts, e.g. *Following 12/50 · Followers 9/50*.
- **Notes disappear after 7 days.** The server hides them at once and deletes them with an hourly job
  (`pg_cron`); the app also asks for a clean-up when it opens, and removes them from the device.
- If either of you unfollows, the chat locks ("Follow each other to start chatting") until you both follow again.

## Run locally
Any static server works, for example:

```bash
npx http-server -p 8080 -c-1
```

Then open <http://localhost:8080/>.

## Tests
```bash
npm install
npx playwright install chromium
npm test
```

- `tests/sql.mjs`: runs `supabase.sql` in real Postgres (PGlite) and checks every security rule.
- `tests/phase1.mjs`: tasks, streak, offline reload, desktop + mobile, light + dark.
- `tests/lock.mjs`: list-first layout and the fingerprint / PIN app lock (using a virtual authenticator).
- `tests/sync.mjs`: sign-in and two-device sync, offline queue and conflicts (using an in-memory fake Supabase).
- `tests/social.mjs`: User IDs, display names, Add friend, Follow back and unfollow between two people.
- `tests/chat.mjs`: chat between friends: live delivery, unread badges, read receipts, offline outbox, saved chats, the follow-each-other lock, and photos (webcam, phone camera, shrinking, offline, 7-day clean-up).
- `tests/journal.mjs`: the Daily Track page: Month/Date, top priorities (max 6), notes and reminders saving and syncing, and an older database without the update.
- `tests/daily.mjs`: daily vs just-today tasks across midnight, removing with Undo, other devices, an older database.
- `tests/alarms.mjs`: reminder alarms: setting, ringing, snooze, done, missed reminders, two devices, and an older database.
- `tests/mobile.mjs`: Hustl on an Android phone and an iPhone: fits the screen, tap sizes, no zoom when typing, install / alarm card, Back button, shortcut.
- `tests/webpush.mjs`, `tests/pushfn.mjs`, `tests/push.mjs`: push encryption (matches the RFC example), the server function, and real pushes into the service worker with the app closed.
- `tests/aifn.mjs`, `tests/ai.mjs`: the AI server function (request, actions, limit, errors) and the AI tab on a phone.
- `tests/voicemode.mjs`: voice mode (fake microphone and voice): the hello, doing things, reading answers, “bye”.
- `tests/mcpfn.mjs`: connected apps on the server (stand-in app and Gemini): allowed addresses, reads vs. confirms, the
  prompt-injection guard, apps that are down or misbehave, confirming and Check. `tests/apps27.mjs`: the Settings panel,
  “Do it” cards and saying yes in voice mode. `tests/share27.mjs`: sharing a study set and paying a split back with UPI, on
  two phones.
- `tests/tasks26.mjs`: quick actions, the habit report, countdowns, the Hustl PIN lock (wrong tries, waits, Forgot it?, quiet notifications) and smart typing in Hindi, Tamil and Telugu.
- `tests/version.mjs`: one version number in every file, so browsers never mix old and new files.

## Releasing an update
Bump the version in `app.js`, `package.json`, `sw.js` and the `?v=` tags in `index.html` (all the same number; `node tests/version.mjs` checks). Installed apps then fetch the new files and show "Update available, tap to refresh".
