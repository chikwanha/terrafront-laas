/**
 * Physical sky — Hillaire-style LUT atmosphere (units: kilometers).
 *
 *  - transmittance LUT (256×64): optical depth to atmosphere top
 *  - multiple-scattering LUT (32×32): isotropic 2nd-order Ψ term
 *  - sky-view LUT (192×108): full in-scatter panorama around the camera,
 *    re-baked whenever the sun moves (time of day)
 *
 * Provides: background node (sky + limb-darkened sun disc), aerial
 * perspective (applied in post from depth), CPU sun transmittance for the
 * DirectionalLight color, and an IBL refresh hook.
 */

import { DataTexture, SRGBColorSpace, Vector3 } from 'three';
import { RepeatWrapping, ClampToEdgeWrapping, LinearFilter, TextureLoader } from 'three';
import type { Texture } from 'three';
import type { ComputeNode, Renderer } from 'three/webgpu';
import { StorageTexture } from 'three/webgpu';
import { HalfFloatType } from 'three';
import { bakeStarPano } from './stars';
import {
  Fn,
  abs,
  sign,
  If,
  Loop,
  Return,
  asin,
  atan,
  clamp,
  cos,
  dot,
  cross,
  exp,
  float,
  instanceIndex,
  max,
  mix,
  positionWorldDirection,
  pow,
  sin,
  smoothstep,
  sqrt,
  texture,
  textureStore,
  uniform,
  uvec2,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { vexp3 } from '../gpu/TSLTypes';
import type { NF, NI, NV2, NV3 } from '../gpu/TSLTypes';
import type { Heightfield } from '../world/Heightfield';
import { WORLD_HALF } from '../world/WorldConst';

// --- physical constants (km) --------------------------------------------------
const RG = 6360; // ground radius
const RT = 6460; // atmosphere top
const HR = 8.0; // rayleigh scale height
const HM = 1.2; // mie scale height
// rayleigh standard; mie boosted ~2.4× over the clean-air baseline — the
// references are humid scenes with pronounced horizon haze and depth layering
const BETA_R: [number, number, number] = [5.802e-3, 13.558e-3, 33.1e-3];
const BETA_M_S = 9.6e-3;
const BETA_M_E = 1.07e-2;
const BETA_O: [number, number, number] = [0.65e-3, 1.881e-3, 0.085e-3];
const MIE_G = 0.8;
// 3x the physical 0.265° radius: games oversize the disc — at true scale
// it reads as a tiny dot (user feedback batch 2 item 10). Disc radiance is
// dimmed below to keep total flux (and the bloom response) in range.
const SUN_ANGULAR_RADIUS = 0.014;
/** Moon disc angular radius — 0.60°, i.e. 1.15x the real 0.52° (the sun is
 *  oversized 3x for readability, but a moon that big stops reading as a moon). */
const MOON_ANGULAR_RADIUS = 0.0105;
/** Moon disc radiance, tuned so the lit face peaks just UNDER the tone-map
 *  clip — the same place terrafront P201 landed (peak ≈ 0.72). P250: the old
 *  2.2 (≈17.6 in render units) clipped the whole disc to 255, which erased the
 *  albedo texture, the limb darkening AND the terminator: any phase looked
 *  like a featureless white sun. */
const MOON_DISC_E = 0.10;
/** Glare ring around the disc, scaled by the illuminated fraction. Peak is at
 *  the limb and it decays over 1.5 disc radii. Peak glow ≈ 0.09 of the disc —
 *  terrafront's P202 ratio; the old 0.08·(17.6 disc) made the halo comparable
 *  to the disc itself and wrapped the moon in a bright fog. */
const MOON_HALO_E = 0.008;
/** Moonlight scattered through the whole sky — the "there is a moon out"
 *  background that a moonless night does not have. */
const MOON_SKY_E = 0.0016;
/** Linear mean of the NASA LRO albedo mosaic. The shader divides by it, so the
 *  disc's average stays 1 and the phase/brightness chain keeps its meaning
 *  regardless of what the map's absolute scale is (terrafront P201). */
const MOON_ALBEDO_MEAN = 0.288;

const T_W = 256;
const T_H = 64;
const MS_RES = 32;
const SV_W = 192;
const SV_H = 108;
/**
 * Seconds a freshly baked sky-view table takes to fade in. Must stay just
 * under SunSky's SKY_BAKE_PERIOD: if a bake landed while the previous fade was
 * still running it would overwrite the table being shown and step the dome.
 */
const SKY_BLEND_SECONDS = 0.18;

/**
 * Sun irradiance at the top of atmosphere in RENDER UNITS. LUTs are baked
 * with E=1; every sky/aerial sample is scaled by this, and the sun
 * DirectionalLight uses the same constant — one knob keeps sun:sky physical.
 */
export const SUN_E = 8.0;
/**
 * Full-moon beam strength relative to the sun. Physically it is ~1/400 000 of
 * sunlight, which is unusable in a game: the exposure is finite, so a physical
 * moon either renders as one photon or forces the meter to invent light.
 * P251: 0.06 lit moonlit snow into "dim daylight" — snow albedo ~0.85 times a
 * 0.48 beam metered up by the night exposure cap read as mid-gray peaks. 0.02
 * (peak beam ≈ 0.15) matches Terrafront's moonlight budget, which reads as
 * night. Zero when there is no moon, which is the whole point of the change.
 */
export const MOON_E_REL = 0.02;

// --- TSL atmosphere helpers ----------------------------------------------------

const betaR = vec3(...BETA_R);
const betaO = vec3(...BETA_O);

function densities(h: NF): { dr: NF; dm: NF; doz: NF } {
  const dr = exp(h.div(-HR));
  const dm = exp(h.div(-HM));
  const doz = max(0, float(1).sub(h.sub(25).abs().div(15)));
  return { dr, dm, doz };
}

/** distance from (r, mu) to the atmosphere top along the ray */
function distToTop(r: NF, mu: NF): NF {
  const disc = r.mul(r).mul(mu.mul(mu).sub(1)).add(RT * RT);
  return max(0, r.negate().mul(mu).add(sqrt(max(0, disc))));
}

/** distance to ground, or -1 if the ray misses */
function distToGround(r: NF, mu: NF): NF {
  const disc = r.mul(r).mul(mu.mul(mu).sub(1)).add(RG * RG);
  const d = r.negate().mul(mu).sub(sqrt(max(0, disc)));
  return disc.lessThan(0).or(d.lessThan(0)).select(float(-1), d);
}

/** transmittance LUT uv from (r, mu) — Bruneton mapping */
function transmittanceUv(r: NF, mu: NF): NV2 {
  const H = Math.sqrt(RT * RT - RG * RG);
  const rho = sqrt(max(0, r.mul(r).sub(RG * RG)));
  const d = distToTop(r, mu);
  const dMin = float(RT).sub(r);
  const dMax = rho.add(H);
  const xMu = d.sub(dMin).div(dMax.sub(dMin));
  const xR = rho.div(H);
  return vec2(clamp(xMu, 0, 1), clamp(xR, 0, 1));
}

const RAYLEIGH_PHASE_K = 3 / (16 * Math.PI);

function rayleighPhase(nu: NF): NF {
  return nu.mul(nu).add(1).mul(RAYLEIGH_PHASE_K);
}

/** Cornette–Shanks */
function miePhase(nu: NF): NF {
  const g = MIE_G;
  const g2 = g * g;
  const k = (3 / (8 * Math.PI)) * ((1 - g2) / (2 + g2));
  const num = nu.mul(nu).add(1);
  const den = pow(float(1 + g2).sub(nu.mul(2 * g)), 1.5);
  return num.div(den).mul(k);
}

export class Atmosphere {
  readonly transmittanceLUT: StorageTexture;
  readonly multiScatterLUT: StorageTexture;
  readonly skyViewLUT: StorageTexture;
  /** second sky-view table — see `skyMix` / `bakeSkyView` */
  readonly skyViewLUTB: StorageTexture;
  /**
   * Cross-fade between the two sky-view tables, 0 = A, 1 = B.
   *
   * The bake is the only quantised thing left in the cycle: it holds the sun's
   * ELEVATION (the disc, the clouds, the froxels and the haze all read the
   * live `sunDir`), and at the default clock of 6 game-min/s the sun drops
   * 1.4 deg per real second at dusk. A 0.2 s bake period therefore handed the
   * dome 0.28 deg steps — the sky visibly ticked every fifth of a second. A
   * new table is now written into the *back* buffer and faded in linearly over
   * one bake period, so the shader reads a continuous function of time.
   */
  readonly skyMix = uniform(0);
  /** sun direction (world, normalized, y up) */
  readonly sunDir = uniform(new Vector3(0.3, 0.6, 0.2).normalize());
  /** moon direction (world, normalized, y up) — the only night light source */
  readonly moonDir = uniform(new Vector3(0, -1, 0));

  /**
   * Night aerial-perspective scale (panel knob 夜间空气透视). At night the
   * in-scatter sky is the moonlit dome, which reads BRIGHTER than moonlit
   * ground — the haze therefore lifts distant terrain above the near field
   * (user: "夜里远景总是比近景亮"). 1 = physical; <1 trims the night blend
   * toward the sky. Daylight is gated so daytime haze is untouched.
   */
  readonly nightHaze = uniform(0.65);
  /** optional terrain occluder for the haze (see setTerrainOccluder) */
  private occHf: Heightfield | null = null;
  /**
   * P268 boundary mist strength, 0..1. Written every frame by PostStack from
   * the camera's distance to the play disc (0 in the interior, 1 at the wall).
   * Terrain coverage integrates optical depth along the view ray; the sky takes
   * the value directly.
   */
  readonly edgeFog = uniform(0);
  /** illuminated fraction 0..1, drives the faint moonlit sky and cloud fill */
  readonly moonIllum = uniform(0);
  /**
   * P250: real lunar albedo (NASA LRO composite, 1024×512 equirect). The node
   * boots on a 1×1 grey placeholder and hot-swaps `.value` once the JPG lands —
   * the shader graph keeps sampling the same node, and `moonMapOn = 0` (the
   * boot state) reproduces the old flat disc until the texture arrives.
   */
  private readonly moonMap = texture(
    (() => {
      const grey = new DataTexture(new Uint8Array([128, 128, 132, 255]), 1, 1);
      grey.needsUpdate = true;
      return grey;
    })(),
  );
  private moonMapReady = false;
  /** map toggle (0 = flat disc) and contrast gain, mirroring terrafront's panel */
  private readonly uMoonMapOn = uniform(0);
  private readonly uMoonMapGain = uniform(1);
  /** Lunar disc basis (tidally locked, rides the celestial sphere — see setMoon). */
  private readonly uMoonEast = uniform(new Vector3(1, 0, 0));
  private readonly uMoonNorth = uniform(new Vector3(0, 1, 0));
  private readonly uMoonSpin = uniform(0);
  private readonly moonEastV = new Vector3();
  private readonly moonNorthV = new Vector3();
  private readonly poleV = new Vector3();
  /**
   * Star-field strength. 1 = the baked panorama as authored; 0 turns the whole
   * layer off (QA A/B and the "no stars on a cloudy night" probe both use it).
   * P251: authoring gain was tuned bright; default 0.7 (user call) — the F1
   * panel exposes it live as sky.starGain.
   */
  readonly starGain = uniform(0.7);
  /** Equatorial panorama (procedural, see stars.ts) — RA/dec, not az/el. */
  private readonly starPano: Texture;
  /** Local sidereal time, radians. Turns the field 15°/h. */
  private readonly starLstRad = uniform(0);
  private readonly starSinLat = uniform(0.5);
  private readonly starCosLat = uniform(0.866);
  private renderer: Renderer | null = null;
  private skyCompute: ComputeNode | null = null;
  private skyComputeB: ComputeNode | null = null;
  /** true = the next bake writes table B (the shader is showing A) */
  private skyNextIsB = false;
  /** 0 → show A, 1 → show B; set only after the new table is fully written */
  private skyMixTarget = 0;

  constructor() {
    this.transmittanceLUT = this.makeLUT(T_W, T_H);
    this.multiScatterLUT = this.makeLUT(MS_RES, MS_RES);
    this.skyViewLUT = this.makeLUT(SV_W, SV_H);
    this.skyViewLUTB = this.makeLUT(SV_W, SV_H);
    // One 2048×1024 bake at boot (~100 ms). It has to exist before the
    // background node is built, so it cannot be deferred to the first night.
    this.starPano = bakeStarPano().texture;
  }

  /**
   * Point the star field for an instant. Cheap CPU write, called every frame
   * from SunSky: the field's motion must not be quantised to the sky-LUT bake
   * cadence, or the stars visibly step at 5 Hz.
   */
  setStars(lstHours: number, latitudeDeg: number): void {
    this.starLstRad.value = (lstHours / 24) * Math.PI * 2;
    const lat = (latitudeDeg * Math.PI) / 180;
    this.starSinLat.value = Math.sin(lat);
    this.starCosLat.value = Math.cos(lat);
  }

  private makeLUT(w: number, h: number): StorageTexture {
    const t = new StorageTexture(w, h);
    t.type = HalfFloatType;
    t.generateMipmaps = false;
    return t;
  }

  /** sample transmittance toward the sun/top from radius r, cos zenith mu */
  sampleTransmittance(r: NF, mu: NF): NV3 {
    return texture(this.transmittanceLUT, transmittanceUv(r, mu)).rgb;
  }

  private sampleMultiScatter(r: NF, muS: NF): NV3 {
    const u = clamp(muS.mul(0.5).add(0.5), 0, 1);
    const v = clamp(r.sub(RG).div(RT - RG), 0, 1);
    return texture(this.multiScatterLUT, vec2(u, v)).rgb;
  }

  async init(renderer: Renderer): Promise<void> {
    this.renderer = renderer;
    // albedo fetch runs alongside the LUT bakes; until it lands `moonMapOn`
    // stays 0 and the disc renders flat
    void this.loadNasaMoonMap();

    // --- transmittance bake ----------------------------------------------------
    const tK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(T_W * T_H), () => {
        Return();
      });
      const x = i.mod(T_W);
      const y = i.div(T_W);
      const uv = vec2(float(x).add(0.5).div(T_W), float(y).add(0.5).div(T_H));
      const H = Math.sqrt(RT * RT - RG * RG);
      const rho = uv.y.mul(H);
      const r = sqrt(rho.mul(rho).add(RG * RG));
      const dMin = float(RT).sub(r);
      const dMax = rho.add(H);
      const d = mix(dMin, dMax, uv.x);
      const mu = d
        .lessThanEqual(1e-4)
        .select(float(1), float(H * H).sub(rho.mul(rho)).sub(d.mul(d)).div(r.mul(d).mul(2)));
      const muC = clamp(mu, -1, 1);

      const STEPS = 44;
      const dt = d.div(STEPS);
      const tau = vec3(0).toVar();
      Loop(STEPS, ({ i: si }: { readonly i: NI }) => {
        const t = float(si).add(0.5).mul(dt);
        const rx = sqrt(t.mul(t).add(r.mul(r)).add(t.mul(r).mul(muC).mul(2)));
        const h = rx.sub(RG);
        const { dr, dm, doz } = densities(h);
        tau.addAssign(
          betaR.mul(dr).add(vec3(BETA_M_E).mul(dm)).add(betaO.mul(doz)).mul(dt),
        );
      });
      textureStore(this.transmittanceLUT, uvec2(x.toUint(), y.toUint()), vec4(vexp3(tau.negate()), 1)).toWriteOnly();
    })().compute(T_W * T_H);
    tK.setName('atmoTransmittance');
    await renderer.computeAsync(tK);

    // --- multiple-scattering bake -----------------------------------------------
    // 64 uniform sphere directions (golden spiral), unrolled as constants
    const dirs: [number, number, number][] = [];
    for (let k = 0; k < 64; k++) {
      const zc = 1 - (2 * k + 1) / 64;
      const rr = Math.sqrt(Math.max(0, 1 - zc * zc));
      const phi = k * 2.399963229728653;
      dirs.push([rr * Math.cos(phi), zc, rr * Math.sin(phi)]);
    }
    const msK = Fn(() => {
      const i = instanceIndex;
      If(i.greaterThanEqual(MS_RES * MS_RES), () => {
        Return();
      });
      const x = i.mod(MS_RES);
      const y = i.div(MS_RES);
      const muS = float(x).add(0.5).div(MS_RES).mul(2).sub(1);
      const r = float(y).add(0.5).div(MS_RES).mul(RT - RG).add(RG).min(RT - 0.01);
      const sunD = vec3(sqrt(max(0, float(1).sub(muS.mul(muS)))), muS, 0);

      const L2 = vec3(0).toVar();
      const fms = vec3(0).toVar();
      for (const [dx, dy, dz] of dirs) {
        const dir = vec3(dx, dy, dz);
        const mu = dir.y;
        const dGround = distToGround(r, mu);
        const dTop = distToTop(r, mu);
        const dEnd = dGround.greaterThan(0).select(dGround, dTop);
        const STEPS = 18;
        const dt = dEnd.div(STEPS);
        const T = vec3(1).toVar();
        Loop(STEPS, ({ i: si }: { readonly i: NI }) => {
          const t = float(si).add(0.5).mul(dt);
          const rx = sqrt(t.mul(t).add(r.mul(r)).add(t.mul(r).mul(mu).mul(2)));
          const h = rx.sub(RG).max(0);
          const { dr, dm, doz } = densities(h);
          const sigmaS = betaR.mul(dr).add(vec3(BETA_M_S).mul(dm));
          const sigmaE = betaR.mul(dr).add(vec3(BETA_M_E).mul(dm)).add(betaO.mul(doz));
          const muSx = rx.mul(muS).add(t.mul(dir.dot(sunD))).div(rx).clamp(-1, 1);
          // Earth occlusion at THIS sample's own altitude. The 2D transmittance
          // LUT has no "below the horizon" answer — it clamps there to its
          // grazing column, which is the longest and reddest path it stores — so
          // without this gate Ψ stayed lit by a sun that was under the ground
          // and every night sky carried a red floor. Gating per SAMPLE is what
          // keeps the dusk ramp: the boundary layer is in shadow while the air
          // above it is still lit, which is the orange→violet band of a real
          // twilight.
          const hzMu = sqrt(max(0, float(1).sub(float(RG * RG).div(rx.mul(rx))))).negate();
          const sunVis = smoothstep(hzMu.sub(0.004), hzMu.add(0.004), muSx);
          const tSun = this.sampleTransmittance(rx, muSx.max(0)).mul(sunVis);
          const stepT = vexp3(sigmaE.mul(dt).negate());
          // isotropic phase 1/4π; energy-conserving integration
          const Sint = sigmaS.mul(tSun).mul(1 / (4 * Math.PI));
          L2.addAssign(T.mul(Sint.sub(Sint.mul(stepT))).div(sigmaE.max(1e-6)));
          fms.addAssign(T.mul(sigmaS.sub(sigmaS.mul(stepT))).div(sigmaE.max(1e-6)));
          T.mulAssign(stepT);
        });
        // ground bounce (albedo 0.3)
        const groundHit = dGround.greaterThan(0);
        const muSg = clamp(muS, 0, 1);
        const tg = this.sampleTransmittance(float(RG + 0.01), muSg);
        L2.addAssign(groundHit.select(T.mul(tg).mul(muSg).mul(0.3 / Math.PI), vec3(0)));
      }
      const inv = 1 / 64;
      const L2a = L2.mul(inv);
      const fmsA = fms.mul(inv);
      const psi = L2a.div(max(1e-4, float(1).sub(fmsA.x.add(fmsA.y).add(fmsA.z).div(3))));
      textureStore(this.multiScatterLUT, uvec2(x.toUint(), y.toUint()), vec4(psi, 1)).toWriteOnly();
    })().compute(MS_RES * MS_RES);
    msK.setName('atmoMultiScatter');
    await renderer.computeAsync(msK);

    // --- sky-view kernel (re-run per sun change) ----------------------------------
    // Two identical kernels, one per table: the store target is baked into the
    // node graph, so a double buffer needs two nodes. Double buffering is what
    // lets a new table fade in instead of snapping (see `skyMix`).
    const buildSkyView = (target: StorageTexture, name: string): ComputeNode => {
    const svK = Fn(() => {
        const i = instanceIndex;
        If(i.greaterThanEqual(SV_W * SV_H), () => {
          Return();
        });
        const x = i.mod(SV_W);
        const y = i.div(SV_W);
        const u = float(x).add(0.5).div(SV_W);
        const v = float(y).add(0.5).div(SV_H);
        // sqrt-warped elevation: horizon detail concentrated at v=0.5
        const lRaw = v.mul(2).sub(1);
        const elev = lRaw.abs().mul(lRaw.abs()).mul(Math.PI / 2).mul(sign(lRaw));
        // azimuth relative to sun azimuth
        const sunAz = atan(this.sunDir.z, this.sunDir.x);
        const az = u.mul(2 * Math.PI).sub(Math.PI).add(sunAz);
        const dir = vec3(cos(elev).mul(cos(az)), sin(elev), cos(elev).mul(sin(az)));

        const r = float(RG + 0.35);
        const mu = dir.y;
        const dGround = distToGround(r, mu);
        const dTop = distToTop(r, mu);
        const dEnd = dGround.greaterThan(0).select(dGround, dTop).min(180);

        const sunDirN = this.sunDir.normalize();
        const nu = dir.dot(sunDirN).clamp(-1, 1);
        const pR = rayleighPhase(nu);
        const pM = miePhase(nu);

        const STEPS = 40;
        const dt = dEnd.div(STEPS);
        const L = vec3(0).toVar();
        const T = vec3(1).toVar();
        Loop(STEPS, ({ i: si }: { readonly i: NI }) => {
          const t = float(si).add(0.5).mul(dt);
          const rx = sqrt(t.mul(t).add(r.mul(r)).add(t.mul(r).mul(mu).mul(2)));
          const h = rx.sub(RG).max(0);
          const { dr, dm, doz } = densities(h);
          const sigmaSR = betaR.mul(dr);
          const sigmaSM = vec3(BETA_M_S).mul(dm);
          const sigmaE = betaR.mul(dr).add(vec3(BETA_M_E).mul(dm)).add(betaO.mul(doz)).max(1e-9);
          const muSx = rx.mul(sunDirN.y).add(t.mul(nu)).div(rx).clamp(-1, 1);
          // Earth occlusion as seen FROM ALTITUDE: the local horizon cosine is
          // -sqrt(1-(RG/rx)^2), so a point at 30 km can still see a sun 4° below
          // the sea-level horizon while ground level cannot. Without this gate a
          // below-horizon sun kept feeding the LUT through its GRAZING column —
          // the longest path, i.e. the reddest transmittance — which baked the
          // night sky orange and lit the clouds like lava.
          const horizonMu = sqrt(max(0, float(1).sub(float(RG * RG).div(rx.mul(rx))))).negate();
          const sunUp = smoothstep(horizonMu.sub(0.004), horizonMu.add(0.004), muSx);
          const tSun = this.sampleTransmittance(rx, muSx.max(0)).mul(sunUp);
          // Ψ is the isotropic MULTIPLE-scattering irradiance, not the direct
          // beam, so it must NOT be gated by whether this one sample can see the
          // sun. Sun 2 deg below the horizon: the boundary layer is in the
          // planet's shadow, the air above it is not, and the light that air
          // scatters downward IS the twilight sky — the orange → pink → violet
          // ramp that used to vanish within 15 minutes of sunset and leave a flat
          // grey dome. The bake applies occlusion per sample (see `sunVis`), so Ψ
          // still fades to nothing by full night.
          //
          // Ψ is baked per (altitude, sun elevation) and carries NO directional
          // information, so used isotropically it painted the whole dome the same
          // warm brown, zenith included — the opposite of a real twilight. Weight
          // it by AIR MASS, the standard 1/sin(elevation) optical-path law: the
          // horizon looks through ~1000 km of scattering air and keeps the warm
          // light, the zenith looks through ~8 km and stays Rayleigh blue. The
          // 0.12 leaves the zenith a shade under where the single-scatter bake
          // put it (0.12x) while the horizon gains 2x, so this changes the
          // GRADIENT without lifting the frame's overall exposure.
          const airmass = float(1).div(max(dir.y, 0.06));
          const psi = this.sampleMultiScatter(rx, muSx).mul(airmass.mul(0.12));
          const S = sigmaSR
            .mul(pR)
            .add(sigmaSM.mul(pM))
            .mul(tSun)
            .add(psi.mul(sigmaSR.add(sigmaSM)));
          const stepT = vexp3(sigmaE.mul(dt).negate());
          L.addAssign(T.mul(S.sub(S.mul(stepT))).div(sigmaE));
          T.mulAssign(stepT);
        });
        // rays that hit ground: add sun-lit distant land (hazy luminous horizon,
        // not a black void below the horizon line)
        const hitGround = dGround.greaterThan(0);
        const muSg = clamp(sunDirN.y, 0, 1);
        const tSunG = this.sampleTransmittance(float(RG + 0.05), muSg);
        const groundL = T.mul(tSunG).mul(muSg).mul(0.32 / Math.PI);
        L.addAssign(hitGround.select(groundL, vec3(0)));
        textureStore(target, uvec2(x.toUint(), y.toUint()), vec4(L, 1)).toWriteOnly();
      })().compute(SV_W * SV_H);
      svK.setName(name);
      return svK;
    };

    this.skyCompute = buildSkyView(this.skyViewLUT, 'atmoSkyViewA');
    this.skyComputeB = buildSkyView(this.skyViewLUTB, 'atmoSkyViewB');
    // first bake fills A, which is what the shader shows at skyMix = 0
    this.skyNextIsB = false;
    this.skyMixTarget = 0;
    await this.bakeSkyView();
  }

  /**
   * Point the sun WITHOUT re-baking anything. This is the per-frame path: the
   * uniform feeds the sun disc, the cloud march, the froxel scatter and the
   * aerial-perspective lookup, all of which are live samples. Cost: one
   * Vector3 copy.
   */
  setSunDir(dir: Vector3): void {
    this.sunDir.value.copy(dir).normalize();
  }

  /**
   * Night light rig. The disc's phase is derived geometrically from `sunDir`
   * and `dir` (see backgroundNode), so only position + illuminated fraction
   * need to come from the CPU.
   *
   * Also builds the lunar disc basis for the albedo map: East = pole × Moon,
   * North = Moon × East, with pole = the north celestial pole (0, sinφ, −cosφ)
   * — the same frame `starField()` solves RA/dec in. The moon is tidally
   * locked, so its face must ride the celestial sphere and the maria must not
   * spin as the camera turns; world-up would degenerate near the zenith.
   * Call AFTER `setStars()` so the latitude is current.
   */
  setMoon(dir: Vector3, illum: number): void {
    this.moonDir.value.copy(dir).normalize();
    this.moonIllum.value = illum;
    this.poleV.set(0, this.starSinLat.value, -this.starCosLat.value);
    this.moonEastV.crossVectors(this.poleV, this.moonDir.value);
    if (this.moonEastV.lengthSq() < 1e-10) this.moonEastV.set(1, 0, 0);
    this.moonEastV.normalize();
    this.moonNorthV.crossVectors(this.moonDir.value, this.moonEastV).normalize();
    this.uMoonEast.value.copy(this.moonEastV);
    this.uMoonNorth.value.copy(this.moonNorthV);
  }

  /** toggle the albedo map (QA A/B) and set its contrast gain */
  setMoonMap(on: boolean, gain = 1): void {
    this.uMoonMapOn.value = on && this.moonMapReady ? 1 : 0;
    this.uMoonMapGain.value = gain;
  }

  /**
   * P250: load the real lunar albedo and hot-swap it into the live texture
   * node. flipY=false + v = colatitude/π keeps the same convention as the star
   * panorama (image top row = north pole). sRGB because the JPG is a
   * display-referred mosaic; the albedo is normalised to its own mean in the
   * shader, so the disc keeps the brightness the phase maths produced.
   * Failure keeps the flat disc — the texture is an upgrade, not a dependency.
   */
  private async loadNasaMoonMap(): Promise<void> {
    try {
      const tex = await new TextureLoader().loadAsync('/tex/moon_1024.jpg');
      tex.colorSpace = SRGBColorSpace;
      tex.flipY = false;
      tex.wrapS = RepeatWrapping;
      tex.wrapT = ClampToEdgeWrapping;
      tex.minFilter = LinearFilter;
      tex.magFilter = LinearFilter;
      tex.generateMipmaps = false;
      this.moonMap.value = tex;
      this.moonMapReady = true;
      console.log('[sky] lunar albedo loaded');
    } catch {
      console.log('[sky] lunar albedo unavailable, flat disc');
    }
  }

  /**
   * Re-bake the sky-view LUT from the current `sunDir` into the BACK buffer,
   * then make it the fade-in target.
   *
   * The bake stores the sun's elevation inside the table, so it cannot be
   * computed live — but it can be *interpolated* live. Writing into the buffer
   * the shader is not currently showing, and only publishing `skyMixTarget`
   * after the compute has finished, keeps a half-written table off the screen.
   * `tickSkyBlend` then walks the mix linearly over one bake period, so the
   * dome is a continuous function of time instead of a 5 Hz staircase.
   */
  async bakeSkyView(): Promise<void> {
    if (!this.renderer) return;
    const toB = this.skyNextIsB;
    const k = toB ? this.skyComputeB : this.skyCompute;
    if (!k) return;
    this.skyNextIsB = !toB;
    await this.renderer.computeAsync(k);
    this.skyMixTarget = toB ? 1 : 0;
  }

  /**
   * Advance the sky-view cross-fade. Call every frame with the real frame dt;
   * LINEAR, not exponential — an exponential tail never actually arrives, and
   * the next bake would then land on a partly-faded buffer.
   */
  tickSkyBlend(dt: number): void {
    const cur = this.skyMix.value;
    const tgt = this.skyMixTarget;
    if (cur === tgt) return;
    const step = dt / SKY_BLEND_SECONDS;
    this.skyMix.value =
      tgt > cur ? Math.min(tgt, cur + step) : Math.max(tgt, cur - step);
  }

  /** Finish the cross-fade immediately (clock jumps: panel, bookmark, probe). */
  snapSkyBlend(): void {
    this.skyMix.value = this.skyMixTarget;
  }

  /** point the sun (unit world dir) and re-bake the sky-view LUT */
  async setSun(dir: Vector3): Promise<void> {
    this.setSunDir(dir);
    await this.bakeSkyView();
  }

  /** sample the sky-view LUT for an arbitrary world direction */
  skyColor(dir: NV3): NV3 {
    const elev = asin(clamp(dir.y, -1, 1));
    const lRaw = elev.div(Math.PI / 2);
    const v = sqrt(lRaw.abs()).mul(sign(lRaw)).mul(0.5).add(0.5);
    const sunAz = atan(this.sunDir.z, this.sunDir.x);
    const az = atan(dir.z, dir.x).sub(sunAz);
    const u = az.div(2 * Math.PI).add(0.5).fract();
    // The LUT is pure solar scattering, so it is exactly 0 once the sun sets —
    // a moonlit night still has a sky, just a 1e-3 one. Without this term every
    // night had a perfectly black dome while the ground was moonlit, which is
    // the one thing that cannot physically happen.
    const md = this.moonDir.normalize();
    const moonUp = smoothstep(-0.06, 0.05, md.y);
    const moonT = this.sampleTransmittance(float(RG + 0.35), clamp(md.y, 0, 1))
      .mul(moonUp)
      .mul(this.moonIllum)
      .mul(MOON_SKY_E * SUN_E);
    // Double-buffered: the tables hold the sun's ELEVATION, and at dusk that
    // changes fast enough that a 5 Hz refresh alone reads as a staircase. The
    // cross-fade turns the same bakes into a linear ramp in time.
    const skyUv = vec2(u, v);
    const base = mix(
      texture(this.skyViewLUT, skyUv).rgb,
      texture(this.skyViewLUTB, skyUv).rgb,
      this.skyMix,
    ).mul(SUN_E).add(moonT.mul(vec3(0.5, 0.66, 1.0)));

    // --- P298: Belt of Venus + the Earth's shadow -----------------------------
    // The scattering integral cannot produce these two: both are GEOMETRIC
    // features of the planet's shadow projected on the sky, and our sky-view
    // LUT is an azimuthal scattering table with no notion of "the air behind
    // that direction is in the umbra". With only the integral, the anti-solar
    // horizon goes smoothly from warm to neutral grey — real twilight instead
    // shows a DARK blue-grey band right on the horizon (the shadow, whose top
    // rises ~1.1x the sun's depression) capped by a PINK band a few degrees
    // higher (the Belt of Venus: the last sunlight, reddened, lighting the air
    // above the shadow's edge).
    //
    // Analytic form, the one every game uses because the integral is 100x the
    // cost for the same picture:
    //   shadowTop = -sunY * 1.15   (sin elevation of the umbra's top edge)
    //   shadow    = 1 below shadowTop, 0 above
    //   belt      = Gaussian-ish band just above shadowTop
    // Both are gated to (a) the anti-solar half-space, so they never bleed onto
    // the sunset side, and (b) a sun depth window, so they cannot appear at
    // noon or in the middle of the night.
    const sN = this.sunDir.normalize();
    const muS = clamp(dir.dot(sN), -1, 1);
    // 1 at the anti-solar point, 0 towards the sun; wide ramp so it does not
    // pop as the camera turns.
    const anti = smoothstep(-0.10, -0.70, muS);
    // window: fully on from sun -3 deg to -9 deg, off by +1 deg and -16 deg
    const twi = smoothstep(0.020, -0.028, sN.y).mul(smoothstep(-0.28, -0.12, sN.y));
    const gate = anti.mul(twi);
    const shadowTop = clamp(sN.y.negate().mul(1.15), 0.012, 0.30);
    const aboveHor = smoothstep(-0.006, 0.010, dir.y);
    const inShadow = smoothstep(shadowTop.mul(1.12), shadowTop.mul(0.55), dir.y).mul(aboveHor);
    const beltBand = smoothstep(shadowTop.mul(0.92), shadowTop.mul(1.55), dir.y).mul(
      smoothstep(shadowTop.mul(2.80), shadowTop.mul(1.80), dir.y),
    );
    // Proportional to the local sky, not a fixed radiance: the belt is the same
    // light the sky already carries, only re-tinted and re-distributed, so this
    // cannot blow out when the exposure cap lifts during twilight.
    const lum = base.x.mul(0.2126).add(base.y.mul(0.7152)).add(base.z.mul(0.0722));
    const belt = vec3(1.0, 0.30, 0.40).mul(lum.mul(1.40)).mul(beltBand).mul(gate);
    return base.mul(float(1).sub(inShadow.mul(gate).mul(0.55))).add(belt);
  }

  /**
   * Night sky: the baked equatorial panorama sampled by RA/dec.
   *
   * World → equatorial. Game axes are +X east, +Y up, +Z south, so for hour
   * angle H and declination δ at latitude φ:
   *   sinδ        = y·sinφ − z·cosφ
   *   cosδ·cosH   = y·cosφ + z·sinφ
   *   cosδ·sinH   = −x
   * and RA = LST − H. Two trig calls and one texture fetch per sky pixel.
   */
  private starField(dir: NV3): NV3 {
    const sinDec = dir.y.mul(this.starSinLat).sub(dir.z.mul(this.starCosLat));
    const dec = asin(clamp(sinDec, -1, 1));
    const cosH = dir.y.mul(this.starCosLat).add(dir.z.mul(this.starSinLat));
    const hourAngle = atan(dir.x.negate(), cosH);
    const u = this.starLstRad.sub(hourAngle).div(Math.PI * 2).fract();
    const v = float(0.5).sub(dec.div(Math.PI));
    const tex = texture(this.starPano, vec2(u, v)).rgb;
    // Fade through civil twilight and out at the horizon: a star sitting at full
    // brightness on the terrain silhouette destroys the depth read, and real
    // extinction does the same thing for the same reason.
    const night = float(1).sub(smoothstep(-0.14, 0.0, this.sunDir.y));
    const aboveHorizon = smoothstep(-0.01, 0.02, dir.y);
    const ext = this.sampleTransmittance(float(RG + 0.35), clamp(dir.y, 0, 1));
    return tex.mul(this.starGain).mul(night).mul(aboveHorizon).mul(ext);
  }

  /** full background: sky + transmittance-tinted, limb-darkened sun disc */
  backgroundNode(): NV3 {
    const dir = positionWorldDirection.normalize();
    const sky = this.skyColor(dir);
    const sunDirN = this.sunDir.normalize();
    const cosA = dir.dot(sunDirN);
    const cosR = Math.cos(SUN_ANGULAR_RADIUS);
    const inDisc = smoothstep(cosR, cosR + 0.00008, cosA);
    const centerT = clamp(
      cosA.sub(cosR).div(1 - cosR),
      0,
      1,
    );
    const limb = pow(centerT, 0.45).mul(0.55).add(0.45);
    // P299: PER-PIXEL transmittance, not one sample at the sun's centre.
    //
    // The disc is 1.6° across and the air mass at the horizon changes by ~30 %
    // over that span, so the lower limb looks through several extra kilometres
    // of dense air and comes out distinctly redder (AMS, "Atmospheric Optical
    // Phenomena and Radiative Transfer": the low sun shows "a distinct color
    // gradation from yellow at the top to red at the bottom"). Sampling once at
    // sunDir made the whole disc one colour — a sticker, not a sun.
    const tSun = this.sampleTransmittance(float(RG + 0.35), clamp(dir.y, -1, 1));
    // gate the disc at the horizon — a set sun must not paint a red disc under
    // the sea line, and the grazing transmittance column is the reddest value
    // the LUT holds
    const sunUp = smoothstep(-0.02, 0.012, sunDirN.y);
    // 50 → 30 keeps the low sun under the AgX shoulder long enough for the hue
    // to survive; at 50 the disc clipped back to white before any colour read.
    const sunL = tSun.mul(limb).mul(inDisc).mul(30 * SUN_E).mul(sunUp);

    // --- moon ------------------------------------------------------------------
    // A phase-shaped disc with REAL LUNAR ALBEDO (terrafront P201/P202/P205).
    // The disc IS the near hemisphere of the moon, so the transverse geometry
    // doubles as surface normals: s = sin(θ)/sin(θdisc) is the 0..1 radius of
    // the point on the lunar sphere, nView its component towards the viewer,
    // and (qn·East, qn·North) sample the equirect albedo map.
    const md = this.moonDir.normalize();
    const cosM = clamp(dir.dot(md), -1, 1);
    const cosRM = Math.cos(MOON_ANGULAR_RADIUS);
    const sinRM = Math.sin(MOON_ANGULAR_RADIUS);
    // Rim feather lives OUTSIDE the rim (12 % of the angular radius ≈ 1 px at
    // 720p/56°). The old ramp ran inward over 40 % of the radius, which is half
    // of why the disc read as a fuzzy blob.
    const discMask = smoothstep(Math.cos(MOON_ANGULAR_RADIUS * 1.12), cosRM, cosM);
    // Transverse geometry. The offset from the moon centre is sin(angle), NOT
    // cos(angle): dividing by cosRM (≈1) left everything in the 1e-2 range and
    // every downstream test saturated — the "phase-shaped disc" rendered as a
    // full circle at every phase, i.e. a small white sun (P249).
    const q = dir.sub(md.mul(cosM));
    const qLen = max(q.length(), 1e-6);
    const qn = q.div(qLen);
    const sRaw = qLen.div(sinRM);
    const s = clamp(sRaw, 0, 1);
    const s2 = sRaw.mul(sRaw);
    const inCircle = smoothstep(1.0, 0.955, s2);
    const nView = sqrt(max(0, float(1).sub(s2)));
    // Terminator from the TRUE sun direction. The visible hemisphere's outward
    // normal is n̂ = s·qn − nView·m̂ and the sun is û = cosE·m̂ + sinE·b̂, so
    // lit ⟺ n̂·û > 0 ⟺ s·(qn·û⊥) > nView·cosE — a crescent hugs the sun that
    // lights it, new moon dark, full moon lit.
    const sd = this.sunDir.normalize();
    const cosE = clamp(sd.dot(md), -1, 1);
    const sunPerp = sd.sub(md.mul(cosE));
    const term = s.mul(qn.dot(sunPerp)).sub(nView.mul(cosE));
    const lit = smoothstep(-0.02, 0.02, term);
    // P201: real albedo. The surface normal's transverse part is s·(qn·axis) —
    // NOT dot(rayDir, axis): the ray only sweeps ~1° across the whole disc, so
    // the naive form sampled a single texel and rendered a flat disc.
    const nEast = qn.dot(this.uMoonEast).mul(s);
    const nNorth = qn.dot(this.uMoonNorth).mul(s);
    // +0.5: a standard equirect puts longitude 0 at the CENTRE of the image,
    // unlike the star panorama whose RA 0 sits at x = 0. uMoonSpin rotates the
    // face; v = colatitude/π matches flipY=false (image top row = north pole).
    const moonUV = vec2(
      atan(nEast, nView).mul(0.15915494).add(0.5).add(this.uMoonSpin),
      clamp(nNorth, -1, 1).acos().mul(0.31830989),
    );
    const albRaw = this.moonMap.sample(moonUV).rgb;
    // Mean-relative, not absolute: dividing by the map's own linear mean keeps
    // the disc's average at 1 so the phase/brightness chain still means what it
    // says. The clamp only trims the extremes of the mosaic.
    const albedo = clamp(albRaw.div(MOON_ALBEDO_MEAN), 0.25, 2.2);
    // moonMapOn=0 reproduces the flat disc exactly (mix to 1) — also the boot /
    // failed-fetch state.
    const skin = mix(vec3(1), albedo.mul(this.uMoonMapGain), this.uMoonMapOn);
    // Limb darkening (terrafront's 0.45 + 0.55·centerT^0.45): the lunar surface
    // brightens towards the centre of the face, which is what makes a textured
    // disc read as a sphere instead of a sticker.
    const moonCenterT = clamp(cosM.sub(cosRM).div(1 - cosRM), 0, 1);
    const moonLimb = pow(moonCenterT, 0.45).mul(0.55).add(0.45);
    const moonT = this.sampleTransmittance(float(RG + 0.35), clamp(md.y, 0, 1));
    const moonUp = smoothstep(-0.02, 0.012, md.y);
    // A daytime moon is real but FAINT — its surface is duller than the blue
    // sky around it. Without this fade a new-moon noon would show a second sun.
    const dayFade = float(1).sub(sunUp.mul(0.78));
    // Albedo is a SURFACE property: it multiplies the lit disc only. Folding it
    // into (core + halo) textured the glare ring as well and smeared the maria
    // into a cratered blob five times the disc's diameter (terrafront P202).
    // The (0.15 + 0.85·illum) factor is terrafront's: a gibbous disc puts out
    // less total light than a full one, even before the terminator mask.
    const phaseGain = float(0.15).add(this.moonIllum.mul(0.85));
    const discL = moonT.mul(lit).mul(inCircle).mul(discMask).mul(moonLimb).mul(skin)
      .mul(phaseGain)
      .mul(MOON_DISC_E * SUN_E).mul(moonUp).mul(dayFade);
    // Halo reach rides the DISC (1.5 radii), not a fixed angle. A fixed 3.15°
    // e-fold turned a 1.3° moon into a 15° searchlight — and because the halo
    // is brighter than the disc's unlit face, it carpeted the whole disc and
    // the sky out to ~6° with clipped white: a round white dot in a bright
    // smear, i.e. "a second sun that is still up at night". `|sRaw − 1|` puts
    // the glare on the LIMB and decays on both sides of it, so the terminator
    // survives and there is no flat floor over the dark side.
    const haloBand = clamp(float(1).sub(abs(sRaw.sub(1)).mul(1 / 1.5)), 0, 1);
    const halo = pow(haloBand, 6).mul(moonT).mul(this.moonIllum).mul(MOON_HALO_E * SUN_E).mul(moonUp).mul(dayFade);

    const stars = this.starField(dir);
    return sky.add(sunL).add(discL).add(halo.mul(vec3(0.6, 0.72, 1.0))).add(stars);
  }

  /**
   * Terrain occluder for the haze (optional). The analytic atmosphere bakes a
   * BARE planet — the sky-view LUT has no ridges in it — so as a haze source
   * it keeps full sunlit brightness behind a ridge that visibly hides the
   * sun. That is the "glow bleeds through the ridge" frame. With an occluder
   * the shaded part of the haze is scaled down by a horizon march along the
   * sun, the same test Froxels runs per froxel.
   */
  setTerrainOccluder(hf: Heightfield | null): void {
    this.occHf = hf;
  }

  /**
   * Aerial perspective for post: altitude-aware analytic atmosphere PLUS a
   * boundary-layer haze term (humid valley mist — the references' depth
   * layering is this, not clean-air rayleigh, which is subtle under 15 km).
   */
  aerial(color: NV3, viewDir: NV3, camAltKm: NF, distKm: NF, camPosM: NV3 | null = null): NV3 {
    const fragAlt = camAltKm.add(viewDir.y.mul(distKm)).max(0);
    const hAvg = camAltKm.add(fragAlt).mul(0.5).max(0.02);
    const dr = exp(hAvg.div(-HR));
    const dm = exp(hAvg.div(-HM));
    const tauR = betaR.mul(dr).mul(distKm);
    const tauM = float(BETA_M_E).mul(dm).mul(distKm);

    // boundary-layer fog: density k·exp(−(h−h0)/Hf); exact path integral
    const FOG_K = 0.22; // extinction at the reference height, per km
    const FOG_H0 = 0.16; // reference altitude (≈ valley floor), km
    const FOG_HF = 0.38; // scale height, km
    const y0 = camAltKm.sub(FOG_H0).div(FOG_HF);
    const y1 = fragAlt.sub(FOG_H0).div(FOG_HF);
    const dy = y1.sub(y0);
    const flat = dy.abs().lessThan(1e-4);
    const integ = flat.select(
      exp(y0.negate()).mul(distKm),
      exp(y0.negate()).sub(exp(y1.negate())).div(dy).mul(distKm),
    );
    const tauF = integ.mul(FOG_K).max(0);

    const T = vexp3(tauR.add(tauM).add(tauF).negate());
    // The sky-view LUT carries no terrain: sampled along a DOWNWARD view it
    // returns the 180 km grazing ray, which is the brightest column in the
    // table (the low sun's Mie peak). Blending that in as haze painted the
    // distant ground with sunlit-sky radiance — the "glow bleeds through the
    // ridge" frame. Sample the dome just above the horizon instead, the same
    // lift edgeFogColor uses; the (1−T) energy exchange stays untouched.
    const skyDir = vec3(viewDir.x, viewDir.y.max(0.02), viewDir.z).normalize();
    const sky = this.skyColor(skyDir);
    // The haze in a ridge's shadow is lit by the residual dome, not by the
    // beam: 0.45 keeps the ambient read (matches the froxel floor) instead of
    // punching a black hole where the geometry is already dark.
    let sunVis: NF | null = null;
    if (this.occHf !== null && camPosM !== null) {
      const hf = this.occHf;
      const sunN = this.sunDir.normalize();
      const sUp = vec3(sunN.x, sunN.y.max(0.012), sunN.z).normalize();
      const shadePoint = camPosM.add(viewDir.mul(distKm.mul(1000)));
      const v = float(1).toVar();
      // Above ~13° the beam clears any ridge in this world, so the march is
      // skipped outright (uniform branch — every pixel takes the same side).
      If(this.sunDir.y.lessThan(0.22), () => {
        const vv = float(1).toVar();
        for (const dSun of [160, 400, 800, 1500]) {
          const q = shadePoint.add(sUp.mul(dSun));
          // probes leaving the heightfield are open sea, never an occluder
          const inside = abs(q.x).lessThan(WORLD_HALF).and(abs(q.z).lessThan(WORLD_HALF));
          const h = hf.sampleHeightNearest(clamp(q.xz, -WORLD_HALF + 1, WORLD_HALF - 1));
          vv.mulAssign(inside.select(smoothstep(-10, 2, q.y.sub(h)), float(1)));
        }
        v.assign(mix(float(1), vv, smoothstep(0.22, 0.14, this.sunDir.y)));
      });
      sunVis = v;
    }
    // P252d: at night the dome (moonT term) reads brighter than moonlit
    // ground, so in-scatter LIFTS distant terrain above the near field.
    // Scale the whole blend by the knob inside the solar-elevation night gate.
    const nightF = float(1).sub(smoothstep(-0.12, 0.02, this.sunDir.y));
    const hazeK = mix(float(1), this.nightHaze, nightF);
    // per-channel energy exchange: blue extinguishes first → haze reads blue
    const inScatter = sky.mul(vec3(1).sub(T)).mul(hazeK);
    return color.mul(T).add(
      sunVis === null ? inScatter : inScatter.mul(mix(float(0.45), float(1), sunVis)),
    );
  }

  /**
   * P268 in-scatter colour for the boundary mist. Sampling the dome along the
   * actual view direction is wrong for ground-level fog: looking down pulls the
   * LOWER-hemisphere LUT (near-black at night, dark rock by day) and the mist
   * becomes a black floor instead of fog. Lift the sample just above the
   * horizon, which is what thick ground fog scattering toward the viewer
   * actually reads as, and let the sun/moon/star terms ride along for free.
   *
   * Desaturated 40 % toward its own luminance: the raw horizon colour at sunset
   * is a saturated orange, and undiluted it read as lens glare rather than fog.
   */
  edgeFogColor(dir: NV3): NV3 {
    const flat = vec3(dir.x, dir.y.max(0.03), dir.z).normalize();
    const base = this.skyColor(flat).mul(float(1.06));
    const lum = dot(base, vec3(0.2126, 0.7152, 0.0722));
    return base.mul(0.6).add(vec3(lum.mul(0.4)));
  }

  /** CPU transmittance toward the sun at ground level (for light color) */
  sunTransmittanceCpu(sunDir: Vector3): [number, number, number] {
    const r = RG + 0.35;
    const mu = Math.max(-1, Math.min(1, sunDir.y));
    const disc = r * r * (mu * mu - 1) + RT * RT;
    const d = Math.max(0, -r * mu + Math.sqrt(Math.max(0, disc)));
    const N = 40;
    const dt = d / N;
    const tau = [0, 0, 0];
    for (let s = 0; s < N; s++) {
      const t = (s + 0.5) * dt;
      const rx = Math.sqrt(t * t + r * r + 2 * t * r * mu);
      const h = Math.max(0, rx - RG);
      const drD = Math.exp(-h / HR);
      const dmD = Math.exp(-h / HM);
      const dozD = Math.max(0, 1 - Math.abs(h - 25) / 15);
      for (let c = 0; c < 3; c++) {
        tau[c] =
          (tau[c] as number) +
          ((BETA_R[c] as number) * drD + BETA_M_E * dmD + (BETA_O[c] as number) * dozD) * dt;
      }
    }
    return [Math.exp(-(tau[0] as number)), Math.exp(-(tau[1] as number)), Math.exp(-(tau[2] as number))];
  }
}
