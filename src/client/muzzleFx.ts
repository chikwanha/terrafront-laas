/**
 * Muzzle flash: a two-part burst seated on the barrel crown.
 *
 * SHAPE. A real rifle flash (high-speed footage) is a white-hot star of gas
 * petals at the crown plus a forward jet that fades from white through orange
 * to nothing inside roughly half a metre. Both parts here are additive cards:
 *  - `star` — a camera-facing card at the crown shaded by two overlapping
 *    petal envelopes (a 5-lobe and a 7-lobe cosine, offset phases) so the
 *    burst is irregular instead of a flower stencil. The core runs to HDR
 *    white so bloom grabs it; the rim cools to the compound orange.
 *  - `cone` — a card laid along the barrel axis (like the tracer streak's
 *    cylindrical billboard) rolled every frame so its face picks up the
 *    camera. Widest at the muzzle, tapered to a point at the tip, white at
 *    the base and deep orange at the tail.
 *
 * The old flash was a dim sphere at the muzzle: no structure, no direction,
 * no light on the ground. This module owns all three.
 *
 * LIFETIME is JS-driven (scale envelope), not a shader uniform: the two
 * materials are shared across every Avatar, and avatars fire at different
 * times — a shared life uniform would sync them. Scale-to-zero reads as a
 * gutter-out under additive blending and costs no per-instance state.
 *
 * LIGHT. One PointLight, and only on the local player's avatar: every
 * standard-lit material pays a per-pixel iteration per light, and eight
 * remote shooters each carrying a lamp would tax the whole meadow. Remote
 * flashes still read — bloom and the star card carry them — they just do
 * not cast. The lamp is scaled by the same daylight-drowning curve as the
 * tracer lamp (`MuzzleFx.darkness`, driven from main.ts): fire is never
 * switched off by the sun, only drowned — midday keeps a faint pool the
 * bright ground hides, night owns the scene. Parked at zero intensity
 * between shots so the light count never changes and no material rebuilds
 * mid-firefight.
 */
import {
  AdditiveBlending,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Quaternion,
  Vector3,
} from 'three/webgpu';
import { abs, atan, clamp, cos, float, length, max, mix, pow, sin, time, uv, vec3 } from 'three/tsl';
import { registerLight } from './lightRegistry.js';

/** Burst lifetime, seconds. A real flash burns out in 30-60 ms; 75 ms keeps
 *  it legible at a 60 Hz frame budget without turning into a torch. */
const FLASH_LIFE = 0.075;
/** Star card diameter at full strength, metres. The crown of an MK14 is
 *  ~2 cm across; the flash is the gas cloud, not the gun part. */
const STAR_SIZE = 0.5;
/** Forward jet dimensions, metres. Half a metre of flame reads as violence
 *  without swallowing the screen at third-person camera distances. */
const CONE_LENGTH = 0.55;
const CONE_WIDTH = 0.17;
/** Peak lamp output. Brief (75 ms) but bright: at full night it should paint
 *  the shooter's forearms and a patch of ground, like the reference footage.
 *  45 → 140 (P300): the lamp is gated by `darkness²`, which is only 0.31 at
 *  sunset, so the old peak arrived as ~14 cd and the ground barely changed.
 *  Range 16 → 22 m so the pool reaches the foreground instead of stopping at
 *  the shooter's boots. */
const FLASH_CANDELA = 140;
const FLASH_RADIUS = 22;
/** Whiter than the tracer's lamp: gas flash, not burning compound. */
const FLASH_COLOR = 0xffd9a6;

/** Shared `?tracerlight=0..3` gain with the tracer lamp — one URL switch
 *  A/Bs every combat lighting at once. */
const lightGain = (() => {
  const q = new URLSearchParams(location.search).get('tracerlight');
  if (q === null) return 1;
  const v = Number.parseFloat(q);
  return Number.isFinite(v) ? Math.max(0, Math.min(3, v)) : 1;
})();

/**
 * Crown star. `atan(p.y, p.x)` builds the petal envelopes in polar space; the
 * slow `time` drift means every shot samples a different phase, so no two
 * bursts are the same flower. High-frequency flicker (~27 Hz) is the gas
 * turbulence the eye expects from 60 ms of burning powder.
 */
function makeStarMaterial(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  const p = uv().sub(0.5).mul(2);
  const r = length(p);
  const a = atan(p.y, p.x);
  // Two petal sets at incommensurate frequencies and offsets: the union is
  // an irregular star, not a stencil. Each shot lands on a new phase.
  const lobeA = pow(max(cos(a.mul(2.5).add(time.mul(2.7))), float(0)), float(7));
  const lobeB = pow(max(cos(a.mul(3.5).sub(time.mul(3.9)).add(float(1.3))), float(0)), float(11)).mul(0.85);
  const envelope = mix(float(0.4), float(1.0), max(lobeA, lobeB));
  const body = clamp(envelope.sub(r.div(max(envelope, float(1e-3)))), 0, 1);
  const core = pow(body, float(3.2));
  const flicker = sin(time.mul(170).add(a.mul(5))).mul(0.14).add(0.86);
  mat.colorNode = mix(
    vec3(1.0, 0.47, 0.13).mul(4.5),
    vec3(1.0, 0.93, 0.8).mul(24),
    core,
  );
  mat.opacityNode = pow(body, float(1.35)).mul(flicker);
  return mat;
}

/**
 * Forward jet. `along` = uv.y runs muzzle -> tip; the width envelope is the
 * cone taper, the axial heat falls off fast, and the base centre runs to HDR
 * white where the gas is densest. The flicker travels along the jet (~27 Hz,
 * phase by station) so the flame ripples instead of pulsing as one block.
 */
