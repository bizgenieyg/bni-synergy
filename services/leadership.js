'use strict';

// "Enter the leadership" (task 17i): the chair, vice chair and treasurer of the group's chapter from the directory become members of the
// group with the matching positions (chair, vice_chair, treasurer). Only on the owner's explicit confirmation, never automatically:
// the data comes from a public site and these positions give the group-admin role (once a password is issued).
// Nothing is guessed: no valid phone or a name already used by another member -> the person is skipped and reported.

const ROLES = [
  ['chair', 'chair_name', 'chair_phone'],
  ['vice_chair', 'vice_name', 'vice_phone'],
  ['treasurer', 'treasurer_name', 'treasurer_phone'],
];

// -> { linked, people: [{ name, phone, roles, status, member_id?, add_roles }], todo }
//    status: create | existing | no_phone | name_taken | nothing (already entered)
function plan(dbm, groups, chapters, groupId) {
  const c = chapters.ofGroup(groupId);
  if (!c) return { linked: false, people: [], todo: 0 };
  const db = dbm.db;
  const byKey = new Map();
  for (const [role, nk, pk] of ROLES) {
    const name = String(c[nk] || '').trim();
    if (!name) continue;
    const phone = String(c[pk] || '');
    const key = phone || `nophone:${role}`;                    // one person with several roles: the same phone
    if (!byKey.has(key)) byKey.set(key, { name, phone, roles: [] });
    byKey.get(key).roles.push(role);
  }
  const posByCode = Object.fromEntries(groups.listPositions(groupId).map(p => [p.code, p.id]));
  const people = [];
  const usedNames = new Set();
  for (const p of byKey.values()) {
    const out = { ...p, status: '', add_roles: [] };
    const held = new Set();
    let existing = null;
    if (p.phone) existing = db.prepare('SELECT * FROM members WHERE group_id = ? AND phone = ?').get(groupId, p.phone) || null;
    if (existing) {
      out.member_id = existing.id;
      for (const r of db.prepare('SELECT position_id FROM member_positions WHERE member_id = ?').all(existing.id)) held.add(r.position_id);
      out.add_roles = p.roles.filter(r => posByCode[r] && !held.has(posByCode[r]));
      out.status = out.add_roles.length ? 'existing' : 'nothing';
    } else if (!p.phone) out.status = 'no_phone';
    else if (usedNames.has(p.name) || db.prepare('SELECT 1 FROM members WHERE name = ?').get(p.name)) out.status = 'name_taken';
    else { usedNames.add(p.name); out.status = 'create'; out.add_roles = p.roles.filter(r => posByCode[r]); }
    people.push(out);
  }
  return { linked: true, chapter: c.name_he, people, todo: people.filter(p => p.status === 'create' || p.status === 'existing').length };
}

// Applies the plan above in one transaction. Returns the same shape plus { created, positioned }.
function apply(dbm, groups, chapters, groupId) {
  const pl = plan(dbm, groups, chapters, groupId);
  if (!pl.linked) return pl;
  const posByCode = Object.fromEntries(groups.listPositions(groupId).map(p => [p.code, p.id]));
  let created = 0; let positioned = 0;
  dbm.db.transaction(() => {
    for (const p of pl.people) {
      if (p.status !== 'create' && p.status !== 'existing') continue;
      let id = p.member_id;
      if (p.status === 'create') { id = dbm.insertMember({ name: p.name, name_he: p.name, phone: p.phone, groupId }); created++; }
      const have = dbm.db.prepare('SELECT position_id, is_head FROM member_positions WHERE member_id = ?').all(id);
      const next = [...have, ...p.add_roles.map(r => ({ position_id: posByCode[r], is_head: 0 }))];
      const out = groups.setMemberPositions(id, next);
      if (out.error) throw new Error(out.error);
      positioned += p.add_roles.length;
    }
  })();
  console.log(`[Chapters] group ${groupId}: leadership entered: ${created} members created, ${positioned} positions set`);
  return { ...pl, created, positioned };
}

module.exports = { plan, apply, ROLES };
