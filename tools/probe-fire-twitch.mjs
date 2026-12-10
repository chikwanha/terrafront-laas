/**
 * P433 candidate diagnosis: "hand animation twitches once after firing"
 * (third person). Samples the avatar's hand bones EVERY GAME FRAME via a
 * late-registered engine.onUpdate hook (runs after game.update, so the pose
 * read is the frame's own), during four firing scenarios:
 *
 *   A standing hip, single shot          (fire <-> idle boundary, 21 cm gap offline)
 *   B standing hip, 10 Hz trigger        (fire.reset() mid-recoil per shot)
 *   C moving forward + firing            (P415 fireUpper layer in/out at 50 ms)
 *   D standing ADS, single shot          (fire <-> aim boundary, 3 mm offline)
 *
 * Spike rule: a frame whose hand-offset delta exceeds max(1 cm, 4x median).
 * Hand positions are avatar-local (group space) so locomotion doesn't mask.
 *
 * Usage: node tools/run-probe.mjs 180 node tools/probe-fire-twitch.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2500);

  await page.evaluate(() => {
    const game = window.terrafront;
    const dbg = window.__laasDbg;
    const me = game.meAvatar;
    game.freezeTruth(true);
    game.teleport(0, 0);

    const bones = {};
    me.group.traverse((o) => {
      if (!o.isBone) return;
      if (/^mixamorigRightHand_\d+$/.test(o.name)) bones.r = o;
      if (/^mixamorigLeftHand_\d+$/.test(o.name)) bones.l = o;
    });
    window.__bones = bones;

    window.__scenes = {};
    window.__rec = null;
    window.__recOn = false;
    if (!window.__samplerInstalled) {
      window.__samplerInstalled = true;
      const inv = me.group.matrixWorld.clone().invert();
      const R = [0, 0, 0], L = [0, 0, 0];
      const toLocal = (bone, out, iv) => {
        const e = bone.matrixWorld.elements, w = iv.elements;
        const x = e[12], y = e[13], z = e[14];
        out[0] = w[0] * x + w[4] * y + w[8] * z + w[12];
        out[1] = w[1] * x + w[5] * y + w[9] * z + w[13];
        out[2] = w[2] * x + w[6] * y + w[10] * z + w[14];
      };
      dbg.engine.onUpdate(() => {
        if (!window.__recOn || !window.__rec) return;
        const rig = me.rig;
        if (!rig || !rig.hand || !bones.r || !bones.l) return;
        me.group.updateMatrixWorld(true);
        inv.copy(me.group.matrixWorld).invert();
        toLocal(bones.r, R, inv);
        toLocal(bones.l, L, inv);
        const fire = rig.fire;
        window.__rec.push({
          R: [...R], L: [...L],
          active: rig.active?.getClip()?.name ?? '-',
          fireTime: fire ? +fire.time.toFixed(4) : -1,
          fireW: fire ? +fire.getEffectiveWeight().toFixed(3) : -1,
          fireUpW: rig.fireUpper ? +rig.fireUpper.getEffectiveWeight().toFixed(3) : -1,
          hold: +me.shootHold.toFixed(3),
          kick: +me.kick.toFixed(3),
        });
      });
    }
  });

  const drive = async (name, fn) => {
    await page.evaluate((n) => {
      window.__rec = [];
      window.__recOn = true;
      window.__sceneName = n;
    }, name);
    await fn();
    await page.evaluate((n) => {
      window.__recOn = false;
      window.__scenes[n] = window.__rec;
      window.__rec = null;
    }, name);
  };

  await drive('A_hip_single', async () => {
    await page.waitForTimeout(350);
    await page.evaluate(() => window.terrafront.meAvatar.triggerFire(0.1));
    await page.waitForTimeout(1200);
  });

  await drive('B_hip_auto10hz', async () => {
    await page.evaluate(() => {
      window.__bTimer = setInterval(() => window.terrafront.meAvatar.triggerFire(0.1), 100);
    });
    await page.waitForTimeout(1300);
    await page.evaluate(() => clearInterval(window.__bTimer));
    await page.waitForTimeout(500);
  });

  await drive('C_move_fire', async () => {
    await page.mouse.click(480, 270);
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(600);
    await page.evaluate(() => window.terrafront.meAvatar.triggerFire(0.1));
    await page.waitForTimeout(900);
    await page.keyboard.up('KeyW');
    await page.waitForTimeout(300);
  });

  await drive('D_ads_single', async () => {
    // controls.aiming is recomputed every frame from rawAim — drive the real
    // source (mouseAim) or the assignment gets stomped within one frame.
    await page.evaluate(() => { window.terrafront.controls.mouseAim = true; });
    await page.waitForTimeout(450);
    await page.evaluate(() => window.terrafront.meAvatar.triggerFire(0.1));
    await page.waitForTimeout(1000);
    await page.evaluate(() => { window.terrafront.controls.mouseAim = false; });
    await page.waitForTimeout(200);
  });

  // analyse in page (keeps payload small): per-scenario spikes
  const out = await page.evaluate(() => {
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const res = {};
    for (const [name, rec] of Object.entries(window.__scenes)) {
      if (!rec || rec.length < 3) {
        res[name] = { frames: rec ? rec.length : 0, empty: true, spikes: [] };
        continue;
      }
      const deltas = [];
      for (let i = 1; i < rec.length; i++) {
        deltas.push({
          i,
          dr: dist(rec[i].R, rec[i - 1].R),
          dl: dist(rec[i].L, rec[i - 1].L),
          row: rec[i],
        });
      }
      const sortedR = deltas.map((d) => d.dr).sort((a, b) => a - b);
      const med = sortedR[Math.floor(sortedR.length / 2)];
      const spikes = deltas.filter((d) => d.dr > Math.max(0.01, 4 * med) && d.dr > 2 * med);
      res[name] = {
        frames: rec.length,
        medianDelta: +med.toFixed(5),
        p95: +sortedR[Math.floor(sortedR.length * 0.95)].toFixed(5),
        maxDelta: +Math.max(...sortedR).toFixed(5),
        spikes: spikes.slice(0, 12).map((s) => ({
          frame: s.i,
          dR: +s.dr.toFixed(4),
          dL: +s.dl.toFixed(4),
          active: s.row.active,
          fireTime: s.row.fireTime,
          fireW: s.row.fireW,
          fireUpW: s.row.fireUpW,
          hold: s.row.hold,
          kick: s.row.kick,
        })),
        first: rec[0], last: rec[rec.length - 1],
      };
    }
    return res;
  });

  for (const [name, r] of Object.entries(out)) {
    console.log(`\n=== ${name} (${r.frames} frames) ===`);
    if (r.empty) { console.log('  EMPTY recording'); continue; }
    console.log(`hand delta per frame: median ${(r.medianDelta * 100).toFixed(2)}cm  p95 ${(r.p95 * 100).toFixed(2)}cm  max ${(r.maxDelta * 100).toFixed(2)}cm`);
    for (const s of r.spikes) {
      console.log(`  SPIKE f${s.frame} dR=${(s.dR * 100).toFixed(2)}cm dL=${(s.dL * 100).toFixed(2)}cm active=${s.active} fireT=${s.fireTime} fireW=${s.fireW} fireUpW=${s.fireUpW} hold=${s.hold} kick=${s.kick}`);
    }
    if (!r.spikes.length) console.log('  no spikes');
  }
} finally {
  await browser.close();
}
