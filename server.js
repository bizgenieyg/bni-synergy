'use strict';

require('dotenv').config();

// Fail closed: member passwords are hashed/looked up with this secret; without it nobody could sign in safely.
// Do not change it after passwords were issued: every issued password would stop working.
if (!process.env.PASSWORD_PEPPER) {
  console.error('FATAL: PASSWORD_PEPPER is not set. Set it in .env (openssl rand -hex 32) and restart (the server will not start without it).');
  process.exit(1);
}

const express              = require('express');
const cors                 = require('cors');
const path                 = require('path');
const fs                   = require('fs');
const multer               = require('multer');
const cron                 = require('node-cron');

const db       = require('./services/db');
const sheets   = require('./services/sheets');
const whatsapp = require('./services/whatsapp');
const mailIntake = require('./services/mailIntake');
const { computeVisitCounts } = require('./services/visitCounts');
const pdf      = require('./services/pdf');
const authGuard = require('./services/authGuard');
const wahaSession = require('./services/wahaSession');
const groupsService = require('./services/groups');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── Groups ───────────────────────────────────────────────────────────────────
// Group data lives in `groups`; admin routes work on req.groupId (X-Group-Id / ?group_id= is mandatory),
// public routes find the group from the member's ref or ?group=<slug>. WhatsApp uses the group's WAHA session.

const groups = groupsService.createGroups(db, { log: m => console.warn(m) });
const GROUP1 = db.DEFAULT_GROUP;
// Version of the consent text the guest form shows (stored with consent_at). Change it when the wording changes.
const CONSENT_VERSION = 'v1';
const meetingDateFor = gid => groups.meetingDateFor(gid);
// WhatsApp API of a group. Until the group is ACTIVE nothing is sent through it (guests, members, broadcasts,
// reminders): every send function skips with a log line. The status is read at call time, so caches stay valid.
const WA_SEND_FNS = new Set(['sendMessage', 'sendGroupMessage', 'sendImage', 'sendToGuest', 'sendImageToGuest', 'broadcast', 'sendWithDelay', 'sendSequence']);
const waFor = gid => {
  const g0 = groups.getGroup(gid);
  const real = whatsapp.forSession(g0 && g0.waha_session);
  return new Proxy(real, {
    get(target, key) {
      const v = target[key];
      if (!WA_SEND_FNS.has(key)) return v;
      return async (...args) => {
        const g = groups.getGroup(gid);
        if (g && g.status === 'active') return v.apply(target, args);
        console.log(`[Gate] group ${gid} (${g ? g.slug : '?'}) is in setup: "${String(key)}" skipped`);
        if (key === 'broadcast') return (args[0] || []).map(r => ({ phone: r && r.phone, status: 'skipped_group_not_active' }));
        if (key === 'sendWithDelay') return { sent: 0, failed: 0, skipped: (args[0] || []).length, errors: [] };
        return { skipped: 'group_not_active' };
      };
    },
  });
};
const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || 'https://bnisynergy.biz').replace(/\/$/, '');
const groupName = gid => (groups.getGroup(gid) || {}).name || 'BNI';
// Links that the system sends out always carry the group.
const groupLink = (gid, p, extra = '') => {
  const g = groups.getGroup(gid);
  return `${PUBLIC_BASE}${p}?${extra ? extra + '&' : ''}group=${encodeURIComponent(g ? g.slug : '')}`;
};
// Every message of the system is a template of the group (table message_templates, tab "Сообщения"): task 19.
const messages = require('./services/messages').createMessages({ db: db.db, groups, publicBase: PUBLIC_BASE, nextMeetingDate: gid => meetingDateFor(gid) });

const scheduleStore = require('./services/messageSchedule').createScheduleStore(db.db);   // schedule of the automatic mailings + journal job_runs

// Settings as the message builders and the admin UI know them: global settings plus the group's
// address / Waze / Zoom (which moved from `settings` to `groups`).
function settingsFor(gid) {
  const g = groups.getGroup(gid);
  const all = { ...db.getAllSettings(), ...db.getGroupSettings(gid) };
  if (!g) return all;
  return { ...all, meeting_location: g.address, meeting_waze_url: g.waze_url, meeting_zoom_url: g.zoom_url,
    meeting_type: g.meeting_type, meeting_time: g.meeting_time || '',
    meeting_weekday: g.meeting_weekday === null ? '' : String(g.meeting_weekday), group_name: g.name, group_slug: g.slug,
    default_language: g.default_language,
    payment_url: g.payment_url, payment_amount: g.payment_amount == null ? '' : String(g.payment_amount) };
}

// ─── Multer (photo uploads) ───────────────────────────────────────────────────

const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename:    (req, file, cb) => {
      const ext = file.mimetype === 'image/png' ? '.png' : '.jpg';
      cb(null, `member_${req.params.id}${ext}`);
    },
  }),
  limits:     { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});

// ─── Utility helpers ──────────────────────────────────────────────────────────

// ─── Middleware ───────────────────────────────────────────────────────────────

app.set('trust proxy', 1); // trust Nginx X-Forwarded-For
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Safety net: no API response ever carries a password hash or lookup, whatever row it was built from.
const SECRET_KEYS = new Set(db.SECRET_COLS);
const stripSecrets = v => {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
    const o = {};
    for (const k of Object.keys(v)) if (!SECRET_KEYS.has(k)) o[k] = stripSecrets(v[k]);
    return o;
  }
  return v;
};
app.use('/api', (req, res, next) => { const j = res.json.bind(res); res.json = body => j(stripSecrets(body)); next(); });

// ─── Admin auth ───────────────────────────────────────────────────────────────

const crypto = require('crypto');
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || '';
const mauth = require('./services/memberAuth').createMemberAuth(db, process.env.PASSWORD_PEPPER);
const auth = authGuard.createAuth({ ownerPassword: OWNER_PASSWORD, members: mauth });
if (!OWNER_PASSWORD) console.log('[Owner] OWNER_PASSWORD is not set: the owner panel (/owner, /api/owner/*) is off');
const adminAuth = auth.adminAuth;
// Task 18: ADMIN_PASSWORD no longer gives any rights. Its value becomes the password of group 1 (role "member": reads everything,
// edits the members' catalog) ONCE, while that group has no password of its own; after that the variable may be deleted from .env.
if (process.env.ADMIN_PASSWORD && !mauth.hasGroupPassword(db.DEFAULT_GROUP)) {
  try { mauth.setGroupPassword(db.DEFAULT_GROUP, process.env.ADMIN_PASSWORD); console.log('[Auth] ADMIN_PASSWORD became the password of group 1 (role "member"); remove it from .env'); }
  catch (e) { console.error('[Auth] could not turn ADMIN_PASSWORD into the group password:', e.message); }
}
const memberChanges = require('./services/memberChanges').createMemberChanges(db);
// Who made a change (for the journal): an admin by id, a person with the group password by IP, the owner.
const actorOf = req => {
  const id = auth.identify(req) || {};
  const ip = authGuard.clientIp(req);
  if (id.role === 'admin') return { kind: 'admin', memberId: id.memberId, ip };
  if (id.role === 'member') return { kind: 'group_password', ip };
  return { kind: 'owner', ip };
};

// ─── Login (task 18): a group + a password (the password of the group, or the personal password of an admin) ────────────────────────────────────────────────
// No account is named at login, so there is no per-account lockout. Instead: 10 failures / 15 min per IP (429), and when a
// group collects more than 30 failures in 15 min every attempt on that group is delayed (5 s) and a warning is logged.
// Failed attempts are logged with IP and group, never with the typed password.
// A group without a password of its own (a group created before this feature, or ADMIN_PASSWORD missing) gets a generated one:
// an admin sees it with "Show" and sends it to the members.
for (const g of groups.listGroups()) if (!mauth.hasGroupPassword(g.id)) { try { mauth.setGroupPassword(g.id, mauth.generateGroup(g)); console.log(`[Auth] group ${g.id}: a group password was generated`); } catch (e) { console.error('[Auth]', e.message); } }
const GROUP_DELAY_MS = Number(process.env.LOGIN_GROUP_DELAY_MS ?? 5000);
const memberIpLimiter = authGuard.createLoginLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
const memberGroupLimiter = authGuard.createLoginLimiter({ max: 31, windowMs: 15 * 60 * 1000 });
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
const loginGroup = body => {
  const b = body || {};
  const g = b.group_id !== undefined && /^\d+$/.test(String(b.group_id)) ? groups.getGroup(Number(b.group_id))
          : (b.group !== undefined ? groups.getGroupBySlug(b.group) : null);
  return g && g.status === 'active' ? g : null;
};

// WhatsApp password messages: batches of 10, 10-50 s between messages, 5-10 min between batches (PASSWORD_PAUSE_SCALE only shrinks them in tests)
const PAUSE_SCALE = Number(process.env.PASSWORD_PAUSE_SCALE ?? 1);
const scaled = ([a, b]) => [Math.round(a * PAUSE_SCALE), Math.round(b * PAUSE_SCALE)];
const passwordMailer = require('./services/passwordMailer').createPasswordMailer({
  dbm: db, groups, mauth, messages, baseUrl: PUBLIC_BASE,
  wa: gid => { const g = groups.getGroup(gid); return whatsapp.forSession(g && g.waha_session); },   // the group's own session
  pauses: { message: scaled([10_000, 50_000]), batch: scaled([300_000, 600_000]) },
});

// ─── Admission of new members (task 20): application -> candidate -> member (services/admission*.js) ───
const admissionChecklist = require('./services/admissionChecklist').createChecklist({ db: db.db, groups });
const admission = require('./services/admission').createAdmission({
  db: db.db, store: db, groups, messages, checklist: admissionChecklist, baseUrl: PUBLIC_BASE,
  // through the WhatsApp session of the group, one message after another with pauses (like the mailings); test_mode (letters only) does not apply
  send: async (gid, phone, text) => {
    const g = groups.getGroup(gid);
    if (!g || g.status !== 'active') throw new Error('the group is not active');
    return waFor(gid).sendMessage(phone, text);
  },
  sendGuest: async (gid, guest, text) => {                  // the consent gate of the guest messages (17d) applies
    const g = groups.getGroup(gid);
    if (!g || g.status !== 'active') throw new Error('the group is not active');
    return waFor(gid).sendToGuest(guest, text);
  },
  sendGroupPassword: async (gid, memberId) => {              // mechanism of task 18: the new member gets the password of the group
    const out = await passwordMailer.sendGroupTo(gid, memberId);
    if (out && out.error) console.error(`[Admission] group ${gid}: group password for member ${memberId}: ${out.error}`);
  },
});

app.get('/api/auth/groups', (req, res) => {
  res.json(groups.listGroups().filter(g => g.status === 'active').map(g => ({ id: g.id, slug: g.slug, name: g.name, default_language: g.default_language })));
});

