/**
 * Deep-water gate test (P353) — pure Node, no browser, no server.
 *
 *   node tools/test-wade-limit.mjs
 *
 * The rule under test lives in `shared/movement.js`, which is the SAME module
 * the client predicts with and the server simulates with, so testing it here
 * tests both ends at once. What must hold:
 *
 *  1. NO WALKING IN: pushing toward deep water from anywhere on the map can
 *     never leave the body deeper than WADE_MAX_DEPTH (+ a tick of tolerance).
 *  2. NO TRAP: a body that is already too deep (QA teleport, obstacle push,
 *     an older save) can always walk back out — the gate only ever refuses a
 *     step that ends DEEPER.
 *  3. IT ACTUALLY ENGAGES: the limit is reachable, i.e. the test did not pass
 *     because the map has no deep water along any of its walks.
 *  4. DRY GROUND IS UNTOUCHED: a walk that never meets water is bit-identical
 *     to what it was before the gate existed (no new jitter, no lost speed).
 *
 * (2) is the one that a naive "clamp the depth" implementation fails: it pins
 * the body in place forever. (1) is the one a soft speed ramp alone fails:
 * residual velocity and the slope slide keep carrying the body in.
 */
import fs from 'node:fs';
import { installHeightmap } from '../src/shared/heightmap.js';
import {
  makePlayer, stepPlayer, wadeDepthAt, wadeBlocked, wadeFactor,
  WADE_MAX_DEPTH, PLAYER_SPEED,
} from '../src/shared/movement.js';

installHeightmap(fs.readFileSync(new URL('../public/terrain/laas-heightmap.bin', import.meta.url)));

const DT = 1 / 30;
const EPS = 0.02; // one tick of bilinear slop at a steep bank
let failures = 0;
const fail = (msg) => { failures++; console.error('  FAIL', msg); };

// ---------------------------------------------------------------- 1 + 2 + 3
// Walk from a dry/shallow start toward deep water along many headings. Seeded
// LCG so a failure can be reproduced.
let seed = 20261205;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/**
 * Can a body standing at (x,z) get back to water shallower than the limit?
 * Tries all 16 headings from the same spot. The FIRST version of this test only
 * tried the exact reverse of the heading it walked in on, which reported a
 * "trap" at (164,228) that was really a bad guess — but chasing it down is
 * what exposed the real pin (see P353b in movement.js): on a 42 deg bank the
 * slope slide outran the uphill input, the slide pointed into the limit, and
 * every axis of the step was refused, so the body could not move AT ALL.
 */
function canEscape(x, z) {
  const here = wadeDepthAt(x, z);
  if (here <= WADE_MAX_DEPTH) return true;
  for (let k = 0; k < 16; k++) {
    const th = (k / 16) * Math.PI * 2;
    const p = makePlayer(1, 't', x, z);
    // 30 s, not 8: at the limit the pace is wadeFactor()'s floor (~0.12x), and
    // on a steep bank the uphill tax cuts it again, so the last metre out of a
    // narrow trench is a crawl. That is the intended "the water wins" feel —
    // the contract is only that it is never IMPOSSIBLE.
    for (let i = 0; i < 30 * 30; i++) {
      stepPlayer(p, { mx: Math.cos(th), mz: Math.sin(th), yaw: 0, pitch: 0 }, DT);
    }
    if (wadeDepthAt(p.x, p.z) < WADE_MAX_DEPTH - 0.05) return true;
  }
  return false;
}

let walks = 0;
let engaged = 0;
let worstDepth = -Infinity;
let worstAt = null;
let trapped = 0;
let reachedLimit = 0;

