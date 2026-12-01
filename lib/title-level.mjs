/**
 * title-level.mjs — the level word of a job title as its own value.
 *
 * "Sr. Fraud Analyst II", "AVP, Model Risk" and "Senior Director of Compliance"
 * carry a level that the title text alone makes hard to filter or count. This
 * returns it separately and leaves the title untouched. The coarse tier in
 * lib/offer-fields.mjs (intern / entry / mid / senior) is a different, existing
 * field and is not changed.
 *
 * Levels, highest first: C-Level, EVP, SVP, VP, AVP, Head, Senior Director,
 * Director, Principal, Staff, Senior Manager, Manager, Lead, Sr, III, II, I,
 * Jr, Intern. First match wins; '' when the title names no level.
 */

const RULES = [
  ['C-Level', /\bchief\b.*\bofficer\b|\bc[eftio]o\b|\bcamlo\b|\bchief (?:compliance|risk|information|technology|data|financial)\b/i],
  ['EVP', /\bevp\b|\bexecutive vice president\b/i],
  ['SVP', /\bsvp\b|\bsenior vice president\b|\bsr\.? vice president\b/i],
  ['AVP', /\bavp\b|\bassistant vice president\b|\basst\.? vice president\b/i],
  ['VP', /\bvp\b|\bvice president\b/i],
  ['Head', /\bhead of\b|\bglobal head\b/i],
  ['Senior Director', /\b(?:senior|sr\.?) director\b/i],
  ['Director', /\bdirector\b|\bmd\b(?=[ ,])|\bmanaging director\b/i],
  ['Principal', /\bprincipal\b/i],
  ['Staff', /\bstaff\b(?! (?:accountant|nurse|auditor))/i],
  ['Senior Manager', /\b(?:senior|sr\.?) manager\b|\bmanager,? senior\b/i],
  ['Manager', /\bmanager\b|\bmgr\b/i],
  ['Lead', /\blead\b|\bteam lead\b/i],
  ['Sr', /\bsenior\b|\bsr\b\.?/i],
  ['III', /(?:^|[\s,(-])(?:iii|level 3|lvl 3)(?=$|[\s,)-])/i],
  ['II', /(?:^|[\s,(-])(?:ii|level 2|lvl 2)(?=$|[\s,)-])/i],
  ['I', /\S\s+(?:I|Level 1|Lvl 1)(?=$|[\s,)]|\s-\s)/],
  ['Jr', /\bjunior\b|\bjr\b\.?|\bassociate\b/i],
  ['Intern', /\bintern(?:ship)?\b|\bco-?op\b/i],
];

/**
 * @param {unknown} title
 * @returns {string} one of the level names above, or ''
 */
export function deriveTitleLevel(title) {
  if (typeof title !== 'string') return '';
  const t = title.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  for (const [level, re] of RULES) if (re.test(t)) return level;
  return '';
}
