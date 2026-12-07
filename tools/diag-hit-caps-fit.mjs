/**
 * P384 diag — how well does public/data/hitcaps.bin track the drawn body?
 *
 * For every baked frame of every clip and every tier it answers three
 * questions, using the SAME resource the server reads:
 *
 *   1. offset  |Tf·(static axis centre) - (skinned centre of the tier region)|
 *   2. tilt    angle between the capsule axis (Tf·up) and the tier region's
 *              principal direction (a vertical capsule on a leaning body reads
 *              as "the box does not follow the animation")
 *   3. cover   fraction of the tier's own vertices that fall inside the
 *              capsule after TfInv (i.e. would the shot register?) — and the
 *              fraction that sticks out
 *
 * Run: node tools/diag-hit-caps-fit.mjs [--verbose]
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationClip, AnimationMixer, LoopOnce, Matrix4, Vector3 } from 'three/webgpu';
import { parseHitCaps } from '../src/shared/hitCaps.js';
import {
  ENEMY_BIND_HEIGHT, ENEMY_WOMAN_BIND_HEIGHT,
  ENEMY_HIT_TIERS, ENEMY_HIT_TIERS_WOMAN,
} from '../src/shared/enemies.js';

// P389 — SUPERSEDED. This diag fits the HBC5 table against the PRE-SPLIT bodies
// (`zombie_lod.glb` / `zombie_woman_hard.glb`) through the old tier rectangles.
// Both of those inputs are gone: bodies and motions are separate files now, the
// clips are retargeted at runtime by `shared/zombiePose.js`, and the table is
// baked by `tools/bake-hit-capsules.mjs` from that same pipeline. Numbers from
// here would compare two different worlds — use `tools/zombie-metrics.mjs`
// (retarget + ground speed + joint range) and `tools/bake-hit-capsules.mjs`
// (coverage / hit rate / phantom) instead.
console.log('[diag] SUPERSEDED by P389: read tools/zombie-metrics.mjs and '
  + 'tools/bake-hit-capsules.mjs instead. Nothing measured here is valid.');
process.exit(0);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FPS = 15;
const CLIP_NAMES = [
  'zombie_idle_loop_fit', 'zombie_walk_fwd_loop_fit', 'zombie attack_fit',
  'zombie death_fit', 'zombie scream_fit', 'zombie walk_fit',
];
const ONE_SHOT = [false, false, true, true, true, false];
const VARIANTS = [
  { file: 'zombie_lod.glb', extra: 'zombie_anim.glb', target: ENEMY_BIND_HEIGHT, tiers: ENEMY_HIT_TIERS, label: 'man' },
  { file: 'zombie_woman.glb', extra: null, target: ENEMY_WOMAN_BIND_HEIGHT, tiers: ENEMY_HIT_TIERS_WOMAN, label: 'woman' },
];
const verbose = process.argv.includes('--verbose');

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

function freeze(src, name) {
  const tracks = src.tracks.map((tr) => {
    const c = tr.clone();
    const size = tr.getValueSize();
    const vals = new Float32Array(size * 2);
    vals.set(tr.values.subarray(0, size), 0);
    vals.set(tr.values.subarray(0, size), size);
    c.values = vals;
    c.times = new Float32Array([0, 1 / FPS]);
    return c;
  });
  return new AnimationClip(name, 1 / FPS, tracks);
}

/** Full 4-influence skinning — the renderer adds all four weights in the
 *  vertex shader (P362). An earlier 4->2 reduction put the measured centre a
 *  few millimetres off the drawn skin; this matches the GPU exactly. */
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

function mergeParts(scene, rootInv) {
  const out = [];
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const g = o.geometry.clone();
    const w = o.matrixWorld.clone();
    const p = new Vector3(), q = o.quaternion.clone(), s = new Vector3();
    w.decompose(p, q, s);
    const noScale = new Matrix4().compose(p, q, new Vector3(1, 1, 1));
    g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv, noScale));
    out.push(g);
  });
  return out;
}

