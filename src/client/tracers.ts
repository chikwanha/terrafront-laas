/**
 * Projectile visuals: a round in flight, plus the spark where it stops.
 *
 * The server never streams bullet positions. Each launch event carries origin,
 * direction and speed, and every client integrates the same arc locally through
 * `stepBallistics` (gravity + air drag, shared with the server) — one small
 * message per shot instead of a 30 Hz array of positions, and the round a player
 * sees is the round the server resolved.
 *
 * SHAPE. The streak is not a tube. It is a camera-facing card turned onto the
 * round's own axis (a cylindrical billboard), shaded like a burning compound:
 * a white-hot filament on the axis, a saturated orange body, a tail that tapers
 * to a point and cools out. That is the standard construction for tracers and
 * sparks (see "fxSpark": a card turned onto the motion, width following
 * 1 − along², white core added on the axis, colour at the rim). Drawing a box
 * instead gives a constant-section rod with hard edges — at 8.5 cm wide and
 * 78 m long that reads as a stick, not a bullet.
 *
 * The streak still spans the segment the round covered since the previous
 * frame, plus a short tail, so consecutive frames join end to end and the path
 * reads as one continuous line even though the mesh jumps 10–15 m per frame at
 * 780 m/s.
 *
 * Everything is pooled: a full-auto exchange with eight players is a few dozen
 * rounds per second.
 */
import {
  AdditiveBlending,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Texture,
  TextureLoader,
  Vector3,
} from 'three/webgpu';
import { abs, cameraViewMatrix, clamp, float, length, max, mix, pow, sin, time, texture, uniform, uv, vec3, vec4 } from 'three/tsl';
import { BULLET_FLIGHT, DRAG_K, castSegment, stepBallistics } from '../shared/combat.js';
import { registerLight } from './lightRegistry.js';
import { frameBox } from '../core/frame';

/** Rounds in flight at once. With a 5 s flight, 8 players at ~6 rps can have
 *  ~250 rounds alive — match the server's MAX_ROUNDS so a long sky shot is not
 *  recycled out from under the player mid-flight. */
const MAX_FLIGHTS = 256;
const MAX_SPARKS = 24;

/** Glow diameter of the streak, metres. A 7.62 mm round is 7.8 mm across; what
 *  the eye actually sees is the burning compound, a hair wider than the bullet.
 *  45 mm stays legible at 100 m and is 2x thinner than the rod this used to
 *  draw. The old 85 mm read as a pipe because it was also unshaded. */
const STREAK_WIDTH = 0.055;
/** How much of the recent path a tracer keeps, seconds. One frame alone is
 *  ~13 m at 780 m/s, which projects to a few pixels past 60 m; keeping a short
 *  tail makes the round read as a streak even against a bright sky. 50 ms is
 *  ~39 m of arc — long enough to read, short enough to look like a round rather
 *  than a laser bolt. */
const TRAIL_SECONDS = 0.05;
/** Diameter of the glowing point on the nose, metres. This is the burning tip;
 *  it is what a round flying straight at the camera collapses to. */
const HEAD_DIAM = 0.062;
/** Minimum on-screen size, in CSS pixels. A round 500 m out is sub-pixel at
 *  these diameters; without a floor it vanishes into the sky before it lands. */
const MIN_HEAD_PX = 2.6;
const MIN_STREAK_PX = 1.9;
/** Seconds a spark stays visible. */
const SPARK_LIFE = 0.17;

/** Seconds a ground dust cloud lives. A real dirt plume billows for the better
 *  part of a second — far longer than the ember flash — which is exactly why
 *  it carries the "bullet hit dirt" read. */
const DUST_LIFE = 0.75;
/** Dust clouds in flight at once. Rounds land at most a few times per second
 *  even in a full exchange; 16 covers a burst walked across a hillside. */
const MAX_DUST = 16;
/**
 * P372 (owner: "命中丧尸的特效应该改为血雾"): blood spray.
 *
 * A bullet into a body does not spark. What leaves is a mist of atomised blood
 * plus a handful of droplets, and both are DARK — blood is a low-albedo,
 * strongly absorbing liquid, so it reads as a maroon smear that briefly blocks
 * the light behind it, never as an orange glow. That is the whole reason the old
 * emitter looked wrong: it was the tracer's additive ember card, reused, so the
 * hit flashed white-hot at noon and lit the grass at night.
 *
 * 0.5 s of life: a 5 cm chest cavity holds ~0.3 L, which leaves as a puff small
 * enough to dissipate in half a second at walking speeds.
 */
const BLOOD_LIFE = 0.5;
/** Blood puffs alive at once. A shotgun lands 9 pellets; the cap is what keeps a
 *  point-blank blast from painting the camera. */
const MAX_BLOOD = 30;

/** Candela. A real 7.62 tracer is a few cd and lights up essentially nothing —
 *  this is deliberately far above reality so a round crossing close by visibly
 *  warms the grass and the player's kit.
 *
 *  ONE lamp, not one per round. Every standard-lit material in the scene pays a
 *  per-pixel iteration per point light, and the meadow is hundreds of thousands
 *  of blades; a dozen lamps would cost more than the sky. One lamp on the nearest
 *  round reads as "that one lit the ground" — at 780 m/s the eye never resolves
 *  two rounds' pools separately anyway. */
const LIGHT_CANDELA = 80;
/** Cutoff radius, metres. Fog, grass and terrain all wash out a wider pool. */
const LIGHT_RADIUS = 50;
/** Ignition point and fade span, metres of flight. A tracer compound does not
 *  burn the instant it clears the brake — the flare develops over the first
 *  tens of metres, and visually a lamp popping on at the shooter's own feet
 *  reads as a light switch, not a bullet. The pool ramps in from 30 m (about
 *  40 ms of flight) and reaches full strength by 50 m. */
const LIGHT_IGNITE_DIST = 30;
const LIGHT_IGNITE_FADE = 20;
/** Warm compound colour — matched to BODY, not to the white core: the light
 *  comes from the whole flame, and the flame is mostly orange. */
const LIGHT_COLOR = 0xffb877;

/** Compound colour: the saturated orange of burning magnesium/salt, seen
 *  through the outer shell of the flame. Deliberately not white — at dusk a
 *  white line is just a line, an orange one is a tracer. */