for (let n = 0; n < 400; n++) {
  const a = rnd() * Math.PI * 2;
  const r = Math.sqrt(rnd()) * 440;
  const sx = Math.cos(a) * r;
  const sz = Math.sin(a) * r;
  const d0 = wadeDepthAt(sx, sz);
  if (d0 > 0.2) continue; // start on dry ground or at the waterline
  // head for the deepest water within 30 m, so most walks actually meet some
  let best = null;
  for (let k = 0; k < 16; k++) {
    const th = (k / 16) * Math.PI * 2;
    const d = wadeDepthAt(sx + Math.cos(th) * 30, sz + Math.sin(th) * 30);
    if (!best || d > best.d) best = { d, mx: Math.cos(th), mz: Math.sin(th) };
  }
  if (best.d < 0.5) continue; // nothing deep that way — not a test case
  walks++;

  const p = makePlayer(1, 't', sx, sz);
  let maxD = -Infinity;
  for (let i = 0; i < 30 * 30; i++) {
    stepPlayer(p, { mx: best.mx, mz: best.mz, yaw: 0, pitch: 0 }, DT);
    const d = wadeDepthAt(p.x, p.z);
    if (d > maxD) maxD = d;
  }
  if (maxD > worstDepth) { worstDepth = maxD; worstAt = [sx, sz, best.mx, best.mz]; }
  if (maxD > WADE_MAX_DEPTH + EPS) {
    fail(`walk ${n} from (${sx.toFixed(0)},${sz.toFixed(0)}) reached depth ${maxD.toFixed(3)} > ${WADE_MAX_DEPTH}`);
  }
  if (maxD > WADE_MAX_DEPTH - 0.15) { engaged++; reachedLimit++; }

  // 2: from wherever it stopped, SOME heading has to lead back out.
  if (!canEscape(p.x, p.z)) {
    trapped++;
    fail(`walk ${n}: pinned at depth ${wadeDepthAt(p.x, p.z).toFixed(2)}`);
  }
}
console.log(`[1] walks ${walks}, deepest seen ${worstDepth.toFixed(3)} (limit ${WADE_MAX_DEPTH}) at`, worstAt);
console.log(`[3] gate engaged on ${engaged} walks (depth within 0.15 m of the limit)`);
console.log(`[2] trapped bodies: ${trapped}`);

// ------------------------------------------------------- 2b: teleport escape
// Drop a body straight into the deepest cell on the map and make sure it can
// still leave in every one of 16 directions.
{
  let deep = null;
  for (let z = -460; z <= 460; z += 2) {
    for (let x = -460; x <= 460; x += 2) {
      if (Math.hypot(x, z) > 460) continue;
      const d = wadeDepthAt(x, z);
      if (!deep || d > deep.d) deep = { x, z, d };
    }
  }
  console.log(`[2b] deepest cell ${deep.x},${deep.z} = ${deep.d.toFixed(2)} m`);
  let stuck = 0;
  for (let k = 0; k < 16; k++) {
    const th = (k / 16) * Math.PI * 2;
    const p = makePlayer(1, 't', deep.x, deep.z);
    const start = wadeDepthAt(p.x, p.z);
    for (let i = 0; i < 30 * 40; i++) {
      stepPlayer(p, { mx: Math.cos(th), mz: Math.sin(th), yaw: 0, pitch: 0 }, DT);
    }
    const end = wadeDepthAt(p.x, p.z);
    if (end > start - 0.05) { stuck++; fail(`teleport escape: heading ${k} stayed at ${end.toFixed(2)}`); }
  }
  console.log(`[2b] stuck headings: ${stuck}/16`);
}

// ------------------------------------------------- 3b: targeted deep-cell runs
// The random walks above only meet deep water when they happen to head at one
// of the handful of pools, so on its own that section can pass vacuously. Here
// every cell deeper than 1.6 m is approached head-on from 8 directions, which
// guarantees the gate is exercised, and every approach must also be able to
// back out again.
{
  const cells = [];
  for (let z = -460; z <= 460; z += 2) {
    for (let x = -460; x <= 460; x += 2) {
      if (Math.hypot(x, z) > 460) continue;
      if (wadeDepthAt(x, z) > 1.6) cells.push([x, z]);
    }
  }
  let runs = 0;
  let hit = 0;
  let deepMax = -Infinity;
  let deepMaxLegal = -Infinity;
  let trapped = 0;
  for (const [cx, cz] of cells) {
    for (let k = 0; k < 8; k++) {
      const th = (k / 8) * Math.PI * 2;
      const mx = -Math.cos(th);
      const mz = -Math.sin(th);
      const sx = cx + Math.cos(th) * 8;
      const sz = cz + Math.sin(th) * 8;
      const startD = wadeDepthAt(sx, sz);
      const p = makePlayer(1, 't', sx, sz);
      let maxD = -Infinity;
      for (let i = 0; i < 30 * 12; i++) {
        stepPlayer(p, { mx, mz, yaw: 0, pitch: 0 }, DT);
        const d = wadeDepthAt(p.x, p.z);
        if (d > maxD) maxD = d;
      }
      runs++;
      if (maxD > deepMax) deepMax = maxD;
      if (startD <= WADE_MAX_DEPTH && maxD > deepMaxLegal) deepMaxLegal = maxD;
      if (maxD > WADE_MAX_DEPTH - 0.1) hit++;
      // A start that is ALREADY too deep is not a gate failure — it is the
      // teleport case, and what must hold there is only that the body can leave.
      if (startD <= WADE_MAX_DEPTH && maxD > WADE_MAX_DEPTH + EPS) {
        fail(`deep cell ${cx},${cz} heading ${k}: reached ${maxD.toFixed(3)} from ${startD.toFixed(3)}`);
      }
      if (!canEscape(p.x, p.z)) {
        trapped++;
        fail(`deep cell ${cx},${cz} heading ${k}: pinned at ${wadeDepthAt(p.x, p.z).toFixed(2)}`);
      }
    }
  }
  console.log(`[3b] ${cells.length} deep cells x 8 headings = ${runs} runs, ${hit} reached the limit, trapped ${trapped}`);
  console.log(`     deepest reached from a legal start ${deepMaxLegal.toFixed(3)}; overall ${deepMax.toFixed(3)} (starts already too deep are the teleport case, checked for escape only)`);
  if (hit === 0) fail('no targeted run reached the limit — the gate was never exercised');
}