app.post('/api/auth/login', async (req, res) => {
  const ip = authGuard.clientIp(req);
  if (memberIpLimiter.isBlocked(ip)) {
    res.set('Retry-After', String(memberIpLimiter.retryAfterSec(ip)));
    return res.status(429).json({ error: 'too_many_attempts' });
  }
  const group = loginGroup(req.body);
  const typed = (req.body || {}).password;
  if (!group || typeof typed !== 'string' || !typed || typed.length > 100) {
    memberIpLimiter.recordFailure(ip);
    console.warn(`[Auth] failed login ip=${ip} group=${group ? group.id : '?'} (bad request)`);
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  const gkey = String(group.id);
  if (memberGroupLimiter.isBlocked(gkey) && GROUP_DELAY_MS > 0) await sleepMs(GROUP_DELAY_MS);
  const who = mauth.login(group.id, typed);
  const gpub = { id: group.id, name: group.name, default_language: group.default_language };
  if (who && who.kind === 'admin') {
    console.log(`[Auth] login ok ip=${ip} group=${group.id} role=admin member=${who.member.id}`);
    return res.json({ token: mauth.issueToken(who.member), role: 'admin', member: { id: who.member.id, name: who.member.name }, group: gpub });
  }
  if (who && who.kind === 'group') {
    console.log(`[Auth] login ok ip=${ip} group=${group.id} role=member (group password)`);
    return res.json({ token: mauth.issueGroupToken(group.id), role: 'member', member: null, group: gpub });
  }
  memberIpLimiter.recordFailure(ip);
  const wasBlocked = memberGroupLimiter.isBlocked(gkey);
  memberGroupLimiter.recordFailure(gkey);
  if (!wasBlocked && memberGroupLimiter.isBlocked(gkey)) console.warn(`[Auth] WARNING: more than 30 failed logins in 15 min on group ${group.id}: logins to this group are slowed down`);
  console.warn(`[Auth] failed login ip=${ip} group=${group.id}`);
  res.status(401).json({ error: 'invalid_credentials' });
});

// Who am I (any staff token): the page shows the role, hides what the role cannot do and the old-password banner.
app.get('/api/auth/me', (req, res) => {
  const id = auth.identify(req);
  if (!id) return res.status(401).json({ error: 'Unauthorized' });
  const m = id.memberId ? mauth.getMember(id.memberId) : null;
  res.json({ role: id.role, member_id: id.memberId || null, group_id: id.groupId || null, name: m ? m.name : null });
});

// "Forgot password?": the answer is always the same. Everything else (limits, WhatsApp state, who is a member) goes to the log.
app.post('/api/auth/forgot', (req, res) => {
  const ip = authGuard.clientIp(req);
  const group = loginGroup(req.body);
  if (group) passwordMailer.forgot(group.id, (req.body || {}).phone, ip).catch(err => console.error('[Passwords] forgot failed:', err.message));
  res.json({ ok: true });
});

// ─── Owner panel (task 17g): its own password, token and login limiter. Off (404) without a usable OWNER_PASSWORD ──
const ownerLimiter = authGuard.createLoginLimiter({ max: 10, windowMs: 15 * 60 * 1000 });
app.use('/api/owner', (req, res, next) => auth.ownerEnabled ? next() : res.status(404).json({ error: 'not found' }));
app.post('/api/owner/login', (req, res) => {
  const ip = authGuard.clientIp(req);
  if (ownerLimiter.isBlocked(ip)) {
    res.set('Retry-After', String(ownerLimiter.retryAfterSec(ip)));
    return res.status(429).json({ error: 'Слишком много попыток входа. Попробуйте позже.' });
  }
  if (!auth.checkOwnerPassword((req.body || {}).password)) {
    ownerLimiter.recordFailure(ip);
    console.warn(`[Auth] failed OWNER login from ${ip}`);
    return res.status(401).json({ error: 'Неверный пароль' });
  }
  res.json({ token: auth.ownerToken });
});
const OWNER_PAGE = (req, res) => {
  if (!auth.ownerEnabled) return res.status(404).type('text/plain').send('Not found');
  const f = path.join(__dirname, 'public', 'dist', 'owner.html');
  if (!fs.existsSync(f)) return res.status(404).type('text/plain').send('Not found');
  res.set('X-Robots-Tag', 'noindex, nofollow').sendFile(f);
};
app.get('/owner', OWNER_PAGE);
app.get('/dist/owner.html', (req, res) => res.status(404).type('text/plain').send('Not found'));   // only through /owner

// Default-deny: every /api route needs the admin token unless it is in
// services/authGuard.js PUBLIC_ROUTES. Registered before all other /api routes.
app.use('/api', auth.guard);

// Owner router: the group comes from the route (:id), not from the group middleware below.
const { createOwnerRouter } = require('./services/ownerApi');
app.use('/api/owner', createOwnerRouter({ db, groups, passwords: passwordMailer, get waha() { return waha; } }));

// Which group a request works on.
//  - public: ?group=<slug>. An unknown group is an error (404), never silently replaced by group 1. A request with no
//    group is a legacy guest link from before groups existed (it resolves through its guest token/ref, else group 1);
//    every link the system sends out carries ?group=<slug>.
//  - admin token: the group is the group OF THE TOKEN (decided here, on the server). A browser header or parameter naming
//    another group is a 403; naming its own is harmless.
//  - owner token: works on any group but must name it (X-Group-Id or ?group_id= or ?group=<slug>): 400 otherwise.
//    The mail review queue is the exception: the owner sees all letters there.
// A staff request may only touch rows of ITS group: ids of members/guests/... of another group are 404.
app.use('/api', (req, res, next) => {
  const q = req.query;
  const role = auth.roleOf(req);
  const rawId = role ? (q.group_id ?? req.get('x-group-id')) : undefined;   // an explicit ?group_id= wins over the header
  const slug = q.group;
  if (role === 'admin' || role === 'member') {
    const gid = auth.identify(req).groupId;          // the group OF THE TOKEN, decided on the server
    if (rawId !== undefined && String(rawId) !== String(gid)) return res.status(403).json({ error: 'forbidden: not your group' });
    const own = groups.getGroup(gid);
    if (!own) return res.status(404).json({ error: 'group not found' });
    if (slug !== undefined && String(slug) !== own.slug) return res.status(403).json({ error: 'forbidden: not your group' });
    req.groupId = own.id;
    req.groupExplicit = true;
    return next();
  }
  if (rawId !== undefined) {
    if (!/^\d+$/.test(String(rawId))) return res.status(400).json({ error: 'group_id must be a number' });
    const g = groups.getGroup(Number(rawId));
    if (!g) return res.status(404).json({ error: 'group not found' });
    req.groupId = g.id;
    req.groupExplicit = true;
    return next();
  }
  if (slug !== undefined) {
    const g = groups.getGroupBySlug(slug);
    if (!g) return res.status(404).json({ error: 'group not found' });
    req.groupId = g.id;
    req.groupExplicit = role === 'owner';
    return next();
  }
  if (role === 'owner' && !/^\/mail-review(\/|$)/.test(req.path)) {
    return res.status(400).json({ error: 'group_id is required (header X-Group-Id or ?group_id=)' });
  }
  req.groupId = GROUP1;       // public legacy link without a group, or the owner on the mail queue
  next();
});

// Rows addressed by id in the URL belong to one group; with an explicit admin group they must be that group's.
const OWNED_BY_ID = [
  [/^\/api\/members\/(\d+)(?:\/|$)/, 'members', Number],
  [/^\/api\/guests\/([0-9a-f-]{36})(?:\/|$)/i, 'guests', String],
  [/^\/api\/presentations\/(\d+)(?:\/|$)/, 'presentations', Number],
  [/^\/api\/group-value\/(\d+)(?:\/|$)/, 'group_value', Number],
  [/^\/api\/meeting-stats\/(\d+)(?:\/|$)/, 'meeting_stats', Number],
];
app.use('/api', (req, res, next) => {
  if (!req.groupExplicit) return next();
  for (const [re, table, cast] of OWNED_BY_ID) {
    const m = re.exec(req.path ? '/api' + req.path : '');
    if (!m) continue;
    const row = db.db.prepare(`SELECT group_id FROM ${table} WHERE id = ?`).get(cast(m[1]));
    if (row && row.group_id !== req.groupId) return res.status(404).json({ error: 'not found in this group' });
    break;
  }
  next();
});

// A person who signed in with the GROUP password (role "member") SEES everything of his group but CHANGES only the members'
// catalog: any card (create, edit, delete = deactivate, photo, socials, phone) and "send the group password to this member"
// (except the phone and the deletion of an ADMIN's card, see below), and ADDS the numbers of a meeting (Group Value). Every other write (guests, voting, settings, messages,
// schedule, mailings, positions) is a 403.
// WhatsApp pairing (QR, code, restart) is closed to him too; he sees only the status. Every change goes to the journal.
const MEMBER_WRITES = [
  ['POST',   /^\/api\/members$/],
  ['PUT',    /^\/api\/members\/\d+$/],
  ['DELETE', /^\/api\/members\/\d+$/],
  ['PATCH',  /^\/api\/members\/\d+\/profile$/],
  ['PUT',    /^\/api\/members\/\d+\/socials$/],
  ['POST',   /^\/api\/members\/\d+\/photo$/],
  ['POST',   /^\/api\/members\/\d+\/group-password\/send$/],
  ['POST',   /^\/api\/meeting-stats$/],
  // admission of new members (task 20): the committee works with the group password; the constructor, unmarking, restoring, manual joining stay with admins
  ['POST',   /^\/api\/admission\/send$/],
  ['POST',   /^\/api\/admission\/candidates\/\d+\/(review|accept|reject|stop)$/],
  ['PATCH',  /^\/api\/admission\/candidates\/\d+\/profile$/],
  ['PUT',    /^\/api\/admission\/candidates\/\d+\/(ceremony|mentor)$/],
  ['PUT',    /^\/api\/admission\/candidates\/\d+\/steps\/\d+\/position$/],
  ['POST',   /^\/api\/admission\/candidates\/\d+\/steps\/\d+\/(done|sub)$/],
  ['POST',   /^\/api\/admission\/preview$/],     // Group Value: somebody enters the numbers during the meeting; deleting stays with admins
];
app.use('/api', (req, res, next) => {
  const id = auth.identify(req);
  if (!id || id.role !== 'member') return next();
  const p = authGuard.normalizePath('/api' + req.path);
  if (/^\/api\/waha(\/|$)/.test(p) && !(req.method === 'GET' && p === '/api/waha/status')) return res.status(403).json({ error: 'forbidden' });
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!MEMBER_WRITES.some(([m, re]) => m === req.method && re.test(p))) return res.status(403).json({ error: 'forbidden: read-only access' });
  // The cards of ADMINS (a position with grants_admin) are protected: with the group password nobody may change their phone
  // (the phone receives the personal password on "Forgot password?") or delete them. Everything else on such a card, and every
  // other card, stays open. Positions are not in the allowlist above at all.
  const target = /^\/api\/members\/(\d+)(\/|$)/.exec(p);
  if (target && ['PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const m = db.getMemberById(Number(target[1]));
    if (m && m.group_id === req.groupId && mauth.isAdminMember(m)) {
      const phoneChange = req.body && typeof req.body === 'object' && req.body.phone !== undefined && req.body.phone !== null
        && db.normalizePhone(String(req.body.phone)) !== m.phone;
      if (req.method === 'DELETE' || phoneChange) return res.status(403).json({ error: 'forbidden: only an admin can change the phone or delete the card of an admin' });
    }
  }
  next();
});

// ─── HTML pages ───────────────────────────────────────────────────────────────

app.get('/guest', (req, res) => {
  const ref = req.query.ref || '';
  let invitedByName = ref;
  const cref = req.query.cref ? admission.byGuestCode(String(req.query.cref)) : null;     // the personal guest link of a candidate (task 20)
  if (cref) invitedByName = cref.name;
  if (/^\d+$/.test(ref)) {
    const m = db.db.prepare('SELECT name FROM members WHERE id = ?').get(Number(ref));
    if (m) invitedByName = m.name;
  }
  let gid = GROUP1; // legacy link without group/ref means group 1
  if (cref) gid = cref.group_id;
  else if (/^\d+$/.test(ref) && groups.groupOfMember(Number(ref))) gid = groups.groupOfMember(Number(ref));
  else if (req.query.group !== undefined) {
    const g = groups.getGroupBySlug(req.query.group);
    if (!g) return res.status(404).type('text').send('Group not found');
    gid = g.id;
  }
  const pub = groups.publicGroup(groups.getGroup(gid)) || {};
  const html = fs.readFileSync(path.join(__dirname, 'public', 'guest.html'), 'utf8');
  const injected = html.replace('<script>', `<script>window.__REF_NAME__=${JSON.stringify(invitedByName)};\n` +
    `window.__GROUP__=${JSON.stringify({ slug: pub.slug, name: pub.name, waze_url: pub.waze_url, payment_url: pub.payment_url, payment_amount: pub.payment_amount, default_language: pub.default_language }).replace(/</g, '\\u003c')};\n`);
  res.type('html').send(injected);
});
// Sign in / forgot password (task 18). Old links to /admin without a session end up here (the admin page redirects).
const LOGIN_PAGE = (req, res) => res.set('X-Robots-Tag', 'noindex, nofollow').sendFile(path.join(__dirname, 'public', 'login.html'));
app.get('/login', LOGIN_PAGE);
app.get('/forgot', LOGIN_PAGE);
app.get('/admin',           (req, res) => {
  // Serve React SPA if built, otherwise fall back to admin.html
  const spa = path.join(__dirname, 'public', 'dist', 'index.html');
  if (fs.existsSync(spa)) return res.sendFile(spa);
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});
app.get('/confirm',         (req, res) => res.sendFile(path.join(__dirname, 'public', 'confirm.html')));
app.get('/member',          (req, res) => res.sendFile(path.join(__dirname, 'public', 'member.html')));
app.get('/voting',          (req, res) => res.sendFile(path.join(__dirname, 'public', 'voting.html')));
app.get('/profile',         (req, res) => res.sendFile(path.join(__dirname, 'public', 'profile.html')));
app.get('/members-catalog', (req, res) => res.sendFile(path.join(__dirname, 'public', 'members-catalog.html')));
app.get('/presentations',   (req, res) => res.sendFile(path.join(__dirname, 'public', 'presentations.html')));

app.use(express.static(path.join(__dirname, 'public')));

// ─── Health / test ────────────────────────────────────────────────────────────

app.get('/api/test', (req, res) => {
  const s = settingsFor(req.groupId);
  res.json({
    status:           'ok',
    nextMeeting:      meetingDateFor(req.groupId),
    totalGuests:      db.getTotalCount(req.groupId),
    meeting_location: s.meeting_location || '',
    meeting_type:     s.meeting_type     || 'offline',
    meeting_time:     s.meeting_time     || '',
  });
});

// ─── Guest registration ───────────────────────────────────────────────────────

app.post('/api/register', async (req, res) => {
  const { name, phone, specialty, type, meetingDate: bodyDate, email, consent, prefillToken } = req.body;
  // The inviter is stored by member ID; the group is the inviter's group (group 1 when unknown).
  let invitedBy = req.body.invitedBy || '';
  let invitedByMemberId = null;
  let gid = req.groupId;
  // A guest whose letter was processed already has a record; the one-time token of his link finds it (and proves its group).
  const tokenGuest = prefillToken ? db.getGuestByPrefillToken(prefillToken) : null;
  if (tokenGuest) gid = tokenGuest.group_id;
  const rawRef = req.body.invitedByMemberId ?? (/^\d+$/.test(String(invitedBy)) ? invitedBy : null);
  if (rawRef !== null && rawRef !== undefined && /^\d+$/.test(String(rawRef))) {
    const m = db.getMemberById(Number(rawRef));
    if (m) { invitedByMemberId = m.id; invitedBy = m.name; gid = m.group_id; }
  } else if (invitedBy.trim()) {
    const m = db.getAllMembers(gid).find(x => x.name.trim() === invitedBy.trim()); // exact match only
    if (m) invitedByMemberId = m.id;
  }
  // the personal link of a candidate: the inviter is the candidate (task 20); the group is his group
  let invitedByCandidateId = null;
  if (req.body.invitedByCandidateCode) {
    const cand = admission.byGuestCode(String(req.body.invitedByCandidateCode));
    if (!cand) return res.status(400).json({ error: 'The invitation link is not valid any more' });
    invitedByCandidateId = cand.id; invitedByMemberId = null; invitedBy = cand.name; gid = cand.group_id;
  }

  if (!name || !phone) {
    return res.status(400).json({ error: 'Имя и телефон обязательны' });
  }
  if (consent !== true) {
    return res.status(400).json({ error: 'Нужно согласие на получение сообщений в WhatsApp', code: 'consent_required' });
  }
  const hebrewGroup = ((groups.getGroup(gid) || {}).default_language) === 'he';
  if (!hebrewGroup && (/[\u0590-\u05FF]/.test(name) || /[\u0590-\u05FF]/.test(specialty))) {
    return res.status(400).json({ error: 'Hebrew characters not allowed in name or specialty' });
  }
  if (specialty && specialty.length > 50) {
    return res.status(400).json({ error: 'Профессия не может быть длиннее 50 символов' });
  }
  if (name.trim().split(/\s+/).filter(Boolean).length < 2) {
    return res.status(400).json({ error: 'Пожалуйста, введите имя и фамилию' });
  }

  const meetingDate = (tokenGuest && tokenGuest.meetingDate) || (bodyDate && /^\d{2}\/\d{2}\/\d{2}$/.test(bodyDate.trim()) ? bodyDate.trim() : null) || meetingDateFor(gid);

  // Deduplication: a guest who already consented is not registered twice. A record without consent (created from a
  // letter) is completed by the form instead: the guest checked his data and ticked the box.
  const dupRow = tokenGuest || db.findDuplicateGuest(meetingDate, phone, name, gid);
  const dup = dupRow ? db.getGuestById(dupRow.id) : null;
  if (dup && dup.consent_at) return res.json({ success: true, duplicate: true, id: dup.id });

  const isSub       = type === 'sub';
  const firstName   = name.split(' ')[0]; // for WA greeting

  // 1. Save to SQLite — substitutions are pre-marked as paid. The consent of this very request is stored with the guest.
  const consentAt = new Date().toISOString();
  let id;
  if (dup) {
    id = dup.id;
    db.updateGuestFromForm(id, { name, phone, specialty, email, invitedBy, invitedByMemberId });
    db.setGuestConsent(id, CONSENT_VERSION, consentAt);
  } else {
    id = db.insertGuest({
      name, phone, specialty, invitedBy, meetingDate, email: email || '',
      paid:   isSub ? 1 : 0,
      paidAt: isSub ? new Date().toISOString() : null,
      guestType: isSub ? 'sub' : 'guest',
      groupId: gid, invitedByMemberId, invitedByCandidateId, consentAt, consentVersion: CONSENT_VERSION,
    });

    // 2. Google Sheets — non-blocking (a guest from a letter already has its row)
    const paymentMethod = isSub ? `замена за ${invitedBy || '—'}` : 'онлайн';
    sheets.appendGuest({ name, phone, specialty, invitedBy, meetingDate, paymentMethod, email: email || '', sheetId: (groups.getGroup(gid) || {}).sheet_id })
      .then(sheetRow => { if (sheetRow) db.updateSheetRow(id, sheetRow); })
      .catch(err => console.error('[Sheets] appendGuest failed:', err.message));
  }
  const msgGuest = { id, phone, consent_at: consentAt };   // what the WhatsApp layer checks before any message to a guest

  // 3. WhatsApp — different message for substitutions
  const settings  = settingsFor(gid);
  // Lookup presenter for this meeting date
  const presenter = db.getPresentationByDate(meetingDate, gid);
  const waText = messages.registration(gid, { guestName: name, isSub, meetingDate, presenter });   // null = the group switched this message off

  // Helper: resolve presenter photo path
  function presenterPhotoPath(p) {
    if (!p || !p.member_photo) return null;
    const fp = path.join(__dirname, 'public', 'uploads', p.member_photo);
    return fs.existsSync(fp) ? fp : null;
  }

  if (waText) waFor(gid).sendToGuest(msgGuest, waText)
    .then(async () => {
      db.markWaSent(id);
      const photoPath = presenterPhotoPath(presenter);
      if (photoPath) {
        const caption = `${presenter.member_name}${presenter.member_profession ? '\n' + presenter.member_profession : ''}`;
        await waFor(gid).sendImageToGuest(msgGuest, photoPath, caption)
          .catch(err => console.error('[WhatsApp] sendImage (presenter) failed:', err.message));
      }
    })
    .catch(err => console.error('[WhatsApp] sendMessage failed:', err.message));

  // If confirmation blast already ran for this meeting, send confirmation WA to this new guest
  if (settings.confirmation_round1_for === meetingDate || settings.confirmation_round2_for === meetingDate) {
    const confirmMsg = messages.confirmation(gid, { id, name }, meetingDate);
    if (confirmMsg) setTimeout(() => {
      waFor(gid).sendToGuest(msgGuest, confirmMsg)
        .then(() => db.markWaSent(id))
        .catch(err => console.error('[WhatsApp] late-reg confirm failed:', err.message));
    }, 30000); // 30s delay so registration WA goes first
  }

  return res.json({ success: true, id, name, isSub });
});

// ─── Mail intake (BNI Connect "guest registered" emails, piped in by Postfix) ──

function isMeetingInPast(ddmmyy, group) {
  const [d, m, y] = ddmmyy.split('/').map(Number);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: (group && group.timezone) || 'Asia/Jerusalem' }); // YYYY-MM-DD
  const meeting = `20${String(y).padStart(2, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return meeting < today;
}

// A guest created from a letter: the only automatic side effect is the Google Sheets row (if the group has one).
// The guest himself is NOT written to: he consents in the form first (see whatsapp.sendToGuest).
function onIntakeGuestCreated(g) {
  return sheets.appendGuest({
    name: g.name, phone: g.phone, specialty: g.specialty, invitedBy: g.invitedBy, meetingDate: g.meetingDate,
    paymentMethod: g.isSub ? `замена за ${g.invitedBy || '—'}` : 'онлайн', email: g.email,
    sheetId: (groups.getGroup(g.groupId) || {}).sheet_id,
  })
    .then(sheetRow => { if (sheetRow) db.updateSheetRow(g.id, sheetRow); })
    .catch(err => console.error('[Sheets] appendGuest (mail intake) failed:', err.message));
}

function isLocalIntakeRequest(req) {
  const ip = req.socket.remoteAddress;
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  // nginx always adds X-Real-IP, so a request that went through the proxy is never accepted here
  return loopback && !req.headers['x-real-ip'] && !req.headers['x-forwarded-for'];
}

function intakeSecretOk(req) {
  const expected = process.env.MAIL_INTAKE_SECRET || '';
  const got = String(req.headers['x-intake-secret'] || '');
  const h = s => crypto.createHash('sha256').update(s).digest();
  return expected.length >= 16 && crypto.timingSafeEqual(h(got), h(expected));
}

// Letters are routed by the group name in the letter + the inviter (a member of that group); see services/mailIntake.js.
function mailIntakeDeps() {
  return {
    db, groups,
    defaultGroupId: GROUP1,
    afterCreate: onIntakeGuestCreated,
    nextMeetingDate: gid => meetingDateFor(gid),
    // groups.test_mode (group 1 only, no UI): both messages go to this phone with a service line
    testPhone: () => process.env.MAIL_INTAKE_TEST_PHONE || '',
    sendSequence: (gid, ...a) => waFor(gid).sendSequence(...a),
    isPast: isMeetingInPast,
    buildNotice: g => messages.mailNotice(g.groupId, g),          // null when the group switched the message off
    buildInvite: g => messages.mailInvite(g.groupId, g),
  };
}

app.post('/internal/mail-intake', express.raw({ type: () => true, limit: '2mb' }), async (req, res) => {
  if (!isLocalIntakeRequest(req)) return res.status(404).end();
  if (!process.env.MAIL_INTAKE_SECRET) return res.status(503).json({ error: 'MAIL_INTAKE_SECRET not configured' });
  if (!intakeSecretOk(req)) return res.status(403).json({ error: 'forbidden' });
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'send raw message with Content-Type: message/rfc822' });
  if (!req.body.length) return res.status(400).json({ error: 'empty body' });
  try {
    const out = await mailIntake.handleIncomingMail(req.body, mailIntakeDeps());
    res.json(out);
  } catch (err) {
    console.error('[MailIntake] fatal:', err.stack || err.message);
    res.status(500).json({ error: 'intake failed' });
  }
});

// The guest form opened from the link of message 2: the data of the letter, only if the group asks for it
// ("prefill_guest_form") and only until the guest has consented. The token in the link is the key.
app.get('/api/guest-prefill', (req, res) => {
  const g = db.getGuestByPrefillToken(req.query.p, req.groupId);
  const grp = g && groups.getGroup(g.group_id);
  if (!g || !grp || !grp.prefill_guest_form || g.consent_at) return res.json({});
  res.json({ name: g.name, phone: g.phone, specialty: g.specialty, email: g.email, invitedBy: g.invitedBy,
    invitedByMemberId: g.invited_by_member_id, meetingDate: g.meetingDate });
});

// ─── "Needs review" queue: letters that did not fit a group + inviter ────────────────────────────────────────
// A group admin sees and resolves only the letters of ITS group. Letters whose group is undetermined
// (group_not_found / group_ambiguous) belong to nobody: only the owner sees them, together with all the others.
const reviewScope = req => (auth.roleOf(req) === 'owner' ? null : req.groupId);
const reviewRowFor = (req, id) => {
  const row = db.getMailIntakeById(id);
  if (!row || row.status !== 'needs_review') return null;
  const scope = reviewScope(req);
  if (scope && (row.group_id !== scope || db.REVIEW_UNDETERMINED.includes(row.reason))) return null;
  return row;
};

app.get('/api/mail-review', (req, res) => {
  const scope = reviewScope(req);
  res.json({
    items: db.listMailReview(scope),
    groups: groups.listGroups().filter(g => g.status === 'active' && (!scope || g.id === scope)).map(g => ({ id: g.id, name: g.name })),
  });
});

app.post('/api/mail-review/:id/resolve', async (req, res) => {
  const row = reviewRowFor(req, req.params.id);
  if (!row) return res.status(404).json({ error: 'letter not found in the queue' });
  const group = groups.getGroup(Number(req.body && req.body.group_id));
  if (!group) return res.status(400).json({ error: 'group is required' });
  if (reviewScope(req) && group.id !== reviewScope(req)) return res.status(403).json({ error: 'forbidden: not your group' });
  if (group.status !== 'active') return res.status(400).json({ error: 'group is not active' });
  const member = db.getMemberById(Number(req.body && req.body.member_id));
  if (!member || member.group_id !== group.id || !member.active) return res.status(400).json({ error: 'the inviter must be an active member of that group' });
  const p = row.parsed;
  const f = { name: p.name || '', phones: p.phones || '', profession: p.profession || '', company: p.company || '', email: p.email || '',
    type: p.type || '', meetingDates: p.meetingDates || [], groupName: p.groupName || '', invitedBy: p.invitedByRaw || '' };
  try {
    const out = await mailIntake.createGuestAndNotify(f, { group, inviter: member }, mailIntakeDeps());
    db.resolveMailIntake(row.id, { status: out.status, guestId: out.guestId || null, groupId: group.id, notifiedAt: out.notifiedAt || null });
    res.json({ success: true, status: out.status, guestId: out.guestId || null });
  } catch (err) {
    console.error('[MailReview] resolve failed:', err.stack || err.message);
    res.status(500).json({ error: 'resolve failed' });
  }
});

app.post('/api/mail-review/:id/dismiss', (req, res) => {
  const row = reviewRowFor(req, req.params.id);
  if (!row) return res.status(404).json({ error: 'letter not found in the queue' });
  db.resolveMailIntake(row.id, { status: 'dismissed' });
  res.json({ success: true });
});

// ─── Guests API ───────────────────────────────────────────────────────────────

app.get('/api/guests', (req, res) => {
  const { date } = req.query;
  // Visit counters are computed over the whole guests table, then filtered for the response
  const all = db.getAllGuests(req.groupId);
  const counts = computeVisitCounts(all);
  const guests = date ? all.filter(g => g.meetingDate === date) : all;
  res.json(guests.map(g => ({
    ...g,
    name: g.name || `${g.firstName || ''} ${g.lastName || ''}`.trim(),
    ...(counts.get(g.id) || {}),
  })));
});

app.get('/api/meetings', (req, res) => {
  const next  = meetingDateFor(req.groupId);
  const dates = db.getMeetingDates(req.groupId).filter(d => d !== next);
  const all   = next ? [next, ...dates] : dates;
  res.json(all);
});

app.put('/api/guests/:id/paid', (req, res) => {
  const guest = db.getGuestById(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Гость не найден' });

  db.markPaid(guest.id);

  if (guest.sheetRow) {
    sheets.markPaid(guest.meetingDate, guest.sheetRow, (groups.getGroup(guest.group_id) || {}).sheet_id)
      .catch(err => console.error('[Sheets] markPaid failed:', err.message));
  }

  res.json({ success: true });
});

app.delete('/api/guests/:id', (req, res) => {
  db.db.prepare('DELETE FROM guests WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

app.patch('/api/guests/:id/wa-toggle', (req, res) => {
  const next = db.toggleWaEnabled(req.params.id);
  if (next === null) return res.status(404).json({ error: 'Гость не найден' });
  res.json({ success: true, wa_enabled: next });
});

app.patch('/api/guests/:id', (req, res) => {
  const { specialty } = req.body;
  const guest = db.getGuestById(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Гость не найден' });
  db.updateGuestSpecialty(req.params.id, specialty || '');
  res.json({ success: true });
});

// Public endpoint — no auth required
app.get('/api/guests/:id/public', (req, res) => {
  const guest = db.getGuestById(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Гость не найден' });
  const settings = settingsFor(guest.group_id);
  res.json({
    name:        guest.name || `${guest.firstName || ''} ${guest.lastName || ''}`.trim(),
    meetingDate: guest.meetingDate,
    confirmed:   guest.confirmed || 0,
    meetingType: settings.meeting_type || 'offline',
    meetingTime: settings.meeting_time || '',
    location:    settings.meeting_location || '',
    zoomUrl:     settings.meeting_zoom_url || '',
  });
});

app.post('/api/guests/:id/confirm', (req, res) => {
  const guest = db.getGuestById(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Гость не найден' });
  const status = req.body?.confirmed === -1 ? -1 : 1;
  if (status === -1) {
    db.markDeclined(guest.id);
  } else {
    db.markConfirmed(guest.id);
    if (guest.wa_enabled && guest.phone && db.claimGuideSent(guest.id)) {
      const guideText = messages.guide(guest.group_id, guest);
      if (guideText) waFor(guest.group_id).sendToGuest(guest, guideText)
        .catch(err => {
          console.error('[GuestGuide] send failed:', err.message);
          db.releaseGuideSent(guest.id);
        });
      else db.releaseGuideSent(guest.id);
    }
  }
  res.json({ success: true, confirmed: status });
});

// ─── Members API ──────────────────────────────────────────────────────────────

app.get('/api/members', (req, res) => {
  const { active } = req.query;
  const members = active === 'true'
    ? db.getActiveMembers(req.groupId)
    : db.getAllMembers(req.groupId);
  const full = auth.roleOf(req) === 'member' ? members.map(({ password_sent_at, password_set_at, last_login_at, ...rest }) => rest) : members;   // who signed in is the admins' business
  res.json(auth.isAdminRequest(req) ? full : members.map(authGuard.publicMemberList));
});

app.post('/api/members', (req, res) => {
  const { name, profession, name_he, phone, birthday } = req.body;
  if (!name) return res.status(400).json({ error: 'name обязателен' });
  if (!db.normalizePhone(phone || '')) return res.status(400).json({ error: 'Телефон участника обязателен' });
  try {
    // A deleted (inactive) card is not brought back: the person is created anew. His old card gives the name up (the name is unique).
    const gone = db.db.prepare('SELECT id, name FROM members WHERE name = ? AND active = 0 AND group_id = ?').get(String(name).trim(), req.groupId);
    if (gone) db.db.prepare('UPDATE members SET name = ? WHERE id = ?').run(`${gone.name} (deleted #${gone.id})`, gone.id);
    const id = db.insertMember({ name, profession, name_he, phone, birthday, groupId: req.groupId });
    memberChanges.record(req.groupId, id, null, memberChanges.snapshot(id), actorOf(req));
    res.json({ success: true, id });
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: 'Участник с таким именем уже существует' });
    }
    throw err;
  }
});

