'use strict';

// Directory of BNI chapters (task 17h). SYNTHETIC data only: invented chapters, names and numbers (050-000-xxxx).
// Part 1 = parsers, part 2 = import into the DB (needs better-sqlite3: run on the server), part 3 = the real server (owner API).
const os = require('os');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const { spawn } = require('child_process');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chapters-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.MAIL_INTAKE_DIR = path.join(TMP, 'mail');

const test = require('node:test');
const assert = require('node:assert/strict');
const ROOT = path.join(__dirname, '..');
const dbm = require('../services/db');
const ch = require('../services/chapters');
const { createGroups } = require('../services/groups');
const { createMemberAuth } = require('../services/memberAuth');
const groups = createGroups(dbm, { log: () => {} });

// ─── 1. Parsers ───────────────────────────────────────────────────────────────────────────────────────────────

test('meeting: all 7 days, 1-2 digit hours, empty and unclear values', () => {
  const days = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  days.forEach((d, i) => assert.deepEqual(ch.parseMeeting(`יום ${d} 7:30`), { weekday: i, time: '07:30', ok: true }, d));
  assert.deepEqual(ch.parseMeeting('יום שלישי 12:05'), { weekday: 2, time: '12:05', ok: true });
  assert.deepEqual(ch.parseMeeting('‫יום רביעי 7:45‬'), { weekday: 3, time: '07:45', ok: true });      // bidi marks
  assert.equal(ch.parseMeeting('').ok, false); assert.equal(ch.parseMeeting('').empty, true);
  assert.equal(ch.parseMeeting(undefined).weekday, null);
  for (const bad of ['יום שני', 'שני 25:00', 'יום שני 7:75', 'Monday 7:30', 'יום שני 7.30']) {
    const r = ch.parseMeeting(bad); assert.equal(r.ok, false, bad); assert.equal(r.weekday, null); assert.equal(r.time, null);
  }
});

test('format: очно / зум / empty; anything else is not guessed', () => {
  assert.deepEqual(ch.parseFormat('очно'), { type: 'offline', ok: true });
  assert.deepEqual(ch.parseFormat(' Зум '), { type: 'zoom', ok: true });
  assert.deepEqual(ch.parseFormat(''), { type: null, ok: true });
  assert.deepEqual(ch.parseFormat('гибрид'), { type: null, ok: false });
});

test('name and region: split on the last " - "; no region is reported, not invented', () => {
  assert.deepEqual(ch.parseChapterName('סינרגיה Synergy - המרכז'), { name_he: 'סינרגיה Synergy', region: 'המרכז', ok: true });
  assert.deepEqual(ch.parseChapterName('אלפא - בטא - דרום'), { name_he: 'אלפא - בטא', region: 'דרום', ok: true });
  assert.equal(ch.parseChapterName('בלי אזור').ok, false); assert.equal(ch.parseChapterName('בלי אזור').region, '');
  assert.equal(ch.parseChapterName('').ok, false);
});

const np = p => dbm.normalizePhone(p);
test('"name phone": dashes, spaces, +972, landline, bidi marks, empty cells, "not published"', () => {
  assert.deepEqual(ch.splitNamePhone('דן כהן 050-000-1111', np), { name: 'דן כהן', phone: '972500001111', note: '' });
  assert.deepEqual(ch.splitNamePhone('דן כהן 0500001111', np), { name: 'דן כהן', phone: '972500001111', note: '' });
  assert.deepEqual(ch.splitNamePhone('Dan Cohen +972 50-000-1111', np), { name: 'Dan Cohen', phone: '972500001111', note: '' });
  assert.deepEqual(ch.splitNamePhone('דן כהן ‪03-000-0000‬', np), { name: 'דן כהן', phone: '97230000000', note: '' });   // landline
  assert.deepEqual(ch.splitNamePhone('ד"ר דן כהן-לוי 050-000-1111', np).name, 'ד"ר דן כהן-לוי');
  assert.deepEqual(ch.splitNamePhone('', np), { name: '', phone: '', note: 'empty' });
  assert.deepEqual(ch.splitNamePhone(undefined, np), { name: '', phone: '', note: 'empty' });
  assert.equal(ch.splitNamePhone('руководство не опубликовано', np).note, 'unpublished');
  assert.deepEqual(ch.splitNamePhone('דן כהן', np), { name: 'דן כהן', phone: '', note: 'no_phone' });         // the name stays, no phone is invented
  assert.deepEqual(ch.splitNamePhone('דן כהן 050-000-111', np), { name: 'דן כהן', phone: '', note: 'bad_phone' });   // 8-digit "mobile": a typo, not guessed
});

