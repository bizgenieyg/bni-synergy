# BNI SYNERGY — Guest Management System

Node.js/Express app for registering, tracking, and managing BNI SYNERGY chapter guests.

---

## Quick start

```bash
git clone <repo>
cd bni-synergy
npm install          # also downloads NotoSans fonts via postinstall
cp .env.example .env
# fill in .env (see below)
npm start
```

Open:
- Guest form → `http://localhost:3000/guest`
- Admin panel → `http://localhost:3000/admin`
- API test   → `http://localhost:3000/api/test`

---

## Step 1 — Google Service Account

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project (or use existing)
3. Enable **Google Sheets API**: APIs & Services → Library → search "Sheets" → Enable
4. Create credentials: APIs & Services → Credentials → **Create Credentials → Service Account**
   - Name it anything (e.g. `bni-synergy`)
   - Click **Done**
5. Click the service account → **Keys** tab → **Add Key → Create new key → JSON**
6. Download the JSON file — it looks like:
   ```json
   {
     "type": "service_account",
     "client_email": "bni-synergy@your-project.iam.gserviceaccount.com",
     "private_key": "-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----\n",
     ...
   }
   ```
7. Copy `client_email` → set as `GOOGLE_SERVICE_ACCOUNT_EMAIL` in `.env`
8. Copy `private_key` (the whole string including `-----BEGIN...-----END...`) → set as `GOOGLE_PRIVATE_KEY` in `.env`

> **Tip:** Wrap the private key in double quotes in `.env` and keep the literal `\n` characters as-is — the app handles unescaping automatically.

---

## Step 2 — Share Google Sheet

1. Open the group's Google Sheet
2. Click **Share** (top-right)
3. Paste the service account email (from step 1)
4. Set role: **Editor**
5. Click **Send**

The app will automatically create tabs named `DD/MM` (e.g. `09/03`) and copy headers from the most recent existing tab.

**Sheet column structure (do not change):**

| Col | Name | Content |
|-----|------|---------|
| A | ВСТРЕЧА | Left empty (filled manually) |
| B | Способ оплаты | `онлайн` on registration; `опл,DD/MM` on payment |
| C | № | Auto-incremented per tab |
| D | Имя и Фамилия | `firstName lastName` |
| E | Профессия/вид деятельности | Specialty |
| F | Телефон | Phone |
| G | Кто пригласил | Invited by |
| H | Заметки | Left empty |

---

## Step 3 — WAHA (WhatsApp API)

Run WAHA with Docker:

```bash
docker run -d \
  --name waha \
  -p 3001:3000 \
  devlikeapro/waha
```

Then connect your WhatsApp account:
1. Open `http://localhost:3001` (WAHA dashboard)
2. Start a session named **`bni-synergy`**
3. Scan the QR code with WhatsApp on your phone

Set in `.env`:
```
WAHA_URL=http://localhost:3001
WAHA_SESSION=bni-synergy
```

> **On a remote server:** use the server's IP/hostname instead of `localhost`.

---

## Step 4 — Deploy to Railway