app.put('/api/members/reorder', adminAuth, (req, res) => {
  const { order } = req.body;
  if (!Array.isArray(order)) return res.status(400).json({ error: 'order must be an array' });
  db.reorderMembers(order.map(Number));
  res.json({ success: true });
});

app.put('/api/members/:id', (req, res) => {
  let member;
  if (req.body && typeof req.body === 'object') delete req.body.active;      // a deleted card is not brought back: it is created anew
  try { member = memberChanges.track(req.groupId, Number(req.params.id), actorOf(req), () => db.updateMember(Number(req.params.id), req.body)); }
  catch (err) {
    if (/phone is required/.test(err.message)) return res.status(400).json({ error: 'Телефон участника обязателен' });
    if (/UNIQUE/.test(err.message)) return res.status(409).json({ error: 'Участник с таким именем уже существует' });
    throw err;
  }
  if (!member) return res.status(404).json({ error: 'Участник не найден' });
  res.json({ success: true, member });
});

app.delete('/api/members/:id', (req, res) => {
  const member = db.getMemberById(Number(req.params.id));
  if (!member) return res.status(404).json({ error: 'Участник не найден' });
  memberChanges.track(req.groupId, member.id, actorOf(req), () => db.setMemberActive(member.id, 0));
  res.json({ success: true });
});

