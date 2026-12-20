'use strict';

const path           = require('path');
const fs             = require('fs');
const { randomUUID } = require('crypto');
const Database       = require('better-sqlite3');
const groupsMigration = require('./groupsMigration');
const DEFAULT_GROUP = groupsMigration.DEFAULT_GROUP_ID;

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'guests.db');

const dir = path.dirname(DB_PATH);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

// A brand new file has nothing to back up before the first migration.
const dbFileExisted = fs.existsSync(DB_PATH) && fs.statSync(DB_PATH).size > 0;
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ─── Schema: guests ───────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS guests (
    id          TEXT PRIMARY KEY,
    firstName   TEXT NOT NULL,
    lastName    TEXT NOT NULL,
    phone       TEXT NOT NULL,
    specialty   TEXT NOT NULL DEFAULT '',
    invitedBy   TEXT NOT NULL DEFAULT '',
    meetingDate TEXT NOT NULL,
    paid        INTEGER NOT NULL DEFAULT 0,
    paidAt      TEXT,
    createdAt   TEXT NOT NULL,
    waSent      INTEGER NOT NULL DEFAULT 0,
    sheetRow    INTEGER,
    wa_enabled  INTEGER NOT NULL DEFAULT 1
  );

  CREATE INDEX IF NOT EXISTS idx_guests_meeting ON guests(meetingDate);
  CREATE INDEX IF NOT EXISTS idx_guests_phone   ON guests(phone);
  CREATE INDEX IF NOT EXISTS idx_guests_created ON guests(createdAt);
`);

// Migrate existing DBs that predate wa_enabled column
try {
  db.exec('ALTER TABLE guests ADD COLUMN wa_enabled INTEGER NOT NULL DEFAULT 1');
} catch { /* column already exists — ignore */ }

// Migrate: merge firstName + lastName into single name column
try {
  db.exec('ALTER TABLE guests ADD COLUMN name TEXT NOT NULL DEFAULT \'\'');
} catch { /* already exists */ }
db.exec("UPDATE guests SET name = TRIM(firstName || ' ' || COALESCE(lastName, '')) WHERE name = '' OR name IS NULL");

// Migrate: add guest confirmation columns
try { db.exec('ALTER TABLE guests ADD COLUMN confirmed INTEGER DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE guests ADD COLUMN confirmed_at TEXT'); } catch {}
try { db.exec('ALTER TABLE guests ADD COLUMN guide_sent INTEGER DEFAULT 0'); } catch {}
try { db.exec("ALTER TABLE guests ADD COLUMN source TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE guests ADD COLUMN guest_type TEXT NOT NULL DEFAULT 'guest'"); } catch {}
try { db.exec('ALTER TABLE guests ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0'); } catch {}
try { db.exec("ALTER TABLE guests ADD COLUMN profile_status TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE guests ADD COLUMN introduction TEXT NOT NULL DEFAULT ''"); } catch {}
db.exec(`
  CREATE TABLE IF NOT EXISTS mail_intake (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id  TEXT NOT NULL UNIQUE,
    received_at TEXT NOT NULL,
    status      TEXT NOT NULL,
    guest_id    TEXT,
    raw_path    TEXT NOT NULL DEFAULT ''
  );
`);
try { db.exec('ALTER TABLE mail_intake ADD COLUMN parsed_json TEXT'); } catch {}
try { db.exec('ALTER TABLE mail_intake ADD COLUMN notified_at TEXT'); } catch {}
// Auto-confirm all guests registered before 2026-03-20
db.exec("UPDATE guests SET confirmed = 1 WHERE createdAt < '2026-03-20T00:00:00.000Z' AND confirmed = 0");

// Migrate: add email column
try { db.exec("ALTER TABLE guests ADD COLUMN email TEXT NOT NULL DEFAULT ''"); } catch {}

// ─── Schema: members ──────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS members (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    name      TEXT UNIQUE NOT NULL,
    profession TEXT NOT NULL DEFAULT '',
    phone     TEXT NOT NULL DEFAULT '',
    birthday  TEXT NOT NULL DEFAULT '',
    active    INTEGER NOT NULL DEFAULT 1,
    createdAt TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_members_active   ON members(active);
  CREATE INDEX IF NOT EXISTS idx_members_birthday ON members(birthday);
`);

// ─── Seed members ─────────────────────────────────────────────────────────────

// Initial members of a brand-new DB come from a data file (not from code), and only while the table is empty.
const SEED_MEMBERS_FILE = path.join(__dirname, '..', 'scripts', 'seed-members-group1.json');
const seedMembers = (() => {
  try { return JSON.parse(fs.readFileSync(SEED_MEMBERS_FILE, 'utf8')); } catch { return []; }
})();

const stmtSeedMember = db.prepare(
  `INSERT OR IGNORE INTO members (name, profession, phone, birthday, active, createdAt)
   VALUES (?, ?, ?, ?, 1, datetime('now'))`
);
const seedAll = db.transaction(() => {
  if (db.prepare('SELECT COUNT(*) c FROM members').get().c > 0) return;
  for (const m of seedMembers) {
    // a member needs a phone (letters, notifications): entries without one are not seeded
    if (!String(m.phone || '').trim()) { console.warn(`[Seed] member "${m.name}" has no phone in ${path.basename(SEED_MEMBERS_FILE)}: skipped`); continue; }
    stmtSeedMember.run(m.name, m.profession, m.phone, m.birthday);
  }
});
seedAll();

// ─── Helpers ──────────────────────────────────────────────────────────────────

function normalizePhone(phone) {
  if (!phone) return '';
  let digits = String(phone).replace(/\D/g, '');
  if (digits.startsWith('972')) digits = digits.slice(3);
  if (digits.startsWith('0'))   digits = digits.slice(1);
  if (digits.length !== 9) return String(phone); // unrecognised — keep original
  return '972' + digits;
}

// Migrate existing phones to 972XXXXXXXXX — idempotent, runs every startup
;(function migratePhones() {
  const gRows = db.prepare('SELECT id, phone FROM guests').all();
  for (const g of gRows) {
    const n = normalizePhone(g.phone);
    if (n !== g.phone) db.prepare('UPDATE guests SET phone=? WHERE id=?').run(n, g.id);
  }
  const mRows = db.prepare('SELECT id, phone FROM members').all();
  for (const m of mRows) {
    const n = normalizePhone(m.phone);
    if (n !== m.phone) db.prepare('UPDATE members SET phone=? WHERE id=?').run(n, m.id);
  }
}());

// ─── Guests CRUD ──────────────────────────────────────────────────────────────

