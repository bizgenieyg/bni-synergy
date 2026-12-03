'use strict';

// Login, roles, passwords (task 18): ONE password for the group (role "member": reads everything, edits the members' catalog)
// and PERSONAL passwords of admins (role "admin": everything in the group). Journal of the catalog changes with revert.
// Part 1 runs the modules in process (needs better-sqlite3: run on the server); part 2 runs the real server against a fake WAHA.
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'memauth-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');
const PEPPER = 'test-pepper';

const test = require('node:test');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const dbm = require('../services/db');
const pw = require('../services/passwords');
const { createGroups } = require('../services/groups');
const { createMemberAuth } = require('../services/memberAuth');
const { createPasswordMailer } = require('../services/passwordMailer');
const { createMemberChanges } = require('../services/memberChanges');
const groups = createGroups(dbm, { log: () => {} });
const mauth = createMemberAuth(dbm, PEPPER);
const changes = createMemberChanges(dbm);

let phoneSeq = 500100000;
const newGroup = (slug, extra = {}) => groups.createGroup({ name: `Group ${slug}`, slug, language: extra.language || 'he' }).group;
const newMember = (g, name, extra = {}) => {
  const id = dbm.insertMember({ name, name_he: extra.name_he || '', phone: '0' + (phoneSeq++), groupId: g.id });
  return dbm.getMemberById(id);
};
const adminPos = g => dbm.db.prepare('SELECT id FROM positions WHERE group_id = ? AND grants_admin = 1 ORDER BY id').get(g.id);
const plainPos = g => dbm.db.prepare('SELECT id FROM positions WHERE group_id = ? AND grants_admin = 0 ORDER BY id').get(g.id);
const giveAdmin = (g, m) => groups.setMemberPositions(m.id, [{ position_id: adminPos(g).id, is_head: 0 }]);
const dropPositions = m => groups.setMemberPositions(m.id, []);
const newAdmin = (g, name) => { const m = newMember(g, name); giveAdmin(g, m); return m; };
const rowOf = id => dbm.db.prepare('SELECT * FROM members WHERE id = ?').get(id);
const withGroupPassword = (g, p) => { const password = p || mauth.generateGroup(g); mauth.setGroupPassword(g.id, password); return password; };

// ─── 1. Generation ───────────────────────────────────────────────────────────────────────────────────────

test('initials: Russian and Hebrew names become 2 Latin letters, XX when it fails', () => {
  assert.equal(pw.initialsOf('Юрий Гринберг'), 'YG');
  assert.equal(pw.initialsOf('Дмитрий Щукин'), 'DS');
  assert.equal(pw.initialsOf('יוסי כהן'), 'YK');
  assert.equal(pw.initialsOf('שרה לוי'), 'SL');
  assert.equal(pw.initialsOf('John Smith'), 'JS');
  assert.equal(pw.initialsOf('Ъ Ь'), 'XX');
  assert.equal(pw.initialsOf('1234 5678'), 'XX');
  assert.equal(pw.initialsOf(''), 'XX');
  assert.equal(pw.initialsOf('Ъ Ь', 'דני לוי'), 'DL');          // the Hebrew name is the fallback
});

test('personal password of an admin: format AA999999, never taken, repeats on collision; unique inside a group', () => {
  for (let i = 0; i < 300; i++) assert.match(pw.randomPassword('YG'), /^[A-Z]{2}\d{6}$/);
  const seen = ['YG111111', 'YG222222'];
  const queue = ['YG111111', 'YG222222', 'YG222222', 'YG333333'];
  const got = pw.generateUnique({ name: 'Юрий Гринберг' }, p => seen.includes(p), { random: () => queue.shift() });
  assert.equal(got, 'YG333333');                                    // two taken ones were skipped
  assert.throws(() => pw.generateUnique({ name: 'A B' }, () => true, { random: () => 'AB000000', maxTries: 5 }));
  const g = newGroup('uniq');
  const ms = Array.from({ length: 40 }, (_, i) => newMember(g, `Yuri Green${i}`));
  const all = new Set();
  for (const m of ms) { const p = mauth.generate(m); assert.equal(mauth.taken(g.id, p), false); mauth.setPassword(m.id, p, { sent: true }); all.add(p); }
  assert.equal(all.size, ms.length);
});

test('password of the group: format Name1234 from the slug; never equal to a taken password; a personal one cannot equal it', () => {
  assert.equal(pw.groupNameOf('agamim'), 'Agamim');
  assert.equal(pw.groupNameOf('bni-agamim'), 'Bniagamim');
  assert.equal(pw.groupNameOf('synergy'), 'Synergy');
  assert.equal(pw.groupNameOf('---'), 'Group');
  for (let i = 0; i < 200; i++) assert.match(pw.randomGroupPassword('agamim'), /^Agamim\d{4}$/);
  const g = newGroup('agamim');
  const p = mauth.generateGroup(g);
  assert.match(p, /^Agamim\d{4}$/);
  // a taken one is skipped
  const queue = ['Agamim1111', 'Agamim1111', 'Agamim2222'];
  mauth.setGroupPassword(g.id, 'Agamim1111');
  assert.equal(pw.generateGroupPassword('agamim', x => mauth.taken(g.id, x), { random: () => queue.shift() }), 'Agamim2222');
  // the group password and a personal password of the same group are never the same string
  const a = newAdmin(g, 'Eli Cohen');
  assert.throws(() => mauth.setPassword(a.id, 'Agamim1111'), /differ from the group password/);
  assert.throws(() => mauth.setNextPassword(a.id, 'agamim 1111'), /differ from the group password/);
  mauth.setPassword(a.id, 'EC123456', { sent: true });
  assert.throws(() => mauth.setGroupPassword(g.id, 'EC123456'), /differ from the personal passwords/);
  assert.equal(mauth.taken(g.id, 'EC123456'), true); assert.equal(mauth.taken(g.id, 'Agamim1111'), true);
  // another group may have the same string (the lookup is per group)
  const g2 = newGroup('agamim2'); withGroupPassword(g2, 'Agamim1111');
  assert.equal(mauth.login(g2.id, 'Agamim1111').kind, 'group');
});

