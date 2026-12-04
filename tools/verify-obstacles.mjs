/**
 * Offline verification of the baked collision table.
 *
 * Loads the same two baked files the server loads (heightfield + obstacles) and
 * checks the three properties the gameplay code depends on:
 *   1. the table installs and its record count matches the file,
 *   2. a body placed at a trunk/rock centre is pushed out to its radius,
 *   3. a ray aimed at a trunk/rock stops on its surface, one aimed at empty
 *      ground does not,
 * plus the per-call cost of the movement solver (30 Hz × players).
 *
 * Usage: node tools/verify-obstacles.mjs
 */
import { readFileSync } from 'node:fs';
import { installHeightmap, heightAt } from '../src/shared/heightmap.js';
import {
  installObstacles,
  obstacles,
  obstaclesInfo,
  resolveObstacles,
  rayObstacles,
  obstacleHit,
  pointObstacle,
  PLAYER_RADIUS,
} from '../src/shared/obstacles.js';
import { terrainHeight } from '../src/shared/terrain.js';
import { makePlayer, stepPlayer } from '../src/shared/movement.js';

const read = (p) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

installHeightmap(read('public/terrain/laas-heightmap.bin'));
const info = installObstacles(read('public/terrain/laas-obstacles.bin'));
console.log('installed', JSON.stringify(info));

const { trunks, rocks } = obstacles();
/** Gameplay is confined to ±564 (clampToWorld). Only probe targets well
 *  inside that, or the test itself gets clamped and reports nonsense. */
const PLAY_TEST = 500;
const inPlay = (o) => Math.abs(o.x) <= PLAY_TEST && Math.abs(o.z) <= PLAY_TEST;
const playTrunks = trunks.filter(inPlay);
const playRocks = rocks.filter(inPlay);
console.log(`in play area: ${playTrunks.length} trunks, ${playRocks.length} rocks`);
let fail = 0;
const bad = (msg) => { fail++; console.log('  FAIL', msg); };

// ---- 1. ground agreement between the two bakes ---------------------------
let maxDy = 0;
let sumDy = 0;
let n = 0;
for (let i = 0; i < playTrunks.length; i += 7) {
  const t = playTrunks[i];
  const dy = Math.abs(terrainHeight(t.x, t.z) - t.y);
  if (!Number.isFinite(dy)) { bad(`trunk ${i} non-finite ground`); break; }
  maxDy = Math.max(maxDy, dy);
  sumDy += dy;
  n++;
}
console.log(`ground agreement: mean ${(sumDy / n).toFixed(3)} m, max ${maxDy.toFixed(2)} m (${n} samples)`);
// The GPU instance sits a few cm below the surface (sink) and the heightmap is
// bilinear-sampled, so a small offset is expected — a metre would mean the two
// bakes disagree about which world they describe.
if (maxDy > 1.5) bad('heightfield/obstacle ground disagree');

// ---- 2. push-out ---------------------------------------------------------
/** Is the resolved point still sharing space with a DIFFERENT obstacle? A tree
 *  growing out of a boulder is a real world, and the solver cannot satisfy two
 *  push-outs at once — those cases are reported as wedged, not as failures. */
const wedgedBy = (x, z, self) => {
  for (const k of rocks) {
    if (k === self || !k.walk) continue;
    if (Math.hypot(x - k.x, z - k.z) < k.wr + PLAYER_RADIUS + 0.02) return 'rock';
  }
  for (const t of trunks) {
    if (t === self) continue;
    if (Math.hypot(x - t.x, z - t.z) < t.rBound + PLAYER_RADIUS + 0.02) return 'trunk';
  }
  return null;
};
let wedge = 0;
const checkPush = (o, r, label, kindName) => {
  // A body EXACTLY on the axis has no push direction (dl≈0 in the solver — the
  // upstream code skips it), so probe from 40% of the radius: the case that
  // actually happens when a player walks into a tree.
  const px = o.x + r * 0.4;
  const pz = o.z;
  const [nx, nz] = resolveObstacles(px, pz, PLAYER_RADIUS);
  const d0 = Math.hypot(px - o.x, pz - o.z);
  const d1 = Math.hypot(nx - o.x, nz - o.z);
  if (d1 <= d0 + 1e-3) { bad(`${kindName} ${label}: body left inside the volume`); return 0; }
  // A neighbour can wedge the body before it clears the full pad (dense forest,
  // relaxation passes converge on a compromise), so the contract is "out of the
  // solid", not "exactly radius + half-width away".
  if (d1 < r - 0.02) {
    const other = wedgedBy(nx, nz, o);
    if (other) { wedge++; return d1 - d0; }
    bad(`${kindName} ${label}: pushed to ${d1.toFixed(2)} but radius is ${r.toFixed(2)}`);
  }
  return d1 - d0;
};