1. Push code to GitHub
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub
3. Add a **SQLite volume** (or use Railway's persistent disk):
   - Set `DB_PATH=/data/guests.db`
4. Set all environment variables in Railway's Variables tab (copy from `.env`)
5. Add a custom domain or use the Railway-generated URL
6. Set `PORT` to `3000` (Railway injects `$PORT` automatically — use `process.env.PORT || 3000`)

> **Fonts on Railway:** The `postinstall` script downloads fonts automatically on deploy. If Railway's build environment blocks outbound HTTP, download `NotoSans-Regular.ttf` and `NotoSans-Bold.ttf` manually and commit them to `fonts/`.

---

## Environment variables

| Variable | Description |
|---|---|
| `PORT` | Server port (default: `3000`) |
| `NEXT_MEETING_DATE` | Current meeting date in `DD/MM` format (e.g. `09/03`) |
| `GOOGLE_SHEET_ID` | Read once by the DB migration into group 1 (`groups.sheet_id`); afterwards the sheet is a group setting |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Service account email |
| `GOOGLE_PRIVATE_KEY` | Private key from service account JSON |
| `WAHA_URL` | WAHA server URL (default: `http://localhost:3001`) |
| `MAIL_INTAKE_TEST_PHONE` | Phone that receives BNI Connect letter messages for groups with `groups.test_mode = 1` (switch in the owner panel, group card; group 1 stays on): both messages go there with a service line. Groups with `test_mode = 0` are live |
| `WAHA_SESSION` | WAHA session name (default: `default`) |
| `DB_PATH` | SQLite file path (default: `./data/guests.db`) |

---

## API reference

### Public

| Method | Path | Description |
|---|---|---|
| `GET` | `/guest?ref=Name` | Guest registration form |
| `POST` | `/api/register` | Register a guest |
| `GET` | `/api/test` | Health check |

### Admin

| Method | Path | Description |
|---|---|---|
| `GET` | `/admin` | Admin panel |
| `GET` | `/api/guests?date=DD/MM` | List guests (filter by date) |
| `GET` | `/api/meetings` | List meeting dates |
| `PUT` | `/api/guests/:id/paid` | Mark guest as paid |
| `GET` | `/api/pdf/list?date=DD/MM` | Download guest list PDF |
| `GET` | `/api/pdf/badges?date=DD/MM` | Download badges PDF |
| `POST` | `/api/send-voting` | Voting link broadcast |
| `POST` | `/api/send-contacts` | Contacts list broadcast |

### POST /api/register

```json
{
  "firstName":  "Иван",
  "lastName":   "Иванов",
  "phone":      "052-123-4567",
  "specialty":  "Программист",
  "invitedBy":  "Петр Петров"
}
```

### POST /api/send-voting

```json
{ "date": "09/03", "votingLink": "https://vote.example.com/abc" }
```

### POST /api/send-contacts

```json
{ "date": "09/03", "contactsText": "1. Иван — Программист | 052-000-0000\n2. …" }
```

---

## Referral links

Generate a registration link with the inviter pre-filled:

```
https://yoursite.com/guest?ref=Иван%20Иванов
```

The "Кто пригласил" field is auto-filled and locked.

---

## PDF badges

- **Page:** A4 portrait
- **Layout:** 2 columns × 5 rows = 10 badges per page
- **Badge size:** 90 × 50 mm
- **Content:** BNI SYNERGY header bar (red), full name (large), specialty, meeting date

Requires NotoSans fonts in `fonts/` for Cyrillic text (auto-downloaded on `npm install`).

---

## Phone number format

WhatsApp chatId is computed as:

```
strip non-digits → if starts with 0, replace with 972 → append @c.us

"054-776-1466" → "0547761466" → "9720547761466"@c.us
```


## BNI Connect letters (task 17d)

- The letter names the group in the sentence "… במפגש קבוצת <name> בתאריך <date>" and the inviter in the table row "הוזמן על ידי". The group is found by the name (field **Group name in letters** in Group settings, several variants separated by commas, Hebrew and/or Latin) and the inviter must be a member of that same group.
- Anything that does not fit (unknown/ambiguous name, group not active, inviter not in that group) waits in the admin section **Needs review**. Nothing is guessed. A letter with no group name at all (old format) is group 1.
- When the guest is created, the inviter gets two WhatsApp messages: a notice and the invitation to forward as is. The guest is never written to by the letter.
- A guest gets automatic messages only after he ticked the consent box in the guest form (`consent_at`). The check is in one place (`services/whatsapp.js`).
- A group is in `setup` after creation; only `active` groups receive letters and automatic messages (see below).


## Connecting a group (task 17f)

- (Task 17g moved all of the below from the group admin to the owner panel, see the next section. The admin sidebar no longer has a group selector.) The server validates the group (number, existing group) and refuses ids of rows that belong to another group.
- **Create group** (admin form or `node scripts/create-group.js "<name>" <slug> [timezone] [language]`, same code in `services/groupSetup.js`): status `setup`, Hebrew by default, standard position dictionary, WAHA session named after the slug. A WAHA error does not stop creation; it is shown and the session can be created later from Group settings.
- **Readiness checklist** (Group settings, while the group is in setup): at least one member; hospitality head (position with `notify_unconfirmed`, member marked head); meeting day and time; group name in letters; WhatsApp session `WORKING` (asked from WAHA). Optional: guest history, payment. `POST /api/owner/groups/:id/status {status:'active'}` and `node scripts/set-group-status.js <slug|id> active|setup` check the same conditions and answer with the list of what is missing.
- **Until `active`** a group runs nothing: crons are skipped (one log line per day), every WhatsApp send function of the group is a no-op with a `[Gate]` log line, letters go to the review queue with reason `group_inactive`.
- **Import** (Group settings, CSV/XLSX, UTF-8): members (name, phone; email, positions, profession optional) and guest history (name, phone, inviter, date DD/MM/YY; email, profession, status optional). Preview first, then confirm. Rows with an unmatched inviter (exact name, this group only), unknown position, bad phone/date, future date or unknown status are not created and are listed in a downloadable report. Same file again creates nothing. Imported guests have `imported=1`, never receive messages, and count only in visit counters (a "did not come" row is not a visit).

## Owner panel (task 17g)

- `/owner` (page: `src/admin/owner.html`, same bundle as the admin) and `/api/owner/*` (`services/ownerApi.js`). No link to it anywhere, `noindex`. Login with `OWNER_PASSWORD` from `.env` (own token, own login limiter, failures are logged). Without `OWNER_PASSWORD` the panel is off: `/owner` and `/api/owner/*` answer 404 and the server starts as usual. Generate one: `openssl rand -base64 24`, then `pm2 restart bni-synergy --update-env`.
- Panel: list of groups (status, WhatsApp, members, guests), **Create group**, the review queue with letters without a group, and per group **Group card** (settings, readiness checklist + Activate, WhatsApp connection, imports) or **Open as group admin** (the normal admin screens under a "Owner mode" bar with a way back). Creating, connecting, importing into and activating a group is possible ONLY through `/api/owner/groups/...`.
- Tokens: a group session (admin or group password) is bound on the server to ITS group: group routes always work on that group; `X-Group-Id` / `?group_id=` / `?group=` naming another group is 403; `/api/owner/*` is 403. The owner token works on `/api/owner/*` and on group admin routes of any group, but those need an explicit `X-Group-Id` (400 without it). The admin page never names a group.
- Review queue: a group admin sees only letters of its group; letters whose group could not be determined (`group_not_found`, `group_ambiguous`) and all other groups' letters only the owner.

## Own messages to guests

Tab "Сообщения" > "Свои сообщения гостям": an admin of the group (or the owner) writes a message of their own; a person with the group password
only reads. It goes to the guests of that meeting who consented (never imported history), every week, at a time relative to the meeting
("N days before at HH:MM" or "N minutes after the start"), only 08:00-21:00, only while the group is `active`, once per meeting (`job_runs`,
key `custom:<id>`; changing the time after a send does not send again for the same meeting). WhatsApp not `WORKING`: nothing is sent, the error
is shown as the last run, no retry. A new message is off until it is switched on. Delete keeps the row (`deleted_at`) for the journal.
Code: `services/customMessages.js`, routes `/api/custom-messages`.

## Login, group password and admin passwords (task 18)

Everybody signs in on `/login`: a **group** (only `active` ones) and a **password**. No login name, no phone. The page language is the group's
language (RU/עב switch). `/admin` without a session goes to `/login`. The session is a signed token (30 days); the group and the role come
from the server, never from the browser.

- **Two kinds of password.**
  - **Password of the group** (one for everybody): role **member**: reads EVERY section of his group, edits ONLY the members' catalog (create,
    edit any card, phone included, delete = deactivate, photo, socials). **Exception: the card of an admin** (a member with a `grants_admin` position):
    the phone and the deletion are 403 for this role (otherwise a member could put his number on an admin's card and get the admin's personal
    password through "Forgot password?"). Every other write (guests, voting, Group Value, presentations, settings, messages, schedule, mailings,
    positions) is a 403; no WhatsApp pairing. The buttons are hidden in the UI.
  - **Personal password of an admin** (positions with `grants_admin`: head, deputy, treasurer): role **admin**: everything in his group except what
    is the owner's (creating/connecting/activating groups, imports, `test_mode`).
  - The owner: `/owner` with `OWNER_PASSWORD`, everything in every group.
