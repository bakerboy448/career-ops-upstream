/**
 * company-canon.mjs — one canonical display name per employer.
 *
 * Providers and parsers record the same employer as "Bank of America",
 * "Bank of America, N.A.", "bofa", "bankofamerica" (a Workday slug) and so on.
 * canonicalCompany() maps any of these to one name through an alias table, so
 * counts, dedup keys and the tracker agree on who the employer is.
 *
 * Canonical names are the names portals.yml already uses where one exists
 * ("RBC (Royal Bank of Canada)", "Scotiabank (BNS)"), then the best mixed-case
 * spelling seen in scan data. A name the table does not know keeps its text
 * with parentheticals and trailing legal suffixes (Inc., LLC, N.A., ...) removed
 * only when something is left, so "Mars, Inc. (Mars Petcare)" becomes "Mars"
 * but an unknown "Acme Holdings" stays as written.
 *
 * Pure and idempotent: canonicalCompany(canonicalCompany(x)) === canonicalCompany(x).
 */

// Canonical display names. Keys are derived (companyKey) so spelling, case,
// punctuation, parentheticals and legal suffixes never need their own entry.
const CANONICAL = [
  'Accenture', 'Acrisure', 'Addi', 'Affirm', 'AIG', 'Airwallex', 'Alliant Credit Union', 'Alloy', 'Ally', 'Alpaca',
  'Amentum', 'American Bankers Association', 'American Express', 'AML RightSource', 'Amount', 'Analog Devices',
  'Armanino', 'Associated Bank', 'Avant', 'Baker Tilly', 'Banamex', 'Bank of America', 'Bank of China USA (BOCUSA)',
  'Barclays US', 'BECU', 'Belmont Bank & Trust', 'Block', 'BMO', 'BNY', 'Brex', 'Brown & Brown', 'Busey Bank',
  'Byline Bank', 'Capital One', 'Cboe Global Markets', 'Centier Bank', 'Charles Schwab', 'Chime', 'CIBC', 'Circle',
  'Cisco', 'Citi', 'Citizens Bank', 'CME Group', 'Coinbase', 'Coinflow Labs', 'College Board', 'Column',
  'Commerce Bank', 'ComplyAdvantage', 'Concora Credit', 'Cotiviti', 'Crowe', 'Crypto.com', 'Databricks', 'Deloitte',
  'Desjardins', 'Deutsche Bank', 'Dexcom', 'Disney', 'DraftKings', 'Dyson', 'ECMC Group', 'Enova',
  'Ensemble Health Partners', 'Epiq Systems', 'Equifax', 'Exelixis', 'Exiger', 'EXL Service', 'EY', 'Feedzai',
  'Fenergo', 'FICO', 'Fifth Third Bank', 'FINRA', 'Fireblocks', 'First Horizon', 'FIS', 'Fiserv', 'Flagstar',
  'GE Vernova', 'Genuine Parts Company', 'Genworth', 'Global Payments (Worldpay)', 'GoFundMe', 'Grant Thornton',
  'GreenState Credit Union', 'Guidehouse', 'Hitachi Digital Services', 'Hummingbird', 'Huntington Bank',
  'Huron Consulting Group', 'Inizio Engage', 'Inland Bank', 'Invenergy', 'Jobgether', 'JPMorgan Chase',
  'K2 Integrity', 'KeyBank', 'KOHO', 'KPMG', 'Kraken', 'LeafLink', 'Lendable', 'LexisNexis Risk Solutions (Bridger)',
  'LHV UK', 'Life Fitness / Hammer Strength', 'M&T Bank', 'M1 Finance', 'Marqeta', 'Mars', 'Mastercard', 'Mercury',
  'MGM Resorts International', 'Midland States Bank', 'Mizuho Americas', 'Morgan Stanley', 'Morningstar', 'MUFG',
  'NAMSA', 'Navy Federal Credit Union', 'Neurocrine Biosciences', 'NICE Actimize', 'Nordea', 'Northern Trust',
  'NVIDIA', 'OfficeRnD', 'OKX', 'Old National Bank', 'OnePay', 'OppFi', 'Pathward', 'Paxos', 'PayPal', 'Phantom',
  'Plaid', 'Pluralsight', 'PNC', 'Poshmark', 'Protiviti', 'PwC', 'Quantexa', 'Quicken Loans / Rocket Loans', 'Ramp',
  'Raymond James', 'RBC (Royal Bank of Canada)', 'Regions Bank', 'Remitly', 'Repligen',
  'RGA (Reinsurance Group of America)', 'Robinhood', 'Roblox', 'RSM US', 'Rush Street Interactive',
  'Santander US', 'Sardine', 'SAS', 'SchoolsFirst Federal Credit Union', 'Scotiabank (BNS)', 'Slash', 'SMBC Americas',
  'Socure', 'SoFi', 'SouthState Bank', "State Employees' Credit Union (SECU, NC)", 'State of Delaware', 'State Street',
  'Stifel', 'Stripe', 'Sunrun', 'Synchrony', 'Synovus', 'TD Bank', 'The Baldwin Group', 'The Hartford',
  'Tiger Analytics', 'TransUnion', 'Truist', 'Tyme', 'UMB Bank', 'Unit21', 'Upstart', 'US Bank', 'Virtusa', 'Visa',
  'VyStar Credit Union', 'Wells Fargo', 'WeTravel', 'Western Union', 'Wintrust', 'Yellow Card',
  'Chainalysis', 'Consumers Credit Union', 'Featurespace', 'First American Bank', 'Gemini', 'Great Lakes Credit Union',
  'Hawk AI', 'Lucinity', 'Marquette Bank', 'Napier AI', 'Old Second Bancorp', 'Oracle (FCCM)', 'Republic Bank of Chicago',
  'Selfreliance Federal Credit Union', 'ThetaRay', 'Verafin (Nasdaq)', 'BCU',
];

