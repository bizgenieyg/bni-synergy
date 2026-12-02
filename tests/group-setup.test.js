'use strict';

// Connecting a group (task 17f): group selector isolation, creation, activation checklist, setup groups run nothing,
// import of members and guest history. Runs the real server against a fake WAHA. Needs better-sqlite3 (run on the server).
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'setup17f-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const dbm = require('../services/db');
const { createGroups } = require('../services/groups');
const groupSetup = require('../services/groupSetup');
const importer = require('../services/importer');
const { createGroupScheduler } = require('../services/groupScheduler');
const { computeVisitCounts } = require('../services/visitCounts');
const auth = require('../services/authGuard');
const groups = createGroups(dbm, { log: () => {} });

const A = 1;
const B = groups.createGroup({ name: 'Hebrew Group', slug: 'hebrew' }).group.id;
const { adminOf } = require('./helpers/admin');
const adminH = (extra = {}) => ({ Authorization: 'Bearer ' + adminOf(dbm, 1).token, ...extra });       // a group admin (bound to group 1)
const ownerH = (extra = {}) => ({ Authorization: 'Bearer ' + auth.makeOwnerToken('owner-pw'), ...extra });       // the platform owner

// ─── fake WAHA: sessions with a status, create (can fail), records every send ─────────────────────────────
const sessions = {};          // name -> status
const sent = [];              // [{ url, body }]
const created = [];
let failCreate = false;
const waha = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; });
  req.on('end', () => {
    let body = {}; try { body = JSON.parse(b || '{}'); } catch {}
    res.setHeader('Content-Type', 'application/json');
    const m = /^\/api\/sessions\/([^/]+)$/.exec(req.url);
    if (req.method === 'GET' && m) {
      if (!sessions[m[1]]) { res.statusCode = 404; return res.end('{}'); }
      return res.end(JSON.stringify({ status: sessions[m[1]] }));
    }
    if (req.method === 'POST' && req.url === '/api/sessions') {
      if (failCreate) { res.statusCode = 500; return res.end('{}'); }
      created.push(body.name); sessions[body.name] = 'SCAN_QR_CODE'; res.statusCode = 201; return res.end('{}');
    }
    sent.push({ url: req.url, body });
    res.end('{}');
  });
});
const sentTo = phone => sent.filter(m => m.body.chatId === `${phone}@c.us`);

let server, base, wahaPort;
const j = async (p, opts = {}) => {
  const r = await fetch(base + p, { ...opts, headers: { ...(opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const post = (p, body, headers) => j(p, { method: 'POST', body: JSON.stringify(body), headers });
const wait = ms => new Promise(r => setTimeout(r, ms));
const fakeWaha = { async getSession(n) { return { status: sessions[n] || 'NOT_FOUND' }; }, async createSession(n) { if (failCreate) throw new Error('WAHA answered 500'); created.push(n); sessions[n] = 'SCAN_QR_CODE'; return { created: true }; } };

test('start: fake WAHA and the server', async () => {
  await new Promise(r => waha.listen(0, '127.0.0.1', r));
  wahaPort = waha.address().port;
  const port = 39800 + Math.floor(Math.random() * 600);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', GROUP_PASSWORD_KEY: 'test-group-key', ADMIN_PASSWORD: 'setup-pw', OWNER_PASSWORD: 'owner-pw', WAHA_URL: `http://127.0.0.1:${wahaPort}`, MAIL_INTAKE_SECRET: '' } });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/test')).ok) return; } catch {} await wait(250); }
  assert.fail('server did not start');
});

// ─── 1. Group selector: a request for group X never reads or changes group Y ──────────────────────────