const BODY_RGB: [number, number, number] = [1.0, 0.45, 0.12];
/** Filament colour: ~2050 K, yellow-white, the part of the flame that is
 *  optically thick. Deliberately NOT neutral white: against a daylight sky a
 *  white-hot line has no hue advantage at all, only a brightness one, and the
 *  sky already carries 2-4x the blue. Keeping the core warm is what survives
 *  being added on top of blue. */
const CORE_RGB: [number, number, number] = [1.0, 0.46, 0.17];
/** HDR gains. The scene tone-maps through AgX, so a legally-bright line
 *  disappears against a bright sky; these push the body and core into the
 *  range where bloom picks them up.
 *
 *  Why the core is this high: the composite finishes a geometry pixel as
 *  `round * T + sky` (transmittance times the round, plus the sky that was
 *  behind it — the aerial term is built so the sky is restored exactly, see
 *  aerialPerspective). At 1500 m T is about 0.5, so a round reads as
 *  `0.5 * core + sky`. With a 2:3:6 sky the blue channel arrives with a
 *  +4 unit head start, and the old 11-unit core only cleared it by 6 in red —
 *  which is why a round fired at open sky came out blue while the same round
 *  against dark ground or at night stayed yellow. The core has to beat the
 *  sky's own chroma, not merely be warm.
 *
 *  P295: core 20 → 26, body 3.4 → 3.6 (owner: "曳光弹稍微亮点"). Only the core
 *  moves much: it is the part that reads at range, and it is the one channel
 *  AgX can push to white without losing the orange body. Raising BODY_GAIN
 *  instead widens the streak and flattens the taper.
 *
 *  P300: body 3.6 → 4.0, core 26 → 29, plus geometry 0.045 → 0.055 m across
 *  (head 0.05 → 0.062) — owner: "更明显一点，轻微改粗一点". Width is the
 *  primary lever; the gain nudge only keeps the wider card from reading faint. */
const BODY_GAIN = 4.0;
const CORE_GAIN = 29.0;

const Z_AXIS = new Vector3(0, 0, 1);
/** Scratch point for advancing the trailing bead through the shared integrator
 *  (its fields live flat on Flight, so we copy in/out instead of per-frame GC). */
const tailPoint = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, drag: DRAG_K };

/** A body the round can hit, as the client currently believes it. */
export interface FlightTarget {
  id: number;
  x: number;
  y: number;
  z: number;
  /** P372: needed by the capsule hit test — the body's own frame decides where
   *  the chest faces. Missing yaw falls back to 0, which is the same body with
   *  his front along -Z. */
  yaw?: number;
  dead: boolean;
}

interface Flight {
  streak: Mesh;
  /** Glowing bead riding the round, so a sky shot reads as a moving point even
   *  when its short streak goes edge-on to the camera. */
  head: Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** Cartridge drag, 1/m; the shared ballistics step reads it per round. */
  drag: number;
  life: number;
  /** Seconds aloft; the tail is refreshed off this clock. */
  age: number;
  tailX: number;
  tailY: number;
  tailZ: number;
  tailVx: number;
  tailVy: number;
  tailVz: number;
  /** Per-round girth jitter. The compound does not burn at a uniform rate, so
   *  no two rounds in a burst are exactly the same width. */
  girth: number;
  /** Metres flown; gates the lamp's ignition ramp (see LIGHT_IGNITE_DIST). */
  dist: number;
  /** Server round id, or 0 for the local player's own prediction. */
  id: number;
}

interface Spark {
  mesh: Mesh;
  life: number;
  span: number;
  vx: number;
  vy: number;
  vz: number;
  /** P211: the ember's true position. The mesh rides in front of it (toward
   *  the camera) by half its size so the depth test never slices it into the
   *  surface it was born on — see update(). */
  bx: number;
  by: number;
  bz: number;
}

/** One uniform node handle (returned by three/tsl `uniform()`). */
type Uni = ReturnType<typeof uniform>;

interface Dust {
  mesh: Mesh;
  lifeU: Uni;
  tintU: Uni;
  life: number;
  maxLife: number;
  size: number;
  /** P372: differs between soil and blood. Dust decelerates hard and turns
   *  buoyant; blood keeps its momentum and then falls. */
  drag: number;
  grav: number;
  /** Upward drift the puff settles into (metres/second). 0 for blood: it only
   *  ever goes down, which is what separates a spray from a cloud. */
  buoy: number;
  /** Cumulative in-plane rotation, radians — the billow slowly corkscrews. */
  rot: number;
  spin: number;
  vx: number;
  vy: number;
  vz: number;
  /** P211: the plume's true origin. The billboard floats toward the camera by
   *  half its current size so it never intersects its birth surface (P163's
   *  slicing bug) yet stays honest against real occluders — see update(). */
  bx: number;
  by: number;
  bz: number;
}

/**
 * CC0 smoke sprites (Kenney's Smoke Particles pack, OGA, CC0-1.0), shipped in
 * `public/tex/dust/`. The black-smoke frames are used purely as an ALPHA
 * DENSITY MASK: their RGB is near-black and would stain the scene, so only
 * `texture.a` reaches the shader; colour comes from `tintU` (dry meadow soil).
 *
 * Why sprites and not the old procedural noise: (1) the alpha is a hand-
 * authored billow silhouette — no TSL `mx_noise_float` to compile at runtime
 * (build only bundles; a shader error would silently kill the whole effect);
 * (2) six different billow silhouettes mean no two impacts look stamped.
 * Motion/expiry is still JS-driven (scale, drift, spin, fade) so the puff
 * actually evolves on screen instead of being a static decal.
 */
const DUST_FRAMES = 6;
const dustTextures: Texture[] = [];

/** Loaded once on first use (constructor), never blocking the render loop. */
function loadDustTextures() {
  if (dustTextures.length) return;
  const loader = new TextureLoader();
  for (let i = 0; i < DUST_FRAMES; i++) {
    const t = loader.load(`/tex/dust/dust_${String(i * 3).padStart(2, '0')}.png`);
    t.flipY = true;
    dustTextures.push(t);
  }
}

/**
 * Ground dust material. A real diffuse surface, NOT an emissive card: the
 * previous MeshBasic + hand-rolled `brightU` curve faked daylight with a
 * number, so a cloud in a hill's shadow glowed just as much as one in direct
 * sun and at night it stayed an obvious bright smudge. A Standard material
 * puts the plume in the actual lighting pipeline — CSM shadows, hemisphere /
 * IBL skylight, the moon, and the tracer/muzzle point lights all apply. The
 * billboard's normal faces the camera, so a cloud turns dark as the viewer
 * orbits into shade and picks up a warm edge when a round lights it.
 *
 * Every impact still gets its OWN material instance (per-puff life/tint
 * uniforms); the graph is identical across them so the pipeline compiles once
 * and the pool costs nothing but uniform writes.
 */