// Extra spellings whose key differs from the canonical name's key.
const ALIASES = {
  'Bank of America': ['bofa', 'bac'],
  BMO: ['BMO Financial Group', 'BMO Harris'],
  Chime: ['Chime Financial'],
  'Fifth Third Bank': ['fifththird', 'Fifth Third'],
  'Genuine Parts Company': ['genpt', 'Genuine Parts Company (NAPA)'],
  'Huntington Bank': ['huntington', 'Huntington Bancshares'],
  'Huron Consulting Group': ['huron'],
  'Life Fitness / Hammer Strength': ['lifefitness'],
  'LexisNexis Risk Solutions (Bridger)': ['lexisnexis risk'],
  'M&T Bank': ['m and t bank', 'mtbank'],
  'Morgan Stanley': ['ms'],
  'NICE Actimize': ['nice'],
  'Northern Trust': ['ntrs'],
  PNC: ['PNC Financial Services'],
  'Quicken Loans / Rocket Loans': ['quickenloans'],
  'RGA (Reinsurance Group of America)': ['rgare'],
  'RSM US': ['rsm'],
  'TD Bank': ['td'],
  'The Baldwin Group': ['baldwin'],
  'US Bank': ['u s bank', 'usbank'],
  Wintrust: ['Wintrust Financial'],
  'EXL Service': ['exl'],
  'Inizio Engage': ['inizio'],
  'FIS': ['FIS Global'],
  'State Employees\' Credit Union (SECU, NC)': ['state employees credit union'],
  'Citi': ['Citi (Banamex)'],
  'GE Vernova': ['gevernova'],
  'Kraken': ['Kraken (Payward)'],
  'Slash': ['slash financial'],
  'MGM Resorts International': ['mgmresorts'],
  'Invenergy': ['invenergyllc'],
};

const LEGAL_SUFFIX = /[\s,]+(?:inc|incorporated|llc|l\.l\.c|llp|lp|corp|corporation|n\.?a|ltd|limited|plc|co|gmbh|s\.?a)\.?$/i;

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Spelling-insensitive key: no case, accents, parentheticals, legal suffixes or punctuation. */
export function companyKey(name) {
  let s = fold(name).replace(/\([^)]*\)/g, ' ').replace(/&/g, ' and ').trim();
  for (let i = 0; i < 3; i++) s = s.replace(LEGAL_SUFFIX, '').trim();
  s = s.replace(/^the\s+/, '');
  return s.replace(/[^a-z0-9]+/g, '');
}

let table = null;
function lookup() {
  if (table) return table;
  table = new Map();
  for (const name of CANONICAL) table.set(companyKey(name), name);
  // Paren-stripped keys of parenthetical canonical names ("rbc" for "RBC (Royal Bank of Canada)") come from companyKey already.
  for (const [canon, list] of Object.entries(ALIASES)) for (const a of list) table.set(companyKey(a), canon);
  return table;
}

/**
 * @param {unknown} name raw employer name
 * @returns {string} canonical employer name ('' for empty input)
 */
export function canonicalCompany(name) {
  if (typeof name !== 'string') return '';
  const text = name.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const key = companyKey(text);
  const hit = key ? lookup().get(key) : undefined;
  if (hit) return hit;
  let cleaned = text.replace(/\s*\([^)]*\)\s*$/, '').trim();
  for (let i = 0; i < 3; i++) {
    const next = cleaned.replace(LEGAL_SUFFIX, '').trim();
    if (!next) break;
    cleaned = next;
  }
  cleaned = cleaned.replace(/[\s,]+$/, '');
  return cleaned || text;
}