test('storage: no plain password in the DB except the encrypted group password; hash verifies; a stranger key cannot read it', () => {
  const g1 = newGroup('store-a'), g2 = newGroup('store-b');
  const m1 = newAdmin(g1, 'Yuri Green'), m2 = newAdmin(g2, 'Yosef Green');
  const p = 'YG482193';
  mauth.setPassword(m1.id, p, { sent: true });
  const row = rowOf(m1.id);
  for (const [k, v] of Object.entries(row)) assert.ok(!String(v).toUpperCase().includes(p), `column ${k} holds the password`);
  assert.match(row.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(pw.verifyPassword(p, row.password_hash) && pw.verifyPassword('yg 482193', row.password_hash));
  assert.ok(!pw.verifyPassword('YG482194', row.password_hash));
  assert.notEqual(pw.lookupOf(PEPPER, g1.id, p), pw.lookupOf(PEPPER, g2.id, p));
  assert.notEqual(pw.lookupOf('other-pepper', g1.id, p), pw.lookupOf(PEPPER, g1.id, p));
  mauth.setPassword(m2.id, p, { sent: true });
  assert.notEqual(rowOf(m2.id).password_hash, row.password_hash);   // salt per record
  const m3 = newMember(g1, 'Yoram Green');
  assert.throws(() => dbm.db.prepare('UPDATE members SET password_lookup = ? WHERE id = ?').run(row.password_lookup, m3.id), /UNIQUE/);
  // the group password: only the lookup and the encrypted value are stored
  const gp = withGroupPassword(g1, 'Storea4821');
  const grow = dbm.db.prepare('SELECT * FROM groups WHERE id = ?').get(g1.id);
  for (const [k, v] of Object.entries(grow)) assert.ok(!String(v).toUpperCase().includes(gp.toUpperCase()), `groups.${k} holds the group password`);
  assert.match(grow.group_password_enc, /^gcm1\$[0-9a-f]{24}\$[0-9a-f]{32}\$[0-9a-f]+$/);
  assert.equal(mauth.revealGroupPassword(g1.id), gp);
  assert.equal(pw.decryptSecret('another-key', grow.group_password_enc), null);
  assert.equal(pw.decryptSecret(PEPPER, grow.group_password_enc.slice(0, -2) + '00'), null);       // tampered
  withGroupPassword(g1, 'Storea4821');
  assert.notEqual(dbm.db.prepare('SELECT group_password_enc e FROM groups WHERE id = ?').get(g1.id).e, grow.group_password_enc);   // fresh IV
  assert.throws(() => createMemberAuth(dbm, ''), /PASSWORD_PEPPER is required/);
  // one secret, separate keys: HKDF-SHA256 with its own `info` per purpose; the key is a pure function of the pepper (nothing else to configure)
  assert.notDeepEqual(pw.deriveKey(PEPPER, 'password-lookup'), pw.deriveKey(PEPPER, 'group-password-enc'));
  assert.deepEqual(pw.deriveKey(PEPPER, 'group-password-enc'), Buffer.from(require('crypto').hkdfSync('sha256', PEPPER, Buffer.alloc(0), 'group-password-enc', 32)));
  assert.notDeepEqual(pw.deriveKey('other-pepper', 'group-password-enc'), pw.deriveKey(PEPPER, 'group-password-enc'));
});

test('login: the group password gives a member (no person), a personal password an admin; wrong group, wrong case of nothing else', () => {
  const g1 = newGroup('log-a'), g2 = newGroup('log-b');
  const gpA = withGroupPassword(g1, 'Loga1234'); withGroupPassword(g2, 'Logb5678');
  const adminA = newAdmin(g1, 'Dan Levi A'); const plain = newMember(g1, 'Plain Person');
  mauth.setPassword(adminA.id, 'DL111111', { sent: true });
  mauth.setPassword(plain.id, 'PP222222', { sent: true });          // a stale personal password of a NON-admin
  assert.equal(mauth.login(g1.id, gpA).kind, 'group');
  assert.equal(mauth.login(g1.id, ' loga 1234 ').kind, 'group');    // case and spaces do not matter
  const adm = mauth.login(g1.id, 'DL111111');
  assert.equal(adm.kind, 'admin'); assert.equal(adm.member.id, adminA.id);
  assert.ok(rowOf(adminA.id).last_login_at);
  assert.equal(mauth.login(g1.id, 'PP222222'), null);               // a personal password works only for an admin
  assert.equal(mauth.login(g1.id, 'Logb5678'), null);               // the password of another group
  assert.equal(mauth.login(g2.id, 'Loga1234'), null);
  assert.equal(mauth.login(g2.id, 'DL111111'), null);
  assert.equal(mauth.login(g1.id, 'Loga1235'), null);
  assert.equal(mauth.login(g1.id, ''), null);
  assert.equal(mauth.login(g1.id, 'password'), null);
  dbm.setMemberActive(adminA.id, 0);
  assert.equal(mauth.login(g1.id, 'DL111111'), null);
  assert.equal(rowOf(adminA.id).password_hash, null);               // no stale secret
  // sign-ins with the group password are counted (without any name)
  const c = mauth.groupLoginCounts(g1.id);
  assert.equal(c.days7, 2); assert.equal(c.days30, 2);
  dbm.db.prepare("UPDATE group_password_logins SET at = ? WHERE id = (SELECT MIN(id) FROM group_password_logins WHERE group_id = ?)").run(new Date(Date.now() - 20 * 86400_000).toISOString(), g1.id);
  const c2 = mauth.groupLoginCounts(g1.id);
  assert.equal(c2.days7, 1); assert.equal(c2.days30, 2);
});

test('sessions: group token = role member without a person; changing the group password ends it; an admin who lost the position is out', () => {
  const g = newGroup('sess');
  withGroupPassword(g, 'Sess1111');
  const tok = mauth.issueGroupToken(g.id);
  const r = mauth.resolveToken(tok);
  assert.equal(r.role, 'member'); assert.equal(r.memberId, null); assert.equal(r.groupId, g.id);
  assert.equal(mauth.resolveToken(tok.slice(0, -2) + 'xx'), null);
  assert.equal(pw.verifyGroupSession('another', tok), null);
  assert.equal(pw.verifyGroupSession(PEPPER, pw.signGroupSession(PEPPER, { groupId: g.id, version: 1 }, { now: () => Date.now() - 31 * 86400_000 })), null);
  // the group password is changed: the old password and the old session are dead at once
  withGroupPassword(g, 'Sess2222');
  assert.equal(mauth.login(g.id, 'Sess1111'), null);
  assert.equal(mauth.resolveToken(tok), null);
  assert.equal(mauth.login(g.id, 'Sess2222').kind, 'group');
  assert.equal(mauth.resolveToken(mauth.issueGroupToken(g.id)).role, 'member');
  // a session of another group id inside the token cannot be forged: the signature covers it
  const forged = pw.signGroupSession('wrong-pepper', { groupId: g.id, version: mauth.groupVersion(g.id) });
  assert.equal(mauth.resolveToken(forged), null);
  // personal session: role is read from the positions on every call
  const m = newAdmin(g, 'Role Man');
  mauth.setPassword(m.id, 'RM123456', { sent: true });
  const ptok = mauth.issueToken(mauth.login(g.id, 'RM123456').member);
  assert.equal(mauth.resolveToken(ptok).role, 'admin'); assert.equal(mauth.resolveToken(ptok).memberId, m.id);
  groups.setMemberPositions(m.id, [{ position_id: plainPos(g).id, is_head: 0 }]);
  assert.equal(mauth.resolveToken(ptok), null);                      // the position is taken away: the personal session is over
  assert.equal(mauth.login(g.id, 'RM123456'), null);                 // and the personal password does not work
  giveAdmin(g, m);
  assert.equal(mauth.resolveToken(ptok).role, 'admin');              // the same token works again once he is an admin
  assert.equal(pw.verifySession(PEPPER, pw.signSession(PEPPER, { memberId: m.id, groupId: g.id }, { now: () => Date.now() - 31 * 86400 * 1000 })), null);
  assert.ok(pw.verifySession(PEPPER, pw.signSession(PEPPER, { memberId: m.id, groupId: g.id }, { now: () => Date.now() - 29 * 86400 * 1000 })));
  dbm.setMemberActive(m.id, 0);
  assert.equal(mauth.resolveToken(ptok), null);
});

// ─── 2. Sending passwords ────────────────────────────────────────────────────────────────────────────────

function mailerFor(g, over = {}) {
  const sent = [], sleeps = [], logs = [];
  const state = { status: 'WORKING', failFor: new Set() };
  const wa = () => ({
    getSessionStatus: async () => state.status,
    sendMessage: async (phone, text) => { if (state.failFor.has(phone)) throw new Error('boom'); sent.push({ phone, text }); return {}; },
  });
  const log = { log: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) };
  const mailer = createPasswordMailer({
    dbm, groups, mauth, wa, baseUrl: 'https://example.test', log,
    sleep: async ms => { sleeps.push(ms); }, rand: (lo, hi) => hi, ...over,
  });
  return { mailer, sent, sleeps, logs, state };
}
const activate = g => dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(g.id);
const finish = async (mailer, gid) => { await mailer.jobs.get(gid).promise; return mailer.jobs.get(gid); };
const personalIn = text => /\b[A-Z]{2}\d{6}\b/.exec(text)[0];
const phoneKey = p => dbm.normalizePhone(p);
const sentOf = (sent, m) => sent.filter(s => phoneKey(s.phone) === phoneKey(m.phone));

test('activation of a group: only its ADMINS get a personal password; batches of 10, 10-50 s between messages, 5-10 min between batches; no duplicates on a rerun', async () => {
  const g = newGroup('roll'); withGroupPassword(g);
  const admins = Array.from({ length: 25 }, (_, i) => newAdmin(g, `Admin Number${i}`));
  const plain = Array.from({ length: 4 }, (_, i) => newMember(g, `Plain Number${i}`));
  const { mailer, sent, sleeps, logs } = mailerFor(g);
  assert.equal((await mailer.welcome(g.id)).nothing, true); assert.equal(sent.length, 0);        // a group in setup: nothing goes out
  activate(g);
  const r = await mailer.welcome(g.id);
  assert.equal(r.started, true);
  assert.equal(r.job.total, 25); assert.equal(r.job.batches, 3);
  const job = await finish(mailer, g.id);
  assert.equal(job.state, 'done'); assert.equal(job.sent, 25); assert.equal(job.kind, 'welcome');
  assert.equal(sent.length, 25);
  for (const m of plain) assert.equal(sentOf(sent, m).length, 0, 'a plain member gets no personal password');
  assert.equal(sleeps.length, 24);
  sleeps.forEach((ms, i) => {
    if ((i + 1) % 10 === 0) assert.ok(ms >= 300_000 && ms <= 600_000, `pause ${i}: ${ms}`);
    else assert.ok(ms >= 10_000 && ms <= 50_000, `pause ${i}: ${ms}`);
  });
  assert.equal(sleeps.filter(ms => ms >= 300_000).length, 2);
  const first = sent[0].text;
  assert.match(first, /https:\/\/example\.test\/login\?group=roll/);
  assert.ok(first.includes(g.name)); assert.match(first, /אתה מנהל הקבוצה/); assert.match(first, /התנתק מהמערכת והיכנס מחדש/);
  for (const s of sent) {
    const p = personalIn(s.text);
    const out = mauth.login(g.id, p);
    assert.equal(out.kind, 'admin', 'the sent password does not log in');
    assert.ok(rowOf(out.member.id).password_sent_at);
    assert.ok(!logs.join('\n').includes(p), 'a password in the log');
  }
  sent.length = 0;
  const again = await mailer.welcome(g.id);
  assert.equal(again.nothing, true); assert.equal(sent.length, 0);
  const st = mailer.status(g.id);
  assert.equal(st.pending, 0); assert.equal(st.admins, 25); assert.equal(st.with_password, 25); assert.equal(st.logged_in, 25);
  void admins;
});

test('first password without a WORKING WhatsApp or with a failing number: nothing is stored, a warning for the admins, nothing is retried by itself; 3 failures in a row stop a batch', async () => {
  const g = newGroup('roll2'); activate(g); const ms = Array.from({ length: 5 }, (_, i) => newAdmin(g, `Retry Man${i}`));
  const { mailer, sent, state, logs } = mailerFor(g);
  state.status = 'SCAN_QR_CODE';
  const no = await mailer.welcome(g.id, ms[0].id);
  assert.equal(no.error, 'whatsapp_not_working'); assert.equal(no.status, 'SCAN_QR_CODE'); assert.equal(sent.length, 0);
  assert.equal(mailer.status(g.id).with_password, 0);
  assert.ok(logs.some(l => /WhatsApp is SCAN_QR_CODE/.test(l)), 'a warning is logged');
  assert.ok(mailer.status(g.id).warnings.some(w => /SCAN_QR_CODE/.test(w.reason)), 'the admins see it');
  state.status = 'WORKING'; state.failFor.add(ms[2].phone);
  assert.equal((await mailer.welcome(g.id, ms[2].id)).error, 'send_failed');
  assert.equal(rowOf(ms[2].id).password_hash, null);               // a failed send leaves no password behind
  assert.ok(mailer.status(g.id).warnings.some(w => w.reason.includes(`member ${ms[2].id}`)));
  assert.equal(sent.length, 0);
  const g2 = newGroup('roll3'); activate(g2); const m2 = Array.from({ length: 6 }, (_, i) => newAdmin(g2, `Down Man${i}`));
  const b = mailerFor(g2); m2.forEach(m => b.state.failFor.add(m.phone));
  await b.mailer.welcome(g2.id); const j3 = await finish(b.mailer, g2.id);
  assert.equal(j3.state, 'aborted'); assert.equal(j3.failed, 3);
});