function makeDustMaterial(
  tex: Texture,
  tint: [number, number, number] = [0.6, 0.54, 0.42],
  fadePow = 1.6,
): {
  mat: MeshStandardNodeMaterial; lifeU: Uni; tintU: Uni;
} {
  const mat = new MeshStandardNodeMaterial({
    // P211: depth test is ON again. P163 turned it off because the billboard
    // sat centred ON the impact point, so half of the card was inside the
    // trunk/rock and got sliced away. That also made every plume paint itself
    // OVER any tree between the camera and the impact — glaring now that tree
    // impacts are common (P210 testing). The real fix lives in update(): the
    // card floats toward the camera by half its current size, so none of it
    // reaches behind the birth point — the depth test passes against the
    // surface it was born on, while a genuine occluder (trunk, ridge) between
    // camera and impact still hides it.
    transparent: true, depthWrite: false, side: DoubleSide,
    roughness: 1, metalness: 0,
  });
  // Fixed WORLD-UP shading normal, in view space. The card's own normal faces
  // the camera, so a side-on sun gives N·L ≈ 0 and the whole puff reads black —
  // the exact "dust turned black" regression. A dust plume is a horizontally
  // spreading volume: lighting it like a patch of ground (normal = up) keeps
  // the familiar soil tint at noon, dims as the sun drops and still receives
  // the CSM shadow, the sky IBL and the tracer/muzzle lamps.
  // r184 has no Node.transformNormalByViewMatrix(); transform the homogeneous
  // world-up vector explicitly with the view matrix instead.
  mat.normalNode = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
  const lifeU = uniform(1);
  const tintU = uniform(vec3(tint[0], tint[1], tint[2]));

  const mask = texture(tex).sample(uv()).a;
  // Fade the density (not just the colour) so the puff dissipates instead of
  // shrinking to a hard-edged disc. Dust keeps its body for most of its life
  // (life^1.6); blood thins almost linearly — a mist is optically thin from the
  // first frame, and a slow fade made it read as red smoke.
  mat.colorNode = tintU;
  mat.opacityNode = mask.mul(pow(lifeU, float(fadePow)));
  return { mat, lifeU, tintU };
}

/**
 * Tracer material. Two profiles share one shader body:
 *  - `streak` reads uv.y as the run along the round and uv.x as the width;
 *    the half-width available at that station is `along * (2 - along)`, so the
 *    card is full width at the nose and comes to a point at the tail. A hot
 *    filament (`pow(radial, 9)`) sits on the axis, the body colour fills the
 *    rest.
 *  - `dot` is the same radial shading on a round card, used for the nose bead
 *    and for impact sparks.
 *
 * Both write NO depth. The composite recovers their glow on sky pixels by
 * subtracting the placeholder background from the scene colour (see `bgExcess`
 * in atmosphere.ts), so the sky and cloud composite keeps running behind the
 * glow instead of being punched out by a depth write. That depth write was the
 * "blue outline" bug: the quad's invisible fringe claimed geometry pixels whose
 * scene colour held only the placeholder, so those pixels fell into the ground
 * branch and read half-lit blue-grey — a dark rim around the bright core, and
 * a line-shaped hole in the cloud deck. Terrain occlusion still works because
 * the depth TEST against terrain happens regardless of depth WRITE. Additive,
 * because two rounds crossing must add rather than occlude each other, and
 * because that is what fire does.
 */
function makeTracerMaterial(profile: 'streak' | 'dot'): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    // The card is re-oriented every frame; never let a back-face cull blink it.
    side: DoubleSide,
  });

  const p = uv();
  const along = p.y;
  let radial;
  let axial;

  if (profile === 'streak') {
    const across = p.x.mul(2).sub(1);
    // Nose-heavy spindle: 1 at the nose, 0 at the tail. This is the shape that
    // separates a tracer from a stick — the old box had a constant section.
    const taper = along.mul(float(2).sub(along));
    radial = clamp(float(1).sub(abs(across).div(max(taper, float(1e-3)))), 0, 1);
    // Cools along its length: the tail is leftover afterglow, not a second head.
    axial = pow(along, float(1.25)).mul(0.94).add(0.06);
  } else {
    radial = clamp(float(1).sub(length(p.sub(0.5).mul(2))), 0, 1);
    axial = float(1);
  }

  // Narrow filament, wide body: `pow(radial, 2.5)` keeps the hot core inside
  // roughly the middle 40 % of the card, which at 1-2 px on screen is the whole
  // visible line. A tighter exponent (9) left only the body colour on screen at
  // range, and a 2.7-gain body loses to the sky's blue — the line read as blue
  // even with a white-hot pixel at its centre.
  const core = pow(radial, float(profile === 'streak' ? 2.5 : 3));
  const halo = pow(radial, float(2));
  // Unsteady combustion: a few percent, at ~3.5 Hz, phase-shifted across the
  // card so the shimmer travels instead of pulsing as one block.
  const flicker = sin(time.mul(23).add(p.x.add(p.y).mul(17))).mul(0.045).add(0.955);

  mat.colorNode = mix(
    vec3(BODY_RGB[0], BODY_RGB[1], BODY_RGB[2]).mul(BODY_GAIN),
    vec3(CORE_RGB[0], CORE_RGB[1], CORE_RGB[2]).mul(CORE_GAIN),
    core,
  );
  mat.opacityNode = halo.mul(axial).mul(flicker);
  return mat;
}

const streakMat = makeTracerMaterial('streak');
const dotMat = makeTracerMaterial('dot');
/** P211: the impact-spark pool shares the depth-tested dot material. P163 had
 *  a depthTest=false clone because an ember is born ON a surface and
 *  immediately inside it; like the dust plume, sparks now float toward the
 *  camera in update() instead, so the depth test can stay honest — an ember
 *  that drifts behind a trunk disappears behind it, as it should. */
const sparkMat = dotMat;

/** Camera-facing push (metres) that keeps a billboard clear of the surface it
 *  was born on: half the card plus a safety epsilon. See update(). */
const CARD_PUSH_EPS = 0.05;