function insertGuest({ name, phone, specialty, invitedBy, meetingDate, paid = 0, paidAt = null, email = '',
                       waEnabled = 1, source = '', needsReview = 0, guestType = 'guest',
                       groupId = DEFAULT_GROUP, invitedByMemberId = null, prefillToken = null,
                       consentAt = null, consentVersion = null, imported = 0, attendance = '', candidateId = null, invitedByCandidateId = null }) {
  const id        = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO guests
      (id, name, firstName, lastName, phone, specialty, invitedBy, meetingDate, paid, paidAt, createdAt, wa_enabled, email,
       source, needs_review, guest_type, group_id, invited_by_member_id, prefill_token, consent_at, consent_version, imported, attendance, candidate_id, invited_by_candidate_id)
    VALUES (?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    name.trim(), normalizePhone(phone),
    (specialty || '').trim(), (invitedBy || '').trim(),
    meetingDate, paid, paidAt, createdAt, waEnabled, (email || '').trim(),
    source, needsReview ? 1 : 0, guestType === 'sub' ? 'sub' : 'guest',
    groupId, invitedByMemberId, prefillToken, consentAt, consentVersion, imported ? 1 : 0, attendance || '', candidateId, invitedByCandidateId,
  );
  return id;
}

// The guest's own consent to WhatsApp messages (given in the guest form). Nothing else counts as consent.
function setGuestConsent(id, version, at = new Date().toISOString()) {
  db.prepare('UPDATE guests SET consent_at = ?, consent_version = ? WHERE id = ?').run(at, version, id);
}

function getGuestByPrefillToken(token, groupId = null) {
  if (!token || String(token).length < 16) return null;
  const g = db.prepare('SELECT * FROM guests WHERE prefill_token = ?').get(String(token));
  return g && (groupId === null || g.group_id === groupId) ? g : null;
}

// The form overrides what the letter said: the guest checked and may have corrected his data.
function updateGuestFromForm(id, { name, phone, specialty, email, invitedBy, invitedByMemberId }) {
  db.prepare(`UPDATE guests SET name = ?, phone = ?, specialty = ?, email = ?, wa_enabled = 1, imported = 0,
    invitedBy = COALESCE(NULLIF(?, ''), invitedBy), invited_by_member_id = COALESCE(?, invited_by_member_id) WHERE id = ?`)
    .run(name.trim(), normalizePhone(phone), (specialty || '').trim(), (email || '').trim(), (invitedBy || '').trim(), invitedByMemberId ?? null, id);
}

function findGuestByDatePhone(meetingDate, phone, groupId = DEFAULT_GROUP) {
  const p = normalizePhone(phone);
  if (!p) return null;
  return db.prepare('SELECT * FROM guests WHERE meetingDate = ? AND phone = ? AND group_id = ? LIMIT 1').get(meetingDate, p, groupId) || null;
}

// A BNI Connect letter: the record of that guest for that date, also when an admin has changed the phone / the name of the record since
// (orig_phone / orig_name keep what the letter said), so a repeated letter is a duplicate and never overwrites the admin's fix.
function findGuestByLetter(meetingDate, phone, name, groupId = DEFAULT_GROUP) {
  const p = normalizePhone(phone);
  if (p) {
    const r = db.prepare('SELECT * FROM guests WHERE meetingDate = ? AND group_id = ? AND (phone = ? OR orig_phone = ?) LIMIT 1').get(meetingDate, groupId, p, p);
    if (r) return r;
  }
  const n = String(name || '').trim();
  if (!n || p) return null;
  return db.prepare('SELECT * FROM guests WHERE meetingDate = ? AND group_id = ? AND (name = ? OR orig_name = ?) LIMIT 1').get(meetingDate, groupId, n, n) || null;
}

function findGuestByDateName(meetingDate, name, groupId = DEFAULT_GROUP) {
  if (!name) return null;
  return db.prepare('SELECT * FROM guests WHERE meetingDate = ? AND name = ? AND group_id = ? LIMIT 1').get(meetingDate, name.trim(), groupId) || null;
}

// Fill only empty text fields of an existing guest (used when a BNI email matches an already registered guest)
function fillGuestEmptyFields(id, { name, specialty, invitedBy, email }) {
  db.prepare(`
    UPDATE guests SET
      name      = CASE WHEN name = ''      THEN ? ELSE name END,
      specialty = CASE WHEN specialty = '' THEN ? ELSE specialty END,
      invitedBy = CASE WHEN invitedBy = '' THEN ? ELSE invitedBy END,
      email     = CASE WHEN email = ''     THEN ? ELSE email END
    WHERE id = ?
  `).run((name || '').trim(), (specialty || '').trim(), (invitedBy || '').trim(), (email || '').trim(), id);
}

function setGuestProfileStatus(id, status) {
  db.prepare('UPDATE guests SET profile_status = ? WHERE id = ?').run(status, id);
}

function claimMailIntake(messageId, rawPath = '', groupId = DEFAULT_GROUP) {
  try {
    db.prepare('INSERT INTO mail_intake (message_id, received_at, status, raw_path, group_id) VALUES (?, ?, ?, ?, ?)')
      .run(messageId, new Date().toISOString(), 'processing', rawPath, groupId);
    return true;
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return false;
    throw err;
  }
}

function finishMailIntake(messageId, { status, guestId = null, rawPath = '', parsedJson = null, notifiedAt = null, reason = '', groupId = null }) {
  db.prepare('UPDATE mail_intake SET status = ?, guest_id = ?, raw_path = ?, parsed_json = ?, notified_at = ?, reason = ?, group_id = COALESCE(?, group_id) WHERE message_id = ?')
    .run(status, guestId, rawPath, parsedJson, notifiedAt, reason, groupId, messageId);
}

// "Needs review" queue: letters that could not be tied to a group + inviter. Nothing is guessed.
// Letters whose group could not be determined belong to nobody: only the owner sees them.
const REVIEW_UNDETERMINED = ['group_not_found', 'group_ambiguous'];
// groupId: the letters of that group only (a group admin); omitted: all of them (the owner)
function listMailReview(groupId) {
  const rows = groupId
    ? db.prepare(`SELECT id, received_at, status, reason, group_id, parsed_json FROM mail_intake WHERE status = 'needs_review' AND group_id = ? AND reason NOT IN (${REVIEW_UNDETERMINED.map(() => '?').join(',')}) ORDER BY id DESC`).all(groupId, ...REVIEW_UNDETERMINED)
    : db.prepare("SELECT id, received_at, status, reason, group_id, parsed_json FROM mail_intake WHERE status = 'needs_review' ORDER BY id DESC").all();
  return rows.map(r => ({ id: r.id, received_at: r.received_at, reason: r.reason, group_id: r.group_id, ...JSON.parse(r.parsed_json || '{}') }));
}
function getMailIntakeById(id) {
  const r = db.prepare('SELECT * FROM mail_intake WHERE id = ?').get(Number(id));
  return r ? { ...r, parsed: JSON.parse(r.parsed_json || '{}') } : null;
}
function resolveMailIntake(id, { status, guestId = null, groupId = null, notifiedAt = null }) {
  db.prepare('UPDATE mail_intake SET status = ?, guest_id = ?, group_id = COALESCE(?, group_id), notified_at = ? WHERE id = ?')
    .run(status, guestId, groupId, notifiedAt, Number(id));
}

