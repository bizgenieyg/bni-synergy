'use strict';

// Background jobs for every group (task 19). One tick per ~30 s. For each ACTIVE group the rules of its schedule (table
// group_schedule, edited by the group admin) say which job is due now; the journal job_runs makes sure a job runs only once per
// meeting - also across server restarts. A failure in one group (no WhatsApp session, WAHA down, bad data) is caught inside
// that group's job, logged with the group id, and never stops the other groups. Groups in setup get no automatic actions.

const sched = require('./messageSchedule');

function createGroupScheduler({ listGroups, getRules, jobs, resolveJob = () => null, ticks = [], store, now = () => new Date(), log = console.log, logError = console.error, windowMs = 5 * 60_000 }) {
  const skipLogged = new Set();

  async function runOne(group, jobKey, meetingDate) {
    try {
      const res = await (jobs[jobKey] || resolveJob(jobKey))(group, { meetingDate });
      store.finish(group.id, jobKey, meetingDate, typeof res === 'string' ? `ok: ${res}` : 'ok');
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logError(`[Cron] group ${group.id} (${group.slug}) job "${jobKey}" failed: ${msg}`);
      store.finish(group.id, jobKey, meetingDate, `error: ${msg}`);
    }
  }

  // Returns a promise that settles when every job started by this tick finished (tests await it).
  function tick() {
    const started = [];
    let list;
    try { list = listGroups(); } catch (err) { logError(`[Cron] cannot list groups: ${err.message}`); return Promise.resolve(); }
    const t = new Date(now());
    for (const group of list) {
      if (group.status !== 'active') {
        const k = `${group.id}|${t.toISOString().slice(0, 10)}`;
        if (!skipLogged.has(k)) { skipLogged.add(k); log(`[Cron] group ${group.id} (${group.slug}) is in setup: jobs skipped`); }
        continue;
      }
      // work that is not a mailing of the schedule (idempotent by itself): the admission of new members
      for (const fn of ticks) started.push(Promise.resolve().then(() => fn(group, t)).catch(err => logError(`[Cron] group ${group.id} (${group.slug}) tick failed: ${err.message}`)));
      let rules;
      try { rules = getRules(group.id); } catch (err) { logError(`[Cron] group ${group.id}: cannot read the schedule: ${err.message}`); continue; }
      for (const rule of rules) {
        if (!rule.enabled || !(jobs[rule.job_key] || resolveJob(rule.job_key))) continue;
        let meetingDate;
        try { meetingDate = sched.dueNow(rule, group, t, windowMs); } catch (err) { logError(`[Cron] group ${group.id}: bad schedule rule ${rule.job_key}: ${err.message}`); continue; }
        if (!meetingDate) continue;
        if (!store.claim(group.id, rule.job_key, meetingDate, t)) continue;       // already run (or running) for this meeting
        log(`[Cron] group ${group.id} (${group.slug}): ${rule.job_key} (meeting ${meetingDate})`);
        started.push(runOne(group, rule.job_key, meetingDate));
      }
    }
    return Promise.allSettled(started);
  }

  function start(intervalMs = 30_000) {
    return setInterval(() => { tick(); }, intervalMs);
  }

  return { tick, start };
}

module.exports = { createGroupScheduler };
