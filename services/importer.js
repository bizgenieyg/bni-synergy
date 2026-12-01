'use strict';

// Import of members and guest history into ONE group (task 17f). CSV or XLSX, UTF-8, Hebrew.
//   preview: parse + validate, nothing is written.   commit: the same validation, then only the "ok" rows are written.
// Nothing is guessed: a row with an unknown inviter / position, a bad phone or a bad date is not created and goes to the
// report. Re-uploading the same file creates nothing (duplicates are recognised: member = phone in the group,
// guest = phone + meeting date in the group). Imported guests get imported=1 and are never messaged.

const zlib = require('zlib');
const { parseMeetingDate } = require('./visitCounts');
const { zonedParts } = require('./groups');

// ─── Reading files ────────────────────────────────────────────────────────────

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return XML_ENT[e.toLowerCase()];
});

// Minimal ZIP reader (central directory; stored and deflate entries) — enough for .xlsx.
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const ds = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(ds, ds + csize);
    files[name] = method === 0 ? raw : zlib.inflateRawSync(raw);
    p += 46 + nlen + elen + clen;
  }
  return files;
}

const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

// -> array of rows (arrays of strings) of the FIRST sheet, or of the sheet called `sheetName`
function readXlsx(buf, sheetName) {
  const f = unzip(buf);
  const txt = n => (f[n] ? f[n].toString('utf8') : '');
  const shared = [];
  for (const si of txt('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    shared.push(unxml([...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('')));
  }
  let sheetPath = 'xl/worksheets/sheet1.xml';
  let first = /<sheet\b[^>]*r:id="([^"]+)"/.exec(txt('xl/workbook.xml'));
  if (sheetName !== undefined) {
    first = null;
    for (const m of txt('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
      const nm = /\bname="([^"]*)"/.exec(m[0]), id = /r:id="([^"]+)"/.exec(m[0]);
      if (nm && id && unxml(nm[1]) === sheetName) first = id;
    }
    if (!first) throw new Error(`sheet "${sheetName}" not found`);
  }
  if (first) {
    const rel = new RegExp(`<Relationship\\b[^>]*Id="${first[1]}"[^>]*>`).exec(txt('xl/_rels/workbook.xml.rels'));
    const target = rel && /Target="([^"]+)"/.exec(rel[0]);
    if (target) sheetPath = target[1].startsWith('/') ? target[1].slice(1) : 'xl/' + target[1];
  }
  const xml = txt(sheetPath);
  if (!xml) throw new Error('sheet not found');
  const rows = [];
  for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const row = [];
    for (const c of (r[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] || '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs);
      const type = (/\bt="([^"]+)"/.exec(attrs) || [])[1];
      let val = '';
      if (type === 'inlineStr') val = unxml([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
      else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        if (v) val = type === 's' ? (shared[Number(v[1])] ?? '') : unxml(v[1]);
      }
      if (ref) row[colIndex(ref[1])] = val;
    }
    rows.push(Array.from(row, x => x ?? ''));
  }
  return rows;
}

