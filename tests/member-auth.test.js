'use strict';

// Member passwords, login, roles, rollout and "Forgot password?" (task 18).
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
const groups = createGroups(dbm, { log: () => {} });
const mauth = createMemberAuth(dbm, PEPPER);

let phoneSeq = 500100000;
const newGroup = (slug, extra = {}) => { const g = groups.createGroup({ name: `Group ${slug}`, slug, language: extra.language || 'he' }).group; return g; };
const newMember = (g, name, extra = {}) => {
  const id = dbm.insertMember({ name, name_he: extra.name_he || '', phone: '0' + (phoneSeq++), groupId: g.id });
  return dbm.getMemberById(id);
};
const adminPos = g => dbm.db.prepare('SELECT id FROM positions WHERE group_id = ? AND grants_admin = 1 ORDER BY id').get(g.id);
const plainPos = g => dbm.db.prepare('SELECT id FROM positions WHERE group_id = ? AND grants_admin = 0 ORDER BY id').get(g.id);
const giveAdmin = (g, m) => groups.setMemberPositions(m.id, [{ position_id: adminPos(g).id, is_head: 0 }]);
const dropPositions = m => groups.setMemberPositions(m.id, []);
const rowOf = id => dbm.db.prepare('SELECT * FROM members WHERE id = ?').get(id);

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

test('generation: format AA999999, never taken, repeats on collision', () => {
  for (let i = 0; i < 300; i++) assert.match(pw.randomPassword('YG'), /^[A-Z]{2}\d{6}$/);
  const seen = ['YG111111', 'YG222222'];
  const queue = ['YG111111', 'YG222222', 'YG222222', 'YG333333'];
  const got = pw.generateUnique({ name: 'Юрий Гринберг' }, p => seen.includes(p), { random: () => queue.shift() });
  assert.equal(got, 'YG333333');                                    // two taken ones were skipped
  assert.throws(() => pw.generateUnique({ name: 'A B' }, () => true, { random: () => 'AB000000', maxTries: 5 }));
  // unique inside a group for real: 400 members with the same initials, all different passwords
  const g = newGroup('uniq');
  const ms = Array.from({ length: 40 }, (_, i) => newMember(g, `Yuri Green${i}`));
  const all = new Set();
  for (const m of ms) { const p = mauth.generate(m); assert.equal(mauth.taken(g.id, p), false); mauth.setPassword(m.id, p, { sent: true }); all.add(p); }
  assert.equal(all.size, ms.length);
});

