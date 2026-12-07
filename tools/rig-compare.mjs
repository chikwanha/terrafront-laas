// Compare two rigs' BIND poses by geometry, not by local axis frames.
//
// Why geometry: these GLBs are armature-space exports. A clip's channels are
// node-local, and in the bind pose every local channel is "no rotation", so a
// bone's world rotation IS the clip's pose delta. Copying a clip from rig A to
// rig B therefore rotates each of B's joints by the same world rotation around
// B's own joint position. That is exact when (a) the hierarchies agree and
// (b) the two bind poses point the same way. This tool answers both from
// numbers: normalised joint positions, and the direction each joint's segment
// points in the bind pose.
//
// Usage: node tools/rig-compare.mjs <rigA.glb> <rigB.glb> [--height-a=..] [--height-b=..]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

function readGlb(path) {
  const buf = readFileSync(path);
  const total = buf.readUInt32LE(8);
  let off = 12; let json = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(buf.subarray(off + 8, off + 8 + len)));
    off += 8 + len + ((len % 4) ? 4 - (len % 4) : 0);
  }
  return json;
}

function fromTrs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}
function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const deg = (r) => r * 180 / Math.PI;

function buildRig(path) {
  const g = readGlb(path);
  const parentOf = new Array(g.nodes.length).fill(-1);
  g.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => { parentOf[c] = i; }));
  const world = new Array(g.nodes.length);
  const localOf = (n) => (n.matrix ? Array.from(n.matrix) : fromTrs(n.translation, n.rotation, n.scale));
  const build = (i) => {
    if (world[i]) return world[i];
    const p = parentOf[i];
    world[i] = p >= 0 ? mul(build(p), localOf(g.nodes[i])) : localOf(g.nodes[i]);
    return world[i];
  };
  g.nodes.forEach((_, i) => build(i));
  const joints = new Set();
  for (const s of g.skins ?? []) for (const j of s.joints) joints.add(j);
  const pos = (i) => [world[i][12], world[i][13], world[i][14]];
  return { g, world, parentOf, joints, pos, name: (i) => g.nodes[i].name, children: (i) => g.nodes[i].children ?? [] };
}

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const opts = new Map(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => a.replace(/^--/, '').split('=')));

const SLOTS = [
  ['hips', ['hips', 'pelvis']],
  ['spine1', ['spine', 'spine_01']],
  ['spine2', ['spine1', 'spine_02']],
  ['spine3', ['spine2', 'spine_03']],
  ['neck', ['neck', 'neck_01']],
  ['head', ['head']],
  ['lShoulder', ['leftshoulder', 'clavicle_l']],
  ['lUpperArm', ['leftarm', 'upperarm_l']],
  ['lLowerArm', ['leftforearm', 'lowerarm_l']],
  ['lHand', ['lefthand', 'hand_l']],
  ['rShoulder', ['rightshoulder', 'clavicle_r']],
  ['rUpperArm', ['rightarm', 'upperarm_r']],
  ['rLowerArm', ['rightforearm', 'lowerarm_r']],
  ['rHand', ['righthand', 'hand_r']],
  ['lUpLeg', ['leftupleg', 'thigh_l']],
  ['lLeg', ['leftleg', 'calf_l']],
  ['lFoot', ['leftfoot', 'foot_l']],
  ['lToe', ['lefttoebase', 'ball_l']],
  ['rUpLeg', ['rightupleg', 'thigh_r']],
  ['rLeg', ['rightleg', 'calf_r']],
  ['rFoot', ['rightfoot', 'foot_r']],
  ['rToe', ['righttoebase', 'ball_r']],
];
const canon = (s) => String(s).toLowerCase().replace(/^mixamorig:?/, '').replace(/_armature$/, '').replace(/[^a-z0-9_]/g, '');
const slotOf = new Map();
for (const [slot, aliases] of SLOTS) for (const a of aliases) slotOf.set(a, slot);

function clean(name, r) {
  const s = slotOf.get(canon(name));
  return s ?? null;
}

const A = buildRig(args[0]);
const B = buildRig(args[1]);

// Index joints by slot; a rig may carry several skeletons (the man has 4), so
// take the first joint that resolves for each slot.
function indexSlots(r) {
  const out = new Map();
  for (const j of r.joints) {
    const s = clean(r.name(j), r);
    if (s && !out.has(s)) out.set(s, j);
  }
  return out;
}
const sa = indexSlots(A);
const sb = indexSlots(B);

