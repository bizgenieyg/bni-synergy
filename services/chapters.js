'use strict';

// Directory of BNI Israel chapters (task 17h): a reference table for the owner panel, NOT groups.
// Source: the owner's bni_groups_treasurers.xlsx (data of bni.co.il), sheet "Группы", columns read by their HEADERS.
// Personal data (names and phones of chapter leaders) live only in the DB table chapters_directory on the server; this
// module and its tests contain no real data. Nothing is guessed: what does not parse stays empty and goes to the report.

const { readXlsx } = require('./importer');

const SHEET = 'Группы';
const BIDI = /[​-‏‪-‮⁦-⁩﻿]/g;
const clean = s => String(s ?? '').replace(BIDI, '').replace(/\s+/g, ' ').trim();

// ─── Parsers (pure) ───────────────────────────────────────────────────────────

const DAYS = { 'ראשון': 0, 'שני': 1, 'שלישי': 2, 'רביעי': 3, 'חמישי': 4, 'שישי': 5, 'שבת': 6 };

// "יום שני 7:30" -> { weekday: 1, time: '07:30' }; anything unclear -> null fields (and ok=false)
function parseMeeting(raw) {
  const s = clean(raw);
  if (!s) return { weekday: null, time: null, ok: false, empty: true };
  const m = /^(?:יום\s+)?(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)\s+(\d{1,2}):([0-5]\d)$/.exec(s);
  if (!m || Number(m[2]) > 23) return { weekday: null, time: null, ok: false };
  return { weekday: DAYS[m[1]], time: `${String(m[2]).padStart(2, '0')}:${m[3]}`, ok: true };
}

// 'очно' | 'зум' | '' -> 'offline' | 'zoom' | null. `ok` is false only for a non-empty value that is not recognised.
function parseFormat(raw) {
  const s = clean(raw).toLowerCase();
  if (!s) return { type: null, ok: true };
  if (s === 'очно') return { type: 'offline', ok: true };
  if (s === 'зум') return { type: 'zoom', ok: true };
  return { type: null, ok: false };
}

// "<name> - <region>" -> { name_he, region }. The region is what follows the LAST " - ".
function parseChapterName(raw) {
  const s = clean(raw);
  if (!s) return { name_he: '', region: '', ok: false };
  const i = s.lastIndexOf(' - ');
  if (i <= 0 || i + 3 >= s.length) return { name_he: s, region: '', ok: false };
  return { name_he: s.slice(0, i).trim(), region: s.slice(i + 3).trim(), ok: true };
}

// The `name` parameter of a bni.co.il chapter link, decoded ("BNI+%D7%90%D7%92" -> "BNI אג"). '' when there is none.
function bniNameFromUrl(url) {
  try {
    const v = new URL(String(url || '').trim()).searchParams.get('name');
    return v ? clean(v) : '';
  } catch { return ''; }
}

// A phone as it is written in the sheet -> 972 + 9 digits (mobile, normalized as everywhere) or 972 + 8 digits (landline:
// area code 2/3/4/8/9 after the 0). '' when it is not a phone (an 8-digit "mobile" is a typo, not guessed).
function normPhone(normalizePhone, raw) {
  const text = clean(raw);
  const digits = text.replace(/\D/g, '');
  if (digits.length < 8) return '';
  const p = normalizePhone(text);
  if (/^972\d{9}$/.test(p)) return p;
  const local = digits.replace(/^972/, '').replace(/^0/, '');
  return /^[23489]\d{7}$/.test(local) ? '972' + local : '';
}

// "<name> <phone>" -> { name, phone, note }. "руководство не опубликовано" -> note 'unpublished'. Never guesses:
// a text without a phone keeps the text as the name and an empty phone.
function splitNamePhone(raw, normalizePhone) {
  const s = clean(raw);
  if (!s) return { name: '', phone: '', note: 'empty' };
  if (/не\s+опубликован/i.test(s)) return { name: '', phone: '', note: 'unpublished' };
  const m = /^(.*?)\s*(\+?\d[\d\-\s()]{6,}\d)$/.exec(s);
  if (!m) return { name: s, phone: '', note: 'no_phone' };
  const phone = normPhone(normalizePhone, m[2]);
  return { name: clean(m[1]), phone, note: phone ? '' : 'bad_phone' };
}

// ─── Sheet -> rows ────────────────────────────────────────────────────────────

const HEADERS = {
  group: 'Группа', meeting: 'Встреча', format: 'Формат', treasurer: 'Казначей', chair: 'Председатель',
  vice: 'Зам. председателя', director: 'Директор региона', page: 'Страница группы',
};

