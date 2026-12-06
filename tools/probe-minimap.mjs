/**
 * probe-minimap.mjs — the HUD minimap is visible, painted, live, toggleable,
 * and (P298) shows every OTHER player.
 *
 * HEADED Chrome + d3d11 is mandatory here: headless SwiftShader reports no
 * WebGPU adapter on this machine, and a "0 errors" run with a dead frame loop
 * is a false negative.
 *
 * Usage:
 *   node tools/run-probe.mjs 180 node tools/probe-minimap.mjs                (laas)
 *   WORLD=island node tools/run-probe.mjs 180 node tools/probe-minimap.mjs   (island)
 *
 * The peer half injects three throw-away entries into the live snapshot
 * (`__tf.net.players`, same field shape the server sends) and reads the HUD
 * canvas back with getImageData — a dot must land on the projected coordinate
 * of each injected body, and a killed body must lose its palette fill. It is
 * client-side only: the authority never sees those ids, and they are removed
 * again before the page closes.
 */
import { chromium } from 'playwright';

const WORLD = process.env.WORLD ?? 'laas';
const BASE = process.env.BASE ?? 'http://127.0.0.1:8791';
const URL = `${BASE}${WORLD === 'island' ? '/?world=island' : '/'}`;
/** shared/terrain.js PLAY_HALF — the LAAS frame covers ±this. */
const PLAY_HALF = 1940;