test('selector: requests with group_id A neither read nor change data of B, and the other way round', async () => {
  const ma = dbm.insertMember({ name: 'Member Of A', phone: '0501000001', groupId: A });
  const mb = dbm.insertMember({ name: 'Member Of B', phone: '0502000002', groupId: B });
  const ga = dbm.insertGuest({ name: 'Guest Of A', phone: '0541000001', meetingDate: '02/11/25', groupId: A, invitedByMemberId: ma });
  const gb = dbm.insertGuest({ name: 'Guest Of B', phone: '0542000002', meetingDate: '02/11/25', groupId: B, invitedByMemberId: mb });
  const asA = { 'X-Group-Id': String(A) }, asB = { 'X-Group-Id': String(B) };

  const la = await j('/api/members', { headers: ownerH(asA) });
  const lb = await j('/api/members', { headers: ownerH(asB) });
  const mine = list => list.map(m => m.name).filter(n => / Of [AB]$/.test(n));     // group 1 also has its real seeded members
  assert.deepEqual(mine(la.body), ['Member Of A']);
  assert.deepEqual(lb.body.map(m => m.name), ['Member Of B']);
  assert.ok(la.body.length > 1 && !la.body.some(m => m.id === mb));
  assert.deepEqual((await j('/api/guests', { headers: ownerH(asA) })).body.map(g => g.name), ['Guest Of A']);
  assert.deepEqual((await j('/api/guests', { headers: ownerH(asB) })).body.map(g => g.name), ['Guest Of B']);
  // the same through the ?group_id= parameter
  assert.deepEqual((await j(`/api/members?group_id=${B}`, { headers: ownerH() })).body.map(m => m.name), ['Member Of B']);

  // changes addressed by id of the OTHER group are refused and change nothing
  const put = await j(`/api/members/${mb}`, { method: 'PUT', headers: ownerH(asA), body: JSON.stringify({ name: 'Hacked', phone: '0502000002' }) });
  assert.equal(put.status, 404);
  assert.equal((await j(`/api/members/${mb}`, { method: 'DELETE', headers: ownerH(asA) })).status, 404);
  assert.equal((await j(`/api/guests/${gb}`, { method: 'DELETE', headers: ownerH(asA) })).status, 404);
  assert.equal((await j(`/api/guests/${gb}/wa-toggle`, { method: 'PATCH', headers: ownerH(asA) })).status, 404);
  assert.equal(dbm.getMemberById(mb).name, 'Member Of B');
  assert.ok(dbm.getGuestById(gb));
  // and the allowed direction works
  assert.equal((await j(`/api/guests/${ga}`, { method: 'DELETE', headers: ownerH(asA) })).status, 200);
  assert.equal(dbm.getGuestById(ga), undefined);

  // group settings of A change A only
  const nameB = groups.getGroup(B).name;
  assert.equal((await j('/api/group', { method: 'PUT', headers: ownerH(asA), body: JSON.stringify({ address: 'Somewhere 1' }) })).status, 200);
  assert.equal(groups.getGroup(A).address, 'Somewhere 1');
  assert.equal(groups.getGroup(B).address, '');
  assert.equal(groups.getGroup(B).name, nameB);

  // group_id is validated in every admin request
  // an OWNER request without a group is an error, never "group 1" (the owner's own routes name the group in the path)
  for (const path of ['/api/members', '/api/guests', '/api/group', '/api/settings', '/api/waha/status']) {
    assert.equal((await j(path, { headers: ownerH() })).status, 400, path);
  }
  assert.equal((await j('/api/owner/groups', { headers: ownerH() })).status, 200);
  assert.equal((await j('/api/members', { headers: ownerH({ 'X-Group-Id': 'abc' }) })).status, 400);
  assert.equal((await j('/api/members', { headers: ownerH({ 'X-Group-Id': '9999' }) })).status, 404);
  assert.equal((await j('/api/members', { headers: ownerH({ 'X-Group-Id': '-1' }) })).status, 400);
  // a visitor without the admin token cannot pick a group this way
  assert.equal((await j('/api/guests', { headers: asB })).status, 401);
});

// ─── 2. Creating a group ──────────────────────────────────────────────────────────────────────────

