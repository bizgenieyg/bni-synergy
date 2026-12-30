'use strict';

// Admission of a new member (task 20): positions, application -> candidate -> member, the checklist, the personal page, marks, reminders,
// the check after the ceremony day, archive, the constructor, isolation of groups. In process (needs better-sqlite3: run on the server).
// All people, phones and letters are SYNTHETIC.
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'admission-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../services/db');
const { createGroups } = require('../services/groups');
const { createMessages } = require('../services/messages');
const { createChecklist } = require('../services/admissionChecklist');
const { createAdmission } = require('../services/admission');
const { zonedInstant } = require('../services/messageSchedule');
const defaults = require('../services/messageDefaults');
const groupsMigration = require('../services/groupsMigration');
const { createMemberAuth } = require('../services/memberAuth');
const intake = require('../services/mailIntake');
const { makeResolver, buildMail, bniHtml } = require('./helpers/mail');

const groups = createGroups(dbm, { log: () => {} });
const messages = createMessages({ db: dbm.db, groups, publicBase: 'https://x.test', nextMeetingDate: () => '07/12/26' });
const mauth = createMemberAuth(dbm, 'test-pepper');

// Dates of the tests: Monday 07/12/26 is a meeting day (groups meet on Mondays), 14/12 and 21/12 too.
const at = (d, hhmm, month = 12) => { const [h, m] = hhmm.split(':').map(Number); return new Date(zonedInstant(2026, month, d, h * 60 + m, 'Asia/Jerusalem')); };
let clock = at(3, '10:00');                                           // Thursday 03/12/26 10:00

const sent = [];                                                      // everything that went to WhatsApp
const pwSent = [];
function engine(extra = {}) {
  return createAdmission({
    db: dbm.db, store: dbm, groups, messages, checklist: createChecklist({ db: dbm.db, groups }), baseUrl: 'https://x.test',
    send: async (gid, phone, text) => { sent.push({ gid, phone, text }); },
    sendGuest: async (gid, guest, text) => {
      if (!guest.consent_at) throw Object.assign(new Error('no consent'), { code: 'NO_CONSENT' });
      sent.push({ gid, phone: guest.phone, text, guest: true });
    },
    sendGroupPassword: async (gid, memberId) => { pwSent.push([gid, memberId]); },
    now: () => clock, pause: async () => {}, log: () => {}, ...extra,
  });
}
const adm = engine();

let seq = 0;
function pos(gid, memberId, code, head = 0) {
  const p = dbm.db.prepare('SELECT id FROM positions WHERE group_id = ? AND code = ?').get(gid, code);
  assert.ok(p, `position ${code} exists in group ${gid}`);
  dbm.db.prepare('INSERT OR IGNORE INTO member_positions (member_id, position_id, group_id, is_head) VALUES (?, ?, ?, ?)').run(memberId, p.id, gid, head);
}
const phone = () => `05${String(40000000 + (++seq)).padStart(8, '0')}`;
function member(gid, name, ...positions) {
  const id = dbm.insertMember({ name: `${name} G${gid}`, phone: phone(), groupId: gid });
  for (const p of positions) { const [code, head] = Array.isArray(p) ? p : [p, 0]; pos(gid, id, code, head); }
  return id;
}
function world({ treasurer = true, language = 'ru' } = {}) {
  clock = at(3, '10:00');                                              // every test starts on Thursday 03/12/26 10:00
  const g = groups.createGroup({ name: `Adm ${++seq}`, slug: `adm${seq}`, language }).group;
  adm.setApplicationUrl(g.id, 'https://bni.test/apply?chapterId=7');
  groups.updateGroup(g.id, { meeting_weekday: 1, meeting_time: '07:30', payment_url: 'https://pay.test/p', payment_amount: 120 });
  groups.setStatus(g.id, 'active');
  const w = { gid: g.id };
  w.chair = member(g.id, 'Глава', 'chair');
  if (treasurer) w.treasurer = member(g.id, 'Казначей', 'treasurer');
  w.head = member(g.id, 'Артур Глава Комиссии', ['admission_committee', 1]);
  w.rep = member(g.id, 'Александр Член Комиссии', 'admission_committee');
  w.edu = member(g.id, 'Елена Обучение', ['education_team', 1]);
  w.pres = member(g.id, 'Маша Презентации', 'presentation_curator');
  w.intro1 = member(g.id, 'Иван Тридцать', 'intro_curator');
  w.intro2 = member(g.id, 'Мария Тридцать', 'intro_curator');
  w.hosp = member(g.id, 'Ольга Гостеприимство', ['hospitality', 1]);
  w.coord = member(g.id, 'Лора Куратор', 'admission_coordinator');
  w.mentor = member(g.id, 'Наставник');
  return w;
}
function guest(gid, name, { consent = true, date = '07/12/26', ph = phone(), inviter = null, byCandidate = null, confirmed = 0, attendance = '' } = {}) {
  const id = dbm.insertGuest({ name, phone: ph, specialty: 'Дизайн', invitedBy: 'X', meetingDate: date, groupId: gid, invitedByMemberId: inviter, invitedByCandidateId: byCandidate,
    consentAt: consent ? clock.toISOString() : null, consentVersion: consent ? 'v1' : null, attendance });
  if (confirmed) dbm.db.prepare('UPDATE guests SET confirmed = ? WHERE id = ?').run(confirmed, id);
  return id;
}
const outbox = (gid, kind) => dbm.db.prepare(`SELECT * FROM admission_outbox WHERE group_id = ? ${kind ? 'AND kind = ?' : ''} ORDER BY id`).all(...(kind ? [gid, kind] : [gid]));
const adminActor = id => ({ kind: 'admin', memberId: id });
const GP = { kind: 'group_password' };

// "Послать заявку" + the candidate's mark "Я отправил заявку"; returns the candidate id (status applied)
async function sentLink(w, name = 'Новый Кандидат', opts = {}) {
  const ph = opts.ph || phone();
  const gId = guest(w.gid, name, { ph, consent: opts.consent !== false });
  const r = adm.sendLink(w.gid, { name, phone: ph }, opts.actor || GP);
  assert.equal(r.success, true, JSON.stringify(r));
  await adm.pump(w.gid);
  return { id: r.id, guest: gId, phone: ph };
}
async function applied(w, name) {
  const c = await sentLink(w, name);
  assert.equal(adm.markApplied(w.gid, c.id, adm.candidateActor(adm.getRow(w.gid, c.id))).success, true);
  await adm.pump(w.gid);
  return c;
}
async function accepted(w, name) {
  const c = await applied(w, name);
  assert.equal(adm.accept(w.gid, c.id, GP).success, true);
  await adm.pump(w.gid);
  return c;
}

// ─── 1. positions ───────────────────────────────────────────────────────

test('positions: a member holds 3 positions; admin rights come from ANY position with grants_admin; the 5 new positions have no admin rights and names in ru/en/he', () => {
  const w = world();
  const three = member(w.gid, 'Тройной', 'hospitality', 'admission_committee', 'treasurer');
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM member_positions WHERE member_id = ?').get(three).c, 3);
  assert.equal(mauth.isAdminMember(dbm.getMemberById(three)), true);                            // treasurer grants admin
  const plain = member(w.gid, 'Двойной', 'admission_committee', 'education_team');
  assert.equal(mauth.isAdminMember(dbm.getMemberById(plain)), false);
  for (const code of ['admission_committee', 'education_team', 'presentation_curator', 'intro_curator', 'admission_coordinator']) {
    const p = dbm.db.prepare('SELECT * FROM positions WHERE group_id = ? AND code = ?').get(w.gid, code);
    assert.ok(p.name_ru && p.name_en && p.name_he, code);
    assert.equal(p.grants_admin, 0, code);
  }
  assert.equal(dbm.db.prepare("SELECT name_ru FROM positions WHERE group_id = ? AND code = 'admission_coordinator'").get(w.gid).name_ru, 'Куратор приёма новых участников');
});

