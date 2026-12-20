'use strict';

// Message templates (task 19): rendering rules, group 1 renders EXACTLY the old texts, per-group isolation, checks on saving.
// Part 1 runs in process (needs better-sqlite3: run on the server).
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'messages-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../services/db');
const { createGroups } = require('../services/groups');
const M = require('../services/messages');
const defaults = require('../services/messageDefaults');
const legacy = require('./helpers/legacy-messages');
const groups = createGroups(dbm, { log: () => {} });
const msgs = M.createMessages({ db: dbm.db, groups, nextMeetingDate: () => '07/12/26' });

// ─── Rendering rules ──────────────────────────────────────────────────────────────────────────────────────────

test('render: placeholders; an empty one removes its whole line; no holes are left', () => {
  const t = 'Hi {a}!\n\nPay: {pay}\n\nBye {b}';
  assert.equal(M.render(t, { a: 'X', pay: 'http://p', b: 'Y' }), 'Hi X!\n\nPay: http://p\n\nBye Y');
  assert.equal(M.render(t, { a: 'X', pay: '', b: 'Y' }), 'Hi X!\n\nBye Y');                 // the line is gone and the blank lines collapse
  assert.equal(M.render('{x} {y}', { x: '', y: 'k' }), '');                                // one empty placeholder removes the line
  assert.equal(M.render('keep {unknown}', { a: 1 }), 'keep {unknown}');                    // not a variable of the message: left as is
});

test('render: optional sections, nested sections, values with braces and brackets are not read as syntax', () => {
  assert.equal(M.render('Hello[[, {n}]]!', { n: 'Ann' }), 'Hello, Ann!');
  assert.equal(M.render('Hello[[, {n}]]!', { n: '' }), 'Hello!');
  assert.equal(M.render('A[[ ({p}[[ x{q}]])]]B', { p: '5', q: '' }), 'A (5)B');
  assert.equal(M.render('A[[ ({p}[[ x{q}]])]]B', { p: '', q: 'z' }), 'AB');
  assert.equal(M.render('N: {n}', { n: '{evil} [[x]]' }), 'N: {evil} [[x]]');
});

test('render: zoom replaces the address and the navigator; offline is the default', () => {
  const t = '[[zoom:ZOOM {z}]][[offline:PLACE {a}]]';
  assert.equal(M.render(t, { z: 'zz', a: 'aa' }, { meetingType: 'zoom' }), 'ZOOM zz');
  assert.equal(M.render(t, { z: 'zz', a: 'aa' }, { meetingType: 'offline' }), 'PLACE aa');
  assert.equal(M.render(t, { z: 'zz', a: 'aa' }), 'PLACE aa');
});

test('validate: unknown placeholder (named), empty text, required password fields, brackets', () => {
  assert.equal(M.validate('birthday', 'Hi {member_first_name} {nope}').placeholder, 'nope');
  assert.match(M.validate('birthday', 'Hi {nope}').message, /\{nope\}/);
  assert.equal(M.validate('birthday', '   ').code, 'empty');
  assert.equal(M.validate('password_new', 'Your pass: {password}').placeholder, 'login_link');
  assert.equal(M.validate('password_new', 'Link {login_link}').placeholder, 'password');
  assert.equal(M.validate('password_admin_welcome', 'Only {password}').placeholder, 'login_link');
  assert.equal(M.validate('password_admin_welcome', 'Only {login_link}').placeholder, 'password');
  assert.equal(M.validate('password_forgot', 'p {password} l {login_link}'), null);
  assert.equal(M.validate('birthday', 'Hi [[{member_first_name}').code, 'brackets');
  assert.equal(M.validate('nokey', 'x').code, 'unknown_key');
  // every standard text (both languages) passes its own checks
  for (const l of ['ru', 'he']) for (const k of Object.keys(defaults.KEYS)) assert.equal(M.validate(k, defaults.TEMPLATES[l][k]), null, `${l}/${k}`);
});

// ─── Group 1 = the old texts, character for character ────────────────────────────────────────────────────────

const G = 1;                                                      // group 1 (slug synergy, language ru)
groups.updateGroup(G, { name: 'BNI SYNERGY', default_language: 'ru' });
const setGroup = o => groups.updateGroup(G, o);
const base = { address: 'Ришон-ле-Цион, ул. Пример 1', waze_url: 'https://waze.com/ul/hsv8xsample', zoom_url: 'https://zoom.us/j/123456', payment_url: 'https://pay.example/x',
  payment_amount: 150, facebook_url: 'https://www.facebook.com/share/g/sample/', meeting_weekday: 1, meeting_time: '07:30', meeting_type: 'offline' };
