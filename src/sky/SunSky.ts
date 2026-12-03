/**
 * SunSky — time-of-day wiring: sun DirectionalLight (transmittance-tinted),
 * sky background, IBL (env cube re-baked from the sky), hemisphere ambient.
 *
 * Update model (this is what makes the cycle smooth):
 *
 *   tick(dt)          every frame, CPU only. Advances the predicted clock
 *                     (see dayNight.ts), writes `atmosphere.sunDir` and the
 *                     light colour/intensity. Nothing is re-baked, so a moving
 *                     sun costs ~0 — the sun disc, cloud march, froxel scatter
 *                     and aerial perspective all sample `sunDir` live.
 *
 *   bakeSkyView()     ~5 Hz, only when the sun actually moved ≥0.15°. The LUT
 *                     bakes the azimuthal scattering lobe around the sun, so a
 *                     fraction of a degree of lag is invisible.
 *
 *   bakeIBL()         ~0.17 Hz (6 s). Diffuse sky light changes far slower than
 *                     the disc; 10 ms of PMREM at 5 Hz is what used to show up
 *                     as a hiccup twice a second.
 *
 * setTimeOfDay(t) keeps the old synchronous meaning (panel jump / bookmarks /
 * probes): jump the clock and bake everything now.
 */

import { Color, CubeCamera, HalfFloatType, HemisphereLight, Scene, Vector3 } from 'three';
import { DirectionalLight } from 'three';
import { positionWorldDirection } from 'three/tsl';
import { CubeRenderTarget, type Renderer } from 'three/webgpu';
import type { Engine } from '../core/Engine';
import { Atmosphere, MOON_E_REL, SUN_E } from './Atmosphere';
import {
  advance,
  dayNight,
  directionFromAzEl,
  gameAzimuthDeg,
  manualSun,
  moonPath,
  siderealHours,
  sunPath,
  sunState,
} from './dayNight';
import { updateSunUniforms } from '../render/VegMaterials';

const SUN_DISTANCE = 9000;

/** Moonlight tint. Real moonlight is near-neutral (4100 K); the blue bias is
 *  the Purkinje shift — how a dark-adapted eye actually sees a moonlit scene. */
const MOON_TINT = [0.62, 0.78, 1.0] as const;
/** Starlight + airglow floor. ~1e-4 of daylight: present, but never "lit". */
const NIGHT_FLOOR = 0.0012;

/** minimum seconds between sky-view LUT re-bakes (caps the cost at 5 Hz) */
const SKY_BAKE_PERIOD = 0.2;
/** minimum sun motion (deg, direction angle) before the LUT is worth re-baking */
const SKY_BAKE_DEG = 0.15;
/**
 * Floor for that threshold near the horizon.
 *
 * The dome's colour is a function of sun ELEVATION, and its sensitivity is not
 * constant: between +3 and -6 deg the sky loses ~100x of its radiance, so a
 * 0.15 deg step is ~13 % of brightness, while at noon half a degree is barely a
 * shade. A flat angle gate therefore refreshed the table far too rarely exactly
 * where it mattered — with the default clock (6 game-min/s) the dusk sky was
 * stepping ~25 % every fifth of a second. The gate now rides the sun's own
 * height: tight at the horizon, loose overhead, where bakes cost nothing to
 * skip.
 */
const SKY_BAKE_DEG_FLOOR = 0.002;
/**
 * Minimum seconds between environment (IBL) re-bakes.
 *
 * P309: was 6 s / 4 deg. The cube is only 64 px and only renders the sky
 * background (no scene), so a bake is cheap — while the 6 s gate meant that
 * through the whole dusk the ambient cube was replaced in ~4 discrete swaps,
 * each one a visible step ("the ambient jumps a few times"). At 0.1 s the
 * swap interval is 0.14 deg of sun motion, i.e. below perception, and the
 * cost is a 6x64x64 sky render plus the PMREM chain per 100 ms.
 */