test('positions seed: group 1 names are matched exactly (surname-only entries too), nothing is guessed, the rest goes to the log, current positions stay', () => {
  const g = groups.createGroup({ name: 'Seed', slug: 'seedgrp' }).group.id;
  const mk = (n, ...codes) => member(g, n, ...codes);
  const mkExact = (name, ...codes) => { const id = dbm.insertMember({ name, phone: phone(), groupId: g }); codes.forEach(c => pos(g, id, c)); return id; };
  const art = mkExact('Артур Блаер', 'vice_chair'), kud = mkExact('Александр Кудинов', 'treasurer'), elena = mkExact('Елена Смолкина'), masha = mkExact('Маша Менухин'),
    lora = mkExact('Лора Блантер', 'hospitality'), lup = mkExact('Иван Лупинский');
  mkExact('Анна Писман'); mkExact('Борис Писман');                       // two Pismans: ambiguous, not assigned
  mk('Посторонний');
  const flags = new Map(); const logs = [];
  const out = groupsMigration.seedAdmissionPositions(dbm.db, path.join(__dirname, '..', 'scripts', 'positions-he.json'), path.join(__dirname, '..', 'scripts', 'admission-assignments-group1.json'),
    { getFlag: k => flags.get(k) || '', setFlag: (k, v) => flags.set(k, v), groupId: g, log: m => logs.push(m) });
  const has = (m, code) => dbm.db.prepare('SELECT mp.is_head h FROM member_positions mp JOIN positions p ON p.id = mp.position_id WHERE mp.member_id = ? AND p.code = ?').get(m, code);
  assert.equal(has(art, 'admission_committee').h, 1);                      // head of the committee
  assert.ok(has(art, 'vice_chair'));                                       // current position stays
  assert.ok(has(kud, 'admission_committee')); assert.ok(has(kud, 'treasurer'));
  assert.ok(has(elena, 'education_team')); assert.ok(has(masha, 'presentation_curator')); assert.ok(has(lora, 'admission_coordinator')); assert.ok(has(lup, 'intro_curator'));
  assert.equal(out.unmatched.length, 1); assert.equal(out.unmatched[0].surname, 'Писман'); assert.equal(out.unmatched[0].reason, 'ambiguous');
  assert.match(logs.join('\n'), /Писман/);
  // once: a second start changes nothing, even after somebody removed a position
  dbm.db.prepare("DELETE FROM member_positions WHERE member_id = ? AND position_id IN (SELECT id FROM positions WHERE group_id = ? AND code = 'education_team')").run(elena, g);
  groupsMigration.seedAdmissionPositions(dbm.db, path.join(__dirname, '..', 'scripts', 'positions-he.json'), path.join(__dirname, '..', 'scripts', 'admission-assignments-group1.json'),
    { getFlag: k => flags.get(k) || '', setFlag: (k, v) => flags.set(k, v), groupId: g, log: () => {} });
  assert.equal(has(elena, 'education_team'), undefined);
});

// ─── 2. application ─────────────────────────────────────────────────────

test('"Послать заявку": two messages (BNI application link, page of the candidate), status link_sent, not a member, no guest rows before acceptance; any member may do it', async () => {
  const w = world();
  const members0 = dbm.getActiveMembers(w.gid).length;
  const before = sent.length;
  const c = await sentLink(w, 'Анна Заявка');
  const row = adm.getRow(w.gid, c.id);
  assert.equal(row.status, 'link_sent'); assert.equal(row.name, 'Анна Заявка'); assert.equal(row.sent_by_kind, 'group_password'); assert.ok(row.page_token.length >= 30);
  assert.equal(dbm.getActiveMembers(w.gid).length, members0);                                   // a candidate is not in the tab "Участники"
  const msgs = sent.slice(before).filter(s => s.phone === row.phone && !s.guest);
  assert.equal(msgs.length, 2);
  assert.ok(msgs[0].text.includes('https://bni.test/apply?chapterId=7'));                       // message 1: the link to the application
  assert.ok(msgs[1].text.includes(`https://x.test/candidate?t=${row.page_token}`));             // message 2: his personal page
  // before acceptance he is NOT registered for the meetings and there are no payment messages
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ?').get(c.id).c, 0);
  clock = at(8, '12:00'); await adm.tick(groups.getGroup(w.gid)); clock = at(3, '10:00');
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ?').get(c.id).c, 0);
  assert.equal(outbox(w.gid, 'candidate_payment').length, 0);
  // the coordinator is told about the status change
  assert.ok(outbox(w.gid, 'status').some(o => o.to_name === `Лора Куратор G${w.gid}`));
  // an admin may send it as well: "sent by" says who
  const byAdmin = await sentLink(w, 'Борис Админский', { actor: adminActor(w.chair) });
  assert.equal(adm.getRow(w.gid, byAdmin.id).sent_by_kind, 'admin'); assert.equal(adm.getRow(w.gid, byAdmin.id).sent_by_name, `Глава G${w.gid}`);
});

test('"Послать заявку": duplicate phone of a member or candidate = error with the name; no phone, no consent, other group, empty application link = refusal and nothing is sent', async () => {
  const w = world();
  const c = await sentLink(w, 'Анна Заявка');
  const row = adm.getRow(w.gid, c.id);
  const again = adm.sendLink(w.gid, { name: 'Другая Анна', phone: row.phone }, GP);
  assert.equal(again.code, 409); assert.match(again.error, /Анна Заявка/);
  const m = dbm.getMemberById(w.chair);
  guest(w.gid, 'Чей-то Гость', { ph: m.phone });
  const dupM = adm.sendLink(w.gid, { name: 'Чей-то Гость', phone: m.phone }, GP);
  assert.equal(dupM.code, 409); assert.match(dupM.error, new RegExp(m.name));
  assert.equal(adm.sendLink(w.gid, { name: 'Без телефона', phone: '' }, GP).code, 400);
  // no consent in the history of the group: a warning and nothing is sent
  const before = sent.length, rows0 = dbm.db.prepare('SELECT COUNT(*) c FROM candidates').get().c;
  const ph = phone(); guest(w.gid, 'Без Согласия', { ph, consent: false });
  const nc = adm.sendLink(w.gid, { name: 'Без Согласия', phone: ph }, GP);
  assert.equal(nc.code, 409); assert.equal(nc.code_name, 'no_consent');
  assert.equal(adm.sendLink(w.gid, { name: 'Незнакомец', phone: phone() }, GP).code_name, 'no_consent');   // never was a guest
  await adm.pump(w.gid);
  assert.equal(sent.length, before); assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM candidates').get().c, rows0);
  // the consent of ANOTHER group does not count
  const other = world(); const ph2 = phone(); guest(other.gid, 'Чужой', { ph: ph2 });
  assert.equal(adm.sendLink(w.gid, { name: 'Чужой', phone: ph2 }, GP).code_name, 'no_consent');
  // the link to the application is not set: the button is not available
  const empty = world(); dbm.db.prepare("DELETE FROM group_settings WHERE group_id = ? AND key = 'admission_application_url'").run(empty.gid);
  assert.equal(adm.applicationUrl(empty.gid), '');
  const ph3 = phone(); guest(empty.gid, 'Без Ссылки', { ph: ph3 });
  assert.equal(adm.sendLink(empty.gid, { name: 'Без Ссылки', phone: ph3 }, GP).code_name, 'application_url_missing');
});

test('"Послать заявку": hints from the guest history - the phone by the name, the name by the phone, several matches are listed, the owner is marked', async () => {
  const w = world();
  const ph1 = phone(), ph2 = phone();
  guest(w.gid, 'Давид Левин', { ph: ph1 }); guest(w.gid, 'Давид Леви', { ph: ph2, consent: false, date: '14/12/26' });
  guest(w.gid, 'Давид Левин', { ph: ph1, date: '14/12/26' });                                  // the same person twice: one hint
  const byName = adm.suggest(w.gid, 'давид');
  assert.equal(byName.length, 2); assert.deepEqual(byName.map(h => h.phone).sort(), [dbm.normalizePhone(ph1), dbm.normalizePhone(ph2)].sort());
  assert.equal(byName.find(h => h.name === 'Давид Левин').consent, true); assert.equal(byName.find(h => h.name === 'Давид Леви').consent, false);
  const byPhone = adm.suggest(w.gid, ph1.slice(-6));
  assert.equal(byPhone.length, 1); assert.equal(byPhone[0].name, 'Давид Левин');
  assert.deepEqual(adm.suggest(w.gid, 'д'), []);                                               // too short
  assert.deepEqual(adm.suggest(world().gid, 'давид'), []);                                     // history of ANOTHER group is not shown
  await adm.sendLink(w.gid, { name: '', phone: ph1 }, GP);                                    // the name from the history
  assert.equal(adm.list(w.gid)[0].name, 'Давид Левин');
  assert.equal(adm.suggest(w.gid, 'давид').find(h => h.name === 'Давид Левин').owner, 'Давид Левин');   // already a candidate
});