const settingsOf = () => { const g = groups.getGroup(G); return { group_name: g.name, group_slug: g.slug, meeting_location: g.address, meeting_waze_url: g.waze_url, meeting_zoom_url: g.zoom_url,
  meeting_type: g.meeting_type, meeting_time: g.meeting_time || '' }; };
const MEET = '07/12/26';
const guest = { id: 'g-42', name: 'Анна Иванова' };

test('group 1: registration, substitute, with/without payment, presenter, zoom (verbatim)', () => {
  for (const pay of [true, false]) for (const presenter of [null, { member_name: 'Мария Коэн', member_profession: 'адвокат' }, { member_name: 'Мария Коэн' }]) {
    setGroup({ ...base, payment_url: pay ? base.payment_url : '', payment_amount: pay ? 150 : '' });
    for (const isSub of [false, true]) {
      const old = legacy.registrationText({ isSub, firstName: 'Анна', settings: settingsOf(), meetingDate: MEET, presenter, group: groups.getGroup(G) });
      assert.equal(msgs.registration(G, { guestName: 'Анна Иванова', isSub, meetingDate: MEET, presenter }), old, `sub=${isSub} pay=${pay} presenter=${!!presenter}`);
    }
  }
  setGroup({ ...base, payment_amount: '' });                                              // a link without an amount: no "(…₪)"
  assert.equal(msgs.registration(G, { guestName: 'Анна', isSub: false, meetingDate: MEET, presenter: null }),
    legacy.registrationText({ isSub: false, firstName: 'Анна', settings: settingsOf(), meetingDate: MEET, presenter: null, group: groups.getGroup(G) }));
});

test('group 1: confirmation (offline with/without address/navigator, zoom with/without link), invitation and notice for the inviter (verbatim)', () => {
  const cases = [{ meeting_type: 'offline' }, { meeting_type: 'offline', waze_url: '' }, { meeting_type: 'offline', address: '' }, { meeting_type: 'offline', address: '', waze_url: '' },
    { meeting_type: 'zoom' }, { meeting_type: 'zoom', zoom_url: '' }];
  for (const c of cases) {
    setGroup({ ...base, ...c });
    const s = settingsOf();
    assert.equal(msgs.confirmation(G, guest, MEET), legacy.buildConfirmationMessage(guest, s), JSON.stringify(c));
    for (const token of ['', 'tok123']) for (const name of ['Анна Иванова', '']) {
      assert.equal(msgs.mailInvite(G, { name, meetingDate: MEET, token }), legacy.buildMailInviteMessage({ name, meetingDate: MEET, token }, s), `invite ${JSON.stringify(c)} ${token} ${name}`);
    }
    for (const memberName of ['Дмитрий', '']) for (const guestName of ['Анна Иванова', '']) {
      assert.equal(msgs.mailNotice(G, { memberName, guestName, meetingDate: MEET }), legacy.buildMailNotice({ memberName, guestName, meetingDate: MEET }, s));
    }
  }
  setGroup({ ...base, meeting_time: '' });                                                // no time set: no " в …"
  assert.equal(msgs.mailNotice(G, { memberName: 'Д', guestName: 'А', meetingDate: MEET }), legacy.buildMailNotice({ memberName: 'Д', guestName: 'А', meetingDate: MEET }, settingsOf()));
});

