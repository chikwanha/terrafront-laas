/**
 * P375: measure the STANDING silhouette under the game's REAL normalisation —
 * nScale from the tallest baked frame, feet offset from idle frame 0. Prints a
 * per-10 cm band table so ENEMY_HIT_TIERS can be laid out against what the
 * player actually sees (not a per-frame renormalised fantasy).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const MODEL = join(ROOT, 'public', 'models', 'zombie', 'zombie_lod.glb');
const ANIMS = join(ROOT, 'public', 'models', 'zombie', 'zombie_anim.glb');
const ENEMY_HEIGHT = 1.75;
const FPS = 15;

function stripTextures(buf) {
  const dv = new DataView(buf); const jl = dv.getUint32(12, true);
  const j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
  delete j.images; delete j.textures; delete j.samplers;
  for (const m of j.materials ?? []) {
    if (m.pbrMetallicRoughness) {
      delete m.pbrMetallicRoughness.baseColorTexture;
      delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture;
  }
  let str = JSON.stringify(j); while (str.length % 4) str += ' ';
  const bytes = new TextEncoder().encode(str);
  const rest = new Uint8Array(buf, 20 + jl);
  const out = new Uint8Array(12 + 8 + bytes.length + rest.length);
  const odv = new DataView(out.buffer);
  out.set(new Uint8Array(buf, 0, 12), 0);
  odv.setUint32(8, out.length, true); odv.setUint32(12, bytes.length, true);
  odv.setUint32(16, 0x4e4f534a, true); out.set(bytes, 20); out.set(rest, 20 + bytes.length);
  return out.buffer;
}
const load = (f) => {
  const raw = readFileSync(f);
  return new Promise((res, rej) =>
    new GLTFLoader().parse(stripTextures(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), '', res, rej));
};
const gltf = await load(MODEL); const anims = await load(ANIMS);
const clips = new Map();
for (const c of [...gltf.animations, ...anims.animations]) clips.set(c.name, c);
const scene = gltf.scene; scene.updateMatrixWorld(true);
const rootInv = scene.matrixWorld.clone().invert();
const meshes = []; scene.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
const bones = meshes[0].skeleton.bones;
const bindInv = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert());
const verts = [];
for (const mesh of meshes) {
  const t = new Matrix4().compose(
    new Vector3().setFromMatrixPosition(mesh.matrixWorld),
    new Quaternion().setFromRotationMatrix(mesh.matrixWorld), new Vector3(1, 1, 1));
  const m = new Matrix4().multiplyMatrices(rootInv, t);
  const p = mesh.geometry.getAttribute('position');
  const si = mesh.geometry.getAttribute('skinIndex'); const sw = mesh.geometry.getAttribute('skinWeight');
  const v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).applyMatrix4(m);
    verts.push({ x: v.x, y: v.y, z: v.z, j: [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)],
      w: [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)] });
  }
}
const mixer = new AnimationMixer(scene);
function posePoints(name, t) {
  mixer.stopAllAction();
  mixer.clipAction(clips.get(name)).play();
  mixer.setTime(t); scene.updateMatrixWorld(true);
  const mats = bones.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).multiply(bindInv[bones.indexOf(b)]));
  const pts = [];
  for (const v of verts) {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < 4; k++) {
      const w = v.w[k]; if (w <= 0) continue;
      const e = mats[v.j[k]].elements;
      x += (e[0]*v.x+e[4]*v.y+e[8]*v.z+e[12])*w;
      y += (e[1]*v.x+e[5]*v.y+e[9]*v.z+e[13])*w;
      z += (e[2]*v.x+e[6]*v.y+e[10]*v.z+e[14])*w;
    }
    pts.push({ x, y, z });
  }
  return pts;
}
function bbox(pts) {
  let a=Infinity,b=-Infinity,c=Infinity,d=-Infinity,e=Infinity,f=-Infinity;
  for (const p of pts) { a=Math.min(a,p.x);b=Math.max(b,p.x);c=Math.min(c,p.y);d=Math.max(d,p.y);e=Math.min(e,p.z);f=Math.max(f,p.z); }
  return { minX:a,maxX:b,minY:c,maxY:d,minZ:e,maxZ:f,h:d-c };
}
const SPECS = [
  ['idle','zombie_idle_loop_fit'],['walk','zombie_walk_fwd_loop_fit'],['attack','zombie attack_fit'],
  ['death','zombie death_fit'],['scream','zombie scream_fit'],['walkAlt','zombie walk_fit'],
];
let tallest = 0;
for (const [key,name] of SPECS) {
  const clip = clips.get(name); if (!clip) continue;
  const count = Math.ceil(clip.duration*FPS)+1;
  for (let i=0;i<count;i++) tallest = Math.max(tallest, bbox(posePoints(name,i/FPS)).h);
}
const nScale = ENEMY_HEIGHT / tallest;
const idle0 = posePoints('zombie_idle_loop_fit', 0);
const ib = bbox(idle0);
console.log(`[game norm] tallest raw h=${tallest.toFixed(3)}  nScale=${nScale.toFixed(4)}`);
console.log(`[game norm] idle t=0 raw y ${ib.minY.toFixed(3)}..${ib.maxY.toFixed(3)} (h=${ib.h.toFixed(3)})`);
console.log(`[game norm] STANDING drawn y 0..${(ib.h*nScale).toFixed(3)} m`);

const drawn = idle0.map((p) => ({ x:(p.x-(ib.minX+ib.maxX)/2)*nScale, y:(p.y-ib.minY)*nScale, z:(p.z-(ib.minZ+ib.maxZ)/2)*nScale }));
console.log('\n  y(m)   halfWidth   depth    zmin    zmax   verts');
for (let band=0; band<Math.ceil(1.6/0.1); band++) {
  const lo=band*0.1, hi=lo+0.1;
  let hw=0,zmin=Infinity,zmax=-Infinity,n=0;
  for (const p of drawn) {
    if (p.y<lo||p.y>=hi) continue;
    hw=Math.max(hw,Math.abs(p.x)); zmin=Math.min(zmin,p.z); zmax=Math.max(zmax,p.z); n++;
  }
  if (n) console.log(`  ${((lo+hi)/2).toFixed(2)}  ${hw.toFixed(3).padStart(9)}  ${(zmax-zmin).toFixed(3).padStart(6)}  ${zmin.toFixed(3).padStart(6)}  ${zmax.toFixed(3).padStart(6)}  ${String(n).padStart(5)}`);
}
