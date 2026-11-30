#!/usr/bin/env node
/**
 * Codex image-generation limit — last seen, not live.
 *
 * Codex's image tool (image_gen / gpt-image) has its own window, separate from
 * the 5-hour and weekly text windows. On the Plus plan it is a 24-hour
 * (1440-minute) window. ChatGPT's usage endpoint (backend-api/wham/usage, the
 * one the Codex card already reads) does NOT report it: on 2026-11-16 it said
 * `additional_rate_limits: null` while every image job was being refused. The
 * only place the window shows up is the 429 the image tool gets back, e.g.
 *
 *   image generation failed: http 429 Too Many Requests: {"error":{"type":
 *   "usage_limit_reached", ..., "resets_at":1794834473,
 *   "limit_window_minutes":1440, ...}}
 *
 * So this keeps a small record of the newest such refusal in
 * scratch/codex-image-limit.json, and the collector hangs it on the Codex card
 * as `imageLimit`. Nobody ever spends an image to find out.
 *
 * Feed it from any Codex log:
 *   node lib/codex-image-limit.js record <logfile>   # or "-" for stdin
 *   node lib/codex-image-limit.js show
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RECORD_PATH =
  process.env.RIAH_CODEX_IMAGE_LIMIT_FILE ||
  path.join(ROOT, 'scratch', 'codex-image-limit.json');

/** Newest image-generation 429 in a chunk of Codex output, or null. */
function parseImageLimit(text) {
  const s = String(text || '');
  // Codex logs the body JSON inside a Rust string, so quotes may be escaped.
  const re = /image generation failed: http 429[^\n]*/gi;
  let best = null;
  let m;
  while ((m = re.exec(s))) {
    const line = m[0].replace(/\\"/g, '"');
    if (!/usage_limit_reached/i.test(line)) continue;
    const resetsAt = Number((line.match(/"resets_at"\s*:\s*(\d+)/) || [])[1]);
    if (!resetsAt) continue;
    const win = Number((line.match(/"limit_window_minutes"\s*:\s*(\d+)/) || [])[1]) || null;
    const plan = (line.match(/"plan_type"\s*:\s*"([^"]+)"/) || [])[1] || null;
    // The tracing timestamp just before the match, when the log has one.
    const before = s.slice(Math.max(0, m.index - 160), m.index);
    const ts = (before.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)[^\n]*$/) || [])[1];
    const rec = {
      resetsAt: new Date((resetsAt > 1e12 ? resetsAt : resetsAt * 1000)).toISOString(),
      windowMinutes: win,
      plan,
      seenAt: ts ? new Date(ts).toISOString() : null,
    };
    if (!best || rec.resetsAt >= best.resetsAt) best = rec;
  }
  return best;
}

function readRecord() {
  try {
    const j = JSON.parse(fs.readFileSync(RECORD_PATH, 'utf8'));
    if (j && j.resetsAt && !Number.isNaN(Date.parse(j.resetsAt))) return j;
  } catch (_) {}
  return null;
}

/** Keep a refusal if it is at least as new as the one on file. */
function recordImageLimit(rec, source) {
  if (!rec || !rec.resetsAt) return false;
  const cur = readRecord();
  if (cur && cur.resetsAt > rec.resetsAt) return false;
  if (cur && cur.resetsAt === rec.resetsAt && (cur.seenAt || '') >= (rec.seenAt || '')) return false;
  const out = {
    resetsAt: rec.resetsAt,
    windowMinutes: rec.windowMinutes || null,
    plan: rec.plan || null,
    seenAt: rec.seenAt || new Date().toISOString(),
    source: source || null,
  };
  try {
    fs.mkdirSync(path.dirname(RECORD_PATH), { recursive: true });
    fs.writeFileSync(RECORD_PATH, JSON.stringify(out, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * What the Codex card carries. `limited` is true until resetsAt; after that the
 * row reads as clear. Null when no refusal has ever been recorded, so a desk
 * that never makes images shows no Images row at all.
 */
function imageLimitForCard(now = Date.now()) {
  const rec = readRecord();
  if (!rec) return null;
  return {
    limited: Date.parse(rec.resetsAt) > now,
    resetsAt: rec.resetsAt,
    windowMinutes: rec.windowMinutes || null,
    seenAt: rec.seenAt || null,
  };
}

module.exports = { parseImageLimit, recordImageLimit, readRecord, imageLimitForCard, RECORD_PATH };

if (require.main === module) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'record' && file) {
    const text = file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(file, 'utf8');
    const rec = parseImageLimit(text);
    if (!rec) {
      console.log('No image-generation limit in that log.');
    } else {
      const kept = recordImageLimit(rec, file === '-' ? 'stdin' : path.basename(file));
      console.log(`${kept ? 'Recorded' : 'Already have a newer one'}: images reset ${rec.resetsAt}`);
    }
  } else if (cmd === 'show' || !cmd) {
    console.log(JSON.stringify(imageLimitForCard(), null, 2));
  } else {
    console.log('Usage: node lib/codex-image-limit.js record <logfile|->  |  show');
    process.exitCode = 1;
  }
}
