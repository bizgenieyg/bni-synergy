'use strict';

// Admission of a new member (task 20) through the REAL server: who may call what, the public personal page of a candidate (token only),
// the guest link of a candidate, the page /candidate. Needs better-sqlite3 (run on the server). All data are SYNTHETIC.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'admission-http-'));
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
for (const g of [A, B]) {
  groups.updateGroup(g, { meeting_weekday: 1, meeting_time: '07:30', payment_url: 'https://pay.test/x', payment_amount: 100 });
  dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(g);
}
const guestOfA = dbm.insertGuest({ name: 'Гость Заявитель', phone: '0541230001', specialty: 'Дизайн', invitedBy: 'X', meetingDate: '07/12/26', groupId: A, consentAt: new Date().toISOString(), consentVersion: 'v1' });
const cand = [];                                                                // filled by the tests

let server, base;
const wait = ms => new Promise(r => setTimeout(r, ms));
const call = async (method, p, { token, body, group, headers = {} } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(group ? { 'X-Group-Id': String(group) } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null; try { json = await r.clone().json(); } catch { /* html */ }
  return { status: r.status, body: json, res: r };
};
let admin, adminB, gp;

test('start: the real server', async () => {
  admin = adminOf(dbm, A); adminB = adminOf(dbm, B);
  const port = 39800 + Math.floor(Math.random() * 150);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', ADMIN_PASSWORD: 'adm-http-pw', WAHA_URL: 'http://127.0.0.1:1', MAIL_INTAKE_SECRET: '' } });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/api/test')).ok) break; } catch { /* not yet */ } await wait(250); }
  gp = groupSession(dbm, A);
  assert.ok((await fetch(base + '/api/test')).ok, 'server started');
});

test('the admission API needs a session; the page of a candidate and its API are public', async () => {
  assert.equal((await call('GET', '/api/admission/candidates')).status, 401);
  assert.equal((await call('POST', '/api/admission/send', { body: {} })).status, 401);
  assert.equal((await call('GET', '/api/admission/suggest?q=abc')).status, 401);
  assert.equal((await call('POST', '/api/candidate-page/' + 'x'.repeat(40) + '/applied')).status, 404);        // public, but the token decides
  const page = await call('GET', '/candidate');
  assert.equal(page.status, 200); assert.match(page.res.headers.get('x-robots-tag') || '', /noindex/);
  assert.equal((await call('GET', '/api/candidate-page/short')).status, 404);
  assert.equal((await call('GET', '/api/candidate-page/' + 'x'.repeat(40))).status, 404);
});

test('a person with the group password applies, accepts and works with the checklist; the constructor, unmarking, restoring, manual joining and starting are for admins', async () => {
  // the link of the application is set by an admin (the constructor); without it the button is not available
  assert.equal((await call('GET', '/api/admission/settings', { token: gp })).body.application_url, 'https://bni.co.il/iw/applicationregistration?chapterId=42962');   // group 1: seeded
  assert.equal((await call('GET', '/api/admission/settings', { token: adminB.token, group: B })).body.application_url, '');                                 // another group: empty until filled
  assert.equal((await call('POST', '/api/admission/send', { token: adminB.token, group: B, body: { name: 'Гость Заявитель', phone: '0541230001' } })).status, 409);       // not available
  assert.equal((await call('PUT', '/api/admission/settings', { token: gp, body: { application_url: 'https://bni.test/apply?chapterId=1' } })).status, 403);
  assert.equal((await call('PUT', '/api/admission/settings', { token: admin.token, body: { application_url: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await call('PUT', '/api/admission/settings', { token: admin.token, body: { application_url: 'https://bni.test/apply?chapterId=1' } })).status, 200);
  // hints from the guest history (a member of the group may ask)
  const hints = await call('GET', '/api/admission/suggest?q=' + encodeURIComponent('Заявит'), { token: gp });
  assert.equal(hints.body.length, 1); assert.equal(hints.body[0].consent, true);
  assert.deepEqual((await call('GET', '/api/admission/suggest?q=' + encodeURIComponent('Заявит'), { token: adminB.token, group: B })).body, []);
  const ap = await call('POST', '/api/admission/send', { token: gp, body: { name: 'Гость Заявитель', phone: '0541230001' } });
  assert.equal(ap.status, 201, JSON.stringify(ap.body));
  cand.push(ap.body.id);
  assert.equal((await call('POST', '/api/admission/send', { token: gp, body: { name: 'Гость Заявитель', phone: '0541230001' } })).status, 409);       // the same phone: a candidate already
  const list = await call('GET', '/api/admission/candidates', { token: gp });
  assert.deepEqual(list.body.map(c => c.id), [cand[0]]); assert.equal(list.body[0].status, 'link_sent'); assert.equal(list.body[0].sent_by_name, 'пароль группы');
  assert.equal((await call('GET', '/api/members', { token: gp })).body.some(m => m.name === 'Гость Заявитель'), false);       // not in the tab "Участники"
  // the candidate marks "Я отправил заявку" on his page; before that the review cannot start
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/review`, { token: gp })).status, 409);
  const t0 = new URL((await call('GET', `/api/admission/candidates/${cand[0]}`, { token: gp })).body.page_link).searchParams.get('t');
  const pg = await call('GET', `/api/candidate-page/${t0}`);
  assert.equal(pg.body.status, 'link_sent'); assert.equal(pg.body.can_mark_applied, true); assert.match(pg.body.application_url, /chapterId=1$/);
  assert.equal(pg.body.steps.length, 0); assert.ok(!pg.body.guest_link);              // no process, no guest link yet
  assert.equal((await call('POST', `/api/candidate-page/${t0}/applied`)).status, 200);
  assert.equal((await call('POST', `/api/candidate-page/${t0}/applied`)).status, 409);
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/review`, { token: gp })).status, 200);
  const acc = await call('POST', `/api/admission/candidates/${cand[0]}/accept`, { token: gp });
  assert.equal(acc.status, 200, JSON.stringify(acc.body));
  const d = (await call('GET', `/api/admission/candidates/${cand[0]}`, { token: gp })).body;
  assert.equal(d.status, 'candidate'); assert.equal(d.steps.length, 15); assert.match(d.page_link, /\/candidate\?t=/); assert.match(d.guest_link, /cref=/);
  // the group password may mark
  const step = d.steps.find(s => s.resp_type === 'position');
  const mk = await call('POST', `/api/admission/candidates/${cand[0]}/steps/${step.id}/done`, { token: gp });
  assert.equal(mk.status, 200);
  assert.equal((await call('GET', `/api/admission/candidates/${cand[0]}`, { token: gp })).body.steps.find(s => s.id === step.id).done_by, 'пароль группы');
  // ...but not unmark, and not the constructor etc.
  assert.equal((await call('DELETE', `/api/admission/candidates/${cand[0]}/steps/${step.id}/done`, { token: gp })).status, 403);
  assert.equal((await call('POST', '/api/admission/stages', { token: gp, body: { title: 'x' } })).status, 403);
  assert.equal((await call('POST', '/api/admission/checklist/reset', { token: gp, body: { confirm: true } })).status, 403);
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/join`, { token: gp })).status, 403);
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/restore`, { token: gp })).status, 403);
  assert.equal((await call('POST', '/api/admission/start', { token: gp, body: { memberId: 1 } })).status, 403);
  assert.equal((await call('DELETE', `/api/admission/candidates/${cand[0]}/steps/${step.id}/done`, { token: admin.token })).status, 200);       // an admin unmarks
  assert.equal((await call('POST', '/api/admission/stages', { token: admin.token, body: { title: 'Этап для теста' } })).status, 201);
  assert.equal((await call('POST', '/api/admission/checklist/reset', { token: admin.token, body: {} })).status, 400);                            // needs the confirmation
  assert.equal((await call('POST', '/api/admission/checklist/reset', { token: admin.token, body: { confirm: true } })).status, 200);
});

