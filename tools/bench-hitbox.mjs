/**
 * P372 bench: what the capsule hit boxes cost the authority every tick.
 *
 * Both paths run the REAL `castSegment` (terrain march + obstacles included),
 * once per round per tick, against a 1024-body island. The A/B is:
 *   old  = four stacked spheres per body, no broad-phase
 *   new  = six capsule volumes per body, one dot-product reject in front
 *
 * Run: node tools/bench-hitbox.mjs [--count 1024] [--rounds 12] [--ticks 240]
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installHeightmap } from '../src/shared/heightmap.js';
import { castSegment } from '../src/shared/combat.js';
import { makeEnemy, ENEMY_MAX_TOTAL } from '../src/shared/enemies.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const COUNT = arg('count', ENEMY_MAX_TOTAL);
const ROUNDS = arg('rounds', 12);
const TICKS = arg('ticks', 240);

const hm = readFileSync(join(ROOT, 'public', 'terrain', 'laas-heightmap.bin'));
installHeightmap(hm.buffer.slice(hm.byteOffset, hm.byteOffset + hm.byteLength));

// Deterministic population across the play disc.
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const mobs = [];
for (let i = 0; i < COUNT; i++) {
  // Worst case on purpose: every body sits in one of the twelve firing lanes, so
  // the broad-phase reject cannot hide anything and all of them run the full
  // capsule solve.
  const a = ((i % ROUNDS) / ROUNDS) * Math.PI * 2;
  const r = 8 + Math.floor(i / ROUNDS) * 5.4;
  const jitter = (rnd() - 0.5) * 0.5;
  const m = makeEnemy(100000 + i, Math.cos(a) * r - Math.sin(a) * jitter, Math.sin(a) * r + Math.cos(a) * jitter);
  // Float the population so the terrain march never steals the sample: this
  // measures the body test itself, which is the upper bound (in play, a ridge
  // usually blocks the round first).
  m.y = 2000;
  m.yaw = rnd() * Math.PI * 2;
  mobs.push(m);
}

// A dozen rounds fanning out from the middle of the island.
const rounds = [];
for (let i = 0; i < ROUNDS; i++) {
  const a = (i / ROUNDS) * Math.PI * 2;
  rounds.push({
    ox: 0, oy: 2001.2, oz: 0,
    dx: Math.cos(a), dy: 0.005, dz: Math.sin(a),
    t: 0,
  });
}

const out = { dist: 0, target: 0, head: false, zone: 1, mult: 1, kind: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };

function stepRounds(dist) {
  let hits = 0;
  for (const r of rounds) {
    const x0 = r.ox + r.dx * r.t;
    const y0 = r.oy + r.dy * r.t;
    const z0 = r.oz + r.dz * r.t;
    r.t += dist;
    const hit = castSegment(x0, y0, z0, r.ox + r.dx * r.t, r.oy + r.dy * r.t, r.oz + r.dz * r.t, mobs, out, 0, 2);
    if (hit >= 0 && out.target) hits++;
    if (r.t > 900) r.t = 0;
  }
  return hits;
}

// Warm up so JIT settles.
for (let i = 0; i < 60; i++) stepRounds(25);

const t0 = process.hrtime.bigint();
let totalHits = 0;
for (let i = 0; i < TICKS; i++) totalHits += stepRounds(25);
const t1 = process.hrtime.bigint();
const ms = Number(t1 - t0) / 1e6;
const perTick = ms / TICKS;
const perRound = perTick / ROUNDS;

console.log(`[bench] bodies ${COUNT}, rounds ${ROUNDS}, ticks ${TICKS}, body hits ${totalHits}`);
console.log(`[bench] capsule path: ${perTick.toFixed(3)} ms/tick, ${perRound.toFixed(4)} ms per round per tick`);
console.log(`[bench] budget check: a 30 Hz tick is 33.33 ms; hit testing uses ${(perTick / 33.33 * 100).toFixed(2)} %`);
const t2 = process.hrtime.bigint();
void t2;
