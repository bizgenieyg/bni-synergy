'use strict';

// Admission of a new member (task 20): application -> candidate -> member. Everything is per group (group_id).
//
//  link_sent  - somebody pressed "Послать заявку" in the tab: the person got two messages (the link to the BNI application of the group,
//               the link to his personal page). Not a guest of the meetings yet.
//  applied    - he ticked "Я отправил заявку" on his page (the head of the admission committee is told)
//  review     - the admission committee pressed "Проверка началась"
//  candidate  - accepted: the checklist (a snapshot of the group's constructor) runs, the steps send their messages to the responsible
//               people at the time set in the row; he is a guest of every meeting (inviter "BNI")
//  done       - joined: a member was created from the data of the candidate (automatically, the day after the ceremony day, when the
//               candidate has >= 2 first-time guests of that date; or by an admin by hand, journaled)
//  rejected / stopped - the process ended; archived (an admin can bring it back)
//
// While 'candidate' he is a GUEST of every meeting of the group (inviter "BNI") and gets only the messages of
// messageDefaults.CANDIDATE_GUEST_ALLOWED. Time-based work (due messages, reminders, the check after the ceremony, auto-archive) is one
// idempotent tick(group) called by the group scheduler; every message goes through the table admission_outbox (history + retries).

const crypto = require('crypto');
const { render, dateParts, firstName } = require('./messages');
const { zonedParts } = require('./groups');
const { computeVisitCounts, parseMeetingDate } = require('./visitCounts');
const { json } = require('./admissionChecklist');

const DAY = 86_400_000;
const p2 = n => String(n).padStart(2, '0');
const fmt = t => { const d = new Date(t); return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCFullYear() % 100)}`; };
const addDays = (s, n) => fmt(parseMeetingDate(s) + n * DAY);
const diffDays = (a, b) => Math.round((parseMeetingDate(a) - parseMeetingDate(b)) / DAY);       // a - b
const isoDate = (iso, tz) => { const z = zonedParts(new Date(iso), tz); return `${p2(z.d)}/${p2(z.m)}/${p2(z.y % 100)}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hhmm = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

const REQUIRED_DEFAULT = 2;
const SEND_TIME_DEFAULT = '09:00';
const AUTO_ARCHIVE_DAYS = 30;
const GUEST_WINDOW = [8 * 60, 21 * 60];          // guests are messaged only 08:00-21:00 (as every mailing to guests)
const PRE_STATUSES = ['link_sent', 'applied', 'review'];                     // before the decision
const PAGE_STATUSES = [...PRE_STATUSES, 'candidate', 'done'];     // the personal page works while the process runs
const NOT_APPLIED_DAYS = 7;