const IBL_BAKE_PERIOD = 0.1;
/** minimum sun motion (deg) before the env cube is re-baked */
const IBL_BAKE_DEG = 0.05;

const _dir = new Vector3();

export class SunSky {
  readonly atmosphere: Atmosphere;
  readonly sun: DirectionalLight;
  /** Predicted clock, hours 0..24 (mirror of dayNight.hours). */
  get timeOfDay(): number { return dayNight.hours; }
  set timeOfDay(t: number) { this.setClock(t); }

  /** Current sun direction in game/world axes (unit). */
  readonly sunDirWorld = new Vector3();
  /** Current moon direction in game/world axes (unit). */
  readonly moonDirWorld = new Vector3();
  /** Moon phase 0..1 (0 new, 0.5 full) derived from the day of year. */
  moonPhase = 0.5;
  /** Illuminated fraction of the moon disc, 0..1. */
  moonIllum = 1;
  /** Elevation of the moon above the horizon, degrees (negative = below). */
  moonElevationDeg = -90;
  /** true when the single directional light is currently the moon, not the sun. */
  lightIsMoon = false;
  /**
   * QA probe multipliers, applied AFTER the rig computes its budgets so a
   * per-frame `applyLight` cannot overwrite a probe's ablation (setting
   * `sun.intensity = 0` directly is undone the very next tick). 1 = untouched.
   */
  qaMoonScale = 1;
  qaHemiScale = 1;
  /**
   * Panel knob (sky.expCapScale) for the NIGHT exposure ceiling. Applied by
   * TerrainScene's 4 Hz cap write, gated so daylight is untouched:
   * `cap = (1.35 + 2.65·skyLevel^0.4) · mix(1, expCapScale, 1 − skyLevel/0.25)`.
   * Default 0.75 — P251 follow-up: the full-moon cap (2.09) plus snow albedo
   * still metered the massif up brighter than a real moonlit night.
   */
  expCapScale = 0.75;
  /**
   * Panel knob (sky.nightAmbient) scaling the NIGHT hemisphere terms
   * (0.045·skyLevel + 0.008·moonSky + floor). Daylight ambient is untouched.
   */
  nightAmbScale = 1;
  /**
   * Panel knob (sky.giScale) — global gain on the probe-GI field that the
   * materials sample (ProbeGI.lightScale). GI is the dominant thing filling
   * terrain shadows at day (hemi is only ~2.4 % of the sun beam); 0.5 reads
   * as much deeper shadows, 0 disables bounce light entirely.
   */
  giScale = 1;
  /**
   * How much sky light exists at all, relative to a clear noon: 1 = day,
   * ~0.2 = civil twilight, 0.05 = full moon, 0 = moonless night. Drives the
   * exposure cap (so a dark frame stays dark instead of being metered up to
   * grey) and the baked GI field's gain.
   */
  skyLevel = 1;
  /** moonlit-sky share of `skyLevel` (0 moonless … ~1 full moon overhead).
   *  Published for the ambient gates: the night end of a fade must track the
   *  moon, not a constant (P306). */
  moonSky = 0;
  azimuthDeg = manualSun.azimuthDeg;
  elevationDeg = manualSun.elevationDeg;
  /** true = Spencer solar path; false = the old hand-tuned sin window. */
  useAstro = true;

  private engine: Engine;
  private iblScene: Scene;
  private iblCube: CubeRenderTarget;
  private iblCam: CubeCamera;
  private renderer: Renderer | null = null;
  private iblDirty = true;
  /** diagnostic counters (probe-transition-steps): how often each bake ran */
  iblBakes = 0;
  skyBakes = 0;
  private hemi!: HemisphereLight;
  /** ambient floor scale: dropped to ~0.15 when probe GI is active */
  private ambientScale = 1;

  private skyClock = 0;
  private iblClock = 0;
  private readonly lastSkyDir = new Vector3(0, 1, 0);
  private readonly lastIblDir = new Vector3(0, 1, 0);
  /** 1 = bake everything on the next tick (initial / after a manual jump) */
  private forceBake = 2;

