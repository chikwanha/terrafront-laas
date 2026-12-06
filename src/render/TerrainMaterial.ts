/**
 * Terrain shading — shared by near tiles and the far vista shell.
 *
 * Splat classes are derived from CONTINUOUS fields (slope, snow, moisture,
 * rock exposure, zone masks) so everything filters cleanly; the quantized
 * biome id channel is only for scatter passes (read with textureLoad there).
 *
 * Macro–meso–micro law: every class gets a 2–50 m macro variation layer, a
 * ~1.5 m meso albedo/normal band, and a ~0.2 m micro normal band (near only).
 * Snow edges are hash-dithered. Wet margins darken. Far mode swaps the micro
 * bands for far-detail synthesis: ridged noise re-amplified in the normal
 * domain so distant mountains stay serrated (Pillar D).
 *
 * PERF: all repeated noise comes from the baked NoiseBake textures (was ~35
 * live noise evaluations per pixel ≈ 52 ms/frame; now ~14 filtered fetches).
 * Gradient channels are pre-derived, so bump/ridge detail is one fetch
 * instead of four finite-difference evaluations.
 */

import type { StorageTexture } from 'three/webgpu';
import {
  cameraPosition,
  clamp,
  float,
  mix,
  normalWorld,
  positionWorld,
  smoothstep,
  texture,
  transformNormalToView,
  vec2,
  vec3,
} from 'three/tsl';
import type { NF, NV2, NV3, NV4 } from '../gpu/TSLTypes';
import { hash12 } from '../gpu/noise/NoiseTSL';
import {
  PERIOD_FBM,
  PERIOD_RID,
  PERIOD_VAL,
} from '../gpu/passes/NoiseBake';
import { sunU } from './VegMaterials';
import { zoneMasks, type MacroParams } from '../world/MacroMap';
import {
  LAKE_LEVEL,
  RELIEF_SCALE,
  WORLD_HALF,
  WORLD_SIZE,
  reliefAltitude,
} from '../world/WorldConst';

export interface TerrainShadingInputs {
  /** rgba16f: xyz world normal, w slope */
  normalTex: StorageTexture;
  /** rgba8: biomeId/8, snow, vegDensity, rockExposure (LINEAR-filtered) */
  biomeTex: StorageTexture;
  /** rgba16f at sim res: moisture, flowStrength, riverDepth, W */
  fieldsTex: StorageTexture;
  /** baked tileable noise (NoiseBake channel map) */
  noiseA: StorageTexture;
  noiseB: StorageTexture;
  mp: MacroParams;
  /** far shell: cheaper bands + far-detail synthesis */
  far: boolean;
  /** baked world sea level (m) — null/undefined for the default world */
  seaLevel?: number | null;
  /** ?view=dbg* channel triage (dev only) */
  dbg?: string;
  /**
   * world-space normal override (xyz) + slope (w). The far shell passes its
   * analytic per-vertex normal here — the baked normal texture does not exist
   * beyond the world edge.
   */
  baseNormalSlope?: NV4;
}

export interface TerrainShading {
  colorNode: NV3;
  normalNode: NV3;
  roughnessNode: NF;
  /** final shading normal in WORLD space (for probe irradiance) */
  worldNormalNode: NV3;
  /** ?view=walldbg triage: r = cliffK, g = |n.y|, b = rockW */
  wallDebugNode: NV3;
  /** ?view=dbg* channel triage */
  debugNode: NV3;
}

const uvFromWorld = (p: NV2): NV2 => p.div(WORLD_SIZE).add(0.5);

/**
 * Micro-displacement constants — SHARED by the TerrainTiles vertex stage
 * (geometry) and the fragment normal counterpart below. fbm(2.6 m) rolls +
 * val(0.9 m) breakup + ridged(1.15 m) creases (rock-weighted); amplitude
 * fades out 45→85 m and is gated by slope/rockExposure so grass meadows
 * stay smooth under their blade carpet (veg sits on the undisplaced field).
 */