test('bni_name: the name parameter of the URL, %D7.. and + decoded', () => {
  const he = encodeURIComponent('סינרגיה Synergy').replace(/%20/g, '+');
  assert.equal(ch.bniNameFromUrl(`https://bni.example/iw/chapterdetail?chapterId=AbC%3D%3D&name=BNI+${he}`), 'BNI סינרגיה Synergy');
  assert.equal(ch.bniNameFromUrl('https://bni.example/x?name=BNI+%D7%90%D7%91%D7%92'), 'BNI אבג');
  assert.equal(ch.bniNameFromUrl('https://bni.example/x?name=BNI++%D7%90'), 'BNI א');
  assert.equal(ch.bniNameFromUrl('https://bni.example/x?chapterId=1'), '');
  assert.equal(ch.bniNameFromUrl('not a url'), ''); assert.equal(ch.bniNameFromUrl(''), '');
});

// ─── The synthetic workbook ───────────────────────────────────────────────────────────────────────────────────

const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files) {
  const locals = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameB = Buffer.from(name), raw = Buffer.from(text), def = zlib.deflateRawSync(raw), crc = crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, def);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(def.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameB.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nameB); off += 30 + nameB.length + def.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
// two sheets: the directory is on "Группы" which is NOT the first one here, and the columns are in a different order
function workbook(groupRows, header) {
  const shared = []; const sidx = s => { let i = shared.indexOf(s); if (i < 0) { shared.push(s); i = shared.length - 1; } return i; };
  const colL = i => String.fromCharCode(65 + i);
  const sheetXml = rows => '<worksheet><sheetData>' + rows.map((r, ri) => `<row r="${ri + 1}">` + r.map((c, ci) => `<c r="${colL(ci)}${ri + 1}" t="s"><v>${sidx(c)}</v></c>`).join('') + '</row>').join('') + '</sheetData></worksheet>';
  return zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Директора регионов" sheetId="2" r:id="rId2"/><sheet name="Группы" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheetXml([header, ...groupRows]),
    'xl/worksheets/sheet2.xml': sheetXml([['Имя', 'Роль'], ['Не читать', 'x']]),
    'xl/sharedStrings.xml': `<sst>${shared.map(s => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`,
  });
}
// shuffled on purpose: columns are found by their headers, not by position
const HEADER = ['Страница группы', 'Группа', 'Директор региона', 'Казначей', 'Встреча', 'Председатель', 'Формат', 'Зам. председателя', 'Кому писать (роль)'];
const urlOf = (nm, id) => `https://bni.example/iw/chapterdetail?chapterId=${id}%3D%3D&name=BNI+${encodeURIComponent(nm).replace(/%20/g, '+')}`;
const row = o => HEADER.map(h => o[h] ?? '');
const ROWS = [
  row({ 'Страница группы': urlOf('אלפא', 'A1'), 'Группа': 'אלפא - צפון', 'Встреча': 'יום שני 7:30', 'Формат': 'очно', 'Председатель': 'רון לוי 050-000-1001', 'Зам. председателя': 'דנה בר 050-000-1002',
    'Казначей': 'יוסי כהן 050-000-1003', 'Директор региона': 'מיכל ארז 03-000-0001' }),
  row({ 'Страница группы': urlOf('בטא Beta', 'B2'), 'Группа': 'בטא Beta - דרום', 'Встреча': 'יום חמישי 12:00', 'Формат': 'зум', 'Председатель': 'אבי שמש 050-000-2001', 'Зам. председателя': '',
    'Казначей': 'נועה גל 050-000-2003', 'Директор региона': 'אילן רז 050-000-9999' }),
  row({ 'Страница группы': urlOf('גמא', 'C3'), 'Группа': 'גמא - צפון', 'Встреча': '', 'Формат': 'гибрид', 'Председатель': 'руководство не опубликовано', 'Зам. председателя': 'руководство не опубликовано',
    'Казначей': 'руководство не опубликовано', 'Директор региона': 'מיכל ארז 03-000-0001' }),
  row({ 'Страница группы': urlOf('דלתא', 'D4'), 'Группа': 'דלתא', 'Встреча': 'יום שבת 9:00', 'Формат': '', 'Председатель': 'עמי טל', 'Зам. председателя': '', 'Казначей': '', 'Директор региона': '' }),
  row({ 'Группа': 'ללא קישור - מרכז', 'Встреча': 'יום שני 7:30' }),
];

