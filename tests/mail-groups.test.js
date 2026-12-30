'use strict';

// BNI Connect letters -> group by the NAME in the letter + inviter from THAT group (task 17d).
// All letters are SYNTHETIC (see helpers/mail.js); the sentence naming the group has the structure of real letters.
// Needs better-sqlite3 (run where it is built, e.g. the server).
const os = require('os');
const fs = require('fs');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-groups-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(tmp, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../services/db');
const { createGroups } = require('../services/groups');
const intake = require('../services/mailIntake');
const mg = require('../services/mailGroup');
const { makeResolver, buildMail, bniHtml } = require('./helpers/mail');

const groups = createGroups(db, { log: () => {} });
const A = 1;                                        // group 1: active, name from the migration
const mk = (name, slug, mail_names, status = 'active') => {
  const g = groups.createGroup({ name, slug }).group;
  groups.updateGroup(g.id, { mail_names });
  groups.setStatus(g.id, status);
  return g.id;
};
const B = mk('Beta Group', 'beta', 'קבוצת בטא, Beta Group');
const C = mk('Gamma Group', 'gamma', 'Gamma Group', 'setup');          // not activated
const D1 = mk('Twin One', 'twin1', 'Twin Name');
const D2 = mk('Twin Two', 'twin2', 'twin   name');                    // the same name after normalisation

db.db.prepare('UPDATE groups SET prefill_guest_form = 1').run();                // "use the data of the letter" is on
const member = (name, name_he, phone, groupId) => db.insertMember({ name, name_he, phone, groupId });
member('Артур Блаер', 'עו"ד ארתור בלאייר', '0501110001', A);
const ART = db.db.prepare("SELECT * FROM members WHERE name = 'Артур Блаер' AND group_id = ?").get(A);
member('Борис Бета', 'בוריס בטא', '0501110002', B);
member('Тед Твин', 'טד טווין', '0501110003', D1);
const LONELY = { A: ART.name_he, B: 'בוריס בטא' };

const TESTPHONE = '972509990000';
process.env.MAIL_INTAKE_TEST_PHONE = TESTPHONE;
const sent = [];
const deps = {
  db, groups, resolver: makeResolver(['bniconnectglobal.com']), defaultGroupId: A,
  nextMeetingDate: () => '19/10/26',
  testPhone: () => process.env.MAIL_INTAKE_TEST_PHONE,
  isPast: d => d === '01/01/20',
  sendSequence: async (gid, to, texts) => { sent.push({ gid, to, texts }); },
  buildNotice: g => `NOTICE:${g.memberName}:${g.guestName}:${g.meetingDate}`,
  buildInvite: g => `INVITE:${g.name}:${g.meetingDate}:${g.token}`,
  afterCreate: () => {},
};
const run = raw => intake.handleIncomingMail(raw, deps);
let n = 0;
const GUEST = { name: 'Test   Guest', company: 'Test Ltd', profession: 'Дизайнер', phones: '0545551234 (נייד)', email: 'guest@example.test', type: 'אורח', date: '20/10/2026' };
const letter = over => buildMail({ html: bniHtml({ ...GUEST, ...over }), messageId: `m${++n}@test` });
const guests = () => db.db.prepare("SELECT * FROM guests WHERE source = 'bni_email'").all();
const queue = () => db.db.prepare("SELECT * FROM mail_intake WHERE status = 'needs_review'").all();

// ─── Step 0: does the parser find the group name in the letter? ───────────────

test('step 0: the parser finds the group name (and guest data) in the sentence of the letter', () => {
  const html = bniHtml({ ...GUEST, invitedBy: LONELY.A, groupName: 'סינרגיה Synergy' });
  const f = intake.parseBniHtml(html);
  assert.equal(f.groupName, 'סינרגיה Synergy');                 // as in real letters: Hebrew name + Latin name
  assert.equal(f.name, 'Test Guest');
  assert.equal(f.profession, 'Дизайнер');
  assert.equal(f.phones, '0545551234 (נייד)');
  assert.equal(f.email, 'guest@example.test');
  assert.deepEqual(f.meetingDates, ['20/10/26']);
  assert.equal(intake.parseBniHtml(bniHtml({ ...GUEST, invitedBy: LONELY.A })).groupName, '');   // old format: no name
});

// ─── Name comparison ──────────────────────────────────────────────────────────

test('group names compare the same in Hebrew and Latin: quotes, spaces, dashes, niqqud, case, the word BNI', () => {
  assert.equal(mg.normalizeGroupName('  BNI  Synergy '), 'synergy');
  assert.equal(mg.normalizeGroupName('סִינֶרְגִיָה'), mg.normalizeGroupName('סינרגיה'));          // niqqud
  assert.equal(mg.normalizeGroupName('קבוצת "בטא"'), mg.normalizeGroupName('קבוצת ״בטא״'));       // straight vs Hebrew quotes
  assert.equal(mg.normalizeGroupName("Beta’s  Group"), mg.normalizeGroupName("beta's group"));   // apostrophes, case, spaces
  assert.equal(mg.normalizeGroupName('Beta-Group'), mg.normalizeGroupName('Beta   group'));      // dash = space
  const g = { mail_names: 'סינרגיה, Synergy' };
  assert.equal(mg.resolveGroup('סינרגיה Synergy', [{ id: 1, ...g }]).status, 'found');           // "<Hebrew> <Latin>" matches either variant
  assert.equal(mg.resolveGroup('SYNERGY', [{ id: 1, ...g }]).status, 'found');
  assert.equal(mg.resolveGroup('סִינֶרְגִיָה', [{ id: 1, ...g }]).status, 'found');
  assert.equal(mg.resolveGroup('Other', [{ id: 1, ...g }]).status, 'none');
});

// ─── Routing ──────────────────────────────────────────────────────────────────

test('letter of group A with an inviter from A -> guest in A, tied to the inviter, TWO messages to the inviter, nothing to the guest', async () => {
  db.db.prepare('UPDATE groups SET test_mode = 0 WHERE id = ?').run(A);
  const out = await run(await letter({ groupName: 'BNI Synergy', invitedBy: LONELY.A }));
  assert.equal(out.status, 'created');
  const g = db.getGuestById(out.guestId);
  assert.equal(g.group_id, A);
  assert.equal(g.invited_by_member_id, db.db.prepare("SELECT id FROM members WHERE name = 'Артур Блаер'").get().id);
  assert.equal(g.name, 'Test Guest'); assert.equal(g.phone, '972545551234'); assert.equal(g.specialty, 'Дизайнер'); assert.equal(g.email, 'guest@example.test');
  assert.equal(g.meetingDate, '20/10/26');
  assert.equal(g.consent_at, null);                              // a letter is not consent
  assert.ok(g.prefill_token && g.prefill_token.length >= 16);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ART.phone);                      // the inviter's phone from the member card
  assert.equal(sent[0].gid, A);                                  // via the group's own session
  assert.deepEqual(sent[0].texts, ['NOTICE:Артур:Test Guest:20/10/26', `INVITE:Test Guest:20/10/26:${g.prefill_token}`]);   // 1 notice, 2 forwardable
  assert.ok(!sent.some(s => s.to === '972545551234'));           // never the guest
});