test('storage: no plain password anywhere in the DB; hash verifies; same password in another group is another lookup', () => {
  const g1 = newGroup('store-a'), g2 = newGroup('store-b');
  const m1 = newMember(g1, 'Yuri Green'), m2 = newMember(g2, 'Yosef Green');
  const p = 'YG482193';
  mauth.setPassword(m1.id, p, { sent: true });
  const row = rowOf(m1.id);
  for (const [k, v] of Object.entries(row)) assert.ok(!String(v).toUpperCase().includes(p), `column ${k} holds the password`);
  assert.match(row.password_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(pw.verifyPassword(p, row.password_hash) && pw.verifyPassword('yg 482193', row.password_hash));
  assert.ok(!pw.verifyPassword('YG482194', row.password_hash));
  assert.notEqual(pw.lookupOf(PEPPER, g1.id, p), pw.lookupOf(PEPPER, g2.id, p));
  assert.notEqual(pw.lookupOf('other-pepper', g1.id, p), pw.lookupOf(PEPPER, g1.id, p));
  // salt per record: the same password gives a different hash
  mauth.setPassword(m2.id, p, { sent: true });
  assert.notEqual(rowOf(m2.id).password_hash, row.password_hash);
  // the unique index: two active members of one group cannot share a lookup
  const m3 = newMember(g1, 'Yoram Green');
  assert.throws(() => dbm.db.prepare('UPDATE members SET password_lookup = ? WHERE id = ?').run(row.password_lookup, m3.id), /UNIQUE/);
});

test('login by password: own group only, case/space tolerant, wrong password refused, deactivation removes the password', () => {
  const g1 = newGroup('log-a'), g2 = newGroup('log-b');
  const a = newMember(g1, 'Dan Levi A'), b = newMember(g2, 'Dan Levi B');
  mauth.setPassword(a.id, 'DL111111', { sent: true });
  mauth.setPassword(b.id, 'DL222222', { sent: true });
  assert.equal(mauth.login(g1.id, 'DL111111').id, a.id);
  assert.equal(mauth.login(g1.id, ' dl 111111 ').id, a.id);
  assert.equal(mauth.login(g1.id, 'DL222222'), null);               // the password of another group
  assert.equal(mauth.login(g2.id, 'DL111111'), null);
  assert.equal(mauth.login(g1.id, 'DL111112'), null);
  assert.equal(mauth.login(g1.id, 'password'), null);
  assert.ok(rowOf(a.id).last_login_at);
  dbm.setMemberActive(a.id, 0);
  assert.equal(mauth.login(g1.id, 'DL111111'), null);
  assert.equal(rowOf(a.id).password_hash, null);                    // no stale secret
});

test('role comes from the positions on every call: grants_admin = admin, none = member, taking it away takes it away', () => {
  const g = newGroup('roles');
  const m = newMember(g, 'Role Man');
  mauth.setPassword(m.id, 'RM123456', { sent: true });
  const tok = mauth.issueToken(mauth.login(g.id, 'RM123456'));
  assert.equal(mauth.resolveToken(tok).role, 'member');
  giveAdmin(g, m);
  assert.equal(mauth.resolveToken(tok).role, 'admin');              // the same token, new role
  groups.setMemberPositions(m.id, [{ position_id: plainPos(g).id, is_head: 0 }]);
  assert.equal(mauth.resolveToken(tok).role, 'member');
  dropPositions(m);
  assert.equal(mauth.resolveToken(tok).role, 'member');
  // tokens: tampered, expired, wrong group claim, deactivated member
  assert.equal(mauth.resolveToken(tok.slice(0, -2) + 'xx'), null);
  assert.equal(mauth.resolveToken('m1.' + Buffer.from('{}').toString('base64url') + '.abc'), null);
  assert.equal(pw.verifySession(PEPPER, pw.signSession(PEPPER, { memberId: m.id, groupId: g.id }, { now: () => Date.now() - 31 * 86400 * 1000 })), null);
  assert.equal(pw.verifySession('another', tok), null);
  assert.ok(pw.verifySession(PEPPER, pw.signSession(PEPPER, { memberId: m.id, groupId: g.id }, { now: () => Date.now() - 29 * 86400 * 1000 })));
  dbm.setMemberActive(m.id, 0);
  assert.equal(mauth.resolveToken(tok), null);
});

// ─── 2. Rollout engine ───────────────────────────────────────────────────────────────────────────────────

function mailerFor(g, over = {}) {
  const sent = [], sleeps = [], logs = [];
  const state = { status: 'WORKING', failFor: new Set() };
  const wa = () => ({
    getSessionStatus: async () => state.status,
    sendMessage: async (phone, text) => { if (state.failFor.has(phone)) throw new Error('boom'); sent.push({ phone, text }); return {}; },
  });
  const log = { log: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) };
  const mailer = createPasswordMailer({
    dbm, groups, mauth, wa, baseUrl: 'https://example.test', testPhone: () => '0509999999', log,
    sleep: async ms => { sleeps.push(ms); }, rand: (lo, hi) => hi, ...over,
  });
  return { mailer, sent, sleeps, logs, state };
}
const finish = async (mailer, gid) => { await mailer.jobs.get(gid).promise; return mailer.jobs.get(gid); };
const passwordIn = text => /[A-Z]{2}\d{6}/.exec(text)[0];

test('rollout: batches of 10, 10-50 s between messages, 5-10 min between batches, progress, no duplicates on a rerun', async () => {
  const g = newGroup('roll'); const ms = Array.from({ length: 25 }, (_, i) => newMember(g, `Member Number${i}`));
  const { mailer, sent, sleeps, logs } = mailerFor(g);
  const r = await mailer.start(g.id);
  assert.equal(r.started, true);
  assert.equal(r.job.total, 25); assert.equal(r.job.batches, 3);
  const job = await finish(mailer, g.id);
  assert.equal(job.state, 'done'); assert.equal(job.sent, 25);
  assert.equal(sent.length, 25);
  assert.equal(sleeps.length, 24);
  sleeps.forEach((ms, i) => {
    const batchGap = (i + 1) % 10 === 0;
    if (batchGap) assert.ok(ms >= 300_000 && ms <= 600_000, `pause ${i}: ${ms}`);
    else assert.ok(ms >= 10_000 && ms <= 50_000, `pause ${i}: ${ms}`);
  });
  assert.equal(sleeps.filter(ms => ms >= 300_000).length, 2);
  // the message: who, the link with the group, the group name, the password, a warning
  const first = sent[0].text;
  assert.match(first, /https:\/\/example\.test\/login\?group=roll/);
  assert.ok(first.includes(g.name)); assert.match(first, /סיסמה/);
  // every member can sign in with the password they got, and only with it
  for (const s of sent) {
    const m = dbm.db.prepare('SELECT * FROM members WHERE group_id = ? AND phone = ?').get(g.id, dbm.normalizePhone(s.phone));
    assert.ok(mauth.login(g.id, passwordIn(s.text)), 'sent password does not log in');
    assert.ok(rowOf(m.id).password_sent_at);
  }
  // nothing in the log carries a password
  for (const s of sent) assert.ok(!logs.join('\n').includes(passwordIn(s.text)));
  // a rerun sends to nobody
  sent.length = 0;
  const again = await mailer.start(g.id);
  assert.equal(again.nothing, true); assert.equal(sent.length, 0);
  assert.equal(mailer.status(g.id).pending, 0);
  void ms;
});

