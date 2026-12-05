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
  exp,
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
import { PLAY_RADIUS } from '../shared/terrain.js';

/**
 * P268 boundary mist. The playable area is a disc of PLAY_RADIUS; the last
 * EDGE_FOG_BAND metres before it fade a dense mist in, so the hard stop reads
 * as "I can't see any further" instead of "I hit an invisible wall".
 *
 * The strength ramp is CUBIC (t³): the first half of the band is nearly clear,
 * the last 60 m does most of the work — the fog closes fast right where the
 * clamp starts pushing back, and never reaches the interior.
 */
const EDGE_FOG_BAND = 150;
/**
 * P278d: full strength lands at PLAY_RADIUS − 25, not at the clamp itself.
 * Measured with the walk probe: the body is usually stopped by slope/obstacle
 * at r ≈ 457, and with the ramp ending on 460 the strongest reachable reading
 * was 0.92 — i.e. a 16 % see-through screen right where the player is stuck.
 * Ending 25 m short makes the wall of fog arrive BEFORE the wall, with margin
 * in every direction.
 */
const EDGE_FOG_FULL_INSET = 25;
/**
 * P278b: optical depth alone can never be a true white-out — the chase camera
 * sits ~4 m behind the character, and even at edge = 1 that reads 81 %, so the
 * player still sees their own body inside the mist. The last stretch of the
 * ramp (edge 0.84 → 1, the final ~8 m before the clamp) is lifted to solid 1.0
 * so "full strength" means literally fog colour and nothing else.
 */
const EDGE_FOG_SOLID0 = 0.7;

/**
 * P343 — screen-space torch shaft. All four constants are ported VERBATIM from
 * terrafront's `SkySystem.torchBeam` (P181/P186/P188/P190/P192/P203); they are
 * calibrated against that implementation, not re-derived here.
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
/** P345: how far PAST the first surface the chord is allowed to run, in metres.
 *  Cutting it exactly at `sceneDist` put a razor edge wherever the depth buffer
 *  jumps (a trunk's edge, a ridge crest): the chord length stepped and the shaft
 *  ended on a straight line. Running past it and fading the taps across this
 *  window turns that cut into a penumbra. */
const TORCH_SURFACE_FADE = 1.2;
/** Minimum half-width of a depth tap's in/out ramp, in metres. It used to be
 *  `max(seg·0.6, 0.2)`, which collapses to 0.2 m as soon as the chord is short
 *  (i.e. right against a surface) — that is where the hard edge lived. */
