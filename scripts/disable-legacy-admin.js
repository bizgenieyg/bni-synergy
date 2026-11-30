#!/usr/bin/env node
'use strict';

// Switches the old shared ADMIN_PASSWORD off (task 18):
//   node scripts/disable-legacy-admin.js            - disable (after that only personal passwords work)
//   node scripts/disable-legacy-admin.js --status   - show the state and how many admins of group 1 have a password
//   node scripts/disable-legacy-admin.js --enable   - back on (if the admins were locked out)
// The flag lives in the DB (platform_flags). Removing ADMIN_PASSWORD from .env is the owner's own step; the server starts
// without it once the flag is set. The owner signs in only through /owner (OWNER_PASSWORD).
// Restart is not required: the server reads the flag on every request.

require('dotenv').config();
const dbm = require('../services/db');

const arg = process.argv[2] || '';
const adminsWithoutPassword = () => dbm.db.prepare(
  `SELECT m.id, m.name, m.last_login_at FROM members m
    WHERE m.group_id = ? AND m.active = 1
      AND EXISTS (SELECT 1 FROM member_positions mp JOIN positions p ON p.id = mp.position_id WHERE mp.member_id = m.id AND p.group_id = m.group_id AND p.grants_admin = 1)
      AND m.last_login_at IS NULL`).all(dbm.DEFAULT_GROUP);

if (arg === '--status') {
  const off = dbm.getFlag('legacy_admin_disabled') === '1';
  const pending = adminsWithoutPassword();
  console.log(`Legacy ADMIN_PASSWORD login: ${off ? 'DISABLED' : 'enabled'}`);
  console.log(`Admins of group ${dbm.DEFAULT_GROUP} who have not signed in with a personal password yet: ${pending.length}${pending.length ? ' (' + pending.map(m => m.name).join(', ') + ')' : ''}`);
} else if (arg === '--enable') {
  dbm.setFlag('legacy_admin_disabled', '0');
  console.log('Legacy ADMIN_PASSWORD login is enabled again.');
} else if (arg === '') {
  const pending = adminsWithoutPassword();
  if (pending.length) console.warn(`WARNING: ${pending.length} admin(s) of group ${dbm.DEFAULT_GROUP} have never signed in with a personal password: ${pending.map(m => m.name).join(', ')}`);
  dbm.setFlag('legacy_admin_disabled', '1');
  console.log('Legacy ADMIN_PASSWORD login is DISABLED. Remove ADMIN_PASSWORD from .env yourself when you are ready; sign in with personal passwords.');
} else {
  console.error('usage: node scripts/disable-legacy-admin.js [--status|--enable]');
  process.exit(2);
}
