'use strict';

// Message templates of a group (task 19): rendering, checking, storage. No message text lives here: the standard texts are in
// services/messageDefaults.js, the texts of a group in the table message_templates (edited by the group admin).

const defaults = require('./messageDefaults');

// ─── Rendering: the ONE function that applies the rules of the template language ───────────────────────────────
//
//  {name}           placeholder. A line that contains an EMPTY placeholder is removed whole (e.g. the payment link line).
//  [[ ... ]]        optional section: kept only if every placeholder inside is non-empty and the result is not blank.
//                   Sections may be nested; the innermost is resolved first.
//  [[zoom: ... ]]   kept only for a Zoom meeting (it replaces the address and the navigator);  [[offline: ... ]] only for an
//                   in-person meeting (default when the group has no type).
// If lines were removed, three or more line breaks in a row collapse to two (no holes in the text).

const ESC = { '{': '', '}': '', '[': '', ']': '' };
const UNESC = Object.fromEntries(Object.entries(ESC).map(([k, v]) => [v, k]));
const esc = s => String(s).replace(/[{}[\]]/g, c => ESC[c]);       // a value may contain braces or brackets: never re-read as syntax
const unesc = s => s.replace(/[-]/g, c => UNESC[c]);

function render(body, vars = {}, { meetingType } = {}) {
  const known = n => Object.prototype.hasOwnProperty.call(vars, n);
  const val = n => (vars[n] === undefined || vars[n] === null ? '' : String(vars[n]));
  let text = String(body ?? '');
  for (let guard = 0; guard < 500; guard++) {
    const m = /\[\[([^[\]]*)\]\]/.exec(text);
    if (!m) break;
    let inner = m[1]; let keep = true;
    const tag = /^(zoom|offline):/.exec(inner);
    if (tag) { inner = inner.slice(tag[0].length); if (tag[1] !== (meetingType || 'offline')) keep = false; }
    if (keep) for (const p of inner.matchAll(/\{([a-z_]+)\}/g)) if (known(p[1]) && val(p[1]) === '') { keep = false; break; }
    let out = '';
    if (keep) { out = inner.replace(/\{([a-z_]+)\}/g, (x, n) => (known(n) ? esc(val(n)) : x)); if (!out.trim()) out = ''; }
    text = text.slice(0, m.index) + out + text.slice(m.index + m[0].length);
  }
  let dropped = false;
  const lines = [];
  for (const line of text.split('\n')) {
    let drop = false;
    const r = line.replace(/\{([a-z_]+)\}/g, (x, n) => { if (!known(n)) return x; const v = val(n); if (v === '') drop = true; return esc(v); });
    if (drop) dropped = true; else lines.push(r);
  }
  let out = lines.join('\n');
  if (dropped) out = out.replace(/\n{3,}/g, '\n\n');
  return unesc(out);
}

// Checks a template before saving. -> null | { code, placeholder?, message }
function validate(key, body, meta = defaults.KEYS[key]) {
  if (!meta) return { code: 'unknown_key', message: `unknown message: ${key}` };
  const text = String(body ?? '');
  if (!text.trim()) return { code: 'empty', message: 'the text cannot be empty' };
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    if (!meta.vars.includes(m[1])) return { code: 'unknown_placeholder', placeholder: m[1], message: `unknown placeholder {${m[1]}}` };
  }
  for (const r of meta.required || []) {
    if (!text.includes(`{${r}}`)) return { code: 'missing_required', placeholder: r, message: `the message must contain {${r}}` };
  }
  let left = text;
  for (let guard = 0; guard < 500; guard++) { const m = /\[\[([^[\]]*)\]\]/.exec(left); if (!m) break; left = left.slice(0, m.index) + left.slice(m.index + m[0].length); }
  if (left.includes('[[') || left.includes(']]')) return { code: 'brackets', message: 'unbalanced [[ ]] sections' };
  return null;
}

// ─── Data of a message ───────────────────────────────────────────────────────────────────────────────────────

const WEEKDAYS_RU = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// "DD/MM/YY" -> { meeting_date, meeting_weekday } in the language of the group
function dateParts(language, ddmmyy) {
  const p = String(ddmmyy || '').split('/').map(Number);
  if (!(p.length >= 2 && p[0] && p[1])) return { meeting_date: String(ddmmyy || ''), meeting_weekday: '' };
  const y = p[2] ? 2000 + p[2] : new Date().getFullYear();
  const d = new Date(Date.UTC(y, p[1] - 1, p[0]));
  if (language === 'he' || language === 'en') {
    const loc = language === 'he' ? 'he-IL' : 'en-GB';
    return {
      meeting_date: new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d),
      meeting_weekday: new Intl.DateTimeFormat(loc, { weekday: 'long', timeZone: 'UTC' }).format(d),
    };
  }
  return { meeting_date: `${p[0]} ${MONTHS_RU[p[1] - 1]} ${y}`, meeting_weekday: WEEKDAYS_RU[d.getUTCDay()] };
}
const firstName = full => { if (!full) return 'Гость'; return String(full).trim().split(' ')[0]; };

