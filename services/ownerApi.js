'use strict';

// Owner panel API (task 17g): /api/owner/*. Mounted AFTER the auth guard, which lets only the owner token in
// (an admin token gets 403, no token 401). The panel is switched off (404) while OWNER_PASSWORD is not usable.
// Everything that creates, connects, imports into or starts a group lives here and nowhere else.

const express = require('express');
const multer = require('multer');
const groupSetup = require('./groupSetup');
const importer = require('./importer');
const chaptersLib = require('./chapters');
const leadership = require('./leadership');

// deps.waha may be a getter: the WAHA client is created later in server.js, it is only read while serving requests
function createOwnerRouter(deps) {
  const { db, groups } = deps;
  const r = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
  const chapters = chaptersLib.createDirectory(db.db, groups);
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

  // Creates a group. With `directory_id` (task 17h) the group comes from a row of the chapter directory: the form's schedule,
  // meeting type and letter names are applied and the row is linked to the new group. Everything is checked BEFORE creating.
  r.post('/groups', async (req, res) => {
    const b = req.body || {};
    const { name, slug, timezone, language } = b;
    let chapter = null;
    if (b.directory_id !== undefined && b.directory_id !== null && b.directory_id !== '') {
      chapter = chapters.get(Number(b.directory_id));
      if (!chapter) return res.status(404).json({ error: 'directory row not found' });
      if (chapter.group_id) return res.status(409).json({ error: 'a group was already created from this directory row' });
    }
    const extra = {};
    if (chapter || ['meeting_weekday', 'meeting_time', 'meeting_type', 'mail_names'].some(k => b[k] !== undefined)) {
      if (b.meeting_weekday !== undefined && b.meeting_weekday !== null && b.meeting_weekday !== '') {
        if (!/^[0-6]$/.test(String(b.meeting_weekday))) return res.status(400).json({ error: 'meeting_weekday: 0..6 or empty' });
        extra.meeting_weekday = Number(b.meeting_weekday);
      }
      if (b.meeting_time) {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.meeting_time))) return res.status(400).json({ error: 'meeting_time: HH:MM or empty' });
        extra.meeting_time = String(b.meeting_time);
      }
      if (b.meeting_type) {
        if (!['offline', 'zoom'].includes(b.meeting_type)) return res.status(400).json({ error: 'meeting_type: offline or zoom' });
        extra.meeting_type = b.meeting_type;
      }
      if (b.mail_names !== undefined && String(b.mail_names).length > 300) return res.status(400).json({ error: 'mail_names: at most 300 characters' });
      if (b.mail_names !== undefined && String(b.mail_names).trim()) extra.mail_names = String(b.mail_names);
    }
    const out = await groupSetup.createGroupWithSession(groups, deps.waha, { name, slug, timezone, language });
    if (out.error) return res.status(400).json({ error: out.error });
    let group = out.group;
    if (Object.keys(extra).length) {
      const up = groups.updateGroup(group.id, extra);
      if (up.error) console.warn(`[Groups] group ${group.id}: directory defaults not applied: ${up.error}`);
      else group = groups.getGroup(group.id);
    }
    if (deps.passwords && deps.passwords.initGroupPassword) deps.passwords.initGroupPassword(group.id);   // every group has the password of the group from the start (an admin sees it with "Show")
    if (chapter) { chapters.link(chapter.id, group.id); console.log(`[Chapters] group ${group.id} created from directory row ${chapter.id}`); }
    res.status(201).json({ group: fmt(group), wahaError: out.wahaError });
  });

  // ─── Directory of BNI Israel chapters (task 17h). Owner only (this router); contains names and phones of leaders ───
  r.get('/chapters', (req, res) => res.json(chapters.list()));
  r.param('cid', (req, res, next, id) => (/^\d+$/.test(id) && chapters.get(Number(id)) ? next() : res.status(404).json({ error: 'directory row not found' })));
  // body { group_id }: "Link with an existing group" (e.g. group 1)
  r.post('/chapters/:cid/link', (req, res) => {
    const out = chapters.link(Number(req.params.cid), Number((req.body || {}).group_id));
    if (out.error) return res.status(out.code || 400).json({ error: out.error });
    res.json({ success: true });
  });
  // "Enter the leadership": the plan is shown first (GET); POST with { confirm: true } creates the members and sets the positions.
  r.get('/groups/:id/leadership', (req, res) => res.json(leadership.plan(db, groups, chapters, req.ownerGroup.id)));
  r.post('/groups/:id/leadership', (req, res) => {
    if (!req.body || req.body.confirm !== true) return res.status(400).json({ error: 'confirm: true is required' });
    const out = leadership.apply(db, groups, chapters, req.ownerGroup.id);
    if (!out.linked) return res.status(409).json({ error: 'the group is not linked to a directory row' });
    res.json(out);
  });
  // The leadership of the group's chapter "according to the BNI site": a hint in the group card. Nobody is created from it.
  r.get('/groups/:id/chapter', (req, res) => {
    const c = chapters.ofGroup(req.ownerGroup.id);
    if (!c) return res.json(null);
    const { name_he, region, chair_name, chair_phone, vice_name, vice_phone, treasurer_name, treasurer_phone, region_director_name, region_director_phone, page_url } = c;
    res.json({ id: c.id, name_he, region, chair_name, chair_phone, vice_name, vice_phone, treasurer_name, treasurer_phone, region_director_name, region_director_phone, page_url });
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
      if (deps.passwords && deps.passwords.autoSend) deps.passwords.autoSend(g.id).catch(err => console.warn('[Passwords] auto send failed:', err.message));   // the admins get their personal passwords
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

  // Test mode of a group: the messages made from received letters (BNI Connect) go to MAIL_INTAKE_TEST_PHONE. It does NOT touch passwords.
  // Body { test_mode: true | false }. Owner only (this router).
  r.post('/groups/:id/test-mode', (req, res) => {
    const v = req.body && req.body.test_mode;
    if (typeof v !== 'boolean') return res.status(400).json({ error: 'test_mode: true or false' });
    db.db.prepare('UPDATE groups SET test_mode = ? WHERE id = ?').run(v ? 1 : 0, req.ownerGroup.id);
    console.log(`[Owner] group ${req.ownerGroup.id}: test_mode ${v ? 'ON' : 'OFF'}`);
    res.json({ success: true, test_mode: v ? 1 : 0 });
  });

  // Status of the passwords of a group (task 18). Personal passwords of the admins go out by themselves (services/passwordMailer autoSend);
  // the password of the group itself is managed by its admins.
  r.get('/groups/:id/passwords/status', (req, res) => res.json(deps.passwords.status(req.ownerGroup.id)));

  r.use((req, res) => res.status(404).json({ error: 'not found' }));
  return r;
}

module.exports = { createOwnerRouter };
