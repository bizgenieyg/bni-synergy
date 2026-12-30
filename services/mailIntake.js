'use strict';

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const { simpleParser } = require('mailparser');
const cheerio = require('cheerio');
const { dkimVerify } = require('mailauth');
const { resolveGroup } = require('./mailGroup');

const BNI_FROM        = 'bni.notifications@bniconnectglobal.com';
const BNI_DKIM_DOMAIN = 'bniconnectglobal.com';
const BNI_SUBJECT     = 'הודעה על רישום אורח';

const PHONE_RE = /(?<!\d)(?:\+?972|0)[\s-]?5\d[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g;
const INVISIBLE = /[​-‏‪-‮⁠-⁩﻿]/g;
const NIQQUD    = /[֑-ׇ]/g;
const QUOTES    = /["'`´“”„‟‘’‚‛״׳]/g;
const TITLES    = new Set(['דר', 'עוד', 'רוח', 'פרופ']);

function cleanText(s) {
  return String(s || '').replace(INVISIBLE, '').replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeHebName(s) {
  const tokens = cleanText(s).replace(NIQQUD, '').split(' ').filter(Boolean);
  while (tokens.length > 1 && TITLES.has(tokens[0].replace(QUOTES, ''))) tokens.shift();
  return tokens.join(' ').replace(QUOTES, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function matchInviter(rawName, members) {
  const key = normalizeHebName(rawName);
  if (!key) return null;
  const hits = members.filter(m => normalizeHebName(m.name_he) === key);
  return hits.length === 1 ? hits[0] : null;
}

function toMeetingDate(d, m, y) {
  const day = Number(d), mon = Number(m), year = Number(y);
  const dt = new Date(Date.UTC(year, mon - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== mon - 1 || dt.getUTCDate() !== day) return null;
  return `${String(day).padStart(2, '0')}/${String(mon).padStart(2, '0')}/${String(year).slice(2)}`;
}

function parseBniHtml(html) {
  const $ = cheerio.load(html);
  const rows = [];
  $('tr').each((_, tr) => {
    const cells = $(tr).children('td,th').toArray();
    if (cells.length < 2) return;
    if (cells.some(c => $(c).find('table').length)) return;
    const label = cleanText($(cells[0]).text()).replace(/[:：]\s*$/, '').replace(QUOTES, '');
    const value = cleanText($(cells[1]).text());
    if (label) rows.push([label, value]);
  });
  const find = test => (rows.find(([k]) => test(k)) || [, ''])[1];

  const bodyText = cleanText($('body').text() || $.root().text());
  const dates = [];
  for (const m of bodyText.matchAll(/בתאריך\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/g)) {
    const d = toMeetingDate(m[1], m[2], m[3]);
    if (d && !dates.includes(d)) dates.push(d);
  }

  // "<guest> will attend the meeting of group <NAME> on <date>": the only place where the letter names the group
  const gm = /קבוצת\s+(.+?)\s+בתאריך/.exec(bodyText);

  return {
    groupName:   gm ? cleanText(gm[1]) : '',
    name:        find(k => k === 'שם'),
    company:     find(k => k === 'חברה'),
    profession:  find(k => k.startsWith('מקצוע')),
    phones:      find(k => k.startsWith('מספרי טלפון') || k === 'טלפון'),
    email:       find(k => k.startsWith('כתובת דואל') || k.startsWith('דואל')),
    invitedBy:   find(k => k.startsWith('הוזמן על ידי')),
    type:        find(k => k.startsWith('סוג אורח')),
    meetingDates: dates,
  };
}

function domainOk(d) {
  d = String(d || '').toLowerCase();
  return d === BNI_DKIM_DOMAIN || d.endsWith('.' + BNI_DKIM_DOMAIN);
}

async function classify(raw, parsed, { resolver } = {}) {
  const from = (parsed.from && parsed.from.value && parsed.from.value[0] && parsed.from.value[0].address || '').toLowerCase();
  if (from !== BNI_FROM) return { kind: 'other' };
  const subject = cleanText(parsed.subject);
  if (subject !== BNI_SUBJECT) return { kind: 'rejected', reason: `subject mismatch: "${subject}"` };
  let res;
  try {
    res = await dkimVerify(raw, resolver ? { resolver } : {});
  } catch (err) {
    return { kind: 'rejected', reason: `dkim error: ${err.message}` };
  }
  const results = res.results || [];
  const ok = results.some(r => r.status && r.status.result === 'pass' && r.status.aligned !== false && domainOk(r.signingDomain));
  if (!ok) {
    const summary = results.map(r => `${r.signingDomain}:${r.status && r.status.result}`).join(', ') || 'no signatures';
    return { kind: 'rejected', reason: `dkim not passed (${summary})` };
  }
  return { kind: 'bni' };
}

function mailDir() {
  return process.env.MAIL_INTAKE_DIR || '/var/mail-intake';
}

function saveRaw(raw, { rejected = false } = {}) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(mailDir(), ...(rejected ? ['rejected', day] : [day]));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.eml`);
    fs.writeFileSync(file, raw, { mode: 0o600 });
    return file;
  } catch (err) {
    console.error('[MailIntake] failed to save .eml:', err.message);
    return '';
  }
}

function logOtherMail(parsed) {
  const from = parsed.from && parsed.from.text || '';
  console.log(`[MailIntake] other mail: subject="${cleanText(parsed.subject)}" from="${from}"`);
  const text = parsed.text || (parsed.html ? cheerio.load(parsed.html).root().text() : '');
  const lines = String(text).split(/\r?\n/).map(cleanText).filter(l =>
    l && (/https?:\/\//i.test(l) || /\b\d{5,}\b/.test(l) || /confirm|verif|forward|код|подтвержд/i.test(l)));
  for (const l of lines.slice(0, 20)) console.log(`[MailIntake]   ${l.slice(0, 500)}`);
}

const ISRAEL_PHONE_RE = /(?<!\d)(?:\+?972[\s-]?|0)(?:5\d|7\d|[2-489])[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g;

function normalizeIsraelPhone(raw, db) {
  const n = db.normalizePhone(raw);
  if (/^972\d{9}$/.test(n)) return n;
  let d = String(raw).replace(/\D/g, '');
  if (d.startsWith('972')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return d.length === 8 ? '972' + d : '';   // landline: 0X + 7 digits
}

// All Israeli numbers of the letter; a mobile 05x wins, otherwise the first one found
function pickPhone(text, db) {
  const all = (String(text).match(ISRAEL_PHONE_RE) || []).map(r => normalizeIsraelPhone(r, db)).filter(Boolean);
  return { phone: all.find(p => /^9725\d{8}$/.test(p)) || all[0] || '', all };
}

function maskPhone(p) {
  return p && p.length > 7 ? `${p.slice(0, 3)}***${p.slice(-4)}` : '***';
}

const TYPE_LABEL = t => (t === 'אורח' ? 'Гость' : t === 'ממלא מקום' ? 'Замена' : 'Не определён ⚠️');

// Service line (test mode only)
function serviceLine({ prefix, target, info }) {
  const invited = info.invitedBy || '—';
  return `${prefix} → ${target} | ${TYPE_LABEL(info.type)} | Пригласил: ${invited}`;
}

const EMAIL_RE = /[^\s<>()]+@[^\s<>()]+\.[^\s<>()]+/;

/**
 * Which group and which inviter does the letter belong to?
 *  -> { ok: true, group, inviter, legacy }  or  { ok: false, reason }   (reason codes are shown in the admin queue)
 * A letter with NO group name at all is the old group-1 format: group 1, noted in the log.
 */
function routeLetter(f, deps) {
  const { db } = deps;
  const groups = deps.groups.listGroups();
  const membersOf = gid => db.getActiveMembers(gid).filter(m => m.name_he);
  // task 20: a candidate of the group (accepted, not yet a member) can invite guests too; his Hebrew name is the one he wrote on his page
  const candidatesOf = gid => (db.db
    ? db.db.prepare("SELECT id, name, name_he, phone FROM candidates WHERE group_id = ? AND status = 'candidate' AND archived_at IS NULL").all(gid)
      .map(c => ({ ...c, name_he: c.name_he || c.name, candidate: true }))
    : []);

  let group, legacy = false;
  if (!f.groupName) {
    group = groups.find(g => g.id === (deps.defaultGroupId || 1));
    legacy = true;
    console.log('[MailIntake] letter without a group name (old format): group ' + (group ? group.id : '?'));
    if (!group) return { ok: false, reason: 'group_not_found' };
  } else {
    const r = resolveGroup(f.groupName, groups);
    if (r.status === 'none') return { ok: false, reason: 'group_not_found' };
    if (r.status === 'ambiguous') return { ok: false, reason: 'group_ambiguous' };
    group = r.group;
  }
  if (group.status !== 'active') return { ok: false, reason: 'group_inactive', groupId: group.id };

  let inviter = matchInviter(f.invitedBy, membersOf(group.id));
  if (!inviter) inviter = matchInviter(f.invitedBy, candidatesOf(group.id));
  if (!inviter) {
    const elsewhere = groups.some(g => g.id !== group.id && matchInviter(f.invitedBy, membersOf(g.id)));
    return { ok: false, reason: elsewhere ? 'inviter_other_group' : 'inviter_not_found', groupId: group.id };
  }
  return { ok: true, group, inviter, legacy };
}

/**
 * Group and inviter are known: create the guest and send the inviter TWO messages:
 *   1. "you registered guest X for <date>"   2. the invitation, ready to forward as is.
 * The guest himself never gets anything here: he consents in the form first.
 * Test mode of the group (groups.test_mode): both messages go to the test phone with a service line.
 */
async function createGuestAndNotify(f, { group, inviter }, deps) {
  const { db } = deps;
  const phone = pickPhone(f.phones, db).phone;
  const isSub = f.type === 'ממלא מקום';
  let meetingDate = f.meetingDates[0] || '';
  const dateFallback = !meetingDate;
  if (dateFallback) meetingDate = deps.nextMeetingDate(group.id);
  const info = {
    type: f.type, name: f.name, phone, invitedBy: inviter.name, meetingDate,
  };
  const base = {
    ...info, groupName: f.groupName, groupId: group.id, inviterMemberId: inviter.candidate ? null : inviter.id, inviterCandidateId: inviter.candidate ? inviter.id : null, email: f.email, company: f.company,
    profession: f.profession, invitedByRaw: f.invitedBy, dateFallback, mode: group.test_mode ? 'test' : 'prod',
  };

  if (deps.isPast && deps.isPast(meetingDate, group)) {
    return { status: 'skipped_past', reason: 'meeting date is in the past', parsedJson: JSON.stringify(base), groupId: group.id };
  }
  const existing = db.findGuestByLetter(meetingDate, phone, f.name, group.id);
  if (existing) return { status: 'duplicate', guestId: existing.id, reason: 'guest already exists', parsedJson: JSON.stringify(base), groupId: group.id };

  const token = crypto.randomBytes(12).toString('hex');
  const email = (String(f.email).match(EMAIL_RE) || [''])[0];
  const id = db.insertGuest({
    name: f.name, phone, specialty: f.profession, invitedBy: inviter.name, meetingDate, email,
    paid: isSub ? 1 : 0, paidAt: isSub ? new Date().toISOString() : null,
    waEnabled: phone ? 1 : 0, guestType: isSub ? 'sub' : 'guest', source: 'bni_email',
    needsReview: f.type && f.type !== 'אורח' && !isSub ? 1 : 0,
    groupId: group.id, invitedByMemberId: inviter.candidate ? null : inviter.id, invitedByCandidateId: inviter.candidate ? inviter.id : null, prefillToken: token,
  });
  const created = { id, name: f.name, phone, specialty: f.profession, invitedBy: inviter.name, meetingDate, email, isSub, groupId: group.id };
  if (deps.afterCreate) {
    try { Promise.resolve(deps.afterCreate(created)).catch(err => console.error('[MailIntake] afterCreate failed:', err.message)); }
    catch (err) { console.error('[MailIntake] afterCreate failed:', err.message); }
  }

  const memberFirst = inviter.name.trim().split(/\s+/)[0];
  let texts = [
    deps.buildNotice({ memberName: memberFirst, guestName: f.name, meetingDate, groupId: group.id }),
    deps.buildInvite({ name: f.name, meetingDate, groupId: group.id, token }),
  ].filter(Boolean);                                   // a message the group switched off (tab "Сообщения") is not sent
  if (!texts.length) {
    console.log(`[MailIntake] group=${group.id}: both messages are switched off, nothing sent`);
    return { status: 'created', guestId: id, parsedJson: JSON.stringify({ ...base, to: maskPhone(inviter.phone) }), groupId: group.id, notifiedAt: null };
  }
  let to = inviter.phone, status = 'created';
  const parsedJson = JSON.stringify({ ...base, to: maskPhone(to) });
  if (group.test_mode) {
    const line = serviceLine({ prefix: '🧪 ТЕСТ', target: `участник ${memberFirst}, ${inviter.phone}`, info });
    texts = texts.map(t => `${line}\n${t}`);
    to = (deps.testPhone && deps.testPhone()) || '';
    status = 'created_test';
  }
  if (!to) {
    console.error(`[MailIntake] group ${group.id}: ${group.test_mode ? 'test phone (MAIL_INTAKE_TEST_PHONE) is not set' : 'inviter has no phone'}: nothing sent`);
    return { status: 'send_failed', guestId: id, reason: 'no recipient phone', parsedJson, groupId: group.id };
  }
  try {
    await deps.sendSequence(group.id, to, texts);
  } catch (err) {
    console.error('[MailIntake] sending failed (WhatsApp unavailable?):', err.message);
    console.log(`[MailIntake] group=${group.id} test=${group.test_mode ? 1 : 0} to=${maskPhone(to)} status=send_failed`);
    return { status: 'send_failed', guestId: id, reason: err.message, parsedJson, groupId: group.id };
  }
  console.log(`[MailIntake] group=${group.id} test=${group.test_mode ? 1 : 0} to=${maskPhone(to)} status=${status}`);
  return { status, guestId: id, parsedJson, groupId: group.id, notifiedAt: new Date().toISOString() };
}

async function processGuestMail(parsed, deps) {
  if (!parsed.html) return { status: 'unparsed', reason: 'no html part' };
  const f = parseBniHtml(parsed.html);
  const queued = (reason, groupId) => ({
    status: 'needs_review', reason, groupId: groupId || null,
    parsedJson: JSON.stringify({
      groupName: f.groupName, invitedByRaw: f.invitedBy, name: f.name, phone: pickPhone(f.phones, deps.db).phone, phones: f.phones,
      profession: f.profession, company: f.company, email: f.email, type: f.type, meetingDates: f.meetingDates,
    }),
  });
  const r = routeLetter(f, deps);
  // The group switched "use the data of the letter" off: nothing is created or sent, and it is not an error,
  // so the letter does not go to the review queue either. A letter whose group is unknown is still queued.
  const known = r.group || (r.groupId && deps.groups.listGroups().find(g => g.id === r.groupId));
  if (known && !known.prefill_guest_form) return { status: 'data_off', groupId: known.id };
  if (!f.name) return queued('no_guest_name');
  if (f.meetingDates.length > 1) return queued('multiple_dates');
  if (!r.ok) return queued(r.reason, r.groupId);
  if (r.legacy) console.warn('[MailIntake] old letter format: group assumed (no group name in the letter)');
  return createGuestAndNotify(f, r, deps);
}

async function handleIncomingMail(raw, deps) {
  const { db } = deps;
  const parsed = await simpleParser(raw);
  const messageId = (parsed.messageId || '').trim() || 'sha256:' + crypto.createHash('sha256').update(raw).digest('hex');
  if (!db.claimMailIntake(messageId, '', deps.groupId || 1)) {
    console.log(`[MailIntake] duplicate ${messageId}, skipped`);
    return { status: 'duplicate' };
  }

  let out = { status: 'error' };
  let rejected = false;
  try {
    const cls = await classify(raw, parsed, { resolver: deps.resolver });
    if (cls.kind === 'other') {
      out = { status: 'ignored' };
      logOtherMail(parsed);
    } else if (cls.kind === 'rejected') {
      out = { status: 'rejected', reason: cls.reason };
      rejected = true;
      console.warn(`[MailIntake] REJECTED: ${cls.reason}`);
    } else {
      out = await processGuestMail(parsed, deps);
      console.log(`[MailIntake] ${out.status}${out.reason ? ' (' + out.reason + ')' : ''}${out.guestId ? ' guest=' + out.guestId : ''}`);
    }
  } catch (err) {
    console.error('[MailIntake] processing error:', err.stack || err.message);
    out = { status: 'error', reason: err.message };
  } finally {
    const rawPath = saveRaw(raw, { rejected });
    db.finishMailIntake(messageId, {
      status: out.status, guestId: out.guestId || null, rawPath,
      parsedJson: out.parsedJson || null, notifiedAt: out.notifiedAt || null,
      reason: out.status === 'needs_review' ? out.reason : '', groupId: out.groupId || null,
    });
  }
  const { parsedJson, notifiedAt, ...result } = out;
  return result;
}

module.exports = {
  BNI_FROM, BNI_DKIM_DOMAIN, BNI_SUBJECT, PHONE_RE,
  cleanText, normalizeHebName, matchInviter, parseBniHtml, classify, handleIncomingMail,
  ISRAEL_PHONE_RE, pickPhone, routeLetter, createGuestAndNotify,
};
