import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function strip(buf){const dv=new DataView(buf);const jl=dv.getUint32(12,true);const j=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,20,jl)));delete j.images;delete j.textures;delete j.samplers;for(const m of j.materials??[]){if(m.pbrMetallicRoughness){delete m.pbrMetallicRoughness.baseColorTexture;delete m.pbrMetallicRoughness.metallicRoughnessTexture;}delete m.normalTexture;delete m.occlusionTexture;delete m.emissiveTexture;}let s=JSON.stringify(j);while(s.length%4)s+=' ';const bytes=new TextEncoder().encode(s);const rest=new Uint8Array(buf,20+jl);const out=new Uint8Array(12+8+bytes.length+rest.length);const o=new DataView(out.buffer);out.set(new Uint8Array(buf,0,12),0);o.setUint32(8,out.length,true);o.setUint32(12,bytes.length,true);o.setUint32(16,0x4e4f534a,true);out.set(bytes,20);out.set(rest,20+bytes.length);return out.buffer;}
const load=(f)=>new Promise((res,rej)=>new GLTFLoader().parse(strip(readFileSync(f).buffer.slice(0)),'',res,rej));
for (const file of ['zombie_lod.glb','zombie_woman.glb']) {
  const m = await load(join(ROOT,'public','models','zombie',file));
  let mesh=null; m.scene.traverse(o=>{if(o.isSkinnedMesh&&!mesh)mesh=o;});
  const bones=mesh.skeleton.bones;
  const wsum=new Float64Array(bones.length); let total=0;
  m.scene.traverse(o=>{ if(!o.isSkinnedMesh) return; const sw=o.geometry.getAttribute('skinWeight'), si=o.geometry.getAttribute('skinIndex');
    for(let i=0;i<sw.count;i++) for(let k=0;k<4;k++){const w=sw['get'+'XYZW'[k]](i); if(w>0){const b=si['get'+'XYZW'[k]](i); wsum[b]+=w; total+=w;}}});
  console.log('===',file,'verts', mesh.geometry.getAttribute('position').count, 'total weight',total.toFixed(0));
  bones.forEach((b,i)=>{ if(wsum[i]/total>0.004) console.log(String(i).padStart(3), b.name.padEnd(28), (100*wsum[i]/total).toFixed(2)+'%', 'children:', b.children.map(c=>c.name).join(',')); });
}