/** Unit card. Canvas-facing orientation is set per instance each frame. */
const quadGeo = new PlaneGeometry(1, 1);

/** Local result object: `shotOut` is shared with main.ts and must not be
 *  clobbered from inside the render loop. */
const hitOut = { dist: 0, target: 0, head: false, zone: 1, mult: 1, kind: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };

export class Tracers {
  readonly group = new Group();
  private camera: PerspectiveCamera | null = null;

  /** Multiplier on the round's lamp. 0 disables it entirely (the light is then
   *  left in the graph at zero intensity, which costs a loop iteration but never
   *  a shader recompile — see the note on LIGHT_CANDELA). Overridable from the
   *  URL with `?tracerlight=0..3` so the effect can be A/B'd without a rebuild. */
  lightGain = 1;
  /** Ambient drowning, 1 = full night, 0.12 = midday. main.ts drives this from
   *  the sun elevation every frame on the same curve it always used, remapped
   *  onto a 0.12 floor: fire is never switched OFF by the sun, only drowned —
   *  a real flash pool exists at noon too, the bright ground just hides it.
   *  The lamp's intensity scales with this squared: night full strength, dusk
   *  halfway, midday a faint pool the daylight makes near-invisible. */
  darkness = 0;

  private readonly light: PointLight;
  private readonly flights: Flight[] = [];
  private readonly sparks: Spark[] = [];
  private readonly dust: Dust[] = [];
  private readonly blood: Dust[] = [];
  private readonly freeStreaks: Mesh[] = [];
  private readonly freeHeads: Mesh[] = [];
  private readonly freeSparks: Mesh[] = [];
  private readonly freeDust: Dust[] = [];
  private readonly freeBlood: Dust[] = [];

  private readonly dir = new Vector3();
  private readonly mid = new Vector3();
  private readonly toCam = new Vector3();
  private readonly nrm = new Vector3();
  private readonly axis = new Vector3();
  private readonly right = new Vector3();
  private readonly basis = new Matrix4();

  constructor() {
    // `?tracerlight=0` is the quickest way to see how much of the scene lighting
    // on a passing round comes from this lamp and how much from bloom.
    const q = new URLSearchParams(location.search).get('tracerlight');
    if (q !== null) {
      const v = Number.parseFloat(q);
      if (Number.isFinite(v)) this.lightGain = Math.max(0, Math.min(3, v));
    }
    // Created at zero intensity and kept there between shots. Adding or removing
    // a light changes the light count, which forces every standard material in
    // the scene to rebuild its pipeline — a visible hitch mid-firefight. A lamp
    // parked at 0 is free by comparison.
    this.light = new PointLight(LIGHT_COLOR, 0, LIGHT_RADIUS, 2);
    this.light.castShadow = false;
    this.group.add(this.light);
    // P208: soldiers shade from the light registry — the tracer lamp must be
    // in it or tracer rounds stop lighting avatars.
    registerLight(this.light);
    for (let i = 0; i < MAX_FLIGHTS; i++) {
      const streak = new Mesh(quadGeo, streakMat);
      streak.visible = false;
      streak.frustumCulled = false;
      this.group.add(streak);
      this.freeStreaks.push(streak);
      const head = new Mesh(quadGeo, dotMat);
      head.visible = false;
      head.frustumCulled = false;
      this.group.add(head);
      this.freeHeads.push(head);
    }
    for (let i = 0; i < MAX_SPARKS; i++) {
      const m = new Mesh(quadGeo, sparkMat);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 7; // after opaque geometry; depth-tested since P211
      this.group.add(m);
      this.freeSparks.push(m);
    }
    loadDustTextures();
    // Each dust card carries its own material instance (per-impact life/tint
    // uniforms). Six cards get one of the six CC0 sprites each; the rest wrap.
    // Same node graph shape, so the pipeline compiles once, not 16 times.
    for (let i = 0; i < MAX_DUST; i++) {
      const fx = makeDustMaterial(dustTextures[i % DUST_FRAMES]);
      const m = new Mesh(quadGeo, fx.mat);
      m.visible = false;
      m.frustumCulled = false;
      m.receiveShadow = true;
      m.renderOrder = 6; // after opaque geometry; depth-tested since P211
      this.group.add(m);
      this.freeDust.push({ mesh: m, lifeU: fx.lifeU, tintU: fx.tintU, life: 0, maxLife: DUST_LIFE, size: 1, drag: 2.2, grav: 0, buoy: 0.15, rot: 0, spin: 0, vx: 0, vy: 0, vz: 0, bx: 0, by: 0, bz: 0 });
    }
    // P372: blood mist. Dark, matte, and driven by the real lights — a spray in
    // shade is nearly black, which is what makes it read as liquid and not as a
    // decal. Same node graph as dust, so it shares the compiled pipeline.
    for (let i = 0; i < MAX_BLOOD; i++) {
      const fx = makeDustMaterial(dustTextures[(i * 3) % DUST_FRAMES], [0.30, 0.028, 0.025], 1.1);
      const m = new Mesh(quadGeo, fx.mat);
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 6;
      this.group.add(m);
      this.freeBlood.push({ mesh: m, lifeU: fx.lifeU, tintU: fx.tintU, life: 0, maxLife: BLOOD_LIFE, size: 0.4, drag: 1.9, grav: 9.8, buoy: 0, rot: 0, spin: 0, vx: 0, vy: 0, vz: 0, bx: 0, by: 0, bz: 0 });
    }
  }

  /**
   * Launch a visual round. `dir` must be unit length; `id` is the server's round
   * id so a later `impact` can stop this streak exactly where the authority did.
   * `isTracer` follows the server's magazine layout (every 5th round plus the
   * last three) — ballistically non-tracer rounds are identical, they simply
   * don't glow, so nothing is drawn for them and their impact puff comes from
   * the server's impact message instead of the local prediction.
   */
  launch(from: Vector3, dir: Vector3, speed: number, id = 0, isTracer = true, drag = DRAG_K) {
    if (!isTracer) return;
    const streak = this.freeStreaks.pop() ?? this.recycleOldestFlight();
    if (!streak) return;
    const head = this.freeHeads.pop() ?? this.recycleOldestHead();
    if (!head) {
      streak.visible = false;
      this.freeStreaks.push(streak);
      return;
    }
    streak.visible = true;
    streak.position.copy(from);
    this.quatFromAxis(dir, streak);
    streak.scale.set(STREAK_WIDTH, 0.01, 1);
    head.visible = true;
    head.position.copy(from);
    if (this.camera) head.quaternion.copy(this.camera.quaternion);
    head.scale.set(HEAD_DIAM, HEAD_DIAM, 1);
    this.flights.push({
      streak,
      head,
      x: from.x,
      y: from.y,
      z: from.z,
      vx: dir.x * speed,
      vy: dir.y * speed,
      vz: dir.z * speed,
      drag,
      life: BULLET_FLIGHT,
      age: 0,
      tailX: from.x,
      tailY: from.y,
      tailZ: from.z,
      tailVx: dir.x * speed,
      tailVy: dir.y * speed,
      tailVz: dir.z * speed,
      girth: 0.86 + Math.random() * 0.28,
      dist: 0,
      id,
    });
  }