test('test_mode=1: both messages go to the test phone with a service line; test_mode=0 was the real recipient (above)', async () => {
  db.db.prepare('UPDATE groups SET test_mode = 1 WHERE id = ?').run(A);
  const out = await run(await letter({ groupName: 'BNI Synergy', invitedBy: LONELY.A, name: 'Second Guest', phones: '0545551299' }));
  assert.equal(out.status, 'created_test');
  const s = sent.at(-1);
  assert.equal(s.to, TESTPHONE);
  assert.equal(s.texts.length, 2);
  for (const t of s.texts) assert.match(t, new RegExp('^🧪 ТЕСТ → участник Артур, ' + ART.phone + ' \\| Гость \\| Пригласил: Артур Блаер\\n'));
  assert.match(s.texts[0], /\nNOTICE:/); assert.match(s.texts[1], /\nINVITE:/);
  db.db.prepare('UPDATE groups SET test_mode = 0 WHERE id = ?').run(A);
});

test('letter of group B naming an inviter who is a member of A only -> queue, no guest', async () => {
  const before = guests().length;
  const out = await run(await letter({ groupName: 'Beta Group', invitedBy: LONELY.A, name: 'Cross Guest', phones: '0545551300' }));
  assert.equal(out.status, 'needs_review');
  assert.equal(out.reason, 'inviter_other_group');
  assert.equal(guests().length, before);
  const row = queue().at(-1);
  assert.equal(row.reason, 'inviter_other_group');
  assert.equal(JSON.parse(row.parsed_json).groupName, 'Beta Group');
});

