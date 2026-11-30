'use strict';

// Member accounts on top of services/passwords.js (task 18): finding the member by password inside a group, issuing and
// replacing passwords, resolving a session token to the member and his CURRENT role.
// The role is read from the member's positions on every request (positions.grants_admin), never from the token:
// taking the position away takes the rights away from the next request.

const pw = require('./passwords');

function createMemberAuth(dbm, pepper, { now = () => new Date().toISOString() } = {}) {
  if (!pepper) throw new Error('PASSWORD_PEPPER is required');
  const db = dbm.db;

  const getMember = id => db.prepare('SELECT * FROM members WHERE id = ?').get(id) || null;

  const isAdminMember = member => !!member && !!db.prepare(
    `SELECT 1 FROM member_positions mp JOIN positions p ON p.id = mp.position_id
      WHERE mp.member_id = ? AND p.group_id = ? AND p.grants_admin = 1 LIMIT 1`).get(member.id, member.group_id);
  const roleOfMember = member => (isAdminMember(member) ? 'admin' : 'member');

  // Is the password taken in the group (main slot or "forgot" slot, active members)?
  const taken = (groupId, password) => {
    const l = pw.lookupOf(pepper, groupId, password);
    return !!db.prepare('SELECT 1 FROM members WHERE group_id = ? AND active = 1 AND (password_lookup = ? OR password_next_lookup = ?) LIMIT 1').get(groupId, l, l);
  };
  const generate = (member, opts) => pw.generateUnique(member, p => taken(member.group_id, p), opts);

  // Replaces the main password. The "forgot" slot is dropped: whatever was issued before stops working.
  function setPassword(memberId, password, { sent = false } = {}) {
    const m = getMember(memberId);
    if (!m || !m.active) return false;
    const t = now();
    db.prepare(`UPDATE members SET password_hash = ?, password_lookup = ?, password_set_at = ?, password_sent_at = ?,
                password_next_hash = NULL, password_next_lookup = NULL, password_next_at = NULL, failed_attempts = 0, locked_until = NULL WHERE id = ?`)
      .run(pw.hashPassword(password), pw.lookupOf(pepper, m.group_id, password), t, sent ? t : null, memberId);
    return true;
  }
  // "Forgot password?": the new password waits in the second slot, the old one keeps working until the first login with the new one.
  function setNextPassword(memberId, password) {
    const m = getMember(memberId);
    if (!m || !m.active) return false;
    db.prepare('UPDATE members SET password_next_hash = ?, password_next_lookup = ?, password_next_at = ? WHERE id = ?')
      .run(pw.hashPassword(password), pw.lookupOf(pepper, m.group_id, password), now(), memberId);
    return true;
  }
  const markSent = memberId => db.prepare('UPDATE members SET password_sent_at = ? WHERE id = ?').run(now(), memberId);

  // The member of the group who owns this password, or null. A login with the "forgot" password makes it the main one.
  function login(groupId, password) {
    const norm = pw.normalize(password);
    if (!pw.FORMAT.test(norm)) return null;
    const l = pw.lookupOf(pepper, groupId, norm);
    const m = db.prepare('SELECT * FROM members WHERE group_id = ? AND active = 1 AND (password_lookup = ? OR password_next_lookup = ?)').get(groupId, l, l);
    if (!m) return null;
    const t = now();
    if (m.password_next_lookup === l) {
      if (!pw.verifyPassword(norm, m.password_next_hash)) return null;
      db.prepare(`UPDATE members SET password_hash = password_next_hash, password_lookup = password_next_lookup, password_set_at = password_next_at,
                  password_sent_at = password_next_at, password_next_hash = NULL, password_next_lookup = NULL, password_next_at = NULL, last_login_at = ? WHERE id = ?`).run(t, m.id);
    } else {
      if (!pw.verifyPassword(norm, m.password_hash)) return null;
      db.prepare('UPDATE members SET last_login_at = ? WHERE id = ?').run(t, m.id);
    }
    return getMember(m.id);
  }

  const issueToken = member => pw.signSession(pepper, { memberId: member.id, groupId: member.group_id, role: roleOfMember(member) });

  // token -> { memberId, groupId, role, member } for an active member of an existing group; null otherwise
  function resolveToken(token) {
    const p = pw.verifySession(pepper, token);
    if (!p) return null;
    const m = getMember(p.memberId);
    if (!m || !m.active || m.group_id !== p.groupId) return null;
    return { memberId: m.id, groupId: m.group_id, role: roleOfMember(m), member: m };
  }

  // active members of the group that have no working password yet (never issued, or issued but the message did not go out)
  const withoutPassword = groupId => db.prepare(
    'SELECT * FROM members WHERE group_id = ? AND active = 1 AND (password_hash IS NULL OR password_sent_at IS NULL) ORDER BY sort_order ASC, id ASC').all(groupId);

  // member by phone inside a group ("Forgot password?"): phones are stored normalized
  const byPhone = (groupId, phone) => {
    const p = dbm.normalizePhone(phone || '');
    return p ? db.prepare('SELECT * FROM members WHERE group_id = ? AND active = 1 AND phone = ?').get(groupId, p) || null : null;
  };

  return { getMember, isAdminMember, roleOfMember, taken, generate, setPassword, setNextPassword, markSent, login, issueToken, resolveToken, withoutPassword, byPhone };
}

module.exports = { createMemberAuth };
