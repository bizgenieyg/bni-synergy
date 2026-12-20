'use strict';

// Multi-group foundation (task 17). Idempotent, runs in one transaction, preceded by a
// consistent backup of the DB file. Pure with respect to the app: takes a better-sqlite3 handle.
//
// Every data table has group_id: members, guests, votes, presentations, group_value, meeting_stats,
// mail_intake, member_socials, positions, member_positions, group_settings.
// `settings` is system-only (infrastructure state such as the last WAHA problem per session): every
// group-level key moved to `groups` (address, links, schedule, language, meeting type, ...) or to
// `group_settings(group_id, key, value)` (state of the group: voting, waves, catalog, mail intake).

const fs = require('fs');
const path = require('path');

const DEFAULT_GROUP_ID = 1;
const SCHEMA_VERSION = 17;

// Payment link that used to be a constant in server.js; kept here only to seed group 1.
const LEGACY_PAYBOX_LINK = 'https://links.payboxapp.com/7SB6P3stE6b';
const LEGACY_PAYMENT_AMOUNT = 80;
// These used to be hard-coded in the messages (Monday, 7:30, Facebook group): they seed group 1 only.
const LEGACY_WEEKDAY = 1;
const LEGACY_TIME = '07:30';
const LEGACY_FACEBOOK = 'https://www.facebook.com/share/g/1PXaN6Uxgg/';

// Keys of the old global `settings` table that are state/config of ONE group.
const GROUP_SETTING_KEYS = [
  'voting_open', 'next_meeting_date',
  'confirmation_sent_date', 'confirmation_sent_for',
  'confirmation_round1_for', 'confirmation_round1_date', 'confirmation_round2_for', 'confirmation_round2_date',
  'catalog_sent_for',
  ];
// Keys that became columns of `groups`.
const GROUP_COLUMN_KEYS = { meeting_location: 'address', meeting_waze_url: 'waze_url', meeting_zoom_url: 'zoom_url', meeting_type: 'meeting_type' };
// Defaults of a fresh group (no data copied from group 1).
const GROUP_SETTING_DEFAULTS = {
  voting_open: '0',
};

const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const columns = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all();
const hasColumn = (db, t, c) => columns(db, t).some(x => x.name === c);

function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function needsMigration(db) {
  return db.pragma('user_version', { simple: true }) < SCHEMA_VERSION;
}