test('create group: status setup, empty data, he by default, WAHA session created; a WAHA error does not stop creation', async () => {
  const r = await post('/api/owner/groups', { name: 'קבוצה חדשה', slug: 'new-group' }, ownerH());
  assert.equal(r.status, 201);
  assert.equal(r.body.wahaError, '');
  const g = groups.getGroupBySlug('new-group');
  assert.equal(g.status, 'setup'); assert.equal(g.default_language, 'he'); assert.equal(g.timezone, 'Asia/Jerusalem');
  assert.equal(g.waha_session, 'new-group');
  assert.deepEqual(created, ['new-group']);
  assert.equal(dbm.getAllMembers(g.id).length + dbm.getAllGuests(g.id).length, 0);
  assert.ok(groups.listPositions(g.id).length >= 4);                 // dictionary of positions, nobody assigned
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM member_positions WHERE group_id = ?').get(g.id).c, 0);

  failCreate = true;
  const r2 = await post('/api/owner/groups', { name: 'Second', slug: 'second-group', timezone: 'Europe/Kyiv', language: 'ru' }, ownerH());
  failCreate = false;
  assert.equal(r2.status, 201);
  assert.ok(r2.body.wahaError.includes('500'));
  const g2 = groups.getGroupBySlug('second-group');
  assert.ok(g2); assert.equal(g2.status, 'setup'); assert.equal(g2.timezone, 'Europe/Kyiv'); assert.equal(g2.default_language, 'ru');

  assert.equal((await post('/api/owner/groups', { name: 'Dup', slug: 'new-group' }, ownerH())).status, 400);        // slug is unique
  assert.equal((await post('/api/owner/groups', { name: 'Bad', slug: 'Bad Slug!' }, ownerH())).status, 400);
  assert.equal((await post('/api/owner/groups', { name: 'Zone', slug: 'zone-x', timezone: 'Nowhere/City' }, ownerH())).status, 400);
  assert.equal((await post('/api/owner/groups', { name: 'x', slug: 'nope' })).status, 401);                          // owner only
  assert.equal((await post('/api/owner/groups', { name: 'x', slug: 'nope' }, adminH())).status, 403);                // a group admin cannot
  assert.equal(groups.getGroup(A).status, 'active');                                                          // group 1 untouched
  const list = (await j('/api/owner/groups', { headers: ownerH() })).body;
  assert.deepEqual(list.map(x => [x.id, x.status]).slice(0, 2), [[A, 'active'], [B, 'setup']]);
});

// ─── 3. Checklist ─────────────────────────────────────────────────────────────────────────────────

function readyGroup(slug) {
  const g = groups.createGroup({ name: slug, slug }).group;
  const m = dbm.insertMember({ name: `Head ${slug}`, phone: '0503000003', groupId: g.id });
  const pos = groups.listPositions(g.id).find(p => p.notify_unconfirmed);
  groups.setMemberPositions(m, [{ position_id: pos.id, is_head: 1 }]);
  groups.updateGroup(g.id, { meeting_weekday: 2, meeting_time: '07:30', mail_names: slug });
  sessions[g.waha_session] = 'WORKING';
  return { g, m, pos };
}

test('checklist: every mandatory item blocks activation on its own; all done -> activation passes', async () => {
  const keys = ['members', 'hospitality_head', 'schedule', 'mail_names', 'whatsapp'];
  const breakers = {
    members:          ({ g, m }) => dbm.db.prepare('UPDATE members SET active = 0 WHERE id = ?').run(m),
    hospitality_head: ({ g, m, pos }) => groups.setMemberPositions(m, [{ position_id: pos.id, is_head: 0 }]),   // holds the position but is not the head
    schedule:         ({ g }) => groups.updateGroup(g.id, { meeting_time: '' }),
    mail_names:       ({ g }) => groups.updateGroup(g.id, { mail_names: '' }),
    whatsapp:         ({ g }) => { sessions[g.waha_session] = 'SCAN_QR_CODE'; },
  };
  for (const key of keys) {
    const ctx = readyGroup('chk-' + key.replace('_', '-'));
    assert.equal(groupSetup.readiness(dbm, groups, ctx.g.id, 'WORKING').ready, true, 'baseline is ready');
    breakers[key]({ g: ctx.g, m: ctx.m, pos: ctx.pos });
    const r = await groupSetup.activateGroup(dbm, groups, fakeWaha, ctx.g.id);
    assert.ok(r.error, `${key} must block`);
    // an inactive member cannot be the head either, so deactivating the only member also removes the head
    assert.deepEqual(r.missing, key === 'members' ? ['members', 'hospitality_head'] : [key]);
    assert.equal(groups.getGroup(ctx.g.id).status, 'setup');
  }
  const ok = readyGroup('chk-all');
  const r = await groupSetup.activateGroup(dbm, groups, fakeWaha, ok.g.id);
  assert.equal(r.group.status, 'active');
  // the optional items do not block: no guest history, no payment
  assert.equal(groupSetup.readiness(dbm, groups, ok.g.id, 'WORKING').optional.guest_history, 0);
});

