'use strict';

// Owner panel API (task 17g): /api/owner/*. Mounted AFTER the auth guard, which lets only the owner token in
// (an admin token gets 403, no token 401). The panel is switched off (404) while OWNER_PASSWORD is not usable.
// Everything that creates, connects, imports into or starts a group lives here and nowhere else.

const express = require('express');
const multer = require('multer');
const groupSetup = require('./groupSetup');
const importer = require('./importer');

// deps.waha may be a getter: the WAHA client is created later in server.js, it is only read while serving requests
function createOwnerRouter(deps) {
  const { db, groups } = deps;
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
  const fmt = g => ({ id: g.id, slug: g.slug, name: g.name, status: g.status, default_language: g.default_language, waha_session: g.waha_session, test_mode: g.test_mode ? 1 : 0 });

  // the group of the route (:id): 404 for an unknown one
  r.param('id', (req, res, next, id) => {
    const g = /^\d+$/.test(id) ? groups.getGroup(Number(id)) : null;
    if (!g) return res.status(404).json({ error: 'group not found' });
    req.ownerGroup = g;
    next();
  });

  // Groups with counters and the WhatsApp status of each session.
  r.get('/groups', async (req, res) => {
    const wa = async g => { try { return (await deps.waha.getSession(g.waha_session)).status || 'UNAVAILABLE'; } catch { return 'UNAVAILABLE'; } };
    const list = groups.listGroups();
    const statuses = await Promise.all(list.map(wa));
    res.json(list.map((g, i) => ({
      ...fmt(g),
      whatsapp: statuses[i],
      members: db.db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ? AND active = 1').get(g.id).c,
      guests: db.db.prepare('SELECT COUNT(*) c FROM guests WHERE group_id = ?').get(g.id).c,
    })));
  });

  r.post('/groups', async (req, res) => {
    const { name, slug, timezone, language } = req.body || {};
    const out = await groupSetup.createGroupWithSession(groups, deps.waha, { name, slug, timezone, language });
    if (out.error) return res.status(400).json({ error: out.error });
    res.status(201).json({ group: fmt(out.group), wahaError: out.wahaError });
  });

  // WAHA session of the group (e.g. after WAHA was down when the group was created)
  r.post('/groups/:id/waha-session', async (req, res) => {
    const g = req.ownerGroup;
    try {
      const out = await deps.waha.createSession(g.waha_session);
      res.json({ session: g.waha_session, ...out });
    } catch (err) {
      res.status(502).json({ error: `WAHA: ${err.message}` });
    }
  });

  r.get('/groups/:id/readiness', async (req, res) => {
    const g = req.ownerGroup;
    let status = 'UNAVAILABLE';
    try { status = (await deps.waha.getSession(g.waha_session)).status; } catch { /* stays UNAVAILABLE */ }
    res.json(groupSetup.readiness(db, groups, g.id, status));
  });

  // body { status: 'active' | 'setup' }. Activation is refused with the list of what is missing.
  r.post('/groups/:id/status', async (req, res) => {
    const g = req.ownerGroup;
    const status = req.body && req.body.status;
    if (status === 'active') {
      const out = await groupSetup.activateGroup(db, groups, deps.waha, g.id);
      if (out.error) return res.status(409).json({ error: out.error, missing: out.missing || [] });
      return res.json({ success: true, status: out.group.status });
    }
    if (status === 'setup') {
      const out = groupSetup.deactivateGroup(groups, g.id);
      if (out.error) return res.status(400).json({ error: out.error });
      return res.json({ success: true, status: out.group.status });
    }
    res.status(400).json({ error: 'status: active or setup' });
  });

  // multipart: file + commit=1. Without commit it only previews. Works inside the group of the route only.
  r.post('/groups/:id/import/:kind', upload.single('file'), (req, res) => {
    const kind = req.params.kind;
    if (kind !== 'members' && kind !== 'guests') return res.status(404).json({ error: 'unknown import' });
    if (!req.file) return res.status(400).json({ error: 'file is required' });
    const commit = String((req.body || {}).commit || '') === '1';
    const filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const out = importer.runImport(db, groups, req.ownerGroup.id, kind, req.file.buffer, filename, { commit });
    if (out.fileError) return res.status(400).json({ error: out.fileError });
    if (commit) console.log(`[Import] group ${req.ownerGroup.id}: ${kind} created ${out.created}, duplicates ${out.counts.duplicate}, errors ${out.counts.error}`);
    res.json(out);
  });

  // Test mode of a group: every message of the group (BNI Connect letters, passwords) goes to MAIL_INTAKE_TEST_PHONE.
  // Body { test_mode: true | false }. Owner only (this router).
  r.post('/groups/:id/test-mode', (req, res) => {
    const v = req.body && req.body.test_mode;
    if (typeof v !== 'boolean') return res.status(400).json({ error: 'test_mode: true or false' });
    db.db.prepare('UPDATE groups SET test_mode = ? WHERE id = ?').run(v ? 1 : 0, req.ownerGroup.id);
    console.log(`[Owner] group ${req.ownerGroup.id}: test_mode ${v ? 'ON' : 'OFF'}`);
    res.json({ success: true, test_mode: v ? 1 : 0 });
  });

  // Password rollout of a group (task 18): same engine as the group admin's button.
  const reply = (res, out) => (out.error ? res.status(out.code || 400).json({ error: out.error, status: out.status }) : res.json(out));
  r.post('/groups/:id/passwords/send', async (req, res) => reply(res, await deps.passwords.start(req.ownerGroup.id)));
  r.get('/groups/:id/passwords/status', (req, res) => res.json(deps.passwords.status(req.ownerGroup.id)));

  r.use((req, res) => res.status(404).json({ error: 'not found' }));
  return r;
}

module.exports = { createOwnerRouter };