test('workbook: sheet found by NAME, columns by HEADER; unclear cells stay empty and go to the report', () => {
  const { rows, report } = ch.parseDirectory(workbook(ROWS, HEADER), np);
  assert.equal(rows.length, 4);                                                    // the row without a URL is skipped
  const [a, b, c, d] = rows;
  assert.deepEqual([a.name_he, a.region, a.meeting_weekday, a.meeting_time, a.meeting_type], ['אלפא', 'צפון', 1, '07:30', 'offline']);
  assert.deepEqual([a.chair_name, a.chair_phone, a.vice_phone, a.treasurer_phone, a.region_director_phone], ['רון לוי', '972500001001', '972500001002', '972500001003', '97230000001']);
  assert.deepEqual([b.name_he, b.meeting_weekday, b.meeting_time, b.meeting_type, b.vice_name, b.vice_phone], ['בטא Beta', 4, '12:00', 'zoom', '', '']);
  assert.equal(a.bni_name, 'BNI אלפא'); assert.equal(b.bni_name, 'BNI בטא Beta');
  assert.deepEqual([c.meeting_weekday, c.meeting_time, c.meeting_type, c.chair_name, c.chair_phone, c.treasurer_name], [null, null, null, '', '', '']);
  assert.deepEqual([d.name_he, d.region, d.meeting_weekday, d.meeting_time, d.chair_name, d.chair_phone], ['דלתא', '', 6, '09:00', 'עמי טל', '']);
  const text = JSON.stringify(report);
  assert.ok(/ללא קישור/.test(text) && /row skipped/.test(text));
  const rc = report.find(r => r.chapter === 'גמא').problems.join(';');
  assert.ok(/meeting is empty/.test(rc) && /format not recognised/.test(rc) && /leadership not published/.test(rc));
  const rd = report.find(r => r.chapter === 'דלתא').problems.join(';');
  assert.ok(/no " - region"/.test(rd) && /chair: no phone/.test(rd));
  assert.ok(!report.some(r => r.chapter === 'אלפא' || r.chapter === 'בטא Beta'), 'clean rows are not in the report');
  assert.ok(!/\d{9}/.test(text), 'the report holds no phones');
  assert.throws(() => ch.parseDirectory(workbook(ROWS, HEADER.map(h => (h === 'Казначей' ? 'X' : h))), np), /Казначей/);
});

// ─── 2. DB: import is idempotent ──────────────────────────────────────────────────────────────────────────────