  /** Camera needed for the minimum-pixel-size floor and for billboarding.
   *  Called once from main. */
  setCamera(camera: PerspectiveCamera) {
    this.camera = camera;
  }

  /**
   * P406: draw EVERY impact pool once, behind the boot overlay.
   *
   * A node graph is compiled the first time it is DRAWN, not when the pool is
   * built. `puff()` routes body hits to a separate blood pool (P372) whose
   * `fadePow` is a shader literal, so it is a different program from dust's —
   * and the old warm-up only ever called `impact(..., false)`, i.e. the blood
   * pipeline had never been built when the player's first shell landed. A shell
   * is nine pellets x (mist + two droplets) = 27 cards, the whole pool in one
   * frame; measured 144 ms in that frame against 25 ms on the next burst, while
   * the 27 `impact()` calls themselves cost 0.3 ms.
   *
   * Keep this method the ONE place that knows the pool list: a warm-up written
   * at the call site is always one effect away from missing the next one added.
   */
  warm(at: Vector3): void {
    // Ground pools: dust + spark (20 > MAX_DUST so the whole ring is cycled).
    for (let i = 0; i < MAX_DUST + 4; i++) this.impact(at, false, 0);
    // Blood: three cards per body hit, so MAX_BLOOD / 3 hits drain the pool.
    const body = at.clone();
    body.y += 0.8;
    for (let i = 0; i < Math.ceil(MAX_BLOOD / 3); i++) this.impact(body, true, 0);
  }

  /**
   * Where a round stopped, as reported by the authority.
   *
   * P372: `opts` carries what the old signature threw away — the surface kind
   * (`kind`: 0 terrain, 2 trunk, 3 rock) and whether the head was hit. Both
   * change the effect, because a body hit is blood, not sparks, and a head hit
   * puts out several times the spray of a leg hit.
   */
  impact(pos: Vector3, body: boolean, id: number, opts: { kind?: number; head?: boolean } = {}) {
    // The round's own velocity is the spray direction. Grab it before the
    // flight is released: blood leaves the far side of the body, along the
    // bullet, and a puff that ignores that reads as a red sticker.
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (id !== 0) {
      for (let i = this.flights.length - 1; i >= 0; i--) {
        const f = this.flights[i];
        if (f.id !== id) continue;
        const v = Math.hypot(f.vx, f.vy, f.vz) || 1;
        dx = f.vx / v; dy = f.vy / v; dz = f.vz / v;
        this.releaseFlight(i);
        break;
      }
    }
    if (dx === 0 && dy === 0 && dz === 0 && this.camera) {
      // A round we did not fire (or one already expired): the impact normal is
      // unknown, so use the line of sight — blood sprays away from the shooter.
      const c = this.camera.position;
      const vx = pos.x - c.x;
      const vy = pos.y - c.y;
      const vz = pos.z - c.z;
      const v = Math.hypot(vx, vy, vz) || 1;
      dx = vx / v; dy = vy / v; dz = vz / v;
    }
    this.puff(pos, body, dx, dy, dz, opts.kind ?? 0, opts.head === true);
  }

  /**
   * Advance every round and draw where it went this frame.
   *
   * `targets` are the bodies the client currently believes in. Hitting them
   * locally is a prediction: the damage is still decided server-side, but a
   * round that visibly passes through an enemy and stops at the hill behind him
   * looks broken, so the streak stops on the body it entered.
   */
  update(dt: number, targets: readonly FlightTarget[]) {
    // Pixels per metre at unit distance; every size floor divides by distance.
    const ppm = this.pxScale;
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const f = this.flights[i];
      const px = f.x;
      const py = f.y;
      const pz = f.z;

      // Same shared ballistics step the server runs in `stepRound`: gravity
      // plus quadratic air drag, integrated with a frame-rate-robust split so
      // the visual arc does not drift off the authoritative impact point.
      stepBallistics(f, dt);
      f.dist += Math.hypot(f.x - px, f.y - py, f.z - pz);

      const hit = castSegment(px, py, pz, f.x, f.y, f.z, targets, hitOut, 0, 2);
      let ex = f.x;
      let ey = f.y;
      let ez = f.z;
      if (hit >= 0) {
        ex = hitOut.x;
        ey = hitOut.y;
        ez = hitOut.z;
        // Local prediction STOPS the streak at the hit point, but the impact
        // FX come only from the server's authoritative `impact` message. Local
        // rounds are launched with id 0 while server ids start at 1, so a
        // local puff here cannot be de-duplicated against the server's later
        // one — and two clouds/sparks per hit looked wrong. One RTT of delay
        // on a 0.75 s dust cloud is invisible; duplicate puffs are not.
        f.life = 0;
      }

      // Advance the tail along the same arc, starting TRAIL_SECONDS behind the
      // bead. Keeping a short tail instead of just this frame's 13 m segment is
      // what makes an upward shot read as a line rather than a blinking dot.
      f.age += dt;
      if (f.age > TRAIL_SECONDS) {
        // The tail must ride the same drag arc as the bead or the streak
        // detaches from the round at long range.
        tailPoint.x = f.tailX;
        tailPoint.y = f.tailY;
        tailPoint.z = f.tailZ;
        tailPoint.vx = f.tailVx;
        tailPoint.vy = f.tailVy;
        tailPoint.vz = f.tailVz;
        tailPoint.drag = f.drag;
        stepBallistics(tailPoint, dt);
        f.tailX = tailPoint.x;
        f.tailY = tailPoint.y;
        f.tailZ = tailPoint.z;
        f.tailVx = tailPoint.vx;
        f.tailVy = tailPoint.vy;
        f.tailVz = tailPoint.vz;
      }
      this.drawStreak(f, f.tailX, f.tailY, f.tailZ, ex, ey, ez, ppm);
      f.head.position.set(ex, ey, ez);
      this.billboard(f.head);
      // Perspective shrinks a fixed-diameter bead to nothing past ~200 m. Grow
      // it to keep a minimum pixel footprint; it stays honest up close.
      if (this.camera) {
        const dist = f.head.position.distanceTo(this.camera.position);
        const size = Math.max(HEAD_DIAM * f.girth, (MIN_HEAD_PX * dist) / ppm);
        f.head.scale.set(size, size, 1);
      }

      f.life -= dt;
      if (f.life <= 0) this.releaseFlight(i);
    }