function createAdmission({ db, store, groups, messages, checklist, send, sendGuest, sendGroupPassword = async () => {}, baseUrl = '',
  now = () => new Date(), pause = () => sleep(5000 + Math.random() * 20000), log = console.log }) {
  const group = gid => groups.getGroup(gid);
  const lang = gid => (group(gid) || {}).default_language || 'ru';
  const tz = gid => (group(gid) || {}).timezone || 'Asia/Jerusalem';
  const err = (error, code = 400, extra = {}) => ({ error, code, ...extra });
  const gset = (gid, key, d) => { const r = db.prepare('SELECT value FROM group_settings WHERE group_id = ? AND key = ?').get(gid, key); return r && r.value !== '' ? r.value : d; };
  const required = gid => Number(gset(gid, 'admission_required_guests', REQUIRED_DEFAULT)) || REQUIRED_DEFAULT;
  const sendMinutes = gid => hhmm(gset(gid, 'admission_send_time', SEND_TIME_DEFAULT)) ?? hhmm(SEND_TIME_DEFAULT);
  const clock = (gid, at = now()) => { const z = zonedParts(at, tz(gid)); return { date: `${p2(z.d)}/${p2(z.m)}/${p2(z.y % 100)}`, minutes: z.minutes, dow: z.dow }; };
  const iso = () => now().toISOString();
  const slug = gid => (group(gid) || {}).slug || '';
  const disp = (gid, d) => (d ? dateParts(lang(gid), d).meeting_date : '');

  const getRow = (gid, id) => db.prepare('SELECT * FROM candidates WHERE id = ? AND group_id = ?').get(Number(id), gid) || null;
  const stepsOf = id => db.prepare('SELECT * FROM candidate_steps WHERE candidate_id = ? ORDER BY stage_order, sort_order, id').all(id);
  const memberRow = (gid, id) => (id ? db.prepare('SELECT id, name, phone, active FROM members WHERE id = ? AND group_id = ?').get(Number(id), gid) : null);

  // ─── Actors and the journal ─────────────────────────────────────────────
  const GP_NAME = { ru: 'пароль группы', he: 'סיסמת הקבוצה', en: 'group password' };
  const AUTO_NAME = { ru: 'авто', he: 'אוטומטי', en: 'auto' };
  function actorName(gid, actor) {
    const a = actor || { kind: 'system' };
    if (a.kind === 'admin') { const m = memberRow(gid, a.memberId); return m ? m.name : 'admin'; }
    if (a.kind === 'group_password') return GP_NAME[lang(gid)] || GP_NAME.ru;
    if (a.kind === 'owner') return 'owner';
    if (a.kind === 'candidate') return a.name || 'candidate';
    return AUTO_NAME[lang(gid)] || AUTO_NAME.ru;
  }
  const isAdminActor = a => !!a && (a.kind === 'admin' || a.kind === 'owner');
  function event(c, actor, kind, text = '') {
    db.prepare('INSERT INTO candidate_events (candidate_id, group_id, at, actor, kind, text) VALUES (?, ?, ?, ?, ?, ?)').run(c.id, c.group_id, iso(), actorName(c.group_id, actor), kind, text);
  }

  // ─── People ─────────────────────────────────────────────────────────────
  const holders = (gid, code, headOnly = false) => db.prepare(`SELECT m.id, m.name, m.phone FROM member_positions mp
      JOIN positions p ON p.id = mp.position_id JOIN members m ON m.id = mp.member_id
      WHERE mp.group_id = ? AND p.group_id = ? AND m.group_id = ? AND p.code = ? AND m.active = 1 ${headOnly ? 'AND mp.is_head = 1' : ''} ORDER BY m.id`).all(gid, gid, gid, code);
  const adminMembers = gid => db.prepare(`SELECT DISTINCT m.id, m.name, m.phone FROM member_positions mp
      JOIN positions p ON p.id = mp.position_id JOIN members m ON m.id = mp.member_id
      WHERE mp.group_id = ? AND p.group_id = ? AND m.group_id = ? AND p.grants_admin = 1 AND m.active = 1 ORDER BY m.id`).all(gid, gid, gid);
  const coordinators = gid => holders(gid, 'admission_coordinator');
  const uniq = list => { const seen = new Set(); return list.filter(p => { const k = p.id ? `m${p.id}` : `p${p.phone}`; if (seen.has(k)) return false; seen.add(k); return true; }); };
  const candidatePerson = c => ({ id: null, kind: 'candidate', name: c.name, phone: c.phone });

  // The responsible of a step -> { people, waiting } (waiting: the mentor is not chosen yet - the step waits, it is not "without responsible")
  function responsible(c, s) {
    const gid = c.group_id;
    switch (s.resp_type) {
      case 'position': return { people: holders(gid, s.resp_ref) };
      case 'head': return { people: holders(gid, s.resp_ref, true) };
      case 'mentor': { const m = memberRow(gid, c.mentor_member_id); return m && m.active ? { people: [m] } : { people: [], waiting: true }; }
      case 'candidate': return { people: [candidatePerson(c)] };
      case 'member': { const m = memberRow(gid, s.resp_ref); return { people: m && m.active ? [m] : [] }; }
      default: return { people: [] };
    }
  }
  function recipientsOf(c, s) {
    const gid = c.group_id;
    const out = [];
    for (const t of json(s.recipients_json, [])) {
      if (t === 'responsible') out.push(...responsible(c, s).people);
      else if (t === 'candidate') out.push(candidatePerson(c));
      else if (t === 'admins') out.push(...adminMembers(gid));
      else if (t === 'coordinator') out.push(...coordinators(gid));
      else if (/^position:/.test(t)) out.push(...holders(gid, t.slice(9)));
      else if (/^head:/.test(t)) out.push(...holders(gid, t.slice(5), true));
      else if (/^member:\d+$/.test(t)) { const m = memberRow(gid, t.slice(7)); if (m && m.active) out.push(m); }
    }
    return uniq(out);
  }
  const staffOf = gid => uniq([...adminMembers(gid), ...coordinators(gid)]);            // admins + the admission coordinator

  // ─── Links ──────────────────────────────────────────────────────────────
  const base = () => String(baseUrl || '').replace(/\/$/, '');
  const pageLink = c => (c.page_token ? `${base()}/candidate?t=${c.page_token}` : '');
  const checklistLink = c => `${base()}/admin?group=${encodeURIComponent(slug(c.group_id))}#admission-${c.id}`;
  const guestLink = c => (c.guest_code ? `${base()}/guest?cref=${c.guest_code}&group=${encodeURIComponent(slug(c.group_id))}` : '');
  const appLink = gid => `${base()}/login?group=${encodeURIComponent(slug(gid))}`;

  // ─── The outbox (every message of the process: history, retries, pauses) ──
  const pumping = new Map();
  function enqueue(gid, { candidateId = null, stepId = null, guestId = null, kind, name = '', phone, text }) {
    if (!text) return null;
    const bad = !phone;
    return Number(db.prepare(`INSERT INTO admission_outbox (group_id, candidate_id, step_id, guest_id, kind, to_name, to_phone, text, status, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(gid, candidateId, stepId, guestId, kind, name, phone || '', text, bad ? 'failed' : 'pending', bad ? 'no phone' : '', iso()).lastInsertRowid);
  }
  function enqueueTo(c, people, kind, text, stepId = null) {
    for (const p of people) enqueue(c.group_id, { candidateId: c.id, stepId, kind, name: p.name, phone: p.phone, text: typeof text === 'function' ? text(p) : text });
  }
  async function runPump(gid) {
    const rows = db.prepare("SELECT * FROM admission_outbox WHERE group_id = ? AND status = 'pending' AND attempts < 10 ORDER BY id").all(gid);
    let first = true;
    for (const r of rows) {
      if (!first) await pause();
      first = false;
      try {
        if (r.guest_id) {
          const g = store.getGuestById(r.guest_id);
          if (!g) throw Object.assign(new Error('guest was removed'), { code: 'GONE' });
          await sendGuest(gid, g, r.text);
          store.markWaSent(g.id);
        } else await send(gid, r.to_phone, r.text);
        db.prepare("UPDATE admission_outbox SET status = 'sent', sent_at = ?, error = '' WHERE id = ?").run(iso(), r.id);
      } catch (e) {
        if (e.code === 'NO_CONSENT' || e.code === 'GONE') db.prepare("UPDATE admission_outbox SET status = 'skipped', error = ? WHERE id = ?").run(e.message, r.id);
        else db.prepare('UPDATE admission_outbox SET attempts = attempts + 1, error = ? WHERE id = ?').run(String(e.message || e).slice(0, 300), r.id);
      }
    }
  }
  function pump(gid) {
    const p = (pumping.get(gid) || Promise.resolve()).then(() => runPump(gid)).catch(e => log(`[Admission] group ${gid}: sending failed: ${e.message}`));
    pumping.set(gid, p);
    return p;
  }

  // ─── Text of a step message ─────────────────────────────────────────────
  function stepVars(c, s, person, extra = {}) {
    const gid = c.group_id;
    const mentor = memberRow(gid, c.mentor_member_id);
    const toCandidate = person && person.kind === 'candidate';
    return { candidate_name: c.name, candidate_phone: c.phone, ceremony_date: disp(gid, c.ceremony_date), mentor_name: mentor ? mentor.name : '',
      group_name: (group(gid) || {}).name || '', app_link: appLink(gid), candidate_page_link: pageLink(c), checklist_link: toCandidate ? pageLink(c) : checklistLink(c),
      step_action: s.action, deadline: disp(gid, s.due_date), ...extra };
  }
  const meetingType = gid => (group(gid) || {}).meeting_type;
  function stepText(c, s, person) {
    const gid = c.group_id;
    const vars = stepVars(c, s, person);
    const text = render(s.message, vars, { meetingType: meetingType(gid) }).trim();
    return messages.build(gid, 'admission_step', { ...vars, step_text: text }) || text;
  }

  // ─── Dates of a step ────────────────────────────────────────────────────
  function anchorDate(c, s) {
    const tzv = tz(c.group_id);
    if (s.timing === 'approval') return c.accepted_at ? isoDate(c.accepted_at, tzv) : null;
    if (s.timing === 'before') return c.ceremony_date || null;
    return c.status === 'done' && c.joined_at ? isoDate(c.joined_at, tzv) : null;
  }
  function dueOf(c, s) {
    const a = anchorDate(c, s);
    if (!a || s.due_days === null || s.due_days === undefined) return null;
    return s.timing === 'before' ? addDays(a, -s.due_days) : addDays(a, s.due_days);
  }
  const sendDateOf = (c, s) => { const a = anchorDate(c, s); return !a ? null : s.timing === 'before' ? addDays(a, -s.send_days) : s.timing === 'after' ? addDays(a, s.send_days) : a; };
  function recomputeDue(c) {
    const fresh = getRow(c.group_id, c.id);
    for (const s of stepsOf(c.id)) db.prepare('UPDATE candidate_steps SET due_date = ? WHERE id = ?').run(dueOf(fresh, s), s.id);
  }

  // ─── The snapshot ───────────────────────────────────────────────────────
  function snapshot(c) {
    const snap = checklist.snapshotRows(c.group_id);
    const ins = db.prepare(`INSERT INTO candidate_steps (candidate_id, group_id, stage_title, stage_order, sort_order, action, subitems_json, subdone_json, resp_type, resp_ref, timing,
      send_days, due_days, recipients_json, message, input_type, input_default, auto_rule) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of snap.rows) ins.run(c.id, c.group_id, r.stage_title, r.stage_order, r.sort_order, r.action, JSON.stringify(r.subitems), r.resp_type, r.resp_ref, r.timing,
      r.send_days, r.due_days, JSON.stringify(r.recipients), r.message, r.input_type, r.input_default, r.auto_rule);
    db.prepare('UPDATE candidates SET links_json = ? WHERE id = ?').run(JSON.stringify(snap.links), c.id);
  }

  // ─── Application ────────────────────────────────────────────────────────
  function phoneOwner(gid, phone, exceptId = null) {
    const m = db.prepare('SELECT name FROM members WHERE group_id = ? AND phone = ? AND active = 1').get(gid, phone);
    if (m) return { kind: 'member', name: m.name };
    const k = db.prepare("SELECT name FROM candidates WHERE group_id = ? AND phone = ? AND status IN ('link_sent', 'applied', 'review', 'candidate') AND archived_at IS NULL AND id != ?").get(gid, phone, exceptId || 0);
    return k ? { kind: 'candidate', name: k.name } : null;
  }

  // ─── "Послать заявку" ───────────────────────────────────────────────────
  // The application link of the group: the setting of the constructor, else the one built from the chapter directory (17h): the chapterId
  // of the group's page on bni.co.il. Empty -> the button is not available until it is filled in.
  function applicationUrl(gid) {
    const saved = String(gset(gid, 'admission_application_url', '') || '').trim();
    if (saved) return saved;
    let row = null;
    try { row = db.prepare('SELECT page_url FROM chapters_directory WHERE group_id = ?').get(gid); } catch { /* no directory */ }
    if (!row || !row.page_url) return '';
    try {
      const id = new URL(row.page_url).searchParams.get('chapterId');
      return id && /^\d+$/.test(id) ? `https://bni.co.il/iw/applicationregistration?chapterId=${id}` : '';
    } catch { return ''; }
  }
  function setApplicationUrl(gid, url) {
    const v = String(url || '').trim();
    if (v && (!/^https?:\/\/\S+$/i.test(v) || v.length > 500)) return err('the link must start with http:// or https://');
    db.prepare('INSERT OR REPLACE INTO group_settings (group_id, key, value) VALUES (?, ?, ?)').run(gid, 'admission_application_url', v);
    return { success: true, url: applicationUrl(gid) };
  }
  // Consent of the person to messages: it was given when he was a guest of THIS group (17d); an imported guest has none.
  function consentFor(gid, phone) {
    const r = db.prepare('SELECT consent_at FROM guests WHERE group_id = ? AND phone = ? AND consent_at IS NOT NULL AND COALESCE(imported, 0) = 0 ORDER BY id DESC').get(gid, phone);
    return r ? r.consent_at : null;
  }
  // Hints for the form: people of the guest history of the group, by a part of the name or of the phone. One line per phone.
  function suggest(gid, q) {
    const text = String(q || '').trim();
    if (text.length < 2) return [];
    const raw = text.replace(/\D/g, '');
    const digits = raw.startsWith('972') ? raw.slice(3) : (raw.startsWith('0') && raw.length >= 9 ? raw.slice(1) : raw);   // a full local number loses its 0, a fragment keeps what was typed
    const needle = text.toLowerCase();
    const all = db.prepare("SELECT id, name, phone FROM guests WHERE group_id = ? AND phone != '' ORDER BY id DESC LIMIT 5000").all(gid);
    const rows = digits.length >= 3 ? all.filter(r => r.phone.includes(digits)) : all.filter(r => String(r.name || '').toLowerCase().includes(needle));   // SQL LIKE does not fold Cyrillic / Hebrew case
    const seen = new Map();
    for (const r of rows) if (!seen.has(r.phone)) seen.set(r.phone, { name: r.name, phone: r.phone, consent: !!consentFor(gid, r.phone) });
    return [...seen.values()].slice(0, 10).map(x => ({ ...x, owner: (phoneOwner(gid, x.phone) || {}).name || null }));
  }

  // The coordinator of the admission hears of EVERY change of the status
  function statusNotice(c, actor, status) {
    const gid = c.group_id;
    const names = require('./messageDefaults').statusNames(lang(gid));
    const text = messages.build(gid, 'admission_status', { candidate_name: c.name, status: names[status] || status, actor: actorName(gid, actor), checklist_link: checklistLink(c) });
    enqueueTo(c, coordinators(gid), 'status', text);
  }

  // Somebody (any signed-in person) sends the application link: the form takes a name or a phone (hints from the guest history).
  function send_(gid, input, actor) {
    const phone = store.normalizePhone(input && input.phone);
    if (!phone) return err('the phone is required', 400, { code_name: 'phone_required' });
    const owner = phoneOwner(gid, phone);
    if (owner) return err(owner.kind === 'member' ? `This phone already belongs to the member "${owner.name}"` : `This phone already belongs to the candidate "${owner.name}"`, 409, { code_name: `phone_${owner.kind}`, who: owner.name });
    const url = applicationUrl(gid);
    if (!url) return err('the link to the BNI application of the group is not set (tab "Чек-лист")', 409, { code_name: 'application_url_missing' });
    const consent = consentFor(gid, phone);
    if (!consent) return err('no consent to messages for this phone: nothing was sent', 409, { code_name: 'no_consent' });
    const hist = db.prepare('SELECT name, specialty, email FROM guests WHERE group_id = ? AND phone = ? ORDER BY id DESC').get(gid, phone) || {};
    const name = String((input && input.name) || hist.name || '').trim().slice(0, 80);
    if (!name) return err('the name is required', 400, { code_name: 'name_required' });
    const by = actor || { kind: 'system' };
    const id = Number(db.prepare(`INSERT INTO candidates (group_id, status, name, phone, profession, email, guest_phone, consent_at, page_token, sent_by_kind, sent_by_name, link_sent_at, created_at, updated_at)
      VALUES (?, 'link_sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(gid, name, phone, hist.specialty || '', hist.email || '', phone, consent, token(24), by.kind, actorName(gid, by), iso(), iso(), iso()).lastInsertRowid);
    const c = getRow(gid, id);
    event(c, by, 'link_sent');
    const vars = { candidate_name: c.name, candidate_first_name: firstName(c.name) };
    enqueue(gid, { candidateId: id, kind: 'candidate_application_link', name: c.name, phone, text: messages.build(gid, 'candidate_application_link', { ...vars, application_url: url }) });
    enqueue(gid, { candidateId: id, kind: 'candidate_page', name: c.name, phone, text: messages.build(gid, 'candidate_page', { ...vars, candidate_page_link: pageLink(c) }) });
    statusNotice(c, by, 'link_sent');
    pump(gid);
    return { success: true, id };
  }
  // "Я отправил заявку" (the candidate, on his page) -> applied; the head of the admission committee is told
  function markApplied(gid, id, actor) {
    const c = getRow(gid, id);
    if (!c || c.archived_at) return err('candidate not found', 404);
    if (c.status !== 'link_sent') return err('the application was already marked', 409);
    db.prepare("UPDATE candidates SET status = 'applied', applied_at = ?, updated_at = ? WHERE id = ?").run(iso(), iso(), c.id);
    const fresh = getRow(gid, id);
    event(fresh, actor, 'applied');
    const text = messages.build(gid, 'admission_applied', { candidate_name: fresh.name, candidate_phone: fresh.phone, checklist_link: checklistLink(fresh) });
    const heads = holders(gid, 'admission_committee', true);
    enqueueTo(fresh, heads.length ? heads : uniq([...holders(gid, 'admission_committee'), ...staffOf(gid)]), 'applied', text);
    statusNotice(fresh, actor, 'applied');
    pump(gid);
    return { success: true };
  }
  // "Проверка началась" (the admission committee or an admin) -> review
  function startReview(gid, id, actor) {
    const c = getRow(gid, id);
    if (!c || c.archived_at) return err('candidate not found', 404);
    if (c.status !== 'applied' && !(c.status === 'link_sent' && isAdminActor(actor))) return err('the review starts after the candidate marked the application', 409);
    db.prepare("UPDATE candidates SET status = 'review', review_at = ?, updated_at = ? WHERE id = ?").run(iso(), iso(), c.id);
    event(c, actor, 'review');
    statusNotice(getRow(gid, id), actor, 'review');
    pump(gid);
    return { success: true };
  }
  // 7 days after the link, no mark: the admission committee is told, once
  function notApplied(c, at = now()) {
    if (c.status !== 'link_sent' || c.not_applied_notice_at || !c.link_sent_at) return;
    if (at.getTime() - new Date(c.link_sent_at).getTime() < NOT_APPLIED_DAYS * DAY) return;
    db.prepare('UPDATE candidates SET not_applied_notice_at = ? WHERE id = ?').run(iso(), c.id);
    const gid = c.group_id;
    const text = messages.build(gid, 'admission_not_applied', { candidate_name: c.name, candidate_phone: c.phone, days: String(NOT_APPLIED_DAYS), checklist_link: checklistLink(c) });
    const people = holders(gid, 'admission_committee');
    enqueueTo(c, people.length ? people : staffOf(gid), 'not_applied', text);
    event(c, null, 'not_applied_notice');
  }

  // ─── The candidate as a guest of every meeting ──────────────────────────
  function nextMeeting(gid, at = now()) {
    const g = group(gid);
    if (!g || g.meeting_weekday === null || g.meeting_weekday === undefined || g.meeting_weekday === '') return null;
    const k = clock(gid, at);
    return addDays(k.date, (Number(g.meeting_weekday) - k.dow + 7) % 7);
  }
  function meetingDays(gid, at = now(), weeks = 26) {
    const first = nextMeeting(gid, at);
    return first ? Array.from({ length: weeks }, (_, i) => addDays(first, i * 7)) : [];
  }
  function candidateGuestRows(c) { return db.prepare('SELECT * FROM guests WHERE group_id = ? AND candidate_id = ?').all(c.group_id, c.id); }

  function registerMeetings(gid, at = now()) {
    const date = nextMeeting(gid, at);
    if (!date) return 0;
    const k = clock(gid, at);
    let made = 0;
    for (const c of db.prepare("SELECT * FROM candidates WHERE group_id = ? AND status = 'candidate' AND archived_at IS NULL").all(gid)) {
      // rows of the same person that already exist for the coming meetings become the candidate's (inviter "BNI")
      for (const g of db.prepare('SELECT * FROM guests WHERE group_id = ? AND phone = ? AND candidate_id IS NULL AND invited_by_candidate_id IS NULL').all(gid, c.phone)) {
        if (parseMeetingDate(g.meetingDate) >= parseMeetingDate(k.date)) {
          db.prepare("UPDATE guests SET candidate_id = ?, invitedBy = 'BNI', invited_by_member_id = NULL WHERE id = ?").run(c.id, g.id);
        }
      }
      let row = db.prepare('SELECT * FROM guests WHERE group_id = ? AND meetingDate = ? AND phone = ?').get(gid, date, c.phone);
      if (!row) {
        const id = store.insertGuest({ name: c.name, phone: c.phone, specialty: c.profession, invitedBy: 'BNI', meetingDate: date, email: c.email, waEnabled: 1, source: 'candidate',
          groupId: gid, candidateId: c.id, consentAt: c.consent_at, consentVersion: c.consent_at ? 'candidate' : null });
        row = store.getGuestById(id);
        made++;
        event(c, null, 'guest_registered', date);
      }
      // the payment message of the meeting: once per meeting, in the hours when guests may be written to
      if (row.candidate_id === c.id && !row.waSent && k.minutes >= GUEST_WINDOW[0] && k.minutes < GUEST_WINDOW[1]
        && !db.prepare("SELECT 1 FROM admission_outbox WHERE guest_id = ? AND kind = 'candidate_payment'").get(row.id)) {
        const text = messages.candidatePayment(gid, row, date);
        if (text) enqueue(gid, { candidateId: c.id, guestId: row.id, kind: 'candidate_payment', name: c.name, phone: c.phone, text });
      }
    }
    return made;
  }
  // The invites end: the rows of the meetings that have not taken place yet are removed (past ones stay as history)
  function stopInvites(c, at = now()) {
    const k = clock(c.group_id, at);
    for (const g of candidateGuestRows(c)) {
      if (parseMeetingDate(g.meetingDate) > parseMeetingDate(k.date)) {
        db.prepare("UPDATE admission_outbox SET status = 'skipped', error = 'invites stopped' WHERE guest_id = ? AND status = 'pending'").run(g.id);
        db.prepare('DELETE FROM guests WHERE id = ?').run(g.id);
      }
    }
  }

  // ─── Decisions ──────────────────────────────────────────────────────────
  const token = n => crypto.randomBytes(n).toString('base64url');
  const upload = (c, f) => (f ? `${base()}/uploads/${f}` : '');
  function accept(gid, id, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    if (!['applied', 'review'].includes(c.status) || c.archived_at) return err('only an application that was sent can be accepted', 409);
    checklist.ensureTemplate(gid);
    db.transaction(() => {
      db.prepare("UPDATE candidates SET status = 'candidate', guest_code = ?, accepted_at = ?, decided_at = ?, updated_at = ? WHERE id = ?").run(token(9), iso(), iso(), iso(), c.id);
      snapshot(c);
    })();
    const fresh = getRow(gid, c.id);
    recomputeDue(fresh);
    event(fresh, actor, 'accepted');
    // the curator of the presentations gets the data of the questionnaire at once
    const data = messages.build(gid, 'admission_presenter_data', { candidate_name: fresh.name, plaque_name: fresh.plaque_name || fresh.name, plaque_profession: fresh.plaque_profession || fresh.profession,
      candidate_phone: fresh.phone, photo_link: upload(fresh, fresh.photo), logo_link: upload(fresh, fresh.logo), checklist_link: checklistLink(fresh) });
    const curators = holders(gid, 'presentation_curator');
    enqueueTo(fresh, curators.length ? curators : staffOf(gid), 'presenter_data', data);
    statusNotice(fresh, actor, 'candidate');
    registerMeetings(gid);                                                  // from now on he is a guest of every meeting
    dispatchDue(fresh, clock(gid), true);
    pump(gid);
    return { success: true, id: fresh.id };
  }
  function archive(c, reason, at = iso()) { db.prepare('UPDATE candidates SET archived_at = ?, archive_reason = ?, updated_at = ? WHERE id = ?').run(at, reason, at, c.id); }
  function reject(gid, id, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    if (!PRE_STATUSES.includes(c.status) || c.archived_at) return err('only an application before the decision can be rejected', 409);
    db.prepare("UPDATE candidates SET status = 'rejected', prev_status = ?, rejected_at = ?, decided_at = ? WHERE id = ?").run(c.status, iso(), iso(), c.id);
    archive(c, 'rejected');
    stopInvites(c);
    event(c, actor, 'rejected');
    statusNotice(getRow(gid, id), actor, 'rejected');
    pump(gid);
    return { success: true };
  }
  function stop(gid, id, reason, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    if (![...PRE_STATUSES, 'candidate'].includes(c.status) || c.archived_at) return err('only a process before the joining can be stopped', 409);
    const why = String(reason || '').trim();
    if (!why) return err('the reason is required', 400, { code_name: 'reason_required' });
    db.prepare("UPDATE candidates SET status = 'stopped', prev_status = ?, stop_reason = ?, stopped_at = ?, decided_at = ? WHERE id = ?").run(c.status, why.slice(0, 500), iso(), iso(), c.id);
    archive(c, 'stopped');
    stopInvites(c);
    event(c, actor, 'stopped', why);
    statusNotice(getRow(gid, id), actor, 'stopped');
    pump(gid);
    return { success: true };
  }
  // An admin brings a process back from the archive (a rejected / stopped one to the status it had)
  function restore(gid, id, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    if (!c.archived_at) return err('the process is not in the archive', 409);
    if (c.status === 'rejected' || c.status === 'stopped') {
      const back = PAGE_STATUSES.includes(c.prev_status) && c.prev_status !== 'done' ? c.prev_status : (c.status === 'stopped' ? 'candidate' : 'review');
      db.prepare("UPDATE candidates SET status = ?, stop_reason = '', archived_at = NULL, archive_reason = '', updated_at = ? WHERE id = ?").run(back, iso(), c.id);
    } else { db.prepare("UPDATE candidates SET archived_at = NULL, archive_reason = '', finished_at = NULL, restored_at = ?, updated_at = ? WHERE id = ?").run(iso(), iso(), c.id); db.prepare('UPDATE candidate_steps SET not_done = 0 WHERE candidate_id = ?').run(c.id); }
    event(c, actor, 'restored');
    registerMeetings(gid);
    return { success: true };
  }

  // ─── Profile, ceremony day, mentor ──────────────────────────────────────
  const PROFILE_TEXT = { name_he: 80, profession: 50, profession_he: 50, email: 120, whatsapp: 40, plaque_name: 80, plaque_profession: 80, referrers: 300 };
  function cleanProfile(input, byStaff) {
    const out = {};
    for (const [k, max] of Object.entries(PROFILE_TEXT)) if (input[k] !== undefined) { const v = String(input[k] ?? '').trim(); if (v.length > max) return err(`${k} is too long`); out[k] = v; }
    if (byStaff && input.name !== undefined) { const v = String(input.name).trim(); if (!v || v.length > 80) return err('name: 1..80 characters'); out.name = v; }
    if (input.birthday !== undefined) { const v = String(input.birthday ?? '').trim(); if (v && !/^\d{1,2}\/\d{1,2}$/.test(v)) return err('birthday: DD/MM'); out.birthday = v; }
    if (input.socials !== undefined) {
      if (!Array.isArray(input.socials) || input.socials.length > 20) return err('socials: a list');
      const list = [];
      for (const s of input.socials) {
        if (!s || !s.platform || !s.url) continue;
        if (!/^https?:\/\/\S+$/i.test(String(s.url).trim()) || String(s.url).length > 300) return err('a social link must start with http:// or https://');
        list.push({ platform: String(s.platform).slice(0, 30), url: String(s.url).trim(), label: String(s.label || '').slice(0, 60) });
      }
      out.socials_json = JSON.stringify(list);
    }
    return { value: out };
  }
  function updateProfile(gid, id, input, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    const clean = cleanProfile(input || {}, isAdminActor(actor) || (actor && actor.kind === 'group_password'));
    if (clean.error) return clean;
    const keys = Object.keys(clean.value);
    if (keys.length) db.prepare(`UPDATE candidates SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map(k => clean.value[k]), iso(), c.id);
    if (keys.length && actor && actor.kind === 'candidate') db.prepare('UPDATE candidates SET profile_saved_at = COALESCE(profile_saved_at, ?) WHERE id = ?').run(iso(), c.id);   // the block is folded after the first save
    event(c, actor, 'profile', keys.join(','));
    return { success: true };
  }
  function setPhoto(gid, id, field, filename) {
    if (!['photo', 'logo'].includes(field)) return err('unknown file');
    db.prepare(`UPDATE candidates SET ${field} = ?, updated_at = ? WHERE id = ? AND group_id = ?`).run(filename, iso(), Number(id), gid);
    return { success: true };
  }

  // A step with an input is marked by the system when the value is chosen
  function autoMarkInput(c, type, value) {
    for (const s of stepsOf(c.id)) {
      if (s.input_type === type && !s.done_at) { db.prepare('UPDATE candidate_steps SET value = ? WHERE id = ?').run(String(value), s.id); markStep(c.group_id, c.id, s.id, { kind: 'auto' }, { force: true }); }
      else if (s.input_type === type) db.prepare('UPDATE candidate_steps SET value = ? WHERE id = ?').run(String(value), s.id);
    }
  }
  function setCeremonyDate(gid, id, date, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    if (c.status !== 'candidate' || c.archived_at) return err('the ceremony day is set for a candidate', 409);
    const d = String(date || '').trim();
    if (!meetingDays(gid).includes(d)) return err('only a meeting day of the group can be chosen', 400, { code_name: 'not_a_meeting_day' });
    if (c.ceremony_date === d) return { success: true, unchanged: true };
    db.prepare('UPDATE candidates SET ceremony_date = ?, updated_at = ? WHERE id = ?').run(d, iso(), c.id);
    const fresh = getRow(gid, c.id);
    // the steps "N days before" are counted from the new day and go out again under it; done marks stay
    for (const s of stepsOf(c.id).filter(x => x.timing === 'before')) {
      if (s.done_at) continue;
      db.prepare('UPDATE candidate_steps SET sent_at = NULL, sent_for = NULL, reminded_at = NULL, escalated_at = NULL, no_responsible = 0 WHERE id = ?').run(s.id);
    }
    recomputeDue(fresh);
    event(fresh, actor, 'ceremony_date', `${c.ceremony_date || '-'} -> ${d}`);
    autoMarkInput(fresh, 'ceremony_day', d);
    dispatchDue(getRow(gid, c.id), clock(gid));
    pump(gid);
    return { success: true };
  }
  function setMentor(gid, id, memberId, actor) {
    const c = getRow(gid, id);
    if (!c) return err('candidate not found', 404);
    if (c.archived_at || !['candidate', 'done'].includes(c.status)) return err('the process is not running', 409);
    const m = memberRow(gid, memberId);
    if (!m || !m.active) return err('the mentor must be an active member of this group', 400);
    db.prepare('UPDATE candidates SET mentor_member_id = ?, updated_at = ? WHERE id = ?').run(m.id, iso(), c.id);
    const fresh = getRow(gid, c.id);
    event(fresh, actor, 'mentor', m.name);
    autoMarkInput(fresh, 'mentor', m.id);
    dispatchDue(fresh, clock(gid));
    pump(gid);
    return { success: true };
  }
  // The function of the new member (a step with the input "position"): recorded; a position without admin rights is also given to the member
  function setPosition(gid, id, stepId, code, actor) {
    const c = getRow(gid, id);
    const s = db.prepare('SELECT * FROM candidate_steps WHERE id = ? AND candidate_id = ?').get(Number(stepId), Number(id));
    if (!c || !s || s.input_type !== 'position') return err('step not found', 404);
    const pos = db.prepare('SELECT * FROM positions WHERE group_id = ? AND code = ?').get(gid, String(code || ''));
    if (!pos) return err('unknown position of this group', 400);
    if (pos.grants_admin) return err('a position with admin rights is given by an admin in the card of the member', 400);
    db.prepare('UPDATE candidate_steps SET value = ? WHERE id = ?').run(pos.code, s.id);
    if (c.member_id) db.prepare('INSERT OR IGNORE INTO member_positions (member_id, position_id, group_id, is_head) VALUES (?, ?, ?, 0)').run(c.member_id, pos.id, gid);
    event(c, actor, 'position', pos.code);
    if (!s.done_at) markStep(gid, c.id, s.id, { kind: 'auto' }, { force: true });
    return { success: true };
  }

  // ─── Marks ──────────────────────────────────────────────────────────────
  function markStep(gid, id, stepId, actor, { force = false } = {}) {
    const c = getRow(gid, id);
    const s = db.prepare('SELECT * FROM candidate_steps WHERE id = ? AND candidate_id = ?').get(Number(stepId), Number(id));
    if (!c || !s) return err('step not found', 404);
    if (c.archived_at) return err('the process is archived (view only)', 409);
    const kind = (actor && actor.kind) || 'system';
    if (!force) {
      if (s.resp_type === 'candidate' && !(kind === 'candidate' || isAdminActor(actor))) return err('this step is marked by the candidate', 403);
      if (s.resp_type !== 'candidate' && kind === 'candidate') return err('the candidate marks only his own steps', 403);
    }
    if (s.done_at) return { success: true, unchanged: true };
    const who = actorName(gid, actor);
    db.prepare("UPDATE candidate_steps SET done_at = ?, done_by = ?, done_by_kind = ?, unmarked_at = NULL, not_done = 0 WHERE id = ?").run(iso(), who, kind, s.id);
    event(c, actor, 'step_done', s.action.slice(0, 120));
    const text = messages.build(gid, 'admission_step_done', { step_action: s.action, candidate_name: c.name, done_by: who, checklist_link: checklistLink(c) });
    enqueueTo(c, coordinators(gid), 'step_done', text, s.id);
    maybeFinish(getRow(gid, c.id));
    pump(gid);
    return { success: true };
  }
  function unmarkStep(gid, id, stepId, actor) {
    if (!isAdminActor(actor)) return err('only an admin can remove a mark', 403);
    const c = getRow(gid, id);
    const s = db.prepare('SELECT * FROM candidate_steps WHERE id = ? AND candidate_id = ?').get(Number(stepId), Number(id));
    if (!c || !s) return err('step not found', 404);
    if (c.archived_at) return err('the process is archived (view only)', 409);
    db.prepare("UPDATE candidate_steps SET done_at = NULL, done_by = '', done_by_kind = '', unmarked_at = ? WHERE id = ?").run(iso(), s.id);
    event(c, actor, 'step_unmarked', s.action.slice(0, 120));
    return { success: true };
  }
  function setSubitem(gid, id, stepId, index, checked, actor) {
    const c = getRow(gid, id);
    const s = db.prepare('SELECT * FROM candidate_steps WHERE id = ? AND candidate_id = ?').get(Number(stepId), Number(id));
    if (!c || !s) return err('step not found', 404);
    if (c.archived_at) return err('the process is archived (view only)', 409);
    const kind = (actor && actor.kind) || 'system';
    if (s.resp_type === 'candidate' ? !(kind === 'candidate' || isAdminActor(actor)) : kind === 'candidate') return err('not your step', 403);
    const subs = json(s.subitems_json, []);
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= subs.length) return err('sub-item not found', 404);
    const done = new Set(json(s.subdone_json, []));
    if (checked) done.add(i); else { if (!isAdminActor(actor)) return err('only an admin can remove a mark', 403); done.delete(i); }
    db.prepare('UPDATE candidate_steps SET subdone_json = ? WHERE id = ?').run(JSON.stringify([...done].sort((a, b) => a - b)), s.id);
    return { success: true };
  }

  // ─── Joining ────────────────────────────────────────────────────────────
  function qualifyingGuests(c, date) {
    const rows = db.prepare("SELECT * FROM guests WHERE group_id = ? AND invited_by_candidate_id = ? AND meetingDate = ? AND guest_type != 'sub'").all(c.group_id, c.id, date);
    if (!rows.length) return [];
    const counts = computeVisitCounts(db.prepare('SELECT id, phone, meetingDate, attendance FROM guests WHERE group_id = ?').all(c.group_id), store.normalizePhone);
    // arrival: an explicit mark counts ('came' yes, 'no_show' no); without a mark a guest counts unless he cancelled (confirmed = -1)
    return rows.filter(g => g.attendance === 'came' || (g.attendance !== 'no_show' && g.confirmed !== -1))
      .filter(g => (counts.get(g.id) || {}).visitsAll === 1);
  }

  async function join(c0, actor, { manual = false } = {}) {
    const c = getRow(c0.group_id, c0.id);
    const gid = c.group_id;
    if (c.status === 'done') return err('already joined', 409);
    if (c.status !== 'candidate' || c.archived_at) return err('only a candidate can join', 409);
    const other = phoneOwner(gid, c.phone, c.id);
    if (other && other.kind === 'member') { event(c, null, 'join_failed', `phone belongs to ${other.name}`); return err(`phone belongs to the member "${other.name}"`, 409); }
    let memberId;
    try {
      db.transaction(() => {
        memberId = Number(store.insertMember({ name: c.name, profession: c.profession, profession_he: c.profession_he, name_he: c.name_he, phone: c.phone, birthday: c.birthday, groupId: gid }));
        db.prepare('UPDATE members SET email = ? WHERE id = ?').run(c.email || '', memberId);
        if (c.photo) store.updateMemberPhoto(memberId, c.photo);
        const socials = json(c.socials_json, []).filter(s => s.platform && s.url);
        if (c.whatsapp && !socials.some(s => s.platform === 'whatsapp')) socials.push({ platform: 'whatsapp', url: /^https?:/.test(c.whatsapp) ? c.whatsapp : `https://wa.me/${store.normalizePhone(c.whatsapp)}`, label: '' });
        if (socials.length) store.setMemberSocials(memberId, socials);
        db.prepare('UPDATE guests SET invited_by_member_id = ?, invitedBy = ? WHERE group_id = ? AND invited_by_candidate_id = ?').run(memberId, c.name, gid, c.id);
        db.prepare("UPDATE candidates SET status = 'done', member_id = ?, joined_at = ?, joined_manually = ?, updated_at = ? WHERE id = ?").run(memberId, iso(), manual ? 1 : 0, iso(), c.id);
      })();
    } catch (e) {
      event(c, null, 'join_failed', e.message);
      return err(`could not create the member: ${e.message}`, 409);
    }
    const fresh = getRow(gid, c.id);
    stopInvites(fresh);
    recomputeDue(fresh);
    event(fresh, actor, manual ? 'joined_manually' : 'joined', `member ${memberId}`);
    // the group password and the links of the new member
    try { await sendGroupPassword(gid, memberId); } catch (e) { log(`[Admission] group ${gid}: group password was not sent to the new member: ${e.message}`); }
    const links = json(fresh.links_json, []);
    const member = memberRow(gid, memberId);
    const welcome = messages.build(gid, 'admission_member_welcome', { member_name: fresh.name, member_first_name: firstName(fresh.name), links: links.map(l => `${l.title}: ${l.url}`).join('\n') });
    enqueue(gid, { candidateId: fresh.id, kind: 'member_welcome', name: member.name, phone: member.phone, text: welcome });
    dispatchDue(fresh, clock(gid));
    await pump(gid);
    return { success: true, memberId };
  }
  // an admin counts the joining by hand (an exception), journaled
  function manualJoin(gid, id, actor) {
    if (!isAdminActor(actor)) return Promise.resolve(err('only an admin can count the joining', 403));
    const c = getRow(gid, id);
    if (!c) return Promise.resolve(err('candidate not found', 404));
    return join(c, actor, { manual: true });
  }

  // The check the day after the ceremony day
  async function checkCeremony(c, k) {
    const gid = c.group_id;
    const n = qualifyingGuests(c, c.ceremony_date);
    const need = required(gid);
    db.prepare('UPDATE candidates SET ceremony_checked_for = ? WHERE id = ?').run(c.ceremony_date, c.id);      // checked once per ceremony day
    if (n.length >= need) return join(c, { kind: 'system' });
    event(c, null, 'ceremony_failed', `${n.length}/${need}`);
    const text = messages.build(gid, 'admission_ceremony_failed', { candidate_name: c.name, ceremony_date: disp(gid, c.ceremony_date), guests_count: String(n.length), required_guests: String(need), checklist_link: checklistLink(c) });
    enqueueTo(c, uniq([...holders(gid, 'chair'), ...staffOf(gid)]), 'ceremony_failed', text);
    await pump(gid);
    return { success: true, joined: false };
  }

  // ─── Sending the steps ──────────────────────────────────────────────────
  // Sends (puts into the outbox) every step of `c` whose time has come. `immediate`: the "on approval" moment itself (no waiting for the hour).
  function dispatchDue(c, k, immediate = false) {
    const gid = c.group_id;
    if (c.archived_at || !['candidate', 'done'].includes(c.status)) return;
    for (const s of stepsOf(c.id)) {
      if (s.sent_at) continue;
      const due = sendDateOf(c, s);
      if (!due) continue;                                                       // waits for the ceremony day / the joining
      const d = diffDays(k.date, due);
      if (d < 0 || (d === 0 && s.timing !== 'approval' && k.minutes < sendMinutes(gid))) continue;   // the steps after approval go at once, the dated ones at the send hour
      const resp = responsible(c, s);
      if (resp.waiting && s.resp_type === 'mentor') continue;                   // waits for the mentor
      const dueDate = dueOf(c, s);
      const row = { ...s, due_date: dueDate };
      if (s.done_at) { db.prepare('UPDATE candidate_steps SET sent_at = ?, sent_for = ?, due_date = ? WHERE id = ?').run(iso(), c.ceremony_date || '', dueDate, s.id); continue; }
      if (!resp.people.length && s.resp_type !== 'candidate') {
        // nobody is responsible: the admins and the admission coordinator know at once
        db.prepare('UPDATE candidate_steps SET sent_at = ?, sent_for = ?, due_date = ?, no_responsible = 1 WHERE id = ?').run(iso(), c.ceremony_date || '', dueDate, s.id);
        event(c, null, 'no_responsible', s.action.slice(0, 120));
        const text = messages.build(gid, 'admission_no_responsible', { step_action: s.action, candidate_name: c.name, checklist_link: checklistLink(c) });
        enqueueTo(c, staffOf(gid), 'no_responsible', text, s.id);
        continue;
      }
      db.prepare('UPDATE candidate_steps SET sent_at = ?, sent_for = ?, due_date = ? WHERE id = ?').run(iso(), c.ceremony_date || '', dueDate, s.id);
      if (s.message.trim()) enqueueTo(c, recipientsOf(c, s), 'step', p => stepText(c, row, p), s.id);
    }
  }

  function remind(c, k) {
    const gid = c.group_id;
    const atLeast = (due, n) => { const d = diffDays(k.date, due); return d > n || (d === n && k.minutes >= sendMinutes(gid)); };
    for (const s of stepsOf(c.id)) {
      if (!s.sent_at || s.done_at || s.no_responsible || !s.due_date) continue;
      if (!s.reminded_at && atLeast(s.due_date, 1)) {
        db.prepare('UPDATE candidate_steps SET reminded_at = ? WHERE id = ?').run(iso(), s.id);
        const text = messages.build(gid, 'admission_reminder', { step_action: s.action, candidate_name: c.name, deadline: disp(gid, s.due_date), checklist_link: checklistLink(c) });
        enqueueTo(c, responsible(c, s).people, 'reminder', p => (text && p.kind === 'candidate' ? text.replace(checklistLink(c), pageLink(c)) : text), s.id);
      }
      if (!s.escalated_at && atLeast(s.due_date, 2)) {
        db.prepare('UPDATE candidate_steps SET escalated_at = ? WHERE id = ?').run(iso(), s.id);
        event(c, null, 'escalated', s.action.slice(0, 120));
        const names = responsible(c, s).people.map(p => p.name).join(', ');
        const text = messages.build(gid, 'admission_escalation', { step_action: s.action, candidate_name: c.name, responsible_name: names, deadline: disp(gid, s.due_date), checklist_link: checklistLink(c) });
        enqueueTo(c, staffOf(gid), 'escalation', text, s.id);
      }
    }
  }

  function autoRules(c) {
    for (const s of stepsOf(c.id)) {
      if (s.auto_rule !== 'two_guests' || s.done_at || !c.ceremony_date) continue;
      if (qualifyingGuests(c, c.ceremony_date).length >= required(c.group_id)) markStep(c.group_id, c.id, s.id, { kind: 'auto' }, { force: true });
    }
  }

  // ─── Finish / archive ───────────────────────────────────────────────────
  function maybeFinish(c) {
    if (!c || c.status !== 'done' || c.archived_at) return false;
    const list = stepsOf(c.id);
    if (list.length && list.every(s => s.done_at)) { db.prepare('UPDATE candidates SET finished_at = ? WHERE id = ?').run(iso(), c.id); archive(c, 'completed'); event(c, null, 'archived', 'all steps marked'); return true; }
    return false;
  }
  function autoArchive(c, k) {
    if (c.status !== 'done' || c.archived_at || !c.joined_at) return;
    if (maybeFinish(c)) return;
    const since = c.restored_at && c.restored_at > c.joined_at ? c.restored_at : c.joined_at;
    if (diffDays(k.date, isoDate(since, tz(c.group_id))) >= AUTO_ARCHIVE_DAYS) {
      db.prepare('UPDATE candidate_steps SET not_done = 1 WHERE candidate_id = ? AND done_at IS NULL').run(c.id);
      db.prepare('UPDATE candidates SET finished_at = ? WHERE id = ?').run(iso(), c.id);
      archive(c, 'auto30');
      event(c, null, 'archived', `${AUTO_ARCHIVE_DAYS} days after joining`);
    }
  }

  // ─── The tick of a group (called by the group scheduler every ~30 s; idempotent) ───
  async function tick(g, at = now()) {
    const gid = g.id;
    const k = clock(gid, at);
    registerMeetings(gid, at);
    for (const { id } of db.prepare("SELECT id FROM candidates WHERE group_id = ? AND status = 'link_sent' AND archived_at IS NULL AND not_applied_notice_at IS NULL").all(gid)) notApplied(getRow(gid, id), at);
    const live = db.prepare("SELECT id FROM candidates WHERE group_id = ? AND status IN ('candidate', 'done') AND archived_at IS NULL").all(gid);
    for (const { id } of live) {
      let c = getRow(gid, id);
      if (c.status === 'candidate' && c.ceremony_date && c.ceremony_checked_for !== c.ceremony_date) {
        const d = diffDays(k.date, c.ceremony_date);
        if (d >= 2 || (d === 1 && k.minutes >= sendMinutes(gid))) { await checkCeremony(c, k); c = getRow(gid, id); }
      }
      if (c.archived_at) continue;
      autoRules(c);
      c = getRow(gid, id);
      dispatchDue(c, k);
      remind(c, k);
      autoArchive(getRow(gid, id), k);
    }
    await pump(gid);
  }

  // ─── Migration: a member who joined in the last month gets a process by hand ─────
  function startForMember(gid, memberId, actor) {
    if (!isAdminActor(actor)) return err('only an admin can start a process', 403);
    const m = db.prepare('SELECT * FROM members WHERE id = ? AND group_id = ? AND active = 1').get(Number(memberId), gid);
    if (!m) return err('member not found', 404);
    if (db.prepare('SELECT 1 FROM candidates WHERE group_id = ? AND member_id = ?').get(gid, m.id)) return err('this member already has a process', 409);
    if (now().getTime() - new Date(m.createdAt).getTime() > 31 * DAY) return err('only a member who joined during the last month', 400, { code_name: 'too_old' });
    checklist.ensureTemplate(gid);
    const id = Number(db.prepare(`INSERT INTO candidates (group_id, status, name, name_he, phone, profession, profession_he, email, member_id, created_at, accepted_at, joined_at, joined_manually, updated_at)
      VALUES (?, 'done', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(gid, m.name, m.name_he || '', m.phone, m.profession || '', m.profession_he || '', m.email || '', m.id, iso(), iso(), iso(), iso()).lastInsertRowid);
    const c = getRow(gid, id);
    snapshot(c);
    // the past stages are not sent again: every step is "already sent", the admin marks what is done
    db.prepare('UPDATE candidate_steps SET sent_at = ?, sent_for = ? WHERE candidate_id = ?').run(iso(), 'migrated', c.id);
    event(c, actor, 'started_for_member', `member ${m.id}`);
    return { success: true, id };
  }

  // ─── Reading for the screens ────────────────────────────────────────────
  function stepOut(c, s) {
    const resp = responsible(c, s);
    const k = clock(c.group_id);
    return { id: s.id, stage_title: s.stage_title, stage_order: s.stage_order, sort_order: s.sort_order, action: s.action, subitems: json(s.subitems_json, []), subdone: json(s.subdone_json, []),
      resp_type: s.resp_type, resp_ref: s.resp_ref, responsible: resp.people.map(p => p.name), waiting_mentor: !!resp.waiting, timing: s.timing, send_days: s.send_days, due_days: s.due_days,
      input_type: s.input_type, input_default: s.input_default, auto_rule: s.auto_rule, value: s.value, due_date: s.due_date, sent_at: s.sent_at, no_responsible: !!s.no_responsible,
      done_at: s.done_at, done_by: s.done_by, not_done: !!s.not_done, reminded_at: s.reminded_at, escalated_at: s.escalated_at,
      overdue: !!(s.due_date && !s.done_at && !s.not_done && diffDays(k.date, s.due_date) > 0), mine: s.resp_type === 'candidate' };
  }
  function summary(c) {
    const list = stepsOf(c.id);
    const k = clock(c.group_id);
    const firstOpen = list.find(s => !s.done_at && !s.not_done);
    const mentor = memberRow(c.group_id, c.mentor_member_id);
    return { id: c.id, status: c.status, name: c.name, phone: c.phone, profession: c.profession, ceremony_date: c.ceremony_date, mentor_member_id: c.mentor_member_id, mentor_name: mentor ? mentor.name : '',
      stage: firstOpen ? firstOpen.stage_title : '', done: list.filter(s => s.done_at).length, total: list.length,
      overdue: list.filter(s => s.due_date && !s.done_at && !s.not_done && diffDays(k.date, s.due_date) > 0).length,
      member_id: c.member_id, stop_reason: c.stop_reason, archive_reason: c.archive_reason, sent_by_kind: c.sent_by_kind, sent_by_name: c.sent_by_name, link_sent_at: c.link_sent_at, applied_at: c.applied_at, review_at: c.review_at, rejected_at: c.rejected_at, stopped_at: c.stopped_at, created_at: c.created_at, accepted_at: c.accepted_at, joined_at: c.joined_at, archived_at: c.archived_at, joined_manually: !!c.joined_manually };
  }
  function list(gid, { archive: arch = false } = {}) {
    return db.prepare(`SELECT * FROM candidates WHERE group_id = ? AND archived_at IS ${arch ? 'NOT' : ''} NULL ORDER BY ${arch ? 'archived_at' : 'created_at'} DESC, id DESC`).all(gid).map(summary);
  }
  function detail(gid, id) {
    const c = getRow(gid, id);
    if (!c) return null;
    const guests = db.prepare('SELECT id, name, phone, meetingDate, confirmed, attendance, candidate_id FROM guests WHERE group_id = ? AND (invited_by_candidate_id = ? OR candidate_id = ?) ORDER BY id').all(gid, c.id, c.id);
    return { ...summary(c), email: c.email, name_he: c.name_he, profession_he: c.profession_he, birthday: c.birthday, whatsapp: c.whatsapp, socials: json(c.socials_json, []),
      plaque_name: c.plaque_name, plaque_profession: c.plaque_profession, referrers: c.referrers, profile_saved: !!c.profile_saved_at,
      photo: c.photo ? `/uploads/${c.photo}` : null, logo: c.logo ? `/uploads/${c.logo}` : null, consent: !!c.consent_at,
      page_link: pageLink(c), guest_link: guestLink(c), required_guests: required(gid), meeting_days: meetingDays(gid),
      steps: stepsOf(c.id).map(s => stepOut(c, s)),
      events: db.prepare('SELECT at, actor, kind, text FROM candidate_events WHERE candidate_id = ? ORDER BY id').all(c.id),
      messages: db.prepare('SELECT id, kind, to_name, status, created_at, sent_at, text, error FROM admission_outbox WHERE candidate_id = ? ORDER BY id').all(c.id),
      guests: guests.map(g => ({ ...g, own: g.candidate_id === c.id })), links: json(c.links_json, []) };
  }

  // ─── The personal page of the candidate (public, by the token) ───────────
  function byToken(t) {
    const s = String(t || '');
    if (s.length < 20) return null;
    const c = db.prepare('SELECT * FROM candidates WHERE page_token = ?').get(s);
    return c && PAGE_STATUSES.includes(c.status) && !c.archived_at ? c : null;     // valid while the process runs
  }
  function pageData(c) {
    const g = group(c.group_id) || {};
    const mentor = memberRow(c.group_id, c.mentor_member_id);
    const list = stepsOf(c.id);
    return { name: c.name, name_he: c.name_he, phone: c.phone, plaque_name: c.plaque_name, plaque_profession: c.plaque_profession, referrers: c.referrers, profile_saved: !!c.profile_saved_at,
      can_mark_applied: c.status === 'link_sent', application_url: applicationUrl(c.group_id), accepted: ['candidate', 'done'].includes(c.status), profession: c.profession, profession_he: c.profession_he, email: c.email, birthday: c.birthday, whatsapp: c.whatsapp, socials: json(c.socials_json, []),
      photo: c.photo ? `/uploads/${c.photo}` : null, logo: c.logo ? `/uploads/${c.logo}` : null, status: c.status,
      group: { name: g.name, slug: g.slug, language: g.default_language || 'ru' }, ceremony_date: c.ceremony_date, ceremony_display: disp(c.group_id, c.ceremony_date), mentor_name: mentor ? mentor.name : '',
      guest_link: guestLink(c), links: json(c.links_json, []), done: list.filter(s => s.done_at).length, total: list.length,
      steps: list.map(s => ({ id: s.id, stage_title: s.stage_title, stage_order: s.stage_order, action: s.action, subitems: json(s.subitems_json, []), subdone: json(s.subdone_json, []),
        responsible: s.resp_type === 'candidate' ? [] : responsible(c, s).people.map(p => p.name), mine: s.resp_type === 'candidate', done: !!s.done_at, due_date: s.due_date })) };
  }
  const candidateActor = c => ({ kind: 'candidate', name: c.name });
  function byGuestCode(code) {
    const s = String(code || '');
    if (s.length < 8) return null;
    const c = db.prepare('SELECT * FROM candidates WHERE guest_code = ?').get(s);
    return c && c.status === 'candidate' && !c.archived_at ? c : null;
  }

  // ─── Test message of a row ("send to myself") ───────────────────────────
  function previewText(gid, message, candidateId = null) {
    const c = candidateId ? getRow(gid, candidateId) : null;
    const sys = require('./messageDefaults').systemFor(lang(gid));
    const fake = c || { id: 0, group_id: gid, name: sys.sampleGuest, phone: '0501234567', ceremony_date: nextMeeting(gid), page_token: 'EXAMPLETOKENEXAMPLETOKEN', mentor_member_id: null };
    const vars = { ...stepVars(fake, { action: '…', due_date: addDays(clock(gid).date, 2) }, null), mentor_name: sys.sampleMember, checklist_link: checklistLink(fake) };
    return render(String(message || ''), vars, { meetingType: meetingType(gid) });
  }
  function sendTest(gid, memberId, message) {
    const m = memberRow(gid, memberId);
    if (!m || !m.phone) return err('your card has no phone: sign in with a personal password to send a test', 400);
    const text = `${require('./messageDefaults').systemFor(lang(gid)).test}\n\n${previewText(gid, message)}`;
    enqueue(gid, { kind: 'test', name: m.name, phone: m.phone, text });
    pump(gid);
    return { success: true };
  }

  return { sendLink: send_, suggest, applicationUrl, setApplicationUrl, consentFor, markApplied, startReview, notApplied, accept, reject, stop, restore, updateProfile, setPhoto, setCeremonyDate, setMentor, setPosition, markStep, unmarkStep, setSubitem, manualJoin, startForMember,
    tick, registerMeetings, qualifyingGuests, meetingDays, nextMeeting, list, detail, byToken, pageData, candidateActor, byGuestCode, previewText, sendTest, pump, enqueue,
    getRow, stepsOf, join, checkCeremony, clock, required, pageLink, checklistLink, guestLink, holders, adminMembers, coordinators, phoneOwner };
}

module.exports = { createAdmission, AUTO_ARCHIVE_DAYS, PAGE_STATUSES };