test('inviter unknown everywhere -> queue; the same name that exists in B only -> guest in B (never A)', async () => {
  assert.equal((await run(await letter({ groupName: 'Beta Group', invitedBy: 'מישהו אחר', name: 'Nobody Guest', phones: '0545551301' }))).reason, 'inviter_not_found');
  const ok = await run(await letter({ groupName: 'קבוצת בטא', invitedBy: LONELY.B, name: 'Beta Guest', phones: '0545551302' }));
  assert.equal(ok.status, 'created');
  assert.equal(db.getGuestById(ok.guestId).group_id, B);                 // Hebrew name variant
  assert.equal(sent.at(-1).gid, B);
});

test('ambiguous group name (two groups share it) -> queue, no guest', async () => {
  const before = guests().length;
  const out = await run(await letter({ groupName: 'Twin Name', invitedBy: 'טד טווין', name: 'Twin Guest', phones: '0545551303' }));
  assert.equal(out.status, 'needs_review'); assert.equal(out.reason, 'group_ambiguous');
  assert.equal(guests().length, before);
});

test('unknown group name -> queue; it is NOT assigned to group 1 even though the inviter exists there', async () => {
  const out = await run(await letter({ groupName: 'Some Other Group', invitedBy: LONELY.A, name: 'Stray Guest', phones: '0545551304' }));
  assert.equal(out.status, 'needs_review'); assert.equal(out.reason, 'group_not_found');
  assert.ok(!guests().some(g => g.name === 'Stray Guest'));
});

test('group found but not activated -> queue with its own reason', async () => {
  member('Гамма Член', 'גמא חבר', '0501110004', C);
  const out = await run(await letter({ groupName: 'Gamma Group', invitedBy: 'גמא חבר', name: 'Gamma Guest', phones: '0545551305' }));
  assert.equal(out.status, 'needs_review'); assert.equal(out.reason, 'group_inactive');
  assert.ok(!guests().some(g => g.name === 'Gamma Guest'));
});

test('a letter with no group name at all (old format) -> group 1, noted in the log', async () => {
  const logs = []; const w = console.warn; console.warn = (...a) => logs.push(a.join(' '));
  try {
    const out = await run(await letter({ invitedBy: LONELY.A, name: 'Legacy Guest', phones: '0545551306' }));
    assert.equal(out.status, 'created');
    assert.equal(db.getGuestById(out.guestId).group_id, A);
  } finally { console.warn = w; }
  assert.ok(logs.some(l => /old letter format/.test(l)), logs.join('\n'));
});

test('one phone in two groups = two guest records, one per group', async () => {
  const a = await run(await letter({ groupName: 'BNI Synergy', invitedBy: LONELY.A, name: 'Dual Guest', phones: '0545557777', date: '27/10/2026' }));
  const b = await run(await letter({ groupName: 'Beta Group', invitedBy: LONELY.B, name: 'Dual Guest', phones: '0545557777', date: '27/10/2026' }));
  assert.equal(a.status, 'created'); assert.equal(b.status, 'created');
  const rows = db.db.prepare("SELECT group_id FROM guests WHERE phone = '972545557777' ORDER BY group_id").all();
  assert.deepEqual(rows.map(r => r.group_id), [A, B]);
});