test('checklist over HTTP: refusal lists what is missing; setup -> active -> setup', async () => {
  const ctx = readyGroup('chk-http');
  const h = ownerH(); const G = `/api/owner/groups/${ctx.g.id}`;
  groups.updateGroup(ctx.g.id, { mail_names: '' });
  const rd = await j(`${G}/readiness`, { headers: h });
  assert.equal(rd.body.ready, false); assert.deepEqual(rd.body.missing, ['mail_names']);
  const no = await post(`${G}/status`, { status: 'active' }, h);
  assert.equal(no.status, 409); assert.deepEqual(no.body.missing, ['mail_names']);
  groups.updateGroup(ctx.g.id, { mail_names: 'http group' });
  assert.equal((await post(`${G}/status`, { status: 'active' }, h)).status, 200);
  assert.equal(groups.getGroup(ctx.g.id).status, 'active');
  assert.equal((await post(`${G}/status`, { status: 'setup' }, h)).status, 200);
  assert.equal(groups.getGroup(ctx.g.id).status, 'setup');
  assert.equal((await post(`${G}/status`, { status: 'bogus' }, h)).status, 400);
});

// ─── 4. A group in setup runs nothing ─────────────────────────────────────────────────────────────

test('setup group: cron skips it with a log line, group 1 (active) still runs', async () => {
  const ran = [], logs = [];
  const sch = createGroupScheduler({
    listGroups: () => groups.listGroups(),
    getRules: () => [{ job_key: 'daily-job', enabled: 1, kind: 'daily', time: '09:00' }],
    store: { claim: () => true, finish: () => {} },
    jobs: { 'daily-job': g => { ran.push(g.id); } },
    now: () => new Date('2026-11-30T07:00:00Z'),    // 09:00 in Jerusalem (UTC+2)
    log: m => logs.push(m), logError: () => {},
  });
  await sch.tick();
  assert.deepEqual(ran, groups.listGroups().filter(g => g.status === 'active').map(g => g.id));   // exactly the active groups
  assert.ok(ran.includes(A) && !ran.includes(B));
  assert.ok(logs.some(l => l.includes(`group ${B}`) && l.includes('setup')));
});

test('setup group: messages (registration reply, manual broadcasts) are not sent; the same calls reach group 1', async () => {
  const mb = dbm.insertMember({ name: 'Inviter B', phone: '0502000099', groupId: B });
  const ma = dbm.insertMember({ name: 'Inviter A2', phone: '0501000099', groupId: A });
  dbm.setGroupSetting(A, 'next_meeting_date', '30/11/26');
  groups.updateGroup(B, { meeting_weekday: 1, meeting_time: '07:30' });
  const form = (phone, inv, date) => ({ name: 'Reg Guest', phone, email: 'g@example.test', specialty: 'x', invitedBy: inv, type: 'guest', meetingDate: date, consent: true });
  const rb = await post('/api/register?group=hebrew', form('0545000001', 'Inviter B', groups.meetingDateFor(B)));
  assert.equal(rb.status, 200);
  const ra = await post('/api/register', form('0545000002', 'Inviter A2', '30/11/26'));
  assert.equal(ra.status, 200);
  const gb = dbm.getGuestById(rb.body.id);
  assert.equal(gb.group_id, B);
  await post('/api/send-contacts', { date: gb.meetingDate, contactsText: 'x' }, ownerH({ 'X-Group-Id': String(B) }));
  await post('/api/whatsapp/send-confirmations', { meeting_date: gb.meetingDate }, ownerH({ 'X-Group-Id': String(B) }));
  for (let i = 0; i < 30 && !sentTo('972545000002').length; i++) await wait(150);
  await wait(500);
  assert.ok(sentTo('972545000002').length >= 1, 'active group 1 sends');
  assert.equal(sentTo('972545000001').length, 0, 'group in setup sends nothing');
  void mb; void ma;
});