app.get('/api/members/count', (req, res) => {
  res.json({ count: db.getActiveMembers(req.groupId).length });
});

app.get('/api/members/:id', (req, res) => {
  const member = db.getMemberById(Number(req.params.id));
  if (!member) return res.status(404).json({ error: 'Участник не найден' });
  res.json(auth.isAdminRequest(req) ? member : authGuard.publicMemberProfile(member));
});

app.get('/api/members/:id/photo', (req, res) => {
  const member = db.getMemberById(Number(req.params.id));
  if (!member) return res.status(404).json({ error: 'Участник не найден' });
  res.json({ url: member.photo ? `/uploads/${member.photo}` : null });
});

app.post('/api/members/:id/photo', upload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Файл не загружен' });
  const member = db.getMemberById(Number(req.params.id));
  if (!member) return res.status(404).json({ error: 'Участник не найден' });

  // Delete old photo file if filename changed
  if (member.photo && member.photo !== req.file.filename) {
    try { fs.unlinkSync(path.join(UPLOADS_DIR, member.photo)); } catch {}
  }
  memberChanges.track(req.groupId, member.id, actorOf(req), () => db.updateMemberPhoto(member.id, req.file.filename));
  res.json({ success: true, url: `/uploads/${req.file.filename}` });
});

app.patch('/api/members/:id/profile', (req, res) => {
  const member = memberChanges.track(req.groupId, Number(req.params.id), actorOf(req), () => db.updateMemberProfile(Number(req.params.id), req.body));
  if (!member) return res.status(404).json({ error: 'Участник не найден' });
  res.json({ success: true, member: auth.isAdminRequest(req) ? member : authGuard.publicMemberProfile(member) });
});