test('one admin: a new personal password replaces the old one; a plain member has none; passwords ignore test_mode', async () => {
  const g = newGroup('roll4'); activate(g); const m = newAdmin(g, 'Test Man'); const plain = newMember(g, 'Plain Man');
  dbm.db.prepare('UPDATE groups SET test_mode = 1 WHERE id = ?').run(g.id);
  const { mailer, sent, state } = mailerFor(g);
  await mailer.welcome(g.id); await finish(mailer, g.id);
  assert.equal(sent.length, 1); assert.equal(sent[0].phone, m.phone); assert.doesNotMatch(sent[0].text, /\[בדיקה\]/);   // test_mode=1: still the real phone, no test marker
  const old = personalIn(sent[0].text);
  assert.equal(mauth.login(g.id, old).kind, 'admin');
  assert.equal((await mailer.sendNew(g.id, m.id)).success, true);
  const fresh = personalIn(sent[1].text);
  assert.equal(sent[1].phone, m.phone); assert.notEqual(fresh, old);
  assert.equal(mauth.login(g.id, old), null); assert.equal(mauth.login(g.id, fresh).kind, 'admin');
  assert.equal((await mailer.sendNew(g.id, plain.id)).code, 400);   // not an admin: no personal password
  state.status = 'STOPPED';
  assert.equal((await mailer.sendNew(g.id, m.id)).error, 'whatsapp_not_working');
  const other = newMember(newGroup('roll5'), 'Other Man');
  assert.equal((await mailer.sendNew(g.id, other.id)).code, 404);
});

test('group password to everybody: admins get the same standard text as everybody; batches, pauses, no duplicates', async () => {
  const g = newGroup('bcast'); const gp = withGroupPassword(g);
  const admin = newAdmin(g, 'Head Man');
  const ms = Array.from({ length: 22 }, (_, i) => newMember(g, `Plain Member${i}`));
  const { mailer, sent, sleeps, logs, state } = mailerFor(g);
  state.status = 'SCAN_QR_CODE';
  assert.equal((await mailer.startGroupBroadcast(g.id)).error, 'whatsapp_not_working');
  assert.equal(sent.length, 0);
  state.status = 'WORKING';
  const r = await mailer.startGroupBroadcast(g.id);
  assert.equal(r.started, true); assert.equal(r.job.total, 23); assert.equal(r.job.batches, 3);
  const job = await finish(mailer, g.id);
  assert.equal(job.state, 'done'); assert.equal(job.kind, 'group'); assert.equal(job.sent, 23);
  sleeps.forEach((ms2, i) => {
    if ((i + 1) % 10 === 0) assert.ok(ms2 >= 300_000 && ms2 <= 600_000); else assert.ok(ms2 >= 10_000 && ms2 <= 50_000);
  });
  for (const s of sent) assert.ok(s.text.includes(gp), 'the group password is in the message');
  const toAdmin = sentOf(sent, admin)[0].text; const toPlain = sentOf(sent, ms[0])[0].text;
  assert.equal(toAdmin.replace('Head Man', 'X'), toPlain.replace('Plain Member0', 'X'));   // one text for everybody, no special admin variant
  assert.doesNotMatch(toAdmin, /הרשאות מנהל|התנתק/);
  assert.ok(!logs.join('\n').includes(gp), 'the group password is not logged');
  assert.equal(mailer.status(g.id).group_password.sent, 23); assert.equal(mailer.status(g.id).group_password.pending, 0);
  // a rerun sends to nobody; a member who joined later gets it alone
  sent.length = 0;
  assert.equal((await mailer.startGroupBroadcast(g.id)).nothing, true); assert.equal(sent.length, 0);
  const late = newMember(g, 'Late Member');
  assert.equal(mailer.status(g.id).group_password.pending, 1);
  await mailer.startGroupBroadcast(g.id); await finish(mailer, g.id);
  assert.equal(sent.length, 1); assert.equal(phoneKey(sent[0].phone), phoneKey(late.phone));
  // a failed message is retried on the next run only
  const f = newMember(g, 'Failing Member'); state.failFor.add(f.phone);
  await mailer.startGroupBroadcast(g.id); assert.equal((await finish(mailer, g.id)).failed, 1);
  state.failFor.clear(); sent.length = 0;
  await mailer.startGroupBroadcast(g.id); await finish(mailer, g.id);
  assert.equal(sent.length, 1);
  // a group without a password sends nothing
  const bare = newGroup('bcast2'); newMember(bare, 'Nobody Here');
  assert.equal((await mailerFor(bare).mailer.startGroupBroadcast(bare.id)).code, 409);
});

test('change the group password: the old one and its sessions die at once, the new one goes to everybody; without WhatsApp nothing changes', async () => {
  const g = newGroup('change'); const old = withGroupPassword(g, 'Change1111');
  const a = newAdmin(g, 'Chief Man'); const p = newMember(g, 'Plain Man');
  const { mailer, sent, state } = mailerFor(g);
  const oldTok = mauth.issueGroupToken(g.id);
  state.status = 'STOPPED';
  assert.equal((await mailer.changeGroupPassword(g.id)).error, 'whatsapp_not_working');
  assert.equal(mauth.revealGroupPassword(g.id), old);              // nothing was changed
  assert.ok(mauth.resolveToken(oldTok));
  state.status = 'WORKING';
  const r = await mailer.changeGroupPassword(g.id);
  assert.equal(r.started, true);
  await finish(mailer, g.id);
  const fresh = mauth.revealGroupPassword(g.id);
  assert.notEqual(fresh, old); assert.match(fresh, /^Change\d{4}$/);
  assert.equal(mauth.login(g.id, old), null);
  assert.equal(mauth.resolveToken(oldTok), null);
  assert.equal(mauth.login(g.id, fresh).kind, 'group');
  assert.equal(sent.length, 2);
  for (const m of [a, p]) { const t = sentOf(sent, m)[0].text; assert.ok(t.includes(fresh)); assert.ok(!t.includes(old)); assert.match(t, /שונתה/); }
  // the personal password of the admin goes on working
  mauth.setPassword(a.id, 'CM123456', { sent: true });
  withGroupPassword(g, 'Change9999');
  assert.equal(mauth.login(g.id, 'CM123456').kind, 'admin');
});

test('"send the group password to this member": any member of the group, one at a time, not twice within 15 minutes', async () => {
  const g = newGroup('single'); withGroupPassword(g);
  const m = newMember(g, 'New Person'); const other = newMember(newGroup('single2'), 'Elsewhere');
  let t = 5_000_000;
  const { mailer, sent, state } = mailerFor(g, { now: () => t });
  assert.equal((await mailer.sendGroupTo(g.id, m.id)).success, true);
  assert.equal(sent.length, 1); assert.equal(sent[0].phone, m.phone);
  assert.equal((await mailer.sendGroupTo(g.id, m.id)).code, 429); assert.equal(sent.length, 1);
  t += 16 * 60_000;
  assert.equal((await mailer.sendGroupTo(g.id, m.id)).success, true);
  assert.equal((await mailer.sendGroupTo(g.id, other.id)).code, 404);        // another group's card is not reachable
  dbm.setMemberActive(m.id, 0);
  t += 16 * 60_000;
  assert.equal((await mailer.sendGroupTo(g.id, m.id)).code, 400);
  state.status = 'STOPPED';
  assert.equal((await mailer.sendGroupTo(g.id, newMember(g, 'Another New').id)).error, 'whatsapp_not_working');
  const bare = newGroup('single3'); const bm = newMember(bare, 'No Password Yet');
  assert.equal((await mailerFor(bare).mailer.sendGroupTo(bare.id, bm.id)).code, 409);
});

test('forgot password: a member gets the group password; an admin also gets a NEW personal one (the old works until he signs in with it); limits', async () => {
  const g = newGroup('forgot'); const gp = withGroupPassword(g);
  const m = newMember(g, 'Forgot Man'); const a = newAdmin(g, 'Forgot Admin'); const stranger = newMember(g, 'Stranger Man');
  mauth.setPassword(a.id, 'FA111111', { sent: true });
  let t = 1_000_000;
  const { mailer, sent, logs, state } = mailerFor(g, { now: () => t });
  assert.equal((await mailer.forgot(g.id, '0501234567', '1.1.1.1')).why, 'no_member');
  assert.equal(sent.length, 0);
  // a plain member: the group password, nothing else
  const r = await mailer.forgot(g.id, m.phone, '1.1.1.1');
  assert.equal(r.sent, true); assert.equal(sent.length, 1); assert.equal(sent[0].phone, m.phone);        // only the phone of the card
  assert.ok(sent[0].text.includes(gp)); assert.ok(!/\b[A-Z]{2}\d{6}\b/.test(sent[0].text.replace(gp, '')));
  assert.equal(rowOf(m.id).password_hash, null);
  // an admin: the group password AND a new personal password
  t += 60_000; sent.length = 0;
  assert.equal((await mailer.forgot(g.id, a.phone, '1.1.1.2')).sent, true);
  assert.equal(sent.length, 2);
  assert.ok(sent.some(s => s.text.includes(gp)));
  const personal = personalIn(sent.find(s => !s.text.includes(gp)).text);
  assert.equal(mauth.login(g.id, 'FA111111').kind, 'admin', 'the old personal password still works');
  assert.ok(rowOf(a.id).password_next_hash);
  assert.equal(mauth.login(g.id, personal).kind, 'admin');           // the first login with the new one
  assert.equal(mauth.login(g.id, 'FA111111'), null);                  // and then the old one is gone
  assert.equal(rowOf(a.id).password_next_hash, null);
  // limits: not more than once in 15 minutes, 3 a day; IP 5 an hour
  t += 60_000;
  assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).why, 'phone_limit');
  t += 16 * 60_000; assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).sent, true);
  t += 16 * 60_000; assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).sent, true);
  t += 16 * 60_000; assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).why, 'phone_limit');
  assert.ok(logs.some(l => /over the limit/.test(l)));
  for (let i = 0; i < 5; i++) await mailer.forgot(g.id, `050765432${i}`, '3.3.3.3');
  assert.equal((await mailer.forgot(g.id, stranger.phone, '3.3.3.3')).why, 'ip_limit');
  assert.equal((await mailer.forgot(g.id, stranger.phone, '4.4.4.4')).sent, true);
  // WhatsApp down: nothing sent, a warning for the admins
  t += 2 * 86400_000; state.status = 'SCAN_QR_CODE'; const n = sent.length;
  assert.equal((await mailer.forgot(g.id, m.phone, '5.5.5.5')).why, 'whatsapp');
  assert.equal(sent.length, n);
  assert.ok(mailer.status(g.id).warnings.length >= 1);
  assert.ok(!logs.join('\n').includes(gp) && !logs.join('\n').includes(personal));
});

