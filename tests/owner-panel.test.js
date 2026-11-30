'use strict';

// Owner panel (task 17g): /owner and /api/owner/*, tokens and roles, a group admin bound to its group by the token,
// group admin screens without a group selector, the review queue split. Runs the real server. Needs better-sqlite3.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'owner17g-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const dbm = require('../services/db');
const { createGroups } = require('../services/groups');
const auth = require('../services/authGuard');
const groups = createGroups(dbm, { log: () => {} });

const A = 1;
const B = groups.createGroup({ name: 'Second Group', slug: 'second-grp' }).group.id;
dbm.insertMember({ name: 'Member A', phone: '0501000001', groupId: A });
dbm.insertMember({ name: 'Member B', phone: '0502000002', groupId: B });
const adminH = (extra = {}) => ({ Authorization: 'Bearer ' + auth.makeStaticToken('adm-pw'), ...extra });
const ownerH = (extra = {}) => ({ Authorization: 'Bearer ' + auth.makeOwnerToken('own-pw'), ...extra });
const wait = ms => new Promise(r => setTimeout(r, ms));

const servers = [];
async function start(env) {
  const port = 38000 + Math.floor(Math.random() * 1500);
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', ADMIN_PASSWORD: 'adm-pw', WAHA_URL: 'http://127.0.0.1:1', MAIL_INTAKE_SECRET: '', OWNER_PASSWORD: '', ...env } });
  servers.push(srv);
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/test')).ok) return base; } catch {} await wait(250); }
  assert.fail('server did not start');
}
const call = async (base, p, opts = {}) => {
  const r = await fetch(base + p, { ...opts, headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => null), res: r };
};

// ─── the panel is OFF without a usable OWNER_PASSWORD ─────────────────────────────────────────────

test('without OWNER_PASSWORD: the server starts, /owner and /api/owner/* are 404 (whatever the token)', async () => {
  const base = await start({});
  assert.equal((await fetch(base + '/owner')).status, 404);
  assert.equal((await fetch(base + '/dist/owner.html')).status, 404);
  assert.equal((await call(base, '/api/owner/groups')).status, 404);
  assert.equal((await call(base, '/api/owner/groups', { headers: adminH() })).status, 404);
  assert.equal((await call(base, '/api/owner/groups', { headers: ownerH() })).status, 404);
  assert.equal((await call(base, '/api/owner/login', { method: 'POST', body: JSON.stringify({ password: 'own-pw' }) })).status, 404);
  assert.equal((await call(base, '/api/group', { headers: adminH() })).status, 200);          // the group admin works as before
});

test('OWNER_PASSWORD equal to ADMIN_PASSWORD keeps the panel off', async () => {
  const base = await start({ OWNER_PASSWORD: 'adm-pw' });
  assert.equal((await fetch(base + '/owner')).status, 404);
  assert.equal((await call(base, '/api/owner/login', { method: 'POST', body: JSON.stringify({ password: 'adm-pw' }) })).status, 404);
  assert.equal((await call(base, '/api/owner/groups', { headers: adminH() })).status, 404);
});

// ─── with the panel on ────────────────────────────────────────────────────────────────────────────

let base;
test('start the server with OWNER_PASSWORD', async () => { base = await start({ OWNER_PASSWORD: 'own-pw' }); });

test('/owner is served (noindex), not linked from anywhere', async () => {
  const r = await fetch(base + '/owner');
  const html = await r.text();
  if (fs.existsSync(path.join(ROOT, 'public', 'dist', 'owner.html'))) {
    assert.equal(r.status, 200);
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/);
    assert.match(r.headers.get('x-robots-tag') || '', /noindex/);
  }
  assert.equal((await fetch(base + '/dist/owner.html')).status, 404);          // only through /owner
  // no links to it: public pages, the admin page and the sources of the group admin screens
  const pages = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html')).map(f => path.join(ROOT, 'public', f));
  pages.push(path.join(ROOT, 'public', 'dist', 'index.html'));
  for (const f of pages.filter(x => fs.existsSync(x))) assert.ok(!/\/owner\b/.test(fs.readFileSync(f, 'utf8')), `${f} mentions /owner`);
  for (const f of ['robots.txt', 'sitemap.xml']) assert.ok(!fs.existsSync(path.join(ROOT, 'public', f)) || !/owner/.test(fs.readFileSync(path.join(ROOT, 'public', f), 'utf8')));
});