// Was a message already sent for this guest (normalized phone + meeting date; name if the letter has no phone)?
function findSentIntake({ phone, name, meetingDate, statuses, groupId = DEFAULT_GROUP }) {
  const field = phone ? 'phone' : 'name';
  const value = phone || name;
  if (!value) return null;
  const marks = statuses.map(() => '?').join(',');
  return db.prepare(
    `SELECT id FROM mail_intake WHERE status IN (${marks}) AND group_id = ? AND json_extract(parsed_json, '$.${field}') = ? AND json_extract(parsed_json, '$.meetingDate') = ? LIMIT 1`
  ).get(...statuses, groupId, value, meetingDate) || null;
}

function findDuplicateGuest(meetingDate, phone, name, groupId = DEFAULT_GROUP) {
  const normalizedPhone = normalizePhone(phone);
  return db.prepare(
    'SELECT id FROM guests WHERE meetingDate = ? AND (phone = ? OR name = ?) AND group_id = ? LIMIT 1'
  ).get(meetingDate, normalizedPhone, name.trim(), groupId) || null;
}

function updateSheetRow(id, sheetRow) {
  db.prepare('UPDATE guests SET sheetRow = ? WHERE id = ?').run(sheetRow, id);
}

function updateGuestSpecialty(id, specialty) {
  db.prepare('UPDATE guests SET specialty = ? WHERE id = ?').run((specialty || '').trim(), id);
}

function markWaSent(id) {
  db.prepare('UPDATE guests SET waSent = 1 WHERE id = ?').run(id);
}

function markPaid(id) {
  db.prepare('UPDATE guests SET paid = 1, paidAt = ? WHERE id = ?')
    .run(new Date().toISOString(), id);
}

function markConfirmed(id) {
  db.prepare('UPDATE guests SET confirmed = 1, confirmed_at = ? WHERE id = ?')
    .run(new Date().toISOString(), id);
}

// Atomic: only the first confirm click wins the right to send the guide
function claimGuideSent(id) {
  return db.prepare('UPDATE guests SET guide_sent = 1 WHERE id = ? AND COALESCE(guide_sent, 0) = 0').run(id).changes === 1;
}

function releaseGuideSent(id) {
  db.prepare('UPDATE guests SET guide_sent = 0 WHERE id = ?').run(id);
}

function markDeclined(id) {
  db.prepare('UPDATE guests SET confirmed = -1, wa_enabled = 0, confirmed_at = ? WHERE id = ?')
    .run(new Date().toISOString(), id);
}

function toggleWaEnabled(id) {
  const guest = db.prepare('SELECT wa_enabled FROM guests WHERE id = ?').get(id);
  if (!guest) return null;
  const next = guest.wa_enabled ? 0 : 1;
  db.prepare('UPDATE guests SET wa_enabled = ? WHERE id = ?').run(next, id);
  return next;
}

// The inviter is read by ID (join); the old text stays only for rows without a match.
// The API keeps the old `invitedBy` key (name) and adds `invitedByMemberId`.
const GUEST_SELECT = `SELECT g.*, m.name AS _inviter_name, c.name AS _cand_name FROM guests g LEFT JOIN members m ON m.id = g.invited_by_member_id
  LEFT JOIN candidates c ON c.id = g.invited_by_candidate_id`;
function withInviter(rows) {
  return rows.map(({ _inviter_name, _cand_name, ...g }) => ({
    ...g,
    invitedBy: _inviter_name || _cand_name || g.invitedBy,
    invitedByMemberId: g.invited_by_member_id ?? null,
    invitedByCandidateId: g.invited_by_candidate_id ?? null,
  }));
}

function getGuestsByDate(meetingDate, groupId = DEFAULT_GROUP) {
  return withInviter(db.prepare(
    `${GUEST_SELECT} WHERE g.meetingDate = ? AND g.group_id = ? ORDER BY g.createdAt ASC`
  ).all(meetingDate, groupId));
}

function getAllGuests(groupId = DEFAULT_GROUP) {
  return withInviter(db.prepare(`${GUEST_SELECT} WHERE g.group_id = ? ORDER BY g.meetingDate DESC, g.createdAt ASC`).all(groupId));
}

/**
 * Compute a numeric sort score for a meeting date string.
 * Handles DD/MM, DD/MM/YY, DD/MM/YYYY.
 * For DD/MM without year: infers year using Monday-check then past/future check.
 */
function _dateScore(dateStr) {
  const parts = dateStr.split('/');
  if (parts.length < 2) return 0;
  const dd = parseInt(parts[0], 10) || 0;
  const mm = parseInt(parts[1], 10) || 0;
  let year;
  if (parts.length >= 3) {
    const raw = parseInt(parts[2], 10) || 0;
    year = raw < 100 ? 2000 + raw : raw;
  } else {
    // Infer year: prefer the year where this DD/MM falls on a Monday
    const today    = new Date();
    const curYear  = today.getFullYear();
    const isMonday = (y) => new Date(y, mm - 1, dd).getDay() === 1;
    if      (isMonday(curYear))     year = curYear;
    else if (isMonday(curYear - 1)) year = curYear - 1;
    else {
      // Fallback: if date is in the future this year → last year
      today.setHours(0, 0, 0, 0);
      year = new Date(curYear, mm - 1, dd) > today ? curYear - 1 : curYear;
    }
  }
  return year * 10000 + mm * 100 + dd;
}

function getMeetingDates(groupId = DEFAULT_GROUP) {
  const rows = db.prepare('SELECT DISTINCT meetingDate FROM guests WHERE group_id = ?').all(groupId);
  return rows
    .map(r => r.meetingDate)
    .sort((a, b) => _dateScore(b) - _dateScore(a)); // newest first
}

function getGuestById(id) {
  return db.prepare('SELECT * FROM guests WHERE id = ?').get(id);
}

function findGuestByPhone(rawPhone, groupId = null) {
  const target = normalizePhone(rawPhone);
  const all    = groupId === null ? db.prepare('SELECT * FROM guests').all()
                                  : db.prepare('SELECT * FROM guests WHERE group_id = ?').all(groupId);
  return all.find(g => normalizePhone(g.phone) === target) || null;
}

function getTotalCount(groupId = DEFAULT_GROUP) {
  return db.prepare('SELECT COUNT(*) as c FROM guests WHERE group_id = ?').get(groupId).c;
}

// ─── Members CRUD ─────────────────────────────────────────────────────────────

function getAllMembers(groupId = DEFAULT_GROUP) {
  return db.prepare('SELECT * FROM members WHERE group_id = ? ORDER BY name ASC').all(groupId);
}

function getActiveMembers(groupId = DEFAULT_GROUP) {
  return db.prepare('SELECT * FROM members WHERE active = 1 AND group_id = ? ORDER BY sort_order ASC, id ASC').all(groupId);
}

function reorderMembers(ids) {
  const stmt = db.prepare('UPDATE members SET sort_order = ? WHERE id = ?');
  db.transaction(list => list.forEach((id, idx) => stmt.run(idx + 1, id)))(ids);
}

