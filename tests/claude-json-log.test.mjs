import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractResult, renderLog } from '../batch/claude-json-log.mjs';

const result = {
  type: 'result', subtype: 'success', is_error: false,
  result: '```json\n{"status":"completed","id":"7"}\n```\nDone.',
  total_cost_usd: 0.4321,
  usage: { input_tokens: 1200, cache_creation_input_tokens: 3000, cache_read_input_tokens: 40000, output_tokens: 2500 },
  modelUsage: { 'claude-sonnet-5-5': {} },
};

test('a JSON capture becomes the result text plus a token breakdown', () => {
  const log = renderLog(extractResult(JSON.stringify(result)));
  assert.match(log, /^```json\n\{"status":"completed","id":"7"\}/);
  assert.match(log, /evaluation:\s+44\.2k prompt \/ 2\.5k completion \(cached: 40\.0k\)/);
  assert.match(log, /\(metadata: model=claude-sonnet-5-5, provider=anthropic\)/);
  assert.match(log, /\(cli-cost: \$0\.432100\)/);
});

test('stderr noise before the JSON line is kept above the result', () => {
  const parsed = extractResult(`warning: something\n${JSON.stringify(result)}\n`);
  assert.equal(parsed.extra, 'warning: something');
  assert.match(renderLog(parsed), /^warning: something\n\n```json/);
});

test('plain-text output is not a result object', () => {
  assert.equal(extractResult('VERDICT: 4/5 — fine\n'), null);
  assert.equal(extractResult('{"type":"assistant"}'), null);
});
