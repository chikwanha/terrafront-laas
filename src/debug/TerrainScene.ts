/**
 * ?scene=terrain — terrain inspection scene (also currently ?scene=world).
 * Real CDLOD tiles + far shell + PBR terrain material, temporary sun/sky
 * lighting (replaced by the Phase-2 atmosphere stack).
 *
 * Views: ?view=hydro paints hydrology diagnostics on a preview grid.
 * ?alt=N puts the camera N meters above ground (ground-clamped spawn).
 */

import { Mesh, Vector3 } from 'three';
import { BOOKMARKS, installBookmarks } from './Bookmarks';
import { Froxels } from '../gpu/passes/Froxels';
import { PARTICLE_COUNT, Particles } from '../gpu/passes/Particles';
import { ProbeGI } from '../gpu/passes/ProbeGI';
import { buildCanopyMap, runScatter } from '../gpu/passes/Scatter';
import { addScatterDebug } from './ScatterDebug';
import { Forests } from '../vegetation/Forests';
import { GroundRing } from '../vegetation/GroundRing';
import { buildVegLibrary } from '../vegetation/VegLibrary';
import { CausticsBake, setCausticContext } from '../render/Caustics';
import { setWindContext, windU } from '../render/Wind';
import { sunU, updateSunUniforms } from '../render/VegMaterials';
import { buildCanopyShell } from '../world/CanopyShell';
import { Heightfield } from '../world/Heightfield';
import { buildTerrainShadowProxy } from '../world/ShadowProxy';
import { TerrainTiles } from '../world/TerrainTiles';
import { terrainSpec } from '../world/TerrainSpec';
import { WaterSurface } from '../world/WaterSurface';
import { footSplash } from '../render/FootSplash';
import { PostStack } from '../render/PostStack';
import { setupSunShadows } from '../render/ShadowSetup';
import { Clouds } from '../sky/Clouds';
import { applyServerTime, dayNight } from '../sky/dayNight';
import { SunSky } from '../sky/SunSky';
import { frameBox } from '../core/frame';
import { heightmapData } from '../shared/heightmap.js';
import { loadFixedProps } from '../shared/fixedProps.js';
import type { WorldContext } from './Scenes';

/**
 * Night end of the probe-GI gate: `AMBIENT_MOONLESS + AMBIENT_MOON_GAIN·moonSky`.
 * Those two constants reproduce the old `0.04 + 0.96·skyLevel` exactly where
 * `skyLevel` bottoms out (`0.045·skyLevel + 0.008·moonSky`), so the P255 night
 * budget — moonless very dark, full moon ~2x — is unchanged. Only the PATH
 * between noon and night became a constant rate (see the driver below).
 */
const AMBIENT_MOONLESS = 0.04;
const AMBIENT_MOON_GAIN = 0.048;
/** gate = 1 at this sun height (rad, as sin) — same top as the old smoothstep */
const AMBIENT_FADE_TOP = 0.10;
/** gate = the night floor at this sun height — civil twilight ends (−10.3°) */
const AMBIENT_FADE_BOTTOM = -0.18;
/** the span the fade is distributed over */
const AMBIENT_FADE_SPAN = AMBIENT_FADE_TOP - AMBIENT_FADE_BOTTOM;

/**
 * Auto-exposure look controls, live-editable from the F1 panel (`exp.*` rows)
 * and published on `__laasDbg.exposureTuning`.
 *
 * Why these are state and not constants: every one of them is a taste call
 * (P304/P306/P307 were all just retunings of this curve), and tuning them used
 * to mean edit → rebuild → relaunch → wait for dusk. Everything here is read by
 * the 4 Hz clock driver, so a slider lands within 0.25 s. The GPU-side pieces
 * (min gain, soft-ceiling band, adaptation rate) are uniforms on PostStack.
 *
 * Calibration belongs in `DEFAULT_*` values here once a look is signed off; the
 * panel only writes debug-settings.json, so a tuned-but-unbaked value is one
 * stale snapshot away from being reverted (see the panel's hint).
 */