test('group 1: guide, voting (open + 7 variants), contacts (5 variants), catalog, unconfirmed lists, birthday, passwords (verbatim)', () => {
  setGroup({ ...base });
  assert.equal(msgs.guide(G, guest), legacy.buildGuestGuideMessage(guest, 'BNI SYNERGY'));
  const vote = 'https://bnisynergy.biz/voting?group=synergy';
  assert.equal(msgs.votingOpenGuest(G), legacy.votingOpenGuest('BNI SYNERGY', vote));
  assert.equal(msgs.votingOpenGroup(G), legacy.votingOpenGroup('BNI SYNERGY', vote));
  legacy.VOTING_VARIANTS.forEach((f, i) => {
    const got = M.createMessages({ db: dbm.db, groups }).buildVariant(G, 'voting', { ...msgs.guestVars(guest), vote_link: vote }, arr => arr[i]);
    assert.equal(got, f('Анна', vote, 'BNI SYNERGY'), `voting variant ${i + 1}`);
  });
  const contacts = '1. Иван — 0501234567\n2. Мария — 0521234567';
  legacy.CONTACTS_VARIANTS.forEach((f, i) => {
    const got = msgs.buildVariant(G, 'contacts', { ...msgs.guestVars({ name: 'Анна' }), contacts }, arr => arr[i]);
    assert.equal(got, f('Анна', contacts, 'BNI SYNERGY'), `contacts variant ${i + 1}`);
  });
  for (const fb of ['https://www.facebook.com/share/g/sample/', '']) {
    setGroup({ ...base, facebook_url: fb });
    assert.equal(msgs.catalog(G, guest), legacy.buildCatalogMessage(guest, { groupName: 'BNI SYNERGY', catalogUrl: 'https://bnisynergy.biz/members-catalog?group=synergy', facebookUrl: fb }), `facebook=${!!fb}`);
  }
  const list = [{ name: 'Иван Петров', phone: '0501234567' }, { name: 'Анна', phone: '0521234567' }];
  const w = { 1: { greeting: 'Добрый день' }, 2: { greeting: 'Добрый вечер' } };
  for (const r of [1, 2]) assert.equal(msgs.unconfirmed(G, r, { meetingDate: MEET, guests: list }), legacy.unconfirmedListText(w[r], legacy.formatMeetingDate(MEET), list, 'BNI SYNERGY'));
  assert.equal(msgs.birthday(G, { name: 'Дмитрий Левин' }), legacy.birthdayText({ name: 'Дмитрий Левин' }, 'BNI SYNERGY'));
  const member = { name: 'Дмитрий Левин', name_he: '' };
  // the password messages were rewritten in task 18 (personal password of an admin, group password): not "old texts", checked by content
  for (const key of ['password_new', 'password_forgot', 'password_group', 'password_admin_welcome', 'password_group_changed']) {
    const t = msgs.password(G, key, member, 'DL123456');
    assert.ok(t.includes('DL123456') && t.includes('https://bnisynergy.biz/login?group=synergy'), key);
    if (key !== 'password_admin_welcome') assert.ok(t.startsWith('Здравствуйте, Дмитрий Левин!'), key);
  }
  // the welcome text of a new admin is fixed by the owner, word for word
  assert.equal(msgs.password(G, 'password_admin_welcome', member, 'DL123456'),
    'Вы — админ группы BNI SYNERGY. Чтобы вам стали доступны изменения, выйдите из системы и войдите заново с вашим личным паролем: DL123456\nВход: https://bnisynergy.biz/login?group=synergy');
});

// ─── Templates are per group ───────────────────────────────────────────────────────────────────────────────

test('a template of group A does not change group B; saving checks the text; the password messages cannot be switched off', () => {
  const B = groups.createGroup({ name: 'Second', slug: 'second-msg', language: 'ru' }).group.id;
  const before = msgs.build(B, 'birthday', { member_first_name: 'Ann' });
  assert.equal(msgs.save(G, 'birthday', { body: 'Hi {member_first_name} from {group_name}' }, null).success, true);
  assert.equal(msgs.build(G, 'birthday', { member_first_name: 'Ann' }), 'Hi Ann from BNI SYNERGY');
  assert.equal(msgs.build(B, 'birthday', { member_first_name: 'Ann' }), before);               // group B untouched
  assert.match(msgs.build(B, 'birthday', { member_first_name: 'Ann' }), /Second/);              // and it names its own group
  // checks
  assert.match(msgs.save(G, 'birthday', { body: 'Hi {member_first_name} {oops}' }).error, /\{oops\}/);
  assert.equal(msgs.save(G, 'birthday', { body: '  ' }).code, 400);
  assert.equal(msgs.save(G, 'password_new', { body: 'No password here {login_link}' }).problem.placeholder, 'password');
  assert.equal(msgs.save(G, 'password_forgot', { body: 'Only {password}' }).problem.placeholder, 'login_link');
  assert.equal(msgs.save(G, 'password_new', { enabled: false }).error, 'this message cannot be switched off');
  assert.equal(msgs.save(G, 'password_forgot', { enabled: 0 }).code, 400);
  assert.equal(msgs.isEnabled(G, 'password_new'), true);
  assert.equal(msgs.save(G, 'password_new', { body: 'Pass {password} link {login_link}' }, null).success, true);
  assert.equal(msgs.password(G, 'password_new', { name: 'Dan L', name_he: '' }, 'DL123456'), 'Pass DL123456 link https://bnisynergy.biz/login?group=synergy');
  // switched off: nothing to send (null); the others of a family still work; reset gives the standard text back
  assert.equal(msgs.save(G, 'birthday', { enabled: false }).success, true);
  assert.equal(msgs.birthday(G, { name: 'Dan L' }), null);
  assert.equal(msgs.birthday(B, { name: 'Dan L' }) !== null, true);
  for (let i = 1; i <= 7; i++) msgs.save(G, `voting_v${i}`, { enabled: false });
  assert.equal(msgs.hasVariant(G, 'voting'), false); assert.equal(msgs.votingBroadcast(G, guest, 'x'), null);
  msgs.save(G, 'voting_v3', { enabled: true });
  assert.match(msgs.votingBroadcast(G, guest, 'https://v'), /https:\/\/v/);
  const r = msgs.reset(G, 'birthday');
  assert.equal(r.body, defaults.TEMPLATES.ru.birthday);
  msgs.save(G, 'birthday', { enabled: true });
  assert.equal(msgs.birthday(G, { name: 'Дмитрий Левин' }), legacy.birthdayText({ name: 'Дмитрий Левин' }, 'BNI SYNERGY'));
  for (let i = 1; i <= 7; i++) msgs.save(G, `voting_v${i}`, { enabled: true });
  msgs.reset(G, 'password_new');
});

