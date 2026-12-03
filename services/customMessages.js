'use strict';

// The group's OWN messages to the guests of the nearest meeting: written by an admin (tab "Сообщения"), sent every week at a time
// set relative to the meeting. They obey the rules of every other mailing to guests: only an ACTIVE group, only guests of THAT
// meeting who consented (never imported history), only 08:00-21:00, once per meeting (job_runs, key "custom:<id>").

const { validate } = require('./messages');
const defaults = require('./messageDefaults');
const sched = require('./messageSchedule');

const JOB = id => `custom:${id}`;
const idOfJob = key => { const m = /^custom:(\d+)$/.exec(String(key)); return m ? Number(m[1]) : null; };
const LIMITS = { title: 80, body: 4000 };

function createCustomMessages({ db, groups }) {
  db.exec(`CREATE TABLE IF NOT EXISTS custom_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, days_before INTEGER, time TEXT, after_minutes INTEGER,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by_member_id INTEGER, deleted_at TEXT
  )`);   // a deleted message stays in the table: the journal job_runs refers to it

  const list = gid => db.prepare('SELECT * FROM custom_messages WHERE group_id = ? AND deleted_at IS NULL ORDER BY id').all(gid);
  const get = (gid, id) => db.prepare('SELECT * FROM custom_messages WHERE id = ? AND group_id = ? AND deleted_at IS NULL').get(id, gid) || null;
  const rules = gid => list(gid).map(m => ({ job_key: JOB(m.id), enabled: m.enabled, kind: m.kind, days_before: m.days_before, time: m.time, after_minutes: m.after_minutes }));

  // -> { value } with the fields to store, or { error, problem?, code }
  function check(gid, input, cur) {
    const pick = k => (input[k] === undefined ? (cur ? cur[k] : undefined) : input[k]);
    const title = String(pick('title') ?? '').trim();
    const body = String(pick('body') ?? '');
    if (!title) return { error: 'the name cannot be empty', code: 400 };
    if (title.length > LIMITS.title) return { error: `the name is too long (${LIMITS.title})`, code: 400 };
    if (body.length > LIMITS.body) return { error: `the text is too long (${LIMITS.body})`, code: 400 };
    const bad = validate('custom', body, defaults.CUSTOM);
    if (bad) return { error: bad.message, problem: bad, code: 400 };
    const kind = pick('kind') || 'before';
    const rule = { kind, days_before: kind === 'before' ? Number(pick('days_before') ?? 1) : null,
      time: kind === 'before' ? String(pick('time') || '10:00') : null, after_minutes: kind === 'after' ? Number(pick('after_minutes') ?? 0) : null };
    const wrong = sched.validateRule('custom', rule, groups.getGroup(gid));
    if (wrong) return { error: wrong.message, problem: { code: wrong.code }, code: 400 };
    const enabled = pick('enabled') ? 1 : 0;
    return { value: { title, body, enabled, ...rule } };
  }

  function create(gid, input, memberId = null) {
    const c = check(gid, input || {}, null);
    if (c.error) return c;
    const v = c.value; const now = new Date().toISOString();
    const id = db.prepare(`INSERT INTO custom_messages (group_id, title, body, enabled, kind, days_before, time, after_minutes, created_at, updated_at, updated_by_member_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(gid, v.title, v.body, v.enabled, v.kind, v.days_before, v.time, v.after_minutes, now, now, memberId).lastInsertRowid;
    return { success: true, id: Number(id) };
  }
  function update(gid, id, input, memberId = null) {
    const cur = get(gid, id);
    if (!cur) return { error: 'message not found', code: 404 };
    const c = check(gid, input || {}, cur);
    if (c.error) return c;
    const v = c.value;
    db.prepare(`UPDATE custom_messages SET title = ?, body = ?, enabled = ?, kind = ?, days_before = ?, time = ?, after_minutes = ?, updated_at = ?, updated_by_member_id = ?
      WHERE id = ? AND group_id = ?`).run(v.title, v.body, v.enabled, v.kind, v.days_before, v.time, v.after_minutes, new Date().toISOString(), memberId, id, gid);
    return { success: true, id };
  }
  function remove(gid, id, memberId = null) {
    const done = db.prepare('UPDATE custom_messages SET deleted_at = ?, enabled = 0, updated_by_member_id = ? WHERE id = ? AND group_id = ? AND deleted_at IS NULL')
      .run(new Date().toISOString(), memberId, id, gid).changes;
    return done ? { success: true } : { error: 'message not found', code: 404 };
  }

  // The scheduled send. -> a short result for the journal; throws when nothing could be sent.
  async function run(group, id, meetingDate, { whatsapp, messages }) {
    const m = get(group.id, id);
    if (!m || !m.enabled) return 'switched off';
    const guests = db.prepare(`SELECT * FROM guests WHERE meetingDate = ? AND group_id = ? AND wa_enabled = 1
      AND consent_at IS NOT NULL AND consent_at != '' AND COALESCE(imported, 0) = 0 ORDER BY createdAt ASC`).all(meetingDate, group.id);
    if (!guests.length) return 'no guests';
    const status = await whatsapp.getSessionStatus().catch(() => 'UNAVAILABLE');
    if (status !== 'WORKING') throw new Error(`WhatsApp is ${status}, nothing sent`);
    const r = await whatsapp.sendWithDelay(guests, g => messages.custom(group.id, m.body, g, meetingDate));
    return `sent ${r.sent}, failed ${r.failed}`;
  }

  return { list, get, rules, create, update, remove, run };
}

module.exports = { createCustomMessages, idOfJob, JOB, LIMITS };
