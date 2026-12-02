// P277: a swap must never show the procedural block-gun. That placeholder is
// built whenever `weaponTemplateFor(type)` is null — i.e. the slot's GLB has not
// arrived yet. Two things to prove:
//   1. a fresh session now fetches ALL four weapon GLBs at startup;
//   2. a swap to any slot issues no fetch (= the real model was already in).
// Slot keys are pressed 2.5 s apart because a swap owns the hands for 1.95 s —
// pressing faster makes the server refuse the request and looks like "no fetch".
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const SLOTS = [['Digit4', 'shotgun'], ['Digit3', 'smg'], ['Digit2', 'rifle'], ['Digit1', 'carbine']];

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const serverWeapon = async () => {
  const h = await (await fetch(`${BASE}/health`)).json();
  return h.roster?.[0]?.weapon ?? '(none)';
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const t0 = Date.now();
  const fetched = [];
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/models/weapons/')) fetched.push(`+${((Date.now() - t0) / 1000).toFixed(1)}s ${u.split('/').pop()}`);
  });

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  console.log(`ready at +${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await page.waitForTimeout(4000);
  console.log(`startup fetches (${fetched.length}): ${fetched.join(' | ') || '(none)'}`);
  const startupSet = new Set(fetched.map((f) => f.split(' ').pop()));
  const want = ['mk14.glb', 'm4a1.glb', 'ks7.glb', 'smg.glb'];
  const missing = want.filter((w) => !startupSet.has(w));
  console.log(`preload coverage: ${missing.length ? 'MISSING ' + missing.join(',') : 'all four'}`);

  let allClean = missing.length === 0;
  for (const [key, name] of SLOTS) {
    const before = fetched.length;
    await page.keyboard.press(key);
    await page.waitForTimeout(600);
    const armed = await serverWeapon();
    await page.waitForTimeout(1600);
    const added = fetched.slice(before);
    const switched = armed === name;
    console.log(`${name}: server=${armed} ${switched ? 'OK' : 'NOT SWITCHED'}  fetch-at-swap=${added.length ? added.join(',') : 'none'}`);
    if (!switched || added.length) allClean = false;
  }
  console.log(allClean ? 'RESULT PASS — no placeholder path reachable' : 'RESULT FAIL');
  process.exitCode = allClean ? 0 : 1;
} finally {
  await browser.close();
}
