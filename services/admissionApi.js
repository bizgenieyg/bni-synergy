'use strict';

// HTTP of the admission process (task 20). Two routers:
//  - staff(): /api/admission/*  for people who signed in (an admin of the group, a person with the group password, the owner).
//    Who may do what: see MEMBER_WRITES in server.js (the group-password role may apply, decide, mark, choose the ceremony day /
//    mentor / function; the constructor, unmarking, restoring from the archive, manual joining and starting a process are admins').
//  - page(): /api/candidate-page/:token/*  PUBLIC: the personal page of a candidate; the long random token is the only key.

const express = require('express');

function reply(res, out, okStatus = 200) {
  if (out && out.error) { const { code, ...rest } = out; return res.status(code || 400).json(rest); }
  return res.status(okStatus).json(out);
}

function createStaffRouter({ admission, checklist, actorOf, identify }) {
  const r = express.Router();
  const gid = req => req.groupId;
  const actor = req => { const a = actorOf(req); const id = identify(req) || {}; return { kind: a.kind, memberId: id.memberId || null }; };
  const wrap = fn => async (req, res) => { try { await fn(req, res); } catch (e) { console.error('[Admission] route failed:', e); res.status(500).json({ error: 'server error' }); } };

  r.get('/candidates', (req, res) => res.json(admission.list(gid(req), { archive: req.query.archive === '1' })));
  r.get('/candidates/:id', (req, res) => { const d = admission.detail(gid(req), Number(req.params.id)); return d ? res.json(d) : res.status(404).json({ error: 'candidate not found' }); });
  r.get('/meeting-days', (req, res) => res.json(admission.meetingDays(gid(req))));

  r.get('/suggest', (req, res) => res.json(admission.suggest(gid(req), req.query.q)));
  r.get('/settings', (req, res) => res.json({ application_url: admission.applicationUrl(gid(req)) }));
  r.put('/settings', (req, res) => reply(res, admission.setApplicationUrl(gid(req), (req.body || {}).application_url)));
  r.post('/send', wrap(async (req, res) => reply(res, admission.sendLink(gid(req), req.body || {}, actor(req)), 201)));
  r.post('/candidates/:id/review', wrap(async (req, res) => reply(res, admission.startReview(gid(req), Number(req.params.id), actor(req)))));
  r.post('/candidates/:id/accept', wrap(async (req, res) => reply(res, admission.accept(gid(req), Number(req.params.id), actor(req)))));
  r.post('/candidates/:id/reject', wrap(async (req, res) => reply(res, admission.reject(gid(req), Number(req.params.id), actor(req)))));
  r.post('/candidates/:id/stop', wrap(async (req, res) => reply(res, admission.stop(gid(req), Number(req.params.id), (req.body || {}).reason, actor(req)))));
  r.post('/candidates/:id/restore', wrap(async (req, res) => reply(res, admission.restore(gid(req), Number(req.params.id), actor(req)))));
  r.post('/candidates/:id/join', wrap(async (req, res) => reply(res, await admission.manualJoin(gid(req), Number(req.params.id), actor(req)))));
  r.patch('/candidates/:id/profile', wrap(async (req, res) => reply(res, admission.updateProfile(gid(req), Number(req.params.id), req.body, actor(req)))));
  r.put('/candidates/:id/ceremony', wrap(async (req, res) => reply(res, admission.setCeremonyDate(gid(req), Number(req.params.id), (req.body || {}).date, actor(req)))));
  r.put('/candidates/:id/mentor', wrap(async (req, res) => reply(res, admission.setMentor(gid(req), Number(req.params.id), (req.body || {}).memberId, actor(req)))));
  r.put('/candidates/:id/steps/:sid/position', wrap(async (req, res) => reply(res, admission.setPosition(gid(req), Number(req.params.id), Number(req.params.sid), (req.body || {}).code, actor(req)))));
  r.post('/candidates/:id/steps/:sid/done', wrap(async (req, res) => reply(res, admission.markStep(gid(req), Number(req.params.id), Number(req.params.sid), actor(req)))));
  r.delete('/candidates/:id/steps/:sid/done', wrap(async (req, res) => reply(res, admission.unmarkStep(gid(req), Number(req.params.id), Number(req.params.sid), actor(req)))));
  r.post('/candidates/:id/steps/:sid/sub', wrap(async (req, res) => reply(res, admission.setSubitem(gid(req), Number(req.params.id), Number(req.params.sid), (req.body || {}).index, !!(req.body || {}).checked, actor(req)))));
  r.post('/start', wrap(async (req, res) => reply(res, admission.startForMember(gid(req), Number((req.body || {}).memberId), actor(req)), 201)));

  // The constructor
  r.get('/checklist', (req, res) => res.json(checklist.get(gid(req))));
  r.post('/stages', (req, res) => reply(res, checklist.addStage(gid(req), req.body || {}), 201));
  r.put('/stages/order', (req, res) => reply(res, checklist.reorderStages(gid(req), (req.body || {}).ids)));
  r.patch('/stages/:id', (req, res) => reply(res, checklist.renameStage(gid(req), Number(req.params.id), req.body || {})));
  r.delete('/stages/:id', (req, res) => reply(res, checklist.deleteStage(gid(req), Number(req.params.id), req.body || {})));
  r.put('/stages/:id/steps/order', (req, res) => reply(res, checklist.reorderSteps(gid(req), Number(req.params.id), (req.body || {}).ids)));
  r.post('/steps', (req, res) => reply(res, checklist.addStep(gid(req), req.body || {}), 201));
  r.patch('/steps/:id', (req, res) => reply(res, checklist.updateStep(gid(req), Number(req.params.id), req.body || {})));
  r.delete('/steps/:id', (req, res) => reply(res, checklist.deleteStep(gid(req), Number(req.params.id))));
  r.post('/links', (req, res) => reply(res, checklist.addLink(gid(req), req.body || {}), 201));
  r.put('/links/order', (req, res) => reply(res, checklist.reorderLinks(gid(req), (req.body || {}).ids)));
  r.patch('/links/:id', (req, res) => reply(res, checklist.updateLink(gid(req), Number(req.params.id), req.body || {})));
  r.delete('/links/:id', (req, res) => reply(res, checklist.deleteLink(gid(req), Number(req.params.id))));
  r.post('/checklist/reset', (req, res) => ((req.body || {}).confirm === true ? reply(res, checklist.resetToTemplate(gid(req))) : res.status(400).json({ error: 'confirmation required' })));
  r.post('/preview', (req, res) => {
    const text = String((req.body || {}).message || '');
    const bad = require('./messages').validate('admission_row', text, { vars: checklist.STEP_VARS });
    return bad ? res.status(400).json({ error: bad.message, problem: bad }) : res.json({ text: admission.previewText(gid(req), text) });
  });
  r.post('/test', wrap(async (req, res) => {
    const text = String((req.body || {}).message || '');
    const bad = require('./messages').validate('admission_row', text, { vars: checklist.STEP_VARS });
    if (bad) return res.status(400).json({ error: bad.message, problem: bad });
    return reply(res, admission.sendTest(gid(req), actor(req).memberId, text));
  }));
  return r;
}