export const exposureTuning = {
  /** metering key in daylight — the mid-grey the frame is normalised to */
  key: 0.1,
  /** EV compensation at dusk, as a fraction of the metered gain (0.4 ≈ −0.74 EV) */
  duskComp: 0.4,
  /** global EV multiplier on top of the dusk term (1 = calibrated) */
  comp: 1,
  /** ceiling held through the twilight band (sun +5.7° … −8°) */
  duskCap: 9.5,
  /** daylight ceiling: base + skyGain·skyLevel^0.4 */
  dayCap: 1.35,
  skyGain: 2.65,
  /** whole-curve multiplier — A/B the ceiling without editing the ramp */
  capScale: 1,
};

export async function buildTerrainScene(ctx: WorldContext): Promise<void> {
  const { engine, params, seed } = ctx;

  // Two terrain sources, one scene:
  //   laas   — GPU synthesis + erosion + hydrology (the default world)
  //   island — an already-final baked heightfield, installed verbatim
  // `generate()` is untouched so the default world behaves exactly as before.
  let hf: Heightfield;
  if (params.world === 'island') {
    const baked = heightmapData();
    if (!baked || !baked.water) {
      throw new Error('island world: heightmap not installed (or has no water layer)');
    }
    hf = await Heightfield.fromBaked(
      engine.renderer,
      params,
      seed,
      (p, m) => ctx.progress(p * 0.92, m),
      baked,
    );
  } else {
    hf = await Heightfield.generate(
      engine.renderer,
      params,
      seed,
      (p, m) => ctx.progress(p * 0.92, m),
    );
  }
  (engine as unknown as { heightfield?: Heightfield }).heightfield = hf;

  // Island only: the open sea is a flat sheet that has to REACH the horizon.
  // From 1 km up the geometric horizon is ~750 km away, so the default 30 km
  // far plane left a band of below-horizon sky (the sky LUT's "distant land")
  // above the water. 1000 km puts that band under one pixel; standard-z depth
  // precision depends on `near` only, so the near field is unaffected, and the
  // post stack's sky test (depth ≥ 0.9999999) still only fires at the plane.
  if (hf.seaLevel != null) {
    engine.camera.far = 1_000_000;
    engine.camera.updateProjectionMatrix();
  }

  if (hf.cpuHeights) {
    let maxH = -Infinity;
    for (let i = 0; i < hf.cpuHeights.length; i += 7) {
      const v = hf.cpuHeights[i] as number;
      if (v > maxH) maxH = v;
    }
    engine.stats.counters['terrain.maxH'] = Math.round(maxH);
  }

  // physical sky first: probe gathering needs the atmosphere LUTs.
  // ?shot=N boots straight into a composed bookmark — use ITS time of day
  const bootBm = params.shot !== null ? BOOKMARKS[params.shot - 1] : undefined;
  const bootTod = bootBm?.tod ?? params.timeOfDay;
  ctx.progress(0.93, '大气：烘焙天空查找表');
  const sunSky = new SunSky(engine, bootTod);
  await sunSky.init(engine.renderer);
  (engine as unknown as { sunSky?: SunSky }).sunSky = sunSky;
  // tooling probe handle (tools/probe-state.ts) — light/scene state triage
  (window as unknown as { __laasDbg?: unknown }).__laasDbg = { engine, sunSky };

  // vegetation/rock placement (Phase 5): GPU clustered-Poisson scatter +
  // canopy coverage map — BEFORE the probe field (probes ray-march the bare
  // heightfield; the canopy map is their only knowledge of the forest) and
  // before tiles (under-crown ambient)
  ctx.progress(0.94, '植被：散布实例');
  // Baked map-editor props join the same instance buffers (docs/PLAN-editor-godmode.md).
  // `?props=edit` is the exception: that boot hands the records to the EDITOR
  // layer instead (main.ts), because an instance that went into these buffers
  // has no CPU handle left to pick or delete. Drawing them twice — once in the
  // batch, once in the editor layer — would double every baked tree.
  const editBoot = new URLSearchParams(window.location.search).get('props') === 'edit';
  const fixedProps = await loadFixedProps();
  const scatter = await runScatter(engine.renderer, hf, seed, editBoot ? [] : fixedProps);
  engine.stats.counters['veg.fixed'] = editBoot ? 0 : fixedProps.length;
  const canopyTex = await buildCanopyMap(engine.renderer, scatter.trees);
  engine.stats.counters['veg.trees'] = scatter.trees.count;
  engine.stats.counters['veg.under'] = scatter.understory.count;
  engine.stats.counters['veg.extras'] = scatter.extras.count;
  engine.stats.counters['veg.stones'] = scatter.stones.count;

  const ablate = new Set(
    (new URLSearchParams(window.location.search).get('ablate') ?? '').split(','),
  );

  // irradiance probe field (Phase 3 GI; canopy-aware since Phase 5 —
  // ?ablate=canopygi rebuilds the bare-heightfield field for A/B)
  ctx.progress(0.95, '全局光照：收集辐照探针');
  const gi = new ProbeGI(
    hf,
    sunSky.atmosphere,
    ablate.has('canopygi') ? null : canopyTex,
  );
  await gi.init(engine.renderer);
  sunSky.dimAmbientForGI();
  engine.onUpdate(() => gi.tick(engine.renderer));

  // P287: the foot-splash material must sample the SAME sky LUT, probe GI and
  // screen refraction as the water surface. The game is installed before the
  // scene is built, so its singleton splash mesh exists but has no light
  // handles yet — bind them here, before the first render compiles the graph.
  footSplash().bindLighting(sunSky.atmosphere, ablate.has('gi') ? null : gi);

  // Phase 6 caustics: per-frame analytic bake + module context — MUST be
  // set before any material factory runs (terrain tiles, rocks, debris all
  // self-apply at build time). ?ablate=caustics to A/B, ?caustk=N to tune.
  if (!ablate.has('caustics')) {
    const bake = new CausticsBake();
    const ck = Number(new URLSearchParams(window.location.search).get('caustk') ?? NaN);
    if (Number.isFinite(ck)) bake.focusK.value = ck;
    setCausticContext({ hf, bake, sunDir: sunU.dir });
    engine.onUpdate(() => bake.update(engine.renderer));
  }

  // Phase 6 wind: global gust field for all vegetation (?wind=N strength,
  // ?winddir=deg, ?ablate=wind to A/B) — context before veg materials build
  if (!ablate.has('wind') && hf.noiseA) {
    setWindContext({ noiseA: hf.noiseA, canopyTex });
    const q0 = new URLSearchParams(window.location.search);
    const ws = Number(q0.get('wind') ?? NaN);
    if (Number.isFinite(ws)) windU.strength.value = ws;
    const wdeg = Number(q0.get('winddir') ?? NaN);
    if (Number.isFinite(wdeg)) {
      windU.dir.value.set(Math.cos((wdeg * Math.PI) / 180), Math.sin((wdeg * Math.PI) / 180));
    }
  }

  ctx.progress(0.958, '地形：构建瓦片');
  // shell refs for the panel toggles (declared before the builders that use them)
  let canopyShellRef: Mesh | null = null;
  let terrainFarShellRef: Mesh | null = null;
  let terrainTilesRef: TerrainTiles | null = null;
  const view = new URLSearchParams(window.location.search).get('view');
  if (view === 'scatter') addScatterDebug(engine.scene, scatter);
  if (view === 'split' && hf.preErosion) {
    // erosion before/after: pre-erosion clay on the left, eroded on the right
    const pre = new TerrainTiles(hf, null, {
      heightBuf: hf.preErosion,
      neutral: true,
      screenHalf: 'left',
    });
    const post = new TerrainTiles(hf, null, { neutral: true, screenHalf: 'right' });
    engine.scene.add(pre.mesh, post.mesh);
    engine.onUpdate(() => {
      pre.update(engine.camera);
      post.update(engine.camera);
    });
  } else {
    const tiles = new TerrainTiles(hf, view, { gi, canopyTex });
    terrainTilesRef = tiles;
    engine.scene.add(tiles.mesh);
    engine.scene.add(tiles.farShell);
    terrainFarShellRef = tiles.farShell;
    // ?ablate=proxy — drop the terrain shadow caster (shadow-debug bisect)
    if (!ablate.has('proxy')) engine.scene.add(buildTerrainShadowProxy(hf));
    engine.onUpdate(() => {
      tiles.update(engine.camera);
      engine.stats.counters['terrain.tiles'] = tiles.activeTiles;
    });
  }

  // Phase 6: stream/lake water clipmap (?ablate=water to A/B)
  let waterRef: WaterSurface | null = null;  if (view !== 'split' && !ablate.has('water')) {
    const water = new WaterSurface(
      hf,
      sunSky.atmosphere,
      canopyTex,
      ablate.has('gi') ? null : gi,
    );
    waterRef = water;
    engine.scene.add(water.group);
    engine.onUpdate(() => water.update(engine.camera));
  }

  // P279: the grass ring is the second-largest frame-time consumer after the
  // forests, but it has no URL flag of its own and no live handle — every
  // measurement of it cost a page reload, which is why the numbers never
  // agreed. Exposed so the perf probe can toggle it in-page.
  let grassRingRef: GroundRing | null = null;

  // Phase 5: variant pools + GPU cull → compacted indirect draws
  let forestsRef: Forests | null = null;
  if (view !== 'scatter' && !ablate.has('veg')) {
    const lib = await buildVegLibrary(engine.renderer, seed, (p, m) =>
      ctx.progress(0.963 + p * 0.006, m),
    );
    const forests = new Forests(
      hf,
      scatter,
      lib,
      ablate.has('gi') ? null : gi,
      canopyTex,
    );
    forests.init(engine.renderer);
    forestsRef = forests;
    engine.scene.add(forests.group);
    /**
     * The map editor paints with the SAME pool geometry and material recipes
     * the scatter draws (docs/PLAN-editor-godmode.md §6.4). Handing it the live
     * library is what keeps a placed tree identical to a scattered one — and it
     * must be this instance: `buildVegLibrary` costs 13 s and bakes its own
     * textures, so a second call is both slow and visually different.
     */
    (window as unknown as { __laasEditor?: unknown }).__laasEditor = { lib, scatter, hf };
    updateSunUniforms(sunSky.sun);
    engine.onUpdate(() => {
      forests.update(engine.renderer, engine.camera);
      Object.assign(engine.stats.counters, forests.counterSnapshot());
    });

    // near-field carpets: 800k-blade grass ring + 80k debris ring
    if (!ablate.has('grass')) {
      const ring = new GroundRing(hf, canopyTex, seed, ablate.has('gi') ? null : gi);
      ring.init(lib.atlases.get('beech') ?? null);
      engine.scene.add(ring.group);
      grassRingRef = ring;
      engine.onUpdate(() => {
        ring.update(engine.renderer, engine.camera);
        Object.assign(engine.stats.counters, ring.counterSnapshot());
      });
    }

    // far forests: aggregate canopy shell beyond the impostor mid-band
    // (panel toggle 地形/植被反光 group → 远景森林壳; P252e — the dither-fade
    // band reads as a black hole-punched blob at dusk when backlit)
    if (!ablate.has('shell')) {
      const canopyShell = buildCanopyShell(hf, canopyTex);
      engine.scene.add(canopyShell);
      canopyShellRef = canopyShell;
    }
  }

  // volumetric clouds (noise bake + sun-shadow map)
  ctx.progress(0.97, '天空：烘焙云噪声');
  const clouds = new Clouds(sunSky.atmosphere);
  await clouds.init(engine.renderer);
  // weather motion (Pillar F): drift on WORLD time so ?freeze=1 shots stay
  // deterministic; the drifted shadow map re-bakes itself every ~2.5 s
  let lastWt = 0;
  // Cloud-shadow re-bake: 768² × 20-step march ≈ 6.6 ms, so it follows SUN
  // MOTION (≥1.5°) rather than the clock — a paused sky costs nothing, and a
  // moving one pays a few times a minute instead of twice a second.
  const lastCloudSun = new Vector3(0, 1, 0);
  let cloudSunClock = 0;
  engine.onUpdate((dt, wt) => {
    // ONE driver for the whole sky: the predicted day/night clock moves the sun
    // continuously (10–15 ms bake spikes deleted — see sky/SunSky.ts).
    sunSky.tick(dt);
    // the cloud layer's night key light: without this the moon is a direction
    // nothing in the sky can see
    clouds.setMoon(sunSky.moonDirWorld, sunSky.moonIllum);
    // the probe field is a slow IIR; gate what the materials SAMPLE so a night
    // does not keep sampling a daylight bounce (see ProbeGI.lightScale)
    //
    // P306: shape this gate in LOG space. The old one was
    // `0.04 + 0.96·smoothstep(-0.18, 0.10, sunY)` — an S curve with a flat top,
    // a flat bottom and its steepest point at sun −2°. A smoothstep in linear
    // brightness is NOT a constant perceived rate: the ground held its daylight
    // bounce, then dumped a third of it in two degrees, then stopped moving
    // entirely below −10° while the dome kept darkening — "地形环境光过渡不自然".
    // A straight line in log space is the constant-rate fall-off: 1 → the night
    // floor, spread evenly over the 10.3° of civil twilight. Same two end
    // points, so the noon look and the night budget (P255) are untouched.
    const fade = Math.min(
      1,
      Math.max(0, (AMBIENT_FADE_TOP - sunSky.sunDirWorld.y) / AMBIENT_FADE_SPAN),
    );
    const nightFloor = AMBIENT_MOONLESS + AMBIENT_MOON_GAIN * sunSky.moonSky;
    gi.lightScale.value = Math.pow(nightFloor, fade) * sunSky.giScale;
    clouds.tick(engine.renderer, wt - lastWt);
    lastWt = wt;
    cloudSunClock += dt;
    if (cloudSunClock >= 2 && lastCloudSun.angleTo(sunSky.sunDirWorld) > 0.026) {
      cloudSunClock = 0;
      lastCloudSun.copy(sunSky.sunDirWorld);
      void clouds.refreshShadow(engine.renderer);
    }
  });

  // 4-cascade CSM + PCSS contact hardening; cloud shadows gate the sun term
  const shadowRig = setupSunShadows(sunSky.sun, engine.camera, (wxz) =>
    clouds.shadowAt(wxz),
  );
  // cascade cameras drive the per-cascade caster cull in Forests
  forestsRef?.setCSM(shadowRig.csm ?? null);
  (window as unknown as { __laasDbg?: Record<string, unknown> }).__laasDbg = {
    engine,
    sunSky,
    shadowRig,
    terrainSpec,
    canopyShell: canopyShellRef,
    terrainFarShell: terrainFarShellRef,
    terrainTiles: terrainTilesRef,
    gi,
  };

  // GPU particles: snow/pollen/leaves riding the wind (?ablate=particles)
  if (view !== 'split' && !ablate.has('particles')) {
    const parts = new Particles(hf, canopyTex, ablate.has('gi') ? null : gi);
    engine.scene.add(parts.mesh);
    engine.onUpdate((dt) => parts.update(engine.renderer, engine.camera, dt));
    engine.stats.counters['particles'] = PARTICLE_COUNT;
  }

  // froxel volumetrics: canopy shafts + valley fog (?ablate=froxels, ?fog=N)
  let froxels: Froxels | null = null;
  if (!ablate.has('froxels')) {
    froxels = new Froxels(hf, sunSky.atmosphere, canopyTex, clouds);
    const fq = Number(new URLSearchParams(window.location.search).get('fog') ?? NaN);
    if (Number.isFinite(fq)) froxels.fogK.value = fq;
    const fx = froxels;
    engine.onUpdate(() => fx.update(engine.renderer, engine.camera));
  }

  // HDR post stack: aerial perspective, clouds, GTAO, TRAA, bloom, exposure, grade
  ctx.progress(0.98, '后处理：构建管线');
  const post = new PostStack(engine, sunSky.atmosphere, bootTod, clouds, froxels);
  // the haze must know where the ridges are, or it glows through them
  // (?ablate=hazeocc keeps the haze but skips the 4-probe horizon march, so
  // its cost can be measured on its own)
  const noHazeOcc = (new URLSearchParams(window.location.search).get('ablate') ?? '').includes(
    'hazeocc',
  );
  sunSky.atmosphere.setTerrainOccluder(noHazeOcc ? null : hf);
  engine.post = post;

  // The colour script is keyframed by time of day, but it used to be applied
  // only on an explicit jump — so a continuously advancing clock kept the boot
  // hour's grade all night (night frames were graded as 10:30 morning). Cheap
  // enough to re-push at 4 Hz.
  let gradeClock = 0;
  engine.onUpdate((dt) => {
    gradeClock += dt;
    if (gradeClock < 0.25) return;
    gradeClock = 0;
    post.setTimeOfDay(sunSky.timeOfDay);
    // metered gain ceiling: ×4 in daylight, ×1.35 for a moonless night,
    // ~×2.2 under a full moon (the exponent lets a 5 % sky still adapt a bit).
    // P251: the night side carries the panel knob sky.expCapScale, gated so
    // daylight/twilight keeps the original curve.
    const capBase =
      exposureTuning.dayCap + exposureTuning.skyGain * Math.pow(sunSky.skyLevel, 0.4);
    const nightGate = 1 - Math.min(1, sunSky.skyLevel / 0.25);
    const ss = (e0: number, e1: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    // P297/P304 — twilight EV compensation.
    // The sky LUT is physically correct: between sun +4 deg and -7 deg it
    // really does lose ~10x of its radiance (civil twilight, ~400 lux vs a
    // 100 klux noon). A camera — or an eye — adapts over that range; the
    // historical cap only allowed 4x, so dusk collapsed to "dim overcast" about
    // 15 minutes after the sun crossed the horizon, and AgX desaturated the
    // survivors.
    //
    // P304: the window is keyed on the SUN'S ELEVATION, not on skyLevel.
    // skyLevel bottoms out at 0.046 once the moon term is the only light left,
    // but it already reads 0.088 at sun -8 deg — the same neighbourhood — so a
    // skyLevel gate could not tell "deep dusk" from "night", and the ramp it
    // produced went RISE then COLLAPSE (cap 4.6 → 6.2 → 2.1 between 18:30 and
    // 19:00). The frame therefore got brighter, then fell off a cliff in three
    // minutes: the "not linear" dusk. Keyed on sun elevation the cap rises
    // monotonically through the whole twilight and only hands over to the P255
    // night budget below -9 deg.
    const sunY = sunSky.sunDirWorld.y;
    // P304 — an EXPLICIT dusk EV band instead of a multiplier on capBase.
    //
    // The sky really does lose ~10x between sun +4 deg and -7 deg, and the sky
    // is what lights the frame once the beam is gone. Multiplying a base curve
    // that is itself falling by a twilight bump produced a ceiling that rose
    // and then collapsed (4.6 → 6.9 → 2.1 over 40 minutes), so the ramp had a
    // plateau and then a cliff. Here the ceiling is held at one value through
    // the whole band where the sky collapses, then handed to the night budget.
    //
    // The band is open ABOVE the horizon too: during daylight `target` is far
    // below the cap, so a high ceiling costs nothing there, and starting the
    // rise early means there is no corner where the compensation turns on.
    const rise = ss(-0.03, 0.10, sunY); // 1 in daylight, 0 below -1.7 deg
    // Hand-over to the night budget spread over 8 deg (-8 → -15): pulling the
    // ceiling down at -6 deg, where the sky is still collapsing, stacked two
    // 4x drops on top of each other (the last three minutes lost 40 % a step).
    const fall = ss(-0.34, -0.15, sunY); // 0 below -20 deg, 1 above -8.6
    const duskW = fall * (1 - rise);
    const nightCap = 1 + (sunSky.expCapScale - 1) * nightGate;
    post.exposureCap.value =
      (capBase + (exposureTuning.duskCap - capBase) * duskW) * nightCap * exposureTuning.capScale;

    // P307 — dusk EXPOSURE COMPENSATION (the meter, not the ceiling).
    //
    // Raising the ceiling in P304 fixed the collapse, but it also let the meter
    // normalise dusk back to mid-grey: the frame got BRIGHTER for ten minutes
    // after the sun left while every physical quantity fell. That is content
    // metering doing exactly what it is told — and it is why the ground ramp
    // still reads "too bright / not linear" even though the light field itself
    // is now a straight line in log space.
    //
    // A camera does not shoot dusk at its noon calibration; it sits ~1 EV under,
    // because the point of the shot is that it is dusk. Same here: the key is
    // pulled down through the twilight band and returned to nominal before the
    // moon takes over (below -15 deg `target` is pinned to the night ceiling, so
    // moving the key there changes nothing and P255 stays put).
    // P308: the compensation multiplies the METERED GAIN, not the key. Scaling
    // the key only bites while `key/avgLum` is still under the ceiling; at dusk
    // the scene is dark enough that it sits above it, so the P307 slider went
    // dead on exactly the minutes it existed for (verified: key 0.10 → 0.03
    // moved the frame median 19 → 18, i.e. nothing).
    //
    // P309: ONE monotonic ramp, +5.7 deg down to -20 deg, no return leg.
    // The P307/P308 shape was a window (`ss(0.10,-0.02) * (1-ss(-0.14,-0.26))`)
    // and a window has two kinks: the compensation finished falling at -1 deg
    // — exactly where the sky is falling fastest, so the two added up into a
    // 2x steeper drop (measured dL/dh -318/h against -74/h an hour earlier) —
    // and then it climbed BACK to nominal after -15 deg while the ambient was
    // already flat, so the frame brightened by +16/h in the dark. Perceived as
    // "the ambient jumps a few times".
    // A single linear ramp in the multiplier (i.e. a straight line in log
    // space, same lesson as P306) spreads the 0.4 over the whole 26 deg at a
    // constant rate and never reverses, so it cannot add a corner to the curve.
    const keyComp = Math.min(1, Math.max(0, (0.10 - sunY) / (0.10 + 0.34)));
    post.exposureKey.value = exposureTuning.key;
    post.exposureComp.value =
      exposureTuning.comp * (1 - exposureTuning.duskComp * keyComp);
  });

  // Authoritative packets correct the predicted clock; they never re-bake.
  ctx.hooks.onTimePacket = (msg) => { applyServerTime(msg); };
  // Explicit jump (panel slider / bookmark / probe): move the clock AND rebake.
  ctx.hooks.setTimeOfDay = (t: number) => {
    void (async () => {
      await sunSky.setTimeOfDay(t);
      await clouds.refreshShadow(engine.renderer);
      gi.invalidate();
      post.setTimeOfDay(t);
    })();
  };
  // LAAS [ / ] shadow/time shortcuts removed — no demo hotkeys in the game.

  // terrain/water probe for the camera rig: walk-mode ground physics + the
  // fly-mode soft collision / underwater guard both live in FlyCamera now
  ctx.hooks.groundProbe = (x, z) => ({
    ground: hf.heightAtCpu(x, z),
    water: hf.waterYAtCpu(x, z),
  });

  // camera spawn: ground-clamped (?alt/x/z → fly) or the DEFAULT WALK SPAWN
  // at the map center — first dry, reasonably flat spot on a spiral out
  // from (0,0), eye at head height, facing the NE massif
  const q = new URLSearchParams(window.location.search);
  const alt = Number(q.get('alt') ?? NaN);
  if (params.cam === null) {
    if (Number.isFinite(alt)) {
      const x = Number(q.get('x') ?? 600);
      const z = Number(q.get('z') ?? 900);
      const yaw = Number(q.get('yaw') ?? 2.4); // rad; 0 = looking −z (north)
      const pitch = Number(q.get('pitch') ?? -0.04); // rad; negative = down
      const y = hf.heightAtCpu(x, z) + alt;
      // the fly camera doesn't exist yet — main applies this after rigging
      ctx.hooks.initialPose = { p: [x, y, z], yaw, pitch };
      ctx.hooks.initialPoseMode = 'fly';
      engine.camera.position.set(x, y, z);
    } else {
      const spawn = findWalkSpawn(hf);
      ctx.hooks.initialPose = {
        p: [spawn.x, hf.heightAtCpu(spawn.x, spawn.z) + 1.7, spawn.z],
        yaw: -0.78, // face NE — the serrated massif anchors the first frame
        pitch: -0.02,
      };
      ctx.hooks.initialPoseMode = 'walk';
      engine.camera.position.set(spawn.x, ctx.hooks.initialPose.p[1], spawn.z);
    }
  }

  // LAAS bookmarks/flythrough shortcuts (1-9 / F) are disabled in this
  // derivative: Digit1-4 belong to Terrafront weapon switching. The helper is
  // kept in the tree for tooling but is never installed.
  void installBookmarks;

  // Expose the live LAAS subsystems for the F1 QA panel (clouds/fog/grade/water
  // sliders). `engine.post` is already reachable; these are the pieces that only
  // existed as locals.
  Object.assign((window as unknown as { __laasDbg: Record<string, unknown> }).__laasDbg, {
    clouds,
    froxels,
    post,
    water: waterRef,
    // live clock (speed / lat / day) — the QA harness drives the day cycle
    // through this instead of faking packets
    dayNight,
    forests: forestsRef,
    grassRing: grassRingRef,
    // P308: live auto-exposure knobs (F1 panel `exp.*` rows)
    exposureTuning,
    // P311: the fixed 16:9 box (width/height + half bar thickness) — probes
    // that crop in window coordinates must offset by barX/barY now
    frameBox,
  });

  ctx.progress(1, '地形就绪');
}

/**
 * Default walk spawn: first dry, reasonably flat spot on a coarse spiral
 * out from the map center (dry = waterY sits below the bed there; flat =
 * central-difference slope under ~19°).
 */
function findWalkSpawn(hf: Heightfield): { x: number; z: number } {
  for (let r = 0; r <= 240; r += 12) {
    const steps = Math.max(1, Math.round((2 * Math.PI * r) / 18));
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const h = hf.heightAtCpu(x, z);
      if (hf.waterYAtCpu(x, z) > h - 0.05) continue; // wet or waterline
      const sx = hf.heightAtCpu(x + 6, z) - hf.heightAtCpu(x - 6, z);
      const sz = hf.heightAtCpu(x, z + 6) - hf.heightAtCpu(x, z - 6);
      if (Math.hypot(sx, sz) / 12 > 0.35) continue; // too steep
      return { x, z };
    }
  }
  return { x: 0, z: 0 };
}
