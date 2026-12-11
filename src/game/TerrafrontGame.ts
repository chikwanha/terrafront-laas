/**
 * Terrafront gameplay layer on top of the LAAS engine.
 *
 * LAAS owns the WebGPU renderer, the procedural world and the post stack.
 * This module owns the third-person player, the authoritative WebSocket room,
 * skeletal avatars, the four weapon rigs, ballistics visuals and the Terrafront
 * HUD. It deliberately reuses the original shared/ modules byte-for-byte so
 * the server's movement, ballistics and reload rules stay authoritative.
 */
import { Quaternion, Vector3 } from 'three/webgpu';
import { HitboxOverlay } from '../client/hitboxOverlay.js';
import type { Engine } from '../core/Engine';
import type { LaasHooks } from '../core/Hooks';
import { frameBox } from '../core/frame';

import {
  CLOSE_LAUNCH_DIST,
  CURSOR_SIGHT_BOOM,
  HOLSTER_CLIP_OUT,
  MUZZLE_SPEED,
  aimPoint,
  createHolsterGate,
  rayGround,
  shoulderPoint,
  resetHolsterGate,
  stepHolsterGate,
  solveLaunchDir,
  viewPoint,
  weaponClipDistance,
  zeroedAimPoint,
} from '../shared/combat.js';
import {
  CAMERA_DISTANCE,
  MAG_SIZE,
  depressionLimitDeg,
  depressionLimitRad,
  elevationLimitDeg,
  elevationLimitRad,
  setDepressionLimitDeg as applyDepressionLimitDeg,
  setElevationLimitDeg as applyElevationLimitDeg,
  setSpinePitchMaxDeg as applySpinePitchMaxDeg,
  /** aliased: the game object exposes methods with the same names (P337). */
  spinePitchMaxDeg as readSpinePitchMaxDeg,
  spinePitchMaxRad,
  PLAYER_SPEED,
  RESERVE_AMMO,
  SPRINT_MULT,
  TICK_RATE,
  aimOf,
  makePlayer,
  passInput,
  stepPlayer,
} from '../shared/movement.js';
import {
  PELLET_SEED_STEP,
  SWITCH_IN_SECONDS,
  SWITCH_SECONDS,
  breathFactor,
  dispersion,
  newSpreadState,
  noteShot,
  spreadMoaAt,
  spreadOffset,
  spreadRadius,
  stepSpread,
  weaponOf,
  zeroRange,
} from '../shared/weapons.js';
import {
  SPRINT_PULL,
  cameraBob,
  cameraSettings,
  kickCamera,
  makeCameraShake,
  recoilScale,
  stepCameraShake,
} from '../shared/camera.js';
import { SEA_LEVEL, terrainHeight, waterLevel } from '../shared/terrain.js';
import { obstacles as obstacleTable } from '../shared/obstacles.js';
import { reticleTuning } from './reticle';
import { scopeSettings, showScopeOverlay, hideScopeOverlay } from '../client/scopeOverlay';
import { OcclusionCuller, occlusionSettings } from '../client/occlusion';
import { canopyCpu, canopyCoverageAt } from '../world/CanopyCpu';
import {
  TD_RAY_RANGE,
  aimAt,
  clampPanToFrame,
  initTopDownMode,
  resetTopDownPan,
  setTopDownEnabled,
  stepTopDownPan,
  tdPanProbeRange,
  topDownHover,
  topDownMoveYaw,
  topDownPan,
  topDownRig,
  topDownRay,
  topDownSettings,
  type TdHover,
  type TopDownRig,
} from '../client/topDown';
import { footRipple } from '../render/FootRipple';
import { footSplash } from '../render/FootSplash';
import { setCanopyFocus, setCanopyGain, canopyKnobs, setCanopyKnobs, canopySettings, setCanopyAlpha } from '../render/VegInstance';

import { Avatar, TORCH_ADAPT_MIN, preloadAvatarModel, setStandAimFade, setTorchAdaptation, tintFor, torchAxisFade, torchBeamWorld } from '../client/player.js';
import { WEAPON_TYPES } from '../client/weaponRig.js';
import { MuzzleFx } from '../client/muzzleFx.js';
import { sunState } from '../sky/dayNight.js';
import { Net } from '../client/net.js';
import { initGameRecorder } from '../client/recorder.js';
import { Controls } from '../client/input.js';
import { Tracers, type FlightTarget } from '../client/tracers.js';
import { BulletHoles } from '../client/bulletHoles.js';
import { EnemyFleet, type Blocker } from '../client/enemyFleet.js';
import { RagdollField } from '../client/ragdoll.js';
import { SLOT_CLIPS } from '../shared/motions.js';
import { enemyBodyScale } from '../shared/enemies.js';
import { audio } from '../client/audio.js';
import { registerLight } from '../client/lightRegistry.js';

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

const wrapPi = (a: number): number => {
  let v = a;
  while (v > Math.PI) v -= Math.PI * 2;
  while (v <= -Math.PI) v += Math.PI * 2;
  return v;
};

/** P278: metres of prediction/authority disagreement to ignore entirely.
 *  Local prediction and the 30 Hz authority never agree to the millimetre; the
 *  2–5 cm they normally differ by is invisible at walking speed, but the old
 *  correction spent every frame pulling it back — a backward drag the user felt
 *  as a rope. Corrections start only past this gap. */
const NET_DEAD_ZONE = 0.10;

export interface TerrafrontGame {
  /** P300: called once boot + all warmups finished. Until then the start card
   *  is inert and the room holds no body for this client. */
  setClientReady(): void;
  /** LAAS scene has finished building — register its lights for avatars. */
  bindSceneLights(): void;
  update(dt: number): void;
  /** God-mode camera owns the pose: skip the third-person boom so the LOD /
   *  streaming systems that run after game.update() read the flying camera. */
  setFreeCam(on: boolean): void;
  /** Map editor: freeze the body (no input pass, no integration, zeroed
   *  uplink, no fire/reload) without touching the authority's state. */
  setEditFrozen(on: boolean): void;
  setPose(p: [number, number, number], yaw?: number, pitch?: number): void;
  getPose(): { p: [number, number, number]; yaw: number; pitch: number; fov: number };
  /** P298: every OTHER body the authority broadcasts, in world xz, plus whether
   *  it is still up. Read from the snapshot (`net.players`) rather than the
   *  smoothed avatars so a minimap dot never trails the body it stands for by a
   *  frame of lerp. Allocates a small array per call — the minimap asks once a
   *  frame and a session has a handful of peers. */
  peers(): { id: number; x: number; z: number; alive: boolean }[];
  lowCarry(on?: boolean): boolean;
  /** P379: toggle live zombie hit-box wireframes. */
  hitboxes(on?: boolean): boolean;
  /** P392: top-down shooting view — the default view mode. Returns the state. */
  topdown(on?: boolean): boolean;
  /** P291: render all four guns once behind the boot overlay so their WebGPU
   *  pipelines are compiled before the player can swap. */
  warmupWeapons(onStep?: (fraction: number) => void): Promise<void>;
  /** P292: cycle the impact dust/spark pools once behind the boot overlay so
   *  the first hit of a burst doesn't pay a ~60 ms shader compile. */
  warmupFx(): Promise<void>;
  /** P293: draw one enemy behind the boot overlay. `EnemyAvatar` is the only
   *  plain (unmapped, unskinned) MeshStandardMaterial in the scene, so its
   *  render+shadow pipelines do not exist until the first zombie is on screen —
   *  which is the same moment the player first shoots at one. */
  warmupEnemies(): Promise<void>;
  /** P294: dispatch the foot-splash compute kernels once. Found by the program
   *  watch: the first splash of a session compiled 2 compute pipelines and cost
   *  a 97 ms frame — the first time the player wades into water. */
  warmupSplash(): Promise<void>;
  /** Trigger-to-first-round posture gate, seconds. 0.07 = responsive, 0.22 = upstream. */
  raiseReadyMs(): number;
  setRaiseReady(seconds: number): void;
  /** P335: how far the BODY may lag the crosshair and still pull the trigger,
   *  in degrees. Upstream hard-coded 0.85 rad (~48.7 deg); 180 = gate off. */
  faceGateDeg(): number;
  setFaceGateDeg(deg: number): void;
  /** P336: vertical half of the gate (degrees of spine overhang). */
  pitchGateDeg(): number;
  setPitchGateDeg(deg: number): void;
  /** P336: live aim window, degrees (positive; see the sign note in movement.js). */
  elevationLimitDeg(): number;
  setElevationLimitDeg(deg: number): void;
  depressionLimitDeg(): number;
  setDepressionLimitDeg(deg: number): void;
  /** P337: live spine travel, degrees (the anatomical floor under the gate). */
  spinePitchMaxDeg(): number;
  setSpinePitchMaxDeg(deg: number): void;
  refs: Record<string, unknown>;
}

