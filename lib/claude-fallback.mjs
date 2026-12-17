// Run `claude` on the primary account; when it hits the usage limit, retry once
// on CLAUDE_CODE_OAUTH_TOKEN_FALLBACK and keep using that token until the reset
// time the primary printed. An empty fallback leaves the call untouched.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const LIMIT_RE = /hit your [\w -]{0,30}limit|usage limit/i;
const HOUR_MS = 3_600_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function isUsageLimitText(text) {
  return LIMIT_RE.test(String(text).replace(/\u2019/g, "'"));
}

// Wall-clock fields in `tz` to epoch ms: guess UTC, then correct by the offset
// Intl reports for that guess.
function zonedMs(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo, d, h, mi);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(new Date(guess)).map((p) => [p.type, Number(p.value)]),
  );
  return guess - (Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - guess);
}

/** Epoch ms of "resets [Mon D, ]H[:MM]am|pm (Zone)" in `text`, or null. */
export function parseResetMs(text, now = Date.now()) {
  const m = /resets\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)(?:\s*\(([^)]+)\))?/i.exec(String(text));
  if (!m) return null;
  const tz = m[6] || 'UTC';
  const hour = Number(m[3]) % 12 + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const minute = Number(m[4] || 0);
  try {
    const local = new Date(now);
    const here = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' })
        .formatToParts(local).map((p) => [p.type, Number(p.value)]),
    );
    let month = here.month - 1;
    let day = here.day;
    if (m[1]) {
      month = MONTHS.indexOf(m[1].toLowerCase());
      day = Number(m[2]);
      if (month < 0) return null;
    }
    let at = zonedMs(here.year, month, day, hour, minute, tz);
    if (at <= now) at = m[1] ? zonedMs(here.year + 1, month, day, hour, minute, tz) : at + 24 * HOUR_MS;
    return at;
  } catch {
    return null;
  }
}

function statePath(env) {
  return env.CAREER_OPS_CLAUDE_FALLBACK_STATE || join(env.HOME || homedir() || tmpdir(), '.career-ops-claude-fallback.json');
}

function readUntil(env) {
  try { return Number(JSON.parse(readFileSync(statePath(env), 'utf8')).until) || 0; } catch { return 0; }
}

function writeUntil(env, until) {
  const file = statePath(env);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ until }));
  } catch { /* a state file that cannot be written only costs one retry per call */ }
}

function swapToken(env, fallback) {
  const out = { ...env, CLAUDE_CODE_OAUTH_TOKEN: fallback };
  delete out.CLAUDE_CODE_OAUTH_TOKEN_FALLBACK;
  return out;
}

const run = (bin, args, env, stdio) => new Promise((resolve) => {
  const child = spawn(bin, args, { env, stdio });
  child.on('error', (err) => { process.stderr.write(`claude-fallback: ${err.message}\n`); resolve(127); });
  child.on('close', (code, signal) => resolve(signal ? 128 : code ?? 1));
});

// First attempt on the primary. Output is held for holdMs so a usage-limit
// failure, which ends within seconds, never reaches the caller; a longer run
// streams from then on.
function attempt(bin, args, env, holdMs) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env, stdio: ['inherit', 'pipe', 'pipe'] });
    const held = [];
    let flushed = false;
    let seen = '';
    const flush = () => {
      if (flushed) return;
      flushed = true;
      for (const [stream, chunk] of held) stream.write(chunk);
      held.length = 0;
    };
    const timer = setTimeout(flush, holdMs);
    const take = (stream) => (chunk) => {
      if (flushed) { stream.write(chunk); return; }
      held.push([stream, chunk]);
      seen += chunk.toString('utf8');
    };
    child.stdout.on('data', take(process.stdout));
    child.stderr.on('data', take(process.stderr));
    child.on('error', (err) => { clearTimeout(timer); process.stderr.write(`claude-fallback: ${err.message}\n`); resolve({ code: 127, limit: false, seen: '' }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const rc = signal ? 128 : code ?? 1;
      const limit = !flushed && rc !== 0 && isUsageLimitText(seen);
      if (!limit) flush();
      resolve({ code: rc, limit, seen });
    });
  });
}

/** Exit code of `bin args` run with the fallback switch. */
export async function runClaudeWithFallback(bin, args, env = process.env, now = Date.now()) {
  const fallback = env.CLAUDE_CODE_OAUTH_TOKEN_FALLBACK;
  if (!fallback) return run(bin, args, env, 'inherit');
  const fbEnv = swapToken(env, fallback);
  if (readUntil(env) > now) return run(bin, args, fbEnv, 'inherit');
  const holdMs = Number(env.CAREER_OPS_CLAUDE_FALLBACK_HOLD_MS) || 5000;
  const first = await attempt(bin, args, env, holdMs);
  if (!first.limit) return first.code;
  writeUntil(env, parseResetMs(first.seen, now) ?? now + HOUR_MS);
  return run(bin, args, fbEnv, 'inherit');
}