test('a new Hebrew group gets the Hebrew drafts; the list has who/when data and the date of the last change', () => {
  const H = groups.createGroup({ name: 'קבוצה', slug: 'he-grp', language: 'he' }).group.id;
  assert.equal(dbm.db.prepare('SELECT body FROM message_templates WHERE group_id = ? AND key = ?').get(H, 'catalog').body, defaults.TEMPLATES.he.catalog);
  assert.match(msgs.birthday(H, { name: 'דן לוי' }), /^🎂 מזל טוב ליום ההולדת, דן!/);
  const list = msgs.list(H);
  assert.equal(list.length, Object.keys(defaults.KEYS).length);
  assert.deepEqual(list.filter(x => x.locked).map(x => x.key).sort(), ['admission_ceremony_failed', 'candidate_application_link', 'candidate_page', 'password_admin_welcome', 'password_forgot', 'password_group', 'password_group_changed', 'password_new']);
  msgs.save(H, 'catalog', { body: 'x {group_name}' }, null);
  assert.ok(msgs.list(H).find(x => x.key === 'catalog').updated_at);
  // a Hebrew group renders the date in Hebrew
  assert.match(M.dateParts('he', '07/12/26').meeting_weekday, /שני/);
});

test('preview and test text: sample data of the nearest meeting, marker TEST in front, same checks as saving', () => {
  const p = msgs.preview(G, 'confirmation');
  assert.match(p.text, /Здравствуйте, Анна!/); assert.match(p.text, /group=synergy/);
  assert.equal(msgs.preview(G, 'confirmation', 'Hi {nope}').problem.placeholder, 'nope');
  assert.match(msgs.preview(G, 'guest_registration').text, /7 декабря 2026/);                  // the nearest meeting (07/12/26 in this test)
  assert.ok(msgs.testText(G, 'birthday').text.startsWith('🧪 ТЕСТ\n\n'));
  assert.equal(msgs.testText(G, 'birthday', 'Hi {x}').error.includes('{x}'), true);
});

// ─── Schedule ──────────────────────────────────────────────────────────────────────────────────────────────────

const S = require('../services/messageSchedule');
const { createGroupScheduler } = require('../services/groupScheduler');
const mon = tz => ({ timezone: tz, meeting_weekday: 1, meeting_time: '07:30', default_language: 'ru' });     // a Monday group
const RULES = Object.fromEntries(Object.entries(defaults.SCHEDULE).map(([k, v]) => [k, { job_key: k, enabled: 1, ...v, after_minutes: null }]));

test('schedule: group 1 got the values that were hard-coded (a Monday group: Thursday 10:00, Sunday 18:00, lists an hour later, catalog on the day at 10:00, birthdays 09:00)', () => {
  const rows = Object.fromEntries(dbm.db.prepare('SELECT * FROM group_schedule WHERE group_id = 1').all().map(r => [r.job_key, r]));
  assert.deepEqual(Object.keys(rows).sort(), Object.keys(defaults.SCHEDULE).sort());
  const old = { 'confirmation-wave-1': [3, '10:00'], 'unconfirmed-list-1': [3, '11:00'], 'confirmation-wave-2': [6, '18:00'], 'unconfirmed-list-2': [6, '19:00'], 'members-catalog': [0, '10:00'] };
  for (const [job, [offsetDays, time]] of Object.entries(old)) {
    const r = rows[job];
    assert.equal(r.time, time); assert.equal(r.kind, 'before');
    assert.equal((1 - r.days_before + 7) % 7, (1 + offsetDays) % 7, job);       // the weekday of the old offsetDays: meeting weekday + offsetDays
  }
  assert.deepEqual([rows.birthdays.kind, rows.birthdays.time], ['daily', '09:00']);
});