function getMemberById(id) {
  return db.prepare('SELECT * FROM members WHERE id = ?').get(id);
}

function requirePhone(phone) {
  const p = normalizePhone(phone || '');
  if (!p) throw new Error('members.phone is required');
  return p;
}

function insertMember({ name, profession, profession_he, name_he, phone, birthday, groupId = DEFAULT_GROUP }) {
  requirePhone(phone);
  const createdAt = new Date().toISOString();
  const info = db.prepare(
    `INSERT INTO members (name, profession, profession_he, name_he, phone, birthday, active, createdAt, group_id)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(name.trim(), (profession || '').trim(), (profession_he || '').trim(), (name_he || '').trim(), normalizePhone(phone || ''), (birthday || '').trim(), createdAt, groupId);
  return info.lastInsertRowid;
}

function updateMember(id, { name, profession, profession_he, name_he, phone, birthday, active }) {
  const current = getMemberById(id);
  if (!current) return null;
  requirePhone(phone ?? current.phone);
  db.prepare(
    `UPDATE members SET
       name          = ?,
       profession    = ?,
       profession_he = ?,
       name_he       = ?,
       phone         = ?,
       birthday      = ?,
       active        = ?
     WHERE id = ?`
  ).run(
    (name          ?? current.name).trim(),
    (profession    ?? current.profession).trim(),
    (profession_he ?? current.profession_he ?? '').trim(),
    (name_he       ?? current.name_he ?? '').trim(),
    normalizePhone(phone ?? current.phone),
    (birthday      ?? current.birthday).trim(),
    active         ?? current.active,
    id,
  );
  if (!(active ?? current.active)) db.prepare(`UPDATE members SET ${CLEAR_PW_SQL} WHERE id = ?`).run(id);
  return getMemberById(id);
}

function setMemberActive(id, active) {
  db.prepare('UPDATE members SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
  if (!active) db.prepare(`UPDATE members SET ${CLEAR_PW_SQL} WHERE id = ?`).run(id);
}

function updateMemberPhoto(id, filename) {
  db.prepare('UPDATE members SET photo = ? WHERE id = ?').run(filename, id);
}

function updateMemberProfile(id, { profession, profession_he, phone, birthday }) {
  const current = getMemberById(id);
  if (!current) return null;
  requirePhone(phone ?? current.phone);
  db.prepare(
    'UPDATE members SET profession = ?, profession_he = ?, phone = ?, birthday = ? WHERE id = ?'
  ).run(
    (profession ?? current.profession).trim(),
    (profession_he ?? current.profession_he ?? '').trim(),
    normalizePhone(phone ?? current.phone),
    (birthday   ?? current.birthday).trim(),
    id,
  );
  return getMemberById(id);
}

/**
 * Find members whose birthday starts with the given "DD/MM" prefix.
 */
function getMembersBirthday(ddmm, groupId = null) {
  return groupId === null
    ? db.prepare("SELECT * FROM members WHERE birthday LIKE ? AND active = 1").all(`${ddmm}%`)
    : db.prepare("SELECT * FROM members WHERE birthday LIKE ? AND active = 1 AND group_id = ?").all(`${ddmm}%`, groupId);
}

// Migrate existing DBs: add photo column to members
try { db.exec("ALTER TABLE members ADD COLUMN photo TEXT"); } catch {}
// Migrate: add Hebrew profession
try { db.exec("ALTER TABLE members ADD COLUMN profession_he TEXT NOT NULL DEFAULT ''"); } catch {}
// Migrate: add sort_order
try { db.exec("ALTER TABLE members ADD COLUMN sort_order INTEGER DEFAULT 999"); } catch {}
// Migrate: Hebrew name as written in BNI Connect
try { db.exec("ALTER TABLE members ADD COLUMN name_he TEXT NOT NULL DEFAULT ''"); } catch {}

// Fill name_he from scripts/members_he.json (key = members.name, exact, active members only). Only empty values are filled.
(function seedMembersHe() {
  const file = path.join(__dirname, '..', 'scripts', 'members_he.json');
  if (!fs.existsSync(file)) return;
  const map = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = db.prepare('SELECT id, name, name_he FROM members WHERE active = 1').all();
  const byName = new Map(rows.map(r => [r.name, r]));
  const upd = db.prepare("UPDATE members SET name_he = ? WHERE id = ? AND name_he = ''");
  let filled = 0;
  db.transaction(() => {
    for (const [name, he] of Object.entries(map)) {
      const r = byName.get(name);
      if (r && !r.name_he) filled += upd.run(he, r.id).changes;
    }
  })();
  const unmatchedKeys = Object.keys(map).filter(k => !byName.has(k));
  const noHe = db.prepare("SELECT name FROM members WHERE active = 1 AND name_he = '' ORDER BY name").all();
  if (filled || unmatchedKeys.length || noHe.length) {
    console.log(`[members_he] filled: ${filled}`);
    if (unmatchedKeys.length) console.log(`[members_he] keys without active member in DB: ${unmatchedKeys.join('; ')}`);
    if (noHe.length) console.log(`[members_he] active members without name_he: ${noHe.map(m => m.name).join('; ')}`);
  }
})();

// ─── Schema: settings ─────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
  );
`);

// `settings` is SYSTEM-only (infrastructure state). Anything that belongs to a group lives in
// `groups` / `group_settings`; touching such a key here is a bug, so it throws.
const SYSTEM_SETTING_PREFIXES = ['waha_last_problem:'];
const GROUP_ONLY_KEYS = new Set([...groupsMigration.GROUP_SETTING_KEYS, 'meeting_type', 'meeting_location',
  'meeting_waze_url', 'meeting_zoom_url', 'meeting_weekday', 'meeting_time']);
function assertSystemKey(key) {
  if (GROUP_ONLY_KEYS.has(key)) throw new Error(`settings key "${key}" belongs to a group: use getGroupSetting/setGroupSetting`);
}

function getSetting(key) {
  assertSystemKey(key);
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  assertSystemKey(key);
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value));
}

function getAllSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

// Per-group state/config. Reads fall back to the defaults of a fresh group.
function getGroupSetting(groupId, key) {
  const row = db.prepare('SELECT value FROM group_settings WHERE group_id = ? AND key = ?').get(groupId, key);
  if (row) return row.value;
  return key in groupsMigration.GROUP_SETTING_DEFAULTS ? groupsMigration.GROUP_SETTING_DEFAULTS[key] : null;
}

function setGroupSetting(groupId, key, value) {
  if (!db.prepare('SELECT 1 FROM groups WHERE id = ?').get(groupId)) throw new Error(`group ${groupId} does not exist`);
  db.prepare('INSERT OR REPLACE INTO group_settings (group_id, key, value) VALUES (?, ?, ?)').run(groupId, key, String(value));
}

