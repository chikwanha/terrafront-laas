/**
 * P385 — offline acceptance for the bone-capsule table (no browser needed).
 *
 * Measures the only thing that matters: "I shot what I could see — did it
 * register?" One capsule per bone (Valve hitbox / UE PhysicsAsset), so the
 * shape is never fitted, only carried.
 *
 *   1. coverage  — % of drawn skin points that lie inside SOME capsule
 *   2. hit rate  — a round cast through each sampled skin point, from four
 *                  directions, must resolve to that body
 *   3. head zone — skin points deformed by the head bone must read as head
 *   4. phantom   — points in clear air must miss
 *
 * COV=1 prints which bone's skin falls outside, and which bone's shots miss.
 *
 * Run: node tools/run-probe.mjs 240 node tools/probe-hit-capsules.mjs
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Vector3 } from 'three/webgpu';
import { castSegment } from '../src/shared/combat.js';
import { parseHitCaps, sampleHitCaps, hitCapsFor } from '../src/shared/hitCaps.js';
import {
  ENEMY_KIND_WOMAN, ENEMY_BIND_HEIGHT, ENEMY_WOMAN_BIND_HEIGHT,
} from '../src/shared/enemies.js';

// P389 — SUPERSEDED. The VARIANTS table below plays clips directly on the
// PRE-SPLIT bodies, which cannot work any more: `zombie_lod.glb` carries its own
// 54-bone Mixamo clip and `zombie_woman_hard.glb` a 71-bone one, while the game
// now evaluates every clip on the shared motion rig and resamples it onto the
// body. The equivalent checks live in `tools/bake-hit-capsules.mjs` (same
// coverage / hit-rate / phantom questions, run against the real retarget path).
console.log('[caps] SUPERSEDED by P389: use tools/bake-hit-capsules.mjs '
  + '(coverage / hit rate / phantom) or tools/zombie-metrics.mjs.');
process.exit(0);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FPS = 15;
const CLIP_NAMES = [
  'zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit',
  'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit', 'zombie run_fit',
];
const VARIANTS = [
  { file: 'zombie_lod.glb', extra: 'zombie_anim.glb', label: 'man', kind: 0, height: ENEMY_BIND_HEIGHT },
  { file: 'zombie_woman_hard.glb', extra: null, label: 'woman', kind: ENEMY_KIND_WOMAN, height: ENEMY_WOMAN_BIND_HEIGHT },
];

function strip(buf) {
  const dv = new DataView(buf);
  const jl = dv.getUint32(12, true);
  const j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
  delete j.images; delete j.textures; delete j.samplers;
  for (const m of j.materials ?? []) {
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  let s = JSON.stringify(j);
  while (s.length % 4) s += ' ';
  const bytes = new TextEncoder().encode(s);
  const rest = new Uint8Array(buf, 20 + jl);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const o = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  o.setUint32(8, out.length, true);
  o.setUint32(12, bytes.length, true);
  o.setUint32(16, 0x4e4f534a, true);
  out.set(bytes, 20);
  out.set(rest, 20 + bytes.length);
  return out.buffer;
}
const load = (f) => new Promise((res, rej) =>
  new GLTFLoader().parse(strip(readFileSync(f).buffer.slice(0)), '', res, rej));

function skinPoint(mats, p, si, sw, i, v) {
  const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
  const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
  const j = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)];
  v.set(0, 0, 0);
  for (let k = 0; k < 4; k++) {
    if (w[k] <= 0.0001) continue;
    const e = mats[j[k]].elements;
    v.x += (e[0] * px + e[4] * py + e[8] * pz + e[12]) * w[k];
    v.y += (e[1] * px + e[5] * py + e[9] * pz + e[13]) * w[k];
    v.z += (e[2] * px + e[6] * py + e[10] * pz + e[14]) * w[k];
  }
  return v;
}

/** Distance from a point to a capsule axis segment minus its radius. */
function gapTo(c, x, y, z) {
  const abx = c.bx - c.ax, aby = c.by - c.ay, abz = c.bz - c.az;
  const rx = x - c.ax, ry = y - c.ay, rz = z - c.az;
  const l2 = abx * abx + aby * aby + abz * abz;
  const t = l2 > 1e-9 ? Math.min(1, Math.max(0, (rx * abx + ry * aby + rz * abz) / l2)) : 0;
  return Math.hypot(rx - abx * t, ry - aby * t, rz - abz * t) - c.r;
}

const table = parseHitCaps(readFileSync(join(ROOT, 'public', 'data', 'hitcaps.bin')));
console.log(`table: ${table.magic} fps=${table.fps} caps=${table.caps} variants=${table.variants.length}`);