app.get('/api/members/:id/socials', (req, res) => {
  const socials = db.getMemberSocials(Number(req.params.id));
  res.json(socials);
});

app.put('/api/members/:id/socials', (req, res) => {
  const member = db.getMemberById(Number(req.params.id));
  if (!member) return res.status(404).json({ error: 'Участник не найден' });
  const { socials } = req.body;
  if (!Array.isArray(socials)) return res.status(400).json({ error: 'socials должен быть массивом' });
  memberChanges.track(req.groupId, member.id, actorOf(req), () => db.setMemberSocials(member.id, socials.filter(s => s.platform && s.url)));
  res.json({ success: true });
});

// ─── Passwords (task 18) ───
const passwordReply = (res, out) => (out.error ? res.status(out.code || 400).json({ error: out.error, status: out.status }) : res.json(out));
const roleIs = (...roles) => (req, res, next) => { const id = auth.identify(req); return id && roles.includes(id.role) ? next() : res.status(403).json({ error: 'forbidden' }); };
// Everything about the group password is an admin's (of this group) or the owner's: the Show button, the broadcast, the change.
const staffAdmin = roleIs('admin', 'owner');
app.get('/api/passwords/status', staffAdmin, (req, res) => res.json(passwordMailer.status(req.groupId)));
// The first personal password goes out when the position is assigned (welcome); this button is for an admin who did not get it or lost it
app.post('/api/members/:id/password/send', staffAdmin, async (req, res) => passwordReply(res, await passwordMailer.sendNew(req.groupId, Number(req.params.id))));

// The group password: "Show" (decrypted, only for an admin), first password, send to all, change and send to all.
app.get('/api/group-password', staffAdmin, (req, res) => {
  const password = mauth.revealGroupPassword(req.groupId);
  console.log(`[Auth] group password shown group=${req.groupId} by=${actorOf(req).kind}`);
  res.set('Cache-Control', 'no-store').json({ set: !!password, password: password || null });
});
app.post('/api/group-password/init', staffAdmin, (req, res) => passwordReply(res, passwordMailer.initGroupPassword(req.groupId)));
app.post('/api/group-password/send', staffAdmin, async (req, res) => passwordReply(res, await passwordMailer.startGroupBroadcast(req.groupId)));
app.post('/api/group-password/change', staffAdmin, async (req, res) => passwordReply(res, await passwordMailer.changeGroupPassword(req.groupId)));
// A new member: anybody of the group (also the group-password role) may send him the group password
app.post('/api/members/:id/group-password/send', async (req, res) => passwordReply(res, await passwordMailer.sendGroupTo(req.groupId, Number(req.params.id))));

// The history of a card and "revert" (an admin of the group / the owner)
app.get('/api/members/:id/changes', staffAdmin, (req, res) => {
  const m = db.getMemberById(Number(req.params.id));
  if (!m || m.group_id !== req.groupId) return res.status(404).json({ error: 'Участник не найден' });
  res.json(memberChanges.list(req.groupId, m.id));
});

// Task 21: an admin (personal password) or the owner edits a guest; the group password (role member) gets 403 from the guard
// (it is not in MEMBER_WRITES). The journal of the changes is for admins too (the link "История" in the edit form).
const guestEdit = require('./services/guestEdit').createGuestEdit({ dbm: db });
app.put('/api/guests/:id', staffAdmin, (req, res) => {
  const out = guestEdit.edit(req.groupId, req.params.id, req.body, actorOf(req));
  if (out.error) { const { code, ...rest } = out; return res.status(code || 400).json(rest); }
  res.json(out);
});
app.get('/api/guests/:id/changes', staffAdmin, (req, res) => {
  const g = db.getGuestById(req.params.id);
  if (!g || g.group_id !== req.groupId) return res.status(404).json({ error: 'guest not found' });
  res.json(guestEdit.list(req.groupId, g.id));
});
app.post('/api/member-changes/:id/revert', staffAdmin, (req, res) => {
  const out = memberChanges.revert(req.groupId, Number(req.params.id), actorOf(req));
  passwordReply(res, out);
});

// ─── Messages (task 19): the templates of the group and the schedule of its automatic mailings ───
// Admin of the group edits; a member only reads (the write gate above answers 403); the owner edits any group (X-Group-Id).
const msgSched = require('./services/messageSchedule');
const messageDefaults = require('./services/messageDefaults');
const staffMemberId = req => { const id = auth.identify(req); return id && id.memberId ? id.memberId : null; };
const problem = (res, out) => res.status(out.code || 400).json({ error: out.error, problem: out.problem || null });

app.get('/api/messages', (req, res) => {
  const g = groups.getGroup(req.groupId);
  res.json({ language: g.default_language, templates: messages.list(req.groupId) });
});
app.get('/api/messages/:key', (req, res) => {
  const d = messages.detail(req.groupId, req.params.key);
  if (!d) return res.status(404).json({ error: 'unknown message' });
  res.json({ ...d, preview: messages.preview(req.groupId, req.params.key).text || '' });
});
app.put('/api/messages/:key', (req, res) => {
  const out = messages.save(req.groupId, req.params.key, { body: (req.body || {}).body, enabled: (req.body || {}).enabled }, staffMemberId(req));
  if (out.error) return problem(res, out);
  res.json({ success: true });
});
app.post('/api/messages/:key/reset', (req, res) => {
  const out = messages.reset(req.groupId, req.params.key, staffMemberId(req));
  if (out.error) return problem(res, out);
  res.json(out);
});
app.post('/api/messages/:key/preview', (req, res) => {
  const out = messages.preview(req.groupId, req.params.key, (req.body || {}).body);
  if (out.error) return problem(res, out);
  res.json(out);
});
// "Send a test to myself": the text of the editor (or the saved one) goes to the phone of the signed-in admin through the group's
// WhatsApp session, with the marker TEST in front. The owner (no member card) uses MAIL_INTAKE_TEST_PHONE.
async function sendTestToSelf(req, res, build) {
  const gid = req.groupId;
  const mid = staffMemberId(req);
  const phone = mid ? (mauth.getMember(mid) || {}).phone : (process.env.MAIL_INTAKE_TEST_PHONE || '');
  if (!phone) return res.status(400).json({ error: 'no phone to send the test to' });
  const out = build(gid);
  if (out.error) return problem(res, out);
  const wa = whatsapp.forSession((groups.getGroup(gid) || {}).waha_session);
  let st; try { st = await wa.getSessionStatus(); } catch { st = 'UNAVAILABLE'; }
  if (st !== 'WORKING') return res.status(409).json({ error: 'whatsapp_not_working', status: st });
  const testText = out.text;
  try { await wa.sendMessage(phone, testText); } catch (err) { return res.status(502).json({ error: `send failed: ${String(err.message).slice(0, 120)}` }); }
  res.json({ success: true });
}
app.post('/api/messages/:key/test', (req, res) => sendTestToSelf(req, res, gid => messages.testText(gid, req.params.key, (req.body || {}).body)));