    // After the flight loop: it splices dead rounds, and the lamp wants the
    // positions that actually survived this frame.
    this.updateLight();

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        s.mesh.visible = false;
        this.freeSparks.push(s.mesh);
        this.sparks.splice(i, 1);
        continue;
      }
      // Brief outward burst, then collapse: `grow` reaches 1 at 40 % of life and
      // `fade` takes it back to 0, so the spark blooms and gutters out instead
      // of inflating steadily until it pops off.
      const k = 1 - s.life / SPARK_LIFE;
      const grow = 1 - (1 - Math.min(1, k / 0.4)) * (1 - Math.min(1, k / 0.4));
      const fade = 1 - k * k;
      const size = s.span * (0.3 + 0.7 * grow) * fade;
      s.mesh.scale.set(size, size, 1);
      s.bx += s.vx * dt;
      s.by += s.vy * dt;
      s.bz += s.vz * dt;
      s.vy -= 3.2 * dt;
      this.placeCard(s.mesh, s.bx, s.by, s.bz, size * 0.5);
      this.billboard(s.mesh);
    }

    // Ground dust and blood share one integrator: same billboard plumbing, same
    // fade curve, but different drag/gravity — a plume lofts, a spray falls.
    this.stepPuffs(this.dust, this.freeDust, dt);
    this.stepPuffs(this.blood, this.freeBlood, dt);
  }

  /** Expand, drift, face the camera, fade. One pass per puff. */
  private stepPuffs(list: Dust[], free: Dust[], dt: number) {
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      d.life -= dt;
      if (d.life <= 0) {
        d.mesh.visible = false;
        free.push(d);
        list.splice(i, 1);
        continue;
      }
      const k = 1 - d.life / d.maxLife;
      // Expand fast out of the impact, then keep swelling slower as it cools.
      const size = d.size * (0.25 + 0.95 * Math.pow(k, 0.65));
      d.mesh.scale.set(size, size, 1);
      d.bx += d.vx * dt;
      d.by += d.vy * dt;
      d.bz += d.vz * dt;
      // Momentum decays, then the vertical behaviour decides what it is: dust
      // settles into a slow buoyant rise, blood simply falls.
      d.vx *= Math.exp(-dt * d.drag);
      d.vz *= Math.exp(-dt * d.drag);
      d.vy += (d.buoy - d.vy) * dt * 1.6 - d.grav * dt;
      d.rot += d.spin * dt;
      this.placeCard(d.mesh, d.bx, d.by, d.bz, size * 0.5);
      this.billboard(d.mesh);
      d.mesh.rotateZ(d.rot);
      // Shader applies its own fade curve; pass the raw fraction here (the
      // old double-pow made the puff vanish before it had grown).
      d.lifeU.value = d.life / d.maxLife;
    }
  }

  /** Pixels per metre at unit distance, for one screen height. */
  private get pxScale(): number {
    const cam = this.camera;
    // P311: the picture is the fixed 16:9 frame, not the window — using
    // innerHeight here made the "at least N px" floor a fraction too large
    // (and wrong by the letterbox thickness on any non-16:9 window).
    return cam ? frameBox().height / (2 * Math.tan((cam.fov * Math.PI) / 360)) : 1;
  }

  /**
   * Move the round's lamp onto the nearest round, fading out past the cutoff.
   *
   * Picked every frame rather than claimed at launch: a round that has flown
   * 500 m should not still own the light while a fresh one crosses the player's
   * feet. The pool is at most 256, so nearest-first is one pass with a single
   * compare per round.
   */
  private updateLight() {
    const cam = this.camera;
    if (!cam || this.lightGain <= 0) {
      this.light.intensity = 0;
      return;
    }
    const cp = cam.position;
    let best: Flight | null = null;
    let bestD2 = LIGHT_RADIUS * LIGHT_RADIUS;
    for (let i = 0; i < this.flights.length; i++) {
      const f = this.flights[i];
      // Rounds short of the ignition point carry no lamp at all: the pool must
      // not appear at the shooter's own feet (see LIGHT_IGNITE_DIST).
      if (f.dist < LIGHT_IGNITE_DIST) continue;
      const dx = f.x - cp.x;
      const dy = f.y - cp.y;
      const dz = f.z - cp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = f;
      }
    }
    if (!best) {
      this.light.intensity = 0;
      return;
    }
    this.light.position.set(best.x, best.y, best.z);
    // Squared taper to zero at the cutoff; linear still steps the meadow
    // brighter on the frame a round crosses into range. The drowning factor
    // is squared too: night full strength, dusk halfway, midday the pool is
    // there but the sun hides it (see `darkness` — it never reaches 0).
    const t = 1 - Math.sqrt(bestD2) / LIGHT_RADIUS;
    const gate = this.darkness * this.darkness;
    // Ignition ramp: squared so the flare "catches" rather than sliding on.
    const ignite = Math.min(1, (best.dist - LIGHT_IGNITE_DIST) / LIGHT_IGNITE_FADE);
    this.light.intensity = this.lightGain * LIGHT_CANDELA * t * t * gate * ignite * ignite;
  }

  private drawStreak(
    f: Flight,
    px: number,
    py: number,
    pz: number,
    ex: number,
    ey: number,
    ez: number,
    ppm: number,
  ) {
    const dx = ex - px;
    const dy = ey - py;
    const dz = ez - pz;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-3) return;
    this.dir.set(dx / len, dy / len, dz / len);
    this.mid.set((px + ex) * 0.5, (py + ey) * 0.5, (pz + ez) * 0.5);
    f.streak.position.copy(this.mid);
    // The card's local +Y is the round's axis; its normal is the view direction
    // with that axis removed. So the quad keeps its true length and turns its
    // width to the camera — a rod would instead show its flat side as a slab.
    const view = this.toCamera(this.mid);
    this.nrm.copy(view).addScaledVector(this.dir, -view.dot(this.dir));
    if (this.nrm.lengthSq() < 1e-8) {
      // Dead-on: the card is edge-on and invisible. The nose bead carries it.
      this.nrm.set(this.dir.z, 0, -this.dir.x);
      if (this.nrm.lengthSq() < 1e-8) this.nrm.set(1, 0, 0);
    }
    this.nrm.normalize();
    this.right.crossVectors(this.dir, this.nrm);
    this.basis.makeBasis(this.right, this.dir, this.nrm);
    f.streak.quaternion.setFromRotationMatrix(this.basis);

    let width = STREAK_WIDTH * f.girth;
    if (this.camera) {
      const dist = this.mid.distanceTo(this.camera.position);
      width = Math.max(width, (MIN_STREAK_PX * dist) / ppm);
    }
    f.streak.scale.set(width, len, 1);
  }

  /** Unit vector from `at` toward the camera (scratch, overwritten on reuse). */
  private toCamera(at: Vector3): Vector3 {
    const cam = this.camera;
    if (!cam) return this.toCam.set(0, 0, 1);
    this.toCam.subVectors(cam.position, at);
    const d = this.toCam.length() || 1;
    return this.toCam.multiplyScalar(1 / d);
  }

  /** Face a card at the camera (round cards only; orientation is irrelevant
   *  because the shading is radially symmetric). */
  private billboard(mesh: Mesh) {
    if (this.camera) mesh.quaternion.copy(this.camera.quaternion);
  }

  /** P211: put a billboard at its true position `(bx,by,bz)` but PUSHED toward
   *  the camera by `half` metres plus a small epsilon. The card is a flat plane
   *  perpendicular to the view ray, so nothing of it reaches behind the true
   *  position — the depth test passes against the surface the effect was born
   *  on (P163's slicing bug, fixed properly), while anything genuinely between
   *  the camera and the impact (a trunk the camera looks past, a ridge) still
   *  occludes the card, which depthTest=false could never do. */
  private placeCard(mesh: Mesh, bx: number, by: number, bz: number, half: number) {
    const cam = this.camera;
    if (!cam) {
      mesh.position.set(bx, by, bz);
      return;
    }
    const push = half + CARD_PUSH_EPS;
    // Direction camera -> effect, normalized; step BACK toward the camera.
    const dx = bx - cam.position.x;
    const dy = by - cam.position.y;
    const dz = bz - cam.position.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    mesh.position.set(bx - (dx / len) * push, by - (dy / len) * push, bz - (dz / len) * push);
  }

  /** Orient a freshly launched card onto its axis before the first update. */
  private quatFromAxis(to: Vector3, mesh: Mesh) {
    this.nrm.copy(to);
    const n = this.nrm.length() || 1;
    this.nrm.multiplyScalar(1 / n);
    this.right.crossVectors(this.nrm, Z_AXIS);
    if (this.right.lengthSq() < 1e-8) this.right.set(1, 0, 0);
    this.right.normalize();
    this.axis.crossVectors(this.right, this.nrm);
    this.basis.makeBasis(this.right, this.nrm, this.axis);
    mesh.quaternion.setFromRotationMatrix(this.basis);
  }

  /**
   * Route one impact to the right effect.
   *
   * P372: a body hit is BLOOD. The previous version reused the tracer's hot
   * additive dot for every body hit, so shooting a zombie threw an orange spark
   * that glowed on its own at midnight — a combustion effect on a wound. Body
   * hits now emit a dark mist along the bullet plus a few falling droplets, and
   * no light at all. Stone keeps a sparse glint (quartz in granite really does
   * throw sparks); soil and bark do not, because damp earth and wood do not.
   */
  private puff(pos: Vector3, body: boolean, dx: number, dy: number, dz: number, kind: number, head: boolean) {
    if (body) {
      this.spawnBlood(pos, dx, dy, dz, head);
      return;
    }
    // Ground dust is spawned FIRST and unconditionally: the other pools can be
    // exhausted by a fast burst, and an early return here used to skip the dust
    // entirely — the exact "no dust at all" symptom.
    this.spawnDust(pos, kind);
    if (kind === 3 && Math.random() < 0.3) this.spawnSpark(pos, 0.12);
  }

  private spawnSpark(pos: Vector3, size: number) {
    const spark = this.freeSparks.pop() ?? this.recycleOldestSpark();
    if (!spark) return;
    spark.visible = true;
    spark.scale.set(size * 0.3, size * 0.3, 1);
    this.placeCard(spark, pos.x, pos.y, pos.z, size * 0.15);
    this.billboard(spark);
    // A small outward kick: the whole point of an impact is that material flies
    // off it. Without velocity the puff just sits there and inflates.
    const a = Math.random() * Math.PI * 2;
    const e = Math.random() * 0.9;
    const sp = 1.1 + Math.random() * 1.6;
    this.sparks.push({
      mesh: spark,
      life: SPARK_LIFE,
      span: size,
      vx: Math.cos(a) * sp * (1 - e * 0.5),
      vy: e * sp * 0.7 + 0.4,
      vz: Math.sin(a) * sp * (1 - e * 0.5),
      bx: pos.x,
      by: pos.y,
      bz: pos.z,
    });
  }

  /**
   * P372: blood mist at a body hit.
   *
   * One soft mist card plus a few droplets, all pushed ALONG the round: a
   * high-velocity projectile leaves most of its energy on the far side, so the
   * spray goes forward, not radially. The mist is `0.4 m` wide and lives half a
   * second; a head hit multiplies the size and adds a second card, which is the
   * legible difference the player already expects from a headshot.
   */
  private spawnBlood(pos: Vector3, dx: number, dy: number, dz: number, head: boolean) {
    const big = head ? 1.55 : 1;
    // Main mist. One card is enough at body-hit range: a shotgun lands nine
    // pellets in the same tenth of a second, and two cards each turned the
    // chest into a solid red disc.
    this.pushBlood(pos, dx, dy, dz, 0.38 * big, BLOOD_LIFE * (1 + (big - 1) * 0.4), 1.9, 0.55, 0.9);
    if (head) {
      // A skull hit is a wider, faster burst — the one place the extra card is
      // legible instead of muddy.
      this.pushBlood(pos, dx, dy, dz, 0.30, BLOOD_LIFE * 0.85, 1.4, 0.7, 3.5);
    }
    // Droplets: small, fast, and straight down once the energy is gone.
    const drops = head ? 3 : 2;
    for (let i = 0; i < drops; i++) {
      this.pushBlood(pos, dx, dy, dz, 0.07 + Math.random() * 0.05, 0.22 + Math.random() * 0.12, 3.2, 3.5, 9.8);
    }
  }

  private pushBlood(
    pos: Vector3, dx: number, dy: number, dz: number,
    size: number, life: number, speed: number, drag: number, grav: number,
  ) {
    const d = this.freeBlood.pop() ?? this.recycleOldestBlood();
    if (!d) return;
    d.mesh.visible = true;
    d.maxLife = life;
    d.life = life;
    d.size = size;
    d.drag = drag;
    d.grav = grav;
    d.buoy = 0;
    d.rot = Math.random() * Math.PI * 2;
    d.spin = (Math.random() - 0.5) * 2.2;
    d.bx = pos.x;
    d.by = pos.y;
    d.bz = pos.z;
    this.placeCard(d.mesh, d.bx, d.by, d.bz, size * 0.5 + CARD_PUSH_EPS);
    // Fan around the round's direction: mostly forward, a little sideways.
    const jx = (Math.random() - 0.5) * 1.1;
    const jy = (Math.random() - 0.5) * 1.1;
    const jz = (Math.random() - 0.5) * 1.1;
    const v = speed * (0.7 + Math.random() * 0.6);
    d.vx = (dx + jx) * v;
    d.vy = (dy + jy) * v;
    d.vz = (dz + jz) * v;
    d.lifeU.value = 1;
    // Blood is dark and slightly variable: a fresh spray is maroon, a thin one
    // reads almost black against foliage.
    const j = (Math.random() - 0.5) * 0.05;
    (d.tintU.value as Vector3).set(0.30 + j, 0.028 + j * 0.3, 0.025 + j * 0.2);
    d.mesh.scale.set(size * 0.22, size * 0.22, 1);
    this.blood.push(d);
  }

  /** Raise a dirt plume at a ground impact. Tint is dry-meadow soil with a
   *  little per-impact hue jitter so a burst doesn't stamp identical clouds.
   *  P372: bark and stone get their own tint — a grey puff off a tree trunk was
   *  one of the tells that the effect was a single generic cloud. */
  private spawnDust(pos: Vector3, kind = 0) {
    const d = this.freeDust.pop() ?? this.recycleOldestDust();
    if (!d) return;
    d.mesh.visible = true;
    d.maxLife = DUST_LIFE * (0.85 + Math.random() * 0.3);
    d.life = d.maxLife;
    d.size = kind === 0 ? 0.95 + Math.random() * 0.55 : 0.5 + Math.random() * 0.3;
    d.drag = 2.2;
    d.grav = 0;
    d.buoy = 0.15;
    d.rot = 0;
    d.spin = (Math.random() - 0.5) * 1.6;
    d.bx = pos.x;
    d.by = pos.y + 0.06;
    d.bz = pos.z;
    this.placeCard(d.mesh, d.bx, d.by, d.bz, 0.11 + CARD_PUSH_EPS);
    // A little outward-and-up drift, then buoyancy takes over: the plume
    // decelerates as it expands, it does not keep flying like the embers.
    const a = Math.random() * Math.PI * 2;
    d.vx = Math.cos(a) * 0.35;
    d.vz = Math.sin(a) * 0.35;
    d.vy = 0.55 + Math.random() * 0.3;
    d.lifeU.value = 1; // a recycled cloud still carries the tail value ~0
    const j = (Math.random() - 0.5) * 0.12;
    if (kind === 2) {
      // Bark / splintered wood: dark, dry, low contrast.
      (d.tintU.value as Vector3).set(0.34 + j * 0.5, 0.26 + j * 0.4, 0.19 + j * 0.3);
    } else if (kind === 3) {
      // Stone dust: neutral grey, and it hangs instead of lofting.
      (d.tintU.value as Vector3).set(0.55 + j * 0.5, 0.55 + j * 0.5, 0.56 + j * 0.5);
      d.buoy = 0.05;
    } else {
      (d.tintU.value as Vector3).set(0.6 + j, 0.54 + j * 0.8, 0.42 + j * 0.5);
    }
    d.mesh.scale.set(0.22, 0.22, 1);
    // CRITICAL: hand the cloud to update(). Without this the sprite sits at
    // its spawn scale/opacity forever — a static decal instead of a plume.
    this.dust.push(d);
  }

  private releaseFlight(index: number) {
    const item = this.flights[index];
    item.streak.visible = false;
    item.head.visible = false;
    this.freeStreaks.push(item.streak);
    this.freeHeads.push(item.head);
    this.flights.splice(index, 1);
  }

  /** When the pool runs dry mid-burst, steal the oldest instead of skipping. */
  private recycleOldestFlight(): Mesh | null {
    if (this.flights.length === 0) return null;
    const oldest = this.flights.shift();
    if (!oldest) return null;
    oldest.streak.visible = false;
    oldest.head.visible = false;
    this.freeHeads.push(oldest.head);
    return oldest.streak;
  }

  private recycleOldestHead(): Mesh | null {
    // Every flight owns one head, so this is only reachable if a launch recycled
    // a streak whose head was already claimed. Recycle the oldest live one.
    const oldest = this.flights.shift();
    if (!oldest) return null;
    oldest.streak.visible = false;
    this.freeStreaks.push(oldest.streak);
    oldest.head.visible = false;
    return oldest.head;
  }

  private recycleOldestSpark(): Mesh | null {
    if (this.sparks.length === 0) return null;
    const oldest = this.sparks.shift();
    if (!oldest) return null;
    oldest.mesh.visible = false;
    return oldest.mesh;
  }

  /** When the dust pool runs dry mid-burst, steal the oldest cloud. */
  private recycleOldestDust(): Dust | null {
    if (this.dust.length === 0) return null;
    const oldest = this.dust.shift();
    if (!oldest) return null;
    oldest.mesh.visible = false;
    return oldest;
  }

  /** P372: same for blood — a shotgun blast can outrun the pool. */
  private recycleOldestBlood(): Dust | null {
    if (this.blood.length === 0) return null;
    const oldest = this.blood.shift();
    if (!oldest) return null;
    oldest.mesh.visible = false;
    return oldest;
  }
}
