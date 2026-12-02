'use strict';

// Accounts of a group (task 18): TWO kinds of password.
//  - the password of the GROUP (one for everybody; role 'member': reads everything, edits only the members' catalog);
//  - a PERSONAL password of an admin (a member whose position has grants_admin; role 'admin', all rights in the group).
// A typed password is looked up in both: the group password first, then the admins' personal ones. The two never coincide
// inside a group (every issue checks both). Personal passwords exist only for admins.
// The role of an admin is read from his positions on every request, never from the token: taking the position away
// takes the rights away from the next request. A group-password session carries the version of the password: changing the
// password ends all earlier sessions.

const pw = require('./passwords');

function createMemberAuth(dbm, pepper, { groupKey, now = () => new Date().toISOString() } = {}) {
  if (!pepper) throw new Error('PASSWORD_PEPPER is required');
  if (!groupKey) throw new Error('GROUP_PASSWORD_KEY is required');
  const db = dbm.db;

  const getMember = id => db.prepare('SELECT * FROM members WHERE id = ?').get(id) || null;
  const getGroup = id => db.prepare('SELECT * FROM groups WHERE id = ?').get(id) || null;

  const isAdminMember = member => !!member && !!db.prepare(
    `SELECT 1 FROM member_positions mp JOIN positions p ON p.id = mp.position_id
      WHERE mp.member_id = ? AND p.group_id = ? AND p.grants_admin = 1 LIMIT 1`).get(member.id, member.group_id);
  const roleOfMember = member => (isAdminMember(member) ? 'admin' : 'member');

  // ─── Group password ─────────────────────────────────────────────────────────────────────────────────
  const hasGroupPassword = groupId => { const g = getGroup(groupId); return !!(g && g.group_password_lookup); };
  const groupPasswordTaken = (groupId, password) => {
    const g = getGroup(groupId);
    return !!(g && g.group_password_lookup && g.group_password_lookup === pw.lookupOf(pepper, groupId, password));
  };
  // Is the password used by anybody in the group (the group itself, or an active member's main / "forgot" slot)?
  const taken = (groupId, password) => {
    const l = pw.lookupOf(pepper, groupId, password);
    return groupPasswordTaken(groupId, password)
      || !!db.prepare('SELECT 1 FROM members WHERE group_id = ? AND active = 1 AND (password_lookup = ? OR password_next_lookup = ?) LIMIT 1').get(groupId, l, l);
  };
  const generate = (member, opts) => pw.generateUnique(member, p => taken(member.group_id, p), opts);
  const generateGroup = (group, opts) => pw.generateGroupPassword(group.slug, p => taken(group.id, p), opts);

  // Replaces the group password: the old one stops working at once and so do all sessions made with it.
  function setGroupPassword(groupId, password) {
    const g = getGroup(groupId);
    if (!g) return false;
    const norm = pw.normalize(password);
    if (norm.length < 6) throw new Error('group password is too short');
    const l = pw.lookupOf(pepper, groupId, norm);
    if (db.prepare('SELECT 1 FROM members WHERE group_id = ? AND active = 1 AND (password_lookup = ? OR password_next_lookup = ?) LIMIT 1').get(groupId, l, l)) {
      throw new Error('the group password must differ from the personal passwords of its admins');
    }
    db.prepare('UPDATE groups SET group_password_lookup = ?, group_password_enc = ?, group_password_set_at = ?, group_password_version = group_password_version + 1 WHERE id = ?')
      .run(l, pw.encryptSecret(groupKey, String(password).trim()), now(), groupId);
    return true;
  }
  // The readable group password (only for sending it and for the admin's "Show" button)
  const revealGroupPassword = groupId => { const g = getGroup(groupId); return g && g.group_password_enc ? pw.decryptSecret(groupKey, g.group_password_enc) : null; };
  const groupVersion = groupId => { const g = getGroup(groupId); return g ? g.group_password_version : 0; };

  // ─── Personal passwords of admins ───────────────────────────────────────────────────────────────────
  // Replaces the main password. The "forgot" slot is dropped: whatever was issued before stops working.
  function setPassword(memberId, password, { sent = false } = {}) {
    const m = getMember(memberId);
    if (!m || !m.active) return false;
    if (groupPasswordTaken(m.group_id, password)) throw new Error('a personal password must differ from the group password');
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
    if (groupPasswordTaken(m.group_id, password)) throw new Error('a personal password must differ from the group password');
    db.prepare('UPDATE members SET password_next_hash = ?, password_next_lookup = ?, password_next_at = ? WHERE id = ?')
      .run(pw.hashPassword(password), pw.lookupOf(pepper, m.group_id, password), now(), memberId);
    return true;
  }
  const markSent = memberId => db.prepare('UPDATE members SET password_sent_at = ? WHERE id = ?').run(now(), memberId);

  // The ADMIN of the group who owns this password, or null. A login with the "forgot" password makes it the main one.
  function loginAdmin(groupId, password) {
    const norm = pw.normalize(password);
    if (!pw.FORMAT.test(norm)) return null;
    const l = pw.lookupOf(pepper, groupId, norm);
    const m = db.prepare('SELECT * FROM members WHERE group_id = ? AND active = 1 AND (password_lookup = ? OR password_next_lookup = ?)').get(groupId, l, l);
    if (!m || !isAdminMember(m)) return null;                      // a personal password works only while the member is an admin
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

  // One entry for the login form: -> { kind: 'group' } | { kind: 'admin', member } | null. Nothing is recorded here.
  function login(groupId, password) {
    const norm = pw.normalize(password);
    if (groupPasswordTaken(groupId, norm)) {
      db.prepare('INSERT INTO group_password_logins (group_id, at) VALUES (?, ?)').run(groupId, now());
      return { kind: 'group' };
    }
    const member = loginAdmin(groupId, password);
    return member ? { kind: 'admin', member } : null;
  }

  const issueToken = member => pw.signSession(pepper, { memberId: member.id, groupId: member.group_id, role: roleOfMember(member) });
  const issueGroupToken = groupId => pw.signGroupSession(pepper, { groupId, version: groupVersion(groupId) });

  // token -> { memberId|null, groupId, role, member } for a live session of an existing group; null otherwise
  function resolveToken(token) {
    if (String(token).startsWith('g1.')) {
      const p = pw.verifyGroupSession(pepper, token);
      const g = p && getGroup(p.groupId);
      if (!g || g.group_password_version !== p.version || !g.group_password_lookup) return null;
      return { memberId: null, groupId: g.id, role: 'member', member: null };
    }
    const p = pw.verifySession(pepper, token);
    if (!p) return null;
    const m = getMember(p.memberId);
    if (!m || !m.active || m.group_id !== p.groupId || !isAdminMember(m)) return null;   // no longer an admin: the personal session is over
    return { memberId: m.id, groupId: m.group_id, role: 'admin', member: m };
  }

  // ADMINS of the group without a working personal password (never issued, or issued but the message did not go out)
  const withoutPassword = groupId => db.prepare(
    'SELECT * FROM members WHERE group_id = ? AND active = 1 AND (password_hash IS NULL OR password_sent_at IS NULL) ORDER BY sort_order ASC, id ASC').all(groupId)
    .filter(isAdminMember);
  const admins = groupId => db.prepare('SELECT * FROM members WHERE group_id = ? AND active = 1 ORDER BY sort_order ASC, id ASC').all(groupId).filter(isAdminMember);

  // member by phone inside a group ("Forgot password?"): phones are stored normalized
  const byPhone = (groupId, phone) => {
    const p = dbm.normalizePhone(phone || '');
    return p ? db.prepare('SELECT * FROM members WHERE group_id = ? AND active = 1 AND phone = ?').get(groupId, p) || null : null;
  };

  // sign-ins with the group password (no names): last 7 / 30 days
  const groupLoginCounts = groupId => {
    const since = days => new Date(Date.now() - days * 86400_000).toISOString();
    const c = d => db.prepare('SELECT COUNT(*) n FROM group_password_logins WHERE group_id = ? AND at >= ?').get(groupId, since(d)).n;
    return { days7: c(7), days30: c(30) };
  };

  return {
    getMember, isAdminMember, roleOfMember, taken, generate, generateGroup,
    hasGroupPassword, setGroupPassword, revealGroupPassword, groupVersion, groupLoginCounts,
    setPassword, setNextPassword, markSent, login, loginAdmin, issueToken, issueGroupToken, resolveToken,
    withoutPassword, admins, byPhone,
  };
}

module.exports = { createMemberAuth };
