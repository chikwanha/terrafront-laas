/**
 * P431 — acceptance for the animation-only corpse path (ragdoll switched OFF).
 *
 * Kills a real body and watches the instanced fleet slot for 16 s:
 *   - the ragdoll pass must be cold (no Rapier world, no near-tier corpse),
 *   - the fleet instance must stay drawn (hide 1) and hold the death clip,
 *   - the death clip must freeze at its LOW frame, not the standing bind frame,
 *   - the clock must never rewind and no console/page error may appear.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-anim-corpse.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-anim-corpse-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `   ${detail}` : ''}`);
};

const nearestAlive = () => page.evaluate(() => {
  const me = window.__tf.me;
  let best = null; let bd = Infinity;
  for (const m of window.__tf.net.mobs.values()) {
    if (!m.alive) continue;
    const d = Math.hypot(m.x - me.x, m.z - me.z);
    if (d < bd) { bd = d; best = m; }
  }
  return best ? { id: best.id, d: +bd.toFixed(2) } : { id: 0, d: Infinity };
});

const aimAt = async (id) => {
  const r = await page.evaluate(() => {
    const b = document.getElementById('app')?.getBoundingClientRect();
    return { x: b?.x ?? 0, y: b?.y ?? 0, width: b?.width ?? innerWidth, height: b?.height ?? innerHeight };
  });
  const scr = await page.evaluate(([mobId, box]) => {
    const cam = window.__tf.camera;
    const m = window.__tf.net.mobs.get(mobId);
    if (!m) return null;
    const v = cam.position.clone();
    v.set(m.x, m.y + 1.02, m.z).project(cam);
    return { x: (v.x * 0.5 + 0.5) * box.width + box.x,
      y: (-v.y * 0.5 + 0.5) * box.height + box.y };
  }, [id, r]);
  if (!scr) return null;
  await page.mouse.move(scr.x, scr.y, { steps: 3 });
  await page.waitForTimeout(240);
  return scr;
};

const sample = (id) => page.evaluate((mobId) => {
  const field = window.__tf.ragdolls.field;
  const fleet = window.__tf.mobs;
  const s = fleet.slots?.find((q) => q.active && q.id === mobId) ?? null;
  return {
    ragdoll: {
      enabled: field.enabled, world: !!field.world,
      corpses: field.corpses?.length ?? -1,
      hook: typeof fleet.onCorpse === 'function',
    },
    inNet: !!window.__tf.net.mobs.get(mobId),
    alive: window.__tf.net.mobs.get(mobId)?.alive ?? null,
    slot: s ? {
      hide: s.hide, ghost: s.ghost, deadMix: +s.deadMix.toFixed(3),
      clip: s.clip, clipT: +s.clipT.toFixed(3),
      cDeath: s.cDeath, y: +s.y.toFixed(2),
    } : null,
  };
}, id);

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2000);
  const boot = await page.evaluate(() => ({
    enabled: window.__tf.ragdolls.field.enabled,
    world: !!window.__tf.ragdolls.field.world,
    hook: typeof window.__tf.mobs.onCorpse === 'function',
  }));
  check('ragdoll pass is off from boot', boot.enabled === false && !boot.world && !boot.hook,
    JSON.stringify(boot));

  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    window.terrafront.topDown.enabled = true;
    document.getElementById('overlay').style.display = 'none';
  });

  let tgt = null;
  for (let i = 0; i < 60; i++) {
    const n = await nearestAlive();
    if (n.id && n.d <= 8) { tgt = n; break; }
    await page.waitForTimeout(1000);
  }
  check('a body came within 8 m', !!tgt, tgt ? `id ${tgt.id} at ${tgt.d} m` : 'timeout');
  if (!tgt) throw new Error('no target');

  let died = false;
  for (let k = 0; k < 20 && !died; k++) {
    died = await page.evaluate((id) => !window.__tf.net.mobs.get(id)?.alive, tgt.id);
    if (died) break;
    await aimAt(tgt.id);
    await page.mouse.down();
    await page.waitForTimeout(70);
    await page.mouse.up();
    await page.waitForTimeout(140);
  }
  check('the body died', died);
  if (!died) throw new Error('could not kill');

  const t0 = Date.now();
  const marks = [0.5, 1.5, 3, 5, 10, 14, 16];
  let lastT = -1; let rewound = false; let everDrawn = false;
  let finalSlot = null; let leftAt = null;
  for (const t of marks) {
    while (Date.now() - t0 < t * 1000) await page.waitForTimeout(40);
    const s = await sample(tgt.id);
    if (!s.inNet && leftAt === null) leftAt = t;
    if (s.slot && s.slot.hide === 1 && s.slot.deadMix > 0.9) everDrawn = true;
    if (s.slot && lastT >= 0 && s.slot.clipT + 0.2 < lastT) rewound = true;
    if (s.slot) { lastT = s.slot.clipT; finalSlot = s.slot; }
    console.log(`t=${String(t).padStart(4)}s  ragdoll=${JSON.stringify(s.ragdoll)}`
      + `  net=${s.inNet ? 'y' : 'n'} alive=${s.alive}`
      + `  slot=${s.slot ? `hide${s.slot.hide} ghost${s.slot.ghost} mix${s.slot.deadMix}`
        + ` clip${s.slot.clip}/${s.slot.cDeath} t${s.slot.clipT}` : '-'}`);
    check(`t=${t}: no near-tier corpse was built`, s.ragdoll.corpses === 0 && !s.ragdoll.world,
      JSON.stringify(s.ragdoll));
  }
  check('the fleet instance stayed drawn while it was a corpse', everDrawn);
  check('the death clip never rewound', !rewound);
  check('the clip froze at the LOW frame, not the standing last frame',
    !!finalSlot && (Math.abs(finalSlot.clipT - 2.4) < 0.05
      || Math.abs(finalSlot.clipT - 2.85) < 0.05),
    finalSlot ? `clip ${finalSlot.clip}, t ${finalSlot.clipT}` : 'no slot');
  check('no page or console error', errors.length === 0, errors.slice(0, 3).join(' | '));
  console.log(`   server row left at ${leftAt === null ? 'never (16 s)' : `${leftAt} s`}`);
} finally {
  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
  await page.waitForTimeout(200);
  await ctx.close();
}
if (fail) process.exitCode = 1;