const TORCH_TAP_SOFT = 1.0;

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
   * Horizontal radius of the BODY, not the camera. The chase camera sits up to
   * ~5 m behind the shoulder anchor, so keying the boundary mist off
   * `camera.position` makes the same full-strength spot read 0.86 when looking
   * outward and 1.0 when looking inward — the player could stand in the wall of
   * fog and see the map. TerrafrontGame writes `hypot(me.x, me.z)` here every
   * frame; 0 means "no body" (debug scenes) and falls back to the camera.
   */
  focusRadius = 0;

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
  ): void {
    this.uTorchApex.value.set(ax, ay, az);
    this.uTorchAxis.value.set(dx, dy, dz);
    this.uTorchTan2.value = tanHalfAngle * tanHalfAngle;
    this.uTorchLen.value = length;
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
      const camR = this.focusRadius > 0
        ? this.focusRadius
        : Math.hypot(camera.position.x, camera.position.z);
      // Full strength lands EDGE_FOG_FULL_INSET metres inside the clamp — see
      // that constant: the body usually stops on slope short of the clamp, and
      // the fog has to be total there or the "wall" reads as translucent.
      const e0 = Math.min(
        1,
        Math.max(
          0,
          (camR - (PLAY_RADIUS - EDGE_FOG_BAND)) /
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
      // Same smoothstep, on the CPU, for the opaque end-card (see uEdgeSolid).
      const st = Math.min(1, Math.max(0, (edge - EDGE_FOG_SOLID0) / (1 - EDGE_FOG_SOLID0)));
      uEdgeSolid.value = st * st * (3 - 2 * st);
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
        const range = float(1.7);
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
            const hit = dz.greaterThan(0.05).and(dz.lessThan(1.4)).and(inFrame);
            If(hit, () => {
              hitF.assign(f);
            });
          });
        }
        const occl = hitF.lessThan(1.5).select(float(1).sub(hitF.mul(0.5)), float(0));
        // distance fade + floor
        const fade = smoothstep(240, 140, dist);
        result.assign(float(1).sub(occl.mul(0.6).mul(fade)));
      });
      return result;
    })();

    // aoFaded is null exactly when ablate.has('ao') (no merged-pass entry) —
    // preserving the old ablate semantics: AO ablation also drops contact
    const withAO =
      aoFaded === null
        ? aerialNode
        : aerialNode.mul(aoFaded).mul(ablate.has('contact') ? float(1) : contactNode);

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

    // --- P343: screen-space torch shaft --------------------------------------
    // Ported from terrafront's SkySystem.torchBeam (P181/P186/P188/P190/P192/
    // P203). A cone MESH cannot be placed correctly from inside the mesh: its
    // length and footprint need a SECOND approximation of "where does this
    // light land", and that approximation drifts from the SpotLight the player
    // is looking at — the "光柱和光斑对不上" report. Here the shaft IS the spot's
    // cone (apex, axis, half-angle and throw come off the same rig), resolved
    // analytically against the depth buffer:
    //   · quadratic in t for the radial boundary |p|⟂² = tan²·(p·a)²
    //   · axial slab s = p·a ∈ [0, len], which also kills the back half of the
    //     infinite double cone
    //   · clip at the scene distance, then 5 depth taps truncate the shaft
    //     BEHIND a trunk/rock — a per-pixel clip alone lets the cone keep
    //     spreading on the pixels the occluder does not cover, which is the
    //     "光柱穿过树" look
    // The chord a sight line cuts through the cone is the scattered radiance,
    // to first order: a ray skimming the rim crosses nothing, one cutting the
    // middle crosses the full diameter, and it shortens by itself toward apex
    // and tip. That replaces the mesh's rim feather, near fade and length hacks.
    //
    // Placed AFTER TRAA on purpose: the term is a pure function of the view
    // ray, so feeding it through temporal history would only smear the shaft as
    // the camera moves. It is added before bloom/exposure so it is HDR light,
    // not a screen-space overlay.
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
      // line is PERPENDICULAR to the axis, so s stays at cv for the whole ray:
      // either inside the slab at every t or at none — a sentinel pair says
      // exactly that without a branch.
      const dvS = dv.abs().lessThan(1e-5).select(float(1e-5), dv);
      const perpAxis = dv.abs().lessThan(1e-5);
      const slabIn = cv.greaterThanEqual(0).and(cv.lessThanEqual(len));
      const s0 = cv.negate().div(dvS);
      const s1 = len.sub(cv).div(dvS);
      const lo = perpAxis.select(slabIn.select(float(-1e5), float(1e5)), s0.min(s1));
      const hi = perpAxis.select(slabIn.select(float(1e5), float(-1e5)), s0.max(s1));

      // A > 0: the sight line crosses the cone transversally, so "inside" is
      // the root interval. A < 0: the line runs closer to the axis than the
      // half-angle. terrafront dropped that case outright ("you are bathed in
      // it, there is no silhouette") — true for a FIRST-person camera sitting
      // at the apex. LAAS is third person and the torch converges on the
      // crosshair, so the sight line is ALWAYS inside the cone's half-angle:
      // dropping A < 0 would delete the only case that exists here.
      //
      // P344: ONE expression for both signs of A.
      //   A > 0 → the inside set is the root interval [r0, r1]
      //   A < 0 → it is the COMPLEMENT of that interval inside the slab
      // P343 took the root interval unconditionally (with a `degenerate` patch
      // for disc ≤ 0). With a chase camera A is negative almost everywhere, so
      // that returned the sliver between the two surface crossings — a couple of
      // metres around the apex — instead of the 17 m of shaft actually inside
      // the cone. The result was a dark core, a bright ring and a hard edge
      // wherever `disc` changed sign: the "光柱轮廓有点怪" wedge.
      // overlap is the length of [r0, r1] ∩ [tA, tB]; when disc ≤ 0 the two
      // roots collapse to a point, which gives 0 for A > 0 (line never enters)
      // and slabLen for A < 0 (line never leaves) — both correct, no branch.
      const tA = lo.max(0);
      // P345: `min(sceneDist)` was a hard clamp, so the chord STEPPED wherever
      // the depth buffer jumps — a trunk's edge or a ridge crest cut the shaft
      // on a straight line (1 px, ×1.4 brightness: the "硬边裁切"). Let it run
      // a metre past the surface; the taps fade out across that metre instead.
      const tB = hi.min(sceneDist.add(TORCH_SURFACE_FADE));
      const slabLen = tB.sub(tA).max(0);
      const oLo = r0.min(r1).max(tA).min(tB);
      const oHi = r0.max(r1).max(tA).min(tB);
      const overlap = oHi.sub(oLo).max(0);
      const chordV = A.greaterThan(0).select(overlap, slabLen.sub(overlap));

      // The chord is walked between these two: the inside interval for A > 0,
      // the whole slab for A < 0 (where the excluded hole sits at the apex,
      // inside the wearer's own body, and is masked out anyway).
      // P345: BOTH branches walk the same interval — the axial slab [tA, tB].
      // Sampling [oLo, oHi] when A > 0 and [tA, tB] when A < 0 put the eight taps
      // in two different places, so `vis` (the accumulated in-scatter) stepped
      // across A = 0 even though `chordV` was continuous there: a thin bright
      // crescent drawn exactly on the cone's own silhouette. Taps outside the
      // cone are already killed by `core`, so walking the slab costs nothing but
      // a little resolution and buys continuity.
      const tLo = tA;
      const tHi = tB;

      // The eye INSIDE the volume: standing in the beam and looking back at the
      // lens punches a black disc with a bright rim (an iris). From inside there
      // is no silhouette at all — you are bathed in it — so fade the whole term
      // by how far the eye sits OUTSIDE the cone's wall, in metres.
      //
      // P343 port note: terrafront is first-person, so its camera always sits
      // AHEAD of the apex (cv > 0) and `clamp(cv, 0, len)` was enough. LAAS runs
      // a chase camera 3-5 m BEHIND the character: cv is negative there, the
      // clamp collapses the wall radius to zero, and the whole shaft read as
      // "eye inside the cone" → multiplied by 0 → invisible. Outside the axial
      // slab the honest distance to the volume is to the apex (behind) or the
      // rim of the base (beyond the tip), both positive.
      const insideAxial = cv.greaterThan(0).and(cv.lessThan(len));
      const camWall = insideAxial.select(
        cPerp2.sqrt().sub(tan.mul(cv)),
        co.length().max(0.001),
      );
      const eyeOut = smoothstep(float(-0.30), float(0.70), camWall);

      // Walk the chord and let GEOMETRY cut the shaft. `occl` is a running
      // mask: after the first tap that hits something the rest of the chord
      // contributes nothing on this sight line.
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
          // P345: a FIXED minimum ramp, not `seg·0.6`. `seg` shrinks with the
          // chord, so the ramp tightened to 0.2 m exactly where the chord is
          // clipped short — against a surface — and the beam's own shadow edge
          // went razor sharp.
          const w = seg.mul(0.6).max(TORCH_TAP_SOFT);
          // view-space z grows toward the camera, so "buffer closer than the
          // tap point" is a positive difference.
          const clear = float(1).sub(smoothstep(w.negate(), w, bufV.z.sub(pV.z)));
          // P343c: the WEARER'S OWN BODY must never occlude its beam. terrafront
          // masked only the first 0.6 m of shaft ("inside the chest") because
          // its camera IS the eye. LAAS looks through the player's avatar from
          // a chase boom, so the taps that leave the apex project straight onto
          // the character's back in the depth buffer — every one of them read
          // "occluded" and the shaft measured as pure zero.
          //
          // P345: that mask used to be a HARD `length < 1.0` sphere, and its
          // shell drew a bright arc straight across the shaft — a sphere is
          // exactly the wrong shape to hide a body behind. Ramp it over 0.9 m
          // instead, and union it with the depth test (`max`) so the switch from
          // "body" to "world" is a gradient.
          const pRel = p.sub(this.uTorchApex);
          const selfMask = float(1).sub(smoothstep(float(0.9), float(1.8), pRel.length()));
          const v = onScreen.select(clear, float(1)).max(selfMask);
          // Radial profile matched to the SpotLight's penumbra: brightest on
          // axis, thinning outward. Ramp starts at 0.15 (not the spot's 0.5) so
          // the shaft reads as scattered light rather than a flat slab.
          const along = dot(pRel, axis);
          const radial = dot(pRel, pRel).sub(along.mul(along)).max(0).sqrt();
          const coneR = tan.mul(along).max(0.02);
          const ratio = clamp(radial.div(coneR), 0, 1);
          const core = float(1).sub(smoothstep(float(0.15), float(1), ratio));
          // P344: axial falloff PER TAP, not once at the chord's midpoint.
          //   1 / d^decay × (1 − (d / cutoff)^4)²  — the SpotLight's own curve.
          // A single midpoint sample made the far end of the beam brighter than
          // the muzzle: a sight line that runs the WHOLE length carries a 37 m
          // chord, and one midpoint weight cannot undo that, so the tip drew a
          // bright disc ("a moon stuck on the end of the beam"). Integrating the
          // falloff along the chord is also what the physics says — each tap is
          // its own scattering volume, and the near ones win by 1/d^1.6.
          const sTap = clamp(along, 0, len);
          const invD = dRef.div(sTap.max(0.25)).pow(TORCH_BEAM_DECAY);
          const cutT = clamp(float(1).sub(sTap.div(len).pow(4)), 0, 1);
          vis.addAssign(seg.mul(occl).mul(v).mul(core).mul(invD).mul(cutT.mul(cutT)));
          occl.mulAssign(v);
        }
      });
      const visible = vis.min(chordV);

      // View-angle response. A shaft is only visible because the medium
      // scatters it SIDEWAYS into the eye: Henyey-Greenstein puts the
      // looking-down-your-own-beam case at ~0.38 of the side-on case.
      // cos(scatter) = dot(axis, -rayDir) = -dv.
      //
      // The coaxial case itself is handled a frame earlier, on the CPU: see the
      // camera-vs-axis gate in TerrafrontGame. terrafront gates per PIXEL on
      // δ = angle(rayDir, axis); that works for a first-person eye sitting on
      // the axis, but here the camera trails the apex, so every ray that reaches
      // the cone is inside the cone's own angular width (13.5° at 17 m of
      // throw) and a per-pixel gate would be a permanent black.
      const g2 = float(TORCH_BEAM_G * TORCH_BEAM_G);
      const denom = g2.add(1).add(dv.mul(2 * TORCH_BEAM_G));
      const phase = g2.add(1).div(denom).pow(1.5).min(4);

      // Cancel the chord's geometric growth (∝ tanθ) so opening the angle
      // slider changes the reach, not the brightness.
      const angNorm = float(TORCH_BEAM_DESIGN_TAN).div(tan);

      return this.uTorchColor.mul(visible).mul(phase)
        .mul(eyeOut).mul(angNorm);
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

