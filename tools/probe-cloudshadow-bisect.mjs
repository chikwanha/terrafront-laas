/**
 * P359 bisect — the frame came out blown-out white with pure-black actors.
 * Which of the two newly-live paths is responsible: PCSS, or the cloud gate?
 * Three loads, identical pose/clock/exposure: default | ablate=cloudshadow |
 * ablate=pcss. Prints mean luma of the lower 72% of the frame plus a shot each.
 *   node tools/probe-cloudshadow-bisect.mjs [stamp]
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const stamp = process.argv[2] ?? 'run';
const browser = await chromium.launch({
  headless: false,
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--no-sandbox', '--window-position=40,40'],
});

async function run(tag, query) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.setDefaultTimeout(120000);
  await page.goto(`http://127.0.0.1:8791/?probe=1&lockexp=1${query}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.waitForFunction(() => window.__laas && window.__laas.ready, undefined, {
    timeout: 240000,
    polling: 300,
  });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const p = window.__laas.getPose();
    window.__laas.setPose?.({ p: p.p, yaw: p.yaw, pitch: 0.38 });
  });
  await page.evaluate(async () => { await window.__laas.settle?.(24); });
  const file = `shots/csbisect_${tag}_${stamp}.png`;
  await page.screenshot({ path: file });
  const { data, info } = await sharp(file)
    .extract({ left: 0, top: Math.floor(720 * 0.28), width: 1280, height: 720 - Math.floor(720 * 0.28) })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0, black = 0;
  for (let i = 0; i < data.length; i++) { sum += data[i]; if (data[i] < 12) black++; }
  const lum = +(sum / data.length / 255).toFixed(4);
  const blackPct = +((100 * black) / data.length).toFixed(2);
  console.log(`${tag.padEnd(18)} meanLuma ${lum}  black(<12) ${blackPct}%  errs ${errs.length}`);
  if (errs.length) console.log('  ' + errs.slice(0, 3).join('\n  '));
  await page.close();
}

try {
  await run('default', '');
  await run('no-cloudgate', '&ablate=cloudshadow');
  await run('no-pcss', '&ablate=pcss');
  await run('no-shadows', '&ablate=shadows');
} catch (e) {
  console.log('leg failed:', e.message.split('\n')[0]);
}
await browser.close();
