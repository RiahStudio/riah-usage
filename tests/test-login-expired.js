#!/usr/bin/env node
/**
 * Dead Claude sign-in (2026-11-20): Riah Usage's own login had a refresh
 * token Claude no longer knew ("invalid_grant"). The reader reported a bare
 * "http_400", the card said "Lost the connection.", and Refresh looked broken
 * because no number of refreshes fixes a dead sign-in.
 *
 * Pins: invalid_grant -> "login_expired" -> "Sign-in expired." (with the
 * Re-sign in button); any other 400 stays "http_400". Also Cursor's missing
 * login file says so instead of "Lost the connection."
 *
 * No network, no real logins: urlopen is stubbed and the login lives in a
 * temp folder.
 *
 * Run:  node tests/test-login-expired.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

let failures = 0;
function check(name, pass, detail) {
  if (pass) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

// --- the reader -------------------------------------------------------------

const harness = `
import importlib.util, io, json, os, sys, urllib.error, urllib.request
spec = importlib.util.spec_from_file_location("pc", sys.argv[1])
pc = importlib.util.module_from_spec(spec); spec.loader.exec_module(pc)
body = sys.argv[2].encode()
def fake(req, timeout=None):
    raise urllib.error.HTTPError(getattr(req, "full_url", ""), 400, "Bad Request", {}, io.BytesIO(body))
urllib.request.urlopen = fake
print(json.dumps(list(pc.pull_own())))
`;

function runReader(errorBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riah-usage-login-'));
  fs.writeFileSync(
    path.join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'old', refreshToken: 'dead', expiresAt: 1 } })
  );
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const r = spawnSync(py, ['-c', harness, path.join(ROOT, 'lib', 'pull-claude.py'), errorBody], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { RIAH_USAGE_CLAUDE_DIR: dir }),
    windowsHide: true,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    return JSON.parse(String(r.stdout).trim().split(/\r?\n/).pop());
  } catch {
    return { stderr: r.stderr };
  }
}

const dead = runReader(JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token not found or invalid' }));
check('dead refresh token reads as login_expired', Array.isArray(dead) && dead[1] === 'login_expired', JSON.stringify(dead));

const other = runReader(JSON.stringify({ error: 'invalid_request' }));
check('any other 400 stays http_400', Array.isArray(other) && other[1] === 'http_400', JSON.stringify(other));

// --- a dead own login is not asked about again every minute (2026-11-23) -----

const twiceHarness = `
import importlib.util, io, json, sys, urllib.error, urllib.request
spec = importlib.util.spec_from_file_location("pc", sys.argv[1])
pc = importlib.util.module_from_spec(spec); spec.loader.exec_module(pc)
body = sys.argv[2].encode()
calls = [0]
def fake(req, timeout=None):
    calls[0] += 1
    raise urllib.error.HTTPError(getattr(req, "full_url", ""), 400, "Bad Request", {}, io.BytesIO(body))
urllib.request.urlopen = fake
a = pc.pull_own()[1]
b = pc.pull_own()[1]
print(json.dumps({"a": a, "b": b, "calls": calls[0]}))
`;

function runTwice(errorBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riah-usage-login-'));
  fs.writeFileSync(
    path.join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 'old', refreshToken: 'dead', expiresAt: 1 } })
  );
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const r = spawnSync(py, ['-c', twiceHarness, path.join(ROOT, 'lib', 'pull-claude.py'), errorBody], {
    encoding: 'utf8',
    env: Object.assign({}, process.env, { RIAH_USAGE_CLAUDE_DIR: dir, RIAH_USAGE_CLAUDE_EXE: '' }),
    windowsHide: true,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    return JSON.parse(String(r.stdout).trim().split(/\r?\n/).pop());
  } catch {
    return { stderr: r.stderr };
  }
}

const deadTwice = runTwice(JSON.stringify({ error: 'invalid_grant' }));
check(
  'a refused refresh token is asked about once, then remembered',
  deadTwice.a === 'login_expired' && deadTwice.b === 'login_expired' && deadTwice.calls === 1,
  JSON.stringify(deadTwice)
);
const otherTwice = runTwice(JSON.stringify({ error: 'invalid_request' }));
check('any other 400 is tried again next time', otherTwice.calls === 2, JSON.stringify(otherTwice));

// --- Claude Code renews its own lapsed key when asked (2026-11-23) -----------
// The desktop app never refreshes ~/.claude, so its 8-hour key lapsed and the
// card said "old" all evening. The reader now runs `claude auth status`, which
// is Claude Code renewing itself. Stubbed: no real claude, no network.

const renewHarness = `
import importlib.util, json, os, sys, tempfile, time
spec = importlib.util.spec_from_file_location("pc", sys.argv[1])
pc = importlib.util.module_from_spec(spec); spec.loader.exec_module(pc)
tmp = tempfile.mkdtemp()
pc.OWN_CRED = os.path.join(tmp, "none.json")
for name in ("RENEW_FILE", "TAP_FILE", "BACKOFF_FILE", "ATTEMPT_FILE", "RAW_CACHE"):
    setattr(pc, name, os.path.join(tmp, name + ".json"))
state = {"renewed": False, "calls": []}
def fake_load():
    ok = state["renewed"]
    return {"claudeAiOauth": {"accessToken": "new" if ok else "old", "refreshToken": "r",
            "expiresAt": int(time.time() * 1000) + (8 * 3600 * 1000 if ok else -1000),
            "subscriptionType": "max"}}
pc.load_cred = fake_load
def fake_run(args, **kw):
    state["calls"].append({"args": args[1:], "config_dir": "CLAUDE_CONFIG_DIR" in kw["env"]})
    state["renewed"] = True
pc.subprocess.run = fake_run
pc.claude_exe = lambda: "claude"
seen = []
def fake_fetch(token, throttle=True):
    seen.append(token)
    return {"seven_day": {"utilization": 42, "resets_at": None}}
pc.fetch_usage = fake_fetch
pc.fetch_usage_from_browser = lambda: (None, None)
os.environ["CLAUDE_CONFIG_DIR"] = "somewhere-else"
pc.main()
state["renewed"] = False
pc.main()
print(json.dumps({"calls": state["calls"], "seen": seen}))
`;

const rr = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', renewHarness, path.join(ROOT, 'lib', 'pull-claude.py')], {
  encoding: 'utf8',
  windowsHide: true,
});
const lines = String(rr.stdout).trim().split(/\r?\n/);
let first = {}, second = {}, renew = {};
try {
  first = JSON.parse(lines[0]);
  second = JSON.parse(lines[1]);
  renew = JSON.parse(lines[2]);
} catch {
  renew = { stderr: rr.stderr };
}
check(
  'lapsed Claude Code key: asks `claude auth status`, then reads with the renewed key',
  first.ok === true && (renew.seen || [])[0] === 'new' && JSON.stringify((renew.calls || [])[0] || {}).includes('"auth","status","--json"'),
  JSON.stringify({ first, renew })
);
check('renewal targets Claude Code\'s own login, not another config folder', renew.calls && renew.calls[0] && renew.calls[0].config_dir === false);
check('asks at most once per 10 minutes', renew.calls && renew.calls.length === 1 && second.ok === false, JSON.stringify(second));

// --- the words on the card --------------------------------------------------

const src = fs.readFileSync(path.join(ROOT, 'collect-usage.js'), 'utf8');
const m = src.match(/function plainReason\(name, raw\) \{[\s\S]*?\n\}\n/);
check('found plainReason', !!m);
if (m) {
  const plainReason = new Function(m[0] + '; return plainReason;')();
  check('login_expired says Sign-in expired', plainReason('Claude', 'login_expired') === 'Sign-in expired.', plainReason('Claude', 'login_expired'));
  check("Cursor's missing login file says so", plainReason('Cursor', 'no_db') === "Can't find Cursor on this computer.", plainReason('Cursor', 'no_db'));
  check('a real dropped connection still says so', plainReason('Claude', 'http_502') === 'Lost the connection.');
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
