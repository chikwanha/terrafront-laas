/**
 * The room server: one process, static files plus a WebSocket authority.
 *
 * It owns hp, hits and projectile resolution and ticks at 30 Hz; it does not own
 * the ground, because the ground is a pure function both sides already have.
 */
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { installHeightmap, heightmapInfo } from '../shared/heightmap.js';
import { PLAY_RADIUS, setWorld, terrainHeight, waterLevel } from '../shared/terrain.js';

import {
  BULLET_DAMAGE,
  CAMERA_DISTANCE,
  depressionLimitRad,
  elevationLimitRad,
  setDepressionLimitDeg,
  setElevationLimitDeg,
  passInput,
  MAX_HP,
  REGEN_DELAY,
  REGEN_RATE,
  RESPAWN_SECONDS,
  SPAWN_CLEARANCE,
  TICK_RATE,
  makePlayer,
  stepPlayer,
  slopeDegAt,
  SLOPE_SLIDE_MIN_DEG,
} from '../shared/movement.js';
import { PLAYER_RADIUS, resolveObstacles, installObstacles, obstaclesInfo } from '../shared/obstacles.js';
import { clawConnects, setMobBodyRadius } from '../shared/playerHitbox.js';
import {
  ADS_BOOM,
  BULLET_FLIGHT,
  CLOSE_LAUNCH_DIST,
  CURSOR_SIGHT_BOOM,
  HEAD_MULT,
  MUZZLE_SPEED,
  aimPoint,
  castSegment,
  muzzlePoint,
  setMuzzleOffset,
  setShoulderOffset,
  shotOut,
  shoulderPoint,
  solveLaunchDir,
  stepBallistics,
  viewPoint,
  zeroedAimPoint,
} from '../shared/combat.js';
import { WEAPONS, WEAPON_ORDER, weaponOf, spreadOffset, spreadRadius, breathFactor, rollDamage, setBreathGain, setBreathPeriod, setHoldScale, setMovePerMs, setMoveExponent, setMoveVertical, setZeroRange, zeroRange, PELLET_SEED_STEP, SWITCH_SECONDS, setBloomPerRecoil, setBaseMoa, setMaxMoa, setConeMoa, setN95, setRecoveryDelay, setRecoveryRate, setResetWindow, resetSpreadMoa, baseMoa, maxMoa, coneMoa, n95Of, recoveryDelayOf, recoveryRateOf, resetWindowOf, curveMoa, newSpreadState, noteShot, spreadMoaAt, stepSpread } from '../shared/weapons.js';
import { advanceHours, sanitizeTimePatch, timeMessage, timeStateFromSaved } from '../shared/time.js';
import {
  buildEnemyGrid,
  collectNeighbors,
  ENEMY_ATTACK_CONCURRENT,
  ENEMY_ATTACK_COOLDOWN,
  ENEMY_ATTACK_DAMAGE,
  ENEMY_ATTACK_HEIGHT,
  ENEMY_ATTACK_RANGE,
  ENEMY_ATTACK_HIT_RANGE,
  ENEMY_CLAW_REACH,
  ENEMY_MOVE_EPSILON,
  ENEMY_SPRINT_MIN,
  ENEMY_CORPSE_SECONDS,
  ENEMY_FAR_STRIDE,
  ENEMY_ATTACK_ANIM_SECONDS,
  ENEMY_ATTACK_HIT_FRACTION,
  ENEMY_ATTACK_HIT_GRACE,
  ENEMY_ATTACK_JITTER,
  ENEMY_ATTACK_RECOVERY,
  ENEMY_HIT_INTERVAL,
  ENEMY_HP,
  ENEMY_BODIES,
  enemyBodyIndex,
  enemyKindOf,
  ENEMY_MAX_TOTAL,
  ENEMY_AGGRO_RADIUS,
  ENEMY_AGGRO_SECONDS,
  ENEMY_MID_RADIUS,
  ENEMY_MID_STRIDE,
  ENEMY_NEAR_RADIUS,
  ENEMY_NEAR_STRIDE,
  ENEMY_INITIAL_INNER,
  ENEMY_INITIAL_OUTER,
  makeEnemy,
  lungeEnemy,
  sampleEnemySpawn,
  stepEnemy,
} from '../shared/enemies.js';
import {
  GUN_HEARING_DEFAULT, hearingHold, hearingRange, setGunHearing, setHearingHold,
} from '../shared/hearing.js';
import {
  parseHitCaps, sampleHitCaps, hitCapsFor,
  clipSecondsOf, groundSpeedOf, isOneShot,
} from '../shared/hitCaps.js';
import { enemyMotion } from '../shared/motions.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(ROOT, 'dist');
// World preset. `heightmap.js` holds ONE grid per process, so a room serves
// exactly one world; `WORLD=island` boots the island (design v5), anything else
// keeps the LAAS default. Must be decided before installHeightmap().
const WORLD = process.env.WORLD === 'island' ? 'island' : 'laas';
setWorld(WORLD);
// One authoritative heightfield: bake the LAAS GPU terrain once and have the
// server read the same bytes the browser renders. Without this the room would
// still be running terraform's old pure-function world.
const HEIGHTMAP = join(
  ROOT,
  'public',
  'terrain',
  WORLD === 'island' ? 'island-heightmap.bin' : 'laas-heightmap.bin',
);
// P381: per-frame hit-capsule offsets, baked offline from both GLBs. The
// authority reads it ONCE at boot; entering a map or refreshing a client never
// pays a bake. The QA wireframe fetches this same file, so the box drawn and
// the box tested come from one source of truth.
const HITCAPS = join(ROOT, 'public', 'data', 'hitcaps.bin');
const hitCaps = parseHitCaps(readFileSync(HITCAPS));
console.log(`[hitcaps] loaded ${hitCaps.variants.length} variants x `
  + `${hitCaps.variants[0].clips.length} clips @ ${hitCaps.fps} fps`);
// P385: one capsule per bone, straight from the baked table (HBC6). The
// authority tests the SAME endpoints the QA wireframe draws — there is no
// second construction to drift from.
const HIT_CAPS = ENEMY_BODIES.map((_, i) => hitCapsFor(hitCaps, i));
console.log(`[hitcaps] ${hitCaps.caps} bone capsules/variant: ` +
  `${HIT_CAPS[0].map((c) => `${c.id} r${c.r.toFixed(2)}`).join(' ')}`);
const hmBuf = readFileSync(HEIGHTMAP);
installHeightmap(hmBuf.buffer.slice(hmBuf.byteOffset, hmBuf.byteOffset + hmBuf.byteLength));
console.log(`[room] world=${WORLD} baked heightfield installed`, JSON.stringify(heightmapInfo()));
// Trunks/rocks: same problem, same answer. The renderer scatters them on the
// GPU, so the browser bakes the collision volumes once and the authority reads
// the bytes. Without this the server's movement solver has no world to push
// against and players walk through every tree.
//
// The island has no collision table yet (its vegetation is scattered in M1,
// T-1.5); obstacles() degrades to "no collision", which is correct for a
// treeless island and keeps the island room from inheriting LAAS trunks.
if (WORLD !== 'island') {
  const OBSTACLES = join(ROOT, 'public', 'terrain', 'laas-obstacles.bin');
  const obBuf = readFileSync(OBSTACLES);
  installObstacles(obBuf.buffer.slice(obBuf.byteOffset, obBuf.byteOffset + obBuf.byteLength));
  console.log('[room] baked collision table installed', JSON.stringify(obstaclesInfo()));
}
// Debug-panel settings persist here so panel tweaks survive page reloads. The
// client POSTs the whole slider/toggle snapshot on every change (debounced); the
// file is the record, localStorage on the client is only the offline fallback.
const SETTINGS = join(ROOT, 'debug-settings.json');
/** Map-editor layout: the props the GOD-mode editor baked into the world. */
const PROPS_FILE = join(ROOT, 'public', 'terrain', 'fixed-props.json');
// P299: client freeze reports. One JSON line per event, append-only, so the
// next freeze can be read from disk long after that player closed the tab.
const FREEZE_LOG = join(ROOT, 'logs', 'freeze.log');
const FREEZE_MAX_BODY = 8192;
const PORT = Number(process.env.PORT || 8787);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 8443);
const TICK_MS = 1000 / TICK_RATE;
/**
 * P403: how long the "weapon up" bit survives the last trigger packet. The
 * client holds its own gate for the same 0.35 s (TerrafrontGame's
 * PITCH_GATE_HOLD); remotes read this one through the snapshot, so the two
 * halves have to quote the same number or a teammate's torso lags a full
 * uplink interval behind his arms.
 */
const PITCH_FOLLOW_HOLD = 0.35;
/**
 * P275: seat heartbeat. Only `ws.on('close')` removed a player before this, and
 * a close event never arrives for a socket that died with the peer's machine
 * (RST is handled, a silently vanished route is not). A ghost body in `players`
 * is not cosmetic: mobs pick it as their nearest target and claw at a corpse
 * nobody is driving, `spawnPoint` spends its 100 m clearance on it, and
 * /health reports a player who is not there.
 *
 * Protocol pings are the right signal here — browsers answer them from the
 * network stack even when the tab is in the background and JS is throttled, so
 * an idle player is not mistaken for a gone one.
 */
const HEARTBEAT_SECONDS = 15;
/**
 * P218: a client reports its live hand-bone muzzle crown every 30 Hz. The
 * authority has no skeleton, so it trusts that point only inside a small
 * sphere around its own fixed offset — enough for hand sway and the ~0.37 m
 * rest-pose gap, too small to let a packet rewrite where a round can start.
 */
const MAX_MUZZLE_DRIFT = 0.8;

/**
 * P275: the only way a client-supplied number is allowed into authoritative
 * state. `Number.isFinite` matters more than it looks: the old `msg.mx || 0`
 * let the STRING "abc" through (`Math.min(1, 'abc')` is NaN, and Math.min/max
 * then propagated it), and one NaN in `player.x` is permanent — the body never
 * recovers, and `JSON.stringify` ships `null` for its position to every client
 * in the 30 Hz snapshot. Non-finite input now falls back instead.
 */
const finiteNum = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
};

/** Live players by socket. */
const players = new Map();
/**
 * P300: sockets that are connected but have NOT joined the world yet.
 *
 * A client connects at the start of boot (`installTerrafrontGame` runs before
 * the scene is built) and then spends the better part of a minute compiling
 * pipelines behind the boot screen. Registering it in `players` there put an
 * invisible-but-real body in the room: it was snapshotted to everyone, mobs
 * could shoot it, and `spawnPoint()` kept 100 m clear of a player who was still
 * looking at a progress bar. A seat now waits here until the client reports it
 * can render (`{t:'enter'}`); only then does it get a `player` and a seat in
 * `players`. Nothing simulates, snapshots or targets a waiting seat.
 */
const waiting = new Map();
/** Cap on how long a socket may sit un-entered (dead TCP, abandoned tab). */
const PENDING_MAX_MS = 180000;
let nextId = 1;
/**
 * P223: enemies live in their own Map and their own id space. Reusing either
 * the players Map or its ids would let a projectile resolve a mob hit as a
 * player (and let the snapshot diff delete a mob as an absent player).
 */
const enemies = new Map();
const ENEMY_ID_BASE = 1_000_000;
let nextEnemyId = ENEMY_ID_BASE;
/**
 * P409: the opening horde is a ONE-TIME population, not a refill target.
 * `initialSpawned` counts bodies committed to the map over the whole room
 * lifetime; corpses ageing out do NOT reopen the spawner. A 64-body batch keeps
 * the first tick from building 1024 enemies (and sending 1024 `mobSpawn`
 * packets) inside one frame — the full population is in place in ~0.5 s.
 */
let initialSpawned = 0;
const ENEMY_INITIAL_BATCH = 64;
/**
 * P360: per-tier working sets, allocated once. A fresh array per tier per tick
 * would be ~90 000 short-lived arrays a second at a full 1024 population, which
 * is exactly the kind of GC churn that shows up as a tick-time sawtooth.
 */
const enemiesNear = [];
const enemiesMid = [];
const enemiesFar = [];
const enemyGrid = new Map();

/**
 * P391: the mobs a player's body can actually touch. Only the near tier is
 * scanned (150 m, refreshed last tick — that is the position the player will be
 * standing against) and only within 4 m of it, so a full population costs a few
 * hundred squared distances per player rather than a thousand.
 */