// ─── The group's own messages to guests (services/customMessages.js). Same rights as above: admins and the owner write. ───
// Task 20: the staff API of the admission process and the PUBLIC personal page of a candidate (the long token in the link is the key)
const candidateUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => cb(null, `cand_${req.cand.id}_${req.fileField}_${crypto.randomBytes(4).toString('hex')}${file.mimetype === 'image/png' ? '.png' : '.jpg'}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});
const admissionApi = require('./services/admissionApi');
app.use('/api/admission', admissionApi.createStaffRouter({ admission, checklist: admissionChecklist, actorOf, identify: auth.identify }));
const candPage = admissionApi.createPageHandlers({ admission });
app.get('/api/candidate-page/:token', candPage.open, candPage.page);
app.patch('/api/candidate-page/:token/profile', candPage.open, candPage.profile);
app.post('/api/candidate-page/:token/photo', candPage.open, candPage.setField('photo'), candidateUpload.single('file'), candPage.file('photo'));
app.post('/api/candidate-page/:token/logo', candPage.open, candPage.setField('logo'), candidateUpload.single('file'), candPage.file('logo'));
app.post('/api/candidate-page/:token/applied', candPage.open, candPage.applied);
app.post('/api/candidate-page/:token/steps/:sid/done', candPage.open, candPage.done);
app.post('/api/candidate-page/:token/steps/:sid/sub', candPage.open, candPage.sub);
app.get('/candidate', (req, res) => res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }).sendFile(path.join(__dirname, 'public', 'candidate.html')));

const customMessages = require('./services/customMessages').createCustomMessages({ db: db.db, groups });
const customView = (gid, m) => {
  const g = groups.getGroup(gid);
  const nf = m.enabled ? msgSched.nextFire(m, g, new Date()) : null;
  const last = scheduleStore.runs(gid, 200).find(r => r.job_key === `custom:${m.id}`);
  return { id: m.id, title: m.title, body: m.body, enabled: !!m.enabled, kind: m.kind, days_before: m.days_before, time: m.time, after_minutes: m.after_minutes,
    next: nf ? { at: nf.at.toISOString(), text: msgSched.describe(nf.at, g, g.default_language), meeting_date: nf.meetingDate } : null,
    last_run: last ? { meeting_date: last.meeting_date, started_at: last.started_at, result: last.result } : null };
};
app.get('/api/custom-messages', (req, res) => {
  res.json({ vars: messageDefaults.CUSTOM.vars, messages: customMessages.list(req.groupId).map(m => customView(req.groupId, m)) });
});
app.post('/api/custom-messages', (req, res) => {
  const out = customMessages.create(req.groupId, req.body, staffMemberId(req));
  if (out.error) return problem(res, out);
  res.json(out);
});
app.post('/api/custom-messages/preview', (req, res) => {
  const out = messages.customPreview(req.groupId, String((req.body || {}).body ?? ''));
  if (out.error) return problem(res, out);
  res.json(out);
});
app.post('/api/custom-messages/test', (req, res) => sendTestToSelf(req, res, gid => {
  const out = messages.customPreview(gid, String((req.body || {}).body ?? ''));
  if (out.error) return out;
  const g = groups.getGroup(gid);
  return { text: `${messageDefaults.systemFor(g.default_language).test}\n\n${out.text}` };
}));
app.put('/api/custom-messages/:id', (req, res) => {
  const out = customMessages.update(req.groupId, Number(req.params.id), req.body, staffMemberId(req));
  if (out.error) return problem(res, out);
  res.json(out);
});
app.delete('/api/custom-messages/:id', (req, res) => {
  const out = customMessages.remove(req.groupId, Number(req.params.id), staffMemberId(req));
  if (out.error) return problem(res, out);
  res.json(out);
});

const scheduleView = gid => {
  const g = groups.getGroup(gid);
  const now = new Date();
  const lastRun = Object.fromEntries(scheduleStore.runs(gid, 200).reverse().map(r => [r.job_key, r]));
  return scheduleStore.rows(gid).map(r => {
    const def = messageDefaults.SCHEDULE[r.job_key] || {};
    const nf = r.enabled ? msgSched.nextFire(r, g, now) : null;
    return { job_key: r.job_key, msg: def.msg, guest: !!def.guest, enabled: !!r.enabled, kind: r.kind, days_before: r.days_before, time: r.time, after_minutes: r.after_minutes,
      next: nf ? { at: nf.at.toISOString(), text: msgSched.describe(nf.at, g, g.default_language), meeting_date: nf.meetingDate } : null,
      last_run: lastRun[r.job_key] ? { meeting_date: lastRun[r.job_key].meeting_date, started_at: lastRun[r.job_key].started_at, result: lastRun[r.job_key].result } : null };
  }).sort((a, b) => Object.keys(messageDefaults.SCHEDULE).indexOf(a.job_key) - Object.keys(messageDefaults.SCHEDULE).indexOf(b.job_key));
};
app.get('/api/schedule', (req, res) => {
  messages.seed(req.groupId);
  const g = groups.getGroup(req.groupId);
  res.json({ timezone: g.timezone, meeting_weekday: g.meeting_weekday, meeting_time: g.meeting_time, jobs: scheduleView(req.groupId) });
});
app.put('/api/schedule/:job', (req, res) => {
  const gid = req.groupId; const job = req.params.job;
  messages.seed(gid);
  const cur = scheduleStore.get(gid, job);
  if (!cur) return res.status(404).json({ error: 'unknown mailing' });
  const b = req.body || {};
  const next = { enabled: b.enabled === undefined ? cur.enabled : (b.enabled ? 1 : 0), kind: b.kind ?? cur.kind, days_before: b.days_before ?? cur.days_before,
    time: b.time ?? cur.time, after_minutes: b.after_minutes ?? cur.after_minutes };
  const bad = msgSched.validateRule(job, next, groups.getGroup(gid));
  if (bad) return res.status(400).json({ error: bad.message, code: bad.code });
  scheduleStore.save(gid, job, next, staffMemberId(req));
  res.json({ success: true, job: scheduleView(gid).find(j => j.job_key === job) });
});

app.get('/api/guests/active-count', (req, res) => {
  const next  = meetingDateFor(req.groupId);
  const count = next ? db.getGuestsByDate(next, req.groupId).length : 0;
  res.json({ count, date: next });
});

app.get('/api/guests/stats', (req, res) => {
  const dates = db.getMeetingDates(req.groupId).slice(0, 8).reverse();
  const stats  = dates.map(d => {
    const guests = db.getGuestsByDate(d, req.groupId);
    return { date: d, total: guests.length, paid: guests.filter(g => g.paid).length };
  });
  res.json(stats);
});

// ─── Public catalog ───────────────────────────────────────────────────────────

app.get('/api/catalog', (req, res) => {
  const members = db.getActiveMembers(req.groupId);
  const result  = members.map(m => ({ ...m, socials: db.getMemberSocials(m.id) }));
  res.json(auth.isAdminRequest(req) ? result : result.map(authGuard.publicCatalogMember));
});

// ─── PDF endpoints ────────────────────────────────────────────────────────────

app.get('/api/pdf/list', (req, res) => {
  const date   = req.query.date || meetingDateFor(req.groupId);
  const guests = db.getGuestsByDate(date, req.groupId);
  pdf.generateGuestList(res, guests, date, groupName(req.groupId));
});

app.get('/api/pdf/badges', (req, res) => {
  const date   = req.query.date || meetingDateFor(req.groupId);
  const guests = db.getGuestsByDate(date, req.groupId);
  pdf.generateBadges(res, guests, date, groupName(req.groupId));
});

app.get('/api/pdf/members', (req, res) => {
  const members = db.getActiveMembers(req.groupId).map(m => ({ ...m, socials: db.getMemberSocials(m.id) }));
  pdf.generateMembersCatalog(res, members, UPLOADS_DIR, groupName(req.groupId));
});

// ─── Settings ─────────────────────────────────────────────────────────────────

// While the group's meeting weekday is not set, the date is the old manual setting (group 1 only).
app.get('/api/settings/next-meeting', (req, res) => {
  res.json({ date: meetingDateFor(req.groupId), auto: groups.scheduleIsSet(req.groupId) });
});

app.patch('/api/settings/next-meeting', (req, res) => {
  if (groups.scheduleIsSet(req.groupId)) return res.status(409).json({ error: 'Дата рассчитывается по расписанию группы' });
  const { date } = req.body;
  if (!date) return res.status(400).json({ error: 'date обязателен' });
  const trimmed = String(date).trim();
  db.setGroupSetting(req.groupId, 'next_meeting_date', trimmed);
  res.json({ success: true, date: trimmed });
});

// Public: only the whitelisted keys, taken from the requested group (?group=slug, default group 1).
app.get('/api/settings', (req, res) => {
  res.json(authGuard.filterSettings(settingsFor(req.groupId), auth.isAdminRequest(req)));
});

// Address / Waze / Zoom moved to the group: writes of the old keys go there.
const GROUP_SETTING_KEYS = { meeting_location: 'address', meeting_waze_url: 'waze_url', meeting_zoom_url: 'zoom_url', meeting_type: 'meeting_type' };
const GROUP_STATE_KEYS = new Set(require('./services/groupsMigration').GROUP_SETTING_KEYS.filter(k => !['mail_intake_mode', 'mail_intake_notify_phone'].includes(k)));
app.put('/api/settings', adminAuth, (req, res) => {
  const { key, value } = req.body;
  if (!key) return res.status(400).json({ error: 'key обязателен' });
  if (GROUP_SETTING_KEYS[key]) {
    const r = groups.updateGroup(req.groupId, { [GROUP_SETTING_KEYS[key]]: value ?? '' });
    if (r.error) return res.status(400).json({ error: r.error });
    return res.json({ success: true });
  }
  if (GROUP_STATE_KEYS.has(key)) { db.setGroupSetting(req.groupId, key, value ?? ''); return res.json({ success: true }); }
  return res.status(400).json({ error: `unknown setting key "${key}"` });
});

// ─── Group settings & positions (admin) ───────────────────────────────────────

app.get('/api/group', (req, res) => {
  const g = groups.getGroup(req.groupId);
  if (!g) return res.status(404).json({ error: 'group not found' });
  const { waha_session, ...rest } = g;
  res.json({ ...rest, waha_session, next_meeting: meetingDateFor(req.groupId), schedule_set: groups.scheduleIsSet(req.groupId) });
});

app.put('/api/group', (req, res) => {
  const r = groups.updateGroup(req.groupId, req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  wavesCache.delete(req.groupId); catalogCache.delete(req.groupId); // they hold the WhatsApp session of the group
  res.json({ success: true, group: r.group, next_meeting: meetingDateFor(req.groupId) });
});

// Creating / connecting / importing / activating a group is the OWNER's job: services/ownerApi.js (/api/owner/*).

app.get('/api/positions', (req, res) => {
  res.json({ positions: groups.listPositions(req.groupId), assignments: groups.memberPositionsMap(req.groupId) });
});

app.put('/api/members/:id/positions', (req, res) => {
  const r = groups.setMemberPositions(Number(req.params.id), req.body && req.body.positions);
  if (r.error) return res.status(400).json({ error: r.error });
  passwordMailer.welcome(req.groupId, Number(req.params.id)).catch(err => console.warn('[Passwords] send failed:', err.message));   // a new admin gets his personal password, once
  res.json({ success: true, positions: r.positions });
});

// ─── Birthdays ────────────────────────────────────────────────────────────────

app.get('/api/birthdays/upcoming', (req, res) => {
  const members = db.getActiveMembers(req.groupId);
  const result  = [];
  const today   = new Date(); today.setHours(0, 0, 0, 0);

  // ±7 day window around today (covers past 7 days and next 7 days)
  if (req.query.around === 'auto') {
    const from = new Date(today); from.setDate(from.getDate() - 7);
    const to   = new Date(today); to.setDate(to.getDate() + 7);
    for (const member of members) {
      if (!member.birthday) continue;
      const parts = member.birthday.split('/');
      if (parts.length < 2) continue;
      const day = parseInt(parts[0], 10), month = parseInt(parts[1], 10);
      if (isNaN(day) || isNaN(month)) continue;
      for (const yo of [-1, 0, 1]) {
        const bday = new Date(today.getFullYear() + yo, month - 1, day);
        bday.setHours(0, 0, 0, 0);
        if (bday >= from && bday <= to) {
          result.push({ ...member, daysUntil: Math.round((bday - today) / 86_400_000) });
          break;
        }
      }
    }
    result.sort((a, b) => a.daysUntil - b.daysUntil);
    return res.json(result);
  }

  // Default: next N days from today
  const days = Math.min(parseInt(req.query.days || '14', 10), 365);
  for (const member of members) {
    if (!member.birthday) continue;
    const parts = member.birthday.split('/');
    if (parts.length < 2) continue;
    const day   = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    if (isNaN(day) || isNaN(month)) continue;
    for (const yearOffset of [0, 1]) {
      const bday = new Date(today.getFullYear() + yearOffset, month - 1, day);
      bday.setHours(0, 0, 0, 0);
      const diffDays = Math.round((bday - today) / 86_400_000);
      if (diffDays >= 0 && diffDays <= days) {
        result.push({ ...member, daysUntil: diffDays });
        break;
      }
    }
  }
  result.sort((a, b) => a.daysUntil - b.daysUntil);
  res.json(result);
});

app.post('/api/members/:id/wish-birthday', async (req, res) => {
  const member = db.getMemberById(Number(req.params.id));
  if (!member)        return res.status(404).json({ error: 'Участник не найден' });
  if (!member.phone)  return res.status(400).json({ error: 'Нет номера телефона' });

  const msg = messages.birthday(member.group_id, member);
  if (!msg) return res.status(409).json({ error: 'Сообщение выключено в настройках группы' });

  try {
    await waFor(member.group_id).sendMessage(member.phone, msg);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Voting ───────────────────────────────────────────────────────────────────

app.post('/api/voting', (req, res) => {
  const { candidateId, candidateName } = req.body;
  if (!candidateId || !candidateName) {
    return res.status(400).json({ error: 'Выберите участника' });
  }

  const gid = req.groupId;
  if (db.getGroupSetting(gid, 'voting_open') !== '1') {
    return res.status(403).json({ error: 'voting_closed' });
  }
  // the candidate must be a member of this group
  const cand = db.getMemberById(Number(candidateId));
  if (!cand || cand.group_id !== gid) return res.status(400).json({ error: 'Выберите участника' });

  const meetingDate = meetingDateFor(gid);
  db.insertAnonymousVote({ meetingDate, candidateId: Number(candidateId), candidateName, groupId: gid });

  // Auto-close when all expected voters have voted
  const voteCount = db.getVoteCount(meetingDate, gid);
  const expected  = db.getActiveMembers(gid).length + db.getGuestsByDate(meetingDate, gid).filter(g => g.wa_enabled !== 0).length;
  if (expected > 0 && voteCount >= expected) {
    db.setGroupSetting(gid, 'voting_open', '0');
  }

  res.json({ success: true });
});

app.get('/api/voting/results', (req, res) => {
  if (!req.query.date) {
    const parseDMY = d => { const p = d.split('/'); return new Date(2000 + parseInt(p[2] || 0), parseInt(p[1]) - 1, parseInt(p[0])); };
    const allDates = db.db.prepare(
      'SELECT DISTINCT meetingDate FROM votes WHERE group_id = ?'
    ).all(req.groupId).map(r => r.meetingDate)
      .sort((a, b) => parseDMY(b) - parseDMY(a));
    return res.json(allDates.map(d => ({ date: d, results: db.getVoteResults(d, req.groupId) })));
  }
  res.json(db.getVoteResults(req.query.date, req.groupId));
});

app.get('/api/voting/status', (req, res) => {
  const gid         = req.groupId;
  const meetingDate = meetingDateFor(gid);
  const open        = db.getGroupSetting(gid, 'voting_open') === '1';
  const voteCount   = db.getVoteCount(meetingDate, gid);
  const expected    = db.getActiveMembers(gid).length + db.getGuestsByDate(meetingDate, gid).filter(g => g.wa_enabled !== 0).length;
  res.json({ open, voteCount, expected, meetingDate });
});

app.post('/api/voting/open', (req, res) => {
  const gid = req.groupId;
  const meetingDate = meetingDateFor(gid);
  db.setGroupSetting(gid, 'voting_open', '1');
  db.deleteVotesByDate(meetingDate, gid);
  res.json({ success: true });

  const votingMsg = messages.votingOpenGuest(gid);

  const guestsForVoting = db.getGuestsByDate(meetingDate, gid).filter(g => g.wa_enabled === 1 && g.waSent === 1 && !g.candidate_id);   // a candidate (task 20) gets no notice, but votes
  if (votingMsg && guestsForVoting.length) {
    waFor(gid).sendWithDelay(guestsForVoting, () => votingMsg)
      .catch(err => console.error('[Voting/open] individual notify failed:', err.message));
  }

  const chatId = (groups.getGroup(gid) || {}).whatsapp_chat_id || '';
  const groupMsg = messages.votingOpenGroup(gid);
  if (chatId && groupMsg) {
    waFor(gid).sendGroupMessage(chatId, groupMsg
    ).catch(err => console.error('[Voting/open] group notify failed:', err.message));
  }
});

app.get('/api/voting/winners', (req, res) => {
  res.json(db.getLastWinners(3, req.groupId));
});

app.post('/api/voting/close', (req, res) => {
  db.setGroupSetting(req.groupId, 'voting_open', '0');
  res.json({ success: true });
});

app.post('/api/voting/reset', (req, res) => {
  db.deleteVotesByDate(meetingDateFor(req.groupId), req.groupId);
  res.json({ success: true });
});

// ─── Broadcasts ───────────────────────────────────────────────────────────────

app.post('/api/send-voting', async (req, res) => {
  const { date, votingLink } = req.body;
  if (!date || !votingLink) {
    return res.status(400).json({ error: 'date и votingLink обязательны' });
  }

  if (!messages.hasVariant(req.groupId, 'voting')) return res.status(409).json({ error: 'Сообщения выключены в настройках группы' });
  const guests  = db.getGuestsByDate(date, req.groupId).filter(g => g.wa_enabled === 1);
  const chatId  = (groups.getGroup(req.groupId) || {}).whatsapp_chat_id || '';

  res.json({ success: true, total: guests.length, groupSent: !!chatId, message: 'Рассылка запущена' });

  // Individual messages to guests (random variant per message)
  waFor(req.groupId).sendWithDelay(guests, g => messages.votingBroadcast(req.groupId, g, votingLink) || '')
  .catch(err => console.error('[Broadcast] send-voting guests error:', err.message));
});

app.post('/api/send-contacts', async (req, res) => {
  const { date, contactsText } = req.body;
  if (!date || !contactsText) {
    return res.status(400).json({ error: 'date и contactsText обязательны' });
  }

  if (!messages.hasVariant(req.groupId, 'contacts')) return res.status(409).json({ error: 'Сообщения выключены в настройках группы' });
  const guests = db.getGuestsByDate(date, req.groupId).filter(g => g.wa_enabled !== 0);
  res.json({ success: true, total: guests.length, message: 'Рассылка запущена' });

  waFor(req.groupId).broadcast(guests, g => messages.contactsBroadcast(req.groupId, g, contactsText) || '')
  .catch(err => console.error('[Broadcast] send-contacts error:', err.message));
});

app.post('/api/whatsapp/send-catalog', async (req, res) => {
  const { meeting_date } = req.body;
  if (!meeting_date) return res.status(400).json({ error: 'meeting_date обязателен' });

  if (!messages.isEnabled(req.groupId, 'catalog')) return res.status(409).json({ error: 'Сообщение выключено в настройках группы' });
  const guests = db.getGuestsByDate(meeting_date, req.groupId).filter(g => g.wa_enabled !== 0);
  res.json({ sent: guests.length });

  catalogFor(req.groupId).sendManual(meeting_date)
    .catch(err => console.error('[Broadcast] send-catalog error:', err.message));
});

app.post('/api/whatsapp/send-confirmations', async (req, res) => {
  const { meeting_date } = req.body;
  if (!meeting_date) return res.status(400).json({ error: 'meeting_date обязателен' });

  const guests = db.getGuestsByDate(meeting_date, req.groupId).filter(g => g.wa_enabled === 1 && !g.confirmed);
  if (!messages.isEnabled(req.groupId, 'confirmation')) return res.status(409).json({ error: 'Сообщение выключено в настройках группы' });
  db.setGroupSetting(req.groupId, 'confirmation_sent_for', meeting_date);
  db.setGroupSetting(req.groupId, 'confirmation_round1_for', meeting_date); // manual send enables the 30-second confirmation for late registrations
  res.json({ sent: guests.length });

  waFor(req.groupId).sendWithDelay(guests, g => messages.confirmation(req.groupId, g, meeting_date))
    .then(r => {
      console.log(`[Confirmations] Done: ${r.sent} sent, ${r.failed} failed`);
    })
    .catch(err => console.error('[Broadcast] send-confirmations error:', err.message));
});

// ─── WAHA status / reconnect ─────────────────────────────────────────────────

// ─── WAHA session control (admin only; session name is a parameter) ───────────

const DEFAULT_WAHA_SESSION = process.env.WAHA_SESSION || 'default';
const waha = wahaSession.createWahaClient({ url: process.env.WAHA_URL, apiKey: process.env.WAHA_API_KEY || '' });

const wahaRecovery = wahaSession.createAutoRecovery({
  restart: name => waha.restart(name),
  log: msg => console.log(msg),
  onProblem: (name, p) => { try { db.setSetting(`waha_last_problem:${name}`, JSON.stringify(p)); } catch {} },
});
for (const name of new Set(groups.listGroups().map(g => g.waha_session))) {
  try {
    const saved = db.getSetting(`waha_last_problem:${name}`);
    if (saved) wahaRecovery.setLastProblem(name, JSON.parse(saved));
  } catch {}
}

function wahaSessionName(req, res) {
  const groupSession = (groups.getGroup(req.groupId) || {}).waha_session;
  const name = String(req.query.session || (req.body && req.body.session) || groupSession || DEFAULT_WAHA_SESSION);
  if (!wahaSession.isValidSession(name)) { res.status(400).json({ error: 'bad session name' }); return null; }
  return name;
}

app.get('/api/waha/status', async (req, res) => {
  const name = wahaSessionName(req, res); if (!name) return;
  const { status, me } = await waha.getSession(name);
  res.json({
    session: name, status, ok: status === 'WORKING', state: wahaSession.pickWindowState(status), me,
    lastProblem: wahaRecovery.lastProblem(name), paused: wahaRecovery.isPaused(name),
  });
});

app.get('/api/waha/qr', async (req, res) => {
  const name = wahaSessionName(req, res); if (!name) return;
  // WAHA has a QR only in SCAN_QR_CODE (422 in every other status): check the status first
  const { status } = await waha.getSession(name);
  if (status !== 'SCAN_QR_CODE') return res.json({ qr: '', found: false, status });
  try {
    const qr = await waha.getQr(name);
    res.json({ qr: qr || '', found: !!qr, status });
  } catch {
    res.json({ qr: '', found: false, status: 'UNAVAILABLE' });
  }
});

app.post('/api/waha/restart', async (req, res) => {
  const name = wahaSessionName(req, res); if (!name) return;
  try {
    wahaRecovery.resume(name);
    await waha.restart(name);
    res.json({ status: 'STARTING' });
  } catch (err) {
    res.status(502).json({ error: `WAHA: ${err.message}` });
  }
});

app.post('/api/waha/logout', async (req, res) => {
  const name = wahaSessionName(req, res); if (!name) return;
  try {
    wahaRecovery.pause(name); // deliberate disconnect: do not auto-restart
    await waha.disconnect(name);
    console.log(`[WAHA] session "${name}" disconnected by admin`);
    res.json({ success: true });
  } catch (err) {
    res.status(502).json({ error: `WAHA: ${err.message}` });
  }
});

app.post('/api/waha/request-code', async (req, res) => {
  const name = wahaSessionName(req, res); if (!name) return;
  const phone = wahaSession.cleanPhoneNumber(req.body && req.body.phoneNumber);
  if (!phone) return res.status(400).json({ error: 'phoneNumber: international format, digits only' });
  try {
    const r = await waha.requestCode(name, phone);
    if (!r.ok) return res.status(r.status === 422 ? 409 : 502).json({ error: r.message || 'WAHA refused', wahaStatus: r.status });
    res.json({ code: r.code });
  } catch {
    res.status(502).json({ error: 'WAHA unavailable' });
  }
});

// Background check every 60 s: restart a FAILED / STOPPED session at most once per 5 minutes.
function startWahaWatchdog() {
  const tick = async () => {
    const sessions = [...new Set(groups.listGroups().map(g => g.waha_session))];
    for (const name of sessions) {
      try {
        const { status } = await waha.getSession(name);
        await wahaRecovery.check(name, status);
      } catch (err) {
        console.error(`[WAHA] watchdog ${name}:`, err.message); // one session failing never stops the others
      }
    }
  };
  setTimeout(tick, 15_000);
  return setInterval(tick, 60_000);
}

// ─── Presentations ────────────────────────────────────────────────────────────

app.get('/api/presentations', (req, res) => {
  res.json(db.getPresentations(null, req.groupId));
});

// GET by date: path param uses dashes (DD-MM-YY) to avoid URL slash ambiguity
app.get('/api/presentations/:date', (req, res) => {
  const date = req.params.date.replace(/-/g, '/');
  res.json(db.getPresentationByDate(date, req.groupId));
});

app.post('/api/presentations', (req, res) => {
  const { meeting_date, member_name, change_description, notes } = req.body;
  if (!meeting_date || !member_name || !change_description) {
    return res.status(400).json({ error: 'Заполните обязательные поля' });
  }
  const id = db.insertPresentation({ meeting_date, member_name, change_description, notes, groupId: req.groupId });
  res.json({ success: true, id });
});

app.put('/api/presentations/:dateOrId', (req, res) => {
  const param = req.params.dateOrId;
  if (/^\d+$/.test(param)) {
    // Legacy: update by numeric id
    const item = db.updatePresentation(Number(param), req.body);
    if (!item) return res.status(404).json({ error: 'Запись не найдена' });
    return res.json({ success: true, item });
  }
  // Calendar: upsert by date (DD-MM-YY in URL → DD/MM/YY in DB)
  const date = param.replace(/-/g, '/');
  const { member_id, member_name, notes } = req.body;
  const item = db.upsertPresentationByDate(date, { member_id, member_name, notes }, req.groupId);
  res.json({ success: true, item });
});

app.patch('/api/presentations/:id/toggle', (req, res) => {
  const next = db.togglePresentationStatus(Number(req.params.id));
  if (next === null) return res.status(404).json({ error: 'Запись не найдена' });
  res.json({ success: true, status: next });
});

app.delete('/api/presentations/:id', (req, res) => {
  db.deletePresentation(Number(req.params.id));
  res.json({ success: true });
});

// ─── Group Value ──────────────────────────────────────────────────────────────

// Must come before /api/group-value/:id to avoid route conflicts
function yearLabel(range) {
  // "2025-10-01".."2026-09-30" → "2025-26"
  return `${range.start.slice(0, 4)}-${range.end.slice(2, 4)}`;
}

function yearBucket(offset, gid) {
  const range = db.bniYearRange(offset);
  const totals = db.getGroupValueTotalsByYear(range.start, range.end, gid) || {};
  return {
    label: yearLabel(range),
    start: range.start,
    end: range.end,
    total_1on1: totals.total_1on1 || 0,
    total_referrals: totals.total_referrals || 0,
    total_deals: totals.total_deals || 0,
    total_amount: totals.total_amount || 0,
  };
}

app.get('/api/group-value/totals', (req, res) => {
  const period = req.query.period || 'all';
  const periodDays = { week: 7, month: 30, quarter: 90 };
  const days = periodDays[period];
  const t = days ? db.getGroupValueTotalsByPeriod(days, req.groupId) : db.getGroupValueTotals(req.groupId);
  res.json({
    ...(t || { total_1on1: 0, total_referrals: 0, total_deals: 0, total_amount: 0 }),
    current_year: yearBucket(0, req.groupId),
    prev_year: yearBucket(1, req.groupId),
    prev_prev_year: yearBucket(2, req.groupId),
  });
});

app.get('/api/group-value/summary', (req, res) => {
  res.json(db.getGroupValueSummary(req.groupId));
});

app.get('/api/group-value', (req, res) => {
  const { date } = req.query;
  res.json(db.getGroupValue(date || null, req.groupId));
});

app.post('/api/group-value', (req, res) => {
  const { meeting_date, member_id, member_name, meetings_1on1, referrals, closed_deals, deal_amount } = req.body;
  if (!meeting_date || !member_name) {
    return res.status(400).json({ error: 'meeting_date и member_name обязательны' });
  }
  const id = db.upsertGroupValue({
    meeting_date,
    member_id:     member_id || null,
    member_name,
    meetings_1on1: Number(meetings_1on1) || 0,
    referrals:     Number(referrals)     || 0,
    closed_deals:  Number(closed_deals)  || 0,
    deal_amount:   Number(deal_amount)   || 0,
    groupId:       req.groupId,
  });
  res.json({ success: true, id });
});

app.put('/api/group-value/:id', (req, res) => {
  const item = db.updateGroupValue(Number(req.params.id), req.body);
  if (!item) return res.status(404).json({ error: 'Запись не найдена' });
  res.json({ success: true, item });
});

app.delete('/api/group-value/:id', (req, res) => {
  db.deleteGroupValue(Number(req.params.id));
  res.json({ success: true });
});

// ─── Meeting Stats ────────────────────────────────────────────────────────────

// IMPORTANT: /api/meeting-stats/totals must come before /api/meeting-stats/:id
app.get('/api/meeting-stats/totals', adminAuth, (req, res) => {
  const period = req.query.period || 'all';
  const periodDays = { week: 7, month: 30, quarter: 90 };
  const days = periodDays[period];
  const t = db.getMeetingStatsTotals(days, req.groupId);
  res.json(t || { total_1on1: 0, total_referrals: 0, total_deals: 0, total_amount: 0 });
});

app.get('/api/meeting-stats', adminAuth, (req, res) => {
  res.json(db.getAllMeetingStats(req.groupId));
});

app.post('/api/meeting-stats', adminAuth, (req, res) => {
  const { meeting_date, meetings_1on1, referrals, closed_deals, deal_amount } = req.body;
  if (!meeting_date) return res.status(400).json({ error: 'meeting_date required' });
  const updated = db.upsertMeetingStats(meeting_date, {
    meetings_1on1: Number(meetings_1on1) || 0,
    referrals:     Number(referrals)     || 0,
    closed_deals:  Number(closed_deals)  || 0,
    deal_amount:   Number(deal_amount)   || 0,
  }, req.groupId);
  res.json({ ok: true, updated });
});

app.delete('/api/meeting-stats/:id', adminAuth, (req, res) => {
  db.deleteMeetingStats(Number(req.params.id));
  res.json({ ok: true });
});

// ─── Background jobs: one scheduler, every group in its own time zone ─────────
// When a job runs is the group's own rule (table group_schedule, defaults in services/messageDefaults.js: for a Monday
// group waves on Thursday 10:00 and Sunday 18:00, the unconfirmed list an hour after each wave, the catalog on the meeting
// day 10:00, birthdays every day 09:00). job_runs keeps one run per job and meeting: a restart never repeats a mailing.
// Each group has its own WAHA session, notify recipient and state (group_settings); a failure in one group is
// caught inside its job, logged with the group id, and the other groups carry on.

const wavesCache = new Map();
const catalogCache = new Map();
const todayIn = gid => {
  const tz = (groups.getGroup(gid) || {}).timezone || 'Asia/Jerusalem';
  const [y, m, d] = new Date().toLocaleDateString('en-CA', { timeZone: tz }).split('-');
  return `${d}/${m}/${y.slice(2)}`;
};
function wavesFor(gid) {
  if (!wavesCache.has(gid)) {
    wavesCache.set(gid, require('./services/confirmationWaves').createWaves({
      db, whatsapp: waFor(gid), getTodayStr: () => todayIn(gid),
      buildConfirmation: (g, meetingDate) => messages.confirmation(gid, g, meetingDate),
      buildUnconfirmed: (round, data) => messages.unconfirmed(gid, round, data),
      isEnabled: key => messages.isEnabled(gid, key),
      getNextMeeting: () => meetingDateFor(gid),
      groupId: gid,
      getNotifyPhone: () => groups.unconfirmedNotifyPhone(gid), // head of the notifying position; the group's own setting as fallback
    }));
  }
  return wavesCache.get(gid);
}
function catalogFor(gid) {
  if (!catalogCache.has(gid)) {
    catalogCache.set(gid, require('./services/catalogBroadcast').createCatalog({
      db, whatsapp: waFor(gid), getTodayStr: () => todayIn(gid), groupId: gid,
      getSessionStatus: () => waFor(gid).getSessionStatus(),
      buildText: guest => messages.catalog(gid, guest),
      isEnabled: () => messages.isEnabled(gid, 'catalog'),
    }));
  }
  return catalogCache.get(gid);
}

function checkBirthdaysForGroup(group) {
  const today = zonedToday(group.timezone);
  const todayStr = `${String(today.d).padStart(2, '0')}/${String(today.m).padStart(2, '0')}`;
  const stamp = `${todayStr}/${today.y}`;
  if (db.getGroupSetting(group.id, 'birthday_sent_for') === stamp) return; // once per day per group
  db.setGroupSetting(group.id, 'birthday_sent_for', stamp);

  const members = db.getMembersBirthday(todayStr, group.id);
  for (const member of members) {
    if (!member.phone) continue;
    const msg = messages.birthday(group.id, member);
    if (!msg) continue;                                   // the group switched the message off
    waFor(group.id).sendMessage(member.phone, msg)
      .then(() => console.log(`[Birthday] group ${group.id}: sent to ${member.name}`))
      .catch(err => console.error(`[Birthday] group ${group.id}: failed for ${member.name}:`, err.message));
  }
  if (members.length) console.log(`[Birthday] group ${group.id}: checked ${todayStr}: ${members.length} birthday(s)`);
}
function zonedToday(tz) { const { y, m, d } = groupsService.zonedParts(new Date(), tz); return { y, m, d }; }

const scheduler = require('./services/groupScheduler').createGroupScheduler({
  listGroups: () => groups.listGroups(),
  getRules: gid => { messages.seed(gid); return [...scheduleStore.rows(gid), ...customMessages.rules(gid)]; },   // the schedule of the group (tab "Сообщения") + its own messages
  resolveJob: key => {
    const id = require('./services/customMessages').idOfJob(key);
    return id === null ? null : (g, { meetingDate }) => customMessages.run(g, id, meetingDate, { whatsapp: waFor(g.id), messages });
  },
  ticks: [g => admission.tick(g)],                                                 // admission of new members (task 20): due messages, reminders, the check after the ceremony day
  store: scheduleStore,                                                            // journal job_runs: one run per job and meeting
  jobs: {
    'confirmation-wave-1': g => wavesFor(g.id).runConfirmationWave(1),
    'unconfirmed-list-1':  g => wavesFor(g.id).sendUnconfirmedList(1),
    'confirmation-wave-2': g => wavesFor(g.id).runConfirmationWave(2),
    'unconfirmed-list-2':  g => wavesFor(g.id).sendUnconfirmedList(2),
    'members-catalog':     g => catalogFor(g.id).runMeetingDayCron(),
    'birthdays':           g => checkBirthdaysForGroup(g),
  },
  log: m => console.log(m),
  logError: m => console.error(m),
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  startWahaWatchdog();
  scheduler.start();
  console.log(`\n🟢 BNI server running on http://localhost:${PORT}`);
  console.log(`   Guest form   : http://localhost:${PORT}/guest`);
  console.log(`   Member form  : http://localhost:${PORT}/member`);
  console.log(`   Voting       : http://localhost:${PORT}/voting`);
  console.log(`   Admin panel  : http://localhost:${PORT}/admin`);
  console.log(`   Test API     : http://localhost:${PORT}/api/test`);
  console.log(`   Next meeting : ${meetingDateFor(GROUP1) || '(not set)'}\n`);
});
