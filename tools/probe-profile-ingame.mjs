// P282: in-game CPU profile. The pre-#play profile pointed at updateForRender /
// bind-group creation, but that was the main menu; redo it where the player is.
// Aggregates self time per (function, url:line) and prints the top offenders.
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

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
await page.waitForTimeout(3000);

const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
await cdp.send('Profiler.start');
await page.waitForTimeout(4000);
const { profile } = await cdp.send('Profiler.stop');

const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const self = new Map();
profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));

const rows = [];
for (const [id, us] of self) {
  const n = byId.get(id);
  if (!n) continue;
  const cf = n.callFrame;
  const url = (cf.url || '').replace(BASE, '').replace(/^.*\/dist\//, 'dist/');
  rows.push({ ms: us / 1000, fn: cf.functionName || '(anon)', at: `${url}:${cf.lineNumber + 1}` });
}
rows.sort((a, b) => b.ms - a.ms);
const total = rows.reduce((s, r) => s + r.ms, 0);

// merge by fn+site
const agg = new Map();
for (const r of rows) {
  const k = `${r.fn} @ ${r.at}`;
  agg.set(k, (agg.get(k) ?? 0) + r.ms);
}
const top = [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 22);
console.log(`total sampled ${total.toFixed(0)} ms over 4 s\n`);
for (const [k, ms] of top) console.log(`${ms.toFixed(0).padStart(6)} ms  ${(ms / 40).toFixed(1).padStart(5)}%  ${k}`);

// group by file so the pass shows up even when functions are inlined/anon
const byFile = new Map();
for (const r of rows) {
  const f = r.at.replace(/:\d+$/, '');
  byFile.set(f, (byFile.get(f) ?? 0) + r.ms);
}
console.log('\nby file:');
for (const [f, ms] of [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10))
  console.log(`${ms.toFixed(0).padStart(6)} ms  ${f}`);

writeFileSync('tools/.profile-ingame.json', JSON.stringify(rows.slice(0, 300), null, 1));
await browser.close();
