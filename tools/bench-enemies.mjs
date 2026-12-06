/**
 * P360 bench: the authority-side cost of a 1024-body population, without a
 * browser. Mirrors `simulateEnemies` exactly (tier split, grid separation,
 * tier strides) so a regression in the AI loop shows up here in seconds
 * instead of as a dropped tick in game.
 *
 * Run: node tools/bench-enemies.mjs [--count 1024] [--ticks 300] [--players 1]
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { installHeightmap, heightmapInfo } from '../src/shared/heightmap.js';
import { installObstacles, obstaclesInfo } from '../src/shared/obstacles.js';
import {
  buildEnemyGrid,
  collectNeighbors,
  ENEMY_FAR_STRIDE,
  ENEMY_MAX_TOTAL,
  ENEMY_MID_RADIUS,
  ENEMY_MID_STRIDE,
  ENEMY_NEAR_RADIUS,
  ENEMY_NEAR_STRIDE,
  ENEMY_ATTACK_RANGE,
  makeEnemy,
  sampleEnemySpawn,
  stepEnemy,
} from '../src/shared/enemies.js';
import { terrainHeight } from '../src/shared/terrain.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const COUNT = arg('count', ENEMY_MAX_TOTAL);
const TICKS = arg('ticks', 300);
const PLAYERS = arg('players', 1);
const TICK_RATE = 30;

const hm = readFileSync(join(ROOT, 'public', 'terrain', 'laas-heightmap.bin'));
installHeightmap(hm.buffer.slice(hm.byteOffset, hm.byteOffset + hm.byteLength));
console.log('[bench] heightfield', JSON.stringify(heightmapInfo()));
if (process.env.NO_OBS !== '1') {
  try {
    const ob = readFileSync(join(ROOT, 'public', 'terrain', 'laas-obstacles.bin'));
    installObstacles(ob.buffer.slice(ob.byteOffset, ob.byteOffset + ob.byteLength));
    console.log('[bench] collision table', JSON.stringify(obstaclesInfo()));
  } catch (err) {
    console.log('[bench] collision table missing, running obstacle-free:', err.message);
  }
}

const players = [];
for (let i = 0; i < PLAYERS; i++) {
  const a = (i / PLAYERS) * Math.PI * 2;
  players.push({
    id: i + 1,
    x: Math.cos(a) * 120,
    z: Math.sin(a) * 120,
    y: terrainHeight(Math.cos(a) * 120, Math.sin(a) * 120),
    dead: false,
  });
}

const enemies = new Map();
let nextId = 1_000_000;
while (enemies.size < COUNT) {
  const spot = sampleEnemySpawn(players);
  if (!spot) break;
  const id = nextId++;
  enemies.set(id, makeEnemy(id, spot[0], spot[1], 0));
}
console.log(`[bench] spawned ${enemies.size} bodies, ${PLAYERS} player(s), ${TICKS} ticks`);

const near = [];
const mid = [];
const far = [];
const grid = new Map();
const neighbors = [];
const tally = new Map();
const times = [];
let tick = 0;

for (let t = 0; t < TICKS; t++) {
  tick++;
  const t0 = performance.now();

  near.length = 0; mid.length = 0; far.length = 0;
  for (const e of enemies.values()) {
    if (e.dead) continue;
    let target = null;
    let best = Infinity;
    for (const p of players) {
      const d = Math.hypot(p.x - e.x, p.z - e.z);
      if (d < best) { best = d; target = p; }
    }
    e.target = target;
    e.targetDist = best;
    if (best < ENEMY_NEAR_RADIUS) near.push(e);
    else if (best < ENEMY_MID_RADIUS) mid.push(e);
    else far.push(e);
  }

  if (near.length) {
    buildEnemyGrid(near, grid);
    for (let i = 0; i < near.length; i++) {
      const e = near[i];
      collectNeighbors(e, grid, neighbors);
      stepEnemy(e, e.target, neighbors, 1 / TICK_RATE, true);
    }
  }
  for (let i = 0; i < mid.length; i++) {
    const e = mid[i];
    if ((tick + e.phase) % ENEMY_MID_STRIDE !== 0) continue;
    stepEnemy(e, e.target, null, (1 / TICK_RATE) * ENEMY_MID_STRIDE, true);
  }
  for (let i = 0; i < far.length; i++) {
    const e = far[i];
    if ((tick + e.phase) % ENEMY_FAR_STRIDE !== 0) continue;
    stepEnemy(e, e.target, null, (1 / TICK_RATE) * ENEMY_FAR_STRIDE, false);
  }
  tally.clear();
  for (let i = 0; i < near.length; i++) {
    const e = near[i];
    if (!e.target || e.targetDist > ENEMY_ATTACK_RANGE) continue;
    tally.set(e.target.id, (tally.get(e.target.id) || 0) + 1);
  }

  times.push(performance.now() - t0);
  if (t === 5) console.log(`[bench] tiers near=${near.length} mid=${mid.length} far=${far.length}`);
}

times.sort((a, b) => a - b);
const p = (q) => times[Math.min(times.length - 1, Math.floor(times.length * q))];
const mean = times.reduce((a, b) => a + b, 0) / times.length;
console.log(`[bench] simulate ms  mean=${mean.toFixed(2)}  p50=${p(0.5).toFixed(2)}  p95=${p(0.95).toFixed(2)}  max=${times[times.length - 1].toFixed(2)}`);
console.log(`[bench] worst bodies in near tier: ${near.length}`);