const playerBlockers = [];
function blockersNear(x, z, out) {
  out.length = 0;
  for (let i = 0; i < enemiesNear.length; i++) {
    const e = enemiesNear[i];
    if (e.dead) continue;
    const dx = e.x - x;
    const dz = e.z - z;
    if (dx * dx + dz * dz > 16) continue;
    out.push(e);
  }
  return out;
}
const enemyNeighbors = [];
const enemyAttackTally = new Map();
/**
 * P362d: swings that were announced but have not reached their hit frame yet.
 * Entries are `{ at, until, mobId }` (P419 added the active-frame end) and
 * arrive in ascending `at` order, so the compacting drain keeps that order. A
 * swing whose mob dies before contact is dropped at drain time — shooting a
 * zombie out of its wind-up really does cancel the hit.
 */
const pendingMobHits = [];
/** P360: how often a snapshot carries the far tier. 8 ticks ≈ 3.75 Hz — a mob
 *  walks 0.31 m between updates, which is readable at 340 m+ and halves the
 *  wire cost of the far half of the population. */
const MOB_FULL_EVERY = 8;
let tick = 0;
/** P262: authority clock in real seconds — replaces `tick * dt`, which silently
 * assumed every tick lasted exactly 1/30 s. Movement integration now uses the
 * measured tick interval too, so the truth timeline matches real time and the
 * client predictor (which integrates real frame times) stops disagreeing with
 * the server by a few ms every tick. */
let simTime = 0;
// P262: performance.now(), not Date.now() — Windows Date.now() quantizes to
// the ~15.6 ms timer tick, so the 30 Hz gate check itself jittered between
// 31/47 ms real intervals while simulate() kept a constant dt. Truth samples
// then landed unevenly in time and every client correction low-pass kept
// tugging the predicted position (measured ±28 % instantaneous speed wobble).
let lastTick = performance.now();
let shots = 0;
/** Shots that connected, and how many were headshots — read from /health. */
let hitsLanded = 0;
let headshots = 0;
/** Scratch list for castShot: rebuilt per shot, never sent anywhere. */
const targets = [];
/** Rounds in flight. Positions are never broadcast: clients integrate their own
 *  copy from the launch event, so the wire stays one small message per shot. */
const rounds = [];
let roundId = 1;
/** Hard cap. A full-auto 8-player exchange is ~13 rounds alive at 780 m/s. */
const MAX_ROUNDS = 256;
/** Scratch for the per-round target list and the aim point. */
const roundTargets = [];
const aimScratch = [0, 0, 0];
/** P324: the aim point the barrel is allowed to compensate for (zero range). */
const zeroAimScratch = [0, 0, 0];
/** Scratch for the broadcast muzzle position; shots allocate nothing. */
const muzzleOut = [0, 0, 0];
/** P401: scratch shoulder — the launch origin used instead of the crown when a
 *  body is hugging the shooter (see CLOSE_LAUNCH_DIST in shared/combat.js). */
const shoulderOut = [0, 0, 0];
/** Last backend report posted by a client (why it is on WebGL2, if it is). */
let lastGpu = null;
/** P367: monotonic swing id. The client uses it to ignore duplicates so a
 *  late packet cannot restart a claw that is already mid-swing. */
let mobAttackSeq = 0;
/**
 * The Sun/Moon/star clock lives here, NOT in the browser. Every client predicts
 * between broadcasts so the sky moves smoothly, but this object is the truth.
 * Startup seeds it from the panel's saved snapshot, extrapolated from savedAt
 * so a server restart does not rewind the night.
 */
const savedClock = await readFile(SETTINGS, 'utf8')
  .then((body) => { try { return JSON.parse(body); } catch { return null; } })
  .catch(() => null);
const timeState = timeStateFromSaved(savedClock);
/** A panel edit sends `timeSet`; the reply goes to EVERY connected client. */
function broadcastTime() {
  broadcast(timeMessage(timeState));
}

/** Pick a spawn point. P145: the old ring (6-22 m around the origin) dropped a
 *  respawned body right next to whoever had just killed them. Now: rejection
 *  sampling over the island that keeps SPAWN_CLEARANCE (100 m) from every
 *  LIVING player; both call sites exclude the spawnee themselves for free (a
 *  respawning body is still `dead` here, a connecting one is not yet in the
 *  map). Constraints per candidate: dry land (trees use the same 1.6 m water
 *  line) and pushed clear of trunks/rocks. If 64 draws cannot honour the
 *  clearance (crowded island), the best-scoring draw wins instead of failing. */
function spawnPoint() {
  // P268/P297: a safe inner ring, not the world boundary. The default world's
  // movement bound is now the terrain edge (±PLAY_HALF = 560 m, P297), and this
  // picker stays in the central 300 m so spawns never land in the boundary fog;
  // for WORLD=island the coast is the boundary (clampToWorld pulls back out of
  // deep water) and this ring sits well inside the nearest shore. Dry-land
  // rejection below is what actually keeps a spawn out of the water, so no
  // per-world branch is needed.
  const lim = PLAY_RADIUS - 170;
  let best = null;
  let bestScore = -1;
  for (let i = 0; i < 64; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * lim; // uniform over the disc
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (terrainHeight(x, z) < waterLevel(x, z) + 0.6) continue; // not in the water
    // P227: a spawn on a slide face would start moving before the player
    // touches a key — the heightfield equivalent of Rapier's non-slip filter.
    if (slopeDegAt(x, z) > SLOPE_SLIDE_MIN_DEG) continue;
    let score = Infinity;
    for (const { player: other } of players.values()) {
      if (other.dead) continue;
      const d = Math.hypot(other.x - x, other.z - z);
      if (d < score) score = d;
    }
    if (score >= SPAWN_CLEARANCE) {
      best = [x, z];
      break;
    }
    if (score > bestScore) {
      bestScore = score;
      best = [x, z];
    }
  }
  if (!best) return [0, 0]; // island fully underwater — degenerate, keep old centre fallback
  const [px, pz] = resolveObstacles(best[0], best[1], PLAYER_RADIUS);
  return [px, pz];
}

function broadcast(message) {
  const text = JSON.stringify(message);
  for (const { ws } of players.values()) {
    if (ws.readyState === 1) ws.send(text);
  }
}

/**
 * P275: one ping per interval, and a seat that misses a whole interval is gone.
 * `entry.alive` starts true so a fresh connection gets one full cycle to answer.
 */
function sweepSeats() {
  // P300: waiting seats are not simulated and never appear in a snapshot, so
  // their only failure mode is a socket nobody will ever claim. No pong gate
  // here — a client can have its main thread blocked for tens of seconds inside
  // a pipeline compile, and the age cap is the honest test.
  const nowMs = Date.now();
  for (const [id, seat] of waiting) {
    if (players.has(id)) { waiting.delete(id); continue; }
    if (nowMs - seat.at > PENDING_MAX_MS) {
      waiting.delete(id);
      try { seat.ws.terminate(); } catch { /* already gone */ }
    }
  }
  for (const [id, entry] of players) {
    const { ws } = entry;
    if (entry.alive === false) {
      players.delete(id);
      try { ws.terminate(); } catch { /* already gone */ }
      continue;
    }
    entry.alive = false;
    if (ws.readyState === 1) {
      try { ws.ping(); } catch { /* raced a close */ }
    }
  }
}

function snapshot() {
  const list = [];
  for (const { player, input } of players.values()) {
    // 9th field: trigger level. Remote clients need it to lock the body facing
    // to the aim while firing (and to free-look otherwise).
    // 10th: weapon type. 11th: ADS level, so remotes mirror the `aim` pose.
    // 13th (P325): "weapon ready" — alive and not sprinting. The client's
    // upper-body pitch layer is broader than ADS, so remotes need the same bit
    // or a teammate's hip-carry torso stays square while his gun points uphill.
    // 14th (P406): "shouldered because the crosshair is on a body". Append-only:
    // an older client ignores it, an older authority leaves it undefined.
    const firing = input.fire && !player.dead ? 1 : 0;
    // P403: "weapon up" — aiming or pulling the trigger (with the same 0.35 s
    // tail the client uses). A lowered carry leaves the torso square to the
    // ground instead of puppeting it to a crosshair nobody is pointing.
    // P406: the crosshair-on-a-body pose is weapon-up too, or a teammate whose
    // rifle is visibly shouldered keeps a square torso.
    const pitchFollow = !player.dead
      && !(input.sprint && Math.hypot(player.vx, player.vz) > 0.4)
      && (player.aiming || player.aimPose || tick <= (player.pitchFollowUntil || 0)) ? 1 : 0;
    list.push([player.id, +player.x.toFixed(2), +player.y.toFixed(2), +player.z.toFixed(2), +player.yaw.toFixed(2), +(player.pitch || 0).toFixed(2), Math.round(player.hp), player.dead ? 0 : 1, firing, player.weapon, player.aiming ? 1 : 0, player.torch ? 1 : 0, pitchFollow, player.aimPose ? 1 : 0]);
  }
  // P223: mobs ride in their OWN array. Old clients ignore an unknown key, so
  // adding it cannot break the 12-column player shape. [id,x,y,z,yaw,hp,alive,kind]
  //
  // P360: the population is a thousand bodies now, and shipping every row at
  // 30 Hz is ~45 KB per tick of JSON. Rows are therefore split by the same
  // distance tier the AI uses:
  //   near tier  — full 8-field row, every tick (this is what you actually see)
  //   far tier   — 4-field row [id,x,z,alive], only on `mf` (mobile-full) frames
  // The far row omits y and yaw on purpose: mobs are pinned to `terrainHeight`
  // and a client has the same baked heightfield, so y is derived locally; yaw
  // is unreadable at 340 m+. Clients must only drop ids on `mf` frames, or the
  // six frames in between would delete every far body and rebuild it next frame.
  const mobs = [];
  const mobileFull = tick % MOB_FULL_EVERY === 0;
  for (const e of enemies.values()) {
    const d = e.targetDist ?? 0;
    if (e.dead || d < ENEMY_NEAR_RADIUS) {
      // P388: 9th field is the body's OWN speed. The client used to integrate
      // it from consecutive positions, but 30 Hz rows sampled at ~29 fps make
      // that read 0.7 m/s one frame and 1.7 the next, which flipped the gait
      // clip back and forth several times a second. The authority already knows
      // the number `stepEnemyAnim` uses to pick the clip, so it ships it and the
      // client cannot disagree about a single frame.
      mobs.push([e.id, +e.x.toFixed(2), +e.y.toFixed(2), +e.z.toFixed(2),
        +e.yaw.toFixed(2), Math.round(e.hp), e.dead ? 0 : 1, e.kind,
        +Math.hypot(e.vx || 0, e.vz || 0).toFixed(2)]);
    } else if (mobileFull) {
      // P388: the 5th field is the speed here too. The client cannot integrate it
      // from 0.1 m-quantised rows that land every 8 ticks — the sample it divides
      // by often falls on a tick where the position has not moved yet, so a far
      // walker alternated 0.0 / 1.9 m/s and its clip flickered idle↔walk.
      mobs.push([e.id, +e.x.toFixed(1), +e.z.toFixed(1), e.dead ? 0 : 1,
        +Math.hypot(e.vx || 0, e.vz || 0).toFixed(2)]);
    }
  }
  // No bullets array any more: hitscan means the only thing a client needs to
  // see a tracer is the shot event itself, which is ~10x smaller than a 30 Hz
  // per-bullet position stream.
  const msg = { t: 'state', tick, players: list, mobs };
  if (mobileFull) msg.mf = 1;
  return msg;
}

/** Cap on one editor payload: 2000 props × ~90 bytes, plus headroom. */
const PROPS_MAX_BODY = 512 * 1024;
const PROPS_MAX_ITEMS = 2000;

/**
 * Editor layouts are attacker-reachable (any LAN client can POST). The server
 * has no catalog, so it validates shape only — a kind is an identifier, the
 * transform must be finite and inside the world. Anything else is dropped
 * rather than rejected, so one bad row cannot lose a whole bake.
 */