test('a repeated letter for the same guest creates nothing and sends nothing', async () => {
  const n0 = sent.length, g0 = guests().length;
  const out = await run(await letter({ groupName: 'BNI Synergy', invitedBy: LONELY.A, name: 'Test   Guest' }));
  assert.equal(out.status, 'duplicate');
  assert.equal(sent.length, n0); assert.equal(guests().length, g0);
});

test('queue: the owner picks group + inviter, the guest is created in THAT group and the inviter gets two messages', async () => {
  const row = queue().find(r => JSON.parse(r.parsed_json).name === 'Cross Guest');
  const p = JSON.parse(row.parsed_json);
  const f = { name: p.name, phones: p.phones, profession: p.profession, company: p.company, email: p.email, type: p.type, meetingDates: p.meetingDates, groupName: p.groupName, invitedBy: p.invitedByRaw };
  const bGroup = groups.getGroup(B);
  const beta = db.getActiveMembers(B)[0];
  const n0 = sent.length;
  const out = await intake.createGuestAndNotify(f, { group: bGroup, inviter: beta }, deps);
  assert.equal(out.status, 'created');
  assert.equal(db.getGuestById(out.guestId).group_id, B);
  assert.equal(db.getGuestById(out.guestId).invited_by_member_id, beta.id);
  assert.equal(sent.length, n0 + 1);
  assert.equal(sent.at(-1).texts.length, 2);
});

test('past meeting date: nothing is created or sent', async () => {
  const n0 = sent.length;
  const out = await run(await letter({ groupName: 'BNI Synergy', invitedBy: LONELY.A, name: 'Past Guest', phones: '0545551310', date: '01/01/2020' }));
  assert.equal(out.status, 'skipped_past'); assert.equal(sent.length, n0);
});

test('"use the data of the letter" off: the letter is ignored - no guest, no messages, not in the review queue (also when the inviter is unknown)', async () => {
  const g0 = guests().length, q0 = queue().length, n0 = sent.length;
  db.db.prepare('UPDATE groups SET prefill_guest_form = 0 WHERE id = ?').run(A);
  try {
    for (const over of [{ invitedBy: LONELY.A, name: 'Off Guest', phones: '0545551320' }, { invitedBy: 'לא קיים', name: 'Off Unknown', phones: '0545551321' }]) {
      const out = await run(await letter({ groupName: 'BNI Synergy', ...over }));
      assert.equal(out.status, 'data_off', JSON.stringify(out));
    }
    assert.equal(guests().length, g0); assert.equal(queue().length, q0); assert.equal(sent.length, n0);
  } finally { db.db.prepare('UPDATE groups SET prefill_guest_form = 1 WHERE id = ?').run(A); }
});

test('forged / foreign mail: nothing created', async () => {
  const g0 = guests().length, q0 = queue().length;
  const forged = await run(await buildMail({ html: bniHtml({ ...GUEST, groupName: 'BNI Synergy', invitedBy: LONELY.A }), messageId: 'x1@test', sign: false }));
  assert.equal(forged.status, 'rejected');
  assert.equal(guests().length, g0); assert.equal(queue().length, q0);
});

// ─── Members must have a phone ────────────────────────────────────────────────

test('a member without a phone cannot be created or updated (by hand, by import, or by SQL)', () => {
  assert.throws(() => db.insertMember({ name: 'No Phone', phone: '', groupId: A }), /phone is required/);
  assert.throws(() => db.insertMember({ name: 'No Phone 2', groupId: A }), /phone is required/);
  const id = member('Has Phone', 'יש טלפון', '0501110099', A);
  assert.throws(() => db.updateMember(id, { phone: '' }), /phone is required/);
  assert.throws(() => db.updateMemberProfile(id, { phone: '   ' }), /phone is required/);
  assert.throws(() => db.db.prepare("INSERT INTO members (name, phone, createdAt, group_id) VALUES ('Raw', '', 'x', 1)").run(), /phone is required/);   // the trigger guards every writer
  assert.throws(() => db.db.prepare("UPDATE members SET phone = '' WHERE id = ?").run(id), /phone is required/);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
