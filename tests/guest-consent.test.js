'use strict';

// The guest's own consent (task 17d): nothing is sent to a guest until he ticked the box in the form.
// Runs the real server against a fake WAHA that records every message. Needs better-sqlite3 (run on the server).
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'consent-'));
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
const B = groups.createGroup({ name: 'Hebrew Group', slug: 'hebrew' }).group.id;        // new group: he, prefill on, setup
const inviterA = dbm.insertMember({ name: 'Inviter A', phone: '0501000001', groupId: A });
const inviterB = dbm.insertMember({ name: 'Inviter B', phone: '0502000002', groupId: B });
dbm.setGroupSetting(A, 'next_meeting_date', '30/11/26');
groups.updateGroup(B, { meeting_weekday: 1, meeting_time: '07:30' });

// ─── fake WAHA ────────────────────────────────────────────────────────────────
const received = [];                                   // [{ url, body }]
let wahaPort;
const waha = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; });
  req.on('end', () => { try { received.push({ url: req.url, body: JSON.parse(b || '{}') }); } catch { received.push({ url: req.url, body: {} }); } res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
});
const toGuest = phone => received.filter(m => m.body.chatId === `${phone}@c.us`);

let server, base;
const j = async (p, opts = {}) => { const r = await fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } }); return { status: r.status, body: await r.json().catch(() => null) }; };
const { adminOf } = require('./helpers/admin');
const adminH = () => ({ Authorization: 'Bearer ' + adminOf(dbm, 1).token, 'X-Group-Id': '1' });
const post = (p, body, headers) => j(p, { method: 'POST', body: JSON.stringify(body), headers });
const wait = ms => new Promise(r => setTimeout(r, ms));

test('start: fake WAHA and the server', async () => {
  await new Promise(r => waha.listen(0, '127.0.0.1', r));
  wahaPort = waha.address().port;
  const port = 39200 + Math.floor(Math.random() * 600);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', GROUP_PASSWORD_KEY: 'test-group-key', ADMIN_PASSWORD: 'consent-pw', WAHA_URL: `http://127.0.0.1:${wahaPort}`, MAIL_INTAKE_SECRET: '' } });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/test')).ok) return; } catch {} await wait(250); }
  assert.fail('server did not start');
});

const form = (over = {}) => ({ name: 'Ivan Ivanov', phone: '0545550001', email: 'i@example.test', specialty: 'Designer', invitedBy: 'Inviter A',
  type: 'guest', meetingDate: '30/11/26', consent: true, ...over });

test('the form cannot be sent without the consent box; nothing is created', async () => {
  const n = dbm.db.prepare('SELECT COUNT(*) c FROM guests').get().c;
  for (const consent of [undefined, false, 'yes', 1]) {
    const r = await post('/api/register', form({ consent }));
    assert.equal(r.status, 400); assert.equal(r.body.code, 'consent_required');
  }
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests').get().c, n);
  assert.equal(toGuest('972545550001').length, 0);
});

test('with the box ticked: consent_at and the text version are stored, and only now the guest gets a message', async () => {
  const r = await post('/api/register', form());
  assert.equal(r.status, 200);
  const g = dbm.getGuestById(r.body.id);
  assert.ok(g.consent_at && !isNaN(Date.parse(g.consent_at)));
  assert.equal(g.consent_version, 'v1');
  for (let i = 0; i < 20 && !toGuest('972545550001').length; i++) await wait(150);
  assert.ok(toGuest('972545550001').length >= 1);                        // the registration reply arrives after consent
});

test('a guest with a phone but WITHOUT consent receives NOTHING, through every kind of send', async () => {
  const gid = dbm.insertGuest({ name: 'No Consent', phone: '0545550002', invitedBy: 'Inviter A', meetingDate: '30/11/26', groupId: A, source: 'bni_email', waEnabled: 1 });
  dbm.markWaSent(gid);                                                   // voting goes only to guests who were messaged before
  const phone = '972545550002';
  // 1 guide message on confirmation, 2 manual confirmations wave, 3 voting open, 4 send-voting, 5 contacts, 6 catalog
  await post(`/api/guests/${gid}/confirm`, { confirmed: 1 });
  await post('/api/whatsapp/send-confirmations', { meeting_date: '30/11/26' }, adminH());
  await post('/api/voting/open', {}, adminH());
  await post('/api/send-voting', { date: '30/11/26', votingLink: 'https://example.test/v' }, adminH());
  await post('/api/send-contacts', { date: '30/11/26', contactsText: 'x' }, adminH());
  await post('/api/whatsapp/send-catalog', { meeting_date: '30/11/26' }, adminH());
  await wait(2500);
  assert.equal(toGuest(phone).length, 0, JSON.stringify(toGuest(phone)));
  assert.ok(toGuest('972545550001').length >= 1);                        // the consented guest above was reachable by the same calls
});

test('after the guest consents, messages reach him', async () => {
  const g = dbm.findGuestByPhone('0545550002', A);
  dbm.setGuestConsent(g.id, 'v1');
  await post('/api/send-contacts', { date: '30/11/26', contactsText: 'hello' }, adminH());
  for (let i = 0; i < 30 && !toGuest('972545550002').length; i++) await wait(200);
  assert.ok(toGuest('972545550002').length >= 1);
});

// ─── The gate itself, in the WhatsApp layer ───────────────────────────────────