// Consistent copy of the DB (VACUUM INTO) before touching the schema. Skipped for empty DBs.
function backupBeforeMigration(db, backupsDir, log = console.log) {
  const rows = ['guests', 'members'].reduce((n, t) => n + (hasTable(db, t) ? db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c : 0), 0);
  if (rows === 0) return null;
  fs.mkdirSync(backupsDir, { recursive: true });
  let file = path.join(backupsDir, `guests-pre-groups-${stamp()}.db`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(backupsDir, `guests-pre-groups-${stamp()}-${i}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  log(`[Migration 17] backup written: ${file}`);
  return file;
}

// Rebuild a table adding group_id and a composite UNIQUE (the standard SQLite procedure;
// foreign_keys must be OFF, which runMigration guarantees).
function rebuildWithGroup(db, table, uniqueCols) {
  const cols = columns(db, table);
  const sqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const autoinc = /AUTOINCREMENT/i.test(sqlRow.sql);
  const defs = cols.map(c => {
    let d = `"${c.name}" ${c.type || ''}`.trim();
    if (c.pk) d += ' PRIMARY KEY' + (autoinc ? ' AUTOINCREMENT' : '');
    if (c.notnull && !c.pk) d += ' NOT NULL';
    if (c.dflt_value !== null) d += ` DEFAULT ${c.dflt_value}`;
    return d;
  });
  defs.push('"group_id" INTEGER NOT NULL DEFAULT 1');
  const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table).map(r => r.sql);
  const colList = cols.map(c => `"${c.name}"`).join(', ');
  db.exec(`CREATE TABLE "${table}__new" (${defs.join(', ')}, UNIQUE (${uniqueCols.map(c => `"${c}"`).join(', ')}))`);
  db.exec(`INSERT INTO "${table}__new" (${colList}, "group_id") SELECT ${colList}, 1 FROM "${table}"`);
  db.exec(`DROP TABLE "${table}"`);
  db.exec(`ALTER TABLE "${table}__new" RENAME TO "${table}"`);
  for (const sql of indexes) db.exec(sql);
}

function addGroupColumn(db, table) {
  if (!hasTable(db, table) || hasColumn(db, table, 'group_id')) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN group_id INTEGER NOT NULL DEFAULT 1`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_group ON ${table}(group_id)`);
  return true;
}

function createCoreTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS groups (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      name            TEXT NOT NULL,
      slug            TEXT NOT NULL UNIQUE,
      waha_session    TEXT NOT NULL DEFAULT 'default',
      timezone        TEXT NOT NULL DEFAULT 'Asia/Jerusalem',
      meeting_weekday INTEGER,
      meeting_time    TEXT,
      address         TEXT NOT NULL DEFAULT '',
      waze_url        TEXT NOT NULL DEFAULT '',
      zoom_url        TEXT NOT NULL DEFAULT '',
      payment_url     TEXT NOT NULL DEFAULT '',
      payment_amount  INTEGER,
      meeting_type    TEXT NOT NULL DEFAULT 'offline',
      default_language TEXT NOT NULL DEFAULT 'ru',
      whatsapp_chat_id TEXT NOT NULL DEFAULT '',
      sheet_id        TEXT NOT NULL DEFAULT '',
      facebook_url    TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS positions (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id           INTEGER NOT NULL DEFAULT 1,
      code               TEXT NOT NULL,
      name_he            TEXT NOT NULL DEFAULT '',
      name_ru            TEXT NOT NULL DEFAULT '',
      name_en            TEXT NOT NULL DEFAULT '',
      grants_admin       INTEGER NOT NULL DEFAULT 0,
      notify_unconfirmed INTEGER NOT NULL DEFAULT 0,
      UNIQUE (group_id, code)
    );
    CREATE TABLE IF NOT EXISTS member_positions (
      member_id   INTEGER NOT NULL,
      position_id INTEGER NOT NULL,
      group_id    INTEGER NOT NULL DEFAULT 1,
      is_head     INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (member_id, position_id)
    );
    CREATE TABLE IF NOT EXISTS group_settings (
      group_id INTEGER NOT NULL,
      key      TEXT NOT NULL,
      value    TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (group_id, key)
    );
    CREATE INDEX IF NOT EXISTS idx_member_positions_pos ON member_positions(position_id);
  `);
}

function seedGroupOne(db, { wahaSession, paymentUrl, paymentAmount }) {
  if (db.prepare('SELECT 1 FROM groups WHERE id = ?').get(DEFAULT_GROUP_ID)) return false;
  const s = key => {
    if (!hasTable(db, 'settings')) return null;
    const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return r ? r.value : null;
  };
  // Weekday/time are NOT invented: taken from existing settings if they exist, else NULL.
  // Group 1 gets the schedule that the messages used to hard-code (Monday 7:30), so nothing changes for it.
  const wd = s('meeting_weekday');
  const weekday = wd !== null && /^[0-6]$/.test(String(wd).trim()) ? Number(wd) : LEGACY_WEEKDAY;
  const tm = s('meeting_time');
  const time = tm !== null && /^([01]\d|2[0-3]):[0-5]\d$/.test(String(tm).trim()) ? String(tm).trim() : LEGACY_TIME;
  const mt = s('meeting_type');
  db.prepare(`
    INSERT INTO groups (id, name, slug, waha_session, timezone, meeting_weekday, meeting_time,
                        address, waze_url, zoom_url, payment_url, payment_amount,
                        meeting_type, default_language, whatsapp_chat_id, sheet_id, facebook_url, created_at)
    VALUES (?, 'BNI Synergy', 'synergy', ?, 'Asia/Jerusalem', ?, ?, ?, ?, ?, ?, ?, ?, 'ru', ?, ?, ?, ?)
  `).run(DEFAULT_GROUP_ID, wahaSession, weekday, time,
    s('meeting_location') || '', s('meeting_waze_url') || '', s('meeting_zoom_url') || '',
    paymentUrl, paymentAmount, mt === 'zoom' ? 'zoom' : 'offline',
    process.env.WAHA_GROUP_ID || '', process.env.GOOGLE_SHEET_ID || '', LEGACY_FACEBOOK, new Date().toISOString());
  return true;
}

// Group-level keys leave the global `settings` table: state keys go to group_settings of group 1,
// address/links/meeting type live in `groups` (already seeded). Idempotent.
function moveSettingsToGroup(db) {
  if (!hasTable(db, 'settings')) return 0;
  const get = db.prepare('SELECT value FROM settings WHERE key = ?');
  const put = db.prepare('INSERT OR IGNORE INTO group_settings (group_id, key, value) VALUES (?, ?, ?)');
  const del = db.prepare('DELETE FROM settings WHERE key = ?');
  let moved = 0;
  for (const k of GROUP_SETTING_KEYS) {
    const r = get.get(k);
    if (r) { put.run(DEFAULT_GROUP_ID, k, r.value); moved++; }
    del.run(k);
  }
  for (const k of [...Object.keys(GROUP_COLUMN_KEYS), 'meeting_weekday', 'meeting_time']) del.run(k);
  return moved;
}

// Retired settings (17c): notification phone (recipient = head of the hospitality team) and the BNI Connect
// mode / test phone (live for every group; test mode is a server env switch). Idempotent.
const RETIRED_KEYS = ['mail_intake_auto_register', 'unconfirmed_notify_phone', 'mail_intake_mode', 'mail_intake_notify_phone', 'mail_mode', 'mail_test_phone'];
function dropRetiredSettings(db) {
  const marks = RETIRED_KEYS.map(() => '?').join(',');
  db.prepare(`DELETE FROM group_settings WHERE key IN (${marks})`).run(...RETIRED_KEYS);
  if (hasTable(db, 'settings')) db.prepare(`DELETE FROM settings WHERE key IN (${marks})`).run(...RETIRED_KEYS);
}

// Task 17d. Idempotent, runs on every start (ADD COLUMN only, no rebuild, so no backup is needed).
//  groups: mail_names (names of the group in BNI Connect letters, comma separated), status (setup|active),
//          test_mode (letters go to the test phone; only group 1, no UI), prefill_guest_form
//  guests: consent_at / consent_version (the guest's own consent in the form), prefill_token (link letter -> form)
//  mail_intake: reason (why a letter waits in the "needs review" queue)
//  members: phone is mandatory (triggers: the old column default '' could not be tightened without a rebuild)
// Group 1 is seeded once (when the columns appear): it is active, its letter name is its current name.
function ensureMailGroupSchema(db) {
  const fresh = !hasColumn(db, 'groups', 'status');
  const add = (t, c, def) => { if (hasTable(db, t) && !hasColumn(db, t, c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
  add('groups', 'mail_names', "TEXT NOT NULL DEFAULT ''");
  add('groups', 'status', "TEXT NOT NULL DEFAULT 'setup'");
  add('groups', 'test_mode', 'INTEGER NOT NULL DEFAULT 0');
  add('groups', 'prefill_guest_form', 'INTEGER NOT NULL DEFAULT 0');
  add('guests', 'consent_at', 'TEXT');
  add('guests', 'consent_version', 'TEXT');
  add('guests', 'prefill_token', 'TEXT');
  // Task 17f: imported guest history (never messaged), attendance from the import ('came' | 'no_show' | ''), member e-mail
  add('guests', 'imported', 'INTEGER NOT NULL DEFAULT 0');
  add('guests', 'attendance', "TEXT NOT NULL DEFAULT ''");
  add('members', 'email', "TEXT NOT NULL DEFAULT ''");
  add('mail_intake', 'reason', "TEXT NOT NULL DEFAULT ''");
  if (hasTable(db, 'guests')) db.exec('CREATE INDEX IF NOT EXISTS idx_guests_prefill ON guests(prefill_token)');
  // 17f renamed the status 'draft' to 'setup' (every start, idempotent)
  if (hasTable(db, 'groups')) db.prepare("UPDATE groups SET status = 'setup' WHERE status = 'draft'").run();
  if (fresh) {
    db.prepare("UPDATE groups SET mail_names = name WHERE mail_names = ''").run();
    db.prepare("UPDATE groups SET status = 'active', test_mode = 1 WHERE id = ?").run(DEFAULT_GROUP_ID);
  }
  if (hasTable(db, 'members')) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS members_phone_required_ins BEFORE INSERT ON members
        WHEN TRIM(COALESCE(NEW.phone, '')) = '' BEGIN SELECT RAISE(ABORT, 'members.phone is required'); END;
      CREATE TRIGGER IF NOT EXISTS members_phone_required_upd BEFORE UPDATE OF phone ON members
        WHEN TRIM(COALESCE(NEW.phone, '')) = '' BEGIN SELECT RAISE(ABORT, 'members.phone is required'); END;
    `);
  }
}

// Exact (trimmed) match of guests.invitedBy to members.name inside the guest's group.
// Anything else stays NULL and is returned for the log. No fuzzy matching.
function fillInvitedByIds(db) {
  db.exec(`
    UPDATE guests SET invited_by_member_id = (
      SELECT m.id FROM members m WHERE TRIM(m.name) = TRIM(guests.invitedBy) AND m.group_id = guests.group_id LIMIT 1
    ) WHERE invited_by_member_id IS NULL AND TRIM(invitedBy) != ''
  `);
  return db.prepare(`
    SELECT TRIM(invitedBy) AS name, COUNT(*) AS guests FROM guests
    WHERE invited_by_member_id IS NULL AND TRIM(invitedBy) != ''
    GROUP BY TRIM(invitedBy) ORDER BY guests DESC, name
  `).all();
}

function runMigration(db, opts = {}) {
  const log = opts.log || console.log;
  const result = { migrated: false, backup: null, unmatchedInviters: [] };
  if (!needsMigration(db)) return result;

  if (opts.backup !== false) result.backup = backupBeforeMigration(db, opts.backupsDir || path.join(process.cwd(), 'backups'), log);

  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      createCoreTables(db);
      seedGroupOne(db, {
        wahaSession: opts.wahaSession || process.env.WAHA_SESSION || 'default',
        paymentUrl: opts.paymentUrl ?? LEGACY_PAYBOX_LINK,
        paymentAmount: opts.paymentAmount ?? LEGACY_PAYMENT_AMOUNT,
      });

      if (hasTable(db, 'members') && !hasColumn(db, 'members', 'group_id')) rebuildWithGroup(db, 'members', ['group_id', 'name']);
      if (hasTable(db, 'meeting_stats') && !hasColumn(db, 'meeting_stats', 'group_id')) rebuildWithGroup(db, 'meeting_stats', ['group_id', 'meeting_date']);
      for (const t of ['guests', 'votes', 'presentations', 'group_value', 'mail_intake', 'member_socials']) addGroupColumn(db, t);
      addGroupColumn(db, 'member_positions');
      if (hasTable(db, 'member_socials')) db.exec('UPDATE member_socials SET group_id = COALESCE((SELECT group_id FROM members WHERE members.id = member_socials.member_id), group_id)');
      db.exec('UPDATE member_positions SET group_id = COALESCE((SELECT group_id FROM members WHERE members.id = member_positions.member_id), group_id)');
      moveSettingsToGroup(db);
      db.exec('CREATE INDEX IF NOT EXISTS idx_members_group ON members(group_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_meeting_stats_group ON meeting_stats(group_id)');

      // presentations: one row per date PER GROUP
      db.exec('DROP INDEX IF EXISTS idx_pres_date_unique');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_pres_group_date ON presentations(group_id, meeting_date)');

      if (!hasColumn(db, 'guests', 'invited_by_member_id')) db.exec('ALTER TABLE guests ADD COLUMN invited_by_member_id INTEGER');
      db.exec('CREATE INDEX IF NOT EXISTS idx_guests_inviter ON guests(invited_by_member_id)');
      result.unmatchedInviters = fillInvitedByIds(db);

      db.pragma(`user_version = ${SCHEMA_VERSION}`);
    })();
    result.migrated = true;
  } finally {
    db.pragma('foreign_keys = ON');
  }

  const total = db.prepare("SELECT COUNT(*) c FROM guests WHERE TRIM(invitedBy) != ''").get().c;
  log(`[Migration 17] groups/group_id done. Inviters matched by exact name: ${total - result.unmatchedInviters.reduce((n, r) => n + r.guests, 0)} of ${total} guests with a name; ` +
      `${result.unmatchedInviters.length} distinct names left unmatched (text kept, id NULL).`);
  if (result.unmatchedInviters.length) {
    log('[Migration 17] unmatched inviter names: ' + result.unmatchedInviters.map(r => `${r.name} (${r.guests})`).join('; '));
  }
  return result;
}

// ─── Positions seed (idempotent) ──────────────────────────────────────────────
//
// scripts/positions-he.json:
// { "positions":   [{ "key", "he", "ru", "en", "grants_admin", "notify_unconfirmed" }],
//   "assignments": [{ "position": "<key>", "name_he": "...", "name_ru_hint": "...", "is_head": true }] }
// (the older field names code / name_he / name_ru / name_en are accepted too)

const TITLES = new Set(['דר', 'עוד', 'פרופ', 'מר', 'גב']);
const norm = s => String(s || '').replace(/[֑-ׇ]/g, '').replace(/["'״׳.]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
  .split(' ').filter(w => !TITLES.has(w)).join(' ');

function seedPositions(db, data, { groupId = DEFAULT_GROUP_ID, log = console.log } = {}) {
  const out = { positions: 0, assigned: 0, unmatched: [] };
  if (!data || !Array.isArray(data.positions)) return out;
  const insPos = db.prepare(`INSERT OR IGNORE INTO positions (group_id, code, name_he, name_ru, name_en, grants_admin, notify_unconfirmed)
                             VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const insAssign = db.prepare('INSERT OR IGNORE INTO member_positions (member_id, position_id, group_id, is_head) VALUES (?, ?, ?, ?)');
  const members = db.prepare('SELECT id, name, name_he FROM members WHERE group_id = ?').all(groupId);

  db.transaction(() => {
    for (const p of data.positions) {
      out.positions += insPos.run(groupId, p.key || p.code, p.he || p.name_he || '', p.ru || p.name_ru || '', p.en || p.name_en || '',
        p.grants_admin ? 1 : 0, p.notify_unconfirmed ? 1 : 0).changes;
    }
    for (const a of data.assignments || []) {
      const pos = db.prepare('SELECT id FROM positions WHERE group_id = ? AND code = ?').get(groupId, a.position);
      const byHe = a.name_he ? members.filter(m => norm(m.name_he) === norm(a.name_he)) : [];
      const byRu = a.name_ru_hint ? members.filter(m => norm(m.name) === norm(a.name_ru_hint)) : [];
      const found = byHe.length === 1 ? byHe[0] : (byHe.length === 0 && byRu.length === 1 ? byRu[0] : null);
      if (!pos || !found) { out.unmatched.push({ ...a, reason: !pos ? 'unknown position' : (byHe.length > 1 || byRu.length > 1 ? 'ambiguous' : 'no member') }); continue; }
      out.assigned += insAssign.run(found.id, pos.id, groupId, a.is_head ? 1 : 0).changes;
    }
  })();
  if (out.unmatched.length) {
    log('[Positions] not matched (not guessed): ' + out.unmatched.map(a => `${a.name_he || a.name_ru_hint} → ${a.position} (${a.reason})`).join('; '));
  }
  return out;
}

function seedPositionsFromFile(db, file, opts = {}) {
  if (!fs.existsSync(file)) return null;
  return seedPositions(db, JSON.parse(fs.readFileSync(file, 'utf8')), opts);
}

// At the start of the server: the positions of the file are added if missing, its ASSIGNMENTS only once in the life of a database and
// never when somebody already holds a position. After that the assignments belong to the admins: a removed one does not come back.
const SEEDED_FLAG = 'positions_assignments_seeded';
function seedPositionsOnStart(db, file, { getFlag, setFlag, groupId = DEFAULT_GROUP_ID, log = console.log }) {
  if (!fs.existsSync(file)) return null;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const first = !getFlag(SEEDED_FLAG) && !db.prepare('SELECT 1 FROM member_positions WHERE group_id = ? LIMIT 1').get(groupId);
  const out = seedPositions(db, first ? data : { ...data, assignments: [] }, { groupId, log });
  setFlag(SEEDED_FLAG, '1');
  return out;
}

// Task 20: the five positions of the admission process are added to EVERY group once (a new group gets them from the dictionary),
// and the people of group 1 who hold them are assigned once, by the names of the data file. Nobody is guessed: a name that does not
// match exactly ONE active member of the group goes to the log. The existing positions of these members stay.
const ADMISSION_POSITIONS_FLAG = 'admission_positions_added';
const ADMISSION_ASSIGN_FLAG = 'admission_assignments_seeded';
// v2 (the revised task 20): "Глава обучения" (education_head) became "Команда обучения" (education_team, its head assigns the mentor);
// the assignments of group 1 and its settings (the link to the BNI application) are read again, INSERT OR IGNORE: nothing that exists changes.
const ADMISSION_V2_FLAG = 'admission_positions_v2';
const EDUCATION_NAMES = { he: 'צוות חינוך', ru: 'Команда обучения', en: 'Education team' };
function seedAdmissionPositions(db, positionsFile, assignmentsFile, { getFlag, setFlag, groupId = DEFAULT_GROUP_ID, log = console.log }) {
  const out = { positions: 0, assigned: 0, unmatched: [] };
  if (!fs.existsSync(positionsFile)) return out;
  const list = (JSON.parse(fs.readFileSync(positionsFile, 'utf8')).positions || []).filter(p => p.admission);
  if (!getFlag(ADMISSION_POSITIONS_FLAG) || !getFlag(ADMISSION_V2_FLAG)) {
    for (const g of db.prepare('SELECT id FROM groups').all()) {
      if (getFlag(ADMISSION_POSITIONS_FLAG) && !getFlag(ADMISSION_V2_FLAG)) {
        const old = db.prepare("SELECT id FROM positions WHERE group_id = ? AND code = 'education_head'").get(g.id);
        if (old && !db.prepare("SELECT 1 FROM positions WHERE group_id = ? AND code = 'education_team'").get(g.id)) {
          db.prepare("UPDATE positions SET code = 'education_team', name_he = ?, name_ru = ?, name_en = ? WHERE id = ?").run(EDUCATION_NAMES.he, EDUCATION_NAMES.ru, EDUCATION_NAMES.en, old.id);
          db.prepare('UPDATE member_positions SET is_head = 1 WHERE position_id = ?').run(old.id);
        }
        for (const t of ['admission_steps', 'candidate_steps']) {
          try { db.prepare(`UPDATE ${t} SET resp_ref = 'education_team' WHERE group_id = ? AND resp_ref = 'education_head'`).run(g.id); } catch { /* table not there yet */ }
        }
      }
      out.positions += seedPositions(db, { positions: list }, { groupId: g.id, log }).positions;
    }
    setFlag(ADMISSION_POSITIONS_FLAG, '1');
  }
  if ((!getFlag(ADMISSION_ASSIGN_FLAG) || !getFlag(ADMISSION_V2_FLAG)) && fs.existsSync(assignmentsFile) && db.prepare('SELECT 1 FROM groups WHERE id = ?').get(groupId)) {
    const data = JSON.parse(fs.readFileSync(assignmentsFile, 'utf8'));
    const members = db.prepare('SELECT id, name FROM members WHERE group_id = ? AND active = 1').all(groupId);
    const insAssign = db.prepare('INSERT OR IGNORE INTO member_positions (member_id, position_id, group_id, is_head) VALUES (?, ?, ?, ?)');
    for (const a of data.assignments || []) {
      const pos = db.prepare('SELECT id FROM positions WHERE group_id = ? AND code = ?').get(groupId, a.position);
      const hits = a.name_ru ? members.filter(m => norm(m.name) === norm(a.name_ru))
        : a.surname ? members.filter(m => norm(m.name).split(' ').includes(norm(a.surname))) : [];
      if (!pos || hits.length !== 1) { out.unmatched.push({ ...a, reason: !pos ? 'unknown position' : hits.length ? 'ambiguous' : 'no member' }); continue; }
      out.assigned += insAssign.run(hits[0].id, pos.id, groupId, a.is_head ? 1 : 0).changes;
    }
    if (out.unmatched.length) log('[Positions] admission: not matched (not guessed): ' + out.unmatched.map(a => `${a.name_ru || a.surname} → ${a.position} (${a.reason})`).join('; '));
    setFlag(ADMISSION_ASSIGN_FLAG, '1');
    if (!getFlag(ADMISSION_V2_FLAG)) {
      const put = db.prepare('INSERT OR IGNORE INTO group_settings (group_id, key, value) VALUES (?, ?, ?)');
      for (const [k, v] of Object.entries(data.settings || {})) put.run(groupId, k, String(v));
    }
  }
  setFlag(ADMISSION_V2_FLAG, '1');
  return out;
}

module.exports = {
  seedPositionsOnStart, seedAdmissionPositions,
  DEFAULT_GROUP_ID, SCHEMA_VERSION, LEGACY_PAYBOX_LINK, GROUP_SETTING_KEYS, GROUP_SETTING_DEFAULTS, moveSettingsToGroup, dropRetiredSettings, RETIRED_KEYS, ensureMailGroupSchema, runMigration, needsMigration, backupBeforeMigration,
  seedPositions, seedPositionsFromFile, fillInvitedByIds, hasColumn, hasTable,
};
