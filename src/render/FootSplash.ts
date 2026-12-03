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
import { hash13 } from '../gpu/noise/NoiseTSL';
import type { ProbeGI } from '../gpu/passes/ProbeGI';
import type { Atmosphere } from '../sky/Atmosphere';
import type { NF, NV3, NV4 } from '../gpu/TSLTypes';

const COUNT = 512;
/** one footfall = 6 crown sheets + 18 droplets + 8 foam discs */
const PER_DROP = 32;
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
  /** frames left with live sprites — lets update() sleep when idle */
  private live = 0;
  /** cached node inputs for bindLighting() — set once in the constructor */
  private nWorld!: NV3;
  private foamMask!: NF;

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
        const type = k.lessThan(6).select(0, k.lessThan(24).select(1, 2));
        const ang = r1.mul(Math.PI * 2);
        const crown = k.lessThan(6);
        const foam = type.greaterThan(1.5);
        // Crown sheets are placed AROUND the foot, each facing outward at a
        // distinct angle — a ring of petals, not a single centred disc.
        const petal = k.div(6).floor().add(r1.mul(0.3)).mul(Math.PI / 3);
        const dir = crown.select(petal, ang);
        const rad = crown.select(float(0.08).add(r2.mul(0.1)), r2.mul(0.32));
        const px = dir.cos().mul(rad);
        const pz = dir.sin().mul(rad);
        const py = foam.select(float(0.008), r4.mul(0.05));
        // Droplets launch up and out; crown sheets lean out but barely rise;
        // foam only spreads horizontally.
        const rise = crown
          ? float(0.5).add(r3.mul(0.7))
          : (foam ? float(0) : float(1.5).add(r3.mul(1.5)));
        const out = crown
          ? float(0.8).add(r2.mul(0.7))
          : (foam ? float(0.35).add(r2.mul(0.5)) : float(0.5).add(r2.mul(1.0)));
        const life = foam
          ? float(0.45).add(r3.mul(0.35))
          : (crown ? float(0.32).add(r3.mul(0.2)) : float(0.42).add(r3.mul(0.36)));
        const scale = crown
          ? float(0.16).add(r4.mul(0.1))
          : (foam ? float(0.12).add(r4.mul(0.12)) : float(0.025).add(r4.mul(0.03)));
        pos.element(i).assign(vec4(
          this.uOrigin.x.add(px), this.uOrigin.y.add(py), this.uOrigin.z.add(pz), life,
        ));
        vel.element(i).assign(vec4(
          dir.cos().mul(out).mul(this.uPower),
          rise.mul(this.uPower),
          dir.sin().mul(out).mul(this.uPower),
          life,
        ));
        meta.element(i).assign(vec4(type, dir, scale, r4));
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
        const p = P.xyz.toVar();
        const v = V.xyz.toVar();
        // Foam rides the surface and slows; sheets and droplets fall.
        const g = foam.select(0, GRAVITY);
        v.y.assign(v.y.sub(float(g).mul(this.uDt)));
        p.addAssign(v.mul(this.uDt));
        v.x.mulAssign(foam.select(0.94, 1));
        v.z.mulAssign(foam.select(0.94, 1));
        p.y.assign(foam.select(this.uOrigin.y.add(0.008), p.y));
        const next = life.sub(this.uDt);
        const dead = next.lessThanEqual(0).or(p.y.lessThan(this.uOrigin.y));
        pos.element(i).assign(vec4(p, dead.select(float(0), next)));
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

    const u = positionLocal.x;
    const v = positionLocal.y.add(0.5); // 0 at base → 1 at tip
    const s = M.z;
    // Crown petal: upright in WORLD space, facing `angle`, cupped outward at
    // the top. Real width/height and a bent profile → reads as a water sheet
    // from the side instead of a camera-facing round sticker.
    const dir = vec3(M.y.cos(), 0, M.y.sin()) as unknown as NV3;
    const side = vec3(M.y.sin().negate(), 0, M.y.cos()) as unknown as NV3;
    const bend = v.mul(v).mul(s.mul(0.55));
    const crownPos = P.xyz
      .add(side.mul(u.mul(s)))
      .add(dir.mul(bend))
      .add(vec3(0, v.mul(s.mul(1.5)), 0));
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
    const foamR = s.mul(float(1).add(age01.mul(1.4)));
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
    mat.roughness = 0.11;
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

    // Diffuse = foam ALBEDO (lit, never emissive). Water sheets/droplets carry
    // no diffuse; their look comes from refraction + sky reflection below.
    mat.colorNode = vec3(0.78, 0.84, 0.86).mul(isFoam) as unknown as NV3;
    // Default emissive until bindLighting() wires the atmosphere: a very dim
    // neutral, scene-linear value so an unbound scene still shows something.
    mat.emissiveNode = vec3(0.05, 0.055, 0.058).mul(isCrown.add(isDroplet)) as unknown as NV3;

    const radial = uv().sub(0.5).length().mul(2);
    const soft = smoothstep(1, 0.28, radial);
    const fade = smoothstep(0, 0.32, life.div(ttl.max(0.001)));
    // Foam starts faint then swells; sheets/droplets fade only at the end.
    // `isFoam` is a 0/1 f32 MASK (not a bool) — mix, never `select`, or WGSL
    // compiles `if (f32)` and the whole pipeline fails validation.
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
    this.mat.emissiveNode = mix(refr, sky, fres).mul(water).mul(0.9) as unknown as NV3;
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
    this.live = 60; // 1 s at 60 fps — longer than the longest sprite TTL
    renderer.compute(this.spawnK);
  }

  update(renderer: Renderer, camera: PerspectiveCamera, dt: number): void {
    if (this.live <= 0) return;
    this.live--;
    this.uDt.value = Math.min(Math.max(dt, 0), 0.05);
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
  return new PlaneGeometry(1, 1);
}

/** Module singleton — the game hook and QA probe share one pool. */
let instance: FootSplash | null = null;
export function footSplash(): FootSplash {
  if (!instance) instance = new FootSplash();
  return instance;
}