test('schedule: next firing - week rollover, time zone, daylight saving, "after the start" rule', () => {
  const g = mon('Asia/Jerusalem');
  const w1 = RULES['confirmation-wave-1'], w2 = RULES['confirmation-wave-2'];
  let n = S.nextFire(w1, g, new Date('2026-12-01T12:00:00Z'));                    // Tuesday: this Thursday 10:00 (UTC+2) = 08:00Z, for the meeting of Monday 7 Dec
  assert.deepEqual([n.at.toISOString(), n.meetingDate], ['2026-12-03T08:00:00.000Z', '07/12/26']);
  n = S.nextFire(w1, g, new Date('2026-12-03T09:00:00Z'));                         // the moment has passed: next week, meeting 14 Dec
  assert.deepEqual([n.at.toISOString(), n.meetingDate], ['2026-12-10T08:00:00.000Z', '14/12/26']);
  n = S.nextFire(w2, g, new Date('2026-12-04T00:00:00Z'));                         // Sunday 18:00 = 16:00Z, the day before the meeting
  assert.deepEqual([n.at.toISOString(), n.meetingDate], ['2026-12-06T16:00:00.000Z', '07/12/26']);
  n = S.nextFire(w1, mon('America/New_York'), new Date('2026-12-01T12:00:00Z'));   // 10:00 in New York (UTC-5)
  assert.equal(n.at.toISOString(), '2026-12-03T15:00:00.000Z');
  // daylight saving: Israel leaves summer time on 25 Oct 2026 (UTC+3 -> UTC+2)
  assert.equal(S.nextFire(w1, g, new Date('2026-10-20T00:00:00Z')).at.toISOString(), '2026-10-22T07:00:00.000Z');
  assert.equal(S.nextFire(w1, g, new Date('2026-10-26T00:00:00Z')).at.toISOString(), '2026-10-29T08:00:00.000Z');
  // after the start: 150 minutes after 07:30 on the meeting day = 10:00
  const after = { job_key: 'members-catalog', kind: 'after', after_minutes: 150 };
  n = S.nextFire(after, g, new Date('2026-12-01T12:00:00Z'));
  assert.deepEqual([n.at.toISOString(), n.meetingDate], ['2026-12-07T08:00:00.000Z', '07/12/26']);
  // a daily rule and a group without a meeting day
  assert.equal(S.nextFire(RULES.birthdays, g, new Date('2026-12-01T12:00:00Z')).at.toISOString(), '2026-12-02T07:00:00.000Z');
  assert.equal(S.nextFire(w1, { ...g, meeting_weekday: null }, new Date('2026-12-01T12:00:00Z')), null);
  assert.equal(S.describe(new Date('2026-12-05T17:00:00Z'), g, 'ru'), 'суббота 05/12 19:00');                 // the format of the hint under the field
});

test('schedule: what is due now (a 5-minute window), meeting date of the firing', () => {
  const g = mon('Asia/Jerusalem'); const w1 = RULES['confirmation-wave-1'];
  assert.equal(S.dueNow(w1, g, new Date('2026-12-03T08:00:00Z')), '07/12/26');
  assert.equal(S.dueNow(w1, g, new Date('2026-12-03T08:04:59Z')), '07/12/26');
  assert.equal(S.dueNow(w1, g, new Date('2026-12-03T08:05:01Z')), null);
  assert.equal(S.dueNow(w1, g, new Date('2026-12-03T07:59:59Z')), null);
});

test('schedule: checks - guests get mailings only between 08:00 and 21:00; ranges; "after" needs the meeting time', () => {
  const g = mon('Asia/Jerusalem');
  const rule = (kind, o) => ({ kind, ...o });
  assert.equal(S.validateRule('confirmation-wave-1', rule('before', { days_before: 4, time: '07:59' }), g).code, 'time_window');
  assert.equal(S.validateRule('confirmation-wave-1', rule('before', { days_before: 4, time: '21:01' }), g).code, 'time_window');
  assert.equal(S.validateRule('confirmation-wave-1', rule('before', { days_before: 4, time: '08:00' }), g), null);
  assert.equal(S.validateRule('confirmation-wave-2', rule('before', { days_before: 1, time: '21:00' }), g), null);
  assert.equal(S.validateRule('members-catalog', rule('after', { after_minutes: 20 }), g).code, 'time_window');          // 07:30 + 20 = 07:50
  assert.equal(S.validateRule('members-catalog', rule('after', { after_minutes: 150 }), g), null);
  assert.equal(S.validateRule('members-catalog', rule('after', { after_minutes: 150 }), { ...g, meeting_time: '' }).code, 'no_meeting_time');
  assert.equal(S.validateRule('unconfirmed-list-1', rule('before', { days_before: 4, time: '07:00' }), g), null);          // to the head, not a guest mailing
  assert.equal(S.validateRule('birthdays', rule('daily', { time: '06:00' }), g), null);                                      // members, not guests
  assert.equal(S.validateRule('confirmation-wave-1', rule('before', { days_before: 7, time: '10:00' }), g).code, 'bad_days');
  assert.equal(S.validateRule('confirmation-wave-1', rule('before', { days_before: 4, time: '25:00' }), g).code, 'bad_time');
  assert.equal(S.validateRule('birthdays', rule('before', { days_before: 1, time: '09:00' }), g).code, 'bad_kind');
  assert.equal(S.validateRule('nope', rule('daily', { time: '09:00' }), g).code, 'unknown_job');
});

