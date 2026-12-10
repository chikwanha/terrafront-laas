/**
 * Post-processing stack (HDR, in order):
 *   scene pass (MRT: color, view normal, velocity, depth)
 *   → aerial perspective (Hillaire in-scatter from depth — Pillar D haze)
 *   → GTAO multiply (Phase-3 refines to indirect-only)
 *   → TRAA (temporal AA — the geometric density shimmers without it)
 *   → bloom (HDR threshold)
 *   → auto-exposure (GPU histogram-free log-average, smoothed, no readback)
 *   → filmic grade (per-ToD color script: white balance, teal–orange split
 *     toning, saturation, contrast) → AgX via renderer.toneMapping
 */

import { AgXToneMapping, Matrix4, NoToneMapping, Vector2, Vector3 } from 'three';
import type { Renderer, StorageBufferNode } from 'three/webgpu';
import { RenderPipeline } from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import {
  Fn,
  If,
  Return,
  clamp,
  dot,
  float,
  getScreenPosition,
  getViewPosition,
  instanceIndex,
  instancedArray,
  log2,
  exp2,
  luminance,
  mix,
  mrt,
  output,
  pass,
  screenSize,
  screenUV,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
  velocity,
} from 'three/tsl';
import type { Engine } from '../core/Engine';
import { tagGpu } from '../core/GpuProfiler';
import type { Froxels } from '../gpu/passes/Froxels';
import { hash12 } from '../gpu/noise/NoiseTSL';
import type { NF, NV2, NV3, NV4 } from '../gpu/TSLTypes';
import type { Atmosphere } from '../sky/Atmosphere';
import { CLOUD_BOTTOM, CLOUD_TOP, type Clouds } from '../sky/Clouds';
import { GradeUniforms, gradeParamsAt } from './ColorScript';
import { runiform } from '../gpu/RenderUniform';
import { gtaoLayer } from './Gtao';
import { HalfResMrtNode, type HalfResEntry } from './HalfResMrt';
import { PLAY_HALF, isIslandWorld } from '../shared/terrain.js';

/**
 * P268 boundary mist. The playable area is the ±PLAY_HALF square (P297: the
 * terrain edge); the last EDGE_FOG_BAND metres before it fade a dense mist in,
 * so the hard stop reads as "I can't see any further" instead of "I hit an
 * invisible wall".
 *
 * The strength ramp is CUBIC (t³): the first half of the band is nearly clear,
 * the last 60 m does most of the work — the fog closes fast right where the
 * clamp starts pushing back, and never reaches the interior.
 */
const EDGE_FOG_BAND = 70;
/**
 * P278d: full strength lands at PLAY_HALF − 12, not at the clamp itself.
 * Measured with the walk probe: the body is usually stopped by slope/obstacle
 * a few metres short of the clamp, and with the ramp ending on the clamp the
 * strongest reachable reading was 0.92 — i.e. a 16 % see-through screen right
 * where the player is stuck. Ending short makes the wall of fog arrive BEFORE
 * the wall, with margin in every direction.
 *
 * P297b: the band is 70 m, not P268's 150. With the bound moved out to the
 * terrain edge, a 150 m band started tinting the frame 90 m inside the old
 * 470 disc — the playable area had grown but the CLEAR area had not, and the
 * owner read that as "the map did not get any bigger, only the fog did".
 * 70 m keeps everything inside 490 m untouched and still lands full white
 * ~4 m before the 552 clamp.
 */
const EDGE_FOG_FULL_INSET = 12;
/**
 * P297f: the card is driven by the ramp DIRECTLY. P278b used to gate it behind
 * `EDGE_FOG_SOLID0 = 0.7` (nothing below, hard white above) because the old
 * 150 m in-scene mist left a see-through 8 m at the clamp. With the ramp now
 * linear over the whole band, that gate turned the last stretch into a binary
 * pop: measured at the 1930 clamp, edge 0.55 and 0.0 rendered the SAME frame
 * (mean lum 96 vs 96) and edge 1 jumped to 184 — 9 m of clear air, then a
 * white wall, which is exactly what "雾墙" describes.
 * Feeding the cubic ramp straight into the mix gives a 58 m fade instead.
 */

/**
 * P346 — screen-space torch shaft. Every constant below is a verbatim copy of
 * terrafront's `SkySystem.torchBeam` (P181/P186/P188/P190/P192/P203/P206b).
 * P343-P345 re-derived several of them and the result was visibly wrong, so the
 * rule now is: copy the number, cite the P-number, do not tune.
 */
/** Axial falloff exponent, mirrored from the SpotLight's own `decay`. */
const TORCH_BEAM_DECAY = 1.6;
/** Normalisation distance: the falloff term equals 1 at 4 m. */
const TORCH_BEAM_DECAY_REF = 4.0;
/** Half-angle the shaft's brightness was tuned at (must match player.ts
 *  TORCH_ANGLE). The chord grows ∝ tanθ, so dividing it out keeps the panel's
 *  angle slider changing the REACH, not the brightness. */
const TORCH_BEAM_DESIGN_TAN = Math.tan((14.9 * Math.PI) / 180);
/** Aerosol asymmetry for the single-scattering phase (Henyey-Greenstein). */
const TORCH_BEAM_G = 0.62;
/** Depth taps that truncate the shaft behind a trunk / rock. */
const TORCH_STEPS = 8;
/** terrafront P203: the silhouette feather is an ANGLE on the cone, so its A
 *  threshold scales with tan. A fixed A threshold shrinks the feather like
 *  1/tan and the outline reads as a hard cut. */
const TORCH_RIM_ANGLE = 0.031;
/** terrafront P206b: coaxial gate, in radians PAST the rim. δ ≤ θ+band is
 *  zero, δ ≥ θ+far is full. A smoothstep in δ space, not in cos space — the
 *  ramp has to be monotonic, and cos is decreasing.
 *
 *  The band is wide on purpose and must stay that way. Down the barrel the
 *  sight lines inside the half-angle are A ≤ 0, so their chord is dropped and
 *  the shaft's middle is empty — what survives is an ANNULUS just outside θ.
 *  A narrow band leaves that annulus visible and the shaft reads as a bright
 *  ring around the crosshair (the P340 "circular rim"). Measured: shrinking
 *  `far` to 6° lifted the coaxial frame's beam-only area from 0.16 % to 2.65 %
 *  of the screen, i.e. the ring came back. */
const TORCH_AXIS_BAND = 0.0203;
const TORCH_AXIS_FAR = 0.3256;
/** terrafront P181b: the first 60 cm of shaft is INSIDE the wearer's own chest
 *  and must not self-shadow on it. In LAAS this also covers the avatar's back:
 *  the apex sits on the chest, so everything behind it has s < 0 < 0.6. */
const TORCH_SELF_BODY = 0.6;
/** Minimum half-width of a depth tap's in/out ramp, in metres. terrafront uses
 *  `max(0.2, seg·0.6)`; the floor is raised a little because LAAS draws the
 *  shaft from further away, where a 0.2 m ramp is sub-pixel and the chord's
 *  end against a trunk steps visibly. */
const TORCH_TAP_SOFT = 0.35;

