// P312c: what does the main thread actually spend its 35-45 ms on?
// CDP sampling profiler over idle gameplay (frozen truth, fixed pose so the
// cull sets do not flicker). Prints self-time by function and rolls it up by
// source file so "three.js per-draw state" vs "our systems" is a fact.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
await page.click('#play');
await page.waitForTimeout(4000);
await page.evaluate(() => {
  window.terrafront.freezeTruth(true);
  window.terrafront.teleport(0, 0);
});
await page.waitForTimeout(1500);

const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
await cdp.send('Profiler.start');
await page.waitForTimeout(5000);
const { profile } = await cdp.send('Profiler.stop');

const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const counts = new Map();
for (const id of profile.samples) counts.set(id, (counts.get(id) ?? 0) + 1);
const total = profile.samples.length;
const usPerSample = 100;

const rows = [];
for (const [id, c] of counts) {
  const n = byId.get(id);
  if (!n) continue;
  const f = n.callFrame;
  const file = (f.url || '(native)').split('/').pop().split('?')[0] || '(native)';
  rows.push({ name: f.functionName || '(anon)', file, line: f.lineNumber + 1, c });
}
rows.sort((a, b) => b.c - a.c);
console.log(`samples ${total} @${usPerSample}us ⇒ ≈${(total * usPerSample / 1000).toFixed(0)} ms of main thread over 5 s\n`);

console.log('-- top self-time functions --');
for (const r of rows.slice(0, 30)) {
  console.log(`  ${String(r.c).padStart(5)} ${(r.c * usPerSample / 1000).toFixed(0).padStart(5)} ms  ${r.name.padEnd(34)} ${r.file}:${r.line}`);
}

const byFile = new Map();
for (const r of rows) byFile.set(r.file, (byFile.get(r.file) ?? 0) + r.c);
console.log('\n-- rolled up by source file --');
for (const [file, c] of [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
  console.log(`  ${((c / total) * 100).toFixed(1).padStart(5)}%  ${(c * usPerSample / 1000).toFixed(0).padStart(5)} ms  ${file}`);
}

await browser.close();