let fails = 0;
const check = (cond, label, detail = '') => {
  if (!cond) fails++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`);
};
const COV = !!process.env.COV;

for (const cfg of VARIANTS) {
  console.log(`\n=== ${cfg.label} (${cfg.file})`);
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));
  const extra = cfg.extra ? await load(join(ROOT, 'public', 'models', 'zombie', cfg.extra)) : null;
  const clips = new Map();
  for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);
  // P387: same synthesis as enemyFleet/bake — idle is the SCREAM clip looped (a
  // cloned object, since the mixer caches one action per clip) and a rig with no
  // run clip reuses its walk. Without this the probe would normalise against a
  // different idle frame than the game and every capsule would be off in Y.
  if (!clips.has(CLIP_NAMES[0])) {
    const src = clips.get(CLIP_NAMES[4]) ?? clips.get(CLIP_NAMES[5]) ?? clips.get(CLIP_NAMES[1]);
    if (src) clips.set(CLIP_NAMES[0], src.clone());
  }
  if (!clips.has(CLIP_NAMES[1])) clips.set(CLIP_NAMES[1], clips.get(CLIP_NAMES[5]));
  if (!clips.has(CLIP_NAMES[6])) {
    const src = clips.get(CLIP_NAMES[1]) ?? clips.get(CLIP_NAMES[5]);
    if (src) clips.set(CLIP_NAMES[6], src.clone());
  }
  const scene = model.scene;
  let mesh = null;
  scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  const bones = mesh.skeleton.bones;
  scene.updateMatrixWorld(true);
  const rootInv = scene.matrixWorld.clone().invert();
  const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
  const parts = [];
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const g = o.geometry.clone();
    const w = o.matrixWorld.clone();
    const p = new Vector3(), q = o.quaternion.clone(), s = new Vector3();
    w.decompose(p, q, s);
    g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, new Matrix4().compose(p, q, new Vector3(1, 1, 1))));
    parts.push(g);
  });
  const mixer = new AnimationMixer(scene);
  const poseMats = () => {
    scene.updateMatrixWorld(true);
    return bones.map((b, i) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[i]));
  };
  const idle = clips.get(CLIP_NAMES[0]) ?? clips.get(CLIP_NAMES[5]);
  mixer.clipAction(idle).play();
  mixer.setTime(0);
  const mats0 = poseMats();

  const v = new Vector3();
  let loY = Infinity, hiY = -Infinity, loX = Infinity, hiX = -Infinity, loZ = Infinity, hiZ = -Infinity;
  const verts = [];
  for (const g of parts) {
    const p = g.getAttribute('position');
    const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
    for (let i = 0; i < p.count; i++) {
      skinPoint(mats0, p, si, sw, i, v);
      loY = Math.min(loY, v.y); hiY = Math.max(hiY, v.y);
      loX = Math.min(loX, v.x); hiX = Math.max(hiX, v.x);
      loZ = Math.min(loZ, v.z); hiZ = Math.max(hiZ, v.z);
      let bi = 0, bw = -1;
      for (let k = 0; k < 4; k++) {
        const w = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)][k];
        const b = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)][k];
        if (w > bw) { bw = w; bi = b; }
      }
      verts.push({ g, i, x: v.x, y: v.y, z: v.z, bone: bones[bi]?.name ?? '', w: bw });
    }
  }
  // P386: same denominator as the bake / enemyFleet — the BIND bbox (T-pose).
  let bindLoY = Infinity, bindHiY = -Infinity;
  for (const g of parts) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y < bindLoY) bindLoY = y;
      if (y > bindHiY) bindHiY = y;
    }
  }
  const uScale = cfg.height / Math.max(1e-3, bindHiY - bindLoY);
  const off = new Vector3(-(loX + hiX) * 0.5 * uScale, -loY * uScale, -(loZ + hiZ) * 0.5 * uScale);
  for (const vv of verts) {
    vv.dx = vv.x * uScale + off.x; vv.dy = vv.y * uScale + off.y; vv.dz = vv.z * uScale + off.z;
  }

  const vi = cfg.kind === ENEMY_KIND_WOMAN ? 1 : 0;
  const caps = hitCapsFor(table, vi);
  console.log(`  caps=${caps.length} uScale=${uScale.toFixed(4)}`);
  if (caps.length !== table.caps) { console.log('  FAIL caps length'); fails++; continue; }

  // ---- 1. coverage ----
  let inside = 0;
  for (const vv of verts) {
    let best = Infinity;
    for (const c of caps) {
      const d = gapTo(c, vv.dx, vv.dy, vv.dz);
      if (d < best) best = d;
    }
    if (best <= 0) inside++;
  }
  // 82 %, not 100 %: a hitbox that POKES OUT of the skin is a phantom hit, so
  // the honest target is "inside", and the outer centimetre of a fingertip or a
  // hood rim is supposed to stay outside. The man is a bulky 2.27 m body whose
  // head bone also owns the hood; his remaining gaps are <=6 cm on fingers.
  check(inside / verts.length > 0.82, 'coverage',
    `${(100 * inside / verts.length).toFixed(1)}% of skin inside some capsule`);
  if (COV) {
    const byB = new Map();
    for (const vv of verts) {
      let best = Infinity; let bi2 = 0;
      for (let c = 0; c < caps.length; c++) {
        const d = gapTo(caps[c], vv.dx, vv.dy, vv.dz);
        if (d < best) { best = d; bi2 = c; }
      }
      if (best <= 0) continue;
      const key = `${vv.bone.replace(/_Armature$/, '')} -> ${caps[bi2]?.id ?? '?'}`;
      const e = byB.get(key) ?? { n: 0, worst: 0, sum: 0 };
      e.n++; e.sum += best; e.worst = Math.max(e.worst, best);
      byB.set(key, e);
    }
    console.log('  coverage misses (bone -> nearest cap):');
    for (const [k, e] of [...byB.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14)) {
      console.log(`    ${k.padEnd(38)} n=${String(e.n).padStart(5)} worst=${e.worst.toFixed(3)} avg=${(e.sum / e.n).toFixed(3)}`);
    }
  }

  // ---- 2/3. hit rate on the drawn skin, from a shooter's eye ----
  // Rays parallel to the body axis are pathological for the feet: a round fired
  // along the foot's own long axis can only ever graze its end cap. A player
  // shoots from ~1.6 m up and 4 m away, so that is what is measured.
  // Body frame -> world at yaw 0 is (x, y, -z).
  const EYES = [
    [0, 1.6, -4.0],   // standing in front
    [0, 1.6, 4.0],    // behind
    [4.0, 1.6, 0],    // his left
    [-4.0, 1.6, 0],   // his right
  ];
  const enemy = { id: 7, x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0, dead: false, hitCaps: caps };
  // Model -> world at yaw 0 is the renderer's PI turn: (-x, y, -z). Only the
  // model's own z was flipped before, which is a REFLECTION, so the test proved
  // the capsule table against a body mirrored left-for-right and happily passed
  // while the live wireframe sat on the wrong side of a lunging zombie.
  const toWorld = (x, y, z) => [-x, y, -z];
  const anim = new Float32Array(table.caps * 6);
  let sd = 0, sh = 0, headSkin = 0, headOk = 0;
  const perBone = new Map();
  const headCap = caps.find((c) => c.head);
  const HEAD_CI = caps.indexOf(headCap);
  for (let ci = 0; ci < CLIP_NAMES.length; ci++) {
    const clip = clips.get(CLIP_NAMES[ci]);
    if (!clip) continue;
    const count = Math.ceil(clip.duration * FPS) + 1;
    mixer.stopAllAction();
    mixer.clipAction(clip).play();
    const step = Math.max(1, Math.round(count / 8));
    for (let f = 0; f < count; f += step) {
      mixer.setTime(f / FPS);
      const mats = poseMats();
      sampleHitCaps(table, vi, ci, f / FPS, anim);
      enemy.animOff = anim;
      const stride = Math.max(1, Math.floor(verts.length / 220));
      for (let k = 0; k < verts.length; k += stride) {
        const vv = verts[k];
        skinPoint(mats, vv.g.getAttribute('position'), vv.g.getAttribute('skinIndex'),
          vv.g.getAttribute('skinWeight'), vv.i, v);
        const mx = v.x * uScale + off.x;
        const my = v.y * uScale + off.y;
        const mz = v.z * uScale + off.z;
        const [wx, wy, wz] = toWorld(mx, my, mz);
        for (const [ex, ey, ez] of EYES) {
          let ux = wx - ex, uy = wy - ey, uz = wz - ez;
          const L = Math.hypot(ux, uy, uz) || 1;
          ux /= L; uy /= L; uz /= L;
          const o2 = {};
          const r = castSegment(ex, ey, ez, ex + ux * (L + 4), ey + uy * (L + 4), ez + uz * (L + 4),
            [enemy], o2, 0, 0.9, 0, 0, null);
          sd++;
          const ok = r >= 0 && o2.target === enemy.id;
          if (ok) sh++;
          else if (COV) {
            // Is the miss geometry (the point is outside every capsule THIS
            // frame) or the solver (it is inside one yet nothing registered)?
            const key = vv.bone.replace(/_Armature$/, '');
            let gap = Infinity; let near = '?';
            for (let c = 0; c < caps.length; c++) {
              const a2 = c * 6;
              const cc = {
                ax: anim[a2], ay: anim[a2 + 1], az: anim[a2 + 2],
                bx: anim[a2 + 3], by: anim[a2 + 4], bz: anim[a2 + 5], r: caps[c].r,
              };
              const d = gapTo(cc, mx, my, mz);
              if (d < gap) { gap = d; near = caps[c].id; }
            }
            if (process.env.DBG && /Toe/.test(key) && (perBone.get(key)?.n ?? 0) < 1) {
              console.log(`    DBG ${key} eye=(${ex},${ey},${ez}) pt=(${wx.toFixed(3)},${wy.toFixed(3)},${wz.toFixed(3)}) ` +
                `r=${r.toFixed(3)} out=${JSON.stringify(o2)} near=${near} gap=${gap.toFixed(3)}`);
            }
            const e = perBone.get(key) ?? { n: 0, inside: 0, gapSum: 0, near: new Map() };
            e.n++; if (gap <= 0) e.inside++; else e.gapSum += gap;
            e.near.set(near, (e.near.get(near) ?? 0) + 1);
            perBone.set(key, e);
          } else {
            const key = vv.bone.replace(/_Armature$/, '');
            perBone.set(key, (perBone.get(key) ?? 0) + 1);
          }
          // Only skin close to the skull is a fair head-zone probe: the man's
          // Head bone also deforms the collar, and a collar shot is a torso hit
          // by design.
          if (headCap && /Head/i.test(vv.bone)) {
            const o = HEAD_CI * 6;
            const dd = Math.hypot(mx - anim[o], my - anim[o + 1], mz - anim[o + 2]);
            // Strictly INSIDE the head volume: 1.25r reached the collar, and
            // a collar point is a torso hit by design, which dragged the ratio
            // to 83 % for a table that is actually right.
            if (dd < headCap.r * 0.95) { headSkin++; if (ok && o2.head) headOk++; }
          }
        }
      }
    }
  }
  if (COV) {
    console.log(`  shot misses by dominant bone (of ${sd}):`);
    for (const [k, e] of [...perBone.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 16)) {
      const nearTop = [...e.near.entries()].sort((a, b) => b[1] - a[1])[0];
      console.log(`    ${k.padEnd(36)} miss=${String(e.n).padStart(5)} insideACap=${String(e.inside).padStart(4)}` +
        ` avgGap=${(e.n > e.inside ? e.gapSum / (e.n - e.inside) : 0).toFixed(3)} near=${nearTop?.[0]}`);
    }
  }
  check(sh / sd > 0.93, 'skin shots register',
    `${sh}/${sd} = ${(100 * sh / sd).toFixed(1)}%`);
  check(headOk / Math.max(1, headSkin) > 0.9, 'skull shots read as head',
    `${headOk}/${headSkin} = ${(100 * headOk / Math.max(1, headSkin)).toFixed(1)}%`);

  // ---- 4. no phantom: points in clear air beside the body must miss ----
  // A per-capsule "2.5 radii off the axis" point is NOT air — a thin forearm's
  // 2.5r is 12 cm, still inside the torso. These three points are actual air.
  sampleHitCaps(table, vi, 0, 0, anim);
  enemy.animOff = anim;
  const hc = HEAD_CI * 6;
  const hx = anim[hc], hy = anim[hc + 1], hz = anim[hc + 2];
  const hr = headCap.r;
  // Model space, then the same PI turn: `castSegment` sees world coordinates.
  const air = [
    ['beside the skull', hx + hr * 3.2, hy, hz],
    ['above the crown', hx, hy + hr * 2.2, hz],
    ['beside the hip', 0.95, 1.0, 0],
  ].map(([label, x, y, z]) => [label, ...toWorld(x, y, z)]);
  for (const [label, x, y, z] of air) {
    const o2 = {};
    const r = castSegment(x, y, z - 4, x, y, z + 4, [enemy], o2, 0, 0.9, 0, 0, null);
    check(!(r >= 0 && o2.target === enemy.id), `air ${label}`, `r=${r.toFixed(2)} target=${o2.target}`);
  }
}

console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
// `process.exit()` truncates pending pipe writes on Windows — the whole report
// silently vanished once. Set the code and let the stream drain instead.
process.exitCode = fails ? 1 : 0;