export function installTerrafrontGame(engine: Engine, hooks: LaasHooks): TerrafrontGame {
  // P392: the top-down view is the DEFAULT view mode, so it has to be resolved
  // before the first frame — `?td=1|0` first, then the QA ladders (which pin the
  // camera and must keep the third-person rig), then the stored preference.
  initTopDownMode();
  const scene = engine.scene;
  const camera = engine.camera;
  const renderer = engine.renderer;

  // ---------------------------------------------------------------- DOM/HUD
  const overlay = el('overlay');
  const hud = el('hud');
  const hpFill = el('hp-fill');
  const hitmark = el('hitmark');
  const dmgEl = el('dmg');
  const deadEl = el('dead');
  const toastEl = el('toast');
  const ammoMagEl = el('ammo-mag');
  const ammoResEl = el('ammo-res');
  const ammoNameEl = el('ammo-name');
  const reloadBar = el('reload-bar');
  const reloadFill = el('reload-fill');
  const crosshairEl = el('crosshair');
  // P316/P412: the ring's bottom vertex IS the aim point, so --base is a
  // constant. Writing it once here beats a per-frame style write that always
  // sets the same value (the CSS default is 2px, so it cannot be left unset).
  crosshairEl.style.setProperty('--base', '0px');
  const statsEl = el('stats');

  // ---------------------------------------------------------------- debug switches
  /** Force every round (and every pellet) to draw a tracer streak, so a burst can
   *  be read end to end while tuning ballistics/spread. P322: the switch lives in
   *  the F1 QA panel now (it was an F2 drawer of its own); state is still kept in
   *  localStorage so a reload remembers it, and `__tf.debug.allTracers` stays for
   *  the probes. */
  const DBG_KEY = 'tf.debug.allTracers';
  let debugAllTracers = false;
  try {
    debugAllTracers = localStorage.getItem(DBG_KEY) === '1';
  } catch {
    debugAllTracers = false;
  }
  const debugApi = {
    allTracers: (v?: boolean): boolean => {
      if (typeof v === 'boolean') {
        debugAllTracers = v;
        try { localStorage.setItem(DBG_KEY, v ? '1' : '0'); } catch { /* ignore */ }
      }
      return debugAllTracers;
    },
  };

  let toastTimer = 0;
  /** P314: traced crosshair range, mirrored for the reticle (see hudTick). */
  let crosshairDist = 0;
  /** P314: live reticle numbers, exposed on `__tf.xhair` for probes. P323 adds
   *  the MOA budget so the F1 panel can print where the cone comes from. */
  const xhairDbg = {
    gap: 0, spread: 0, pxPerRad: 0, tick: 0, ring: false, burst: 0, dist: 0,
    /** P335: body-vs-crosshair lag in degrees and whether the trigger gate is
     *  open — read by the face-gate probe and by the panel row's live label. */
    faceDeg: 0, faceOk: false,
    /** P336: the vertical half of the same gate — how far the crosshair is
     *  past the spine's travel, and whether that still fires. */
    pitchDeg: 0, pitchOk: false,
    /** P324: zero range of the held weapon and how far the last round was
     *  allowed to compensate for (min(aimDist, zero)), plus the barrel tilt
     *  above the sight line in MOA. */
    zero: 0, aimDist: 0, liftDist: 0, elevMoa: 0,
    disp: {
      mech: 0, hold: 0, breath: 0, move: 0, bloom: 0, curve: 0, recoil: 0,
      pellet: 0, total: 0, cappedMoa: 0,
    },
    /** P331: inputs of the LAST shot's cone (speed/burst at the trigger pull),
     *  plus the last 12 in `fireLog` so a probe can see the whole burst. */
    fire: { speed: 0, burst: 0, spreadMoa: 0, ringPx: 0, ringMoa: 0 },
    fireLog: [] as { speed: number; burst: number; spreadMoa: number; ringPx: number; ringMoa: number; at: number }[],
    /** P392: top-down aim mirror — the point the cursor is on, which body it
     *  snapped to (0 = ground), and the angles that were solved from it. */
    td: { on: false, hovering: false, target: 0, snap: 0, tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0,
      /** P393g: how much of the ADS sight line the pin kept (1 = the whole
       *  point was in frame, <1 = pulled back to the picture edge). */
      pinT: 1,
      /** P417: the live camera trail (metres, relative to the body) and its
       *  height gain — what the pan probe asserts against, and what the F1 row
       *  prints. */
      panX: 0, panZ: 0, panLift: 0, panT: 0, panLimit: 1 },
    /** P406: the crosshair-on-a-body pose — 1 while the rifle is shouldered for
     *  a body under the centre line, plus that body's id (0 = none). The single
     *  read-out the pose probe asserts against. */
    aimPose: 0, aimMob: 0,
  };
  const toast = (text: string): void => {
    toastEl.textContent = text;
    toastEl.style.opacity = '1';
    toastTimer = 2.2;
  };
  let hitTimer = 0;
  let damageFlash = 0;
  /** P412: seconds the taken-damage vignette takes to fade out. */
  const DMG_FLASH_SECONDS = 0.35;
  let dmgAlpha = 0;
  // P412: last values written to the HUD. Every one of these used to be a DOM
  // write per frame even when the value had not moved.
  let hpShown = -1;
  let deadShown = false;
  let gapShown = -1;
  let tickShown = -1;
  let ringShown = -1;
  let fpsShown = -1;

  // ---------------------------------------------------------------- controls
  const controls = new Controls(renderer.domElement as HTMLCanvasElement, overlay);

  // Preload + decode the whole sound bank now, while the context is still
  // suspended. decodeAudioData works on a suspended context, so by the time the
  // player walks into the map every report is a decoded AudioBuffer and the
  // first shot is not late (or missing) behind a fetch+decode. The click below
  // only has to resume().
  audio.warm();

  // The copied HUD still has the "进入战场" card, but the original main.ts
  // handler that dismissed it was never ported. Wire it here: without this the
  // game renders behind a modal and looks frozen.
  const playBtn = el('play') as HTMLButtonElement;
  // The room welcome can land while the player is still reading the start card
  // (the socket connects during boot). It used to reveal the HUD there, so
  // armour, ammo and the crosshair were painted around the menu before the
  // player ever pressed play. The HUD belongs to the click, not to the socket.
  let entered = false;
  /**
   * P300: the room only gets a body once the client says it can render. The
   * click is still what asks for it — the server never adds a player on socket
   * open any more (see server `waiting`), so a slow machine no longer spends a
   * minute as an untouchable statue that everyone can see and shoot.
   *
   * The card stays clickable at ANY time on purpose: probes and tooling click
   * `#play` to dismiss the menu and expect it gone immediately, and the boot
   * overlay (z 25) already hides the card from real players while loading. A
   * click before boot finishes simply arms the request; `setClientReady()`
   * fires it when the warmups are done.
   */
  let clientReady = false;
  let wantEnter = false;
  const tryEnter = (): void => {
    if (clientReady && wantEnter) net.enter();
  };
  playBtn.textContent = '加载中…';
  playBtn.addEventListener('click', () => {
    wantEnter = true;
    entered = true;
    audio.warm();
    overlay.classList.add('hidden');
    hud.classList.remove('hidden');
    (renderer.domElement as HTMLCanvasElement).focus();
    if (!controls.touchMode && !controls.topDown) {
      // P393c: top-down plays unlocked — the update tick would exit this lock
      // a frame later, so do not take it at all.
      const lock = (renderer.domElement as HTMLCanvasElement).requestPointerLock?.() as unknown as Promise<void> | undefined;
      lock?.catch?.(() => { /* iframe / preview may refuse; canvas click retries */ });
    }
    tryEnter();
    toast(controls.touchMode
      ? '左摇杆走 · 右摇杆瞄 · 按钮开火/机瞄'
      : 'WASD 走 · 鼠标瞄准 · 左键开火 · 右键机瞄');
  });

  // Gameplay collision, spawn and ballistics are authoritative on the
  // Terrafront heightfield. Expose the same surface to LAAS tooling instead of
  // leaving the engine's own procedural field as a second, conflicting truth.
  hooks.groundProbe = (x, z) => ({ ground: terrainHeight(x, z), water: SEA_LEVEL });
  const me = makePlayer(0, 'you', 0, 0);
  let meAlive = true;
  let poseYaw = 0;
  // P131b courtesy window (ported from terrafront): after a shot the body
  // HOLDS the tactical aim pose for these many seconds, then drops back to
  // locomotion. The port originally fired it to a constant 0.55 and NEVER
  // decayed it, so the first shot latched the aim pose permanently.
  // P414 (user call): 3 -> 1 s. One second of tactical (rifle-up) walking after
  // the last round, then the ordinary walk clip takes over. Re-raising costs
  // `raiseReady` (0.1 s default) because the hold also drives `wantStance`,
  // which is why the tail is not cut further.
  const FACE_AIM_HOLD = 1;
  let faceAimHold = 0;
  /**
   * P403: how long the upper body keeps following the crosshair after the
   * trigger is released. The torso pitch layer is gated to "weapon up"
   * (aiming or firing); without this tail, tap-firing flipped the spine
   * between shots and the body visibly nodded between rounds. Aiming keeps the
   * gate open on its own, so this only smooths the trigger path.
   */
  const PITCH_GATE_HOLD = 0.35;
  let pitchGateHold = 0;
  /**
   * P406: how long the rifle stays shouldered after the crosshair leaves the
   * body it was on. A zombie walking behind a trunk drops the ray for a frame
   * or two; without the tail the pose (and the aim clip's cross-fade) would
   * churn at walking speed. Same length as the pitch gate's, so the torso and
   * the clip let go together.
   */
  const AIM_ON_ENEMY_HOLD = 0.35;
  let aimOnEnemyHold = 0;
  let wasOrbiting = false;
  let orbitMoveYaw = 0;
  let sprintWeight = 0;
  let raiseT = 0;
  /**
   * Seconds from "trigger pressed" to "a round may leave".
   *
   * The gate itself is deliberate and stays: the first round cannot leave
   * before the rifle is shouldered. What was wrong is the duration — upstream
   * 0.3 s, this port 0.22 s, which measured as 213 ms of dead trigger travel on
   * every pull from the sling (120 ms and 180 ms taps produced no shot at all).
   * This number and `standAimFade` in player.ts are kept equal so the gate never
   * outruns the animation: the rifle looks shouldered exactly when it counts as
   * shouldered. `setRaiseReady` writes both.
   */
  let raiseReady = 0.1;
  /**
   * P335: the second half of the trigger gate — how far the body (and the gun
   * it carries) may lag the crosshair and still fire, in radians. This is the
   * upstream constant 0.85 rad (~48.7 deg) made live: it is the "turn without
   * the rifle" window, not a muzzle-to-reticle check (the upper-body IK keeps
   * the gun on the crosshair inside it; see P213).
   */
  let faceGateRad = 0.85;
  /**
   * P336: the VERTICAL half of the trigger gate. The spine tops out at
   * ±AIM_PITCH_MAX (35°), so any crosshair past that is already a deliberate
   * lie (P328 accepted it to let the player aim at his feet) — but "how much of
   * a lie is still fine" is a feel question, so it is a panel value too.
   * Default 30° = 5° of slack past the 35° spine, which keeps the authored
   * 38°/60° window firing exactly as before (worst case 60−35 = 25°).
   */
  let pitchGateRad = (30 * Math.PI) / 180;
  /** Spine travel: one live value in shared/movement.js (P337), shared with
   *  `player.ts`'s bone clamp. A local copy here would drift the moment the
   *  panel moved the real one, and the gate would charge a phantom overhang. */
  /** Sling time. Kept exactly where upstream had it (0.22 s / 2) so a quick
   *  re-press still starts from a low gun instead of a stale shoulder. */
  const RAISE_DROP = 0.11;
  let lowCarryForce: boolean | null = null;
  let wallHolstered = false;
  const holsterGate = createHolsterGate();

  // ---------------------------------------------------------------- avatars
  void preloadAvatarModel();
  const meAvatar = new Avatar(tintFor(0), true);
  scene.add(meAvatar.group);
  MuzzleFx.camera = camera;
  // F9 canvas recorder (terrafront main.ts): records the WebGPU canvas itself
  // plus the game-audio tap, MP4 on Chrome 157+, WebM fallback. Own indicator
  // DOM — independent of the HUD.
  initGameRecorder(engine.renderer.domElement, toast);

  const remotes = new Map<number, {
    avatar: Avatar; x: number; y: number; z: number; yaw: number; px: number; pz: number;
  }>();
  // P360: the mob population is instanced, so the game loop no longer owns a
  // per-enemy avatar record. `EnemyFleet` keeps interpolation and slot reuse.
  const mobs = new EnemyFleet();
  // P420: the near tier of the corpse system — up to 12 bodies near the player
  // are pulled out of the instanced fleet and driven by `shared/ragdoll.js`, so
  // they can be shot again, shoved and settled onto the terrain. Everyone else
  // stays in the fleet with the procedural fall (`ENEMY_FALL_YAW_SPREAD`).
  const ragdolls = new RagdollField();
  ragdolls.attach(mobs, () => camera.position);
  scene.add(ragdolls.group);
  /** P420: impulse per pellet that lands on a corpse, kg·m/s. A 9-pellet load
   *  that lands fully on one body is ~81, i.e. about 1.1 m/s of shove on a 72 kg
   *  corpse — enough to spin it, not enough to launch it. P421: tunable at
   *  runtime (`__tf.ragdolls.impulse = 30`) instead of a rebuild. */
  let ragdollImpulse = 9;
  /** Scratch for the corpse shove direction — one allocation for the session. */
  const hitDir = new Vector3();
  // P394: top-down visibility gate — sight line from the player's chest, no
  // draw when terrain or a baked obstacle covers it. See client/occlusion.ts.
  const occ = new OcclusionCuller();
  // P391: reusable set of nearby live bodies handed to `stepPlayer` so the local
  // player cannot walk through a zombie. Reused every frame, never reallocated.
  const mobBlockers: Blocker[] = [];
  scene.add(mobs.group);
  // P379: authority-tier wireframes, off unless ?hitbox=1 or toggled in F1.
  const hitOverlay = new HitboxOverlay();
  scene.add(hitOverlay.group);
  if (new URLSearchParams(location.search).get('hitbox') === '1') hitOverlay.setEnabled(true);
  const tracers = new Tracers();
  tracers.setCamera(camera);
  scene.add(tracers.group);
  const bulletHoles = new BulletHoles();
  scene.add(bulletHoles.mesh);

  // ---------------------------------------------------------------- scratch
  const aimV = [0, 0, 0];
  const aimWorld = [0, 0, 0];
  /** P324: the aim point the barrel is allowed to compensate for (zero range). */
  const zeroAim = [0, 0, 0];
  const torchAimArr = [0, 0, 0];
  const torchAim = new Vector3();
  const muzzleWorld = new Vector3();
  /** P401: launch origin for the current round — the crown normally, the
   *  shoulder when the target is inside `CLOSE_LAUNCH_DIST` (hugging bodies sit
   *  level with or behind the crown, which made every point-blank shot miss). */
  const launchScratch = [0, 0, 0];
  const launchVec = new Vector3();
  const muzzleUplink = new Vector3();
  const shotDir = new Vector3();
  /** P314g: solved launch direction (see launchLocalRound). */
  const shotDirOut = [0, 0, 0];
  const shotEnd = new Vector3();
  const camAnchor = [0, 0, 0];
  const camGoal = new Vector3();
  // One baked LAAS heightfield is shared by renderer and authority: render Y
  // IS terrainHeight, no offset needed.
  const renderGround = (x: number, z: number): number => terrainHeight(x, z);
  const camBob = { x: 0, y: 0, roll: 0 };
  const camFwd = new Vector3();
  const camRight = new Vector3();
  const camUp = new Vector3();
  const lookAt = new Vector3();
  const camShake = makeCameraShake();
  let bobPhase = 0;
  let camDistSmooth = cameraSettings.hipBoom ?? 3.4;
  /**
   * P393e: top-down ⇄ third-person-ADS morph factor. 0 = the overhead rig owns
   * the camera, 1 = the third-person ADS boom does. Right-button inside the
   * top-down view raises it, release lowers it; the camera block blends the
   * two poses with a smoothstep on this. The fov is NOT part of the blend —
   * both branches already ease it at the same rate, so chaining them reads
   * as one continuous move.
   */
  let tdAdsBlend = 0;
  /** P393i: a blend this small is visually home — the pose smoothstep is under
   *  0.7 % (≈13 cm on the 18 m throw), i.e. sub-pixel at the rig's fov. The
   *  gates that must wait for the camera (the aim solve, the cursor pin) use
   *  this instead of `<= 0`: the raw decay only *snaps* to 0 at 0.7 s, and
   *  holding the cursor hostage that long reads as a dead crosshair. */
  const TD_MORPH_SETTLE = 0.05;
  /**
   * P393f: while an ADS exit morphs back, the aim stays frozen on the ADS line
   * and the cursor is re-derived from that aim point every frame (projected
   * with the morphing camera). Without this the td solve snapped yaw/pitch back
   * to the stale pre-ADS cursor on the release frame, so the crosshair (and the
   * aim) jumped to wherever the mouse had been BEFORE the ADS — the owner's
   * "准星没有更新到刚刚 ads 瞄准的位置".
   */
  let tdAimPinPending = false;
  /** P393g: scratch for the pin — the point being projected (usually the ADS
   *  aim, pulled back along its bearing when it falls outside the picture). */
  const tdPinTmp = new Vector3();
  /** P397: the pitch the ADS entry is easing toward — 0 (level) when the
   *  reticle was free, or the locked body's own elevation (P404). */
  let adsPitchGoal = 0;
  /** P397: radians of travel still owed to `adsPitchGoal`. Signed, so the old
   *  "mouse crossed the target, hand the pitch back" rule still works. */
  let adsPitchDrop = 0;
  /** P397: previous frame's `tdAdsRaw`, for the entry edge. */
  let tdAdsWas = false;
  /** P395: eased 0..1 enable for the top-down canopy clear-out. */
  let canopyGainSmooth = 0;
  /** P395: probe override (−1 = follow the view mode). Lets one viewpoint be
   *  shot with the clear-out on and off, which is the only honest A/B. */
  let canopyGainOverride = -1;
  /** Captured overhead-rig pose for the morph (written before the boom runs). */
  const tdPosePos = new Vector3();
  const tdPoseQuat = new Quaternion();
  /**
   * The boom pose is copied here before the blend. `lerpVectors` / `slerp`
   * cannot have the camera itself as the SECOND argument: `slerpQuaternions`
   * starts with `this.copy(qa)`, which overwrites that same object, so the
   * quaternion slerped from the rig to itself and the ADS view kept the
   * overhead pitch — the boom position with the top-down orientation (the
   * "over-the-shoulder looks wrong" bug). Position survived only because
   * `lerpVectors` reads each component before writing it.
   */
  const tdAdsPos = new Vector3();
  const tdAdsQuat = new Quaternion();
  // P392 top-down scratch: one rig, one cursor ray, one hover result, one pair
  // of solved angles. Filled in place every frame — no allocation on the path.
  const tdRig: TopDownRig = { cx: 0, cy: 0, cz: 0, tx: 0, ty: 0, tz: 0 };
  const tdRay = [0, 0, -1];
  const tdHover: TdHover = { hit: false, x: 0, y: 0, z: 0, t: 0, target: 0, snap: 0 };
  const tdAngles = { yaw: 0, pitch: 0 };
  /** Last offsets written to the HUD, so the style is only touched on change. */
  let tdXoff = 0;
  let tdYoff = 0;
  /** P400: projection scratch for the reticle — the aim point is projected onto
   *  the picture so the crosshair can SLIDE onto whatever it snapped to. */
  const tdProj = new Vector3();
  /** P400: latched "this reticle is locked on a body" flag for the warm cue.
   *  Latched with hysteresis so sweeping the pull band's edge cannot strobe. */
  let tdLockHeld = false;
  /** True while the F1 god-mode rig owns the camera. The boom must not write
   *  camera.position, otherwise every LOD/streaming pass later in the frame
   *  solves against the BODY and the free camera sees the wrong tile ring. */
  let freeCam = false;

  /**
   * True while the map editor owns the client: the body is neither simulated
   * locally nor driven by the authority (zeroed uplink), and every local
   * combat edge is suppressed. The camera is separately parked by `freeCam`.
   */
  let editFrozen = false;

  // Wading interaction field. A local 32 m height+foam patch follows the body:
  // the legs stamp a capsule along the path travelled each frame (wake), and
  // each footfall stamps a drop at the PLANTED FOOT. Only while the feet are
  // below the baked water surface. The compute tick sleeps while idle.
  const ripples = footRipple();
  const splash = footSplash();
  scene.add(splash.mesh);
  let lastFootHalf = Math.floor(meAvatar.legCycles * 2);
  // P287: splash is gated by effort + cooldown (Jedi Fallen Order breakdown —
  // a gentle step barely wets the boot, a stride throws a crown). A ripple
  // still prints for every footfall; only a real stride pays for a burst.
  let splashCooldown = 0;
  /** previous-frame body position while wading — the wake segment's start */
  let wadePrevX = 0;
  let wadePrevZ = 0;
  let wadePrevValid = false;
  /** scratch for Avatar.plantedFoot() */
  const wadeFoot = new Vector3();
  /**
   * Leg-collar foam is emitted in fixed quanta (see the wading block) so the
   * energy deposited per SECOND does not depend on the display refresh rate.
   * 0.003 per emission settles the collar at an energy of ~0.44 against
   * FOAM_PERSIST = 0.995 (0.005·f = 0.003·0.995 − FOAM_FLOOR) — a broken lace
   * ring, not a white disc. A per-frame constant would halve at 120 Hz.
   */
  const COLLAR_QUANTUM = 0.003;
  /** A leg deeper than this no longer pierces the surface, so it gets no collar. */
  const LEG_COLLAR_MAX = 0.95;
  let collarAcc = 0;
  /** QA: distance (m) from the body centre to the last footfall burst, and a counter */
  let burstBodyOffset = 0;
  let burstCount = 0;

  // ---------------------------------------------------------------- weapon state
  let weaponType = 'carbine';
  let mag = MAG_SIZE;
  let magServer = MAG_SIZE;
  let reserve = RESERVE_AMMO;
  let reloading = false;
  let reloadLeft = 0;
  let reloadDur = 2.1;
  let ammoDirty = true;
  let dryToasted = false;
  let torchOn = false;
  let switchLeft = 0;
  let switchTo = '';
  let switchApplied = true;
  /** P435: the MK14 scope is latched on while this is true. Pure display state
   *  (camera zoom + overlay); the fire path never reads it. */
  let scoped = false;
  // P256: server-mirrored shot clock. The authority validates every round
  // against `now - lastFire >= cooldown` with a lastFire that PERSISTS across
  // trigger taps; the old client metronome reset on release (so every tap
  // fired immediately) and carried frame debt (so bursts drifted). Mirroring
  // the authority's rule exactly — persistent timestamp, tick-quantized
  // interval — makes the predicted stream and the accepted stream 1:1, and
  // `pendingShots` reports each predicted round to the authority as an event.
  let lastShotAt = -Infinity;
  let pendingShots = 0;
  /**
   * P437: the spread seed of every round this client predicted but has not yet
   * had accepted by the authority. The seed rides the uplink WITH the shot
   * count, the authority re-rolls the cone from the same number, and the tracer
   * the player watches therefore ends where the authoritative round lands.
   *
   * Before this the two ends each rolled their own `hash2(seed)`, so the streak
   * and the dust were two independent draws inside the SAME cone: at 230 m in
   * full auto (cone ~100 MOA) measured up to 7.9 m apart, mean 0.72 m even for
   * deliberate single shots. See probe-tracer-impact.mjs.
   */
  const pendingSeeds: number[] = [];
  const magPools = new Map<string, { mag: number; reserve: number }>();

  const setWeaponType = (type: string): void => {
    if (!weaponOf(type)) return;
    if (switchLeft > 0 && !switchApplied && type === switchTo) return;
    const oldType = weaponType;
    const changed = weaponType !== type;
    weaponType = type;
    meAvatar.setWeapon(type);
    if (!changed) return;
    // P332: a fresh gun is a fresh burst — same as the authority's `burst = 0`
    // on swap, now on the curve clock.
    me.spread = newSpreadState();
    me.burst = 0;
    const w = weaponOf(type);
    // P256: save the PREDICTED mag, not `magServer` — the server-confirmed
    // value lags up to one packet behind the shots the player already heard,
    // and a swap in that window wrote the stale (higher) count back into the
    // pool, minting a free round on the next swap-back. The very next ammo
    // packet still pulls the pool onto authority truth either way.
    magPools.set(oldType, { mag, reserve });
    const saved = magPools.get(type);
    mag = saved ? saved.mag : w.mag;
    magServer = mag;
    reserve = saved ? saved.reserve : w.reserve;
    reloading = false;
    reloadLeft = 0;
    // The authority clears lastFire on a swap (`no free shot on swap`), so the
    // mirrored client clock must clear too — the first pull after a swap fires.
    lastShotAt = -Infinity;
    meAvatar.setReloading(false, 0);
    ammoDirty = true;
  };

  const startLocalReload = (): void => {
    const w = weaponOf(weaponType);
    if (reloading || mag >= w.mag || reserve <= 0) return;
    reloading = true;
    reloadLeft = w.reload;
    reloadDur = w.reload;
    meAvatar.setReloading(true, w.reload);
    ammoDirty = true;
  };

  const requestWeapon = (type: string): void => {
    if (!weaponOf(type) || weaponType === type || switchLeft > 0 || !meAlive) return;
    switchTo = type;
    switchApplied = false;
    switchLeft = SWITCH_SECONDS;
    if (reloading) {
      reloading = false;
      reloadLeft = 0;
      meAvatar.setReloading(false, 0);
      ammoDirty = true;
    }
    if (!meAvatar.startSwitch(type)) {
      switchApplied = true;
      switchLeft = 0;
      setWeaponType(type);
    }
    net.sendSwitch(type);
  };

  // ---------------------------------------------------------------- network
  const net = new Net();
  net.connect();
  /**
   * P300: the socket opens during boot, but the room does not hold a body for
   * us until `enter()` — see Net.enter(). `hello` only tells us where we WILL
   * land, so the menu camera looks at that spot instead of the world origin
   * (open water on this island).
   */
  net.onHello = (msg) => {
    const s = msg.spawn;
    if (Array.isArray(s) && s.length === 3 && s.every(Number.isFinite)) {
      me.x = s[0];
      me.y = s[1];
      me.z = s[2];
    }
  };
  net.onWelcome = (id, spawn) => {
    if (entered) hud.classList.remove('hidden');
    toast('已连接房间');
    // The body may have been moved between hello and enter (fresh spawn
    // clearance), and the first snapshot has not arrived yet — trust the
    // packet's own spawn over a possibly-absent snapshot row.
    const truth = net.players.get(id);
    if (truth) {
      me.x = truth.x;
      me.y = truth.y;
      me.z = truth.z;
      poseYaw = truth.yaw;
      controls.yaw = truth.yaw;
    } else if (Array.isArray(spawn) && spawn.length === 3 && spawn.every(Number.isFinite)) {
      me.x = spawn[0];
      me.y = spawn[1];
      me.z = spawn[2];
    }
  };
  net.onTime = (msg) => {
    // The room rebroadcasts every 0.5 s. Feed the world scene's *predicted*
    // clock a correction instead of re-baking the sky: `onTimePacket` eases the
    // error in over 0.25 s, so the sun moves continuously and no packet can
    // produce a 10 ms bake spike. `setTimeOfDay` stays for explicit jumps
    // (panel slider, bookmarks, probes).
    //
    // Debug scenes (gallery / shadowtest) only install `setTimeOfDay`, so keep
    // the old rebuild-on-change path as the fallback — a scene that wants the
    // smooth clock opts in by installing `onTimePacket`.
    if (hooks.onTimePacket) { hooks.onTimePacket(msg); return; }
    if (!hooks.setTimeOfDay) return;
    if (Math.abs(msg.h - lastTimeOfDay) > 0.03) {
      lastTimeOfDay = msg.h;
      hooks.setTimeOfDay(msg.h);
    }
  };
  let lastTimeOfDay = -1;
  net.onHit = (msg) => {
    if (msg.by === net.id) {
      // Any non-lethal tick clears the kill styling: the mark is white again
      // before it is shown, so a fresh hit never inherits last kill's red.
      hitmark.classList.remove('kill');
      hitTimer = 0.12;
      hitmark.style.opacity = '1';
    }
    if (msg.id === net.id) damageFlash = DMG_FLASH_SECONDS;
  };
  net.onDown = (msg) => {
    if (msg.by === net.id) toast('击杀 +1');
  };
  net.onMobHit = (msg) => {
    if (hitOverlay.on) hitOverlay.flashHit(msg.id, msg.z ?? (msg.k ? 0 : 1), performance.now() / 1000);
    if (msg.by === net.id) {
      hitmark.classList.remove('kill');
      hitTimer = 0.12;
      hitmark.style.opacity = '1';
    }
    mobs.hit(msg.id);
    // P420: a round that lands on a corpse shoves it. The direction is the
    // camera-to-body ray (the shooter's own line of fire, which is what the
    // authority traced too), the lever arm comes from the zone the server
    // reported — a headshot spins the body, a leg shot only slides it.
    if (msg.by === net.id) {
      const m = net.mobs.get(msg.id);
      if (m) {
        hitDir.set(m.x - camera.position.x, (m.y + 0.9) - camera.position.y,
          m.z - camera.position.z).normalize();
        ragdolls.hit(msg.id, hitDir, ragdollImpulse, msg.z ?? (msg.k ? 0 : 1));
      }
    }
  };
  net.onMobDown = (msg) => {
    if (msg.by === net.id) {
      // P402: the authority sends mobHit and then mobDown for the same round,
      // so this re-arms the mark that was just shown — red, 30% larger, and
      // held ~4x longer (0.45 s vs 0.12 s) so the kill reads at a glance.
      hitmark.classList.add('kill');
      hitTimer = 0.45;
      hitmark.style.opacity = '1';
      toast('击杀 +1');
    }
  };
  net.onMobAttack = (msg) => {
    mobs.attack(msg.id, msg.s ?? 0);
  };
  net.onAmmo = (msg) => {
    if (msg.w) setWeaponType(msg.w);
    const cap = weaponOf(msg.w || weaponType).mag;
    const m = Math.min(msg.a, cap);
    if (msg.w && switchLeft > 0 && !switchApplied && msg.w === switchTo) {
      magPools.set(msg.w, { mag: m, reserve: msg.r });
      return;
    }
    mag = m;
    magServer = mag;
    reserve = msg.r;
    if (msg.rl && !reloading) {
      reloading = true;
      reloadLeft = msg.d;
      reloadDur = msg.d;
      meAvatar.setReloading(true, msg.d);
    } else if (!msg.rl && reloading) {
      reloading = false;
      dryToasted = false;
      meAvatar.setReloading(false, 0);
    }
    ammoDirty = true;
  };
  net.onWeapon = (msg) => {
    if (msg.id === net.id) setWeaponType(msg.w);
  };
  net.onShot = (msg) => {
    if (msg.id === net.id || !Array.isArray(msg.o) || !Array.isArray(msg.d)) return;
    const remote = remotes.get(msg.id);
    shotEnd.set(msg.o[0], msg.o[1], msg.o[2]);
    if (remote) {
      remote.avatar.triggerFire(weaponOf(msg.w ?? 'carbine').cooldown);
      remote.avatar.getMuzzleWorld(shotEnd);
    }
    shotDir.set(msg.d[0], msg.d[1], msg.d[2]);
    audio.remoteShot(shotEnd.x, shotEnd.y, shotEnd.z, shotDir.x, shotDir.y, shotDir.z,
      msg.s || MUZZLE_SPEED, msg.k ?? 0, msg.w ?? 'carbine', msg.id);
    const glow = msg.g === undefined ? true : msg.g !== 0;
    if (Array.isArray(msg.ds) && msg.ds.length > 1) {
      for (const dir of msg.ds) {
        if (!Array.isArray(dir) || dir.length < 3) continue;
        shotDir.set(dir[0], dir[1], dir[2]);
        tracers.launch(shotEnd, shotDir, msg.s || MUZZLE_SPEED, 0, glow, msg.k);
      }
    } else {
      tracers.launch(shotEnd, shotDir, msg.s || MUZZLE_SPEED, msg.b, glow, msg.k);
    }
  };
  net.onImpact = (msg) => {
    if (!Array.isArray(msg.o)) return;
    shotEnd.set(msg.o[0], msg.o[1], msg.o[2]);
    // P324: how far the AUTHORITY's impact sat off the sight line that was on
    // screen when the round left — the number that answers "does the group
    // still fall inside the circle, or below it past the zero range".
    // `off` is metres, positive = above the crosshair.
    let along = 0;
    let off = 0;
    if (shotRay.dirLen > 0) {
      const vx = shotEnd.x - shotRay.ox;
      const vy = shotEnd.y - shotRay.oy;
      const vz = shotEnd.z - shotRay.oz;
      along = vx * shotRay.dx + vy * shotRay.dy + vz * shotRay.dz;
      const px = vx - shotRay.dx * along;
      const py = vy - shotRay.dy * along;
      const pz = vz - shotRay.dz * along;
      // signed vertical part of the perpendicular residual
      off = py * shotRay.ux + px * shotRay.uy + pz * shotRay.uz;
    }
    // P314f: debug mirror of the AUTHORITY's impact points, so a probe can
    // check that the holes really fill the drawn circle (ground hits leave no
    // decal, so the decals alone can't answer it).
    shotLog.push({
      x: shotEnd.x, y: shotEnd.y, z: shotEnd.z,
      r: xhairDbg.gap, // ring radius that was on screen at that instant
      // P318: the radius the round was LAID OUT with (the ring shrinks while
      // the round is in flight, so impact-time `r` understates the cone the
      // shot was fired into). Probes should compare against this one.
      rf: ringAtFirePx,
      along, off,
      t: performance.now(),
    });
    if (shotLog.length > 96) shotLog.shift();
    // P372: carry the surface kind and the head flag through — the effect now
    // differs per surface, and a head hit puts out far more spray than a leg.
    tracers.impact(shotEnd, msg.v !== 0, msg.b, { kind: msg.s, head: msg.k === 1 });
    if ((msg.s === 2 || msg.s === 3) && Array.isArray(msg.n)) {
      bulletHoles.add(shotEnd.x, shotEnd.y, shotEnd.z, msg.n[0], msg.n[1], msg.n[2]);
    }
    const surface = msg.v !== 0 ? 'flesh' : msg.s === 2 ? 'tree' : msg.s === 3 ? 'rock' : 'ground';
    audio.impact(shotEnd.x, shotEnd.y, shotEnd.z, surface);
  };

  // ---------------------------------------------------------------- targets / fire
  const localTargets: FlightTarget[] = [];
  const refreshTargets = (): FlightTarget[] => {
    localTargets.length = 0;
    for (const [id, p] of net.players) {
      if (id === net.id) continue;
      localTargets.push({ id, x: p.x, y: p.y, z: p.z, yaw: p.yaw, dead: !p.alive });
    }
    for (const [id, m] of net.mobs) {
      localTargets.push({ id, x: m.x, y: m.y, z: m.z, yaw: m.yaw, dead: !m.alive });
    }
    return localTargets;
  };

  const launchLocalRound = (): void => {
    // P401: in the cursor-aimed view the sight line starts at the SHOULDER. The
    // third-person boom camera is a fiction here (the real camera is 14 m up),
    // and with the steep depression the rig aims at, that fictional point sits
    // inside the hill behind the player — the convergence point then becomes
    // terrain next to the target and point-blank shots miss. See
    // CURSOR_SIGHT_BOOM.
    const boom = controls.topDown
      ? CURSOR_SIGHT_BOOM
      : controls.aiming && !wallHolstered ? 3.3 : CAMERA_DISTANCE;
    const view = viewPoint(me.x, me.y, me.z,
      controls.yaw, controls.pitch, boom, refreshTargets());
    aimPoint(view, aimWorld);
    meAvatar.getMuzzleWorld(muzzleWorld);
    const w = weaponOf(weaponType);
    const n = w.mag - mag + 1;
    // P314g: spread is laid out in the TARGET PLANE and solved through gravity
    // + drag, exactly like the authority (see server fire()). The old code
    // jittered the BARREL and let the arc fall where it wanted, which put the
    // whole pattern below the circle at range.
    //
    // P401 — the launch origin must be the SAME point `aimAt` solved from.
    //  • Cursor view: `aimAt` uses the shoulder, so firing from the crown
    //    (0.8 m lower, 0.5 m to the side) sends the round down a parallel line
    //    that misses by half a metre at contact range — measured 0/8 hits at
    //    0.8 m with the reticle dead on the chest.
    //  • Third person, hugging body: the crown sits level with or BEHIND the
    //    target (skinned muzzle reaches 0.75–1.3 m, collision stops a zombie at
    //    ~0.75 m), so `muzzle → aim` degenerates and the round leaves away from
    //    the reticle. Inside `CLOSE_LAUNCH_DIST` the shoulder is again correct —
    //    the parallax the crown cancels is sub-millimetre there.
    // The authority applies the identical rule (server fire()).
    const muzzleDist = Math.hypot(
      aimWorld[0] - muzzleWorld.x,
      aimWorld[1] - muzzleWorld.y,
      aimWorld[2] - muzzleWorld.z,
    );
    let ox = muzzleWorld.x;
    let oy = muzzleWorld.y;
    let oz = muzzleWorld.z;
    if (controls.topDown || muzzleDist < CLOSE_LAUNCH_DIST) {
      shoulderPoint(me.x, me.y, me.z, controls.yaw, launchScratch);
      ox = launchScratch[0];
      oy = launchScratch[1];
      oz = launchScratch[2];
    }
    launchVec.set(ox, oy, oz);
    const aimDist = Math.hypot(aimWorld[0] - ox, aimWorld[1] - oy, aimWorld[2] - oz);
    const baseX = (aimWorld[0] - ox) / Math.max(1e-3, aimDist);
    const baseY = (aimWorld[1] - oy) / Math.max(1e-3, aimDist);
    const baseZ = (aimWorld[2] - oz) / Math.max(1e-3, aimDist);
    // P324: remember the sight line so an incoming authority impact can be
    // measured against it (`shotLog[].off`, metres, + = above the crosshair).
    {
      shotRay.ox = ox; shotRay.oy = oy; shotRay.oz = oz;
      shotRay.dx = baseX; shotRay.dy = baseY; shotRay.dz = baseZ;
      let ux = -baseY * baseX;
      let uy = 1 - baseY * baseY;
      let uz = -baseY * baseZ;
      const ul = Math.hypot(ux, uy, uz) || 1;
      shotRay.ux = ux / ul; shotRay.uy = uy / ul; shotRay.uz = uz / ul;
      shotRay.dirLen = 1;
    }
    const pellets = w.pellets || 1;
    const seed = Math.floor(performance.now() * 1000);
    // P437: hand the SAME seed to the authority with the shot report, so both
    // ends draw the round from one number instead of two.
    pendingSeeds.push(seed);
    if (pendingSeeds.length > 8) pendingSeeds.splice(0, pendingSeeds.length - 8);
    const tracerRule = debugAllTracers ? true : pellets > 1 ? n % 3 === 0 : n % 4 === 0 || n > w.mag - 3;
    // P317: same lift as the authority — the reticle's bottom vertex is the aim
    // point, so the pattern rides one radius up and stays inside the circle.
    // P332: the cone comes from the burst CLOCK (`spreadMoaAt`), not from a
    // per-shot increment, and the round is laid out BEFORE the clock records it
    // — that is the P331 fix: the first round of a burst is pure base spread.
    const fireNow = performance.now() / 1000;
    const fireMoa = spreadMoaAt(me.spread, weaponType, fireNow);
    const fireCtx = {
      aiming: controls.aiming,
      scoped,
      speed: Math.hypot(me.vx, me.vz),
      burst: me.burst,
      spreadMoa: fireMoa,
      distance: view.dist,
      breath: breathFactor(me.id),
    };
    const lift = spreadRadius(weaponType, fireCtx);
    ringAtFirePx = lift * reticlePxPerRad;
    // P331 debug mirror: the exact inputs the cone was laid out with, so a probe
    // can answer "why is this round outside the circle I was shown" without
    // re-deriving them from the HUD (which samples a DIFFERENT moment).
    xhairDbg.fire = {
      speed: Math.hypot(me.vx, me.vz),
      burst: me.burst,
      spreadMoa: fireMoa,
      ringPx: ringAtFirePx,
      ringMoa: (lift / 0.0002908882),
    };
    fireLog.push({ ...xhairDbg.fire, at: performance.now() });
    if (fireLog.length > 12) fireLog.shift();
    // P324: the barrel is only elevated for the weapon's ZERO range. Past it the
    // group keeps its angular size but rides the zero line, so the rounds fall
    // below the crosshair and the player has to hold over.
    const liftDist = zeroedAimPoint(
      ox, oy, oz,
      aimWorld[0], aimWorld[1], aimWorld[2],
      zeroRange(weaponType), zeroAim,
    );
    for (let p = 0; p < pellets; p++) {
      const [sx, sy, sz] = spreadOffset(weaponType, seed + p * PELLET_SEED_STEP, {
        aiming: controls.aiming,
        speed: Math.hypot(me.vx, me.vz),
        burst: me.burst,
        spreadMoa: fireMoa,
        distance: view.dist,
        breath: breathFactor(me.id),
        pellet: p,
        // P319: same round-of-magazine key as the authority, so the "之" path
        // matches on both ends (the server counts w.mag − ammo, i.e. 0-based).
        shot: n - 1,
      }, [baseX, baseY, baseZ], lift);
      solveLaunchDir(
        ox, oy, oz,
        zeroAim[0] + sx * liftDist,
        zeroAim[1] + sy * liftDist,
        zeroAim[2] + sz * liftDist,
        w.speed, w.drag, shotDirOut,
      );
      shotDir.set(shotDirOut[0], shotDirOut[1], shotDirOut[2]);
      tracers.launch(launchVec, shotDir, w.speed, 0, tracerRule, w.drag);
    }
    // P324 probe/debug mirrors: how far the barrel was allowed to compensate for
    // and how far it actually had to tilt above the sight line. `liftDist <
    // aimDist` means the target sits past the zero range — holdover from here on.
    const cosElev = shotDirOut[0] * baseX + shotDirOut[1] * baseY + shotDirOut[2] * baseZ;
    xhairDbg.zero = zeroRange(weaponType);
    xhairDbg.aimDist = aimDist;
    xhairDbg.liftDist = liftDist;
    xhairDbg.elevMoa = (Math.acos(Math.max(-1, Math.min(1, cosElev))) / 0.0002908882);
  };

  // ---------------------------------------------------------------- server truth
  let truthSmoothX = me.x;
  let truthSmoothZ = me.z;
  let truthSmoothInit = false;
  /** QA/probe only: skip authority position correction so a teleported
   *  probe can hold a fixed viewpoint for long measurements. hp/alive
   *  still flow through. */
  let truthFrozen = false;
  /** P278: read-only measurement mirrors for the netcode probe. `dragMps` is
   *  how fast the authority correction moved the body this frame; `dragAlong`
   *  is that correction projected on the travel direction — negative means the
   *  correction was pulling BACKWARDS while the player walked forward, which is
   *  the "rubber-band drag" the user feels. */
  const netDebug = { dist: 0, dragMps: 0, dragAlong: 0, snaps: 0 };
  /** P314f: authority impact points (ring-fill probe); capped, debug only. */
  const shotLog: { x: number; y: number; z: number; r: number; rf?: number; along?: number; off?: number; t: number }[] = [];
  /** P318: ring radius (px) the last local round was solved against. */
  let ringAtFirePx = 0;
  /** P331: the last 12 shots' cone inputs, for probe-side burst forensics.
   *  Aliased to the `__tf.xhair.fireLog` array so the probe reads the SAME one
   *  the game pushes into (a second literal here would silently never fill). */
  const fireLog = xhairDbg.fireLog;
  /** P324: sight line of the last local round (unit dir + the perpendicular
   *  "up" used to sign the impact residual in shotLog). */
  const shotRay = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 1, dz: 0, ux: 0, uy: 0, uz: 0, dirLen: 0 };
  // Its own global, not `__laasDbg`: the LAAS scene REPLACES that object during
  // build (`__laasDbg = { engine, sunSky, … }`), which wipes anything merged in
  // before it. `__tf` survives for the whole session.
  (window as unknown as { __tf?: Record<string, unknown> }).__tf = {
    me, netDebug, net, xhair: xhairDbg, holes: bulletHoles, camera, shotLog, avatar: meAvatar,
    // P343: the live cone handed to PostStack.setTorchBeam — probes read
    // gain/len/tan here instead of digging through the render pipeline.
    beam: torchBeamWorld,
    // P394: top-down occlusion — the culler's per-body state plus the knobs.
    // P410b: `obstacleTable` lets probes scan the baked trunks/rocks/props for
    // a staging spot without dragging the whole array across the bridge.
    occ: { settings: occlusionSettings, culler: occ, obstacleTable },
    // P395: canopy clear-out state (probes read the eased gain + the metre
    // knobs; `gain` is a getter so it tracks the frame the probe lands on).
    // P410: `cpu` is the readback grid the x-ray verdicts sample — a probe
    // finds crown cells with it instead of guessing where a forest is.
    canopy: {
      get gain(): number { return canopyGainSmooth; },
      knobs: canopyKnobs,
      setKnobs: setCanopyKnobs,
      /** P411: the translucent-occluder knobs (enabled + surviving alpha). */
      settings: canopySettings,
      cpu: canopyCpu,
      coverageAt: canopyCoverageAt,
      /** −1 = follow the view mode; 0/1 = force (probe A/B on one viewpoint) */
      override: (v: number): void => { canopyGainOverride = v; },
    },
    // P394: the instanced population (interpolated slot state + drawn scales).
    mobs,
    // P420: the corpse pass, plus a staging hook so the near tier can be looked
    // at (and probed) without waiting for a real kill: `__tf.ragdolls.demo(6)`
    // drops six bodies on the terrain in front of the camera.
    ragdolls: {
      field: ragdolls,
      get stats() { return ragdolls.stats; },
      // P421: how hard a round shoves a corpse, kg·m/s per pellet. Tune live
      // instead of rebuilding: `__tf.ragdolls.impulse = 40` makes a corpse jump.
      get impulse() { return ragdollImpulse; },
      set impulse(v: number) { ragdollImpulse = Math.max(0, Number(v) || 0); },
      // P425: `radius` is the staging ring, so a recorder can cluster the
      // bodies inside one frame instead of spreading them over 9 m.
      demo: (n = 6, radius = 4.5): number => {
        const p = camera.position;
        let made = 0;
        for (let i = 0; i < n; i++) {
          const a = (i / Math.max(1, n)) * Math.PI * 2;
          const x = p.x + Math.cos(a) * radius;
          const z = p.z + Math.sin(a) * radius;
          const id = 90000 + i;
          ragdolls.spawn(id, 1 + (i % 3), x,
            terrainHeight(x, z) + 0.9, z, a, enemyBodyScale(id), SLOT_CLIPS.death[0] ?? 0);
          made++;
        }
        return made;
      },
    },
    // F1 QA panel + probes share this: `__tf.debug.allTracers(true)`.
    debug: debugApi,
  };
  let wasAlive = true;
  let netAccum = 0;

  // ---------------------------------------------------------------- key bindings
  const onKey = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    if (e.code === 'Digit1') requestWeapon('carbine');
    else if (e.code === 'Digit2') requestWeapon('rifle');
    else if (e.code === 'Digit3') requestWeapon('smg');
    else if (e.code === 'Digit4') requestWeapon('shotgun');
    else if (e.code === 'KeyR') {
      if (controls.reload) startLocalReload();
    }
  };
  window.addEventListener('keydown', onKey);

  // ---------------------------------------------------------------- HUD

  /* P314 — the reticle ring now tracks the cone it claims to draw.
   *
   * Two things were wrong with `--gap = max(2, spread * 900)`:
   *   1. 900 px/rad is blind to the frame box. P311 locked 16:9 but the window
   *      height (and therefore the projected size of a radian) still varies,
   *      so the circle meant a different angle on every screen.
   *   2. The 2 px floor swallowed every non-firing state: a carbine's 4 MOA
   *      standing cone is ~0.65 px at 720p, so idle / walking / ADS all snapped
   *      to the SAME 4 px dot — the ring looked frozen and hid behind the 7 px
   *      ticks. Only the spray bloom ever opened it.
   *
   * P314b (owner: "散布按照各种武器的精度作为基础，再结合呼吸后坐力等因素，
   * 站姿首发的散布太大了") — the circle is now a PURE LINEAR projection of
   * the real cone; the only remaining liberty is one GLOBAL, uniform
   * magnification so the 4 MOA standing cone isn't sub-pixel:
   *
   *     radiusPx = max(FLOOR, gain * aimRadius * pxPerRad + conePx)   (retired)
   *
   * Every term of `spread` still behaves exactly as the authority models it —
   * per-weapon mechanical precision × movement × bloom (recoil) × breathing ×
   * traced-range — because nothing distorts the ratio any more. The previous
   * build compressed it with a 0.55 power, which inflated the standing cone ~10×
   * and bent breath/recoil response out of proportion; that is what the owner
   * rejected.
   *
   * P314c (owner: "首发散布圈瞄准近距离还是很大") — two more liberties removed:
   *
   *   1. The pellet cone was being magnified by the same legibility gain as the
   *      aim error. A 00-buck pattern is a BARREL property: at 20 m it really is
   *      ~30 cm of radius, so ×4 made it read as a dinner plate at contact
   *      range. The cone is now projected 1:1; only the AIM ERROR (the part the
   *      shooter's hold and the weapon's MOA spec describe) gets the gain.
   *   2. The four ticks were a fixed 7 px, so the whole crosshair spanned
   *      gap+7 px and never visibly changed while the ring hid inside the tick
   *      roots — the thing that "looked large and frozen" was the arms, not the
   *      circle. Tick length now travels 2.5 → 7 px with the radius, so a tight
   *      first shot reads as a compact plus that opens up under bloom.
   *
   * The `max(realPx)` guard is folded into the gain (> 1), so the P136
   * invariant (drawn circle ⊇ real cone) still holds.
   *
   * P314f (owner: "子弹散布目前没有按照散布圈分布") — the gain and the floor were
   * both lies, and the owner saw through them: at 720p one radian is ~677 px,
   * so a carbine's 2.5 MOA standing cone is **0.23 px** at close range while
   * the ring was drawing 2 px (≈9× too big) and 4× the cone everywhere else.
   * Rounds go where the cone says, so every hole landed in a dot at the centre
   * of a circle that promised a spread. Both crutches are gone:
   *
   *     radiusPx = spread * pxPerRad          (exact, nothing else)
   *
   * Legibility moved entirely into the TICKS, which already travel with the
   * radius and keep a 2.5 px minimum, so a tight gun reads as a small plus.
   * The ring is only drawn once it is a real, visible circle (>= 1.2 px):
   * before that a "circle" would be a 2-3 px blob claiming a spread the gun
   * does not have. Honest and, at these MOA values, correct: a carbine at 8 m
   * really does put every round through one hole.
   *
   * The bottom-vertex anchor (P314e) briefly degenerated into a centred circle
   * under P314f, and P316 restores it for real: `--base` is pinned to 0 (the aim
   * point) and the ring grows upward out of it. In exchange the lowest half of
   * the cone falls outside the ring during bloom — the owner's explicit call
   * ("锚点+弹着居中") after being shown that the two cannot both hold.
   * P322: the draw floor (`minRingPx`), stroke alpha and a debug display gain
   * live in `./reticle` so the F1 panel can tune them live. */
  let reticlePxPerRad = 680;
  let reticleScaleTimer = 0;

  /** px per radian at the screen centre, from the camera's own vertical FOV. */
  const measureReticleScale = (): void => {
    const h = renderer.domElement.getBoundingClientRect().height || 720;
    const halfFov = (camera.fov * Math.PI) / 360;
    reticlePxPerRad = h / 2 / Math.max(1e-3, Math.tan(halfFov));
  };

  measureReticleScale();

  /**
   * P393d: MOA → metres at the aim point → px at the aim point's depth.
   * The overhead rig looks at the ground from an angle, so the honest ring is
   * the target-plane circle the cone implies, projected where it lands — it
   * grows toward the far edge of the frame exactly like the real group does.
   * `reticlePxPerRad` is the focal length in px (h/2 / tan(fov/2)), so
   * focal ÷ depth is px per metre at the aim point; the camera pitch and the
   * cursor-dependent distance both flow through that one division.
   */
  const tdShoulder: [number, number, number] = [0, 0, 0];
  const topDownRingPx = (spread: number): number => {
    const d = xhairDbg.td;
    shoulderPoint(me.x, me.y, me.z, controls.yaw, tdShoulder);
    const aimDist = Math.max(0.5, Math.hypot(
      d.tx - tdShoulder[0], d.ty - tdShoulder[1], d.tz - tdShoulder[2],
    ));
    const e = camera.matrixWorld.elements;
    // The camera forward is the −Z basis column of matrixWorld; the depth of
    // the aim point along it is what the projection divides by.
    const depth = Math.max(1, (d.tx - camera.position.x) * -e[8]
      + (d.ty - camera.position.y) * -e[9]
      + (d.tz - camera.position.z) * -e[10]);
    return Math.tan(spread) * aimDist * (reticlePxPerRad / depth);
  };

  const hudTick = (dt: number, tdView: boolean): void => {
    // P435: inside the scope the 2D optics replace the ADS ring — the world
    // crosshair would fight the mil-dot reticle drawn on the lens.
    hud.classList.toggle('scoped', scoped);
    // P392: in the top-down view the crosshair is welded to the MOUSE, not to
    // the screen centre and not to the projected aim point — the owner's call
    // ("准星跟随屏幕中鼠标的位置"): the cursor IS the aiming finger, so the
    // reticle lives wherever it lives. The solved aim point (chest snap, the
    // aimMin ring) still decides where the ROUNDS go; P393d: the ring's SIZE
    // is the cone converted to metres at the aim distance (see topDownRingPx).
    if (tdView) {
      // The cursor is stored in window pixels; the picture is a centred 16:9
      // box, so subtract the letterbox bars before measuring from the centre.
      const box = frameBox();
      const halfW = box.width * 0.5;
      const halfH = box.height * 0.5;
      // P400 (owner: "没看出有准星吸附锁定的效果") — the reticle rides the SOLVED
      // AIM POINT, not the raw cursor. With nothing near the cursor the two are
      // the same pixel: the aim IS the cursor ray's ground hit, projected back,
      // so sweeping empty ground moves nothing. The moment the soft band or the
      // hard radius bites, the aim point leaves the cursor ray and the crosshair
      // visibly SLIDES onto the body — before this the pull only steered the
      // rounds while the reticle stayed glued to the mouse, i.e. the magnetism
      // had no visual at all.
      const d = xhairDbg.td;
      let xoff: number;
      let yoff: number;
      if (d.on) {
        tdProj.set(d.tx, d.ty, d.tz).project(camera);
        xoff = Math.max(-halfW, Math.min(halfW, tdProj.x * halfW));
        yoff = Math.max(-halfH, Math.min(halfH, -tdProj.y * halfH));
      } else {
        // Aim not solved yet (cursor outside the picture, ADS morph): park the
        // reticle on the cursor so it never freezes somewhere stale.
        xoff = Math.max(-halfW, Math.min(halfW, controls.cursor.x - box.barX - halfW));
        yoff = Math.max(-halfH, Math.min(halfH, controls.cursor.y - box.barY - halfH));
      }
      // Only touch the style when the pixel actually moved: this runs every
      // frame and a redundant setProperty still costs a style recalc.
      if (Math.abs(xoff - tdXoff) > 0.1 || Math.abs(yoff - tdYoff) > 0.1) {
        tdXoff = xoff;
        tdYoff = yoff;
        document.body.style.setProperty('--xoff', `${xoff.toFixed(1)}px`);
        document.body.style.setProperty('--yoff', `${yoff.toFixed(1)}px`);
      }
      // P400: lock cue — warm ticks plus a bracket ring that blooms out of the
      // reticle, so even in peripheral vision "the crosshair caught something"
      // reads without watching the cursor. On at a hard body or 0.35 pull, off
      // at 0.22, so a sweep along the band's edge cannot strobe it.
      const lockNow = d.on && (d.target !== 0 || d.snap >= 0.35);
      const lockHold = tdLockHeld
        ? d.on && (d.target !== 0 || d.snap >= 0.22)
        : lockNow;
      if (lockHold !== tdLockHeld) {
        tdLockHeld = lockHold;
        document.body.classList.toggle('td-lock', lockHold);
      }
    } else if (tdXoff !== 0 || tdYoff !== 0 || tdLockHeld) {
      tdXoff = 0;
      tdYoff = 0;
      document.body.style.setProperty('--xoff', '0px');
      document.body.style.setProperty('--yoff', '0px');
      if (tdLockHeld) {
        tdLockHeld = false;
        document.body.classList.remove('td-lock');
      }
    }
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0) toastEl.style.opacity = '0';
    }
    if (hitTimer > 0) {
      hitTimer -= dt;
      if (hitTimer <= 0) hitmark.style.opacity = '0';
    }
    // P412: the taken-damage vignette. `damageFlash` is armed by net.onHit; it
    // used to be write-only, so the edges never reddened. One opacity write per
    // 1% change instead of one per frame.
    if (damageFlash > 0) {
      damageFlash = Math.max(0, damageFlash - dt);
      const a = Math.min(1, damageFlash / DMG_FLASH_SECONDS);
      if (Math.abs(a - dmgAlpha) > 0.01 || (a === 0 && dmgAlpha !== 0)) {
        dmgAlpha = a;
        dmgEl.style.opacity = a.toFixed(2);
      }
    }
    if (ammoDirty) {
      ammoDirty = false;
      const w = weaponOf(weaponType);
      ammoMagEl.textContent = String(mag);
      ammoResEl.textContent = String(reserve);
      ammoNameEl.textContent = w.name;
      reloadBar.style.display = reloading ? 'block' : 'none';
    }
    if (reloading) {
      reloadFill.style.width = `${100 * (1 - reloadLeft / Math.max(0.01, reloadDur))}%`;
    }
    const hpNow = Math.max(0, Math.min(100, me.hp));
    if (Math.abs(hpNow - hpShown) > 0.05) {
      hpShown = hpNow;
      hpFill.style.width = `${hpNow}%`;
    }
    if (!meAlive !== deadShown) {
      deadShown = !meAlive;
      deadEl.style.display = meAlive ? 'none' : 'block';
    }
    // P314: same inputs the AUTHORITY uses — including the traced range, which
    // the old call omitted (the server multiplies the cone by up to 1.5× at
    // long range, so the drawn circle was smaller than the real cone and
    // rounds could land outside it).
    const spreadCtx = {
      aiming: controls.aiming,
      scoped,
      speed: Math.hypot(me.vx, me.vz),
      burst: me.burst,
      // P332: the same clock reading the next round will use, so the circle is
      // literally the cone the trigger promises.
      spreadMoa: spreadMoaAt(me.spread, weaponType, performance.now() / 1000),
      breath: breathFactor(me.id),
      distance: crosshairDist,
    };
    const spread = spreadRadius(weaponType, spreadCtx);
    // P323: the same budget, itemised in MOA for the F1 panel — one source of
    // truth for both the drawn circle and the printed numbers.
    const dispMoA = dispersion(weaponType, spreadCtx);
    const toMoA = 1 / 0.0002908882;
    xhairDbg.disp = {
      mech: dispMoA.mech * toMoA,
      hold: dispMoA.hold * toMoA,
      breath: dispMoA.breath * toMoA,
      move: dispMoA.move * toMoA,
      bloom: dispMoA.bloom * toMoA,
      curve: dispMoA.curve,
      recoil: dispMoA.bloom * toMoA,
      pellet: dispMoA.pellet * toMoA,
      total: dispMoA.total * toMoA,
      // P330: 0 when the ceiling is off or not reached; otherwise the ceiling
      // itself, so the panel can say "被上限压住" instead of silently printing a
      // total that no longer equals the sum of the terms above it.
      cappedMoa: dispMoA.capped ? dispMoA.cap : 0,
    };
    // re-measure the projection a few times a second (resize / frame-box change)
    reticleScaleTimer -= dt;
    if (reticleScaleTimer <= 0) {
      reticleScaleTimer = 0.25;
      measureReticleScale();
    }
    // P314f: the drawn radius IS the cone, projected. No gain, no floor — a
    // round can land at spread * pxPerRad and the circle now shows exactly
    // that, so the holes fill the ring instead of hiding in its centre.
    // P322: the F1 panel may scale the DRAWING (debug only, default 1) — the
    // cone itself is untouched.
    // P393d (owner: "把 moa 换算成距离影响准星圈大小"): the centre-of-screen
    // px-per-radian says nothing in the top-down view — the same MOA drew
    // identically at the near edge and the far edge of the frame, while the
    // real target-plane circle grows linearly with distance. Convert the SAME
    // total spread (breath / move / bloom are all inside it, untouched) the
    // way the authority lays it out in `launchLocalRound`: linear radius
    // tan(spread)×muzzle→aim, projected at the aim point's depth
    // (focal px ÷ depth = px per metre there). Third-person keeps the old
    // angular projection — there the screen centre IS the aim direction.
    const radiusPx = tdView && xhairDbg.td.on
      ? topDownRingPx(spread) * reticleTuning.displayGain
      : spread * reticlePxPerRad * reticleTuning.displayGain;
    // ticks travel with the radius so a tight shot is a compact plus, not a
    // fixed-size crosshair that swallows the ring
    const tickPx = Math.min(7, Math.max(2.5, 1.6 + radiusPx * 0.38));
    if (Math.abs(radiusPx - gapShown) > 0.02) {
      gapShown = radiusPx;
      crosshairEl.style.setProperty('--gap', `${radiusPx.toFixed(2)}px`);
    }
    if (Math.abs(tickPx - tickShown) > 0.02) {
      tickShown = tickPx;
      crosshairEl.style.setProperty('--tick', `${tickPx.toFixed(2)}px`);
    }
    // P316 (owner: "散布圈没有了…底部顶点为轴心外扩"): the ring's BOTTOM VERTEX is
    // pinned to the aim point and the circle grows UPWARD out of it, which reads
    // as muzzle climb. Consequences, accepted by the owner: the cone is centred
    // on the aim ray, so during bloom the lower half of the group sits outside
    // the circle's bottom edge. Idle/walk rings stay sub-pixel and are faded,
    // so the anchor is only ever seen on a grown circle. (--base itself is set
    // once, where the element is looked up — it is a constant.)
    // P321 (owner: "呼吸还是想用准星圈放大缩小模拟") — breathing is on the RADIUS
    // channel again: `spread` above already carries `breathFactor` from
    // aimRadius(), so the circle itself inhales/exhales (±22 %, 4 s) while the
    // ticks stay welded to the aim point. No positional drift.
    // P322: threshold and stroke alpha are panel knobs. P323: the circle FADES
    // in over the last 30 % below the floor instead of snapping on — with a
    // 1.1 px standing cone that pulses ±22 %, a hard cutoff flickered.
    const floorPx = reticleTuning.minRingPx;
    const fadePx = Math.max(1e-3, floorPx * 0.3);
    const ringFade = Math.max(0, Math.min(1, (radiusPx - (floorPx - fadePx)) / fadePx));
    const ringA = ringFade > 0 ? reticleTuning.ringAlpha * ringFade : 0;
    if (Math.abs(ringA - ringShown) > 0.004) {
      ringShown = ringA;
      crosshairEl.style.setProperty('--ring-a', ringA.toFixed(3));
    }
    if (xhairDbg) {
      xhairDbg.gap = radiusPx;
      xhairDbg.spread = spread;
      xhairDbg.pxPerRad = reticlePxPerRad;
      xhairDbg.tick = tickPx;
      xhairDbg.ring = ringFade > 0.02;
      xhairDbg.burst = me.burst;
      xhairDbg.dist = crosshairDist;
    }
    if (statsEl) {
      const fpsNow = Math.round(engine.stats.fps);
      if (fpsNow !== fpsShown) {
        fpsShown = fpsNow;
        statsEl.textContent = `${fpsNow} fps`;
      }
    }
  };

  // ------------------------------------------------------- P392 top-down aim
  /**
   * Cursor → world → `yaw`/`pitch`.
   *
   * Runs BEFORE everything that reads the aim (holster probe, convergence,
   * trigger, uplink), so from here on the frame is the same third-person frame
   * with different angles: the cone, the launch solve and the authority's own
   * `viewPoint` all keep working unchanged.
   *
   * The angles are solved from the SHOULDER, not the body centre, because that
   * is where the sight line starts once the boom is subtracted.
   */
  const solveTopDownAim = (dt: number): void => {
    const box = frameBox();
    // The cursor is stored in window pixels; the picture is a centred 16:9 box.
    const fx = Math.max(0, Math.min(box.width, controls.cursor.x - box.barX));
    const fy = Math.max(0, Math.min(box.height, controls.cursor.y - box.barY));
    const ndcX = (fx / box.width) * 2 - 1;
    const ndcY = 1 - (fy / box.height) * 2;
    const aspect = box.width / Math.max(1, box.height);
    // P417 (owner: "准星距离玩家越远，相机会跟随过去，并且稍微抬高相机高度"):
    // PASS 1 says how far the picture should trail, and it must be measured on
    // the UNPANNED rig — the pan moves the camera, which moves where this same
    // pixel lands, so measuring the trail off the panned view feeds back into
    // itself and walks to the cap. Terrain only (coarse step, short range): the
    // trail is a distance, not a body hit.
    topDownRig(me.x, me.y, me.z, tdRig);
    topDownRay(ndcX, ndcY, aspect, tdRay);
    if (topDownSettings.panFollow > 1e-4 && topDownSettings.panMaxM > 1e-3) {
      const panT = rayGround(
        tdRig.cx, tdRig.cy, tdRig.cz, tdRay[0], tdRay[1], tdRay[2], tdPanProbeRange(), 1.5,
      );
      stepTopDownPan(
        me.x, me.z,
        tdRig.cx + tdRay[0] * panT,
        tdRig.cz + tdRay[2] * panT,
        dt,
      );
    } else {
      // Trail switched off: no march, just ease whatever is left back to zero.
      stepTopDownPan(me.x, me.z, me.x, me.z, dt);
    }
    clampPanToFrame(topDownPan, me.x, me.y, me.z, aspect);
    // PASS 2 is the panned rig: the same cursor pixel, traced from where the
    // camera ACTUALLY is, so the aim point stays under the mouse (and the
    // crosshair therefore does not drift away from it while the camera moves).
    topDownRig(me.x, me.y, me.z, tdRig, topDownPan.x, topDownPan.z, topDownPan.lift);
    topDownRay(ndcX, ndcY, aspect, tdRay);
    // Terrain first: a body may only win if it is NEARER than the ground behind
    // it. 0.6 m march — the ray is steep, so a fine step costs almost nothing.
    const groundT = rayGround(
      tdRig.cx, tdRig.cy, tdRig.cz, tdRay[0], tdRay[1], tdRay[2], TD_RAY_RANGE, 0.6,
    );
    topDownHover(
      tdRig.cx, tdRig.cy, tdRig.cz, tdRay[0], tdRay[1], tdRay[2], groundT,
      net.mobs.values(), tdHover,
    );
    // Keep the aim point off the boots: under ~1.2 m the solved pitch runs into
    // the 60° depression clamp and the crosshair would stop following the mouse.
    let { x: tx, y: ty, z: tz } = tdHover;
    const dx = tx - me.x;
    const dz = tz - me.z;
    const flat = Math.hypot(dx, dz);
    if (flat < topDownSettings.aimMin) {
      if (flat > 1e-3) {
        const k = topDownSettings.aimMin / flat;
        tx = me.x + dx * k;
        tz = me.z + dz * k;
      } else {
        // Directly under the body: push along the last aim heading so the view
        // does not snap to an arbitrary world direction.
        tx = me.x - Math.sin(controls.yaw) * topDownSettings.aimMin;
        tz = me.z - Math.cos(controls.yaw) * topDownSettings.aimMin;
      }
    }
    aimAt(me.x, me.y, me.z, tx, ty, tz, tdAngles);
    controls.yaw = tdAngles.yaw;
    controls.pitch = Math.max(
      -elevationLimitRad(),
      Math.min(depressionLimitRad(), tdAngles.pitch),
    );
    Object.assign(xhairDbg.td, {
      on: true, hovering: tdHover.hit, target: tdHover.target, snap: tdHover.snap,
      tx, ty, tz, yaw: controls.yaw, pitch: controls.pitch,
      panX: topDownPan.x, panZ: topDownPan.z, panLift: topDownPan.lift,
      panT: Math.hypot(topDownPan.x, topDownPan.z) / Math.max(1e-3, topDownSettings.panMaxM),
      // P417c: the affordance the frame clamp left us, 0..1 of `panMaxM`.
      panLimit: topDownPan.limit,
    });
  };

  // ---------------------------------------------------------------- update
  const update = (dt: number): void => {
    controls.update(dt);

    // P392: the top-down view owns the camera pose, the body facing, the trigger
    // gates and the aim. `tdAim` is the subset that also needs the cursor: a
    // probe (or `setPose`) that writes yaw/pitch directly keeps them until the
    // player moves the mouse again.
    const tdView = topDownSettings.enabled && !freeCam && !editFrozen;
    // P393e: right-button ADS inside the top-down view morphs into the
    // third-person ADS boom and its control logic (pointer lock + look deltas);
    // release morphs back. The input layer sees the EFFECTIVE mode through
    // `controls.topDown`, so its mode-flip edge drives the lock, the mouse
    // paths and the overlay with no new flags there.
    const tdAdsActive = tdView && controls.aiming;
    controls.topDown = tdView && !tdAdsActive;
    // P393h: the mode master, ADS included — inside ADS `topDown` is false (the
    // camera is the third-person boom), yet the right button must still read as
    // the top-down click-toggle rather than a hold.
    controls.tdMode = tdView;
    // Leaving the top-down view (panel switch, god mode, editor) must drop the
    // morph factor: it is only eased while `tdView` is on, so a stale 0.8 would
    // survive the whole detour and re-enter the view parked near the ADS boom.
    if (!tdView) tdAdsBlend = 0;
    // P417: leaving the view drops the trail — re-entering must start centred on
    // the body rather than parking the camera wherever the last cursor left it.
    if (!tdView) resetTopDownPan();
    // P393f: on release re-arm the cursor pin (bottom of update re-derives the
    // cursor from the preserved aim); the td solve stays off until the morph
    // settles, so yaw/pitch keep the ADS values during the way back.
    // P393i: NOT when the sprint broke the ADS. The pin projects the ADS aim
    // point onto the screen, which parks the cursor (and the crosshair) at the
    // frame edge for the whole ~0.7 s ease-out — and the player is running,
    // i.e. steering with exactly that crosshair. A sprint cancel keeps the
    // mouse where it was before the weapon came up.
    if (!tdView) tdAimPinPending = false;
    else if (tdAdsWas && !tdAdsActive && !controls.sprint) tdAimPinPending = true;
    if (tdAdsActive) tdAimPinPending = false;
    const tdAim = tdView && controls.cursorActive && !tdAdsActive && tdAdsBlend < TD_MORPH_SETTLE;
    if (tdAim) solveTopDownAim(dt);
    else xhairDbg.td.on = false;

    // P314d (owner: "连射后不会恢复散布精度？") — the quick-fire counter only
    // ever went UP on this side: every local shot added to `me.burst` and
    // nothing ever took it away, so after one magazine the cone (and the
    // reticle) stayed pinned at the ceiling for the rest of the life.
    // P332: the clock now lives in `me.spread` and recovers exactly like the
    // authority's (doc §3: quiet for `delay`, then `rate` MOA/s, round count
    // forgotten after `reset`), so the drawn circle and the fired cone converge
    // again once the gun settles. `me.burst` stays as a read-only mirror.
    const nowS = performance.now() / 1000;
    stepSpread(me.spread, weaponType, nowS);
    me.burst = me.spread.shots;

    if (switchLeft > 0) {
      switchLeft = Math.max(0, switchLeft - dt);
      if (!switchApplied && switchLeft <= SWITCH_IN_SECONDS) {
        switchApplied = true;
        setWeaponType(switchTo);
      }
    }
    const switching = switchLeft > 0;

    // Holster gate: same probe and the same 0.09 s smoothing as the original.
    // P392: skipped in the top-down view. The probe follows the SIGHT RAY, and
    // there the sight ray is aimed at the ground wherever the cursor sits — so
    // pointing at your own feet would stow the weapon. The overhead camera is
    // never hugging a wall, so there is nothing to holster for.
    if (meAlive && !switching && !tdView) {
      const clipBoom = controls.aiming && !wallHolstered ? 3.3 : CAMERA_DISTANCE;
      const clipDist = weaponClipDistance(me.x, me.y, me.z, controls.yaw, controls.pitch, clipBoom, HOLSTER_CLIP_OUT);
      wallHolstered = stepHolsterGate(holsterGate, clipDist, dt);
      if (wallHolstered) faceAimHold = 0;
    } else {
      resetHolsterGate(holsterGate);
      wallHolstered = false;
    }
    const aimHeld = controls.aiming && !wallHolstered;

    // P435: MK14 scope state machine. The wheel pulses come from Controls
    // (`scopePulse`, consumed here): up enters while ADS, down exits. Any
    // interruption — ADS released, reload, weapon switch, death, the overhead
    // view, the F1 knob — drops the scope. Entering hides the body+gun (the
    // camera parks ON the shoulder point, so the head would fill the lens) and
    // shows the 2D optics; both restore on every exit path below.
    {
      const scopePulse = controls.scopePulse;
      controls.scopePulse = 0;
      const scopeMag = (weaponOf(weaponType) as { scope?: number }).scope ?? 0;
      const scopeAllowed = scopeMag > 0 && scopeSettings.enabled && meAlive
        && !reloading && switchLeft <= 0;
      const wantExit = scoped && (scopePulse < 0 || !aimHeld || !scopeAllowed || tdView);
      const wantEnter = !scoped && scopePulse > 0 && aimHeld && scopeAllowed && !tdView;
      if (wantExit || wantEnter) {
        scoped = !scoped;
        if (scoped) showScopeOverlay();
        else hideScopeOverlay();
      }
      // Every frame (not just on transitions): the F1 zoom knob must land in
      // the sensitivity scale the moment it moves, mid-scope included.
      // Look scale rides `controls.lookScale` (0.69 while aiming) — divide by
      // the magnification so one mouse inch moves the reticle the same world
      // angle as it does in plain ADS.
      controls.scopeSensScale = scoped ? 1 / Math.max(1, scopeSettings.zoom) : 1;
      // P436: hide MESHES only — `setVisible(false)` pulls the avatar subtree
      // (muzzle PointLight, built torch SpotLight) out of three's lights node
      // and every lit pipeline recompiles: a 2-7 s freeze per toggle.
      meAvatar.setBodyHidden(scoped);
    }

    const yaw = controls.yaw;
    if (controls.orbiting && !wasOrbiting) orbitMoveYaw = poseYaw;
    wasOrbiting = controls.orbiting;
    // P392: movement is CAMERA-relative in the top-down view (W walks up the
    // screen), not aim-relative — the aim now follows a cursor that can sit
    // anywhere, and aim-relative input would turn "run forward" into "sidestep"
    // the moment the mouse moves.
    // P393g: only while the OVERHEAD rig owns the camera. In the ADS morph the
    // camera turns with the mouse, so W must follow `yaw` like the third-person
    // mode; keyed off `tdView` it kept walking up the fixed overhead screen and
    // made a forward run into a side-step as soon as the player turned.
    const moveYaw = controls.topDown ? topDownMoveYaw() : controls.orbiting ? orbitMoveYaw : yaw;
    const fx = -Math.sin(moveYaw);
    const fz = -Math.cos(moveYaw);
    const rx = Math.cos(moveYaw);
    const rz = -Math.sin(moveYaw);
    const mx = rx * controls.move.x + fx * controls.move.y;
    const mz = rz * controls.move.x + fz * controls.move.y;

    const faceErr = Math.abs(wrapPi(yaw - poseYaw));
    // P392: both posture gates are third-person hand-feel stops — the body has to
    // catch up with a camera that turned. Top-down aims with a cursor on a body
    // that is already facing it, and a fast flick across the field would spend a
    // few frames unable to shoot for no reason a player can see. The authority's
    // elevation window still applies (it is the same `pitch` value).
    const fireFaceReady = tdView || faceErr <= faceGateRad;
    xhairDbg.faceDeg = (faceErr * 180) / Math.PI;
    xhairDbg.faceOk = fireFaceReady;
    // P336: same gate on the vertical axis. The body's actual aim pitch is the
    // camera pitch clamped to the spine's travel; everything past that is the
    // gun failing to follow, so only the overhang is charged to the gate.
    const spineMax = spinePitchMaxRad();
    const bodyPitch = Math.max(-spineMax, Math.min(spineMax, controls.pitch));
    const pitchErr = Math.abs(controls.pitch - bodyPitch);
    const firePitchReady = tdView || pitchErr <= pitchGateRad;
    xhairDbg.pitchDeg = (pitchErr * 180) / Math.PI;
    xhairDbg.pitchOk = firePitchReady;

    // Editor god-mode: the body is frozen — no input pass, no integration, no
    // prediction. Sending a zeroed uplink instead would still let the
    // authority's own gravity/slide move the body a few centimetres and drag
    // the flying camera's reference with it.
    const moveInput = editFrozen
      ? null
      : passInput(me, {
        mx, mz, yaw, pitch: controls.pitch,
        sprint: controls.sprint,
        fire: controls.fire && meAlive && !switching && !wallHolstered,
        aiming: aimHeld && meAlive && !switching,
      });
    // P391: pass the nearby living bodies so the prediction blocks the same way
    // the authority does. Slot positions are last frame's interpolation — the
    // server also resolves against the previous tick's near tier, so both sides
    // work from a one-tick-old actor position and stay within a few centimetres.
    if (meAlive && moveInput) {
      stepPlayer(me, moveInput, dt, mobs.blockersNear(me.x, me.z, mobBlockers));
    }

    // Speed / gait for the frame. Hoisted above the sight-ray cast because the
    // "crosshair on a body" pose (P406) needs both: a sprinting body never
    // shouldered the rifle, and the hold must decay while it does.
    const mySpeed = Math.hypot(me.vx, me.vz);
    const sprinting = controls.sprint && mySpeed > 0.4;
    const myRenderY = me.y;

    // P401: same sight-line origin the shot will use (see CURSOR_SIGHT_BOOM) —
    // the drawn range/cone term must describe the round's own line.
    const sightBoom = controls.topDown
      ? CURSOR_SIGHT_BOOM
      : aimHeld ? 3.3 : CAMERA_DISTANCE;
    const crosshair = viewPoint(me.x, myRenderY, me.z, yaw, controls.pitch,
      sightBoom, refreshTargets());
    // P314: the reticle and the authority must consume the SAME range term
    crosshairDist = crosshair.dist;
    aimPoint(crosshair, torchAimArr);
    torchAim.set(torchAimArr[0], torchAimArr[1], torchAimArr[2]);

    // P406 (owner: "俯视模式以及第三人称模式下，准星指向敌人时，应该切换成
    // 举枪瞄准动画"): a rifle that is pointed at a body is shouldered, whether the
    // player asked for ADS or not. Two sources, one flag:
    //  • cursor view — the same lock the reticle ring shows (`target` hard pick
    //    or `snap` past the ring's own 0.35 threshold);
    //  • third person — the centre line's own body hit. Mob ids live above
    //    `ENEMY_ID_BASE`, so `net.mobs.has` cannot mistake a teammate for one.
    const tdLocked = tdAim && (tdHover.target !== 0 || tdHover.snap >= 0.35);
    const rayMob = crosshair.target !== 0 && net.mobs.has(crosshair.target);
    if (meAlive && !sprinting && !wallHolstered && !switching && (tdLocked || rayMob)) {
      aimOnEnemyHold = AIM_ON_ENEMY_HOLD;
    } else {
      aimOnEnemyHold = Math.max(0, aimOnEnemyHold - dt);
    }
    // Weapon up: the aim clip, the facing lock and the torso pitch layer all key
    // off ONE boolean, so a raised gun can never bend without the clip that
    // matches it (P403's gate still closes the moment the hold expires).
    const aimOnEnemy = aimOnEnemyHold > 0;
    xhairDbg.aimPose = aimOnEnemy ? 1 : 0;
    xhairDbg.aimMob = rayMob ? crosshair.target : 0;

    // P392: in top-down the gun is up by default — there is nothing to holster
    // for, and the pose reads as "shooting stance" because that is what the mode
    // is for. P406: the same applies whenever the crosshair is on a body in the
    // third person — the rifle on screen is already shouldered, so the trigger
    // must not have to wait for a raise that visually already happened.
    const wantStance = (aimHeld || controls.fire || faceAimHold > 0 || aimOnEnemy
      || (tdView && meAlive))
      && meAlive && !controls.sprint && !switching && !wallHolstered;
    raiseT = Math.max(0, Math.min(1,
      raiseT + (wantStance ? dt / raiseReady : -dt / RAISE_DROP)));
    const fireRaiseReady = raiseT >= 1;

    if (controls.torchToggle) {
      controls.torchToggle = false;
      torchOn = !torchOn;
      controls.touchControls.setTorch(torchOn);
    }
    meAvatar.setTorch(torchOn && meAlive);
    // Combat lamp daylight drowning (terrafront main.ts block, P150j/P150m):
    // one sun-derived value drives the tracer lamp, the muzzle-flash lamp and
    // torch eye adaptation. Fire is never OFF — midday drowns it (0.12 floor),
    // night owns the scene. Consumed later this frame by setPose() (the
    // muzzle lamp scales inside avatar update) and tracers.update().
    tracers.darkness = 0.12 + 0.88 * Math.max(0, Math.min(1, (6 - sunState.elevationDeg) / 12));
    MuzzleFx.darkness = tracers.darkness;
    setTorchAdaptation(
      TORCH_ADAPT_MIN
      + (1 - TORCH_ADAPT_MIN) * Math.max(0, Math.min(1, (2 - sunState.elevationDeg) / 14)),
    );

    // Trigger. End-of-reload is server-only: `reloading` is cleared
    // by the ammo packet, never by this local timer.
    const activeWeapon = weaponOf(weaponType);
    const shotInterval = Math.ceil(activeWeapon.cooldown * TICK_RATE) / TICK_RATE;
    const triggerHeld = controls.fire && meAlive && !switching;
    const shotDue = nowS - lastShotAt >= shotInterval;
    // P326/P327: aim window gate. `Controls.pitch` is clamped into
    // [-MAX_ELEVATION_RAD, MAX_DEPRESSION_RAD], so this predicate is normally
    // true — it is the belt to that clamp's braces: a pitch that arrived from
    // somewhere else (respawn packet, orbit exit, a remote-pushed pose) can
    // never squeeze a round out above the shoulder's limit or into the boots.
    // It is also the exact predicate the authority applies, so the two sides
    // cannot disagree about the shot.
    const elevationOk = controls.pitch >= -elevationLimitRad() - 1e-4
      && controls.pitch <= depressionLimitRad() + 1e-4;
    const firing = !editFrozen && triggerHeld && !reloading && !wallHolstered && mag > 0
      && fireFaceReady && fireRaiseReady && firePitchReady && shotDue && elevationOk;
    if (reloading && reloadLeft > 0) reloadLeft = Math.max(0, reloadLeft - dt);
    if (firing) {
      lastShotAt = nowS;
      pendingShots = Math.min(4, pendingShots + 1);
      meAvatar.triggerFire(activeWeapon.cooldown);
      // Report first: the muzzle flash, recoil and round all follow in this
      // same frame, but the audio node is the only thing with a device queue.
      audio.localShot(weaponType);
      faceAimHold = FACE_AIM_HOLD;
      // P331/P332: the round is solved FIRST, then the burst clock records it.
      // Incrementing before `launchLocalRound()` charged the first round of a
      // burst for a shot it had not fired yet — the reticle showed 6.4 MOA and
      // the round used 100. `noteShot` advances n and moves the cone to S(n) for
      // the NEXT round, exactly like the doc's `onShot`.
      launchLocalRound();
      noteShot(me.spread, weaponType, nowS);
      me.burst = me.spread.shots;
      kickCamera(camShake, recoilScale(activeWeapon, controls.aiming, Math.hypot(me.vx, me.vz)));
      mag = Math.max(0, mag - 1);
      ammoDirty = true;
      if (mag === 0) startLocalReload();
    } else if (!triggerHeld) {
      dryToasted = false;
    } else if (triggerHeld && mag <= 0 && !reloading) {
      startLocalReload();
      if (reserve <= 0 && !dryToasted) {
        dryToasted = true;
        toast('弹药耗尽');
      }
    }

    // 30 Hz uplink with the real hand-bone muzzle.
    netAccum += dt;
    if (netAccum >= 1 / TICK_RATE) {
      netAccum = 0;
      meAvatar.getMuzzleWorld(muzzleUplink);
      // While the editor owns the client the body is parked: send a zeroed
      // intent so the authority holds it still, and keep yaw/pitch (the remote
      // avatar should not spin when the camera flies).
      const frozen = editFrozen;
      net.sendInput({
        mx: frozen ? 0 : mx, mz: frozen ? 0 : mz, yaw, pitch: controls.pitch,
        muzzle: [+muzzleUplink.x.toFixed(3), +muzzleUplink.y.toFixed(3), +muzzleUplink.z.toFixed(3)],
        sprint: frozen ? false : controls.sprint,
        // P256: `fire` stays a LEVEL (server stance/snapshot use it), but the
        // rounds themselves ride `shot` as an event count — one per predicted
        // shot since the last uplink. That is what keeps the authority's
        // accepted-round count equal to the shots the player actually heard.
        // P326: an over-elevated trigger is not a firing pose either — the
        // remote body would otherwise lock its facing to a shot nobody fired.
        fire: !frozen && triggerHeld && fireFaceReady && fireRaiseReady && !wallHolstered && elevationOk,
        shot: frozen ? 0 : pendingShots,
        // P437: one seed per reported round, in the same order. The authority
        // drains both together, so round N on the wire and round N in the
        // tracer are the same draw. Omitted when it has nothing pending.
        ...(!frozen && pendingSeeds.length ? { seeds: pendingSeeds.splice(0) } : {}),
        reload: !frozen && (controls.reload || (controls.fire && magServer <= 0)) && meAlive && !switching,
        aiming: !frozen && aimHeld && meAlive && !switching,
        torch: torchOn,
        // P401: cursor-solved aim. The authority must build the sight line from
        // the shoulder for these shots (CURSOR_SIGHT_BOOM), or a steep cursor
        // aim puts the fictional boom camera inside the hill behind the body.
        td: controls.topDown,
        // P406: "the rifle is shouldered because the crosshair is on a body".
        // Cosmetic on the wire: the authority echoes it into the snapshot so
        // teammates see the same aim clip, but it never gates fire/spread.
        aimPose: !frozen && aimOnEnemy,
        // P436: the scope halves the non-barrel accuracy factors in the
        // shared `dispersion()` — the authority must ride the same flag.
        scoped: !frozen && scoped && meAlive,
      });
      pendingShots = 0;
    }

    // Authority correction: low-pass 30 Hz samples, snap only on respawn.
    const truth = net.players.get(net.id);
    if (truth) {
      if (!truthSmoothInit) {
        truthSmoothX = truth.x;
        truthSmoothZ = truth.z;
        truthSmoothInit = true;
      }
      if (!truthFrozen) {
        const beforeX = me.x;
        const beforeZ = me.z;
        const lp = 1 - Math.exp(-dt * 8);
        truthSmoothX += (truth.x - truthSmoothX) * lp;
        truthSmoothZ += (truth.z - truthSmoothZ) * lp;
        const dist = Math.hypot(truthSmoothX - me.x, truthSmoothZ - me.z);
        if (dist > 3.5) {
          me.x = truth.x;
          me.z = truth.z;
          me.vx = 0;
          me.vz = 0;
          truthSmoothX = truth.x;
          truthSmoothZ = truth.z;
          netDebug.snaps++;
        } else if (dist > NET_DEAD_ZONE) {
          // P278: TRUST THE PREDICTION INSIDE THE DEAD ZONE. The old code pulled
          // 19 % of the gap out of the body EVERY frame, even for a 2 cm
          // disagreement — that is a permanent backwards tug applied while the
          // player walks, and at 22–40 fps it reads as "being dragged on a
          // rope". A sub-decimetre gap is indistinguishable on a 1.8 m/s walk;
          // only the EXCESS over the dead zone is corrected, and gently.
          const correct = (1 - Math.exp(-dt * 3.5)) * (1 - NET_DEAD_ZONE / dist);
          me.x += (truthSmoothX - me.x) * correct;
          me.z += (truthSmoothZ - me.z) * correct;
        }
        // P278: log the correction itself, not the smoothed sample.
        const cx = me.x - beforeX;
        const cz = me.z - beforeZ;
        netDebug.dist = dist;
        netDebug.dragMps = Math.hypot(cx, cz) / Math.max(1e-4, dt);
        const spd = Math.hypot(me.vx, me.vz);
        netDebug.dragAlong = spd > 0.2 ? (cx * me.vx + cz * me.vz) / spd : 0;
      }
      me.hp = truth.hp;
      meAlive = truth.alive;
      me.dead = !meAlive;
      if (!meAlive && reloading) {
        reloading = false;
        reloadLeft = 0;
        meAvatar.setReloading(false, 0);
        ammoDirty = true;
      }
      if (meAlive && !wasAlive) {
        magPools.clear();
        switchLeft = 0;
        truthSmoothInit = false;
        // The authority clears lastFire on respawn; mirror it so the first
        // pull on the new life is immediate.
        lastShotAt = -Infinity;
        pendingShots = 0;
      }
      wasAlive = meAlive;
    }

    // Body pose and animation.
    // P131b/P133 (ported from terrafront main.ts): the post-shot courtesy
    // window counts down every frame, and sprint OWNS the posture — while
    // sprint is held the window and the tactical stance die outright, so
    // "fire, release, then sprint inside the window" cannot leave the aim
    // pose hanging on faceAimHold alone.
    faceAimHold = Math.max(0, faceAimHold - dt);
    if (controls.sprint) faceAimHold = 0;
    // P406: `aimOnEnemy` is the third way into "weapon up" — the crosshair is
    // resting on a body, so the rifle is shouldered even in the hip carry.
    const stanceAim = (aimHeld || controls.fire || faceAimHold > 0 || aimOnEnemy)
      && meAlive && !wallHolstered;
    const coverCrab = wallHolstered && controls.aiming;
    let want: number | null = null;
    if (sprinting) want = Math.atan2(-me.vx, -me.vz);
    // P392: the body always faces the crosshair in top-down — the crosshair is
    // the cursor, and a body that keeps its old facing while the cursor sweeps
    // across the field reads as broken instead of as "not aiming".
    else if (tdView && meAlive) want = yaw;
    else if (controls.orbiting) want = stanceAim ? yaw : null;
    else if (stanceAim || coverCrab) want = yaw;
    else if (mySpeed > 0.4) want = Math.atan2(-me.vx, -me.vz);
    if (want !== null) {
      poseYaw += wrapPi(want - poseYaw) * (1 - Math.exp(-dt * (sprinting ? 25 : 12)));
    }
    let moveRel = 0;
    if (!sprinting && mySpeed > 0.05 && (mySpeed > 0.4 || coverCrab)) {
      moveRel = wrapPi(Math.atan2(-me.vx, -me.vz) - poseYaw);
    }
    meAvatar.setAiming(stanceAim);
    // P325: the spine bends to the camera pitch in the hip carry too — the
    // tactical stance is only a subset of "weapon ready".
    // P403: but it is gated to WEAPON UP. A lowered carry must not puppet the
    // torso to the crosshair: the body reads as a person walking with the gun
    // down, not as a torso twisted to look at the horizon the mouse points at.
    // `triggerHeld` (not `firing`) is the predicate on purpose — the trigger
    // raises the torso even while the cooldown withholds a round.
    pitchGateHold = aimHeld || triggerHeld || aimOnEnemy
      ? PITCH_GATE_HOLD
      : Math.max(0, pitchGateHold - dt);
    meAvatar.setAimPitch(meAlive && !sprinting && !wallHolstered
      && (aimHeld || aimOnEnemy || pitchGateHold > 0));
    // P414 (user call): the stowed-walk state (P238/P239) is shelved — walking
    // with the rifle at the thigh is off, so the automatic wall-holster trigger
    // is bypassed. The rig code and the F1 force stay in place so the state can
    // be brought back without re-deriving the layered upper body.
    meAvatar.setLowCarry(lowCarryForce === true);
    document.body.classList.toggle('aiming', aimHeld && meAlive);
    document.body.classList.toggle('orbiting', controls.orbiting && meAlive);

    // Death pose rides the same path as terrafront (main.ts setDead): without
    // it a dead body keeps its last alive stance forever.
    meAvatar.setDead(!meAlive);
    meAvatar.setPose(me.x, myRenderY, me.z, poseYaw, mySpeed, dt, controls.pitch, moveRel, torchAim);
    meAvatar.updateTorchGlare(camera, dt);

    // ---- wading: continuous body wake + per-footfall splash -----------------
    // `legCycles` is the avatar's UNWRAPPED stride phase — one cycle = two
    // steps, so a crossing of each half cycle is one foot planting. Depth comes
    // from the SAME baked water grid the renderer uses (not the SEA_LEVEL
    // reference), so this fires in rivers and lakes at their real level.
    ripples.setCenter(me.x, me.z);
    splashCooldown = Math.max(0, splashCooldown - dt);
    const waterY = waterLevel(me.x, me.z);
    const depth = waterY - me.y;
    // The scan in P352 found water up to 5.2 m deep on this map and
    // `WALK_MIN_HEIGHT` is not referenced anywhere in laas, so the body CAN be
    // fully submerged. The old `depth < 1.6` gate therefore switched the whole
    // interaction OFF in exactly the deepest water instead of degrading it.
    // Now: any depth interacts, but a footfall only prints on the surface while
    // the foot is within reach of it, and a deep body disturbs the surface at
    // the TORSO instead (see the collar block below).
    const wading = meAlive && depth > 0.02;
    // Body wake: the legs displace water along the WHOLE path travelled since
    // the last frame, not only where a foot happens to land (Three.js Water
    // Pro's wake generator: "stamps a disturbance along the path its object
    // travelled since the previous frame"). Amplitude is normalised by the
    // swept distance so a slow drift and a sprint deposit the same depth per
    // metre — otherwise a slow walk digs an ever deeper pit under the body.
    // NOTE: with the capsule profile fixed (1 at the axis, 0 at the radius) the
    // deposit now lands UNDER the body instead of on a ring around it, so the
    // coefficients below are the full on-axis values.
    if (wading && wadePrevValid) {
      const dx = me.x - wadePrevX;
      const dz = me.z - wadePrevZ;
      const moved = Math.hypot(dx, dz);
      if (moved > 1e-3 && moved < 3) {
        const sub = Math.min(1, depth / 0.5);
        const spd = Math.min(1, mySpeed / 2.2);
        const radius = 0.34 + sub * 0.16;
        const perMetre = moved / (2 * radius);
        // P354: the body stamp is now 0.35x what it was, and the pile below is
        // 4x. The ratio is not taste — tools/sim-bow-wake.mjs runs the same
        // wave equation on the CPU and measures the arm: with the old 1:1 pair
        // the Mach cone came out as a pair of TROUGHS (crest height 1–2 mm),
        // and WaterMaterial only paints froth on RAISED water
        // (`wade0.x.max(0)`), so a trough wake is invisible — the arms were
        // there in the field and simply never drew. At 0.35 : 4 the arms are
        // crests of 45 mm near the body falling to 20 mm at 4 m, which the
        // material turns into two broken white lines.
        // The foam energy is cut to 0.35x for the same reason: the old deposit
        // drew a 0.5 m wide white stripe down the centre line, and the arms
        // diverge out of exactly that stripe.
        ripples.addStamp(
          wadePrevX, wadePrevZ, me.x, me.z,
          radius,
          -(0.032 + 0.039 * spd) * (0.3 + 0.7 * sub) * perMetre,
          (0.28 + 0.245 * spd) * sub * perMetre,
        );
        // P354 BOW PILE-UP. A body does not just dig a hole where it stands:
        // the water it displaces has to go somewhere, and it goes FORWARD and
        // sideways, which is what closes the wake into a V. The pile has to be
        // a DIPOLE offset ahead along the direction of TRAVEL (not the aim
        // yaw): walking backwards or strafing must bend the wake the way the
        // body actually moves. With the field's wave speed at 0.55 m/s the cone
        // half-angle is asin(0.55/U) — 22° at a shin-deep wade, 18° on a dry
        // walk — so nothing else has to be faked.
        const ux = dx / moved;
        const uz = dz / moved;
        const bow = radius * 0.85;
        const bx = me.x + ux * bow;
        const bz = me.z + uz * bow;
        ripples.addStamp(
          bx, bz, bx, bz,
          radius * 0.75,
          (0.28 + 0.4 * spd) * (0.3 + 0.7 * sub) * perMetre,
          0.3 * sub * perMetre,
        );
      }
    }
    wadePrevX = me.x;
    wadePrevZ = me.z;
    wadePrevValid = wading;

    // P355: body wetness (P351) removed — the darkened band under the wet line
    // read as a painted decal. Water interaction is now ripples / foam / spray
    // only; nothing on the body material changes.
    audio.wadeLevel(meAlive && depth > 0.02 ? depth : 0, mySpeed);

    // Leg collars: each shin that is in the water keeps a small foam ring and a
    // faint depression where it pierces the surface. This is the single
    // strongest "the body is IN the water" cue — a body-centred wake alone
    // leaves both legs standing on an undisturbed surface. The deposit is
    // accumulated and emitted in fixed quanta so the energy per SECOND is the
    // same at 60 and 120 fps (the field steps at a fixed 1/60 s and consumes
    // one queued stamp per step, so a per-frame constant would halve at
    // 120 Hz).
    if (wading) {
      const sub = Math.min(1, depth / 0.5);
      const spd = Math.min(1, mySpeed / 2.2);
      collarAcc += (0.1 + 0.32 * spd) * (0.35 + 0.65 * sub) * dt;
      if (collarAcc >= COLLAR_QUANTUM) {
        for (const side of [0, 1] as const) {
          if (!meAvatar.footWorld(side, wadeFoot)) continue;
          const fy = waterLevel(wadeFoot.x, wadeFoot.z);
          // Only a leg that actually PIERCES the surface gets a collar: the
          // stamp is 2D, so a ring drawn for a foot 1.5 m down would appear on
          // the surface directly above it, with nothing there to justify it.
          const fSub = fy - wadeFoot.y;
          if (fSub < 0.01 || fSub > LEG_COLLAR_MAX) continue;
          ripples.addStamp(
            wadeFoot.x, wadeFoot.z, wadeFoot.x, wadeFoot.z,
            0.17, -0.004 * sub, COLLAR_QUANTUM,
          );
        }
        // subtract (do not reset) so the average rate is preserved when a
        // frame emits more than one quantum, and clamp so a long stall cannot
        // bank an unbounded amount.
        collarAcc = Math.min(collarAcc - COLLAR_QUANTUM, COLLAR_QUANTUM);
      }
      // P352: past the knees the legs are no longer at the surface — the chest
      // and arms are. Keep one ring where the torso pierces it so a deep body
      // still reads as "in the water" instead of vanishing under a flat sheet.
      if (depth > LEG_COLLAR_MAX) {
        ripples.addStamp(me.x, me.z, me.x, me.z, 0.3, -0.004, COLLAR_QUANTUM);
      }
    } else {
      collarAcc = 0;
    }

    const footHalf = Math.floor(meAvatar.legCycles * 2);
    if (footHalf !== lastFootHalf) {
      lastFootHalf = footHalf;
      if (wading && mySpeed > 0.25) {
        const gain = Math.min(1, mySpeed / 2.2);
        // The burst belongs to the foot that actually planted. Without this the
        // splash and the ring both appeared at the body centre, between the
        // legs, and the two feet were indistinguishable.
        const hasFoot = meAvatar.plantedFoot(wadeFoot);
        const fx = hasFoot ? wadeFoot.x : me.x;
        const fz = hasFoot ? wadeFoot.z : me.z;
        const fWaterY = waterLevel(fx, fz);
        const fDepth = fWaterY - terrainHeight(fx, fz);
        // A footfall more than ~0.9 m under the surface throws nothing up to it.
        if (fDepth > 0.02 && fDepth < 0.9) {
          const sub = Math.min(1, fDepth / 0.5);
          audio.wadeStep(fDepth, gain); // P351: the step is heard as well as seen
          // P288: tighter initial ring (owner: "涟漪范围太大") — energy is
          // concentrated near the foot instead of a wide, slow disc.
          ripples.addStamp(
            fx, fz, fx, fz,
            0.42 + gain * 0.22,
            // P354: 0.6x. The footfall used to dig a 0.15 m deep, 1.1 m wide
            // pit — more water than a boot displaces — and at 0.55 m/s those
            // pits radiate rings strong enough to shred the bow arms (the
            // offline twin measures the arm crest collapsing from 45 mm to
            // 2-14 mm with the old strength). The ring still reads; the wake
            // now survives it.
            -(0.066 + 0.072 * gain) * (0.5 + 0.5 * sub),
            (0.6 + 0.5 * gain) * (0.5 + 0.5 * sub),
          );
          // P287: crown + droplets at the same footfall. Threshold and cooldown
          // keep a gentle potter from throwing a spray every frame; the power
          // follows how much of the leg is in the water — ankle-deep throws a
          // small ring, knee-deep throws a wall.
          if (mySpeed > 1.1 && splashCooldown <= 0) {
            splash.spawn(renderer, fx, fWaterY, fz, (0.35 + 0.45 * sub) * (0.7 + 0.3 * gain), me.vx, me.vz);
            // QA: how far the burst landed from the BODY centre, sampled at the
            // instant of the spawn. Comparing the burst to the foot read back
            // later is meaningless — the foot has walked on by a cooldown.
            burstBodyOffset = Math.hypot(fx - me.x, fz - me.z);
            burstCount++;
            splashCooldown = 0.38;
          }
        }
      }
    }
    ripples.tick(renderer, dt);
    splash.update(renderer, camera, dt);

    // P394: one occlusion frame for BOTH populations (remotes below, mobs at
    // the sync). `controls.topDown` is the effective mode: inside the ADS morph
    // the camera is third person again, so everything is drawn normally and the
    // models cannot pop in as the player scopes in.
    const occOn = controls.topDown;
    if (occOn) {
      occ.begin(camera, me.x, me.y + occlusionSettings.eye, me.z,
        camera.position.x, camera.position.y, camera.position.z);
    } else if (occ.release()) {
      // Only on the frame the view was left: the write itself is cheap, but the
      // loop touches every slot and remote.
      mobs.resetOcclusion();
      for (const r of remotes.values()) {
        r.avatar.setOcclusion(1);
        r.avatar.setXray(0);
      }
    }

    // P395/P411: translucent occluders. Same effective mode as the body culler —
    // inside the ADS morph the camera is third person again, so the crowns come
    // back solid instead of popping the moment the player scopes in. The gain is
    // eased so entering/leaving the mode fades over ~0.2 s.
    // P411 replaced the "dissolve to nothing" cut with a translucent one: what
    // the camera→player line pierces keeps `canopySettings.alpha` of its pixels
    // (a dithered veil — instanced vegetation has no draw order, so a real
    // alpha would sort-break). The x-ray silhouettes are shelved.
    setCanopyFocus(me.x, me.y + occlusionSettings.eye, me.z);
    setCanopyAlpha(canopySettings.alpha);
    canopyGainSmooth += (((occOn && canopySettings.enabled) ? 1 : 0) - canopyGainSmooth) * (1 - Math.exp(-dt * 9));
    if (canopyGainSmooth < 0.002) canopyGainSmooth = 0;
    setCanopyGain(canopyGainOverride >= 0 ? canopyGainOverride : canopyGainSmooth);

    // Remote players and authority-owned mobs. Faithful terrafront main.ts
    // port (P260): the simplified first-pass sync dropped the death pose, the
    // swap gesture, torch glare, real travel speed and the yaw smoothing, so
    // dead remotes stood around with torches and their walk clips ran at a
    // fixed pace.
    for (const [id, target] of net.players) {
      if (id === net.id) continue;
      let remote = remotes.get(id);
      if (!remote) {
        const avatar = new Avatar(tintFor(id));
        scene.add(avatar.group);
        remote = { avatar, x: target.x, y: target.y, z: target.z, yaw: target.yaw, px: target.x, pz: target.z };
        remotes.set(id, remote);
      }
      const k = 1 - Math.exp(-dt * 13);
      remote.px = remote.x;
      remote.pz = remote.z;
      remote.x += (target.x - remote.x) * k;
      remote.y += (target.y - remote.y) * k;
      remote.z += (target.z - remote.z) * k;
      // Same locomotion rule as the local body: heading from the smoothed
      // position delta while travelling, snapshot aim yaw only while aiming.
      const mvx = remote.x - remote.px;
      const mvz = remote.z - remote.pz;
      // Speed from ACTUAL per-frame travel, not the lerp residual (the residual
      // over-reports a walker ~5x and fast-forwards the clip).
      const speed = Math.hypot(mvx, mvz) / Math.max(dt, 0.001);
      const moving = target.alive && speed > 0.4;
      const travelYaw = Math.atan2(-mvx, -mvz);
      const want: number | null = (target.aiming || target.aimPose)
        ? target.yaw : (moving ? travelYaw : null);
      if (want !== null) {
        let dy = want - remote.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        remote.yaw += dy * k;
      }
      remote.avatar.setDead(!target.alive);
      // P171: play the remote's swap gesture instead of popping the gun.
      if (!remote.avatar.startSwitch(target.weapon)) remote.avatar.setWeapon(target.weapon);
      // P146: the snapshot echoes everyone's torch level; dead bodies go dark
      // inside the avatar (applyTorch), so this is just the flag handoff.
      remote.avatar.setTorch(target.torch && target.alive);
      // P406: the pose bit as well as the true ADS level — a teammate whose
      // crosshair rests on a body is shouldered too, even in the hip carry.
      remote.avatar.setAiming((target.aiming || target.aimPose) && target.alive);
      // P325: the authority's own "weapon ready" bit, so a teammate in the hip
      // carry bends exactly like the local avatar does.
      remote.avatar.setAimPitch(target.pitchFollow && target.alive);
      const moveRel = moving ? wrapPi(travelYaw - remote.yaw) : 0;
      remote.avatar.setPose(remote.x, remote.y, remote.z,
        remote.yaw, speed, dt, target.pitch, moveRel);
      if (occOn) {
        remote.avatar.setOcclusion(occ.factor(id, remote.x, remote.y, remote.z, dt));
        // P410: a teammate the player can see but whose overhead view is under
        // canopy reads as a cyan silhouette, not a vanished model.
        remote.avatar.setXray(target.alive ? occ.xrayOf(id) : 0);
      }
      remote.avatar.updateTorchGlare(camera, dt);

      // P351/P354: a teammate wading leaves the same wake as the local body.
      // Stamps only reach the field while the remote is inside the 32 m patch
      // around the local player, so this costs nothing at range.
      const rDepth = waterLevel(remote.x, remote.z) - remote.y;
      const rWading = target.alive && rDepth > 0.02;
      if (rWading) {
        const moved = Math.hypot(mvx, mvz);
        if (moved > 1e-3 && moved < 3 && Math.hypot(remote.x - me.x, remote.z - me.z) < 14) {
          const sub = Math.min(1, rDepth / 0.5);
          const spd = Math.min(1, speed / 2.2);
          const radius = 0.34 + sub * 0.16;
          const perMetre = moved / (2 * radius);
          ripples.addStamp(
            remote.px, remote.pz, remote.x, remote.z,
            radius,
            -(0.032 + 0.039 * spd) * (0.3 + 0.7 * sub) * perMetre,
            (0.28 + 0.245 * spd) * sub * perMetre,
          );
          // P354: same bow pile-up as the local body, so a teammate's wake is
          // a V and not a dent.
          const rbx = remote.x + (mvx / moved) * radius * 0.85;
          const rbz = remote.z + (mvz / moved) * radius * 0.85;
          ripples.addStamp(
            rbx, rbz, rbx, rbz,
            radius * 0.75,
            (0.28 + 0.4 * spd) * (0.3 + 0.7 * sub) * perMetre,
            0.3 * sub * perMetre,
          );
        }
      }
    }
    // P360: the whole mob population is one instanced draw. Interpolation and
    // slot reuse live in `EnemyFleet`, so this is the only mob call per frame.
    // P394: while the overhead rig owns the camera, a body the PLAYER has no
    // sight line to (terrain, trunk, rock, building in between) is collapsed.
    // The verdict is written before the sync so it lands in this frame's
    // instance attributes; both loops below share one per-frame test budget.
    if (occOn) {
      for (const m of net.mobs.values()) {
        mobs.setOcclusion(m.id, occ.factor(m.id, m.x, m.y, m.z, dt));
        // P410: the owner's rule — the outline is only for bodies the PLAYER's
        // own position can see; the verdict above is that gate. Corpses stay
        // normal so a canopy doesn't keep a red ring burning on a kill.
        mobs.setXray(m.id, m.alive ? occ.xrayOf(m.id) : 0);
      }
    }
    // P410: the local body as well — standing under a crown in the overhead
    // view must not blind the player to his own position. The slot id is
    // outside both the mob and the player id spaces.
    if (occOn) {
      occ.factor(-1, me.x, me.y, me.z, dt);
      meAvatar.setXray(meAlive ? occ.xrayOf(-1) : 0);
    } else {
      meAvatar.setXray(0);
    }
    mobs.sync(net.mobs, dt);
    ragdolls.update(dt);
    if (hitOverlay.on) {
      const eye = engine.camera.position;
      hitOverlay.update(mobs.debugSlots(), performance.now() / 1000, eye.x, eye.z,
        meAlive ? me : null);
    }
    for (const id of [...remotes.keys()]) {
      if (!net.players.has(id)) {
        scene.remove(remotes.get(id)!.avatar.group);
        remotes.delete(id);
      }
    }

    // Tracers / fx. (Audio listener is pushed after the camera pose below so
    // remote pans are not a frame stale — a stale listener skews the delay and
    // azimuth of every shot that lands this frame.)
    tracers.update(dt, localTargets);

    // Third-person boom. The shot ray uses the original fixed depths; the
    // rendered boom uses cameraSettings, exactly like the source game.
    // God mode skips this entirely: freeFly runs after game.update, so if the
    // boom writes the camera here, tiles/forests/grass (which run between the
    // two) always solve their LOD around the BODY, never the flying camera.
    if (!freeCam) {
    // Boundary mist + torch shaft key off the BODY, never the camera, so they
    // are written once for both view modes (P278b / P343).
    if (engine.post) {
      engine.post.focusRadius = Math.max(Math.abs(me.x), Math.abs(me.z));
      // P343: the local torch's shaft is a screen-space term in the composite
      // now (see PostStack.setTorchBeam). Same apex / axis / half-angle / throw
      // the SpotLight carries, so shaft and pool cannot drift apart.
      const tb = torchBeamWorld;
      // P346: coaxial suppression is a per-PIXEL gate again, inside the shader
      // (terrafront P206b — see PostStack.torchBeamNode `axisView`). P344/P345
      // read ONE angle per frame here, on the theory that every ray reaching the
      // cone already sits inside its half-angle; that is false for a chase camera
      // 3-5 m behind the apex, and a single frame-wide angle is why the fade read
      // as a snap rather than a fade. Only the blend knob crosses the boundary
      // now, so the QA row `torch.axisFade` still does something.
      engine.post.setTorchBeam?.(
        tb.ax, tb.ay, tb.az, tb.dx, tb.dy, tb.dz,
        tb.tan, tb.len, tb.color, tb.on ? tb.gain : 0,
        torchAxisFade,
      );
    }
    // P393e: the morph factor eases toward the mode the right button selects
    // (~0.23 s to 90 %); the camera block below blends the two poses with a
    // smoothstep on it. fov is excluded from the blend — both branches ease it
    // at the same rate, so the chained eases read as one continuous move.
    const tdAdsRaw = tdView && controls.aiming;
    // P397 (owner: "俯视模式进入 ads 要自动拉平俯仰"): the overhead view aims the
    // cursor's ground point, so `pitch` is tens of degrees DOWNWISE when the
    // player presses the right button. Entering the over-the-shoulder ADS with
    // that value stares at the grass. Bleed exactly the amount that was
    // inherited, over ~0.2 s, SUBTRACTING it from whatever the mouse wrote this
    // frame — so the player can raise the view mid-blend instead of fighting a
    // locked pitch, and mouse look that crosses level cancels the rest.
    //
    // P404 (owner: "锁定了敌人时，进入 ads 后的俯仰按敌人相对高低调整"):
    // a LOCKED entry is the exception — there the pitch is not a ground
    // depression, it is the angle `aimAt` solved from the SHOULDER through that
    // body's chest. The ADS boom lies ON the same ray (shoulder − aim·d) and the
    // camera looks along `aim`, so keeping the angle puts the screen-centred
    // crosshair on the enemy even when it stands uphill or down in a ditch.
    // Levelling it there was the bug: the reticle stayed locked in top-down but
    // ADS stared over (or under) the body. Solve once more against the RENDER
    // height — the camera anchor uses `myRenderY` while the cursor solve used
    // `me.y`, and a few centimetres of interpolation is visible at 3 m.
    if (tdAdsRaw && !tdAdsWas) {
      const locked = topDownSettings.adsLockPitch
        && (tdHover.target !== 0 || tdHover.snap >= 0.35);
      const clampPitch = (v: number): number => Math.max(
        -elevationLimitRad(), Math.min(depressionLimitRad(), v),
      );
      if (locked) {
        // P406b (owner: "偏移参数不要用角度偏移，而是该敌人胸口的位移高度"):
        // the panel's knob is a HEIGHT DISPLACEMENT on that body's chest, metres.
        // Re-solve the angle against the moved chest instead of adding degrees —
        // a degree bias buys a different amount of body at every range (2° is
        // 3 cm at 1 m, 40 cm at 12 m), while "0.3 m above the chest" is the same
        // body part everywhere.
        aimAt(me.x, myRenderY, me.z, tdHover.x,
          tdHover.y + topDownSettings.adsChestOffsetM, tdHover.z, tdAngles);
        adsPitchGoal = clampPitch(tdAngles.pitch);
      } else {
        // Unlocked: there is no chest to offset, so the knob cannot apply —
        // this path keeps levelling out (P397).
        adsPitchGoal = clampPitch(0);
      }
      adsPitchDrop = adsPitchGoal - controls.pitch;
    }
    tdAdsWas = tdAdsRaw;
    if (!tdAdsRaw) {
      adsPitchDrop = 0;
      adsPitchGoal = 0;
    } else if (adsPitchDrop !== 0) {
      const remain = adsPitchGoal - controls.pitch;
      // Converged, or the mouse crossed the goal mid-blend: stop steering.
      const done = Math.abs(remain) < 1e-3
        || Math.sign(remain) !== Math.sign(adsPitchDrop);
      if (done) adsPitchDrop = 0;
      else {
        controls.pitch += remain * (1 - Math.exp(-dt * 12));
        adsPitchDrop = adsPitchGoal - controls.pitch;
      }
    }
    // Entry edge: the boom's own distance must start where the ADS camera will
    // sit. Left at the rig's 20 m, the smoothed pull-in dollies ~17 m in the
    // first 90 ms and the morph reads as a whip rather than a move.
    if (tdAdsRaw && tdAdsBlend < 1e-3) camDistSmooth = cameraSettings.adsBoom;
    tdAdsBlend += ((tdAdsRaw ? 1 : 0) - tdAdsBlend) * (1 - Math.exp(-dt * 10));
    if (tdAdsBlend < 1e-3) tdAdsBlend = 0;
    else if (tdAdsBlend > 0.999) tdAdsBlend = 1;
    if (tdView) {
      // P392 fixed overhead rig: no boom, no terrain pull-in along the boom, no
      // bob, no recoil — a top-down view that shakes would move the crosshair
      // against the world for no gameplay reason. The fov eases (P393e) at the
      // same rate the boom uses, so the return morph lands without a cut.
      topDownRig(me.x, myRenderY, me.z, tdRig, topDownPan.x, topDownPan.z, topDownPan.lift);
      const camY = Math.max(tdRig.cy, renderGround(tdRig.cx, tdRig.cz) + 0.8);
      camera.position.set(tdRig.cx, camY, tdRig.cz);
      // P397: the overhead view owns fov OUTRIGHT — ADS wants `cam.adsFov`,
      // everything else wants the rig's `td.fov`. This used to be gated on
      // `tdAdsBlend <= 0`, which let the third-person boom block below push fov
      // to `cam.fov` (56) through the whole release morph; only afterwards did
      // this branch pull it back to `td.fov` (40). With the saved baseline that
      // read as a zoom-out-then-in right after letting go of the button.
      const tdFovGoal = aimHeld ? cameraSettings.adsFov : topDownSettings.fov;
      if (Math.abs(camera.fov - tdFovGoal) > 1e-3) {
        camera.fov += (tdFovGoal - camera.fov) * (1 - Math.exp(-dt * 12));
        camera.updateProjectionMatrix();
      }
      lookAt.set(tdRig.tx, tdRig.ty, tdRig.tz);
      camera.lookAt(lookAt);
      camera.updateMatrixWorld();
      // Capture the rig pose for the morph blend before the boom overwrites it.
      tdPosePos.copy(camera.position);
      tdPoseQuat.copy(camera.quaternion);
      if (tdAdsBlend <= 0) {
        // Park both motion layers: the third-person view must not inherit a kick
        // or a bob phase from a burst that happened in the other mode. Only at
        // rest — during the morph the boom branch owns shake/bob/dist.
        camShake.x = 0; camShake.y = 0; camShake.z = 0;
        camShake.vx = 0; camShake.vy = 0; camShake.vz = 0;
        camShake.roll = 0; camShake.rollV = 0; camShake.fov = 0;
        camBob.x = 0; camBob.y = 0; camBob.roll = 0;
        camDistSmooth = topDownSettings.dist;
        bobPhase = meAvatar.legCycles;
        sprintWeight = 0;
      }
    }
    if (!tdView || tdAdsBlend > 0) {
    const camSpeed = mySpeed;
    const sprintMix = Math.min(1, Math.max(0, (camSpeed - PLAYER_SPEED) / (PLAYER_SPEED * (SPRINT_MULT - 1))));
    const sprintEase = sprintMix * sprintMix * (3 - 2 * sprintMix);
    sprintWeight += (sprintEase - sprintWeight) * (1 - Math.exp(-dt * 9));
    // P435: scoped parks the camera ON the shoulder point (the eye position) —
    // boom 0 — so the lens looks where the rounds originate (P401's three-point
    // line is exact at the scope too).
    const boom = aimHeld ? (scoped ? 0 : cameraSettings.adsBoom) : cameraSettings.hipBoom + SPRINT_PULL * sprintWeight;
    // P397: fov belongs to the third-person view only when the top-down rig is
    // NOT in charge (see the rig branch above) — otherwise the morph/release
    // would be pulled toward `cam.fov` while the rig pulls it back.
    if (!tdView) {
      // P435: the scope narrows the NAKED-EYE fov by the magnification
      // (owner: "相对肉眼 8 倍"): 2·atan(tan(hipHalf)/8) ≈ 7.6°. Entering from
      // ADS the fov eases through the same exp curve as every other zoom, so
      // the transition needs no extra tween. The recoil kick fov is scaled by
      // the tan ratio — the same kick angle should READ the same size inside
      // the lens as it does in plain ADS, not 8× bigger.
      const nakedHalf = Math.tan((cameraSettings.fov * Math.PI) / 360);
      const adsHalf = Math.tan((cameraSettings.adsFov * Math.PI) / 360);
      const scopeFov = 2 * Math.atan(nakedHalf / Math.max(1e-3, scopeSettings.zoom)) * (180 / Math.PI);
      const kickScale = scoped ? (Math.tan((scopeFov * Math.PI) / 360) / adsHalf) : 1;
      const fovGoal = (aimHeld ? (scoped ? scopeFov : cameraSettings.adsFov) : cameraSettings.fov + cameraSettings.sprintFov * sprintWeight) + camShake.fov * kickScale;
      if (Math.abs(camera.fov - fovGoal) > 0.01) {
        camera.fov += (fovGoal - camera.fov) * (1 - Math.exp(-dt * 12));
        camera.updateProjectionMatrix();
      }
    }
    const orbitYaw = yaw + controls.orbitYaw;
    const orbitPitch = Math.max(-1.35, Math.min(1.3, controls.pitch + controls.orbitPitch));
    shoulderPoint(me.x, myRenderY, me.z, yaw, camAnchor);
    aimOf(orbitYaw, orbitPitch, aimV);
    const desiredX = camAnchor[0] - aimV[0] * boom;
    const desiredY = camAnchor[1] - aimV[1] * boom;
    const desiredZ = camAnchor[2] - aimV[2] * boom;
    let camX = desiredX;
    let camY = Math.max(desiredY, renderGround(desiredX, desiredZ) + 1.1);
    let camZ = desiredZ;
    for (let s = 1; s <= 6; s++) {
      const t = s / 6;
      const sx = camAnchor[0] + (desiredX - camAnchor[0]) * t;
      const sz = camAnchor[2] + (desiredZ - camAnchor[2]) * t;
      const sy = camAnchor[1] + (desiredY - camAnchor[1]) * t;
      const ground = renderGround(sx, sz);
      if (sy < ground + 0.7) {
        const back = Math.max(0.15, (s - 1) / 6);
        camX = camAnchor[0] + (desiredX - camAnchor[0]) * back;
        camZ = camAnchor[2] + (desiredZ - camAnchor[2]) * back;
        camY = Math.max(renderGround(camX, camZ) + 1.1, camAnchor[1] + (desiredY - camAnchor[1]) * back);
        break;
      }
    }
    // P278b boundary mist keys off the BODY, not the boom camera: the
    // camera trails up to ~5 m behind the shoulder, so a camera-based ramp made
    // the same spot read 86 % looking outward and 100 % looking inward.
    // P297: the bound is the ±PLAY_HALF square, so the number is Chebyshev
    // distance (max of |x|,|z|) — a radius would fire the fog 792 m early on
    // the diagonals.
    // (written above, before the view-mode branch)
    camGoal.set(camX, camY, camZ);
    const gdx = camGoal.x - camAnchor[0];
    const gdy = camGoal.y - camAnchor[1];
    const gdz = camGoal.z - camAnchor[2];
    const goalDist = Math.hypot(gdx, gdy, gdz);
    camDistSmooth += (goalDist - camDistSmooth) * (1 - Math.exp(-dt * (goalDist < camDistSmooth ? 34 : 10)));
    const distScale = goalDist > 1e-3 ? camDistSmooth / goalDist : 1;
    camera.position.set(
      camAnchor[0] + gdx * distScale,
      camAnchor[1] + gdy * distScale,
      camAnchor[2] + gdz * distScale,
    );

    stepCameraShake(camShake, dt);
    bobPhase += (meAvatar.legCycles - bobPhase) * (1 - Math.exp(-dt * 18));
    cameraBob(bobPhase, sprintWeight, aimHeld && meAlive, camBob);
    camFwd.set(aimV[0], aimV[1], aimV[2]);
    camRight.set(-camFwd.z, 0, camFwd.x).normalize();
    camUp.crossVectors(camRight, camFwd);
    camera.position
      .addScaledVector(camRight, camShake.x + camBob.x)
      .addScaledVector(camUp, camShake.y + camBob.y)
      .addScaledVector(camFwd, camShake.z);
    lookAt.set(
      camera.position.x + camFwd.x * 10,
      camera.position.y + camFwd.y * 10,
      camera.position.z + camFwd.z * 10,
    );
    camera.lookAt(lookAt);
    const camRoll = camShake.roll + camBob.roll;
    if (camRoll) camera.rotateZ(camRoll);
    camera.updateMatrixWorld();
    }
    if (tdView && tdAdsBlend > 0) {
      // P393e morph: the boom block above wrote its pose into the camera;
      // blend it against the captured rig pose with a smoothstep on the eased
      // factor. At blend 1 this is exactly the third-person ADS camera.
      const k = tdAdsBlend * tdAdsBlend * (3 - 2 * tdAdsBlend);
      tdAdsPos.copy(camera.position);
      tdAdsQuat.copy(camera.quaternion);
      camera.position.lerpVectors(tdPosePos, tdAdsPos, k);
      camera.quaternion.copy(tdPoseQuat).slerp(tdAdsQuat, k);
      camera.updateMatrixWorld();
    }
    } else if (engine.post) {
      // Boundary mist follows the flying camera, not the parked body.
      // P297: square bound → Chebyshev distance, same as the grounded branch.
      engine.post.focusRadius = Math.max(
        Math.abs(camera.position.x),
        Math.abs(camera.position.z),
      );
    }

    // Listener last: matrixWorld is final now, so azimuth/up are exact for the
    // sounds that were fired earlier in this same frame.
    audio.update(camera);

    // P393f: the ADS aim must survive the way back. While the morph runs (and
    // on the settle frame) the cursor is re-derived from the aim the third-
    // person sight line was holding, so the crosshair rides that bearing back
    // into the overhead view instead of snapping to wherever the mouse sat
    // before the ADS.
    // P393g (owner: "ADS 瞄准的位置可能远超俯视角的视野范围 … 仅保留方向，把准星
    // 拉回视野边缘"): the ADS sight line can reach far past the overhead frame —
    // a long shot up the hill projects outside the picture, so a cursor clamped
    // to the screen left the aim wherever the edge ray happened to hit. The
    // reach is capped at the frame instead: the direction survives, only the
    // distance shrinks, and the crosshair comes home to the visible edge.
    if (tdAimPinPending && tdView) {
      const box = frameBox();
      // Keep 6 px of picture inside the border so the follow-up td solve still
      // reads a cursor strictly INSIDE the picture (its own clamp is the box).
      const edge = 1 - (2 * 6) / Math.max(64, Math.min(box.width, box.height));
      const proj = (x: number, y: number, z: number): void => {
        tdPinTmp.set(x, y, z).project(camera);
      };
      const visible = (): boolean => tdPinTmp.z <= 1
        && Math.abs(tdPinTmp.x) <= edge && Math.abs(tdPinTmp.y) <= edge;
      let px = torchAim.x;
      let py = torchAim.y;
      let pz = torchAim.z;
      let pinT = 1;
      // P393j: pin the BEARING, never the pixel. The td solve fires from the
      // CAMERA, the ADS shot came from the MUZZLE — so a pixel copied from the
      // aim point only round-trips through the overhead ray when that point
      // sits ON the ground. An aim that ended on a chest, in mid-air, or past
      // the picture carries the camera↔muzzle parallax with it (measured up to
      // 24° of yaw). Walking the aim's horizontal bearing out from the body
      // along the ground and letting the camera ray resolve THAT point makes
      // the heading exact by construction; only the reach (and the pitch, which
      // must land on the ground) changes — which is what "只保留方向" means.
      const dx = torchAim.x - me.x;
      const dz = torchAim.z - me.z;
      const flat = Math.hypot(dx, dz);
      if (flat > 1e-3) {
        const ux = dx / flat;
        const uz = dz / flat;
        const aimMin = topDownSettings.aimMin;
        const at = (r: number): boolean => {
          const gx = me.x + ux * r;
          const gz = me.z + uz * r;
          proj(gx, renderGround(gx, gz), gz);
          return visible();
        };
        // `aimMin` is the closest the solve ever puts the point; `flat` is the
        // aim's own reach. Inside at `flat` → keep that distance (the shot's
        // own ground), otherwise bisect for the farthest reach inside the pic.
        const reach = Math.max(aimMin, flat);
        if (at(reach)) {
          px = me.x + ux * reach;
          pz = me.z + uz * reach;
          py = renderGround(px, pz);
          pinT = Math.min(1, reach / Math.max(1e-3, flat));
        } else if (at(aimMin)) {
          let lo = aimMin;
          let hi = reach;
          for (let i = 0; i < 18; i++) {
            const mid = (lo + hi) * 0.5;
            if (at(mid)) lo = mid; else hi = mid;
          }
          px = me.x + ux * lo;
          pz = me.z + uz * lo;
          py = renderGround(px, pz);
          pinT = Math.min(1, lo / Math.max(1e-3, flat));
        }
        // Still off-picture at the near end (camera mid-morph): leave the raw
        // point — the next frames settle and the walk succeeds.
      }
      proj(px, py, pz);
      // Behind the camera → the projection mirrors; leave the cursor alone.
      if (tdPinTmp.z <= 1) {
        xhairDbg.td.pinT = pinT;
        controls.cursor.x = Math.max(0, Math.min(innerWidth,
          (tdPinTmp.x * 0.5 + 0.5) * box.width + box.barX));
        controls.cursor.y = Math.max(0, Math.min(innerHeight,
          (1 - (tdPinTmp.y * 0.5 + 0.5)) * box.height + box.barY));
        controls.cursorActive = true;
      }
      if (tdAdsBlend < TD_MORPH_SETTLE) tdAimPinPending = false;
    }
    // P393e: the HUD switches to the third-person layout once the morph is
    // past halfway — crosshair back to the screen centre (the OS pointer is
    // hidden by the lock anyway) and the ring onto the angular projection.
    hudTick(dt, tdView && tdAdsBlend < 0.5);
  };

  const game: TerrafrontGame = {
    /** P300: boot + every warmup finished — the room may now be asked for a
     *  body, and a click that happened during loading is finally sent. */
    setClientReady: () => {
      if (clientReady) return;
      clientReady = true;
      playBtn.textContent = '进入战场';
      tryEnter();
    },
    bindSceneLights: () => {
      scene.traverse((obj: any) => {
        if (obj?.isLight && obj !== (meAvatar as any).torchSpot) registerLight(obj);
      });
    },
    update,
    setFreeCam: (on) => {
      freeCam = on;
    },
    setEditFrozen: (on) => {
      editFrozen = on;
      if (on) {
        // Drop anything the trigger was holding so a frozen client cannot
        // resume a burst when the editor closes.
        pendingShots = 0;
      }
    },
    setPose: (p, y, pitch) => {
      me.x = p[0];
      me.y = p[1];
      me.z = p[2];
      if (y !== undefined) {
        controls.yaw = y;
        poseYaw = y;
      }
      if (pitch !== undefined) controls.pitch = pitch;
      // P392: a scripted pose owns the aim from here. In the top-down view the
      // cursor solve runs every frame and would overwrite the angles a probe
      // just set; clearing `cursorActive` suspends it until the mouse moves.
      if (y !== undefined || pitch !== undefined) controls.cursorActive = false;
      truthSmoothX = me.x;
      truthSmoothZ = me.z;
    },
    getPose: () => ({
      p: [camera.position.x, camera.position.y, camera.position.z],
      yaw: controls.yaw,
      pitch: controls.pitch,
      fov: camera.fov,
    }),
    peers: () => {
      const out: { id: number; x: number; z: number; alive: boolean }[] = [];
      for (const p of net.players.values()) {
        // net.id is OUR socket; the snapshot holds everyone including us.
        if (p.id === net.id) continue;
        out.push({ id: p.id, x: p.x, z: p.z, alive: p.alive });
      }
      return out;
    },
    lowCarry: (on) => {
      if (typeof on === 'boolean') lowCarryForce = on;
      // P414: the automatic wall-holster carry is shelved, so the reported
      // state is the F1 force only — the HUD must not claim a stowed rifle the
      // rig is not drawing.
      return lowCarryForce === true;
    },
    hitboxes: (on) => {
      if (typeof on === 'boolean') hitOverlay.setEnabled(on);
      return hitOverlay.on;
    },
    // P392: mode switch. Turning it OFF hands the mouse back to the third-person
    // look; turning it ON drops the stale cursor so the crosshair re-centres on
    // the next mouse move instead of jumping from wherever it was left.
    topdown: (on) => {
      if (typeof on === 'boolean' && on !== topDownSettings.enabled) {
        setTopDownEnabled(on);
        controls.cursorActive = false;
      }
      return topDownSettings.enabled;
    },
    // P291 — first-swap stutter. P277 preloads the GLBs, but three/WebGPU still
    // builds a render + shadow pipeline the FIRST time a gun's node materials
    // are drawn: measured 110–150 ms frame stalls at the swap boundary for
    // rifle/shotgun/smg, zero after the same gun had been drawn once. Draw
    // every slot for a few frames while the boot overlay is up, then give the
    // hands back to the authoritative slot. Game-layer weapon state (ammo,
    // request gate, uplink) is never touched — only the avatar's held mesh.
    warmupWeapons: async (onStep) => {
      const restore = weaponType;
      let done = 0;
      for (const type of WEAPON_TYPES) {
        meAvatar.setWeapon(type);
        await engine.settle(3);
        done += 1;
        onStep?.(done / WEAPON_TYPES.length);
      }
      meAvatar.setWeapon(restore);
      await engine.settle(2);
    },
    // P292 — first-burst stutter. `puff()` gives EVERY dust card its own node
    // material (16 instances, each with its own life/tint uniforms), and
    // three/WebGPU compiles a pipeline the first time each one is drawn.
    // A live burst therefore paid ~60 ms per ground hit until all 16 had
    // appeared — measured as one 60–70 ms longtask per impact for the first
    // ten rounds, then none. Cycle the pool behind the boot overlay and
    // expire the warm-up puffs before the player gets control.
    warmupFx: async () => {
      const from = new Vector3();
      const dir = new Vector3();
      camera.getWorldDirection(dir);
      // P406: dust AND blood, from one list — `Tracers.warm` drains both pools.
      // It used to be 20 ground impacts here, which silently skipped the blood
      // pool and made the first shotgun hit compile 27 materials in one frame.
      const at = new Vector3().copy(camera.position).addScaledVector(dir, 3);
      tracers.warm(at);
      // P300: impact() only ever draws the spark card. The streak card, the nose
      // bead and the muzzle star/jet are separate materials that first draw on
      // the first REAL shot — the program watch caught 2 lazy compiles mid-fire
      // ("compiles: 2" while shooting), i.e. the old warm-up missed exactly the
      // two things the player sees when they pull the trigger. Launch one round
      // twelve metres out and dry-fire once, then let both expire under the
      // boot overlay.
      from.copy(camera.position).addScaledVector(dir, 12);
      tracers.launch(from, dir, 300, 0, true);
      meAvatar.triggerFire(0.1);
      await engine.settle(6);
      tracers.update(2, []);
    },
    // P293 — first-encounter stutter. Verified cost: building one fresh enemy
    // material pair adds 2 programs (render + shadow) and lands a ~15–30 ms
    // frame; on a slower GPU that is a visible hitch, and it fires the first
    // time a zombie is drawn. Put one in front of the camera behind the overlay
    // so later enemies reuse the cached pipelines.
    warmupEnemies: async () => {
      // P361: the zombie GLB + baked bone texture are fetched behind the boot
      // overlay. This compiles the skinned render + shadow pipelines before
      // the first live mob appears.
      await mobs.warmup(scene);
      await engine.settle(3);
      mobs.clearWarmup();
    },
    // P294 — first-wade stutter. `spawn()` and `update()` each dispatch a compute
    // kernel, and a compute pipeline is built on the FIRST dispatch: measured
    // +2 programs and one 97 ms frame on the first splash of a session. Dispatch
    // both once behind the overlay. The burst is parked 1 km below the camera, so
    // it is encoded (the mesh has frustumCulled = false) but never on screen; the
    // extra updates drain its 1.6 s life before the player gets control.
    warmupSplash: async () => {
      splash.spawn(renderer, camera.position.x, camera.position.y - 1000, camera.position.z, 1);
      // The interaction field has its own kernels (wave + stamps + foam), and
      // a compute pipeline is built on the FIRST dispatch — the same 97 ms
      // class of hitch as the splash. Stamp one capsule and step it a few
      // times so both ping-pong pipelines exist before the first wade.
      ripples.setCenter(camera.position.x, camera.position.z);
      ripples.addStamp(
        camera.position.x, camera.position.z,
        camera.position.x + 0.1, camera.position.z,
        0.4, -0.02, 0.2,
      );
      for (let i = 0; i < 6; i++) ripples.tick(renderer, 1 / 60);
      await engine.settle(3);
      for (let i = 0; i < 40; i++) splash.update(renderer, camera, 0.05);
      await engine.settle(2);
    },
    raiseReadyMs: () => Math.round(raiseReady * 1000),
    setRaiseReady: (seconds) => {
      raiseReady = Math.max(0.02, Math.min(0.4, seconds));
      // One number, two consumers: the trigger gate and the idle<->stance
      // crossfade. Keep them locked or the rifle fires before it looks ready.
      setStandAimFade(raiseReady);
    },
    faceGateDeg: () => Math.round((faceGateRad * 180) / Math.PI),
    setFaceGateDeg: (deg) => {
      const d = Number.isFinite(deg) ? deg : 48.7;
      faceGateRad = (Math.max(1, Math.min(180, d)) * Math.PI) / 180;
    },
    pitchGateDeg: () => Math.round((pitchGateRad * 180) / Math.PI),
    setPitchGateDeg: (deg) => {
      const d = Number.isFinite(deg) ? deg : 30;
      pitchGateRad = (Math.max(0, Math.min(89, d)) * Math.PI) / 180;
    },
    // P336: the aim window is shared state. Clamp the camera immediately (the
    // input layer only clamps on the next mouse move) and tell the authority,
    // which otherwise keeps rejecting shots above its own stale 38°.
    elevationLimitDeg: () => Math.round(elevationLimitDeg()),
    setElevationLimitDeg: (deg) => {
      applyElevationLimitDeg(deg);
      controls.pitch = Math.max(-elevationLimitRad(), Math.min(depressionLimitRad(), controls.pitch));
      net.sendElev(elevationLimitDeg(), depressionLimitDeg());
    },
    depressionLimitDeg: () => Math.round(depressionLimitDeg()),
    setDepressionLimitDeg: (deg) => {
      applyDepressionLimitDeg(deg);
      controls.pitch = Math.max(-elevationLimitRad(), Math.min(depressionLimitRad(), controls.pitch));
      net.sendElev(elevationLimitDeg(), depressionLimitDeg());
    },
    // P337: spine travel is CLIENT-ONLY (the authority never looks at bones),
    // so there is no packet here — unlike the aim window above. Lowering it
    // widens `pitchErr` and can gate shots the player used to make; the pose
    // also eases to the new clamp because `updateAimPitch` smooths its target.
    spinePitchMaxDeg: () => Math.round(readSpinePitchMaxDeg()),
    setSpinePitchMaxDeg: (deg) => { applySpinePitchMaxDeg(deg); },
    refs: { engine, controls, net, me, meAvatar, tracers, bulletHoles, remotes, mobs, debug: debugApi, reticle: reticleTuning,
      xhair: xhairDbg,
      /** P392: live top-down framing + the mode switch, for probes. */
      topDown: topDownSettings,
      /** P404: the ADS-entry pitch state, so a probe can tell "the entry never
       *  fired" from "it fired but the lock pinned the angle". */
      adsView: () => ({
        blend: tdAdsBlend, goal: adsPitchGoal, drop: adsPitchDrop,
        aiming: controls.aiming, topDown: controls.topDown,
      }),
      /** P397: the third-person fov/boom keys, so probes can assert the fov
       *  handover between the overhead rig and the ADS cone. */
      camSettings: cameraSettings,
      /** P435: the MK14 scope state, for probes (scoped flag + live zoom). */
      scope: () => ({ scoped, zoom: scopeSettings.zoom, enabled: scopeSettings.enabled }),
    },
  };

  engine.onUpdate((dt) => game.update(dt));

  // QA surface, mirrors the original global for existing verification scripts.
  Object.defineProperty(window, 'terrafront', {
    configurable: true,
    get: () => ({
      ...game.refs,
      audio,
      /** P300 QA: claim a room body without touching the DOM (probes that never
       *  click the start card). Safe to call twice. */
      enterRoom: () => { wantEnter = true; tryEnter(); },
      lowCarry: game.lowCarry,
      hitboxes: game.hitboxes,
      faceGateDeg: game.faceGateDeg,
      setFaceGateDeg: game.setFaceGateDeg,
      pitchGateDeg: game.pitchGateDeg,
      setPitchGateDeg: game.setPitchGateDeg,
      elevationLimitDeg: game.elevationLimitDeg,
      setElevationLimitDeg: game.setElevationLimitDeg,
      depressionLimitDeg: game.depressionLimitDeg,
      setDepressionLimitDeg: game.setDepressionLimitDeg,
      spinePitchMaxDeg: game.spinePitchMaxDeg,
      setSpinePitchMaxDeg: game.setSpinePitchMaxDeg,
      wallHolster: (v?: boolean) => (v === undefined ? wallHolstered : (wallHolstered = v)),
      teleport: (x: number, z: number) => game.setPose([x, terrainHeight(x, z), z]),
      // P285 QA: inject a footfall at an arbitrary world position, and read
      // back the live field stats (frame counter proves the compute ran).
      rippleDrop: (x: number, z: number, radius?: number, strength?: number) =>
        ripples.addDrop(x, z, radius, strength),
      /** QA: stamp a capsule (the wake primitive) between two world points. */
      rippleStamp: (
        ax: number, az: number, bx: number, bz: number,
        radius: number, strength: number, foam = 0,
      ) => ripples.addStamp(ax, az, bx, bz, radius, strength, foam),
      /** QA: world position of the planted (lower) ankle, or null without a leg rig. */
      footPos: () => (meAvatar.plantedFoot(wadeFoot) ? [wadeFoot.x, wadeFoot.y, wadeFoot.z] : null),
      rippleStats: () => ripples.stats(),
      // P285b QA: fire a splash burst directly and read its scheduler state.
      splashSpawn: (x: number, waterY: number, z: number, power?: number) =>
        splash.spawn(renderer, x, waterY, z, power),
      splashStats: () => splash.stats(),
      /** QA: burst offset from the body centre at spawn time, and the count. */
      burstInfo: () => ({ count: burstCount, bodyOffset: burstBodyOffset }),
      freezeTruth: (v?: boolean) => {
        if (typeof v === 'boolean') truthFrozen = v;
        return truthFrozen;
      },
    }),
  });

  return game;
}