  constructor(engine: Engine, initialTod: number) {
    this.engine = engine;
    this.atmosphere = new Atmosphere();
    dayNight.totalHours = initialTod;
    dayNight.hours = ((initialTod % 24) + 24) % 24;
    this.sun = new DirectionalLight(0xffffff, 5);
    this.sun.castShadow = false; // shadow setup module enables + configures
    engine.scene.add(this.sun);
    engine.scene.add(this.sun.target);

    this.iblScene = new Scene();
    this.iblCube = new CubeRenderTarget(64, { type: HalfFloatType });
    this.iblCam = new CubeCamera(0.1, 50, this.iblCube);

    // Ambient stopgap until Phase-3 probe GI: sky/ground hemisphere driven by
    // the atmosphere's CPU side. Guarantees the no-black-shadows law from day
    // one even where the env-map path underdelivers.
    this.hemi = new HemisphereLight(0x9db8e8, 0x55503e, 1);
    engine.scene.add(this.hemi);

    // LAAS time-of-day shortcuts ([ / ]) removed in the derivative —
    // Terrafront owns the HUD and keyboard; time stays server-authoritative.
  }

  async init(renderer: Renderer): Promise<void> {
    this.renderer = renderer;
    await this.atmosphere.init(renderer);
    this.engine.scene.backgroundNode = this.atmosphere.backgroundNode();
    // IBL env: sky only — the sun's direct term comes from the DirectionalLight
    this.iblScene.backgroundNode = this.atmosphere.skyColor(
      positionWorldDirection.normalize(),
    );
    this.applyClock();
    await this.setTimeOfDay(dayNight.hours);
  }

  /**
   * Sun direction for an instant. `astro` runs the real Spencer path; the
   * legacy `art` branch is the hand-tuned 05:24–20:36 artwork curve, kept so
   * the F1 panel can A/B the two skies.
   */
  static sunDirection(t: number, out: Vector3, astro = true, latDeg = 30, dayOfYear = 172): Vector3 {
    if (astro) {
      const p = sunPath(t, dayOfYear, latDeg);
      directionFromAzEl(gameAzimuthDeg(p.azimuthNorthDeg), p.elevationDeg, out);
      return out.normalize();
    }
    const dayT = (t - 5.4) / (20.6 - 5.4); // 0..1 across daylight
    const elev = Math.sin(Math.PI * Math.min(Math.max(dayT, 0.001), 0.999)) * 1.02 - 0.085;
    const az = -0.6 + dayT * 2.4; // east → south → west sweep (radians)
    const y = Math.sin(Math.max(elev, -0.12));
    const c = Math.cos(Math.max(elev, -0.12));
    out.set(c * Math.cos(az), y, c * Math.sin(az));
    return out.normalize();
  }

  /** Jump the clock without baking (used by `timeOfDay =` and internal ticks). */
  private setClock(t: number): void {
    dayNight.totalHours = t;
    dayNight.hours = ((t % 24) + 24) % 24;
  }

  /**
   * Per-frame driver. Cheap by construction: one clock advance, one direction,
   * one light write. Bakes are scheduled from here but never run every frame.
   */
  tick(dt: number, connected = true): void {
    advance(dt, connected);
    this.applyClock();
    this.atmosphere.tickSkyBlend(dt);
    this.scheduleBakes(dt);
  }

