#!/usr/bin/env node
// pipeline-to-batch-input.mjs — seed batch/batch-input.tsv from data/pipeline.md's
// Pending section, so a scheduled discover→batch run has offers to process.
// Only appends URLs not already present in batch-input.tsv (by url), so re-runs
// are idempotent. Without --prune it never removes or reorders existing rows.
// With --prune (what batch-runner.sh uses) the file is rewritten to hold only
// rows whose url is still Pending, keeping their ids, so a stale file can never
// drive a run. Ids of dropped rows are not reused (batch-state.tsv keys on id).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from '../lib/is-main-module.mjs';
import { isAggregatorUrl } from '../url-key.mjs';

const DATA_DIR = process.env.CAREER_OPS_DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PIPELINE_PATH = path.join(DATA_DIR, 'data', 'pipeline.md');
const INPUT_FILE = path.join(DATA_DIR, 'batch', 'batch-input.tsv');
const STATE_FILE = path.join(DATA_DIR, 'batch', 'batch-state.tsv');

function readPendingUrls() {
  if (!existsSync(PIPELINE_PATH)) return [];
  const lines = readFileSync(PIPELINE_PATH, 'utf8').split('\n');
  const pendStart = lines.findIndex((l) => /^##\s+(Pendientes|Pending)\s*$/i.test(l));
  if (pendStart === -1) return [];
  const nextHeader = lines.findIndex((l, i) => i > pendStart && /^##\s+/.test(l));
  const end = nextHeader === -1 ? lines.length : nextHeader;
  const offers = new Map();
  for (const line of lines.slice(pendStart + 1, end)) {
    const m = line.match(/^\s*-\s*\[\s*\]\s*(\S+)/);
    if (m && /^(?:https?:\/\/|local:jds\/)/i.test(m[1]) && !offers.has(m[1])) {
      offers.set(m[1], { comp: atsComp(line), jobKey: jobKey(line) });
    }
  }
  return dropAggregatorDuplicates([...offers].map(([url, o]) => ({ url, ...o })));
}

const normText = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Same company + same title, from the `url | company | title | ...` cells.
function jobKey(line) {
  const cells = line.split(' | ');
  const company = normText(cells[1] || '');
  const title = normText(cells[2] || '');
  return company && title ? `${company}|${title}` : '';
}

// A job listed on an aggregator is dropped when the same job has an employer or
// ATS URL; a group with only aggregator URLs keeps its first row. Rows with no
// company/title cells are never grouped.
export function dropAggregatorDuplicates(offers) {
  const employerKeys = new Set(offers.filter((o) => o.jobKey && !isAggregatorUrl(o.url)).map((o) => o.jobKey));
  const keptAggregatorKeys = new Set();
  return offers.filter((o) => {
    if (!o.jobKey || !isAggregatorUrl(o.url)) return true;
    if (employerKeys.has(o.jobKey) || keptAggregatorKeys.has(o.jobKey)) return false;
    keptAggregatorKeys.add(o.jobKey);
    return true;
  });
}

// scan.mjs writes an ATS salary as the 5th positional cell
// (url | company | title | location | compensation); labeled cells
// (posted:, trust:, note:) are not positional. Carried into the notes column
// as `ats_comp=...` so batch-runner.sh can fill comp_* from it.
export function atsComp(line) {
  const cells = line.split(' | ');
  const comp = cells[4] && !/^\s*(?:posted|trust|note):/i.test(cells[4]) ? cells[4].trim() : '';
  return /\d/.test(comp) ? comp.replace(/[\t\r\n]+/g, ' ') : '';
}

function readExisting() {
  if (!existsSync(INPUT_FILE)) return { header: 'id\turl\tsource\tnotes', rows: [], maxId: 0, urls: new Set() };
  const lines = readFileSync(INPUT_FILE, 'utf8').split('\n').filter(Boolean);
  const header = lines[0] || 'id\turl\tsource\tnotes';
  const rows = lines.slice(1);
  let maxId = 0;
  const urls = new Set();
  for (const row of rows) {
    const [id, url] = row.split('\t');
    const n = parseInt(id, 10);
    if (Number.isFinite(n) && n > maxId) maxId = n;
    if (url) urls.add(url);
  }
  return { header, rows, maxId, urls };
}

function main(prune, outPath = INPUT_FILE) {
  if (prune && !existsSync(PIPELINE_PATH)) {
    console.error(`pipeline-to-batch-input: ${PIPELINE_PATH} not found; refusing to prune batch-input.tsv.`);
    process.exit(1);
  }
  const pending = readPendingUrls();
  const existing = readExisting();
  const { header, maxId, urls } = existing;
  const pendingSet = new Set(pending.map((o) => o.url));
  const rows = prune ? existing.rows.filter((r) => pendingSet.has(r.split('\t')[1])) : existing.rows;
  const dropped = existing.rows.length - rows.length;

  const newOffers = pending.filter((o) => !urls.has(o.url));
  let nextId = maxId;
  if (existsSync(STATE_FILE)) {
    for (const row of readFileSync(STATE_FILE, 'utf8').split('\n')) {
      const id = parseInt(row.split('\t')[0], 10);
      if (Number.isFinite(id)) nextId = Math.max(nextId, id);
    }
  }
  const newRows = newOffers.map(({ url, comp }) => {
    nextId += 1;
    return `${nextId}\t${url}\tscan-auto\t${comp ? `ats_comp=${comp}` : ''}`;
  });

  if (newRows.length > 0 || dropped > 0) {
    writeFileSync(outPath, [header, ...rows, ...newRows].join('\n') + '\n', 'utf8');
  }

  console.log(`pipeline-to-batch-input: ${pending.length} pending in pipeline.md, ${newRows.length} new offer(s) added to batch-input.tsv (${rows.length + newRows.length} total tracked${prune ? `, ${dropped} stale row(s) dropped` : ''}).`);
}

if (isMainModule(import.meta.url)) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: node batch/pipeline-to-batch-input.mjs [--prune] [--out <file>]\n  Append Pending URLs from data/pipeline.md to batch/batch-input.tsv (data root).\n  --prune  also drop rows whose url is no longer Pending.\n  --out    write the result to <file> instead of batch-input.tsv.');
  } else {
    const outIdx = process.argv.indexOf('--out');
    main(process.argv.includes('--prune'), outIdx === -1 ? INPUT_FILE : process.argv[outIdx + 1]);
  }
}