// ------------------------------------------------- 3c: the pin regression
// P353b: (164,228) is a 42 deg bank 1.44 m under water. With the gate alone the
// slope slide (2 m/s downhill) beat the uphill input (0.2 m/s at that depth),
// the slide pointed into the limit, every axis of the step was refused, and the
// body could not move in ANY direction. It has to be able to walk out.
{
  const p = makePlayer(1, 't', 164, 228);
  const start = wadeDepthAt(p.x, p.z);
  let moved = false;
  for (let k = 0; k < 16 && !moved; k++) {
    const th = (k / 16) * Math.PI * 2;
    const q = makePlayer(1, 't', 164, 228);
    for (let i = 0; i < 30 * 3; i++) {
      stepPlayer(q, { mx: Math.cos(th), mz: Math.sin(th), yaw: 0, pitch: 0 }, DT);
    }
    if (Math.hypot(q.x - 164, q.z - 228) > 0.5) moved = true;
  }
  const out = canEscape(164, 228);
  console.log(`[3c] pin regression at 164,228 (depth ${start.toFixed(2)}): movable ${moved}, can escape ${out}`);
  if (!moved) fail('body at 164,228 cannot move in any direction (the P353b pin)');
  if (!out) fail('body at 164,228 cannot leave the too-deep water');
}

// -------------------------------------------------------------- 4: dry ground
// A dry straight run must still reach ~PLAYER_SPEED with no positional jitter.
{
  let spot = null;
  for (let z = -300; z <= 300 && !spot; z += 4) {
    for (let x = -300; x <= 300 && !spot; x += 4) {
      if (Math.hypot(x, z) > 300) continue;
      let ok = true;
      for (let k = 0; k <= 6 && ok; k++) {
        if (wadeDepthAt(x + k, z) > -1) ok = false;
      }
      if (ok) spot = { x, z };
    }
  }
  if (!spot) { fail('no dry runway found'); } else {
    const p = makePlayer(1, 't', spot.x, spot.z);
    for (let i = 0; i < 60; i++) stepPlayer(p, { mx: 1, mz: 0, yaw: 0, pitch: 0 }, DT);
    const x1 = p.x;
    const t1 = 60 * DT;
    for (let i = 0; i < 30; i++) stepPlayer(p, { mx: 1, mz: 0, yaw: 0, pitch: 0 }, DT);
    const v = (p.x - x1) / (30 * DT);
    console.log(`[4] dry run: ${v.toFixed(3)} m/s after ${t1.toFixed(1)} s (PLAYER_SPEED ${PLAYER_SPEED})`);
    if (Math.abs(v - PLAYER_SPEED) > 0.05) fail(`dry speed ${v.toFixed(3)} != ${PLAYER_SPEED}`);
  }
}

// ------------------------------------------------------------ unit: the rule
{
  const cases = [
    // d0, d1, expected blocked
    [0.5, 1.2, false], [0.5, 1.5, true], [1.39, 1.41, true], [1.4, 1.4, false],
    [1.4, 1.39, false], [2.0, 2.0, false], [2.0, 2.1, true], [2.0, 1.9, false],
    [3.0, 0.0, false], [-1, 0, false],
  ];
  let bad = 0;
  for (const [d0, d1, want] of cases) {
    const got = wadeBlocked(d0, d1);
    if (got !== want) { bad++; fail(`wadeBlocked(${d0},${d1}) = ${got}, want ${want}`); }
  }
  console.log(`[unit] wadeBlocked ${cases.length - bad}/${cases.length}`);
  // the soft ramp must never reach 0 (it is read from the START-of-tick depth,
  // so a 0 would freeze a body that is already too deep)
  for (const d of [1.0, 1.2, 1.4, 2.0, 5.0]) {
    const f = wadeFactor(d);
    if (!(f > 0.05)) fail(`wadeFactor(${d}) = ${f} — a body there could never walk out`);
  }
  console.log(`[unit] wadeFactor floor ${wadeFactor(5).toFixed(3)} at 5 m`);
}

console.log(failures === 0 ? '\nPASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