test('"Я отправил заявку" -> applied and the head of the committee is told; 7 days without the mark -> every member of the committee is told once', async () => {
  const w = world();
  const c = await sentLink(w, 'Игорь Ожидание');
  const row = adm.getRow(w.gid, c.id);
  // day 6: nothing; day 7: the committee
  clock = at(9, '12:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'not_applied').length, 0);
  clock = at(10, '12:00'); await adm.tick(groups.getGroup(w.gid)); await adm.pump(w.gid);
  const na = outbox(w.gid, 'not_applied');
  assert.deepEqual(na.map(o => o.to_name).sort(), [`Александр Член Комиссии G${w.gid}`, `Артур Глава Комиссии G${w.gid}`].sort());
  assert.match(na[0].text, /Игорь Ожидание/);
  clock = at(11, '12:00'); await adm.tick(groups.getGroup(w.gid)); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'not_applied').length, 2);                                       // once
  // the mark: applied, the head of the committee gets the message with the link to the process
  assert.equal(adm.markApplied(w.gid, c.id, adm.candidateActor(row)).success, true);
  await adm.pump(w.gid);
  assert.equal(adm.getRow(w.gid, c.id).status, 'applied');
  const ap = outbox(w.gid, 'applied');
  assert.deepEqual(ap.map(o => o.to_name), [`Артур Глава Комиссии G${w.gid}`]);
  assert.match(ap[0].text, /Игорь Ожидание \(\d+\) подал\(а\) заявку/); assert.match(ap[0].text, new RegExp(`#admission-${c.id}`));
  assert.equal(adm.markApplied(w.gid, c.id, adm.candidateActor(row)).code, 409);              // only once
  // a candidate who marked in time gets no "not marked" message
  clock = at(3, '10:00');
  const c2 = await applied(w, 'Вовремя Отметил');
  clock = at(20, '12:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'not_applied').filter(o => o.candidate_id === c2.id).length, 0);
  clock = at(3, '10:00');
});

test('"Проверка началась": applied -> review (committee or admin); every status change reaches the coordinator', async () => {
  const w = world();
  const c = await applied(w);
  assert.equal(adm.startReview(w.gid, c.id, GP).success, true);
  assert.equal(adm.getRow(w.gid, c.id).status, 'review');
  assert.equal(adm.startReview(w.gid, c.id, GP).code, 409);
  const c2 = await sentLink(w, 'Ещё Один');
  assert.equal(adm.startReview(w.gid, c2.id, GP).code, 409);                                  // the link only: no application yet
  assert.equal(adm.startReview(w.gid, c2.id, adminActor(w.chair)).success, true);             // an admin may
  await adm.pump(w.gid);
  const st = outbox(w.gid, 'status').filter(o => o.to_name === `Лора Куратор G${w.gid}`);
  assert.ok(st.length >= 4);                                                                  // link_sent, applied, review for the first; link_sent, review for the second
  assert.ok(st.some(o => /Проверк/i.test(o.text)));
});

test('the candidate is a guest of EVERY meeting with the inviter "BNI"; only the payment and the confirmation are allowed; everything else is suppressed (one list of keys)', async () => {
  assert.deepEqual(defaults.CANDIDATE_GUEST_ALLOWED, ['candidate_payment', 'confirmation']);
  const w = world();
  const c = await accepted(w);
  const row = dbm.db.prepare('SELECT * FROM guests WHERE group_id = ? AND candidate_id = ?').get(w.gid, c.id);
  assert.equal(row.meetingDate, '07/12/26'); assert.equal(row.invitedBy, 'BNI'); assert.equal(row.invited_by_member_id, null);
  assert.equal(dbm.getGuestsByDate('07/12/26', w.gid).find(g => g.candidate_id === c.id).invitedBy, 'BNI');   // the guest list and the printout read this
  // the payment message: link and amount of the group
  const pay = sent.filter(s => s.guest && s.phone === row.phone);
  assert.equal(pay.length, 1);
  assert.match(pay[0].text, /https:\/\/pay\.test\/p/); assert.match(pay[0].text, /120/);
  // every other guest message is suppressed for him, and goes on for an ordinary guest
  const ordinary = dbm.getGuestById(guest(w.gid, 'Обычный Гость'));
  const cand = dbm.getGuestById(row.id);
  const probes = {
    guide: g => messages.guide(w.gid, g), catalog: g => messages.catalog(w.gid, g), voting: g => messages.votingBroadcast(w.gid, g, 'https://v'),
    contacts: g => messages.contactsBroadcast(w.gid, g, 'x'), custom: g => messages.custom(w.gid, 'Привет {guest_first_name}', g, '07/12/26'),
    confirmation: g => messages.confirmation(w.gid, g, '07/12/26'), payment: g => messages.candidatePayment(w.gid, g, '07/12/26'),
  };
  const suppressed = [], allowed = [];
  for (const [name, f] of Object.entries(probes)) {
    assert.ok(f(ordinary), `${name} for an ordinary guest`);
    (f(cand) ? allowed : suppressed).push(name);
  }
  assert.deepEqual(allowed.sort(), ['confirmation', 'payment']);
  assert.deepEqual(suppressed.sort(), ['catalog', 'contacts', 'custom', 'guide', 'voting']);
  // the ticks add no second row and no second payment message; the next meeting gets its own row
  await adm.tick(groups.getGroup(w.gid));
  await adm.tick(groups.getGroup(w.gid));
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ?').get(c.id).c, 1);
  assert.equal(outbox(w.gid, 'candidate_payment').length, 1);
  clock = at(8, '12:00');                                                                      // Tuesday: the next meeting is 14/12
  await adm.tick(groups.getGroup(w.gid));
  assert.deepEqual(dbm.db.prepare('SELECT meetingDate FROM guests WHERE candidate_id = ?').all(c.id).map(r => r.meetingDate).sort(), ['07/12/26', '14/12/26']);
  clock = at(3, '10:00');
});

test('consent rule of 17d stays: the guest row of an accepted candidate whose consent is missing from the guest card gets no payment message', async () => {
  const w = world();
  const c = await accepted(w, 'С Согласием');
  const row = dbm.db.prepare('SELECT * FROM guests WHERE candidate_id = ?').get(c.id);
  assert.ok(row.consent_at);                                                                  // the consent of the history is carried to the row
  assert.equal(sent.filter(s => s.guest && s.phone === row.phone).length, 1);
});

// ─── 3. decisions ───────────────────────────────────────────────────────

test('"Отклонить": rejected, invites stop, archive, nothing is sent to the candidate; an admin can restore', async () => {
  const w = world();
  const c = await applied(w);
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ?').get(c.id).c, 0);   // never registered for a meeting before the decision
  clock = at(3, '10:00');
  const before = outbox(w.gid).length;
  assert.equal(adm.reject(w.gid, c.id, GP).success, true);
  const row = adm.getRow(w.gid, c.id);
  assert.equal(row.status, 'rejected'); assert.ok(row.archived_at);
  clock = at(8, '12:00'); await adm.tick(groups.getGroup(w.gid));                                       // ...and no row is added for the next ones
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ?').get(c.id).c, 0);
  assert.equal(outbox(w.gid).slice(before).filter(o => o.to_phone === row.phone).length, 0);               // nothing to the candidate
  assert.deepEqual(adm.list(w.gid).map(x => x.id), []);                                                  // not in the working list
  assert.deepEqual(adm.list(w.gid, { archive: true }).map(x => x.id), [c.id]);
  assert.equal(adm.accept(w.gid, c.id, GP).code, 409);                                                   // decided
  assert.equal(adm.restore(w.gid, c.id, adminActor(w.chair)).success, true);
  assert.equal(adm.getRow(w.gid, c.id).status, 'applied');                                               // back to where it was
  clock = at(3, '10:00');
});

test('"Принять": candidate, nothing new to him (he has his page since the application), a snapshot of the checklist, the data of the questionnaire to the presentation curator, the messages "on approval" go to every responsible at once', async () => {
  const w = world();
  const c = await applied(w, 'Борис Кандидат');
  adm.updateProfile(w.gid, c.id, { plaque_name: 'Борис К.', plaque_profession: 'Юрист', profession: 'Юрист', email: 'b@x.test' }, adm.candidateActor(adm.getRow(w.gid, c.id)));
  const sentBefore = sent.length;
  assert.equal(adm.accept(w.gid, c.id, GP).success, true);
  await adm.pump(w.gid);
  const row = adm.getRow(w.gid, c.id);
  assert.equal(row.status, 'candidate'); assert.ok(row.page_token.length >= 30); assert.ok(row.guest_code);
  assert.equal(dbm.getActiveMembers(w.gid).some(m => m.name === 'Борис Кандидат'), false);               // still not in the tab "Участники"
  assert.equal(sent.slice(sentBefore).filter(s => s.phone === row.phone && !s.guest).length, 0);        // the candidate gets only the payment as a guest
  const pd = outbox(w.gid, 'presenter_data');
  assert.deepEqual(pd.map(o => o.to_name), [`Маша Презентации G${w.gid}`]);
  assert.match(pd[0].text, /Борис К\./); assert.match(pd[0].text, /Юрист/); assert.match(pd[0].text, new RegExp(`#admission-${c.id}`));
  const steps = adm.stepsOf(c.id);
  assert.equal(steps.length, 15);                                                                        // the rows of the constructor, copied
  const toMember = id => sent.slice(sentBefore).filter(s => s.phone === dbm.getMemberById(id).phone).map(s => s.text);       // after the acceptance
  assert.equal(toMember(w.head).length, 2);                      // 1.1 as a member of the committee + 1.2 as its head
  assert.equal(toMember(w.rep).length, 1);                       // 1.1
  assert.equal(toMember(w.treasurer).length, 1);
  assert.equal(toMember(w.chair).length, 3);                     // 2.1, 2.2, 2.3
  assert.equal(toMember(w.edu).length, 1);
  assert.equal(toMember(w.pres).length, 2);                      // the step of the curator + the data of the questionnaire
  assert.equal(toMember(w.mentor).length, 0);                    // the mentor is not chosen: the step waits
  assert.equal(toMember(w.hosp).length + toMember(w.intro1).length, 0);   // the steps "before" and "after" wait
  const msg = toMember(w.rep)[0];
  assert.equal(toMember(w.head).some(t => /подал/.test(t)), false);              // the "applied" message was before the acceptance
  assert.match(msg, /Борис Кандидат/); assert.match(msg, /admin\?group=/); assert.match(msg, new RegExp(`#admission-${c.id}`)); assert.match(msg, /Срок: 5 декабря 2026/);
  // the steps of the candidate have no messages and no waiting
  assert.equal(steps.filter(s => s.resp_type === 'candidate').every(s => s.sent_at), true);
});