test('import: idempotent by page_url, a re-run updates and keeps the link to the group', () => {
  const { rows } = ch.parseDirectory(workbook(ROWS, HEADER), np);
  assert.deepEqual(ch.importRows(dbm.db, rows), { created: 4, updated: 0 });
  assert.deepEqual(ch.importRows(dbm.db, rows), { created: 0, updated: 4 });
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM chapters_directory').get().c, 4);
  const g = groups.createGroup({ name: 'Linked', slug: 'linked' }).group;
  const dir = ch.createDirectory(dbm.db, groups);
  const alpha = dbm.db.prepare("SELECT * FROM chapters_directory WHERE name_he = 'אלפא'").get();
  assert.equal(dir.link(alpha.id, g.id).success, true);
  const changed = rows.map(r => (r.name_he === 'אלפא' ? { ...r, chair_name: 'חדש כהן', meeting_time: '08:00' } : r));
  assert.deepEqual(ch.importRows(dbm.db, changed), { created: 0, updated: 4 });
  const after = dbm.db.prepare("SELECT * FROM chapters_directory WHERE name_he = 'אלפא'").get();
  assert.deepEqual([after.chair_name, after.meeting_time, after.group_id, after.id], ['חדש כהן', '08:00', g.id, alpha.id]);
  assert.ok(dbm.db.prepare('SELECT imported_at FROM chapters_directory').all().every(r => r.imported_at));
});

test('link rules: one row - one group, both ways; unknown ids', () => {
  const dir = ch.createDirectory(dbm.db, groups);
  const [alpha, beta] = ['אלפא', 'בטא Beta'].map(n => dbm.db.prepare('SELECT * FROM chapters_directory WHERE name_he = ?').get(n));
  const g2 = groups.createGroup({ name: 'Second', slug: 'second-g' }).group;
  assert.equal(dir.link(alpha.id, g2.id).code, 409);                               // alpha is linked to another group
  const g1 = dbm.db.prepare('SELECT group_id FROM chapters_directory WHERE id = ?').get(alpha.id).group_id;
  assert.equal(dir.link(beta.id, g1).code, 409);                                    // that group already has a row
  assert.equal(dir.link(99999, g2.id).code, 404); assert.equal(dir.link(beta.id, 99999).code, 404);
  assert.equal(dir.link(alpha.id, g1).success, true);                              // same pair again: fine
});

test('prefill of the create form: name, schedule, format, language he, letter names (Hebrew, BNI name, English part)', () => {
  const { rows } = ch.parseDirectory(workbook(ROWS, HEADER), np);
  const beta = ch.prefillFor(rows.find(r => r.name_he === 'בטא Beta'));
  assert.deepEqual(beta, { name: 'בטא Beta', slug: 'beta', language: 'he', meeting_weekday: 4, meeting_time: '12:00', meeting_type: 'zoom', mail_names: 'בטא Beta, BNI בטא Beta, Beta' });
  const alpha = ch.prefillFor(rows.find(r => r.name_he === 'אלפא'));
  assert.equal(alpha.mail_names, 'אלפא, BNI אלפא'); assert.equal(alpha.slug, ''); assert.equal(alpha.language, 'he');
  const gamma = ch.prefillFor(rows.find(r => r.name_he === 'גמא'));
  assert.deepEqual([gamma.meeting_weekday, gamma.meeting_time, gamma.meeting_type], [null, null, null]);
});

// ─── 3. The real server ───────────────────────────────────────────────────────────────────────────────────────

const waha = http.createServer((req, res) => { req.on('data', () => {}); req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end('{}'); }); });
let server, base; const wait = ms => new Promise(r => setTimeout(r, ms));
const j = async (p, { headers = {}, body, method } = {}) => {
  const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers } });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const OWNER = { Authorization: 'Bearer ' + require('../services/authGuard').makeOwnerToken('owner-pw') };
let tokAdmin, tokMember;

