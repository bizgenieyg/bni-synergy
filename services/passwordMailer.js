'use strict';

// Issuing member passwords over WhatsApp (task 18): the bulk rollout of a group, "send a new password" for one member
// and "Forgot password?". The password is generated here, goes into the message and is stored only as a hash; it is
// never logged and never returned by an API.
//
// Ban protection of the number: batches of 10 messages, a random pause of 10-50 s between messages and 5-10 min between
// batches. Messages go through the group's own WAHA session whatever the group status is (the rollout may happen while the
// group is still in setup), but only while that session is WORKING.

const TEXTS = {
  ru: {
    hello: n => `Здравствуйте, ${n}!`,
    body: g => `Это система вашей группы ${g} (BNI). Теперь вход в систему — по личному паролю.`,
    pwd: 'Ваш пароль',
    link: 'Вход',
    grp: 'Группа при входе',
    warn: 'Никому не пересылайте этот пароль.',
    test: n => `[ТЕСТ] Сообщение для: ${n}`,
  },
  he: {
    hello: n => `שלום ${n},`,
    body: g => `זו מערכת הקבוצה שלך ${g} (BNI). מעכשיו הכניסה למערכת היא באמצעות סיסמה אישית.`,
    pwd: 'הסיסמה שלך',
    link: 'כניסה',
    grp: 'קבוצה בכניסה',
    warn: 'אל תעביר את הסיסמה הזו לאף אחד.',
    test: n => `[בדיקה] הודעה עבור: ${n}`,
  },
  en: {
    hello: n => `Hello ${n},`,
    body: g => `This is the system of your group ${g} (BNI). Sign-in now uses a personal password.`,
    pwd: 'Your password',
    link: 'Sign in',
    grp: 'Group at sign-in',
    warn: 'Do not forward this password to anyone.',
    test: n => `[TEST] Message for: ${n}`,
  },
};

function buildMessage(group, member, password, link) {
  const t = TEXTS[group.default_language] || TEXTS.ru;
  const he = group.default_language === 'he';
  const name = (he && member.name_he) ? member.name_he : member.name;
  return [
    t.hello(name), '', t.body(group.name), '',
    `${t.pwd}: ${password}`, `${t.grp}: ${group.name}`, `${t.link}: ${link}`, '', t.warn,
  ].join('\n');
}

const BATCH = 10;
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const maskPhone = p => String(p || '').replace(/\d(?=\d{3})/g, '*');

