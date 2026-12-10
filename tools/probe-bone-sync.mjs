/**
 * P430 diagnostic — quantify what the reference-style bone sync changed.
 * Compares the NEW per-bone world matrix with the OLD `K · bodyWorld · m[i]`
 * rule, in the same frame. No product code is touched.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-bonesync`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 640, height: 360 },
  args: ['--no-sandbox', '--no-first-run', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });
await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
  undefined, { timeout: 300000, polling: 300 });
await page.evaluate(() => document.getElementById('play')?.click());
await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
  undefined, { timeout: 60000, polling: 200 });
await page.waitForTimeout(1200);
await page.evaluate(() => {
  window.__laas.onTimePacket = () => {};
  window.terrafront.topDown.enabled = false;
  document.getElementById('overlay').style.display = 'none';
  const f = window.__tf.ragdolls.field;
  const cam = window.__tf.camera;
  const e = cam.matrixWorld.elements;
  const d = { x: -e[8], z: -e[10] };
  const l = Math.hypot(d.x, d.z) || 1;
  const x = cam.position.x + (d.x / l) * 6;
  const z = cam.position.z + (d.z / l) * 6;
  f.spawn(90060, 1, x, f.terrainY(x, z), z, Math.atan2(-(d.x / l), -(d.z / l)), 1, 9);
});

for (const wait of [200, 600, 1200]) {
  await page.waitForTimeout(wait);
  const row = await page.evaluate(() => {
    const f = window.__tf.ragdolls.field;
    const c = f.corpses.find((q) => q.mobId === 90060);
    if (!c) return { ok: false };
    const M4 = c.k.constructor;
    const Q = c.root.quaternion.constructor;
    const V3 = c.bones[0].position.constructor;
    const oldM = new M4(); const pa = new V3(); const qa = new Q(); const sa = new V3();
    const pb = new V3(); const qb = new Q(); const sb = new V3();
    let maxPos = 0; let maxAng = 0; let changed = 0;
    const ownerErr = []; const followerErr = [];
    for (let i = 0; i < c.bones.length; i++) {
      const j = c.attachBody[i];
      if (j < 0 || !c.kq[j]) continue;
      oldM.copy(c.kq[j]).multiply(c.m[i]);
      oldM.decompose(pa, qa, sa);
      c.bones[i].matrixWorld.decompose(pb, qb, sb);
      const dp = pa.distanceTo(pb);
      const da = 2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180 / Math.PI;
      maxPos = Math.max(maxPos, dp); maxAng = Math.max(maxAng, da);
      if (dp > 1e-4 || da > 0.01) changed++;
      (c.owner[i] >= 0 ? ownerErr : followerErr).push({ dp, da });
    }
    const worst = (a) => a.length ? a.reduce((m, r) => (r.da > m.da ? r : m)) : { dp: 0, da: 0 };
    return { ok: true, age: +c.age.toFixed(2), bones: c.bones.length,
      changed, maxPos: +maxPos.toFixed(4), maxAng: +maxAng.toFixed(2),
      owner: worst(ownerErr), follower: worst(followerErr),
      followerCount: followerErr.length };
  });
  console.log('[sync]', JSON.stringify(row));
}
await ctx.close();