test('passwords ignore test_mode: first password, group broadcast, single send and "forgot" all go to the real phones', async () => {
  const g = newGroup('tmode'); activate(g); withGroupPassword(g);
  dbm.db.prepare('UPDATE groups SET test_mode = 1 WHERE id = ?').run(g.id);
  const a1 = newAdmin(g, 'Real Admin'); const a2 = newAdmin(g, 'Real Admin2'); const p = newMember(g, 'Real Plain');
  const { mailer, sent } = mailerFor(g);
  await mailer.welcome(g.id); await finish(mailer, g.id);
  assert.deepEqual(sent.map(s => phoneKey(s.phone)).sort(), [phoneKey(a1.phone), phoneKey(a2.phone)].sort());
  sent.length = 0;
  await mailer.startGroupBroadcast(g.id); await finish(mailer, g.id);
  assert.deepEqual(sent.map(s => phoneKey(s.phone)).sort(), [a1, a2, p].map(m => phoneKey(m.phone)).sort());
  sent.length = 0;
  assert.equal((await mailer.sendGroupTo(g.id, p.id)).success, true); assert.equal(phoneKey(sent[0].phone), phoneKey(p.phone));
  assert.equal((await mailer.sendNew(g.id, a1.id)).success, true); assert.equal(phoneKey(sent[1].phone), phoneKey(a1.phone));
  sent.length = 0;
  assert.equal((await mailer.forgot(g.id, a2.phone, '8.8.8.8')).sent, true);
  assert.ok(sent.length === 2 && sent.every(s => phoneKey(s.phone) === phoneKey(a2.phone)));
  for (const s of sent) assert.doesNotMatch(s.text, /\[בדיקה\]|ТЕСТ|TEST/);
  dbm.db.prepare('UPDATE groups SET test_mode = 0 WHERE id = ?').run(g.id);
});

test('a position is assigned: ONE message to THAT member only, once; other admins without a password, plain members and a group in setup get nothing', async () => {
  const g = newGroup('assign', { language: 'ru' }); activate(g); withGroupPassword(g, 'Synergy4821');
  const old = newAdmin(g, 'Old Admin'); const plain = newMember(g, 'Assign Plain'); const later = newMember(g, 'Later Admin');
  const { mailer, sent } = mailerFor(g);
  assert.equal((await mailer.welcome(g.id, later.id)).nothing, true, 'not an admin yet');
  giveAdmin(g, later);
  const both = await Promise.all([mailer.welcome(g.id, later.id), mailer.welcome(g.id, later.id)]);   // two saves in a row
  assert.equal(both.filter(r => r.sent).length, 1);
  assert.equal(sent.length, 1); assert.equal(sentOf(sent, later).length, 1);
  assert.equal(sentOf(sent, old).length, 0, 'an admin who was not just assigned gets nothing');
  const t = sent[0].text;
  assert.match(t, /^Вы — админ группы .+\. Чтобы вам стали доступны изменения, выйдите из системы и войдите заново с вашим личным паролем: [A-Z]{2}\d{6}\nВход: /);
  assert.ok(!t.includes('Synergy4821'), 'the group password is not in it');
  assert.equal(mauth.login(g.id, personalIn(t)).kind, 'admin');
  assert.equal((await mailer.welcome(g.id, later.id)).nothing, true);
  assert.equal((await mailerFor(g).mailer.welcome(g.id, later.id)).nothing, true, 'no repeat after a restart');
  assert.equal((await mailer.welcome(g.id, plain.id)).nothing, true);
  const setup = newGroup('assign2'); const early = newAdmin(setup, 'Early Admin'); const b = mailerFor(setup);
  assert.equal((await b.mailer.welcome(setup.id, early.id)).nothing, true); assert.equal(b.sent.length, 0);
});

test('a phone put on a card with the GROUP password never receives the personal password of an admin by itself or on "forgot"', async () => {
  const g = newGroup('taint'); activate(g); withGroupPassword(g);
  const admin = newAdmin(g, 'Tainted Admin'); mauth.setPassword(admin.id, 'TA111111', { sent: true });
  const clean = newAdmin(g, 'Clean Admin'); mauth.setPassword(clean.id, 'CA111111', { sent: true });
  const { mailer, sent } = mailerFor(g);
  // a member of the group changes the phone of the admin's card directly in the journal path (the API refuses it, this is the second line of defence)
  const before = changes.snapshot(admin.id);
  dbm.db.prepare('UPDATE members SET phone = ? WHERE id = ?').run(dbm.normalizePhone('0549999911'), admin.id);
  changes.record(g.id, admin.id, before, changes.snapshot(admin.id), { kind: 'group_password', ip: '9.9.9.9' });
  assert.equal(mailer.phoneTainted(rowOf(admin.id)), true); assert.equal(mailer.phoneTainted(rowOf(clean.id)), false);
  assert.equal((await mailer.forgot(g.id, '0549999911', '7.7.7.7')).sent, true);
  assert.equal(sent.length, 1, 'only the group password goes out');
  assert.ok(!sent.some(s => /\b[A-Z]{2}\d{6}\b/.test(s.text)), 'no personal password');
  assert.ok(rowOf(admin.id).password_next_hash === null);
  // an admin who has no password yet and a tainted phone gets none when the position is saved
  dbm.db.prepare('UPDATE members SET password_hash = NULL, password_lookup = NULL, password_sent_at = NULL WHERE id = ?').run(admin.id);
  sent.length = 0;
  assert.equal((await mailer.welcome(g.id, admin.id)).nothing, true); assert.equal(sent.length, 0);
  // an admin edits the phone (or reverts the change): clean again
  const list = changes.list(g.id, admin.id); const ch = list.find(c => c.field === 'phone');
  assert.equal(changes.revert(g.id, ch.id, { kind: 'admin', memberId: clean.id }).success, true);
  assert.equal(mailer.phoneTainted(rowOf(admin.id)), false);
  assert.equal((await mailer.welcome(g.id, admin.id)).sent, true);
  assert.equal(sentOf(sent, admin).length, 1);
});

// ─── 3. Journal of the catalog ───────────────────────────────────────────────────────────────────────────

test('journal: field, old and new value, when, who; revert puts the old value back; deleting a card and a photo are journaled but not revertible; names clash is refused', () => {
  const g = newGroup('journal');
  const adminM = newAdmin(g, 'Journal Admin');
  const gpActor = { kind: 'group_password', ip: '9.8.7.6' };
  const m = newMember(g, 'Card One');
  changes.record(g.id, m.id, null, changes.snapshot(m.id), gpActor);
  assert.equal(changes.list(g.id, m.id)[0].field, 'created');
  changes.track(g.id, m.id, gpActor, () => dbm.updateMember(m.id, { name: 'Card One', phone: m.phone, profession: 'Plumber' }));
  changes.track(g.id, m.id, { kind: 'admin', memberId: adminM.id }, () => dbm.updateMember(m.id, { name: 'Card One', phone: '0549990000', profession: 'Plumber' }));
  changes.track(g.id, m.id, gpActor, () => dbm.setMemberSocials(m.id, [{ platform: 'site', url: 'https://x.test' }]));
  changes.track(g.id, m.id, gpActor, () => dbm.setMemberActive(m.id, 0));
  const rows = changes.list(g.id, m.id);
  const byField = f => rows.find(r => r.field === f);
  assert.deepEqual([byField('profession').old_value, byField('profession').new_value], ['', 'Plumber']);
  assert.deepEqual(byField('profession').by, { kind: 'group_password', ip: '9.8.7.6' });
  assert.equal(byField('phone').by.kind, 'admin'); assert.equal(byField('phone').by.name, 'Journal Admin');
  assert.equal(byField('phone').new_value, dbm.normalizePhone('0549990000'));
  assert.equal(byField('active').old_value, '1'); assert.equal(byField('active').new_value, '0');
  assert.ok(byField('socials') && rows.every(r => r.at));
  assert.equal(rows.find(r => r.field === 'created').revertible, false);
  // revert: the profession back, by the admin; the original is marked, the revert is a change of its own
  assert.equal(changes.revert(g.id, byField('profession').id, { kind: 'admin', memberId: adminM.id }).success, true);
  assert.equal(rowOf(m.id).profession, '');
  const after = changes.list(g.id, m.id);
  assert.equal(after.find(r => r.id === byField('profession').id).reverted, true);
  assert.ok(after.some(r => r.is_revert && r.field === 'profession'));
  assert.equal(changes.revert(g.id, byField('profession').id, { kind: 'admin', memberId: adminM.id }).code, 409);   // only once
  assert.equal(changes.revert(g.id, after.find(r => r.is_revert).id, { kind: 'admin', memberId: adminM.id }).code, 409);   // a revert is not reverted
  // the "deleted" card (active 1 -> 0) is not brought back: a deleted person is created anew
  assert.equal(rowOf(m.id).active, 0);
  assert.equal(byField('active').revertible, false);
  assert.equal(changes.revert(g.id, byField('active').id, { kind: 'admin', memberId: adminM.id }).code, 400);
  assert.equal(rowOf(m.id).active, 0);
  // socials
  assert.equal(dbm.getMemberSocials(m.id).length, 1);
  assert.equal(changes.revert(g.id, byField('socials').id, { kind: 'admin', memberId: adminM.id }).success, true);
  assert.equal(dbm.getMemberSocials(m.id).length, 0);
  // a name that is taken meanwhile cannot be put back
  const m2 = newMember(g, 'Card Two');
  changes.track(g.id, m2.id, gpActor, () => dbm.updateMember(m2.id, { name: 'Card Two Renamed', phone: m2.phone }));
  newMember(g, 'Card Two');
  const ren = changes.list(g.id, m2.id).find(r => r.field === 'name');
  assert.equal(changes.revert(g.id, ren.id, { kind: 'admin', memberId: adminM.id }).code, 409);
  // another group cannot see or revert it
  const other = newGroup('journal2');
  assert.equal(changes.revert(other.id, byField('phone').id, { kind: 'admin', memberId: adminM.id }).code, 404);
  assert.deepEqual(changes.list(other.id, m.id), []);
});