function tierOfBone(name) {
  if (name.startsWith('mixamorig')) {
    if (/Head/.test(name)) return 5;
    if (/Neck/.test(name)) return 4;
    if (/(Spine|Hips|Shoulder|Armature_rootJoint)/.test(name)) return 4;
    if (/(LeftArm|LeftForeArm|LeftHand)/.test(name)) return 0;
    if (/(RightArm|RightForeArm|RightHand)/.test(name)) return 1;
    if (/(LeftUpLeg|LeftLeg|LeftFoot|LeftToeBase)/.test(name)) return 2;
    if (/(RightUpLeg|RightLeg|RightFoot|RightToeBase)/.test(name)) return 3;
    return -1;
  }
  if (name === 'Head') return 5;
  if (/(pelvis|spine_0|clavicle|neck_01|^root$|ik_hand|socket_offhand)/.test(name)) return 4;
  if (/(upperarm|lowerarm|hand|index_|middle_|pinky_|ring_|thumb_)/.test(name)) return /_l$/.test(name) ? 0 : 1;
  if (/(thigh|calf|foot|ball)/.test(name)) return /_l$/.test(name) ? 2 : 3;
  return -1;
}

const table = parseHitCaps(readFileSync(join(ROOT, 'public', 'data', 'hitcaps.bin')));
const DEG = 180 / Math.PI;

