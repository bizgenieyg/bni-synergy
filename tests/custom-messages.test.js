'use strict';

// The group's own messages to guests. In process (needs better-sqlite3: run on the server).
const os = require('os');
const fs = require('fs');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'messages-custom-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const dbm = require('../services/db');
const { createGroups } = require('../services/groups');
const { createMessages } = require('../services/messages');
const { createCustomMessages, idOfJob } = require('../services/customMessages');
const { createScheduleStore, zonedInstant } = require('../services/messageSchedule');
const { createGroupScheduler } = require('../services/groupScheduler');

const groups = createGroups(dbm, { log: () => {} });
const messages = createMessages({ db: dbm.db, groups, nextMeetingDate: () => '07/12/26' });
const custom = createCustomMessages({ db: dbm.db, groups });
const store = createScheduleStore(dbm.db);

let n = 0;
function newGroup(status = 'active') {
  n++;
  const g = groups.createGroup({ name: `Custom ${n}`, slug: `custom${n}`, language: 'ru' }).group;
  groups.updateGroup(g.id, { meeting_weekday: 1, meeting_time: '07:30' });       // Monday
  dbm.db.prepare('UPDATE groups SET status = ? WHERE id = ?').run(status, g.id);
  return groups.getGroup(g.id);
}
let gi = 0;
function guest(g, name, { date = '07/12/26', consent = true, imported = 0, wa = 1 } = {}) {
  const id = `custom-guest-${++gi}`;
  dbm.db.prepare(`INSERT INTO guests (id, firstName, lastName, name, phone, meetingDate, createdAt, wa_enabled, group_id, consent_at, imported)
    VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, name, name, `05000000${String(gi).padStart(2, '0')}`, date, new Date().toISOString(), wa, g.id, consent ? new Date().toISOString() : null, imported);
  return id;
}
function wa(status = 'WORKING') {
  const sent = [];
  return { sent, getSessionStatus: async () => status,
    sendWithDelay: async (list, build) => { list.forEach(x => sent.push({ id: x.id, text: build(x) })); return { sent: list.length, failed: 0 }; } };
}
const at = (d, hhmm) => { const [h, m] = hhmm.split(':').map(Number); return new Date(zonedInstant(2026, 12, d, h * 60 + m, 'Asia/Jerusalem')); };
const ok = { title: 'Напоминание', body: 'Привет, {guest_first_name}! Ждём вас в {group_name} {meeting_date}.', kind: 'before', days_before: 1, time: '12:00' };

test('own message: checked on saving; new one is off; another group cannot read, change or delete it', () => {
  const a = newGroup(); const b = newGroup();
  assert.equal(custom.create(a.id, { ...ok, title: ' ' }).code, 400);
  assert.equal(custom.create(a.id, { ...ok, body: '' }).problem.code, 'empty');
  assert.equal(custom.create(a.id, { ...ok, body: 'x {password}' }).problem.placeholder, 'password');
  assert.equal(custom.create(a.id, { ...ok, time: '22:00' }).problem.code, 'time_window');
  assert.equal(custom.create(a.id, { ...ok, days_before: 7 }).problem.code, 'bad_days');
  assert.equal(custom.create(a.id, { ...ok, kind: 'daily' }).problem.code, 'bad_kind');
  const id = custom.create(a.id, ok).id;
  assert.equal(custom.get(a.id, id).enabled, 0);
  assert.equal(custom.get(b.id, id), null);
  assert.equal(custom.update(b.id, id, { enabled: true }).code, 404);
  assert.equal(custom.remove(b.id, id).code, 404);
  assert.equal(custom.update(a.id, id, { enabled: true }).success, true);
  assert.equal(custom.get(a.id, id).body, ok.body, 'a partial update keeps the rest');
  assert.equal(custom.remove(a.id, id).success, true);
  assert.equal(custom.list(a.id).length, 0);
  assert.equal(custom.update(a.id, id, { enabled: true }).code, 404);
});

test('own message: sent at its time to consented guests of THAT meeting only, once per meeting; switched off or group in setup: nothing', async () => {
  const g = newGroup(); const setup = newGroup('setup');
  const yes = guest(g, 'Анна Тест');
  guest(g, 'Без согласия', { consent: false }); guest(g, 'Из импорта', { imported: 1 }); guest(g, 'Выключен', { wa: 0 }); guest(g, 'Другая встреча', { date: '14/12/26' });
  guest(setup, 'Настройка');
  const id = custom.create(g.id, { ...ok, enabled: true }).id;
  custom.create(g.id, { ...ok, title: 'off' });
  custom.create(setup.id, { ...ok, enabled: true });
  const w = wa(); let now = at(6, '11:00');                                          // Sunday, the day before the meeting
  const scheduler = createGroupScheduler({
    listGroups: () => [groups.getGroup(g.id), groups.getGroup(setup.id)], getRules: gid => custom.rules(gid), jobs: {}, store, now: () => now, log: () => {}, logError: () => {},
    resolveJob: key => { const i = idOfJob(key); return i === null ? null : (grp, { meetingDate }) => custom.run(grp, i, meetingDate, { whatsapp: w, messages }); },
  });
  await scheduler.tick(); assert.equal(w.sent.length, 0, 'too early');
  now = at(6, '12:01'); await scheduler.tick();
  assert.deepEqual(w.sent.map(s => s.id), [yes]);
  assert.match(w.sent[0].text, /^Привет, Анна! Ждём вас в Custom \d+ 7 декабря 2026\.$/);
  now = at(6, '12:02'); await scheduler.tick(); assert.equal(w.sent.length, 1, 'once per meeting');
  const run = store.runs(g.id)[0];
  assert.equal(run.job_key, `custom:${id}`); assert.equal(run.result, 'ok: sent 1, failed 0');
});

test('own message: WhatsApp not WORKING sends nothing and says so', async () => {
  const g = newGroup(); guest(g, 'Борис Тест');
  const id = custom.create(g.id, { ...ok, enabled: true }).id;
  const w = wa('SCAN_QR_CODE');
  await assert.rejects(custom.run(g, id, '07/12/26', { whatsapp: w, messages }), /WhatsApp is SCAN_QR_CODE/);
  assert.equal(w.sent.length, 0);
});
