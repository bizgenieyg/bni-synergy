'use strict';

// Task 20: tables of the admission of a new member (application -> candidate -> member). Everything is per group (group_id).
//
//  candidates          the person in the process. Status: link_sent -> applied -> review -> candidate -> done (done = joined); out: rejected | stopped
//  admission_stages    the constructor of the group: stages (display only)
//  admission_steps     the constructor of the group: rows of the checklist
//  admission_links     the constructor of the group: "title + link" for the new member
//  candidate_steps     the SNAPSHOT of the checklist taken when the candidate is accepted + the state of every step
//  candidate_events    the journal (decisions, marks, ceremony day, joining ...)
//  admission_outbox    every WhatsApp message of the process (also the history shown in the archive)

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'link_sent',
      name TEXT NOT NULL,
      name_he TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL,
      profession TEXT NOT NULL DEFAULT '',
      profession_he TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      guest_phone TEXT NOT NULL DEFAULT '',
      guest_id TEXT,
      consent_at TEXT,
      birthday TEXT NOT NULL DEFAULT '',
      photo TEXT,
      logo TEXT,
      whatsapp TEXT NOT NULL DEFAULT '',
      socials_json TEXT NOT NULL DEFAULT '[]',
      ceremony_date TEXT,
      ceremony_checked_for TEXT,
      mentor_member_id INTEGER,
      member_id INTEGER,
      stop_reason TEXT NOT NULL DEFAULT '',
      page_token TEXT,
      guest_code TEXT,
      links_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      accepted_at TEXT,
      decided_at TEXT,
      joined_at TEXT,
      joined_manually INTEGER NOT NULL DEFAULT 0,
      finished_at TEXT,
      archived_at TEXT,
      archive_reason TEXT NOT NULL DEFAULT '',
      restored_at TEXT,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_candidates_group ON candidates(group_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_candidates_token ON candidates(page_token) WHERE page_token IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_candidates_gcode ON candidates(guest_code) WHERE guest_code IS NOT NULL;

    CREATE TABLE IF NOT EXISTS admission_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, title TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS admission_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, stage_id INTEGER NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL, subitems_json TEXT NOT NULL DEFAULT '[]',
      resp_type TEXT NOT NULL DEFAULT 'none', resp_ref TEXT NOT NULL DEFAULT '',
      timing TEXT NOT NULL DEFAULT 'approval', send_days INTEGER NOT NULL DEFAULT 0, due_days INTEGER,
      recipients_json TEXT NOT NULL DEFAULT '["responsible"]', message TEXT NOT NULL DEFAULT '',
      input_type TEXT NOT NULL DEFAULT '', input_default TEXT NOT NULL DEFAULT '', auto_rule TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_admission_steps_group ON admission_steps(group_id);
    CREATE TABLE IF NOT EXISTS admission_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS candidate_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_id INTEGER NOT NULL, group_id INTEGER NOT NULL,
      stage_title TEXT NOT NULL DEFAULT '', stage_order INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL, subitems_json TEXT NOT NULL DEFAULT '[]', subdone_json TEXT NOT NULL DEFAULT '[]',
      resp_type TEXT NOT NULL DEFAULT 'none', resp_ref TEXT NOT NULL DEFAULT '',
      timing TEXT NOT NULL DEFAULT 'approval', send_days INTEGER NOT NULL DEFAULT 0, due_days INTEGER,
      recipients_json TEXT NOT NULL DEFAULT '[]', message TEXT NOT NULL DEFAULT '',
      input_type TEXT NOT NULL DEFAULT '', input_default TEXT NOT NULL DEFAULT '', auto_rule TEXT NOT NULL DEFAULT '',
      due_date TEXT, sent_at TEXT, sent_for TEXT, no_responsible INTEGER NOT NULL DEFAULT 0,
      done_at TEXT, done_by TEXT NOT NULL DEFAULT '', done_by_kind TEXT NOT NULL DEFAULT '', unmarked_at TEXT,
      reminded_at TEXT, escalated_at TEXT, not_done INTEGER NOT NULL DEFAULT 0, value TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_candidate_steps_c ON candidate_steps(candidate_id);

    CREATE TABLE IF NOT EXISTS candidate_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, candidate_id INTEGER NOT NULL, group_id INTEGER NOT NULL,
      at TEXT NOT NULL, actor TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL, text TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_candidate_events_c ON candidate_events(candidate_id);

    CREATE TABLE IF NOT EXISTS admission_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, candidate_id INTEGER, step_id INTEGER, guest_id TEXT,
      kind TEXT NOT NULL, to_name TEXT NOT NULL DEFAULT '', to_phone TEXT NOT NULL DEFAULT '', text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_admission_outbox_c ON admission_outbox(candidate_id);
    CREATE INDEX IF NOT EXISTS idx_admission_outbox_s ON admission_outbox(group_id, status);
  `);
  for (const [col, def] of [['candidate_id', 'INTEGER'], ['invited_by_candidate_id', 'INTEGER']]) {
    try { db.exec(`ALTER TABLE guests ADD COLUMN ${col} ${def}`); } catch { /* already there */ }
  }
  // the revised task 20: who sent the link, dates of every change of the status, the questionnaire for the plaque and the referrers
  for (const [col, def] of [['sent_by_kind', "TEXT NOT NULL DEFAULT ''"], ['sent_by_name', "TEXT NOT NULL DEFAULT ''"], ['link_sent_at', 'TEXT'], ['applied_at', 'TEXT'], ['review_at', 'TEXT'],
    ['rejected_at', 'TEXT'], ['stopped_at', 'TEXT'], ['prev_status', "TEXT NOT NULL DEFAULT ''"], ['not_applied_notice_at', 'TEXT'], ['profile_saved_at', 'TEXT'],
    ['plaque_name', "TEXT NOT NULL DEFAULT ''"], ['plaque_profession', "TEXT NOT NULL DEFAULT ''"], ['referrers', "TEXT NOT NULL DEFAULT ''"]]) {
    try { db.exec(`ALTER TABLE candidates ADD COLUMN ${col} ${def}`); } catch { /* already there */ }
  }
  db.exec("UPDATE candidates SET status = 'review' WHERE status = 'applicant'");       // the first version of task 20 had "applicant"
  db.exec('CREATE INDEX IF NOT EXISTS idx_guests_candidate ON guests(candidate_id); CREATE INDEX IF NOT EXISTS idx_guests_inv_cand ON guests(invited_by_candidate_id);');
}

module.exports = { ensureSchema };