test('rollout: refused without a WORKING WhatsApp; a failed message is retried on the next run only; 3 failures in a row stop it', async () => {
  const g = newGroup('roll2'); const ms = Array.from({ length: 5 }, (_, i) => newMember(g, `Retry Man${i}`));
  const { mailer, sent, state } = mailerFor(g);
  state.status = 'SCAN_QR_CODE';
  const no = await mailer.start(g.id);
  assert.equal(no.error, 'whatsapp_not_working'); assert.equal(no.status, 'SCAN_QR_CODE'); assert.equal(sent.length, 0);
  assert.equal(mailer.status(g.id).with_password, 0);
  state.status = 'WORKING'; state.failFor.add(ms[2].phone);
  await mailer.start(g.id); const j1 = await finish(mailer, g.id);
  assert.equal(j1.sent, 4); assert.equal(j1.failed, 1);
  assert.equal(rowOf(ms[2].id).password_hash, null);               // a failed send leaves no password behind
  state.failFor.clear(); sent.length = 0;
  await mailer.start(g.id); const j2 = await finish(mailer, g.id);
  assert.equal(j2.sent, 1); assert.equal(sent.length, 1);          // only the one that was missing
  // three failures in a row: aborted
  const g2 = newGroup('roll3'); const m2 = Array.from({ length: 6 }, (_, i) => newMember(g2, `Down Man${i}`));
  const b = mailerFor(g2); m2.forEach(m => b.state.failFor.add(m.phone));
  await b.mailer.start(g2.id); const j3 = await finish(b.mailer, g2.id);
  assert.equal(j3.state, 'aborted'); assert.equal(j3.failed, 3);
});

test('rollout: test mode sends to the test phone (with a service line), real phones get nothing; one member can get a new password', async () => {
  const g = newGroup('roll4'); const m = newMember(g, 'Test Man');
  dbm.db.prepare('UPDATE groups SET test_mode = 1 WHERE id = ?').run(g.id);
  const { mailer, sent, state } = mailerFor(g);
  await mailer.start(g.id); await finish(mailer, g.id);
  assert.equal(sent.length, 1); assert.equal(sent[0].phone, '0509999999'); assert.match(sent[0].text, /\[בדיקה\]/);
  dbm.db.prepare('UPDATE groups SET test_mode = 0 WHERE id = ?').run(g.id);
  // a new password replaces the old one: the old one stops working
  const old = passwordIn(sent[0].text);
  assert.ok(mauth.login(g.id, old));
  const r = await mailer.sendNew(g.id, m.id);
  assert.equal(r.success, true);
  const fresh = passwordIn(sent[1].text);
  assert.equal(sent[1].phone, m.phone);
  assert.notEqual(fresh, old);
  assert.equal(mauth.login(g.id, old), null); assert.ok(mauth.login(g.id, fresh));
  state.status = 'STOPPED';
  assert.equal((await mailer.sendNew(g.id, m.id)).error, 'whatsapp_not_working');
  // another group's member is not reachable through this group
  const other = newMember(newGroup('roll5'), 'Other Man');
  assert.equal((await mailer.sendNew(g.id, other.id)).code, 404);
});