test('scheduler with the journal: once per meeting, a restart does not repeat, a setup group and a switched-off rule do not run, errors are recorded', async () => {
  const gid = groups.createGroup({ name: 'Cron Group', slug: 'cron-grp', language: 'ru' }).group.id;
  groups.updateGroup(gid, { meeting_weekday: 1, meeting_time: '07:30' });
  dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(gid);
  const store = S.createScheduleStore(dbm.db);
  const ran = []; const errors = [];
  const mk = at => createGroupScheduler({
    listGroups: () => groups.listGroups().filter(g => g.id === gid), getRules: id => store.rows(id), store, now: () => at, log: () => {}, logError: m => errors.push(m),
    jobs: { 'confirmation-wave-1': g => { ran.push(['wave1', g.id]); }, 'unconfirmed-list-1': () => { throw new Error('boom'); }, 'confirmation-wave-2': g => { ran.push(['wave2', g.id]); },
      'unconfirmed-list-2': () => {}, 'members-catalog': () => {}, birthdays: () => {} },
  });
  const THU = new Date('2026-12-03T08:00:00Z');                                    // Thursday 10:00 in Jerusalem
  await mk(THU).tick();
  assert.deepEqual(ran, [['wave1', gid]]);
  await mk(new Date('2026-12-03T08:01:00Z')).tick();                               // the same meeting, next minute
  await mk(THU).tick();                                                            // "the server restarted": a NEW scheduler on the same journal
  assert.deepEqual(ran, [['wave1', gid]]);
  const run = dbm.db.prepare("SELECT * FROM job_runs WHERE group_id = ? AND job_key = 'confirmation-wave-1'").get(gid);
  assert.deepEqual([run.meeting_date, !!run.started_at, !!run.finished_at, run.result], ['07/12/26', true, true, 'ok']);
  assert.equal(dbm.db.prepare("SELECT COUNT(*) c FROM job_runs WHERE group_id = ? AND job_key = 'confirmation-wave-1'").get(gid).c, 1);
  await mk(new Date('2026-12-03T09:00:00Z')).tick();                               // 11:00: the list; it fails and the error is recorded
  assert.match(dbm.db.prepare("SELECT result FROM job_runs WHERE group_id = ? AND job_key = 'unconfirmed-list-1'").get(gid).result, /^error: boom/);
  assert.equal(errors.length, 1); assert.match(errors[0], new RegExp(`group ${gid} .*unconfirmed-list-1.*boom`));
  // next week = next meeting: it runs again
  await mk(new Date('2026-12-10T08:00:00Z')).tick();
  assert.deepEqual(ran, [['wave1', gid], ['wave1', gid]]);
  assert.deepEqual(dbm.db.prepare("SELECT meeting_date FROM job_runs WHERE group_id = ? AND job_key = 'confirmation-wave-1' ORDER BY id").all(gid).map(r => r.meeting_date), ['07/12/26', '14/12/26']);
  // a switched-off rule does not run
  dbm.db.prepare("UPDATE group_schedule SET enabled = 0 WHERE group_id = ? AND job_key = 'confirmation-wave-2'").run(gid);
  await mk(new Date('2026-12-06T16:00:00Z')).tick();                               // Sunday 18:00
  assert.ok(!ran.some(r => r[0] === 'wave2'));
  dbm.db.prepare("UPDATE group_schedule SET enabled = 1 WHERE group_id = ? AND job_key = 'confirmation-wave-2'").run(gid);
  // a group in setup runs nothing
  dbm.db.prepare("UPDATE groups SET status = 'setup' WHERE id = ?").run(gid);
  await mk(new Date('2026-12-06T16:01:00Z')).tick();
  assert.ok(!ran.some(r => r[0] === 'wave2'));
  dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(gid);
  await mk(new Date('2026-12-06T16:02:00Z')).tick();
  assert.ok(ran.some(r => r[0] === 'wave2'));
});

// ─── The tab "Сообщения" over HTTP ───────────────────────────────────────────────────────────────────────────

const http = require('http');
const { spawn } = require('child_process');
const { createMemberAuth } = require('../services/memberAuth');
const ROOT = path.join(__dirname, '..');
const wait = ms => new Promise(r => setTimeout(r, ms));
const wahaSent = []; let wahaStatus = 'SCAN_QR_CODE';
const waha = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && /^\/api\/sessions\//.test(req.url)) return res.end(JSON.stringify({ status: wahaStatus }));
    if (req.url === '/api/sendText') { try { wahaSent.push(JSON.parse(b)); } catch {} }
    res.end('{}');
  });
});
let server, url0, tokAdmin, tokMember, adminPhone;
const j = async (p, { headers = {}, body, method } = {}) => {
  const r = await fetch(url0 + p, { method: method || (body !== undefined ? 'POST' : 'GET'), body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers } });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const H = t => ({ Authorization: 'Bearer ' + t });