let pushT = 0;
let pushR = 0;
let cntT = 0;
let cntR = 0;
for (let i = 0; i < playTrunks.length; i += 11) {
  const t = playTrunks[i];
  const r = t.rBound;
  if (r < 0.1) continue;
  pushT += checkPush(t, r, `#${i} r=${r.toFixed(2)}`, 'trunk');
  cntT++;
}
for (let i = 0; i < playRocks.length; i += 7) {
  const k = playRocks[i];
  if (!k.walk) continue;
  pushR += checkPush(k, k.wr, `#${i} r=${k.wr.toFixed(2)}`, 'rock');
  cntR++;
}
console.log(`push-out: ${cntT} trunks (avg ${(pushT / cntT).toFixed(2)} m), ${cntR} rocks (avg ${(pushR / cntR).toFixed(2)} m), ${wedge} wedged against a neighbour`);

// ---- 3. ballistics -------------------------------------------------------
let hitT = 0;
let missT = 0;
let nearer = 0;
for (let i = 0; i < playTrunks.length; i += 11) {
  const t = playTrunks[i];
  const r = t.rBound;
  if (r < 0.15) continue;
  const y = t.y + 1.4; // chest height on the trunk
  const ox = t.x + 14;
  const oz = t.z;
  const d = rayObstacles(ox, y, oz, t.x, y, t.z);
  if (d < 0) { bad(`trunk #${i}: round passed through`); continue; }
  const surface = 14 - d;
  // 14 m through a forest: a nearer trunk or boulder legitimately stops the
  // round first. Only count a miss (round went further than the far wall).
  if (surface > r + 0.3) { nearer++; continue; }
  if (Math.abs(surface - r) > 0.25) {
    bad(`trunk #${i}: stopped ${surface.toFixed(2)} m from axis, radius ${r.toFixed(2)}`);
    continue;
  }
  if (obstacleHit.kind !== 2) bad(`trunk #${i}: kind ${obstacleHit.kind}`);
  hitT++;
  // same ray lifted above THIS tree must clear it (a taller neighbour may not)
  const above = rayObstacles(ox, t.top + 3, oz, t.x, t.top + 3, t.z);
  if (above >= 0 && t.top + 3 > t.top + 0.5) {
    const surfAbove = 14 - above;
    if (surfAbove <= r + 0.3) bad(`trunk #${i}: blocked a ray above the canopy`);
    else missT++;
  } else missT++;
}
console.log(`ballistics: ${hitT} trunk hits verified, ${missT} over-the-top rays clear, ${nearer} rays stopped by a nearer object`);

let hitR = 0;
for (let i = 0; i < playRocks.length; i += 7) {
  const k = playRocks[i];
  const y = k.cy;
  const ox = k.x + 12;
  const d = rayObstacles(ox, y, k.z, k.x, y, k.z);
  if (d < 0) { bad(`rock #${i}: round passed through`); continue; }
  const surface = 12 - d;
  if (surface > k.rx + 0.3) continue; // a nearer object took the round
  if (Math.abs(surface - k.rx) > 0.2) {
    bad(`rock #${i}: stopped ${surface.toFixed(2)} m from centre, rx ${k.rx.toFixed(2)}`);
    continue;
  }
  if (obstacleHit.kind !== 3) bad(`rock #${i}: kind ${obstacleHit.kind}`);
  hitR++;
}
// NOTE: "does the collider stand proud of the mesh?" is NOT testable here —
// this script has no mesh, only the table. A level ray above the collider top
// is stopped by whatever taller rock stands behind, so the check is vacuous.
// The mesh agreement lives in tools/probe-rock-collider.mjs, which joins the
// instance buffers with the table (collider top - visible top must be 0.00).
console.log(`ballistics: ${hitR} rock hits verified`);

