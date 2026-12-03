/**
 * Footstep splash — airborne crown sheets, droplets and surface foam when a
 * player plants a foot in shallow water.
 *
 * P286 follow-up (case review docs/20261203_042644_foot-splash-case-review.md):
 * the first version was a camera-facing soft disc with a hardcoded teal
 * emissive — it read as a white particle effect, not water. The reference
 * (Star Wars Jedi: Fallen Order, Simon Trümpler's breakdown) builds small
 * splashes from MESH sheets with a refractive shader, and only uses classic
 * particles for the tiny droplets; splash is also gated by intensity and a
 * cooldown, not fired on every step.
 *
 * This module keeps ONE instanced draw (Phase-7 submit budget) but splits each
 * footfall burst into three layers driven by a per-instance `type`:
 *   type 0 — crown sheets: upright petals in WORLD space (not billboards), so
 *            they have a real silhouette from the side; cupped outward.
 *   type 1 — droplets: small billboard spheres, ballistic under gravity.
 *   type 2 — foam: flat discs on the water plane, spreading then fading.
 *
 * Lighting follows the scene pipeline exactly (AGENT.md §5/§9): a
 * MeshStandardNodeMaterial whose diffuse albedo is LIT by the sun/CSM/GI, sky
 * reflection sampled from the SAME atmosphere LUT the water surface uses,
 * screen-space refraction from viewportSharedTexture, and an irradiance probe
 * so foam in cliff shade goes dim-but-coloured, never black. All values stay
 * scene-linear; PostStack applies AgX + auto-exposure to everything. No
 * hardcoded emissive colour. `bindLighting()` is called by TerrainScene once
 * the atmosphere + GI exist (game is installed BEFORE the scene is built).
 *
 * Compute only dispatches while droplets are alive; zero idle cost.
 *
 * Source lineage: three.js official `webgpu_compute_particles.html` (MIT) for
 * the instancedArray + compute integration, the Jedi breakdown for the layer
 * design, and this repo's WaterMaterial / Particles for the lighting hooks.
 */