function getGroupSettings(groupId) {
  const rows = db.prepare('SELECT key, value FROM group_settings WHERE group_id = ?').all(groupId);
  return { ...groupsMigration.GROUP_SETTING_DEFAULTS, ...Object.fromEntries(rows.map(r => [r.key, r.value])) };
}

// ─── Schema: votes ────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS votes (
    id            TEXT PRIMARY KEY,
    meetingDate   TEXT NOT NULL,
    voterPhone    TEXT NOT NULL,
    voterName     TEXT NOT NULL,
    candidateId   INTEGER NOT NULL,
    candidateName TEXT NOT NULL,
    createdAt     TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_votes_voter ON votes(meetingDate, voterPhone);
  CREATE INDEX IF NOT EXISTS idx_votes_date ON votes(meetingDate);
`);

// ─── Votes CRUD ───────────────────────────────────────────────────────────────

function hasVoted(meetingDate, rawPhone, groupId = DEFAULT_GROUP) {
  const phone = normalizePhone(rawPhone);
  return !!db.prepare(
    'SELECT 1 FROM votes WHERE meetingDate = ? AND voterPhone = ? AND group_id = ?'
  ).get(meetingDate, phone, groupId);
}

function insertVote({ meetingDate, voterPhone, voterName, candidateId, candidateName, groupId = DEFAULT_GROUP }) {
  const id        = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO votes (id, meetingDate, voterPhone, voterName, candidateId, candidateName, createdAt, group_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, meetingDate, normalizePhone(voterPhone), voterName.trim(), candidateId, candidateName, createdAt, groupId);
  return id;
}

function hasVotedByIp(meetingDate, ip, groupId = DEFAULT_GROUP) {
  return !!db.prepare(
    'SELECT 1 FROM votes WHERE meetingDate = ? AND voterPhone = ? AND group_id = ?'
  ).get(meetingDate, ip, groupId);
}

function insertVoteByIp({ meetingDate, voterIp, candidateId, candidateName, groupId = DEFAULT_GROUP }) {
  const id        = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO votes (id, meetingDate, voterPhone, voterName, candidateId, candidateName, createdAt, group_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, meetingDate, voterIp, '', candidateId, candidateName, createdAt, groupId);
  return id;
}

function getVoteResults(meetingDate, groupId = DEFAULT_GROUP) {
  return db.prepare(`
    SELECT candidateId, candidateName, COUNT(*) as votes
    FROM votes
    WHERE meetingDate = ? AND group_id = ?
    GROUP BY candidateId, candidateName
    ORDER BY votes DESC
  `).all(meetingDate, groupId);
}

function getVoteCount(meetingDate, groupId = DEFAULT_GROUP) {
  return db.prepare('SELECT COUNT(*) as c FROM votes WHERE meetingDate = ? AND group_id = ?').get(meetingDate, groupId).c;
}

function deleteVotesByDate(meetingDate, groupId = DEFAULT_GROUP) {
  db.prepare('DELETE FROM votes WHERE meetingDate = ? AND group_id = ?').run(meetingDate, groupId);
}

function insertAnonymousVote({ meetingDate, candidateId, candidateName, groupId = DEFAULT_GROUP }) {
  const id        = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO votes (id, meetingDate, voterPhone, voterName, candidateId, candidateName, createdAt, group_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, meetingDate, id, '', candidateId, candidateName, createdAt, groupId);
}

// ─── Schema: member_socials ───────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS member_socials (
    id         TEXT PRIMARY KEY,
    member_id  INTEGER NOT NULL,
    platform   TEXT NOT NULL,
    url        TEXT NOT NULL,
    label      TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_socials_member ON member_socials(member_id);
`);

// ─── Socials CRUD ─────────────────────────────────────────────────────────────

function getMemberSocials(memberId) {
  return db.prepare(
    'SELECT * FROM member_socials WHERE member_id = ? ORDER BY sort_order ASC, rowid ASC'
  ).all(memberId);
}

