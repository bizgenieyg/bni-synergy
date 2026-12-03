'use strict';

// Schedule of the automatic mailings of a group (task 19): the rules (group_schedule), when a rule fires next, what is due now
// and the checks of a rule before saving. Pure functions + the small DB layer for the table and the journal job_runs.
//
// A rule fires relative to the meeting of the group (weekly, on `meeting_weekday`, in the group's time zone):
//   kind 'before' : `days_before` days before the meeting day, at `time`            (e.g. 4 days before, 10:00)
//   kind 'after'  : on the meeting day, `after_minutes` after the meeting starts     (needs `meeting_time`)
//   kind 'daily'  : every day at `time` (birthdays); it has no meeting
// Every firing belongs to a meeting date (for 'daily' - the day itself): job_runs holds one row per (group, job, meeting date),
// so a job never runs twice for the same meeting, whatever happens to the server.

const { zonedParts } = require('./groups');
const defaults = require('./messageDefaults');

const p2 = n => String(n).padStart(2, '0');
const key = ({ y, m, d }) => `${p2(d)}/${p2(m)}/${p2(y % 100)}`;                  // DD/MM/YY, the format used everywhere
const toMin = hhmm => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
const fmtMin = n => `${p2(Math.floor(n / 60))}:${p2(n % 60)}`;

// The instant (ms) at which the wall clock of `tz` shows y-m-d hh:mm
function zonedInstant(y, m, d, minutes, tz) {
  let t = Date.UTC(y, m - 1, d, 0, minutes);
  for (let i = 0; i < 3; i++) {                                   // correct the guess by the zone offset at that moment
    const z = zonedParts(new Date(t), tz);
    const shown = Date.UTC(z.y, z.m - 1, z.d, 0, z.minutes);
    const want = Date.UTC(y, m - 1, d, 0, minutes);
    if (shown === want) break;
    t += want - shown;
  }
  return t;
}

// Minutes after midnight at which the rule fires on its day; null when the rule cannot be placed (no meeting time)
function fireMinutes(rule, group) {
  if (rule.kind === 'after') return group.meeting_time ? toMin(group.meeting_time) + Number(rule.after_minutes || 0) : null;
  return rule.time ? toMin(rule.time) : null;
}

// Firings of a rule around `now`: [{ at: ms, meetingDate: 'DD/MM/YY' }] sorted by time (from yesterday to ~2 weeks ahead)
function firings(rule, group, now) {
  const tz = group.timezone || 'Asia/Jerusalem';
  const base = zonedParts(now, tz);
  const mins = fireMinutes(rule, group);
  if (mins === null || mins === undefined) return [];
  const out = [];
  for (let i = -8; i <= 15; i++) {
    const day = new Date(Date.UTC(base.y, base.m - 1, base.d + i));
    const c = { y: day.getUTCFullYear(), m: day.getUTCMonth() + 1, d: day.getUTCDate(), dow: day.getUTCDay() };
    if (rule.kind === 'daily') { out.push({ at: zonedInstant(c.y, c.m, c.d, mins, tz), meetingDate: key(c) }); continue; }
    if (group.meeting_weekday === null || group.meeting_weekday === undefined || group.meeting_weekday === '') return [];
    if (c.dow !== Number(group.meeting_weekday)) continue;            // c is a meeting day
    const fireDay = new Date(Date.UTC(c.y, c.m - 1, c.d - (rule.kind === 'before' ? Number(rule.days_before || 0) : 0)));
    out.push({ at: zonedInstant(fireDay.getUTCFullYear(), fireDay.getUTCMonth() + 1, fireDay.getUTCDate(), mins, tz), meetingDate: key(c) });
  }
  return out.sort((a, b) => a.at - b.at);
}

// The next firing at or after `now`: { at: Date, meetingDate } | null
function nextFire(rule, group, now = new Date()) {
  const f = firings(rule, group, now).find(x => x.at >= now.getTime());
  return f ? { at: new Date(f.at), meetingDate: f.meetingDate } : null;
}

// The firing that is due now: it started at most `windowMs` ago. -> meetingDate 'DD/MM/YY' | null
function dueNow(rule, group, now = new Date(), windowMs = 5 * 60_000) {
  const t = now.getTime();
  const f = firings(rule, group, now).filter(x => x.at <= t && t - x.at < windowMs).pop();
  return f ? f.meetingDate : null;
}