function sanitizeProps(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const kind = typeof p.kind === 'string' ? p.kind.slice(0, 32) : '';
    if (!/^[a-z][a-z0-9_-]*$/i.test(kind)) continue;
    const x = Number(p.x);
    const y = Number(p.y);
    const z = Number(p.z);
    const yaw = Number(p.yaw);
    const scale = Number(p.scale);
    if (![x, y, z, yaw, scale].every(Number.isFinite)) continue;
    if (Math.abs(x) > 2200 || Math.abs(z) > 2200 || y < -100 || y > 900) continue;
    if (scale < 0.05 || scale > 20) continue;
    // Footprint + height ship with the record so the collision bake does not
    // need the client's catalog: `tools/bake-props-obstacles.mjs` only reads
    // JSON. Bounded to keep a hostile payload from claiming a 40 km trunk.
    const h = Number.isFinite(Number(p.h)) ? Math.max(0.2, Math.min(120, Number(p.h))) : 0;
    const rad = Number.isFinite(Number(p.r)) ? Math.max(0.15, Math.min(60, Number(p.r))) : 0;
    out.push({
      id: out.length + 1,
      kind,
      x: +x.toFixed(3),
      y: +y.toFixed(3),
      z: +z.toFixed(3),
      yaw: +yaw.toFixed(4),
      scale: +scale.toFixed(3),
      h: +h.toFixed(2),
      r: +rad.toFixed(2),
    });
    if (out.length >= PROPS_MAX_ITEMS) break;
  }
  return out;
}

function damagePlayer(target, amount, attackerId) {
  if (target.dead) return;
  // Map-editor god mode (server-side): a client editing the world cannot be
  // killed from outside. Client-side immunity would be a lie — the editor
  // client would still see hp drop and the respawn would teleport the flying
  // camera's body across the map.
  if (target.gm) return;
  target.hp -= amount;
  target.lastHit = tick;
  broadcast({ t: 'hit', id: target.id, by: attackerId, hp: Math.max(0, Math.round(target.hp)) });
  if (target.hp <= 0) {
    target.hp = 0;
    target.dead = true;
    // P140: SECONDS -> ticks. The raw `tick + RESPAWN_SECONDS` respawned a body
    // in 2.5 TICKS (~83 ms), cutting the death animation off before it started.
    target.respawnAt = tick + RESPAWN_SECONDS * TICK_RATE;
    broadcast({ t: 'down', id: target.id, by: attackerId });
  }
}

/**
 * P223: a downed mob stays in the Map as a corpse for a few seconds so every
 * client sees the death pose. The ragdoll pass will replace that marker with a
 * physics body; the AI and wire format do not need to change for it.
 */
function damageEnemy(e, amount, attackerId, zone = 1) {
  if (e.dead) return;
  e.hp -= amount;
  // P399: a hit wakes the body up even if the shooter is outside the aggro
  // radius — a long-range kill that the mob ignored read as "bullets do nothing".
  e.aggroUntil = tick + Math.round(ENEMY_AGGRO_SECONDS * TICK_RATE);
  broadcast({ t: 'mobHit', id: e.id, by: attackerId, hp: Math.max(0, Math.round(e.hp)), k: zone === 0 ? 1 : 0, z: zone });
  if (e.hp <= 0) {
    e.hp = 0;
    e.dead = true;
    e.downAt = tick;
    e.vx = 0;
    e.vz = 0;
    broadcast({ t: 'mobDown', id: e.id, by: attackerId });
  }
}

/**
 * Ammo state goes to the OWNER only: nobody else can act on it, so putting two
 * numbers per player into the 30 Hz snapshot would be pure bandwidth. Every
 * message carries the whole state (mag, spare, reloading) so a dropped frame
 * cannot desync the HUD.
 */
function sendAmmo(entry) {
  const { ws, player } = entry;
  if (ws.readyState !== 1) return;
  const w = weaponOf(player.weapon);
  ws.send(
    JSON.stringify({
      t: 'ammo',
      a: player.ammo,
      r: player.reserve,
      rl: player.reloadUntil ? 1 : 0,
      d: w.reload,
      w: player.weapon,
      m: w.mag,
    }),
  );
}

/** Begin a reload unless it would do nothing. Safe to call every tick: the
 *  client sends "R held" as a level, not an edge, and this is the debounce. */
function startReload(entry) {
  const { player } = entry;
  // P171: a weapon swap owns the hands for its whole window — no reload can
  // start (or auto-start on an empty mag) until the new gun is up.
  if (player.dead || player.reloadUntil || (player.switchUntil || 0) > tick) return;
  const w = weaponOf(player.weapon);
  if (player.ammo >= w.mag || player.reserve <= 0) return;
  player.reloadUntil = tick + Math.max(1, Math.round(w.reload * TICK_RATE));
  sendAmmo(entry);
}

/** Swap the magazine. Called when the countdown reaches zero. */
function finishReload(entry) {
  const { player } = entry;
  const w = weaponOf(player.weapon);
  const take = Math.min(w.mag - player.ammo, player.reserve);
  player.ammo += take;
  player.reserve -= take;
  player.reloadUntil = 0;
  sendAmmo(entry);
}

/** Equip a new weapon: cancel any reload, swap to that weapon's OWN ammo pool.
 *  P153: each weapon remembers its own mag/reserve across swaps — switching
 *  away and back must NOT refill (that was a free-ammo exploit: dump 20 rounds,
 *  flick 3 → 1, return to a full mag). A weapon never drawn yet starts full. */
function switchWeapon(entry, type) {
  const { player } = entry;
  if (player.dead || !WEAPONS[type] || player.weapon === type) return;
  // P171: one swap at a time. The client ignores requests inside its own
  // window too, so this only stops a hostile/greedy client from stacking them.
  if ((player.switchUntil || 0) > tick) return;
  // Stash the outgoing weapon's counts before they are overwritten.
  player.pools[player.weapon] = { ammo: player.ammo, reserve: player.reserve };
  player.weapon = type;
  player.reloadUntil = 0;
  player.burst = 0;
  player.spread = newSpreadState(); // P332: a fresh gun is a fresh burst
  // The animated swap owns the hands for SWITCH_SECONDS: fire, reload and ADS
  // are refused until it expires (the client gates the identical window, so a
  // predicted round can never be one the authority drops). The weapon TYPE flips
  // immediately — the animation only decides when the gun appears.
  player.switchUntil = tick + Math.max(1, Math.round(SWITCH_SECONDS * TICK_RATE));
  const w = weaponOf(type);
  const saved = player.pools[type];
  player.ammo = saved ? Math.min(saved.ammo, w.mag) : w.mag;
  player.reserve = saved ? saved.reserve : w.reserve;
  // P274: `lastFire` is stamped in SIMTIME seconds (see the trigger block) —
  // never `tick / TICK_RATE`. Since P262 the authority advances `simTime` by the
  // MEASURED interval and `tick` by one per tick, so the two clocks drift: on a
  // server that has been up a few hours `tick / TICK_RATE` was 247 s AHEAD of
  // simTime. Stamping lastFire from it put the cooldown gate into the FUTURE, so
  // for the next ~4 minutes every shot was silently held (`simTime - lastFire`
  // negative), while the client kept predicting muzzle flash, recoil and sound.
  // The player reads exactly that as "my shots do no damage".
  player.lastFire = simTime - w.cooldown; // no free shot on swap

  broadcast({ t: 'weapon', id: player.id, w: type });
  sendAmmo(entry);
}

/**
 * P409: wake every body inside this weapon's audible radius. A gunshot is a
 * DIFFERENT stimulus from a hit: `damageEnemy` only wakes the body it struck,
 * here the whole neighbourhood learns where the shooter is. The leash override
 * is kept separate (`hearUntil` / `hearTo`) so a body that later gets hit by a
 * different player cannot silently switch targets mid-chase.
 */
function alertByGunshot(player) {
  const r2 = hearingRange(player.weapon) ** 2;
  const until = tick + Math.round(hearingHold * TICK_RATE);
  let heard = 0;
  for (const e of enemies.values()) {
    if (e.dead) continue;
    const dx = e.x - player.x;
    const dz = e.z - player.z;
    if (dx * dx + dz * dz > r2) continue;
    e.hearUntil = until;
    e.hearTo = player;
    heard++;
  }
  return heard;
}

/**
 * Fire one volley for `player`.
 *
 * `volleySeed` (P437) is the spread seed the client already rolled its local
 * tracer with. Given it, the authority draws the pellet offsets from that exact
 * number, so the streak on screen and the round that deals damage are one and
 * the same flight. Without it (old clients, probes, a report whose seed was
 * dropped) it falls back to the old per-round-timestamp seed — the pattern then
 * differs between the two ends by up to the full cone, which is the bug this
 * parameter exists to close.
 */