function setMemberSocials(memberId, socials) {
  const del = db.prepare('DELETE FROM member_socials WHERE member_id = ?');
  const ins = db.prepare(
    `INSERT INTO member_socials (id, member_id, platform, url, label, sort_order, group_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const owner = db.prepare('SELECT group_id FROM members WHERE id = ?').get(memberId);
  const gid = owner ? owner.group_id : DEFAULT_GROUP;
  db.transaction(() => {
    del.run(memberId);
    socials.forEach((s, i) => {
      ins.run(randomUUID(), memberId, s.platform, s.url.trim(), (s.label || '').trim(), i, gid);
    });
  })();
}

// ─── Schema: presentations ────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS presentations (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_date       TEXT NOT NULL,
    member_name        TEXT NOT NULL,
    change_description TEXT NOT NULL,
    notes              TEXT,
    status             TEXT NOT NULL DEFAULT 'pending',
    created_at         DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_presentations_date ON presentations(meeting_date);
`);

// ─── Presentations CRUD ───────────────────────────────────────────────────────

function getPresentations(meetingDate, groupId = DEFAULT_GROUP) {
  return meetingDate
    ? db.prepare('SELECT * FROM presentations WHERE meeting_date = ? AND group_id = ? ORDER BY created_at DESC').all(meetingDate, groupId)
    : db.prepare('SELECT * FROM presentations WHERE group_id = ? ORDER BY meeting_date DESC, created_at DESC').all(groupId);
}

function insertPresentation({ meeting_date, member_name, change_description, notes, groupId = DEFAULT_GROUP }) {
  const info = db.prepare(`
    INSERT INTO presentations (meeting_date, member_name, change_description, notes, group_id)
    VALUES (?, ?, ?, ?, ?)
  `).run(meeting_date.trim(), member_name.trim(), change_description.trim(), (notes || '').trim(), groupId);
  return info.lastInsertRowid;
}

function updatePresentation(id, { meeting_date, member_name, change_description, notes, status }) {
  const cur = db.prepare('SELECT * FROM presentations WHERE id = ?').get(id);
  if (!cur) return null;
  db.prepare(`
    UPDATE presentations
    SET meeting_date = ?, member_name = ?, change_description = ?, notes = ?, status = ?
    WHERE id = ?
  `).run(
    (meeting_date       ?? cur.meeting_date).trim(),
    (member_name        ?? cur.member_name).trim(),
    (change_description ?? cur.change_description).trim(),
    (notes              ?? cur.notes ?? '').trim(),
    status              ?? cur.status,
    id,
  );
  return db.prepare('SELECT * FROM presentations WHERE id = ?').get(id);
}

function togglePresentationStatus(id) {
  const cur = db.prepare('SELECT status FROM presentations WHERE id = ?').get(id);
  if (!cur) return null;
  const next = cur.status === 'done' ? 'pending' : 'done';
  db.prepare('UPDATE presentations SET status = ? WHERE id = ?').run(next, id);
  return next;
}

function deletePresentation(id) {
  db.prepare('DELETE FROM presentations WHERE id = ?').run(id);
}

// ─── Presentations: calendar migration ───────────────────────────────────────

// Add member_id column if not present
try { db.exec('ALTER TABLE presentations ADD COLUMN member_id INTEGER REFERENCES members(id)'); } catch {}

// Deduplicate: keep only the lowest-id row per meeting_date (needed before UNIQUE index)
if (!groupsMigration.hasColumn(db, 'presentations', 'group_id')) {
  db.exec(`
    DELETE FROM presentations
    WHERE id NOT IN (
      SELECT MIN(id) FROM presentations GROUP BY meeting_date
    )
  `);
}

// Create UNIQUE index on meeting_date (idempotent)
if (!groupsMigration.hasColumn(db, 'presentations', 'group_id')) {
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_pres_date_unique ON presentations(meeting_date)'); } catch {}
}

// Match member_id from members table by name (idempotent, runs every startup)
db.exec(`
  UPDATE presentations SET member_id = (
    SELECT id FROM members WHERE name LIKE '%' || member_name || '%'${groupsMigration.hasColumn(db, 'presentations', 'group_id') ? ' AND members.group_id = presentations.group_id' : ''} LIMIT 1
  ) WHERE member_id IS NULL AND member_name IS NOT NULL AND member_name != ''
`);

// ─── Presentations: calendar CRUD ────────────────────────────────────────────

function getPresentationByDate(date, groupId = DEFAULT_GROUP) {
  return db.prepare(`
    SELECT p.*, m.profession AS member_profession, m.photo AS member_photo
    FROM presentations p
    LEFT JOIN members m ON p.member_id = m.id
    WHERE p.meeting_date = ? AND p.group_id = ?
  `).get(date, groupId) || null;
}

function upsertPresentationByDate(date, { member_id, member_name, notes }, groupId = DEFAULT_GROUP) {
  const existing = db.prepare('SELECT id FROM presentations WHERE meeting_date = ? AND group_id = ?').get(date, groupId);
  if (existing) {
    db.prepare(
      'UPDATE presentations SET member_id = ?, member_name = ?, notes = ? WHERE meeting_date = ? AND group_id = ?'
    ).run(member_id ?? null, (member_name || '').trim(), (notes || '').trim(), date, groupId);
  } else {
    db.prepare(
      "INSERT INTO presentations (meeting_date, member_id, member_name, notes, change_description, group_id) VALUES (?, ?, ?, ?, '', ?)"
    ).run(date, member_id ?? null, (member_name || '').trim(), (notes || '').trim(), groupId);
  }
  return getPresentationByDate(date, groupId);
}

// ─── Schema: group_value ──────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS group_value (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_date  TEXT NOT NULL,
    member_id     INTEGER REFERENCES members(id),
    member_name   TEXT NOT NULL,
    meetings_1on1 INTEGER DEFAULT 0,
    referrals     INTEGER DEFAULT 0,
    closed_deals  INTEGER DEFAULT 0,
    deal_amount   REAL DEFAULT 0,
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_group_value_date ON group_value(meeting_date);
`);

// ─── Group Value CRUD ─────────────────────────────────────────────────────────

function getGroupValue(meetingDate, groupId = DEFAULT_GROUP) {
  return meetingDate
    ? db.prepare('SELECT * FROM group_value WHERE meeting_date = ? AND group_id = ? ORDER BY member_name ASC').all(meetingDate, groupId)
    : db.prepare('SELECT * FROM group_value WHERE group_id = ? ORDER BY meeting_date DESC, member_name ASC').all(groupId);
}

function getGroupValueSummary(groupId = DEFAULT_GROUP) {
  return db.prepare(`
    SELECT meeting_date,
           SUM(meetings_1on1) as total_1on1,
           SUM(referrals)     as total_referrals,
           SUM(closed_deals)  as total_deals,
           SUM(deal_amount)   as total_amount,
           COUNT(*)           as member_count
    FROM group_value
    WHERE group_id = ?
    GROUP BY meeting_date
    ORDER BY meeting_date DESC
  `).all(groupId);
}

function getGroupValueTotals(groupId = DEFAULT_GROUP) {
  return db.prepare(`
    SELECT SUM(meetings_1on1) as total_1on1,
           SUM(referrals)     as total_referrals,
           SUM(closed_deals)  as total_deals,
           SUM(deal_amount)   as total_amount
    FROM meeting_stats WHERE group_id = ?
  `).get(groupId);
}

function getGroupValueTotalsByPeriod(days, groupId = DEFAULT_GROUP) {
  return db.prepare(`
    SELECT SUM(meetings_1on1) as total_1on1,
           SUM(referrals)     as total_referrals,
           SUM(closed_deals)  as total_deals,
           SUM(deal_amount)   as total_amount
    FROM meeting_stats
    WHERE created_at >= datetime('now', ? || ' days') AND group_id = ?
  `).get(`-${days}`, groupId);
}

// Отчётный год BNI: с 1 октября по 30 сентября. offset 0 = текущий год, 1 = прошлый, 2 = позапрошлый.
function bniYearRange(offset = 0) {
  const now = new Date();
  const y = now.getMonth() >= 9 ? now.getFullYear() : now.getFullYear() - 1;
  const start = `${y - offset}-10-01`;
  const end   = `${y - offset + 1}-09-30`;
  return { start, end };
}

// meeting_date в meeting_stats хранится строкой DD/MM/YY (не ISO) — сравнение
// напрямую с ISO-границами дало бы бессмысленный результат, поэтому конвертируем
// обе стороны в сортируемый вид YYYYMMDD прямо в SQL.
function getGroupValueTotalsByYear(startDate, endDate, groupId = DEFAULT_GROUP) {
  const startKey = startDate.replace(/-/g, '');
  const endKey = endDate.replace(/-/g, '');
  return db.prepare(`
    SELECT SUM(meetings_1on1) as total_1on1,
           SUM(referrals)     as total_referrals,
           SUM(closed_deals)  as total_deals,
           SUM(deal_amount)   as total_amount
    FROM meeting_stats
    WHERE ('20' || substr(meeting_date, 7, 2) || substr(meeting_date, 4, 2) || substr(meeting_date, 1, 2)) >= ?
      AND ('20' || substr(meeting_date, 7, 2) || substr(meeting_date, 4, 2) || substr(meeting_date, 1, 2)) <= ?
      AND group_id = ?
  `).get(startKey, endKey, groupId);
}

function upsertGroupValue({ meeting_date, member_id, member_name, meetings_1on1 = 0, referrals = 0, closed_deals = 0, deal_amount = 0, groupId = DEFAULT_GROUP }) {
  const existing = member_id
    ? db.prepare('SELECT id FROM group_value WHERE meeting_date = ? AND member_id = ? AND group_id = ?').get(meeting_date, member_id, groupId)
    : db.prepare('SELECT id FROM group_value WHERE meeting_date = ? AND member_name = ? AND member_id IS NULL AND group_id = ?').get(meeting_date, member_name, groupId);

  if (existing) {
    db.prepare(`
      UPDATE group_value
      SET meetings_1on1 = ?, referrals = ?, closed_deals = ?, deal_amount = ?, member_name = ?
      WHERE id = ?
    `).run(meetings_1on1, referrals, closed_deals, deal_amount, member_name, existing.id);
    return existing.id;
  } else {
    const info = db.prepare(`
      INSERT INTO group_value (meeting_date, member_id, member_name, meetings_1on1, referrals, closed_deals, deal_amount, group_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(meeting_date, member_id || null, member_name, meetings_1on1, referrals, closed_deals, deal_amount, groupId);
    return info.lastInsertRowid;
  }
}

