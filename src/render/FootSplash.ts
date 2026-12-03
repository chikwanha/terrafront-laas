/**
 * Footstep splash — flying droplets when a player plants a foot in water.
 *
 * P285 follow-up: the height-field ripple (FootRipple.ts) deforms the water
 * normal, but a ring alone reads as "something moved" rather than "a boot
 * hit the water". Real splash needs airborne droplets. This module supplies
 * that as ONE instanced draw of camera-facing lit quads, driven by compute —
 * the same shape as gpu/passes/Particles.ts, so it adds no CPU per-instance
 * work and only one extra submit (respects the Phase-7 submit budget).
 *
 * Source: three.js official `webgpu_compute_particles.html` (MIT) — instanced
 * array + compute integration + SpriteNodeMaterial — adapted to this repo's
 * pinned 0.184 TSL, MeshStandardNodeMaterial (no MeshBasic per §9), and the
 * local Particles.ts billboard/opacity idiom.
 *
 * Pool: 512 droplets, 32 spawned per footfall (16 footfalls before wrap).
 * A droplet lives 0.42–0.8 s, flies up 1.4–3 m/s under gravity 9.8, and dies
 * on the water plane. `update()` skips the compute dispatch entirely once
 * every droplet in the last burst has expired — no idle GPU cost.
 */