- **Format.** Group password `<Slug><4 digits>` (`Agamim4821`; the Latin name comes from the slug); personal `<2 initials><6 digits>` (`YG482193`, Russian
  and Hebrew names are transliterated). Case and spaces do not matter. A group password never equals a personal password of the same group.
- **Storage.** Admins: `members.password_hash` (scrypt, salt) + `password_lookup` (HMAC-SHA256 of `group_id:password` with `PASSWORD_PEPPER`),
  unique per group, `password_set_at`, `last_login_at`. Group: `groups.group_password_lookup` (same HMAC) and `group_password_enc` (AES-256-GCM)
  because the system must SEND it again; `group_password_version` grows with every change. No plain password is
  stored or logged; the decrypted group password is returned only to an admin of the group (or the owner) by "Показать".
- **One secret: `PASSWORD_PEPPER`** (required, the server does not start without it): `openssl rand -hex 32` in `.env`. Every key is derived from it
  with HKDF-SHA256 and its own `info`: `password-lookup` (the HMAC of the lookups) and `group-password-enc` (the AES key), so the two keys differ.
  There is no `GROUP_PASSWORD_KEY`. **Never change the pepper after passwords were issued**: all passwords in all groups would stop working.
  Keep a copy elsewhere.
- **Roles** are read from the positions on every request. Taking a position away ends the admin's personal session at the next request (401)
  and his personal password stops working; he can still sign in with the group password as a member.