  /** Resolve az/el from the clock, then push the light + uniform. */
  private applyClock(): void {
    if (dayNight.auto) {
      if (this.useAstro) {
        const p = sunPath(dayNight.hours, dayNight.dayOfYear, dayNight.latitudeDeg);
        this.azimuthDeg = gameAzimuthDeg(p.azimuthNorthDeg);
        this.elevationDeg = p.elevationDeg;
      } else {
        const d = SunSky.sunDirection(dayNight.hours, _dir, false);
        this.elevationDeg = Math.asin(Math.max(-1, Math.min(1, d.y))) * (180 / Math.PI);
        this.azimuthDeg = Math.atan2(d.z, d.x) * (180 / Math.PI);
      }
    } else {
      this.azimuthDeg = manualSun.azimuthDeg;
      this.elevationDeg = manualSun.elevationDeg;
    }
    directionFromAzEl(this.azimuthDeg, this.elevationDeg, this.sunDirWorld);

    // Publish for the combat lamps (tracers/muzzle/torch adaptation read this
    // in their frame update — see dayNight.sunState).
    sunState.elevationDeg = this.elevationDeg;

    // Moon: a real Meeus orbit now — it climbs ~13.2°/day along its own track
    // and walks through every phase, instead of sliding along the sun's arc.
    // `totalHours` is deliberate: the lunar elements are linear in days since
    // J2000, and the wrapped clock loses a day at every midnight (P208).
    const mp = moonPath(dayNight.totalHours, dayNight.dayOfYear, dayNight.latitudeDeg);
    this.moonPhase = mp.phase;
    this.moonIllum = mp.illumination;
    this.moonElevationDeg = mp.elevationDeg;
    this.moonDirWorld.set(mp.direction.x, mp.direction.y, mp.direction.z);

    // Star field orientation. Same instant, different clock: sidereal time runs
    // 3 min 56 s fast per solar day, so the sky turns ~15°/h and the celestial
    // pole sits at the current latitude. `totalHours` is deliberate — the
    // wrapped value would lose a day at midnight and jump the field ~1°.
    this.atmosphere.setStars(
      siderealHours(dayNight.totalHours, dayNight.dayOfYear),
      dayNight.latitudeDeg,
    );

    this.applyLight(this.sunDirWorld);
  }

