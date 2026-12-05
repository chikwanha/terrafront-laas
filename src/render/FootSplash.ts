/**
 * Footstep splash — the airborne whitewater of a footfall in shallow water.
 *
 * Layering follows the game-industry reference (Star Wars Jedi: Fallen Order,
 * Simon Trümpler's breakdown): a small footfall splash is mostly MESH sheets
 * with a refractive shader, classic particles only for the tiny droplets, and
 * it is gated by intensity + cooldown rather than fired on every step. The
 * third whitewater layer — surface foam — is NOT here: it lives in the
 * interaction field (FootRipple.ts, foam-energy channel), where it can persist
 * and decay behind the player instead of being a disc glued to the footfall
 * (Epic's Niagara Fluids breakdown: splash + surface foam + bubbles).
 *
 * THREE sprite types, ONE instanced draw (Phase-7 submit budget):
 *   0 CROWN  — a thin water sheet. The particle is the sheet's THROWN TIP; the
 *              quad is stretched from a ring on the water surface around the
 *              foot up to that tip, so the sheet is a real cone that opens as
 *              the tip flies out and collapses when it falls back. The rim is
 *              scalloped and breaks into fingers by noise; the film is thin
 *              (mostly refractive) in the middle and thick (bright, aerated)
 *              at the rim.
 *   1 DROPLET — velocity-stretched billboard with a SPHERE normal, so fresnel
 *              rises toward its edge. The previous revision used the flat
 *              view vector as the normal, which pins fresnel at 0.04 and makes
 *              a droplet 96 % pure refraction — i.e. invisible against water.
 *   2 MIST   — a large, soft, noise-eroded puff that expands and fades. Real
 *              splashes always carry this fine aerosol; without it the crisp
 *              droplets and sheets read as a CG particle burst.
 *
 * Bursts spawn at the PLANTED FOOT's world position (not the body centre) and
 * are DIRECTIONAL: sheets and droplets are thrown in a fan centred on the
 * travel direction, front ones faster and higher.
 *
 * Lighting follows the scene pipeline exactly (AGENT.md §5/§9): a
 * MeshStandardNodeMaterial whose diffuse albedo is LIT by the sun/CSM/GI, sky
 * reflection sampled from the SAME atmosphere LUT the water surface uses,
 * screen-space refraction from viewportSharedTexture, and an irradiance probe
 * so a sheet in cliff shade goes dim-but-coloured, never black. All values stay
 * scene-linear; PostStack applies AgX + auto-exposure to everything. No
 * hardcoded emissive colour. `bindLighting()` is called by TerrainScene once
 * the atmosphere + GI exist (game is installed BEFORE the scene is built).
 *
 * Compute only dispatches while particles are alive; zero idle cost.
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

const COUNT = 640;
/** crown sheets per burst — 16 so neighbours overlap into one continuous film */
const CROWN = 16;
/** droplets per burst */
const DROPS = 32;
/** mist puffs per burst */
const MIST = 8;
/** one footfall = 16 sheets + 32 droplets + 8 puffs */
const PER_DROP = CROWN + DROPS + MIST;
const GRAVITY = 9.8;
/** mist is buoyant: fine aerosol barely falls */
const MIST_GRAVITY = 2.2;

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
  /** travel direction of the foot that planted, radians in the xz plane */
  private readonly uDirAng = uniform(0);
  /** half-width of the throw fan, radians. π = symmetric ring (QA hooks). */
  private readonly uFanHalf = uniform(Math.PI);
  private readonly uCamRight = uniform(new Vector3(1, 0, 0));
  private readonly uCamUp = uniform(new Vector3(0, 1, 0));
  private cursor = 0;
  /** seconds left with live sprites — time-based, so high refresh rates can't sleep early */
  private live = 0;
  /** world position of the last burst (QA / probes) */
  private readonly lastSpawn = new Vector3();
  private spawns = 0;
  /** cached node inputs for bindLighting() — set once in the constructor */
  private nWorld!: NV3;
  private mCrown!: NF;
  private mDrop!: NF;
  private mMist!: NF;
  private crownThick!: NF;

  constructor() {
    // pos = (x,y,z,life), vel = (vx,vy,vz,ttl), meta = (type, angle, scale, surfY),
    // aux = (originX, originZ, seed, fanHalf)
    const pos = instancedArray(COUNT, 'vec4');
    const vel = instancedArray(COUNT, 'vec4');
    const meta = instancedArray(COUNT, 'vec4');
    const aux = instancedArray(COUNT, 'vec4');

    // ---- spawn: one burst into the next PER_DROP ring slots --------------------
    this.spawnK = Fn(() => {
      const i = instanceIndex;
      const rel = float(i).sub(this.uCursor).mod(COUNT);
      If(rel.lessThan(PER_DROP), () => {
        const k = rel;
        const r1 = hash13(vec3(float(i), time.mul(61.7), 3.1));
        const r2 = hash13(vec3(time.mul(47.3), float(i), 7.7));
        const r3 = hash13(vec3(float(i).mul(1.93), 11.3, time.mul(53.9)));
        const r4 = hash13(vec3(float(i).mul(0.77), 31.7, time.mul(29.1)));
        const seed = hash13(vec3(float(i).mul(3.37), 5.1, time.mul(17.3)));

        const crownB = k.lessThan(CROWN);
        const dropB = k.greaterThanEqual(CROWN).and(k.lessThan(CROWN + DROPS));
        const type = crownB.select(float(0), dropB.select(float(1), float(2)));
        const isCrown = crownB.select(float(1), float(0));
        const isDrop = dropB.select(float(1), float(0));
        const isMist = float(1).sub(isCrown).sub(isDrop);

        // Crown sheets sit AROUND the foot at evenly spaced angles inside the
        // throw fan, so neighbours meet and read as one film. Droplets cover a
        // wider fan with more spread; mist is isotropic.
        const petal = this.uDirAng
          .add(k.div(CROWN).sub(0.5).mul(this.uFanHalf.mul(2)))
          .add(r1.sub(0.5).mul(0.14));
        const aDrop = this.uDirAng.add(r1.sub(0.5).mul(this.uFanHalf.mul(2.3)));
        const aMist = this.uDirAng.add(r1.sub(0.5).mul(this.uFanHalf.mul(2)));
        const dir = isCrown.mul(petal).add(isDrop.mul(aDrop)).add(isMist.mul(aMist));
        // 1 straight ahead, −1 behind: front particles fly faster and higher.
        const fwd = dir.sub(this.uDirAng).cos();
        const bias = float(0.72).add(fwd.mul(0.38));

        const rad = isCrown
          .mul(float(0.1).add(r2.mul(0.06)))
          .add(isDrop.mul(float(0.1).add(r2.mul(0.24))))
          .add(isMist.mul(float(0.05).add(r2.mul(0.25))));
        const px = dir.cos().mul(rad);
        const pz = dir.sin().mul(rad);
        // The crown tip starts just above the surface; droplets are thrown from
        // roughly the height the rim reaches, so they read as breaking OFF the
        // sheet rather than rising out of the water next to it.
        const py = isCrown
          .mul(float(0.05))
          .add(isDrop.mul(float(0.16).add(r4.mul(0.18))))
          .add(isMist.mul(float(0.12).add(r4.mul(0.23))));
        const rise = isCrown
          .mul(float(1.15).add(r3.mul(0.95)))
          .add(isDrop.mul(float(1.3).add(r3.mul(2.3))))
          .add(isMist.mul(float(0.4).add(r3.mul(0.6))))
          .mul(bias);
        const out = isCrown
          .mul(float(0.6).add(r2.mul(0.6)))
          .add(isDrop.mul(float(0.5).add(r2.mul(1.6))))
          .add(isMist.mul(float(0.2).add(r2.mul(0.4))))
          .mul(bias);
        const life = isCrown
          .mul(float(0.42).add(r3.mul(0.26)))
          .add(isDrop.mul(float(0.7).add(r3.mul(0.6))))
          .add(isMist.mul(float(0.9).add(r3.mul(0.6))));
        // Droplet sizes are POWER-LAW: a real spray is mostly fine mist with a
        // few fat drops, which is what makes it read as water and not as beads.
        const scale = isCrown
          .mul(float(0.9).add(r4.mul(0.35)))
          .add(isDrop.mul(float(0.01).add(r4.mul(r4).mul(r4).mul(0.052))))
          .add(isMist.mul(float(0.17).add(r4.mul(0.13))));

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
        aux.element(i).assign(vec4(this.uOrigin.x, this.uOrigin.z, seed, this.uFanHalf));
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
        const type = M.x;
        // this burst's OWN water surface (meta.w), not the singleton uOrigin
        // which the newest footfall overwrites.
        const surfY = M.w;
        const p = P.xyz.toVar();
        const v = V.xyz.toVar();
        const isCrownB = type.lessThan(0.5);
        const isDropB = type.greaterThan(0.5).and(type.lessThan(1.5));
        const g = type.greaterThan(1.5).select(float(MIST_GRAVITY), float(GRAVITY));
        v.y.assign(v.y.sub(g.mul(this.uDt)));
        p.addAssign(v.mul(this.uDt));
        // Air drag, rate-based (not per-frame), so 60 Hz and 120 Hz lose the
        // same speed per second. Mist is damped hardest — it is the layer that
        // hangs in the air after the droplets have landed.
        const dragK = type
          .greaterThan(1.5)
          .select(float(2.8), type.greaterThan(0.5).select(float(0.9), float(0.7)));
        const drag = float(1).sub(this.uDt.mul(dragK)).clamp(0.8, 1);
        v.x.mulAssign(drag);
        v.z.mulAssign(drag);
        v.y.mulAssign(type.greaterThan(1.5).select(drag, float(1)));
        const next = life.sub(this.uDt);
        // Kill plane. A droplet's radius is up to 0.062 m, so pinning it AT
        // the surface leaves its lower half below the depth-writing water and
        // it gets cut in half — lift it by its own radius. A crown tip that
        // falls back to the surface has zero sheet height, so it just dies.
        const floor = surfY.add(isDropB.select(M.z.add(0.025), float(0.02)));
        const below = p.y.lessThan(floor);
        p.y.assign(p.y.max(floor));
        const remain = isCrownB
          .and(below)
          .select(float(0), isDropB.and(below).select(next.min(float(0.18)), next));
        const dead = remain.lessThanEqual(0);
        pos.element(i).assign(vec4(p, dead.select(float(0), remain)));
        vel.element(i).assign(vec4(v, V.w));
      });
    })().compute(COUNT);
    this.stepK.setName('footSplashStep');

    // ---- render: three silhouettes in one instanced draw ----------------------
    const P = pos.element(instanceIndex) as unknown as NV4;
    const V = vel.element(instanceIndex) as unknown as NV4;
    const M = meta.element(instanceIndex) as unknown as NV4;
    const A = aux.element(instanceIndex) as unknown as NV4;
    const life = P.w;
    const ttl = V.w;
    const alive = life.greaterThan(0);
    const age01 = float(1).sub(life.div(ttl.max(0.001)));
    // 0/1 f32 MASKS (not bools) — mix, never `select`, or WGSL compiles
    // `if (f32)` and the whole pipeline fails validation.
    const t = M.x;
    const isCrown = float(1).sub(smoothstep(0.4, 0.6, t));
    const isDrop = smoothstep(0.4, 0.6, t).mul(float(1).sub(smoothstep(1.4, 1.6, t)));
    const isMist = smoothstep(1.4, 1.6, t);
    this.mCrown = isCrown as NF;
    this.mDrop = isDrop as NF;
    this.mMist = isMist as NF;

    const u = positionLocal.x;
    const v = positionLocal.y.add(0.5); // 0 at base → 1 at tip
    const s = M.z;
    const ang = M.y;
    const dir = vec3(ang.cos(), 0, ang.sin()) as unknown as NV3;
    const tan = vec3(ang.sin().negate(), 0, ang.cos()) as unknown as NV3;

    // Crown sheet: from a ring on the water around the foot up to the thrown
    // tip. Width follows the ring radius, so neighbours stay in contact as the
    // cone opens; a mid-height outward bulge gives the film its cupped shape.
    const dTheta = A.w.mul(2).div(CROWN);
    const baseR = float(0.07).add(age01.mul(0.11)).mul(s);
    const base = vec3(A.x, M.w, A.y).add(dir.mul(baseR)) as unknown as NV3;
    const d = P.xyz.sub(base) as unknown as NV3;
    const len = d.length().max(1e-4);
    const tipR = vec2(d.x, d.z).length();
    const wBase = baseR.mul(dTheta).mul(1.7);
    const wTip = tipR.mul(dTheta).mul(2.1).add(0.02);
    const w = mix(wBase, wTip, v);
    const bulge = dir.mul(len.mul(0.2).mul(v.mul(Math.PI).sin()));
    const crownPos = base.add(d.mul(v)).add(bulge).add(tan.mul(u.mul(w))) as unknown as NV3;
    // The film leans outward; a fixed artistic normal keeps the sky term
    // stable instead of flipping between the sheet's two faces.
    const crownN = dir.mul(0.72).add(vec3(0, 0.69, 0)).normalize() as unknown as NV3;

    // Droplet: billboard stretched along its screen-projected velocity, width
    // shrunk to conserve volume.
    const right = vec3(this.uCamRight) as unknown as NV3;
    const up = vec3(this.uCamUp) as unknown as NV3;
    const vsRaw = vec2(V.xyz.dot(right), V.xyz.dot(up));
    const sp = vsRaw.length();
    const axRaw = vsRaw.div(sp.max(1e-3));
    // A droplet at the top of its arc has ~no screen velocity; fall back to
    // the horizontal axis so the quad never collapses to a line.
    const ax = mix(vec2(1, 0), axRaw, smoothstep(0.03, 0.12, sp)).normalize();
    const perp = vec2(ax.y.negate(), ax.x);
    const stretch = clamp(sp.mul(0.34), 0, 2.6);
    const dropSize = s.mul(2);
    const along = positionLocal.y.mul(dropSize).mul(float(1).add(stretch));
    const across = u.mul(dropSize).div(float(1).add(stretch).sqrt());
    const dropPos = P.xyz
      .add(right.mul(ax.x.mul(along).add(perp.x.mul(across))))
      .add(up.mul(ax.y.mul(along).add(perp.y.mul(across)))) as unknown as NV3;

    // Mist: plain camera-facing puff that grows with age.
    const mistSize = s.mul(float(0.7).add(age01.mul(1.2)));
    const mistPos = P.xyz
      .add(right.mul(u.mul(mistSize)))
      .add(up.mul(positionLocal.y.mul(mistSize))) as unknown as NV3;

    // Fragment-stage normal. A droplet gets a SPHERE normal across its quad —
    // that is what produces the bright fresnel rim and the sun glint; a flat
    // view-facing normal makes fresnel a constant 0.04 and the droplet vanish.
    const q = uv().sub(0.5).mul(2);
    const toCamF = cameraPosition.sub(positionWorld).normalize() as unknown as NV3;
    const rr = clamp(q.length(), 0, 1);
    const zs = float(1).sub(rr.mul(rr)).max(0).sqrt();
    const dropN = toCamF.mul(zs).add(right.mul(q.x)).add(up.mul(q.y)).normalize() as unknown as NV3;
    const nWorld = crownN
      .mul(isCrown)
      .add(dropN.mul(isDrop))
      .add(toCamF.mul(isMist))
      .normalize() as unknown as NV3;
    this.nWorld = nWorld;

    const mat = new MeshStandardNodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.metalness = 0;
    mat.positionNode = crownPos
      .mul(isCrown)
      .add(dropPos.mul(isDrop))
      .add(mistPos.mul(isMist)) as unknown as NV3;
    mat.normalNode = transformNormalToView(nWorld);

    // Diffuse = LIT ALBEDO (never emissive). Crown sheets carry a pale teal so
    // the scene sun/CSM/GI actually shades their cupped silhouette; droplets
    // are almost pure refraction + specular; mist is a white diffuser.
    const albedo = vec3(0.62, 0.8, 0.84)
      .mul(isCrown.mul(0.34))
      .add(vec3(0.92, 0.95, 0.97).mul(isMist))
      .add(vec3(0.04).mul(isDrop)) as unknown as NV3;
    mat.colorNode = albedo;
    mat.roughnessNode = float(0.07)
      .mul(isCrown)
      .add(float(0.04).mul(isDrop))
      .add(float(0.9).mul(isMist)) as NF;
    // Default emissive until bindLighting() wires the atmosphere: a very dim
    // neutral, scene-linear value so an unbound scene still shows something.
    mat.emissiveNode = vec3(0.05, 0.055, 0.058) as unknown as NV3;

    // ---- silhouettes ------------------------------------------------------------
    const seed = A.z;
    // Crown: a scalloped rim (the sheet's height varies along its width), with
    // fingers where the high-frequency noise peaks; a thinner, more refractive
    // middle and a thick, bright rim; and an age-driven erosion that eats the
    // film from the inside out so it breaks into strands instead of fading.
    // The film must stay mostly OPAQUE through its body — the first pass put
    // the body at 34 % and eroded it early, which left a ring of separate
    // bright streaks at the rim and read as brush strokes, not as a sheet.
    const n1 = fbm2(vec2(q.x.mul(1.1).add(seed.mul(13.7)), seed.mul(7.1)), 2);
    const rimH = float(0.62).add(n1.mul(0.38));
    const finger = fbm2(vec2(q.x.mul(4.2).add(seed.mul(31.3)), seed.mul(3.3)), 2);
    const edge = rimH.add(finger.mul(0.12));
    const below = smoothstep(edge, edge.sub(0.07), uv().y);
    const baseFade = smoothstep(0.0, 0.1, uv().y);
    const lateral = smoothstep(1.0, 0.84, q.x.abs());
    const thick = smoothstep(edge.sub(0.5), edge.sub(0.02), uv().y);
    this.crownThick = thick as NF;
    const nse = fbm2(q.mul(2.4).add(vec2(seed.mul(5.3), seed.mul(9.7))), 3);
    const hole = age01.mul(0.7).sub(0.12);
    const erode = smoothstep(hole, hole.add(0.2), nse);
    const crownA = below
      .mul(baseFade)
      .mul(lateral)
      .mul(erode)
      .mul(mix(float(0.3), float(0.92), thick));
    // Droplet: round, soft-edged.
    const round = smoothstep(1.0, 0.6, q.length());
    // Mist: a noise-eroded puff that swells in fast and thins out slowly.
    const nse2 = fbm2(q.mul(1.6).add(vec2(seed.mul(11.1), seed.mul(4.9))), 3);
    const puff = smoothstep(1.0, 0.1, q.length()).mul(smoothstep(0.28, 0.72, nse2));
    const mistEnv = smoothstep(0.0, 0.14, age01).mul(float(1).sub(age01).pow(1.5));
    const mistA = puff.mul(mistEnv).mul(0.3);
    const soft = crownA.mul(isCrown).add(round.mul(isDrop)).add(mistA.mul(isMist));
    // The fade keys on ABSOLUTE remaining life, not life/ttl: a droplet that
    // lands has its life cut to 0.18 s while ttl stays ~1.3, so life/ttl
    // collapses to 0.14 and the old fade dropped it in ONE frame — a pop that
    // read as clipping.
    const fade = smoothstep(0, 0.12, life);
    mat.opacityNode = alive.select(soft.mul(fade).mul(0.92), float(0)) as NF;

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
    const refrUv = clamp(screenUV.add(n.xz.mul(0.03)), 0.001, 0.999);
    const refr = (viewportSharedTexture(refrUv) as unknown as NV4).rgb;
    const sky = atm.skyColor(rdir);
    const cosT = clamp(viewDir.dot(n), 0, 1);
    const fres = float(0.04).add(float(0.96).mul(cosT.oneMinus().pow(5)));
    // Crown: an aerated film. It refracts the background but scatters a lot of
    // sky, and the thick rim scatters more than the thin middle — that gradient
    // is what makes it read as a SHEET instead of a hole in the water.
    const crownCol = mix(refr, sky, clamp(fres.add(0.16), 0, 1)).mul(
      mix(float(0.75), float(1.0), this.crownThick),
    );
    // Droplet: clear centre, bright rim, sun glint from the PBR specular.
    const dropCol = mix(refr, sky, fres);
    // Mist: diffuse only — a puff has no coherent refraction.
    const mistCol = sky.mul(0.12);
    this.mat.emissiveNode = crownCol
      .mul(this.mCrown)
      .add(dropCol.mul(this.mDrop))
      .add(mistCol.mul(this.mMist)) as unknown as NV3;
    if (gi) {
      const irr = gi.irradiance(positionWorld as unknown as NV3, vec3(0, 1, 0) as unknown as NV3);
      (this.mat as unknown as { setupLightMap: () => unknown }).setupLightMap = () =>
        new IrradianceNode(irr as unknown as ConstructorParameters<typeof IrradianceNode>[0]);
    }
  }

  /**
   * Spawn one footfall burst at a water-surface point. `(dirX, dirZ)` is the
   * travel direction of the foot that planted (any non-zero vector; it is
   * normalised here). Omit it for a symmetric ring (QA hooks).
   */
  spawn(
    renderer: Renderer,
    x: number,
    waterY: number,
    z: number,
    power = 1,
    dirX = 0,
    dirZ = 0,
  ): void {
    this.uOrigin.value.set(x, waterY, z);
    this.uPower.value = Math.max(0.4, Math.min(1.5, power));
    const len = Math.hypot(dirX, dirZ);
    this.uDirAng.value = len > 1e-4 ? Math.atan2(dirZ / len, dirX / len) : 0;
    // A step throws water ahead and to the sides, never straight back into the
    // shin: a symmetric ring reads as an explosion, not a step.
    this.uFanHalf.value = len > 1e-4 ? 2.2 : Math.PI;
    this.uCursor.value = this.cursor;
    this.cursor = (this.cursor + PER_DROP) % COUNT;
    this.live = 1.7; // seconds — past the 1.5 s mist TTL at ANY refresh rate
    this.lastSpawn.set(x, waterY, z);
    this.spawns++;
    renderer.compute(this.spawnK);
  }

  update(renderer: Renderer, camera: PerspectiveCamera, dt: number): void {
    if (this.live <= 0) return;
    // Time-based, not frame-based: at 120 fps a frame counter slept the
    // compute while sprites were still alive and they froze mid-air.
    this.uDt.value = Math.min(Math.max(dt, 0), 0.05);
    this.live -= this.uDt.value;
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    this.uCamRight.value.set(e[0] ?? 1, e[1] ?? 0, e[2] ?? 0).normalize();
    this.uCamUp.value.set(e[4] ?? 0, e[5] ?? 1, e[6] ?? 0).normalize();
    renderer.compute(this.stepK);
  }

  stats(): { live: number; cursor: number; spawns: number; last: [number, number, number] } {
    return {
      live: this.live,
      cursor: this.cursor,
      spawns: this.spawns,
      last: [this.lastSpawn.x, this.lastSpawn.y, this.lastSpawn.z],
    };
  }
}

function geo(): PlaneGeometry {
  // 6×6 quads so the crown's mid-height bulge curves smoothly instead of
  // kinking between vertices. Still ONE instanced draw.
  return new PlaneGeometry(1, 1, 6, 6);
}

/** Module singleton — the game hook and QA probe share one pool. */
let instance: FootSplash | null = null;
export function footSplash(): FootSplash {
  if (!instance) instance = new FootSplash();
  return instance;
}
