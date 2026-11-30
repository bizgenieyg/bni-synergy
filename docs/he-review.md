# Hebrew texts for review (task 18)

Everything below is shown to Hebrew-speaking groups. Please check wording, gender forms and tone; send corrections back
and they go into `services/passwordMailer.js` (WhatsApp message) and `public/login.html` (login pages).

## WhatsApp message with the password (`TEXTS.he` in services/passwordMailer.js)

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
