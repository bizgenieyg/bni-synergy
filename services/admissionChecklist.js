'use strict';

// The CONSTRUCTOR of the checklist of a group (task 20): stages, rows (steps), sub-items, links for the new member.
// Everything is data of the group (tables admission_stages / admission_steps / admission_links); a new group gets the standard
// checklist of its language once (services/admissionDefaults.js), then the group edits it freely. The order of stages and rows is
// for DISPLAY only: there are no dependencies between steps. A running process works on its own snapshot (candidate_steps), so
// editing the checklist never changes a process that is already running.

const defaults = require('./admissionDefaults');
const { validate } = require('./messages');

const RESP_TYPES = ['position', 'head', 'mentor', 'candidate', 'member', 'none'];
const TIMINGS = ['approval', 'before', 'after'];
const INPUTS = ['', 'ceremony_day', 'mentor', 'position'];
const AUTOS = ['', 'two_guests'];
// what a row message may use
const STEP_VARS = ['candidate_name', 'candidate_phone', 'ceremony_date', 'mentor_name', 'group_name', 'app_link', 'candidate_page_link', 'checklist_link', 'step_action', 'deadline'];
const LIMITS = { stage: 120, action: 2000, sub: 300, subs: 30, message: 3000, link: 120, url: 500 };

const json = (s, d) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : d; } catch { return d; } };

