# Hustl on Google Play: everything to fill in, and the steps

Checked on 2 December 2026 against Google's help pages. Play Console is the final word; rules change.

## Before you start: two decisions

1. **Gemini's terms.** The free Gemini tier may **not** be offered to users in the European Economic Area, Switzerland or the UK,
   and not in an app aimed at (or likely used by) people under 18. Hustl AI already asks for age and refuses under-18s. So either
   - list Hustl in **India only** (recommended to begin with) and set the target age to **18 and over**, or
   - turn on billing for the Gemini key first (paid tier), then add other countries.
   The free tier also lets Google use what is sent to improve its products; the privacy page says so.
   Source: https://ai.google.dev/gemini-api/terms
2. **A developer account** costs $25 once and needs ID verification. Your name and a contact email are shown publicly.

## Steps

| # | Step | Who |
|---|------|-----|
| 1 | Create the developer account: https://play.google.com/console | you |
| 2 | Package the app: open https://www.pwabuilder.com, enter `https://akashv182004.github.io/hustl/`, choose **Android → Google Play**. Use the values in `twa-manifest.json` (package id `io.github.akashv182004.hustl`). Turn notification delegation **on**. Make sure it targets **API 36** (required since 31 August 2026). Download the zip. | you |
| 3 | **Keep the signing key** from the zip somewhere safe and private (never in this repository). Without it the app can't be updated. | you |
| 4 | Link the site to the app, so it opens without a browser bar: the file `assetlinks.json` must be at `https://akashv182004.github.io/.well-known/assetlinks.json`. That needs a second repository named **AkashV182004.github.io** (doesn't exist yet) with the file from `assetlinks.template.json`, and the SHA-256 from Play Console → Setup → App signing. An empty `.nojekyll` file must be there too. | Claude can do it once you have the SHA-256 and say yes |
| 5 | Create the app in Play Console, fill in the listing and the forms below. | you, copy and paste |
| 6 | Closed test: new personal accounts need **at least 12 testers who stay opted in for 14 days in a row** before asking for production. | you and friends |
| 7 | Apply for production access, then release. | you |

## Store listing (copy and paste)

- **App name** (30 max): `Hustl: to-do, plan and money`
- **Short description** (80 max): `Tasks, reminders that ring, a day planner, spending, and lists with friends.`
- **Category:** Productivity · **Tags:** To-do list, Planner
- **Countries:** India · **Price:** free, no ads, no in-app purchases
- **Privacy policy:** `https://akashv182004.github.io/hustl/privacy.html`
- **Account deletion page:** `https://akashv182004.github.io/hustl/delete.html`
- **Pictures:** icon `../icons/icon-512.png`, feature graphic `feature.png` (1024 × 500), phone screenshots `phone-1.png` to `phone-6.png` (1080 × 2400, sample data). Make them again with `node tests/make-store.mjs`.

**Full description** (4000 max):

```
Hustl is a warm, vintage-styled to-do app that works offline and brings your day together.

TASKS AND REMINDERS
• Tasks for today, a later date, every day or chosen weekdays
• Smart typing: “call mom tomorrow 6pm” sets the day and a reminder
• Templates for checklists you use again, and photos on tasks
• Share to Hustl from any app, and see your tasks in Google or iPhone Calendar
• Top priorities, steps, tags, calendar and search
• Reminders that ring, also repeating ones
• Morning summary and evening check-in
• A streak that grows with every day you finish something

PLAN AND FOCUS
• Turn your list into a timed day, around your reminders
• A focus timer with breaks
• A monthly report you can share as a picture

MONEY
• Spending and income in rupees, repeating bills with reminders
• A budget per month and per category, compared with last month
• Savings goals, and splitting bills with friends (records only: Hustl moves no money)
• Download as a spreadsheet

FRIENDS
• End-to-end encrypted chats and group chats, photos and voice notes that disappear after 7 days
• Invite friends with a link or QR code; pins, search, polls and events
• Shared lists, tasks for friends, polls and challenges
• A streak board, if you choose to share yours
• Block and report

HUSTL AI (18+)
• Ask it to plan your day, add tasks or read a bill from a photo
• Flashcards and quizzes from a photo of your notes, with spaced review
• Uses Google Gemini; it can make mistakes, so check what it changes

YOURS
• Works without an account; sign in (no email needed) to sync your devices
• App lock with fingerprint, face or PIN
• English, Tamil, Hindi and Telugu
• No ads, no tracking
```

## Forms

**Target audience:** 18 and over. Not designed for children.

**Content rating (IARC):** users can interact and share text, photos and voice: yes. Moderated with report and block: yes. Shares location: no. Violence, sex, drugs, gambling: none. Digital purchases: no.

**Ads:** none. **News app:** no. **Government app:** no. **Health:** none.

**Financial features:** personal budgeting and expense records only. No loans, payments, trading or advice.

**User-generated content:** people agree to the terms and chat rules before chatting (`terms.html`); report and block in every chat and group; reports reach the admin panel in Settings. You must look at them.

**AI-generated content:** text answers by Google Gemini; ⚑ under each answer reports it.

**Data safety** (data is encrypted in transit; users can ask for deletion: yes, in the app and on the web page; nothing is sold or used for ads):

| Data | Collected | Shared | Optional | Why |
|---|---|---|---|---|
| Name (display name), user IDs | yes | no | yes (only with an account) | account, app functionality |
| Other in-app messages, photos (also a profile picture and photos on tasks), voice recordings (voice notes) | yes | no | yes | app functionality |
| Financial info: other (spending notes, budgets) | yes | no¹ | yes | app functionality |
| App activity: other user-generated content (tasks and the days daily ones were ticked, countdowns, notes, reminders, lists) | yes | yes¹ | yes | app functionality |
| Device or other IDs (push address) | yes | no | yes | notifications |
| Location, contacts, health, browsing history | no | | | |

¹ Sent to Google Gemini only when the person uses Hustl AI (Money only if they allow it). Google counts a transfer the user starts, with clear notice, as not "sharing"; declaring it as shared is the cautious answer.
Audio for speech-to-text goes to the phone's own speech service, not to Hustl.
The optional Hustl PIN app lock keeps only a salted hash of the PIN on the device; nothing about it is collected.

**App access for reviewers:** make a test account in the app just for them and give its username and password in Play Console (never in this repository). Give it a friend so chat can be reviewed.

**Permissions used:** notifications, microphone (only when tapped), camera (only when tapped).