- **Changing the group password** ("Сменить пароль группы и разослать всем", admin): the old password stops working at once AND every session
  made with it ends (the version in the token). Nothing is changed unless WhatsApp of the group is `WORKING`.
- **Sending** (only while the group's WhatsApp is `WORKING`; batches of 10, 10-50 s between messages, 5-10 min between batches; progress in the UI; a rerun
  skips those who already got the CURRENT password; texts are templates of the group, task 19). **Password messages ignore `groups.test_mode`**
  (it belongs to the messages made from received letters): they always go to the phone on the card.
  - **The first personal password of an admin is sent once, by an event** (template `password_admin_welcome`, locked): when a member gets a position
    with `grants_admin` in an `active` group (to that member only), and when a group is activated (to its admins). **No timers, no background checks,
    no retries.** An admin who already has a personal password gets nothing. WhatsApp not `WORKING` or the send fails: nothing is stored, a warning in
    the log and in the admin; use the button below. A phone that was put on a card with the group password and not confirmed by an admin since
    (journal) gets no password by itself; the button still works.
    Admins who held their positions before the deploy get nothing by themselves: assign the position anew (owner, `/owner`) or press the button.
  - admin or owner, per admin: "Выслать новый личный пароль" (an admin who lost the message; the old password stops working);
  - admin, group settings: "Разослать пароль группы всем участникам" (everybody, admins too, get the same text), "Сменить пароль группы и разослать
    всем", "Показать". Nothing is sent to the members of group 1 by the deploy;
  - anybody of the group: after adding a card, "Выслать пароль группы этому участнику" (the same member at most once per 15 min).
- **Forgot password?** (`/forgot`): group + phone; the answer is ALWAYS the same. A member gets the group password; an admin gets it AND a new personal
  password (the old personal one works until he signs in with the new one), unless the phone on his card came from the group password (then only
  the group password goes out). Only to the phone on the card. Limits: a phone once per 15 min and 3 a day,
  an IP 5 an hour; WhatsApp not `WORKING`: same answer, a warning in the log and in the admin.
- **Brute force**: 10 failed logins / 15 min per IP (429); more than 30 failed logins on one group in 15 min slow every login to that group (5 s) and log
  a warning. The log has IP, group and result (also successes with role), never the typed password.
- **Journal of the catalog** (`member_changes`): field, old and new value, when, who (an admin by id; the group password as "group password" + IP; the owner).
  In a card an admin sees "История изменений" with "Откатить" for each EDIT of a field. A card deleted by anybody is only deactivated and is NOT
  brought back (no button, no route, no revert; the person is created anew and the old card gives the name up); a replaced photo is journaled but
  not revertible (the old file is deleted).
- **Sign-ins**: "Последний вход" of admins in "Участники"; in group settings the number of sign-ins with the group password in 7 / 30 days (no names).
- **ADMIN_PASSWORD** gives NO rights any more. At the start its value becomes the password of group 1 ONCE (while that group has none) and works as a
  group password (member rights). The variable is not used by the code after that: delete it from `.env` yourself. `scripts/disable-legacy-admin.js`
  and `/api/admin/login` are gone. Groups without a password get a generated one at the start (and when the owner creates a group).