test('forgot password: the new password waits in a second slot; the old works until the first login with the new one', async () => {
  const g = newGroup('forgot'); const m = newMember(g, 'Forgot Man'); const stranger = newMember(g, 'Stranger Man');
  mauth.setPassword(m.id, 'FM111111', { sent: true });
  let t = 1_000_000;
  const { mailer, sent, logs, state } = mailerFor(g, { now: () => t });
  // unknown / foreign phone: nothing is sent
  assert.equal((await mailer.forgot(g.id, '0501234567', '1.1.1.1')).why, 'no_member');
  assert.equal(sent.length, 0);
  const r = await mailer.forgot(g.id, m.phone, '1.1.1.1');
  assert.equal(r.sent, true);
  assert.equal(sent.length, 1); assert.equal(sent[0].phone, m.phone);               // only the phone of the card
  const fresh = passwordIn(sent[0].text);
  assert.ok(mauth.login(g.id, 'FM111111'), 'old password must still work');          // nobody can switch it off from outside
  assert.ok(rowOf(m.id).password_next_hash);
  assert.notEqual(fresh, 'FM111111');
  assert.equal(mauth.login(g.id, 'FM111111').id, m.id);
  // the first login with the new password makes it the only one
  assert.equal(mauth.login(g.id, fresh).id, m.id);
  assert.equal(mauth.login(g.id, 'FM111111'), null);
  assert.equal(rowOf(m.id).password_next_hash, null);
  assert.equal(mauth.login(g.id, fresh).id, m.id);
  // both passwords are unique in the group
  assert.equal(mauth.taken(g.id, fresh), true);
  // limits: not more than once in 15 minutes, 3 a day; IP 5 an hour; the answer to the caller is decided by the route
  t += 60_000;
  assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).why, 'phone_limit');
  t += 16 * 60_000; assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).sent, true);
  t += 16 * 60_000; assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).sent, true);
  t += 16 * 60_000; assert.equal((await mailer.forgot(g.id, m.phone, '2.2.2.2')).why, 'phone_limit');   // the 4th in a day
  assert.ok(logs.some(l => /over the limit/.test(l)));
  for (let i = 0; i < 5; i++) await mailer.forgot(g.id, `050765432${i}`, '3.3.3.3');
  assert.equal((await mailer.forgot(g.id, stranger.phone, '3.3.3.3')).why, 'ip_limit');
  assert.equal((await mailer.forgot(g.id, stranger.phone, '4.4.4.4')).sent, true);
  // WhatsApp down: nothing sent, a warning for the admins
  t += 2 * 86400_000; state.status = 'SCAN_QR_CODE'; const n = sent.length;
  assert.equal((await mailer.forgot(g.id, m.phone, '5.5.5.5')).why, 'whatsapp');
  assert.equal(sent.length, n);
  assert.ok(mailer.status(g.id).warnings.length >= 1);
  for (const s of sent) assert.ok(!logs.join('\n').includes(passwordIn(s.text)));
});

test('legacy switch: scripts/disable-legacy-admin.js sets the flag in the DB', () => {
  const { spawnSync } = require('child_process');
  const run = a => spawnSync(process.execPath, ['scripts/disable-legacy-admin.js', ...a], { cwd: ROOT, env: { ...process.env, DB_PATH: process.env.DB_PATH }, encoding: 'utf8' });
  assert.equal(dbm.getFlag('legacy_admin_disabled'), '');
  const off = run([]);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(dbm.getFlag('legacy_admin_disabled'), '1');
  assert.match(run(['--status']).stdout, /DISABLED/);
  run(['--enable']);
  assert.equal(dbm.getFlag('legacy_admin_disabled'), '0');
});

// ─── 3. The real server ──────────────────────────────────────────────────────────────────────────────────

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
const H = token => ({ Authorization: 'Bearer ' + token });
const ownerH = (gid) => ({ Authorization: 'Bearer ' + require('../services/authGuard').makeOwnerToken('owner-pw'), ...(gid ? { 'X-Group-Id': String(gid) } : {}) });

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

