/** Which capsule leaves the most skin outside, and how wide would it have to be? */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Matrix4, Vector3 } from 'three/webgpu';
import { parseHitCaps, hitCapsFor } from '../src/shared/hitCaps.js';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function strip(buf){const dv=new DataView(buf);const jl=dv.getUint32(12,true);const j=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,20,jl)));delete j.images;delete j.textures;delete j.samplers;for(const m of j.materials??[]){if(m.pbrMetallicRoughness){delete m.pbrMetallicRoughness.baseColorTexture;delete m.pbrMetallicRoughness.metallicRoughnessTexture;}delete m.normalTexture;delete m.occlusionTexture;delete m.emissiveTexture;}let s=JSON.stringify(j);while(s.length%4)s+=' ';const bytes=new TextEncoder().encode(s);const rest=new Uint8Array(buf,20+jl);const out=new Uint8Array(12+8+bytes.length+rest.length);const o=new DataView(out.buffer);out.set(new Uint8Array(buf,0,12),0);o.setUint32(8,out.length,true);o.setUint32(12,bytes.length,true);o.setUint32(16,0x4e4f534a,true);out.set(bytes,20);out.set(rest,20+bytes.length);return out.buffer;}
const load=(f)=>new Promise((res,rej)=>new GLTFLoader().parse(strip(readFileSync(f).buffer.slice(0)),'',res,rej));
function skinPoint(mats,p,si,sw,i,v){const px=p.getX(i),py=p.getY(i),pz=p.getZ(i);const w=[sw.getX(i),sw.getY(i),sw.getZ(i),sw.getW(i)];const j=[si.getX(i),si.getY(i),si.getZ(i),si.getW(i)];v.set(0,0,0);for(let k=0;k<4;k++){if(w[k]<=1e-4)continue;const e=mats[j[k]].elements;v.x+=(e[0]*px+e[4]*py+e[8]*pz+e[12])*w[k];v.y+=(e[1]*px+e[5]*py+e[9]*pz+e[13])*w[k];v.z+=(e[2]*px+e[6]*py+e[10]*pz+e[14])*w[k];}return v;}
const table=parseHitCaps(readFileSync(join(ROOT,'public','data','hitcaps.bin')));
const q=(a,p)=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.round((s.length-1)*p))];};
for (const [file,vi,extraF] of [['zombie_lod.glb',0,'zombie_anim.glb'],['zombie_woman.glb',1,null]]) {
  const model=await load(join(ROOT,'public','models','zombie',file));
  const extra=extraF?await load(join(ROOT,'public','models','zombie',extraF)):null;
  const clips=new Map(); for(const c of [...model.animations,...(extra?.animations??[])])clips.set(c.name,c);
  const scene=model.scene; let mesh=null; scene.traverse(o=>{if(o.isSkinnedMesh&&!mesh)mesh=o;});
  const bones=mesh.skeleton.bones; scene.updateMatrixWorld(true);
  const rootInv=scene.matrixWorld.clone().invert();
  const bindInv=bones.map(b=>new Matrix4().multiplyMatrices(rootInv,b.matrixWorld).invert());
  const parts=[]; scene.traverse(o=>{if(!o.isSkinnedMesh)return;const g=o.geometry.clone();const w=o.matrixWorld.clone();const p=new Vector3(),rq=o.quaternion.clone(),s=new Vector3();w.decompose(p,rq,s);g.applyMatrix4(new Matrix4().multiplyMatrices(rootInv,new Matrix4().compose(p,rq,new Vector3(1,1,1))));parts.push(g);});
  const mixer=new AnimationMixer(scene);
  const idle=clips.get('zombie_idle_loop_fit')??clips.get('zombie_walk_fit');
  mixer.clipAction(idle).play(); mixer.setTime(0); scene.updateMatrixWorld(true);
  const mats=bones.map((b,i)=>new Matrix4().multiplyMatrices(rootInv,b.matrixWorld).multiply(bindInv[i]));
  const v=new Vector3(); let loY=1e9,hiY=-1e9,loX=1e9,hiX=-1e9,loZ=1e9,hiZ=-1e9;
  const verts=[];
  for(const g of parts){const p=g.getAttribute('position'),si=g.getAttribute('skinIndex'),sw=g.getAttribute('skinWeight');
    for(let i=0;i<p.count;i++){skinPoint(mats,p,si,sw,i,v);loY=Math.min(loY,v.y);hiY=Math.max(hiY,v.y);loX=Math.min(loX,v.x);hiX=Math.max(hiX,v.x);loZ=Math.min(loZ,v.z);hiZ=Math.max(hiZ,v.z);verts.push({x:v.x,y:v.y,z:v.z});}}
  const uScale=(vi===0?2.274:1.733)/Math.max(1e-3,hiY-loY);
  const off=new Vector3(-(loX+hiX)*0.5*uScale,-loY*uScale,-(loZ+hiZ)*0.5*uScale);
  const caps=hitCapsFor(table,vi);
  const dAll=caps.map(()=>[]); const miss=caps.map(()=>0); const out=[];
  for(const vv of verts){
    const dx=vv.x*uScale+off.x, dy=vv.y*uScale+off.y, dz=vv.z*uScale+off.z;
    let best=1e9, bi=-1, bd=1e9;
    for(let c=0;c<caps.length;c++){const k=caps[c];const abx=k.bx-k.ax,aby=k.by-k.ay,abz=k.bz-k.az;const rx=dx-k.ax,ry=dy-k.ay,rz=dz-k.az;const l2=abx*abx+aby*aby+abz*abz;const t=l2>1e-9?Math.min(1,Math.max(0,(rx*abx+ry*aby+rz*abz)/l2)):0;const dd=Math.hypot(rx-abx*t,ry-aby*t,rz-abz*t);dAll[c].push(dd);const gap=dd-k.r;if(gap<best){best=gap;bi=c;bd=dd;}}
    if(best>0){miss[bi]++;out.push({bi,bd,dy,dz});}
  }
  console.log('===',file,'coverage',(100*(verts.length-out.length)/verts.length).toFixed(1)+'%');
  caps.forEach((c,i)=>{const need=q(dAll[i],0.90);const need95=q(dAll[i],0.95);
    console.log(`  ${c.id.padEnd(11)} r=${c.r.toFixed(3)} needs90=${need.toFixed(3)} needs95=${need95.toFixed(3)} misses=${miss[i]} n=${dAll[i].length}`);});
}
