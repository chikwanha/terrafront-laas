import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const SHOTS = join(process.cwd(), '.shots');
mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch({
  headless: process.env.HEADED !== '1',
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
  ],
});

const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
await page.goto(`${BASE}/?preset=low`, { waitUntil: 'domcontentloaded' });

let ready = false;
for (let i = 0; i < 240; i++) {
  ready = await page.evaluate(() => Boolean(window.__laas?.ready));
  if (ready) break;
  await page.waitForTimeout(500);
}

const snap = () => page.evaluate(() => {
  const tf = window.terrafront;
  return {
    ready: window.__laas?.ready ?? false,
    error: window.__laas?.error ?? null,
    connected: tf?.net?.connected ?? false,
    netId: tf?.net?.id ?? 0,
    players: tf?.net?.players?.size ?? 0,
    mobs: tf?.net?.mobs?.size ?? 0,
    pos: [tf?.me?.x ?? 0, tf?.me?.y ?? 0, tf?.me?.z ?? 0],
    hp: tf?.me?.hp ?? 0,
    weapon: tf?.net?.players?.get(tf?.net?.id)?.weapon ?? null,
    fps: window.__laas?.stats?.fps ?? 0,
    frame: window.__laas?.stats?.frame ?? 0,
  };
});

const before = await snap();
await page.mouse.click(640, 360);
await page.keyboard.down('w');
for (let i = 0; i < 8; i++) await page.waitForTimeout(250);
await page.keyboard.up('w');
const after = await snap();

// Trigger and reload smoke test: hold fire briefly, then press R.
await page.mouse.down();
for (let i = 0; i < 4; i++) await page.waitForTimeout(250);
await page.mouse.up();
await page.keyboard.press('Digit2');
await page.waitForTimeout(1200);
await page.keyboard.press('KeyR');
await page.waitForTimeout(600);
const combat = await snap();

const shot = join(SHOTS, `verify_derivative_${stamp}.png`);
await page.screenshot({ path: shot });

const dist = Math.hypot(after.pos[0] - before.pos[0], after.pos[2] - before.pos[2]);
console.log(JSON.stringify({
  ready,
  before,
  after,
  combat,
  movedMeters: Number(dist.toFixed(3)),
  errors: errors.slice(0, 12),
  screenshot: shot,
}, null, 2));

await browser.close();