export class PostStack {
  readonly post: RenderPipeline;
  /** Live grade targets — the QA panel edits these and calls refreshGrade(). */
  readonly grade = new GradeUniforms();
  /**
   * P279: film-grain amplitude (0 = clean, 0.012 = the old hard-coded look).
   * Baked as a literal for a year; it is the difference between "filmic" and
   * "my GPU is dithering", and both are legitimate tastes, so it is a slider
   * now. Static in screen space (hash of UV, not of time) so the grain does
   * not crawl — a moving grain reads as compression artefacts at 30 fps.
   */
  grainAmount = 0.012;
  /**
   * Ceiling on the metered gain. The meter normalises to mid-grey, which is
   * right in daylight but wrong at night: a moonless night has almost no light,
   * and metering it up to ×4 turned "dark" into "dim daylight" — the single
   * reason the night never read as night. The scene writes
   * `mix(1.35, 4.0, SunSky.skyLevel)` here every frame.
   */
  readonly exposureCap = runiform(4.0);
  /**
   * Metering key: the mid-grey the frame is normalised to (0.1 sRGB-ish).
   * Driven by the scene clock so dusk can be given a negative exposure
   * compensation — see the driver in TerrainScene (P307).
   */
  readonly exposureKey = runiform(0.1);
  /** Lowest gain the meter may settle on (protects a pitch-black frame). */
  readonly exposureMin = runiform(0.18);
  /**
   * Soft-ceiling band as a fraction of the cap (P306). 0 = hard `min()`, which
   * prints a kink; 0.35 is the polynomial smooth-min's blend width. Live
   * uniform so the QA panel can show the difference.
   */
  readonly exposureSoftK = runiform(0.35);
  /**
   * Per-frame follow rate of the metering IIR at 60 fps. Exposed because
   * "how fast the eye adapts" is a look decision and it also decides whether a
   * frame-rate drop is visible (the rate is per FRAME, not per second).
   */
  readonly exposureAdapt = runiform(0.07);
  /**
   * Linear exposure compensation applied AFTER the meter and its ceiling.
   *
   * This is the photographic EV dial, and it is the only correct place for the
   * dusk compensation: scaling the metering KEY (P307's first attempt) does
   * nothing once the scene is dark enough that `key/avgLum` already sits above
   * the ceiling — which is exactly where dusk lives, so the slider looked dead
   * on the darkest minutes. Scaling the metered GAIN works at every level,
   * ceiling or not.
   */
  readonly exposureComp = runiform(1);
  /**
   * Boundary distance of the BODY, not the camera (P297: Chebyshev, because
   * the bound is a square). The chase camera sits up to ~5 m behind the
   * shoulder anchor, so keying the boundary mist off `camera.position` makes
   * the same full-strength spot read 0.86 when looking outward and 1.0 when
   * looking inward — the player could stand in the wall of fog and see the
   * map. TerrafrontGame writes `max(|me.x|, |me.z|)` here every frame; 0 means
   * "no body" (debug scenes) and falls back to the camera.
   */
  focusRadius = 0;

  /**
   * QA/probe gain on the GTAO layer (1 = as authored, 0 = layer off).
   *
   * AO is a half-res, bilateral-upsampled darkening around anything touching
   * the ground, and it is the only post term that darkens the grass INDEPENDENT
   * of the sun — so "is that extra pale shadow AO or the sun?" can only be
   * answered by toggling it inside one frame. `?ablate=ao` needs a reload, and
   * a reload moves the top-down rig, which makes the A/B unreadable.
   */
  readonly aoGain = runiform(1);
  /** Same idea for the screen-space contact-shadow march (1 = authored, 0 = off). */
  readonly sscsGain = runiform(1);

  // ---- P343: live torch cone, fed once per frame by TerrafrontGame ----------
  // World space, metres. Same apex / axis / half-angle / throw the SpotLight
  // carries, so shaft and light pool are one cone by construction and cannot
  // drift the way a separately-placed mesh always did.
  private readonly uTorchApex = runiform(new Vector3());
  private readonly uTorchAxis = runiform(new Vector3(0, 0, -1));
  private readonly uTorchTan2 = runiform(0);
  private readonly uTorchLen = runiform(60);
  private readonly uTorchColor = runiform(new Vector3(1, 1, 1));
  private readonly uTorchGain = runiform(0);
  /** P346: 0 = the old CPU gate (shaft always on), 1 = the real per-pixel
   *  coaxial gate. Same knob the QA panel calls `torch.axisFade`, so the
   *  before/after is one slider instead of a code edit. */
  private readonly uTorchAxisFade = runiform(1);

  /**
   * P343: hand the composite the local player's beam. `gain` is the master
   * level (eye adaptation × daylight gate × medium density); 0 disables the
   * whole term, which is also how a torch that is off costs nothing.
   *
   * One beam only: remotes still use the mesh cone — a multi-light version
   * means a uniform array plus a loop in the composite, and the per-frame cost
   * stops being negligible.
   */
  setTorchBeam(
    ax: number, ay: number, az: number,
    dx: number, dy: number, dz: number,
    tanHalfAngle: number, length: number, color: number, gain: number,
    axisFade = 1,
  ): void {
    this.uTorchApex.value.set(ax, ay, az);
    this.uTorchAxis.value.set(dx, dy, dz);
    this.uTorchTan2.value = tanHalfAngle * tanHalfAngle;
    this.uTorchLen.value = length;
    this.uTorchAxisFade.value = axisFade;
    // sRGB hex -> 0..1 per channel. The beam is additive light, so only the
    // ratio between channels has to be right, not a colour-managed conversion.
    this.uTorchColor.value.set(
      ((color >> 16) & 0xff) / 255,
      ((color >> 8) & 0xff) / 255,
      (color & 0xff) / 255,
    );
    this.uTorchGain.value = gain;
  }

  private exposureBuf: StorageBufferNode<'float'>;
  private exposureKernel: Parameters<Renderer['compute']>[0];