test('server: start; a group admin and a member of group 1 sign in', async () => {
  dbm.db.prepare("UPDATE groups SET status = 'active', test_mode = 0 WHERE id = 1").run();
  groups.updateGroup(1, { meeting_weekday: 1, meeting_time: '07:30' });
  const mauth = createMemberAuth(dbm, 'test-pepper', { groupKey: 'test-group-key' });
  const a = dbm.insertMember({ name: 'Msg Admin', phone: '0500008001', groupId: 1 });
  const m = dbm.insertMember({ name: 'Msg Member', phone: '0500008002', groupId: 1 });
  dbm.db.prepare('INSERT INTO member_positions (member_id, position_id, group_id) VALUES (?, ?, 1)').run(a, groups.listPositions(1).find(p => p.grants_admin).id);
  mauth.setPassword(a, 'MA100001', { sent: true });
  adminPhone = dbm.getMemberById(a).phone;
  await new Promise(r => waha.listen(0, '127.0.0.1', r));
  const port = 41700 + Math.floor(Math.random() * 300); url0 = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', ADMIN_PASSWORD: 'legacy-pw', OWNER_PASSWORD: 'owner-pw', WAHA_URL: `http://127.0.0.1:${waha.address().port}`, MAIL_INTAKE_SECRET: '' } });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url0 + '/api/test')).ok) break; } catch {} await wait(250); }
  const login = pw => j('/api/auth/login', { body: { group_id: 1, password: pw }, headers: { 'X-Real-IP': `6.6.6.${Math.floor(Math.random() * 250)}` } });
  tokAdmin = (await login('MA100001')).body.token; tokMember = (await login('legacy-pw')).body.token;       // ADMIN_PASSWORD became the password of group 1: role member
  assert.ok(tokAdmin && tokMember);
});