function updateGroupValue(id, { meetings_1on1, referrals, closed_deals, deal_amount, member_name }) {
  const cur = db.prepare('SELECT * FROM group_value WHERE id = ?').get(id);
  if (!cur) return null;
  db.prepare(`
    UPDATE group_value
    SET meetings_1on1 = ?, referrals = ?, closed_deals = ?, deal_amount = ?, member_name = ?
    WHERE id = ?
  `).run(
    meetings_1on1 ?? cur.meetings_1on1,
    referrals     ?? cur.referrals,
    closed_deals  ?? cur.closed_deals,
    deal_amount   ?? cur.deal_amount,
    member_name   ?? cur.member_name,
    id,
  );
  return db.prepare('SELECT * FROM group_value WHERE id = ?').get(id);
}

function deleteGroupValue(id) {
  db.prepare('DELETE FROM group_value WHERE id = ?').run(id);
}

// ─── Schema: meeting_stats ────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS meeting_stats (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    meeting_date  TEXT NOT NULL UNIQUE,
    meetings_1on1 INTEGER DEFAULT 0,
    referrals     INTEGER DEFAULT 0,
    closed_deals  INTEGER DEFAULT 0,
    deal_amount   REAL DEFAULT 0,
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_meeting_stats_date ON meeting_stats(meeting_date);
`);

// Migrate existing DD/MM records to DD/MM/YY (assume year 26)
db.exec(`UPDATE meeting_stats SET meeting_date = meeting_date || '/26' WHERE meeting_date NOT LIKE '%/%/%';`);

// ─── Meeting Stats CRUD ───────────────────────────────────────────────────────

function getAllMeetingStats(groupId = DEFAULT_GROUP) {
  return db.prepare('SELECT * FROM meeting_stats WHERE group_id = ? ORDER BY meeting_date DESC').all(groupId);
}

function upsertMeetingStats(meeting_date, { meetings_1on1 = 0, referrals = 0, closed_deals = 0, deal_amount = 0 } = {}, groupId = DEFAULT_GROUP) {
  const existing = db.prepare(
    'SELECT id FROM meeting_stats WHERE meeting_date = ? AND group_id = ?'
  ).get(meeting_date, groupId);

  if (existing) {
    db.prepare(`
      UPDATE meeting_stats SET
        meetings_1on1 = meetings_1on1 + ?,
        referrals     = referrals     + ?,
        closed_deals  = closed_deals  + ?,
        deal_amount   = deal_amount   + ?
      WHERE meeting_date = ? AND group_id = ?
    `).run(meetings_1on1, referrals, closed_deals, deal_amount, meeting_date, groupId);
    return true; // accumulated into existing record
  } else {
    db.prepare(`
      INSERT INTO meeting_stats (meeting_date, meetings_1on1, referrals, closed_deals, deal_amount, group_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(meeting_date, meetings_1on1, referrals, closed_deals, deal_amount, groupId);
    return false; // new record created
  }
}

function getMeetingStatsTotals(days, groupId = DEFAULT_GROUP) {
  const where = `WHERE group_id = ?${days ? ` AND created_at >= datetime('now', '-${Number(days)} days')` : ''}`;
  return db.prepare(`
    SELECT SUM(meetings_1on1) as total_1on1,
           SUM(referrals)     as total_referrals,
           SUM(closed_deals)  as total_deals,
           SUM(deal_amount)   as total_amount
    FROM meeting_stats ${where}
  `).get(groupId);
}

function deleteMeetingStats(id) {
  db.prepare('DELETE FROM meeting_stats WHERE id = ?').run(id);
}

/** Last N meeting winners (1 per meeting date) from votes table. */
function getLastWinners(limit = 3, groupId = DEFAULT_GROUP) {
  const rows = db.prepare(`
    SELECT meetingDate AS date, candidateName AS winner_name, COUNT(*) AS votes
    FROM votes
    WHERE group_id = ?
    GROUP BY meetingDate, candidateId
    ORDER BY meetingDate DESC, votes DESC
  `).all(groupId);
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    if (!seen.has(row.date)) {
      seen.add(row.date);
      result.push(row);
      if (result.length >= limit) break;
    }
  }
  return result;
}

// ─── Multi-group migration (task 17) ──────────────────────────────────────────
// Runs after all legacy schema code; idempotent; backup first; one transaction.
const migrationResult = groupsMigration.runMigration(db, {
  backupsDir: process.env.BACKUP_DIR || path.join(dir, '..', 'backups'),
  backup: dbFileExisted,
});
// Task 17c: retired settings are removed (see groupsMigration.dropRetiredSettings).
groupsMigration.dropRetiredSettings(db);
groupsMigration.ensureMailGroupSchema(db);
require('./admissionSchema').ensureSchema(db);   // task 20: candidates, checklist, journal, outbox + guests.candidate_id / invited_by_candidate_id
require('./guestEdit').ensureSchema(db);   // task 21: the journal of the changes of a guest, orig_phone / orig_name