function fire(player, volleySeed = null) {
  shots++;
  alertByGunshot(player);
  targets.length = 0;
  for (const { player: other } of players.values()) {
    if (other.id !== player.id) targets.push(other);
  }
  // P223: mobs are valid ballistic targets too. They carry the same
  // {id,x,y,z,dead} shape `castSegment` needs, in a disjoint id space.
  for (const e of enemies.values()) if (!e.dead) targets.push(e);

  // The crosshair decides where the round is pointed, the rifle decides where it
  // starts. P218: the rifle's start is the client's live muzzle crown, not the
  // skeleton-free fixed offset — that point used to sit 26-37 cm beside the gun
  // on screen. Everything after launch is a projectile: see `stepRounds`.
  const sightBoom = player.topDown && !player.aiming
    ? CURSOR_SIGHT_BOOM
    : player.aiming ? ADS_BOOM : CAMERA_DISTANCE;
  const view = viewPoint(
    player.x,
    player.y,
    player.z,
    // P213h: no rotational climb — the kick is a purely positional (visual)
    // shove on the client, so the authority fires from the bare aim.
    player.yaw,
    player.pitch || 0,
    // P401: the cursor-solved view aims from the shoulder. The third-person boom
    // is a fiction there (its camera sits inside the slope behind the body at the
    // 30–45° depression a cursor aim produces), and it turned the convergence
    // point into nearby terrain, so every point-blank shot missed. ADS inside the
    // cursor view morphs into the real third-person boom, so it keeps ADS_BOOM.
    sightBoom,
    targets,
    shotOut,
  );
  aimPoint(view, aimScratch);
  muzzlePoint(player.x, player.y, player.z, player.yaw, muzzleOut);
  // P218: use the reported crown when it is plausible for this body. A stale
  // packet from before a respawn, a bad frame, or a hostile client all fail the
  // drift check and fall back to the fixed (panel-tuned) offset.
  const live = player.muzzleWorld;
  if (Array.isArray(live) && live.length === 3
    && live.every(Number.isFinite)
    && Math.hypot(live[0] - muzzleOut[0], live[1] - muzzleOut[1], live[2] - muzzleOut[2]) <= MAX_MUZZLE_DRIFT) {
    muzzleOut[0] = live[0];
    muzzleOut[1] = live[1];
    muzzleOut[2] = live[2];
  }

  let dx = aimScratch[0] - muzzleOut[0];
  let dy = aimScratch[1] - muzzleOut[1];
  let dz = aimScratch[2] - muzzleOut[2];
  let len = Math.hypot(dx, dy, dz) || 1;
  // P401: a hugging body sits LEVEL WITH OR BEHIND the crown (measured: the
  // chest 1.3 m behind the launch axis), so a point-blank round left away from
  // the reticle — "the crosshair is locked but every shot misses". In the cursor
  // view the shoulder is the only honest origin at ANY range, because that is
  // where the client's `aimAt` solved yaw/pitch; from the crown the round runs
  // down a parallel line and misses by ~0.5 m at contact range. The client
  // applies the identical rule (TerrafrontGame.launchLocalRound).
  if ((player.topDown && !player.aiming) || len < CLOSE_LAUNCH_DIST) {
    shoulderPoint(player.x, player.y, player.z, player.yaw, shoulderOut);
    muzzleOut[0] = shoulderOut[0];
    muzzleOut[1] = shoulderOut[1];
    muzzleOut[2] = shoulderOut[2];
    dx = aimScratch[0] - muzzleOut[0];
    dy = aimScratch[1] - muzzleOut[1];
    dz = aimScratch[2] - muzzleOut[2];
    len = Math.hypot(dx, dy, dz) || 1;
  }
  dx /= len;
  dy /= len;
  dz /= len;


  const w = weaponOf(player.weapon);
  // Tracer mix, NATO style: every 5th round glows, and the last three of the
  // magazine all burn — the classic low-ammo warning. The server decides so
  // every client renders the same rounds as tracers (clients only replay
  // ballistics; they cannot know each other's magazine state). `player.ammo`
  // was already decremented by the caller, so the shot being fired is round
  // `w.mag - player.ammo` (1-based) of the magazine.
  const shotNumber = w.mag - player.ammo;
  // Tracer mix (per SHELL for multi-pellet weapons — P150m2 made that
  // explicit: a glowing shell has ALL its pellets glow via `ds`, but a
  // non-mix shell stays dark, one dark volley reads correctly as ball ammo).
  // P154, 2026-11-28: rifles run the NATO mix brightened one notch (every
  // 4th round instead of every 5th, the last three of the magazine still all
  // burn). Buckshot keeps no NATO discipline — real shells rarely carry
  // tracers, so the game spreads an even third of the shells glowing instead
  // of borrowing the magazine-end warning that only means something in a
  // box-fed rifle.
  const pellets = w.pellets || 1;
  const tracer = pellets > 1
    ? shotNumber % 3 === 0
    : shotNumber % 4 === 0 || shotNumber > w.mag - 3;
  // The cone the client draws is the cone the authority fires: same weapon,
  // position (speed/ADS), quick-fire count, crosshair range and breathing phase.
  // Speed and drag are the cartridge's own, not a global constant.
  const scope = {
    aiming: player.aiming,
    // P436: the MK14 scope's accuracy gains ride the input uplink — the same
    // flag the client's reticle and predicted rounds use.
    scoped: player.scoped === true,
    speed: Math.hypot(player.vx, player.vz),
    burst: player.burst || 0,
    // P332: the saturation curve value at this instant (the shot is laid out
    // with it; `noteShot` records the round afterwards).
    spreadMoa: spreadMoaAt(player.spread, player.weapon, simTime),
    distance: view.dist,
    breath: breathFactor(player.id),
    // P319: which round of the magazine this is — the serpentine path is keyed
    // on it so the authority and the client draw the SAME "之" (the random seed
    // still differs per side; the pattern does not).
    shot: shotNumber,
  };
  // P275: hold the volley's FIRST round in a local, not `rounds[firstRound]`.
  // The MAX_ROUNDS trim below splices from the front, which shifts every index;
  // at the cap `rounds[firstRound]` is `undefined`, and `head.id` then threw
  // inside the tick loop — an uncaught exception with the whole room attached.
  let headRound = null;
  let headX = dx, headY = dy, headZ = dz;
  // P314g: the reticle circle is a promise about WHERE THE ROUNDS LAND, so the
  // spread is laid out in the TARGET PLANE at the traced range (metres), and
  // each pellet's barrel direction is solved through gravity + drag back to
  // that point. Pointing the barrel with an angular jitter, as before, let the
  // arc fall below the circle: at 500 m the drop is ~2.7 m, eight times the
  // whole circle. Now the pattern is centred on the crosshair by construction.
  const aimDist = Math.hypot(
    aimScratch[0] - muzzleOut[0],
    aimScratch[1] - muzzleOut[1],
    aimScratch[2] - muzzleOut[2],
  );
  const dirOut = [0, 0, 0];
  // P324: the barrel only compensates for the weapon's zero range; beyond it the
  // group rides the zero line and the player must hold over.
  const liftDist = zeroedAimPoint(
    muzzleOut[0], muzzleOut[1], muzzleOut[2],
    aimScratch[0], aimScratch[1], aimScratch[2],
    zeroRange(player.weapon), zeroAimScratch,
  );
  // P317: the reticle's bottom vertex sits on the aim point, so the pattern is
  // lifted one radius up — same value the client draws with. All rounds then
  // land between the aim point and the top of the circle.
  const lift = spreadRadius(w, scope);
  // P150m: every pellet's launched direction goes on the wire so remote
  // clients can fan the tracer volley out exactly where the authority flies.
  const pelletDirs = [];
  for (let p = 0; p < pellets; p++) {
    // Build the jitter in the plane PERPENDICULAR to the barrel: a world-fixed
    // offset put half the spread along the flight line and collapsed the
    // impact pattern into a line (P138). P162: `pellet` tells spreadAngles
    // which pellet of the shell this is, so every pellet shares ONE aim-error
    // centre (from the shot seed) under its own fixed barrel cone.
    scope.pellet = p;
    // P437: same seed the client used → same draw. The client's formula is
    // `seed + p * PELLET_SEED_STEP` (a shotgun's per-pellet cone still recovers
    // the shared volley seed inside `spreadAngles`).
    const seed = volleySeed === null
      ? player.lastFire * 1000 + p * PELLET_SEED_STEP + roundId
      : volleySeed + p * PELLET_SEED_STEP;
    const [sx, sy, sz] = spreadOffset(player.weapon, seed, scope, [dx, dy, dz], lift);
    // angular jitter × range = lateral offset in the target plane (metres)
    solveLaunchDir(
      muzzleOut[0], muzzleOut[1], muzzleOut[2],
      zeroAimScratch[0] + sx * liftDist,
      zeroAimScratch[1] + sy * liftDist,
      zeroAimScratch[2] + sz * liftDist,
      w.speed, w.drag, dirOut,
    );
    const pdx = dirOut[0];
    const pdy = dirOut[1];
    const pdz = dirOut[2];
    if (p === 0) { headX = pdx; headY = pdy; headZ = pdz; }
    pelletDirs.push([+pdx.toFixed(5), +pdy.toFixed(5), +pdz.toFixed(5)]);
    const rid = roundId++;
    const round = {
      id: rid,
      owner: player.id,
      x: muzzleOut[0],
      y: muzzleOut[1],
      z: muzzleOut[2],
      vx: pdx * w.speed,
      vy: pdy * w.speed,
      vz: pdz * w.speed,
      drag: w.drag,
      // P368/P369: the gun's own ±roll, deterministic on the round id (see
      // rollDamage), plus the cartridge's penetration budget — how many EXTRA
      // bodies it carries through and what each one costs.
      damage: rollDamage(w.damage, rid, w.damageSpread),
      pierce: w.pierce ?? 0,
      pierceFalloff: w.pierceFalloff ?? 1,
      weapon: player.weapon,
      born: tick,
      target0: view.target,
      head0: view.head ? 1 : 0,
    };
    if (p === 0) headRound = round;
    rounds.push(round);
  }
  if (rounds.length > MAX_ROUNDS) rounds.splice(0, rounds.length - MAX_ROUNDS);
  // `pellets >= 1` always, so this only guards a future edit that stops pushing.
  if (!headRound) return;

  // Launch event only. Clients replay the same integration from their own hand
  // bone, so no position stream is needed for anyone to see the round fly.
  const head = headRound;
  broadcast({
    t: 'shot',
    id: player.id,
    b: head.id,
    o: [+head.x.toFixed(2), +head.y.toFixed(2), +head.z.toFixed(2)],
    // P138: the wire carries the ACTUAL launched direction (with jitter), not
    // the bare centre line. Remote tracers must fan out exactly where the
    // authoritative rounds fly, or the dust lands away from the streak.
    d: [+headX.toFixed(5), +headY.toFixed(5), +headZ.toFixed(5)],
    s: w.speed,
    k: w.drag,
    w: player.weapon,
    n: pellets,
    g: tracer ? 1 : 0,
    // P150m: per-pellet directions for multi-pellet weapons (head is ds[0],
    // identical to `d`); slugs/ rifles omit it and keep the old shape.
    ...(pellets > 1 ? { ds: pelletDirs } : {}),
  });
}

/**
 * Integrate every round in flight and resolve what it hits.
 *
 * Runs after the players moved, so a body is swept from where it stood at the
 * start of the tick to where it stands now — that is the whole point of doing
 * this per tick instead of as a ray.
 */
/** Bodies this round has already damaged — it cannot catch them twice. */
const pierceIgnore = new Set();
/** Impacts of one round this tick, in travel order. */
const pierceHits = [];

/**
 * P368: resolve one round for this tick, following it THROUGH bodies while the
 * cartridge still has penetration left.
 *
 * `round.pierce` counts EXTRA bodies beyond the first, `round.pierceFalloff` is
 * the multiplier each one costs (`0.65^depth` on the rolled damage). Only flesh
 * is penetrated: terrain, trunks and rocks stop the round dead, exactly as
 * before — a bullet that punched through a tree would make the whole
 * `rayObstacles` cover model a lie.
 *
 * Returns false while the round is still in the air (nothing inside this
 * tick's segment), true once it is spent. `pierceHits` is filled either way.
 */
function resolveRound(round, dt, targets) {
  const ox = round.x;
  const oy = round.y;
  const oz = round.z;
  stepBallistics(round, dt);
  pierceHits.length = 0;
  pierceIgnore.clear();
  let sx = ox;
  let sy = oy;
  let sz = oz;
  let depth = 0;
  const budget = Math.max(0, round.pierce | 0);
  for (;;) {
    const hit = castSegment(sx, sy, sz, round.x, round.y, round.z, targets, shotOut, dt, 2, 0, 0, pierceIgnore);
    if (hit < 0) return depth > 0; // still flying (or the tail of a pierce run is clear)
    // The reticle wins on a body it was covering at launch — same rule the
    // single-hit version applied (`stepRound`).
    if (shotOut.target !== 0 && shotOut.target === round.target0) shotOut.head = round.head0 === 1;
    if (shotOut.target === 0) {
      // Terrain / trunk / rock / end of range: the round ends here.
      pierceHits.push({
        target: 0, head: false, zone: 1, mult: 1, kind: shotOut.kind, depth,
        x: shotOut.x, y: shotOut.y, z: shotOut.z,
        nx: shotOut.nx, ny: shotOut.ny, nz: shotOut.nz,
      });
      return true;
    }
    pierceHits.push({
      target: shotOut.target, head: shotOut.head, zone: shotOut.zone, mult: shotOut.mult, kind: 1, depth,
      x: shotOut.x, y: shotOut.y, z: shotOut.z,
      nx: 0, ny: 0, nz: 0,
    });
    if (depth >= budget) return true; // out of penetration: it stops in this body
    pierceIgnore.add(shotOut.target);
    depth++;
    // Resume a hair past the entry point, still aiming at the END of this
    // tick's travel: the round has already covered the first part of it.
    const dx = round.x - sx;
    const dy = round.y - sy;
    const dz = round.z - sz;
    const len = Math.hypot(dx, dy, dz) || 1;
    const bump = Math.min(0.05, len * 0.5);
    sx = shotOut.x + (dx / len) * bump;
    sy = shotOut.y + (dy / len) * bump;
    sz = shotOut.z + (dz / len) * bump;
  }
}

function stepRounds(dt) {
  for (let i = rounds.length - 1; i >= 0; i--) {
    const round = rounds[i];
    roundTargets.length = 0;
    for (const { player } of players.values()) {
      if (player.id !== round.owner && !player.dead) roundTargets.push(player);
    }
    for (const e of enemies.values()) if (!e.dead) roundTargets.push(e);

    if (!resolveRound(round, dt, roundTargets)) {
      if (tick - round.born > BULLET_FLIGHT * TICK_RATE) rounds.splice(i, 1);
      continue;
    }

    const falloff = round.pierceFalloff ?? 1;
    for (let h = 0; h < pierceHits.length; h++) {
      const hitInfo = pierceHits[h];
      if (hitInfo.target) {
        const victim = players.get(hitInfo.target)?.player;
        const mob = enemies.get(hitInfo.target);
        if (victim || mob) {
          hitsLanded++;
          if (hitInfo.head) headshots++;
          // P362: players keep the old head multiplier; mobs use their own
          // per-body-part table from castSegment. Applying HEAD_MULT here as
          // well would double-count a zombie headshot.
          // P368: each body past the first costs `falloff` of the damage.
          const base = (round.damage ?? BULLET_DAMAGE) * Math.pow(falloff, hitInfo.depth);
          if (victim) damagePlayer(victim, base * (hitInfo.head ? HEAD_MULT : 1), round.owner);
          else damageEnemy(mob, base * hitInfo.mult, round.owner, hitInfo.zone);
        }
      }
      broadcast({
        t: 'impact',
        b: round.id,
        o: [+hitInfo.x.toFixed(2), +hitInfo.y.toFixed(2), +hitInfo.z.toFixed(2)],
        // `t` is the WIRE MESSAGE TYPE for every other packet; a second `t` key
        // here silently overwrote 'impact' with the victim id, so the client's
        // switch never dispatched this message at all. Rename the payload field.
        v: hitInfo.target,
        k: hitInfo.head ? 1 : 0,
        // P142: surface kind (2 trunk, 3 rock) + surface normal, so every client
        // can stamp a bullet-hole decal flat on the bark/stone. 0 = terrain.
        s: hitInfo.kind === 2 || hitInfo.kind === 3 ? hitInfo.kind : 0,
        n: hitInfo.kind >= 2
          ? [+hitInfo.nx.toFixed(3), +hitInfo.ny.toFixed(3), +hitInfo.nz.toFixed(3)]
          : undefined,
      });
    }
    rounds.splice(i, 1);
  }
}