function createPasswordMailer(deps) {
  const {
    dbm, groups, mauth,
    wa,                       // gid -> { sendMessage(phone, text), getSessionStatus() }
    baseUrl,                  // https://bnisynergy.biz
    testPhone = () => '',
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    rand = rnd,
    now = Date.now,
    log = console,
    pauses = { message: [10_000, 50_000], batch: [300_000, 600_000] },
    forgotLimits = { phoneGapMs: 15 * 60_000, phoneDay: 3, ipHour: 5 },
  } = deps;

  const jobs = new Map();          // groupId -> job (the last one)
  const warnings = [];             // problems that an admin should see ("Forgot password?" while WhatsApp is down)
  const warn = (gid, reason) => { warnings.unshift({ at: new Date(now()).toISOString(), group_id: gid, reason }); warnings.length = Math.min(warnings.length, 20); };

  const linkFor = g => `${baseUrl}/login?group=${encodeURIComponent(g.slug)}`;
  const waStatus = async gid => { try { return (await wa(gid).getSessionStatus()) || 'UNAVAILABLE'; } catch { return 'UNAVAILABLE'; } };
  const statusName = s => (s && typeof s === 'object' ? s.status : s);

  // Generates a password, sends it, and only after a successful send stores it (mode 'set': replaces the old one,
  // 'next': waits next to the old one until the first login). Test mode: the message goes to the test phone.
  async function sendOne(group, member, mode = 'set') {
    const password = mauth.generate(member);
    let to = member.phone;
    let text = buildMessage(group, member, password, linkFor(group));
    if (group.test_mode) {
      to = testPhone();
      if (!to) throw new Error('test mode is on but MAIL_INTAKE_TEST_PHONE is not set');
      text = `${(TEXTS[group.default_language] || TEXTS.ru).test(member.name)}\n\n${text}`;
    }
    const out = await wa(group.id).sendMessage(to, text);
    if (out && out.skipped) throw new Error(`not sent: ${out.skipped}`);
    if (mode === 'next') mauth.setNextPassword(member.id, password);
    else mauth.setPassword(member.id, password, { sent: true });
    log.log(`[Passwords] group ${group.id} member ${member.id}: ${mode === 'next' ? 'forgot' : 'new'} password sent to ${maskPhone(to)}${group.test_mode ? ' (test phone)' : ''}`);
  }

  const counts = gid => {
    const r = dbm.db.prepare(`SELECT COUNT(*) total, SUM(password_hash IS NOT NULL AND password_sent_at IS NOT NULL) sent,
      SUM(last_login_at IS NOT NULL) logged FROM members WHERE group_id = ? AND active = 1`).get(gid);
    return { members: r.total, with_password: r.sent || 0, logged_in: r.logged || 0, pending: r.total - (r.sent || 0) };
  };
  const snapshot = job => job && { state: job.state, total: job.total, sent: job.sent, failed: job.failed, done: job.sent + job.failed + job.skipped,
    batch: job.batch, batches: job.batches, waiting: job.waiting, next_at: job.nextAt ? new Date(job.nextAt).toISOString() : null, errors: job.errors.slice(-10), reason: job.reason || null };
  const status = gid => ({ ...counts(gid), job: snapshot(jobs.get(gid)) || null, warnings: warnings.filter(w => w.group_id === gid).slice(0, 5) });

  // Starts the rollout for every active member without a password. Returns at once; the job runs in the background.
  async function start(gid) {
    const group = groups.getGroup(gid);
    if (!group) return { error: 'group not found', code: 404 };
    const cur = jobs.get(gid);
    if (cur && cur.state === 'running') return { already: true, job: snapshot(cur) };
    const st = statusName(await waStatus(gid));
    if (st !== 'WORKING') return { error: 'whatsapp_not_working', status: st, code: 409 };
    const queue = mauth.withoutPassword(gid).map(m => m.id);
    if (!queue.length) return { nothing: true, job: snapshot(cur) || null };
    const job = { state: 'running', total: queue.length, sent: 0, failed: 0, skipped: 0, batch: 1, batches: Math.ceil(queue.length / BATCH), waiting: null, nextAt: 0, errors: [] };
    jobs.set(gid, job);
    job.promise = (async () => {
      let streak = 0;
      for (let i = 0; i < queue.length; i++) {
        if (i > 0) {
          const newBatch = i % BATCH === 0;
          const [lo, hi] = newBatch ? pauses.batch : pauses.message;
          const ms = rand(lo, hi);
          if (newBatch) job.batch++;
          job.waiting = newBatch ? 'batch' : 'message';
          job.nextAt = now() + ms;
          await sleep(ms);
          job.waiting = null; job.nextAt = 0;
        }
        const m = mauth.getMember(queue[i]);
        if (!m || !m.active || (m.password_hash && m.password_sent_at)) { job.skipped++; continue; }   // handled meanwhile
        try {
          await sendOne(groups.getGroup(gid) || group, m, 'set');
          job.sent++; streak = 0;
        } catch (err) {
          job.failed++; streak++;
          job.errors.push({ member_id: m.id, error: String((err && err.message) || err).slice(0, 160) });
          log.warn(`[Passwords] group ${gid} member ${m.id}: send failed: ${String((err && err.message) || err).slice(0, 160)}`);
          if (streak >= 3) { job.state = 'aborted'; job.reason = 'three failures in a row (WhatsApp down?)'; return; }
        }
      }
      job.state = 'done';
    })().catch(err => { job.state = 'aborted'; job.reason = String(err && err.message || err).slice(0, 160); });
    return { started: true, job: snapshot(job) };
  }

  // One member, now: the old password stops working as soon as the message has gone out.
  async function sendNew(gid, memberId) {
    const group = groups.getGroup(gid);
    const m = mauth.getMember(memberId);
    if (!group || !m || m.group_id !== gid) return { error: 'member not found', code: 404 };
    if (!m.active) return { error: 'member is not active', code: 400 };
    const st = statusName(await waStatus(gid));
    if (st !== 'WORKING') return { error: 'whatsapp_not_working', status: st, code: 409 };
    try { await sendOne(group, m, 'set'); } catch (err) { return { error: `send failed: ${String(err.message).slice(0, 120)}`, code: 502 }; }
    return { success: true };
  }

  // ─── "Forgot password?" ───────────────────────────────────────────────────────────────────────────────
  const byPhone = new Map();   // `${gid}:${phone}` -> [timestamps of accepted requests]
  const byIp = new Map();      // ip -> [timestamps of requests]
  const recent = (map, key, windowMs) => {
    const t = now();
    const arr = (map.get(key) || []).filter(x => t - x < windowMs);
    map.set(key, arr);
    return arr;
  };

  // The caller answers the same text whatever happens here, so everything is decided and logged in this function,
  // and the (slow) WhatsApp call runs after the answer. Resolves when it is all over (tests await it).
  function forgot(gid, phone, ip) {
    const group = groups.getGroup(gid);
    const norm = dbm.normalizePhone(phone || '');
    if (!group || !norm) return Promise.resolve({ sent: false, why: 'invalid' });
    const ipHits = recent(byIp, ip, 3_600_000);
    ipHits.push(now());
    if (ipHits.length > forgotLimits.ipHour) { log.warn(`[Passwords] forgot: ip ${ip} over the limit (group ${gid})`); return Promise.resolve({ sent: false, why: 'ip_limit' }); }
    const key = `${gid}:${norm}`;
    const hits = recent(byPhone, key, 86_400_000);
    const last = hits[hits.length - 1];
    if (hits.length >= forgotLimits.phoneDay || (last && now() - last < forgotLimits.phoneGapMs)) {
      log.warn(`[Passwords] forgot: ${maskPhone(norm)} over the limit (group ${gid})`);
      return Promise.resolve({ sent: false, why: 'phone_limit' });
    }
    hits.push(now());
    return (async () => {
      const m = mauth.byPhone(gid, norm);
      if (!m) { log.log(`[Passwords] forgot: no active member with ${maskPhone(norm)} in group ${gid}`); return { sent: false, why: 'no_member' }; }
      const st = statusName(await waStatus(gid));
      if (st !== 'WORKING') {
        log.warn(`[Passwords] forgot: WhatsApp of group ${gid} is ${st}, nothing sent`);
        warn(gid, `forgot-password request not served: WhatsApp is ${st}`);
        return { sent: false, why: 'whatsapp' };
      }
      try { await sendOne(group, m, 'next'); return { sent: true }; }
      catch (err) { log.warn(`[Passwords] forgot: send failed for member ${m.id}: ${String(err.message).slice(0, 120)}`); return { sent: false, why: 'send_failed' }; }
    })();
  }

  return { start, sendNew, status, forgot, buildMessage, jobs, warnings };
}

module.exports = { createPasswordMailer, buildMessage, TEXTS, BATCH };