// ─── 4. The real server ──────────────────────────────────────────────────────────────────────────────────

const wahaSessions = {}; const wahaSent = [];
const waha = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; });
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    const m = /^\/api\/sessions\/([^/]+)$/.exec(req.url);
    if (req.method === 'GET' && m) return res.end(JSON.stringify({ status: wahaSessions[m[1]] || 'STOPPED' }));
    if (req.url === '/api/sendText') { try { wahaSent.push(JSON.parse(b)); } catch {} }
    res.end('{}');
  });
});
const sentTo = phone => wahaSent.filter(x => x.chatId === `${dbm.normalizePhone(phone)}@c.us`);
let server, base, serverLog = '';
const wait = ms => new Promise(r => setTimeout(r, ms));
let ipSeq = 10;
const j = async (p, { headers = {}, body, method } = {}) => {
  const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers } });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const login = (gid, password, ip = `9.9.9.${ipSeq++ % 250}`) => j('/api/auth/login', { body: { group_id: gid, password }, headers: { 'X-Real-IP': ip } });
const H = (token, extra = {}) => ({ Authorization: 'Bearer ' + token, ...extra });
const ownerH = gid => ({ Authorization: 'Bearer ' + require('../services/authGuard').makeOwnerToken('owner-pw'), ...(gid ? { 'X-Group-Id': String(gid) } : {}) });

const GA = 1; let GB, plainA, adminA, plainB, adminB, tokMember, tokAdmin, gpB, tokMemberB;
test('server: set up two active groups (before the start: a group gets its password at the start)', () => {
  const gb = newGroup('srvb'); GB = gb.id;
  dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id IN (?, ?)").run(GA, GB);
  dbm.db.prepare('UPDATE groups SET test_mode = 0 WHERE id = ?').run(GA);        // group 1 starts in test mode: messages would go to the test phone
  wahaSessions[groups.getGroup(GA).waha_session] = 'WORKING';
  wahaSessions[gb.waha_session] = 'WORKING';
  plainA = newMember(groups.getGroup(GA), 'Plain Member');
  adminA = newAdmin(groups.getGroup(GA), 'Admin Head');
  plainB = newMember(gb, 'Beta Member'); adminB = newAdmin(gb, 'Beta Admin');
  mauth.setPassword(adminA.id, 'AH100002', { sent: true });
  mauth.setPassword(adminB.id, 'BA100004', { sent: true });
  mauth.setPassword(plainA.id, 'PM100001', { sent: true });                      // a stale personal password of a non-admin
});

test('server: start', async () => {
  await new Promise(r => waha.listen(0, '127.0.0.1', r));
  const port = 40500 + Math.floor(Math.random() * 400);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: PEPPER, ADMIN_PASSWORD: 'legacy-pw', OWNER_PASSWORD: 'owner-pw',
      WAHA_URL: `http://127.0.0.1:${waha.address().port}`, MAIL_INTAKE_SECRET: '', LOGIN_GROUP_DELAY_MS: '400', PASSWORD_PAUSE_SCALE: '0', MAIL_INTAKE_TEST_PHONE: '0509999999' } });
  server.stdout.on('data', d => { serverLog += d; }); server.stderr.on('data', d => { serverLog += d; });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/test')).ok) return; } catch {} await wait(250); }
  assert.fail('server did not start');
});

test('server: migration of group 1: ADMIN_PASSWORD became the group password (member rights); other groups got a generated one; nobody is admin through it', async () => {
  const ok = await login(GA, 'legacy-pw', '4.4.4.1');
  assert.equal(ok.status, 200); assert.equal(ok.body.role, 'member'); assert.equal(ok.body.member, null); assert.ok(ok.body.token.startsWith('g1.'));
  tokMember = ok.body.token;
  assert.match(serverLog, /ADMIN_PASSWORD became the password of group 1/);
  // it gives NO admin rights: writes are 403, the old shared-admin endpoint is gone
  assert.equal((await j('/api/group', { method: 'PUT', headers: H(tokMember), body: { address: 'x' } })).status, 403);
  assert.equal((await j('/api/admin/login', { body: { password: 'legacy-pw' }, headers: { 'X-Real-IP': '4.4.4.2' } })).status, 401);
  assert.equal((await j('/api/group', { headers: { Authorization: 'Bearer ' + require('crypto').createHmac('sha256', 'legacy-pw' + 'bni-synergy-salt').digest('hex') } })).status, 401);   // the old static admin token is dead
  const me = (await j('/api/auth/me', { headers: H(tokMember) })).body;
  assert.deepEqual(me, { role: 'member', member_id: null, group_id: GA, name: null });
  // group B has a generated password in the Name1234 format; an admin of B sees it
  const adm = await login(GB, 'BA100004'); assert.equal(adm.body.role, 'admin'); assert.equal(adm.body.member.id, adminB.id);
  const shown = await j('/api/group-password', { headers: H(adm.body.token) });
  assert.equal(shown.status, 200); assert.match(shown.body.password, /^Srvb\d{4}$/); gpB = shown.body.password;
  const mb = await login(GB, gpB); assert.equal(mb.body.role, 'member'); tokMemberB = mb.body.token;
  // the group password is a different thing in each group
  assert.equal((await login(GA, gpB)).status, 401);
  assert.equal((await login(GB, 'legacy-pw')).status, 401);
});

test('server: sign in - the group password is a member, a personal password is an admin with his id; wrong group, a non-admin\'s old personal password, a setup group', async () => {
  const adm = await login(GA, 'AH100002');
  assert.equal(adm.status, 200); assert.equal(adm.body.role, 'admin'); assert.equal(adm.body.member.id, adminA.id); assert.ok(adm.body.token.startsWith('m1.'));
  tokAdmin = adm.body.token;
  const info = (await j('/api/auth/me', { headers: H(tokAdmin) })).body;
  assert.equal(info.role, 'admin'); assert.equal(info.member_id, adminA.id); assert.equal(info.group_id, GA);
  assert.equal((await login(GA, 'PM100001')).status, 401);                  // a personal password of a non-admin does not work any more
  assert.equal((await login(GA, 'BA100004')).status, 401);                  // the personal password of another group's admin
  assert.equal((await login(GB, 'AH100002')).status, 401);
  assert.equal((await login(GA, '')).status, 401);
  assert.equal((await login(999999, 'legacy-pw')).status, 401);
  assert.equal((await j('/api/auth/login', { body: { group: 'srvb', password: gpB }, headers: { 'X-Real-IP': '8.8.8.8' } })).status, 200);
  const listed = (await j('/api/auth/groups')).body.map(g => g.id);
  assert.ok(listed.includes(GA) && listed.includes(GB));
  const gs = newGroup('srv-setup'); const ms = newAdmin(gs, 'Setup Man'); mauth.setPassword(ms.id, 'SM100005', { sent: true });
  assert.equal((await login(gs.id, 'SM100005')).status, 401);
  assert.ok(!(await j('/api/auth/groups')).body.some(g => g.id === gs.id));
  assert.match(serverLog, /login ok ip=.* group=1 role=admin member=/);
  assert.match(serverLog, /login ok ip=.* group=1 role=member \(group password\)/);
});

test('server: no password hash, lookup or group password in any response; the group-password roles do not see who signed in', async () => {
  for (const url of ['/api/members', `/api/members/${plainA.id}`, '/api/group', '/api/positions', '/api/owner/groups']) {
    const r = await j(url, { headers: url.startsWith('/api/owner') ? ownerH() : H(tokAdmin) });
    assert.equal(r.status, 200, url);
    assert.ok(!/password_hash|password_lookup|password_next_hash|password_next_lookup|group_password_lookup|group_password_enc|scrypt\$|gcm1\$/.test(JSON.stringify(r.body)), url);
  }
  const adminList = (await j('/api/members', { headers: H(tokAdmin) })).body;
  const row = adminList.find(m => m.id === adminA.id);
  assert.ok('password_sent_at' in row && 'last_login_at' in row && row.last_login_at);        // the "who signed in" columns for admins
  const memberList = (await j('/api/members', { headers: H(tokMember) })).body;
  assert.ok(memberList.length >= 2);
  assert.ok(memberList.every(m => !('password_sent_at' in m) && !('last_login_at' in m)));
  assert.equal((await j('/api/auth/me')).status, 401);
});