for (let vi = 0; vi < VARIANTS.length; vi++) {
  const cfg = VARIANTS[vi];
  const model = await load(join(ROOT, 'public', 'models', 'zombie', cfg.file));
  const extra = cfg.extra ? await load(join(ROOT, 'public', 'models', 'zombie', cfg.extra)) : null;
  const clips = new Map();
  for (const c of [...model.animations, ...(extra?.animations ?? [])]) clips.set(c.name, c);
  if (!clips.has(CLIP_NAMES[0])) clips.set(CLIP_NAMES[0], freeze(clips.get(CLIP_NAMES[5]) ?? clips.get(CLIP_NAMES[1]) ?? clips.get(CLIP_NAMES[2]), CLIP_NAMES[0]));
  if (!clips.has(CLIP_NAMES[1])) clips.set(CLIP_NAMES[1], clips.get(CLIP_NAMES[5]));

  const bones = [];
  model.scene.traverse((o) => { if (o.isSkinnedMesh && !bones.length) bones.push(...o.skeleton.bones); });
  model.scene.updateMatrixWorld(true);
  const rootInv = model.scene.matrixWorld.clone().invert();
  const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
  const parts = mergeParts(model.scene, rootInv);
  const mixer = new AnimationMixer(model.scene);
  const poseMats = () => {
    model.scene.updateMatrixWorld(true);
    return bones.map((b, i) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[i]));
  };

  mixer.clipAction(clips.get(CLIP_NAMES[0])).play();
  mixer.setTime(0);
  const idleMats = poseMats();
  let loY = Infinity, hiY = -Infinity;
  let loX = Infinity, hiX = -Infinity, loZ = Infinity, hiZ = -Infinity;
  const v = new Vector3();
  for (const g of parts) {
    const p = g.getAttribute('position');
    const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
    for (let i = 0; i < p.count; i++) {
      skinPoint(idleMats, p, si, sw, i, v);
      loY = Math.min(loY, v.y); hiY = Math.max(hiY, v.y);
      loX = Math.min(loX, v.x); hiX = Math.max(hiX, v.x);
      loZ = Math.min(loZ, v.z); hiZ = Math.max(hiZ, v.z);
    }
  }
  // P386: divide by the BIND bbox (T-pose), same denominator as the bake.
  let bindLoY = Infinity, bindHiY = -Infinity;
  for (const g of parts) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y < bindLoY) bindLoY = y;
      if (y > bindHiY) bindHiY = y;
    }
  }
  const uScale = cfg.target / Math.max(1e-3, bindHiY - bindLoY);
  // P384: the offset MUST match enemyFleet's `nOffset` exactly — including the
  // horizontal centring. The client centres the drawn body on its x/z bbox
  // centre; a bake that only lifted it by minY put every capsule
  // (centreX*uScale, centreZ*uScale) away from the skin it was fitted to.
  const off = new Vector3(
    -(loX + hiX) * 0.5 * uScale,
    -loY * uScale,
    -(loZ + hiZ) * 0.5 * uScale,
  );

  // tier regions exactly as the bake selects them: dominant bone -> tier
  const drawn = new Vector3();
  let fallback = 0;
  const ownerOf = [];
  const allVerts = [];
  const idlePos = [];
  for (const g of parts) {
    const p = g.getAttribute('position');
    const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
    for (let i = 0; i < p.count; i++) {
      skinPoint(idleMats, p, si, sw, i, drawn);
      drawn.multiplyScalar(uScale).add(off);
      allVerts.push({ g, i, si, sw });
      idlePos.push(drawn.x, drawn.y, drawn.z);
    }
  }
  for (let k = 0; k < allVerts.length; k++) {
    const vv = allVerts[k];
    const w4 = [vv.sw.getX(vv.i), vv.sw.getY(vv.i), vv.sw.getZ(vv.i), vv.sw.getW(vv.i)];
    const j4 = [vv.si.getX(vv.i), vv.si.getY(vv.i), vv.si.getZ(vv.i), vv.si.getW(vv.i)];
    let a = 0;
    for (let m = 1; m < 4; m++) if (w4[m] > w4[a]) a = m;
    let ti = tierOfBone(bones[j4[a]]?.name ?? '');
    if (ti < 0) {
      fallback++;
      let bestD = Infinity;
      for (let j = 0; j < cfg.tiers.length; j++) {
        const t = cfg.tiers[j];
        const cx = t.x ?? 0, cz = t.z ?? 0;
        const y0 = t.y0 ?? t.y, y1 = t.y1 ?? t.y;
        const rx = t.rx ?? t.r ?? 0.2, rz = t.rz ?? t.r ?? 0.2, ry = t.ry ?? Math.max(rx, rz);
        const cy = Math.min(Math.max(idlePos[k * 3 + 1], y0), y1);
        const d = ((idlePos[k * 3] - cx) / rx) ** 2 + ((idlePos[k * 3 + 1] - cy) / ry) ** 2
          + ((idlePos[k * 3 + 2] - cz) / rz) ** 2;
        if (d < bestD) { bestD = d; ti = j; }
      }
    }
    ownerOf.push(ti);
  }
  const regions = cfg.tiers.map((t, ti) => {
    const list = [];
    for (let k = 0; k < allVerts.length; k++) if (ownerOf[k] === ti) list.push(allVerts[k]);
    const stride = Math.max(1, Math.ceil(list.length / 400));
    return list.filter((_, k) => k % stride === 0);
  });

  const tiers = withCanonicalTiers(table, vi, cfg.tiers);
  console.log(`\n=== ${cfg.label} (${cfg.file})  uScale=${uScale.toFixed(5)} fallback=${fallback} ` +
    `regionVerts=${regions.map((r) => r.length).join('/')}`);
  console.log(`  canonical: ${tiers.map((t) => `x${(t.x ?? 0).toFixed(2)} z${(t.z ?? 0).toFixed(2)} ` +
    `y${(t.y0 ?? t.y).toFixed(2)}-${(t.y1 ?? t.y).toFixed(2)} r${(t.rx ?? 0).toFixed(2)}/${(t.rz ?? 0).toFixed(2)}`).join(' | ')}`);
  const perClipTotals = CLIP_NAMES.map(() => ({ n: 0, offSum: 0, offMax: 0, tiltSum: 0, tiltMax: 0, coverSum: 0, coverMin: 1 }));

  for (let ci = 0; ci < CLIP_NAMES.length; ci++) {
    const clip = clips.get(CLIP_NAMES[ci]);
    const count = Math.ceil(clip.duration * FPS) + 1;
    mixer.stopAllAction();
    const act = mixer.clipAction(clip);
    if (ONE_SHOT[ci]) { act.setLoop(LoopOnce, 1); act.clampWhenFinished = true; }
    act.play();
    const tbl = table.variants[vi][ci];
    if (!tbl || tbl.count !== count) {
      console.log(`  !! ${CLIP_NAMES[ci]} table count ${tbl?.count} != baked ${count}`);
    }
    for (let f = 0; f < count; f++) {
      mixer.setTime(f / FPS);
      const mats = poseMats();
      const row = [];
      for (let ti = 0; ti < regions.length; ti++) {
        const tier = tiers[ti];
        const ty0 = tier.y0 ?? tier.y, ty1 = tier.y1 ?? tier.y;
        const rx = tier.rx ?? tier.r ?? 0.2, rz = tier.rz ?? tier.rz ?? 0.2;
        const ry = tier.ry ?? Math.max(rx, rz);
        const base = (f * regions.length + ti) * 24;
        const Tf = tbl.data.subarray(base, base + 12);
        const TInv = tbl.data.subarray(base + 12, base + 24);

        // 1. offset: where does the table put the axis centre vs the real verts?
        const cxs = tier.x ?? 0, czs = tier.z ?? 0, cys = (ty0 + ty1) / 2;
        const bx = Tf[0] * cxs + Tf[3] * cys + Tf[6] * czs + Tf[9];
        const by = Tf[1] * cxs + Tf[4] * cys + Tf[7] * czs + Tf[10];
        const bz = Tf[2] * cxs + Tf[5] * cys + Tf[8] * czs + Tf[11];
        let cx = 0, cy = 0, cz = 0;
        for (const { g, i } of regions[ti]) {
          skinPoint(mats, g.getAttribute('position'), g.getAttribute('skinIndex'), g.getAttribute('skinWeight'), i, v);
          v.multiplyScalar(uScale).add(off);
          cx += v.x; cy += v.y; cz += v.z;
        }
        const inv = 1 / Math.max(1, regions[ti].length);
        cx *= inv; cy *= inv; cz *= inv;
        const offset = Math.hypot(bx - cx, by - cy, bz - cz);

        // 2. tilt: capsule axis (Tf·up) vs the region's principal direction
        const ux = Tf[3], uy = Tf[4], uz = Tf[5];
        const ul = Math.hypot(ux, uy, uz) || 1;
        // principal axis of the region (power iteration on the covariance)
        let sxx = 0, sxy = 0, sxz = 0, syy = 0, syz = 0, szz = 0;
        for (const { g, i } of regions[ti]) {
          skinPoint(mats, g.getAttribute('position'), g.getAttribute('skinIndex'), g.getAttribute('skinWeight'), i, v);
          v.multiplyScalar(uScale).add(off);
          const dx = v.x - cx, dy = v.y - cy, dz = v.z - cz;
          sxx += dx * dx; sxy += dx * dy; sxz += dx * dz;
          syy += dy * dy; syz += dy * dz; szz += dz * dz;
        }
        let px = 0, py = 1, pz = 0;
        for (let it = 0; it < 12; it++) {
          const nx = sxx * px + sxy * py + sxz * pz;
          const ny = sxy * px + syy * py + syz * pz;
          const nz = sxz * px + syz * py + szz * pz;
          const l = Math.hypot(nx, ny, nz) || 1;
          px = nx / l; py = ny / l; pz = nz / l;
        }
        const dotv = (ux / ul) * px + (uy / ul) * py + (uz / ul) * pz;
        const tilt = Math.acos(Math.min(1, Math.abs(dotv))) * DEG;

        // 3. cover: pull each region vert into static space and run the unit capsule test
        let inside = 0, worst = 0;
        for (const { g, i } of regions[ti]) {
          skinPoint(mats, g.getAttribute('position'), g.getAttribute('skinIndex'), g.getAttribute('skinWeight'), i, v);
          v.multiplyScalar(uScale).add(off);
          const qx = TInv[0] * v.x + TInv[3] * v.y + TInv[6] * v.z + TInv[9];
          const qy = TInv[1] * v.x + TInv[4] * v.y + TInv[7] * v.z + TInv[10];
          const qz = TInv[2] * v.x + TInv[5] * v.y + TInv[8] * v.z + TInv[11];
          const nx = (qx - cxs) / rx, ny = qy / ry, nz = (qz - czs) / rz;
          const ay0 = ty0 / ry, ay1 = ty1 / ry;
          const cyy = Math.min(Math.max(ny, ay0), ay1);
          const d = Math.hypot(nx, ny - cyy, nz);
          if (d <= 1) inside++;
          if (d > worst) worst = d;
        }
        const cover = regions[ti].length ? inside / regions[ti].length : 1;
        row.push({ offset, tilt, cover, worst, n: regions[ti].length });
        const t = perClipTotals[ci];
        t.n++;
        t.offSum += offset; t.offMax = Math.max(t.offMax, offset);
        t.tiltSum += tilt; t.tiltMax = Math.max(t.tiltMax, tilt);
        t.coverSum += cover; t.coverMin = Math.min(t.coverMin, cover);
      }
      if (verbose) {
        const parts2 = row.map((r, k) => `t${k} off=${r.offset.toFixed(3)} tilt=${r.tilt.toFixed(0)}° cover=${(r.cover * 100).toFixed(0)}%`);
        console.log(`  ${CLIP_NAMES[ci].padEnd(24)} f${String(f).padStart(3)} ${parts2.join(' | ')}`);
      }
    }
  }
  for (let ci = 0; ci < CLIP_NAMES.length; ci++) {
    const t = perClipTotals[ci];
    if (!t.n) continue;
    console.log(`  ${CLIP_NAMES[ci].padEnd(24)} offset avg/max ${(t.offSum / t.n).toFixed(3)}/${t.offMax.toFixed(3)} m` +
      `  tilt avg/max ${(t.tiltSum / t.n).toFixed(1)}/${t.tiltMax.toFixed(1)}°` +
      `  cover avg/min ${((t.coverSum / t.n) * 100).toFixed(1)}%/${(t.coverMin * 100).toFixed(1)}%`);
  }
}