/** dt: MEASURED tick interval in seconds (clamped 20–50 ms) — P262. A constant
 *  1/30 s against jittering real intervals left a ±6 % speed ripple on the
 *  truth timeline that client-side correction low-passes kept smoothing after. */
function simulate(dt) {
  simTime += dt;
  tick++;

  // P275: evict seats whose peer stopped answering BEFORE this tick's AI and
  // spawn picker read the roster — otherwise a ghost is chosen as the nearest
  // target for a whole extra interval.
  if (tick % Math.round(HEARTBEAT_SECONDS * TICK_RATE) === 0) sweepSeats();

  // One authority for the sky. 0.5 s between broadcasts is plenty: the client
  // advances locally at the same rate and only needs a periodic correction.
  timeState.hours = advanceHours(timeState.hours, dt, timeState.speed);
  if (tick % 15 === 0) broadcastTime();

  for (const entry of players.values()) {
    const { player, input } = entry;
    if (player.dead) {
      if (tick >= player.respawnAt) {
        const [sx, sz] = spawnPoint();
        player.x = sx;
        player.z = sz;
        player.y = terrainHeight(sx, sz);
        player.vx = 0;
        player.vz = 0;
        player.hp = MAX_HP;
        player.dead = false;
        // A fresh life starts with a full loadout, so running dry is a
        // consequence inside one engagement rather than a permanent handicap.
        // P153: that includes every per-weapon ammo pool — a new life resets
        // the whole loadout, not just the gun in hand.
        {
          const rw = weaponOf(player.weapon);
          player.ammo = rw.mag;
          player.reserve = rw.reserve;
          player.pools = {};
        }
        player.reloadUntil = 0;
        player.switchUntil = 0;
        player.lastFire = 0;
        player.burst = 0;
        player.spread = newSpreadState(); // P332
        player.firePrev = false;
        // A dead body's queued shot reports are stale: drop them.
        input.shotQueue = 0;
        input.seeds.length = 0;
        // P218: a muzzle reported at the old spawn must not seed the new life.
        player.muzzleWorld = null;
        broadcast({ t: 'spawn', id: player.id, x: sx, y: player.y, z: sz });
        sendAmmo(entry);
      }
      continue;
    }

    // P332: the burst clock (doc §3: quiet for `delay`, then `rate` MOA/s back
    // toward Base, round count forgotten after `reset`). Same maths as the
    // client's `stepSpread`, so the cone the shooter sees is the cone the
    // authority fires. `burst` stays as a mirror of the round count.
    stepSpread(player.spread, player.weapon, simTime);
    player.burst = player.spread.shots;
    // P171: the animated swap gate expires on the tick it was set for.
    if (player.switchUntil && tick >= player.switchUntil) player.switchUntil = 0;
    // REWARD-style run-and-gun: movement and fire are independent now.
    player.aiming = !!input.aiming && !player.dead && !player.switchUntil;
    // P436: inside the MK14 scope — `dispersion()` halves hold/breath/move/
    // bloom on this flag, so the authority fires what the reticle promises.
    // Clamped to a boolean; a hostile payload cannot exaggerate it.
    player.scoped = input.scoped === true && !player.dead;
    // P406: the shooter's "crosshair on a body" pose. Visual only (see
    // handlePacket); the snapshot carries it so remotes play the same aim clip.
    player.aimPose = !!input.aimPose && !player.dead && !player.switchUntil;
    // P403: the upper-body pitch layer is gated to "weapon up" — aiming or the
    // trigger held (plus a short tail so tap-fire does not flip the spine
    // between rounds). Remotes read this through `pitchFollow` in the snapshot,
    // so the authority must latch the same window the client uses locally.
    if (input.fire && !player.dead) {
      player.pitchFollowUntil = tick + Math.round(PITCH_FOLLOW_HOLD * TICK_RATE);
    }
    // P401: the client's aim is solved from a cursor (top-down). fire() uses
    // this to start the sight line at the shoulder instead of the boom camera.
    player.topDown = !!input.td && !player.dead;
    // P218: last validated packet wins; fire() applies the drift gate against
    // the body's CURRENT position, so a lagged packet cannot teleport a round.
    player.muzzleWorld = input.muzzle;
    const fireInput = passInput(player, input);
    // P391: zombies are solid. The list is the previous tick's near tier, i.e.
    // exactly the bodies the player is about to walk into.
    stepPlayer(player, fireInput, dt,
      blockersNear(player.x, player.z, playerBlockers));

    // Reload bookkeeping runs before the trigger (P141): a manual R must
    // interrupt fire on the same tick instead of spending one more round. The
    // empty-mag auto path is safe here because the CLIENT only latches the
    // auto-reload after an `ammo` message confirmed the mag is empty — the old
    // predicted-mag latch arrived one tick before the authority discharged the
    // last round, `startReload` ran with ammo=1, the trigger branch was masked
    // by `reloadUntil`, the bullet was never fired and the HUD read 1 through
    // the whole reload. Server + client halves ship together.
    if (player.reloadUntil) {
      if (tick >= player.reloadUntil) finishReload(entry);
    } else if (input.reload) {
      startReload(entry);
    }

    // Run-and-gun: no stationary gate. Cooldown/mag come from the loadout.
    // P256: shots are EVENT-driven now. The client's predicted shots arrive as
    // a queue; each tick accepts at most one round, validated against the
    // authority's own cooldown, ammo and gates. A cooldown that is not yet
    // elapsed HOLDS the report (client interval is tick-quantized to be >= the
    // raw cooldown, so it is accepted within 1-2 ticks) instead of dropping
    // it — dropping is what made rapid taps lose rounds. Reports arriving
    // during a reload/swap gate are stale (the client predicts those gates
    // too, so this is only the <= 33 ms in-flight race): drop them and let
    // the ammo packet pull the client back onto authority truth.
    const w = weaponOf(player.weapon);
    if (input.shotQueue > 0) {
      if (player.reloadUntil || player.switchUntil || input.elevBlocked) {
        input.shotQueue = 0;
        input.seeds.length = 0;
        sendAmmo(entry);
      } else if (simTime - player.lastFire >= w.cooldown) {
        input.shotQueue--;
        if (player.ammo <= 0) {
          startReload(entry);
        } else {
          player.lastFire = simTime;
          player.ammo--;
          // P437: the client's seed for THIS round, if it reported one. Both
          // ends then draw the spread from the same number and the tracer the
          // player is watching is the same round the authority resolves.
          const volleySeed = input.seeds.length ? input.seeds.shift() : null;
          // P331/P332: fire FIRST, then record the round. Incrementing before
          // `fire()` charged the first round of every burst for a shot it had
          // not fired, so the authority's cone was one shot wider than the
          // circle the player aimed with.
          fire(player, volleySeed);
          noteShot(player.spread, player.weapon, simTime);
          player.burst = player.spread.shots;
          sendAmmo(entry);
          // P417 (owner: "武器弹量到0的时候好像不会自动换弹"): an empty mag
          // reloads ITSELF, on the authority, on the tick the last round left.
          // Until now the only auto paths were "queue another shot while empty"
          // and the client's `fire && magServer<=0` level — so emptying the mag
          // and letting go of the trigger left the gun dead until the player
          // pressed R. `startReload` refuses itself when the reserve is dry (and
          // during a swap), so this cannot mint ammo or fight the swap window.
          if (player.ammo <= 0) startReload(entry);
        }
      }
    }

    if (player.hp < MAX_HP && tick - player.lastHit > REGEN_DELAY * TICK_RATE) {
      player.hp = Math.min(MAX_HP, player.hp + REGEN_RATE * dt);
    }
  }

  simulateEnemies(dt);

  // After the move, so each body is swept along the path it just walked.
  stepRounds(dt);
}

/**
 * P365: is the map editor currently holding the world?
 *
 * The flag lives on the player, not on a module-level counter: a player object
 * dies with its socket (`ws.on('close')`), so a browser that is closed while
 * still in the editor cannot leave the room frozen forever. That is the same
 * reason `gm` is stored per player.
 */
function isEditorFrozen() {
  for (const { player } of players.values()) if (player.editor) return true;
  return false;
}

/**
 * P382: authority-side animation clock. The client derives its clip/phase from
 * interpolated packets; the server cannot read that without trusting the
 * client. Instead we RECREATE the same choice from authority data we already
 * own (attackUntil, downAt, vx/vz) and sample the baked bone-socket table.
 * No new network fields, no cheating surface: `animOff` (24 floats per tier:
 * Tf + TfInv) is written here, every tick, on the server's own objects — the
 * exact moment `castSegment` reads it.
 *
 * Frame timing mirrors enemyFleet.writeSlot: idle/walk phase is seeded from
 * the id hash on clip change and advances at the movement rate; attack plays
 * from the authority lock window; death starts at downAt.
 */
/** Per-mob motion indices, cached on the entity: `enemyMotion` is 5 hashes and
 *  this runs 30 times a second for up to 1024 bodies. Deriving it from the id
 *  is what lets the authority sample the SAME clip the client draws — the
 *  choice never goes on the wire. */
function motionOf(e) {
  if (!e.motionOf) e.motionOf = enemyMotion(e.id);
  return e.motionOf;
}

/** Reusable capsule scratch. These were dropped when `stepEnemyAnim` was
 *  rewritten to sample the per-mob motion pool and the tick started throwing
 *  `ReferenceError`, which kills the whole room tick (no movement AND no hit
 *  tests) — that is the "all zombies frozen" regression of P390. */
const animScratch = new Float32Array(hitCaps.caps * 6);

function stepEnemyAnim(e, dt) {
  const variant = enemyBodyIndex(e.kind);
  const m = motionOf(e);
  let clip;
  let t;
  if (e.dead) {
    clip = m.death;
    t = Math.max(0, (tick - e.downAt) / TICK_RATE);
  } else if (tick < e.attackUntil) {
    clip = m.attack;
    const len = clipSecondsOf(hitCaps, variant, clip);
    const lock = Math.max(1, e.attackTicks || Math.round(len * TICK_RATE));
    t = (1 - (e.attackUntil - tick) / lock) * len;
  } else {
    const evx = e.vx || 0;
    const evz = e.vz || 0;
    const speed = Math.sqrt(evx * evx + evz * evz);
    // P404: walk/stride is tier-resolved by `enemyMotion`; P405 adds the sprint
    // tier on top, keyed by the same threshold the client uses — a mob inside
    // `ENEMY_RUN_RANGE` steps at its drawn clip's own stride, which is what
    // pushes `speed` past `ENEMY_SPRINT_MIN` here.
    const moving = speed > ENEMY_MOVE_EPSILON;
    clip = moving ? (speed > ENEMY_SPRINT_MIN ? m.sprint : m.walk) : m.idle;
    if (moving) {
      // Must be the exact expression enemyFleet.writeSlot uses: measured ground
      // speed of THIS mob's clip, scaled by the body.
      const gs = groundSpeedOf(hitCaps, variant, clip);
      const target = gs > 1e-4 ? speed / (gs * (e.bodyScale || 1)) : 1;
      const goal = Math.min(3.2, Math.max(0.35, target));
      const prev = e.animRate === undefined ? 1 : e.animRate;
      e.animRate = prev + (goal - prev) * (1 - Math.exp(-dt * 8));
    } else {
      e.animRate = 1;
    }
    const len = clipSecondsOf(hitCaps, variant, clip);
    const seed = ((e.id * 37) % 97) / 97 * len;
    t = (e.animClip === clip ? e.animT : seed) + dt * e.animRate;
    // P412: wrap by this clip's length. A fixed 60 s wrap is not a multiple of
    // the clip length, so `floor(t * fps) % count` jumped a frame once a minute
    // and the hit capsules disagreed with the drawn pose.
    if (len > 0 && t > len * 4) t -= len * Math.floor(t / len);
  }
  e.animClip = clip;
  e.animT = t;
  sampleHitCaps(hitCaps, variant, clip, t, animScratch);
  if (!e.animOff) e.animOff = new Float32Array(hitCaps.caps * 6);
  e.animOff.set(animScratch);
}