test('server: the group-password role reads every section of ITS group and edits ONLY the members\' catalog', async () => {
  const mh = H(tokMember);
  for (const url of ['/api/members', '/api/guests', '/api/group', '/api/positions', '/api/settings', '/api/presentations', '/api/group-value', '/api/meetings', '/api/mail-review', '/api/voting/results', '/api/messages', '/api/schedule', '/api/waha/status']) {
    assert.equal((await j(url, { headers: mh })).status, 200, `GET ${url}`);
  }
  // the catalog: create, edit ANY card (phone included), socials, delete
  const created = await j('/api/members', { method: 'POST', headers: mh, body: { name: 'Fresh Person', phone: '0521110001', profession: 'Cook' } });
  assert.equal(created.status, 200); const fresh = created.body.id;
  assert.equal(rowOf(fresh).group_id, GA);
  assert.equal((await j(`/api/members/${fresh}`, { method: 'PUT', headers: mh, body: { name: 'Fresh Person', phone: '0521110002', profession: 'Chef', active: 0 } })).status, 200);
  assert.equal(rowOf(fresh).phone, dbm.normalizePhone('0521110002')); assert.equal(rowOf(fresh).active, 1, 'a member cannot switch a card off through PUT');
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'PUT', headers: mh, body: { name: 'Admin Head', phone: adminA.phone, profession: 'Boss' } })).status, 200);   // any card, an admin's too
  assert.equal(rowOf(adminA.id).profession, 'Boss');
  assert.equal((await j(`/api/members/${plainA.id}/profile`, { method: 'PATCH', headers: mh, body: { profession: 'Designer', phone: '0521110003' } })).status, 200);
  assert.equal((await j(`/api/members/${plainA.id}/socials`, { method: 'PUT', headers: mh, body: { socials: [{ platform: 'site', url: 'https://x.test' }] } })).status, 200);
  const photo = await fetch(`${base}/api/members/${plainA.id}/photo`, { method: 'POST', headers: H(tokMember), body: (() => { const f = new FormData(); f.append('photo', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'p.png'); return f; })() });
  assert.equal(photo.status, 200);
  assert.equal((await j(`/api/members/${fresh}`, { method: 'DELETE', headers: mh })).status, 200);
  assert.equal(rowOf(fresh).active, 0); assert.ok(rowOf(fresh), 'the card is not erased');
  // everything else is read-only
  for (const [m, u, b] of [['PATCH', `/api/members/${fresh}/activate`, undefined], ['PUT', '/api/members/reorder', { order: [] }],
    ['PUT', `/api/members/${plainA.id}/positions`, { positions: [{ position_id: adminPos(groups.getGroup(GA)).id }] }],
    ['PUT', '/api/group', { name: 'Hijack' }], ['PUT', '/api/settings', { key: 'x', value: 'y' }],
    ['POST', '/api/presentations', {}], ['POST', '/api/group-value', {}], ['POST', '/api/voting/open', {}], ['POST', '/api/send-voting', {}],
    ['PUT', '/api/messages/birthday', { body: 'x' }], ['PUT', '/api/schedule/birthdays', { enabled: false }], ['POST', '/api/messages/birthday/test', {}],
    ['POST', '/api/passwords/send', {}], ['POST', `/api/members/${adminA.id}/password/send`, {}], ['DELETE', '/api/guests/00000000-0000-0000-0000-000000000000', undefined],
    ['POST', `/api/members/${adminA.id}/wish-birthday`, {}], ['GET', '/api/waha/qr', undefined],
    ['GET', '/api/group-password', undefined], ['POST', '/api/group-password/send', {}], ['POST', '/api/group-password/change', {}], ['POST', '/api/group-password/init', {}],
    ['GET', '/api/passwords/status', undefined], ['GET', `/api/members/${plainA.id}/changes`, undefined], ['POST', '/api/member-changes/1/revert', {}]]) {
    assert.equal((await j(u, { method: m, headers: mh, body: b })).status, 403, `${m} ${u}`);
  }
  assert.notEqual(groups.getGroup(GA).name, 'Hijack');
  assert.equal(dbm.db.prepare("SELECT 1 FROM member_positions WHERE member_id = ? AND position_id = ?").get(plainA.id, adminPos(groups.getGroup(GA)).id), undefined, 'a member cannot make himself an admin');
  // another group: not visible, not reachable
  assert.equal((await j(`/api/members?group_id=${GB}`, { headers: mh })).status, 403);
  assert.equal((await j('/api/members', { headers: { ...mh, 'X-Group-Id': String(GB) } })).status, 403);
  assert.equal((await j(`/api/members/${plainB.id}`, { headers: mh })).status, 404);
  assert.equal((await j(`/api/members/${plainB.id}`, { method: 'PUT', headers: mh, body: { name: 'x', phone: plainB.phone } })).status, 404);
  assert.equal((await j(`/api/members/${plainB.id}`, { method: 'DELETE', headers: mh })).status, 404);
  assert.equal(rowOf(plainB.id).active, 1);
  assert.ok(!(await j('/api/members', { headers: mh })).body.some(m => m.group_id === GB));
  assert.equal((await j('/api/owner/groups', { headers: mh })).status, 403);
});

test('server: journal over the API - changes by the group password carry no name and the IP; the admin sees the history and reverts an edit; a deleted card is not brought back', async () => {
  const mh = H(tokMember); const ah = H(tokAdmin);
  const created = await j('/api/members', { method: 'POST', headers: { ...mh, 'X-Real-IP': '1.2.3.4' }, body: { name: 'Journal Card', phone: '0521110010' } });
  const id = created.body.id;
  await j(`/api/members/${id}`, { method: 'PUT', headers: { ...mh, 'X-Real-IP': '1.2.3.4' }, body: { name: 'Journal Card', phone: '0521110010', profession: 'Welder' } });
  await j(`/api/members/${id}`, { method: 'DELETE', headers: { ...mh, 'X-Real-IP': '1.2.3.4' } });
  await j(`/api/members/${id}`, { method: 'PUT', headers: ah, body: { name: 'Journal Card', phone: '0521110010', profession: 'Welder', birthday: '01/02' } });
  const hist = (await j(`/api/members/${id}/changes`, { headers: ah })).body;
  const prof = hist.find(r => r.field === 'profession');
  assert.deepEqual([prof.old_value, prof.new_value, prof.by.kind], ['', 'Welder', 'group_password']);
  assert.ok(!('name' in prof.by) && prof.by.ip);
  assert.equal(hist.find(r => r.field === 'birthday').by.name, 'Admin Head');
  assert.equal(hist.find(r => r.field === 'created').by.kind, 'group_password');
  // the member's PUT with a copy of the card sets the same values again: no phantom changes
  assert.equal(hist.filter(r => r.field === 'phone').length, 0);
  // revert the profession; the deleted card stays deleted (no restore: no route, no revert, no PUT with active)
  assert.equal((await j(`/api/member-changes/${prof.id}/revert`, { method: 'POST', headers: ah })).status, 200);
  assert.equal(rowOf(id).profession, '');
  const del = hist.find(r => r.field === 'active');
  assert.equal(rowOf(id).active, 0); assert.equal(del.revertible, false);
  assert.equal((await j(`/api/member-changes/${del.id}/revert`, { method: 'POST', headers: ah })).status, 400);
  assert.equal((await j(`/api/members/${id}/activate`, { method: 'PATCH', headers: ah })).status, 404);
  assert.equal((await j(`/api/members/${id}`, { method: 'PUT', headers: ah, body: { name: 'Journal Card', phone: '0521110010', active: 1 } })).status, 200);
  assert.equal(rowOf(id).active, 0, 'active is not editable');
  // the person is created anew: the name of the deleted card is free again
  const again = await j('/api/members', { method: 'POST', headers: ah, body: { name: 'Journal Card', phone: '0521110010' } });
  assert.equal(again.status, 200); assert.notEqual(again.body.id, id); assert.equal(rowOf(again.body.id).active, 1);
  assert.equal(rowOf(id).active, 0); assert.match(rowOf(id).name, /^Journal Card \(deleted #\d+\)$/);
  // an admin of group A has no access to the history or the changes of group B
  assert.equal((await j(`/api/members/${plainB.id}/changes`, { headers: ah })).status, 404);
  const bCard = (await j('/api/members', { method: 'POST', headers: H(tokMemberB), body: { name: 'B Card', phone: '0521110020' } })).body.id;
  const bh = (await j(`/api/members/${bCard}/changes`, { headers: H((await login(GB, 'BA100004')).body.token) })).body;
  assert.equal(bh.length, 1);
  assert.equal((await j(`/api/member-changes/${bh[0].id}/revert`, { method: 'POST', headers: ah })).status, 404);
  // the owner reads and reverts for any group
  assert.equal((await j(`/api/members/${bCard}/changes`, { headers: ownerH(GB) })).status, 200);
});

test('server: the cards of ADMINS are protected from the group password: phone, deletion, positions are 403; any other card stays open', async () => {
  const mh = H(tokMember); const ah = H(tokAdmin);
  const phoneBefore = rowOf(adminA.id).phone;
  // phone of an admin
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'PUT', headers: mh, body: { name: 'Admin Head', phone: '0548887766' } })).status, 403);
  assert.equal((await j(`/api/members/${adminA.id}/profile`, { method: 'PATCH', headers: mh, body: { phone: '0548887766' } })).status, 403);
  assert.equal(rowOf(adminA.id).phone, phoneBefore);
  // deletion / deactivation of an admin's card
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'DELETE', headers: mh })).status, 403);
  assert.equal(rowOf(adminA.id).active, 1);
  // positions: nobody with the group password changes them
  assert.equal((await j(`/api/members/${plainA.id}/positions`, { method: 'PUT', headers: mh, body: { positions: [] } })).status, 403);
  assert.equal((await j(`/api/members/${adminA.id}/positions`, { method: 'PUT', headers: mh, body: { positions: [] } })).status, 403);
  assert.equal(mauth.isAdminMember(rowOf(adminA.id)), true);
  // the same card stays editable for everything except the phone and deletion (name, profession, the SAME phone written back)
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'PUT', headers: mh, body: { name: 'Admin Head', phone: phoneBefore, profession: 'Chair' } })).status, 200);
  assert.equal(rowOf(adminA.id).profession, 'Chair');
  assert.equal((await j(`/api/members/${adminA.id}/socials`, { method: 'PUT', headers: mh, body: { socials: [] } })).status, 200);
  // another card (a plain member): phone and deletion are open, as before
  const victim = await j('/api/members', { method: 'POST', headers: mh, body: { name: 'Open Card', phone: '0521110031' } });
  assert.equal((await j(`/api/members/${victim.body.id}`, { method: 'PUT', headers: mh, body: { name: 'Open Card', phone: '0521110032' } })).status, 200);
  assert.equal((await j(`/api/members/${plainA.id}/profile`, { method: 'PATCH', headers: mh, body: { phone: '0521110033' } })).status, 200);
  assert.equal((await j(`/api/members/${victim.body.id}`, { method: 'DELETE', headers: mh })).status, 200);
  // the admin himself and the owner may do all of it
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'PUT', headers: ah, body: { name: 'Admin Head', phone: '0548887766', profession: 'Chair' } })).status, 200);
  assert.equal(rowOf(adminA.id).phone, dbm.normalizePhone('0548887766'));
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'PUT', headers: ownerH(GA), body: { name: 'Admin Head', phone: phoneBefore, profession: 'Chair' } })).status, 200);
  assert.equal(rowOf(adminA.id).phone, phoneBefore);
});

