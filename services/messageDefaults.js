'use strict';

// THE ONLY PLACE WITH MESSAGE TEXTS (task 19). Everything the system sends over WhatsApp is a template of the group
// (table message_templates); this file holds the standard templates that a new group starts with, plus the description of every
// message (who gets it, when, which placeholders it may use) and the default schedule of the automatic mailings.
//
//  - `ru` is the set of group 1: it is the text that used to be in the code, character for character, with the group's data
//    replaced by placeholders (tests/messages.test.js compares the rendering with a frozen copy of the old code).
//  - `he` is a DRAFT for new Hebrew groups. It has NOT been reviewed: see docs/he-review.md ("requires the owner's review").
//  - Groups in another language start with the Russian set until the owner decides otherwise.
//
// Template syntax (rendered by services/messages.js, one function):
//   {name}            placeholder. A line that contains an empty placeholder is removed whole.
//   [[ ... ]]         optional section: kept only when every placeholder inside is non-empty (nested sections allowed).
//   [[zoom: ... ]]    section only for a Zoom meeting;   [[offline: ... ]]  only for an in-person meeting.

const TEMPLATES = {
  ru: {
    guest_registration: `Шалом, {guest_first_name}! 👋

Вы зарегистрированы на встречу {group_name} 🤝

Группа {group_name} приглашает вас на утреннюю бизнес-встречу!

На встрече примут участие более 30 владельцев бизнеса, и у вас будет возможность представить свой бизнес с целью создания связей и активного сотрудничества.

Вас ждёт:
✅ Личное представление
✅ Бизнес-лекция от нашего спикера
✅ Бизнес-завтрак

📅 {meeting_weekday}, {meeting_date}[[ в {meeting_time}]]
📍 {address}[[

🎤 На встрече выступит:
{speaker}]]

[[💳 Оплата участия[[ ({payment_amount}₪)]]:
{payment_url}

]]🗺️ Навигатор:
{waze_url}

До встречи! 🙌`,
    guest_registration_sub: `Шалом, {guest_first_name}! 👋

Вы зарегистрированы как замена на встречу {group_name} 🤝

Группа {group_name} приглашает вас на утреннюю бизнес-встречу!

На встрече примут участие более 30 владельцев бизнеса, и у вас будет возможность представить свой бизнес с целью создания связей и активного сотрудничества.

Вас ждёт:
✅ Личное представление
✅ Бизнес-лекция от нашего спикера
✅ Бизнес-завтрак

📅 {meeting_weekday}, {meeting_date}[[ в {meeting_time}]]
📍 {address}[[

🎤 На встрече выступит:
{speaker}]]

🗺️ Навигатор:
{waze_url}

Спасибо, что поддерживаете группу! 🙌`,
    confirmation: `Здравствуйте, {guest_first_name}! 👋

Напоминаем, что вы приглашены на встречу {group_name} 🤝

Пожалуйста, подтвердите участие:
✅ {confirm_link}

[[zoom:💻 Встреча пройдёт онлайн в Zoom[[
🔗 {zoom_url}]]

]][[offline:[[📍 {address}
]][[🗺️ Навигатор:
{waze_url}
]]
]]{group_name}`,
    mail_notice: `Здравствуйте[[, {inviter_name}]]! 👋

Вы записали в BNI Connect гостя: {guest_name}.
📅 Встреча: {meeting_weekday}, {meeting_date}[[ в {meeting_time}]]

Следующим сообщением — приглашение для гостя. Перешлите его гостю как есть 👇`,
    mail_invite: `Здравствуйте[[, {guest_first_name}]]! 👋

Вас пригласили на встречу {group_name}:
📅 {meeting_weekday}, {meeting_date}[[ в {meeting_time}]]

[[zoom:💻 Встреча пройдёт онлайн в Zoom[[
🔗 {zoom_url}]]

]][[offline:[[📍 {address}
]][[🗺️ Навигатор:
{waze_url}
]]
]]Пожалуйста, зарегистрируйтесь по ссылке:
✅ {form_link}

{group_name}`,
    guest_guide: `📋 ПАМЯТКА ДЛЯ ГОСТЕЙ

Вы у нас в гостях. Что будет на встрече?

Мы рады видеть вас на встрече BNI. Вот короткий путеводитель, чтобы вы заранее знали, что будет происходить.

1️⃣ До начала встречи
Будет время познакомиться и пообщаться с участниками и гостями. Если вы никого не знаете — не страшно. Наша команда гостеприимства подскажет, с кем вам может быть полезно познакомиться, и поможет представиться.

2️⃣ Во время встречи
Каждый участник коротко расскажет о себе и своём бизнесе. Не пытайтесь запомнить всех: после встречи мы пришлём вам каталог участников с контактами. Просто отметьте тех, с кем вам хотелось бы поговорить подробнее.

3️⃣ Ваши 30 секунд
Гостям тоже дадут слово. Заранее подготовьте короткое представление:
- Как вас зовут
- Чем вы занимаетесь
- Кому помогаете
- С каким запросом к вам обращаться

Например: «Меня зовут Анна, я семейный фотограф. Я снимаю семьи, пары и детей — не постановочно, а так, чтобы на фотографиях оставались живые эмоции. Ко мне часто приходят люди, которые говорят: "Я вообще не умею позировать" — и моя задача сделать так, чтобы им было легко и комфортно перед камерой. Сейчас мне особенно интересны знакомства с семьями, которые планируют семейную съёмку, день рождения или другое важное событие. Если среди ваших знакомых есть такие люди, буду рада знакомству».

Подсказка: можно записать текст в телефон и прочитать с экрана — это совершенно нормально. И главное — не волнуйтесь. Мы сделаем всё, чтобы вам было комфортно.

4️⃣ После встречи
Подойдите к участникам, которые вас заинтересовали, познакомьтесь и обменяйтесь контактами. А если хочется поговорить подробнее — договоритесь о встрече 1:1, чтобы спокойно узнать больше о бизнесе друг друга.

Команда {group_name}`,
    voting_open_guest: `🗳️ Голосование открыто!

Выберите лучшую презентацию встречи {group_name}:
{vote_link}`,
    voting_open_group: `🗳️ *Голосование открыто!*

Выберите лучшую презентацию встречи {group_name}:
{vote_link}`,
    birthday: `🎂 С Днём рождения, {member_first_name}!

Вся группа {group_name} поздравляет вас с праздником! 🎉
Желаем процветания бизнесу и здоровья! 🥂`,
    catalog: `Здравствуйте, {guest_first_name}! 👋

Рады были видеть вас сегодня на встрече {group_name}! 🤝

Надеемся, что помимо приятного общения вы нашли для себя деловой интерес и новые возможности для сотрудничества.

Для вашего удобства — каталог участников группы с профессиями и контактами:
{catalog_link}

[[Приглашаем вас в нашу группу {group_name} в Facebook:
{facebook_url}

]]Будем рады видеть вас снова! 😊
Команда {group_name}`,
    voting_v1: `{guest_first_name}, спасибо что были на встрече {group_name}! 🙏
Проголосуйте пожалуйста:
{vote_link}`,
    voting_v2: `Шалом, {guest_first_name}! 👋 Ваш голос важен — голосование BNI открыто:
{vote_link}`,
    voting_v3: `{guest_first_name}, встреча прошла отлично! 🎯 Ваш голос решает:
{vote_link}`,
    voting_v4: `Привет, {guest_first_name}! Поддержите лучшего участника {group_name} 🏆
{vote_link}`,
    voting_v5: `{guest_first_name}, один клик — ваш голос засчитан ✅
Голосование:
{vote_link}`,
    voting_v6: `Дорогой(ая) {guest_first_name}, голосование {group_name} ждёт вас! 🗳️
{vote_link}`,
    voting_v7: `{guest_first_name}, спасибо за визит! Выберите лучшего участника 🌟
{vote_link}`,
    contacts_v1: `{guest_first_name}, вот контакты участников группы {group_name}:

{contacts}

Будем рады видеть вас снова! 🤝`,
    contacts_v2: `Шалом, {guest_first_name}! 👋 Контакты наших специалистов BNI:

{contacts}`,
    contacts_v3: `{guest_first_name}, спасибо за визит в {group_name}! 🙌
Полезные контакты:

{contacts}`,
    contacts_v4: `Привет, {guest_first_name}! Держите контакты группы BNI 📇

{contacts}`,
    contacts_v5: `{guest_first_name}, рады были познакомиться! Контакты BNI:

{contacts}`,
    unconfirmed_list_1: `Добрый день! 👋

Список гостей на встречу {meeting_date}, которые ещё не подтвердили участие ({unconfirmed_count} чел.):

{unconfirmed_list}

{group_name}`,
    unconfirmed_list_2: `Добрый вечер! 👋

Список гостей на встречу {meeting_date}, которые ещё не подтвердили участие ({unconfirmed_count} чел.):

{unconfirmed_list}

{group_name}`,
    password_new: `Здравствуйте, {member_name}!

Это система вашей группы {group_name} (BNI). Вы администратор группы, поэтому у вас есть личный пароль с полными правами.

Ваш личный пароль: {password}
Группа при входе: {group_name}
Вход: {login_link}

Никому не пересылайте этот пароль.`,
    password_forgot: `Здравствуйте, {member_name}!

Это система вашей группы {group_name} (BNI). Вы запросили восстановление пароля.

Ваш новый личный пароль: {password}
Группа при входе: {group_name}
Вход: {login_link}

Прежний личный пароль работает, пока вы не войдёте с новым. Никому не пересылайте этот пароль.`,
    password_admin_welcome: `Вы — админ группы {group_name}. Чтобы вам стали доступны изменения, выйдите из системы и войдите заново с вашим личным паролем: {password}
Вход: {login_link}`,
    password_group: `Здравствуйте, {member_name}!

Это система вашей группы {group_name} (BNI). Пароль группы один для всех участников: с ним можно смотреть все разделы и править каталог участников.

Пароль группы: {password}
Группа при входе: {group_name}
Вход: {login_link}

Не пересылайте пароль за пределы группы.`,
    password_group_changed: `Здравствуйте, {member_name}!

Пароль группы {group_name} (BNI) изменён. Старый пароль больше не работает.

Новый пароль группы: {password}
Вход: {login_link}

Не пересылайте пароль за пределы группы.`,
    candidate_payment: `Шалом, {guest_first_name}! 👋

Вы записаны на встречу {group_name}: {meeting_weekday}, {meeting_date}[[ в {meeting_time}]].

[[💳 Оплата участия[[ ({payment_amount}₪)]]:
{payment_url}]]`,
    candidate_application_link: `Шалом, {candidate_first_name}! 👋

Для вступления в группу {group_name} отправьте заявку в BNI по ссылке:
{application_url}

После этого отметьте на своей странице кандидата «Я отправил заявку» (ссылку на страницу вы получите следующим сообщением).`,
    candidate_page: `Это ваша личная страница кандидата в {group_name}: заполните анкету, отметьте отправку заявки, следите за ходом приёма и отмечайте свои шаги:
{candidate_page_link}

Ссылка личная, не передавайте её другим людям.`,
    admission_applied: `📝 {candidate_name} ({candidate_phone}) подал(а) заявку в BNI. Начните проверку:
{checklist_link}`,
    admission_not_applied: `⏳ {candidate_name} ({candidate_phone}) не отметил(а) подачу заявки уже {days} дней после отправки ссылки.
{checklist_link}`,
    admission_presenter_data: `Приём нового участника в {group_name}. Данные кандидата для презентации и таблички:

👤 {candidate_name}
Имя и фамилия для таблички: {plaque_name}
Сфера деятельности: {plaque_profession}
📞 {candidate_phone}
[[Фото: {photo_link}]]
[[Логотип: {logo_link}]]
🔗 Анкета и процесс: {checklist_link}`,
    admission_status: `🔄 {candidate_name}: статус «{status}» ({actor}).
{checklist_link}`,
    admission_step: `{step_text}

👤 {candidate_name} ({candidate_phone})
⏰ Срок: {deadline}
🔗 {checklist_link}`,
    admission_reminder: `⏰ Напоминание: срок шага приёма истёк.

{step_action}

👤 {candidate_name}
⏰ Срок был: {deadline}
🔗 {checklist_link}`,
    admission_escalation: `⚠️ Шаг приёма не выполнен вовремя.

{step_action}

👤 {candidate_name}
Ответственный: {responsible_name}
⏰ Срок был: {deadline}
🔗 {checklist_link}`,
    admission_step_done: `✅ Шаг приёма выполнен ({done_by}).

{step_action}

👤 {candidate_name}
🔗 {checklist_link}`,
    admission_no_responsible: `❗ У шага приёма нет ответственного.

{step_action}

👤 {candidate_name}
🔗 {checklist_link}

Назначьте ответственного в чек-листе приёма.`,
    admission_ceremony_failed: `❗ Церемония {candidate_name} {ceremony_date} не засчитана: гостей {guests_count} из {required_guests}, назначьте новый день приёма.

🔗 {checklist_link}`,
    admission_member_welcome: `Добро пожаловать в {group_name}, {member_first_name}! 🎉

Теперь вы участник группы.[[

Полезные ссылки:
{links}]]`,
  },
  he: {
    guest_registration: `שלום {guest_first_name}! 👋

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

נתראה בפגישה! 🙌`,
    guest_registration_sub: `שלום {guest_first_name}! 👋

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

תודה שאתה תומך בקבוצה! 🙌`,
    confirmation: `שלום {guest_first_name}! 👋

מזכירים שהוזמנת לפגישה של {group_name} 🤝

נא לאשר הגעה:
✅ {confirm_link}

[[zoom:💻 הפגישה תתקיים אונליין ב-Zoom[[
🔗 {zoom_url}]]

]][[offline:[[📍 {address}
]][[🗺️ ניווט:
{waze_url}
]]
]]{group_name}`,
    mail_notice: `שלום[[ {inviter_name}]]! 👋

רשמת ב-BNI Connect אורח: {guest_name}.
📅 פגישה: {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]]

בהודעה הבאה — ההזמנה לאורח. העבר אותה לאורח כמו שהיא 👇`,
    mail_invite: `שלום[[ {guest_first_name}]]! 👋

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

{group_name}`,
    guest_guide: `📋 מדריך לאורחים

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

צוות {group_name}`,
    voting_open_guest: `🗳️ ההצבעה נפתחה!

בחרו את ההרצאה הטובה ביותר בפגישה של {group_name}:
{vote_link}`,
    voting_open_group: `🗳️ *ההצבעה נפתחה!*

בחרו את ההרצאה הטובה ביותר בפגישה של {group_name}:
{vote_link}`,
    voting_v1: `{guest_first_name}, תודה שהייתם בפגישה של {group_name}! 🙏
נא להצביע:
{vote_link}`,
    voting_v2: `שלום {guest_first_name}! 👋 הקול שלכם חשוב — ההצבעה של BNI פתוחה:
{vote_link}`,
    voting_v3: `{guest_first_name}, הפגישה הייתה מצוינת! 🎯 הקול שלכם מכריע:
{vote_link}`,
    voting_v4: `היי {guest_first_name}! תמכו בחבר המצטיין של {group_name} 🏆
{vote_link}`,
    voting_v5: `{guest_first_name}, קליק אחד — והקול שלכם נספר ✅
הצבעה:
{vote_link}`,
    voting_v6: `{guest_first_name} היקר/ה, ההצבעה של {group_name} מחכה לכם! 🗳️
{vote_link}`,
    voting_v7: `{guest_first_name}, תודה על הביקור! בחרו את החבר המצטיין 🌟
{vote_link}`,
    contacts_v1: `{guest_first_name}, הנה פרטי החברים בקבוצת {group_name}:

{contacts}

נשמח לראות אתכם שוב! 🤝`,
    contacts_v2: `שלום {guest_first_name}! 👋 פרטי אנשי המקצוע של BNI:

{contacts}`,
    contacts_v3: `{guest_first_name}, תודה על הביקור ב-{group_name}! 🙌
פרטי קשר שימושיים:

{contacts}`,
    contacts_v4: `היי {guest_first_name}! הנה פרטי הקבוצה של BNI 📇

{contacts}`,
    contacts_v5: `{guest_first_name}, שמחנו להכיר! פרטי BNI:

{contacts}`,
    catalog: `שלום {guest_first_name}! 👋

שמחנו לראות אתכם היום בפגישה של {group_name}! 🤝

אנחנו מקווים שמעבר לשיחה נעימה מצאתם עניין עסקי והזדמנויות חדשות לשיתוף פעולה.

לנוחותכם — קטלוג חברי הקבוצה עם מקצועות ופרטי קשר:
{catalog_link}

[[מזמינים אתכם לקבוצת {group_name} בפייסבוק:
{facebook_url}

]]נשמח לראות אתכם שוב! 😊
צוות {group_name}`,
    unconfirmed_list_1: `יום טוב! 👋

רשימת האורחים לפגישה ב-{meeting_date} שעדיין לא אישרו הגעה ({unconfirmed_count} אנשים):

{unconfirmed_list}

{group_name}`,
    unconfirmed_list_2: `ערב טוב! 👋

רשימת האורחים לפגישה ב-{meeting_date} שעדיין לא אישרו הגעה ({unconfirmed_count} אנשים):

{unconfirmed_list}

{group_name}`,
    birthday: `🎂 מזל טוב ליום ההולדת, {member_first_name}!

כל קבוצת {group_name} מברכת אתכם בחג! 🎉
מאחלים הצלחה בעסקים ובריאות! 🥂`,
    password_new: `שלום {member_name},

זו מערכת הקבוצה שלך {group_name} (BNI). אתה מנהל הקבוצה, ולכן יש לך סיסמה אישית עם הרשאות מלאות.

הסיסמה האישית שלך: {password}
קבוצה בכניסה: {group_name}
כניסה: {login_link}

אל תעביר את הסיסמה הזו לאף אחד.`,
    password_forgot: `שלום {member_name},

זו מערכת הקבוצה שלך {group_name} (BNI). ביקשת לשחזר סיסמה.

הסיסמה האישית החדשה שלך: {password}
קבוצה בכניסה: {group_name}
כניסה: {login_link}

הסיסמה האישית הקודמת תעבוד עד שתיכנס עם החדשה. אל תעביר את הסיסמה הזו לאף אחד.`,
    password_admin_welcome: `אתה מנהל הקבוצה {group_name}. כדי שיתאפשרו לך שינויים, התנתק מהמערכת והיכנס מחדש עם הסיסמה האישית שלך: {password}
כניסה: {login_link}`,
    password_group: `שלום {member_name},

זו מערכת הקבוצה שלך {group_name} (BNI). סיסמת הקבוצה אחת לכל החברים: איתה אפשר לראות את כל החלקים ולערוך את מדריך החברים.

סיסמת הקבוצה: {password}
קבוצה בכניסה: {group_name}
כניסה: {login_link}

אל תעביר את הסיסמה מחוץ לקבוצה.`,
    password_group_changed: `שלום {member_name},

סיסמת הקבוצה {group_name} (BNI) שונתה. הסיסמה הישנה כבר לא עובדת.

סיסמת הקבוצה החדשה: {password}
כניסה: {login_link}

אל תעביר את הסיסמה מחוץ לקבוצה.`,
    candidate_payment: `שלום {guest_first_name}! 👋

נרשמת לפגישה של {group_name}: {meeting_weekday}, {meeting_date}[[ בשעה {meeting_time}]].

[[💳 תשלום עבור ההשתתפות[[ ({payment_amount}₪)]]:
{payment_url}]]`,
    candidate_application_link: `שלום {candidate_first_name}! 👋

להצטרפות לקבוצה {group_name} יש לשלוח בקשה ל-BNI בקישור:
{application_url}

לאחר מכן סמנו בדף האישי שלכם "שלחתי בקשה" (הקישור לדף יגיע בהודעה הבאה).`,
    candidate_page: `זהו הדף האישי שלכם כמועמדים ל-{group_name}: מלאו את הטופס, סמנו שליחת בקשה, עקבו אחר מהלך הקבלה וסמנו את הצעדים שלכם:
{candidate_page_link}

הקישור אישי, אין להעביר אותו לאחרים.`,
    admission_applied: `📝 {candidate_name} ({candidate_phone}) הגיש/ה בקשה ל-BNI. התחילו בבדיקה:
{checklist_link}`,
    admission_not_applied: `⏳ {candidate_name} ({candidate_phone}) לא סימן/ה הגשת בקשה {days} ימים אחרי שליחת הקישור.
{checklist_link}`,
    admission_presenter_data: `קליטת חבר חדש ב-{group_name}. נתוני המועמד/ת למצגת ולשלט:

👤 {candidate_name}
שם לשלט: {plaque_name}
תחום עיסוק: {plaque_profession}
📞 {candidate_phone}
[[תמונה: {photo_link}]]
[[לוגו: {logo_link}]]
🔗 הטופס והתהליך: {checklist_link}`,
    admission_status: `🔄 {candidate_name}: סטטוס "{status}" ({actor}).
{checklist_link}`,
    admission_step: `{step_text}

👤 {candidate_name} ({candidate_phone})
⏰ מועד אחרון: {deadline}
🔗 {checklist_link}`,
    admission_reminder: `⏰ תזכורת: המועד של שלב הקבלה חלף.

{step_action}

👤 {candidate_name}
⏰ המועד היה: {deadline}
🔗 {checklist_link}`,
    admission_escalation: `⚠️ שלב בקבלה לא בוצע בזמן.

{step_action}

👤 {candidate_name}
אחראי/ת: {responsible_name}
⏰ המועד היה: {deadline}
🔗 {checklist_link}`,
    admission_step_done: `✅ שלב בקבלה בוצע ({done_by}).

{step_action}

👤 {candidate_name}
🔗 {checklist_link}`,
    admission_no_responsible: `❗ לשלב בקבלה אין אחראי/ת.

{step_action}

👤 {candidate_name}
🔗 {checklist_link}

יש למנות אחראי/ת ברשימת הקבלה.`,
    admission_ceremony_failed: `❗ הטקס של {candidate_name} ב-{ceremony_date} לא נספר: {guests_count} אורחים מתוך {required_guests}. יש לקבוע יום קבלה חדש.

🔗 {checklist_link}`,
    admission_member_welcome: `ברוכים הבאים ל-{group_name}, {member_first_name}! 🎉

עכשיו את/ה חבר/ת הקבוצה.[[

קישורים שימושיים:
{links}]]`,
  },
};