test('server: start; a group admin and a member have personal sessions', async () => {
  const mauth = createMemberAuth(dbm, 'test-pepper', { groupKey: 'test-group-key' });
  const g1 = dbm.DEFAULT_GROUP; dbm.db.prepare("UPDATE groups SET status = 'active' WHERE id = ?").run(g1);
  const a = dbm.insertMember({ name: 'Admin Synthetic', phone: '0500009001', groupId: g1 });
  const m = dbm.insertMember({ name: 'Member Synthetic', phone: '0500009002', groupId: g1 });
  const pos = groups.listPositions(g1).find(p => p.grants_admin);
  dbm.db.prepare('INSERT INTO member_positions (member_id, position_id) VALUES (?, ?)').run(a, pos.id);
  mauth.setPassword(a, 'AS100001', { sent: true });
  await new Promise(r => waha.listen(0, '127.0.0.1', r));
  const port = 41200 + Math.floor(Math.random() * 400); base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), PASSWORD_PEPPER: 'test-pepper', GROUP_PASSWORD_KEY: 'test-group-key', ADMIN_PASSWORD: 'legacy-pw', OWNER_PASSWORD: 'owner-pw', WAHA_URL: `http://127.0.0.1:${waha.address().port}`, MAIL_INTAKE_SECRET: '' } });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/api/test')).ok) break; } catch {} await wait(250); }
  const login = pw => j('/api/auth/login', { body: { group_id: g1, password: pw }, headers: { 'X-Real-IP': `7.7.7.${Math.floor(Math.random() * 250)}` } });
  tokAdmin = (await login('AS100001')).body.token; tokMember = (await login('legacy-pw')).body.token;
  assert.ok(tokAdmin && tokMember);
});

test('server: the directory is the owner\'s only: 401 without a token, 403 to a group admin and to a member', async () => {
  const urls = [['GET', '/api/owner/chapters'], ['POST', '/api/owner/chapters/1/link'], ['GET', '/api/owner/groups/1/chapter']];
  for (const [method, url] of urls) {
    assert.equal((await j(url, { method, body: method === 'POST' ? { group_id: 1 } : undefined })).status, 401, `${method} ${url} no token`);
    for (const tok of [tokAdmin, tokMember]) assert.equal((await j(url, { method, headers: { Authorization: 'Bearer ' + tok }, body: method === 'POST' ? { group_id: 1 } : undefined })).status, 403, `${method} ${url} ${tok === tokAdmin ? 'admin' : 'member'}`);
  }
  assert.equal((await j('/api/owner/chapters', { headers: OWNER })).status, 200);
});

