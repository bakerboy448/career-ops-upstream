#!/usr/bin/env node
/**
 * jd-store.mjs — save a JD file to jds/ as a text capture.
 *
 *   node jd-store.mjs --url <url> --file <jd-file> [--company C] [--role R] [--date YYYY-MM-DD]
 *
 * Company, role, location, posting date, pay, work mode and seniority default to
 * the scan-history.tsv row for the URL when there is one. Prints the capture's
 * filename relative to the data root (`jds/...`) and exits 0 on saved/exists;
 * exits 1 with the reason on stderr when nothing was saved. batch-runner.sh
 * treats any exit as non-fatal.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { lookupScanHistory, saveJdText } from './lib/jd-store.mjs';
import { deriveSeniority, deriveWorkMode } from './lib/offer-fields.mjs';
import { metroOfLocation } from './lib/location-normalize.mjs';
import { deriveTitleLevel } from './lib/title-level.mjs';

const KNOWN_FLAGS = ['--url', '--file', '--company', '--role', '--date', '--help', '-h'];
const VALUE_FLAGS = ['--url', '--file', '--company', '--role', '--date'];
const USAGE = 'usage: node jd-store.mjs --url <url> --file <jd-file> [--company C] [--role R] [--date YYYY-MM-DD]';

function main(argv) {
  validateFlags(argv, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

  const url = flagValue(argv, '--url');
  const file = flagValue(argv, '--file');
  if (!url || !file) { console.error('jd-store: --url and --file are required'); return 2; }

  const root = getCareerOpsRoot();
  const history = lookupScanHistory(join(root, 'data', 'scan-history.tsv'), url) ?? {};
  const title = flagValue(argv, '--role') || history.title || '';
  const location = history.location || '';
  const text = readFileSync(file, 'utf8');

  const result = saveJdText({
    jdsDir: join(root, 'jds'),
    url,
    text,
    date: flagValue(argv, '--date') || undefined,
    fields: {
      company: flagValue(argv, '--company') || history.company || '',
      title,
      posted_at: history.posted_at || '',
      location,
      metro: history.metro || metroOfLocation(location),
      remote: history.remote || deriveWorkMode({ location, title, description: text }),
      seniority: history.seniority || deriveSeniority(title),
      title_level: history.title_level || deriveTitleLevel(title),
      salary_min: history.salary_min || '',
      salary_max: history.salary_max || '',
      salary_currency: history.salary_currency || '',
      source: history.portal || 'batch',
    },
  });
  if (result.status === 'skipped') { console.error(`jd-store: skipped (${result.reason})`); return 1; }
  console.log(`jds/${result.filename}`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`jd-store: ${err?.message || err}`);
    process.exit(1);
  }
}
