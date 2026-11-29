#!/usr/bin/env node
'use strict';

// Activates or deactivates a group:  node scripts/set-group-status.js <group id> active|draft
// Only ACTIVE groups receive BNI Connect letters and automatic WhatsApp messages (reminders, voting, catalog, birthdays).
// Activate a group only after its members, positions, guest history and WhatsApp session are in place and
// a real letter of that group has been checked.

const groupsService = require('../services/groups');
const dbm = require('../services/db');

const [id, status] = process.argv.slice(2);
if (!/^\d+$/.test(id || '') || !status) {
  console.error('usage: node scripts/set-group-status.js <group id> active|draft');
  process.exit(2);
}
const r = groupsService.createGroups(dbm).setStatus(Number(id), status);
if (r.error) { console.error('error: ' + r.error); process.exit(1); }
console.log(`Group ${r.group.id} (${r.group.slug}) is now ${r.group.status}`);
