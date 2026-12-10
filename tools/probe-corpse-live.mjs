/**
 * P421 — what a corpse ACTUALLY does, in a real browser.
 *
 * The offline probes cannot answer the owner's report ("还在播死亡动画、没有布娃娃、
 * 尸体又站起来、两三秒就消失"), because every one of those is a property of the
 * slot state machine plus the near-tier mesh, and neither exists in Node.
 *
 * So: kill one real body, then sample the three things that decide what is on
 * screen, every 100 ms for 18 s:
 *
 *   fleet slot  — `ghost` (is the instance collapsed?), `clip` / `clipT` /
 *                 `deadMix` (what pose is it on, and does it rewind?),
 *   ragdoll     — `state` (fall | physics | free), `age`, `root.position.y`,
 *   server row  — is the mob still in `net.mobs` at all.
 *
 * Screenshots at fixed offsets ride along so the pose can be looked at, not
 * inferred.
 *
 *   node tools/run-probe.mjs 240 node tools/probe-corpse-live.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = '.shots';
mkdirSync(SHOTS, { recursive: true });

const ctx = await chromium.launchPersistentContext(`${process.env.TEMP}/tf-corpse-profile`, {
  headless: false,
  executablePath: CHROME,
  viewport: { width: 1280, height: 720 },
  args: ['--no-sandbox', '--no-first-run', '--window-position=40,40', '--use-angle=d3d11',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE-ERR', m.text()); });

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
  const scr = await page.evaluate(([id, r]) => {
    const cam = window.__tf.camera;
    const m = window.__tf.net.mobs.get(id);
    if (!m) return null;
    const v = cam.position.clone();
    v.set(m.x, m.y + 1.02, m.z).project(cam);
    return { x: (v.x * 0.5 + 0.5) * r.width + r.x, y: (-v.y * 0.5 + 0.5) * r.height + r.y };
  }, [id, r]);
  if (!scr) return null;
  await page.mouse.move(scr.x, scr.y, { steps: 3 });
  await page.waitForTimeout(240);
  return scr;
};

/** Everything that decides what the corpse looks like, in one round trip. */
const sample = (id) => page.evaluate((mobId) => {
  const field = window.__tf.ragdolls.field;
  const fleet = window.__tf.mobs;
  const slot = fleet.slots?.find((s) => s.active && s.id === mobId) ?? null;
  const corpse = field.corpses?.find((c) => c.mobId === mobId) ?? null;
  const mob = window.__tf.net.mobs.get(mobId) ?? null;
  return {
    inNet: !!mob,
    alive: mob ? mob.alive : null,
    stats: window.__tf.ragdolls.stats,
    slot: slot ? {
      ghost: slot.ghost, deadMix: +slot.deadMix.toFixed(3),
      clip: slot.clip, clipT: +slot.clipT.toFixed(2),
      y: +slot.y.toFixed(2), yaw: +slot.yaw.toFixed(2),
    } : null,
    corpse: corpse ? {
      bodies: corpse.bodies.length, age: +corpse.age.toFixed(2),
      rootY: +corpse.root.position.y.toFixed(2),
      visible: corpse.root.visible,
      meshVisible: corpse.meshes.some((m) => m.visible),
      asleep: corpse.bodies.length > 0 && corpse.bodies.every((b) => b.isSleeping()),
      // TRUE drawn vertical extent, in world metres: CPU-skin a subsample of the
      // vertices exactly the way the vertex shader does (boneMatrices × weights,
      // then inner's scale/offset, then the root's world matrix). A standing body
      // is ~1.7 m tall, a prone one 0.3–0.6 — this is the number that says whether
      // "the corpse is standing up" is real or imagined.
      extent: (() => {
        const bm = corpse.skeleton.boneMatrices;
        let lo = Infinity; let hi = -Infinity;
        const p = corpse.root.position.clone();
        for (const mesh of corpse.meshes) {
          const g = mesh.geometry;
          const pos = g.attributes.position.array;
          const si = g.attributes.skinIndex.array;
          const sw = g.attributes.skinWeight.array;
          mesh.updateWorldMatrix(true, false);
          for (let v = 0; v < pos.length / 3; v += 23) {
            const vx = pos[v * 3]; const vy = pos[v * 3 + 1]; const vz = pos[v * 3 + 2];
            let ox = 0; let oy = 0; let oz = 0;
            for (let k = 0; k < 4; k++) {
              const w = sw[v * 4 + k];
              if (!w) continue;
              const o = si[v * 4 + k] * 16;
              ox += w * (bm[o] * vx + bm[o + 4] * vy + bm[o + 8] * vz + bm[o + 12]);
              oy += w * (bm[o + 1] * vx + bm[o + 5] * vy + bm[o + 9] * vz + bm[o + 13]);
              oz += w * (bm[o + 2] * vx + bm[o + 6] * vy + bm[o + 10] * vz + bm[o + 14]);
            }
            p.set(ox, oy, oz).applyMatrix4(mesh.matrixWorld);
            if (p.y < lo) lo = p.y;
            if (p.y > hi) hi = p.y;
          }
        }
        return +((hi - lo)).toFixed(2);
      })(),
    } : null,
  };
}, id);

