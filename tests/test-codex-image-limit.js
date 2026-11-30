// Codex image-limit record: parse the 429 the image tool logs, keep the newest,
// and flip to clear after resets_at. Uses a temp record file, never scratch/.
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = path.join(os.tmpdir(), `riah-img-limit-${process.pid}.json`);
process.env.RIAH_CODEX_IMAGE_LIMIT_FILE = tmp;
const { parseImageLimit, recordImageLimit, imageLimitForCard } = require('../lib/codex-image-limit');

// Same shape as a real `codex exec` log line (body JSON inside a Rust string).
const line = (ts, resets) =>
  `${ts} ERROR codex_core::tools::router: error=image generation failed: http 429 Too Many Requests: ` +
  `Some("{\\"error\\":{\\"type\\":\\"usage_limit_reached\\",\\"message\\":\\"The usage limit has been reached\\",` +
  `\\"plan_type\\":\\"plus\\",\\"resets_at\\":${resets},\\"limit_window_minutes\\":1440}}")`;

try {
  try { fs.unlinkSync(tmp); } catch (_) {}

  assert.strictEqual(parseImageLimit('nothing to see'), null);
  assert.strictEqual(parseImageLimit('image generation failed: http 429 Too Many Requests: rate limited'), null);

  const log = [line('2026-11-16T09:30:00.000Z', 1794834000), 'other noise', line('2026-11-16T09:41:04.039Z', 1794834473)].join('\n');
  const rec = parseImageLimit(log);
  assert.strictEqual(rec.resetsAt, '2026-11-16T13:07:53.000Z'); // 20:07:53 GMT+7
  assert.strictEqual(rec.windowMinutes, 1440);
  assert.strictEqual(rec.plan, 'plus');
  assert.strictEqual(rec.seenAt, '2026-11-16T09:41:04.039Z');

  assert.strictEqual(imageLimitForCard(), null, 'no record yet means no row');
  assert.strictEqual(recordImageLimit(rec, 'test'), true);
  const older = parseImageLimit(line('2026-11-16T09:30:00.000Z', 1794834000));
  assert.strictEqual(recordImageLimit(older, 'test'), false, 'an older reset never replaces a newer one');

  assert.strictEqual(imageLimitForCard(Date.parse('2026-11-16T13:00:00Z')).limited, true);
  assert.strictEqual(imageLimitForCard(Date.parse('2026-11-16T13:08:00Z')).limited, false);

  console.log('test-codex-image-limit: ok');
} finally {
  try { fs.unlinkSync(tmp); } catch (_) {}
}
