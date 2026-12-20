'use strict';

// Task 21 through the REAL server: who may edit a guest (an admin: yes; the group password: 403; another group: refused),
// the answer with the warning of a possible duplicate, the journal. Needs better-sqlite3 (run on the server). All data are SYNTHETIC.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-edit-http-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const dbm = require('../services/db');
const { createGroups } = require('../services/groups');
const { adminOf, groupSession } = require('./helpers/admin');

const groups = createGroups(dbm, { log: () => {} });
const A = 1;
const B = groups.createGroup({ name: 'Group Bee', slug: 'bee' }).group.id;
for (const g of [A, B]) dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(g);
const mk = (name, phone, date, g = A) => dbm.insertGuest({ name, phone, specialty: 'Дизайн', invitedBy: 'X', meetingDate: date, groupId: g });
const g1 = mk('Гость Первый', '0541120001', '07/12/26'), g2 = mk('Гость Второй', '0541120002', '07/12/26'), gB = mk('Гость Группы Б', '0541120003', '07/12/26', B);

let server, base, admin, adminB, gp;
const wait = ms => new Promise(r => setTimeout(r, ms));
const call = async (method, p, { token, body, group } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(group ? { 'X-Group-Id': String(group) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.clone().json(); } catch { /* html */ }
  return { status: r.status, body: json };
};

test('start: the real server', async () => {
  admin = adminOf(dbm, A); adminB = adminOf(dbm, B);
  const port = 39600 + Math.floor(Math.random() * 150);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', ADMIN_PASSWORD: 'adm-http-pw', WAHA_URL: 'http://127.0.0.1:1' } });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/test')).ok) break; } catch { /* not yet */ } await wait(250); }
  gp = groupSession(dbm, A);
  assert.ok((await fetch(base + '/api/test')).ok, 'server started');
});

test('an admin edits a guest; the journal and the warning work; without a session 401', async () => {
  assert.equal((await call('PUT', `/api/guests/${g1}`, { body: { name: 'x' } })).status, 401);
  const ok = await call('PUT', `/api/guests/${g1}`, { token: admin.token, body: { name: 'Гость Исправленный', phone: '', specialty: 'Врач' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body) + ' g1=' + g1); assert.equal(ok.body.guest.name, 'Гость Исправленный');
  assert.equal((await call('PUT', `/api/guests/${g1}`, { token: admin.token, body: { phone: 'bad' } })).status, 400);
  const dup = await call('PUT', `/api/guests/${g1}`, { token: admin.token, body: { phone: '0541120002' } });
  assert.equal(dup.status, 409); assert.equal(dup.body.code_name, 'possible_duplicate'); assert.equal(dup.body.who, 'Гость Второй');
  assert.equal((await call('PUT', `/api/guests/${g1}`, { token: admin.token, body: { phone: '0541120002', confirm_duplicate: true } })).status, 200);
  const h = await call('GET', `/api/guests/${g1}/changes`, { token: admin.token });
  assert.equal(h.status, 200); assert.ok(h.body.some(c => c.field === 'name' && c.new_value === 'Гость Исправленный' && c.by.name === admin.member.name));
  // the list shows the new data and the recounted visits
  const list = (await call('GET', '/api/guests?date=07/12/26', { token: admin.token })).body;
  const row = (Array.isArray(list) ? list : list.guests).find(x => x.id === g1);
  assert.equal(row.name, 'Гость Исправленный'); assert.equal(row.phone, '972541120002');
});

test('the group password (a member) cannot edit a guest or read the journal: 403', async () => {
  assert.equal((await call('PUT', `/api/guests/${g2}`, { token: gp, body: { name: 'Взлом' } })).status, 403);
  assert.equal((await call('GET', `/api/guests/${g2}/changes`, { token: gp })).status, 403);
  assert.equal(dbm.getGuestById(g2).name, 'Гость Второй');
});

test('another group: an admin of B cannot edit or read a guest of A, and the other way round', async () => {
  const r = await call('PUT', `/api/guests/${g2}`, { token: adminB.token, body: { name: 'Чужой' } });
  assert.ok([403, 404].includes(r.status), String(r.status));
  assert.equal(dbm.getGuestById(g2).name, 'Гость Второй');
  assert.equal((await call('PUT', `/api/guests/${g2}`, { token: adminB.token, group: A, body: { name: 'Чужой' } })).status, 403);   // not his group
  assert.equal((await call('GET', `/api/guests/${g2}/changes`, { token: adminB.token })).status, 404);
  assert.ok([403, 404].includes((await call('PUT', `/api/guests/${gB}`, { token: admin.token, body: { name: 'Чужой' } })).status));
  assert.equal(dbm.getGuestById(gB).name, 'Гость Группы Б');
});

test('stop the server', () => { server.kill(); });