test('server: "forgot password" of an admin whose phone came from the group password sends no personal password', async () => {
  const gB = groups.getGroup(GB);
  const adm = newAdmin(gB, 'Phone Victim'); mauth.setPassword(adm.id, 'PV100007', { sent: true });
  const before = changes.snapshot(adm.id);
  dbm.db.prepare('UPDATE members SET phone = ? WHERE id = ?').run(dbm.normalizePhone('0541234500'), adm.id);
  changes.record(GB, adm.id, before, changes.snapshot(adm.id), { kind: 'group_password', ip: '6.6.6.6' });
  wahaSent.length = 0;
  await j('/api/auth/forgot', { body: { group_id: GB, phone: '0541234500' }, headers: { 'X-Real-IP': '6.6.6.7' } });
  await wait(1200);
  const got = sentTo('0541234500');
  assert.equal(got.length, 1, 'only the group password');
  assert.ok(!/\b[A-Z]{2}\d{6}\b/.test(got[0].text));
  assert.equal(rowOf(adm.id).password_next_hash, null);
});

test('server: an admin works in his group only; the position decides, and taking it away ends the personal session at the next request', async () => {
  const ah = H(tokAdmin);
  assert.equal((await j('/api/group', { method: 'PUT', headers: ah, body: { address: 'Main st' } })).status, 200);
  assert.equal((await j(`/api/members?group_id=${GB}`, { headers: ah })).status, 403);
  assert.equal((await j(`/api/members/${plainB.id}`, { method: 'PUT', headers: ah, body: { name: 'x', phone: plainB.phone } })).status, 404);
  assert.equal((await j(`/api/members/${plainB.id}/password/send`, { method: 'POST', headers: ah })).status, 404);      // a card of another group
  assert.equal((await j(`/api/group-password`, { headers: { ...ah, 'X-Group-Id': String(GB) } })).status, 403);
  assert.equal((await j('/api/owner/groups', { headers: ah })).status, 403);
  assert.equal((await j('/api/owner/groups/1/status', { method: 'POST', headers: ah, body: { status: 'active' } })).status, 403);
  dropPositions(adminA);
  assert.equal((await j('/api/group', { method: 'PUT', headers: ah, body: { address: 'Hack st' } })).status, 401);   // no longer an admin: the personal session is over
  assert.equal((await j('/api/group', { headers: ah })).status, 401);
  assert.equal((await login(GA, 'AH100002')).status, 401);                                                          // and the personal password is dead
  giveAdmin(groups.getGroup(GA), adminA);
  assert.equal((await j('/api/group', { method: 'PUT', headers: ah, body: { address: 'Main st' } })).status, 200);
});

test('server: group password for the admin: Show, send to all (no duplicates), change - old password and sessions die, the new one is sent', async () => {
  const ah = H(tokAdmin);
  const none = await j('/api/group-password', { headers: ah });
  assert.equal(none.body.password, 'legacy-pw');                           // what ADMIN_PASSWORD was becomes the group password
  wahaSessions[groups.getGroup(GA).waha_session] = 'SCAN_QR_CODE';
  const no = await j('/api/group-password/send', { method: 'POST', headers: ah });
  assert.equal(no.status, 409); assert.equal(no.body.error, 'whatsapp_not_working');
  assert.equal((await j('/api/group-password/change', { method: 'POST', headers: ah })).status, 409);
  assert.equal((await j('/api/group-password', { headers: ah })).body.password, 'legacy-pw');   // nothing changed without WhatsApp
  wahaSessions[groups.getGroup(GA).waha_session] = 'WORKING';
  wahaSent.length = 0;
  assert.equal((await j('/api/group-password/send', { method: 'POST', headers: ah })).status, 200);
  const waitJob = async () => { for (let i = 0; i < 60; i++) { const s = (await j('/api/passwords/status', { headers: ah })).body; if (s.job && s.job.state !== 'running') return s; await wait(100); } };
  const st = await waitJob();
  assert.equal(st.job.state, 'done'); assert.equal(st.group_password.pending, 0);
  const plainPhone = rowOf(plainA.id).phone;               // its phone was changed by the catalog test
  assert.ok(sentTo(plainPhone).length >= 1 && sentTo(adminA.phone).length >= 1);
  assert.ok(sentTo(plainPhone)[0].text.includes('legacy-pw'));
  const n = wahaSent.length;
  assert.equal((await j('/api/group-password/send', { method: 'POST', headers: ah })).body.nothing, true);   // a rerun sends nothing
  assert.equal(wahaSent.length, n);
  // the sign-in counter (no names)
  const logins = (await j('/api/passwords/status', { headers: ah })).body.group_password.logins;
  assert.ok(logins.days7 >= 1 && logins.days30 >= logins.days7);
  // change: the new one works, the old one and the member's session do not
  wahaSent.length = 0;
  assert.equal((await j('/api/group-password/change', { method: 'POST', headers: ah })).status, 200);
  await waitJob();
  const fresh = (await j('/api/group-password', { headers: ah })).body.password;
  assert.match(fresh, /^Synergy\d{4}$/);
  assert.equal((await login(GA, 'legacy-pw')).status, 401);
  assert.equal((await j('/api/group', { headers: H(tokMember) })).status, 401);                  // the session of the old password is over
  const again = await login(GA, fresh); assert.equal(again.body.role, 'member'); tokMember = again.body.token;
  assert.ok(sentTo(rowOf(plainA.id).phone).some(x => x.text.includes(fresh)));
  assert.ok(!serverLog.includes(fresh), 'the new group password must not be logged');
  assert.equal((await login(GA, 'AH100002')).status, 200);                                       // personal passwords are not touched
});

test('server: a new member can be sent the group password by anybody of the group; not twice in a row; the card of another group is out of reach', async () => {
  const mh = H(tokMember);
  const id = (await j('/api/members', { method: 'POST', headers: mh, body: { name: 'Brand New', phone: '0521110030' } })).body.id;
  wahaSent.length = 0;
  assert.equal((await j(`/api/members/${id}/group-password/send`, { method: 'POST', headers: mh })).status, 200);
  assert.equal(sentTo('0521110030').length, 1);
  assert.equal((await j(`/api/members/${id}/group-password/send`, { method: 'POST', headers: mh })).status, 429);
  assert.equal((await j(`/api/members/${plainB.id}/group-password/send`, { method: 'POST', headers: mh })).status, 404);
  const fresh = (await j('/api/group-password', { headers: H(tokAdmin) })).body.password;
  assert.ok(sentTo('0521110030')[0].text.includes(fresh));
});

test('server: personal passwords go out once, by events (a new admin position, activation of a group); plain members get none; the button for one admin is for admins and the owner', async () => {
  const gb = groups.getGroup(GB); const oh = ownerH(GB);
  const bTok = H((await login(GB, 'BA100004')).body.token);
  // there is no owner button for the rollout any more
  assert.equal((await j('/api/passwords/send', { method: 'POST', headers: oh })).status, 404);
  // a member gets an admin position -> his personal password at once
  const late = newMember(gb, 'Late Beta Admin'); wahaSent.length = 0;
  assert.equal((await j(`/api/members/${late.id}/positions`, { method: 'PUT', headers: bTok, body: { positions: [{ position_id: adminPos(gb).id, is_head: 0 }] } })).status, 200);
  await wait(800);
  assert.equal(sentTo(late.phone).length, 1);
  assert.match(sentTo(late.phone)[0].text, /Вы — админ группы|אתה מנהל הקבוצה/);
  const pw1 = personalIn(sentTo(late.phone)[0].text);
  assert.equal((await login(GB, pw1)).body.role, 'admin');
  assert.ok(!serverLog.includes(pw1));
  // a position without admin rights, and the same call again: nothing more is sent
  const n = wahaSent.length;
  assert.equal((await j(`/api/members/${plainB.id}/positions`, { method: 'PUT', headers: bTok, body: { positions: [{ position_id: plainPos(gb).id, is_head: 0 }] } })).status, 200);
  assert.equal((await j(`/api/members/${late.id}/positions`, { method: 'PUT', headers: bTok, body: { positions: [{ position_id: adminPos(gb).id, is_head: 0 }] } })).status, 200);
  await wait(500);
  assert.equal(wahaSent.length, n); assert.equal(sentTo(plainB.phone).filter(x => /\b[A-Z]{2}\d{6}\b/.test(x.text)).length, 0);
  // the button for ONE admin: an admin of the group and the owner; never for a plain member or a card of another group
  assert.equal((await j(`/api/members/${late.id}/password/send`, { method: 'POST', headers: H(tokAdmin) })).status, 404);   // admin of group A, card of group B
  assert.equal((await j(`/api/members/${late.id}/password/send`, { method: 'POST', headers: bTok })).status, 200);
  assert.equal((await j(`/api/members/${late.id}/password/send`, { method: 'POST', headers: oh })).status, 200);
  assert.equal((await j(`/api/members/${plainB.id}/password/send`, { method: 'POST', headers: oh })).status, 400);
  assert.equal((await j(`/api/members/${late.id}/password/send`, { method: 'POST', headers: H(tokMemberB) })).status, 403);
  // the owner panel's numbers: who has a password, who signed in
  const sB = (await j('/api/passwords/status', { headers: oh })).body;
  assert.ok(sB.admins >= 2 && sB.logged_in >= 1);
  assert.equal((await j('/api/passwords/status', { headers: ownerH(GA) })).body.group_password.set, true);
  // activation of a new group: its admins get their personal passwords, nobody else
  const ga = newGroup('srv-act'); wahaSessions[ga.waha_session] = 'WORKING';
  const head = newMember(ga, 'Act Hospitality'); const boss = newAdmin(ga, 'Act Admin'); const plain = newMember(ga, 'Act Plain');
  const hosp = dbm.db.prepare('SELECT id FROM positions WHERE group_id = ? AND notify_unconfirmed = 1').get(ga.id);
  groups.setMemberPositions(head.id, [{ position_id: hosp.id, is_head: 1 }]);
  groups.updateGroup(ga.id, { meeting_weekday: 2, meeting_time: '07:00', mail_names: 'Act Person' });
  wahaSent.length = 0;
  assert.equal(groups.getGroup(ga.id).status, 'setup'); await wait(300); assert.equal(wahaSent.length, 0, 'nothing while the group is in setup');
  const act = await j(`/api/owner/groups/${ga.id}/status`, { method: 'POST', headers: ownerH(), body: { status: 'active' } });
  assert.equal(act.status, 200, JSON.stringify(act.body));
  await wait(800);
  assert.equal(sentTo(boss.phone).length, 1); assert.equal(sentTo(plain.phone).length, 0); assert.equal(sentTo(head.phone).length, 0);
  assert.equal((await login(ga.id, personalIn(sentTo(boss.phone)[0].text))).body.role, 'admin');
  // the owner sets up a group password for a group that has none
  const bare = newGroup('srv-bare'); dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(bare.id);
  assert.equal((await j('/api/group-password', { headers: ownerH(bare.id) })).body.set, false);
  assert.equal((await j('/api/group-password/init', { method: 'POST', headers: ownerH(bare.id) })).status, 200);
  assert.match((await j('/api/group-password', { headers: ownerH(bare.id) })).body.password, /^Srvbare\d{4}$/);
  assert.equal((await j('/api/group-password/init', { method: 'POST', headers: ownerH(bare.id) })).status, 409);
});

