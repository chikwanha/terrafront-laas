// P295 visual check: capture the tracer in flight.
//
// Local rounds only become tracers on every 4th shot (or the last two of a mag),
// so a single tap can produce nothing to look at. This probe fires a short burst,
// then screenshots at several offsets while rounds are still in the air.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const PITCH = Number(process.env.PITCH ?? 0.0);
const N = Number(process.env.N ?? 8);
const LEVEL = process.env.LEVEL ?? ''; // 1|2|3 quality preset, optional
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = 'D:/FastProjects/WebGPU/terrafront-laas/.shots';
mkdirSync(outDir, { recursive: true });

const health = async () => (await fetch(`${BASE}/health`)).json();

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  await page.goto(`${BASE}/${LEVEL ? `?level=${LEVEL}` : ''}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });

  // The copied Terrafront HUD still opens on its "进入战场" card; the game
  // renders behind it, so every screenshot would be a dimmed modal.
  const play = page.locator('#play');
  if (await play.count()) { await play.click(); await page.waitForTimeout(600); }

  // Stand at the spawn clearing so the burst has sky/trees behind it.
  const h0 = await health();
  const me = h0.roster?.[0];
  if (me) await fetch(`${BASE}/tp?id=${me.id}&x=0&z=0`);
  await page.waitForTimeout(1200);

  const h1 = await health();
  const meNow = h1.roster?.[0];
  const px = Number(meNow?.pos?.[0] ?? 0);
  const py = Number(meNow?.pos?.[1] ?? 0);
  const pz = Number(meNow?.pos?.[2] ?? 0);
  console.log('player', JSON.stringify({ px, py, pz, ammo: meNow?.ammo }));

  // Free camera at the eye, aiming where the rounds go, so the streak is framed.
  await page.evaluate(({ px, py, pz, pitch }) => {
    window.__laas.setPose?.({ p: [px, py + 1.58, pz], yaw: 0, pitch });
  }, { px, py, pz, pitch: PITCH });
  await page.waitForTimeout(600);

  const fire = (n) => page.evaluate(({ n, pitch }) => {
    window.terrafront.net.sendInput({
      mx: 0, mz: 0, yaw: 0, pitch, sprint: false, fire: false,
      shot: n, reload: false, aiming: false, torch: false, muzzle: null,
    });
  }, { n, pitch: PITCH });

  // Local tracers come from the REAL trigger path (`controls.fire`), not from a
  // synthetic `shot` packet. Two more traps:
  //  - the camera sits behind the shooter, so a round flies almost straight away
  //    from the lens and foreshortens into a dot;
  //  - only every 4th round of a magazine is a tracer.
  // So: hold the trigger for three rounds, snap the view 70 deg sideways, and
  // the 4th round crosses the frame broadside.
  const shots = [];
  const grab = async (tag) => {
    const file = `${outDir}/tracer-${stamp}-${tag}.png`;
    await page.screenshot({ path: file });
    shots.push(file);
    console.log('shot', file);
  };
  // Hook the tracer spawn itself. Two things have to happen in the same frame:
  // turn the view ~34 deg so the round is seen at an angle instead of flying
  // straight away from the lens, and then FREEZE the frame loop a few frames
  // later — `page.screenshot` costs ~40-100 ms, by which time the round is
  // 30-80 m further and the 50 ms trail has already left the frame.
  await page.evaluate(() => {
    const t = window.terrafront.tracers;
    const orig = t.launch.bind(t);
    t.launch = (...a) => {
      const r = orig(...a);
      if (a[4] && !window.__frozen) {
        window.terrafront.controls.yaw += 0.6;
        let n = 0;
        const step = () => {
          if (++n < 4) { requestAnimationFrame(step); return; }
          window.__frozen = true;
          window.terrafront.engine.renderer.setAnimationLoop(null);
        };
        requestAnimationFrame(step);
      }
      return r;
    };
  });

  await page.mouse.move(800, 450);
  await page.mouse.down();
  await page.waitForFunction(() => window.__frozen === true, null, { timeout: 8000 }).catch(() => {});
  await page.mouse.up();
  await page.waitForTimeout(150);
  await grab('frozen-a');
  await grab('frozen-b');

  const info = await page.evaluate(() => ({
    stats: window.__laas?.stats ? { fps: Math.round(window.__laas.stats.fps), frameMs: +window.__laas.stats.frameMs.toFixed(1) } : null,
    programs: window.__pipewatch?.programs,
    compiles: window.__pipewatch?.events?.length ?? -1,
  }));
  console.log('info', JSON.stringify(info));
  console.log(`console errors: ${errors.length}${errors.length ? ' -> ' + errors.slice(0, 3).join(' | ') : ''}`);
  console.log('FILES ' + shots.join(','));
} finally {
  await browser.close();
}
