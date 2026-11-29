'use strict';

// Which group does a BNI Connect letter belong to?
// The letter says "<guest> will attend the meeting of group <NAME> on <date>" and "invited by <member>".
// Only a member of a group can invite a guest into it, so the group is found by NAME and then confirmed by the
// INVITER, who must be a member of that very group. Nothing is guessed: anything unclear goes to the review queue.

const INVISIBLE = /[​-‏‪-‮⁠-⁩﻿]/g;
const NIQQUD    = /[֑-ׇ]/g;
const QUOTES    = /["'`´“”„‟‘’‚‛״׳]/g;
const DASHES    = /[-‐-―־−]/g;
const HEBREW    = /[֐-׿]/;

// trim, one kind of space/quote/dash, lower case, no niqqud; the word "BNI" itself is not part of a group's name
function normalizeGroupName(s) {
  const t = String(s || '').replace(INVISIBLE, '').replace(/[   ]/g, ' ')
    .replace(NIQQUD, '').replace(QUOTES, '').replace(DASHES, ' ').toLowerCase();
  return t.split(/\s+/).filter(w => w && w !== 'bni').join(' ');
}

// "<Hebrew name> <Latin name>" is how BNI writes a group; the whole string and each script run can match a variant
function candidates(raw) {
  const tokens = normalizeGroupName(raw).split(' ').filter(Boolean);
  const out = new Set();
  if (tokens.length) out.add(tokens.join(' '));
  let run = [], runHeb = null;
  const flush = () => { if (run.length) out.add(run.join(' ')); run = []; };
  for (const tk of tokens) {
    const h = HEBREW.test(tk);
    if (runHeb !== null && h !== runHeb) flush();
    runHeb = h; run.push(tk);
  }
  flush();
  return [...out];
}

function variantsOf(group) {
  return new Set(String(group.mail_names || '').split(',').map(normalizeGroupName).filter(Boolean));
}

// -> { status: 'found', group } | { status: 'none' } | { status: 'ambiguous', groups: [...] }
function resolveGroup(rawName, groups) {
  const cands = candidates(rawName);
  if (!cands.length) return { status: 'none' };
  const hits = groups.filter(g => { const v = variantsOf(g); return cands.some(c => v.has(c)); });
  if (hits.length === 1) return { status: 'found', group: hits[0] };
  return hits.length ? { status: 'ambiguous', groups: hits } : { status: 'none' };
}

module.exports = { normalizeGroupName, candidates, variantsOf, resolveGroup };
