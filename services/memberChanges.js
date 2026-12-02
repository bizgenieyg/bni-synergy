'use strict';

// Journal of the changes of members' cards (task 18): what changed (field, old and new value), when, and by whom:
// an admin (his member id), a person who signed in with the group password (no name: "group password" + IP) or the owner.
// An admin sees the history of a card and can revert any single EDIT of a field (name, profession, phone, birthday, socials).
// Deleting a card (active = 0) and replacing a photo (the old file is deleted) are journaled but cannot be reverted: a deleted
// person is created anew.
const NOT_REVERTIBLE = ['created', 'active', 'photo'];

const FIELDS = ['name', 'name_he', 'profession', 'profession_he', 'phone', 'birthday', 'active', 'photo'];

function createMemberChanges(dbm, { now = () => new Date().toISOString() } = {}) {
  const db = dbm.db;
  const socialsJson = id => JSON.stringify(dbm.getMemberSocials(id).map(s => ({ platform: s.platform, url: s.url, label: s.label })));
  // The state that the journal watches: the columns plus the socials as one JSON value
  const snapshot = id => {
    const m = dbm.getMemberById(id);
    if (!m) return null;
    const o = { socials: socialsJson(id) };
    for (const f of FIELDS) o[f] = m[f] === null || m[f] === undefined ? '' : String(m[f]);
    return o;
  };
  const insert = db.prepare(`INSERT INTO member_changes (group_id, member_id, field, old_value, new_value, at, by_kind, by_member_id, ip, reverts_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  // actor: { kind: 'admin' | 'group_password' | 'owner', memberId?, ip? }
  function record(groupId, memberId, before, after, actor, revertsId = null) {
    let n = 0;
    const a = actor || { kind: 'owner' };
    db.transaction(() => {
      if (!before && after) { insert.run(groupId, memberId, 'created', '', after.name, now(), a.kind, a.memberId || null, a.ip || '', revertsId); n++; return; }
      if (!before || !after) return;
      for (const f of [...FIELDS, 'socials']) {
        if (before[f] !== after[f]) { insert.run(groupId, memberId, f, before[f], after[f], now(), a.kind, a.memberId || null, a.ip || '', revertsId); n++; }
      }
    })();
    return n;
  }

  // Runs `fn` and journals what it changed in the card
  function track(groupId, memberId, actor, fn) {
    const before = memberId ? snapshot(memberId) : null;
    const out = fn();
    const id = memberId || (out && Number(out.id)) || null;
    if (id) record(groupId, id, before, snapshot(id), actor);
    return out;
  }

  const labelBy = row => {
    if (row.by_kind === 'admin') { const m = dbm.getMemberById(row.by_member_id); return { kind: 'admin', member_id: row.by_member_id, name: m ? m.name : '' }; }
    return { kind: row.by_kind, ip: row.ip || '' };
  };
  function list(groupId, memberId, limit = 100) {
    return db.prepare('SELECT * FROM member_changes WHERE group_id = ? AND member_id = ? ORDER BY id DESC LIMIT ?').all(groupId, memberId, limit)
      .map(r => ({ id: r.id, member_id: r.member_id, field: r.field, old_value: r.old_value, new_value: r.new_value, at: r.at,
        by: labelBy(r), reverted: !!r.reverted_at, is_revert: !!r.reverts_id,
        revertible: !r.reverted_at && !r.reverts_id && !NOT_REVERTIBLE.includes(r.field) }));
  }

  // Puts the old value back (an admin). The revert is a change of its own, with a link to the original.
  function revert(groupId, changeId, actor) {
    const ch = db.prepare('SELECT * FROM member_changes WHERE id = ? AND group_id = ?').get(changeId, groupId);
    if (!ch) return { error: 'change not found', code: 404 };
    if (ch.reverted_at) return { error: 'already reverted', code: 409 };
    if (ch.reverts_id) return { error: 'a revert cannot be reverted', code: 409 };
    if (NOT_REVERTIBLE.includes(ch.field)) return { error: 'this change cannot be reverted', code: 400 };
    const m = dbm.getMemberById(ch.member_id);
    if (!m || m.group_id !== groupId) return { error: 'member not found', code: 404 };
    const before = snapshot(m.id);
    try {
      if (ch.field === 'socials') dbm.setMemberSocials(m.id, JSON.parse(ch.old_value || '[]'));
      else if (FIELDS.includes(ch.field)) db.prepare(`UPDATE members SET ${ch.field} = ? WHERE id = ?`).run(ch.field === 'phone' ? dbm.normalizePhone(ch.old_value) || ch.old_value : ch.old_value, m.id);
      else return { error: 'unknown field', code: 400 };
    } catch (e) {
      if (/UNIQUE/.test(e.message)) return { error: 'another member already has this name', code: 409 };
      throw e;
    }
    const after = snapshot(m.id);
    db.transaction(() => {
      record(groupId, m.id, before, after, actor, ch.id);
      db.prepare('UPDATE member_changes SET reverted_at = ?, reverted_by_member_id = ? WHERE id = ?').run(now(), actor && actor.memberId || null, ch.id);
    })();
    return { success: true };
  }

  return { snapshot, record, track, list, revert };
}

module.exports = { createMemberChanges, FIELDS };
