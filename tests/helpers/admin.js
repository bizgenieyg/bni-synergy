'use strict';

// A signed-in ADMIN of a group for the tests that run the real server on a test DB (task 18): there is no shared admin
// password any more, so the test makes a real admin member (a position with grants_admin) and signs a session for him.
// The server must have been started with PASSWORD_PEPPER = 'test-pepper'.

const pw = require('../../services/passwords');

function adminOf(dbm, groupId, { pepper = 'test-pepper', name = `Test Admin ${groupId}` } = {}) {
  const db = dbm.db;
  let pos = db.prepare('SELECT id FROM positions WHERE group_id = ? AND grants_admin = 1 ORDER BY id').get(groupId);
  if (!pos) throw new Error(`group ${groupId} has no position with grants_admin`);
  let m = db.prepare('SELECT * FROM members WHERE group_id = ? AND name = ?').get(groupId, name);
  if (!m) {
    const id = dbm.insertMember({ name, phone: '05' + String(90000000 + groupId * 1000 + Math.floor(Math.random() * 999)), groupId });
    m = dbm.getMemberById(id);
  }
  db.prepare('INSERT OR IGNORE INTO member_positions (member_id, position_id, group_id, is_head) VALUES (?, ?, ?, 0)').run(m.id, pos.id, groupId);
  return { member: m, token: pw.signSession(pepper, { memberId: m.id, groupId, role: 'admin' }) };
}

// A session of the group password (role "member"); needs the group to have a password: the server creates one at start.
function groupSession(dbm, groupId, { pepper = 'test-pepper' } = {}) {
  const g = dbm.db.prepare('SELECT group_password_version v FROM groups WHERE id = ?').get(groupId);
  return pw.signGroupSession(pepper, { groupId, version: g.v });
}

module.exports = { adminOf, groupSession };
