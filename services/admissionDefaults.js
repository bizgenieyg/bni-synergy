'use strict';

// THE STANDARD CHECKLIST of the admission of a new member (task 20): what a new group starts with and what "Reset to the template
// of the regulation" restores. It is DATA, not logic: every group edits its own copy in the tab "Приём участников" -> "Чек-лист".
//
//  - `ru` is the checklist of group 1, after the regulation "Чек-лист приёма нового участника BNI". The step texts follow the list of
//    the task; where the task gives no deadline there is none (due: null).
//  - `he` is a DRAFT for Hebrew groups: it has NOT been reviewed (docs/he-review.md).
//
// A row:  action + subitems (checkboxes), who is responsible (resp), when the message goes out and the deadline (timing/send/due),
// who gets the message (to), the text of the message (message), an optional input (input) and an automatic rule (auto).
//   resp:   { type: 'position' | 'head' | 'mentor' | 'candidate' | 'member' | 'none', ref: position code }
//   timing: 'approval'  - when the candidate is accepted; the deadline is `due` days after it
//           'before'    - `send` days before the ceremony day (waits until the day is chosen); the deadline `due` days before it
//           'after'     - `send` days after the joining (waits for the joining); the deadline `due` days after it
//   to:     'responsible' | 'candidate' | 'admins' | 'coordinator' | 'position:<code>' | 'head:<code>'
//   input:  'ceremony_day' | 'mentor' | 'position'  (the step is marked by the system when the value is chosen)
//   auto:   'two_guests'    (the step marks itself when the candidate has 2 first-time guests on the ceremony day)

const row = (action, subitems, resp, timing, send, due, to, message, extra = {}) => ({ action, subitems, resp, timing, send, due, to, message, ...extra });