test('server: the admin lists, edits, previews, resets; unknown placeholder and password rules are errors; a member only reads (403 on every change)', async () => {
  const ah = H(tokAdmin), mh = H(tokMember);
  const list = (await j('/api/messages', { headers: ah })).body;
  assert.equal(list.language, 'ru'); assert.equal(list.templates.length, Object.keys(defaults.KEYS).length);
  const one = (await j('/api/messages/catalog', { headers: ah })).body;
  assert.equal(one.body, defaults.TEMPLATES.ru.catalog); assert.ok(one.vars.includes('facebook_url')); assert.match(one.preview, /Здравствуйте, Анна!/);
  assert.equal((await j('/api/messages/nope', { headers: ah })).status, 404);
  // save
  assert.equal((await j('/api/messages/catalog', { method: 'PUT', headers: ah, body: { body: 'Привет, {guest_first_name}! {catalog_link}' } })).status, 200);
  assert.equal(msgs.catalog(1, { name: 'Анна Иванова' }), 'Привет, Анна! https://bnisynergy.biz/members-catalog?group=synergy');
  assert.equal(dbm.db.prepare("SELECT updated_by_member_id FROM message_templates WHERE group_id = 1 AND key = 'catalog'").get().updated_by_member_id !== null, true);
  const bad = await j('/api/messages/catalog', { method: 'PUT', headers: ah, body: { body: 'Hi {zzz}' } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /\{zzz\}/); assert.equal(bad.body.problem.placeholder, 'zzz');
  assert.equal((await j('/api/messages/catalog', { method: 'PUT', headers: ah, body: { body: '' } })).status, 400);
  assert.equal((await j('/api/messages/password_new', { method: 'PUT', headers: ah, body: { body: 'only {login_link}' } })).status, 400);
  assert.equal((await j('/api/messages/password_new', { method: 'PUT', headers: ah, body: { enabled: false } })).status, 400);
  assert.equal((await j('/api/messages/password_forgot', { method: 'PUT', headers: ah, body: { enabled: false } })).status, 400);
  // preview does not save and does not send
  const pv = await j('/api/messages/catalog/preview', { headers: ah, body: { body: 'X {guest_name} {group_name}' } });
  assert.equal(pv.body.text, 'X Анна Иванова BNI SYNERGY');
  assert.equal(msgs.catalog(1, { name: 'Анна' }).startsWith('Привет'), true);
  assert.equal((await j('/api/messages/catalog/reset', { headers: ah, body: {} })).body.body, defaults.TEMPLATES.ru.catalog);
  // a switched-off message
  await j('/api/messages/birthday', { method: 'PUT', headers: ah, body: { enabled: false } });
  assert.equal(msgs.birthday(1, { name: 'Dan L' }), null);
  await j('/api/messages/birthday', { method: 'PUT', headers: ah, body: { enabled: true } });
  // a member: reads, never changes
  assert.equal((await j('/api/messages', { headers: mh })).status, 200);
  assert.equal((await j('/api/messages/catalog', { headers: mh })).status, 200);
  assert.equal((await j('/api/schedule', { headers: mh })).status, 200);
  for (const [method, url, body] of [['PUT', '/api/messages/catalog', { body: 'x {group_name}' }], ['POST', '/api/messages/catalog/reset', {}], ['POST', '/api/messages/catalog/preview', {}],
    ['POST', '/api/messages/catalog/test', {}], ['PUT', '/api/schedule/confirmation-wave-1', { time: '10:00' }]]) {
    assert.equal((await j(url, { method, headers: mh, body })).status, 403, `${method} ${url}`);
  }
  assert.equal((await j('/api/messages/catalog', { method: 'PUT', body: { body: 'x {group_name}' } })).status, 401);
});

test('server: "send a test to myself" goes to the admin\'s phone through the group session, marked TEST; only while WhatsApp works', async () => {
  const ah = H(tokAdmin);
  wahaStatus = 'SCAN_QR_CODE'; wahaSent.length = 0;
  const no = await j('/api/messages/birthday/test', { headers: ah, body: {} });
  assert.equal(no.status, 409); assert.equal(no.body.error, 'whatsapp_not_working'); assert.equal(wahaSent.length, 0);
  wahaStatus = 'WORKING';
  const ok = await j('/api/messages/birthday/test', { headers: ah, body: { body: 'Test {member_first_name} / {group_name}' } });
  assert.equal(ok.status, 200);
  assert.equal(wahaSent.length, 1);
  assert.equal(wahaSent[0].chatId, `${dbm.normalizePhone(adminPhone)}@c.us`);
  assert.equal(wahaSent[0].text, '🧪 ТЕСТ\n\nTest Дмитрий / BNI SYNERGY');
  assert.equal((await j('/api/messages/birthday/test', { headers: ah, body: { body: 'bad {nope}' } })).status, 400);
  assert.equal(wahaSent.length, 1);
});

test('server: the schedule tab - rows with the next firing in words, time window error, saved rule is read back, a member cannot change it', async () => {
  const ah = H(tokAdmin);
  const sc = (await j('/api/schedule', { headers: ah })).body;
  assert.deepEqual(sc.jobs.map(x => x.job_key), Object.keys(defaults.SCHEDULE));
  const w1 = sc.jobs[0];
  assert.deepEqual([w1.kind, w1.days_before, w1.time, w1.guest], ['before', 4, '10:00', true]);
  assert.match(w1.next.text, /^[а-яё]+ \d\d\/\d\d 10:00$/);                       // "четверг 03/12 10:00"
  assert.equal((await j('/api/schedule/confirmation-wave-1', { method: 'PUT', headers: ah, body: { time: '07:00' } })).status, 400);
  assert.equal((await j('/api/schedule/confirmation-wave-1', { method: 'PUT', headers: ah, body: { time: '22:00' } })).body.error, 'mailings to guests: from 08:00 to 21:00');
  assert.equal((await j('/api/schedule/confirmation-wave-1', { method: 'PUT', headers: ah, body: { days_before: 9 } })).status, 400);
  assert.equal((await j('/api/schedule/nope', { method: 'PUT', headers: ah, body: { time: '10:00' } })).status, 404);
  const ok = await j('/api/schedule/confirmation-wave-1', { method: 'PUT', headers: ah, body: { days_before: 2, time: '19:00' } });
  assert.equal(ok.status, 200); assert.match(ok.body.job.next.text, /19:00$/);
  const row = dbm.db.prepare("SELECT * FROM group_schedule WHERE group_id = 1 AND job_key = 'confirmation-wave-1'").get();
  assert.deepEqual([row.days_before, row.time], [2, '19:00']);
  assert.equal((await j('/api/schedule/members-catalog', { method: 'PUT', headers: ah, body: { kind: 'after', after_minutes: 150 } })).status, 200);
  assert.equal((await j('/api/schedule/confirmation-wave-2', { method: 'PUT', headers: ah, body: { enabled: false } })).body.job.next, null);
  // restore the default for the following tests
  await j('/api/schedule/confirmation-wave-1', { method: 'PUT', headers: ah, body: { days_before: 4, time: '10:00' } });
  await j('/api/schedule/confirmation-wave-2', { method: 'PUT', headers: ah, body: { enabled: true } });
});

test('server: stop', () => { server.kill(); waha.close(); });
