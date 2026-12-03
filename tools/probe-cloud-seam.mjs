// P296: hunt the straight-edged "clipped cloud" the owner saw.
//
// A hard, dead-straight edge in a cloud deck cannot come from noise — it comes
// from a discontinuity in a *sampling coordinate*. The cloud field is tiled with
// `.fract()` at BASE_TILE / DETAIL_TILE / WEATHER_WORLD metres, and none of the
// baked noise volumes are periodic, so every tile boundary is a step in density.
//
// This probe stands still, sweeps yaw, and screenshots the sky. Analysis happens
// in python afterwards (tools/analyse-cloud-seam.py): a seam shows up as a
// column whose vertical luminance step persists over 100+ rows.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const QUERY = process.env.QUERY ?? '';
const PITCH = Number(process.env.PITCH ?? 0.42);
const STEP_DEG = Number(process.env.STEP ?? 20);
const tag = process.env.TAG ?? 'default';
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = 'D:/FastProjects/WebGPU/terrafront-laas/.shots/seam';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  await page.goto(`${BASE}/${QUERY ? `?${QUERY}` : ''}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });
  const play = page.locator('#play');
  if (await play.count()) { await play.click(); await page.waitForTimeout(600); }

  // Stand where the owner stood: the server's current roster position.
  const h = await (await fetch(`${BASE}/health`)).json();
  const me = h.roster?.[0];
  const px = Number(me?.pos?.[0] ?? 0);
  const py = Number(me?.pos?.[1] ?? 0);
  const pz = Number(me?.pos?.[2] ?? 0);
  console.log('player', JSON.stringify({ px, py, pz }), 'sun', JSON.stringify(h.dayNight));

  // Face +yaw = 0 (north) for the first frame; the sweep then covers 360 deg.
  await page.evaluate(({ px, py, pz, pitch }) => {
    window.__laas.setPose?.({ p: [px, py + 1.62, pz], yaw: 0, pitch });
  }, { px, py, pz, pitch: PITCH });
  await page.waitForTimeout(900);

  let best = null;
  for (let deg = 0; deg < 360; deg += STEP_DEG) {
    await page.evaluate(({ deg, px, py, pz, pitch }) => {
      window.__laas.setPose?.({ p: [px, py + 1.62, pz], yaw: (deg * Math.PI) / 180, pitch });
    }, { deg, px, py, pz, pitch: PITCH });
    await page.waitForTimeout(320);
    const file = `${outDir}/${stamp}-${tag}-yaw${String(deg).padStart(3, '0')}.png`;
    await page.screenshot({ path: file });
    console.log('shot', file);
    if (!best) best = file;
  }

  const info = await page.evaluate(() => ({
    progs: window.__pipewatch?.programs ?? -1,
    compiles: window.__pipewatch?.events?.length ?? -1,
  }));
  console.log('info', JSON.stringify(info));
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.slice(0, 3).join(' | ') : ''}`);
  console.log('stamp', stamp);
} finally {
  await browser.close();
}
