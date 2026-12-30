'use strict';

// Task 21: an admin edits the data of a guest (service level: validation, phone, duplicate warning, journal, visit counters,
// the protection against a repeated BNI Connect letter). In process; needs better-sqlite3 (run on the server). All data are SYNTHETIC.
const os = require('os');
const fs = require('fs');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-edit-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(tmp, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/db');
const { createGroups } = require('../services/groups');
const { createGuestEdit } = require('../services/guestEdit');
const intake = require('../services/mailIntake');
const { makeResolver, buildMail, bniHtml } = require('./helpers/mail');

const groups = createGroups(db, { log: () => {} });
const A = 1;
const B = groups.createGroup({ name: 'Group Bee', slug: 'bee' }).group.id;
const ge = createGuestEdit({ dbm: db });
const ADMIN = { kind: 'admin', memberId: null, ip: '1.2.3.4' };

const mkMember = (name, g) => db.insertMember({ name, phone: '05' + String(50000000 + Math.floor(Math.random() * 9999999)), groupId: g });
const mkGuest = (name, phone, date, g = A, extra = {}) => db.insertGuest({ name, phone, specialty: 'Дизайн', invitedBy: 'X', meetingDate: date, groupId: g, email: '', ...extra });
const row = id => db.getGuestById(id);
const adminMember = mkMember('Админ Тестовый', A);
const actor = { kind: 'admin', memberId: adminMember, ip: '1.2.3.4' };

test('the admin changes the name, phone and profession: saved, normalized, the journal says field / old -> new / who / when', () => {
  const id = mkGuest('Старое Имя', '0541110001', '07/12/26');
  const out = ge.edit(A, id, { name: ' Новое Имя ', phone: '054-111-0002', specialty: 'Юрист' }, actor);
  assert.equal(out.success, true, JSON.stringify(out)); assert.equal(out.changed, 3);
  const g = row(id);
  assert.equal(g.name, 'Новое Имя'); assert.equal(g.phone, '972541110002'); assert.equal(g.specialty, 'Юрист');
  const h = ge.list(A, id);
  assert.deepEqual(h.map(c => c.field).sort(), ['name', 'phone', 'specialty']);
  const ph = h.find(c => c.field === 'phone');
  assert.equal(ph.old_value, '972541110001'); assert.equal(ph.new_value, '972541110002');
  assert.equal(ph.by.kind, 'admin'); assert.equal(ph.by.name, 'Админ Тестовый'); assert.ok(ph.at);
  // nothing changed = nothing journaled
  assert.equal(ge.edit(A, id, { name: 'Новое Имя' }, actor).changed, 0);
  assert.equal(ge.list(A, id).length, 3);
});

test('e-mail, type and the inviter (a member of the group or "BNI") are editable; a stranger as inviter is refused', () => {
  const m = mkMember('Приглашающий Один', A), other = mkMember('Чужой Участник', B);
  const id = mkGuest('Гость Один', '0541110010', '07/12/26');
  assert.equal(ge.edit(A, id, { email: 'a@b.test', guest_type: 'sub', inviter: m }, actor).success, true);
  let g = row(id);
  assert.equal(g.email, 'a@b.test'); assert.equal(g.guest_type, 'sub'); assert.equal(g.invited_by_member_id, m); assert.equal(g.invitedBy, 'Приглашающий Один');
  assert.equal(ge.edit(A, id, { inviter: 'bni' }, actor).success, true);
  g = row(id); assert.equal(g.invited_by_member_id, null); assert.equal(g.invitedBy, 'BNI');
  assert.equal(ge.edit(A, id, { inviter: other }, actor).code_name, 'inviter_invalid');                // a member of another group
  assert.equal(ge.edit(A, id, { inviter: 999999 }, actor).code_name, 'inviter_invalid');
  assert.equal(ge.edit(A, id, { email: 'not-an-email' }, actor).code_name, 'email_invalid');
  assert.equal(ge.edit(A, id, { guest_type: 'vip' }, actor).code, 400);
  assert.equal(ge.edit(A, id, { name: '   ' }, actor).code_name, 'name_required');
});

test('the phone is optional (empty is fine), a wrong format is an error', () => {
  const id = mkGuest('Без Телефона Потом', '0541110020', '07/12/26');
  const out = ge.edit(A, id, { phone: '' }, actor);
  assert.equal(out.success, true); assert.equal(row(id).phone, ''); assert.equal(row(id).wa_enabled, 0);
  assert.equal(ge.edit(A, id, { phone: '12345' }, actor).code_name, 'phone_invalid');
  assert.equal(ge.edit(A, id, { phone: 'abc' }, actor).code_name, 'phone_invalid');
  assert.equal(ge.edit(A, id, { phone: '0541110021' }, actor).success, true);
  assert.equal(row(id).phone, '972541110021');
  // a guest without a phone can be saved with other fields while the phone stays empty
  const no = mkGuest('Совсем Без', '', '07/12/26');
  assert.equal(ge.edit(A, no, { name: 'Совсем Без Номера', phone: '' }, actor).success, true);
});

test('the same phone on another record of the SAME meeting date = a warning with the name, saved only on confirmation; another date is not a duplicate', () => {
  mkGuest('Уже Записан', '0541110030', '07/12/26');
  const id = mkGuest('Исправляемый', '0541110031', '07/12/26');
  const w = ge.edit(A, id, { phone: '0541110030' }, actor);
  assert.equal(w.code, 409); assert.equal(w.code_name, 'possible_duplicate'); assert.equal(w.who, 'Уже Записан'); assert.equal(w.warning, true);
  assert.equal(row(id).phone, '972541110031');                                                       // nothing saved
  assert.equal(ge.edit(A, id, { phone: '0541110030', confirm_duplicate: true }, actor).success, true);
  assert.equal(row(id).phone, '972541110030');
  const later = mkGuest('Другая Дата', '0541110032', '14/12/26');
  assert.equal(ge.edit(A, later, { phone: '0541110030' }, actor).success, true);                     // the same phone, another date: no warning
  // a record of ANOTHER group with the same phone and date is not a duplicate
  const b = mkGuest('Из Группы Б', '0541110033', '07/12/26', B);
  assert.equal(ge.edit(A, id, { phone: '0541110033' }, actor).success, true);
  assert.equal(row(b).phone, '972541110033');
});

test('other group = 404, a candidate\'s record is not edited here, an unknown guest = 404', () => {
  const id = mkGuest('Группа А', '0541110040', '07/12/26');
  assert.equal(ge.edit(B, id, { name: 'Взлом' }, actor).code, 404);
  assert.equal(row(id).name, 'Группа А');
  assert.equal(ge.edit(A, 'no-such-id', { name: 'x' }, actor).code, 404);
  assert.equal(ge.list(B, id).length, 0);
});

test('a phone change recounts the visit counter: the edited record and the other records of the old and the new phone', () => {
  const a1 = mkGuest('Визитёр', '0541110050', '07/12/26'), a2 = mkGuest('Визитёр', '0541110050', '14/12/26'), a3 = mkGuest('Другой Человек', '0541110051', '21/12/26');
  const asMap = o => new Map([o.guest, ...o.affected].map(x => [x.id, x.visitsAll]));
  // a3 is somebody else: his phone is corrected to the phone of the visitor -> he is the third visit of that phone, a1 and a2 are unchanged
  const out = ge.edit(A, a3, { phone: '0541110050' }, actor);
  assert.equal(out.success, true);
  assert.equal(out.guest.visitsAll, 3);
  assert.deepEqual([...asMap(out).entries()].sort().map(e => e[1]).sort(), [1, 2, 3]);
  // and back: his own number again -> the first visit of his own, the visitor has two
  const back = ge.edit(A, a3, { phone: '0541110051' }, actor);
  assert.equal(back.guest.visitsAll, 1);
  assert.equal(asMap(back).get(a2), 2); assert.equal(asMap(back).get(a1), 1);
  // the list (as GET /api/guests computes it) agrees
  const { computeVisitCounts } = require('../services/visitCounts');
  const counts = computeVisitCounts(db.getAllGuests(A));
  assert.equal(counts.get(a2).visitsAll, 2); assert.equal(counts.get(a3).visitsAll, 1);
});

test('the consent belongs to the phone: a new phone clears it (journaled), a change of other fields keeps it', () => {
  const id = mkGuest('С Согласием', '0541110060', '07/12/26', A, { consentAt: new Date().toISOString(), consentVersion: 'v1' });
  assert.equal(ge.edit(A, id, { specialty: 'Врач' }, actor).success, true);
  assert.ok(row(id).consent_at);
  assert.equal(ge.edit(A, id, { phone: '0541110061' }, actor).success, true);
  assert.equal(row(id).consent_at, null);
  assert.ok(ge.list(A, id).some(c => c.field === 'consent'));
});

// ─── BNI Connect letters never overwrite what an admin fixed ───────────

const TESTPHONE = '972509990000';
process.env.MAIL_INTAKE_TEST_PHONE = TESTPHONE;
const inviter = mkMember('Артур Для Писем', A);
db.db.prepare('UPDATE members SET name_he = ? WHERE id = ?').run('ארתור לבדיקה', inviter);
const sent = [];
const deps = {
  db, groups, resolver: makeResolver(['bniconnectglobal.com']), defaultGroupId: A,
  nextMeetingDate: () => '19/10/26', testPhone: () => TESTPHONE, isPast: () => false,
  sendSequence: async (gid, to, texts) => { sent.push({ gid, to, texts }); },
  buildNotice: g => `NOTICE:${g.guestName}`, buildInvite: g => `INVITE:${g.name}`, afterCreate: () => {},
};
let n = 0;
const GUEST = { name: 'Letter Guest', company: 'Test Ltd', profession: 'Дизайнер', phones: '0545551234 (נייד)', email: 'guest@example.test', type: 'אורח', date: '20/10/2026', groupName: 'BNI Synergy', invitedBy: 'ארתור לבדיקה' };
const letter = over => buildMail({ html: bniHtml({ ...GUEST, ...over }), messageId: `edit${++n}@test` });

test('a repeated BNI letter does not overwrite or duplicate the record that an admin corrected (phone, name, profession, e-mail)', async () => {
  db.db.prepare('UPDATE groups SET test_mode = 0, prefill_guest_form = 1 WHERE id = ?').run(A);
  const first = await intake.handleIncomingMail(await letter({}), deps);
  assert.equal(first.status, 'created', JSON.stringify(first));
  const id = first.guestId;
  assert.equal(row(id).source, 'bni_email');
  // the admin fixes the phone (the letter had a typo), the name, the profession and the e-mail
  assert.equal(ge.edit(A, id, { name: 'Исправленное Имя', phone: '0541110099', specialty: 'Архитектор', email: 'fixed@x.test' }, actor).success, true);
  const count = () => db.db.prepare("SELECT COUNT(*) c FROM guests WHERE source = 'bni_email'").get().c;
  const n0 = count();
  // the same letter again (a new message id): a duplicate, nothing is created, nothing is overwritten
  const second = await intake.handleIncomingMail(await letter({}), deps);
  assert.equal(second.status, 'duplicate', JSON.stringify(second));
  assert.equal(second.guestId, id);
  assert.equal(count(), n0);
  const g = row(id);
  assert.equal(g.name, 'Исправленное Имя'); assert.equal(g.phone, '972541110099'); assert.equal(g.specialty, 'Архитектор'); assert.equal(g.email, 'fixed@x.test');
  // a letter with the corrected number is a duplicate too; a different person on that date is still created
  assert.equal((await intake.handleIncomingMail(await letter({ phones: '0541110099' }), deps)).status, 'duplicate');
  assert.equal((await intake.handleIncomingMail(await letter({ name: 'Another Person', phones: '0546660000' }), deps)).status, 'created');
});