test('whatsapp layer: sendToGuest / sendImageToGuest / sendWithDelay / broadcast stop at one gate', async () => {
  const wa = require('../services/whatsapp').create('gate-test');
  const nobody = { id: 'x', phone: '0545550003' };
  await assert.rejects(() => wa.sendToGuest(nobody, 'hi'), e => e.code === 'NO_CONSENT');
  await assert.rejects(() => wa.sendImageToGuest(nobody, '/nope.jpg', 'c'), e => e.code === 'NO_CONSENT');
  const r1 = await wa.sendWithDelay([nobody], () => 'hi');
  assert.deepEqual([r1.sent, r1.failed, r1.skipped], [0, 0, 1]);
  const r2 = await wa.broadcast([nobody], () => 'hi');
  assert.equal(r2[0].status, 'skipped_no_consent');
  assert.equal(toGuest('972545550003').length, 0);
  assert.equal(wa.hasConsent({ consent_at: '2026-11-29T10:00:00Z' }), true);
  assert.equal(wa.hasConsent({ consent_at: null }), false);
});

// (task 19: plus "send myself a test" of the Messages tab: the text goes to the phone of the signed-in admin)
test('no code path sends to a guest by raw phone: the only direct sendMessage calls go to members or the notify phone', () => {
  const files = ['server.js', 'services/confirmationWaves.js', 'services/catalogBroadcast.js', 'services/mailIntake.js'];
  const bad = [];
  for (const f of files) {
    fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').forEach((l, i) => {
      if (/\.sendMessage\(|\.sendImage\(/.test(l) && !/member\.phone|sendMessage\(phone, text\)|sendMessage\(phone, testText\)/.test(l)) bad.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  assert.deepEqual(bad, []);
});

// ─── Prefill from the letter ──────────────────────────────────────────────────

const letterGuest = (groupId, over = {}) => {
  const token = 'tok' + Math.random().toString(16).slice(2).padEnd(21, '0');
  const id = dbm.insertGuest({ name: 'Dana Cohen', phone: '0545550010', specialty: 'Accountant', email: 'dana@example.test', invitedBy: 'Inviter B',
    meetingDate: '30/11/26', groupId, source: 'bni_email', prefillToken: token, invitedByMemberId: inviterB, ...over });
  return { id, token };
};

test('prefill: the form is filled from the letter only when the group setting is on; never after consent; never across groups', async () => {
  const { token } = letterGuest(B);
  const on = await j(`/api/guest-prefill?p=${token}&group=hebrew`);
  assert.equal(on.body.name, 'Dana Cohen'); assert.equal(on.body.phone, '972545550010'); assert.equal(on.body.specialty, 'Accountant'); assert.equal(on.body.email, 'dana@example.test');
  assert.deepEqual((await j(`/api/guest-prefill?p=${token}&group=synergy`)).body, {});            // the token belongs to another group
  assert.deepEqual((await j('/api/guest-prefill?p=short')).body, {});
  groups.updateGroup(B, { prefill_guest_form: 0 });
  assert.deepEqual((await j(`/api/guest-prefill?p=${token}&group=hebrew`)).body, {});            // setting off: nothing is exposed
  groups.updateGroup(B, { prefill_guest_form: 1 });
});

test('defaults: a new Hebrew group prefills the form and is in setup; group 1 does not prefill and is active', () => {
  assert.equal(groups.getGroup(B).prefill_guest_form, 1);
  assert.equal(groups.getGroup(B).status, 'setup');
  assert.equal(groups.getGroup(A).prefill_guest_form, 0);
  assert.equal(groups.getGroup(A).status, 'active');
  assert.equal(groups.getGroup(A).mail_names, groups.getGroup(A).name);       // filled by the migration from the current name
});

test('the form completes the record made from the letter (same record, data as corrected by the guest, consent stored)', async () => {
  const { id, token } = letterGuest(B, { name: 'Eli Levi', phone: '0545550011', email: 'eli@example.test' });
  const n = dbm.db.prepare('SELECT COUNT(*) c FROM guests').get().c;
  const r = await post('/api/register?group=hebrew', form({ name: 'Eli Levy', phone: '0545550099', prefillToken: token, invitedBy: '', consent: true }));
  assert.equal(r.status, 200); assert.equal(r.body.id, id);
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM guests').get().c, n);                      // no second record
  const g = dbm.getGuestById(id);
  assert.equal(g.name, 'Eli Levy'); assert.equal(g.phone, '972545550099');
  assert.ok(g.consent_at); assert.equal(g.group_id, B);
  assert.equal(g.invited_by_member_id, inviterB);                                                // the inviter from the letter is kept
  assert.equal((await post('/api/register?group=hebrew', form({ prefillToken: token, consent: true }))).body.duplicate, true);   // second submit: nothing new
});

test('Hebrew names are accepted in a Hebrew group and still refused in group 1', async () => {
  const he = await post('/api/register?group=hebrew', form({ name: 'דנה כהן', phone: '0545550012', specialty: 'רואת חשבון', invitedBy: '' }));
  assert.equal(he.status, 200);
  const ru = await post('/api/register', form({ name: 'דנה כהן', phone: '0545550013', invitedBy: '' }));
  assert.equal(ru.status, 400);
});

test('stop', () => { server.kill(); waha.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
