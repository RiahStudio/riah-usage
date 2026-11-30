'use strict';
/**
 * Google AI Pro limits, read from the Antigravity CLI's own `/usage` command.
 *
 * Google moved individual Gemini quota from the Gemini CLI to Antigravity
 * (2026-07-21), and Antigravity has no token file we can read. Its CLI does
 * answer `agy -p "/usage" --output-format json` in print mode: a local slash
 * command that returns the limits as JSON and sends no prompt to a model
 * (the reply's token counts are all 0). That is the honest pull.
 *
 * Two things learned the hard way (2026-11-29):
 *   - Git Bash rewrites "/usage" into a Windows path, so agy reads it as a
 *     normal prompt and spends a model call. execFile passes it through
 *     untouched; never route this through an MSYS shell.
 *   - Every print run drops a fresh ~15 KB log in ~/.gemini/antigravity-cli/log
 *     unless --log-file points somewhere. We point it at one file in scratch/
 *     and clear it first, so the 3-minute collect leaves nothing piling up.
 *
 * This is the Antigravity pool (the one studio agents spend). The Gemini
 * app's own usage page is a separate pool and is not read here.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HREF = 'https://antigravity.google/';

// Only the Gemini group goes on the card. The same reply also carries a
// "Claude and GPT models" group; those models already have their own cards.
const GEMINI_GROUP = /^gemini/i;

function findAgy(env = process.env) {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const candidates = [];
  if (env.RIAH_AGY_PATH) candidates.push(env.RIAH_AGY_PATH);
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    candidates.push(path.join(env.LOCALAPPDATA, 'agy', 'bin', exe));
  }
  candidates.push(path.join(os.homedir(), '.local', 'bin', exe));
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, exe));
  }
  return candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  }) || null;
}

function windowLabel(win, name) {
  const w = String(win || name || '').toLowerCase();
  if (/5\s*h|five\s*hour/.test(w)) return '5-hour';
  if (/week/.test(w)) return 'Weekly';
  if (/day|daily/.test(w)) return 'Daily';
  return null;
}

// Epoch-zero resets mean "this window has not started" (an unused group).
function resetOrNull(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
}

function meterFrom(label, remainingFraction, resetIso) {
  const rem = Number(remainingFraction);
  if (!label || !Number.isFinite(rem)) return null;
  const used = Math.round((1 - Math.min(1, Math.max(0, rem))) * 100);
  return { label, usedPercent: used, resetsAt: resetOrNull(resetIso) };
}

const ORDER = { '5-hour': 0, Daily: 1, Weekly: 2 };

/** Turn agy's `/usage` JSON reply into card meters. */
function parseAntigravityUsage(reply) {
  if (!reply || typeof reply !== 'object') return { ok: false, error: 'no_reply' };
  if (reply.status && reply.status !== 'SUCCESS') {
    return { ok: false, error: `agy_${String(reply.status).toLowerCase()}` };
  }
  // If a future agy stops knowing `/usage`, print mode would send it to a
  // model as an ordinary prompt. Say so plainly so the collector backs off
  // instead of spending a model call every 3 minutes.
  if (reply.command?.name !== 'usage') {
    return { ok: false, error: 'agy_usage_command_missing' };
  }
  const meters = [];
  const groups = reply.command?.data?.groups;
  if (Array.isArray(groups)) {
    for (const g of groups) {
      if (!GEMINI_GROUP.test(String(g?.name || ''))) continue;
      for (const b of g.buckets || []) {
        const m = meterFrom(windowLabel(b.window, b.name), b.remaining_fraction, b.reset_time);
        if (m) meters.push(m);
      }
    }
  }
  // Fallback: the plain-text table in `response`
  // ("Gemini Models<TAB>Weekly Limit Remaining<TAB>49%<TAB>2026-12-03T22:16:12Z").
  if (!meters.length && typeof reply.response === 'string') {
    for (const line of reply.response.split(/\r?\n/)) {
      const [group, name, pct, reset] = line.split('\t');
      if (!GEMINI_GROUP.test(String(group || ''))) continue;
      const n = parseFloat(String(pct || '').replace('%', ''));
      if (!Number.isFinite(n)) continue;
      const m = meterFrom(windowLabel(null, name), n / 100, reset);
      if (m) meters.push(m);
    }
  }
  if (!meters.length) return { ok: false, error: 'no_gemini_limits' };
  meters.sort((a, b) => (ORDER[a.label] ?? 9) - (ORDER[b.label] ?? 9));
  return { ok: true, meters, href: HREF };
}

function lastJsonObject(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {}
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Run agy once and parse it. Resolves { ok, meters, href } or { ok:false, error }.
 * Never rejects. `logDir` holds the one reused log file.
 */
function pullAntigravity({ logDir, timeoutMs = 40000, agyPath } = {}) {
  const agy = agyPath || findAgy();
  if (!agy) return Promise.resolve({ ok: false, error: 'no_agy' });
  const secs = Math.max(5, Math.round(timeoutMs / 1000) - 5);
  const args = ['-p', '/usage', '--output-format', 'json', '--print-timeout', `${secs}s`];
  if (logDir) {
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, 'agy-usage.log');
      try {
        fs.unlinkSync(logFile);
      } catch {}
      args.push('--log-file', logFile);
    } catch {}
  }
  return new Promise((resolve) => {
    execFile(
      agy,
      args,
      {
        cwd: logDir || os.tmpdir(),
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => {
        const reply = lastJsonObject(stdout);
        if (!reply) {
          resolve({ ok: false, error: err?.killed ? 'agy_timeout' : 'agy_no_json' });
          return;
        }
        resolve(parseAntigravityUsage(reply));
      }
    );
  });
}

module.exports = { findAgy, parseAntigravityUsage, pullAntigravity, HREF };