import { DoubleSide, InstancedMesh, PlaneGeometry, Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { ComputeNode, Renderer } from 'three/webgpu';
import {
  Fn,
  If,
  float,
  instanceIndex,
  instancedArray,
  positionLocal,
  smoothstep,
  time,
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl';
import { hash13 } from '../gpu/noise/NoiseTSL';
import type { NF, NV3, NV4 } from '../gpu/TSLTypes';

const COUNT = 512;
const PER_DROP = 32;
const GRAVITY = 9.8;

export class FootSplash {
  readonly mesh: InstancedMesh;
  private readonly spawnK: ComputeNode;
  private readonly stepK: ComputeNode;
  /** x,y,z of the last footfall — y is the water surface, used as the kill plane */
  private readonly uOrigin = uniform(new Vector3());
  private readonly uPower = uniform(1);
  private readonly uCursor = uniform(0);
  private readonly uDt = uniform(0.016);
  private readonly uCam = uniform(new Vector3());
  private readonly uCamRight = uniform(new Vector3(1, 0, 0));
  private readonly uCamUp = uniform(new Vector3(0, 1, 0));
  private cursor = 0;
  /** frames left with live droplets — lets update() sleep when idle */
  private live = 0;

  constructor() {
    // (x, y, z, life) / (vx, vy, vz, ttl)
    const pos = instancedArray(COUNT, 'vec4');
    const vel = instancedArray(COUNT, 'vec4');

    // Spawn a burst into the next 32 ring slots. A mod index handles the
    // wrap at 512 without a second dispatch (512/32 = 16 clean slots).
    this.spawnK = Fn(() => {
      const i = instanceIndex;
      const rel = float(i).sub(this.uCursor).mod(COUNT);
      If(rel.lessThan(PER_DROP), () => {
        const r1 = hash13(vec3(float(i), time.mul(61.7), 3.1));
        const r2 = hash13(vec3(time.mul(47.3), float(i), 7.7));
        const r3 = hash13(vec3(float(i).mul(1.93), 11.3, time.mul(53.9)));
        const ang = r1.mul(Math.PI * 2);
        const rad = r2.mul(0.42) as NF;
        const life = float(0.42).add(r3.mul(0.38)) as NF;
        const p = vec3(
          this.uOrigin.x.add(ang.cos().mul(rad)),
          this.uOrigin.y.add(r3.mul(0.06)),
          this.uOrigin.z.add(ang.sin().mul(rad)),
        );
        const v = vec3(
          ang.cos().mul(float(0.45).add(r2.mul(0.9))),
          float(1.4).add(r3.mul(1.6)).mul(this.uPower),
          ang.sin().mul(float(0.45).add(r2.mul(0.9))),
        );
        pos.element(i).assign(vec4(p, life));
        vel.element(i).assign(vec4(v, life));
      });
    })().compute(COUNT);
    this.spawnK.setName('footSplashSpawn');

    // Ballistic step. Dead droplets keep life=0 so the render node fades them
    // out; positions are left as-is (alpha=0, depthWrite=false → invisible).
    this.stepK = Fn(() => {
      const i = instanceIndex;
      const P = pos.element(i);
      const V = vel.element(i);
      const life = P.w.toVar();
      If(life.greaterThan(0), () => {
        const p = P.xyz.toVar();
        const v = V.xyz.toVar();
        v.y.assign(v.y.sub(float(GRAVITY).mul(this.uDt)));
        p.addAssign(v.mul(this.uDt));
        const next = life.sub(this.uDt);
        // Splash dies when its life runs out or it falls back through the
        // surface it came from (the water plane at spawn time).
        const dead = next.lessThanEqual(0).or(p.y.lessThan(this.uOrigin.y));
        pos.element(i).assign(vec4(p, dead.select(float(0), next)));
        vel.element(i).assign(vec4(v, V.w));
      });
    })().compute(COUNT);
    this.stepK.setName('footSplashStep');

    // ---- render: camera-facing lit quads, soft radial droplets -----------------
    const geo = new PlaneGeometry(1, 1);
    const mat = new MeshStandardNodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.metalness = 0;
    mat.roughness = 0.22;

    const P = pos.element(instanceIndex) as unknown as NV4;
    const V = vel.element(instanceIndex) as unknown as NV4;
    const life = P.w;
    const ttl = V.w;
    const alive = life.greaterThan(0);
    const age01 = float(1).sub(life.div(ttl.max(0.001)));
    // Droplets start small, swell slightly as they stretch in flight, then
    // shrink again as they break up. 4–9 cm reads as water at arm's length.
    const size = float(0.042).add(age01.mul(0.045)).sub(age01.mul(age01).mul(0.02));
    const lx = positionLocal.x.mul(size);
    const ly = positionLocal.y.mul(size);
    const right = vec3(this.uCamRight) as unknown as NV3;
    const up = vec3(this.uCamUp) as unknown as NV3;
    mat.positionNode = P.xyz.add(right.mul(lx)).add(up.mul(ly));

    // Fade out over the last third of life; nothing visible once dead.
    const fade = smoothstep(0, 0.34, life.div(ttl.max(0.001)));
    const r2c = uv().sub(0.5).length().mul(2);
    const soft = smoothstep(1, 0.25, r2c);
    mat.opacityNode = alive.select(soft.mul(fade).mul(0.92), float(0)) as NF;

    // Pale teal-white droplets, with a little self-light so they stay legible
    // in cliff shade / at dusk instead of going black (§9 no-black-shadows).
    mat.colorNode = vec3(0.82, 0.9, 0.94) as unknown as NV3;
    mat.emissiveNode = vec3(0.16, 0.2, 0.22).mul(fade) as unknown as NV3;

    const mesh = new InstancedMesh(geo, mat, COUNT);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 6; // after the transparent water surface
    this.mesh = mesh;
  }

  /** Spawn one footfall burst at a water-surface point. */
  spawn(renderer: Renderer, x: number, waterY: number, z: number, power = 1): void {
    this.uOrigin.value.set(x, waterY, z);
    this.uPower.value = Math.max(0.5, Math.min(1.4, power));
    this.uCursor.value = this.cursor;
    this.cursor = (this.cursor + PER_DROP) % COUNT;
    this.live = 60; // 1 s at 60 fps — longer than the longest droplet TTL
    renderer.compute(this.spawnK);
  }

  update(renderer: Renderer, camera: PerspectiveCamera, dt: number): void {
    if (this.live <= 0) return;
    this.live--;
    this.uDt.value = Math.min(Math.max(dt, 0), 0.05);
    this.uCam.value.copy(camera.position);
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

/** Module singleton — the game hook and QA probe share one pool. */
let instance: FootSplash | null = null;
export function footSplash(): FootSplash {
  if (!instance) instance = new FootSplash();
  return instance;
}