// Returns { rows, report }. Row = the columns of chapters_directory (without id/group_id/imported_at).
// report = [{ row: <sheet row number>, chapter, problems: [...] }]: only the chapters with something not parsed.
function parseDirectory(buf, normalizePhone) {
  const table = readXlsx(buf, SHEET);
  if (!table.length) throw new Error('sheet is empty');
  const head = table[0].map(clean);
  const col = {};
  for (const [k, h] of Object.entries(HEADERS)) {
    col[k] = head.indexOf(h);
    if (col[k] < 0) throw new Error(`column "${h}" not found in sheet "${SHEET}"`);
  }
  const rows = []; const report = [];
  table.slice(1).forEach((r, idx) => {
    const cell = k => (r[col[k]] === undefined ? '' : String(r[col[k]]));
    if (!r.some(v => clean(v))) return;
    const rowNo = idx + 2; const problems = [];
    const nm = parseChapterName(cell('group'));
    if (!nm.ok) problems.push(nm.name_he ? 'name has no " - region" part' : 'chapter name is empty');
    const meet = parseMeeting(cell('meeting'));
    if (!meet.ok) problems.push(meet.empty ? 'meeting is empty' : 'meeting not recognised');
    const fmt = parseFormat(cell('format'));
    if (!fmt.ok) problems.push('format not recognised');
    const url = clean(cell('page'));
    if (!url) { report.push({ row: rowNo, chapter: nm.name_he, problems: [...problems, 'no group page URL: row skipped'] }); return; }
    const people = {};
    const notes = [];
    for (const k of ['chair', 'vice', 'treasurer', 'director']) {
      const p = splitNamePhone(cell(k), normalizePhone);
      people[k] = p;
      if (p.note === 'unpublished') notes.push('unpublished');
      else if (p.note === 'no_phone' || p.note === 'bad_phone') problems.push(`${k}: ${p.note === 'no_phone' ? 'no phone' : 'phone not recognised'}`);
    }
    if (notes.length) problems.push('leadership not published');
    else if (!people.chair.name && !people.vice.name && !people.treasurer.name) problems.push('no leadership');
    rows.push({
      name_he: nm.name_he, region: nm.region, meeting_weekday: meet.weekday, meeting_time: meet.time, meeting_type: fmt.type,
      chair_name: people.chair.name, chair_phone: people.chair.phone, vice_name: people.vice.name, vice_phone: people.vice.phone,
      treasurer_name: people.treasurer.name, treasurer_phone: people.treasurer.phone,
      region_director_name: people.director.name, region_director_phone: people.director.phone,
      page_url: url, bni_name: bniNameFromUrl(url),
    });
    if (problems.length) report.push({ row: rowNo, chapter: nm.name_he, problems });
  });
  return { rows, report };
}

// ─── DB ───────────────────────────────────────────────────────────────────────

const COLS = ['name_he', 'region', 'meeting_weekday', 'meeting_time', 'meeting_type', 'chair_name', 'chair_phone', 'vice_name', 'vice_phone',
  'treasurer_name', 'treasurer_phone', 'region_director_name', 'region_director_phone', 'page_url', 'bni_name'];

// Idempotent: the key is page_url. A re-run updates the rows (and keeps their group link); it never duplicates.
function importRows(db, rows, now = () => new Date().toISOString()) {
  let created = 0; let updated = 0;
  const find = db.prepare('SELECT id FROM chapters_directory WHERE page_url = ?');
  const ins = db.prepare(`INSERT INTO chapters_directory (${COLS.join(', ')}, imported_at) VALUES (${COLS.map(() => '?').join(', ')}, ?)`);
  const upd = db.prepare(`UPDATE chapters_directory SET ${COLS.filter(c => c !== 'page_url').map(c => `${c} = ?`).join(', ')}, imported_at = ? WHERE id = ?`);
  db.transaction(() => {
    for (const r of rows) {
      const ex = find.get(r.page_url);
      if (ex) { upd.run(...COLS.filter(c => c !== 'page_url').map(c => r[c]), now(), ex.id); updated++; }
      else { ins.run(...COLS.map(c => r[c]), now()); created++; }
    }
  })();
  return { created, updated };
}

// ─── What the owner panel needs ───────────────────────────────────────────────

const latinPart = name => { const m = String(name || '').match(/[A-Za-z][A-Za-z0-9 .'&-]*[A-Za-z0-9]|[A-Za-z]/g); return m ? m.join(' ').trim() : ''; };

// The "Create group" form for a directory row: what the form starts with (the owner checks and may change it).
function prefillFor(row) {
  const english = latinPart(row.name_he);
  const names = [];
  for (const n of [row.name_he, row.bni_name, english]) if (n && !names.some(x => x.toLowerCase() === n.toLowerCase())) names.push(n);
  return {
    name: row.name_he,
    slug: english ? english.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41) : '',
    language: 'he',
    meeting_weekday: row.meeting_weekday,
    meeting_time: row.meeting_time,
    meeting_type: row.meeting_type,
    mail_names: names.join(', ').slice(0, 300),
  };
}

function createDirectory(db, groups) {
  const list = () => db.prepare(`SELECT c.*, g.name AS group_name, g.slug AS group_slug, g.status AS group_status
    FROM chapters_directory c LEFT JOIN groups g ON g.id = c.group_id ORDER BY c.region, c.name_he`).all().map(r => ({ ...r, prefill: prefillFor(r) }));
  const get = id => db.prepare('SELECT * FROM chapters_directory WHERE id = ?').get(id) || null;
  const ofGroup = groupId => db.prepare('SELECT * FROM chapters_directory WHERE group_id = ?').get(groupId) || null;

  // Links a directory row to an existing group (1:1 both ways).
  function link(chapterId, groupId) {
    const c = get(chapterId);
    if (!c) return { error: 'chapter not found', code: 404 };
    const g = groups.getGroup(groupId);
    if (!g) return { error: 'group not found', code: 404 };
    if (c.group_id && c.group_id !== g.id) return { error: 'this directory row is already linked to another group', code: 409 };
    const other = ofGroup(g.id);
    if (other && other.id !== c.id) return { error: 'this group is already linked to another directory row', code: 409 };
    db.prepare('UPDATE chapters_directory SET group_id = ? WHERE id = ?').run(g.id, c.id);
    return { success: true };
  }
  return { list, get, ofGroup, link };
}

module.exports = {
  SHEET, parseMeeting, parseFormat, parseChapterName, bniNameFromUrl, splitNamePhone, normPhone,
  parseDirectory, importRows, prefillFor, createDirectory,
};