import { DoubleSide, InstancedMesh, PlaneGeometry, Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import { IrradianceNode, MeshStandardNodeMaterial } from 'three/webgpu';
import type { ComputeNode, Renderer } from 'three/webgpu';
import {
  Fn,
  If,
  cameraPosition,
  clamp,
  float,
  instanceIndex,
  instancedArray,
  mix,
  positionLocal,
  positionWorld,
  reflect,
  screenUV,
  smoothstep,
  time,
  transformNormalToView,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
  viewportSharedTexture,
} from 'three/tsl';
import { fbm2, hash13 } from '../gpu/noise/NoiseTSL';
import type { ProbeGI } from '../gpu/passes/ProbeGI';
import type { Atmosphere } from '../sky/Atmosphere';
import type { NF, NV3, NV4 } from '../gpu/TSLTypes';

const COUNT = 512;
/** one footfall = 12 crown sheets + 16 droplets + 8 foam discs (P290) */
const PER_DROP = 36;
const GRAVITY = 9.8;

export class FootSplash {
  readonly mesh: InstancedMesh;
  private readonly mat: MeshStandardNodeMaterial;
  private readonly spawnK: ComputeNode;
  private readonly stepK: ComputeNode;
  /** x,y,z of the last footfall — y is the water surface, used as kill plane */
  private readonly uOrigin = uniform(new Vector3());
  private readonly uPower = uniform(1);
  private readonly uCursor = uniform(0);
  private readonly uDt = uniform(0.016);
  private readonly uCamRight = uniform(new Vector3(1, 0, 0));
  private readonly uCamUp = uniform(new Vector3(0, 1, 0));
  private cursor = 0;
  /** seconds left with live sprites — time-based, so high refresh rates can't sleep early */
  private live = 0;
  /** cached node inputs for bindLighting() — set once in the constructor */
  private nWorld!: NV3;
  private foamMask!: NF;
  private crownMask!: NF;

  constructor() {
    // pos = (x,y,z,life), vel = (vx,vy,vz,ttl), meta = (type, angle, scale, seed)
    const pos = instancedArray(COUNT, 'vec4');
    const vel = instancedArray(COUNT, 'vec4');
    const meta = instancedArray(COUNT, 'vec4');

    // ---- spawn: one burst into the next 32 ring slots --------------------------
    this.spawnK = Fn(() => {
      const i = instanceIndex;
      const rel = float(i).sub(this.uCursor).mod(COUNT);
      If(rel.lessThan(PER_DROP), () => {
        const k = rel;
        const r1 = hash13(vec3(float(i), time.mul(61.7), 3.1));
        const r2 = hash13(vec3(time.mul(47.3), float(i), 7.7));
        const r3 = hash13(vec3(float(i).mul(1.93), 11.3, time.mul(53.9)));
        const r4 = hash13(vec3(float(i).mul(0.77), 31.7, time.mul(29.1)));
        // 0 = crown sheet, 1 = droplet, 2 = foam disc
        // P290: more, smaller crown petals — a fine spray ring instead of
        // a few oversized sheets (owner: "冠片形状太大不够细腻").
        const type = k.lessThan(12).select(0, k.lessThan(28).select(1, 2));
        const ang = r1.mul(Math.PI * 2);
        const crown = k.lessThan(12);
        const foam = type.greaterThan(1.5);
        // Crown sheets are placed AROUND the foot, each facing outward at a
        // distinct angle — a ring of petals, not a single centred disc.
        const petal = k.div(12).floor().add(r1.mul(0.25)).mul(Math.PI / 6);
        const dir = crown.select(petal, ang);
        const rad = crown.select(float(0.1).add(r2.mul(0.12)), r2.mul(0.32));
        const px = dir.cos().mul(rad);
        const pz = dir.sin().mul(rad);
        // P289: .w carries THIS burst's own water-surface height. The step
        // kernel must not read one global kill plane — up to 6 bursts are
        // alive at once (1.5 s TTL / 0.26 s cooldown) across changing water.
        // P288: spawn ABOVE the water plane. At y≈0 a sheet/droplet has its
        // lower half clipped by the depth-writing water surface (owner:
        // "水花不要被裁切") — lifting the base fixes the silhouette.
        const py = foam.select(float(0.05), float(0.14).add(r4.mul(0.12)));
        // Droplets launch up and out; crown sheets lean out but barely rise;
        // foam only spreads horizontally.
        const rise = crown
          ? float(0.7).add(r3.mul(0.6))
          : (foam ? float(0) : float(1.7).add(r3.mul(1.8)));
        const out = crown
          ? float(0.9).add(r2.mul(0.8))
          : (foam ? float(0.35).add(r2.mul(0.5)) : float(0.5).add(r2.mul(1.0)));
        // P288: longer lives (owner: "水花消失改慢点") — sheets 0.7–1.05 s,
        // droplets 0.9–1.45 s, foam 0.9–1.5 s.
        const life = foam
          ? float(0.9).add(r3.mul(0.6))
          : (crown ? float(0.7).add(r3.mul(0.35)) : float(0.9).add(r3.mul(0.55)));
        // P290: crown 0.24–0.40 m → 0.09–0.16 m (owner: too big). Combined
        // with 12 petals instead of 8, the ring reads as fine broken water.
        const scale = crown
          ? float(0.09).add(r4.mul(0.07))
          : (foam ? float(0.15).add(r4.mul(0.15)) : float(0.03).add(r4.mul(0.035)));
        pos.element(i).assign(vec4(
          this.uOrigin.x.add(px), this.uOrigin.y.add(py), this.uOrigin.z.add(pz), life,
        ));
        vel.element(i).assign(vec4(
          dir.cos().mul(out).mul(this.uPower),
          rise.mul(this.uPower),
          dir.sin().mul(out).mul(this.uPower),
          life,
        ));
        meta.element(i).assign(vec4(type, dir, scale, this.uOrigin.y));
      });
    })().compute(COUNT);
    this.spawnK.setName('footSplashSpawn');

    // ---- ballistic step ---------------------------------------------------------------
    this.stepK = Fn(() => {
      const i = instanceIndex;
      const P = pos.element(i);
      const V = vel.element(i);
      const M = meta.element(i);
      const life = P.w.toVar();
      If(life.greaterThan(0), () => {
        const foam = M.x.greaterThan(1.5);
        // P289: this burst's OWN water surface (meta.w), not the singleton
        // uOrigin which the newest footfall overwrites.
        const surfY = M.w;
        const p = P.xyz.toVar();
        const v = V.xyz.toVar();
        // Foam rides the surface and slows; sheets and droplets fall.
        const g = foam.select(0, GRAVITY);
        v.y.assign(v.y.sub(float(g).mul(this.uDt)));
        p.addAssign(v.mul(this.uDt));
        v.x.mulAssign(foam.select(0.94, 1));
        v.z.mulAssign(foam.select(0.94, 1));
        // P290: foam was still clipped on sloped banks — its disc expands up
        // to 0.72 m, so the 30 mm lift vanished where the bed rises. Lift to
        // 50 mm AND tighten the expansion (see foamR) to keep the rim wet.
        p.y.assign(foam.select(surfY.add(0.05), p.y));
        const next = life.sub(this.uDt);
        // P288: a droplet hitting the water used to snap to life=0 in one
        // frame — a visible hard cut. On contact, keep a short 0.18 s tail and
        // let opacityNode fade it; pin y to the surface so it can't sink
        // THROUGH the depth-writing water (that was the "裁切" clipping).
        // P290 ROOT CAUSE of the remaining clipping: droplets were pinned to
        // waterY + 0.03 m, but a droplet's radius is up to 0.065 m — its lower
        // half was BELOW the depth-writing water surface and got cut off.
        // Lift a droplet by its own radius (M.z) plus margin; crown sheets
        // have their base at P.y, so they only need the small flat lift.
        const hit = p.y.lessThan(surfY).and(foam.not());
        const isDrop = M.x.greaterThan(0.5).and(M.x.lessThan(1.5));
        const hitLift = isDrop.select(M.z.add(0.025), float(0.03));
        p.y.assign(hit.select(surfY.add(hitLift), p.y));
        const tail = next.min(float(0.18));
        const remain = hit.select(tail, next);
        const dead = remain.lessThanEqual(0);
        pos.element(i).assign(vec4(p, dead.select(float(0), remain)));
        vel.element(i).assign(vec4(v, V.w));
      });
    })().compute(COUNT);
    this.stepK.setName('footSplashStep');

    // ---- render: three silhouettes in one instanced draw --------------------------
    const P = pos.element(instanceIndex) as unknown as NV4;
    const V = vel.element(instanceIndex) as unknown as NV4;
    const M = meta.element(instanceIndex) as unknown as NV4;
    const life = P.w;
    const ttl = V.w;
    const alive = life.greaterThan(0);
    const age01 = float(1).sub(life.div(ttl.max(0.001)));
    const isCrown = M.x.lessThan(0.5).select(float(1), float(0));
    const isDroplet = M.x.greaterThan(0.5).and(M.x.lessThan(1.5)).select(float(1), float(0));
    const isFoam = M.x.greaterThan(1.5).select(float(1), float(0));
    this.foamMask = isFoam as NF;
    this.crownMask = isCrown as NF;

    const u = positionLocal.x;
    const v = positionLocal.y.add(0.5); // 0 at base → 1 at tip
    const s = M.z;
    // Crown petal: upright in WORLD space, facing `angle`, cupped outward at
    // the top. Real width/height and a bent profile → reads as a water sheet
    // from the side instead of a camera-facing round sticker.
    const dir = vec3(M.y.cos(), 0, M.y.sin()) as unknown as NV3;
    const side = vec3(M.y.sin().negate(), 0, M.y.cos()) as unknown as NV3;
    // P290: taper the petal to a point near the rim and make it taller and
    // more cupped — a thin splinter of water, not a fat rectangular flag.
    const bend = v.mul(v).mul(s.mul(0.7));
    const crownPos = P.xyz
      .add(side.mul(u.mul(s).mul(float(1).sub(v.mul(0.62)))))
      .add(dir.mul(bend))
      .add(vec3(0, v.mul(s.mul(1.9)), 0));
    const crownN = vec3(
      dir.x.mul(v.mul(-0.7)),
      float(1),
      dir.z.mul(v.mul(-0.7)),
    ).normalize() as unknown as NV3;
    // Droplet: small billboard sphere (normal faces the camera).
    const dropSize = s.mul(2);
    const right = vec3(this.uCamRight) as unknown as NV3;
    const up = vec3(this.uCamUp) as unknown as NV3;
    const dropPos = P.xyz
      .add(right.mul(u.mul(dropSize)))
      .add(up.mul(positionLocal.y.mul(dropSize)));
    const toCam = cameraPosition.sub(P.xyz).normalize();
    // Foam: flat disc on the surface, expanding with age.
    // P290: 1.4→0.6 expansion — a huge disc drifted over rising bed heights
    // and lost its rim below the water (the other clipping source).
    const foamR = s.mul(float(1).add(age01.mul(0.6)));
    const foamPos = vec3(
      P.x.add(u.mul(foamR)),
      P.y,
      P.z.add(positionLocal.y.mul(foamR)),
    );
    const foamN = vec3(0, 1, 0) as unknown as NV3;

    const mat = new MeshStandardNodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.metalness = 0;
    // P289: foam is matte, water sheets glossy (Epic: foam modifies roughness).
    // A single 0.11 made foam read as shiny plastic.
    mat.roughnessNode = mix(float(0.08), float(0.65), isFoam);
    mat.positionNode = crownPos
      .mul(isCrown)
      .add(dropPos.mul(isDroplet))
      .add(foamPos.mul(isFoam)) as unknown as NV3;
    const nWorld = crownN
      .mul(isCrown)
      .add(toCam.mul(isDroplet))
      .add(foamN.mul(isFoam))
      .normalize() as unknown as NV3;
    this.nWorld = nWorld;
    mat.normalNode = transformNormalToView(nWorld);

    // Diffuse = LIT ALBEDO (never emissive). P288: the crown sheets used to
    // carry zero diffuse and were pure refraction — which renders them almost
    // identical to the water behind, i.e. invisible (owner: "冠片没看出来").
    // Giving them a pale teal albedo lets the scene sun/CSM/GI actually shade
    // their cupped silhouette, so they read as water SHEETS, not empty holes.
    const albedo = vec3(0.78, 0.84, 0.86)
      .mul(isFoam)
      .add(vec3(0.56, 0.74, 0.78).mul(isCrown.mul(0.85))) as unknown as NV3;
    mat.colorNode = albedo;
    // Default emissive until bindLighting() wires the atmosphere: a very dim
    // neutral, scene-linear value so an unbound scene still shows something.
    mat.emissiveNode = vec3(0.05, 0.055, 0.058).mul(isCrown.add(isDroplet)) as unknown as NV3;

    // P289: the old radial mask was built for round billboards. On a crown
    // petal uv.y≈1 IS the cupped rim — radial drove it to alpha 0, which is
    // why the crown stayed invisible even after P288 gave it an albedo.
    // Crown now gets its own mask: soft left/right edges, quick base fade,
    // and only the last 6 % of the tip feathered. Foam keeps a noise-warped
    // radial edge so it no longer reads as a perfect geometric disc.
    const q = uv().sub(0.5).mul(2);
    const foamNoise = fbm2(q.mul(2.6).add(vec2(M.y.mul(7.3), M.y.mul(11.1))), 3);
    const foamRadial = q.length().add(foamNoise.sub(0.5).mul(0.42));
    const roundSoft = smoothstep(1, 0.28, foamRadial);
    const crownEdge = smoothstep(1, 0.5, q.x.abs());
    const crownBase = smoothstep(0, 0.1, uv().y);
    const crownTip = smoothstep(1, 0.94, uv().y);
    const crownSoft = crownEdge.mul(crownBase).mul(crownTip);
    const soft = mix(roundSoft, crownSoft, isCrown);
    // P290: key the fade to ABSOLUTE remaining life, not life/ttl. When a
    // droplet hit the water its life was cut to 0.18 s while ttl stayed ~1.4,
    // so life/ttl collapsed to 0.12 and the old fade dropped it from opaque
    // to 34 % in ONE frame — a visible pop that read as clipping.
    const fade = smoothstep(0, 0.12, life);
    // `isFoam` / `isCrown` are 0/1 f32 MASKS (not bools) — mix, never `select`,
    // or WGSL compiles `if (f32)` and the whole pipeline fails validation.
    const layerA = mix(float(1), age01.mul(0.7).add(0.3), isFoam);
    mat.opacityNode = alive.select(soft.mul(fade).mul(layerA).mul(0.88), float(0)) as NF;

    this.mat = mat;
    const mesh = new InstancedMesh(geo(), mat, COUNT);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 6; // after the transparent water surface
    this.mesh = mesh;
  }

  /**
   * Wire the splash into the scene lighting. Called by TerrainScene AFTER the
   * atmosphere LUTs and probe field exist but BEFORE the first render, so the
   * node material compiles with the final graph.
   */
  bindLighting(atm: Atmosphere, gi: ProbeGI | null): void {
    const n = this.nWorld;
    const viewDir = cameraPosition.sub(positionWorld).normalize();
    const rdir = reflect(viewDir.negate(), n);
    // Screen-space refraction: bend the lookup by the sprite normal, same
    // idiom as WaterMaterial — no new scene pass, no extra draw call.
    const refrUv = clamp(screenUV.add(n.xz.mul(0.022)), 0.001, 0.999);
    const refr = (viewportSharedTexture(refrUv) as unknown as NV4).rgb;
    const sky = atm.skyColor(rdir);
    const cosT = clamp(viewDir.dot(n), 0, 1);
    const fres = float(0.04).add(float(0.96).mul(cosT.oneMinus().pow(5)));
    // Only water sheets/droplets refract+reflect; foam stays a lit albedo.
    const water = this.foamMask.oneMinus();
    // P288: crown sheets get a stronger sky term and weaker refraction than
    // droplets — pure refraction makes them transparent against the water
    // behind. A grazing sky rim makes the cupped petals catch the light.
    const crownMask = this.crownMask;
    const crownFres = fres.add(float(0.35).mul(crownMask)).clamp(0, 1);
    const sheet = mix(refr, sky, crownFres).mul(0.75);
    const drop = mix(refr, sky, fres).mul(0.9);
    this.mat.emissiveNode = mix(drop, sheet, crownMask).mul(water) as unknown as NV3;
    if (gi) {
      const irr = gi.irradiance(positionWorld as unknown as NV3, vec3(0, 1, 0) as unknown as NV3);
      (this.mat as unknown as { setupLightMap: () => unknown }).setupLightMap = () =>
        new IrradianceNode(irr as unknown as ConstructorParameters<typeof IrradianceNode>[0]);
    }
  }

  /** Spawn one footfall burst at a water-surface point. */
  spawn(renderer: Renderer, x: number, waterY: number, z: number, power = 1): void {
    this.uOrigin.value.set(x, waterY, z);
    this.uPower.value = Math.max(0.5, Math.min(1.4, power));
    this.uCursor.value = this.cursor;
    this.cursor = (this.cursor + PER_DROP) % COUNT;
    this.live = 1.6; // seconds — past the 1.5 s TTL at ANY refresh rate
    renderer.compute(this.spawnK);
  }

  update(renderer: Renderer, camera: PerspectiveCamera, dt: number): void {
    if (this.live <= 0) return;
    // P289: was `live--` (frames). At 120 fps 105 frames = 0.875 s, shorter
    // than the 1.5 s TTL, so compute slept with sprites still alive — they
    // froze mid-air. Count seconds instead.
    this.uDt.value = Math.min(Math.max(dt, 0), 0.05);
    this.live -= this.uDt.value;
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    this.uCamRight.value.set(e[0] ?? 1, e[1] ?? 0, e[2] ?? 0).normalize();
    this.uCamUp.value.set(e[4] ?? 0, e[5] ?? 1, e[6] ?? 0).normalize();
    renderer.compute(this.stepK);
  }

  stats(): { live: number; cursor: number } {
    return { live: this.live, cursor: this.cursor };
  }
}

function geo(): PlaneGeometry {
  // P289: 4×4 quads so the crown's v² bend curves smoothly at the rim
  // instead of kinking between two vertices. Still ONE instanced draw.
  return new PlaneGeometry(1, 1, 4, 4);
}

/** Module singleton — the game hook and QA probe share one pool. */
let instance: FootSplash | null = null;
export function footSplash(): FootSplash {
  if (!instance) instance = new FootSplash();
  return instance;
}