// "Saturday 05/12 19:00" in the time zone and language of the group
function describe(date, group, language) {
  const tz = group.timezone || 'Asia/Jerusalem';
  const loc = language === 'he' ? 'he-IL' : language === 'en' ? 'en-GB' : 'ru-RU';
  const day = new Intl.DateTimeFormat(loc, { weekday: 'long', timeZone: tz }).format(date);
  const z = zonedParts(date, tz);
  return `${day} ${p2(z.d)}/${p2(z.m)} ${fmtMin(z.minutes)}`;
}

// Checks a rule before saving. -> null | { code, message }
const GUEST_FROM = 8 * 60; const GUEST_TO = 21 * 60;
function validateRule(jobKey, rule, group) {
  const def = jobKey === 'custom' ? { kind: 'weekly', guest: true } : defaults.SCHEDULE[jobKey];   // 'custom': the group's own message to guests
  if (!def) return { code: 'unknown_job', message: `unknown mailing: ${jobKey}` };
  const kinds = def.kind === 'daily' ? ['daily'] : ['before', 'after'];
  if (!kinds.includes(rule.kind)) return { code: 'bad_kind', message: `kind must be ${kinds.join(' or ')}` };
  if (rule.kind !== 'after') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(rule.time || ''))) return { code: 'bad_time', message: 'time: HH:MM' };
  }
  if (rule.kind === 'before') {
    const n = Number(rule.days_before);
    if (!Number.isInteger(n) || n < 0 || n > 6) return { code: 'bad_days', message: 'days_before: 0..6' };
  }
  if (rule.kind === 'after') {
    const n = Number(rule.after_minutes);
    if (!Number.isInteger(n) || n < 0 || n > 720) return { code: 'bad_minutes', message: 'after_minutes: 0..720' };
    if (!group.meeting_time) return { code: 'no_meeting_time', message: 'set the meeting time of the group first' };
  }
  if (def.guest) {                                                  // a mailing to guests: only in the daytime
    const m = fireMinutes(rule, group);
    if (m < GUEST_FROM || m > GUEST_TO) return { code: 'time_window', message: 'mailings to guests: from 08:00 to 21:00' };
  }
  return null;
}

// ─── DB layer ────────────────────────────────────────────────────────────────────────────────────────────────

function createScheduleStore(db) {
  const rows = gid => db.prepare('SELECT * FROM group_schedule WHERE group_id = ?').all(gid);
  const get = (gid, job) => db.prepare('SELECT * FROM group_schedule WHERE group_id = ? AND job_key = ?').get(gid, job) || null;
  const save = (gid, job, r, memberId = null) => db.prepare(`UPDATE group_schedule SET enabled = ?, kind = ?, days_before = ?, time = ?, after_minutes = ?,
      updated_at = ?, updated_by_member_id = ? WHERE group_id = ? AND job_key = ?`)
    .run(r.enabled ? 1 : 0, r.kind, r.kind === 'before' ? Number(r.days_before) : null, r.kind === 'after' ? null : r.time, r.kind === 'after' ? Number(r.after_minutes) : null,
      new Date().toISOString(), memberId, gid, job);
  // true for the one who gets to run the job for this meeting (INSERT OR IGNORE on the unique key: also across restarts)
  const claim = (gid, job, meetingDate, at = new Date()) => db.prepare('INSERT OR IGNORE INTO job_runs (group_id, job_key, meeting_date, started_at) VALUES (?, ?, ?, ?)')
    .run(gid, job, meetingDate, at.toISOString()).changes === 1;
  const finish = (gid, job, meetingDate, result, at = new Date()) => db.prepare('UPDATE job_runs SET finished_at = ?, result = ? WHERE group_id = ? AND job_key = ? AND meeting_date = ?')
    .run(at.toISOString(), String(result).slice(0, 300), gid, job, meetingDate);
  const runs = (gid, limit = 30) => db.prepare('SELECT * FROM job_runs WHERE group_id = ? ORDER BY id DESC LIMIT ?').all(gid, limit);
  return { rows, get, save, claim, finish, runs };
}

module.exports = { zonedInstant, firings, nextFire, dueNow, describe, validateRule, createScheduleStore, key };