const MEET = ['meeting_date', 'meeting_weekday', 'meeting_time'];
const PLACE = ['address', 'waze_url', 'zoom_url'];
const GUEST = ['guest_name', 'guest_first_name'];
const FIXED = true;   // the message cannot be switched off

// key -> { to, vars, required, locked }.  `to`: guest | inviter | hospitality | members | group_chat
const KEYS = {
  guest_registration:     { to: 'guest',       vars: [...GUEST, 'group_name', ...MEET, ...PLACE, 'payment_url', 'payment_amount', 'speaker'] },
  guest_registration_sub: { to: 'guest',       vars: [...GUEST, 'group_name', ...MEET, ...PLACE, 'speaker'] },
  mail_notice:            { to: 'inviter',     vars: ['inviter_name', 'guest_name', 'group_name', ...MEET] },
  mail_invite:            { to: 'inviter',     vars: [...GUEST, 'group_name', ...MEET, ...PLACE, 'form_link'] },
  confirmation:           { to: 'guest',       vars: [...GUEST, 'group_name', ...MEET, ...PLACE, 'confirm_link'] },
  unconfirmed_list_1:     { to: 'hospitality', vars: ['group_name', ...MEET, 'unconfirmed_list', 'unconfirmed_count'] },
  unconfirmed_list_2:     { to: 'hospitality', vars: ['group_name', ...MEET, 'unconfirmed_list', 'unconfirmed_count'] },
  guest_guide:            { to: 'guest',       vars: [...GUEST, 'group_name'] },
  catalog:                { to: 'guest',       vars: [...GUEST, 'group_name', 'catalog_link', 'facebook_url'] },
  voting_open_guest:      { to: 'guest',       vars: [...GUEST, 'group_name', 'vote_link', ...MEET] },
  voting_open_group:      { to: 'group_chat',  vars: ['group_name', 'vote_link', ...MEET] },
  birthday:               { to: 'members',     vars: ['member_name', 'member_first_name', 'group_name'] },
  password_new:           { to: 'members',     vars: ['member_name', 'member_first_name', 'group_name', 'login_link', 'password'], required: ['password', 'login_link'], locked: FIXED },
  password_forgot:        { to: 'members',     vars: ['member_name', 'member_first_name', 'group_name', 'login_link', 'password'], required: ['password', 'login_link'], locked: FIXED },
  password_group:         { to: 'members',     vars: ['member_name', 'member_first_name', 'group_name', 'login_link', 'password'], required: ['password', 'login_link'], locked: FIXED },
  password_admin_welcome: { to: 'members',     vars: ['member_name', 'member_first_name', 'group_name', 'login_link', 'password'], required: ['password', 'login_link'], locked: FIXED },
  password_group_changed: { to: 'members',     vars: ['member_name', 'member_first_name', 'group_name', 'login_link', 'password'], required: ['password', 'login_link'], locked: FIXED },
  // Task 20 (admission of a new member). Not "locked": the group may switch a message off, except where the process cannot work without it.
  candidate_payment:      { to: 'guest',       vars: [...GUEST, 'group_name', ...MEET, 'payment_url', 'payment_amount'], required: ['payment_url'] },
  candidate_application_link: { to: 'candidate', vars: ['candidate_name', 'candidate_first_name', 'group_name', 'application_url'], required: ['application_url'], locked: FIXED },
  candidate_page:         { to: 'candidate',   vars: ['candidate_name', 'candidate_first_name', 'group_name', 'candidate_page_link'], required: ['candidate_page_link'], locked: FIXED },
  admission_applied:      { to: 'members',     vars: ['candidate_name', 'candidate_phone', 'checklist_link', 'group_name'] },
  admission_not_applied:  { to: 'members',     vars: ['candidate_name', 'candidate_phone', 'days', 'checklist_link', 'group_name'] },
  admission_presenter_data: { to: 'members',   vars: ['candidate_name', 'plaque_name', 'plaque_profession', 'candidate_phone', 'photo_link', 'logo_link', 'checklist_link', 'group_name'] },
  admission_status:       { to: 'members',     vars: ['candidate_name', 'status', 'actor', 'checklist_link', 'group_name'] },
  admission_step:         { to: 'members',     vars: ['step_text', 'candidate_name', 'candidate_phone', 'deadline', 'checklist_link', 'group_name'], required: ['step_text'] },
  admission_reminder:     { to: 'members',     vars: ['step_action', 'candidate_name', 'deadline', 'checklist_link', 'group_name'] },
  admission_escalation:   { to: 'members',     vars: ['step_action', 'candidate_name', 'responsible_name', 'deadline', 'checklist_link', 'group_name'] },
  admission_step_done:    { to: 'members',     vars: ['step_action', 'candidate_name', 'done_by', 'checklist_link', 'group_name'] },
  admission_no_responsible: { to: 'members',   vars: ['step_action', 'candidate_name', 'checklist_link', 'group_name'] },
  admission_ceremony_failed: { to: 'members',  vars: ['candidate_name', 'ceremony_date', 'guests_count', 'required_guests', 'checklist_link', 'group_name'], locked: FIXED },
  admission_member_welcome: { to: 'members',   vars: ['member_name', 'member_first_name', 'group_name', 'links'] },
};
// The group's own messages (services/customMessages.js): to the guests of the nearest meeting, with these placeholders
const CUSTOM = { to: 'guest', vars: [...GUEST, 'group_name', ...MEET, ...PLACE, 'payment_url', 'payment_amount'] };