test('server: list for the owner; link group 1 manually; create a group from a row: form values applied and the row linked', async () => {
  const list = (await j('/api/owner/chapters', { headers: OWNER })).body;
  assert.equal(list.length, 4);
  const alpha = list.find(r => r.name_he === 'אלפא'); const beta = list.find(r => r.name_he === 'בטא Beta');
  assert.ok(alpha.group_id);                                                         // linked in the in-process test above (same DB file)
  assert.deepEqual(beta.prefill, { name: 'בטא Beta', slug: 'beta', language: 'he', meeting_weekday: 4, meeting_time: '12:00', meeting_type: 'zoom', mail_names: 'בטא Beta, BNI בטא Beta, Beta' });
  // "Link with an existing group": group 1 -> the row of delta
  const delta = list.find(r => r.name_he === 'דלתא');
  assert.equal((await j(`/api/owner/chapters/${delta.id}/link`, { headers: OWNER, body: { group_id: 1 } })).status, 200);
  assert.equal((await j(`/api/owner/chapters/${delta.id}/link`, { headers: OWNER, body: { group_id: 99999 } })).status, 404);
  const hint = (await j('/api/owner/groups/1/chapter', { headers: OWNER })).body;
  assert.equal(hint.name_he, 'דלתא'); assert.equal(hint.chair_name, 'עמי טל'); assert.ok(!('prefill' in hint));
  // create from the row: the owner changed the time in the form; invalid values are refused BEFORE a group is created
  const before = groups.listGroups().length;
  assert.equal((await j('/api/owner/groups', { headers: OWNER, body: { name: 'בטא Beta', slug: 'beta', directory_id: beta.id, meeting_time: '25:00' } })).status, 400);
  assert.equal((await j('/api/owner/groups', { headers: OWNER, body: { name: 'בטא Beta', slug: 'beta', directory_id: 99999 } })).status, 404);
  assert.equal(groups.listGroups().length, before);
  const p = beta.prefill;
  const made = await j('/api/owner/groups', { headers: OWNER, body: { name: p.name, slug: p.slug, language: p.language, directory_id: beta.id,
    meeting_weekday: p.meeting_weekday, meeting_time: '12:30', meeting_type: p.meeting_type, mail_names: p.mail_names } });
  assert.equal(made.status, 201);
  const g = groups.getGroup(made.body.group.id);
  assert.deepEqual([g.name, g.default_language, g.meeting_weekday, g.meeting_time, g.meeting_type, g.mail_names, g.status], ['בטא Beta', 'he', 4, '12:30', 'zoom', 'בטא Beta, BNI בטא Beta, Beta', 'setup']);
  assert.equal(dbm.db.prepare('SELECT group_id FROM chapters_directory WHERE id = ?').get(beta.id).group_id, g.id);
  assert.equal((await j('/api/owner/groups', { headers: OWNER, body: { name: 'Again', slug: 'again-b', directory_id: beta.id } })).status, 409);   // already created
  assert.equal(groups.getGroupBySlug('again-b'), null);
  // nobody is created from the leadership
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ?').get(g.id).c, 0);
  assert.equal((await j(`/api/owner/groups/${g.id}/chapter`, { headers: OWNER })).body.treasurer_name, 'נועה גל');
});

// ─── 4. "Enter the leadership" ────────────────────────────────────────────────────────────────────────────────

