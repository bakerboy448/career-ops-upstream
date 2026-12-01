#!/usr/bin/env node
/**
 * batch/claude-json-log.mjs — turn a `claude -p --output-format json` capture
 * into the worker log the batch runner reads.
 *
 * Usage: node batch/claude-json-log.mjs <raw-capture> <log-file> [model]
 *
 * The log keeps the worker's final text (`result`), so the runner's status-JSON
 * and rate-limit checks read it as before. A "Token breakdown:" block in the
 * shape utils/token-tracker.mjs formatBreakdown() prints is appended, with the
 * CLI's own cost figure, so aggregate-tokens.mjs can report claude workers.
 * Plain-text claude output went to the log with no usage at all, which is why
 * token-cost telemetry for claude batches was empty.
 *
 * When the capture holds no result object (a killed worker, a CLI that ignored
 * the flag, a test shim), the capture is copied through unchanged.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { isMainModule } from '../lib/is-main-module.mjs';

const formatK = (n) => `${(n / 1000).toFixed(1)}k`;

/** Find the CLI's result object: the whole capture, else its last JSON line. */
export function extractResult(raw) {
  const text = String(raw ?? '');
  const tryParse = (s) => {
    try {
      const v = JSON.parse(s);
      return v && typeof v === 'object' && !Array.isArray(v) && v.type === 'result' ? v : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(text.trim());
  if (whole) return { result: whole, extra: '' };
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trimStart().startsWith('{')) continue;
    const obj = tryParse(lines[i].trim());
    if (obj) {
      const extra = lines.filter((_, j) => j !== i).join('\n').trim();
      return { result: obj, extra };
    }
  }
  return null;
}

export function usageFrom(result) {
  const u = result?.usage ?? {};
  const num = (v) => (Number.isFinite(v) ? v : 0);
  const cached = num(u.cache_read_input_tokens);
  const prompt = num(u.input_tokens) + num(u.cache_creation_input_tokens) + cached;
  return { prompt, completion: num(u.output_tokens), cached };
}

export function renderLog(parsed, fallbackModel = '') {
  const { result, extra } = parsed;
  const body = typeof result.result === 'string' ? result.result : '';
  const { prompt, completion, cached } = usageFrom(result);
  const model = Object.keys(result.modelUsage ?? {})[0] || fallbackModel || 'unknown';
  const lines = [];
  if (extra) lines.push(extra, '');
  lines.push(body.trimEnd(), '', 'Token breakdown:');
  const label = (s) => `${s}:`.padEnd(15);
  lines.push(`  ${label('scan')}(zero-token by design)`);
  if (prompt || completion) {
    let line = `  ${label('evaluation')}${formatK(prompt)} prompt / ${formatK(completion)} completion`;
    if (cached > 0) line += ` (cached: ${formatK(cached)})`;
    lines.push(line);
  } else {
    lines.push(`  ${label('evaluation')}(zero-token by design)`);
  }
  lines.push(`  ${label('pdf payload')}(zero-token by design)`);
  const cost = Number.isFinite(result.total_cost_usd) ? result.total_cost_usd : null;
  lines.push(`  ${label('total')}${formatK(prompt + completion)} tokens (${cost === null ? 'est. cost n/a' : `$${cost.toFixed(4)}`})`);
  lines.push(`  (metadata: model=${model}, provider=anthropic)`);
  if (cost !== null) lines.push(`  (cli-cost: $${cost.toFixed(6)})`);
  return `${lines.join('\n')}\n`;
}

if (isMainModule(import.meta.url)) {
  const [rawPath, logPath, model = ''] = process.argv.slice(2);
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: node batch/claude-json-log.mjs <raw-capture> <log-file> [model]');
    process.exit(0);
  }
  if (!rawPath || !logPath) {
    console.error('Usage: node batch/claude-json-log.mjs <raw-capture> <log-file> [model]');
    process.exit(2);
  }
  let raw = '';
  try { raw = readFileSync(rawPath, 'utf-8'); } catch { raw = ''; }
  const parsed = extractResult(raw);
  writeFileSync(logPath, parsed ? renderLog(parsed, model) : raw);
}