/**
 * P360: a standing population over the whole play disc, simulated in three
 * distance tiers. Every decision is authority-side; clients interpolate the
 * snapshot. Corpses linger for the death pose until the ragdoll pass replaces
 * them (`mobDown` is that future hook).
 *
 * Why tiers instead of one flat loop: the far 60 % of a 1024-mob population can
 * never reach a player inside one tick's worth of interest, so running them at
 * 30 Hz buys nothing but CPU. Near bodies keep the full steering + separation +
 * obstacle pass; mid bodies keep collision but skip the neighbour scan; far
 * bodies just walk towards the nearest player and are re-synced at 4 Hz.
 */
function simulateEnemies(dt) {
  // P365: while anybody is in the map editor the whole population is held.
  // Freezing is room-wide because a per-client freeze cannot exist: mobs are
  // authority-owned, so "frozen for me" would just be an interpolator that
  // snaps back the moment the editor closes. Holding them is also the only way
  // the map stands still long enough to place something against it.
  if (isEditorFrozen()) {
    // A swing already in the air is DROPPED, not deferred: `pendingMobHits` is
    // drained by tick, so a hit scheduled before the freeze would otherwise
    // land on whoever is standing there after it ends.
    if (pendingMobHits.length) pendingMobHits.length = 0;
    return;
  }

  const livingPlayers = [];
  for (const { player } of players.values()) if (!player.dead) livingPlayers.push(player);

  // --- corpse ageing + ONE-TIME opening spawn --------------------------------
  // P409: corpses still fade, but nothing refills the disc afterwards. What
  // dies stays dead for the room; a wipe is permanent. That is what the owner
  // asked for — a finite horde you can actually clear, in the central band.
  for (const [id, e] of enemies) {
    if (e.dead && tick - e.downAt > ENEMY_CORPSE_SECONDS * TICK_RATE) enemies.delete(id);
  }
  if (livingPlayers.length && initialSpawned < ENEMY_MAX_TOTAL) {
    const room = Math.min(ENEMY_INITIAL_BATCH, ENEMY_MAX_TOTAL - initialSpawned);
    for (let i = 0; i < room; i++) {
      const spot = sampleEnemySpawn(livingPlayers, Math.random, ENEMY_INITIAL_INNER, ENEMY_INITIAL_OUTER);
      if (!spot) continue; // this draw failed the terrain/clearance filters; next tick retries
      const id = nextEnemyId++;
      const e = makeEnemy(id, spot[0], spot[1], tick);
      e.hitCaps = HIT_CAPS[enemyBodyIndex(e.kind)];
      enemies.set(id, e);
      initialSpawned++;
      // Spawn announcement is still useful: a client that receives it can show
      // the body immediately instead of waiting for the next snapshot row.
      broadcast({ t: 'mobSpawn', id, x: e.x, y: e.y, z: e.z });
    }
  }

  // --- tier split ------------------------------------------------------------
  enemiesNear.length = 0;
  enemiesMid.length = 0;
  enemiesFar.length = 0;
  for (const e of enemies.values()) {
    stepEnemyAnim(e, dt);
    if (e.dead) continue;
    let target = null;
    let best = Infinity;
    for (const p of livingPlayers) {
      // P412: plain sqrt, not Math.hypot. This runs enemies × players × 30 Hz
      // and hypot's overflow-safe scaling costs 3–5× for magnitudes that never
      // approach its limits.
      const ddx = p.x - e.x;
      const ddz = p.z - e.z;
      const d = Math.sqrt(ddx * ddx + ddz * ddz);
      if (d < best) { best = d; target = p; }
    }
    // P399: leash. Without this every body retargeted the nearest player at any
    // range, so the whole population ended up parked under whoever had been
    // online last. P409: a heard gunshot is an explicit override with its OWN
    // timer and its OWN target — the shooter, not merely the nearest player.
    const heard = tick < e.hearUntil && e.hearTo && !e.hearTo.dead;
    const chasing = heard || best < ENEMY_AGGRO_RADIUS || tick < e.aggroUntil;
    e.target = chasing ? (heard ? e.hearTo : target) : null;
    // Tiers still use the real distance: a far body keeps its 8-tick stride.
    e.targetDist = best;
    if (best < ENEMY_NEAR_RADIUS) enemiesNear.push(e);
    else if (best < ENEMY_MID_RADIUS) enemiesMid.push(e);
    else enemiesFar.push(e);
  }

  // --- near: full step every tick, with grid-based separation ----------------
  if (enemiesNear.length) {
    buildEnemyGrid(enemiesNear, enemyGrid);
    for (let i = 0; i < enemiesNear.length; i++) {
      const e = enemiesNear[i];
      // P362c/P367: a swinging body is planted for the whole clip. Frame-data
      // convention is that the wind-up LOCKS the facing — the body commits to
      // the direction it started in. This branch used to re-aim at the target
      // every tick, which made the claw track a strafing player like a homing
      // missile and removed the dodge window the delayed hit was built for.
      if (tick < e.attackUntil) {
        // P419: the swing no longer roots the body in place. Until the hit
        // frame it takes one committed step forward; after that it stays
        // planted for the follow-through/recovery. Same lock semantics as
        // before, just a lunge instead of a statue.
        if (tick < e.attackLungeUntil) lungeEnemy(e, e.target, dt);
        continue;
      }
      collectNeighbors(e, enemyGrid, enemyNeighbors);
      stepEnemy(e, e.target, enemyNeighbors, dt, true);
    }
  }

  // --- mid: every 3rd tick, collision but no separation ----------------------
  for (let i = 0; i < enemiesMid.length; i++) {
    const e = enemiesMid[i];
    if ((tick + e.phase) % ENEMY_MID_STRIDE !== 0) continue;
    stepEnemy(e, e.target, null, dt * ENEMY_MID_STRIDE, true);
  }

  // --- far: every 8th tick, steering only ------------------------------------
  for (let i = 0; i < enemiesFar.length; i++) {
    const e = enemiesFar[i];
    if ((tick + e.phase) % ENEMY_FAR_STRIDE !== 0) continue;
    stepEnemy(e, e.target, null, dt * ENEMY_FAR_STRIDE, false);
  }

  // --- land scheduled claws ---------------------------------------------------
  // P362d: damage arrives at the swing's hit frame, not when the wind-up starts.
  // The victim gate + concurrent tally used to run at wind-up time; they belong
  // here now, because this is the moment damage actually happens. A scheduled
  // hit is cancelled when the mob was shot mid-wind-up, or when its current
  // target is gone, dead, or left claw range during the swing — that dodge
  // window is the whole point of the delay.
  enemyAttackTally.clear();
  const hitGate = Math.round(ENEMY_HIT_INTERVAL * TICK_RATE);
  // P419: an entry now lives for `at..until`, not one tick. A scheduled swing
  // that misses on the contact frame keeps testing for ~4 ticks while the
  // claw is active; this is what turns "the player happened to be 2 cm outside
  // on tick N" into a hit. Hitting or expiring removes the entry, and the list
  // stays sorted because every new entry is appended with a larger `at`.
  let keptHits = 0;
  for (let i = 0; i < pendingMobHits.length; i++) {
    const h = pendingMobHits[i];
    if (h.at > tick) {
      pendingMobHits[keptHits++] = h;
      continue;
    }
    const mob = enemies.get(h.mobId);
    if (!mob || mob.dead) continue;
    // Current nearest player, refreshed every tick by the tier split — whoever
    // the swinging body is actually facing when the claw connects. A player who
    // walks INTO a swing takes it; one who dashes out of range during the
    // wind-up does not.
    const victim = mob.target;
    if (!victim || victim.dead) continue;
    // P391: the contact test now runs against the PLAYER'S HIT CAPSULE instead
    // of a point. Two things change and both are the point of the change:
    //   - horizontal: a surface distance (the body has a radius), so the authored
    //     centre range still means what it did at P390;
    //   - vertical: the claw's actual contact height must fall inside the body,
    //     which stops a mob under a 1.5 m ledge from clawing someone standing on
    //     top of it — the old `|dy| < ENEMY_ATTACK_HEIGHT` allowed exactly that.
    if (!clawConnects(mob, victim, ENEMY_CLAW_REACH)) {
      if (tick < h.until) pendingMobHits[keptHits++] = h;
      continue;
    }
    if (tick - (victim.lastMobHit ?? -999) < hitGate) {
      if (tick < h.until) pendingMobHits[keptHits++] = h;
      continue;
    }
    const n = enemyAttackTally.get(victim.id) || 0;
    if (n >= ENEMY_ATTACK_CONCURRENT) {
      if (tick < h.until) pendingMobHits[keptHits++] = h;
      continue;
    }
    enemyAttackTally.set(victim.id, n + 1);
    victim.lastMobHit = tick;
    damagePlayer(victim, ENEMY_ATTACK_DAMAGE, mob.id);
  }
  pendingMobHits.length = keptHits;

  // --- claws: near tier only -------------------------------------------------
  // P362d: triggering a swing only locks the body, plays the animation and
  // schedules the damage for ENEMY_ATTACK_HIT_FRAME seconds out. One pending
  // hit per mob: the nextAttack gate cannot fire again before it lands.
  for (let i = 0; i < enemiesNear.length; i++) {
    const e = enemiesNear[i];
    const target = e.target;
    // P275: the height gate is not decoration — `best` is planar, and mobs are
    // pinned to the terrain, so without it a mob under a ledge or across a
    // river bank damages a player standing 10 m above the only place its arms
    // could reach.
    if (!target || e.targetDist > ENEMY_ATTACK_RANGE
      || Math.abs(target.y - e.y) > ENEMY_ATTACK_HEIGHT
      || tick < e.nextAttack) continue;
    // P362c/P367: startup -> active -> recovery, the frame-data timeline every
    // action game uses. `attackUntil` is the clip (startup + active + the
    // in-clip recovery); the extra ENEMY_ATTACK_RECOVERY gap on top is the
    // punish window, and the id-derived jitter keeps a batched crowd from
    // pulsing in lockstep.
    // Facing is committed HERE, once, at wind-up (see the near-tier loop).
    e.yaw = Math.atan2(-(target.x - e.x), -(target.z - e.z));
    // P390: the lock window is THIS mob's own attack clip, because the pool
    // holds three swings of different lengths (1.8 / 2.5 / 3.4 s). The hit frame
    // stays a FRACTION of the clip, so the claw still lands on the animation's
    // contact frame whatever swing was drawn.
    const atkTicks = Math.max(1, Math.round(
      clipSecondsOf(hitCaps, enemyBodyIndex(e.kind), motionOf(e).attack) * TICK_RATE));
    e.attackTicks = atkTicks;
    e.attackUntil = tick + atkTicks;
    // P419: freeze the lunge direction with the yaw, and stop lunging at the
    // contact frame. A body that steps in AFTER the claw has passed would hit
    // with its chest, not its hand.
    const adx = target.x - e.x;
    const adz = target.z - e.z;
    const ad = Math.hypot(adx, adz) || 1;
    const hitTick = tick + Math.max(1, Math.round(atkTicks * ENEMY_ATTACK_HIT_FRACTION));
    e.attackLungeX = adx / ad;
    e.attackLungeZ = adz / ad;
    e.attackLunged = 0;
    e.attackLungeUntil = hitTick;
    const jitter = ((e.id * 37) % 97) / 97 * ENEMY_ATTACK_JITTER;
    e.nextAttack = Math.max(
      tick + Math.round(ENEMY_ATTACK_COOLDOWN * TICK_RATE),
      e.attackUntil + Math.round((ENEMY_ATTACK_RECOVERY + jitter) * TICK_RATE),
    );
    // P367: monotonic id so the client can drop a duplicate / reordered packet
    // instead of restarting the clip it is already playing.
    broadcast({ t: 'mobAttack', id: e.id, by: target.id, s: ++mobAttackSeq });
    pendingMobHits.push({
      at: hitTick,
      // P419: active frames. Expiring after the grace window keeps the queue
      // bounded and stops a stale swing from hitting a late walk-in.
      until: hitTick + Math.max(1, Math.round(ENEMY_ATTACK_HIT_GRACE * TICK_RATE)),
      mobId: e.id,
    });
  }
}