test('tokens: admin token -> /api/owner/* is 403, no token 401, owner token works; the owner token is not the admin token', async () => {
  assert.equal((await call(base, '/api/owner/groups')).status, 401);
  assert.equal((await call(base, '/api/owner/groups', { headers: { Authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await call(base, '/api/owner/groups', { headers: adminH() })).status, 403);
  assert.equal((await call(base, '/api/owner/groups', { method: 'POST', body: JSON.stringify({ name: 'x', slug: 'xx' }), headers: adminH() })).status, 403);
  const r = await call(base, '/api/owner/groups', { headers: ownerH() });
  assert.equal(r.status, 200);
  const g1 = r.body.find(g => g.id === A);
  for (const k of ['name', 'slug', 'status', 'whatsapp', 'members', 'guests']) assert.ok(k in g1, k);
  assert.ok(g1.members >= 1 && typeof g1.guests === 'number');
  assert.equal(r.body.find(g => g.id === B).members, 1);
  assert.notEqual(auth.makeOwnerToken('own-pw'), auth.makeStaticToken('own-pw'));
});

test('group admin: the group comes from the token; another group in header/parameter is 403; without a header it works', async () => {
  const mine = await call(base, '/api/members', { headers: adminH() });
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.filter(m => /^Member [AB]$/.test(m.name)).map(m => m.name), ['Member A']);
  assert.equal((await call(base, '/api/members', { headers: adminH({ 'X-Group-Id': String(B) }) })).status, 403);
  assert.equal((await call(base, `/api/members?group_id=${B}`, { headers: adminH() })).status, 403);
  assert.equal((await call(base, '/api/members?group=second-grp', { headers: adminH() })).status, 403);
  assert.equal((await call(base, '/api/members', { headers: adminH({ 'X-Group-Id': String(A) }) })).status, 200);   // its own: harmless
  assert.equal((await call(base, '/api/members', { headers: adminH({ 'X-Group-Id': 'abc' }) })).status, 403);
  // ids of another group are not reachable either
  const mb = dbm.getAllMembers(B)[0].id;
  assert.equal((await call(base, `/api/members/${mb}`, { method: 'DELETE', headers: adminH() })).status, 404);
  assert.ok(dbm.getMemberById(mb));
});

test('owner token on group routes: without X-Group-Id 400, with it any group works', async () => {
  for (const p of ['/api/members', '/api/guests', '/api/group', '/api/settings']) assert.equal((await call(base, p, { headers: ownerH() })).status, 400, p);
  const a = await call(base, '/api/members', { headers: ownerH({ 'X-Group-Id': String(A) }) });
  const b = await call(base, '/api/members', { headers: ownerH({ 'X-Group-Id': String(B) }) });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.deepEqual(b.body.map(m => m.name), ['Member B']);
  assert.equal((await call(base, '/api/group', { headers: ownerH({ 'X-Group-Id': String(B) }) })).body.name, 'Second Group');
  assert.equal((await call(base, '/api/members', { headers: ownerH({ 'X-Group-Id': '9999' }) })).status, 404);
});

test('login: wrong password 401, right one gives the owner token; the admin password is not the owner password; limiter works', async () => {
  const login = pw => call(base, '/api/owner/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
  const ok = await login('own-pw');
  assert.equal(ok.status, 200); assert.equal(ok.body.token, auth.makeOwnerToken('own-pw'));
  assert.equal((await login('adm-pw')).status, 401);
  assert.equal((await login('wrong')).status, 401);
  assert.equal((await login(undefined)).status, 401);
  // the admin login does not give an owner token and the owner password does not log in as admin
  assert.equal((await call(base, '/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'own-pw' }) })).status, 401);
  // attempts are limited per address (10 failures in the window)
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await login('bad-' + i)).status;
  assert.equal(last, 429);
  assert.equal((await login('own-pw')).status, 429);                          // blocked even with the right password
});

test('creating and activating a group works only through the owner API', async () => {
  const mk = (path, headers, body = { name: 'Via Owner', slug: 'via-owner' }) => call(base, path, { method: 'POST', headers, body: JSON.stringify(body) });
  // the old routes of the group admin are gone
  for (const h of [adminH(), ownerH({ 'X-Group-Id': String(A) })]) {
    assert.equal((await mk('/api/groups', h)).status, 404);
    assert.equal((await mk('/api/group/status', h, { status: 'active' })).status, 404);
    assert.equal((await mk('/api/group/waha-session', h, {})).status, 404);
    assert.equal((await mk('/api/import/members', h, {})).status, 404);
  }
  assert.equal((await mk('/api/owner/groups', adminH())).status, 403);
  const made = await mk('/api/owner/groups', ownerH());
  assert.equal(made.status, 201); assert.equal(made.body.group.status, 'setup');
  const id = made.body.group.id;
  assert.equal((await call(base, `/api/owner/groups/${id}/status`, { method: 'POST', headers: adminH(), body: JSON.stringify({ status: 'active' }) })).status, 403);
  const act = await call(base, `/api/owner/groups/${id}/status`, { method: 'POST', headers: ownerH(), body: JSON.stringify({ status: 'active' }) });
  assert.equal(act.status, 409);                                              // refused: the checklist is not green
  assert.ok(act.body.missing.includes('members'));
  assert.equal(groups.getGroup(id).status, 'setup');
  assert.equal((await call(base, `/api/owner/groups/${id}/readiness`, { headers: ownerH() })).status, 200);
  assert.equal((await call(base, '/api/owner/groups/9999/readiness', { headers: ownerH() })).status, 404);
  assert.equal((await call(base, '/api/owner/nothing', { headers: ownerH() })).status, 404);
});

test('review queue: a group admin sees only the letters of its group; undetermined letters only the owner', async () => {
  const add = (mid, reason, groupId) => dbm.db.prepare("INSERT INTO mail_intake (message_id, received_at, status, reason, group_id, parsed_json) VALUES (?, ?, 'needs_review', ?, ?, ?)")
    .run(mid, new Date().toISOString(), reason, groupId, JSON.stringify({ name: 'Guest ' + mid, groupName: 'x' })).lastInsertRowid;
  const none = add('m-none', 'group_not_found', A);          // no group could be determined: stored with the default id
  const amb = add('m-amb', 'group_ambiguous', A);
  const mine = add('m-mine', 'inviter_not_found', A);
  const other = add('m-other', 'inviter_not_found', B);
  const adminList = (await call(base, '/api/mail-review', { headers: adminH() })).body;
  assert.deepEqual(adminList.items.map(i => i.id).sort(), [mine]);
  assert.deepEqual(adminList.groups.map(g => g.id).filter(id => id !== A), []);
  const ownerList = (await call(base, '/api/mail-review', { headers: ownerH() })).body;       // no group needed for the owner here
  assert.deepEqual(ownerList.items.map(i => i.id).sort(), [none, amb, mine, other].sort());
  // the admin cannot touch the others
  for (const id of [none, amb, other]) {
    assert.equal((await call(base, `/api/mail-review/${id}/dismiss`, { method: 'POST', headers: adminH(), body: '{}' })).status, 404, String(id));
    assert.equal((await call(base, `/api/mail-review/${id}/resolve`, { method: 'POST', headers: adminH(), body: JSON.stringify({ group_id: A, member_id: 1 }) })).status, 404);
  }
  assert.equal((await call(base, `/api/mail-review/${mine}/dismiss`, { method: 'POST', headers: adminH(), body: '{}' })).status, 200);
  assert.equal((await call(base, `/api/mail-review/${none}/dismiss`, { method: 'POST', headers: ownerH(), body: '{}' })).status, 200);
});

test('group admin screens have no group selector, no "create group", no checklist and no import; the owner screens do', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'App.tsx'), 'utf8');
  assert.ok(!/GroupSwitcher|rememberGroup|admin_group_id/.test(src));
  // CreateGroupModal is opened only from the owner panel
  const uses = src.split('\n').filter(l => /<CreateGroupModal/.test(l));
  assert.equal(uses.length, 1);
  const home = src.slice(src.indexOf('function OwnerHome'));
  assert.ok(home.includes('<CreateGroupModal'));
  // checklist and imports are rendered only on the owner page
  for (const c of ['<ReadinessPanel', '<ImportPanel kind="members"', '<ImportPanel kind="guests"'])
    assert.ok(src.split('\n').filter(l => l.includes(c)).every(l => l.includes('OWNER_PAGE &&')), c);
  // Sidebar (admin navigation) has no group list or creation
  const sidebar = src.slice(src.indexOf('function Sidebar('), src.indexOf('function Sidebar(') + 6000);
  assert.ok(!/createGroup|useGroups\(\)\.groups|<select/.test(sidebar));
  // the admin page never names a group; only the owner page sends X-Group-Id
  assert.ok(/OWNER_PAGE && selectedGroupId/.test(src));
  // the admin SPA html itself
  const idx = path.join(ROOT, 'public', 'dist', 'index.html');
  if (fs.existsSync(idx)) assert.ok(!/select|createGroup/i.test(fs.readFileSync(idx, 'utf8').replace(/<link[^>]*>/g, '')));
});

test('stop servers', () => { for (const s of servers) s.kill(); });
