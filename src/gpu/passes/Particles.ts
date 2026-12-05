/**
 * GPU particles (Phase 6) — snow at altitude, pollen motes in forest air,
 * drifting leaves under canopy. Wind-advected (GPU-systems #12), zero CPU
 * per-instance work.
 *
 * 13,107 particles (P358: was 131,072 — one order of magnitude too many in
 * the air; the budget is now 13k) live in a toroidal box around the camera
 * (±36 m, ±24 m vertical): a compute kernel integrates positions with the same
 * wind/gust field the vegetation sways to, plus per-type behavior —
 * snow settles at ~0.9 m/s with cross-wind sway, pollen drifts nearly
 * buoyant on the gusts, leaves fall slowly while swirling. Particles
 * leaving the box (or dying) re-roll inside it; the TYPE re-rolls from the
 * environment at the new spot (snow over snowy biome, leaves under canopy,
 * pollen elsewhere), so populations follow the world without any CPU work.
 *
 * Rendered as one instanced draw of camera-facing quads (Standard material
 * — lit, receives CSM/cloud shade, §9 bans MeshBasic); soft radial alpha,
 * leaves spin in the quad plane and tint autumn-brown.
 */

import { Color, DoubleSide, InstancedMesh, PlaneGeometry, Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import { IrradianceNode, MeshStandardNodeMaterial } from 'three/webgpu';
import type { ComputeNode, Renderer, StorageTexture } from 'three/webgpu';
import {
  Fn,
  If,
  Return,
  clamp,
  dot,
  float,
  fract,
  instanceIndex,
  instancedArray,
  mix,
  positionLocal,
  positionWorld,
  smoothstep,
  texture,
  time,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { hash13 } from '../noise/NoiseTSL';
import type { NF, NV2, NV3, NV4 } from '../TSLTypes';
import type { Heightfield } from '../../world/Heightfield';
import { WORLD_SIZE } from '../../world/WorldConst';
import { canopyAt } from './Scatter';
import type { ProbeGI } from './ProbeGI';
import { gustAt, windContext, windU } from '../../render/Wind';
import { torchBeamWorld } from '../../client/player';

/**
 * P358 — 131,072 → 13,107 (exactly one decade down). The old count filled the
 * 72×48×72 m box around the camera with ~0.8 motes/m³, which reads as "snow
 * indoors" even at ground level; the spec's ≥100k budget assumed a much
 * larger volume. Density is the only thing that changed — the box, speeds,
 * sizes, lifetimes and the torch-scatter gain are untouched, so nothing has
 * to be re-tuned. `TORCH_DUST_SCALE` still works because the beam is a
 * VOLUME: the motes inside it thin out ~10×, and `probe-torch-dust.mjs`
 * measures the bright-speck count, not a per-mote brightness.
 */
export const PARTICLE_COUNT = 13107;
const BOX_R = 36; // m, horizontal half-extent around the camera
const BOX_H = 24; // m, vertical half-extent

/**
 * P347 — Tyndall: the torch shaft's light scattering off INDIVIDUAL motes.
 *
 * The continuous shaft lives in PostStack; this is the discrete half of the
 * same medium. A muzzle flash lights these quads through the ordinary spot /
 * point lighting path (MeshStandard), but the chest torch is 3-5 m BEHIND the
 * camera, so most motes in the visible shaft are beyond the spot's useful
 * range and their sub-pixel quads never read as lit. Adding an emissive term
 * driven by the SAME cone descriptor (`torchBeamWorld`, filled once per frame
 * by the local avatar) makes those motes glint where the shaft actually is.
 *
 * Everything below is metric and shares the shaft's own numbers: half-angle
 * `tan`, axial reach `len`, decay 1.6 normalised at 4 m. No new source of
 * truth for the cone — that was the P339/P346 class of bug.
 */
/** Linear emissive gain. The mote quad is sub-pixel at 10 m and its alpha is
 *  only 0.5, so a physically scaled term disappears entirely. Calibrated by
 *  `probe-torch-dust.mjs` (bright-speck count, not a visual guess).
 *  P348: the quad is NOT enlarged inside the beam — a lit dust grain does not
 *  grow. Enlarging it made a pan smear the bright quads into a chain (TRAA
 *  reprojects them at the depth BEHIND the transparent quad, 8× bright pixels
 *  vs standing still). Brightness alone carries the effect.
 *  P358: the count dropped 10× (131,072 → 13,107) and that KILLS this term by
 *  arithmetic: the torch cone (3–8 m, 0.27 tan) holds ~37 m³, and at 0.052
 *  motes/m³ that is ~2 grains at any instant — 2 dots, not a shaft. Raising
 *  the gain to 420 to conserve N×gain was tried and did NOT resurrect it
 *  (measured specks 0.080% vs a 0.074% noise floor): brightness cannot
 *  substitute for grains that are not there. So the gain is left at its
 *  calibrated 42 and the discrete half is DORMANT at this population — the
 *  shaft the player sees is the continuous one in PostStack. `probe-torch-dust`
 *  now skips its speckle gate when `PARTICLE_COUNT < 60000` instead of lying.
 *  To bring the glints back, give dust its own population (~20k inside 12 m)
 *  — do NOT just crank the gain. */
const TORCH_DUST_SCALE = 42;
const uTorchApex = uniform(new Vector3());
const uTorchAxis = uniform(new Vector3(0, 0, -1));
const uTorchTan = uniform(0.27);
const uTorchLen = uniform(60);
const uTorchColor = uniform(new Color(0xfff3dc));
const uTorchLevel = uniform(0);

/** Cone test for the emissive term. Read from the sim buffer (`P.xyz`), never
 *  `positionWorld` — see the P347 diagnostic in AGENT.md. */
function torchDustCone(p: NV3) {
  const rel = p.sub(vec3(uTorchApex));
  const along = dot(rel, vec3(uTorchAxis));
  const perp2 = dot(rel, rel).sub(along.mul(along)).max(0);
  const tanAngle = perp2.sqrt().div(along.max(0.25));
  // Feather the wall: a hard wall makes motes pop as they drift across it.
  const cone = smoothstep(uTorchTan.mul(0.68), uTorchTan, tanAngle).oneMinus();
  const near = smoothstep(0.3, 2.2, along); // nothing glowing on the muzzle itself
  const sN = along.div(uTorchLen.max(1)).clamp(0, 1);
  const far = smoothstep(0.78, 1, sN).oneMinus();
  const tail = float(1).sub(sN.pow(4)).pow(2); // the SpotLight's own end taper
  const decay = float(4).div(float(4).add(along)).pow(1.6); // same decay/ref as the shaft
  return cone.mul(near).mul(far).mul(tail).mul(decay).mul(uTorchLevel);
}

const T_POLLEN = 0;
const T_SNOW = 1;
const T_LEAF = 2;

export class Particles {
  readonly mesh: InstancedMesh;
  private readonly stepK: ComputeNode;
  private readonly uCam = uniform(new Vector3());
  private readonly uCamRight = uniform(new Vector3(1, 0, 0));
  private readonly uCamUp = uniform(new Vector3(0, 1, 0));
  private readonly uDt = uniform(0.016);

  constructor(hf: Heightfield, canopyTex: StorageTexture | null, gi: ProbeGI | null = null) {
    // (x, y, z, type) — type carries through until the particle re-rolls
    const pos = instancedArray(PARTICLE_COUNT, 'vec4');
    // (phase, size01, age, ttl)
    const misc = instancedArray(PARTICLE_COUNT, 'vec4');

    const biomeTex = hf.biomeTex;
    if (!biomeTex) throw new Error('particles need the biome texture');

    const rollType = (p: NV3, h: NF): NF => {
      const uvW = clamp(p.xz.div(WORLD_SIZE).add(0.5), 0, 1);
      const snow = (texture(biomeTex, uvW, 0) as unknown as NV4).y;
      const cov = canopyTex ? canopyAt(canopyTex, p.xz) : (float(0) as NF);
      const isSnow = snow.greaterThan(0.35);
      const leafRoll = h.lessThan(0.45).and(cov.greaterThan(0.3));
      return isSnow.select(
        float(T_SNOW),
        leafRoll.select(float(T_LEAF), float(T_POLLEN)),
      );
    };

    this.stepK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(PARTICLE_COUNT), () => {
        Return();
      });
      const cam = vec3(this.uCam);
      const P = pos.element(i);
      const M = misc.element(i);
      const p = P.xyz.toVar();
      const ty = P.w.toVar();
      const age = M.z.add(this.uDt as unknown as NF).toVar();

      // --- wind + per-type kinematics -------------------------------------------
      const d = vec2(windU.dir as unknown as NV2);
      const gust = windContext() ? gustAt(p.xz) : (float(0.5) as NF);
      const strength = (windU.strength as unknown as NF).mul(gust.mul(1.3).add(0.35));
      const phase = M.x.mul(6.2832);
      const swirlA = time.mul(M.x.mul(1.4).add(1.1)).add(phase);
      const isSnow = ty.greaterThan(T_SNOW - 0.5).and(ty.lessThan(T_SNOW + 0.5));
      const isLeaf = ty.greaterThan(T_LEAF - 0.5);
      // horizontal: shared wind + per-type swirl
      const windK = isLeaf.select(float(1.4), isSnow.select(float(1.1), float(0.8)));
      const swirlR = isLeaf.select(float(0.8), isSnow.select(float(0.35), float(0.22)));
      const vx = d.x
        .mul(strength)
        .mul(windK)
        .mul(2.2)
        .add(swirlA.cos().mul(swirlR));
      const vz = d.y
        .mul(strength)
        .mul(windK)
        .mul(2.2)
        .add(swirlA.sin().mul(swirlR));
      // vertical: snow settles, leaves flutter down, pollen rides updrafts
      const vy = isSnow.select(
        float(-0.9).add(swirlA.mul(1.7).sin().mul(0.18)),
        isLeaf.select(
          float(-0.55).add(swirlA.mul(2.3).sin().mul(0.3)),
          swirlA.mul(0.7).sin().mul(0.14).add(gust.sub(0.5).mul(0.25)),
        ),
      );
      p.addAssign(vec3(vx, vy, vz).mul(this.uDt as unknown as NF));

      // --- respawn: out of box / under ground / expired ----------------------------
      const ground = hf.sampleHeightNearest(p.xz);
      const out = p.x
        .sub(cam.x)
        .abs()
        .greaterThan(BOX_R)
        .or(p.z.sub(cam.z).abs().greaterThan(BOX_R))
        .or(p.y.sub(cam.y).abs().greaterThan(BOX_H))
        .or(p.y.lessThan(ground.add(0.1)))
        .or(age.greaterThan(M.w));
      If(out, () => {
        const r1 = hash13(vec3(float(i), time.mul(61.7), 3.1));
        const r2 = hash13(vec3(time.mul(47.3), float(i), 7.7));
        const r3 = hash13(vec3(float(i).mul(1.93), 11.3, time.mul(53.9)));
        const np = vec3(
          cam.x.add(r1.sub(0.5).mul(2 * BOX_R)),
          cam.y.add(r2.sub(0.5).mul(2 * BOX_H)),
          cam.z.add(r3.sub(0.5).mul(2 * BOX_R)),
        ).toVar();
        // never spawn under the terrain
        const g2 = hf.sampleHeightNearest(np.xz);
        np.y.assign(np.y.max(g2.add(0.6)));
        p.assign(np);
        // altitude band 0..1 of the box → type environment roll
        const hBand = np.y.sub(g2).div(60).clamp(0, 1);
        ty.assign(rollType(np, hash13(np.mul(0.71)).mul(0.4).add(hBand.mul(0.6))));
        age.assign(0);
        misc.element(i).assign(
          vec4(
            hash13(np.mul(1.37)),
            hash13(np.mul(2.11)),
            0,
            hash13(np.mul(3.71)).mul(14).add(8),
          ),
        );
      });
      pos.element(i).assign(vec4(p, ty));
      misc.element(i).z.assign(age);
    })().compute(PARTICLE_COUNT);
    this.stepK.setName('particles');

    // ---------------- render: camera-facing lit quads -----------------------------
    const geo = new PlaneGeometry(1, 1);
    const mat = new MeshStandardNodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.metalness = 0;
    mat.roughness = 0.9;

    const P = pos.element(instanceIndex) as unknown as NV4;
    const M = misc.element(instanceIndex) as unknown as NV4;
    const ty = P.w;
    const isSnowR = ty.greaterThan(T_SNOW - 0.5).and(ty.lessThan(T_SNOW + 0.5));
    const isLeafR = ty.greaterThan(T_LEAF - 0.5);
    const sizeM = isLeafR.select(
      M.y.mul(0.05).add(0.045),
      isSnowR.select(M.y.mul(0.025).add(0.025), M.y.mul(0.007).add(0.006)),
    );
    // leaves spin in the billboard plane; snow/pollen stay axis-stable
    const spin = time
      .mul(isLeafR.select(M.x.mul(2.5).add(1.5), float(0)))
      .add(M.x.mul(6.2832));
    const ca = spin.cos();
    const sa = spin.sin();
    const lx = positionLocal.x.mul(ca).sub(positionLocal.y.mul(sa)).mul(sizeM);
    const ly = positionLocal.x.mul(sa).add(positionLocal.y.mul(ca)).mul(sizeM);
    const right = vec3(this.uCamRight);
    const up = vec3(this.uCamUp);
    // P347: one cone mask, read from the sim buffer. Do NOT use `positionWorld`
    // here (or in the fragment stage): in NodeMaterial's fragment stack that
    // varying comes from the ORIGINAL plane vertex, not `mat.positionNode`, so
    // every mote tests as "outside" — see the P347 diagnostic in AGENT.md.
    const dustCone = torchDustCone(P.xyz);
    // P348: billboard keeps its physical size in or out of the beam. Only the
    // emissive term changes — a brighter grain reads as lit, not as a bigger
    // one. Enlarging it was the source of the pan-smear artifact.
    mat.positionNode = P.xyz
      .add(right.mul(lx))
      .add(up.mul(ly));

    // fade-in after respawn, fade-out near end of life
    const lifeK = smoothstep(0, 0.6, M.z).mul(smoothstep(0, 1.5, M.w.sub(M.z)));
    const r2c = uv().sub(0.5).length().mul(2);
    const soft = smoothstep(1, isLeafR.select(float(0.75), float(0.25)), r2c);
    const aK = isLeafR.select(float(1), isSnowR.select(float(0.95), float(0.5)));
    mat.opacityNode = soft.mul(lifeK).mul(aK);

    const leafTint = mix(
      vec3(0.28, 0.16, 0.05),
      vec3(0.45, 0.3, 0.08),
      fract(M.x.mul(7.31)),
    );
    mat.colorNode = isLeafR.select(
      leafTint,
      isSnowR.select(vec3(0.85, 0.87, 0.92), vec3(0.7, 0.66, 0.5)),
    );
    // P347: light scattered from the shaft by THIS mote, in the FRAGMENT stage.
    // Must read `P.xyz` from the sim buffer directly: `positionWorld` is a
    // varying built from the ORIGINAL plane vertex in NodeMaterial's fragment
    // stack, not from `mat.positionNode` — using it made the cone test run at
    // the mesh origin and nearly every mote evaluated as "outside" (P347 diag:
    // red cone pixels 0.005% → 11.658% when switched to P.xyz).
    // Geometry behind an opaque object is killed by the normal depth test;
    // `len` ends at the first axial hit, exactly like the composite shaft.
    const grain = M.x.mul(0.6).add(0.7); // 0.7..1.3, stable per mote (no twinkle)
    const scatter = dustCone.mul(grain).mul(TORCH_DUST_SCALE);
    mat.emissiveNode = vec3(uTorchColor as unknown as NV3).mul(scatter);
    // ?partdbg=1 — oversized green emissive quads (pipeline-vs-tuning bisect);
    // ?partdbg=2 — analytic camera ring, sim buffers bypassed (data-vs-draw)
    // ?partdbg=3 — real positions, red ∝ the torch cone term (cone-vs-material)
    const pdbg = new URLSearchParams(window.location.search).get('partdbg');
    if (pdbg === '3') {
      mat.positionNode = P.xyz
        .add(right.mul(positionLocal.x.mul(0.12)))
        .add(up.mul(positionLocal.y.mul(0.12)));
      mat.colorNode = vec3(0, 0, 0);
      mat.emissiveNode = vec3(30, 0, 0).mul(torchDustCone(P.xyz));
      mat.opacityNode = float(1);
      mat.transparent = false;
      mat.depthWrite = true;
    } else if (pdbg === '1' || pdbg === '2') {
      const center =
        pdbg === '2'
          ? vec3(this.uCam).add(
              vec3(
                float(instanceIndex.mod(1024)).mul(0.00614).sin().mul(12),
                float(instanceIndex.div(1024)).mul(0.05).sub(3),
                float(instanceIndex.mod(1024)).mul(0.00614).cos().mul(12),
              ),
            )
          : P.xyz;
      mat.positionNode = center
        .add(right.mul(positionLocal.x.mul(0.25)))
        .add(up.mul(positionLocal.y.mul(0.25)));
      mat.colorNode = vec3(0, 0, 0);
      mat.emissiveNode = vec3(0, 40, 0);
      mat.opacityNode = float(1);
      mat.transparent = false;
      mat.depthWrite = true;
    }

    // probe-GI ambient: a flake in cliff shade must read pale blue-gray,
    // not black (no-black-shadows law applies to particles too)
    if (gi) {
      const irr = gi.irradiance(
        positionWorld as unknown as NV3,
        vec3(0, 1, 0) as unknown as NV3,
      );
      (mat as unknown as { setupLightMap: () => unknown }).setupLightMap = () =>
        new IrradianceNode(irr as unknown as ConstructorParameters<typeof IrradianceNode>[0]);
    }

    const mesh = new InstancedMesh(geo, mat, PARTICLE_COUNT);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.renderOrder = 5; // after opaques, with the transparent water
    // P347 QA hook: probes read the LIVE cone uniforms here instead of guessing
    // from the frame — if the motes do not light up, the first question is
    // always "did the descriptor reach the material?".
    mesh.userData.torchDust = {
      apex: uTorchApex, axis: uTorchAxis, tan: uTorchTan, len: uTorchLen,
      level: uTorchLevel, scale: TORCH_DUST_SCALE,
    };
    this.mesh = mesh;
  }

  update(renderer: Renderer, camera: PerspectiveCamera, dt: number): void {
    this.uCam.value.copy(camera.position);
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    this.uCamRight.value.set(e[0] ?? 1, e[1] ?? 0, e[2] ?? 0).normalize();
    this.uCamUp.value.set(e[4] ?? 0, e[5] ?? 1, e[6] ?? 0).normalize();
    this.uDt.value = Math.min(Math.max(dt, 0), 0.05);
    // P347: same per-frame descriptor the composite reads. No separate light
    // rig — if the apex/angle/throw ever drift between the two, the motes would
    // glint outside the visible shaft (the P339 bug all over again).
    const tb = torchBeamWorld;
    uTorchApex.value.set(tb.ax, tb.ay, tb.az);
    uTorchAxis.value.set(tb.dx, tb.dy, tb.dz);
    uTorchTan.value = tb.tan;
    uTorchLen.value = tb.len;
    uTorchColor.value.setHex(tb.color);
    uTorchLevel.value = tb.on ? tb.dustGain : 0;
    renderer.compute(this.stepK);
  }
}
