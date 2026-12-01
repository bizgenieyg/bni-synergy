'use strict';

// FROZEN COPY of the message texts exactly as they were in the code before task 19 (server.js, catalogBroadcast.js,
// confirmationWaves.js, passwordMailer.js). It exists only for tests/messages.test.js: the templates of group 1 must render
// to these texts character for character. Do not "fix" anything here.
const getFirstName = fullName => { if (!fullName) return 'Гость'; return fullName.trim().split(' ')[0]; };
const whatsapp = { getFirstName };
const PUBLIC_BASE = 'https://bnisynergy.biz';
const WEEKDAYS_RU = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
// "<weekday>, <date> в <time>": the weekday comes from the date, the time from the group (no time set = no time shown)
function meetingWhen(ddmmyy, time) {
  const p = String(ddmmyy || '').split('/').map(Number);
  let day = '';
  if (p.length >= 2 && p[0] && p[1]) {
    const y = p[2] ? 2000 + p[2] : new Date().getFullYear();
    day = WEEKDAYS_RU[new Date(Date.UTC(y, p[1] - 1, p[0])).getUTCDay()] + ', ';
  }
  return `${day}${formatMeetingDate(ddmmyy)}${time ? ' в ' + String(time).replace(/^0/, '') : ''}`;
}
// Payment block of a message: only when the group has a payment link.
function paymentBlock(g) {
  if (!g || !g.payment_url) return '';
  return `💳 Оплата участия${g.payment_amount ? ` (${g.payment_amount}₪)` : ''}:\n${g.payment_url}\n\n`;
}

function formatMeetingDate(ddmmyy) {
  if (!ddmmyy) return '';
  const parts = ddmmyy.split('/');
  if (parts.length < 2) return ddmmyy;
  const months = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
  const dd = parseInt(parts[0], 10);
  const mm = parseInt(parts[1], 10);
  const yy = parts[2] ? (parseInt(parts[2], 10) + 2000) : new Date().getFullYear();
  return `${dd} ${months[mm - 1]} ${yy}`;
}


// Approved invitation text, identical to the registration form (public/guest.html)
const inviteBlock1 = name =>
  `Группа ${name} приглашает вас на утреннюю бизнес-встречу!\n\n` +
  `На встрече примут участие более 30 владельцев бизнеса, и у вас будет возможность представить свой бизнес с целью создания связей и активного сотрудничества.`;
const INVITE_BLOCK_2 =
  `Вас ждёт:\n` +
  `✅ Личное представление\n` +
  `✅ Бизнес-лекция от нашего спикера\n` +
  `✅ Бизнес-завтрак`;

function meetingLocationLine(settings) {
  return (settings.meeting_type || 'offline') === 'zoom'
    ? `💻 Встреча пройдёт онлайн в Zoom\n🔗 ${settings.meeting_zoom_url || ''}`
    : `📍 ${settings.meeting_location || ''}`;
}

function speakerLine(presenter) {
  return (presenter && presenter.member_name)
    ? `\n🎤 Спикер встречи: ${presenter.member_name}${presenter.member_profession ? ' — ' + presenter.member_profession : ''}`
    : '';
}

function confirmationPlaceBlock(settings) {
  if ((settings.meeting_type || 'offline') === 'zoom') {
    return `💻 Встреча пройдёт онлайн в Zoom` + (settings.meeting_zoom_url ? `\n🔗 ${settings.meeting_zoom_url}` : '');
  }
  const lines = [];
  if (settings.meeting_location) lines.push(`📍 ${settings.meeting_location}`);
  if (settings.meeting_waze_url) lines.push(`🗺️ Навигатор:\n${settings.meeting_waze_url}`);
  return lines.join('\n');
}