// The handlers of the public page: server.js registers every route itself (app.get('/api/candidate-page/:token', ...)), so that the list of
// public routes (services/authGuard.js) and the routes of the server can be compared by a test.
function createPageHandlers({ admission }) {
  const open = (req, res, next) => {
    const c = admission.byToken(req.params.token);
    if (!c) return res.status(404).json({ error: 'not found' });                 // no token, a foreign one, a finished process: the same answer
    req.cand = c;
    next();
  };
  const actor = req => admission.candidateActor(req.cand);
  return {
    open,
    page: (req, res) => res.set('Cache-Control', 'no-store').json(admission.pageData(req.cand)),
    profile: (req, res) => reply(res, admission.updateProfile(req.cand.group_id, req.cand.id, { ...req.body, name: undefined }, actor(req))),   // the candidate does not rename himself
    setField: field => (req, res, next) => { req.fileField = field; next(); },
    file: field => (req, res) => {
      if (!req.file) return res.status(400).json({ error: 'no file' });
      admission.setPhoto(req.cand.group_id, req.cand.id, field, req.file.filename);
      return res.json({ success: true, url: `/uploads/${req.file.filename}` });
    },
    applied: (req, res) => reply(res, admission.markApplied(req.cand.group_id, req.cand.id, actor(req))),
    done: (req, res) => reply(res, admission.markStep(req.cand.group_id, req.cand.id, Number(req.params.sid), actor(req))),
    sub: (req, res) => reply(res, admission.setSubitem(req.cand.group_id, req.cand.id, Number(req.params.sid), (req.body || {}).index, !!(req.body || {}).checked, actor(req))),
  };
}

module.exports = { createStaffRouter, createPageHandlers };
