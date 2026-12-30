# Hebrew texts for review (task 18)

Everything below is shown to Hebrew-speaking groups. Please check wording, gender forms and tone; send corrections back
and they go into the message templates (`services/messageDefaults.js`, `TEMPLATES.he`) and `public/login.html` (login pages).

## WhatsApp messages with passwords (templates `password_new`, `password_forgot`, `password_group`, `password_admin_welcome`, `password_group_changed`, see below)

```
שלום {שם},

זו מערכת הקבוצה שלך {שם הקבוצה} (BNI). מעכשיו הכניסה למערכת היא באמצעות סיסמה אישית.

הסיסמה שלך: AB123456
קבוצה בכניסה: {שם הקבוצה}
כניסה: https://bnisynergy.biz/login?group={slug}

אל תעביר את הסיסמה הזו לאף אחד.
```

Test-mode prefix (message goes to the test phone): `[בדיקה] הודעה עבור: {שם}`

## Login page (`/login`)

| key | text |
|---|---|
| title | כניסה |
| group | קבוצה |
| password | סיסמה |
| button | כניסה |
| forgot link | שכחת סיסמה? |
| wrong group or password | קבוצה או סיסמה שגויות |
| too many attempts | יותר מדי ניסיונות. נסה שוב מאוחר יותר. |
| connection error | שגיאת תקשורת. נסה שוב. |
| no groups | אין קבוצות זמינות |

## "Forgot password?" page (`/forgot`)

| key | text |
|---|---|
| title | שכחת סיסמה? |
| phone | מספר טלפון |
| button | שלח סיסמה |
| back | חזרה לכניסה ← |
| answer (always the same) | אם המספר רשום בקבוצה, הסיסמה תגיע ב-WhatsApp |

## Admin screen (the new keys, `src/i18n.ts`, section `he`)

ui.myProfile, ui.signedInAs, ui.legacyAdminBanner, members.colPasswordSent, members.colLastLogin, members.neverLoggedIn,
members.filterNeverLoggedIn, members.sendPasswords, members.sendNewPassword, members.sendNewPasswordConfirm,
members.passwordSentTo, members.pwNoWhatsapp, members.pwSummary, members.pwProgress, members.pwFinished,
members.pwWaitMessage, members.pwWaitBatch, members.pwAborted.

---

# Message templates for new Hebrew groups (task 19)

**DRAFTS — require the owner's review. They are NOT final.** A new group in Hebrew starts with these texts; each group admin can edit them in the tab "Сообщения". Placeholders in {braces} are replaced by data (the list is on the editing screen); `[[ … ]]` is a block shown only when all its data is filled, `[[zoom: … ]]` / `[[offline: … ]]` depend on the meeting type. Please check wording, gender forms (the drafts address guests in the masculine plural where possible) and tone.

The Russian texts of group 1 are the old texts of the code, unchanged.

## `guest_registration` — Registration of a guest

```
שלום {guest_first_name}! 👋

נרשמת לפגישה של {group_name} 🤝

קבוצת {group_name} מזמינה אותך לפגישת עסקים בוקר!

בפגישה ישתתפו יותר מ-30 בעלי עסקים, ותהיה לך הזדמנות להציג את העסק שלך במטרה ליצור קשרים ושיתופי פעולה.

מה מחכה לך:
✅ הצגה אישית
✅ הרצאה עסקית מהדובר שלנו
✅ ארוחת בוקר עסקית

📅 {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]]
📍 {address}[[

🎤 בפגישה ירצה:
{speaker}]]

[[💳 תשלום השתתפות[[ ({payment_amount}₪)]]:
{payment_url}

]]🗺️ ניווט:
{waze_url}

נתראה בפגישה! 🙌
```

## `guest_registration_sub` — Registration of a substitute

```
שלום {guest_first_name}! 👋

נרשמת כמחליף לפגישה של {group_name} 🤝

קבוצת {group_name} מזמינה אותך לפגישת עסקים בוקר!

בפגישה ישתתפו יותר מ-30 בעלי עסקים, ותהיה לך הזדמנות להציג את העסק שלך במטרה ליצור קשרים ושיתופי פעולה.

מה מחכה לך:
✅ הצגה אישית
✅ הרצאה עסקית מהדובר שלנו
✅ ארוחת בוקר עסקית

📅 {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]]
📍 {address}[[

🎤 בפגישה ירצה:
{speaker}]]

🗺️ ניווט:
{waze_url}

תודה שאתה תומך בקבוצה! 🙌
```