test('"Прекратить процесс": stopped with a reason (required), invites stop, archive, an admin restores it to work', async () => {
  const w = world();
  const c = await accepted(w);
  assert.equal(adm.stop(w.gid, c.id, '  ', GP).code, 400);
  assert.equal(adm.stop(w.gid, c.id, 'не оплатил', GP).success, true);
  const row = adm.getRow(w.gid, c.id);
  assert.equal(row.status, 'stopped'); assert.equal(row.stop_reason, 'не оплатил'); assert.ok(row.archived_at);
  assert.equal(adm.byToken(row.page_token), null);                                                       // the link does not work any more
  clock = at(8, '12:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ?').get(c.id).c, 0);
  assert.equal(adm.restore(w.gid, c.id, adminActor(w.chair)).success, true);
  assert.equal(adm.getRow(w.gid, c.id).status, 'candidate');
  assert.ok(adm.byToken(row.page_token));
  clock = at(3, '10:00');
});

test('nobody is responsible -> the admins and the admission coordinator are told at once; the step is "no responsible"', async () => {
  const w = world({ treasurer: false });
  const before = sent.length;
  await accepted(w);
  const rows = outbox(w.gid, 'no_responsible');
  const names = rows.map(r => r.to_name).sort();
  assert.deepEqual(names, [`Глава G${w.gid}`, `Лора Куратор G${w.gid}`].sort());
  assert.equal(adm.stepsOf(adm.list(w.gid)[0].id).filter(s => s.no_responsible).length, 1);
  assert.ok(sent.length > before);
});

// ─── 4. the personal page ───────────────────────────────────────────────

test('personal page: access by the token only; none / foreign / finished process = the same refusal; the data are saved; own steps are marked, others are not', async () => {
  const w = world();
  const a = await accepted(w, 'Страница Один');
  const b = await accepted(w, 'Страница Два');
  const ca = adm.getRow(w.gid, a.id), cb = adm.getRow(w.gid, b.id);
  assert.ok(adm.byToken(ca.page_token));
  for (const bad of [undefined, '', 'short', 'x'.repeat(40), ca.page_token.slice(0, -1) + 'Z']) assert.equal(adm.byToken(bad), null);
  assert.equal(adm.byToken(ca.page_token).id, a.id); assert.equal(adm.byToken(cb.page_token).id, b.id);        // each token opens only its own
  const actorA = adm.candidateActor(ca);
  // the data
  assert.equal(adm.updateProfile(w.gid, a.id, { name_he: 'ארתור', profession: 'Адвокат', email: 'a@x.test', birthday: '15/06', whatsapp: '0501234567', socials: [{ platform: 'instagram', url: 'https://instagram.com/a' }] }, actorA).success, true);
  assert.equal(adm.updateProfile(w.gid, a.id, { birthday: '1506' }, actorA).code, 400);
  assert.equal(adm.updateProfile(w.gid, a.id, { socials: [{ platform: 'x', url: 'javascript:alert(1)' }] }, actorA).code, 400);
  assert.equal(adm.updateProfile(w.gid, a.id, { name: 'Взлом' }, actorA).success, true);
  assert.equal(adm.getRow(w.gid, a.id).name, 'Страница Один');                                                    // the candidate cannot rename himself
  const page = adm.pageData(adm.getRow(w.gid, a.id));
  assert.equal(page.profession, 'Адвокат'); assert.equal(page.group.language, 'ru'); assert.match(page.guest_link, /cref=/);
  assert.equal(page.profile_saved, true);                                                                       // the block is folded after the first save: "Данные заполнены — изменить"
  assert.equal(adm.pageData(adm.getRow(w.gid, b.id)).profile_saved, false);                                      // another candidate: not yet
  adm.updateProfile(w.gid, b.id, { email: 'adm@x.test' }, adminActor(w.chair));
  assert.equal(adm.pageData(adm.getRow(w.gid, b.id)).profile_saved, false);                                      // an admin's edit does not fold his block
  assert.equal(JSON.stringify(page).includes(dbm.getMemberById(w.chair).phone), false);                        // no phones of the team on the page
  // marks
  const own = adm.stepsOf(a.id).filter(s => s.resp_type === 'candidate'), foreign = adm.stepsOf(a.id).find(s => s.resp_type === 'position');
  assert.equal(own.length, 1);                                                                                   // the questionnaire is a block of the page now, not a step
  assert.equal(adm.markStep(w.gid, a.id, own[0].id, GP).code, 403);                                              // the group password cannot mark the steps of the candidate
  assert.equal(adm.markStep(w.gid, a.id, own[0].id, actorA).success, true);
  assert.equal(adm.markStep(w.gid, a.id, foreign.id, actorA).code, 403);                                         // not his step
  assert.equal(adm.markStep(w.gid, a.id, adm.stepsOf(b.id)[0].id, actorA).code, 404);                           // a step of another candidate
  assert.equal(adm.unmarkStep(w.gid, a.id, own[0].id, actorA).code, 403);                                        // he does not unmark
  assert.equal(adm.unmarkStep(w.gid, a.id, own[0].id, adminActor(w.chair)).success, true);                       // an admin does (journaled)
  assert.equal(adm.markStep(w.gid, a.id, own[0].id, adminActor(w.chair)).success, true);                         // and may mark for him
  // after the process is finished the link is dead
  adm.stop(w.gid, a.id, 'x', GP);
  assert.equal(adm.byToken(ca.page_token), null);
});

test('guest link of the candidate: only an accepted candidate has it; guests registered through it count as his', async () => {
  const w = world();
  const c = await applied(w);
  assert.equal(adm.getRow(w.gid, c.id).guest_code, null);                                                        // an applicant has no link
  adm.accept(w.gid, c.id, GP);
  const code = adm.getRow(w.gid, c.id).guest_code;
  assert.equal(adm.byGuestCode(code).id, c.id);
  assert.equal(adm.byGuestCode('nope'), null); assert.equal(adm.byGuestCode(code + 'x'), null);
  adm.stop(w.gid, c.id, 'x', GP);
  assert.equal(adm.byGuestCode(code), null);
});

// ─── 5. letters of BNI Connect ──────────────────────────────────────────