// Two active groups with members: A (group 1 is the legacy one), B.
const GA = 1; let GB, memberA, adminA, memberB, adminB, tokMember, tokAdmin;
test('server: set up groups, passwords and sign in', async () => {
  const gb = newGroup('srv-b'); GB = gb.id;
  dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id IN (?, ?)").run(GA, GB);
  dbm.db.prepare('UPDATE groups SET test_mode = 0 WHERE id = ?').run(GA);        // group 1 starts in test mode: messages would go to the test phone
  wahaSessions[groups.getGroup(GA).waha_session] = 'WORKING';
  wahaSessions[gb.waha_session] = 'WORKING';
  memberA = newMember(groups.getGroup(GA), 'Plain Member');
  adminA = newMember(groups.getGroup(GA), 'Admin Head'); giveAdmin(groups.getGroup(GA), adminA);
  memberB = newMember(gb, 'Beta Member'); adminB = newMember(gb, 'Beta Admin'); giveAdmin(gb, adminB);
  mauth.setPassword(memberA.id, 'PM100001', { sent: true }); mauth.setPassword(adminA.id, 'AH100002', { sent: true });
  mauth.setPassword(memberB.id, 'BM100003', { sent: true }); mauth.setPassword(adminB.id, 'BA100004', { sent: true });

  assert.deepEqual((await j('/api/auth/groups')).body.map(g => g.id).sort(), [GA, GB].sort());
  const ok = await login(GA, 'PM100001');
  assert.equal(ok.status, 200); assert.equal(ok.body.role, 'member'); assert.ok(ok.body.token.startsWith('m1.'));
  tokMember = ok.body.token;
  const adm = await login(GA, 'AH100002');
  assert.equal(adm.body.role, 'admin'); tokAdmin = adm.body.token;
  assert.equal((await login(GA, 'BM100003')).status, 401);                 // the password of another group
  assert.equal((await login(GA, 'PM999999')).status, 401);
  assert.equal((await login(GB, 'PM100001')).status, 401);
  assert.equal((await login(GA, '')).status, 401);
  assert.equal((await login(999999, 'PM100001')).status, 401);
  assert.equal((await j('/api/auth/login', { body: { group: 'srv-b', password: 'BM100003' }, headers: { 'X-Real-IP': '8.8.8.8' } })).status, 200);
  // a setup group is not offered and does not accept logins
  const gs = newGroup('srv-setup'); const ms = newMember(gs, 'Setup Man'); mauth.setPassword(ms.id, 'SM100005', { sent: true });
  assert.equal((await login(gs.id, 'SM100005')).status, 401);
  assert.ok(!(await j('/api/auth/groups')).body.some(g => g.id === gs.id));
});

test('server: no password hash or lookup in any response; /api/auth/me', async () => {
  for (const url of ['/api/members', `/api/members/${memberA.id}`, '/api/group', '/api/positions']) {
    const r = await j(url, { headers: H(tokAdmin) });
    assert.equal(r.status, 200, url);
    assert.ok(!/password_hash|password_lookup|password_next_hash|password_next_lookup|scrypt\$/.test(JSON.stringify(r.body)), url);
  }
  const list = (await j('/api/members', { headers: H(tokAdmin) })).body;
  const me = list.find(m => m.id === memberA.id);
  assert.ok('password_sent_at' in me && 'last_login_at' in me && me.last_login_at);        // what the "who signed in" columns need
  const info = (await j('/api/auth/me', { headers: H(tokMember) })).body;
  assert.equal(info.role, 'member'); assert.equal(info.member_id, memberA.id); assert.equal(info.group_id, GA);
  assert.equal((await j('/api/auth/me')).status, 401);
});

test('server: a member reads the whole group but changes only his own card', async () => {
  const mh = H(tokMember);
  for (const url of ['/api/members', '/api/guests', '/api/group', '/api/positions', '/api/settings', '/api/presentations', '/api/group-value', '/api/meetings', '/api/mail-review', '/api/voting/results']) {
    assert.equal((await j(url, { headers: mh })).status, 200, `GET ${url}`);
  }
  assert.ok((await j('/api/members', { headers: mh })).body.length >= 4);
  // own card: profession, birthday, socials
  const p = await j(`/api/members/${memberA.id}/profile`, { method: 'PATCH', headers: mh, body: { profession: 'Designer', birthday: '01/02' } });
  assert.equal(p.status, 200); assert.equal(rowOf(memberA.id).profession, 'Designer');
  assert.equal((await j(`/api/members/${memberA.id}/socials`, { method: 'PUT', headers: mh, body: { socials: [{ platform: 'site', url: 'https://x.test' }] } })).status, 200);
  // not his phone, not his activity, not his positions, not other members, not group data
  assert.equal((await j(`/api/members/${memberA.id}/profile`, { method: 'PATCH', headers: mh, body: { phone: '0509998877' } })).status, 403);
  assert.equal((await j(`/api/members/${memberA.id}/profile`, { method: 'PATCH', headers: mh, body: { active: 0 } })).status, 403);
  assert.equal((await j(`/api/members/${memberA.id}/profile`, { method: 'PATCH', headers: mh, body: { profession: 'Designer', phone: memberA.phone } })).status, 200);   // the same phone is not a change
  assert.equal((await j(`/api/members/${memberA.id}/positions`, { method: 'PUT', headers: mh, body: { positions: [{ position_id: adminPos(groups.getGroup(GA)).id }] } })).status, 403);
  assert.equal((await j(`/api/members/${memberA.id}`, { method: 'PUT', headers: mh, body: { name: 'X', phone: memberA.phone } })).status, 403);
  assert.equal((await j(`/api/members/${adminA.id}/profile`, { method: 'PATCH', headers: mh, body: { profession: 'Hacked' } })).status, 403);
  assert.equal((await j(`/api/members/${adminA.id}/socials`, { method: 'PUT', headers: mh, body: { socials: [] } })).status, 403);
  assert.equal((await j(`/api/members/${adminA.id}`, { method: 'DELETE', headers: mh })).status, 403);
  assert.equal(rowOf(adminA.id).profession, '');
  for (const [m, u, b] of [['POST', '/api/members', { name: 'N', phone: '0501111111' }], ['PUT', '/api/group', { name: 'Hijack' }], ['PUT', '/api/settings', { key: 'x', value: 'y' }],
    ['POST', '/api/presentations', {}], ['POST', '/api/group-value', {}], ['POST', '/api/voting/open', {}], ['POST', '/api/send-voting', {}],
    ['POST', '/api/passwords/send', {}], ['POST', `/api/members/${adminA.id}/password/send`, {}], ['DELETE', '/api/guests/00000000-0000-0000-0000-000000000000', undefined],
    ['POST', `/api/members/${adminA.id}/wish-birthday`, {}], ['GET', '/api/waha/qr', undefined]]) {
    assert.equal((await j(u, { method: m, headers: mh, body: b })).status, 403, `${m} ${u}`);
  }
  assert.equal(groups.getGroup(GA).name !== 'Hijack', true);
  // other group: not visible, not reachable
  assert.equal((await j(`/api/members?group_id=${GB}`, { headers: mh })).status, 403);
  assert.equal((await j('/api/members', { headers: { ...mh, 'X-Group-Id': String(GB) } })).status, 403);
  assert.equal((await j(`/api/members/${memberB.id}`, { headers: mh })).status, 404);
  assert.equal((await j(`/api/members/${memberB.id}/profile`, { method: 'PATCH', headers: mh, body: { profession: 'x' } })).status, 404);
  assert.ok(!(await j('/api/members', { headers: mh })).body.some(m => m.group_id === GB));
  // no owner panel for a member
  assert.equal((await j('/api/owner/groups', { headers: mh })).status, 403);
});