// Letters of a group in setup go to the review queue with reason group_inactive and create no guest:
// tests/mail-groups.test.js, 'group found but not activated -> queue with its own reason' (group status 'setup').

// ─── 5. Import ────────────────────────────────────────────────────────────────────────────────────

const csv = rows => '﻿' + rows.map(r => r.map(c => /[",\n]/.test(c) ? `"${String(c).replace(/"/g, '""')}"` : c).join(',')).join('\r\n') + '\r\n';
const IMP = groups.createGroup({ name: 'Import Group', slug: 'import-grp' }).group.id;
const OTHER = groups.createGroup({ name: 'Other Group', slug: 'other-grp' }).group.id;
const run = (gid, kind, text, commit) => importer.runImport(dbm, groups, gid, kind, Buffer.from(text), 'f.csv', { commit });

test('import members: valid rows are created with positions by name or code; bad rows go to the report, nothing guessed', () => {
  const chairHe = groups.listPositions(IMP).find(p => p.code === 'chair').name_he;
  const file = csv([
    ['שם', 'טלפון', 'אימייל', 'תפקידים', 'מקצוע'],
    ['דנה לוי', '050-111-0001', 'dana@example.test', chairHe, 'עורכת דין'],
    ['יוסי כהן', '0521110002', '', 'hospitality', ''],
    ['רות מזרחי', '12345', '', '', ''],                       // invalid phone
    ['אבי שמש', '0531110003', '', 'מנכ"ל על', ''],             // unknown position
    ['', '0541110004', '', '', ''],                           // no name
    ['דנה לוי', '0501110001', '', '', ''],                    // same phone as row 1 -> duplicate
  ]);
  const prev = run(IMP, 'members', file, false);
  assert.deepEqual([prev.counts.ok, prev.counts.error, prev.counts.duplicate], [2, 3, 1]);
  assert.equal(dbm.getAllMembers(IMP).length, 0, 'preview writes nothing');
  const done = run(IMP, 'members', file, true);
  assert.equal(done.created, 2);
  const ms = dbm.getAllMembers(IMP);
  assert.deepEqual(ms.map(m => m.name).sort(), ['דנה לוי', 'יוסי כהן'].sort());
  assert.equal(ms.find(m => m.name === 'דנה לוי').phone, '972501110001');
  assert.equal(ms.find(m => m.name === 'דנה לוי').name_he, 'דנה לוי');     // Hebrew group: the name is the Hebrew name too
  assert.equal(dbm.db.prepare('SELECT email FROM members WHERE name = ?').get('דנה לוי').email, 'dana@example.test');
  assert.equal(groups.memberPositionsMap(IMP)[ms.find(m => m.name === 'דנה לוי').id].length, 1);
  const rep = done.reportCsv;
  assert.ok(rep.includes('12345') && rep.includes('מנכ""ל'));                 // the report names the rows and keeps their content
  assert.equal((rep.match(/\r\n/g) || []).length, 5);                       // header + 3 errors + 1 duplicate
});

test('import members is idempotent: the same file again creates nothing', () => {
  const file = csv([['name', 'phone'], ['דנה לוי', '0501110001'], ['יוסי כהן', '0521110002']]);
  const again = run(IMP, 'members', file, true);
  assert.equal(again.created, 0); assert.equal(again.counts.duplicate, 2);
  assert.equal(dbm.getAllMembers(IMP).length, 2);
});

test('import guest history: matched inviter in THIS group only; unknown inviter / bad phone / bad date / future date / bad status are reported', () => {
  dbm.insertMember({ name: 'Foreign Inviter', phone: '0509990001', groupId: OTHER });     // exists, but in another group
  const file = csv([
    ['שם', 'טלפון', 'אימייל', 'מקצוע', 'מי הזמין', 'תאריך', 'סטטוס'],
    ['גיא אורח', '0541230001', 'g@example.test', 'צלם', 'דנה לוי', '02/11/25', 'הגיע'],
    ['נועה אורחת', '0541230002', '', '', 'יוסי כהן', '09/11/25', 'לא הגיע'],
    ['שני', '0541230003', '', '', 'Foreign Inviter', '09/11/25', ''],     // inviter of another group
    ['דור', '0541230004', '', '', 'דנה', '09/11/25', ''],                 // approximate name: not matched
    ['טל', '0541230005', '', '', 'דנה לוי', '31/02/25', ''],               // impossible date
    ['לי', 'abc', '', '', 'דנה לוי', '09/11/25', ''],                      // bad phone
    ['עדי', '0541230007', '', '', 'דנה לוי', '01/01/99', ''],              // future
    ['רון', '0541230008', '', '', 'דנה לוי', '09/11/25', 'אולי'],          // unknown status
    ['גיא אורח', '0541230001', '', '', 'דנה לוי', '09/11/25', 'הגיע'],     // same guest, other meeting: a repeat visit, allowed
  ]);
  const prev = run(IMP, 'guests', file, false);
  assert.deepEqual([prev.counts.ok, prev.counts.error], [3, 6]);
  assert.equal(prev.counts.repeat, 1);
  assert.equal(dbm.getAllGuests(IMP).length, 0);
  const codes = prev.rows.filter(r => r.status === 'error').map(r => r.reasons[0].code);
  assert.deepEqual(codes, ['inviter_not_found', 'inviter_not_found', 'date_invalid', 'phone_invalid', 'date_future', 'status_invalid']);
  const done = run(IMP, 'guests', file, true);
  assert.equal(done.created, 3);
  const gs = dbm.getAllGuests(IMP);
  assert.equal(gs.length, 3);
  assert.ok(gs.every(g => g.imported === 1 && g.wa_enabled === 0 && g.source === 'import' && !g.consent_at));
  assert.equal(gs.find(g => g.name === 'גיא אורח' && g.meetingDate === '02/11/25').invitedByMemberId, dbm.getAllMembers(IMP).find(m => m.name === 'דנה לוי').id);
  // idempotent
  assert.equal(run(IMP, 'guests', file, true).created, 0);
  assert.equal(dbm.getAllGuests(IMP).length, 3);
  assert.ok(done.reportCsv.includes('Foreign Inviter'));
});

test('visit counters of imported history are per group; a "did not come" row is not a visit', () => {
  const gs = dbm.getAllGuests(IMP);
  const counts = computeVisitCounts(gs);
  const guy = gs.filter(g => g.name === 'גיא אורח').sort((a, b) => a.meetingDate.localeCompare(b.meetingDate));
  assert.equal(Math.max(...guy.map(g => counts.get(g.id).visitsAll)), 2);
  const noa = gs.find(g => g.name === 'נועה אורחת');
  assert.equal(noa.attendance, 'no_show'); assert.equal(counts.has(noa.id), false);
});

test('imported guests are never messaged, even when they carry a consent timestamp; other groups are untouched', async () => {
  const wa = require('../services/whatsapp').create('gate-17f');
  const g = dbm.getAllGuests(IMP)[0];
  await assert.rejects(() => wa.sendToGuest({ ...g, consent_at: new Date().toISOString() }, 'hi'), e => e.code === 'NO_CONSENT');
  // a guest of the group who fills the form himself is a real registration again
  dbm.updateGuestFromForm(g.id, { name: g.name, phone: g.phone, specialty: '', email: '', invitedBy: '' });
  assert.equal(dbm.getGuestById(g.id).imported, 0);
  assert.equal(dbm.getAllMembers(OTHER).length, 1);       // only its own Foreign Inviter
  assert.equal(dbm.getAllGuests(OTHER).length, 0);
});

test('imported guests of the next meeting date get no waves (wa_enabled=0, imported=1)', () => {
  const rows = dbm.db.prepare("SELECT COUNT(*) c FROM guests WHERE group_id = ? AND imported = 1 AND wa_enabled = 1").get(IMP);
  assert.equal(rows.c, 0);
});

// ─── XLSX ─────────────────────────────────────────────────────────────────────────────────────────

const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files) {
  const locals = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameB = Buffer.from(name), raw = Buffer.from(text), def = zlib.deflateRawSync(raw), crc = crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, def);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(def.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, nameB);
    off += 30 + nameB.length + def.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
function xlsx(rows) {          // strings via sharedStrings, phones as numbers, like Excel does
  const shared = []; const sidx = s => { let i = shared.indexOf(s); if (i < 0) { shared.push(s); i = shared.length - 1; } return i; };
  const colL = i => String.fromCharCode(65 + i);
  const sheet = rows.map((r, ri) => `<row r="${ri + 1}">` + r.map((c, ci) => (typeof c === 'number'
    ? `<c r="${colL(ci)}${ri + 1}"><v>${c}</v></c>` : `<c r="${colL(ci)}${ri + 1}" t="s"><v>${sidx(c)}</v></c>`)).join('') + '</row>').join('');
  return zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': `<sst>${shared.map(s => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
  });
}

test('xlsx and csv give the same result (Hebrew text, phone stored as a number, Excel date serial)', () => {
  const G = groups.createGroup({ name: 'Xlsx Group', slug: 'xlsx-grp' }).group.id;
  const file = xlsx([['שם', 'טלפון', 'אימייל'], ['נעמי שרון', 972501119999, 'n@example.test'], ['עמית ברק', '052-111-8888', '']]);
  const out = importer.runImport(dbm, groups, G, 'members', file, 'members.xlsx', { commit: true });
  assert.equal(out.created, 2);
  assert.deepEqual(dbm.getAllMembers(G).map(m => [m.name, m.phone]).sort(), [['נעמי שרון', '972501119999'], ['עמית ברק', '972521118888']].sort());
  // Excel stores a date as a day number: 45963 = 02/11/2025
  assert.equal(importer.normDate('45963'), '02/11/25');
  assert.equal(importer.normDate('2/11/2025'), '02/11/25');
  assert.equal(importer.normDate('31/04/25'), '');
  const bad = importer.runImport(dbm, groups, G, 'members', Buffer.from('not a table\n1,2'), 'x.csv', {});
  assert.ok(bad.fileError && bad.fileError.includes('name'));
});

test('import over HTTP: multipart file, preview then commit, only the selected group', async () => {
  const file = csv([['name', 'phone'], ['Http Member', '0507770001']]);
  const send = (commit, gid) => {
    const fd = new FormData(); fd.append('file', new Blob([file], { type: 'text/csv' }), 'm.csv'); if (commit) fd.append('commit', '1');
    return j(`/api/owner/groups/${gid}/import/members`, { method: 'POST', body: fd, headers: ownerH() });
  };
  const pv = await send(false, OTHER);
  assert.equal(pv.status, 200); assert.equal(pv.body.counts.ok, 1);
  assert.equal(dbm.getAllMembers(OTHER).filter(m => m.name === 'Http Member').length, 0);
  assert.equal((await send(true, OTHER)).body.created, 1);
  assert.equal(dbm.getAllMembers(OTHER).filter(m => m.name === 'Http Member').length, 1);
  assert.equal(dbm.getAllMembers(IMP).filter(m => m.name === 'Http Member').length, 0);
  assert.equal((await send(true, OTHER)).body.created, 0);
  const noAuth = await j(`/api/owner/groups/${OTHER}/import/members`, { method: 'POST', body: new FormData() });
  assert.equal(noAuth.status, 401);
});

test('stop server', async () => {
  if (server) server.kill();
  waha.close();
});