// Task 18: member passwords. The columns hold a scrypt hash and an HMAC lookup, never the password itself.
// "next" is the slot of a password issued by "Forgot password?": it lives next to the old one until the first login with it.
for (const [col, def] of [
  ['password_hash', 'TEXT'], ['password_lookup', 'TEXT'], ['password_set_at', 'TEXT'], ['password_sent_at', 'TEXT'],
  ['last_login_at', 'TEXT'], ['failed_attempts', 'INTEGER NOT NULL DEFAULT 0'], ['locked_until', 'TEXT'],
  ['password_next_hash', 'TEXT'], ['password_next_lookup', 'TEXT'], ['password_next_at', 'TEXT'],
]) { try { db.exec(`ALTER TABLE members ADD COLUMN ${col} ${def}`); } catch {} }
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS uq_members_pw_lookup      ON members(group_id, password_lookup)      WHERE password_lookup IS NOT NULL AND active = 1;
  CREATE UNIQUE INDEX IF NOT EXISTS uq_members_pw_next_lookup ON members(group_id, password_next_lookup) WHERE password_next_lookup IS NOT NULL AND active = 1;
  CREATE TABLE IF NOT EXISTS platform_flags (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
`);
// Task 18 (password of the group): one shared password per group. `lookup` finds the group, `enc` (AES-256-GCM, key = HKDF of PASSWORD_PEPPER)
// lets the system SEND the password to members; `version` grows with every change and ends every session of the old password.
for (const [col, def] of [
  ['group_password_lookup', 'TEXT'], ['group_password_enc', 'TEXT'], ['group_password_set_at', 'TEXT'],
  ['group_password_version', 'INTEGER NOT NULL DEFAULT 1'],
]) { try { db.exec(`ALTER TABLE groups ADD COLUMN ${col} ${def}`); } catch {} }
db.exec(`
  CREATE TABLE IF NOT EXISTS group_password_logins (id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS idx_gp_logins ON group_password_logins(group_id, at);
  CREATE TABLE IF NOT EXISTS group_password_sends (
    group_id INTEGER NOT NULL, member_id INTEGER NOT NULL, version INTEGER NOT NULL, sent_at TEXT NOT NULL,
    PRIMARY KEY (group_id, member_id, version)
  );
  CREATE TABLE IF NOT EXISTS member_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, member_id INTEGER NOT NULL,
    field TEXT NOT NULL, old_value TEXT, new_value TEXT, at TEXT NOT NULL,
    by_kind TEXT NOT NULL,            -- 'admin' (by_member_id) | 'group_password' (ip) | 'owner'
    by_member_id INTEGER, ip TEXT NOT NULL DEFAULT '',
    reverted_at TEXT, reverted_by_member_id INTEGER, reverts_id INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_member_changes ON member_changes(group_id, member_id, id);
`);
// Task 17h: directory of BNI Israel chapters (reference data for the owner panel, filled by scripts/import-chapters.js).
// Not a group's data: group_id is only the link to the group created from the row (NULL until then).
db.exec(`
  CREATE TABLE IF NOT EXISTS chapters_directory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name_he TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '',
    meeting_weekday INTEGER, meeting_time TEXT, meeting_type TEXT,
    chair_name TEXT NOT NULL DEFAULT '', chair_phone TEXT NOT NULL DEFAULT '',
    vice_name TEXT NOT NULL DEFAULT '', vice_phone TEXT NOT NULL DEFAULT '',
    treasurer_name TEXT NOT NULL DEFAULT '', treasurer_phone TEXT NOT NULL DEFAULT '',
    region_director_name TEXT NOT NULL DEFAULT '', region_director_phone TEXT NOT NULL DEFAULT '',
    page_url TEXT NOT NULL UNIQUE, bni_name TEXT NOT NULL DEFAULT '',
    group_id INTEGER REFERENCES groups(id), imported_at TEXT NOT NULL
  );
`);
// Task 19: message templates, schedule of the automatic mailings and the journal of their runs (all per group).
db.exec(`
  CREATE TABLE IF NOT EXISTS message_templates (
    group_id INTEGER NOT NULL, key TEXT NOT NULL, body TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT '', updated_by_member_id INTEGER,
    PRIMARY KEY (group_id, key)
  );
  CREATE TABLE IF NOT EXISTS group_schedule (
    group_id INTEGER NOT NULL, job_key TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    kind TEXT NOT NULL, days_before INTEGER, time TEXT, after_minutes INTEGER,
    updated_at TEXT NOT NULL DEFAULT '', updated_by_member_id INTEGER,
    PRIMARY KEY (group_id, job_key)
  );
  CREATE TABLE IF NOT EXISTS job_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, job_key TEXT NOT NULL, meeting_date TEXT NOT NULL,
    started_at TEXT NOT NULL, finished_at TEXT, result TEXT,
    UNIQUE (group_id, job_key, meeting_date)
  );
`);
// Every group (also the ones that existed before) has its templates and schedule; only the MISSING rows are added, nothing is overwritten.
for (const g of db.prepare('SELECT id, default_language FROM groups').all()) require('./messages').seedGroup(db, g.id, g.default_language);
const getFlag = key => { const r = db.prepare('SELECT value FROM platform_flags WHERE key = ?').get(key); return r ? r.value : ''; };
const setFlag = (key, value) => db.prepare('INSERT INTO platform_flags (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
groupsMigration.seedPositionsOnStart(db, path.join(__dirname, '..', 'scripts', 'positions-he.json'), { getFlag, setFlag });
groupsMigration.seedAdmissionPositions(db, path.join(__dirname, '..', 'scripts', 'positions-he.json'), path.join(__dirname, '..', 'scripts', 'admission-assignments-group1.json'), { getFlag, setFlag });
// A deactivated member loses the password (a re-activated one gets a new one): no stale secrets, no unique-index clashes.
const SECRET_COLS = ['password_hash', 'password_lookup', 'password_next_hash', 'password_next_lookup', 'group_password_lookup', 'group_password_enc'];
const CLEAR_PW_SQL = "password_hash = NULL, password_lookup = NULL, password_set_at = NULL, password_sent_at = NULL, password_next_hash = NULL, password_next_lookup = NULL, password_next_at = NULL";

module.exports = {
  DEFAULT_GROUP,
  getFlag, setFlag, SECRET_COLS,
  migrationResult,
  db,
  // guests
  insertGuest,
  setGuestConsent,
  getGuestByPrefillToken,
  updateGuestFromForm,
  updateSheetRow,
  updateGuestSpecialty,
  markWaSent,
  markPaid,
  markConfirmed,
  claimGuideSent,
  releaseGuideSent,
  markDeclined,
  toggleWaEnabled,
  getGuestsByDate,
  getAllGuests,
  getMeetingDates,
  getGuestById,
  findGuestByPhone,
  findDuplicateGuest,
  findGuestByDatePhone,
  findGuestByDateName,
  fillGuestEmptyFields, findGuestByLetter,
  setGuestProfileStatus,
  claimMailIntake,
  finishMailIntake,
  listMailReview, REVIEW_UNDETERMINED,
  getMailIntakeById,
  resolveMailIntake,
  findSentIntake,
  getTotalCount,
  normalizePhone,
  // members
  getAllMembers,
  getActiveMembers,
  reorderMembers,
  getMemberById,
  insertMember,
  updateMember,
  setMemberActive,
  updateMemberPhoto,
  updateMemberProfile,
  getMembersBirthday,
  // socials
  getMemberSocials,
  setMemberSocials,
  // settings
  getSetting,
  setSetting,
  getAllSettings,
  getGroupSetting,
  setGroupSetting,
  getGroupSettings,
  // votes
  hasVoted,
  insertVote,
  hasVotedByIp,
  insertVoteByIp,
  getVoteResults,
  getVoteCount,
  deleteVotesByDate,
  insertAnonymousVote,
  // presentations
  getPresentations,
  insertPresentation,
  updatePresentation,
  togglePresentationStatus,
  deletePresentation,
  getPresentationByDate,
  upsertPresentationByDate,
  // group_value
  getGroupValue,
  getGroupValueSummary,
  getGroupValueTotals,
  getGroupValueTotalsByPeriod,
  bniYearRange,
  getGroupValueTotalsByYear,
  upsertGroupValue,
  updateGroupValue,
  deleteGroupValue,
  // meeting_stats
  getAllMeetingStats,
  upsertMeetingStats,
  getMeetingStatsTotals,
  deleteMeetingStats,
  getLastWinners,
};