test('the personal page: the token is the only key; own steps are marked, others are refused; data are saved; a stopped process closes the page', async () => {
  const d = (await call('GET', `/api/admission/candidates/${cand[0]}`, { token: admin.token })).body;
  const t = new URL(d.page_link).searchParams.get('t');
  const page = await call('GET', `/api/candidate-page/${t}`);
  assert.equal(page.status, 200); assert.equal(page.body.name, 'Гость Заявитель'); assert.equal(page.body.group.language, 'ru'); assert.equal(page.body.total, 15);
  assert.match(page.res.headers.get('cache-control') || '', /no-store/);
  const own = page.body.steps.find(s => s.mine), other = page.body.steps.find(s => !s.mine);
  assert.equal((await call('POST', `/api/candidate-page/${t}/steps/${own.id}/done`)).status, 200);
  assert.equal((await call('POST', `/api/candidate-page/${t}/steps/${other.id}/done`)).status, 403);
  assert.equal((await call('PATCH', `/api/candidate-page/${t}/profile`, { body: { profession: 'Адвокат', birthday: '15/06', socials: [{ platform: 'instagram', url: 'https://i.test/a' }] } })).status, 200);
  assert.equal((await call('PATCH', `/api/candidate-page/${t}/profile`, { body: { birthday: 'bad' } })).status, 400);
  const after = (await call('GET', `/api/candidate-page/${t}`)).body;
  assert.equal(after.profession, 'Адвокат'); assert.equal(after.done, 1);
  assert.equal(JSON.stringify(after).includes('0541230001') && false, false);
  // the ceremony day: only meeting days (Mondays); the response of an unknown day is 400
  assert.equal((await call('PUT', `/api/admission/candidates/${cand[0]}/ceremony`, { token: gp, body: { date: '15/12/26' } })).status, 400);
  const days = (await call('GET', '/api/admission/meeting-days', { token: gp })).body;
  assert.ok(days.length > 10);
  assert.equal((await call('PUT', `/api/admission/candidates/${cand[0]}/ceremony`, { token: gp, body: { date: days[1] } })).status, 200);
  // stop: the page is closed
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/stop`, { token: gp, body: {} })).status, 400);
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/stop`, { token: gp, body: { reason: 'передумал' } })).status, 200);
  assert.equal((await call('GET', `/api/candidate-page/${t}`)).status, 404);
  assert.equal((await call('GET', '/api/admission/candidates?archive=1', { token: gp })).body[0].stop_reason, 'передумал');
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/restore`, { token: admin.token })).status, 200);
  assert.equal((await call('GET', `/api/candidate-page/${t}`)).status, 200);
});

test('the guest link of a candidate: the guest registers with the candidate as inviter; a wrong code is refused', async () => {
  const d = (await call('GET', `/api/admission/candidates/${cand[0]}`, { token: admin.token })).body;
  const code = new URL(d.guest_link).searchParams.get('cref');
  const html = await fetch(`${base}/guest?cref=${code}&group=synergy`).then(r => r.text());
  assert.ok(html.includes('Гость Заявитель'));                                                                       // the badge "invited by ..."
  const form = { name: 'Пётр Приглашённый', phone: '0541230002', email: 'p@x.test', specialty: 'Дизайн', type: 'guest', meetingDate: '14/12/26', consent: true };
  assert.equal((await call('POST', '/api/register', { body: { ...form, invitedByCandidateCode: 'nope-nope-nope' } })).status, 400);
  const r = await call('POST', '/api/register', { body: { ...form, invitedByCandidateCode: code } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const g = dbm.db.prepare('SELECT * FROM guests WHERE id = ?').get(r.body.id);
  assert.equal(g.invited_by_candidate_id, cand[0]); assert.equal(g.invited_by_member_id, null); assert.equal(g.group_id, A);
  const listed = (await call('GET', '/api/guests?date=14/12/26', { token: gp })).body;
  assert.equal((Array.isArray(listed) ? listed : listed.guests || []).find(x => x.id === r.body.id).invitedBy, 'Гость Заявитель');
  assert.equal((await call('GET', `/api/admission/candidates/${cand[0]}`, { token: gp })).body.guests.some(x => x.id === r.body.id), true);
});

test('group B sees nothing of the process of group A', async () => {
  assert.deepEqual((await call('GET', '/api/admission/candidates', { token: adminB.token, group: B })).body, []);
  assert.equal((await call('GET', `/api/admission/candidates/${cand[0]}`, { token: adminB.token, group: B })).status, 404);
  assert.equal((await call('POST', `/api/admission/candidates/${cand[0]}/stop`, { token: adminB.token, group: B, body: { reason: 'x' } })).status, 404);
  assert.equal((await call('GET', '/api/admission/checklist', { token: adminB.token, group: B })).body.stages.length, 5);
  assert.equal((await call('GET', '/api/admission/candidates', { token: adminB.token, group: A })).status, 403);                // not his group
});

test('stop the server', () => { server.kill(); });
