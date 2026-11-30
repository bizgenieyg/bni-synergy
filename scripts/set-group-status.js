#!/usr/bin/env node
'use strict';

// Activates or returns a group to setup:  node scripts/set-group-status.js <slug|id> active|setup
// Activation checks the same conditions as the admin button (members, hospitality head, schedule,
// letter name, WhatsApp session WORKING) and refuses with the list of what is missing.
// Only ACTIVE groups run crons, take letters and send messages.

require('dotenv').config();
const groupsService = require('../services/groups');
const groupSetup = require('../services/groupSetup');
const wahaSession = require('../services/wahaSession');
const dbm = require('../services/db');

const [ref, status] = process.argv.slice(2);
if (!ref || !['active', 'setup'].includes(status)) {
  console.error('usage: node scripts/set-group-status.js <slug|id> active|setup');
  process.exit(2);
}
(async () => {
  const groups = groupsService.createGroups(dbm);
  const g = /^\d+$/.test(ref) ? groups.getGroup(Number(ref)) : groups.getGroupBySlug(ref);
  if (!g) { console.error('error: group not found'); process.exit(1); }
  const waha = wahaSession.createWahaClient({ url: process.env.WAHA_URL, apiKey: process.env.WAHA_API_KEY || '' });
  const r = status === 'active' ? await groupSetup.activateGroup(dbm, groups, waha, g.id) : groupSetup.deactivateGroup(groups, g.id);
  if (r.error) { console.error('error: ' + r.error); process.exit(1); }
  console.log(`Group ${r.group.id} (${r.group.slug}) is now ${r.group.status}`);
})();