function buildConfirmationMessage(guest, settings) {
  const place = confirmationPlaceBlock(settings);
  return `Здравствуйте, ${whatsapp.getFirstName(guest.name)}! 👋\n\n` +
    `Напоминаем, что вы приглашены на встречу ${settings.group_name || 'BNI'} 🤝\n\n` +
    `Пожалуйста, подтвердите участие:\n` +
    `✅ ${PUBLIC_BASE}/confirm?id=${guest.id}&group=${encodeURIComponent(settings.group_slug || '')}\n\n` +
    (place ? `${place}\n\n` : '') +
    `${settings.group_name || 'BNI'}`;
}

// BNI Connect letter, message 2 for the inviting member: the invitation, ready to forward to the guest as is
// (no service text inside). The link carries the guest's one-time form token (prefill + consent).
function buildMailInviteMessage({ name, meetingDate, token }, settings) {
  const first = name && whatsapp.getFirstName(name);
  const place = confirmationPlaceBlock(settings);
  return `Здравствуйте${first ? ', ' + first : ''}! 👋\n\n` +
    `Вас пригласили на встречу ${settings.group_name || 'BNI'}:\n` +
    `📅 ${meetingWhen(meetingDate, settings.meeting_time)}\n\n` +
    (place ? `${place}\n\n` : '') +
    `Пожалуйста, зарегистрируйтесь по ссылке:\n` +
    `✅ ${PUBLIC_BASE}/guest?group=${encodeURIComponent(settings.group_slug || '')}${token ? '&p=' + token : ''}\n\n` +
    `${settings.group_name || 'BNI'}`;
}

// BNI Connect letter, message 1 for the inviting member: "you registered guest X for <date>"
function buildMailNotice({ memberName, guestName, meetingDate }, settings) {
  return `Здравствуйте${memberName ? ', ' + memberName : ''}! 👋\n\n` +
    `Вы записали в BNI Connect гостя: ${guestName || '—'}.\n` +
    `📅 Встреча: ${meetingWhen(meetingDate, settings.meeting_time)}\n\n` +
    `Следующим сообщением — приглашение для гостя. Перешлите его гостю как есть 👇`;
}

function buildGuestGuideMessage(guest, name = 'BNI') {
  return [
    '📋 ПАМЯТКА ДЛЯ ГОСТЕЙ',
    '',
    'Вы у нас в гостях. Что будет на встрече?',
    '',
    'Мы рады видеть вас на встрече BNI. Вот короткий путеводитель, чтобы вы заранее знали, что будет происходить.',
    '',
    '1️⃣ До начала встречи',
    'Будет время познакомиться и пообщаться с участниками и гостями. Если вы никого не знаете — не страшно. Наша команда гостеприимства подскажет, с кем вам может быть полезно познакомиться, и поможет представиться.',
    '',
    '2️⃣ Во время встречи',
    'Каждый участник коротко расскажет о себе и своём бизнесе. Не пытайтесь запомнить всех: после встречи мы пришлём вам каталог участников с контактами. Просто отметьте тех, с кем вам хотелось бы поговорить подробнее.',
    '',
    '3️⃣ Ваши 30 секунд',
    'Гостям тоже дадут слово. Заранее подготовьте короткое представление:',
    '- Как вас зовут',
    '- Чем вы занимаетесь',
    '- Кому помогаете',
    '- С каким запросом к вам обращаться',
    '',
    'Например: «Меня зовут Анна, я семейный фотограф. Я снимаю семьи, пары и детей — не постановочно, а так, чтобы на фотографиях оставались живые эмоции. Ко мне часто приходят люди, которые говорят: "Я вообще не умею позировать" — и моя задача сделать так, чтобы им было легко и комфортно перед камерой. Сейчас мне особенно интересны знакомства с семьями, которые планируют семейную съёмку, день рождения или другое важное событие. Если среди ваших знакомых есть такие люди, буду рада знакомству».',
    '',
    'Подсказка: можно записать текст в телефон и прочитать с экрана — это совершенно нормально. И главное — не волнуйтесь. Мы сделаем всё, чтобы вам было комфортно.',
    '',
    '4️⃣ После встречи',
    'Подойдите к участникам, которые вас заинтересовали, познакомьтесь и обменяйтесь контактами. А если хочется поговорить подробнее — договоритесь о встрече 1:1, чтобы спокойно узнать больше о бизнесе друг друга.',
    '',
    `Команда ${name}`,
  ].join('\n');
}

