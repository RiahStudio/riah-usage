#!/usr/bin/env node
/**
 * Claude sign-in dates (2026-11-24): bin/claude-signin-check.js reads when
 * each Claude login runs out and says when the next sign-in wake-up should
 * be. It opens nothing; the Riah Usage thread snoozes until then and comes
 * back with a blue dot.
 *
 * Temp login folders only: touches no real login.
 *
 * Run:  node tests/test-signin-check.js
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'bin', 'claude-signin-check.js');
const DAY = 24 * 3600 * 1000;

let failures = 0;
function check(name, pass, detail) {
  if (pass) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

function login(dir, daysLeft, refreshToken = 'rt-' + Math.random()) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken, refreshTokenExpiresAt: Date.now() + daysLeft * DAY } })
  );
  return refreshToken;
}

function run(setup) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'riah-signin-'));
  const own = path.join(tmp, 'own');
  const code = path.join(tmp, 'code');
  setup({ own, code });
  const r = spawnSync(process.execPath, [SCRIPT, '--json'], {
    encoding: 'utf8',
    windowsHide: true,
    env: Object.assign({}, process.env, { RIAH_USAGE_CLAUDE_DIR: own, RIAH_SIGNIN_CODE_DIR: code }),
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    const j = JSON.parse(r.stdout);
    j.raw = r.stdout;
    j.by = Object.fromEntries(j.logins.map((l) => [l.id, l]));
    return j;
  } catch {
    return { raw: String(r.stdout) + String(r.stderr), by: {}, logins: [] };
  }
}

let out = run(({ own, code }) => {
  login(own, 29);
  login(code, 25);
});
check('plenty of time left: nothing due', out.due === false, out.raw);
const wake = Date.parse(out.nextWake);
const soonest = Date.parse(out.by.code.expiresAt);
check('wake-up lands 3.5 to 4.6 days before the soonest end', (soonest - wake) / DAY > 3.5 && (soonest - wake) / DAY <= 4.6, out.nextWake);
check('wake-up is at 10:00 local', /T10:00:00[+-]\d\d:\d\d$/.test(out.nextWake || ''), out.nextWake);

out = run(({ own, code }) => {
  login(own, 7.5);
  login(code, (soonest - wake) / DAY - 0.01); // as it will be when the wake-up fires
});
check('at the wake-up, the soonest login is due', out.by.code && out.by.code.due === true, out.raw);
check('and the other one, ending days later, is renewed with it', out.by.own && out.by.own.due === true, out.raw);
check('no next wake-up while a sign-in is due', out.nextWake === null, out.raw);

out = run(({ own, code }) => {
  login(own, 29);
  login(code, 3);
});
check('a login a month out is left alone', out.by.code.due === true && out.by.own.due === false, out.raw);

out = run(({ own, code }) => {
  const rt = login(own, 20);
  login(code, 25);
  const tok = crypto.createHash('sha256').update(rt).digest('hex').slice(0, 12);
  fs.writeFileSync(path.join(own, 'dead-login.json'), JSON.stringify({ tok, at: Date.now() / 1000 }));
});
check('a login Claude refused counts as run out, whatever its date', out.by.own.ranOut === true && out.by.own.due === true, out.raw);

out = run(({ code }) => login(code, 25));
check('no login folder: not signed in, no crash', out.by.own && out.by.own.signedIn === false && !!out.nextWake, out.raw);

check('never prints a token', !/rt-0\.|accessToken/.test(out.raw));

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
