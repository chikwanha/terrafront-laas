/**
 * Water on/off alternation, 3 rounds, same page and camera.
 *
 * A single baseline is worthless on this box: two runs of the SAME build with
 * the same flags measured 42 and 65 fps, and the second baseline of an ablation
 * run came out 3.5 fps ABOVE the first. Only an alternating A/B in one page
 * survives that drift, so this probe reports every round and the median gap.
 *
 * Run: node tools/probe-water-ab.mjs
 * Env: VW/VH (1920/1080), ROUNDS (3), SPAN (ms per measurement)
 */
import { chromium } from 'playwright';

const URL_BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const VW = Number(process.env.VW ?? 1920);
const VH = Number(process.env.VH ?? 1080);
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const SPAN = Number(process.env.SPAN ?? 2500);
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: VW, height: VH } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });

  const QUERY = process.env.QUERY ?? '';
  await page.goto(`${URL_BASE}/${QUERY}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.waitForTimeout(2500);
  await page.click('#play');
  await page.waitForTimeout(600);
  await page.mouse.click(Math.round(VW / 2), Math.round(VH / 2));
  await page.evaluate(() => {
    window.terrafront.net.sendTime({ h: 11, s: 0, a: false });
    window.__laas.onTimePacket?.({
      h: 11, s: 0, lat: Number.NaN, d: Number.NaN, a: 0, az: Number.NaN, el: Number.NaN,
    });
  });
  await page.waitForTimeout(3500);

  const spot = await page.evaluate(() => {
    const hf = window.__laasDbg?.engine?.heightfield;
    const depthAt = (x, z) => hf.waterYAtCpu(x, z) - hf.heightAtCpu(x, z);
    let best = null;
    for (let r = 20; r < 220; r += 5) {
      for (let a = 0; a < 32; a++) {
        const th = (a / 32) * Math.PI * 2;
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const dd = depthAt(x, z);
        if (dd < 0.25 || dd > 0.5) continue;
        let wet = 0;
        for (const [dx, dz] of [[10, 0], [-10, 0], [0, 10], [0, -10], [20, 20], [-20, -20], [30, 0], [-30, 0]]) {
          if (depthAt(x + dx, z + dz) > 0.05) wet++;
        }
        if (!best || wet > best.wet) best = { x, z, wet };
      }
      if (best && best.wet >= 7) break;
    }
    return best;
  });
  await page.evaluate(({ x, z }) => {
    window.terrafront.teleport(x, z);
    const c = window.terrafront.controls;
    c.orbitLatched = true;
    c.orbitYaw = 0;
    c.orbitPitch = 0.5;
  }, spot);
  await page.mouse.click(Math.round(VW / 2), Math.round(VH / 2));
  await page.waitForTimeout(9000);

  const measure = (ms) => page.evaluate((dur) => new Promise((resolve) => {
    const t0 = performance.now();
    let frames = 0;
    const fr = [];
    const step = () => {
      fr.push(window.__laas?.stats?.frameMs ?? 0);
      frames++;
      if (performance.now() - t0 < dur) requestAnimationFrame(step);
      else {
        const b = [...fr].sort((x, y) => x - y);
        resolve({
          fps: +(frames / ((performance.now() - t0) / 1000)).toFixed(1),
          p50: +(b[Math.floor(b.length / 2)] ?? 0).toFixed(2),
          draws: window.__laas?.stats?.drawCalls,
        });
      }
    };
    requestAnimationFrame(step);
  }), ms);

  // TARGET=water|forests|grass|farShell|canopy — the group to alternate.
  const TARGET = process.env.TARGET ?? 'water';
  const setWater = (v) => page.evaluate(({ on, t }) => {
    const d = window.__laasDbg;
    if (t === 'water') d.water.group.visible = on;
    else if (t === 'forests') d.forests.group.visible = on;
    else if (t === 'grass') d.grassRing.group.visible = on;
    else if (t === 'farShell') d.terrainFarShell.visible = on;
    else if (t === 'canopy') d.canopyShell.visible = on;
    else if (t === 'prepass') {
      // the depth-prepass twin group is a plain child Group of forests.group
      const gp = d.forests.group.children.find((o) => o.type === 'Group' && !o.userData?.vegCascade);
      if (gp) gp.visible = on;
    }
    else if (t === 'vegFarCasters') {
      // Only cascade 2..3 casters (the two far cascades) — the `?vegcast=2` set.
      for (const o of d.forests.group.children) {
        const c = o.userData?.vegCascade;
        if (typeof c === 'number' && c >= 2) o.visible = on;
      }
    }
    else if (t === 'vegCasters' || t === 'vegColor') {
      // P301 tags: userData.vegCascade = -1 for the visible draw, 0..3 for the
      // shadow-only caster that feeds ONLY that cascade.
      const want = t === 'vegCasters' ? (c) => c >= 0 : (c) => c < 0;
      for (const o of d.forests.group.children) {
        const c = o.userData?.vegCascade;
        if (typeof c === 'number' && want(c)) o.visible = on;
      }
    }
  }, { on: v, t: TARGET });

  const rows = [];
  for (let i = 0; i < ROUNDS; i++) {
    await setWater(true);
    await page.waitForTimeout(600);
    rows.push({ round: i, state: TARGET, ...(await measure(SPAN)) });
    await setWater(false);
    await page.waitForTimeout(600);
    rows.push({ round: i, state: 'noWater', ...(await measure(SPAN)) });
  }
  await setWater(true);

  const med = (a) => { const b = [...a].sort((x, y) => x - y); return +(b[Math.floor(b.length / 2)] ?? 0).toFixed(1); };
  const w = rows.filter((r) => r.state === TARGET).map((r) => r.fps);
  const n = rows.filter((r) => r.state === 'noWater').map((r) => r.fps);

  console.log(`viewport ${VW}x${VH}`);
  for (const r of rows) {
    console.log(`round ${r.round} ${r.state.padEnd(8)} fps=${String(r.fps).padStart(6)} p50=${String(r.p50).padStart(6)} draws=${r.draws}`);
  }
  console.log(`median ${TARGET}=${med(w)} off=${med(n)} gap=${(med(n) - med(w)).toFixed(1)} fps  (${(1000 / med(w)).toFixed(1)} ms vs ${(1000 / med(n)).toFixed(1)} ms)`);
  console.log(JSON.stringify({ errors }));
} finally {
  await browser.close();
}
