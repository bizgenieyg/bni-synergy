#!/usr/bin/env node
'use strict';

// Creates an EMPTY group in "setup" status (no members, guests or settings are copied from any other group)
// and its WhatsApp session in WAHA. The same logic as the admin form (services/groupSetup.js).
//   node scripts/create-group.js "<name>" <slug> [timezone] [language]
// timezone defaults to Asia/Jerusalem, language to he. The WAHA session is named after the slug.
// The DB path comes from DB_PATH, WAHA from WAHA_URL / WAHA_API_KEY (as in the server).

require('dotenv').config();
const groupsService = require('../services/groups');
const groupSetup = require('../services/groupSetup');
const wahaSession = require('../services/wahaSession');
const dbm = require('../services/db');

const [name, slug, timezone, language] = process.argv.slice(2);
if (!name || !slug) {
  console.error('usage: node scripts/create-group.js "<name>" <slug> [timezone] [language]');
  process.exit(2);
}

(async () => {
  const groups = groupsService.createGroups(dbm);
  const waha = wahaSession.createWahaClient({ url: process.env.WAHA_URL, apiKey: process.env.WAHA_API_KEY || '' });
  const r = await groupSetup.createGroupWithSession(groups, waha, { name, slug, timezone, language });
  if (r.error) { console.error('error: ' + r.error); process.exit(1); }
  const g = r.group;
  console.log(`Group created: id=${g.id} slug=${g.slug} name="${g.name}" status=${g.status} waha_session=${g.waha_session} default_language=${g.default_language} timezone=${g.timezone}`);
  if (r.wahaError) console.log(`WARNING: WAHA session was not created (${r.wahaError}); create it later from the admin (Group settings).`);
  console.log(`  guest form : /guest?group=${g.slug}`);
  console.log('Next: members, positions (hospitality head), schedule, letter name, connect WhatsApp; then activate in the admin.');
})();