test('leadership (in process): plan, confirm, positions, one person with two roles, no phone, taken name, again = nothing', () => {
  const lead = require('../services/leadership');
  const dir = ch.createDirectory(dbm.db, groups);
  const g = groups.createGroup({ name: 'Lead Group', slug: 'lead-grp' }).group;
  const url = 'https://bni.example/lead';
  ch.importRows(dbm.db, [{ name_he: 'ליד', region: 'מרכז', meeting_weekday: 1, meeting_time: '07:00', meeting_type: null,
    chair_name: 'שרה לב', chair_phone: '972500003001', vice_name: 'בלי טלפון', vice_phone: '', treasurer_name: 'שרה לב', treasurer_phone: '972500003001',
    region_director_name: '', region_director_phone: '', page_url: url, bni_name: 'BNI ליד' }]);
  assert.equal(lead.plan(dbm, groups, dir, g.id).linked, false);                 // not linked to a row yet
  dir.link(dbm.db.prepare('SELECT id FROM chapters_directory WHERE page_url = ?').get(url).id, g.id);
  let pl = lead.plan(dbm, groups, dir, g.id);
  assert.deepEqual(pl.people.map(p => [p.name, p.status, p.roles.join('+')]), [['שרה לב', 'create', 'chair+treasurer'], ['בלי טלפון', 'no_phone', 'vice_chair']]);
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ?').get(g.id).c, 0);   // a plan creates nothing
  const out = lead.apply(dbm, groups, dir, g.id);
  assert.deepEqual([out.created, out.positioned], [1, 2]);
  const m = dbm.db.prepare('SELECT * FROM members WHERE group_id = ?').all(g.id);
  assert.equal(m.length, 1); assert.deepEqual([m[0].name, m[0].name_he, m[0].phone, m[0].active], ['שרה לב', 'שרה לב', '972500003001', 1]);
  const codes = dbm.db.prepare('SELECT p.code FROM member_positions mp JOIN positions p ON p.id = mp.position_id WHERE mp.member_id = ? ORDER BY p.code').all(m[0].id).map(r => r.code);
  assert.deepEqual(codes, ['chair', 'treasurer']);
  pl = lead.plan(dbm, groups, dir, g.id);
  assert.deepEqual(pl.people.map(p => p.status), ['nothing', 'no_phone']); assert.equal(pl.todo, 0);
  assert.deepEqual([lead.apply(dbm, groups, dir, g.id).created, dbm.db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ?').get(g.id).c], [0, 1]);   // idempotent
  // a member with the same phone already there gets the position added and keeps his own; a name used elsewhere is skipped
  const g2 = groups.createGroup({ name: 'Lead Two', slug: 'lead-two' }).group;
  const mid = dbm.insertMember({ name: 'Existing Person', phone: '0500003005', groupId: g2.id });
  dbm.insertMember({ name: 'שם תפוס', phone: '0500003006', groupId: g.id });
  ch.importRows(dbm.db, [{ name_he: 'ליד2', region: 'דרום', meeting_weekday: null, meeting_time: null, meeting_type: null, chair_name: 'Someone', chair_phone: '972500003005',
    vice_name: 'שם תפוס', vice_phone: '972500003099', treasurer_name: '', treasurer_phone: '', region_director_name: '', region_director_phone: '', page_url: url + '2', bni_name: '' }]);
  dir.link(dbm.db.prepare('SELECT id FROM chapters_directory WHERE page_url = ?').get(url + '2').id, g2.id);
  const p2 = lead.plan(dbm, groups, dir, g2.id);
  assert.deepEqual(p2.people.map(p => [p.status, p.member_id || null]), [['existing', mid], ['name_taken', null]]);
  lead.apply(dbm, groups, dir, g2.id);
  assert.equal(dbm.getMemberById(mid).name, 'Existing Person');
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM member_positions WHERE member_id = ?').get(mid).c, 1);
});

test('server: leadership is the owner\'s; the plan is read-only; POST needs confirm; creates members with admin positions', async () => {
  const list = (await j('/api/owner/chapters', { headers: OWNER })).body;
  const delta = list.find(r => r.name_he === 'דלתא');                              // linked to group 1 above; chair has no phone -> not creatable
  for (const tok of [tokAdmin, tokMember]) {
    assert.equal((await j('/api/owner/groups/1/leadership', { headers: { Authorization: 'Bearer ' + tok } })).status, 403);
    assert.equal((await j('/api/owner/groups/1/leadership', { method: 'POST', headers: { Authorization: 'Bearer ' + tok }, body: { confirm: true } })).status, 403);
  }
  assert.equal((await j('/api/owner/groups/1/leadership', { method: 'POST', headers: OWNER, body: {} })).status, 400);
  const plan1 = (await j('/api/owner/groups/1/leadership', { headers: OWNER })).body;
  assert.equal(plan1.people[0].status, 'no_phone'); assert.equal(plan1.todo, 0);
  const beta = list.find(r => r.name_he === 'בטא Beta'); const gid = beta.group_id;
  const before = dbm.db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ?').get(gid).c;
  assert.equal((await j(`/api/owner/groups/${gid}/leadership`, { headers: OWNER })).body.todo, 2);   // chair + treasurer (vice is empty)
  assert.equal(dbm.db.prepare('SELECT COUNT(*) c FROM members WHERE group_id = ?').get(gid).c, before);
  const done = (await j(`/api/owner/groups/${gid}/leadership`, { method: 'POST', headers: OWNER, body: { confirm: true } })).body;
  assert.deepEqual([done.created, done.positioned], [2, 2]);
  const admins = dbm.db.prepare(`SELECT m.name FROM members m JOIN member_positions mp ON mp.member_id = m.id JOIN positions p ON p.id = mp.position_id
    WHERE m.group_id = ? AND p.grants_admin = 1 ORDER BY m.name`).all(gid).map(r => r.name);
  assert.deepEqual(admins, ['אבי שמש', 'נועה גל'].sort());
  assert.equal(delta.group_id, 1);
});

test('server: stop', () => { server.kill(); waha.close(); });