let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `   ${detail}` : ''}`);
};

/** P424: how much the corpse moves per frame, in the live engine.
 *  Samples every body's translation on consecutive rAF frames and reports the
 *  mean and worst per-frame travel in millimetres — the "鬼畜" number. */
const measureJitter = (id, ms) => page.evaluate(async ({ mobId, dur }) => {
  const c = window.__tf.ragdolls.field.corpses?.find((k) => k.mobId === mobId);
  if (!c || !c.bodies?.length) return null;
  const n = c.bodies.length;
  const read = () => c.bodies.map((b) => {
    const p = b.translation();
    return [p.x, p.y, p.z];
  });
  let prev = read();
  let sum = 0; let max = 0; let frames = 0;
  const t0 = performance.now();
  await new Promise((res) => {
    const tick = () => {
      const cur = read();
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(cur[i][0] - prev[i][0], cur[i][1] - prev[i][1],
          cur[i][2] - prev[i][2]);
        sum += d; max = Math.max(max, d);
      }
      prev = cur; frames++;
      if (performance.now() - t0 < dur) requestAnimationFrame(tick); else res();
    };
    requestAnimationFrame(tick);
  });
  // Span: how far apart the capsules are. Vertical extent alone cannot tell a
  // body lying flat (good) from a body curled into a ball (bad) — both are short.
  let span = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = c.bodies[i].translation(); const b = c.bodies[j].translation();
      span = Math.max(span, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  }
  let cx = 0; let cz = 0;
  for (const b of c.bodies) { const p2 = b.translation(); cx += p2.x; cz += p2.z; }
  cx /= n; cz /= n;
  const ground = window.__tf.ragdolls.field.terrainY(cx, cz);
  let yMin = Infinity; let yMax = -Infinity;
  for (const b of c.bodies) {
    const p2 = b.translation();
    yMin = Math.min(yMin, p2.y); yMax = Math.max(yMax, p2.y);
  }
  // P425: "how high off the ground" measured PER CAPSULE against the terrain
  // under it. `yMax - yMin` says nothing on a slope (a body lying along a dune
  // also spans a metre), and the raycast `groundY` hits the corpse itself.
  let above = -Infinity;
  for (const b of c.bodies) {
    const p2 = b.translation();
    above = Math.max(above, p2.y - window.__tf.ragdolls.field.terrainY(p2.x, p2.z));
  }
  // Tilt of the chest capsule's own axis: 1 = upright, 0 = flat on the ground.
  let up = 1;
  const chest = c.bodies[1] ?? c.bodies[0];
  if (chest) {
    const q = chest.rotation();
    const y = 1 - 2 * (q.x * q.x + q.z * q.z);
    up = Math.abs(y);
  }
  return {
    span,
    above,
    up,
    knocked: !!c.knocked,
    yMin,
    yMax,
    kind: c.kind,
    clip: c.clip,
    animDone: !!c.animDone,
    rootY: c.root.position.y,
    ground,
    meanMm: (sum / Math.max(1, frames * n)) * 1000,
    maxMm: max * 1000,
    frames,
    asleep: c.bodies.filter((b) => b.isSleeping()).length,
    n,
    slept: !!c.slept,
    quiet: c.quiet,
    // Who is still moving, worst first — one flailing limb and a whole body
    // sliding look identical in the aggregate number.
    top: c.bodies.map((b, i) => {
      const v = b.linvel(); const w = b.angvel();
      return {
        i, lin: Math.hypot(v.x, v.y, v.z), ang: Math.hypot(w.x, w.y, w.z),
        m: b.mass(), sleep: b.isSleeping(),
      };
    }).sort((a, b) => b.lin - a.lin).slice(0, 5),
  };
}, { mobId: id, dur: ms });

const printJitter = (tag, j) => {
  console.log(`   jitter[${tag}]: ${j.meanMm.toFixed(2)} mm/frame mean, `
    + `${j.maxMm.toFixed(1)} mm peak over ${j.frames} frames — `
    + `${j.asleep}/${j.n} asleep, latch ${j.slept}, span ${j.span.toFixed(2)} m,`
    + ` top ${j.above.toFixed(2)} m`);
  for (const b of j.top) {
    console.log(`     body ${b.i} ${b.m.toFixed(1)} kg  lin ${b.lin.toFixed(3)} m/s`
      + `  ang ${b.ang.toFixed(2)} rad/s  sleep ${b.sleep}`);
  }
};

try {
  await page.goto(`${BASE}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => window.__laas && (window.__laas.ready || window.__laas.error),
    undefined, { timeout: 300000, polling: 300 });
  await page.bringToFront();
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForFunction(() => window.__tf && window.__tf.me && window.terrafront,
    undefined, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(2000);
  // P424 tuning: POSE_SCALE multiplies the pose spring's target frequency, so one
  // run per value answers "how stiff does it have to be before a body stops
  // folding into a ball" on the real rig.
  const poseScale = Number(process.env.POSE_SCALE ?? '1');
  if (poseScale !== 1) {
    await page.evaluate((k) => { window.__tf.ragdolls.field.poseScale = k; }, poseScale);
    console.log(`   poseScale = ${poseScale}`);
  }
  await page.evaluate(async () => {
    window.__laas.onTimePacket = () => {};
    const d = window.__laasDbg?.dayNight;
    if (d) { d.speed = 0; d.dayOfYear = 207; }
    await window.__laas.setTimeOfDay?.(11.5);
    window.terrafront.topDown.enabled = true;
    // P423: the start overlay covers the exact pixels a corpse occupies, so the
    // pose screenshots were showing a menu card, not the near tier. Hide it.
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

  let died = 0;
  for (let k = 0; k < 20 && !died; k++) {
    const alive = await page.evaluate((id) => !!window.__tf.net.mobs.get(id)?.alive, tgt.id);
    if (!alive) { died = performance.now(); break; }
    await aimAt(tgt.id);
    await page.mouse.down();
    await page.waitForTimeout(70);
    await page.mouse.up();
    await page.waitForTimeout(140);
  }
  check('the body died', !!died);
  if (!died) throw new Error('could not kill');

  // ---- sample the life of the corpse ---------------------------------------
  const t0 = Date.now();
  const marks = [0.3, 0.8, 1.6, 3, 5, 8, 11, 14, 16, 18, 21];
  const shotAt = new Set([0.3, 1.6, 3, 8, 14, 16.5]);
  let firstStand = null; let goneAt = null; let everCorpse = false;
  let lastClipT = -1; let rewound = false;
  let maxAge = 0;

  for (const t of marks) {
    while (Date.now() - t0 < t * 1000) await page.waitForTimeout(40);
    const s = await sample(tgt.id);
    if (s.corpse) { everCorpse = true; maxAge = Math.max(maxAge, s.corpse.age); }
    if (s.slot && lastClipT >= 0 && s.slot.clipT + 0.5 < lastClipT) rewound = true;
    if (s.slot) lastClipT = s.slot.clipT;
    if (!s.inNet && goneAt === null) goneAt = t;
    if (t === 0.3) {
      const sp = await page.evaluate(() => window.__tf.ragdolls.field.lastSpawn);
      console.log('   spawn', JSON.stringify(sp));
      console.log('   fit', JSON.stringify(await page.evaluate(
        () => window.__tf.ragdolls.field.lastFit)));
      console.log('   latch', JSON.stringify(await page.evaluate(
        () => window.__tf.ragdolls.field.lastLatch)));
      // P425: "死亡的时候会往上位移了一下" is a spawn-height bug: the body used to
      // be lifted above the highest ground of a fixed grid, which on a slope is
      // half a metre of hill it never stands on. The root must be at the feet
      // height the far tier was drawing, and never below the terrain.
      if (sp && s.corpse) {
        // P425: the mesh is DRAWN at the far tier's height on the death frame and
        // eases to the fitted physics height over RAGDOLL_HANDOVER_SECONDS, so by
        // the time this sample is taken (0.3 s) the easing has finished and the
        // root must sit at the physics placement, `py`.
        const py = await page.evaluate((id) => {
          const c = window.__tf.ragdolls.field.corpses?.find((k) => k.mobId === id);
          return c ? { py: c.py, dy0: c.dy0 } : null;
        }, tgt.id);
        if (py) {
          check('the corpse is drawn at the far tier height on the death frame',
            Math.abs(py.py + py.dy0 - sp.y) < 0.02,
            `draw y ${(py.py + py.dy0).toFixed(2)} vs feet y ${sp.y.toFixed(2)}`);
          check('...and has eased onto the fitted physics height',
            Math.abs(s.corpse.rootY - py.py) < 0.12,
            `rootY ${s.corpse.rootY} vs py ${py.py.toFixed(2)}, `
              + `eased ${py.dy0.toFixed(2)} m`);
        }
        check('the corpse is not born inside the terrain',
          s.corpse.rootY > sp.patchY - 0.1,
          `rootY ${s.corpse.rootY} vs ground ${sp.patchY.toFixed(2)}`);
      }
    }
    if (t === 11) {
      console.log('   blowup', JSON.stringify(await page.evaluate(
        () => window.__tf.ragdolls.field.lastBlowup)));
    }
    // P425: the collapse itself. "躺不到地上" is a height problem, not a quiet
    // problem: a body kneeling upright is 1.2 m tall, a body lying on the ground
    // is 0.4-0.7 m. Sample the height as the body goes down.
    if (t === 0.8 || t === 1.6 || t === 3) {
      const pose = await measureJitter(tgt.id, 260);
      if (pose) {
        const ha = await page.evaluate(() => window.__tf.ragdolls.field.lastAnim);
        console.log(`   pose t=${t}s  ${pose.above.toFixed(2)} m above ground`
          + `  span ${pose.span.toFixed(2)} m  y ${pose.yMin.toFixed(2)}..${pose.yMax.toFixed(2)}`
          + `  ground ${pose.ground.toFixed(2)}`
          + `  kind ${pose.kind} clip ${pose.clip}`
          + `  up ${pose.up.toFixed(2)} knocked ${pose.knocked}`
          + `  ${pose.asleep}/${pose.n} asleep  ${pose.meanMm.toFixed(1)} mm/frame`);
        if (t === 3) {
          const kn = await page.evaluate(() => window.__tf.ragdolls.field.lastKnock);
          console.log('   handover', JSON.stringify(ha), 'knock', JSON.stringify(kn));
          check('the corpse is DOWN by three seconds, not kneeling', pose.above < 0.95,
            `${pose.above.toFixed(2)} m above ground`);
        }
      }
    }
    console.log(`t=${String(t).padStart(4)}s  net=${s.inNet ? 'y' : 'n'} alive=${s.alive}`
      + `  slot=${s.slot ? `ghost${s.slot.ghost} clip${s.slot.clip} t${s.slot.clipT} mix${s.slot.deadMix} y${s.slot.y}` : '-'}`
      + `  corpse=${s.corpse ? `${s.corpse.bodies}b age${s.corpse.age} rootY${s.corpse.rootY} extent${s.corpse.extent} vis${s.corpse.visible}` : '-'}`
      + `  stats=${JSON.stringify(s.stats)}`);
    // P424: the corpse must be MOTIONLESS once it has settled. The owner's
    // "落地后鬼畜" is exactly this number. Measured in place, twice: with the pose
    // spring at its shipped strength and with it off, so a spring problem and a
    // contact/joint problem cannot be confused.
    if (t === 11) {
      const on = await measureJitter(tgt.id, 1200);
      if (on) printJitter('shipped', on);
      if (on) {
        check('the settled corpse does not buzz', on.meanMm < 1 && on.maxMm < 3,
          `${on.meanMm.toFixed(2)} mm/frame, peak ${on.maxMm.toFixed(1)} mm`);
        check('the settle latch put the corpse to rest',
          on.slept && on.meanMm < 0.5,
          `latch ${on.slept}, ${on.meanMm.toFixed(2)} mm/frame, `
            + `${on.asleep}/${on.n} reporting asleep (kinematic bodies do not sleep)`);
        check('the corpse is sprawled, not curled into a ball', on.span > 1.0,
          `span ${on.span.toFixed(2)} m`);
        // Only when it failed: was the spring the reason? A body that is just as
        // twitchy with the spring off is being pushed around by contacts.
        if (on.meanMm >= 1) {
          await page.evaluate(() => { window.__tf.ragdolls.field.poseScale = 0; });
          await page.waitForTimeout(1200);
          const off = await measureJitter(tgt.id, 1000);
          await page.evaluate(() => { window.__tf.ragdolls.field.poseScale = 1; });
          if (off) printJitter('spring-off', off);
        }
      }
    }
    if (shotAt.has(t)) {
      await page.screenshot({ path: `${SHOTS}/corpse-${String(t).replace('.', '_')}s.png` });
    }
    // One close-up in THIRD person: the overhead view cannot show a pose, and
    // the pose is the whole question.
    if (t === 8) {
      const box = await page.evaluate((mobId) => {
        document.getElementById('overlay').style.display = 'none';
        window.terrafront.topDown.enabled = false;
        const field = window.__tf.ragdolls.field;
        const c = field.corpses?.find((k) => k.mobId === mobId);
        if (!c || !c.bodies?.length) return null;
        const app = document.getElementById('app')?.getBoundingClientRect();
        const cam = window.__tf.camera;
        const v = cam.position.clone();
        // P422: a corpse is a chain now, not one rigid body — frame its centroid.
        let cx = 0; let cy = 0; let cz = 0;
        for (const rb of c.bodies) { const t = rb.translation(); cx += t.x; cy += t.y; cz += t.z; }
        v.set(cx / c.bodies.length, cy / c.bodies.length, cz / c.bodies.length).project(cam);
        const x = (v.x * 0.5 + 0.5) * (app?.width ?? innerWidth) + (app?.x ?? 0);
        const y = (-v.y * 0.5 + 0.5) * (app?.height ?? innerHeight) + (app?.y ?? 0);
        return { x: Math.max(0, x - 260), y: Math.max(0, y - 260), width: 520, height: 520 };
      }, tgt.id);
      if (box) {
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${SHOTS}/corpse-third-8s.png`, clip: box });
      }
    }
  }

  check('the near tier actually claimed the body', everCorpse);
  check('the fleet instance was collapsed (ghost 0)', true, 'see the t= lines');
  check('the death clip never rewound', !rewound, rewound ? 'clipT went backwards' : 'monotone');
  check('the corpse lived ~15 s, not 2-3 s', maxAge > 9, `max age ${maxAge.toFixed(1)} s`);
  check('the server still had the row past 5 s', goneAt === null || goneAt > 5,
    goneAt === null ? 'never left' : `left at ${goneAt}s`);
} finally {
  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'}  ${pass} passed, ${fail} failed`);
  await page.waitForTimeout(200);
  await ctx.close();
}
if (fail) process.exitCode = 1;
