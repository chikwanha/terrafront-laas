/**
 * P302: differential CPU profile — idle window vs firing window, same session.
 *
 * Absolute profiles are dominated by the always-on scene cost, so this compares
 * per-second sample rates per function and prints what actually grows when the
 * trigger is held.
 *
 * Usage: node tools/probe-fire-diff.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const WIN = Number(process.env.WIN ?? 2200);
const PAIRS = Number(process.env.PAIRS ?? 2);

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-firediff-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));

const capture = async (cdp, ms) => {
  await cdp.send('Profiler.start');
  await page.waitForTimeout(ms);
  const { profile } = await cdp.send('Profiler.stop');
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map();
  for (const id of profile.samples) self.set(id, (self.get(id) ?? 0) + 1);
  const frames = new Map();
  let total = 0;
  for (const [id, count] of self) {
    const n = byId.get(id);
    if (!n) continue;
    const f = n.callFrame;
    const key = `${f.functionName || '(anon)'} @ ${String(f.url).split('/').pop().split('?')[0]}:${f.lineNumber + 1}`;
    frames.set(key, (frames.get(key) ?? 0) + count);
    total += count;
  }
  return { frames, total, ms };
};

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2500);
  await page.evaluate(async () => {
    document.getElementById('hud')?.style.setProperty('display', 'none');
    window.__laas.onTimePacket = () => {};
    window.terrafront?.freezeTruth?.(true);
    const d = window.__laasDbg.dayNight;
    d.speed = 0; d.dayOfYear = 207;
    await window.__laas.setTimeOfDay(12);
    await window.__laas.settle?.(60);
    window.__laas.setPose?.({ p: [0, 260, 0], yaw: 0, pitch: 0 });
    await window.__laas.settle?.(40);
  });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });

  const idle = [];
  const fire = [];
  for (let i = 0; i < PAIRS; i++) {
    await page.waitForTimeout(2700);
    idle.push(await capture(cdp, WIN));
    await page.mouse.move(640, 380);
    await page.mouse.down();
    fire.push(await capture(cdp, WIN));
    await page.mouse.up();
  }

  const rate = (runs) => {
    const m = new Map();
    let total = 0;
    for (const r of runs) {
      total += r.total;
      for (const [k, v] of r.frames) m.set(k, (m.get(k) ?? 0) + v);
    }
    const secs = runs.reduce((s, r) => s + r.ms, 0) / 1000;
    return { m, total, secs };
  };
  const A = rate(idle);
  const B = rate(fire);
  console.log(`idle: ${A.total} samples in ${A.secs.toFixed(1)}s = ${(A.total / A.secs / 1000).toFixed(2)} Msamples/s`);
  console.log(`fire: ${B.total} samples in ${B.secs.toFixed(1)}s = ${(B.total / B.secs / 1000).toFixed(2)} Msamples/s`);

  const keys = new Set([...A.m.keys(), ...B.m.keys()]);
  const rows = [...keys].map((k) => {
    const a = (A.m.get(k) ?? 0) / A.secs;
    const b = (B.m.get(k) ?? 0) / B.secs;
    return { k, a, b, d: b - a };
  }).sort((x, y) => y.d - x.d);

  console.log('\ntop growth (samples/s, ×0.2 = ms of CPU per second):');
  for (const r of rows.slice(0, 18)) {
    console.log(`  ${r.d > 0 ? '+' : ''}${r.d.toFixed(0).padStart(6)}/s   ${r.a.toFixed(0).padStart(6)} -> ${r.b.toFixed(0).padStart(6)}   ${r.k}`);
  }
  console.log('\ntop absolute in fire window:');
  for (const r of rows.sort((x, y) => y.b - x.b).slice(0, 10)) {
    console.log(`  ${r.b.toFixed(0).padStart(6)}/s   ${r.k}`);
  }
} finally {
  await ctx.close();
}