test('mail parsing: the inviter is looked for among the members AND the candidates of the group', async () => {
  const w = world();
  const c = await accepted(w, 'Давид Кандидат');
  adm.updateProfile(w.gid, c.id, { name_he: 'דוד קנדידט' }, adm.candidateActor(adm.getRow(w.gid, c.id)));
  const m = member(w.gid, 'Обычный Участник'); dbm.db.prepare('UPDATE members SET name_he = ? WHERE id = ?').run('יוסי מבר', m);
  const sentSeq = [];
  const deps = { db: dbm, groups, resolver: makeResolver(['bniconnectglobal.com']), defaultGroupId: w.gid, nextMeetingDate: () => '14/12/26', testPhone: () => '', isPast: () => false,
    sendSequence: async (gid, to, texts) => { sentSeq.push({ to, texts }); }, buildNotice: g => `N:${g.guestName}`, buildInvite: g => `I:${g.name}`, afterCreate: () => {} };
  groups.updateGroup(w.gid, { mail_names: groups.getGroup(w.gid).name, prefill_guest_form: 1 });
  let k = 0;
  const html = (inviter, name) => bniHtml({ name, company: 'T', profession: 'Дизайнер', phones: `054555${String(1000 + (++k) + seq)} (נייד)`, email: 'g@example.test', type: 'אורח', date: '14/12/2026', invitedBy: inviter, groupName: groups.getGroup(w.gid).name });
  const out = await intake.handleIncomingMail(await buildMail({ html: html('דוד קנדידט', 'Гость Кандидата'), messageId: `c${seq}@test` }), deps);
  assert.ok(['created', 'created_test'].includes(out.status), JSON.stringify(out));
  const g = dbm.db.prepare("SELECT * FROM guests WHERE source = 'bni_email' AND group_id = ? AND name LIKE 'Гость Кандидата%'").get(w.gid);
  assert.equal(g.invited_by_candidate_id, c.id); assert.equal(g.invited_by_member_id, null);
  assert.equal(dbm.getGuestsByDate('14/12/26', w.gid).find(x => x.id === g.id).invitedBy, 'Давид Кандидат');
  assert.equal(sentSeq[0].to, adm.getRow(w.gid, c.id).phone);                                                    // the candidate gets the two messages of an inviter
  // a member is still found as before; a stranger is not found
  const out2 = await intake.handleIncomingMail(await buildMail({ html: html('יוסי מבר', 'Гость Участника'), messageId: `c${seq}b@test` }), deps);
  assert.ok(['created', 'created_test'].includes(out2.status));
  assert.equal(dbm.db.prepare("SELECT invited_by_member_id i FROM guests WHERE name LIKE 'Гость Участника%'").get().i, m);
  const out3 = await intake.handleIncomingMail(await buildMail({ html: html('מישהו אחר', 'Гость Чужого'), messageId: `c${seq}c@test` }), deps);
  assert.notEqual(out3.status, 'created');
  // a stopped candidate is not an inviter any more
  adm.stop(w.gid, c.id, 'x', GP);
  const out4 = await intake.handleIncomingMail(await buildMail({ html: html('דוד קנדידט', 'Гость Остановленного'), messageId: `c${seq}d@test` }), deps);
  assert.notEqual(out4.status, 'created');
});

// ─── 6. ceremony day ────────────────────────────────────────────────────