test('server: Group Value - the group password enters the numbers of a meeting and reads them, but deletes nothing', async () => {
  const body = { meeting_date: '01/12/26', meetings_1on1: 2, referrals: 3, closed_deals: 1, deal_amount: 500 };
  assert.equal((await j('/api/meeting-stats', { method: 'POST', headers: H(tokMemberB), body })).status, 200);
  const list = await j('/api/meeting-stats', { headers: H(tokMemberB) });
  const row = list.body.find(x => x.meeting_date === '01/12/26');
  assert.equal(row.referrals, 3);
  assert.equal((await j(`/api/meeting-stats/${row.id}`, { method: 'DELETE', headers: H(tokMemberB) })).status, 403);
  assert.equal((await j('/api/meeting-stats', { method: 'POST', body })).status, 401);
  assert.ok(!(await j('/api/meeting-stats', { headers: ownerH(GA) })).body.some(x => x.meeting_date === '01/12/26'), 'another group does not see it');
});

test('server: own messages to guests - admins and the owner write them, the group password only reads; another group is out of reach', async () => {
  const body = { title: 'Own', body: 'Hi {guest_first_name}', kind: 'before', days_before: 1, time: '12:00' };
  const bTok = H((await login(GB, 'BA100004')).body.token);
  assert.equal((await j('/api/custom-messages', { method: 'POST', headers: H(tokMemberB), body })).status, 403);
  const made = await j('/api/custom-messages', { method: 'POST', headers: bTok, body });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const id = made.body.id;
  const seen = await j('/api/custom-messages', { headers: H(tokMemberB) });
  assert.equal(seen.status, 200); assert.equal(seen.body.messages.length, 1); assert.equal(seen.body.messages[0].enabled, false);
  assert.equal((await j(`/api/custom-messages/${id}`, { method: 'PUT', headers: H(tokMemberB), body: { enabled: true } })).status, 403);
  assert.equal((await j(`/api/custom-messages/${id}`, { method: 'DELETE', headers: H(tokMemberB) })).status, 403);
  assert.equal((await j(`/api/custom-messages/${id}`, { method: 'PUT', headers: H(tokAdmin), body: { enabled: true } })).status, 404);   // admin of group A
  assert.equal((await j('/api/custom-messages')).status, 401);
  const on = await j(`/api/custom-messages/${id}`, { method: 'PUT', headers: ownerH(GB), body: { enabled: true } });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal((await j('/api/custom-messages/preview', { method: 'POST', headers: bTok, body: { body: 'x {nope}' } })).status, 400);
  assert.match((await j('/api/custom-messages/preview', { method: 'POST', headers: bTok, body: { body: 'Hi {group_name}' } })).body.text, /^Hi /);
  assert.equal((await j(`/api/custom-messages/${id}`, { method: 'DELETE', headers: bTok })).status, 200);
  assert.equal((await j('/api/custom-messages', { headers: bTok })).body.messages.length, 0);
});

test('server: profile.html hole is closed - card changes need a session; reads stay public', async () => {
  const id = plainA.id; const before = rowOf(id).profession;
  const w = [['PATCH', `/api/members/${id}/profile`, { profession: 'Hacked' }], ['PUT', `/api/members/${id}/socials`, { socials: [{ platform: 'site', url: 'https://evil.test' }] }]];
  for (const [method, url, body] of w) assert.equal((await j(url, { method, body })).status, 401, `${method} ${url} without a token`);
  assert.equal((await fetch(`${base}/api/members/${id}/photo`, { method: 'POST', body: new FormData() })).status, 401);
  assert.equal((await j('/api/members', { method: 'POST', body: { name: 'Anon', phone: '0521119999' } })).status, 401);
  assert.equal(rowOf(id).profession, before);
  assert.equal((await j(`/api/members/${id}`)).status, 200);
  assert.equal((await j(`/api/members/${id}/socials`)).status, 200);
  assert.equal((await j('/api/members')).status, 200);
});

test('server: test mode switch is the owner\'s: group admin cannot, owner can', async () => {
  const body = { test_mode: true };
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: H(tokAdmin), body })).status, 403);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: H(tokMember), body })).status, 403);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', body })).status, 401);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: ownerH(), body })).body.test_mode, 1);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: ownerH(), body: { test_mode: false } })).body.test_mode, 0);
});

test('server: "Forgot password?" answers the same for a member, a stranger and nobody; a member gets the group password, an admin a new personal one too', async () => {
  const body = ph => ({ group_id: GB, phone: ph });
  const ip = n => ({ 'X-Real-IP': `7.7.7.${n}` });
  wahaSent.length = 0;
  const a = await j('/api/auth/forgot', { body: body(plainB.phone), headers: ip(1) });
  const b = await j('/api/auth/forgot', { body: body('0508887766'), headers: ip(2) });
  const c = await j('/api/auth/forgot', { body: body(plainA.phone), headers: ip(3) });       // a member of ANOTHER group
  const d = await j('/api/auth/forgot', { body: { group_id: 424242, phone: plainB.phone }, headers: ip(4) });
  const e = await j('/api/auth/forgot', { body: body('abc'), headers: ip(5) });
  for (const r of [b, c, d, e]) { assert.equal(r.status, a.status); assert.deepEqual(r.body, a.body); }
  assert.equal(a.status, 200);
  await wait(500);
  assert.equal(sentTo(plainB.phone).length, 1);
  assert.equal(wahaSent.filter(x => x.chatId !== `${dbm.normalizePhone(plainB.phone)}@c.us`).length, 0);   // nobody else got anything
  const gpNow = (await j('/api/group-password', { headers: ownerH(GB) })).body.password;
  assert.ok(sentTo(plainB.phone)[0].text.includes(gpNow));
  assert.ok(!serverLog.includes(gpNow));
  // an admin: the group password and a new personal password; the old personal one works until the new one is used
  wahaSent.length = 0;
  assert.deepEqual((await j('/api/auth/forgot', { body: body(adminB.phone), headers: ip(7) })).body, a.body);
  await wait(500);
  const toAdmin = sentTo(adminB.phone);
  assert.equal(toAdmin.length, 2);
  const newPersonal = personalIn(toAdmin.find(x => !x.text.includes(gpNow)).text);
  assert.ok(!serverLog.includes(newPersonal));
  assert.equal((await login(GB, 'BA100004')).status, 200);
  assert.equal((await login(GB, newPersonal)).status, 200);
  assert.equal((await login(GB, 'BA100004')).status, 401);
  // limit: the same phone again at once -> the same answer, nothing sent
  wahaSent.length = 0;
  assert.deepEqual((await j('/api/auth/forgot', { body: body(plainB.phone), headers: ip(6) })).body, a.body);
  await wait(300); assert.equal(wahaSent.length, 0);
});

test('server: login limits - per IP (429) and per group (slowed down, warning in the log); typed passwords are never logged', async () => {
  const ip = '6.6.6.6';
  for (let i = 0; i < 10; i++) assert.equal((await login(GA, 'ZZ000000', ip)).status, 401);
  assert.equal((await login(GA, 'ZZ000000', ip)).status, 429);
  assert.equal((await login(GA, 'AH100002', ip)).status, 429);                // even the right one while blocked
  for (let i = 0; i < 31; i++) await login(GB, 'ZZ000000', `5.5.${i}.1`);
  const t0 = Date.now();
  assert.equal((await login(GB, 'ZZ000000', '5.5.99.1')).status, 401); assert.ok(Date.now() - t0 >= 350, `expected a delay, got ${Date.now() - t0} ms`);
  const t1 = Date.now(); await login(GA, 'ZZ000000', '5.5.98.1');
  assert.ok(Date.now() - t1 < 300, 'the other group is not slowed down');
  assert.match(serverLog, /WARNING: more than 30 failed logins/);
  assert.match(serverLog, /failed login ip=6\.6\.6\.6 group=1/);
  assert.ok(!/ZZ000000/.test(serverLog), 'typed passwords are never logged');
});

test('server: stop', () => { server.kill(); waha.close(); });