  constructor(
    engine: Engine,
    atmosphere: Atmosphere,
    tod: number,
    clouds: Clouds | null = null,
    froxels: Froxels | null = null,
  ) {
    const { renderer, scene, camera } = engine;
    // QA hook: same-frame A/B of aoGain / sscsGain from a probe, so the two
    // post layers that darken ground without the sun can be isolated without a
    // reload (a reload re-poses the top-down rig and kills the comparison).
    (window as unknown as { __post?: unknown }).__post = this;
    const q = new URLSearchParams(window.location.search);
    const cloudview = q.get('cloudview');
    // perf attribution: ?ablate=clouds,ao,taa,bloom disables stages
    const ablate = new Set((q.get('ablate') ?? '').split(','));
    // debug probes need raw values — tone mapping would garble them
    const skyveldbg = q.get('skyveldbg') !== null && q.get('skyveldbg') !== '';
    renderer.toneMapping = cloudview || skyveldbg ? NoToneMapping : AgXToneMapping;
    renderer.toneMappingExposure = 1.0;
    const frameU = runiform(0);
    /**
     * P278c — the "last mile" of the boundary mist: a plain full-screen fog
     * card composited at the very END of the chain. The in-scene mist above is
     * optical depth and can never be opaque, because AO multiply, bounce add and
     * bloom all sit between the scene pass and the screen and each re-injects a
     * little scene signal (measured: a forced `assign(vec3(1,0,0))` in the
     * beauty node still displayed ~50 % grass). This uniform is the CPU-side
     * smoothstep of the same strength, so it is exactly 1.0 on the clamp.
     */
    const uEdgeSolid = runiform(0);
    // The post quad pass binds its own orthographic camera: `cameraPosition`,
    // `cameraWorldMatrix` and `cameraProjectionMatrixInverse` all resolve to
    // THAT camera inside outputNode (verified via ?cloudview probes — depth
    // reconstruction gave quad-local ~1 m distances). Feed the scene camera
    // explicitly, like three's own GTAO/TRAA nodes do.
    const uCamPos = runiform(new Vector3());
    const uProjInv = runiform(new Matrix4());
    const uCamWorld = runiform(new Matrix4());
    const uProj = runiform(new Matrix4());
    const uView = runiform(new Matrix4());
    // previous-frame view/projection — sky-pixel velocity for TRAA (see below)
    const uPrevView = runiform(new Matrix4());
    const uPrevProj = runiform(new Matrix4());
    // Synced at RENDER time, not in onUpdate: updateFns run in registration
    // order and the camera movers (FlyCamera, flythrough) mutate the camera
    // AFTER scene-built subsystems registered — an onUpdate copy here read a
    // ONE-FRAME-STALE pose during interactive motion, shifting clouds/aerial/
    // froxels/contact against the freshly-posed geometry every moved frame
    // (the user-visible "clouds shift with the camera" half of the cloud-lag
    // bug). render() runs after ALL updateFns — immune to registration order.
    let firstSync = true;
    this.syncCamera = (): void => {
      frameU.value = (frameU.value + 1) % 1024;
      camera.updateMatrixWorld(); // compose pending pose mutations NOW
      uPrevView.value.copy(firstSync ? camera.matrixWorldInverse : uView.value);
      uPrevProj.value.copy(firstSync ? camera.projectionMatrix : uProj.value);
      firstSync = false;
      uCamPos.value.copy(camera.position);
      uProjInv.value.copy(camera.projectionMatrixInverse);
      uCamWorld.value.copy(camera.matrixWorld);
      uProj.value.copy(camera.projectionMatrix);
      uView.value.copy(camera.matrixWorldInverse);
      // P286: the in-scene boundary mist is OFF (owner request). This ramp now
      // drives ONLY the opaque fog-colour card at the very end of the chain —
      // no gradual veil over terrain/clouds/sky while approaching the edge.
      // Still body radius, not camera — see `focusRadius`.
      //
      // ISLAND: no boundary at all. The island's edge is its coastline and the
      // open sea beyond it, so a fog card at PLAY_HALF (560 m) would sit inside
      // the shoreline and read as a wall. `isIslandWorld()` is read per frame
      // because the preset is installed at boot, after this module is built.
      //
      // P297: the default world's bound is a SQUARE, so the distance that
      // matters is Chebyshev (max of |x|,|z|), not the radius — `focusRadius`
      // carries that number (TerrafrontGame writes it from the body).
      const camR = this.focusRadius > 0
        ? this.focusRadius
        : Math.max(Math.abs(camera.position.x), Math.abs(camera.position.z));
      // Full strength lands EDGE_FOG_FULL_INSET metres inside the clamp — see
      // that constant: the body usually stops on slope short of the clamp, and
      // the fog has to be total there or the "wall" reads as translucent.
      const e0 = isIslandWorld()
        ? 0
        : Math.min(
          1,
          Math.max(
            0,
            (camR - (PLAY_HALF - EDGE_FOG_BAND)) /
              (EDGE_FOG_BAND - EDGE_FOG_FULL_INSET),
          ),
        );
      // QA: `__edgeFogForce` (number) pins the strength so probes can shoot the
      // ramp without walking 400 m; `__edgeFogValue` reports what the game
      // actually computed this frame.
      const qaForce = (window as unknown as { __edgeFogForce?: number }).__edgeFogForce;
      const edge = typeof qaForce === 'number' && Number.isFinite(qaForce)
        ? Math.min(1, Math.max(0, qaForce))
        : e0 * e0 * e0;
      atmosphere.edgeFog.value = edge;
      // P297f: no extra gate — the ramp is already a smooth cubic (edge = e0^3),
      // so a second smoothstep would only re-steepen it at both ends.
      uEdgeSolid.value = edge;
      (window as unknown as { __edgeFogValue?: number }).__edgeFogValue = edge;
    };
    const camPosW = vec3(uCamPos);

    const scenePass = pass(scene, camera);
    // per-pass GPU profiler label (texture stays 'output' — getTextureNode
    // looks textures up by name)
    tagGpu(scenePass.renderTarget as object, 'scene');
    // ?postmin=1 — bisect probe: bare scene pass through the pipeline, no
    // MRT/effects. If shadows survive here but not in the full stack, an
    // effect node is the culprit; if they die here, pass() itself is.
    if (q.get('postmin') === '1') {
      if (q.get('postmrt') === '1') {
        scenePass.setMRT(mrt({ output, velocity }));
        this.post = new RenderPipeline(renderer);
        this.post.outputNode = scenePass.getTextureNode('output');
      } else {
        this.post = new RenderPipeline(renderer);
        this.post.outputNode = scenePass;
      }
      this.exposureBuf = instancedArray(2, 'float');
      this.exposureKernel = Fn(() => {})().compute(1);
      return;
    }
    // velocity MRT only for the ?skyveldbg diagnostic: TRAA consumes analytic
    // camera reprojection (see the TRAA section — the buffer is garbage for
    // positionNode-displaced geometry anyway), so the default path would
    // write+clear a full-res rg16f attachment nobody reads
    scenePass.setMRT(mrt(skyveldbg ? { output, velocity } : { output }));
    const beauty = scenePass.getTextureNode('output');
    const depthTex = scenePass.getTextureNode('depth');
    const velocityTex = skyveldbg ? scenePass.getTextureNode('velocity') : null;

    // --- merged half-res MRT pass: clouds march + GTAO + SS bounce -------------
    // These three layers ran as separate half-res passes (two RTTNodes + a
    // GTAONode) — three rasters, three encoders, three RT round-trips over
    // the same depth buffer. One MRT pass renders them together; consumers
    // sample per-attachment texture nodes exactly as before. The cloud march
    // is by far the most expensive screen-space work; half res quarters the
    // ray count and jitter + TRAA absorb the upsample.
    const halfEntries: HalfResEntry[] = [];
    if (clouds && !ablate.has('clouds')) {
      const cloudLayer = Fn((): NV4 => {
        const d = depthTex.x;
        const viewDirV = getViewPosition(screenUV, float(0.5), uProjInv).normalize();
        const dirW = uCamWorld.mul(vec4(viewDirV, 0)).xyz.normalize().toVar();
        const dist = getViewPosition(screenUV, d, uProjInv).length();
        const isSky = d.lessThanEqual(1e-7).or(d.greaterThanEqual(0.9999999));
        const maxD = isSky.select(float(1e9), dist);
        const jitter = hash12(
          screenUV.mul(vec2(911.3, 423.7)).add(float(frameU).mul(0.61803)),
        );
        const cl = clouds.march(camPosW, dirW, maxD, jitter);
        return vec4(cl.color, cl.alpha);
      })();
      halfEntries.push({ name: 'clouds', node: cloudLayer });
    }
    let halfAo: ReturnType<typeof uniform> | null = null;
    if (!ablate.has('ao')) {
      // resolution uniform is patched in below once the pass node exists
      halfAo = runiform(new Vector2(2, 2));
      halfEntries.push({
        name: 'ao',
        node: gtaoLayer(
          depthTex as unknown as Parameters<typeof gtaoLayer>[0],
          camera,
          halfAo,
          // GTAO defaults are mesh-viewer scale: 16 samples cost ~50 ms on
          // terrain vistas (Phase-2 finding) — 8 samples, 1.6 m radius
          { samples: 8, radius: 1.6, distanceFallOff: 0.6 },
        ),
      });
    }
    if (!ablate.has('bounce')) {
      // screen-space bounce / color bleed (DEVIATIONS D-2): half-res gather
      // of nearby on-screen radiance, depth-gated, composited after AO with
      // the receiver's chroma. Subtle by design — probes carry large-scale
      // bounce; this adds local green-on-trunk / warm-on-rock bleed.
      const bounceLayer = Fn((): NV4 => {
        const res = vec4(0).toVar();
        const d = depthTex.x;
        const isSky = d.lessThanEqual(1e-7).or(d.greaterThanEqual(0.9999999));
        If(isSky.not(), () => {
          const viewPos = getViewPosition(screenUV, d, uProjInv);
          const dist = viewPos.length();
          // ≈0.6 m world-space gather radius projected to screen
          const rPx = clamp(float(0.55).div(dist), 0.004, 0.07);
          const sum = vec3(0).toVar();
          const wsum = float(0).toVar();
          for (let i = 0; i < 8; i++) {
            const ga = i * 2.399963 + 0.7;
            const rr = Math.sqrt((i + 0.5) / 8);
            const offX = Math.cos(ga) * rr;
            const offY = Math.sin(ga) * rr;
            const uvS = screenUV.add(vec2(offX, offY).mul(rPx));
            const dS = texture(depthTex.value, uvS).x;
            const pS = getViewPosition(uvS, dS, uProjInv);
            const w = smoothstep(1.8, 0.25, pS.sub(viewPos).length());
            sum.addAssign(texture(beauty.value, uvS).rgb.mul(w));
            wsum.addAssign(w);
          }
          res.assign(vec4(sum.div(wsum.max(1e-3)), wsum.mul(0.125)));
        });
        return res;
      })();
      halfEntries.push({ name: 'bounce', node: bounceLayer });
    }
    let cloudTex: NV4 | null = null;
    let aoTexNode: NV4 | null = null;
    let bounceTex: NV4 | null = null;
    if (halfEntries.length > 0) {
      const halfPass = new HalfResMrtNode(halfEntries, 0.5);
      if (halfAo) {
        // the AO noise tiling must read the pass's true half-res dims
        halfAo.value = halfPass.resolution.value;
      }
      if (clouds && !ablate.has('clouds')) {
        cloudTex = halfPass.getTextureNode('clouds') as unknown as NV4;
      }
      if (!ablate.has('ao')) {
        aoTexNode = halfPass.getTextureNode('ao') as unknown as NV4;
      }
      if (!ablate.has('bounce')) {
        bounceTex = halfPass.getTextureNode('bounce') as unknown as NV4;
      }
    }

    // --- aerial perspective from depth -----------------------------------------
    const aerialNode = Fn((): NV3 => {
      const d = depthTex.x.toVar();
      const col = beauty.rgb.toVar();
      // ray direction from a FIXED finite depth (the far-plane depth value
      // degenerates through the inverse projection)
      const viewDirV = getViewPosition(screenUV, float(0.5), uProjInv).normalize();
      const dirW = uCamWorld.mul(vec4(viewDirV, 0)).xyz.normalize().toVar();
      const viewPos = getViewPosition(screenUV, d, uProjInv);
      const dist = viewPos.length();
      const distKm = dist.div(1000);
      const camAltKm = camPosW.y.div(1000).max(0.005);
      // sky = cleared depth; tolerate either depth convention (0 or 1 at far)
      const isSky = d.lessThanEqual(1e-7).or(d.greaterThanEqual(0.9999999));
      // froxel volumetrics first (local shafts/valley fog ≤ ~480 m), the
      // km-scale Hillaire haze integrates on top of the fogged radiance
      if (froxels && !ablate.has('froxels')) {
        const fogDist = isSky.select(float(1e5), dist);
        col.assign(froxels.apply(col, fogDist, screenUV));
      }
      // `ablate=haze` isolates the km-scale aerial veil from the froxel mist
      const hazed = ablate.has('haze') ? col : atmosphere.aerial(col, dirW, camAltKm, distKm, camPosW);
      // reversed-z: far plane clears to 0 → sky already carries the atmosphere
      const scenePart = isSky.select(col, hazed).toVar();

      if (clouds && !ablate.has('clouds')) {
        const maxD = isSky.select(float(1e9), dist);
        if (cloudview === '2') {
          // constant output; march not built at all (graph-pollution bisect)
          scenePart.assign(vec3(1, 0, 0));
        } else if (cloudview === '7') {
          // ray-direction probe: R = dir.y, G = -dir.y, B = horizontalness
          scenePart.assign(
            vec3(
              clamp(dirW.y, 0, 1),
              clamp(dirW.y.negate(), 0, 1),
              dirW.y.abs().lessThan(1e-3).select(float(1), float(0)),
            ),
          );
        } else if (cloudview === '6') {
          // slab-intersection probe: R = valid, G = tEnter/10km, B = tExit/10km
          const t0 = float(CLOUD_BOTTOM).sub(camPosW.y).div(dirW.y);
          const t1 = float(CLOUD_TOP).sub(camPosW.y).div(dirW.y);
          const tEnterRaw = t0.min(t1);
          const tExitRaw = t0.max(t1);
          const ins = camPosW.y
            .greaterThan(CLOUD_BOTTOM)
            .and(camPosW.y.lessThan(CLOUD_TOP));
          const tEnter = ins.select(float(0), tEnterRaw.max(0));
          const tExit = tExitRaw.min(maxD).min(26000);
          const valid = tExit.greaterThan(tEnter).and(dirW.y.abs().greaterThan(1e-4));
          scenePart.assign(
            vec3(
              valid.select(clamp(tExit.div(10000), 0, 1), float(0)),
              clamp(tEnter.div(10000), 0, 1),
              clamp(dist.div(10000), 0, 1),
            ),
          );
        } else if (cloudview === '5') {
          // camera uniform probe: gray = camera height / 3000
          scenePart.assign(vec3(camPosW.y.div(3000)));
        } else if (cloudview === '3') {
          // isSky probe: white = far-plane depth
          scenePart.assign(isSky.select(vec3(1), vec3(0)));
        } else if (cloudTex) {
          const cl4 = cloudTex;
          if (cloudview === '1') {
            // march alpha as magenta overlay
            scenePart.assign(mix(scenePart, vec3(1, 0, 1), clamp(cl4.a, 0, 1)));
          } else {
            // depth-aware upsample gate: the cloud RTT is half-res, and
            // bilinear upsampling smears sky texels (visible through leaf
            // gaps) onto near geometry — clouds painted over close trees in
            // a woven pattern (user screenshot). A solid surface nearer
            // than the cloud-slab entry can have no cloud in front of it:
            // zero the contribution there. 300 m floor covers downward /
            // near-horizontal rays where the slab math degenerates.
            const t0 = float(CLOUD_BOTTOM).sub(camPosW.y).div(dirW.y);
            const t1 = float(CLOUD_TOP).sub(camPosW.y).div(dirW.y);
            const ins = camPosW.y
              .greaterThan(CLOUD_BOTTOM)
              .and(camPosW.y.lessThan(CLOUD_TOP));
            const tEnter = ins.select(float(0), t0.min(t1).max(0));
            const nearSolid = isSky.not().and(dist.lessThan(tEnter.max(300)));
            const k = nearSolid.select(float(0), float(1));
            scenePart.assign(
              scenePart.mul(float(1).sub(cl4.a.mul(k))).add(cl4.rgb.mul(k)),
            );
          }
        }
      }
      if (cloudview === '4') {
        // context probe: R/G = screenUV gradients, B = raw depth ×100
        scenePart.assign(vec3(screenUV.x, screenUV.y, clamp(d.mul(100), 0, 1)));
      }
      // P286 (owner): the gradual boundary mist is OFF — the approach to the
      // play-disc edge no longer thickens into fog. Only the opaque fog-colour
      // card at the very end of the chain remains (see gradedWithEdge below),
      // which still paints solid fog colour once the player is fully at rest
      // against the boundary. Kept as a no-op block so the cloudview debug
      // branches above keep their original shape.
      return scenePart;
    })();

    // --- GTAO upsample (AO itself renders in the merged half-res pass) ----------
    // Math lives in Gtao.ts (faithful GTAONode port; 8 samples / 1.6 m
    // radius — defaults are mesh-viewer scale, 16 samples cost ~50 ms on
    // terrain vistas. Normals derived from depth: material normals carry
    // strong far-detail perturbation that disagrees with depth geometry —
    // GTAO's cones bent into the surface and printed black facets.)
    // HALF-RES AO (was ~20 ms of a 48 ms frame at 1080p): plain bilinear at
    // 0.5 printed row streaks on grazing terrain; this JOINT-BILATERAL
    // upsample (full-res depth as guide) is what makes half res viable.
    // AO is a near-field cue — faded out with distance (far AO from a 1.6 m
    // radius is subpixel anyway and only adds instability).
    const aoSrc = aoTexNode;
    const aoFaded = aoSrc
      ? Fn((): NF => {
          const viewC = getViewPosition(screenUV, depthTex.x, uProjInv);
          const dist = viewC.length();
          const k = smoothstep(700, 1800, dist);
          // indirect-only approximation: sun-lit pixels (high HDR luminance)
          // shed most of the post-AO — occlusion belongs to ambient light.
          // (True aoNode-into-lighting wiring lands with the Phase-4 material
          // restructure; see DEVIATIONS.md.)
          const directK = smoothstep(1.2, 4.0, luminance(beauty.rgb)).mul(0.75);
          const halfTexel = vec2(1).div(screenSize.mul(0.5));
          const zC = viewC.z;
          const acc = float(0).toVar();
          const avg = float(0).toVar();
          const wsum = float(1e-4).toVar();
          for (const [ox, oy] of [
            [-0.5, -0.5],
            [0.5, -0.5],
            [-0.5, 0.5],
            [0.5, 0.5],
          ] as const) {
            const uvi = screenUV.add(halfTexel.mul(vec2(ox, oy)));
            const ai = ((aoSrc as unknown as { sample(uv: unknown): unknown }).sample(uvi) as NV4).x;
            const zi = getViewPosition(uvi, (depthTex.sample(uvi) as unknown as NV4).x, uProjInv).z;
            const w = exp2(zi.sub(zC).abs().mul(-3.5));
            acc.addAssign(ai.mul(w));
            avg.addAssign(ai);
            wsum.addAssign(w);
          }
          // GATED fallback for bilateral collapse: on grazing slopes near the
          // horizon a half-res texel spans tens of meters of view depth, every
          // tap rejects, and acc/1e-4 → 0 — the upsampler FABRICATED ao=0 and
          // painted the far field black (horizon-black band; same collapse on
          // grazing water = bm2 far-rim stripe). Support-free pixels fall back
          // to the plain 4-tap average; wsum > 0.02 (any tap within ~2 m)
          // keeps the bilateral result EXACT — zero deviation on healthy
          // pixels (a global +0.01 weight floor printed a ~1% AO wash on the
          // bm7 hero trunk and was rejected).
          const aoRaw = mix(avg.mul(0.25), acc.div(wsum), smoothstep(0.002, 0.02, wsum));
          return mix(mix(aoRaw, float(1), directK), float(1), k);
        })()
      : null;
    // --- screen-space contact shadows (spec §2 floor) ---------------------------
    // Short depth-buffer march toward the sun: picks up the ~0.1–2 m contact
    // occlusion the 2048² cascades can't resolve. Near field only; floored so
    // it stays a contact CUE (never pitch black — no-black-shadows law).
    const SSCS_STEPS = 12;
    const contactNode = Fn((): NF => {
      const result = float(1).toVar();
      const d = depthTex.x;
      const isSky = d.lessThanEqual(1e-7).or(d.greaterThanEqual(0.9999999));
      const viewPos = getViewPosition(screenUV, d, uProjInv);
      const dist = viewPos.length();
      If(isSky.not().and(dist.lessThan(240)), () => {
        const sunW = vec3(atmosphere.sunDir).normalize();
        const sunV = uView.mul(vec4(sunW, 0)).xyz;
        const jit = hash12(screenUV.mul(vec2(517.7, 893.3)).add(float(frameU).mul(0.7548)))
          .mul(0.8)
          .add(0.4);
        // P413: the walk is 1.7 m of VIEW-space travel along the sun. At a high
        // sun that direction is mostly depth, so the march stays inside the
        // body's own shadow. At a low sun it is mostly PARALLEL to the ground
        // plane, i.e. the walk covers many metres of ground pixels, and every
        // one of them reads as "buffer closer by 0.05–1.4 m" — the whole strip
        // beside the feet then paints at the floor value. That is the pale
        // second shadow the owner photographed ("模型自身投影之外还有一层薄薄的
        // 阴影"). Scale the reach by the sun's elevation so the layer can only
        // ever be a contact cue, and shorten the accepted depth gap with it.
        const sunH = sunW.y;
        const range = float(1.7).mul(sunH.mul(2.2).clamp(0.42, 1.0));
        // first-hit-wins early exit: the contribution 1−f·0.5 strictly
        // DECREASES with step index, so once any step hits, later steps can
        // never raise the max — identical output, and whole wavefronts skip
        // the remaining taps (contact hits are spatially coherent). hitF
        // sentinel 2 = no hit yet.
        const hitF = float(2).toVar();
        for (let s = 1; s <= SSCS_STEPS; s++) {
          // quadratic step distribution: dense near the surface
          const f = (s / SSCS_STEPS) ** 1.6;
          If(hitF.greaterThan(1.5), () => {
            const sampleV = viewPos.add(sunV.mul(range).mul(jit).mul(f));
            const uvS = getScreenPosition(sampleV, uProj);
            const inFrame = uvS.x
              .greaterThan(0.001)
              .and(uvS.x.lessThan(0.999))
              .and(uvS.y.greaterThan(0.001))
              .and(uvS.y.lessThan(0.999));
            const dS = texture(depthTex.value, uvS).x;
            const bufV = getViewPosition(uvS, dS, uProjInv);
            const dz = bufV.z.sub(sampleV.z); // >0: buffer closer to camera
            // P413: the accepted gap tracks the (sun-scaled) reach. A fixed
            // 1.4 m was several body widths of ground at a low sun, so a strip
            // of ordinary terrain ahead of the walk qualified as "occluded".
            const hit = dz.greaterThan(0.05).and(dz.lessThan(range.mul(0.8))).and(inFrame);
            If(hit, () => {
              hitF.assign(f);
            });
          });
        }
        const occl = hitF.lessThan(1.5).select(float(1).sub(hitF.mul(0.5)), float(0));
        // distance fade + floor. P413: 0.6 made the strip read as a second
        // cast shadow; a CONTACT cue belongs at ~0.35 of the direct term.
        const fade = smoothstep(240, 140, dist);
        result.assign(float(1).sub(occl.mul(0.35).mul(fade)));
      });
      return result;
    })();

    // aoFaded is null exactly when ablate.has('ao') (no merged-pass entry) —
    // preserving the old ablate semantics: AO ablation also drops contact
    const aoGained = aoFaded === null
      ? null
      : (mix(float(1), aoFaded, this.aoGain) as unknown as typeof aoFaded);
    const contactGained = mix(float(1), contactNode, this.sscsGain);
    const withAO =
      aoGained === null
        ? aerialNode
        : aerialNode.mul(aoGained).mul(ablate.has('contact') ? float(1) : contactGained);

    // --- screen-space bounce composite (layer renders in the merged pass) ------
    // Added back modulated by the receiver's chroma. Subtle by design: probes
    // carry the large-scale bounce; this adds the local green-on-trunk /
    // warm-on-rock bleed that probes are too coarse for. ?ablate=bounce.
    let withBounce = withAO;
    if (bounceTex !== null) {
      // receiver albedo proxy: scene color normalized by its own luminance
      const recLum = luminance(withAO.rgb).add(0.25);
      const recTint = withAO.rgb.div(recLum);
      withBounce = withAO.rgb.add(
        bounceTex.rgb.mul(recTint).mul(bounceTex.a).mul(0.16),
      ) as unknown as typeof withAO;
    }

    // --- TRAA ----------------------------------------------------------------------
    // TRAA's history reprojection consumed the velocity MRT, which is broken
    // here on BOTH ends (user bug "clouds lag the camera"; probe:
    // tools/probe-cloudlag.ts):
    //  - sky pixels rasterize no geometry → velocity = clear value 0 → under
    //    rotation, history blended clouds from the WRONG screen position at
    //    95% weight (sky-band diff 12.2% vs ablate=taa 0.2%);
    //  - geometry velocity is GARBAGE for everything positioned by custom
    //    positionNode shader displacement (terrain CDLOD morph, instanced
    //    veg, canopy shell — i.e. nearly every pixel): three's VelocityNode
    //    projects the raw undisplaced positionLocal, so the buffer reads
    //    |v|≈0.5-1 NDC with a STATIC camera (?skyveldbg=raw paints it) and
    //    TRAA rejected history (weight→1) on most geometry.
    // Fix: feed TRAA full analytic camera reprojection from each pixel's own
    // depth — exact for a static world INCLUDING translation parallax; the
    // far-plane limit covers sky (clouds at quasi-infinity) with no branch.
    // Object self-motion (wind sway, water) isn't captured and falls back to
    // variance clipping — same as before, but now with valid history.
    // Injected through the velocityNode.load() seam (TRAANode samples
    // velocity exactly once, at the closest-depth neighbor texel) and emitted
    // in VelocityNode's convention: ndcCur−ndcPrev in y-up NDC, which TRAA
    // maps to a uv delta via ×(0.5, −0.5). uv space is TOP-LEFT origin:
    // getViewPosition flips v internally (y.oneMinus,
    // PostProcessingUtils.js) so the forward projection must flip back,
    // exactly like three's getScreenPosition — without it the reprojection
    // is vertically MIRRORED (caught by ?skyveldbg: magenta zero-error
    // stripe on the mirror axis).
    const velReproject = (texel: NV2): NV2 => {
      // texel = uv*size, already carrying the +0.5 center. screenSize == the
      // full-res MRT/resolve dims in every pass that calls this
      // (velocityTex.size() on the MRT attachment returned 0 — NaN uvs).
      const uvv = texel.div(screenSize);
      const d = (depthTex.load(texel as unknown as Parameters<typeof depthTex.load>[0]) as unknown as NV4).x;
      const posV = getViewPosition(uvv, d, uProjInv);
      const posW = uCamWorld.mul(vec4(posV, 1)).xyz;
      const posVPrev = uPrevView.mul(vec4(posW, 1)).xyz;
      const clipPrev = uPrevProj.mul(vec4(posVPrev, 1));
      const uvPrevRaw = clipPrev.xy.div(clipPrev.w).mul(0.5).add(0.5);
      const uvPrev = vec2(uvPrevRaw.x, uvPrevRaw.y.oneMinus());
      return uvv.sub(uvPrev).mul(vec2(2, -2));
    };
    const velLoad = (texel: NV2): NV4 =>
      vec4(velReproject(texel), 0, 1) as unknown as NV4;
    const reprojectedVelocity = { load: velLoad } as unknown as typeof depthTex;
    const taaed = ablate.has('taa')
      ? (withBounce as unknown as ReturnType<typeof traa>)
      : traa(withBounce, depthTex, reprojectedVelocity, camera);

    // --- P346: screen-space torch shaft (terrafront SkySystem.torchBeam) ------
    // This is a PORT, not a re-derivation. terrafront's analytic cone shaft
    // (atmosphere.ts P181/P186/P188/P190/P192/P203/P206b) is copied expression
    // for expression; the only deviations are the two lines marked "LAAS:", and
    // both are forced by the chase camera sitting BEHIND the apex instead of at
    // it.
    //
    // What went wrong in P343-P345, so that it is not repeated:
    //   · P344 replaced terrafront's `ok = A > 1e-4` with a "complement" chord
    //     for the A < 0 case. A < 0 means the sight line runs INSIDE the cone's
    //     half-angle — exactly the case terrafront drops on purpose — and the
    //     complement turned it into a ~50 m chord.
    //   · P345 then made BOTH branches walk the axial slab [tA, tB] instead of
    //     the chord, "for continuity". The slab is the cone's whole axial extent
    //     while the chord through it is only a few metres, so most of the 8 taps
    //     landed OUTSIDE the cone. Each surviving tap painted its own thin slice
    //     of the cone: the "一叠圆片" in the report. Measured on the screenshot —
    //     6 vertical slivers at x = 544/613/689/771/862/975, width ~50 px,
    //     height 96 -> 403 px: one sliver per tap.
    //   · P344/P345 also integrated the axial falloff PER TAP instead of once at
    //     the chord midpoint, which is what gave each sliver its own brightness.
    //
    // The invariants that matter:
    //   · the chord a sight line cuts through the cone IS the scattered radiance
    //     to first order (rim -> 0, middle -> full diameter, shorter at both ends)
    //   · `rim` feathers the silhouette, because a grazing ray still crosses the
    //     far half of a truncated cone: the chord sits at its maximum right up to
    //     the outline and then steps to 0. `A` is that coordinate.
    //   · `drop` is sampled ONCE at the visible chord's midpoint — where the
    //     scattered energy visually comes from — with the SpotLight's own curve
    //     (1/d^decay × (1 − (d/cutoff)⁴)²), so the shaft dies where the pool dies.
    //
    // Placed AFTER TRAA on purpose: the term is a pure function of the view
    // ray, so feeding it through temporal history would only smear it. Added
    // before bloom/exposure so it is HDR light, not a screen-space overlay.
    const torchBeamNode = (rayDir: any, sceneDist: any) => {
      const axis = this.uTorchAxis;
      const tan2 = this.uTorchTan2;
      const tan = tan2.sqrt();
      const len = this.uTorchLen;
      const dRef = float(TORCH_BEAM_DECAY_REF);

      // Camera -> apex, split into the cone's axial / radial components.
      const co = uCamPos.sub(this.uTorchApex);
      const dv = dot(rayDir, axis);
      const cv = dot(co, axis);
      const dPerp2 = dot(rayDir, rayDir).sub(dv.mul(dv)).max(0);
      const cPerp2 = dot(co, co).sub(cv.mul(cv)).max(0);
      const cd = dot(co, rayDir).sub(cv.mul(dv));

      // |co + t·r|⟂² = tan²·(cv + t·dv)²  →  A t² + 2B t + C = 0
      const A = dPerp2.sub(tan2.mul(dv).mul(dv));
      const B = cd.sub(tan2.mul(cv).mul(dv));
      const C = cPerp2.sub(tan2.mul(cv).mul(cv));
      const disc = B.mul(B).sub(A.mul(C));
      const sq = disc.max(0).sqrt();

      // A -> 0 is the grazing case (sight line parallel to the cone surface).
      // Force the denominator off zero and discard the result below — a NaN
      // here punches a black hole in the frame.
      const den = A.abs().lessThan(1e-4).select(float(1e-4), A);
      const r0 = B.negate().sub(sq).div(den);
      const r1 = B.negate().add(sq).div(den);

      // Axial slab: s = cv + t·dv must land in [0, len]. When dv -> 0 the sight
      // line is PERPENDICULAR to the cone axis, so s stays at `cv` for the whole
      // ray: either inside the slab at every t or at none — a sentinel pair says
      // exactly that without a branch.
      const dvS = dv.abs().lessThan(1e-5).select(float(1e-5), dv);
      const perpAxis = dv.abs().lessThan(1e-5);
      const slabIn = cv.greaterThanEqual(0).and(cv.lessThanEqual(len));
      const s0 = cv.negate().div(dvS);
      const s1 = len.sub(cv).div(dvS);
      const lo = perpAxis.select(slabIn.select(float(-1e5), float(1e5)), s0.min(s1));
      const hi = perpAxis.select(slabIn.select(float(1e5), float(-1e5)), s0.max(s1));

      // The chord: root interval ∩ axial slab ∩ [0, sceneDist]. `sceneDist` is
      // what lets terrain, trunks and rocks occlude the shaft instead of the
      // cone slicing straight through them.
      const tLo = r0.min(r1).max(lo).max(0);
      const tHi = r0.max(r1).min(hi).min(sceneDist);
      const chord = tHi.sub(tLo).max(0);

      // A > 0 means the parabola opens up, so "inside the cone" is the root
      // interval. A <= 0 only happens when the sight line is within the beam's
      // own half-angle of its axis — the down-the-barrel view — where the
      // interval is unbounded and the chord is meaningless. Drop it there;
      // `delta` below is already heading to zero in that exact regime, and `rim`
      // feathers the step at A = 0.
      const ok = A.greaterThan(1e-4).and(disc.greaterThan(0));
      const chordV = ok.select(chord, float(0));

      // P188/P203: fade the SILHOUETTE. `A` is zero exactly where the sight line
      // runs along the cone surface: 1 deep inside, 0 on the outline, negative
      // outside. The chord alone cannot do this — a line grazing the cone still
      // crosses the far half of a truncated cone, so the chord sits at its
      // MAXIMUM right up to the rim and then steps to 0, and that step is the
      // hard straight edge. The feather is an ANGLE, so the threshold scales
      // with tan; a fixed one shrinks like 1/tan.
      const rim = smoothstep(float(0), tan.mul(2 * TORCH_RIM_ANGLE), A);

      // P192: the eye INSIDE the volume. From inside there is no silhouette at
      // all — you are bathed in it — so fade the whole term by how far the eye
      // sits outside the cone's wall, in metres.
      // LAAS: terrafront can write `sqrt(cPerp2) - tan·clamp(cv, 0, len)`
      // because a first-person eye always sits AHEAD of the apex (cv > 0). A
      // chase camera trails it (cv < 0), where that expression collapses the wall
      // radius to `sqrt(cPerp2)` ~ 0 and dims the whole shaft to 22 % on an
      // on-axis boom. Signed distance to the TRUNCATED CONE instead: behind the
      // apex it is the distance to the apex, past the tip the distance to the base
      // rim, in between the perpendicular distance to the wall. One scalar per
      // frame, so it cannot produce a seam.
      const insideAxial = cv.greaterThan(0).and(cv.lessThan(len));
      const wallIn = cPerp2.sqrt().sub(tan.mul(clamp(cv, float(0), len)));
      const wallBehind = co.length();
      const wallBeyond = cPerp2.add(cv.sub(len).mul(cv.sub(len))).max(0).sqrt();
      const camWall = insideAxial.select(
        wallIn,
        cv.lessThanEqual(0).select(wallBehind, wallBeyond),
      );
      const eyeOut = smoothstep(float(-0.30), float(0.70), camWall);

      // ---- P181b: walk the chord and let geometry CUT the shaft --------------
      // Depth-clipping the pixel is not enough: a trunk only stops the beam on
      // the pixels the trunk covers, so the cone keeps spreading BEHIND it. The
      // taps run over [tLo, tHi] — the CHORD, never the axial slab: the slab is
      // the cone's whole extent, and sampling it put most taps outside the cone,
      // one visible slice per tap (see the header note).
      // `occl` is a running mask: after the first tap that hits something the
      // rest of the chord contributes nothing on this sight line.
      const vis = float(0).toVar();
      If(chordV.greaterThan(0.02), () => {
        const seg = tHi.sub(tLo).div(TORCH_STEPS);
        const occl = float(1).toVar();
        for (let i = 0; i < TORCH_STEPS; i++) {
          const t = tLo.add(seg.mul(i + 0.5));
          const p = uCamPos.add(rayDir.mul(t));
          const pV = uView.mul(vec4(p, 1)).xyz;
          const uvS = getScreenPosition(pV, uProj);
          const onScreen = uvS.x.greaterThan(0).and(uvS.x.lessThan(1))
            .and(uvS.y.greaterThan(0)).and(uvS.y.lessThan(1));
          const uvC = clamp(uvS, 0, 1);
          const dS = texture(depthTex.value, uvC).x;
          const bufV = getViewPosition(uvC, dS, uProjInv);
          const w = seg.mul(0.6).max(TORCH_TAP_SOFT);
          // view-space z grows toward the camera, so "buffer closer than the tap
          // point" is a positive difference.
          const clear = float(1).sub(smoothstep(w.negate(), w, bufV.z.sub(pV.z)));
          // The first 60 cm of shaft is inside the wearer's own chest — and, in
          // LAAS, the avatar's back, since the apex sits on the chest surface and
          // everything behind it has s < 0. terrafront's axial test covers both;
          // no body-shaped mask is needed (P345's sphere union drew a bright arc
          // straight across the shaft).
          const pRel = p.sub(this.uTorchApex);
          const along = dot(pRel, axis);
          const v = along.lessThan(TORCH_SELF_BODY).select(
            float(1),
            onScreen.select(clear, float(1)),
          );
          // P185: radial profile matched to the SpotLight's penumbra — its lit
          // core only reaches half the geometric half-angle. The ramp starts at
          // 0.15 (not the spot's 0.5) so the shaft reads as scattered light
          // rather than a flat slab with a step at the edge.
          const radial = dot(pRel, pRel).sub(along.mul(along)).max(0).sqrt();
          const coneR = tan.mul(along).max(0.02);
          const ratio = clamp(radial.div(coneR), 0, 1);
          const core = float(1).sub(smoothstep(float(0.15), float(1), ratio));
          vis.addAssign(seg.mul(occl).mul(v).mul(core));
          occl.mulAssign(v);
        }
      });
      const visible = vis.min(chordV);

      // P190: the view-angle response. A shaft is visible only because the
      // medium scatters the beam SIDEWAYS into the eye; Henyey-Greenstein with
      // g = 0.62 puts the looking-down-your-own-beam case at ~0.38 of the
      // side-on case. cos(scatter) = dot(axis, -rayDir) = -dv.
      const g2 = float(TORCH_BEAM_G * TORCH_BEAM_G);
      const denom = g2.add(1).add(dv.mul(2 * TORCH_BEAM_G));
      const phase = g2.add(1).div(denom).pow(1.5).min(4);

      // P206b: gate on the angle PAST THE RIM. δ = acos(dv), θ = the live
      // half-angle; zero at δ ≤ θ+band, fully back at δ ≥ θ+far. In δ space the
      // ramp is monotonic — cos is decreasing, so gating in cos inverts it.
      // LAAS: this replaces the CPU gate in TerrafrontGame. That gate read ONE
      // angle per frame (the camera's own axis) on the theory that "every ray
      // that reaches the cone is already inside the half-angle" — false: the
      // chase camera is 3-5 m behind the apex, so rays crossing the shaft sit
      // well OUTSIDE it. Per pixel is both correct and what makes the fade
      // linear instead of a whole-frame snap.
      const delta = clamp(dv, float(-1), float(1)).acos();
      const thetaHalf = tan.atan();
      const axisView = smoothstep(
        thetaHalf.add(float(TORCH_AXIS_BAND)),
        thetaHalf.add(float(TORCH_AXIS_FAR)),
        delta,
      );
      const axisBlend = mix(float(1), axisView, this.uTorchAxisFade);

      // P186: the axial falloff MUST be the curve the SpotLight itself uses, or
      // the shaft keeps glowing exactly where the pool has already died. Sampled
      // ONCE, at the midpoint of the VISIBLE chord (not the geometric one) —
      // that is where the scattered energy visually comes from, and using the
      // visible length is what keeps a beam cut short by a trunk just as bright
      // at the cut as it was before.
      const sMid = clamp(cv.add(tLo.add(visible.mul(0.5)).mul(dv)), float(0), len);
      const invDist = dRef.div(sMid.max(0.25)).pow(float(TORCH_BEAM_DECAY));
      const cut = clamp(float(1).sub(sMid.div(len).pow(float(4))), 0, 1);
      const drop = invDist.mul(cut.mul(cut));

      // P203: cancel the chord's geometric growth (∝ tanθ) so opening the angle
      // slider changes the REACH, not the brightness.
      const angNorm = float(TORCH_BEAM_DESIGN_TAN).div(tan);

      return this.uTorchColor.mul(visible).mul(phase).mul(axisBlend)
        .mul(drop).mul(rim).mul(eyeOut).mul(angNorm);
    };

    // Inside a uniform branch so a torch that is off — the common case — costs
    // literally nothing. Wrapped in its own Fn because `If` needs a build
    // context: at graph level there is no current stack and `If` throws.
    const torchBeam = Fn((): NV3 => {
      const acc = vec3(0).toVar();
      If(this.uTorchGain.greaterThan(0), () => {
        const viewDirB = getViewPosition(screenUV, float(0.5), uProjInv).normalize();
        const dirB = uCamWorld.mul(vec4(viewDirB, 0)).xyz.normalize();
        const dB = depthTex.x;
        const skyB = dB.lessThanEqual(1e-7).or(dB.greaterThanEqual(0.9999999));
        const distB = getViewPosition(screenUV, dB, uProjInv).length();
        const sceneDistB = skyB.select(float(1e5), distB);
        acc.assign(torchBeamNode(dirB, sceneDistB).mul(this.uTorchGain));
      });
      return acc;
    })();

    // --- bloom -----------------------------------------------------------------------
    const taaedRgb = (taaed as unknown as NV4).rgb.add(torchBeam);
    const withBloom = ablate.has('bloom')
      ? taaedRgb
      : taaedRgb.add((bloom(taaed, 0.28, 0.45, 1.5) as unknown as NV4).rgb);

    // --- auto exposure (GPU-only feedback) ----------------------------------------------
    this.exposureBuf = instancedArray(2, 'float');
    const expInit = Fn(() => {
      this.exposureBuf.element(0).assign(1);
      this.exposureBuf.element(1).assign(1);
    })().compute(1);
    void renderer.computeAsync(expInit);

    const beautyForMeter = scenePass.getTextureNode('output');
    this.exposureKernel = Fn(() => {
      If(instanceIndex.greaterThanEqual(1), () => {
        Return();
      });
      const logSum = float(0).toVar();
      const N = 12;
      for (let gy = 0; gy < N; gy++) {
        for (let gx = 0; gx < N; gx++) {
          const u = (gx + 0.5) / N;
          const v = (gy + 0.5) / N;
          // center-weighted metering
          const w = 1 - 0.55 * Math.hypot(u - 0.5, (v - 0.5) * 0.9);
          const c = texture(beautyForMeter.value, vec2(u, v)).rgb;
          const lum = luminance(c).max(1e-4);
          logSum.addAssign(log2(lum).mul(w));
        }
      }
      let wTot = 0;
      for (let gy = 0; gy < N; gy++) {
        for (let gx = 0; gx < N; gx++) {
          wTot += 1 - 0.55 * Math.hypot((gx + 0.5) / N - 0.5, ((gy + 0.5) / N - 0.5) * 0.9);
        }
      }
      const avgLum = exp2(logSum.div(wTot));
      // key: auto-exposure normalizes the frame to mid-gray — the key sets
      // WHICH gray. 0.125 floated forest scenes into a washy high-key; 0.1
      // keeps deep canopy darks so the sun reads (user: "washed out").
      // Gain cap 4 (was 7): a fully canopy-shadowed interior must STAY a
      // dark frame (scene1 value structure: dark frame → lit mid → bright
      // bg) — at ×7 the meter dragged it to pastel mid-gray and noon
      // interiors read overcast.
      // P306: SOFT ceiling. The hard `min(raw, cap)` prints a kink the moment
      // the metered target crosses the cap, and at dusk the two sit within a
      // stop of each other for minutes: the meter chases the darkening frame up
      // to the ceiling, tips over it, is cut back, tips over again — the frame
      // pulses (measured: ground p50 42 → 60 → 28 while the probe-GI field and
      // the dome both fell monotonically). Polynomial smooth-min (k = 0.35·cap)
      // is identical to the hard clamp outside the band, so the daylight and
      // night calibrations are untouched, and continuous in value AND slope
      // where the two meet.
      const raw = (this.exposureKey as unknown as NF).div(avgLum);
      const cap = this.exposureCap as unknown as NF;
      // 1e-4 floor: softK = 0 (the panel's "hard clamp" end) must not divide by 0
      const k = cap.mul(this.exposureSoftK as unknown as NF).max(1e-4);
      const h = clamp(float(0.5).add(cap.sub(raw).mul(0.5).div(k)), 0, 1);
      const shaped = clamp(
        mix(cap, raw, h).sub(k.mul(h).mul(float(1).sub(h))),
        this.exposureMin as unknown as NF,
        cap,
      );
      const target = shaped.mul(this.exposureComp as unknown as NF);
      const prev = this.exposureBuf.element(0);
      this.exposureBuf.element(0).assign(
        mix(prev, target, this.exposureAdapt as unknown as NF),
      );
    })().compute(1);
    this.exposureKernel.setName('autoExposure');

    // --- grade ------------------------------------------------------------------------------
    const uWB = runiform(this.grade.whiteBalance);
    const uShadowTint = runiform(this.grade.shadowTint);
    const uHighlightTint = runiform(this.grade.highlightTint);
    const uShadowAmt = runiform(0.3);
    const uHighlightAmt = runiform(0.2);
    const uSat = runiform(1.0);
    const uContrast = runiform(1.03);
    // P279: grain used to be a literal in the shader; now panel-driven.
    const uGrain = runiform(this.grainAmount);
    this.uniformsRefresh = (): void => {
      uShadowAmt.value = this.grade.shadowAmt;
      uHighlightAmt.value = this.grade.highlightAmt;
      uSat.value = this.grade.saturation;
      uContrast.value = this.grade.contrast;
      uGrain.value = this.grainAmount;
    };

    const graded = Fn((): NV3 => {
      let c: NV3 = withBloom.mul(this.exposureBuf.element(0));
      c = c.mul(vec3(uWB));
      const lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
      const shadowMask = smoothstep(0.45, 0.08, lum).mul(float(uShadowAmt));
      c = mix(c, c.mul(vec3(uShadowTint)), shadowMask);
      const hiMask = smoothstep(0.35, 0.95, lum).mul(float(uHighlightAmt));
      c = mix(c, c.mul(vec3(uHighlightTint)), hiMask);
      // saturation + gentle contrast around mid-gray
      c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, float(uSat));
      // P272 (the bug behind the dusk "black ribbon"): the saturation lift
      // drives a channel of the MOST SATURATED pixels a hair below zero — that
      // is exactly the sun's horizon glow, the brightest part of the frame.
      // pow() of a non-positive base is undefined in WGSL; here it produced
      // NaN, and the tonemapper prints NaN as pure black, so a black lens was
      // painted over the brightest region of the sky. Radiance cannot be
      // negative, so clamp the HDR signal before the contrast curve.
      c = c.max(0);
      c = c.div(0.18).pow(vec3(float(uContrast))).mul(0.18);
      // restrained vignette + static grain (freeze-deterministic)
      const v = screenUV.sub(0.5);
      const vig = float(1).sub(dot(v, v).mul(0.42));
      const grain = hash12(screenUV.mul(vec2(1923.7, 1671.3))).sub(0.5).mul(float(uGrain));
      return c.mul(vig).add(grain);
    })();

