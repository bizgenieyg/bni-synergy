# Inventory of WhatsApp messages (task 19)

State before task 19 → where every message lives now. "Text" is the standard text in `services/messageDefaults.js` (`TEMPLATES.ru` = group 1,
the old text character for character; `TEMPLATES.he` = draft for new Hebrew groups, see `docs/he-review.md`).
All sends go through `services/messages.js` (`render`); the texts of a group are rows of `message_templates`.

| key | to | when | where the text was (before) → where it is sent (now) | data substituted |
|---|---|---|---|---|
| `guest_registration` | guest | right after the registration form | server.js `POST /api/register` (inline) → same route, `messages.registration` | guest first name, group name, date/weekday/time, address, Waze, payment link + amount, speaker of the day |
| `guest_registration_sub` | guest | after a substitute registered | same route, `isSub` branch | same without payment |
| `mail_notice` | inviting member | BNI Connect letter: guest entered (message 1 of 2, 17d) | server.js `buildMailNotice` → `mailIntakeDeps.buildNotice` | member first name, guest name, meeting date/time |
| `mail_invite` | inviting member (forwards to the guest) | message 2 of 2 | server.js `buildMailInviteMessage` → `buildInvite` | guest name, group, date/time, place (address+Waze or Zoom), form link with the one-time token |
| `confirmation` | guest | wave 1 and wave 2 (schedule), button "send confirmations", late registration after a wave (30 s) | server.js `buildConfirmationMessage` (used by `confirmationWaves.js`, the button and the register route) | guest first name, group, place block (offline / Zoom), confirm link |
| `unconfirmed_list_1`, `_2` | head of hospitality | an hour after wave 1 / wave 2 | `confirmationWaves.js` `sendUnconfirmedList` (greeting "Добрый день"/"Добрый вечер" was in `CONFIRM_WAVES`) | meeting date, count, numbered list name — phone, group |
| `guest_guide` | guest | when the guest confirms attendance (`/api/guests/:id/confirm`) | server.js `buildGuestGuideMessage` | group name |
| `catalog` | guest | after the meeting (schedule `members-catalog`) and button | `catalogBroadcast.js` `buildCatalogMessage` | guest first name, group, catalog link, Facebook block (only if the group has a link) |
| `voting_open_guest` | guests who got the registration message | admin opens voting (`/api/voting/open`) | server.js inline | group, voting link |
| `voting_open_group` | the group's WhatsApp chat | same | server.js inline | group, voting link |
| `voting_v1`…`voting_v7` | guests | button "send voting" (`/api/send-voting`), a random variant per guest (anti-spam) | server.js `VOTING_VARIANTS` | guest first name, voting link, group |
| `contacts_v1`…`contacts_v5` | guests | button "send contacts" (`/api/send-contacts`), a random variant | server.js `CONTACTS_VARIANTS` | guest first name, contacts text, group |
| `birthday` | member | every day (schedule `birthdays`) and button "congratulate" | server.js (two copies of the same text: cron and `/api/members/:id/wish-birthday`) | member first name, group |
| `password_new` | admin | the owner issues personal passwords to admins; "send a new personal password" (18) | `messageDefaults.js` | member name, group, login link, password |
| `password_forgot` | admin | "Forgot password?" of an admin: a NEW personal password (18) | same | same |
| `password_group` | member | "send the group password" to all or to one member; "Forgot password?" of a member (18) | same | same |
| `password_group_admin` | admin | the same, to an admin: says that admin rights need the personal password (18) | same | same |
| `password_group_changed` | member | after the group password was changed (18) | same | same |

Not message templates (service labels, kept in code on purpose): the marker `🧪 ТЕСТ` / `[ТЕСТ] Сообщение для: …` that opens messages of a group in
test mode (the owner's service line), and the test marker of "send myself a test" (`SYSTEM` in `services/messageDefaults.js`).

Found while making the inventory: `speakerLine` and `meetingLocationLine` in server.js were never used (removed); `guest.html` has its own
invitation text on the page (a web page, not a WhatsApp message: unchanged).

## Automatic mailings: before → after

| job | was in server.js (offset from the meeting weekday) | recorded for group 1 (`group_schedule`) |
|---|---|---|
| `confirmation-wave-1` | `offsetDays: 3, time: '10:00'` (Thursday for a Monday group) | 4 days before the meeting, 10:00 |
| `unconfirmed-list-1` | `offsetDays: 3, time: '11:00'` | 4 days before, 11:00 |
| `confirmation-wave-2` | `offsetDays: 6, time: '18:00'` (Sunday) | 1 day before, 18:00 |
| `unconfirmed-list-2` | `offsetDays: 6, time: '19:00'` | 1 day before, 19:00 |
| `members-catalog` | `offsetDays: 0, time: '10:00'` | on the meeting day (0 days before), 10:00 |
| `birthdays` | `daily: true, time: '09:00'` | every day, 09:00 |

New groups get the same values relative to their own meeting day.
