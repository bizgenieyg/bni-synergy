'use strict';

// Member passwords (task 18). Pure helpers, no Express. The plain password exists only while it is generated and in
// the WhatsApp message that carries it: the DB keeps a scrypt hash (verification) and an HMAC lookup (finding the member).
//
// Format: 2 Latin initials (upper case) + 6 random digits, e.g. YG482193. Unique inside a group.

const crypto = require('crypto');

// ─── Transliteration of initials (Russian and Hebrew -> Latin) ────────────────────────────────────────────

const RU = {
  а: 'A', б: 'B', в: 'V', г: 'G', д: 'D', е: 'E', ё: 'E', ж: 'Z', з: 'Z', и: 'I', й: 'Y', к: 'K', л: 'L', м: 'M',
  н: 'N', о: 'O', п: 'P', р: 'R', с: 'S', т: 'T', у: 'U', ф: 'F', х: 'H', ц: 'C', ч: 'C', ш: 'S', щ: 'S', ы: 'Y',
  э: 'E', ю: 'Y', я: 'Y',
};
const HE = {
  א: 'A', ב: 'B', ג: 'G', ד: 'D', ה: 'H', ו: 'V', ז: 'Z', ח: 'H', ט: 'T', י: 'Y', כ: 'K', ך: 'K', ל: 'L', מ: 'M',
  ם: 'M', נ: 'N', ן: 'N', ס: 'S', ע: 'A', פ: 'P', ף: 'P', צ: 'Z', ץ: 'Z', ק: 'K', ר: 'R', ש: 'S', ת: 'T',
};

function latinOf(ch) {
  const c = ch.toLowerCase();
  if (/^[a-z]$/.test(c)) return c.toUpperCase();
  return RU[c] || HE[ch] || '';
}

// First mappable letter of each of the first two words; fewer than two letters -> 'XX'.
function initialsOf(...names) {
  for (const name of names) {
    const words = String(name || '').split(/[\s\-.,]+/).filter(Boolean);
    const out = [];
    for (const w of words) {
      const l = [...w].map(latinOf).find(Boolean);
      if (l) out.push(l);
      if (out.length === 2) break;
    }
    if (out.length === 2) return out.join('');
    if (out.length === 1 && words.length === 1) {   // a one-word name: its first two letters
      const ls = [...words[0]].map(latinOf).filter(Boolean);
      if (ls.length >= 2) return ls.slice(0, 2).join('');
    }
  }
  return 'XX';
}

// ─── Password, lookup, hash ───────────────────────────────────────────────────────────────────────────────

const FORMAT = /^[A-Z]{2}\d{6}$/;
const normalize = pw => String(pw == null ? '' : pw).replace(/\s+/g, '').toUpperCase();

const randomPassword = initials => initials + String(crypto.randomInt(0, 1000000)).padStart(6, '0');

// exists(password) -> true when the password is already taken in the group (either slot). Retries until free.
function generateUnique(member, exists, { random = randomPassword, maxTries = 200 } = {}) {
  const ini = initialsOf(member.name, member.name_he);
  for (let i = 0; i < maxTries; i++) {
    const pw = random(ini);
    if (!exists(pw)) return pw;
  }
  throw new Error('could not generate a unique password');
}

// One secret (PASSWORD_PEPPER) feeds every key; HKDF-SHA256 with a distinct `info` gives each purpose its own key
const keyCache = new Map();
function deriveKey(pepper, info) {
  const k = info + '\0' + pepper;
  let v = keyCache.get(k);
  if (!v) { v = Buffer.from(crypto.hkdfSync('sha256', String(pepper), Buffer.alloc(0), info, 32)); keyCache.set(k, v); }
  return v;
}
const lookupOf = (pepper, groupId, password) =>
  crypto.createHmac('sha256', deriveKey(pepper, 'password-lookup')).update(`${groupId}:${normalize(password)}`).digest('hex');

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(normalize(password), salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const m = /^scrypt\$([0-9a-f]+)\$([0-9a-f]+)$/.exec(String(stored || ''));
  if (!m) return false;
  const want = Buffer.from(m[2], 'hex');
  const got = crypto.scryptSync(normalize(password), Buffer.from(m[1], 'hex'), want.length);
  return crypto.timingSafeEqual(got, want);
}

// ─── Session token (30 days): signed, carries member_id, group_id, role; no password inside ───────────────
// The role in the token is informational: the server decides the real role from the member's positions on every request.