const handler = async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/api/gpu') {
      // The client tells the server why it landed on WebGL2, so the reason can be
      // read from /health without asking anyone to copy a console line.
      if (req.method === 'POST') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        try {
          lastGpu = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          lastGpu = { note: 'unparsable report' };
        }
        res.writeHead(204).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(lastGpu));
      return;
    }
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          players: players.size,
          tick,
          shots,
          hits: hitsLanded,
          headshots,
          rounds: rounds.length,
          gpu: lastGpu,
          dayNight: { ...timeState },
          // P336: the aim window the authority validates `elevBlocked` against.
          // Probes compare it with the F1 rows to prove a slider reached here.
          elev: {
            up: +((elevationLimitRad() * 180) / Math.PI).toFixed(1),
            down: +((depressionLimitRad() * 180) / Math.PI).toFixed(1),
          },
          // P330: the spread ladder the AUTHORITY is firing with. `dispersion()`
          // runs on both ends, so a probe can compare this echo with the client's
          // F1 panel and prove a slider actually reached the hit calc instead of
          // just redrawing the reticle.
          spreadMoa: Object.fromEntries(WEAPON_ORDER.map((w) => [w, {
            base: +baseMoa(w).toFixed(2),
            max: +maxMoa(w).toFixed(2),
            n95: +n95Of(w).toFixed(2),
            delay: +recoveryDelayOf(w).toFixed(3),
            rate: +recoveryRateOf(w).toFixed(1),
            reset: +resetWindowOf(w).toFixed(3),
            cone: +coneMoa(w).toFixed(2),
            // The curve at a few burst lengths, so a probe can reconcile the two
            // ends without re-implementing the formula.
            s1: +curveMoa(w, 1).toFixed(2),
            s5: +curveMoa(w, 5).toFixed(2),
            s8: +curveMoa(w, 8).toFixed(2),
          }])),
          roster: [...players.values()].map(({ player, input }) => ({
            id: player.id,
            pos: [player.x.toFixed(2), player.y.toFixed(2), player.z.toFixed(2)],
            vel: [player.vx.toFixed(2), player.vz.toFixed(2)],
            hp: Math.round(player.hp),
            dead: player.dead,
            weapon: player.weapon,
            lastFire: +player.lastFire.toFixed(2),
            ammo: player.ammo,
            reserve: player.reserve,
            reloading: player.reloadUntil ? 1 : 0,
            input: { mx: input.mx, mz: input.mz, fire: input.fire, reload: input.reload, pitch: input.pitch },
          })),
        }),
      );
      return;
    }

    if (url.pathname === '/tp') {
      // Dev helper: /tp?id=2&x=10&z=-4 puts a player somewhere (tests, screenshots).
      const entry = players.get(Number(url.searchParams.get('id')));
      // P275: a non-numeric x/z used to write NaN straight into the body, which
      // nothing can ever recover from (see finiteNum). Refuse instead of moving
      // the player to a bogus spot.
      const x = finiteNum(url.searchParams.get('x'), NaN);
      const z = finiteNum(url.searchParams.get('z'), NaN);
      const moved = !!entry && Number.isFinite(x) && Number.isFinite(z);
      if (moved) {
        entry.player.x = x;
        entry.player.z = z;
        entry.player.y = terrainHeight(x, z);
        entry.player.vx = 0;
        entry.player.vz = 0;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: moved, roster: [...players.values()].map(({ player }) => [player.id, player.x, player.z]) }));
      return;
    }

    if (url.pathname === '/api/props') {
      // Map editor bake. GET hands the saved layout back (boot reads it to
      // inject into the scatter buffers); POST replaces it and tells every
      // connected client, so a second player sees the edit immediately.
      if (req.method === 'GET') {
        const body = await readFile(PROPS_FILE, 'utf8').catch(() => null);
        res.writeHead(body === null ? 404 : 200, { 'content-type': 'application/json' });
        res.end(body ?? '{"props":[]}');
        return;
      }
      if (req.method === 'POST') {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          chunks.push(c);
          size += c.length;
          if (size > PROPS_MAX_BODY) break;
        }
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          res.writeHead(400).end('bad json');
          return;
        }
        const props = sanitizeProps(parsed?.props ?? parsed);
        const payload = { world: typeof parsed?.world === 'string' ? parsed.world : 'laas', props };
        try {
          await mkdir(dirname(PROPS_FILE), { recursive: true });
          const body = JSON.stringify(payload, null, 1) + '\n';
          await writeFile(PROPS_FILE, body, 'utf8');
          // The static handler serves DIST, where `public/` is only copied at
          // build time. Writing both means "bake → restart the server" works
          // without a rebuild; the copy is best-effort (dist may not exist yet).
          const distCopy = join(DIST, 'terrain', 'fixed-props.json');
          await mkdir(dirname(distCopy), { recursive: true });
          await writeFile(distCopy, body, 'utf8').catch(() => {});
        } catch (err) {
          logThrottled('props-write', err);
          res.writeHead(500).end('write failed');
          return;
        }
        // Live sync: everyone already in the room reloads the layer.
        broadcast({ t: 'props', props });
        // Collision bake, inline: the layout file alone gives a placed tree no
        // solidity, and asking the user to remember a second command is how the
        // two get out of sync. Cheap (no browser), bounded, and a failure is
        // reported rather than swallowed — the props still render either way.
        const baked = await new Promise((resolve) => {
          execFile(
            process.execPath,
            ['tools/bake-props-obstacles.mjs'],
            { cwd: ROOT, timeout: 60000 },
            (err, stdout) => {
              if (err) {
                logThrottled('props-bake', err);
                resolve(`bake failed: ${err.message}`);
              } else {
                resolve(String(stdout).trim().split('\n').pop() ?? 'ok');
              }
            },
          );
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, count: props.length, baked }));
        return;
      }
      res.writeHead(405).end('method not allowed');
      return;
    }

    if (url.pathname === '/api/debug-settings') {
      // GET: hand back the saved panel snapshot (404 when none was written yet).
      if (req.method === 'GET') {
        const body = await readFile(SETTINGS, 'utf8').catch(() => null);
        if (body === null) {
          res.writeHead(404).end('{}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(body);
        return;
      }
      // POST: replace the file with the client's snapshot.
      if (req.method === 'POST') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          res.writeHead(400).end('bad json');
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          res.writeHead(400).end('expected object');
          return;
        }
        parsed.savedAt = new Date().toISOString();
        await writeFile(SETTINGS, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(405).end('method not allowed');
      return;
    }

    if (url.pathname === '/api/freeze' && req.method === 'POST') {
      // P299: append one line per reported freeze / device-lost event. The
      // payload is attacker-reachable (any LAN client), so it is length-capped
      // and stored as text — never evaluated, never served back as HTML.
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        chunks.push(c);
        size += c.length;
        if (size > FREEZE_MAX_BODY) break;
      }
      const raw = Buffer.concat(chunks).toString('utf8').slice(0, FREEZE_MAX_BODY);
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = { kind: 'unparsed', text: raw };
      }
      const line = JSON.stringify({
        at: new Date().toISOString(),
        ip: req.socket.remoteAddress,
        report: parsed,
      }) + '\n';
      try {
        await mkdir(join(ROOT, 'logs'), { recursive: true });
        await appendFile(FREEZE_LOG, line, 'utf8');
      } catch (err) {
        logThrottled('freeze-log', err);
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }

    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = normalize(join(DIST, rel));
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const info = await stat(file).catch(() => null);
    const target = info?.isFile() ? file : join(DIST, 'index.html');
    const body = await readFile(target);
    res.writeHead(200, {
      'content-type': MIME[extname(target)] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
};

const server = createServer(handler);

// WebSocket no longer binds to one HTTP server: it upgrades on BOTH the plain
// HTTP listener (local dev, 8790) and the optional TLS listener (LAN players,
// 8443) — a https:// page gives browsers the "secure context" they require
// before handing out WebGPU, which plain http://<lan-ip> never gets.
const wss = new WebSocketServer({ noServer: true });
// P275: a server-level 'error' with no listener is also fatal — same trap as the
// per-socket one. There is nothing to recover, only to report.
wss.on('error', (err) => logThrottled('wss', err));

// TLS is enabled only when certs/key.pem + cert.pem exist (see certs/README).
let tlsOpts = null;
try {
  tlsOpts = {
    key: readFileSync(join(ROOT, 'certs', 'key.pem')),
    cert: readFileSync(join(ROOT, 'certs', 'cert.pem')),
  };
} catch {
  // No certs yet — http-only mode, LAN players fall back to WebGL2.
}
const httpsServer = tlsOpts ? createHttpsServer(tlsOpts, handler) : null;

for (const srv of [server, ...(httpsServer ? [httpsServer] : [])]) {
  srv.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url || '/', 'http://localhost');
    if (pathname === '/ws') wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    else socket.destroy();
  });
}

/**
 * P275: every client packet funnels through here, and it is the only place that
 * writes `input`. Split out of the socket callback so one malformed message is
 * a logged failure instead of an uncaught throw on the event loop.
 */
