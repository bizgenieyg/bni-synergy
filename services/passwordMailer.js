'use strict';

// Sending passwords over WhatsApp (task 18; the texts are the templates of the group, task 19):
//  - personal passwords of ADMINS: sent ONCE, by an event (welcome): a member gets an admin position in an active group, or a group is
//    activated. No timers and no retries; "send a new personal password" covers a message that did not go out;
//  - the PASSWORD OF THE GROUP: to all members, to one member, and "change the group password and send it to everybody";
//  - "Forgot password?": the group password to a member (and a new personal password too, when he is an admin).
// A plain password exists only while it is generated and in the WhatsApp message that carries it (the group password is
// kept AES-encrypted, because it must be sent again); it is never logged and never returned by an API except the admin's "Show".
//
// Ban protection of the number: batches of 10 messages, a random pause of 10-50 s between messages and 5-10 min between
// batches. Messages go through the group's own WAHA session, but only while that session is WORKING.
// Password messages do NOT depend on groups.test_mode (it belongs to the messages made from received letters): they always go to the
// phone of the member.

const BATCH = 10;
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const maskPhone = p => String(p || '').replace(/\d(?=\d{3})/g, '*');

function createPasswordMailer(deps) {
  const {
    dbm, groups, mauth,
    messages = require('./messages').createMessages({ db: dbm.db, groups, publicBase: deps.baseUrl }),   // the group's templates
    wa,                       // gid -> { sendMessage(phone, text), getSessionStatus() }
    baseUrl,                  // https://bnisynergy.biz
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    rand = rnd,
    now = Date.now,
    log = console,
    pauses = { message: [10_000, 50_000], batch: [300_000, 600_000] },
    forgotLimits = { phoneGapMs: 15 * 60_000, phoneDay: 3, ipHour: 5 },
    singleGapMs = 15 * 60_000,   // "send the group password to this member": the same member at most once per 15 min
  } = deps;
  const db = dbm.db;

  const jobs = new Map();          // groupId -> job (the last one)
  const warnings = [];             // problems that an admin should see ("Forgot password?" while WhatsApp is down)
  const warn = (gid, reason) => { warnings.unshift({ at: new Date(now()).toISOString(), group_id: gid, reason }); warnings.length = Math.min(warnings.length, 20); };

  const waStatus = async gid => { try { return (await wa(gid).getSessionStatus()) || 'UNAVAILABLE'; } catch { return 'UNAVAILABLE'; } };
  const statusName = s => (s && typeof s === 'object' ? s.status : s);

  // Delivers one text to the phone on the member's card. Throws when it did not go out.
  async function deliver(group, member, text, what) {
    const out = await wa(group.id).sendMessage(member.phone, text);
    if (out && out.skipped) throw new Error(`not sent: ${out.skipped}`);
    log.log(`[Passwords] group ${group.id} member ${member.id}: ${what} sent to ${maskPhone(member.phone)}`);
  }

  // A phone that a person with the GROUP password put on the card (changed it or created the card) and that no admin has
  // confirmed since: the personal password of an admin is never sent there automatically or on "Forgot password?".
  // (An admin who changes the phone, or reverts the change, clears it; the explicit button "send a new personal password" still works.)
  const phoneTainted = m => {
    const r = db.prepare(`SELECT by_kind FROM member_changes WHERE group_id = ? AND member_id = ? AND field IN ('phone', 'created') AND reverted_at IS NULL
                          ORDER BY id DESC LIMIT 1`).get(m.group_id, m.id);
    return !!r && r.by_kind === 'group_password';
  };

  // ─── Personal password of an admin ──────────────────────────────────────────────────────────────────
  // Generates a password, sends it, and only after a successful send stores it (mode 'set': replaces the old one,
  // 'next': waits next to the old one until the first login).
  // key: password_new (the button) | password_forgot (mode 'next') | password_admin_welcome (the first password)
  async function sendPersonal(group, member, mode = 'set', key = null) {
    if (!mauth.isAdminMember(member)) throw new Error('only admins have a personal password');
    const password = mauth.generate(member);
    const text = messages.password(group.id, key || (mode === 'next' ? 'password_forgot' : 'password_new'), member, password);
    if (!text) throw new Error('the password message is switched off');   // cannot happen: these messages cannot be switched off
    await deliver(group, member, text, mode === 'next' ? 'new personal password (forgot)' : 'personal password');
    if (mode === 'next') mauth.setNextPassword(member.id, password);
    else mauth.setPassword(member.id, password, { sent: true });
  }

  // ─── Password of the group ──────────────────────────────────────────────────────────────────────────
  const sentFor = (gid, memberId, version) => !!db.prepare('SELECT 1 FROM group_password_sends WHERE group_id = ? AND member_id = ? AND version = ?').get(gid, memberId, version);
  const markSentGroup = (gid, memberId, version) => db.prepare('INSERT OR REPLACE INTO group_password_sends (group_id, member_id, version, sent_at) VALUES (?, ?, ?, ?)')
    .run(gid, memberId, version, new Date(now()).toISOString());

  // key: password_group | password_group_changed (the same text for members and admins)
  async function sendGroup(group, member, { changed = false } = {}) {
    const password = mauth.revealGroupPassword(group.id);
    if (!password) throw new Error('the group has no password yet');
    const key = changed ? 'password_group_changed' : 'password_group';
    const text = messages.password(group.id, key, member, password);
    if (!text) throw new Error('the password message is switched off');
    const version = mauth.groupVersion(group.id);
    await deliver(group, member, text, changed ? 'new group password' : 'group password');
    markSentGroup(group.id, member.id, version);
  }

  const activeMembers = gid => db.prepare('SELECT * FROM members WHERE group_id = ? AND active = 1 ORDER BY sort_order ASC, id ASC').all(gid);

  const counts = gid => {
    const admins = mauth.admins(gid);
    const g = groups.getGroup(gid) || {};
    const all = activeMembers(gid);
    const version = mauth.groupVersion(gid);
    const sentGroup = all.filter(m => sentFor(gid, m.id, version)).length;
    return {
      members: all.length, admins: admins.length,
      with_password: admins.filter(m => m.password_hash && m.password_sent_at).length,       // admins with a working personal password
      logged_in: admins.filter(m => m.last_login_at).length,                                  // admins who have signed in
      pending: admins.filter(m => !(m.password_hash && m.password_sent_at)).length,
      group_password: { set: !!g.group_password_lookup, set_at: g.group_password_set_at || null, version, sent: sentGroup, pending: all.length - sentGroup, logins: mauth.groupLoginCounts(gid) },
    };
  };
  const snapshot = job => job && { kind: job.kind, state: job.state, total: job.total, sent: job.sent, failed: job.failed, done: job.sent + job.failed + job.skipped,
    batch: job.batch, batches: job.batches, waiting: job.waiting, next_at: job.nextAt ? new Date(job.nextAt).toISOString() : null, errors: job.errors.slice(-10), reason: job.reason || null };
  const status = gid => ({ ...counts(gid), job: snapshot(jobs.get(gid)) || null, warnings: warnings.filter(w => w.group_id === gid).slice(0, 5) });

  // Runs `handle(member)` for every id of the queue in batches. Returns at once; the job runs in the background.
  // handle returns 'skip' when the member was handled meanwhile.
  function runJob(gid, kind, queue, handle) {
    const job = { kind, state: 'running', total: queue.length, sent: 0, failed: 0, skipped: 0, batch: 1, batches: Math.ceil(queue.length / BATCH), waiting: null, nextAt: 0, errors: [] };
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
        if (!m || !m.active) { job.skipped++; continue; }
        try {
          if ((await handle(m)) === 'skip') { job.skipped++; continue; }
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
    return snapshot(job);
  }

  // Common checks before something is sent: the group exists, no other job runs, WhatsApp of the group is WORKING.
  async function precheck(gid) {
    const group = groups.getGroup(gid);
    if (!group) return { error: 'group not found', code: 404 };
    const cur = jobs.get(gid);
    if (cur && cur.state === 'running') return { already: true, job: snapshot(cur) };
    const st = statusName(await waStatus(gid));
    if (st !== 'WORKING') return { error: 'whatsapp_not_working', status: st, code: 409 };
    return { group };
  }

  // The FIRST personal password of an admin. memberId: this member has just got a position (one message, at once);
  // without memberId: the group has just been activated (all its admins, in batches). Only for an ACTIVE group and only for an admin
  // who has none yet. Not sent (WhatsApp down, wrong number): a warning for the admins, nothing is retried by itself.
  const inFlight = new Set();   // memberIds being sent right now (two saves of the positions in a row must not send twice)
  async function welcome(gid, memberId = null) {
    const group = groups.getGroup(gid);
    if (!group || group.status !== 'active') return { nothing: true };
    const queue = [];
    for (const m of mauth.withoutPassword(gid)) {
      if (memberId !== null && m.id !== memberId) continue;
      if (phoneTainted(m)) { log.warn(`[Passwords] group ${gid} member ${m.id}: the phone was set with the group password and not confirmed by an admin; no automatic password (use "send a new personal password")`); continue; }
      queue.push(m.id);
    }
    if (!queue.length) return { nothing: true };
    const st = statusName(await waStatus(gid));
    if (st !== 'WORKING') {
      log.warn(`[Passwords] group ${gid}: personal password of ${queue.length} admin(s) not sent, WhatsApp is ${st}`);
      warn(gid, `personal passwords of admins not sent: WhatsApp is ${st}`);
      return { error: 'whatsapp_not_working', status: st };
    }
    const one = async m => {
      if (inFlight.has(m.id) || (m.password_hash && m.password_sent_at)) return 'skip';   // handled meanwhile
      inFlight.add(m.id);
      try { await sendPersonal(groups.getGroup(gid) || group, m, 'set', 'password_admin_welcome'); }
      finally { inFlight.delete(m.id); }
    };
    if (memberId !== null) {
      try { return (await one(mauth.getMember(memberId))) === 'skip' ? { nothing: true } : { sent: true }; }
      catch (err) {
        log.warn(`[Passwords] group ${gid} member ${memberId}: send failed: ${String(err.message).slice(0, 160)}`);
        warn(gid, `personal password of member ${memberId} not sent`);
        return { error: 'send_failed' };
      }
    }
    const cur = jobs.get(gid);
    if (cur && cur.state === 'running') await cur.promise;
    return { started: true, job: runJob(gid, 'welcome', queue, one) };
  }

  // "Send the group password to everybody": those who have not received the CURRENT password yet (a rerun does not repeat).
  async function startGroupBroadcast(gid, { changed = false } = {}) {
    const p = await precheck(gid);
    if (!p.group) return p;
    if (!mauth.hasGroupPassword(gid)) return { error: 'the group has no password yet', code: 409 };
    const version = mauth.groupVersion(gid);
    const queue = activeMembers(gid).filter(m => !sentFor(gid, m.id, version)).map(m => m.id);
    if (!queue.length) return { nothing: true, job: snapshot(jobs.get(gid)) || null };
    const job = runJob(gid, 'group', queue, async m => {
      if (sentFor(gid, m.id, mauth.groupVersion(gid))) return 'skip';
      await sendGroup(groups.getGroup(gid) || p.group, m, { changed });
    });
    return { started: true, job };
  }

  // "Change the group password and send it to everybody": the new password works at once, the old one and all its sessions end.
  // Nothing is changed unless WhatsApp works (an admin must be able to tell the members).
  async function changeGroupPassword(gid) {
    const p = await precheck(gid);
    if (!p.group) return p;
    const password = mauth.generateGroup(p.group);
    mauth.setGroupPassword(gid, password);
    log.log(`[Passwords] group ${gid}: the group password was changed`);
    return startGroupBroadcast(gid, { changed: true });
  }

  // First password of a group that has none (the owner or an admin presses the button): generated and shown/sent afterwards.
  function initGroupPassword(gid) {
    const group = groups.getGroup(gid);
    if (!group) return { error: 'group not found', code: 404 };
    if (mauth.hasGroupPassword(gid)) return { error: 'the group already has a password', code: 409 };
    mauth.setGroupPassword(gid, mauth.generateGroup(group));
    return { success: true };
  }

  // One admin, now: the old personal password stops working as soon as the message has gone out.
  async function sendNew(gid, memberId) {
    const group = groups.getGroup(gid);
    const m = mauth.getMember(memberId);
    if (!group || !m || m.group_id !== gid) return { error: 'member not found', code: 404 };
    if (!m.active) return { error: 'member is not active', code: 400 };
    if (!mauth.isAdminMember(m)) return { error: 'only admins have a personal password', code: 400 };
    const st = statusName(await waStatus(gid));
    if (st !== 'WORKING') return { error: 'whatsapp_not_working', status: st, code: 409 };
    try { await sendPersonal(group, m, 'set'); } catch (err) { return { error: `send failed: ${String(err.message).slice(0, 120)}`, code: 502 }; }
    return { success: true };
  }

  // One member, now: "Send the group password to this member" (a new member). The same member at most once per 15 minutes.
  const lastSingle = new Map();
  async function sendGroupTo(gid, memberId) {
    const group = groups.getGroup(gid);
    const m = mauth.getMember(memberId);
    if (!group || !m || m.group_id !== gid) return { error: 'member not found', code: 404 };
    if (!m.active) return { error: 'member is not active', code: 400 };
    if (!mauth.hasGroupPassword(gid)) return { error: 'the group has no password yet', code: 409 };
    const last = lastSingle.get(m.id);
    if (last && now() - last < singleGapMs) return { error: 'too_soon', code: 429 };
    const st = statusName(await waStatus(gid));
    if (st !== 'WORKING') return { error: 'whatsapp_not_working', status: st, code: 409 };
    try { await sendGroup(group, m); } catch (err) { return { error: `send failed: ${String(err.message).slice(0, 120)}`, code: 502 }; }
    lastSingle.set(m.id, now());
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
  // A member gets the group password; an admin gets it too and, in addition, a NEW personal password (the old one keeps working
  // until he signs in with the new one). The message goes only to the phone on the card.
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
      if (!mauth.hasGroupPassword(gid)) { log.warn(`[Passwords] forgot: group ${gid} has no group password`); return { sent: false, why: 'no_group_password' }; }
      try {
        await sendGroup(group, m);
        if (mauth.isAdminMember(m)) {
          if (phoneTainted(m)) log.warn(`[Passwords] forgot: member ${m.id} is an admin but his phone came from the group password: no personal password sent`);
          else await sendPersonal(group, m, 'next');
        }
        return { sent: true };
      } catch (err) { log.warn(`[Passwords] forgot: send failed for member ${m.id}: ${String(err.message).slice(0, 120)}`); return { sent: false, why: 'send_failed' }; }
    })();
  }

  return { welcome, phoneTainted, sendNew, startGroupBroadcast, changeGroupPassword, initGroupPassword, sendGroupTo, status, forgot, jobs, warnings };
}

module.exports = { createPasswordMailer, BATCH };
