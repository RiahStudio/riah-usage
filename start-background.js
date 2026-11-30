#!/usr/bin/env node
/**
 * Customer launcher: start the desk in the background (no terminal left open).
 * Does not open a browser — use the tray "Open Riah Usage" (or set
 * RIAH_USAGE_OPEN_BROWSER=1) when you want the full page.
 */
'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync, exec } = require('child_process');

const ROOT = __dirname;
const PORT = Number(process.env.RIAH_USAGE_PORT) || 8800;
const HOST = '127.0.0.1';
const URL = `http://${HOST}:${PORT}/`;
const SCRATCH = path.join(ROOT, 'scratch');
const PID_FILE = path.join(SCRATCH, 'desk.pid');
const LOG_FILE = path.join(SCRATCH, 'desk.log');
// The launcher's own errors. desk.log belongs to the server: on Windows the
// hidden wrapper appends to it with `>>`, and cmd's redirect refuses any second
// writer, so the launcher must never hold desk.log open while the server starts.
const LAUNCH_LOG = path.join(SCRATCH, 'desk-launcher.log');

function isUp() {
  return new Promise((resolve) => {
    const s = net.connect({ host: HOST, port: PORT }, () => {
      s.end();
      resolve(true);
    });
    s.on('error', () => resolve(false));
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function openBrowser(url) {
  // Default: stay quiet. Browser popups steal focus mid-task.
  // Opt in: RIAH_USAGE_OPEN_BROWSER=1. Legacy NO_BROWSER=1 still skips.
  if (process.env.RIAH_USAGE_OPEN_BROWSER !== '1') return;
  if (process.env.RIAH_USAGE_NO_BROWSER === '1') return;
  const plat = process.platform;
  if (plat === 'win32') exec(`start "" "${url}"`);
  else if (plat === 'darwin') exec(`open "${url}"`);
  else exec(`xdg-open "${url}"`);
}

async function waitUntilUp(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await isUp()) return true;
    await sleep(400);
  }
  return false;
}

function ensureDeps() {
  const marker = path.join(ROOT, 'node_modules', 'playwright-core', 'package.json');
  if (fs.existsSync(marker)) return true;
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npmCmd, ['install', '--omit=dev'], {
    cwd: ROOT,
    stdio: 'ignore',
    windowsHide: true,
    shell: process.platform === 'win32',
  });
  return r.status === 0 && fs.existsSync(marker);
}

async function main() {
  if (!(await isUp())) {
    try {
      ensureDeps();
    } catch (_) {}
  }

  if (await isUp()) {
    // Desk already running — make sure the tray icon is up too (Windows).
    try {
      require('./tray/launch-tray.js').maybeStartTray(ROOT);
    } catch (_) {}
    openBrowser(URL); // only if RIAH_USAGE_OPEN_BROWSER=1
    return;
  }

  fs.mkdirSync(SCRATCH, { recursive: true });
  // Cap desk.log at 2 MB on startup so it cannot grow unbounded over months.
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      const prev = `${LOG_FILE}.prev`;
      try { fs.unlinkSync(prev); } catch (_) {}
      fs.renameSync(LOG_FILE, prev);
    }
  } catch (_) {}
  try {
    fs.appendFileSync(LOG_FILE, `\n--- start ${new Date().toISOString()} ---\n`);
  } catch (_) {}

  const serverEnv = {
    ...process.env,
    RIAH_USAGE_BACKGROUND: '1',
    RIAH_USAGE_PORT: String(PORT),
  };
  let child;
  if (process.platform === 'win32') {
    // Use the shared wscript -> hidden .cmd launcher; detached node.exe flashes on Windows.
    const { spawnExeViaHiddenCmd } = require(path.join(ROOT, '..', '_shared-agent-rules', 'bin', 'spawn-exe-via-hidden-cmd.cjs'));
    const cmd = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    child = spawnExeViaHiddenCmd(cmd, ['/c', 'tray\\start-server-hidden.cmd'], {
      cwd: ROOT,
      detached: true,
      env: { ...serverEnv, RIAH_USAGE_NODE_EXE: process.execPath },
    });
  } else {
    const out = fs.openSync(LOG_FILE, 'a');
    child = spawn(process.execPath, [path.join(ROOT, 'serve.js')], {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', out, out],
      env: serverEnv,
    });
    fs.closeSync(out); // the child has its own copy
  }
  child.on('error', (e) => {
    try { fs.appendFileSync(LAUNCH_LOG, `server launcher error: ${e && e.message ? e.message : e}\n`); } catch (_) {}
  });

  fs.writeFileSync(PID_FILE, String(child.pid), 'utf8');
  child.unref();

  const ready = await waitUntilUp(90 * 1000);
  if (!ready) {
    process.exitCode = 1;
    return;
  }
  // Tray is also started from serve.js; this covers cases where that spawn was missed.
  try {
    require('./tray/launch-tray.js').maybeStartTray(ROOT);
  } catch (_) {}
  openBrowser(URL); // only if RIAH_USAGE_OPEN_BROWSER=1
}

main().catch((e) => {
  try {
    fs.appendFileSync(LAUNCH_LOG, String(e && e.stack ? e.stack : e) + '\n');
  } catch (_) {}
  process.exit(1);
});