export const DISP = {
  // displacement amplitudes and slope knees live in compressed-relief space
  base: 0.15 * RELIEF_SCALE,
  rock: 0.55 * RELIEF_SCALE,
  gravel: 0.3 * RELIEF_SCALE,
  fade0: 45,
  fade1: 85,
  sF1: 2.6,
  sF2: 0.9,
  sRid: 1.15,
  wF1: 0.55 * RELIEF_SCALE,
  wF2: 0.33 * RELIEF_SCALE,
  wRid: 0.62 * RELIEF_SCALE,
  ridBase: 0.25,
  slopeKnee0: 0.45 * RELIEF_SCALE,
  slopeKnee1: 0.95 * RELIEF_SCALE,
} as const;

export function buildTerrainShading(inp: TerrainShadingInputs): TerrainShading {
  const wp = positionWorld;
  const wxz = wp.xz;
  const uv = uvFromWorld(wxz);
  const h = wp.y;

  // --- baked-noise helpers (uv = world / (scale · channel period)) -----------
  /** value noise [0,1] at world feature scale `s` m */
  const val = (s: number, ox = 0, oz = 0): NF =>
    texture(inp.noiseA, wxz.div(s * PERIOD_VAL).add(vec2(ox, oz))).x;
  /** signed value noise [-1,1] */
  const valS = (s: number, ox = 0, oz = 0): NF => val(s, ox, oz).mul(2).sub(1);
  /** fbm-3 [0,1] */
  const fbmV = (s: number, ox = 0, oz = 0): NF =>
    texture(inp.noiseA, wxz.div(s * PERIOD_FBM).add(vec2(ox, oz))).y;
  /** fbm-3 gradient (d/dx, d/dz in world units at feature scale s) */
  const fbmG = (s: number, ox = 0, oz = 0): NV2 =>
    texture(inp.noiseA, wxz.div(s * PERIOD_FBM).add(vec2(ox, oz))).zw.div(s);
  /** ridged-3 gradient (world units at feature scale s) */
  const ridG = (s: number): NV2 =>
    texture(inp.noiseB, wxz.div(s * PERIOD_RID)).xy.div(s);
  /** 1D band noise [0,1] along an arbitrary phase axis */
  const band = (phase: NF, lane: NF): NF =>
    texture(inp.noiseA, vec2(phase, lane).div(PERIOD_VAL)).x;

  const ns = inp.baseNormalSlope ?? texture(inp.normalTex, uv);
  const baseNormal = ns.xyz.normalize().toVar();
  const slope = ns.w.toVar();
  const bio = texture(inp.biomeTex, uv);
  const fields = texture(inp.fieldsTex, uv);
  // Beyond the world edge the baked maps clamp to their last texel row and
  // SMEAR it radially across the vista shell (pale streaks). Cross-fade to
  // procedural estimates outside the domain (far shell only).
  const outsideK = inp.far
    ? smoothstep(
        WORLD_HALF * 0.96,
        WORLD_HALF * 1.0,
        wxz.abs().x.max(wxz.abs().y),
      )
    : float(0);
  const snowProc = smoothstep(
    reliefAltitude(950),
    reliefAltitude(1300),
    h.add(valS(620, 0.23, 0.57).mul(140 * RELIEF_SCALE)),
  );
  const vegProc = smoothstep(
    0.55 * RELIEF_SCALE,
    0.28 * RELIEF_SCALE,
    slope,
  ).mul(smoothstep(reliefAltitude(1350), reliefAltitude(900), h));
  const rockProc = smoothstep(0.55 * RELIEF_SCALE, 0.95 * RELIEF_SCALE, slope);
  const snowField = mix(bio.g, snowProc, outsideK);
  const vegDensity = mix(bio.b, vegProc, outsideK);
  const rockExposure = mix(bio.a, rockProc, outsideK);
  const moisture = mix(fields.x, float(0.35), outsideK);
  const flowStrength = mix(fields.y, float(0), outsideK);
  const riverDepth = mix(fields.z, float(0), outsideK);
  const zm = zoneMasks(wxz, inp.mp);

  // ---------- macro variation (2–50 m breakup — tiling killer) ----------------
  let macroA = val(43.7);
  let macroB = val(11.3, 0.37, 0.61);
  let macroMix = macroA.mul(0.65).add(macroB.mul(0.35));
  let macroTint = macroMix.sub(0.5).mul(0.16); // ±8% value shift

  // ---------- meso/micro detail noise ------------------------------------------
  let meso = inp.far ? float(0.5) : fbmV(1.45);
  let micro = inp.far ? float(0.5) : val(0.19, 0.71, 0.13);

  // Island cliffs: the base detail is projected from XZ, so a near-vertical
  // wall keeps the same noise value all the way up and reads as vertical
  // cloth. On steep faces blend in a wall-projected sample (ZY for ±X faces,
  // XY for ±Z faces). Default world keeps its exact graph (JS branch, no
  // extra fetches).
  let rockMeso = meso;
  let rockMicro = micro;
  let lichenN = val(23.7, 0.53, 0.27);
  let wallBandN = fbmV(7.3, 0.13, 0.49);
  let ledgePockN = val(2.9, 0.61, 0.07);
  let wallFineN = val(2.9, 0.61, 0.07);
  let cliffK: NF = float(0);
  let dbgNode: NV3 = vec3(0);
  let wallMacroA: NF = macroA;
  let wallMacroTint: NF = float(0);
  let wallNormalY: NF = float(0);
  let projK: NF = float(0);
  if (typeof inp.seaLevel === 'number') {
    const steep = float(1).sub(baseNormal.y.abs());
    // projK — surface-aligned projection for ALL detail. XZ projection
    // compresses detail by cos(slope) along the fall line, so ANY hillside
    // streaks up-and-down in screen space, not just a vertical wall: a 35°
    // face still reads as vertical cloth. Island only.
    projK = smoothstep(0.02, 0.28, steep);
    // cliffK — "this is a real rock wall" (60°+): bedded palette + geometry
    // normal override. Kept separate so a grassy 30° slope does not turn gray.
    cliffK = smoothstep(0.12, 0.5, steep);
    const wallVal = (s: number, ox = 0, oz = 0): NF => {
      const ax = baseNormal.x.abs();
      const az = baseNormal.z.abs();
      const a = texture(
        inp.noiseA,
        vec2(wp.z, wp.y).div(s * PERIOD_VAL).add(vec2(ox, oz)),
      ).x;
      const b = texture(
        inp.noiseA,
        vec2(wp.x, wp.y).div(s * PERIOD_VAL).add(vec2(oz, ox)),
      ).x;
      return a.mul(ax).add(b.mul(az)).div(ax.add(az).add(0.001));
    };
    const wallFbm = (s: number, ox = 0, oz = 0): NF => {
      const ax = baseNormal.x.abs();
      const az = baseNormal.z.abs();
      const a = texture(
        inp.noiseA,
        vec2(wp.z, wp.y).div(s * PERIOD_FBM).add(vec2(ox, oz)),
      ).y;
      const b = texture(
        inp.noiseA,
        vec2(wp.x, wp.y).div(s * PERIOD_FBM).add(vec2(oz, ox)),
      ).y;
      return a.mul(ax).add(b.mul(az)).div(ax.add(az).add(0.001));
    };
    wallMacroA = wallVal(43.7);
    wallMacroTint = wallVal(43.7).mul(0.65).add(
      wallVal(11.3, 0.37, 0.61).mul(0.35),
    ).sub(0.5).mul(0.16);
    wallNormalY = wallVal(1.45).sub(0.5).mul(2);
    // generic detail (grass, sand, soil, snow, scree — everything) gets the
    // same treatment: XZ noise on a slope is the streak source
    macroA = mix(macroA, wallMacroA, projK);
    macroB = mix(macroB, wallVal(11.3, 0.37, 0.61), projK);
    macroMix = macroA.mul(0.65).add(macroB.mul(0.35));
    macroTint = mix(macroTint, wallMacroTint, projK);
    meso = mix(meso, wallFbm(1.45), projK);
    micro = mix(micro, wallVal(0.19, 0.71, 0.13), projK);
    rockMeso = meso;
    rockMicro = micro;
    lichenN = mix(lichenN, wallVal(23.7, 0.53, 0.27), projK);
    wallBandN = mix(wallBandN, wallFbm(7.3, 0.13, 0.49), projK);
    ledgePockN = mix(ledgePockN, wallVal(2.9, 0.61, 0.07), projK);
    wallFineN = wallVal(2.9, 0.61, 0.07);
  }

  // ---------- class palettes ----------------------------------------------------
  // rock: subtle strata banding; warm rust in the alpine zone, pale gray in
  // karst. Low contrast + heavy phase warp so it reads as geology, not zebra.
  const strataPhase = h
    .mul(0.028 / RELIEF_SCALE)
    .add(valS(74, 0.11, 0.83).mul(3.6))
    .add(valS(540, 0.43, 0.29).mul(2.4))
    .add(valS(27, 0.91, 0.07).mul(1.3)); // fine jitter fragments the bands
  const strata = band(strataPhase, valS(610, 0.67, 0.41).mul(1.7).add(31.7))
    .mul(0.36)
    .add(0.3); // compress contrast — long smooth walls turn 'layer cake' fast
  // reference peaks are DARK: gray-blue mass with rust faces catching light —
  // pale palettes washed the whole massif into cream at golden hour
  const alpRock = mix(vec3(0.16, 0.135, 0.125), vec3(0.38, 0.26, 0.18), strata);
  const karstRock = mix(vec3(0.3, 0.3, 0.29), vec3(0.5, 0.48, 0.44), strata);
  const genericRock = mix(vec3(0.26, 0.245, 0.225), vec3(0.42, 0.39, 0.35), strata);
  let rockCol = mix(genericRock, karstRock, zm.tKarst);
  rockCol = mix(rockCol, alpRock, zm.tAlp.mul(0.85));
  // iron-oxide bands: dark rust layers at noise-chosen elevations (refs show
  // strong hue layering on alpine faces)
  const ironPhase = band(
    h.mul(0.011 / RELIEF_SCALE),
    valS(800, 0.07, 0.93).mul(1.3).add(57.3),
  );
  const ironBand = smoothstep(0.45, 0.62, ironPhase).mul(smoothstep(0.85, 0.62, ironPhase));
  rockCol = mix(rockCol, vec3(0.3, 0.18, 0.12), ironBand.mul(zm.tAlp.mul(0.6).add(0.12)));
  // lichen/weathering: dark macro splotches on long-exposed faces
  const lichen = smoothstep(0.6, 0.85, lichenN);
  rockCol = mix(rockCol, rockCol.mul(0.62), lichen.mul(0.5));
  // cavity dirt: concave-ish micro band darkening (wall-projected on cliffs)
  rockCol = rockCol.mul(rockMeso.mul(0.22).add(0.89)).mul(rockMicro.mul(0.1).add(0.95));
  if (typeof inp.seaLevel === 'number') {
    // Horizontal bedding is the strongest cue that a cliff is rock rather
    // than stretched cloth. The wall noise varies the phase along the coast so
    // the beds are not a single perfect ring.
    const bed = smoothstep(
      0.32,
      0.86,
      h.mul(0.55).add(wallMacroA.mul(4)).sin().mul(0.5).add(0.5),
    );
    // Replace most of the smeared XZ-projected rock colour on the wall with a
    // clean bedded palette. The wall-projected fine noise keeps it from
    // looking like flat paint; the horizontal beds carry the geology cue.
    const cliffRock = mix(vec3(0.15, 0.145, 0.135), vec3(0.34, 0.31, 0.27), bed)
      .mul(wallFineN.mul(0.18).add(0.91));
    rockCol = mix(rockCol, cliffRock, cliffK.mul(0.75));
    if (inp.dbg === 'wallfine') dbgNode = vec3(wallFineN);
    else if (inp.dbg === 'bed') dbgNode = vec3(bed);
    else if (inp.dbg === 'cliffrock') dbgNode = cliffRock;
    else if (inp.dbg === 'wallmacro') dbgNode = vec3(wallMacroA);
  }

  const scree = vec3(0.36, 0.345, 0.325).mul(meso.mul(0.35).add(0.78));
  const soil = mix(vec3(0.155, 0.12, 0.085), vec3(0.24, 0.195, 0.135), meso).mul(
    micro.mul(0.2).add(0.9),
  );
  // grass field color = the FINAL grass LOD: matched to the blade-ring
  // palette (screen-average of the blade ramps) with the SAME ~1.6 m patch
  // dryness, so the geometric grass dissolves into this instead of ending
  // at a visible ring edge ("empty terrain" feedback)
  const patchN = val(1.6, 0.23, 0.77);
  const grassG = mix(vec3(0.036, 0.094, 0.019), vec3(0.06, 0.13, 0.028), macroA);
  const grassDry = vec3(0.15, 0.122, 0.052);
  const grassCol = mix(
    grassG,
    grassDry,
    smoothstep(0.6, 0.92, patchN.mul(0.55).add(macroB.mul(0.45))),
  ).mul(meso.mul(0.25).add(0.85));
  // forest floor: litter brown blended w/ moss by moisture
  const litter = mix(soil, vec3(0.18, 0.15, 0.095), meso);
  const mossy = vec3(0.11, 0.185, 0.065);
  const forestFloor = mix(litter, mossy, smoothstep(0.45, 0.8, moisture).mul(0.7));
  // gravel/cobble tint in stream channels
  const gravel = mix(vec3(0.34, 0.33, 0.31), vec3(0.47, 0.45, 0.43), micro);
  const snowCol = mix(vec3(0.86, 0.88, 0.94), vec3(0.93, 0.95, 0.99), macroA).mul(
    meso.mul(0.08).add(0.95),
  );

  // ---------- class weights ------------------------------------------------------
  // Tried island-only thresholds of 0.95/1.6 (26.6°…42.8°) to turn the pale
  // coastal banks into grass: measured WORSE — the banks sprouted patchy 4 m
  // moss clumps and the vertical streaking came back with them. The 30° skirt
  // reading as rock is the lesser evil; keep the original numbers.
  const rockW = smoothstep(
    0.62 * RELIEF_SCALE,
    1.15 * RELIEF_SCALE,
    slope,
  )
    .max(rockExposure.mul(0.85))
    .toVar();
  const screeW = smoothstep(0.42 * RELIEF_SCALE, 0.62 * RELIEF_SCALE, slope)
    .mul(smoothstep(1.15 * RELIEF_SCALE, 0.7 * RELIEF_SCALE, slope))
    .mul(smoothstep(reliefAltitude(380), reliefAltitude(700), h))
    .mul(rockW.oneMinus());
  const grassW = smoothstep(0.5 * RELIEF_SCALE, 0.22 * RELIEF_SCALE, slope)
    .mul(vegDensity)
    .mul(zm.tKarst.mul(0.5).oneMinus())
    .mul(rockW.oneMinus());
  const forestW = vegDensity
    .mul(smoothstep(0.9 * RELIEF_SCALE, 0.45 * RELIEF_SCALE, slope))
    .mul(smoothstep(0.25, 0.6, moisture.add(zm.tKarst.mul(0.3))))
    .mul(rockW.oneMinus());
  // gravel only for REAL channels on open ground: weak-flow rills under
  // grass painted pale streaks down every meadow hillside — those should
  // darken via moisture instead
  const riverW = smoothstep(0.3, 0.68, flowStrength)
    .mul(smoothstep(0.45 * RELIEF_SCALE, 0.2 * RELIEF_SCALE, slope))
    .mul(grassW.mul(0.75).oneMinus());

  // SAND (island only): pale sand on the beach face and the shallow sea bed,
  // so the shallows read turquoise through the water. Never on cliffs; the
  // noise term breaks the contour-line look of the sand/grass boundary.
  const sandW: NF =
    typeof inp.seaLevel === 'number'
      ? smoothstep(
          inp.seaLevel + 3.4,
          inp.seaLevel + 1.3,
          h.add(valS(11.3, 0.37, 0.61).mul(1.1)),
        )
          .mul(smoothstep(0.55 * RELIEF_SCALE, 0.28 * RELIEF_SCALE, slope))
          .mul(rockW.oneMinus())
      : float(0);
  const sandCol = mix(vec3(0.47, 0.41, 0.3), vec3(0.36, 0.31, 0.23), meso).mul(
    micro.mul(0.18).add(0.91),
  );

  // snow with hash-dithered edge (reads as crisp organic boundary, not
  // gradient). Dither only near the boundary — ungated it sprinkled white
  // pixels over bare rock wherever snowField hovered above zero.
  const ditherGate = smoothstep(0.06, 0.22, snowField).mul(smoothstep(0.95, 0.6, snowField));
  const dither = hash12(wxz.mul(7.31)).sub(0.5).mul(0.34).mul(ditherGate);
  const snowW = smoothstep(0.16, 0.5, snowField.add(dither)).toVar();

  // ---------- composite -----------------------------------------------------------
  // standing-water beds (kettle ponds, lake): fine dark silt, not gravel —
  // the real Phase-6 water surface + Beer–Lambert absorption sit above this
  const pondK = smoothstep(1.1, 2.6, riverDepth).mul(
    smoothstep(0.3 * RELIEF_SCALE, 0.12 * RELIEF_SCALE, slope),
  );
  let col: NV3 = soil;
  col = mix(col, grassCol, grassW);
  col = mix(col, forestFloor, forestW);
  col = mix(col, scree, screeW);
  col = mix(col, rockCol, rockW);
  if (typeof inp.seaLevel === 'number') {
    // The global macro tint is XZ-projected; on a vertical face it is constant
    // with height and paints the whole wall in vertical bands. Give the rock
    // class a wall-projected tint instead.
    col = mix(col, col.mul(wallMacroTint.add(1)), rockW.mul(cliffK));
  }
  col = mix(col, gravel, riverW.mul(0.85).mul(pondK.oneMinus()));
  col = mix(col, vec3(0.055, 0.052, 0.038), pondK);
  // sand goes AFTER the pond silt so the sea bed is sand too (deep water
  // absorbs it anyway) and BEFORE the snow mix
  col = mix(col, sandCol, sandW);
  col = mix(col, snowCol, snowW);
  // The global macro tint is XZ-only; on island cliff rock it is the last
  // remaining vertical-band source. Cliff rock already got the wall-projected
  // tint above, so suppress the global one there.
  let globalTint = macroTint;
  if (typeof inp.seaLevel === 'number') {
    globalTint = mix(macroTint, float(0), rockW.mul(cliffK));
  }
  col = col.mul(globalTint.add(1));

  // feedback 2.8 (splat half): a real grass field is DIRECTIONAL — forward
  // scatter through backlit blades brightens and warms it toward the sun at
  // grazing view angles. Distance-gated: near meadows have actual blades
  // (g0–g3); this gives the 200 m+ sward the same directional life so the
  // far layers dissolve into a live field, not flat paint.
  {
    const vDir = positionWorld.sub(cameraPosition).normalize();
    const sunD = vec3(sunU.dir as unknown as NV3).normalize();
    const toSun = vDir.dot(sunD).max(0);
    const grazing = float(1).sub(baseNormal.dot(vDir.negate()).abs()).pow2();
    const sheenK = grassW
      .mul(snowW.oneMinus())
      .mul(toSun.pow(3))
      .mul(grazing)
      .mul(smoothstep(0.05, 0.22, sunD.y))
      .mul(smoothstep(60, 220, positionWorld.sub(cameraPosition).length()))
      .mul(0.55);
    col = col.add(vec3(0.085, 0.1, 0.032).mul(sheenK)) as NV3;
  }

  // gorge/ravine wall vegetation (scene1: ravine walls are NOT bare — they
  // carry moss bands, hanging greens and ledge clumps). Steep faces in damp
  // valleys grow green in noise pockets: fbm bands read as hanging veg,
  // value-noise pockets as ledge clumps. Karst gorges get the most.
  const wallK = smoothstep(0.62 * RELIEF_SCALE, 1.0 * RELIEF_SCALE, slope)
    .mul(smoothstep(0.12, 0.42, moisture.add(riverDepth.mul(2))))
    .mul(smoothstep(reliefAltitude(1350), reliefAltitude(700), h))
    .mul(snowW.oneMinus())
    .mul(zm.tKarst.mul(0.45).add(0.55));
  const wallBands = smoothstep(0.38, 0.72, wallBandN);
  const ledgePock = smoothstep(0.45, 0.78, ledgePockN);
  const wallVeg = wallK
    .mul(wallBands.mul(0.85).add(ledgePock.mul(0.6)))
    .clamp(0, 0.92);
  const wallGreen = mix(vec3(0.07, 0.115, 0.04), vec3(0.105, 0.165, 0.05), wallMacroA);
  col = mix(col, wallGreen, wallVeg);
  if (inp.dbg === 'weights') dbgNode = vec3(rockW, grassW, wallVeg);
  else if (inp.dbg === 'wallband') dbgNode = vec3(wallBandN, rockMeso, ledgePockN);

  // wet darkening: river margins, lake shores, marshes
  const wetRef = inp.seaLevel ?? LAKE_LEVEL;
  const shoreWet = smoothstep(
    wetRef + 2.5 * RELIEF_SCALE,
    wetRef + 0.3 * RELIEF_SCALE,
    h,
  );
  const wet = clamp(
    smoothstep(0.55, 0.95, moisture).mul(0.5).add(riverDepth.mul(2)).add(shoreWet.mul(0.6)),
    0,
    0.75,
  ).mul(snowW.oneMinus());
  col = col.mul(wet.mul(0.55).oneMinus());

  // ---------- normal perturbation ---------------------------------------------------
  // far-detail synthesis (Pillar D): serrated normal-domain detail keeps
  // mid/far ridges craggy where geometric density has LOD'd out. Applied by
  // DISTANCE on both near tiles and the far shell.
  const camDist = wp.sub(cameraPosition).length();
  const farK = inp.far ? float(1) : smoothstep(900, 2600, camDist);
  // pre-baked ridged gradient at 310 m features; ×44 ≈ the old ±22 m
  // finite-difference amplitude (×2: baked noise is [0,1], mx was [-1,1])
  const rg = ridG(310).mul(44 * 2 * RELIEF_SCALE);
  // crag synthesis belongs to ROCK faces — on smooth vegetated hills the
  // ridged gradient field printed parallel pale corrugation streaks
  const farAmp = smoothstep(0.5 * RELIEF_SCALE, 1.1 * RELIEF_SCALE, slope)
    .mul(0.4)
    .add(smoothstep(0.32 * RELIEF_SCALE, 0.7 * RELIEF_SCALE, slope).mul(0.08))
    .mul(farK);
  // never let detail flip the surface away from the sky
  const perturbed = baseNormal.add(vec3(rg.x, 0, rg.y).mul(farAmp));
  let nrm: NV3 = vec3(perturbed.x, perturbed.y.max(0.1), perturbed.z).normalize();

  if (!inp.far) {
    // meso + micro analytic bumps near camera, stronger on rock — baked fbm
    // gradients at two scales (×2e ≈ old FD amplitudes, ×2 range factor)
    const b1 = fbmG(1.45).mul(1.8 * 2 * RELIEF_SCALE);
    const b2 = fbmG(0.19, 0.31, 0.77).mul(0.24 * 2 * RELIEF_SCALE);
    const bumpAmp = mix(float(0.25), float(0.85), rockW)
      .mul(snowW.mul(0.7).oneMinus())
      .mul(farK.oneMinus());
    nrm = nrm
      .add(
        vec3(
          b1.x.mul(0.7).add(b2.x.mul(0.45)),
          0,
          b1.y.mul(0.7).add(b2.y.mul(0.45)),
        ).mul(bumpAmp),
      )
      .normalize();

    // geometric micro-displacement counterpart (TerrainTiles vertex): the
    // silhouette now has fbm/ridged relief — light it with the analytic
    // height-gradient normal (−∂h/∂x, 0, −∂h/∂z), same amplitudes + fade,
    // or the displaced surface shades as if it were still flat. Same gating
    // curve as the vertex stage (NOT rockW — different knees).
    const rockKd = smoothstep(DISP.slopeKnee0, DISP.slopeKnee1, slope).max(
      rockExposure.mul(0.85),
    );
    // gravel banks/streambeds are lumpy even on gentle slopes
    const gravelKd = smoothstep(0.32, 0.7, flowStrength)
      .max(smoothstep(0.02, 0.2, riverDepth))
      .mul(float(DISP.gravel));
    const dispAmpF = mix(float(DISP.base), float(DISP.rock), rockKd)
      .max(gravelKd)
      .mul(snowW.mul(0.75).oneMinus())
      .mul(
        clamp(float(DISP.fade1).sub(camDist).div(DISP.fade1 - DISP.fade0), 0, 1),
      );
    const gF = fbmG(DISP.sF1).mul(2 * DISP.wF1);
    const gR = ridG(DISP.sRid).mul(
      rockKd.mul(1 - DISP.ridBase).add(DISP.ridBase).mul(DISP.wRid),
    );
    const gSum = gF.add(gR).mul(dispAmpF);
    nrm = nrm.add(vec3(gSum.x.negate(), 0, gSum.y.negate())).normalize();
  }

  if (typeof inp.seaLevel === 'number') {
    // Surface-projected normal breakup. Without this the baked normal is
    // sampled at XZ only and is constant along the fall line → smooth vertical
    // smears (on any slope, not just a wall).
    const wn = wallNormalY.mul(projK).mul(0.4);
    nrm = nrm.add(vec3(wn, wn.mul(0.6), wn)).normalize();
    // The baked normal's XZ projection repeats along the fall line. Pull
    // partway back to the geometric (vertex) normal so a slope/face shades
    // from its actual ledges instead of a stretched normal map. Do NOT go
    // below ~0.8: the texture normal then dominates and the whole face reads
    // as vertical cloth again (measured at 0.35).
    nrm = mix(nrm, normalWorld.normalize(), projK.mul(0.8));
  }

  // ---------- roughness ---------------------------------------------------------------
  const rough = mix(float(0.94), float(0.8), rockW)
    .sub(snowW.mul(0.32))
    .sub(wet.mul(0.45))
    .clamp(0.25, 1);

  return {
    colorNode: col,
    normalNode: transformNormalToView(nrm),
    roughnessNode: rough,
    worldNormalNode: nrm,
    wallDebugNode: vec3(cliffK, baseNormal.y.abs(), rockW),
    debugNode: dbgNode,
  };
}
