/**
 * Moon disc + phase check from a fly camera that can actually be pointed up.
 *   node tools/probe-moon-disc.mjs [stamp]
 *
 * Third-person pitch parks the rig above the character, so the sky is only
 * reachable in fly mode (`?alt`). Three phases: full / quarter / crescent.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const stamp = process.argv[2] ?? 'run';

const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.setDefaultTimeout(120000);

// fly camera, pitched up at the full moon's culmination
await page.goto(`${BASE}/?probe=1&alt=400&x=0&z=900&yaw=0&pitch=1.15`, {
  waitUntil: 'domcontentloaded', timeout: 60000,
});
await page.waitForFunction(
  () => window.__laas && (window.__laas.ready || window.__laas.error != null),
  undefined, { timeout: 180000, polling: 300 },
);
await page.bringToFront();
await page.evaluate(() => document.getElementById('play')?.click());
await page.evaluate(() => { window.__laas.onTimePacket = () => {}; });

// day 172 full · 179.4 waning gibbous · 181.6 last quarter · 184.4 crescent
for (const [name, day] of [['full', 172], ['gibbous', 179.4], ['quarter', 181.6], ['crescent', 184.4]]) {
  const info = await page.evaluate(async (d) => {
    const dbg = window.__laasDbg;
    dbg.dayNight.speed = 0;
    dbg.dayNight.dayOfYear = d;
    await window.__laas.setTimeOfDay(18.75);
    await window.__laas.settle?.(70);
    const s = dbg.sunSky;
    return {
      phase: +s.moonPhase.toFixed(3),
      illum: +s.moonIllum.toFixed(3),
      az: +s.moonDirWorld.x.toFixed(2) + ',' + +s.moonDirWorld.z.toFixed(2),
    };
  }, day);
  await page.evaluate(() => {
    // aim straight at the moon so the shot is not a framing lottery
    const m = window.__laasDbg.sunSky.moonDirWorld;
    // third-person rig: pitch slides the boom up/down, so aim with a small
    // NEGATIVE pitch (camera slightly below the character, looking up)
    const yaw = Math.atan2(-m.x, -m.z);
    window.__laas.setPose?.({ p: [0, 140, 900], yaw, pitch: -0.55 });
  });
  await page.evaluate(async () => { await window.__laas.settle?.(40); });
  await page.screenshot({ path: `shots/moondisc_${name}_${stamp}.png` });
  console.log(`[${name}]`, JSON.stringify(info));
}

console.log('[errors]', JSON.stringify(errors.slice(0, 5)));
await browser.close();