## `mail_notice` — BNI Connect letter: notice to the inviting member

```
שלום[[ {inviter_name}]]! 👋

רשמת ב-BNI Connect אורח: {guest_name}.
📅 פגישה: {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]]

בהודעה הבאה — ההזמנה לאורח. העבר אותה לאורח כמו שהיא 👇
```

## `mail_invite` — BNI Connect letter: invitation the member forwards to the guest

```
שלום[[ {guest_first_name}]]! 👋

הוזמנת לפגישה של {group_name}:
📅 {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]]

[[zoom:💻 הפגישה תתקיים אונליין ב-Zoom[[
🔗 {zoom_url}]]

]][[offline:[[📍 {address}
]][[🗺️ ניווט:
{waze_url}
]]
]]נא להירשם בקישור:
✅ {form_link}

{group_name}
```

## `confirmation` — Confirmation of attendance (waves, button, late registration)

```
שלום {guest_first_name}! 👋

מזכירים שהוזמנת לפגישה של {group_name} 🤝

נא לאשר הגעה:
✅ {confirm_link}

[[zoom:💻 הפגישה תתקיים אונליין ב-Zoom[[
🔗 {zoom_url}]]

]][[offline:[[📍 {address}
]][[🗺️ ניווט:
{waze_url}
]]
]]{group_name}
```

## `unconfirmed_list_1` — List of unconfirmed guests to the head of hospitality (after wave 1)

```
יום טוב! 👋

רשימת האורחים לפגישה ב-{meeting_date} שעדיין לא אישרו הגעה ({unconfirmed_count} אנשים):

{unconfirmed_list}

{group_name}
```

## `unconfirmed_list_2` — List of unconfirmed guests (after wave 2)

```
ערב טוב! 👋

רשימת האורחים לפגישה ב-{meeting_date} שעדיין לא אישרו הגעה ({unconfirmed_count} אנשים):

{unconfirmed_list}

{group_name}
```

## `guest_guide` — Guest guide (after the guest confirmed)

```
📋 מדריך לאורחים

אתם אצלנו אורחים. מה יקרה בפגישה?

אנחנו שמחים לראות אתכם בפגישת BNI. הנה מדריך קצר כדי שתדעו מראש מה צפוי.

1️⃣ לפני תחילת הפגישה
יהיה זמן להכיר ולשוחח עם החברים והאורחים. אם אינכם מכירים אף אחד — אין בעיה. צוות האירוח שלנו יעזור לכם להכיר אנשים רלוונטיים ולהציג את עצמכם.

2️⃣ במהלך הפגישה
כל חבר יספר בקצרה על עצמו ועל העסק שלו. אל תנסו לזכור את כולם: אחרי הפגישה נשלח לכם קטלוג חברים עם פרטי קשר. פשוט סמנו את מי שהייתם רוצים להכיר לעומק.

3️⃣ 30 השניות שלכם
גם לאורחים ניתנת הזדמנות לדבר. הכינו מראש הצגה קצרה:
- איך קוראים לכם
- במה אתם עוסקים
- למי אתם עוזרים
- באיזו בקשה אפשר לפנות אליכם

טיפ: אפשר לכתוב את הטקסט בטלפון ולקרוא מהמסך — זה לגמרי בסדר. והכי חשוב — אל תילחצו. נעשה הכול כדי שתרגישו בנוח.

4️⃣ אחרי הפגישה
גשו לחברים שעניינו אתכם, הכירו והחליפו פרטים. ואם רוצים להעמיק — קבעו פגישת 1:1 כדי להכיר את העסק של זה.

צוות {group_name}
```

## `catalog` — Members catalog after the meeting

```
שלום {guest_first_name}! 👋

שמחנו לראות אתכם היום בפגישה של {group_name}! 🤝

אנחנו מקווים שמעבר לשיחה נעימה מצאתם עניין עסקי והזדמנויות חדשות לשיתוף פעולה.

לנוחותכם — קטלוג חברי הקבוצה עם מקצועות ופרטי קשר:
{catalog_link}

[[מזמינים אתכם לקבוצת {group_name} בפייסבוק:
{facebook_url}

]]נשמח לראות אתכם שוב! 😊
צוות {group_name}
```

## `voting_open_guest` — Voting is open (to guests)

```
🗳️ ההצבעה נפתחה!

בחרו את ההרצאה הטובה ביותר בפגישה של {group_name}:
{vote_link}
```

## `voting_open_group` — Voting is open (WhatsApp group chat)

