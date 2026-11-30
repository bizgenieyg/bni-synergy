'use strict';

// Connecting a new group (task 17f): creation with its WhatsApp session, the activation checklist, activation.
// One implementation for the admin API and for scripts/create-group.js / scripts/set-group-status.js.
//
//   groups: services/groups.js instance   dbm: services/db.js   waha: wahaSession.createWahaClient(...) (or a stub)

// Slug of a group -> WAHA session name (letters, digits, - and _; the slug already is).
const sessionNameFor = slug => String(slug).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64);

// The group is always created; a WAHA failure is returned next to it (wahaError) so the UI can show it.
async function createGroupWithSession(groups, waha, { name, slug, timezone, language } = {}) {
  const sl = String(slug || '').trim().toLowerCase();
  const r = groups.createGroup({
    name, slug: sl, language: language || 'he', timezone: timezone || 'Asia/Jerusalem',
    wahaSession: /^[a-z0-9][a-z0-9-]{1,40}$/.test(sl) ? sessionNameFor(sl) : null,
  });
  if (r.error) return r;
  let wahaError = '';
  try {
    if (!waha) throw new Error('WAHA is not configured');
    await waha.createSession(r.group.waha_session);
  } catch (err) {
    wahaError = String((err && err.message) || err).slice(0, 200);
    console.warn(`[Groups] group ${r.group.id} (${r.group.slug}): WAHA session "${r.group.waha_session}" was not created: ${wahaError}`);
  }
  return { group: r.group, wahaError };
}

// The mandatory conditions of "ready to start". `wahaStatus` is the live WAHA status of the group's session.
function readiness(dbm, groups, groupId, wahaStatus) {
  const g = groups.getGroup(groupId);
  if (!g) return { error: 'group not found' };
  const db = dbm.db;
  const members = db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ? AND active = 1').get(groupId).c;
  const items = [
    { key: 'members',        ok: members > 0 },
    { key: 'hospitality_head', ok: groups.hasHospitalityHead(groupId) },
    { key: 'schedule',       ok: g.meeting_weekday !== null && g.meeting_weekday !== undefined && !!g.meeting_time },
    { key: 'mail_names',     ok: String(g.mail_names || '').split(',').some(s => s.trim()) },
    { key: 'whatsapp',       ok: wahaStatus === 'WORKING', detail: wahaStatus || 'UNAVAILABLE' },
  ];
  const optional = {
    guest_history: db.prepare('SELECT COUNT(*) c FROM guests WHERE group_id = ?').get(groupId).c,
    payment: !!(g.payment_url || g.payment_amount),
  };
  const missing = items.filter(i => !i.ok).map(i => i.key);
  return { group: { id: g.id, slug: g.slug, name: g.name, status: g.status }, items, optional, ready: missing.length === 0, missing };
}

// setup -> active only when every mandatory item is done. -> { group } | { error, missing }
async function activateGroup(dbm, groups, waha, groupId) {
  const g = groups.getGroup(groupId);
  if (!g) return { error: 'group not found' };
  if (g.status === 'active') return { group: g };
  let status = 'UNAVAILABLE';
  try { status = (await waha.getSession(g.waha_session)).status; } catch { /* stays UNAVAILABLE */ }
  const r = readiness(dbm, groups, groupId, status);
  if (!r.ready) return { error: 'group is not ready: ' + r.missing.join(', '), missing: r.missing };
  const out = groups.setStatus(groupId, 'active');
  if (!out.error) console.log(`[Groups] group ${groupId} (${g.slug}) is now ACTIVE`);
  return out;
}

function deactivateGroup(groups, groupId) {
  const out = groups.setStatus(groupId, 'setup');
  if (!out.error) console.log(`[Groups] group ${groupId} is back in setup: no automatic actions`);
  return out;
}

module.exports = { createGroupWithSession, readiness, activateGroup, deactivateGroup, sessionNameFor };