- **Group 1 on the first deploy**: nothing to add to `.env` (the pepper is there). The group password of group 1 is the current `ADMIN_PASSWORD`, so
  the members notice nothing except that it no longer gives admin rights. The admins (head, deputy, treasurer) get their personal passwords
  by themselves within minutes of the restart (group 1 is `active`; WhatsApp must be `WORKING`) with the text "log out and sign in again with your
  personal password". Nothing is sent to the other members. Until an admin has signed in, the owner panel warns about it.
- Tests: `tests/member-auth.test.js`, `tests/helpers/admin.js` (a signed-in admin / group session for the other server tests).

## Directory of BNI chapters (task 17h)

Reference table `chapters_directory` for the owner panel (`/owner`, block "Справочник групп BNI"): 57 chapters of bni.co.il with schedule,
format and leadership. It is NOT group data and is visible to the owner only (`/api/owner/chapters`, `/api/owner/groups/:id/chapter`).

- **Personal data.** The Excel has names and phones of chapter leaders. It is never committed (no xlsx/json/fixtures in git). The owner puts it
  on the server: `scp bni_groups_treasurers.xlsx root@45.93.95.122:/var/www/bni-synergy/data/import/` (`data/` is git-ignored).
- **Import.** `node scripts/import-chapters.js /var/www/bni-synergy/data/import/bni_groups_treasurers.xlsx`. Sheet "Группы", columns by header.
  Idempotent (key `page_url`); a re-run updates the rows and keeps the link to a created group. What does not parse is imported empty and
  listed in the report (chapter names only, no personal data).
- **Create from the directory.** "Создать группу из справочника" opens the create form filled in: name, weekday/time, format, language `he`,
  names in letters (Hebrew name, `BNI <name>`, English part). The owner checks and may change it; the row is linked to the new group.
  Group 1 is linked by hand ("Связать с существующей группой"). Leadership is shown in the group card as a hint "по данным сайта BNI";
  members and positions are never created from it (they come from the members import).
- **Enter the leadership (17i).** In the group card (owner panel) the button "Внести руководство" shows who would be created (chair, vice
  chair, treasurer of the linked row) and only after confirmation creates them as members with the positions `chair`, `vice_chair`,
  `treasurer` (these give the group-admin role once a password is issued). Never automatic. A person without a valid phone or with a name
  already used by another member is skipped and shown in the list (add by hand); a member with the same phone in the group only gets the
  position. Idempotent.

## Messages and schedule (task 19)

Every WhatsApp text and the time of every automatic mailing is data of a group, edited by its admin in the tab "Сообщения"
(a member sees it read-only, the owner edits any group).

- **Texts.** Table `message_templates` (`group_id`, `key`, `body`, `enabled`, `updated_at`, `updated_by_member_id`). The only place with texts in the
  code is `services/messageDefaults.js` (standard set for new groups: `ru` = the old texts of group 1, `he` = drafts that need the owner's review,
  `docs/he-review.md`). The list of messages, who gets them and when: `docs/messages-inventory.md`.
- **Syntax.** `{placeholder}` (each message has its own list); a line with an empty placeholder is removed; `[[ … ]]` an optional block (shown only if
  everything inside is filled); `[[zoom: … ]]` / `[[offline: … ]]` by meeting type. One function renders it: `render` in `services/messages.js`.