// anti-spam variants: one of the enabled variants is picked at random for every guest
for (let i = 1; i <= 7; i++) KEYS[`voting_v${i}`] = { to: 'guest', vars: [...GUEST, 'group_name', 'vote_link', ...MEET], variantOf: 'voting' };
for (let i = 1; i <= 5; i++) KEYS[`contacts_v${i}`] = { to: 'guest', vars: [...GUEST, 'group_name', 'contacts', ...MEET], variantOf: 'contacts' };

// Service labels (not message texts): the marker of a test message and the sample data of the preview.
const STATUS_NAMES = {
  ru: { link_sent: 'ссылка на заявку отправлена', applied: 'заявка подана', review: 'проверка началась', candidate: 'принят', done: 'вступил', rejected: 'отклонён', stopped: 'процесс прекращён' },
  he: { link_sent: 'נשלח קישור לבקשה', applied: 'הבקשה הוגשה', review: 'הבדיקה החלה', candidate: 'התקבל', done: 'הצטרף', rejected: 'נדחה', stopped: 'התהליך הופסק' },
};
const SYSTEM = {
  ru: { test: '🧪 ТЕСТ', testFor: n => `[ТЕСТ] Сообщение для: ${n}`, sampleGuest: 'Анна Иванова', sampleInviter: 'Дмитрий', sampleMember: 'Дмитрий Левин', sampleSpeaker: 'Мария Коэн — адвокат',
        sampleList: ['Иван Петров — 0501234567', 'Анна Иванова — 0521234568'] },
  he: { test: '🧪 בדיקה', testFor: n => `[בדיקה] הודעה עבור: ${n}`, sampleGuest: 'דנה כהן', sampleInviter: 'דן', sampleMember: 'דן לוי', sampleSpeaker: 'מרים כהן — עורכת דין',
        sampleList: ['יוסי לוי — 0501234567', 'דנה כהן — 0521234568'] },
};