function handlePacket(entry, id, raw) {
  const { ws, input } = entry;
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch {
    return;
  }
  if (msg.t === 'input') {
    // P275: coerce through Number.isFinite, NOT `|| 0`. `Math.min(1, 'abc')` is
    // NaN and `Math.max(-1, NaN)` keeps it, so a non-numeric string walked
    // straight into `player.x` — a body that never recovers and ships `null`
    // position to every client in the snapshot.
    input.mx = Math.max(-1, Math.min(1, finiteNum(msg.mx)));
    input.mz = Math.max(-1, Math.min(1, finiteNum(msg.mz)));
    input.yaw = finiteNum(msg.yaw);
    // P326/P327: the pitch window is the client's own look window, both ends
    // included. A client that walks its view outside it is either buggy or
    // lying; clamping here keeps every remote avatar's pose inside the range
    // the spine layer can actually reach.
    const rawPitch = finiteNum(msg.pitch);
    // A shot reported from that out-of-limit aim cannot be legal: the barrel
    // physically cannot reach the crosshair up there (or down into the boots).
    // Flagged so the queue is DROPPED in the drain below, not held (holding
    // would fire it later, from a legal pose the shooter never aimed).
    input.elevBlocked = rawPitch < -elevationLimitRad() - 1e-6 || rawPitch > depressionLimitRad() + 1e-6;
    input.pitch = Math.max(-elevationLimitRad(), Math.min(depressionLimitRad(), rawPitch));
    input.sprint = !!msg.sprint;
    input.fire = !!msg.fire;
    // P256: the client reports each PREDICTED shot as a count (`shot: N`),
    // not just a held-trigger level. The authority drains this queue one
    // round per tick against its own cooldown/ammo. A level alone let two
    // independent metronomes (client frame clock vs authority tick clock)
    // drift apart — players heard shots the authority never accepted and
    // watched the mag snap around. The queue keeps the two ledgers 1:1.
    // P275: floored at 0. A negative report (or a `shot: 0` after a drop) used
    // to be able to drive the queue below zero, and a negative queue swallows
    // every later shot until enough positives cancel it — the same "trigger
    // silently held" symptom as P274, from the other direction.
    input.shotQueue = Math.max(0, Math.min(4, (input.shotQueue || 0) + finiteNum(msg.shot)));
    // P437: the per-round spread seeds the client rolled its tracers with.
    // Queued (not applied per packet) because a report the authority HOLDS for
    // one or two ticks arrives in an earlier packet than the tick that accepts
    // it — the seed has to survive that gap or the pairing slips for the whole
    // magazine. Capped: the shot queue is capped at 4, eight is slack.
    if (Array.isArray(msg.seeds)) {
      for (const v of msg.seeds) {
        if (Number.isFinite(Number(v))) input.seeds.push(Number(v) | 0);
      }
      if (input.seeds.length > 8) input.seeds.splice(0, input.seeds.length - 8);
    }
    // A level, not an edge: `startReload` debounces by refusing no-op reloads,
    // so a client that keeps R held costs nothing per tick.
    input.reload = !!msg.reload;
    input.aiming = !!msg.aiming;
    // P406: "shouldered because the crosshair rests on a body". A VISUAL level
    // only — it is echoed into the snapshot for the remote aim clip and never
    // touches the fire solve, spread or the camera boom (that would hand free
    // ADS accuracy to anyone who merely hovers a body).
    input.aimPose = !!msg.aimPose;
    // P401: cursor-solved aim (top-down rig). Build the sight line from the
    // shoulder for these shots — the boom camera is a fiction when the player
    // aims with a cursor from 14 m up, and on a slope it sat inside the hill.
    input.td = !!msg.td;
    // P146: flashlight is cosmetic — the server only echoes the level into
    // the snapshot, it never gates combat on it.
    input.torch = !!msg.torch;
    // P218: millimetre-rounded world crown from the client's live hand bone.
    // Only shape is checked here; the authority gates it against the body's
    // own fixed offset at the moment of firing.
    const live = msg.muzzle;
    input.muzzle = Array.isArray(live) && live.length === 3 && live.every((v) => Number.isFinite(Number(v)))
      ? [Number(live[0]), Number(live[1]), Number(live[2])]
      : null;
  } else if (msg.t === 'switch') {
    switchWeapon(players.get(id), String(msg.w || ''));
  } else if (msg.t === 'muzzle') {
    // Debug-panel tuning: the client measures the rifle on screen, the server
    // fires from the same point. Clamped in setMuzzleOffset, so a hostile
    // message can only nudge the origin, not rewrite it.
    setMuzzleOffset(Number(msg.r), Number(msg.f), Number(msg.u));
  } else if (msg.t === 'shoulder') {
    // Framing offset for the boom. Not cosmetic: `viewPoint` starts here, so
    // the authoritative crosshair has to move with the client's slides.
    setShoulderOffset(Number(msg.r), Number(msg.u));
  } else if (msg.t === 'bloom') {
    // P213g: F1 quick-fire bloom tuning. The client computes the same cone
    // for its reticle, so the authority must ride the same slider or the
    // drawn circle and the real spread part company. Clamped inside
    // setBloomPerRecoil, so a hostile message cannot hose the spread.
    setBloomPerRecoil(Number(msg.v));
  } else if (msg.t === 'gm') {
    // Map editor: god mode is an AUTHORITY flag, not a client promise. While
    // set, `damagePlayer` refuses every hit against this body, so an editor
    // cannot be killed (or respawned across the map) by whoever else is in the
    // room. HP is topped up on entry so the HUD does not show stale damage.
    const p = players.get(id)?.player;
    if (p) {
      p.gm = !!msg.on;
      if (p.gm) p.hp = MAX_HP;
    }
  } else if (msg.t === 'editorFreeze') {
    // P365: the editor holds the mob simulation for the whole room while it is
    // open (see `isEditorFrozen`). No `dt` trick: `simulateEnemies` returns
    // before the corpse ageing, the refill and the tier split, so nothing moves,
    // nothing spawns and no claw lands while the map is being laid out.
    const p = players.get(id)?.player;
    if (p) p.editor = !!msg.on;
  } else if (msg.t === 'zero') {
    // P324: per-weapon zero range from the F1 panel. The barrel elevation is
    // solved on this side too, so the slider must land here or the tracers the
    // client predicts and the hits the server judges would disagree.
    if (WEAPONS[msg.w]) setZeroRange(msg.w, Number(msg.v));
  } else if (msg.t === 'breath') {
    // P322/P323: same reasoning as 'bloom' — the shooter-side terms scale the
    // cone that the authority actually fires. Clamped in the setters, so a
    // hostile message cannot turn the cone into a pinwheel.
    setBreathGain(Number(msg.g));
    setBreathPeriod(Number(msg.p));
    setHoldScale(Number(msg.h));
    setMovePerMs(Number(msg.m));
    setMoveExponent(Number(msg.e ?? 1));   // P333: older clients omit it
    setMoveVertical(Number(msg.vg ?? 1));
  } else if (msg.t === 'moa') {
    // P330: per-weapon spread MOA from the F1 panel (base / per-shot recoil /
    // ceiling / pellet cone). `dispersion()` is the same function on both ends,
    // so the authority must ride these rows or the hits it judges stop matching
    // the circle the client drew. Clamped inside the setters.
    if (WEAPONS[msg.w]) {
      if (msg.reset) {
        resetSpreadMoa(msg.w);
      } else {
        // P332 payload: b=base m=max n=n95 d=delay r=rate s=reset c=cone.
        setBaseMoa(msg.w, Number(msg.b));
        setMaxMoa(msg.w, Number(msg.m));
        setN95(msg.w, Number(msg.n));
        setRecoveryDelay(msg.w, Number(msg.d));
        setRecoveryRate(msg.w, Number(msg.r));
        setResetWindow(msg.w, Number(msg.s));
        setConeMoa(msg.w, Number(msg.c));
      }
    }
  } else if (msg.t === 'elev') {
    // P336: the aim window the `elevBlocked` check below uses. It is a global
    // (a room shares one sky, one cone, one aim window), and the setters clamp
    // to 1..89 so a hostile packet cannot open the window to the zenith.
    setElevationLimitDeg(Number(msg.u));
    setDepressionLimitDeg(Number(msg.d));
  } else if (msg.t === 'mobradius') {
    // P418: F1 「丧尸碰撞半径」. `blockOutOfMobs` is the same function on both
    // ends; without this the client would slide into a body the authority still
    // pushes out of (or the other way round). Clamped inside the setter.
    setMobBodyRadius(Number(msg.v));
  } else if (msg.t === 'hearing') {
    // P409: F1 听力滑条. Radii are clamped in the setters (20..600 m, 1..40 s),
    // so a hostile packet cannot make the whole island hear one pistol shot.
    for (const w of Object.keys(GUN_HEARING_DEFAULT)) setGunHearing(w, Number(msg[w]));
    setHearingHold(Number(msg.hold));
  } else if (msg.t === 'timeSet') {
    // F1 时刻/速度/纬度/季节/循环/手动太阳 sliders write the server clock.
    // The sender does NOT get a private reply: the broadcast goes to every
    // client, so a room never ends up with two different skies.
    const patch = sanitizeTimePatch(msg);
    for (const [key, value] of Object.entries(patch)) timeState[key] = value;
    if (Object.keys(patch).length) broadcastTime();
  } else if (msg.t === 'ping') {
    ws.send(JSON.stringify({ t: 'pong', c: msg.c }));
  }
}

/**
 * P275: failures must be visible without letting a hostile client flood the
 * console — one line per 5 s, with the count of what was folded away.
 */
let logWindowAt = 0;
let logFolded = 0;
function logThrottled(where, err) {
  const now = performance.now();
  if (now - logWindowAt < 5000) { logFolded++; return; }
  const folded = logFolded;
  logWindowAt = now;
  logFolded = 0;
  console.error(`[room] ${where} failed:`, err, folded ? `(+${folded} more suppressed)` : '');
}

/**
 * P300: turn a waiting seat into a live player.
 *
 * Called on `{t:'enter'}` — the client's "boot done, can render" report. Spawn
 * clearance is recomputed HERE rather than at socket open so the 100 m rule is
 * measured against the room as it is now; the connect-time point only feeds the
 * pre-entry camera so the menu looks at the place the player will land.
 */
function enterRoom(seat) {
  const { id, ws } = seat;
  if (players.has(id) || !waiting.has(id)) return;
  waiting.delete(id);
  const [sx, sz] = spawnPoint();
  const player = makePlayer(id, `ranger-${id}`, sx, sz);
  // `elevBlocked` (P326/P336): the last report aimed outside the live window,
  // so its shots must not be banked for a later tick.
  const input = { mx: 0, mz: 0, yaw: 0, pitch: 0, sprint: false, fire: false, reload: false, aiming: false, aimPose: false, torch: false, muzzle: null, elevBlocked: false, shotQueue: 0, seeds: [] };
  const entry = { ws, player, input, alive: true };
  players.set(id, entry);
  ws.send(JSON.stringify({ t: 'welcome', id, tick, spawn: [sx, player.y, sz], players: players.size }));
  ws.send(JSON.stringify(timeMessage(timeState)));
  // The client can only END a predicted reload on the server's `rl:0`. Every
  // other ammo push is event-driven (fire/reload/switch/respawn), so a client
  // that reconnects mid-reload used to keep `reloading=true` forever and go
  // mute until it happened to switch weapons. Seed the authoritative state.
  sendAmmo(entry);
  // Panel tuning that arrived while the client was still booting (replayed on
  // every socket open, so muzzle/shoulder/bloom land BEFORE `enter`). Replaying
  // it through the normal handler keeps one code path for validation.
  const queued = seat.queue.splice(0);
  for (const raw of queued) {
    try {
      handlePacket(entry, id, raw);
    } catch (err) {
      logThrottled('packet', err);
    }
  }
}

wss.on('connection', (ws, req) => {
  const id = nextId++;
  const [sx, sz] = spawnPoint();
  // P300: connect ≠ join. This seat is only a socket plus a spawn hint until
  // the client sends `enter` (see `waiting`).
  const seat = { id, ws, sx, sz, at: Date.now(), queue: [] };
  waiting.set(id, seat);

  /**
   * P275: `ws` re-emits protocol violations on this object
   * (receiverOnError → `websocket.emit('error', err)`), and the throw lands
   * inside the socket's 'data' handler: an uncaught exception, not a rejected
   * promise. With no listener the process exits — reproduced by sending one
   * text frame with RSV1 set (`tools/probe-server-badframe.mjs`), which dropped
   * every player in the room. ws has already queued a close(1002) by the time
   * this runs, so the only job here is to not die and to free the seat now.
   */
  ws.on('error', () => {
    waiting.delete(id);
    players.delete(id);
  });
  // P275: the other half of `sweepSeats()`. A browser answers protocol pings
  // from its network stack, so this arrives even when the tab is throttled.
  ws.on('pong', () => {
    const entry = players.get(id);
    if (entry) entry.alive = true;
  });

  // `hello` seeds id/spawn/clock WITHOUT creating a body: the menu camera can
  // point at the landing spot, but the room does not know this client exists.
  ws.send(JSON.stringify({ t: 'hello', id, tick, spawn: [sx, terrainHeight(sx, sz), sz], players: players.size }));
  ws.send(JSON.stringify(timeMessage(timeState)));

  ws.on('message', (raw) => {
    const entry = players.get(id);
    if (!entry) {
      // Not in the world yet. `enter` is the only packet that changes that;
      // everything else is either a per-frame input sample (worthless once the
      // real input stream starts) or panel tuning, which is queued.
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.t === 'enter') {
        enterRoom(seat);
      } else if (msg.t !== 'input') {
        seat.queue.push(raw.toString());
        if (seat.queue.length > 32) seat.queue.shift();
      }
      return;
    }
    // P275: a packet is untrusted input and one exception here used to be able
    // to take the room down (switchWeapon(undefined) destructures, etc.).
    try {
      handlePacket(entry, id, raw);
    } catch (err) {
      logThrottled('packet', err);
    }
  });

  ws.on('close', () => {
    waiting.delete(id);
    players.delete(id);
  });
});

// P262: poll every 1 ms (Windows clocks setInterval(8) onto the ~15.6 ms
// timer tick, coarsening this gate to two-step 31/47 ms ticks). simulate()
// still runs at TICK_RATE but integrates the MEASURED interval, so the truth
// timeline matches real time.
setInterval(() => {
  const now = performance.now();
  const elapsed = now - lastTick;
  if (elapsed < TICK_MS - 1) return;
  lastTick = now;
  // P275: the tick used to run unguarded, so any throw in movement, ballistics
  // or the AI was an uncaught exception and every player in the room lost the
  // server. A tick that fails now costs one tick; the next one starts clean and
  // the fault is logged (rate-limited) instead of being invisible.
  try {
    simulate(Math.min(0.05, Math.max(0.02, elapsed / 1000)));
  } catch (err) {
    logThrottled('tick', err);
  }
  broadcast(snapshot());
}, 1);

server.listen(PORT, () => {
  console.log(`terrafront room server on http://127.0.0.1:${PORT}`);
});
if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`terrafront LAN https on https://<lan-ip>:${HTTPS_PORT} (self-signed cert, players accept the warning once)`);
  });
}
