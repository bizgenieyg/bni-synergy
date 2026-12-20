'use strict';

// Task 21: an admin edits the data of a guest (name, phone, profession, e-mail, inviter, type). Everything is per group.
//  - the phone is optional; when given it is normalized like everywhere and must be a valid Israeli number
//  - the same phone on another record of the SAME meeting date in the group -> a warning ("possible duplicate"), saved only when confirmed
//  - the journal `guest_changes` (field, old -> new, who, when) works like `member_changes` of task 18
//  - the visit counter is computed from the phones on every read, so a new phone is counted at once; the answer lists the affected records
//  - a letter of BNI Connect never overwrites what an admin fixed: the original phone / name of the letter is kept (orig_phone, orig_name)
//    and a repeated letter finds the record by them (db.findGuestByLetter) and is a duplicate
//  - a record of a candidate of the admission process (candidate_id) is managed by that process and is not edited here
const { computeVisitCounts } = require('./visitCounts');

const PHONE_RE = /^972\d{9}$/;
const EMAIL_RE = /^\S+@\S+\.\S+$/;

function ensureSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS guest_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, guest_id TEXT NOT NULL,
      field TEXT NOT NULL, old_value TEXT, new_value TEXT, at TEXT NOT NULL,
      by_kind TEXT NOT NULL, by_member_id INTEGER, ip TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_guest_changes ON guest_changes(group_id, guest_id, id);
  `);
  for (const [col, def] of [['orig_phone', 'TEXT'], ['orig_name', 'TEXT'], ['edited_at', 'TEXT']]) {
    try { db.exec(`ALTER TABLE guests ADD COLUMN ${col} ${def}`); } catch { /* already there */ }
  }
}

function createGuestEdit({ dbm, now = () => new Date().toISOString() }) {
  const db = dbm.db;
  const err = (error, code = 400, extra = {}) => ({ error, code, ...extra });
  const ins = db.prepare('INSERT INTO guest_changes (group_id, guest_id, field, old_value, new_value, at, by_kind, by_member_id, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');

  function edit(groupId, id, input, actor) {
    const g = dbm.getGuestById(id);
    if (!g || g.group_id !== groupId) return err('guest not found', 404);
    if (g.candidate_id) return err('this record belongs to the admission process of a candidate', 409, { code_name: 'candidate_record' });
    const body = input || {};
    const next = {};
    if (body.name !== undefined) {
      const v = String(body.name || '').trim();
      if (!v || v.length > 120) return err('name: 1..120 characters', 400, { code_name: 'name_required' });
      next.name = v;
    }
    if (body.phone !== undefined) {
      const raw = String(body.phone || '').trim();
      if (!raw) next.phone = '';
      else {
        const p = dbm.normalizePhone(raw);
        if (!PHONE_RE.test(p)) return err('invalid phone number', 400, { code_name: 'phone_invalid' });
        next.phone = p;
      }
    }
    if (body.specialty !== undefined) { const v = String(body.specialty || '').trim(); if (v.length > 120) return err('profession is too long'); next.specialty = v; }
    if (body.email !== undefined) {
      const v = String(body.email || '').trim();
      if (v && (!EMAIL_RE.test(v) || v.length > 120)) return err('invalid e-mail', 400, { code_name: 'email_invalid' });
      next.email = v;
    }
    if (body.guest_type !== undefined) {
      if (!['guest', 'sub'].includes(body.guest_type)) return err('type: guest or sub');
      next.guest_type = body.guest_type;
    }
    let inviterMemberId = g.invited_by_member_id || null;
    if (body.inviter !== undefined) {
      if (body.inviter === 'bni' || body.inviter === 'BNI') { next.invitedBy = 'BNI'; inviterMemberId = null; }
      else {
        const m = db.prepare('SELECT id, name FROM members WHERE id = ? AND group_id = ? AND active = 1').get(Number(body.inviter), groupId);
        if (!m) return err('the inviter must be an active member of this group', 400, { code_name: 'inviter_invalid' });
        next.invitedBy = m.name; inviterMemberId = m.id;
      }
    }
    const phoneAfter = next.phone !== undefined ? next.phone : g.phone;
    if (next.phone !== undefined && next.phone !== g.phone && phoneAfter) {
      const twin = db.prepare('SELECT id, name FROM guests WHERE group_id = ? AND meetingDate = ? AND phone = ? AND id != ? LIMIT 1').get(groupId, g.meetingDate, phoneAfter, g.id);
      if (twin && !body.confirm_duplicate) return err(`possible duplicate: the same phone is already registered for ${g.meetingDate}: ${twin.name}`, 409, { code_name: 'possible_duplicate', who: twin.name, warning: true });
    }

    const changes = [];
    for (const [f, v] of Object.entries(next)) {
      const old = g[f] === null || g[f] === undefined ? '' : String(g[f]);
      if (old !== String(v)) changes.push([f, old, String(v)]);
    }
    const inviterChanged = body.inviter !== undefined && (inviterMemberId || null) !== (g.invited_by_member_id || null);
    if (!changes.length && !inviterChanged) return { success: true, changed: 0, ...view(groupId, g.id, []) };

    const phoneChanged = changes.some(c => c[0] === 'phone');
    db.transaction(() => {
      const cols = [], vals = [];
      for (const [f, , v] of changes) { cols.push(`${f} = ?`); vals.push(v); }
      if (body.inviter !== undefined) { cols.push('invited_by_member_id = ?'); vals.push(inviterMemberId); }
      // the original values of a BNI Connect letter: a repeated letter must still find this record
      if (g.source === 'bni_email' && !g.orig_phone && !g.orig_name && changes.some(c => c[0] === 'phone' || c[0] === 'name')) {
        cols.push('orig_phone = ?', 'orig_name = ?'); vals.push(g.phone || '', g.name || '');
      }
      if (phoneChanged) {
        const had = !!g.consent_at;
        cols.push('wa_enabled = ?'); vals.push(phoneAfter ? (g.phone ? g.wa_enabled : 1) : 0);
        if (had) { cols.push('consent_at = NULL', 'consent_version = NULL'); changes.push(['consent', g.consent_at, '']); }   // the consent belongs to the number the guest gave it for
      }
      cols.push('edited_at = ?'); vals.push(now());
      db.prepare(`UPDATE guests SET ${cols.join(', ')} WHERE id = ?`).run(...vals, g.id);
      const a = actor || { kind: 'owner' };
      for (const [f, o, n] of changes) ins.run(groupId, g.id, f, o, n, now(), a.kind, a.memberId || null, a.ip || '');
    })();
    const touched = [g.phone, phoneAfter].filter(Boolean);
    return { success: true, changed: changes.length, ...view(groupId, g.id, touched) };
  }

  // the edited record + every record whose visit counter can change (the same old / new phone), counted over the whole group
  function view(groupId, id, phones) {
    const all = dbm.getAllGuests(groupId);
    const counts = computeVisitCounts(all);
    const pick = r => ({ id: r.id, name: r.name, phone: r.phone, meetingDate: r.meetingDate, ...(counts.get(r.id) || {}) });
    const set = new Set(phones);
    const guest = all.find(r => r.id === id);
    return { guest: guest ? { ...pick(guest), specialty: guest.specialty, email: guest.email, invitedBy: guest.invitedBy, guest_type: guest.guest_type } : null,
      affected: all.filter(r => r.id !== id && r.phone && set.has(r.phone)).map(pick) };
  }

  function list(groupId, guestId, limit = 100) {
    return db.prepare('SELECT * FROM guest_changes WHERE group_id = ? AND guest_id = ? ORDER BY id DESC LIMIT ?').all(groupId, guestId, limit).map(r => {
      let by = { kind: r.by_kind, ip: r.ip || '' };
      if (r.by_kind === 'admin') { const m = dbm.getMemberById(r.by_member_id); by = { kind: 'admin', member_id: r.by_member_id, name: m ? m.name : '' }; }
      return { id: r.id, field: r.field, old_value: r.old_value, new_value: r.new_value, at: r.at, by };
    });
  }
  return { edit, list };
}

module.exports = { ensureSchema, createGuestEdit, PHONE_RE };
