// P274: fire without pointer lock. P256 made shooting event-driven — the
// authority only looks at `input.shotQueue`, so a synthetic input packet with
// `shot: 1` fires exactly one round regardless of the canvas focus state.
import { chromium } from 'playwright';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://127.0.0.1:8791';
const PITCHES = (process.env.PITCHES ?? '0.09,0.05,0.13').split(',').map(Number);
const WEAPON = process.env.WEAPON ?? '';
const ROUNDS = Number(process.env.ROUNDS ?? 1);

const health = async () => (await fetch(`${BASE}/health`)).json();

const browser = await chromium.launch({
  headless: false,
  executablePath: CHROME,
  args: ['--no-sandbox', '--disable-features=CalculateNativeWinOcclusion', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 240000 });
  await page.evaluate(() => { window.__laas.onTimePacket = () => {}; window.__laasDbg.dayNight.speed = 0; });

  const snap = () => page.evaluate(() => {
    const out = [];
    for (const v of window.terrafront.net.mobs.values()) if (v.alive) out.push({ id: v.id, hp: v.hp, x: +v.x.toFixed(2), y: +v.y.toFixed(2), z: +v.z.toFixed(2) });
    return out;
  });

  let h = await health();
  for (let i = 0; i < 20 && (!h.roster?.length || h.roster[0].dead); i++) {
    await page.waitForTimeout(1000);
    h = await health();
  }
  const me = h.roster?.[0];
  if (!me || me.dead) { console.log('player dead/absent — abort'); process.exit(0); }
  const px = Number(me.pos[0]), pz = Number(me.pos[2]);
  console.log('me', JSON.stringify({ id: me.id, pos: me.pos, hp: me.hp, ammo: me.ammo }));

  const list = await snap();
  const target = list.map((m) => ({ ...m, d: Math.hypot(m.x - px, m.z - pz) })).sort((a, b) => a.d - b.d)[0];
  if (!target) { console.log('no living mob — abort'); process.exit(0); }
  console.log('target', JSON.stringify(target));

  // Stand 6 m on the +z side; yaw 0 looks toward -z.
  const standX = target.x, standZ = target.z + 6;
  await fetch(`${BASE}/tp?id=${me.id}&x=${standX.toFixed(2)}&z=${standZ.toFixed(2)}`);
  await page.waitForTimeout(900);
  const afterTp = (await health()).roster?.[0];
  console.log('after tp', JSON.stringify({ pos: afterTp?.pos, target: [target.x, target.z] }));

  if (WEAPON) {
    await page.evaluate((w) => window.terrafront.net.sendSwitch(w), WEAPON);
    await page.waitForTimeout(Number(process.env.SWAPWAIT ?? 4000)); // swap owns the hands for SWITCH_SECONDS
    console.log('switched to', WEAPON, JSON.stringify((await health()).roster?.[0]?.ammo));
  }

  // Pitch from the real height difference: the eye sits 1.58 m over the feet,
  // the chest tier is 1.02 m over the mob's feet. Terrain relief of a few metres
  // across 6 m is a 30-degree aim error, which is what the fixed pitches missed.
  const eyeY = Number(afterTp.pos[1]) + 1.58;
  const chestY = target.y + 1.02;
  const autoPitch = Math.atan2(eyeY - chestY, 6);
  console.log('eyeY', eyeY.toFixed(2), 'chestY', chestY.toFixed(2), 'autoPitch', autoPitch.toFixed(3));
  const usePitches = process.env.AUTO === '0' ? PITCHES : [autoPitch];

  for (const pitch of usePitches) {
    await page.evaluate(({ x, z, pitch }) => {
      const g = window.__laas.groundProbe?.(x, z)?.ground ?? 0;
      window.__laas.setPose?.({ p: [x, g, z], yaw: 0, pitch });
    }, { x: standX, z: standZ, pitch });
    await page.waitForTimeout(450);

    const before = await snap();
    const h0 = await health();
    const prev = new Map(before.map((m) => [m.id, m.hp]));

    // One authoritative round.
    await page.evaluate(({ pitch, rounds }) => {
      window.terrafront.net.sendInput({
        mx: 0, mz: 0, yaw: 0, pitch, sprint: false, fire: false,
        shot: rounds, reload: false, aiming: false, torch: false, muzzle: null,
      });
    }, { pitch, rounds: ROUNDS });
    await page.waitForTimeout(700);

    const after = await snap();
    const h1 = await health();
    const diffs = after
      .map((m) => ({ id: m.id, from: prev.get(m.id), to: m.hp }))
      .filter((x) => x.from !== undefined && x.from !== x.to);
    console.log(`pitch=${pitch} shots ${h0.shots}->${h1.shots} hits ${h0.hits}->${h1.hits} diffs=${JSON.stringify(diffs)}`);
  }
} finally {
  await browser.close();
}