function heightOf(r, idx) {
  let minY = Infinity; let maxY = -Infinity;
  for (const j of idx.values()) { const p = r.pos(j); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  return { minY, maxY, span: maxY - minY };
}

console.log(`A = ${basename(args[0])} slots=${sa.size}`);
console.log(`B = ${basename(args[1])} slots=${sb.size}`);

// Heights: joints alone stop at the head bone, so normalise by the crown instead
// (the caller passes the measured T-pose heights).
const hA = Number(opts.get('height-a') ?? 0) || heightOf(A, sa).maxY;
const hB = Number(opts.get('height-b') ?? 0) || heightOf(B, sb).maxY;

// Per-slot: normalised joint position (fraction of crown height) and the
// bind-pose direction of the segment to its first mappable child.
const childOf = (r, sIdx, slot) => {
  const j = sIdx.get(slot);
  if (j === undefined) return null;
  for (const c of r.children(j)) {
    if (r.joints.has(c)) return c;
  }
  return null;
};
const NEXT = { hips: 'spine1', spine1: 'spine2', spine2: 'spine3', spine3: 'neck', neck: 'head',
  lShoulder: 'lUpperArm', lUpperArm: 'lLowerArm', lLowerArm: 'lHand',
  rShoulder: 'rUpperArm', rUpperArm: 'rLowerArm', rLowerArm: 'rHand',
  lUpLeg: 'lLeg', lLeg: 'lFoot', lFoot: 'lToe',
  rUpLeg: 'rLeg', rLeg: 'rFoot', rFoot: 'rToe' };

console.log(`\nslot        nameA / nameB                                  pos/height (A → B, m @ A's scale)   segment dir err`);
let worstDir = 0;
for (const [slot] of SLOTS) {
  const ja = sa.get(slot); const jb = sb.get(slot);
  if (ja === undefined || jb === undefined) {
    console.log(`${slot.padEnd(11)} ${(ja === undefined ? 'MISSING in A' : 'MISSING in B')}`);
    continue;
  }
  const pa = A.pos(ja); const pb = B.pos(jb);
  const ka = hA / (heightOf(A, sa).maxY || 1);
  const kb = hB / (heightOf(B, sb).maxY || 1);
  const nan = [`${(pa[0] / hA).toFixed(3)},${(pa[1] / hA).toFixed(3)},${(pa[2] / hA).toFixed(3)}`,
    `${(pb[0] / hB).toFixed(3)},${(pb[1] / hB).toFixed(3)},${(pb[2] / hB).toFixed(3)}`];
  let dirErr = null;
  const na = NEXT[slot]; const nb = NEXT[slot];
  if (na) {
    const ca = childOf(A, sa, slot); const cb = childOf(B, sb, slot);
    if (ca !== null && cb !== null) {
      const da = norm(sub(A.pos(ca), pa));
      const db = norm(sub(B.pos(cb), pb));
      dirErr = deg(Math.acos(Math.max(-1, Math.min(1, dot(da, db)))));
      worstDir = Math.max(worstDir, dirErr);
    }
  }
  void ka; void kb;
  console.log(`${slot.padEnd(11)} ${(A.name(ja) + ' / ' + B.name(jb)).padEnd(50)} ${nan[0].padEnd(22)} -> ${nan[1].padEnd(22)} ${dirErr === null ? '   -  ' : dirErr.toFixed(1).padStart(6)}`);
}
console.log(`\nworst bind-segment direction error: ${worstDir.toFixed(1)} deg`);

// Hierarchy equality: does every mapped slot's parent chain agree slot-wise?
let hierOk = 0; let hierBad = 0;
for (const [slot] of SLOTS) {
  const ja = sa.get(slot); const jb = sb.get(slot);
  if (ja === undefined || jb === undefined) continue;
  const pa = A.parentOf[ja]; const pb = B.parentOf[jb];
  const saP = pa >= 0 ? clean(A.name(pa), A) : '(root)';
  const sbP = pb >= 0 ? clean(B.name(pb), B) : '(root)';
  if (saP === sbP) hierOk++; else { hierBad++; console.log(`  hierarchy mismatch at ${slot}: A parent ${A.name(pa) || '(root)'} -> ${saP} | B parent ${B.name(pb) || '(root)'} -> ${sbP}`); }
}
console.log(`hierarchy: ${hierOk} slots agree, ${hierBad} disagree`);