```
🗳️ *ההצבעה נפתחה!*

בחרו את ההרצאה הטובה ביותר בפגישה של {group_name}:
{vote_link}
```

## `birthday` — Birthday greeting

```
🎂 מזל טוב ליום ההולדת, {member_first_name}!

כל קבוצת {group_name} מברכת אתכם בחג! 🎉
מאחלים הצלחה בעסקים ובריאות! 🥂
```

## `password_new` — Personal password of an admin

```
שלום {member_name},

זו מערכת הקבוצה שלך {group_name} (BNI). אתה מנהל הקבוצה, ולכן יש לך סיסמה אישית עם הרשאות מלאות.

הסיסמה האישית שלך: {password}
קבוצה בכניסה: {group_name}
כניסה: {login_link}

אל תעביר את הסיסמה הזו לאף אחד.
```

## `password_forgot` — New personal password of an admin (forgot password)

```
שלום {member_name},

זו מערכת הקבוצה שלך {group_name} (BNI). ביקשת לשחזר סיסמה.

הסיסמה האישית החדשה שלך: {password}
קבוצה בכניסה: {group_name}
כניסה: {login_link}

הסיסמה האישית הקודמת תעבוד עד שתיכנס עם החדשה. אל תעביר את הסיסמה הזו לאף אחד.
```

## `password_group` — Group password (to a member)

```
שלום {member_name},

זו מערכת הקבוצה שלך {group_name} (BNI). סיסמת הקבוצה אחת לכל החברים: איתה אפשר לראות את כל החלקים ולערוך את מדריך החברים.

סיסמת הקבוצה: {password}
קבוצה בכניסה: {group_name}
כניסה: {login_link}

אל תעביר את הסיסמה מחוץ לקבוצה.
```

## `password_admin_welcome` — Personal password to a new admin (automatic)

```
אתה מנהל הקבוצה {group_name}. כדי שיתאפשרו לך שינויים, התנתק מהמערכת והיכנס מחדש עם הסיסמה האישית שלך: {password}
כניסה: {login_link}
```

## `password_group_changed` — Group password changed

```
שלום {member_name},

סיסמת הקבוצה {group_name} (BNI) שונתה. הסיסמה הישנה כבר לא עובדת.

סיסמת הקבוצה החדשה: {password}
כניסה: {login_link}

אל תעביר את הסיסמה מחוץ לקבוצה.
```

## `voting_v1` — Voting mailing, variant 1 (a random enabled variant is sent)

```
{guest_first_name}, תודה שהייתם בפגישה של {group_name}! 🙏
נא להצביע:
{vote_link}
```

## `voting_v2` — Voting mailing, variant 2 (a random enabled variant is sent)

```
שלום {guest_first_name}! 👋 הקול שלכם חשוב — ההצבעה של BNI פתוחה:
{vote_link}
```

## `voting_v3` — Voting mailing, variant 3 (a random enabled variant is sent)

```
{guest_first_name}, הפגישה הייתה מצוינת! 🎯 הקול שלכם מכריע:
{vote_link}
```

## `voting_v4` — Voting mailing, variant 4 (a random enabled variant is sent)

```
היי {guest_first_name}! תמכו בחבר המצטיין של {group_name} 🏆
{vote_link}
```

## `voting_v5` — Voting mailing, variant 5 (a random enabled variant is sent)

```
{guest_first_name}, קליק אחד — והקול שלכם נספר ✅
הצבעה:
{vote_link}
```

## `voting_v6` — Voting mailing, variant 6 (a random enabled variant is sent)

```
{guest_first_name} היקר/ה, ההצבעה של {group_name} מחכה לכם! 🗳️
{vote_link}
```

## `voting_v7` — Voting mailing, variant 7 (a random enabled variant is sent)

```
{guest_first_name}, תודה על הביקור! בחרו את החבר המצטיין 🌟
{vote_link}
```

## `contacts_v1` — Contacts mailing, variant 1 (a random enabled variant is sent)

```
{guest_first_name}, הנה פרטי החברים בקבוצת {group_name}:

{contacts}

נשמח לראות אתכם שוב! 🤝
```

## `contacts_v2` — Contacts mailing, variant 2 (a random enabled variant is sent)

```
שלום {guest_first_name}! 👋 פרטי אנשי המקצוע של BNI:

{contacts}
```

## `contacts_v3` — Contacts mailing, variant 3 (a random enabled variant is sent)

```
{guest_first_name}, תודה על הביקור ב-{group_name}! 🙌
פרטי קשר שימושיים:

{contacts}
```

