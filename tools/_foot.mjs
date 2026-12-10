import { readFileSync } from 'node:fs';
import { AnimationMixer, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const f = process.argv[2];
const buf = readFileSync(f);
const g = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
const clip = g.animations[0];
const mixer = new AnimationMixer(g.scene);
mixer.clipAction(clip).play();
const find = (n) => { let b = null; g.scene.traverse((o) => { if (!b && o.name === n) b = o; }); return b; };
const fl = find('foot_l'), fr = find('foot_r'), bl = find('ball_l'), pel = find('pelvis');
const p = new Vector3();
console.log(`${f.split('/').pop()} "${clip.name}" dur=${clip.duration.toFixed(3)}`);
console.log(' t     | fL.y  fL.z  | fR.y  fR.z  | ballL.y | pelvis.y');
for (let i = 0; i <= 24; i++) {
  const t = clip.duration * i / 24;
  mixer.setTime(t);
  g.scene.updateMatrixWorld(true);
  const row = [t.toFixed(2).padStart(5)];
  for (const b of [fl, fr]) { b.getWorldPosition(p); row.push(p.y.toFixed(3), p.z.toFixed(3)); }
  bl.getWorldPosition(p); row.push(p.y.toFixed(3));
  pel.getWorldPosition(p); row.push(p.y.toFixed(3));
  console.log(row.join(' '));
}
