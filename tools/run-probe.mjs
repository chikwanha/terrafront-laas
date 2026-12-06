#!/usr/bin/env node
/**
 * run-probe.mjs — run any probe under a hard deadline.
 *
 * Project rule: a probe may not hang forever. Default 180 s; on timeout the
 * whole child tree is killed and the runner exits 124, so a stuck Playwright
 * browser can never block the session.
 *
 * Usage:
 *   node tools/run-probe.mjs node tools/probe-island-boot.mjs
 *   node tools/run-probe.mjs 90 node tools/probe-minimap.mjs
 *   node tools/run-probe.mjs --timeout 180 -- npx tsx tools/find-water.ts
 *
 * The first bare number is the timeout in SECONDS. `--timeout <seconds>` and
 * `--timeout=<seconds>` are also accepted.
 */
import { spawn, spawnSync } from 'node:child_process';

const DEFAULT_SECONDS = 180;
const args = process.argv.slice(2);
let seconds = DEFAULT_SECONDS;

if (args[0] === '--timeout') {
  seconds = Number(args[1]);
  args.splice(0, 2);
} else if (args[0]?.startsWith('--timeout=')) {
  seconds = Number(args.shift().slice('--timeout='.length));
} else if (/^\d+(\.\d+)?$/.test(args[0] ?? '')) {
  seconds = Number(args.shift());
}
if (args[0] === '--') args.shift();

if (!Number.isFinite(seconds) || seconds <= 0) {
  console.error('[probe-run] timeout must be a positive number of seconds');
  process.exit(2);
}
if (!args.length) {
  console.error('usage: node tools/run-probe.mjs [seconds] <command> [args...]');
  process.exit(2);
}

const timeoutMs = Math.round(seconds * 1000);
const label = args.join(' ');
console.log(`[probe-run] timeout ${seconds}s: ${label}`);

const child = spawn(args[0], args.slice(1), {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: process.env,
});

let timedOut = false;
let finished = false;

const killTree = () => {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
};

const timer = setTimeout(() => {
  timedOut = true;
  console.error(`[probe-run] TIMEOUT after ${seconds}s — killing "${label}"`);
  killTree();
}, timeoutMs);

const finish = (code, signal) => {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if (timedOut) process.exit(124);
  if (signal) {
    console.error(`[probe-run] child exited via ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
};

child.on('error', (err) => {
  console.error(`[probe-run] spawn failed: ${err.message}`);
  finish(1, null);
});
child.on('exit', finish);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.error(`[probe-run] ${sig} — killing child`);
    killTree();
    process.exit(130);
  });
}
