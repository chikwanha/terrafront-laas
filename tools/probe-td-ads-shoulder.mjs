/**
 * P393e follow-up: what does the top-down ⇄ ADS over-the-shoulder morph
 * actually look like? Dumps camera/pose numbers and takes screenshots at the
 * top-down, mid-morph and settled-ADS states.
 *
 * Usage: HEADED=1 node tools/run-probe.mjs 240 node tools/probe-td-ads-shoulder.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-tdads-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

const snap = (tag) => page.evaluate((tag) => {
  const cam = window.__tf.camera;
  const me = window.__tf.me;
  const c = window.terrafront.controls;
  const dir = cam.getWorldDirection(cam.position.clone());
  const head = cam.position.clone().set(me.x, me.y + 1.7, me.z);
  const vHead = head.clone().project(cam);
  const vChest = cam.position.clone().set(me.x, me.y + 1.0, me.z).project(cam);
  return {
    tag,
    me: [+me.x.toFixed(2), +me.y.toFixed(2), +me.z.toFixed(2)],
    cam: [+cam.position.x.toFixed(2), +cam.position.y.toFixed(2), +cam.position.z.toFixed(2)],
    camRel: [
      +(cam.position.x - me.x).toFixed(2),
      +(cam.position.y - me.y).toFixed(2),
      +(cam.position.z - me.z).toFixed(2),
    ],
    dist: +Math.hypot(cam.position.x - me.x, cam.position.z - me.z).toFixed(2),
    fov: +cam.fov.toFixed(1),
    yaw: +c.yaw.toFixed(3),
    pitch: +c.pitch.toFixed(3),
    aiming: c.aiming,
    topDown: c.topDown,
    locked: c.locked,
    // angle between the view axis and the body's own facing direction
    bodyFacing: +c.yaw.toFixed(3),
    viewDir: [+dir.x.toFixed(2), +dir.y.toFixed(2), +dir.z.toFixed(2)],
    headNdc: [+vHead.x.toFixed(2), +vHead.y.toFixed(2), +vHead.z.toFixed(2)],
    chestNdc: [+vChest.x.toFixed(2), +vChest.y.toFixed(2), +vChest.z.toFixed(2)],
    avatarVisible: !!window.__tf.avatar?.group?.visible,
  };
}, tag);

try {
  await page.goto(`${BASE}/?v=${Date.now()}&td=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2500);
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.freezeTruth?.(true);
  });
  await page.waitForTimeout(600);

  const box = await page.evaluate(() => {
    const el = document.querySelector('canvas:not(#minimap)');
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) };
  });

  // Park the cursor slightly above centre: a typical "aim at a zombie 12 m out".
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.42, { steps: 3 });
  await page.waitForTimeout(400);
  console.log(JSON.stringify(await snap('topdown'), null, 1));
  await page.screenshot({ path: `shots/tdads-01-topdown-${Date.now()}.png` });

  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(90);
  console.log(JSON.stringify(await snap('morph-90ms'), null, 1));
  await page.screenshot({ path: `shots/tdads-02-morph-${Date.now()}.png` });
  await page.waitForTimeout(900);
  console.log(JSON.stringify(await snap('ads-settled'), null, 1));
  await page.screenshot({ path: `shots/tdads-03-ads-${Date.now()}.png` });

  // Nudge the mouse up a little, like a player lifting the aim to the horizon.
  await page.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.42 - 90, { steps: 8 });
  await page.waitForTimeout(500);
  console.log(JSON.stringify(await snap('ads-after-look-up'), null, 1));
  await page.screenshot({ path: `shots/tdads-04-ads-up-${Date.now()}.png` });

  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(900);
  console.log(JSON.stringify(await snap('back-topdown'), null, 1));
  await page.screenshot({ path: `shots/tdads-05-back-${Date.now()}.png` });
} catch (err) {
  console.log('ERROR', err?.message ?? err);
} finally {
  await ctx.close();
}