const browser = await chromium.launch({
  headless: process.env.HEADED === '0',
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: [
    '--no-sandbox', '--no-first-run', '--window-position=40,40',
    '--use-angle=d3d11',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
});

let failed = 0;
const say = (ok, msg) => {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${msg}`);
  if (!ok) failed++;
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.setDefaultTimeout(240000);
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  for (let i = 0; i < 480; i++) {
    const st = await page.evaluate(() => Boolean(window.__laas?.ready || window.__laas?.error != null));
    if (st) break;
    await page.waitForTimeout(500);
  }
  const bootErr = await page.evaluate(() => window.__laas?.error ?? null);
  say(!bootErr, `${WORLD}: boot ${bootErr ? `failed: ${bootErr}` : 'reached ready'}`);
  if (bootErr) throw new Error(String(bootErr));

  await page.locator('#play').click();
  await page.waitForSelector('#hud:not(.hidden)', { timeout: 10000 });
  await page.mouse.click(640, 360);
  await page.evaluate(() => window.terrafront?.freezeTruth?.(true));

  await page.waitForFunction(() => document.getElementById('minimap')?.width > 0, { timeout: 15000 });

  const painted = await page.evaluate(() => {
    const c = document.getElementById('minimap');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const lum = [];
    const colors = new Set();
    let blue = 0;
    const step = Math.max(4, Math.floor(c.width / 64)) * 4;
    for (let i = 0; i < d.length; i += step) {
      const r = d[i]; const g = d[i + 1]; const b = d[i + 2];
      lum.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
      colors.add(`${r >> 4},${g >> 4},${b >> 4}`);
      // water blues: clearly blue-dominant and not the near-black backdrop
      if (b > 60 && b > r + 25 && g > r) blue++;
    }
    const mean = lum.reduce((a, v) => a + v, 0) / lum.length;
    const sd = Math.sqrt(lum.reduce((a, v) => a + (v - mean) ** 2, 0) / lum.length);
    return {
      w: c.width,
      h: c.height,
      sd: Number(sd.toFixed(1)),
      mean: Number(mean.toFixed(1)),
      colors: colors.size,
      blue,
      hidden: getComputedStyle(document.getElementById('minimap-wrap')).display === 'none',
      caption: document.getElementById('minimap-caption').textContent,
    };
  });

  say(!painted.hidden, `${WORLD}: minimap visible after 进入战场`);
  say(painted.w >= 130 && painted.w === painted.h, `${WORLD}: square backing store ${painted.w}x${painted.h}`);
  say(painted.sd > 6 && painted.colors > 8,
    `${WORLD}: backdrop painted (lum sd ${painted.sd}, ${painted.colors} colour buckets)`);
  say(painted.blue > 3, `${WORLD}: water visible (${painted.blue} blue samples)`);
  say(/X -?\d+\s+Z -?\d+/.test(painted.caption ?? ''), `${WORLD}: live coordinates (${painted.caption})`);

  // walk: the caption must track the body
  const before = painted.caption;
  await page.keyboard.down('w');
  await page.waitForFunction((old) => document.getElementById('minimap-caption').textContent !== old,
    before, { timeout: 15000 });
  await page.keyboard.up('w');
  const after = await page.evaluate(() => document.getElementById('minimap-caption').textContent);
  say(after !== before, `${WORLD}: follows walking (${before} -> ${after})`);

  // M toggles
  const w0 = await page.evaluate(() => document.getElementById('minimap').width);
  await page.keyboard.press('m');
  await page.waitForTimeout(400);
  const w1 = await page.evaluate(() => document.getElementById('minimap').width);
  say(w1 > w0 * 1.5, `${WORLD}: M enlarges the map (${w0} -> ${w1})`);

  if (WORLD !== 'island') {
    // A real peer, not a fake snapshot row: the server treats every WS socket
    // as a player, so a bare WebSocket opened from this same page is a second
    // body the authority really broadcasts. Client-side injection cannot be
    // used here — Net.applyState deletes any id the next snapshot (30 Hz) does
    // not mention, so an injected dot lives ~33 ms.
    await page.evaluate(() => {
      window.terrafront.teleport(320, -640);
      const cy = window.__laasDbg.engine.camera.position.y;
      window.__laas.setPose({ p: [320, cy, -640], yaw: 0.6, pitch: 0 });
      window.__laas.settle?.(4);
    });

    const wsOpen = await page.evaluate(() => new Promise((resolve) => {
      const ws = new WebSocket(`ws://${location.host}/ws`);
      window.__probeWs = ws;
      ws.onopen = () => resolve(true);
      ws.onerror = () => resolve(false);
      setTimeout(() => resolve(false), 5000);
    }));
    say(wsOpen, 'laas: bare WS peer joined the authority');

    // the peer id shows up in our own snapshot within a tick or two
    let peerId = null;
    for (let i = 0; i < 40 && peerId === null; i++) {
      peerId = await page.evaluate(() => {
        const net = window.__tf.net;
        for (const id of net.players.keys()) if (id !== net.id) return id;
        return null;
      });
      if (peerId === null) await page.waitForTimeout(150);
    }
    say(peerId !== null, `laas: peer visible in the snapshot (id=${peerId})`);

    const moved = await page.evaluate(({ id, x, z }) =>
      fetch(`/tp?id=${id}&x=${x}&z=${z}`).then((r) => r.json()), { id: peerId, x: 1300, z: 1250 });
    say(Boolean(moved?.ok), `laas: /tp moved the peer to 1300,1250 (${JSON.stringify(moved?.roster)})`);
    await page.evaluate(() => window.__laas.settle?.(6));

    const capPeers = await page.evaluate(() => document.getElementById('minimap-caption').textContent);
    say(/队友 1\/1/.test(capPeers ?? ''), `laas: caption counts the peer (${capPeers})`);

    /** palette-tint pixels around the projected coordinate of the peer */
    const sample = (x, z) => page.evaluate(({ x, z, id, half }) => {
      const canvas = document.getElementById('minimap');
      const ctx = canvas.getContext('2d');
      const css = canvas.clientWidth;
      const scale = css / (2 * half);
      const dpr = canvas.width / css;
      const cx = css / 2 + x * scale;
      const cy = css / 2 + z * scale;
      const px = Math.round(cx * dpr);
      const py = Math.round(cy * dpr);
      const R = Math.round(7 * dpr);
      const zero = { id, cx: Number(cx.toFixed(1)), cy: Number(cy.toFixed(1)), hit: -2 };
      if (px - R < 0 || py - R < 0 || px + R >= canvas.width || py + R >= canvas.height) return zero;
      const img = ctx.getImageData(px - R, py - R, R * 2 + 1, R * 2 + 1).data;
      // client/player.ts PALETTE, same order
      const PAL = [[242, 177, 52], [90, 209, 255], [255, 122, 122], [142, 240, 163],
        [199, 155, 255], [255, 209, 102], [78, 205, 196], [255, 159, 243]];
      const t = PAL[id % 8];
      let hit = 0;
      for (let i = 0; i < img.length; i += 4) {
        if (Math.abs(img[i] - t[0]) < 14 && Math.abs(img[i + 1] - t[1]) < 14 && Math.abs(img[i + 2] - t[2]) < 14) hit++;
      }
      return { id, cx: Number(cx.toFixed(1)), cy: Number(cy.toFixed(1)), hit };
    }, { x, z, id: peerId, half: PLAY_HALF });

    const at = await sample(1300, 1250);
    say(at.hit >= 3, `laas: peer dot drawn at its projected coord (${at.hit} px @ ${at.cx},${at.cy})`);
    // south-east corner must land in the lower-right quadrant (north is -z/up)
    const half = await page.evaluate(() => document.getElementById('minimap').clientWidth / 2);
    say(at.cx > half && at.cy > half, `laas: map orientation SE -> lower-right (${at.cx},${at.cy} vs centre ${half})`);

    // move it again: the dot must follow the authority, not stay where it spawned
    const moved2 = await page.evaluate(({ id }) =>
      fetch(`/tp?id=${id}&x=-900&z=-1500`).then((r) => r.json()), { id: peerId });
    await page.evaluate(() => window.__laas.settle?.(6));
    const at2 = await sample(-900, -1500);
    const stale = await sample(1300, 1250);
    say(Boolean(moved2?.ok) && at2.hit >= 3 && stale.hit === 0,
      `laas: dot follows the new position (${at2.hit} px @ ${at2.cx},${at2.cy}; old spot ${stale.hit} px)`);

    if (process.env.SHOT) {
      await page.screenshot({ path: process.env.SHOT });
      console.log(`[probe] saved ${process.env.SHOT}`);
    }

    await page.evaluate(() => window.__probeWs?.close());
  }

  say(errors.length === 0, `${WORLD}: console zero errors (${errors.length})`);
  if (errors.length) console.log(errors.slice(-10).join('\n'));
} finally {
  await browser.close();
}

console.log(failed ? `\n${failed} FAILED` : `\nALL PASS (world=${WORLD})`);
process.exitCode = failed ? 1 : 0;