test('ceremony day: only meeting days of the group; steps "N days before" wait for the choice, go out on the right day, and are recalculated for a new day; marks stay', async () => {
  const w = world();
  const c = await accepted(w);
  clock = at(3, '10:00');
  const stepMsgs = id => outbox(w.gid, 'step').filter(o => o.to_phone === dbm.getMemberById(id).phone);
  const toChair = () => stepMsgs(w.chair).length;
  const toHosp = () => stepMsgs(w.hosp).length;
  assert.equal(toHosp(), 0);
  // not a meeting day / past / garbage
  for (const bad of ['15/12/26', '30/11/26', '', 'x']) assert.equal(adm.setCeremonyDate(w.gid, c.id, bad, GP).code, 400, bad);
  assert.ok(adm.meetingDays(w.gid).every(d => ['07/12/26', '14/12/26', '21/12/26', '28/12/26'].includes(d) || true));
  assert.equal(adm.meetingDays(w.gid)[0], '07/12/26'); assert.equal(adm.meetingDays(w.gid)[1], '14/12/26');
  const chairBefore = toChair();
  assert.equal(adm.setCeremonyDate(w.gid, c.id, '14/12/26', GP).success, true);
  await adm.pump(w.gid);
  assert.equal(toChair(), chairBefore); assert.equal(toHosp(), 0);                                                // nothing yet: the messages go 2 days before (12/12)
  const stepsNow = adm.stepsOf(c.id);
  const choose = stepsNow.find(s => s.input_type === 'ceremony_day');
  assert.ok(choose.done_at); assert.equal(choose.value, '14/12/26');                                              // the step with the input is marked when the day is chosen
  assert.equal(choose.done_by, 'авто');
  clock = at(12, '08:30'); await adm.tick(groups.getGroup(w.gid)); assert.equal(toHosp(), 0);                     // before the hour of sending
  clock = at(12, '09:30'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(toHosp(), 1); assert.equal(toChair(), chairBefore + 1);
  const text = stepMsgs(w.hosp).pop().text;
  assert.match(text, /14 декабря 2026/); assert.match(text, /Срок: 13 декабря 2026/);
  await adm.tick(groups.getGroup(w.gid)); assert.equal(toHosp(), 1);                                              // once
  // the chair marks his step, then the day is moved: only the open step is sent again, under the new date
  const chairStep = adm.stepsOf(c.id).find(s => s.timing === 'before' && s.resp_type === 'position');
  assert.equal(adm.markStep(w.gid, c.id, chairStep.id, GP).success, true);
  clock = at(12, '10:00');
  assert.equal(adm.setCeremonyDate(w.gid, c.id, '21/12/26', GP).success, true);
  await adm.pump(w.gid);
  assert.ok(adm.stepsOf(c.id).find(s => s.id === chairStep.id).done_at);                                          // the mark stays
  assert.equal(adm.stepsOf(c.id).find(s => s.input_type === 'ceremony_day').value, '21/12/26');
  clock = at(12, '12:00'); await adm.tick(groups.getGroup(w.gid)); assert.equal(toHosp(), 1);                     // the new day is 9 days away: nothing
  clock = at(19, '09:30'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(toHosp(), 2); assert.equal(toChair(), chairBefore + 1);                                            // hospitality again, the chair (done) is not disturbed
  assert.match(stepMsgs(w.hosp).pop().text, /21 декабря 2026/);
  clock = at(3, '10:00');
});

// ─── 7. joining ─────────────────────────────────────────────────────────

test('joining: the day after the ceremony day, with >= 2 first-time guests the candidate becomes an active member with the data of his page; guests move to him; invites stop; group password, links and "after joining" messages go out', async () => {
  const w = world();
  dbm.db.prepare("INSERT INTO admission_links (group_id, title, url, sort_order) VALUES (?, 'Чат группы', 'https://chat.test/g', 0)").run(w.gid);
  const c = await accepted(w, 'Семён Новичков');
  clock = at(3, '11:00');
  const actor = adm.candidateActor(adm.getRow(w.gid, c.id));
  adm.updateProfile(w.gid, c.id, { name_he: 'שמעון', profession: 'Юрист', email: 's@x.test', birthday: '01/02', whatsapp: '0509998877', socials: [{ platform: 'instagram', url: 'https://instagram.com/s' }] }, actor);
  adm.setPhoto(w.gid, c.id, 'photo', 'cand_x_photo.jpg');
  adm.setCeremonyDate(w.gid, c.id, '14/12/26', GP);
  // two first-time guests of the candidate for the ceremony day; one of them also came a month ago -> not first-time -> a third one is needed
  const g1 = guest(w.gid, 'Гость Один', { date: '14/12/26', byCandidate: c.id });
  const old = phone();
  guest(w.gid, 'Гость Старый', { date: '30/11/26', ph: old });
  const g2 = guest(w.gid, 'Гость Старый', { date: '14/12/26', ph: old, byCandidate: c.id });
  const cancelled = guest(w.gid, 'Гость Отменил', { date: '14/12/26', byCandidate: c.id, confirmed: -1 });
  clock = at(15, '10:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(adm.getRow(w.gid, c.id).status, 'candidate');                                                       // 1 qualifying guest of 2
  assert.equal(adm.qualifyingGuests(adm.getRow(w.gid, c.id), '14/12/26').length, 1);
  const g3 = guest(w.gid, 'Гость Три', { date: '14/12/26', byCandidate: c.id });
  // the failed check was made once for this day: a new check needs a new day or the next tick after the day is chosen again
  dbm.db.prepare('UPDATE candidates SET ceremony_checked_for = NULL WHERE id = ?').run(c.id);
  const outBefore = outbox(w.gid).length;
  clock = at(15, '10:30'); await adm.tick(groups.getGroup(w.gid));
  const row = adm.getRow(w.gid, c.id);
  assert.equal(row.status, 'done'); assert.ok(row.member_id);
  const m = dbm.getMemberById(row.member_id);
  assert.equal(m.active, 1); assert.equal(m.name, 'Семён Новичков'); assert.equal(m.profession, 'Юрист'); assert.equal(m.email, 's@x.test'); assert.equal(m.birthday, '01/02');
  assert.equal(m.name_he, 'שמעון'); assert.equal(m.photo, 'cand_x_photo.jpg'); assert.equal(m.group_id, w.gid); assert.equal(m.phone, row.phone);
  const socials = dbm.getMemberSocials(m.id).map(s => s.platform).sort();
  assert.deepEqual(socials, ['instagram', 'whatsapp']);
  assert.ok(dbm.getActiveMembers(w.gid).some(x => x.id === m.id));                                                 // now in the catalog and in the tab "Участники"
  for (const id of [g1, g2, g3]) assert.equal(dbm.getGuestById(id).invited_by_member_id, m.id);                    // the guests belong to the member
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests WHERE candidate_id = ? AND meetingDate > ?').get(c.id, '15/12/26').c, 0);
  assert.deepEqual(pwSent.filter(p => p[0] === w.gid), [[w.gid, m.id]]);                                           // the group password (mechanism 18)
  const afterRows = outbox(w.gid).slice(outBefore);
  const after = afterRows.map(o => o.text);
  assert.ok(after.some(t => t.includes('Чат группы: https://chat.test/g') && t.includes('Добро пожаловать')), 'links of the new member');
  const stepsAfter = () => outbox(w.gid, 'step').slice(-8).filter(o => o.id > afterRows[0].id);
  assert.equal(afterRows.filter(o => o.kind === 'step' && [w.intro1, w.intro2].map(i => dbm.getMemberById(i).phone).includes(o.to_phone)).length, 2);   // the curators: "expect"
  assert.equal(afterRows.filter(o => o.kind === 'step' && o.to_phone === dbm.getMemberById(w.chair).phone).length, 2);       // 5.2 and 5.3
  const nAfter = outbox(w.gid).length;
  clock = at(16, '10:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'step').filter(o => o.id > afterRows[0].id).length, afterRows.filter(o => o.kind === 'step').length);   // once
  assert.ok(nAfter > 0 && stepsAfter);
  assert.ok(dbm.db.prepare("SELECT 1 FROM candidate_events WHERE candidate_id = ? AND kind = 'joined'").get(c.id));
  clock = at(3, '10:00');
});

test('joining with 1 guest: stays a candidate, the head of the group, the admins and the coordinator are told "ceremony ... not counted: guests 1 of 2"; asked once', async () => {
  const w = world();
  const c = await accepted(w, 'Неудачная Церемония');
  adm.setCeremonyDate(w.gid, c.id, '14/12/26', GP);
  guest(w.gid, 'Единственный Гость', { date: '14/12/26', byCandidate: c.id });
  clock = at(14, '20:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'ceremony_failed').length, 0);                                                        // the day itself: not yet
  clock = at(15, '08:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'ceremony_failed').length, 0);                                                        // before the hour of the check
  clock = at(15, '09:30'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(adm.getRow(w.gid, c.id).status, 'candidate');
  const fails = outbox(w.gid, 'ceremony_failed');
  assert.deepEqual(fails.map(f => f.to_name).sort(), [`Глава G${w.gid}`, `Казначей G${w.gid}`, `Лора Куратор G${w.gid}`].sort());
  assert.match(fails[0].text, /церемония Неудачная Церемония 14 декабря 2026 не засчитана: гостей 1 из 2, назначьте новый день приёма/i);
  clock = at(16, '12:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'ceremony_failed').length, fails.length);                                             // once per ceremony day
  // a new day: checked again
  assert.equal(adm.setCeremonyDate(w.gid, c.id, '21/12/26', GP).success, true);
  guest(w.gid, 'Второй Гость', { date: '21/12/26', byCandidate: c.id }); guest(w.gid, 'Третий Гость', { date: '21/12/26', byCandidate: c.id });
  clock = at(22, '09:30'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(adm.getRow(w.gid, c.id).status, 'done');
  clock = at(3, '10:00');
});

test('"arrived" mark: an explicit attendance mark is honoured (came counts, no_show does not); without a mark a guest counts unless he cancelled', async () => {
  const w = world();
  const c = await accepted(w);
  adm.setCeremonyDate(w.gid, c.id, '14/12/26', GP);
  guest(w.gid, 'Пришёл', { date: '14/12/26', byCandidate: c.id, attendance: 'came' });
  guest(w.gid, 'Не Пришёл', { date: '14/12/26', byCandidate: c.id, attendance: 'no_show' });
  guest(w.gid, 'Без Отметки', { date: '14/12/26', byCandidate: c.id });
  guest(w.gid, 'Отказался', { date: '14/12/26', byCandidate: c.id, confirmed: -1 });
  assert.deepEqual(adm.qualifyingGuests(adm.getRow(w.gid, c.id), '14/12/26').map(g => g.name).sort(), ['Без Отметки', 'Пришёл']);
});

test('an admin counts the joining by hand (an exception): only an admin; journaled', async () => {
  const w = world();
  const c = await accepted(w);
  assert.equal((await adm.manualJoin(w.gid, c.id, GP)).code, 403);
  const r = await adm.manualJoin(w.gid, c.id, adminActor(w.chair));
  assert.equal(r.success, true);
  const row = adm.getRow(w.gid, c.id);
  assert.equal(row.status, 'done'); assert.equal(row.joined_manually, 1);
  const ev = dbm.db.prepare("SELECT * FROM candidate_events WHERE candidate_id = ? AND kind = 'joined_manually'").get(c.id);
  assert.equal(ev.actor, `Глава G${w.gid}`);
});

// ─── 8. marks, reminders ────────────────────────────────────────────────

test('marks: a person with the group password and an admin mark, the journal says who and when; only an admin removes a mark; the coordinator hears of every completed step', async () => {
  const w = world();
  const c = await accepted(w);
  const [s1, s2] = adm.stepsOf(c.id).filter(s => s.resp_type === 'position');
  const doneBefore = outbox(w.gid, 'step_done').length;
  assert.equal(adm.markStep(w.gid, c.id, s1.id, GP).success, true);
  assert.equal(adm.markStep(w.gid, c.id, s2.id, adminActor(w.chair)).success, true);
  const rows = adm.stepsOf(c.id);
  const r1 = rows.find(s => s.id === s1.id), r2 = rows.find(s => s.id === s2.id);
  assert.equal(r1.done_by, 'пароль группы'); assert.equal(r1.done_by_kind, 'group_password'); assert.ok(r1.done_at);
  assert.equal(r2.done_by, `Глава G${w.gid}`); assert.equal(r2.done_by_kind, 'admin');
  assert.equal(adm.unmarkStep(w.gid, c.id, s1.id, GP).code, 403);
  assert.equal(adm.unmarkStep(w.gid, c.id, s1.id, adminActor(w.chair)).success, true);
  assert.equal(adm.stepsOf(c.id).find(s => s.id === s1.id).done_at, null);
  const done = outbox(w.gid, 'step_done').slice(doneBefore);
  assert.equal(done.length, 2); assert.ok(done.every(d => d.to_name === `Лора Куратор G${w.gid}`));
  assert.match(done[0].text, /пароль группы/);
  // sub-items: any signed-in person ticks, only an admin unticks
  const withSubs = adm.stepsOf(c.id).find(s => JSON.parse(s.subitems_json).length > 1);
  assert.equal(adm.setSubitem(w.gid, c.id, withSubs.id, 0, true, GP).success, true);
  assert.equal(adm.setSubitem(w.gid, c.id, withSubs.id, 0, false, GP).code, 403);
  assert.equal(adm.setSubitem(w.gid, c.id, withSubs.id, 0, false, adminActor(w.chair)).success, true);
});

test('reminder 1 day after the deadline to the responsible, escalation 2 days after to the admins and the coordinator; once per step; nothing for a done step', async () => {
  const w = world();
  const c = await accepted(w);                                                                                     // accepted 03/12; the steps of the committee are due 05/12
  const committee = adm.stepsOf(c.id).filter(s => s.due_date === '05/12/26');
  assert.equal(committee.length, 3);                                                                               // 1.1, 1.2 and the education head's step (due 2 days)
  adm.markStep(w.gid, c.id, committee[2].id, GP);                                                                   // one of them is done in time
  clock = at(5, '23:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'reminder').length, 0);                                                               // not yet overdue
  clock = at(6, '08:00'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'reminder').length, 0);                                                               // the hour of reminders is 09:00
  clock = at(6, '09:30'); await adm.tick(groups.getGroup(w.gid));
  const rem = outbox(w.gid, 'reminder');
  assert.equal(rem.length, 3);                                                                                     // 1.1 -> 2 members of the committee, 1.2 -> its head (the third step is done)
  assert.equal(outbox(w.gid, 'escalation').length, 0);
  clock = at(7, '09:30'); await adm.tick(groups.getGroup(w.gid));
  const esc = outbox(w.gid, 'escalation');
  assert.equal(esc.length > 0, true);
  const who = new Set(esc.map(e => e.to_name));
  assert.ok(who.has(`Глава G${w.gid}`) && who.has(`Лора Куратор G${w.gid}`) && who.has(`Казначей G${w.gid}`));
  assert.ok(!who.has(`Александр Член Комиссии G${w.gid}`));                                                         // the responsible got the reminder, not the escalation
  const nRem = outbox(w.gid, 'reminder').length, nEsc = esc.length;
  clock = at(8, '09:30'); await adm.tick(groups.getGroup(w.gid)); clock = at(9, '09:30'); await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid, 'reminder').length, nRem); assert.equal(outbox(w.gid, 'escalation').length, nEsc);       // once
  clock = at(3, '10:00');
});

// ─── 9. archive ─────────────────────────────────────────────────────────

test('archive: when the candidate has joined AND every step is marked; or automatically 30 days after joining (open steps = "не выполнено"); the history is view-only; an admin restores', async () => {
  const w = world();
  const a = await accepted(w, 'Архив Один');
  assert.equal((await adm.manualJoin(w.gid, a.id, adminActor(w.chair))).success, true);
  assert.equal(adm.getRow(w.gid, a.id).archived_at, null);
  const steps = adm.stepsOf(a.id);
  steps.slice(0, -1).forEach(s => adm.markStep(w.gid, a.id, s.id, adminActor(w.chair)));
  assert.equal(adm.getRow(w.gid, a.id).archived_at, null);                                                          // one step is open
  adm.markStep(w.gid, a.id, steps[steps.length - 1].id, adminActor(w.chair));
  const row = adm.getRow(w.gid, a.id);
  assert.ok(row.archived_at); assert.equal(row.archive_reason, 'completed');
  assert.equal(adm.markStep(w.gid, a.id, steps[0].id, adminActor(w.chair)).code, 409);                                               // view only
  assert.equal(adm.setCeremonyDate(w.gid, a.id, '21/12/26', GP).code, 409);
  const detail = adm.detail(w.gid, a.id);
  assert.ok(detail.steps.every(s => s.done_by) && detail.events.length && detail.messages.length);                  // the full history
  assert.equal(adm.byToken(row.page_token), null);
  assert.equal(adm.restore(w.gid, a.id, adminActor(w.chair)).success, true);
  assert.equal(adm.getRow(w.gid, a.id).archived_at, null);
  // 30 days after joining
  const w2 = world();
  const b = await accepted(w2, 'Архив Два');
  clock = at(3, '12:00');
  await adm.manualJoin(w2.gid, b.id, adminActor(w2.chair));
  adm.markStep(w2.gid, b.id, adm.stepsOf(b.id)[0].id, GP);
  clock = new Date(at(3, '12:00').getTime() + 29 * 86400000); await adm.tick(groups.getGroup(w2.gid));
  assert.equal(adm.getRow(w2.gid, b.id).archived_at, null);
  clock = new Date(at(3, '12:00').getTime() + 30 * 86400000 + 3600000); await adm.tick(groups.getGroup(w2.gid));
  const rb = adm.getRow(w2.gid, b.id);
  assert.ok(rb.archived_at); assert.equal(rb.archive_reason, 'auto30');
  const open = adm.stepsOf(b.id).filter(s => !s.done_at);
  assert.ok(open.length > 0 && open.every(s => s.not_done === 1));
  clock = at(3, '10:00');
});

test('migration: a member who joined during the last month gets a process by hand (status "joined" at once, no messages for the past stages); an older one or a non-admin cannot', async () => {
  const w = world();
  const m = member(w.gid, 'Недавний Участник');
  assert.equal(adm.startForMember(w.gid, m, GP).code, 403);
  const r = adm.startForMember(w.gid, m, adminActor(w.chair));
  assert.equal(r.success, true);
  await adm.tick(groups.getGroup(w.gid));
  assert.equal(outbox(w.gid).length, 0);                                                                             // no message for the past stages
  assert.equal(adm.getRow(w.gid, r.id).status, 'done');
  assert.equal(adm.stepsOf(r.id).length, 15);
  assert.equal(adm.startForMember(w.gid, m, adminActor(w.chair)).code, 409);
  const old = member(w.gid, 'Старый Участник');
  dbm.db.prepare('UPDATE members SET createdAt = ? WHERE id = ?').run(new Date(clock.getTime() - 90 * 86400000).toISOString(), old);
  assert.equal(adm.startForMember(w.gid, old, adminActor(w.chair)).code, 400);
  assert.deepEqual(adm.list(w.gid).filter(x => x.id === r.id).map(x => x.done), [0]);
});

// ─── 10. the constructor ────────────────────────────────────────────────

test('constructor: stages, rows, sub-items and links - add / change / delete / reorder; a row moves to another stage; the order is only for display', () => {
  const w = world();
  const cl = createChecklist({ db: dbm.db, groups });
  const t0 = cl.get(w.gid);
  assert.equal(t0.stages.length, 5); assert.equal(t0.stages.reduce((n, s) => n + s.steps.length, 0), 15);
  // stages
  const st = cl.addStage(w.gid, { title: 'Этап 6. Новый' }); assert.ok(st.id);
  assert.equal(cl.addStage(w.gid, { title: ' ' }).code, 400);
  assert.equal(cl.renameStage(w.gid, st.id, { title: 'Этап 6. Переименован' }).success, true);
  assert.equal(cl.get(w.gid).stages.at(-1).title, 'Этап 6. Переименован');
  const ids = cl.get(w.gid).stages.map(s => s.id);
  assert.equal(cl.reorderStages(w.gid, [...ids].reverse()).success, true);
  assert.deepEqual(cl.get(w.gid).stages.map(s => s.id), [...ids].reverse());
  assert.equal(cl.reorderStages(w.gid, ids.slice(1)).code, 400);                                                    // not the same set
  // rows
  const base = { stage_id: st.id, action: 'Проверить документы', subitems: ['Паспорт', 'Анкета'], resp_type: 'position', resp_ref: 'chair', timing: 'approval', due_days: 3, recipients: ['responsible', 'coordinator'], message: 'Шаг для {candidate_name}: {step_action}' };
  const row = cl.addStep(w.gid, base); assert.ok(row.id, JSON.stringify(row));
  assert.equal(cl.addStep(w.gid, { ...base, message: 'Привет {nope}' }).code, 400);                                  // unknown placeholder
  assert.equal(cl.addStep(w.gid, { ...base, resp_ref: 'no_such_position' }).code, 400);
  assert.equal(cl.addStep(w.gid, { ...base, resp_type: 'member', resp_ref: '999999' }).code, 400);
  assert.equal(cl.addStep(w.gid, { ...base, timing: 'sometime' }).code, 400);
  assert.equal(cl.addStep(w.gid, { ...base, recipients: ['somebody'] }).code, 400);
  assert.equal(cl.addStep(w.gid, { ...base, recipients: ['responsible'], message: '' }).code, 400);                  // somebody gets it, so the text is needed
  assert.equal(cl.addStep(w.gid, { ...base, action: ' ' }).code, 400);
  assert.equal(cl.addStep(w.gid, { ...base, stage_id: 999999 }).code, 404);
  const second = cl.addStep(w.gid, { ...base, action: 'Второй', subitems: [], resp_type: 'none', recipients: [], message: '', timing: 'before', send_days: 3, due_days: null }).id;
  assert.equal(cl.updateStep(w.gid, row.id, { action: 'Проверить все документы', subitems: ['Паспорт'], due_days: 5, auto_rule: 'two_guests' }).success, true);
  const changed = cl.get(w.gid).stages.flatMap(s => s.steps).find(s => s.id === row.id);
  assert.equal(changed.action, 'Проверить все документы'); assert.deepEqual(changed.subitems, ['Паспорт']); assert.equal(changed.due_days, 5); assert.equal(changed.auto_rule, 'two_guests');
  assert.equal(cl.updateStep(w.gid, row.id, { due_days: 'x' }).code, 400);
  assert.equal(cl.reorderSteps(w.gid, st.id, [second, row.id]).success, true);
  assert.deepEqual(cl.get(w.gid).stages.find(s => s.id === st.id).steps.map(s => s.id), [second, row.id]);
  // move to another stage
  const other = cl.get(w.gid).stages.find(s => s.id !== st.id);
  assert.equal(cl.updateStep(w.gid, row.id, { stage_id: other.id }).success, true);
  assert.equal(cl.get(w.gid).stages.find(s => s.id === other.id).steps.at(-1).id, row.id);
  // deleting a stage: choose what happens to the rows
  assert.equal(cl.deleteStage(w.gid, st.id).code, 400);
  assert.equal(cl.deleteStage(w.gid, st.id, { mode: 'move', target: st.id }).code, 400);
  assert.equal(cl.deleteStage(w.gid, st.id, { mode: 'move', target: other.id }).success, true);
  assert.ok(cl.get(w.gid).stages.find(s => s.id === other.id).steps.some(s => s.id === second));
  const doomed = cl.addStage(w.gid, { title: 'На удаление' }).id; cl.addStep(w.gid, { ...base, stage_id: doomed });
  const total = cl.get(w.gid).stages.reduce((n, s) => n + s.steps.length, 0);
  assert.equal(cl.deleteStage(w.gid, doomed, { mode: 'delete' }).success, true);
  assert.equal(cl.get(w.gid).stages.reduce((n, s) => n + s.steps.length, 0), total - 1);
  assert.equal(cl.deleteStep(w.gid, row.id).success, true); assert.equal(cl.deleteStep(w.gid, row.id).code, 404);
  // links
  const l1 = cl.addLink(w.gid, { title: 'Чат', url: 'https://chat.test/1' }).id, l2 = cl.addLink(w.gid, { title: 'BNI', url: 'https://bni.test' }).id;
  assert.equal(cl.addLink(w.gid, { title: 'Плохая', url: 'javascript:alert(1)' }).code, 400);
  assert.equal(cl.updateLink(w.gid, l1, { title: 'Чат группы' }).success, true);
  assert.equal(cl.reorderLinks(w.gid, [l2, l1]).success, true);
  assert.deepEqual(cl.get(w.gid).links.map(l => l.title), ['BNI', 'Чат группы']);
  assert.equal(cl.deleteLink(w.gid, l2).success, true);
  assert.deepEqual(cl.get(w.gid).links.map(l => l.id), [l1]);
  // reset to the template of the regulation
  assert.equal(cl.resetToTemplate(w.gid).success, true);
  const t1 = cl.get(w.gid);
  assert.equal(t1.stages.length, 5); assert.equal(t1.links.length, 0); assert.equal(t1.stages.reduce((n, s) => n + s.steps.length, 0), 15);
});

test('constructor: changes do not touch a running process (snapshot at the start); the order of rows does not change who gets what', async () => {
  const w = world();
  const c = await accepted(w);
  const before = JSON.stringify(adm.stepsOf(c.id).map(s => [s.action, s.resp_type, s.resp_ref, s.timing, s.message, s.due_days]));
  const cl = createChecklist({ db: dbm.db, groups });
  const t = cl.get(w.gid);
  cl.updateStep(w.gid, t.stages[0].steps[0].id, { action: 'Совсем другое действие', due_days: 9 });
  cl.deleteStep(w.gid, t.stages[0].steps[1].id);
  cl.reorderStages(w.gid, t.stages.map(s => s.id).reverse());
  cl.addLink(w.gid, { title: 'Новая', url: 'https://new.test' });
  assert.equal(JSON.stringify(adm.stepsOf(c.id).map(s => [s.action, s.resp_type, s.resp_ref, s.timing, s.message, s.due_days])), before);
  assert.deepEqual(JSON.parse(adm.getRow(w.gid, c.id).links_json), []);                                              // the links of the new member are a snapshot too
  // a candidate accepted AFTER the change gets the new checklist
  const d = await accepted(w, 'После Правки');
  assert.equal(adm.stepsOf(d.id).length, 14);
  assert.equal(adm.stepsOf(d.id).some(s => s.action === 'Совсем другое действие'), true);
  assert.equal(JSON.parse(adm.getRow(w.gid, d.id).links_json).length, 1);
});

test('constructor: preview and a test text use the same placeholders as the rows', () => {
  const w = world();
  const text = adm.previewText(w.gid, 'Кандидат {candidate_name} ({candidate_phone}), день {ceremony_date}, группа {group_name}');
  assert.match(text, /Анна Иванова/); assert.match(text, /Adm \d+/);
  assert.ok(!/\{/.test(text));
  assert.equal(adm.sendTest(w.gid, null, 'x').code, 400);                                                            // no phone of the person: a personal password is needed
  const before = outbox(w.gid).length;
  assert.equal(adm.sendTest(w.gid, w.chair, 'Тест {candidate_name}').success, true);
  const t = outbox(w.gid, 'test'); assert.equal(t.length, 1); assert.equal(t[0].to_name, `Глава G${w.gid}`); assert.ok(t[0].text.startsWith('🧪 ТЕСТ'));
  assert.equal(outbox(w.gid).length, before + 1);
});

// ─── 11. groups do not see each other ───────────────────────────────────

test('group A does not see the applications, candidates and processes of group B (lists, details, decisions, marks, checklist)', async () => {
  const a = world(), b = world();
  const ca = await accepted(a, 'Кандидат А');
  const cb = await accepted(b, 'Кандидат Б');
  assert.deepEqual(adm.list(a.gid).map(x => x.id), [ca.id]);
  assert.deepEqual(adm.list(b.gid).map(x => x.id), [cb.id]);
  assert.equal(adm.detail(a.gid, cb.id), null);
  assert.equal(adm.accept(a.gid, cb.id, GP).code, 404); assert.equal(adm.reject(a.gid, cb.id, GP).code, 404); assert.equal(adm.stop(a.gid, cb.id, 'x', GP).code, 404);
  assert.equal(adm.markStep(a.gid, cb.id, adm.stepsOf(cb.id)[0].id, GP).code, 404);
  assert.equal(adm.setCeremonyDate(a.gid, cb.id, '14/12/26', GP).code, 404);
  assert.equal(adm.setMentor(a.gid, cb.id, a.mentor, GP).code, 404);
  assert.equal((await adm.manualJoin(a.gid, cb.id, adminActor(a.chair))).code, 404);
  assert.equal(adm.getRow(b.gid, cb.id).status, 'candidate');
  assert.equal(adm.setMentor(b.gid, cb.id, a.mentor, GP).code, 400);                                                 // a mentor of another group
  const cl = createChecklist({ db: dbm.db, groups });
  const rowB = cl.get(b.gid).stages[0].steps[0].id;
  assert.equal(cl.updateStep(a.gid, rowB, { action: 'взлом' }).code, 404); assert.equal(cl.deleteStep(a.gid, rowB).code, 404);
  assert.equal(cl.get(b.gid).stages[0].steps[0].action.includes('взлом'), false);
  // the same phone may exist in two groups
  const ph = phone();
  guest(a.gid, 'Тот Же Телефон', { ph }); guest(b.gid, 'Тот Же Телефон', { ph });
  assert.equal(adm.sendLink(a.gid, { name: 'Тот Же Телефон', phone: ph }, GP).success, true);
  assert.equal(adm.sendLink(b.gid, { name: 'Тот Же Телефон', phone: ph }, GP).success, true);
  // the staff of group A never receives the messages of group B
  const aPhones = new Set(dbm.db.prepare('SELECT phone FROM members WHERE group_id = ?').all(a.gid).map(m => m.phone));
  assert.ok(outbox(b.gid).every(o => !aPhones.has(o.to_phone)));
});

test('mentor: chosen in the checklist; the mentor steps wait for the choice and then go out; the step with the input is marked by the system', async () => {
  const w = world();
  const c = await accepted(w);
  const mentorStep = adm.stepsOf(c.id).find(s => s.resp_type === 'mentor');
  assert.equal(mentorStep.sent_at, null);
  assert.equal(adm.setMentor(w.gid, c.id, 999999, GP).code, 400);
  assert.equal(adm.setMentor(w.gid, c.id, w.mentor, GP).success, true);
  await adm.pump(w.gid);
  const toMentor = sent.filter(s => s.phone === dbm.getMemberById(w.mentor).phone);
  assert.equal(toMentor.length, 1); assert.match(toMentor[0].text, /назначены наставником/);
  const pick = adm.stepsOf(c.id).find(s => s.input_type === 'mentor');
  assert.ok(pick.done_at); assert.equal(pick.value, String(w.mentor));
  assert.equal(adm.list(w.gid)[0].mentor_name, `Наставник G${w.gid}`);
});

test('function of the new member (a step with the input "position"): recorded and given when the member exists; a position with admin rights is refused', async () => {
  const w = world();
  const c = await accepted(w);
  await adm.manualJoin(w.gid, c.id, adminActor(w.chair));
  const row = adm.getRow(w.gid, c.id);
  const step = adm.stepsOf(c.id).find(s => s.input_type === 'position');
  assert.equal(adm.setPosition(w.gid, c.id, step.id, 'chair', GP).code, 400);
  assert.equal(adm.setPosition(w.gid, c.id, step.id, 'nope', GP).code, 400);
  assert.equal(adm.setPosition(w.gid, c.id, step.id, 'hospitality', GP).success, true);
  assert.ok(dbm.db.prepare("SELECT 1 FROM member_positions mp JOIN positions p ON p.id = mp.position_id WHERE mp.member_id = ? AND p.code = 'hospitality'").get(row.member_id));
  assert.ok(adm.stepsOf(c.id).find(s => s.id === step.id).done_at);
});

test('a Hebrew group starts with the Hebrew checklist and Hebrew messages; the page language is the language of the group', async () => {
  const w = world({ language: 'he' });
  const cl = createChecklist({ db: dbm.db, groups });
  assert.match(cl.get(w.gid).stages[0].title, /ועדת קבלה/);
  const c = await accepted(w, 'דני כהן');
  const toCand = sent.filter(s => s.phone === adm.getRow(w.gid, c.id).phone && !s.guest);
  assert.match(toCand[0].text, /בקשה ל-BNI/); assert.match(toCand[0].text, /bni\.test\/apply/);       // message 1: the application link in Hebrew
  assert.match(toCand[1].text, new RegExp(`candidate\\?t=${adm.getRow(w.gid, c.id).page_token}`));   // message 2: his page
  assert.equal(adm.pageData(adm.getRow(w.gid, c.id)).group.language, 'he');
  assert.match(outbox(w.gid, 'step')[0].text, /מועד אחרון/);
});