const RU = {
  stages: [
    { title: 'Этап 1. После одобрения — приёмная комиссия', rows: [
      row('Позвонить кандидату и поздравить. Уточнить имя, фамилию и сферу деятельности для системы и настольной таблички. Объяснить про двух гостей, впервые посещающих BNI, про посещение всех встреч до церемонии по гостевому тарифу и что с кандидатом свяжется наставник. Попросить фото и логотип и передать их куратору презентаций.',
        ['Позвонил, поздравил', 'Уточнил имя, фамилию и сферу деятельности', 'Объяснил про двух гостей, впервые посещающих BNI', 'Объяснил про посещение встреч по гостевому тарифу до церемонии', 'Сказал, что свяжется наставник', 'Попросил фото и логотип и передал куратору презентаций'],
        { type: 'position', ref: 'admission_committee' }, 'approval', 0, 2, ['responsible'],
        'Приём нового участника в {group_name}. Ваш шаг (представитель приёмной комиссии):\n\n{step_action}'),
      row('Прислать кандидату ссылку на оплату членства. Внести в BNI Connect одобрение и проверенные данные. Сообщить главе группы и передать ему контакты кандидата.',
        ['Прислал ссылку на оплату членства', 'Внёс в BNI Connect одобрение и проверенные данные', 'Сообщил главе группы и передал контакты'],
        { type: 'head', ref: 'admission_committee' }, 'approval', 0, 2, ['responsible'],
        'Приём нового участника в {group_name}. Ваш шаг (глава приёмной комиссии):\n\n{step_action}'),
      row('Оплата членства получена.', [],
        { type: 'position', ref: 'treasurer' }, 'approval', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. Когда кандидат оплатит членство, отметьте шаг:\n\n{step_action}'),
    ] },
    { title: 'Этап 2. Согласование церемонии — глава группы', rows: [
      row('Позвонить кандидату, поздравить, провести ознакомительную беседу. После подтверждения оплаты казначеем добавить кандидата во все WhatsApp-чаты группы (это делает человек, система чаты не трогает). Уточнить, когда кандидат приведёт двух гостей.',
        ['Позвонил, поздравил, провёл ознакомительную беседу', 'После оплаты (подтверждает казначей) добавил во все WhatsApp-чаты группы', 'Уточнил, когда кандидат приведёт двух гостей'],
        { type: 'position', ref: 'chair' }, 'approval', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. Ваш шаг (глава группы):\n\n{step_action}'),
      row('Выбрать вместе с кандидатом день приёма (церемонии).', [],
        { type: 'position', ref: 'chair' }, 'approval', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. Выберите день приёма в чек-листе кандидата:\n\n{step_action}', { input: { type: 'ceremony_day' } }),
      row('Объяснить кандидату про дополнительные 30 секунд и Кодекс этики. Сообщить день приёма куратору презентаций и проверить, что у куратора есть фото, логотип и данные кандидата.',
        ['Объяснил про дополнительные 30 секунд', 'Объяснил про Кодекс этики', 'Сообщил день приёма куратору презентаций', 'Проверил, что у куратора есть фото, логотип и данные'],
        { type: 'position', ref: 'chair' }, 'approval', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. Ваш шаг (глава группы):\n\n{step_action}'),
    ] },
    { title: 'Этап 3. Обучение', rows: [
      row('Назначить наставника кандидату (выбрать участника).', [],
        { type: 'position', ref: 'education_head' }, 'approval', 0, 2, ['responsible'],
        'Приём нового участника в {group_name}. Назначьте наставника в чек-листе кандидата:\n\n{step_action}', { input: { type: 'mentor' } }),
      row('Связаться с кандидатом и встретиться до церемонии. Проверить, что кандидат заполнил свою страницу, и объяснить приложение группы: гости, голосование, свои данные, запись гостей на церемонию. Помочь зарегистрировать гостей в BNI Connect. Организовать настольную табличку, передав контакты куратору презентаций.',
        ['Связался с кандидатом и встретился до церемонии', 'Проверил, что кандидат заполнил свою страницу', 'Объяснил приложение группы (гости, голосование, свои данные, запись гостей)', 'Помог зарегистрировать гостей в BNI Connect', 'Организовал настольную табличку, передал контакты куратору презентаций'],
        { type: 'mentor', ref: '' }, 'approval', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. Вы назначены наставником:\n\n{step_action}\n\nДень приёма: {ceremony_date}'),
      row('Получить от кандидата фото, логотип, имя и сферу деятельности (для презентации и настольной таблички).', [],
        { type: 'position', ref: 'presentation_curator' }, 'approval', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. От кандидата вам нужно получить данные для презентации. Отметьте, когда всё получено:\n\n{step_action}'),
      row('Заполнить данные профиля на своей странице.', [], { type: 'candidate', ref: '' }, 'approval', 0, null, [], ''),
      row('Прислать фото и логотип.', [], { type: 'candidate', ref: '' }, 'approval', 0, null, [], ''),
      row('Пригласить двух гостей на день приёма.', [], { type: 'candidate', ref: '' }, 'approval', 0, null, [], ''),
    ] },
    { title: 'Этап 4. Окончательная проверка — глава группы', rows: [
      row('Окончательная проверка перед церемонией: комплект и бейдж из офиса BNI; церемония внесена в программу; в презентации есть фото, имя и сфера деятельности; гостеприимство подтвердило двух гостей.',
        ['Комплект и бейдж из офиса BNI', 'Церемония в программе встречи', 'В презентации есть фото, имя и сфера деятельности', 'Гостеприимство подтвердило двух гостей'],
        { type: 'position', ref: 'chair' }, 'before', 2, 1, ['responsible'],
        'Приём нового участника в {group_name}. Скоро церемония: {ceremony_date}. Ваш шаг (глава группы):\n\n{step_action}'),
      row('Два гостя кандидата, впервые посещающие встречу, подтверждены.', [],
        { type: 'head', ref: 'hospitality' }, 'before', 2, 1, ['responsible'],
        'Приём нового участника в {group_name}. День приёма: {ceremony_date}. Ваш шаг (гостеприимство):\n\n{step_action}', { auto: 'two_guests' }),
    ] },
    { title: 'Этап 5. После вступления', rows: [
      row('Новый участник обратится к вам по 30-секундной презентации: ожидайте обращения. Когда он обратится, отметьте шаг.', [],
        { type: 'position', ref: 'intro_curator' }, 'after', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. {candidate_name} вступил(а) в группу. Ожидайте обращения по 30-секундной презентации:\n\n{step_action}'),
      row('Вместе с командой определить функцию нового участника в группе.', [],
        { type: 'position', ref: 'chair' }, 'after', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. {candidate_name} вступил(а) в группу. Определите функцию в группе:\n\n{step_action}', { input: { type: 'position', default: 'hospitality' } }),
      row('Определить сферу деятельности нового участника для презентации.', [],
        { type: 'position', ref: 'chair' }, 'after', 0, null, ['responsible'],
        'Приём нового участника в {group_name}. {candidate_name} вступил(а) в группу. Ваш шаг:\n\n{step_action}'),
    ] },
  ],
  links: [],
};

const HE = {
  stages: [
    { title: 'שלב 1. לאחר האישור — ועדת קבלה', rows: [
      row('להתקשר למועמד/ת ולברך. לברר שם, שם משפחה ותחום עיסוק עבור המערכת ושלט השולחן. להסביר על שני האורחים שמבקרים ב-BNI לראשונה, על ההשתתפות בכל הפגישות עד הטקס בתעריף אורח ועל כך שמנטור ייצור קשר. לבקש תמונה ולוגו ולהעביר לאחראי/ת המצגות.',
        ['התקשרתי וברכתי', 'בררתי שם, שם משפחה ותחום עיסוק', 'הסברתי על שני אורחים שמבקרים לראשונה', 'הסברתי על תעריף אורח עד הטקס', 'אמרתי שמנטור ייצור קשר', 'ביקשתי תמונה ולוגו והעברתי לאחראי/ת המצגות'],
        { type: 'position', ref: 'admission_committee' }, 'approval', 0, 2, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. הצעד שלך (נציג/ת ועדת קבלה):\n\n{step_action}'),
      row('לשלוח למועמד/ת קישור לתשלום דמי החברות. להזין ב-BNI Connect את האישור והנתונים שנבדקו. ליידע את יו"ר הקבוצה ולהעביר לו/ה את פרטי הקשר.',
        ['שלחתי קישור לתשלום', 'הזנתי ב-BNI Connect', 'יידעתי את היו"ר והעברתי פרטי קשר'],
        { type: 'head', ref: 'admission_committee' }, 'approval', 0, 2, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. הצעד שלך (ראש ועדת קבלה):\n\n{step_action}'),
      row('תשלום דמי החברות התקבל.', [],
        { type: 'position', ref: 'treasurer' }, 'approval', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. כשהמועמד/ת ישלם/תשלם, סמנו את הצעד:\n\n{step_action}'),
    ] },
    { title: 'שלב 2. תיאום הטקס — יו"ר הקבוצה', rows: [
      row('להתקשר למועמד/ת, לברך ולקיים שיחת היכרות. לאחר אישור התשלום מהגזבר/ית להוסיף לכל קבוצות הוואטסאפ של הקבוצה (אדם עושה זאת, לא המערכת). לברר מתי יביא/תביא שני אורחים.',
        ['התקשרתי, ברכתי וקיימתי שיחת היכרות', 'לאחר התשלום הוספתי לכל קבוצות הוואטסאפ', 'בררתי מתי יביא/תביא שני אורחים'],
        { type: 'position', ref: 'chair' }, 'approval', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. הצעד שלך (יו"ר הקבוצה):\n\n{step_action}'),
      row('לבחור יחד עם המועמד/ת את יום הקבלה (הטקס).', [],
        { type: 'position', ref: 'chair' }, 'approval', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. בחרו יום קבלה ברשימת המועמד/ת:\n\n{step_action}', { input: { type: 'ceremony_day' } }),
      row('להסביר על 30 השניות הנוספות ועל קוד האתיקה. למסור את יום הקבלה לאחראי/ת המצגות ולוודא שיש לו/ה תמונה, לוגו ונתונים.',
        ['הסברתי על 30 שניות נוספות', 'הסברתי על קוד האתיקה', 'מסרתי את יום הקבלה לאחראי/ת המצגות', 'וידאתי שיש תמונה, לוגו ונתונים'],
        { type: 'position', ref: 'chair' }, 'approval', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. הצעד שלך (יו"ר הקבוצה):\n\n{step_action}'),
    ] },
    { title: 'שלב 3. הדרכה', rows: [
      row('למנות מנטור/ית למועמד/ת (לבחור חבר).', [],
        { type: 'position', ref: 'education_head' }, 'approval', 0, 2, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. מנו מנטור/ית ברשימת המועמד/ת:\n\n{step_action}', { input: { type: 'mentor' } }),
      row('ליצור קשר עם המועמד/ת ולהיפגש לפני הטקס. לוודא שהמועמד/ת מילא/ה את הדף שלו/ה ולהסביר את אפליקציית הקבוצה: אורחים, הצבעה, נתונים אישיים, רישום אורחים לטקס. לעזור לרשום אורחים ב-BNI Connect. לארגן שלט שולחן ולהעביר את פרטי הקשר לאחראי/ת המצגות.',
        ['יצרתי קשר ונפגשנו לפני הטקס', 'וידאתי שהמועמד/ת מילא/ה את הדף', 'הסברתי את אפליקציית הקבוצה', 'עזרתי לרשום אורחים ב-BNI Connect', 'ארגנתי שלט שולחן והעברתי פרטי קשר'],
        { type: 'mentor', ref: '' }, 'approval', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. מונית למנטור/ית:\n\n{step_action}\n\nיום הקבלה: {ceremony_date}'),
      row('לקבל מהמועמד/ת תמונה, לוגו, שם ותחום עיסוק (למצגת ולשלט השולחן).', [],
        { type: 'position', ref: 'presentation_curator' }, 'approval', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. עליך לקבל מהמועמד/ת נתונים למצגת. סמנו כשהכול התקבל:\n\n{step_action}'),
      row('למלא את פרטי הפרופיל בדף האישי.', [], { type: 'candidate', ref: '' }, 'approval', 0, null, [], ''),
      row('לשלוח תמונה ולוגו.', [], { type: 'candidate', ref: '' }, 'approval', 0, null, [], ''),
      row('להזמין שני אורחים ליום הקבלה.', [], { type: 'candidate', ref: '' }, 'approval', 0, null, [], ''),
    ] },
    { title: 'שלב 4. בדיקה אחרונה — יו"ר הקבוצה', rows: [
      row('בדיקה אחרונה לפני הטקס: ערכה ותג ממשרד BNI; הטקס בתוכנית; במצגת יש תמונה, שם ותחום; צוות האירוח אישר שני אורחים.',
        ['ערכה ותג ממשרד BNI', 'הטקס בתוכנית הפגישה', 'במצגת יש תמונה, שם ותחום', 'צוות האירוח אישר שני אורחים'],
        { type: 'position', ref: 'chair' }, 'before', 2, 1, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. הטקס בקרוב: {ceremony_date}. הצעד שלך (יו"ר הקבוצה):\n\n{step_action}'),
      row('שני אורחים של המועמד/ת, המבקרים לראשונה, אושרו.', [],
        { type: 'head', ref: 'hospitality' }, 'before', 2, 1, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. יום הקבלה: {ceremony_date}. הצעד שלך (צוות אירוח):\n\n{step_action}', { auto: 'two_guests' }),
    ] },
    { title: 'שלב 5. לאחר ההצטרפות', rows: [
      row('החבר/ה החדש/ה יפנה אליך בנוגע למצגת 30 שניות: צפו לפנייה. כשיפנה, סמנו את הצעד.', [],
        { type: 'position', ref: 'intro_curator' }, 'after', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. {candidate_name} הצטרף/ה לקבוצה. צפו לפנייה בנוגע למצגת 30 שניות:\n\n{step_action}'),
      row('לקבוע יחד עם הצוות את תפקיד החבר/ה החדש/ה בקבוצה.', [],
        { type: 'position', ref: 'chair' }, 'after', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. {candidate_name} הצטרף/ה לקבוצה. קבעו תפקיד בקבוצה:\n\n{step_action}', { input: { type: 'position', default: 'hospitality' } }),
      row('לקבוע את תחום העיסוק של החבר/ה החדש/ה למצגת.', [],
        { type: 'position', ref: 'chair' }, 'after', 0, null, ['responsible'],
        'קליטת חבר חדש ב-{group_name}. {candidate_name} הצטרף/ה לקבוצה. הצעד שלך:\n\n{step_action}'),
    ] },
  ],
  links: [],
};

const SETS = { ru: RU, he: HE };
const templateFor = language => SETS[language] || SETS.ru;

module.exports = { templateFor, SETS };