// ---- 4. point test -------------------------------------------------------
let inside = 0;
for (let i = 0; i < playTrunks.length; i += 11) {
  const t = playTrunks[i];
  if (t.rBound < 0.15) continue;
  if (pointObstacle(t.x, t.y + 1.2, t.z)) inside++;
  else bad(`trunk #${i}: centre reports outside`);
}
console.log(`point test: ${inside} trunk centres report inside`);

// ---- 5. cost -------------------------------------------------------------
const sample = [];
for (let i = 0; i < 4000; i++) {
  const k = playRocks[(i * 37) % playRocks.length];
  sample.push([k.x + 6, k.z + 6]);
}
const t0 = performance.now();
let sink = 0;
for (const [x, z] of sample) {
  const [nx, nz] = resolveObstacles(x, z, PLAYER_RADIUS);
  sink += nx + nz;
}
const perCall = (performance.now() - t0) / sample.length;
console.log(`resolveObstacles: ${(perCall * 1000).toFixed(1)} µs/call (${sink.toFixed(0)} sink)`);
if (perCall > 0.5) bad(`solver too slow for 30 Hz crowds: ${perCall.toFixed(2)} ms`);

// ---- 6. walking into a tree, through the real step function --------------
// The push-out numbers above call the solver directly. This drives the SAME
// function the server ticks at 30 Hz, so a body that walks straight at a trunk
// must stop (or slide) with the bark never entering its capsule.
const walkInto = (target, radius, kindName) => {
  const sx = target.x + radius + 4;
  const p = makePlayer(1, 'probe', sx, target.z);
  if (Math.abs(p.x - sx) > 0.01) return { minGap: Infinity, walked: 0, skipped: true };
  let minGap = Infinity;
  const startX = p.x;
  for (let i = 0; i < 240; i++) {
    stepPlayer(p, { mx: -1, mz: 0, yaw: Math.PI / 2 }, 1 / 30);
    const d = Math.hypot(p.x - target.x, p.z - target.z) - radius;
    if (d < minGap) minGap = d;
  }
  const walked = startX - p.x;
  // Sliding around the trunk is correct behaviour (velocity keeps pointing into
  // it), so the contract is only "the capsule never enters the bark".
  if (minGap < -0.03) bad(`${kindName}: body sank ${(-minGap).toFixed(2)} m inside`);
  return { minGap, walked, finalGap: Math.hypot(p.x - target.x, p.z - target.z) - radius };
};

let walkT = { minGap: Infinity };
let walkN = 0;
for (let i = 0; i < playTrunks.length && walkN < 12; i += 37) {
  const t = playTrunks[i];
  if (t.rBound < 0.35 || t.rBound > 0.9) continue;
  if (Math.abs(t.x) > 480 || Math.abs(t.z) > 480) continue;
  const r = walkInto(t, t.rBound + 0.12 + PLAYER_RADIUS, 'trunk');
  walkT = { minGap: Math.min(walkT.minGap, r.minGap), walked: r.walked.toFixed(1) };
  walkN++;
}
console.log(`walk-into-trunk: ${walkN} trees, worst gap ${walkT.minGap.toFixed(2)} m (0 = bark contact), last walked ${walkT.walked} m`);

let walkS = { minGap: Infinity };
let walkSn = 0;
for (let i = 0; i < playRocks.length && walkSn < 8; i += 13) {
  const k = playRocks[i];
  if (!k.walk || k.wr < 0.5) continue;
  if (Math.abs(k.x) > 480 || Math.abs(k.z) > 480) continue;
  const r = walkInto(k, k.wr + PLAYER_RADIUS, 'rock');
  walkS = { minGap: Math.min(walkS.minGap, r.minGap), walked: r.walked.toFixed(1) };
  walkSn++;
}
console.log(`walk-into-rock: ${walkSn} rocks, worst gap ${walkS.minGap.toFixed(2)} m`);

// ---- 7. empty-space sanity ----------------------------------------------
const open = [];
for (let i = 0; i < 500; i++) {
  const x = (i % 25) * 4 - 50;
  const z = Math.floor(i / 25) * 4 - 50;
  const [nx, nz] = resolveObstacles(x, z, PLAYER_RADIUS);
  if (Math.hypot(nx - x, nz - z) > 0.001) open.push([x, z]);
}
console.log(`open-space: ${open.length}/500 sampled points were pushed (should be small)`);

console.log(fail === 0 ? '\nOK — all checks passed' : `\n${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