- **Checks on saving.** Unknown placeholder (named in the error), empty text, `{password}` and `{login_link}` required in the password messages; the
  password messages cannot be switched off. "Restore standard text", "send myself a test" (marked TEST, through the group's WhatsApp session).
- **Schedule.** Table `group_schedule` (per group and mailing: `before` N days + time, `after` N minutes after the start, or `daily`) and the journal
  `job_runs` (one row per group, job and meeting: a mailing is never repeated, a restart does not repeat it). A mailing to guests must be between
  08:00 and 21:00. The scheduler checks every 30 s, in the time zone of each active group; a firing is picked up within 5 minutes of its time.

**Group Value and invitations.** A person who signed in with the group password also ADDS the numbers of a meeting on the Group Value page
(`POST /api/meeting-stats`; deleting an entry is for admins and the owner) and has "Пригласить гостя" on the dashboard.

**Positions seed.** `scripts/positions-he.json` assigns people only once, into a database where nobody holds a position yet. Later restarts only
add missing positions: an assignment removed or changed by an admin stays so.

## Admission of a new member (task 20)

Tab «Приём участников»: button «Послать заявку» (any signed-in member; name OR phone with hints from the guest history, no consent = nothing is sent) →
`link_sent` (two messages: the BNI application link of the group + the personal page) → the candidate marks «Я отправил заявку» → `applied` (the head of the committee
is told; after 7 days without the mark the whole committee, once) → «Проверка началась» → `review` → «Принять» / «Отклонить» → `candidate` (checklist, auto-registration
for the meetings as «BNI») → joining is automatic (`done`); exits `rejected` / `stopped`. The coordinator is told about every status change. The application link is
`admission_application_url` in `group_settings` (constructor); default: group 1 from the migration, others from `chapters_directory` (`chapterId` of the page link), else empty and
the button is unavailable. Guest cards have no «Подал заявку» button.

- **Tables** (`services/admissionSchema.js`): `candidates`, `admission_stages`, `admission_steps`, `admission_links` (the constructor, per group), `candidate_steps` (a snapshot of the checklist at acceptance), `candidate_events` (journal), `admission_outbox` (messages to send). `guests.candidate_id` / `guests.invited_by_candidate_id` link guests.
- **Engine** `services/admission.js`; API `services/admissionApi.js` (`/api/admission/*`, staff) and the public personal page (`/candidate?t=<token>`, `/api/candidate-page/:token/*`, the token is the only key; valid while the process runs).
- **Standard checklist** `services/admissionDefaults.js` (ru, Hebrew draft) is copied to a group once; after that the group edits it in the constructor. «Сбросить к шаблону» needs a confirmation.
- **Candidate as a guest**: registered for every meeting with the inviter «BNI». Only the keys of `CANDIDATE_GUEST_ALLOWED` (`candidate_payment`, `confirmation`) reach him; all other guest messages (registration, guide, catalog, voting, contacts, own messages) are suppressed. The consent rule of 17d stays.
- **Joining**: the day after the ceremony day (from the sending hour) the system counts the candidate's guests for that day: ≥ `admission_required_guests` (default 2) with the first visit (counter of task 14 = 1), not cancelled (`confirmed ≠ -1`), an explicit `attendance` mark is honoured. Fulfilled → active member, guests move to him, group password and links are sent. Not fulfilled → the head of the group, admins and the coordinator are told.
- **Permissions**: the group password may send the application link, start the review, accept, reject, stop, mark, choose day/mentor/function. Constructor, unmarking, restoring, manual joining and starting a process for an existing member are admin-only.
- **Group settings**: `admission_send_time` (default 09:00). Reminder: 1 day after the deadline to the responsible; 2 days — to admins and the coordinator, once per step. Archive: joined and all marked, or 30 days after joining.
- Deep link to a candidate's checklist: `/admin?group=<slug>#admission-<id>`.

## Editing a guest (task 21)

Tab «Гости»: an admin (personal password) and the owner see «Изменить» on every guest (popup on a computer; the same form is used on a phone). Fields: name, phone, profession,
e-mail, inviter (a member of the group or «BNI»), type (guest / substitute). `PUT /api/guests/:id` and `GET /api/guests/:id/changes` are `staffAdmin` only: the group password
gets 403, another group 404/403 (`services/guestEdit.js`).

- **Phone**: optional; if given it is normalized like everywhere and must be a valid Israeli number. The same phone on another record of the SAME meeting date in the group → 409
  `possible_duplicate` with the name; saved only with `confirm_duplicate: true`. A new phone clears the consent of the guest (the consent belongs to the number) and the journal says so.
- **Visit counter** is computed from phones on every read; the answer lists the edited record and the other records of the old and the new phone with their new counters.
- **Journal** `guest_changes` (field, old → new, who, when), link «История» in the form. A record of a candidate of the admission process is not edited here.
- **BNI letters**: the original phone / name of a letter are kept in `guests.orig_phone` / `orig_name` when an admin changes them, and a repeated letter finds the record by them
  (`db.findGuestByLetter`): it is a duplicate, nothing is created or overwritten. The merge by phone when a guest fills the form is unchanged.