// ─── Storage ─────────────────────────────────────────────────────────────────────────────────────────────────

// Copies the standard texts of the group's language into message_templates (only the missing keys) and the default schedule.
function seedGroup(db, groupId, language) {
  const set = defaults.setFor(language);
  const now = new Date().toISOString();
  const ins = db.prepare('INSERT OR IGNORE INTO message_templates (group_id, key, body, enabled, updated_at) VALUES (?, ?, ?, 1, ?)');
  const sch = db.prepare('INSERT OR IGNORE INTO group_schedule (group_id, job_key, enabled, kind, days_before, time, after_minutes, updated_at) VALUES (?, ?, 1, ?, ?, ?, NULL, ?)');
  db.transaction(() => {
    for (const key of Object.keys(defaults.KEYS)) ins.run(groupId, key, set[key], now);
    for (const [job, s] of Object.entries(defaults.SCHEDULE)) sch.run(groupId, job, s.kind, s.days_before ?? null, s.time, now);
  })();
}

function createMessages({ db, groups, publicBase = 'https://bnisynergy.biz', nextMeetingDate = () => null }) {
  const row = (gid, key) => db.prepare('SELECT * FROM message_templates WHERE group_id = ? AND key = ?').get(gid, key) || null;
  const group = gid => groups.getGroup(gid);
  const lang = gid => (group(gid) || {}).default_language || 'ru';

  const link = (gid, p, extra = '') => {
    const g = group(gid);
    return `${publicBase}${p}?${extra ? extra + '&' : ''}group=${encodeURIComponent(g ? g.slug : '')}`;
  };

  // The data of the group itself (always the same for all its messages) + the meeting
  function groupVars(gid, meetingDate) {
    const g = group(gid) || {};
    const t = g.meeting_time ? String(g.meeting_time).replace(/^0/, '') : '';
    return {
      group_name: g.name || 'BNI', address: g.address || '', waze_url: g.waze_url || '', zoom_url: g.zoom_url || '',
      payment_url: g.payment_url || '', payment_amount: g.payment_amount ? String(g.payment_amount) : '', facebook_url: g.facebook_url || '',
      meeting_time: t, ...dateParts(lang(gid), meetingDate),
    };
  }
  const guestVars = guest => ({ guest_name: (guest && guest.name) || '', guest_first_name: firstName(guest && guest.name) });

  // Text of the message for the group, or null when the group switched it off. `extra` = the data of this very message.
  function build(gid, key, extra = {}) {
    if (!defaults.KEYS[key]) throw new Error(`unknown message key: ${key}`);
    let r = row(gid, key);
    if (!r) { seedGroup(db, gid, lang(gid)); r = row(gid, key); }
    if (!r || !r.enabled) return null;
    const vars = { ...groupVars(gid, extra.meetingDate), ...extra };
    return render(r.body, vars, { meetingType: (group(gid) || {}).meeting_type });
  }
  // One of the enabled variants of a family ('voting' | 'contacts'), picked at random; null when all are off.
  function buildVariant(gid, family, extra = {}, pick = a => a[Math.floor(Math.random() * a.length)]) {
    const keys = Object.keys(defaults.KEYS).filter(k => defaults.KEYS[k].variantOf === family);
    const on = keys.filter(k => { const r = row(gid, k); return r ? r.enabled : true; });
    if (!on.length) return null;
    return build(gid, pick(on), extra);
  }

  const hasVariant = (gid, family) => Object.keys(defaults.KEYS).some(k => defaults.KEYS[k].variantOf === family && isEnabled(gid, k));
  const isEnabled = (gid, key) => { const r = row(gid, key); return r ? !!r.enabled : true; };

  function list(gid) {
    seedGroup(db, gid, lang(gid));
    const rows = db.prepare(`SELECT t.key, t.enabled, t.updated_at, t.updated_by_member_id, m.name AS updated_by
      FROM message_templates t LEFT JOIN members m ON m.id = t.updated_by_member_id WHERE t.group_id = ?`).all(gid);
    const byKey = Object.fromEntries(rows.map(r => [r.key, r]));
    return Object.keys(defaults.KEYS).map(key => ({
      key, to: defaults.KEYS[key].to, variantOf: defaults.KEYS[key].variantOf || null, locked: !!defaults.KEYS[key].locked,
      enabled: byKey[key] ? !!byKey[key].enabled : true, updated_at: byKey[key] ? byKey[key].updated_at : null, updated_by: byKey[key] ? byKey[key].updated_by : null,
    }));
  }

  function save(gid, key, { body, enabled }, memberId = null) {
    const meta = defaults.KEYS[key];
    if (!meta) return { error: 'unknown message', code: 404 };
    seedGroup(db, gid, lang(gid));
    const cur = row(gid, key);
    const nextBody = body === undefined ? cur.body : String(body);
    if (body !== undefined) { const bad = validate(key, nextBody); if (bad) return { error: bad.message, problem: bad, code: 400 }; }
    let nextEnabled = enabled === undefined ? cur.enabled : (enabled ? 1 : 0);
    if (meta.locked && !nextEnabled) return { error: 'this message cannot be switched off', code: 400 };
    db.prepare('UPDATE message_templates SET body = ?, enabled = ?, updated_at = ?, updated_by_member_id = ? WHERE group_id = ? AND key = ?')
      .run(nextBody, nextEnabled, new Date().toISOString(), memberId, gid, key);
    return { success: true };
  }
  function reset(gid, key, memberId = null) {
    if (!defaults.KEYS[key]) return { error: 'unknown message', code: 404 };
    seedGroup(db, gid, lang(gid));
    db.prepare('UPDATE message_templates SET body = ?, updated_at = ?, updated_by_member_id = ? WHERE group_id = ? AND key = ?')
      .run(defaults.defaultBody(lang(gid), key), new Date().toISOString(), memberId, gid, key);
    return { success: true, body: defaults.defaultBody(lang(gid), key) };
  }
  const detail = (gid, key) => {
    const meta = defaults.KEYS[key];
    if (!meta) return null;
    seedGroup(db, gid, lang(gid));
    const r = row(gid, key);
    return { key, to: meta.to, vars: meta.vars, required: meta.required || [], locked: !!meta.locked, body: r.body, enabled: !!r.enabled,
      default_body: defaults.defaultBody(lang(gid), key), updated_at: r.updated_at };
  };

  // The group's own message (services/customMessages.js): for one guest, and its preview on the example data
  // A candidate (a guest row with candidate_id, task 20) gets only the messages of CANDIDATE_GUEST_ALLOWED: every other guest message is null (= not sent)
  const guestAllowed = (guest, key) => !(guest && guest.candidate_id) || defaults.CANDIDATE_GUEST_ALLOWED.includes(key);
  const custom = (gid, body, guest, meetingDate) => !guestAllowed(guest, 'custom') ? null :
    render(body, { ...groupVars(gid, meetingDate), ...guestVars(guest) }, { meetingType: (group(gid) || {}).meeting_type });
  function customPreview(gid, body) {
    const bad = validate('custom', body, defaults.CUSTOM);
    if (bad) return { error: bad.message, problem: bad, code: 400 };
    return { text: custom(gid, body, { name: defaults.systemFor(lang(gid)).sampleGuest }, nextMeetingDate(gid) || '') };
  }

  // The data of an example: the nearest meeting of the group and a sample guest/member (labels from the defaults file)
  function sampleVars(gid, key) {
    const sys = defaults.systemFor(lang(gid));
    const meetingDate = nextMeetingDate(gid) || '';
    const meta = defaults.KEYS[key] || { vars: [] };
    const v = {
      ...groupVars(gid, meetingDate), ...guestVars({ name: sys.sampleGuest }),
      inviter_name: sys.sampleInviter, member_name: sys.sampleMember, member_first_name: firstName(sys.sampleMember),
      speaker: sys.sampleSpeaker, unconfirmed_list: sys.sampleList.map((x, i) => `${i + 1}. ${x}`).join('\n'), unconfirmed_count: String(sys.sampleList.length),
      contacts: sys.sampleList.join('\n'), password: 'AB123456',
      form_link: link(gid, '/guest'), confirm_link: link(gid, '/confirm', 'id=sample'), catalog_link: link(gid, '/members-catalog'),
      vote_link: link(gid, '/voting'), login_link: link(gid, '/login').replace('?group=', '?group='),
    };
    return Object.fromEntries(Object.entries(v).filter(([k]) => meta.vars.includes(k)));
  }
  // Preview of `body` (or of the saved text) on the example data; the checks of save() apply first.
  function preview(gid, key, body) {
    const meta = defaults.KEYS[key];
    if (!meta) return { error: 'unknown message', code: 404 };
    const r = row(gid, key) || {};
    const text = body === undefined ? r.body : String(body);
    const bad = validate(key, text);
    if (bad) return { error: bad.message, problem: bad, code: 400 };
    return { text: render(text, sampleVars(gid, key), { meetingType: (group(gid) || {}).meeting_type }) };
  }
  // The test message to the admin: the marker "TEST" in front, the real send is done by the caller.
  const testText = (gid, key, body) => {
    const p = preview(gid, key, body);
    return p.error ? p : { text: `${defaults.systemFor(lang(gid)).test}\n\n${p.text}` };
  };

  // ─── The messages of the system: what data each one takes (every send in the code goes through one of these) ───
  const speakerOf = presenter => (presenter && presenter.member_name ? `${presenter.member_name}${presenter.member_profession ? ' — ' + presenter.member_profession : ''}` : '');
  const registration = (gid, { guestName, isSub, meetingDate, presenter }) =>
    build(gid, isSub ? 'guest_registration_sub' : 'guest_registration', { ...guestVars({ name: guestName }), meetingDate, speaker: speakerOf(presenter) });
  const confirmation = (gid, guest, meetingDate) => !guestAllowed(guest, 'confirmation') ? null :
    build(gid, 'confirmation', { ...guestVars(guest), meetingDate, confirm_link: `${publicBase}/confirm?id=${guest.id}&group=${encodeURIComponent((group(gid) || {}).slug || '')}` });
  const mailNotice = (gid, { memberName, guestName, meetingDate }) =>
    build(gid, 'mail_notice', { inviter_name: memberName || '', guest_name: guestName || '—', meetingDate });
  const mailInvite = (gid, { name, meetingDate, token }) =>
    build(gid, 'mail_invite', { guest_name: name || '', guest_first_name: name ? firstName(name) : '', meetingDate,
      form_link: `${publicBase}/guest?group=${encodeURIComponent((group(gid) || {}).slug || '')}${token ? '&p=' + token : ''}` });
  const guide = (gid, guest) => (guestAllowed(guest, 'guest_guide') ? build(gid, 'guest_guide', guestVars(guest)) : null);
  const votingOpenGuest = gid => build(gid, 'voting_open_guest', { vote_link: link(gid, '/voting') });
  const votingOpenGroup = gid => build(gid, 'voting_open_group', { vote_link: link(gid, '/voting') });
  const votingBroadcast = (gid, guest, voteLink) => !guestAllowed(guest, 'voting') ? null : buildVariant(gid, 'voting', { ...guestVars(guest), vote_link: voteLink });
  const contactsBroadcast = (gid, guest, contacts) => !guestAllowed(guest, 'contacts') ? null : buildVariant(gid, 'contacts', { ...guestVars({ name: ((guest && guest.name) || '').split(' ')[0] }), contacts });
  const catalog = (gid, guest) => !guestAllowed(guest, 'catalog') ? null : build(gid, 'catalog', { ...guestVars(guest), catalog_link: link(gid, '/members-catalog') });
  const unconfirmed = (gid, round, { meetingDate, guests }) => build(gid, `unconfirmed_list_${round}`, {
    meetingDate, unconfirmed_count: String(guests.length), unconfirmed_list: guests.map((g, i) => `${i + 1}. ${g.name} — ${g.phone}`).join('\n') });
  const birthday = (gid, member) => build(gid, 'birthday', { member_name: member.name, member_first_name: member.name.split(' ')[0] });
  // key: password_new | password_forgot
  const password = (gid, key, member, pw) => build(gid, key, {
    member_name: lang(gid) === 'he' && member.name_he ? member.name_he : member.name, member_first_name: member.name.split(' ')[0],
    password: pw, login_link: link(gid, '/login') });

  const candidatePayment = (gid, guest, meetingDate) => build(gid, 'candidate_payment', { ...guestVars(guest), meetingDate });
  return { candidatePayment, guestAllowed, registration, confirmation, mailNotice, mailInvite, guide, votingOpenGuest, votingOpenGroup, votingBroadcast, contactsBroadcast, catalog, unconfirmed, birthday, password,
    build, buildVariant, custom, customPreview, isEnabled, hasVariant, list, save, reset, detail, preview, testText, groupVars, guestVars, link, sampleVars, seed: gid => seedGroup(db, gid, lang(gid)) };
}

module.exports = { render, validate, dateParts, firstName, seedGroup, createMessages };
