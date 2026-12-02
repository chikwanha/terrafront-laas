// P274: measure the divergence between the two clocks the server mixes.
// Shooting sets `player.lastFire = simTime` (seconds accumulated from MEASURED
// dt, P262). Switching a weapon sets it to `tick / TICK_RATE - cooldown`
// (a fixed-30 Hz assumption). If those clocks have drifted apart, a swap can
// push `lastFire` into the future and silently refuse every shot until real
// time catches up. Read both numbers through /health after one shot.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const TICK_RATE = 30;

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });

  let h = await (await fetch(`${BASE}/health`)).json();
  for (let i = 0; i < 15 && (!h.roster?.length || h.roster[0].dead); i++) {
    await page.waitForTimeout(1000);
    h = await (await fetch(`${BASE}/health`)).json();
  }
  if (!h.roster?.length) { console.log('not joined — abort'); process.exit(0); }

  // One round so lastFire is stamped from simTime.
  await page.evaluate(() => {
    window.terrafront.net.sendInput({
      mx: 0, mz: 0, yaw: 0, pitch: 0, sprint: false, fire: false,
      shot: 1, reload: false, aiming: false, torch: false, muzzle: null,
    });
  });
  await page.waitForTimeout(400);

  const a = await (await fetch(`${BASE}/health`)).json();
  const p = a.roster[0];
  const tickSeconds = a.tick / TICK_RATE;
  const drift = tickSeconds - p.lastFire;
  console.log(`tick=${a.tick}  tick/TICK_RATE=${tickSeconds.toFixed(2)}s`);
  console.log(`lastFire(=simTime at that shot)=${p.lastFire}s  ammo=${p.ammo}`);
  console.log(`drift = tick/TICK_RATE - simTime = ${drift.toFixed(2)}s`);
  console.log(drift > 0
    ? `>>> the fixed-30 Hz clock is AHEAD by ${drift.toFixed(1)}s: a weapon swap stamps lastFire ${drift.toFixed(1)}s into the future`
    : '>>> simTime is ahead; a swap cannot block firing');
} finally {
  await browser.close();
}