const SESSION_DAYS = 30;
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const sessionKey = pepper => crypto.createHmac('sha256', pepper).update('bni-member-session-v1').digest();

function signSession(pepper, { memberId, groupId, role }, { now = Date.now, days = SESSION_DAYS } = {}) {
  const body = b64({ m: memberId, g: groupId, r: role, exp: now() + days * 86400 * 1000 });
  const sig = crypto.createHmac('sha256', sessionKey(pepper)).update(body).digest('base64url');
  return `m1.${body}.${sig}`;
}

function verifySession(pepper, token, { now = Date.now } = {}) {
  const m = /^m1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ''));
  if (!m) return null;
  const want = crypto.createHmac('sha256', sessionKey(pepper)).update(m[1]).digest();
  let got; try { got = Buffer.from(m[2], 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let p; try { p = JSON.parse(Buffer.from(m[1], 'base64url').toString()); } catch { return null; }
  if (!p || !Number.isInteger(p.m) || !Number.isInteger(p.g) || !(p.exp > now())) return null;
  return { memberId: p.m, groupId: p.g };
}

// ─── Password of the whole group (task 18): "<Name><4 digits>", e.g. Agamim4821 ──────────────────────────────────────
// The name is the group's slug (Latin by construction): letters and digits only, first letter capital.
function groupNameOf(slug) {
  const s = String(slug || '').replace(/[^A-Za-z0-9]/g, '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Group';
}
const randomGroupPassword = slug => groupNameOf(slug) + String(crypto.randomInt(0, 10000)).padStart(4, '0');
function generateGroupPassword(slug, exists, { random = randomGroupPassword, maxTries = 200 } = {}) {
  for (let i = 0; i < maxTries; i++) { const p = random(slug); if (!exists(p)) return p; }
  throw new Error('could not generate a unique group password');
}

// Session of a person who signed in with the group password: no member, role 'member'. `v` is the version of the group
// password: changing the password bumps it, and every session issued before stops working.
const groupSessionKey = pepper => crypto.createHmac('sha256', pepper).update('bni-group-session-v1').digest();
function signGroupSession(pepper, { groupId, version }, { now = Date.now, days = SESSION_DAYS } = {}) {
  const body = b64({ g: groupId, v: version, exp: now() + days * 86400 * 1000 });
  return `g1.${body}.${crypto.createHmac('sha256', groupSessionKey(pepper)).update(body).digest('base64url')}`;
}
function verifyGroupSession(pepper, token, { now = Date.now } = {}) {
  const m = /^g1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token || ''));
  if (!m) return null;
  const want = crypto.createHmac('sha256', groupSessionKey(pepper)).update(m[1]).digest();
  let got; try { got = Buffer.from(m[2], 'base64url'); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let p; try { p = JSON.parse(Buffer.from(m[1], 'base64url').toString()); } catch { return null; }
  if (!p || !Number.isInteger(p.g) || !Number.isInteger(p.v) || !(p.exp > now())) return null;
  return { groupId: p.g, version: p.v };
}

// AES-256-GCM for the group password (it must be readable again: it is sent to members). Key: HKDF of PASSWORD_PEPPER, info "group-password-enc".
const aesKey = pepper => deriveKey(pepper, 'group-password-enc');
function encryptSecret(secret, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', aesKey(secret), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `gcm1$${iv.toString('hex')}$${c.getAuthTag().toString('hex')}$${ct.toString('hex')}`;
}
function decryptSecret(secret, stored) {
  const m = /^gcm1\$([0-9a-f]{24})\$([0-9a-f]{32})\$([0-9a-f]*)$/.exec(String(stored || ''));
  if (!m) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', aesKey(secret), Buffer.from(m[1], 'hex'));
    d.setAuthTag(Buffer.from(m[2], 'hex'));
    return Buffer.concat([d.update(Buffer.from(m[3], 'hex')), d.final()]).toString('utf8');
  } catch { return null; }
}

module.exports = {
  deriveKey, groupNameOf, randomGroupPassword, generateGroupPassword, signGroupSession, verifyGroupSession, encryptSecret, decryptSecret,
  initialsOf, FORMAT, normalize, randomPassword, generateUnique, lookupOf, hashPassword, verifyPassword,
  signSession, verifySession, SESSION_DAYS,
};