    // ?skyveldbg=err|raw|ana — TRAA velocity diagnostics over far geometry
    // (>1.5 km): `ana` paints the analytic camera reprojection (static
    // camera ⇒ black; this is what TRAA consumes), `raw` paints the velocity
    // MRT (broken for positionNode-displaced geometry — reads saturated even
    // static), `err` their difference. R = x ×20, G = y ×20, B = mask.
    const skyVelDbgView =
      skyveldbg && velocityTex
        ? Fn((): NV3 => {
            const texel = screenUV.mul(screenSize);
            const raw = (velocityTex.load(texel as unknown as Parameters<typeof velocityTex.load>[0]) as unknown as NV4).xy;
            const d = (depthTex.load(texel as unknown as Parameters<typeof depthTex.load>[0]) as unknown as NV4).x;
            const isSky = d.lessThanEqual(1e-7).or(d.greaterThanEqual(0.9999999));
            const dist = getViewPosition(screenUV, d, uProjInv).length();
            const farGeo = isSky.not().and(dist.greaterThan(1500));
            const ana = velReproject(texel);
            const mode = q.get('skyveldbg');
            const v = mode === 'raw' ? raw : mode === 'ana' ? ana : ana.sub(raw);
            const err = v.abs().mul(20);
            const mask = farGeo.select(float(1), float(0));
            return vec3(err.x.mul(mask), err.y.mul(mask), mask);
          })()
        : null;