// Automatic mailings of a group. kind 'before': `days_before` days before the meeting at `time`; 'after': on the meeting day
// `after_minutes` after its start; 'daily': every day at `time`. The values are the ones that were hard-coded in server.js
// (a Monday group: waves on Thursday 10:00 and Sunday 18:00, the list an hour later, the catalog on the meeting day 10:00,
// birthdays every day 09:00). `guest`: goes to guests (time window 08:00-21:00).
const SCHEDULE = {
  'confirmation-wave-1': { msg: 'confirmation',       kind: 'before', days_before: 4, time: '10:00', guest: true },
  'unconfirmed-list-1':  { msg: 'unconfirmed_list_1', kind: 'before', days_before: 4, time: '11:00' },
  'confirmation-wave-2': { msg: 'confirmation',       kind: 'before', days_before: 1, time: '18:00', guest: true },
  'unconfirmed-list-2':  { msg: 'unconfirmed_list_2', kind: 'before', days_before: 1, time: '19:00' },
  'members-catalog':     { msg: 'catalog',            kind: 'before', days_before: 0, time: '10:00', guest: true },
  'birthdays':           { msg: 'birthday',           kind: 'daily',  time: '09:00' },
};

// A candidate (task 20) is registered as a guest of every meeting while his application / process runs. Of all the guest messages he gets
// ONLY these two (everything else - registration, guide, catalog, Facebook, voting notice, own mailings ... - is suppressed).
const CANDIDATE_GUEST_ALLOWED = ['candidate_payment', 'confirmation'];

const setFor = language => TEMPLATES[language] || TEMPLATES.ru;
const systemFor = language => SYSTEM[language] || SYSTEM.ru;
const statusNames = language => STATUS_NAMES[language] || STATUS_NAMES.ru;
const defaultBody = (language, key) => (setFor(language))[key];

module.exports = { TEMPLATES, KEYS, CUSTOM, CANDIDATE_GUEST_ALLOWED, SYSTEM, SCHEDULE, setFor, systemFor, statusNames, defaultBody };