function createChecklist({ db, groups }) {
  const lang = gid => (groups.getGroup(gid) || {}).default_language || 'ru';
  const positionCodes = gid => new Set(db.prepare('SELECT code FROM positions WHERE group_id = ?').all(gid).map(r => r.code));
  const memberOk = (gid, id) => !!db.prepare('SELECT 1 FROM members WHERE id = ? AND group_id = ? AND active = 1').get(Number(id), gid);
  const err = (error, code = 400) => ({ error, code });

  const stepOut = r => ({ id: r.id, stage_id: r.stage_id, sort_order: r.sort_order, action: r.action, subitems: json(r.subitems_json, []),
    resp_type: r.resp_type, resp_ref: r.resp_ref, timing: r.timing, send_days: r.send_days, due_days: r.due_days,
    recipients: json(r.recipients_json, []), message: r.message, input_type: r.input_type, input_default: r.input_default, auto_rule: r.auto_rule });

  // ─── Reading ────────────────────────────────────────────────────────────
  function ensureTemplate(gid) {
    const done = db.prepare("SELECT 1 FROM group_settings WHERE group_id = ? AND key = 'admission_template_seeded'").get(gid);
    if (done) return;
    if (!db.prepare('SELECT 1 FROM admission_stages WHERE group_id = ? LIMIT 1').get(gid)) load(gid, defaults.templateFor(lang(gid)));
    db.prepare("INSERT OR REPLACE INTO group_settings (group_id, key, value) VALUES (?, 'admission_template_seeded', '1')").run(gid);
  }
  function load(gid, set) {
    const insStage = db.prepare('INSERT INTO admission_stages (group_id, title, sort_order) VALUES (?, ?, ?)');
    const insStep = db.prepare(`INSERT INTO admission_steps (group_id, stage_id, sort_order, action, subitems_json, resp_type, resp_ref, timing, send_days, due_days,
      recipients_json, message, input_type, input_default, auto_rule) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insLink = db.prepare('INSERT INTO admission_links (group_id, title, url, sort_order) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      set.stages.forEach((st, i) => {
        const sid = insStage.run(gid, st.title, i).lastInsertRowid;
        st.rows.forEach((r, j) => insStep.run(gid, sid, j, r.action, JSON.stringify(r.subitems || []), r.resp.type, r.resp.ref || '', r.timing, r.send || 0,
          r.due === null || r.due === undefined ? null : r.due, JSON.stringify(r.to || []), r.message || '', (r.input && r.input.type) || '', (r.input && r.input.default) || '', r.auto || ''));
      });
      (set.links || []).forEach((l, i) => insLink.run(gid, l.title, l.url, i));
    })();
  }

  function get(gid) {
    ensureTemplate(gid);
    const stages = db.prepare('SELECT * FROM admission_stages WHERE group_id = ? ORDER BY sort_order, id').all(gid);
    const steps = db.prepare('SELECT * FROM admission_steps WHERE group_id = ? ORDER BY sort_order, id').all(gid).map(stepOut);
    const links = db.prepare('SELECT id, title, url, sort_order FROM admission_links WHERE group_id = ? ORDER BY sort_order, id').all(gid);
    return { stages: stages.map(s => ({ id: s.id, title: s.title, sort_order: s.sort_order, steps: steps.filter(x => x.stage_id === s.id) })), links, step_vars: STEP_VARS };
  }

  // ─── Stages ─────────────────────────────────────────────────────────────
  const stageRow = (gid, id) => db.prepare('SELECT * FROM admission_stages WHERE id = ? AND group_id = ?').get(Number(id), gid);
  function addStage(gid, { title }) {
    ensureTemplate(gid);
    const t = String(title || '').trim();
    if (!t) return err('the name cannot be empty');
    if (t.length > LIMITS.stage) return err('the name is too long');
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM admission_stages WHERE group_id = ?').get(gid).m;
    return { success: true, id: Number(db.prepare('INSERT INTO admission_stages (group_id, title, sort_order) VALUES (?, ?, ?)').run(gid, t, max + 1).lastInsertRowid) };
  }
  function renameStage(gid, id, { title }) {
    if (!stageRow(gid, id)) return err('stage not found', 404);
    const t = String(title || '').trim();
    if (!t) return err('the name cannot be empty');
    if (t.length > LIMITS.stage) return err('the name is too long');
    db.prepare('UPDATE admission_stages SET title = ? WHERE id = ?').run(t, Number(id));
    return { success: true };
  }
  // mode 'delete' removes its rows, 'move' puts them to `target` (another stage of the group)
  function deleteStage(gid, id, { mode, target } = {}) {
    if (!stageRow(gid, id)) return err('stage not found', 404);
    const n = db.prepare('SELECT COUNT(*) AS n FROM admission_steps WHERE stage_id = ?').get(Number(id)).n;
    if (n > 0 && !['delete', 'move'].includes(mode)) return err('the stage has rows: choose "delete rows" or "move to another stage"');
    if (n > 0 && mode === 'move') {
      if (!target || Number(target) === Number(id) || !stageRow(gid, target)) return err('choose another stage of this group');
      const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM admission_steps WHERE stage_id = ?').get(Number(target)).m;
      db.transaction(() => {
        db.prepare('SELECT id FROM admission_steps WHERE stage_id = ? ORDER BY sort_order, id').all(Number(id))
          .forEach((r, i) => db.prepare('UPDATE admission_steps SET stage_id = ?, sort_order = ? WHERE id = ?').run(Number(target), max + 1 + i, r.id));
      })();
    }
    db.transaction(() => {
      db.prepare('DELETE FROM admission_steps WHERE stage_id = ?').run(Number(id));
      db.prepare('DELETE FROM admission_stages WHERE id = ?').run(Number(id));
    })();
    return { success: true };
  }
  function reorder(table, where, ids) {
    const cur = db.prepare(`SELECT id FROM ${table} WHERE ${where.sql} ORDER BY sort_order, id`).all(...where.args).map(r => r.id);
    const list = (ids || []).map(Number);
    if (list.length !== cur.length || new Set(list).size !== cur.length || !list.every(i => cur.includes(i))) return err('the list of ids does not match');
    db.transaction(() => list.forEach((id, i) => db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`).run(i, id)))();
    return { success: true };
  }
  const reorderStages = (gid, ids) => reorder('admission_stages', { sql: 'group_id = ?', args: [gid] }, ids);

  // ─── Rows ───────────────────────────────────────────────────────────────
  // -> { value } | { error, code }
  function checkStep(gid, input, cur) {
    const pick = (k, d) => (input[k] === undefined ? (cur ? cur[k] : d) : input[k]);
    const action = String(pick('action', '') ?? '').trim();
    if (!action) return err('the action cannot be empty');
    if (action.length > LIMITS.action) return err('the action is too long');
    const subitems = pick('subitems', []);
    if (!Array.isArray(subitems) || subitems.length > LIMITS.subs || subitems.some(s => typeof s !== 'string' || !s.trim() || s.length > LIMITS.sub)) return err('sub-items: a list of up to 30 non-empty texts');
    const respType = pick('resp_type', 'none');
    if (!RESP_TYPES.includes(respType)) return err('unknown type of the responsible');
    let respRef = String(pick('resp_ref', '') ?? '');
    if (respType === 'position' || respType === 'head') { if (!positionCodes(gid).has(respRef)) return err('unknown position of this group'); }
    else if (respType === 'member') { if (!memberOk(gid, respRef)) return err('the responsible member is not an active member of this group'); }
    else respRef = '';
    const timing = pick('timing', 'approval');
    if (!TIMINGS.includes(timing)) return err('unknown timing');
    const intIn = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;
    let sendDays = Number(pick('send_days', 0) ?? 0);
    if (timing === 'approval') sendDays = 0;
    else if (!intIn(sendDays, 0, 60)) return err('send_days: 0..60');
    let dueRaw = pick('due_days', null);
    const dueDays = dueRaw === null || dueRaw === '' || dueRaw === undefined ? null : Number(dueRaw);
    if (dueDays !== null && !intIn(dueDays, 0, 90)) return err('due_days: 0..90 or empty (no deadline)');
    const to = pick('recipients', ['responsible']);
    if (!Array.isArray(to)) return err('recipients: a list');
    const codes = positionCodes(gid);
    for (const t of to) {
      const ok = ['responsible', 'candidate', 'admins', 'coordinator'].includes(t)
        || (/^(position|head):(.+)$/.test(String(t)) && codes.has(String(t).split(':')[1]))
        || (/^member:\d+$/.test(String(t)) && memberOk(gid, String(t).split(':')[1]));
      if (!ok) return err(`unknown recipient: ${t}`);
    }
    const message = String(pick('message', '') ?? '');
    if (message.length > LIMITS.message) return err('the message is too long');
    if (to.length && !message.trim()) return err('the message cannot be empty when somebody has to receive it');
    if (message.trim()) { const bad = validate('admission_row', message, { vars: STEP_VARS }); if (bad) return { error: bad.message, problem: bad, code: 400 }; }
    const inputType = pick('input_type', '') || '';
    if (!INPUTS.includes(inputType)) return err('unknown input');
    let inputDefault = String(pick('input_default', '') ?? '');
    if (inputType === 'position') { if (inputDefault && !codes.has(inputDefault)) return err('the default position does not exist in this group'); } else inputDefault = '';
    const auto = pick('auto_rule', '') || '';
    if (!AUTOS.includes(auto)) return err('unknown automatic rule');
    return { value: { action, subitems: subitems.map(s => s.trim()), resp_type: respType, resp_ref: respRef, timing, send_days: sendDays, due_days: dueDays,
      recipients: [...new Set(to)], message, input_type: inputType, input_default: inputDefault, auto_rule: auto } };
  }
  const stepRow = (gid, id) => db.prepare('SELECT * FROM admission_steps WHERE id = ? AND group_id = ?').get(Number(id), gid);
  const colsOf = v => [v.action, JSON.stringify(v.subitems), v.resp_type, v.resp_ref, v.timing, v.send_days, v.due_days, JSON.stringify(v.recipients), v.message, v.input_type, v.input_default, v.auto_rule];

  function addStep(gid, input) {
    ensureTemplate(gid);
    if (!stageRow(gid, input && input.stage_id)) return err('stage not found', 404);
    const c = checkStep(gid, input || {}, null);
    if (c.error) return c;
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM admission_steps WHERE stage_id = ?').get(Number(input.stage_id)).m;
    const id = db.prepare(`INSERT INTO admission_steps (group_id, stage_id, sort_order, action, subitems_json, resp_type, resp_ref, timing, send_days, due_days,
      recipients_json, message, input_type, input_default, auto_rule) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(gid, Number(input.stage_id), max + 1, ...colsOf(c.value)).lastInsertRowid;
    return { success: true, id: Number(id) };
  }
  // Any field can change, also `stage_id` (move to another stage; the row goes to the end of it)
  function updateStep(gid, id, input) {
    const cur = stepRow(gid, id);
    if (!cur) return err('row not found', 404);
    const curOut = stepOut(cur);
    const c = checkStep(gid, input || {}, curOut);
    if (c.error) return c;
    const moving = input.stage_id !== undefined && Number(input.stage_id) !== cur.stage_id;
    if (moving && !stageRow(gid, input.stage_id)) return err('stage not found', 404);
    db.transaction(() => {
      if (moving) {
        const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM admission_steps WHERE stage_id = ?').get(Number(input.stage_id)).m;
        db.prepare('UPDATE admission_steps SET stage_id = ?, sort_order = ? WHERE id = ?').run(Number(input.stage_id), max + 1, cur.id);
      }
      db.prepare(`UPDATE admission_steps SET action = ?, subitems_json = ?, resp_type = ?, resp_ref = ?, timing = ?, send_days = ?, due_days = ?, recipients_json = ?,
        message = ?, input_type = ?, input_default = ?, auto_rule = ? WHERE id = ?`).run(...colsOf(c.value), cur.id);
    })();
    return { success: true };
  }
  function deleteStep(gid, id) {
    if (!stepRow(gid, id)) return err('row not found', 404);
    db.prepare('DELETE FROM admission_steps WHERE id = ?').run(Number(id));
    return { success: true };
  }
  const reorderSteps = (gid, stageId, ids) => (stageRow(gid, stageId) ? reorder('admission_steps', { sql: 'stage_id = ?', args: [Number(stageId)] }, ids) : err('stage not found', 404));

  // ─── Links for the new member ───────────────────────────────────────────
  function checkLink(input, cur) {
    const title = String((input.title === undefined ? cur && cur.title : input.title) ?? '').trim();
    const url = String((input.url === undefined ? cur && cur.url : input.url) ?? '').trim();
    if (!title || title.length > LIMITS.link) return err('title: 1..120 characters');
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > LIMITS.url) return err('the link must start with http:// or https://');
    return { value: { title, url } };
  }
  const linkRow = (gid, id) => db.prepare('SELECT * FROM admission_links WHERE id = ? AND group_id = ?').get(Number(id), gid);
  function addLink(gid, input) {
    ensureTemplate(gid);
    const c = checkLink(input || {}, null);
    if (c.error) return c;
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM admission_links WHERE group_id = ?').get(gid).m;
    return { success: true, id: Number(db.prepare('INSERT INTO admission_links (group_id, title, url, sort_order) VALUES (?, ?, ?, ?)').run(gid, c.value.title, c.value.url, max + 1).lastInsertRowid) };
  }
  function updateLink(gid, id, input) {
    const cur = linkRow(gid, id);
    if (!cur) return err('link not found', 404);
    const c = checkLink(input || {}, cur);
    if (c.error) return c;
    db.prepare('UPDATE admission_links SET title = ?, url = ? WHERE id = ?').run(c.value.title, c.value.url, cur.id);
    return { success: true };
  }
  function deleteLink(gid, id) {
    if (!linkRow(gid, id)) return err('link not found', 404);
    db.prepare('DELETE FROM admission_links WHERE id = ?').run(Number(id));
    return { success: true };
  }
  const reorderLinks = (gid, ids) => reorder('admission_links', { sql: 'group_id = ?', args: [gid] }, ids);

  // "Reset to the template of the regulation": the whole checklist of the group is replaced (running processes keep their snapshots)
  function resetToTemplate(gid) {
    db.transaction(() => {
      db.prepare('DELETE FROM admission_steps WHERE group_id = ?').run(gid);
      db.prepare('DELETE FROM admission_stages WHERE group_id = ?').run(gid);
      db.prepare('DELETE FROM admission_links WHERE group_id = ?').run(gid);
      load(gid, defaults.templateFor(lang(gid)));
      db.prepare("INSERT OR REPLACE INTO group_settings (group_id, key, value) VALUES (?, 'admission_template_seeded', '1')").run(gid);
    })();
    return { success: true };
  }

  // The rows in the order of display, with the stage: what a process copies when the candidate is accepted
  function snapshotRows(gid) {
    const t = get(gid);
    const out = [];
    t.stages.forEach((st, i) => st.steps.forEach((s, j) => out.push({ ...s, stage_title: st.title, stage_order: i, sort_order: j })));
    return { rows: out, links: t.links.map(l => ({ title: l.title, url: l.url })) };
  }

  return { get, ensureTemplate, addStage, renameStage, deleteStage, reorderStages, addStep, updateStep, deleteStep, reorderSteps, addLink, updateLink, deleteLink, reorderLinks, resetToTemplate, snapshotRows, checkStep, STEP_VARS };
}

module.exports = { createChecklist, STEP_VARS, RESP_TYPES, TIMINGS, INPUTS, AUTOS, json };