function readCsv(buf) {
  let s = buf.toString('utf8');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const head = s.split(/\r?\n/, 1)[0];
  const delim = [',', ';', '\t'].map(d => [d, head.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cur); cur = ''; rows.push(row); row = [];
    } else cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function readTable(buf, filename) {
  const isXlsx = /\.xlsx$/i.test(filename || '') || (buf.length > 3 && buf.readUInt32LE(0) === 0x04034b50);
  return isXlsx ? readXlsx(buf) : readCsv(buf);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const hnorm = s => String(s || '').replace(/[\u0591-\u05C7]/g, '').toLowerCase().replace(/[\s_\-"'״׳.:()]+/g, '');
const ALIASES = {
  name:       ['name', 'full name', 'fullname', 'имя', 'фио', 'имя фамилия', 'שם', 'שם מלא'],
  name_he:    ['name_he', 'name he', 'имя на иврите', 'שם בעברית'],
  phone:      ['phone', 'mobile', 'tel', 'телефон', 'тел', 'טלפון', 'נייד', 'מספר טלפון'],
  email:      ['email', 'e-mail', 'mail', 'почта', 'емейл', 'אימייל', 'מייל', 'דואל'],
  profession: ['profession', 'specialty', 'профессия', 'специальность', 'מקצוע', 'התמחות', 'תחום'],
  positions:  ['positions', 'position', 'roles', 'должности', 'должность', 'תפקידים', 'תפקיד'],
  inviter:    ['inviter', 'invited by', 'invitedby', 'пригласил', 'приглашающий', 'имя приглашающего', 'הוזמן על ידי', 'מזמין', 'מי הזמין'],
  date:       ['date', 'meeting date', 'дата', 'дата встречи', 'תאריך', 'תאריך מפגש', 'תאריך הגעה'],
  status:     ['status', 'attendance', 'статус', 'посещение', 'סטטוס', 'נוכחות'],
};
const ALIAS_INDEX = (() => {
  const m = new Map();
  for (const [k, list] of Object.entries(ALIASES)) for (const a of list) m.set(hnorm(a), k);
  return m;
})();

// header row -> { name: columnIndex, ... } (unknown headers are ignored)
function mapColumns(headerRow) {
  const cols = {};
  headerRow.forEach((h, i) => { const k = ALIAS_INDEX.get(hnorm(h)); if (k && cols[k] === undefined) cols[k] = i; });
  return cols;
}

const clean = s => String(s ?? '').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const nameKey = s => clean(s).toLowerCase();

function normPhone(dbm, raw) {
  const p = dbm.normalizePhone(String(raw ?? '').trim());
  return /^972\d{9}$/.test(p) ? p : '';
}

// "DD/MM/YY" | "DD/MM/YYYY" | Excel serial -> "DD/MM/YY" | ''
function normDate(raw) {
  let s = clean(raw);
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 20000 && +s < 80000) { // Excel serial date
    const t = new Date(Math.round((+s - 25569) * 86400000));
    const p = n => String(n).padStart(2, '0');
    s = `${p(t.getUTCDate())}/${p(t.getUTCMonth() + 1)}/${t.getUTCFullYear()}`;
  }
  const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4})$/.exec(s);
  if (!m) return '';
  const norm = `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`;
  const t = parseMeetingDate(norm);
  if (t === null) return '';
  return `${norm.slice(0, 6)}${norm.slice(-2)}`;
}

const CAME = new Set(['пришел', 'пришёл', 'пришла', 'был', 'была', 'came', 'attended', 'yes', 'да', '1', 'true', 'הגיע', 'הגיעה']);
const NOT_CAME = new Set(['не пришел', 'не пришёл', 'не пришла', 'не был', 'не была', 'no show', 'noshow', 'absent', 'no', 'нет', '0', 'false', 'לא הגיע', 'לא הגיעה']);
function normAttendance(raw) {
  const s = clean(raw).toLowerCase();
  if (!s) return { value: '' };
  if (CAME.has(s)) return { value: 'came' };
  if (NOT_CAME.has(s)) return { value: 'no_show' };
  return { error: true };
}

const todayParts = tz => zonedParts(new Date(), tz);
const isFuture = (ddmmyy, tz) => {
  const t = parseMeetingDate(ddmmyy);
  const n = todayParts(tz);
  return t > Date.UTC(n.y, n.m - 1, n.d);
};

function bad(code, msg) { return { code, msg }; }
const cell = (row, cols, k) => (cols[k] === undefined ? '' : clean(row[cols[k]]));

// ─── Members ──────────────────────────────────────────────────────────────────

function resolvePositions(groups, groupId, text) {
  const tokens = String(text || '').split(/[,;|\n]+/).map(clean).filter(Boolean);
  const list = groups.listPositions(groupId);
  const found = [], unknown = [];
  for (const t of tokens) {
    const k = hnorm(t);
    const hit = list.filter(p => [p.code, p.name_he, p.name_ru, p.name_en].some(n => n && hnorm(n) === k));
    if (hit.length === 1) { if (!found.includes(hit[0].id)) found.push(hit[0].id); } else unknown.push(t);
  }
  return { ids: found, unknown };
}

function planMembers(dbm, groups, groupId, table) {
  const [header, ...body] = table;
  const cols = mapColumns(header || []);
  const missing = ['name', 'phone'].filter(k => cols[k] === undefined);
  if (missing.length) return { fileError: `В файле нет обязательных колонок: ${missing.join(', ')}`, rows: [] };
  const g = groups.getGroup(groupId);
  const existing = dbm.db.prepare('SELECT id, name, phone FROM members WHERE group_id = ?').all(groupId);
  const phones = new Map(existing.map(m => [m.phone, 'в группе']));
  const names = new Set(existing.map(m => nameKey(m.name)));
  const rows = [];
  body.forEach((r, i) => {
    if (r.every(c => !clean(c))) return;
    const line = i + 2;
    const name = cell(r, cols, 'name'), rawPhone = cell(r, cols, 'phone');
    const reasons = [];
    const phone = normPhone(dbm, rawPhone);
    if (!name) reasons.push(bad('name_missing', 'нет имени'));
    if (!phone) reasons.push(bad('phone_invalid', `телефон «${rawPhone}» не распознан (нужен израильский номер)`));
    const email = cell(r, cols, 'email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) reasons.push(bad('email_invalid', `e-mail «${email}» некорректен`));
    const pos = resolvePositions(groups, groupId, cell(r, cols, 'positions'));
    if (pos.unknown.length) reasons.push(bad('position_unknown', `должности нет в справочнике группы: ${pos.unknown.join(', ')}`));
    let status = reasons.length ? 'error' : 'ok';
    if (status === 'ok' && phones.has(phone)) { status = 'duplicate'; reasons.push(bad('duplicate_phone', `участник с телефоном ${phone} уже есть (${phones.get(phone)})`)); }
    else if (status === 'ok' && names.has(nameKey(name))) { status = 'error'; reasons.push(bad('duplicate_name', `имя «${name}» уже занято другим участником`)); }
    if (status === 'ok') { phones.set(phone, `строка ${line} файла`); names.add(nameKey(name)); }
    rows.push({
      line, status, reasons,
      data: { name, phone: phone || rawPhone, email, profession: cell(r, cols, 'profession'), name_he: cell(r, cols, 'name_he') || (g && g.default_language === 'he' ? name : ''), positionIds: pos.ids },
      raw: r,
    });
  });
  return { rows };
}

function commitMembers(dbm, groups, groupId, plan) {
  let created = 0;
  dbm.db.transaction(() => {
    for (const r of plan.rows) {
      if (r.status !== 'ok') continue;
      const d = r.data;
      const id = dbm.insertMember({ name: d.name, profession: d.profession, name_he: d.name_he, phone: d.phone, birthday: '', groupId });
      if (d.email) dbm.db.prepare('UPDATE members SET email = ? WHERE id = ?').run(d.email, id);
      if (d.positionIds.length) {
        const set = groups.setMemberPositions(Number(id), d.positionIds.map(position_id => ({ position_id, is_head: 0 })));
        if (set.error) throw new Error(set.error);
      }
      created++;
    }
  })();
  return created;
}

// ─── Guest history ────────────────────────────────────────────────────────────

function planGuests(dbm, groups, groupId, table) {
  const [header, ...body] = table;
  const cols = mapColumns(header || []);
  const missing = ['name', 'phone', 'date', 'inviter'].filter(k => cols[k] === undefined);
  if (missing.length) return { fileError: `В файле нет обязательных колонок: ${missing.join(', ')}`, rows: [] };
  const g = groups.getGroup(groupId);
  const members = dbm.db.prepare('SELECT id, name, name_he FROM members WHERE group_id = ?').all(groupId);
  const byName = new Map();
  for (const m of members) for (const n of [m.name, m.name_he]) {
    const k = nameKey(n); if (!k) continue;
    const set = byName.get(k) || new Set(); set.add(m.id); byName.set(k, set);
  }
  const seen = new Set();        // phone|date already in the group
  const phoneDates = new Map();  // phone -> Set(dates)
  for (const x of dbm.db.prepare('SELECT phone, meetingDate FROM guests WHERE group_id = ?').all(groupId)) {
    const p = dbm.normalizePhone(x.phone);
    seen.add(`${p}|${x.meetingDate}`);
    (phoneDates.get(p) || phoneDates.set(p, new Set()).get(p)).add(x.meetingDate);
  }
  const rows = [];
  body.forEach((r, i) => {
    if (r.every(c => !clean(c))) return;
    const line = i + 2;
    const name = cell(r, cols, 'name'), rawPhone = cell(r, cols, 'phone'), rawDate = cell(r, cols, 'date'), invName = cell(r, cols, 'inviter');
    const reasons = [], notes = [];
    const phone = normPhone(dbm, rawPhone);
    const date = normDate(rawDate);
    if (!name) reasons.push(bad('name_missing', 'нет имени гостя'));
    if (!phone) reasons.push(bad('phone_invalid', `телефон «${rawPhone}» не распознан (нужен израильский номер)`));
    if (!date) reasons.push(bad('date_invalid', `дата «${rawDate}» не распознана (нужен формат ДД/ММ/ГГ)`));
    else if (isFuture(date, g && g.timezone)) reasons.push(bad('date_future', `дата ${date} в будущем: в историю вносятся только прошедшие встречи`));
    const email = cell(r, cols, 'email');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) reasons.push(bad('email_invalid', `e-mail «${email}» некорректен`));
    const att = normAttendance(cell(r, cols, 'status'));
    if (att.error) reasons.push(bad('status_invalid', `статус «${cell(r, cols, 'status')}» не распознан (пришёл / не пришёл)`));
    let inviter = null;
    if (!invName) reasons.push(bad('inviter_missing', 'не указан приглашающий'));
    else {
      const ids = [...(byName.get(nameKey(invName)) || [])];
      if (ids.length === 1) inviter = members.find(m => m.id === ids[0]);
      else reasons.push(bad(ids.length ? 'inviter_ambiguous' : 'inviter_not_found', ids.length ? `имя приглашающего «${invName}» подходит нескольким участникам` : `приглашающий «${invName}» не найден среди участников этой группы`));
    }
    let status = reasons.length ? 'error' : 'ok';
    const key = `${phone}|${date}`;
    if (status === 'ok' && seen.has(key)) { status = 'duplicate'; reasons.push(bad('duplicate', `гость с телефоном ${phone} на встречу ${date} уже есть`)); }
    if (status === 'ok') {
      const others = phoneDates.get(phone);
      if (others && others.size) notes.push(bad('repeat_visit', 'повторный визит: этот телефон уже есть на других встречах'));
      seen.add(key);
      (others || phoneDates.set(phone, new Set()).get(phone)).add(date);
    }
    rows.push({
      line, status, reasons, notes,
      data: { name, phone: phone || rawPhone, email, specialty: cell(r, cols, 'profession'), meetingDate: date || rawDate, attendance: att.value || '', inviterId: inviter ? inviter.id : null, inviterName: inviter ? inviter.name : invName },
      raw: r,
    });
  });
  return { rows };
}

function commitGuests(dbm, groupId, plan) {
  let created = 0;
  dbm.db.transaction(() => {
    for (const r of plan.rows) {
      if (r.status !== 'ok') continue;
      const d = r.data;
      dbm.insertGuest({
        name: d.name, phone: d.phone, specialty: d.specialty, invitedBy: d.inviterName, meetingDate: d.meetingDate, email: d.email,
        waEnabled: 0, source: 'import', groupId, invitedByMemberId: d.inviterId, imported: 1, attendance: d.attendance,
      });
      created++;
    }
  })();
  return created;
}

// ─── Entry point and report ───────────────────────────────────────────────────

const csvCell = v => { const s = String(v ?? ''); return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

// CSV (UTF-8 with BOM, opens in Excel) of the rows that were NOT created
function reportCsv(header, plan) {
  const lines = [['строка', 'результат', 'причина', ...header].map(csvCell).join(',')];
  for (const r of plan.rows) {
    if (r.status === 'ok') continue;
    lines.push([r.line, r.status === 'duplicate' ? 'дубль (пропущено)' : 'ошибка (не создано)', r.reasons.map(x => x.msg).join('; '), ...r.raw].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/**
 * kind: 'members' | 'guests'. commit=false -> preview only. Everything works inside `groupId` only.
 * -> { fileError } | { counts:{ok,duplicate,error,repeat}, rows:[...], created?, reportCsv }
 */
function runImport(dbm, groups, groupId, kind, buf, filename, { commit = false } = {}) {
  let table;
  try { table = readTable(buf, filename); } catch (err) { return { fileError: `Файл не удалось прочитать: ${err.message}` }; }
  if (!table.length) return { fileError: 'Файл пуст' };
  const plan = kind === 'members' ? planMembers(dbm, groups, groupId, table) : planGuests(dbm, groups, groupId, table);
  if (plan.fileError) return { fileError: plan.fileError };
  const counts = { ok: 0, duplicate: 0, error: 0, repeat: 0, total: plan.rows.length };
  for (const r of plan.rows) { counts[r.status]++; if (r.notes && r.notes.length) counts.repeat++; }
  const out = { kind, counts, rows: plan.rows.map(({ raw, ...r }) => r), reportCsv: reportCsv(table[0], plan) };
  if (commit) out.created = kind === 'members' ? commitMembers(dbm, groups, groupId, plan) : commitGuests(dbm, groupId, plan);
  return out;
}

module.exports = { runImport, readTable, readXlsx, readCsv, normDate, mapColumns };