  /** Light colour/intensity + hemisphere ambient, straight from the atmosphere. */
  private applyLight(dir: Vector3): void {
    // the sky LUT, cloud march, froxels and aerial perspective always orbit the
    // SUN — the moon only ever owns the direct-light rig below
    this.atmosphere.setSunDir(dir);

    const [tr, tg, tb] = this.atmosphere.sunTransmittanceCpu(dir);
    const lum = 0.2126 * tr + 0.7152 * tg + 0.0722 * tb;
    const above = Math.max(0, Math.min(1, (dir.y + 0.03) / 0.06));
    const sunI = SUN_E * lum * above;

    // Moon: same transmittance tint (a low moon does redden), scaled by phase,
    // by its elevation and by the tiny MOON_REL budget.
    const md = this.moonDirWorld;
    // sky/cloud/disc side of the night rig — the disc's phase is derived from
    // the sun/moon geometry inside the shader, so only position + fraction here
    this.atmosphere.setMoon(md, this.moonIllum);
    const mAbove = Math.max(0, Math.min(1, (md.y + 0.01) / 0.05));
    const [mr, mg, mb] = this.atmosphere.sunTransmittanceCpu(md);
    const mLum = 0.2126 * mr + 0.7152 * mg + 0.0722 * mb;
    const moonI = SUN_E * MOON_E_REL * this.moonIllum * mLum * mAbove * this.qaMoonScale;

    // One directional light, two owners. The handover happens where the two
    // budgets cross — at dusk the sun is already at ~0 there, so the shadow
    // direction jumps while the light carries no energy and nothing flashes.
    //
    // P304: the moon must arrive FADING IN, not at full budget. Its ground
    // irradiance right after sunset is ~2 % of the civil-twilight sky; the only
    // reason it reads strong here is MOON_E_REL (a night-visibility budget, not
    // photometry). Handing the shared light straight over lit the ground at a
    // grazing-sun vs oblique-moon ratio of ~27:1, and the auto-exposure turned
    // that into a frame that got BRIGHTER as the sun set — the visible "bump"
    // in the dusk ramp. Ramp over the first 6 deg below the horizon.
    const mr0 = Math.max(0, Math.min(1, (-dir.y - 0.01) / 0.09));
    const moonRamp = mr0 * mr0 * (3 - 2 * mr0);
    this.lightIsMoon = moonI > sunI;
    if (this.lightIsMoon) {
      const mm = Math.max(mr, mg, mb) || 1;
      const r = (mr / mm) * MOON_TINT[0];
      const g = (mg / mm) * MOON_TINT[1];
      const b = (mb / mm) * MOON_TINT[2];
      const peak = Math.max(r, g, b) || 1;
      this.sun.color.setRGB(r / peak, g / peak, b / peak);
      this.sun.intensity = moonI * moonRamp;
      this.sun.position.copy(md).multiplyScalar(SUN_DISTANCE);
    } else {
      this.sun.intensity = sunI;
      const m = Math.max(tr, tg, tb) || 1;
      this.sun.color.setRGB(tr / m, tg / m, tb / m);
      this.sun.position.copy(dir).multiplyScalar(SUN_DISTANCE);
    }
    this.sun.target.position.set(0, 0, 0);

    // Hemisphere ambient = sky irradiance. Three terms, and the ORDER matters:
    // the daylight term is gated by the sun (0 at night), the night term is
    // gated by the MOON (0 without one), and only the starlight floor survives
    // a moonless night. Before this the day term had a constant +0.085 floor,
    // so every night was lit by a sun that had already set.
    // P251c: the night ambient terms lived at 0.03·moonSky, which produced an
    // irradiance COMPARABLE to the moon beam itself — backlit faces rendered as
    // bright as moonlit ones. Real night-sky irradiance is orders below
    // moonlight; 0.008 keeps shadow sides readable but clearly darker than the
    // lit faces.
    // P309: the ambient's daylight term gets a WIDER gate than the beam does.
    // `above` is the beam's horizon crossing (+-1.7 deg) and it is right for
    // `sunI` — sunlight really does switch off at the limb. Reusing it for the
    // hemisphere put the whole ambient day term through those same 3.4 deg, on
    // top of an IBL that is already falling at its steepest: the measured
    // steady-state curve had a one-step d2 of -0.33 and then +0.21 (the "jump")
    // right at sun -1.5 deg. Sky irradiance does not cut off at the limb — it
    // keeps coming from the lit half of the dome down to -5 or -6 deg — so the
    // ambient term gets its own +-5.7 deg gate.
    const aboveSky = Math.max(0, Math.min(1, (dir.y + 0.10) / 0.20));
    const day = aboveSky * lum;
    const moonSky = this.moonIllum * mAbove;
    const night = 1 - Math.min(1, day * 2.2);

    const ss = (e0: number, e1: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    this.moonSky = moonSky;
    this.skyLevel = Math.min(1, ss(-0.18, 0.1, dir.y) + moonSky * 0.05);

    const nightAmb =
      (0.045 * this.skyLevel + 0.008 * moonSky + NIGHT_FLOOR) * this.nightAmbScale;
    // P252-fix: nightAmbScale used to gate ONLY this small floor (~0.05 of the
    // ~0.20 night hemi) — the knob's owner dragged it and saw nothing. At night
    // the "day" term above IS the moon-as-light ambient, so at night the knob
    // must scale the WHOLE hemi; the day→night blend gates it out in daylight.
    const ambNight = 1 + (this.nightAmbScale - 1) * night;
    this.hemi.intensity =
      SUN_E * (0.15 * day + nightAmb) * this.ambientScale * this.qaHemiScale * ambNight;

    const warm = 1 - Math.min(1, Math.max(0, dir.y * 3));
    // zenith: daylight blue → moonlit deeper blue → near-black
    this.hemi.color.setRGB(
      (0.34 + 0.25 * warm * 0.4) * (1 - night) + 0.2 * night,
      (0.45 + 0.08 * warm * 0.2) * (1 - night) + 0.29 * night,
      (0.78 - 0.12 * warm) * (1 - night) + 0.55 * night,
    );
    this.hemi.groundColor.setRGB(
      (0.36 + 0.2 * warm) * (1 - night) + 0.17 * night,
      (0.33 + 0.08 * warm) * (1 - night) + 0.19 * night,
      0.26 * (1 - night) + 0.27 * night,
    );

    // Every material that does its own sun math (foliage translucency, terrain
    // haze, froxel scatter, caustics) reads this uniform set, so it has to be
    // refreshed per frame — it used to be written once at boot, which froze the
    // whole day cycle's sun colour into the vegetation.
    updateSunUniforms(this.sun);
  }

  /**
   * Decide whether this frame owes a bake. Both bakes are throttled by BOTH a
   * period and an actual sun-motion threshold, so a paused clock costs zero.
   */
  private scheduleBakes(dt: number): void {
    // forced path: one bake per frame, never both in the same frame
    if (this.forceBake > 0) {
      if (this.forceBake === 2) {
        this.lastSkyDir.copy(this.sunDirWorld);
        this.skyClock = 0;
        this.skyBakes++;
        void this.atmosphere.bakeSkyView();
      } else {
        this.lastIblDir.copy(this.sunDirWorld);
        this.iblClock = 0;
        this.iblDirty = true;
        void this.refreshIBL();
      }
      this.forceBake--;
      return;
    }

    const degPerRad = 180 / Math.PI;
    const skyMoved = this.lastSkyDir.angleTo(this.sunDirWorld) * degPerRad;
    const iblMoved = this.lastIblDir.angleTo(this.sunDirWorld) * degPerRad;
    this.skyClock += dt;
    this.iblClock += dt;

    if (this.skyClock >= SKY_BAKE_PERIOD && skyMoved >= this.skyBakeDeg()) {
      this.skyClock = 0;
      this.skyBakes++;
      this.lastSkyDir.copy(this.sunDirWorld);
      void this.atmosphere.bakeSkyView();
    } else if (this.iblClock >= IBL_BAKE_PERIOD && iblMoved >= IBL_BAKE_DEG) {
      // `else` on purpose: an env bake and a sky bake must not share a frame,
      // that is the 11 ms hiccup this whole split exists to avoid
      this.iblClock = 0;
      this.lastIblDir.copy(this.sunDirWorld);
      this.iblDirty = true;
      void this.refreshIBL();
    }
  }

  /** Current sky-view angle gate — tight near the horizon, loose overhead. */
  private skyBakeDeg(): number {
    const y = this.sunDirWorld.y;
    const t = Math.min(1, Math.max(0, (y + 0.02) / 0.32));
    const s = t * t * (3 - 2 * t);
    return SKY_BAKE_DEG_FLOOR + (SKY_BAKE_DEG - SKY_BAKE_DEG_FLOOR) * s;
  }

  /** probe GI active: hemisphere becomes a small safety floor only */
  dimAmbientForGI(): void {
    this.ambientScale = 0.15;
    this.hemi.intensity *= 0.15;
  }

  /** re-bake the environment cube from the sky */
  async refreshIBL(): Promise<void> {
    if (!this.renderer || !this.iblDirty) return;
    this.iblDirty = false;
    this.iblBakes++;
    this.iblCam.update(this.renderer as unknown as Parameters<CubeCamera['update']>[0], this.iblScene);
    // WebGPU environment pipeline PMREMs cube textures internally
    this.engine.scene.environment = this.iblCube.texture;
    this.engine.scene.environmentIntensity = 1.0;
  }

  /**
   * Jump the clock and bake everything now. Panel edits / bookmarks / probes
   * use this; the game loop uses `tick`.
   */
  async setTimeOfDay(t: number): Promise<void> {
    this.setClock(t);
    this.applyClock();
    this.skyClock = 0;
    this.iblClock = 0;
    this.lastSkyDir.copy(this.sunDirWorld);
    this.lastIblDir.copy(this.sunDirWorld);
    await this.atmosphere.bakeSkyView();
    this.atmosphere.snapSkyBlend();
    this.iblDirty = true;
    await this.refreshIBL();
  }

  /** force the next `tick` to re-bake both LUTs (resize, palette change, …) */
  invalidateBakes(): void {
    this.forceBake = 2;
  }
}
