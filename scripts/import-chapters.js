#!/usr/bin/env node
'use strict';

// Imports the directory of BNI Israel chapters (task 17h) from the owner's Excel into chapters_directory.
//   node scripts/import-chapters.js /var/www/bni-synergy/data/import/bni_groups_treasurers.xlsx
// The file holds names and phones of chapter leaders: it is NOT in git (data/ is ignored), the owner puts it on the server.
// Idempotent (key: page_url): a re-run updates the rows and never duplicates them; the link to a created group is kept.
// What did not parse is imported empty and listed in the report below. The report holds chapter names only (no personal data).

require('dotenv').config();
const fs = require('fs');
const dbm = require('../services/db');
const chapters = require('../services/chapters');

const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/import-chapters.js <path to bni_groups_treasurers.xlsx>'); process.exit(2); }
if (!fs.existsSync(file)) { console.error(`File not found: ${file}`); process.exit(2); }

let parsed;
try { parsed = chapters.parseDirectory(fs.readFileSync(file), dbm.normalizePhone); } catch (err) { console.error(`Cannot read the file: ${err.message}`); process.exit(1); }
const out = chapters.importRows(dbm.db, parsed.rows);
console.log(`Chapters: ${parsed.rows.length} rows read, ${out.created} created, ${out.updated} updated.`);
if (parsed.report.length) {
  console.log(`\nNot fully parsed (${parsed.report.length}) - imported with empty fields where unclear:`);
  for (const r of parsed.report) console.log(`  row ${r.row} "${r.chapter}": ${r.problems.join('; ')}`);
} else console.log('Everything parsed.');