test('server: an admin of the group works in his group only; the position decides, and taking it away works at the next request', async () => {
  const ah = H(tokAdmin);
  assert.equal((await j('/api/group', { method: 'PUT', headers: ah, body: { address: 'Main st' } })).status, 200);
  assert.equal((await j(`/api/members/${memberA.id}`, { method: 'PUT', headers: ah, body: { name: memberA.name, phone: memberA.phone, profession: 'Boss' } })).status, 200);
  assert.equal((await j(`/api/members?group_id=${GB}`, { headers: ah })).status, 403);
  assert.equal((await j(`/api/members/${memberB.id}`, { method: 'PUT', headers: ah, body: { name: 'x', phone: memberB.phone } })).status, 404);
  assert.equal((await j(`/api/members/${memberB.id}`, { method: 'DELETE', headers: ah })).status, 404);
  assert.equal(rowOf(memberB.id).active, 1);
  assert.equal((await j(`/api/members/${memberB.id}/password/send`, { method: 'POST', headers: ah })).status, 404);
  // not the owner's things
  assert.equal((await j('/api/owner/groups', { headers: ah })).status, 403);
  assert.equal((await j('/api/owner/groups/1/status', { method: 'POST', headers: ah, body: { status: 'active' } })).status, 403);
  // the position is taken away: the very next request is a member's
  dropPositions(adminA);
  assert.equal((await j('/api/group', { method: 'PUT', headers: ah, body: { address: 'Hack st' } })).status, 403);
  assert.equal((await j('/api/group', { headers: ah })).status, 200);
  giveAdmin(groups.getGroup(GA), adminA);
  assert.equal((await j('/api/group', { method: 'PUT', headers: ah, body: { address: 'Main st' } })).status, 200);
});