// ─── Message variants (anti-spam) ─────────────────────────────────────────────

function pickVariant(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

const VOTING_VARIANTS = [
  (name, link, org) => `${name}, спасибо что были на встрече ${org}! 🙏\nПроголосуйте пожалуйста:\n${link}`,
  (name, link) => `Шалом, ${name}! 👋 Ваш голос важен — голосование BNI открыто:\n${link}`,
  (name, link) => `${name}, встреча прошла отлично! 🎯 Ваш голос решает:\n${link}`,
  (name, link, org) => `Привет, ${name}! Поддержите лучшего участника ${org} 🏆\n${link}`,
  (name, link) => `${name}, один клик — ваш голос засчитан ✅\nГолосование:\n${link}`,
  (name, link, org) => `Дорогой(ая) ${name}, голосование ${org} ждёт вас! 🗳️\n${link}`,
  (name, link) => `${name}, спасибо за визит! Выберите лучшего участника 🌟\n${link}`,
];

const CONTACTS_VARIANTS = [
  (name, contacts, org) => `${name}, вот контакты участников группы ${org}:\n\n${contacts}\n\nБудем рады видеть вас снова! 🤝`,
  (name, contacts) => `Шалом, ${name}! 👋 Контакты наших специалистов BNI:\n\n${contacts}`,
  (name, contacts, org) => `${name}, спасибо за визит в ${org}! 🙌\nПолезные контакты:\n\n${contacts}`,
  (name, contacts) => `Привет, ${name}! Держите контакты группы BNI 📇\n\n${contacts}`,
  (name, contacts) => `${name}, рады были познакомиться! Контакты BNI:\n\n${contacts}`,
];

// registration message (POST /api/register): g = group row, settings as settingsFor(), presenter row or null
function registrationText({ isSub, firstName, settings, meetingDate, presenter, group }) {
  const regLocation = settings.meeting_location || '';
  const presenterLine = (presenter && presenter.member_name)
    ? `\n\n🎤 На встрече выступит:\n${presenter.member_name}${presenter.member_profession ? ' — ' + presenter.member_profession : ''}`
    : '';
  let waText;
  if (isSub) {
    waText =
      `Шалом, ${firstName}! 👋\n\n` +
      `Вы зарегистрированы как замена на встречу ${settings.group_name} 🤝\n\n` +
      `${inviteBlock1(settings.group_name)}\n\n${INVITE_BLOCK_2}\n\n` +
      `📅 ${meetingWhen(meetingDate, settings.meeting_time)}\n` +
      `📍 ${regLocation}${presenterLine}\n\n` +
      `🗺️ Навигатор:\n${settings.meeting_waze_url || ''}\n\n` +
      `Спасибо, что поддерживаете группу! 🙌`;
  } else {
    waText =
      `Шалом, ${firstName}! 👋\n\n` +
      `Вы зарегистрированы на встречу ${settings.group_name} 🤝\n\n` +
      `${inviteBlock1(settings.group_name)}\n\n${INVITE_BLOCK_2}\n\n` +
      `📅 ${meetingWhen(meetingDate, settings.meeting_time)}\n` +
      `📍 ${regLocation}${presenterLine}\n\n` +
      paymentBlock(group) +
      `🗺️ Навигатор:\n${settings.meeting_waze_url || ''}\n\n` +
      `До встречи! 🙌`;
  }
  return waText;
}

const votingOpenGuest = (groupName, url) => `🗳️ Голосование открыто!\n\nВыберите лучшую презентацию встречи ${groupName}:\n${url}`;
const votingOpenGroup = (groupName, url) => `🗳️ *Голосование открыто!*\n\nВыберите лучшую презентацию встречи ${groupName}:\n${url}`;
const birthdayText = (member, groupName) =>
  `🎂 С Днём рождения, ${member.name.split(' ')[0]}!\n\n` +
  `Вся группа ${groupName} поздравляет вас с праздником! 🎉\n` +
  `Желаем процветания бизнесу и здоровья! 🥂`;
const unconfirmedListText = (w, dateStr, unconfirmed, groupName) => {
  const list = unconfirmed.map((g, i) => `${i + 1}. ${g.name} — ${g.phone}`).join('\n');
  return `${w.greeting}! 👋\n\nСписок гостей на встречу ${dateStr}, которые ещё не подтвердили участие (${unconfirmed.length} чел.):\n\n${list}\n\n${groupName}`;
};

function buildCatalogMessage(guest, { groupName = 'BNI', catalogUrl = '', facebookUrl = '' } = {}) {
  return (
    `Здравствуйте, ${getFirstName(guest.name)}! 👋\n\n` +
    `Рады были видеть вас сегодня на встрече ${groupName}! 🤝\n\n` +
    `Надеемся, что помимо приятного общения вы нашли для себя деловой интерес и новые возможности для сотрудничества.\n\n` +
    `Для вашего удобства — каталог участников группы с профессиями и контактами:\n` +
    `${catalogUrl}\n\n` +
    (facebookUrl ? `Приглашаем вас в нашу группу ${groupName} в Facebook:\n${facebookUrl}\n\n` : '') +
    `Будем рады видеть вас снова! 😊\n` +
    `Команда ${groupName}`
  );
}

const PW_TEXTS = {
  ru: {
    hello: n => `Здравствуйте, ${n}!`,
    body: g => `Это система вашей группы ${g} (BNI). Теперь вход в систему — по личному паролю.`,
    pwd: 'Ваш пароль',
    link: 'Вход',
    grp: 'Группа при входе',
    warn: 'Никому не пересылайте этот пароль.',
    test: n => `[ТЕСТ] Сообщение для: ${n}`,
  },
  he: {
    hello: n => `שלום ${n},`,
    body: g => `זו מערכת הקבוצה שלך ${g} (BNI). מעכשיו הכניסה למערכת היא באמצעות סיסמה אישית.`,
    pwd: 'הסיסמה שלך',
    link: 'כניסה',
    grp: 'קבוצה בכניסה',
    warn: 'אל תעביר את הסיסמה הזו לאף אחד.',
    test: n => `[בדיקה] הודעה עבור: ${n}`,
  },
  en: {
    hello: n => `Hello ${n},`,
    body: g => `This is the system of your group ${g} (BNI). Sign-in now uses a personal password.`,
    pwd: 'Your password',
    link: 'Sign in',
    grp: 'Group at sign-in',
    warn: 'Do not forward this password to anyone.',
    test: n => `[TEST] Message for: ${n}`,
  },
};

function passwordText(group, member, password, link) {
  const t = PW_TEXTS[group.default_language] || PW_TEXTS.ru;
  const he = group.default_language === 'he';
  const name = (he && member.name_he) ? member.name_he : member.name;
  return [
    t.hello(name), '', t.body(group.name), '',
    `${t.pwd}: ${password}`, `${t.grp}: ${group.name}`, `${t.link}: ${link}`, '', t.warn,
  ].join('\n');
}

module.exports = { whatsapp, PUBLIC_BASE, meetingWhen, formatMeetingDate, paymentBlock, buildConfirmationMessage, buildMailInviteMessage, buildMailNotice,
  buildGuestGuideMessage, VOTING_VARIANTS, CONTACTS_VARIANTS, registrationText, votingOpenGuest, votingOpenGroup, birthdayText, unconfirmedListText,
  buildCatalogMessage, passwordText, confirmationPlaceBlock };