    this.post = new RenderPipeline(renderer);
    // P278c: opaque boundary card — composited on the FINISHED frame (after
    // TRAA, bloom, exposure and grade), so nothing downstream can leak detail
    // back in. Colour is sampled from the same horizon-lifted sky LUT as the
    // in-scene mist, so the transition into it is seamless.
    const gradedWithEdge = Fn((): NV3 => {
      const viewDirV = getViewPosition(screenUV, float(0.5), uProjInv).normalize();
      const dirEdge = uCamWorld.mul(vec4(viewDirV, 0)).xyz.normalize();
      return mix(graded, atmosphere.edgeFogColor(dirEdge), clamp(uEdgeSolid, 0, 1));
    })();
    // chain bisect: 9 = constant at pipeline output, 8 = aerial only (no
    // AO/TRAA/bloom/exposure/grade), default = full chain
    this.post.outputNode =
      skyVelDbgView !== null ? skyVelDbgView
      : cloudview === '9' ? vec3(1, 0, 0)
      : cloudview !== null && cloudview !== '' ? aerialNode
      : gradedWithEdge;

    this.setTimeOfDay(tod);
  }

  private uniformsRefresh: () => void = () => undefined;
  private syncCamera: () => void = () => undefined;
  // ?lockexp=1 — freeze auto-exposure at its boot value: motion probes diff
  // frames across runs and the meter's adaptation transient otherwise
  // dominates the signal (probe-cloudlag pitch runs)
  private lockExposure = new URLSearchParams(window.location.search).get('lockexp') === '1';

  setTimeOfDay(tod: number): void {
    // QA panel locks the grade while it tunes; the clock still advances.
    if (!this.gradeLocked) this.grade.apply(gradeParamsAt(tod));
    this.uniformsRefresh();
  }

  /** QA: hold the current grade values when the server clock rebakes the sky. */
  gradeLocked = false;

  /**
   * Push the current `grade` values into the shader uniforms after a live edit.
   * `whiteBalance`/`shadowTint`/`highlightTint` are direct Vector3 references and
   * need no refresh; the four scalars do.
   */
  refreshGrade(): void {
    this.uniformsRefresh();
  }

  /** call once per frame after render — updates exposure feedback */
  meter(renderer: Renderer): void {
    if (this.lockExposure) return;
    renderer.compute(this.exposureKernel);
  }

  render(): void {
    this.syncCamera(); // after ALL updateFns — camera pose is final for this frame
    this.post.render();
  }
}