## `contacts_v4` — Contacts mailing, variant 4 (a random enabled variant is sent)

```
היי {guest_first_name}! הנה פרטי הקבוצה של BNI 📇

{contacts}
```

## `contacts_v5` — Contacts mailing, variant 5 (a random enabled variant is sent)

```
{guest_first_name}, שמחנו להכיר! פרטי BNI:

{contacts}
```

## Task 18 screens (login by the group password, group password panel, history of a card)

Hebrew strings added in `src/i18n.ts` under `members.*` (all need the owner's review): `pwAdminsSummary`, `pwNoAdminSignedIn`, `gpTitle`, `gpHint`, `gpShow`,
`gpHide`, `gpNone`, `gpInit`, `gpSendAll`, `gpChange`, `gpChangeConfirm`, `gpSendAllConfirm`, `gpSummary`, `gpLogins`, `gpSendOne`, `gpSentTo`, `gpTooSoon`, `pwSendOne`, `pwSendOneConfirm`, `pwSentOne`,
`gpAdded`, `historyTitle`, `historyEmpty`, `revert`, `reverted`, `revertDone`, `byGroupPassword`, `byOwner`, `created`, `fieldNames.*`, and the titles of the
four new messages (`password_group`, `password_group_changed`, `password_admin_welcome`) in `msg.title.*` / `msg.when.*`. The banner `ui.legacyAdminBanner` was removed.

## Свои сообщения гостям (вкладка «Сообщения») — тексты интерфейса на иврите
msg.custom: ההודעות שלי לאורחים
msg.customAdd: הוספת הודעה
msg.customHint: לאורחי הפגישה הקרובה שאישרו קבלת הודעות. נשלחת כל שבוע, פעם אחת לכל פגישה.
msg.customText: טקסט ההודעה
msg.customEmpty: עדיין אין הודעות משלכם.
msg.customDelete: מחיקה
msg.customDeleteConfirm: למחוק את ההודעה? היא לא תישלח יותר.

## Task 20 — admission of a new member (DRAFTS, all need the owner's review)

New position names (`scripts/positions-he.json`): ועדת קבלה (head: יו"ר ועדת קבלה), ראש תחום חינוך, אחראי/ת מצגות, אחראי/ת 30 שניות, רכז/ת קבלת חברים — check the wording.

UI texts: the dictionary `D.he` in `src/Admission.tsx` and `admission.tab` in `src/i18n.ts`.

### `candidate_payment`

```
שלום {guest_first_name}! 👋

נרשמת לפגישה של {group_name}: {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]].

[[💳 תשלום עבור ההשתתפות[[ ({payment_amount}₪)]]:
{payment_url}]]
```

### `candidate_application_link`

```
שלום {candidate_first_name}! 👋

להצטרפות לקבוצה {group_name} יש לשלוח בקשה ל-BNI בקישור:
{application_url}

לאחר מכן סמנו בדף האישי שלכם "שלחתי בקשה" (הקישור לדף יגיע בהודעה הבאה).
```

### `candidate_page`

```
זהו הדף האישי שלכם כמועמדים ל-{group_name}: מלאו את הטופס, סמנו שליחת בקשה, עקבו אחר מהלך הקבלה וסמנו את הצעדים שלכם:
{candidate_page_link}

הקישור אישי, אין להעביר אותו לאחרים.
```

### `admission_applied`

```
📝 {candidate_name} ({candidate_phone}) הגיש/ה בקשה ל-BNI. התחילו בבדיקה:
{checklist_link}
```

### `admission_not_applied`

```
⏳ {candidate_name} ({candidate_phone}) לא סימן/ה הגשת בקשה {days} ימים אחרי שליחת הקישור.
{checklist_link}
```

### `admission_presenter_data`

```
קליטת חבר חדש ב-{group_name}. נתוני המועמד/ת למצגת ולשלט:

👤 {candidate_name}
שם לשלט: {plaque_name}
תחום עיסוק: {plaque_profession}
📞 {candidate_phone}
[[תמונה: {photo_link}]]
[[לוגו: {logo_link}]]
🔗 הטופס והתהליך: {checklist_link}
```

### `admission_status`

```
🔄 {candidate_name}: סטטוס "{status}" ({actor}).
{checklist_link}
```

### `admission_step`

```
{step_text}

👤 {candidate_name} ({candidate_phone})
⏰ מועד אחרון: {deadline}
🔗 {checklist_link}
```

### `admission_reminder`

```
⏰ תזכורת: המועד של שלב הקבלה חלף.

{step_action}

👤 {candidate_name}
⏰ המועד היה: {deadline}
🔗 {checklist_link}
```

### `admission_escalation`

```
⚠️ שלב בקבלה לא בוצע בזמן.

{step_action}

👤 {candidate_name}
אחראי/ת: {responsible_name}
⏰ המועד היה: {deadline}
🔗 {checklist_link}
```

### `admission_step_done`

```
✅ שלב בקבלה בוצע ({done_by}).

{step_action}

👤 {candidate_name}
🔗 {checklist_link}
```

### `admission_no_responsible`

```
❗ לשלב בקבלה אין אחראי/ת.

{step_action}

👤 {candidate_name}
🔗 {checklist_link}

יש למנות אחראי/ת ברשימת הקבלה.
```

### `admission_ceremony_failed`

```
❗ הטקס של {candidate_name} ב-{ceremony_date} לא נספר: {guests_count} אורחים מתוך {required_guests}. יש לקבוע יום קבלה חדש.

🔗 {checklist_link}
```

### `admission_member_welcome`

```
ברוכים הבאים ל-{group_name}, {member_first_name}! 🎉

עכשיו את/ה חבר/ת הקבוצה.[[

קישורים שימושיים:
{links}]]
```

### Hebrew checklist (template of the regulation, group language = Hebrew)

**שלב 1. לאחר האישור — ועדת קבלה**

- להתקשר למועמד/ת ולברך. לברר שם, שם משפחה ותחום עיסוק עבור המערכת ושלט השולחן. להסביר על שני האורחים שמבקרים ב-BNI לראשונה, על ההשתתפות בכל הפגישות עד הטקס בתעריף אורח ועל כך שמנטור ייצור קשר. לבקש תמונה ולוגו ולהעביר לאחראי/ת המצגות. [התקשרתי וברכתי / בררתי שם, שם משפחה ותחום עיסוק / הסברתי על שני אורחים שמבקרים לראשונה / הסברתי על תעריף אורח עד הטקס / אמרתי שמנטור ייצור קשר / ביקשתי תמונה ולוגו והעברתי לאחראי/ת המצגות]
  - message: קליטת חבר חדש ב-{group_name}. הצעד שלך (נציג/ת ועדת קבלה): ⏎  ⏎ {step_action}
- לשלוח למועמד/ת קישור לתשלום דמי החברות. להזין ב-BNI Connect את האישור והנתונים שנבדקו. ליידע את יו"ר הקבוצה ולהעביר לו/ה את פרטי הקשר. [שלחתי קישור לתשלום / הזנתי ב-BNI Connect / יידעתי את היו"ר והעברתי פרטי קשר]
  - message: קליטת חבר חדש ב-{group_name}. הצעד שלך (ראש ועדת קבלה): ⏎  ⏎ {step_action}
- תשלום דמי החברות התקבל.
  - message: קליטת חבר חדש ב-{group_name}. כשהמועמד/ת ישלם/תשלם, סמנו את הצעד: ⏎  ⏎ {step_action}

**שלב 2. תיאום הטקס — יו"ר הקבוצה**

- להתקשר למועמד/ת, לברך ולקיים שיחת היכרות. לאחר אישור התשלום מהגזבר/ית להוסיף לכל קבוצות הוואטסאפ של הקבוצה (אדם עושה זאת, לא המערכת). לברר מתי יביא/תביא שני אורחים. [התקשרתי, ברכתי וקיימתי שיחת היכרות / לאחר התשלום הוספתי לכל קבוצות הוואטסאפ / בררתי מתי יביא/תביא שני אורחים]
  - message: קליטת חבר חדש ב-{group_name}. הצעד שלך (יו"ר הקבוצה): ⏎  ⏎ {step_action}
- לבחור יחד עם המועמד/ת את יום הקבלה (הטקס).
  - message: קליטת חבר חדש ב-{group_name}. בחרו יום קבלה ברשימת המועמד/ת: ⏎  ⏎ {step_action}
- להסביר על 30 השניות הנוספות ועל קוד האתיקה. למסור את יום הקבלה לאחראי/ת המצגות ולוודא שיש לו/ה תמונה, לוגו ונתונים. [הסברתי על 30 שניות נוספות / הסברתי על קוד האתיקה / מסרתי את יום הקבלה לאחראי/ת המצגות / וידאתי שיש תמונה, לוגו ונתונים]
  - message: קליטת חבר חדש ב-{group_name}. הצעד שלך (יו"ר הקבוצה): ⏎  ⏎ {step_action}

**שלב 3. הדרכה**

- למנות מנטור/ית למועמד/ת (לבחור חבר).
  - message: קליטת חבר חדש ב-{group_name}. מנו מנטור/ית ברשימת המועמד/ת: ⏎  ⏎ {step_action}
- ליצור קשר עם המועמד/ת ולהיפגש לפני הטקס. לוודא שהמועמד/ת מילא/ה את הדף שלו/ה ולהסביר את אפליקציית הקבוצה: אורחים, הצבעה, נתונים אישיים, רישום אורחים לטקס. לעזור לרשום אורחים ב-BNI Connect. לארגן שלט שולחן ולהעביר את פרטי הקשר לאחראי/ת המצגות. [יצרתי קשר ונפגשנו לפני הטקס / וידאתי שהמועמד/ת מילא/ה את הדף / הסברתי את אפליקציית הקבוצה / עזרתי לרשום אורחים ב-BNI Connect / ארגנתי שלט שולחן והעברתי פרטי קשר]
  - message: קליטת חבר חדש ב-{group_name}. מונית למנטור/ית: ⏎  ⏎ {step_action} ⏎  ⏎ יום הקבלה: {ceremony_date}
- לקבל מהמועמד/ת תמונה, לוגו, שם ותחום עיסוק (למצגת ולשלט השולחן).
  - message: קליטת חבר חדש ב-{group_name}. עליך לקבל מהמועמד/ת נתונים למצגת. סמנו כשהכול התקבל: ⏎  ⏎ {step_action}
- להזמין שני אורחים ליום הקבלה.

**שלב 4. בדיקה אחרונה — יו"ר הקבוצה**

- בדיקה אחרונה לפני הטקס: ערכה ותג ממשרד BNI; הטקס בתוכנית; במצגת יש תמונה, שם ותחום; צוות האירוח אישר שני אורחים. [ערכה ותג ממשרד BNI / הטקס בתוכנית הפגישה / במצגת יש תמונה, שם ותחום / צוות האירוח אישר שני אורחים]
  - message: קליטת חבר חדש ב-{group_name}. הטקס בקרוב: {ceremony_date}. הצעד שלך (יו"ר הקבוצה): ⏎  ⏎ {step_action}
- שני אורחים של המועמד/ת, המבקרים לראשונה, אושרו.
  - message: קליטת חבר חדש ב-{group_name}. יום הקבלה: {ceremony_date}. הצעד שלך (צוות אירוח): ⏎  ⏎ {step_action}

**שלב 5. לאחר ההצטרפות**

- החבר/ה החדש/ה יפנה אליך בנוגע למצגת 30 שניות: צפו לפנייה. כשיפנה, סמנו את הצעד.
  - message: קליטת חבר חדש ב-{group_name}. {candidate_name} הצטרף/ה לקבוצה. צפו לפנייה בנוגע למצגת 30 שניות: ⏎  ⏎ {step_action}
- לקבוע יחד עם הצוות את תפקיד החבר/ה החדש/ה בקבוצה.
  - message: קליטת חבר חדש ב-{group_name}. {candidate_name} הצטרף/ה לקבוצה. קבעו תפקיד בקבוצה: ⏎  ⏎ {step_action}
- לקבוע את תחום העיסוק של החבר/ה החדש/ה למצגת.
  - message: קליטת חבר חדש ב-{group_name}. {candidate_name} הצטרף/ה לקבוצה. הצעד שלך: ⏎  ⏎ {step_action}

## Task 21 — edit a guest (UI texts in `src/GuestEdit.tsx`, DRAFTS)

עריכה · פרטי האורח · שם · טלפון · לא חובה. פורמט 05X-XXXXXXX. · מקצוע · אימייל · מזמין · BNI · סוג · אורח · ממלא מקום · שמירה · ביטול · היסטוריה · אין שינויים ·
ייתכן כפל: הטלפון הזה כבר רשום לאותה פגישה: · לשמור בכל זאת · הסכמה להודעות (בוטלה בשינוי הטלפון) · רשומת מועמד מנוהלת על ידי תהליך הקבלה

## Галочка «Использовать данные из письма»
- להשתמש בנתוני המכתב
- מסומן: מכתב BNI יוצר אורח, המזמין מקבל הודעות וטופס האורח מתמלא מהמכתב. לא מסומן: המכתב לא מטופל, שום דבר לא נוצר ולא נשלח.