test('server: rollout and re-issue through the API; no WhatsApp, no rollout; owner can do it for a group', async () => {
  const ah = H(tokAdmin); const oh = ownerH(GA);
  // the bulk rollout is the owner's: a group admin (and a member) cannot start it or read its progress
  assert.equal((await j('/api/passwords/send', { method: 'POST', headers: ah })).status, 403);
  assert.equal((await j('/api/passwords/status', { headers: ah })).status, 403);
  assert.equal((await j('/api/passwords/send', { method: 'POST', headers: H(tokMember) })).status, 403);
  const fresh = newMember(groups.getGroup(GA), 'Fresh Person');
  wahaSessions[groups.getGroup(GA).waha_session] = 'SCAN_QR_CODE';
  const no = await j('/api/passwords/send', { method: 'POST', headers: oh });
  assert.equal(no.status, 409); assert.equal(no.body.error, 'whatsapp_not_working');
  wahaSessions[groups.getGroup(GA).waha_session] = 'WORKING';
  wahaSent.length = 0;
  const go = await j('/api/passwords/send', { method: 'POST', headers: oh });
  assert.equal(go.status, 200);
  for (let i = 0; i < 40; i++) { const s = (await j('/api/passwords/status', { headers: oh })).body; if (s.job && s.job.state !== 'running') break; await wait(100); }
  const st = (await j('/api/passwords/status', { headers: oh })).body;
  assert.equal(st.job.state, 'done'); assert.equal(st.pending, 0);
  assert.equal(sentTo(fresh.phone).length, 1);
  assert.equal(sentTo(memberA.phone).length, 0);                           // had a password already: not messaged
  const pass = passwordIn(sentTo(fresh.phone)[0].text);
  assert.equal((await login(GA, pass)).status, 200);
  assert.ok(!serverLog.includes(pass), 'the password must not be logged');
  // "send a new password" to one member
  assert.equal((await j(`/api/members/${memberA.id}/password/send`, { method: 'POST', headers: ah })).status, 403);   // not for a group admin
  const r = await j(`/api/members/${memberA.id}/password/send`, { method: 'POST', headers: oh });
  assert.equal(r.status, 200);
  const newPass = passwordIn(sentTo(memberA.phone)[0].text);
  assert.equal((await login(GA, 'PM100001')).status, 401);
  assert.equal((await login(GA, newPass)).status, 200);
  assert.ok(!serverLog.includes(newPass));
  // the owner does it for group B through the owner API
  const nb = newMember(groups.getGroup(GB), 'Late Beta'); wahaSent.length = 0;
  assert.equal((await j(`/api/owner/groups/${GB}/passwords/send`, { method: 'POST', headers: ownerH() })).status, 200);
  for (let i = 0; i < 40; i++) { const s = (await j(`/api/owner/groups/${GB}/passwords/status`, { headers: ownerH() })).body; if (s.job && s.job.state !== 'running') break; await wait(100); }
  assert.equal(sentTo(nb.phone).length, 1);
  assert.equal((await j(`/api/owner/groups/${GB}/passwords/send`, { method: 'POST', headers: ah })).status, 403);
  tokMember = (await login(GA, newPass)).body.token;
});

test('server: profile.html hole is closed - card changes need a session; reads stay public', async () => {
  const id = memberA.id; const before = rowOf(id).profession;
  const w = [['PATCH', `/api/members/${id}/profile`, { profession: 'Hacked' }], ['PUT', `/api/members/${id}/socials`, { socials: [{ platform: 'site', url: 'https://evil.test' }] }]];
  for (const [method, url, body] of w) assert.equal((await j(url, { method, body })).status, 401, `${method} ${url} without a token`);
  const photo = await fetch(`${base}/api/members/${id}/photo`, { method: 'POST', body: new FormData() });
  assert.equal(photo.status, 401);
  assert.equal(rowOf(id).profession, before);
  // a member of ANOTHER group: the card is not in his group (404); another member of the same group: 403 (covered above)
  const other = (await login(GB, 'BM100003')).body.token;
  assert.equal((await j(`/api/members/${id}/profile`, { method: 'PATCH', headers: H(other), body: { profession: 'X' } })).status, 404);
  assert.equal(rowOf(id).profession, before);
  // public reads still work (member.html, voting.html, profile.html loading)
  assert.equal((await j(`/api/members/${id}`)).status, 200);
  assert.equal((await j(`/api/members/${id}/socials`)).status, 200);
  assert.equal((await j('/api/members')).status, 200);
});

test('server: test mode switch is the owner\'s: group admin cannot, owner can; it changes where messages go', async () => {
  const body = { test_mode: true };
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: H(tokAdmin), body })).status, 403);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', body })).status, 401);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: ownerH(), body: { test_mode: 'yes' } })).status, 400);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: ownerH(), body })).body.test_mode, 1);
  assert.equal(groups.getGroup(GA).test_mode, 1);
  assert.equal((await j('/api/owner/groups', { headers: ownerH() })).body.find(g => g.id === GA).test_mode, 1);
  assert.equal((await j(`/api/owner/groups/${GA}/test-mode`, { method: 'POST', headers: ownerH(), body: { test_mode: false } })).body.test_mode, 0);
  assert.equal(groups.getGroup(GA).test_mode, 0);
  assert.equal((await j(`/api/owner/groups/999999/test-mode`, { method: 'POST', headers: ownerH(), body })).status, 404);
});