function makeConeMaterial(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  const along = uv().y;
  const across = uv().x.mul(2).sub(1);
  const taper = pow(float(1).sub(along), float(0.7));
  const radial = clamp(float(1).sub(abs(across).div(max(taper, float(1e-3)))), 0, 1);
  const heat = float(1).sub(along);
  const whiteout = clamp(pow(heat, float(3)).mul(pow(radial, float(1.5))), 0, 1);
  const flicker = sin(time.mul(230).add(along.mul(40))).mul(0.18).add(0.82);
  mat.colorNode = mix(
    vec3(1.0, 0.38, 0.1).mul(3.2),
    vec3(1.0, 0.88, 0.66).mul(22),
    whiteout,
  );
  mat.opacityNode = pow(radial, float(1.7)).mul(pow(heat, float(0.8))).mul(flicker);
  return mat;
}

const starMat = makeStarMaterial();
const coneMat = makeConeMaterial();

/** Cone card laid along the barrel: PlaneGeometry's +Y (uv.y = 1, the jet
 *  tip) maps to -Z, which is the barrel direction in the fx frame. */
const coneGeo = new PlaneGeometry(1, 1);
coneGeo.rotateX(-Math.PI / 2);
const quadGeo = new PlaneGeometry(1, 1);

const Z_AXIS = new Vector3(0, 0, 1);

export class MuzzleFx {
  /** Set once from main. Needed to roll the cone card onto the camera and to
   *  billboard the star; null degrades to a fixed roll (flash still fires). */
  static camera: PerspectiveCamera | null = null;
  /** Daylight drowning, 1 = full night, 0.12 = midday — fire is never OFF,
   *  only hidden by the sun. main.ts drives it on the same curve as the
   *  tracer lamp; the value is squared in update(). */
  static darkness = 0;
  static readonly lightGain = lightGain;

  /** Child of the shooter's Avatar group; the player re-seats it on the crown
   *  marker every frame (position + barrel-aligned quaternion) and calls
   *  update() with the frame dt. */
  readonly group = new Group();

  private readonly cone: Mesh;
  private readonly star: Mesh;
  private readonly light: PointLight | null = null;
  private life = 0;
  private strength = 1;
  /** Per-shot in-plane twist for the star, so bursts vary even mid-burst. */
  private readonly twist = new Quaternion();
  private readonly qWorld = new Quaternion();
  private readonly view = new Vector3();
  private readonly at = new Vector3();

  constructor(withLight = false) {
    this.cone = new Mesh(coneGeo, coneMat);
    this.cone.visible = false;
    this.cone.frustumCulled = false;
    // Base at the frame origin, jet reaching forward along -Z.
    this.cone.position.set(0, 0, -CONE_LENGTH / 2);
    this.group.add(this.cone);
    this.star = new Mesh(quadGeo, starMat);
    this.star.visible = false;
    this.star.frustumCulled = false;
    this.star.position.set(0, 0, -0.04);
    this.group.add(this.star);
    if (withLight && MuzzleFx.lightGain > 0) {
      this.light = new PointLight(FLASH_COLOR, 0, FLASH_RADIUS, 2);
      this.light.castShadow = false;
      this.light.position.set(0, 0, -0.15);
      this.group.add(this.light);
      // P208: soldiers shade from the light registry — this flash must be in
      // it or muzzle fire stops lighting avatars.
      registerLight(this.light);
    }
  }

  /** A round left the bore. Cheap enough to call per shot; the envelope and
   *  the per-shot randomisation are re-rolled every time. */
  fire() {
    this.life = FLASH_LIFE;
    this.strength = 0.82 + Math.random() * 0.36;
    this.twist.setFromAxisAngle(Z_AXIS, Math.random() * Math.PI * 2);
    this.cone.visible = true;
    this.star.visible = true;
  }

  /** Advance the burst. Called from Avatar's per-frame pose sync, after the
   *  frame's transform has been written, so the billboards read the muzzle
   *  position the animation actually produced this frame. */
  update(dt: number) {
    if (this.life <= 0) return;
    this.life -= dt;
    if (this.life <= 0) {
      this.cone.visible = false;
      this.star.visible = false;
      if (this.light) this.light.intensity = 0;
      return;
    }
    const k = 1 - this.life / FLASH_LIFE;
    const env = Math.pow(1 - k, 1.5);
    // Gas expands inside the first fifth of the burst, then the whole thing
    // gutters out with `env`. Scale-carried, because the materials are shared.
    const swell = 0.8 + 0.55 * Math.min(1, k * 5);
    const s = this.strength * swell * env;
    const cam = MuzzleFx.camera;
    if (cam) {
      // Camera direction in the fx frame (frame -> world -> invert). The cone
      // rolls about the barrel axis so its face, not its edge, meets the eye;
      // the star is a full look-at billboard plus the per-shot twist.
      this.group.getWorldQuaternion(this.qWorld).invert();
      this.group.getWorldPosition(this.at);
      this.view.subVectors(cam.position, this.at).normalize().applyQuaternion(this.qWorld);
      this.cone.rotation.set(0, 0, Math.atan2(this.view.y, this.view.x) - Math.PI / 2);
      this.star.quaternion.setFromUnitVectors(Z_AXIS, this.view).multiply(this.twist);
    }
    this.cone.scale.set(CONE_WIDTH * s, 1, CONE_LENGTH * (0.8 + 0.35 * s));
    const ss = STAR_SIZE * s;
    this.star.scale.set(ss, ss, 1);
    if (this.light) {
      const gate = MuzzleFx.darkness * MuzzleFx.darkness;
      this.light.intensity = MuzzleFx.lightGain * FLASH_CANDELA * env * env * gate;
    }
  }
}