test('server: "Forgot password?" answers the same for a member, a stranger and nobody; sends only to the phone on the card', async () => {
  const body = ph => ({ group_id: GB, phone: ph });
  const ip = n => ({ 'X-Real-IP': `7.7.7.${n}` });
  wahaSent.length = 0;
  const a = await j('/api/auth/forgot', { body: body(memberB.phone), headers: ip(1) });
  const b = await j('/api/auth/forgot', { body: body('0508887766'), headers: ip(2) });
  const c = await j('/api/auth/forgot', { body: body(memberA.phone), headers: ip(3) });       // a member of ANOTHER group
  const d = await j('/api/auth/forgot', { body: { group_id: 424242, phone: memberB.phone }, headers: ip(4) });
  const e = await j('/api/auth/forgot', { body: body('abc'), headers: ip(5) });
  for (const r of [b, c, d, e]) { assert.equal(r.status, a.status); assert.deepEqual(r.body, a.body); }
  assert.equal(a.status, 200);
  await wait(500);
  assert.equal(sentTo(memberB.phone).length, 1);
  assert.equal(wahaSent.filter(x => x.chatId !== `${dbm.normalizePhone(memberB.phone)}@c.us`).length, 0);   // nobody else got anything
  const newPass = passwordIn(sentTo(memberB.phone)[0].text);
  assert.ok(!serverLog.includes(newPass));
  assert.equal((await login(GB, 'BM100003')).status, 200);                    // the old one still works...
  assert.equal((await login(GB, newPass)).status, 200);                       // ...until the new one is used
  assert.equal((await login(GB, 'BM100003')).status, 401);
  // limit: the same phone again at once -> the same answer, nothing sent
  wahaSent.length = 0;
  const again = await j('/api/auth/forgot', { body: body(memberB.phone), headers: ip(6) });
  assert.deepEqual(again.body, a.body);
  await wait(300); assert.equal(wahaSent.length, 0);
});

test('server: login limits - per IP (429) and per group (slowed down, warning in the log)', async () => {
  const ip = '6.6.6.6';
  for (let i = 0; i < 10; i++) assert.equal((await login(GA, 'ZZ000000', ip)).status, 401);
  const blocked = await login(GA, 'ZZ000000', ip);
  assert.equal(blocked.status, 429);
  assert.equal((await login(GA, 'PM100001', ip)).status, 429);                // even the right one while blocked
  // per group: 31 failures from different addresses, then every attempt on that group waits
  for (let i = 0; i < 31; i++) await login(GB, 'ZZ000000', `5.5.${i}.1`);
  const t0 = Date.now();
  const slow = await login(GB, 'ZZ000000', '5.5.99.1');
  assert.equal(slow.status, 401); assert.ok(Date.now() - t0 >= 350, `expected a delay, got ${Date.now() - t0} ms`);
  const t1 = Date.now(); await login(GA, 'ZZ000000', '5.5.98.1');
  assert.ok(Date.now() - t1 < 300, 'the other group is not slowed down');
  assert.match(serverLog, /WARNING: more than 30 failed logins/);
  assert.match(serverLog, /failed login ip=6\.6\.6\.6 group=1/);
  assert.ok(!/ZZ000000/.test(serverLog), 'typed passwords are never logged');
});

test('server: ADMIN_PASSWORD works until it is switched off, then it does not', async () => {
  const via = await login(GA, 'legacy-pw', '4.4.4.1');
  assert.equal(via.status, 200); assert.equal(via.body.legacy, true);
  const t = via.body.token;
  assert.equal((await j('/api/group', { headers: H(t) })).status, 200);
  assert.equal((await j('/api/auth/me', { headers: H(t) })).body.legacy, true);
  assert.equal((await j('/api/admin/login', { body: { password: 'legacy-pw' }, headers: { 'X-Real-IP': '4.4.4.2' } })).status, 200);
  assert.equal((await login(GB, 'legacy-pw', '4.4.4.3')).status, 401);        // it is the admin of group 1 only
  assert.equal((await j(`/api/members?group_id=${GB}`, { headers: H(t) })).status, 403);
  dbm.setFlag('legacy_admin_disabled', '1');
  assert.equal((await j('/api/group', { headers: H(t) })).status, 401);        // the old token is dead at once
  assert.equal((await login(GA, 'legacy-pw', '4.4.4.4')).status, 401);
  assert.equal((await j('/api/admin/login', { body: { password: 'legacy-pw' }, headers: { 'X-Real-IP': '4.4.4.5' } })).status, 401);
  assert.equal((await login(GA, 'AH100002', '4.4.4.6')).status, 200);          // personal passwords go on working
  assert.equal((await j('/api/owner/groups', { headers: ownerH() })).status, 200);   // the owner too
  dbm.setFlag('legacy_admin_disabled', '0');
});

test('server: stop', () => { server.kill(); waha.close(); });
