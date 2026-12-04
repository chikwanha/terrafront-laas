/**
 * WEAPON LOADOUT — REWARD's four-gun family, adapted to Terrafront.
 *
 * Every gun has its OWN ballistics and handling, derived from its cartridge:
 *   - `speed` / `drag`: 5.56 880 m/s 0.00104 (the M4A1's quoted 2,900 ft/s
 *     with M855 from the 14.5" barrel, P154), 7.62 853 0.00062 (higher BC —
 *     the Mk14 EBR's quoted 853 m/s, P150), 9 mm 400 0.0028 (the MP5's
 *     quoted 400 m/s, P155), 12 ga 280 0.0060 (the Saiga-12's quoted 280 m/s
 *     buckshot, P151).
 *     Gravity stays 9.81 for all.
 *   - `recoil`: impulse normalised to the carbine, from muzzle energy / gun
 *     mass (carbine 358, marksman 519, SMG 216, shotgun 608 J/kg).
 *   - `spread` / `adsSpread` / `aimError`: angular radii in radians, anchored
 *     to real weapons (P148/P155b/P162, 2026-11-28/29). Since P162 the two
 *     are SEPARATE layers: `aimError` is where the gun is pointed (the
 *     wandering centre the reticle circle samples; stance/burst/breath/ADS
 *     all act here) and — for multi-pellet shells — `spread` is the FIXED
 *     barrel cone the pellets fan out in, immune to everything (a barrel
 *     property). Single-projectile guns have no cone layer; `spread` is
 *     their aim error.  M4 mechanical 2-2.5 MOA, offhand practical 4-6 MOA
 *     (m4carbine.net; mil-spec acceptance 5.6 MOA ES); the
 *     MP5 is the SMG accuracy OUTLIER — roller-delayed locked bolt, closed
 *     bolt firing (its open-bolt rivals spray), single-shot accuracy trades
 *     blows with service rifles — so its cone sits just above the M4's, not
 *     the generic open-bolt SMG's 5-8 MOA; 00 buck from a cylinder bore
 *     patterns ~1 inch of diameter per yard of range (rule of thumb; the
 *     loose end of the Field & Stream 1964 table reached ~0.018-0.022 rad)
 *     = a FIXED cone of ~0.013 rad (P213) — pellet spread is a barrel
 *     property and does not
 *     grow with aim distance (P148). Likewise ADS does NOT tighten the pellet
 *     cone (P148b): shouldering the rifle steadies the SHOOTER — handled by
 *     the aim-error layer (`adsSpread` 0.75 on the shotgun), never the
 *     barrel. 9 pellets (00 buck payload) at 9 damage each keep the old
 *     6×13 volley total.
 *     P213 recalibration: every shot is shouldered AIMED fire (user call,
 *     2026-11-30), so `spread` / `aimError` now sit ON the real standing
 *     unsupported aimed first-shot figures (4/3/5 MOA radii) instead of
 *     keeping the old ~3x gameplay margin; the reticle draws whatever the
 *     authority fires.
 *   - `cooldown`: rate of fire of the action (P149/P151/P152/P154,
 *     2026-11-28). CARBINE is an M4A1: fully automatic at a quoted 700-950
 *     RPM cyclic -> 0.08 s (750 RPM nominal; the 30 Hz tick floors the actual
 *     cadence at 0.1 s / 600 RPM). The semi-autos' limit is the trigger, not
 *     the action (which cycles in ~0.05 s): a GI-trigger AR15 averages 0.22 s
 *     over 30 rounds, competition triggers 0.125-0.15 s
 *     (thefirearmblog.net TAC-CON range data) -> MARKSMAN 0.2 s (300 RPM,
 *     skilled rapid; the Mk14 mechanism cycles 700-750 RPM). Saiga-12 rate
 *     of fire is quoted 200 RPM (Wikipedia infobox) but other references
 *     give 240 RPM (globalmilitary.net) -> BREACH 0.25 s. SMG 0.075 is the
 *     MP5's quoted 800 RPM cyclic (P155); like the M4A1, the 30 Hz tick
 *     floors the actual cadence at 0.1 s.
 *   - `effective`: FM 3-22.9 gives the M4 500 m point / 600 m area; the rest
 *     are scaled by cartridge. Reference only — drop is physical, not a clamp.
 *
 * The server owns `player.weapon` and calls `spreadOffset` with the same context
 * the client uses to size the reticle, so a round cannot land outside the circle
 * the player saw (the reticle adds a small safety margin on top).
 */
import { PLAYER_SPEED } from './movement.js';

/**
 * P212 (temporary): master switch for the ADS gains — the accuracy bonus
 * (`adsSpread` + the halved bloom gain in `spreadOffset`) and the recoil damp
 * (`recoilScale` in camera.js). While `false`, aiming down sights is purely a
 * camera stance: same cone, same kick, same reticle maths. Flip to `true` to
 * restore the tuned behaviour without touching anything else.
 */
export const ADS_GAINS = false;

export const WEAPONS = {
  // P314c (2026-12-04, owner: "散布要按照各种武器的精度作为基础，站姿首发太大
  // 了、没按真实武器的精度") — `spread` / `aimError` are now the weapon's
  // MECHANICAL precision ONLY (radius, not group diameter). Everything the
  // shooter adds — offhand hold, breath, movement, Recoil bloom, range —
  // multiplies on top through aimRadius(), one layer each, so the base number
  // can be checked against a real accuracy spec and the layers stay tunable
  // independently. Anchors (1 MOA ≈ 0.000291 rad radius):
  //   carbine  0.00073 ≈ 2.5 MOA  — M4/M855 bench acceptance 2.5~5 MOA group
  //            ⇒ 1.25~2.5 MOA radius, upper end for a worn barrel;
  //   rifle    0.00044 ≈ 1.5 MOA  — MK14 heavy match barrel (1~1.5 MOA);
  //   smg      0.00087 ≈ 3.0 MOA  — sloppy lockup / short barrel, no match ammo;
  //   shotgun  0.00058 ≈ 2.0 MOA aim error (the bead, not the pellet cone);
  //            pellet cone 0.013 rad stays 1:1 (cylinder-bore rule of thumb,
  //            ~1 inch of pattern per yard → ~52 cm diameter at 20 m).
  // A tighter base also tightens the whole ladder proportionally (bloom is
  // derived from recoil, not hand-picked), so sustained-fire cones moved by
  // the same ratio — nothing here was re-tuned gun by gun.
  carbine: {
    name: 'CARBINE', damage: 26, cooldown: 0.08, mag: 30, reserve: 300,
    reload: 2.1, spread: 0.00073, adsSpread: 0.42, recoil: 1.0, recovery: 0.36,
    speed: 880, drag: 0.00104, effective: 500, pellets: 1, tracer: 0xffe29a,
  },
  rifle: {
    name: 'MARKSMAN', damage: 42, cooldown: 0.2, mag: 20, reserve: 160,
    reload: 2.6, spread: 0.00044, adsSpread: 0.36, recoil: 1.45, recovery: 0.78,
    speed: 853, drag: 0.00062, effective: 800, pellets: 1, tracer: 0xffd28a,
  },
  smg: {
    name: 'VULTURE SMG', damage: 17, cooldown: 0.075, mag: 30, reserve: 300,
    reload: 1.7, spread: 0.00087, adsSpread: 0.55, recoil: 0.60, recovery: 0.18,
    speed: 400, drag: 0.0028, effective: 200, pellets: 1, tracer: 0x9ad8ff,
  },
  shotgun: {
    name: 'BREACH', damage: 9, cooldown: 0.25, mag: 8, reserve: 64,
    reload: 2.9, spread: 0.013, aimError: 0.00058, adsSpread: 0.75,
    recoil: 1.70, recovery: 0.6,
    speed: 280, drag: 0.0060, effective: 70, pellets: 9, tracer: 0xffc878,
  },
};

export const WEAPON_ORDER = ['carbine', 'rifle', 'smg', 'shotgun'];

/**
 * P213b (2026-11-30, user call "物理派生"): the ONLY free constant of the
 * quick-fire bloom model. Per-shot cone growth = BLOOM_PER_RECOIL × w.recoil
 * (recoil is the muzzle-energy / gun-mass ladder: BREACH 1.70 > MARKSMAN 1.45
 * > CARBINE 1.0 > SMG 0.60), so a new weapon never needs a hand-picked bloom
 * number — it inherits one from its impulse.
 *
 * Calibration of k: the M240G's bipod-mounted MECHANICAL cone of fire is a
 * constant 2 mils ≈ 6.9 MOA diameter (USMC Machine Gun Employment); a standing
 * shoulder-fired carbine's sustained cone must sit ABOVE that once shooter
 * wobble stacks in. k = 0.25 puts the carbine's full 8-shot dump at ~3x its
 * first-shot cone (4 → ~12 MOA radius ≈ 24 MOA ES ≈ torso-sized at 100 m),
 * which also reproduces doctrine's qualitative curve — the first 2-3 rounds
 * stay near the aim point, then the cone walks off.
 *
 * P213e (2026-11-30, hardcore-shooter reference + equivalence transform):
 * k = 0.15 — the free constant recalibrated from the equivalence transform
 * between representations: hardcore shooters (CS/Tarkov/Squad) express burst
 * degradation as a DETERMINISTIC climb the player counter-pulls (skill =
 * compensation rate c̄), while this game folds everything into the statistical
 * cone (skill = burst discipline via the burst counter + recovery clocks).
 * Matching the burst hit-distribution RMS (R = √3·n·ΔV·(1−c̄)/2) puts k=0.15
 * at c̄ ≈ 0.92 — the residual of a highly disciplined shooter, CS-expert
 * compensation equivalent. P213f (2026-11-30, user call): camera kick is now
 * ROTATIONAL — the climb walks the real aim (crosshair, predicted tracers and
 * the authority's fire direction all ride it, camera.js pitch/yaw), so the
 * hardcore channel exists and the statistical cone shrinks to the pattern's
 * RANDOM residual only: k = 0.06 → a full dump multiplies the first-shot cone
 * just ×1.4-1.8 per gun (CS-grade random inaccuracy), while burst degradation
 * is carried by the deterministic climb (~0.14°/shot on the carbine, ~0.76°
 * sustained plateau at 600 RPM, mouse-compensable). Camera kick stays in
 * shared/camera.js; 弹道 = 统计锥 ⊕ 旋转爬升, both ends integrate the same
 * model. The P160 recovery clocks shrink to 0.6x (SMG 0.18 / CARBINE 0.36 /
 * BREACH 0.6 / MARKSMAN 0.78 — ladder proportions preserved): a short pause
 * must pay, exactly like releasing the trigger in a hardcore shooter.
 *
 * P213g (2026-11-30, user call "bloom 太弱，要非常明显体现连射散布变大"):
 * k back to 0.25. The kick is now purely POSITIONAL (P213h: a backward shove,
 * visual only — the P213f rotational climb that walked the aim was removed),
 * so the statistical cone is the ONLY ballistics channel: full dump ×2.2 SMG /
 * ×3.0 CARBINE / ×3.9 MARKSMAN / ×4.4 BREACH on the first-shot cone,
 * sustained plateaus ×1.3-2.4. Spray visibly opens up, and burst discipline
 * (short bursts + pauses) is the compensation skill, as designed.
 * P209 rebake (20261130_015105 export): 0.25 → 0.75, the user-tuned live value.
 *
 * P316 (owner: "最大散布好像也没按照之前" — the honest 1:1 ring made a carbine's
 * full dump only 1.3-2.0 px at 720p, i.e. the circle was effectively gone):
 * 0.75 → 2.0. The owner's call was "连射时才张开": the FIRST shot stays at the
 * mechanical cone (sub-pixel, laser), sustained fire now opens the real cone to
 * ~5 px on the carbine (~×17 at burst 8) so the reticle has something to draw
 * and the rounds genuinely spread. This is a GAMEPLAY spread change, not a
 * reticle gain — the circle is still exactly `spread * pxPerRad`.
 */
export const BLOOM_PER_RECOIL = 2.0;

/**
 * P213g: live copy of the bloom constant for the F1 debug panel. The panel
 * mutates `weaponTuning.bloomPerRecoil` and mirrors the value to the authority
 * with `{t:'bloom'}` (same pattern as `muzzleOffset`/'muzzle'), so the reticle
 * cone and the authoritative spread stay one number while you drag the slider.
 * Deleting debug-settings.json / rebooting lands back on BLOOM_PER_RECOIL.
 */
export const weaponTuning = { bloomPerRecoil: BLOOM_PER_RECOIL };

/** Clamp to a range where bloom stays a multiplier, not a firehose. */
export function setBloomPerRecoil(v) {
  const n = Number(v);
  weaponTuning.bloomPerRecoil = Math.min(3, Math.max(0, Number.isFinite(n) ? n : BLOOM_PER_RECOIL));
  return weaponTuning.bloomPerRecoil;
}

/**
 * Animated weapon swap timings (P171, 2026-11-29), in seconds. Shared so the
 * authority's fire/reload gate and the client's animation end on the same
 * frame: a swap is two half-gestures — lower the old gun, raise the new one —
 * and the gun in the hands changes exactly at the boundary.
 *
 * The source is one Mixamo take out of ActionForge: "Rifle Pull Out", 2.03 s
 * of choreography, CYCLIC (its last key wraps back to the low pose), so it is
 * played up to the tail of its motion (1.95 s — the frame where the gun
 * actually reaches the shoulder) and clipped there. That tail is
 * `SWITCH_IN_TAIL` below.
 *
 * P177 (2026-11-29, user call): the put-away is that same clipped take played
 * BACKWARDS, not the separate "Rifle Put Away" export — one gesture mirrored in
 * time, so both halves are 1.95 s and the out phase ends on the very pose the
 * in phase starts from (`SWITCH_OUT_TAIL` mirrors `SWITCH_IN_TAIL`).
 *
 * P172: played at 1x first (the authored speed); the user then walked the
 * duration down — 75% (P173), now 50% (P174) — through the single
 * `SWITCH_TIME_SCALE` below, so playback lands at 1/0.5 = 2x: half the
 * authored time, still short of the 2.9x snap the 0.7 + 0.7 s windows
 * produced. To retime again, change the scale (or the tail) in ONE place: the
 * ratio between the two phases is preserved, so the gesture never speeds up
 * unevenly.
 */
export const SWITCH_IN_TAIL = 1.95;
/** P177: the put-away is `SWITCH_IN_TAIL` played backwards. */
export const SWITCH_OUT_TAIL = SWITCH_IN_TAIL;
/** 1 = authored speed (3.90 s total); 0.5 = 1.95 s total. */
export const SWITCH_TIME_SCALE = 0.5;
export const SWITCH_OUT_SECONDS = SWITCH_OUT_TAIL * SWITCH_TIME_SCALE;
export const SWITCH_IN_SECONDS = SWITCH_IN_TAIL * SWITCH_TIME_SCALE;
export const SWITCH_SECONDS = SWITCH_OUT_SECONDS + SWITCH_IN_SECONDS;

/**
 * P176: the hand-over gap. Both clips are authored around "the gun goes to the
 * hip, then comes back up", and the mesh swap lands exactly on the out→in
 * boundary — which made the two rifles trade places in a single frame with no
 * moment where the hands are empty. The old gun now vanishes
 * `SWITCH_PUT_AWAY_EARLY` before the boundary and the new one appears
 * `SWITCH_DRAW_DELAY` after it, so there is a short empty-handed beat around
 * the swap. Absolute seconds (not scaled): it is a per-hand feel knob, not
 * part of the gesture's timing.
 */
export const SWITCH_PUT_AWAY_EARLY = 0.12;
export const SWITCH_DRAW_DELAY = 0.15;

/**
 * Per-pellet seed step (P162). Both shooters derive pellet p of one shell from
 * `shotSeed + p * PELLET_SEED_STEP`; `spreadAngles` recovers the shared shot
 * seed from it so every pellet of a shell aims at the SAME wandering centre.
 */
export const PELLET_SEED_STEP = 7;

export function weaponOf(type) {
  return WEAPONS[type] || WEAPONS.carbine;
}

/**
 * Breathing sway as a multiplier around 1 (±22 %, 4 s cycle). Both authority
 * and client call this with wall-clock seconds, so the phase stays aligned
 * across processes that share a clock; a small reticle margin covers drift.
 * P213c (2026-11-30, route A): the old ±8 % was ~7x lighter than reality —
 * respiratory sway on a shouldered gun is a multi-MOA vertical wander, so the
 * equivalent cone modulation lands around ±22 % (respiratory period 3.75-5 s
 * keeps the 4 s cycle honest). The structural fix — a directional sway with a
 * usable post-exhale pause window — is the planned breath/fatigue rework.
 *
 * P320: this is now LEGACY. Breathing is not a radius multiplier at all — it
 * moves the muzzle (`breathSway` below), so the cone no longer pulses with it.
 * Kept exported because probes/older callers still read it.
 */
export function breathFactor(seed = 0, time = Date.now() / 1000) {
  return 1 + 0.22 * Math.sin(time * (Math.PI * 2 / 4) + (seed % 16) * 0.7);
}

/** One MOA in radians (1/60 degree). */
export const MOA = 0.0002908882;

/**
 * P320 (owner: "呼吸的影响不明显，有按现实站姿模拟吗") — breathing is a
 * POSITIONAL sway of the muzzle, not a ±22 % resize of the cone.
 *
 * A standing shooter's sight picture walks a slow figure-of-eight: the chest
 * rises/falls (vertical, one cycle per breath) while the ribcage widens
 * (horizontal, twice per cycle) — hence `sin(θ)` across and `sin(2θ)` up. Real
 * wobble for an unsupported standing shooter is roughly 4-6 MOA peak, with a
 * quiet window right after the exhale; 5 MOA is the "average shooter" figure.
 *
 * At 56° FOV that is ~1 px at 720p (1 MOA = 0.2 px), so this is deliberately on
 * the honest end: it reads as a slow drift you can time, not a shaking screen.
 *
 * Returns `[dx, dy]` in RADIANS along the shot's right / up axes.
 */
export const BREATH_SWAY_MOA = 5;
export function breathSway(seed = 0, time = Date.now() / 1000, scale = 1) {
  const A = BREATH_SWAY_MOA * MOA * scale;
  const period = 4;
  const th = (time * Math.PI * 2) / period + (seed % 16) * 0.37;
  // Respiratory envelope: loudest mid-breath, quietest at the post-exhale pause.
  const env = 0.35 + 0.65 * (0.5 + 0.5 * Math.cos(th));
  return [A * env * Math.sin(th), A * 0.55 * env * Math.sin(2 * th)];
}

/** Stance multiplier for `breathSway`: walking costs steadiness, shouldering
 *  helps. Shared so the authority and the reticle sway together. */
export function breathSwayScale(speed = 0, aiming = false) {
  const move = Math.min(Math.max(speed / PLAYER_SPEED, 0), 2.5);
  return (1 + move * 0.8) * (aiming ? 0.6 : 1);
}

/**
 * Angular radius of the AIM-ERROR circle (P162), in radians — where the
 * gun's whole muzzle is pointed, i.e. the random aim position the reticle
 * describes. Four marksmanship inputs (FM 3-22.9: steady position, sight
 * picture, breathing, trigger control):
 *   - `spread`     standing-aimed base (P213: shouldered aimed fire is the
 *                  only fire mode; single-projectile guns: this IS the aim
 *                  error — one bullet, one cone);
 *   - `speed`      walking/sprinting costs stability; scope walking costs
 *                  DOUBLE the hipfire rate per m/s (P161), but AIM_SPEED 1
 *                  keeps the absolute penalty in check;
 *   - `burst`      quick follow-up shots walk off aim as recoil stacks,
 *                  recovered over the weapon's own clock. The per-shot cone
 *                  growth is DERIVED (P213b): bloom = BLOOM_PER_RECOIL ×
 *                  w.recoil — one free constant, four numbers inherited from
 *                  the impulse ladder. SMG 0.15/shot, CARBINE 0.25, MARKSMAN
 *                  0.3625, BREACH 0.425; recovery clocks (P160 proportions,
 *                  shrunk to 0.6x in P213e for hardcore-style fast recovery)
 *                  decide how much of it survives between shots, so burst
 *                  control still ranks SMG > CARBINE > MARKSMAN > BREACH in
 *                  sustained fire even though the per-shot ladder ends
 *                  BREACH-first. ADS halves the gain like it halves the
 *                  movement penalty.
 *   - `distance`   near targets get a tighter cone, far ones a wider one;
 *   - `breath`     slow sine sway from `breathFactor`.
 *
 * `distance` is the crosshair's traced range (view.dist), shared by both
 * sides, so the on-screen circle and the authoritative cone stay the same.
 */
export function aimRadius(type, ctx = {}) {
  const w = weaponOf(type);
  if (typeof ctx === 'boolean') ctx = { aiming: ctx }; // old (type, seed, bool) callers
  const move = Math.min(Math.max((ctx.speed || 0) / PLAYER_SPEED, 0), 2.5);
  // P161→P213c (2026-11-30, route A): the aiming rate 1.8 → 2.2 per m/s.
  // Calibration: walking aimed fire costs ~3-5x standing dispersion (FM 3-22.9
  // doctrine treats walking fire as a desperation skill), so a full walk now
  // opens the cone 1 + 1 × 2.2 = 3.2x, and a sprint (move clamps at 2.5) hits
  // 6.5x — area-fire territory, consistent with sprint breaking ADS (P132).
  // The old ~2x ADS walk read as too steady. The 0.9 non-aiming rate is kept
  // only for legacy callers; every real shot is shouldered aimed (P213).
  const position = 1 + move * (ctx.aiming ? 2.2 : 0.9);
  // P213g: bloom is derived from the recoil impulse ladder through the single
  // constant BLOOM_PER_RECOIL (0.25 — user call: the random cone must VISIBLY
  // open on sustained fire; since P213h the kick is purely positional, so this
  // cone is the ONLY ballistics channel). A full dump
  // multiplies the first-shot cone ×2.2 SMG / ×3.0 CARBINE / ×3.9 MARKSMAN /
  // ×4.4 BREACH. The live value is `weaponTuning.bloomPerRecoil` so the F1
  // panel can drag it on both ends (P213g); BLOOM_PER_RECOIL is the ship
  // default it resets to. The recovery clocks are 0.6x the P160 values and the burst
  // counter decays at 1/recovery per second: sustained plateaus (equilibrium
  // count = recovery / cadence, 30 Hz tick floor) rank SMG x1.27 <
  // CARBINE x1.90 < MARKSMAN x2.41 / BREACH x1.96 at semi cadence — short
  // bursts and pauses pay off, spray-and-pray opens fast. The old P156
  // shotgun < marksman bloom order is reversed by physics, not taste.
  // P212: both ADS steadying terms route through ADS_GAINS (false while the
  // gain suspension is active), so `aiming` alone changes nothing.
  const ads = ADS_GAINS && ctx.aiming;
  const burst = 1 + Math.min(Math.max(ctx.burst || 0, 0), 8)
    * (weaponTuning.bloomPerRecoil * w.recoil) * (ads ? 0.5 : 1);
  // P318 (owner: "武器 MOA 就已经包含距离的影响了吧，没必要再叠一个距离层")
  // — the range layer (0.45x contact → 1.28x past effective) is GONE. MOA is
  // an ANGULAR unit: a 2.5 MOA gun already puts a 2.5 MOA cone on screen at
  // every distance, and the linear group grows with range by construction.
  // Multiplying by distance on top of that made a close-range first shot
  // tighter than the barrel can physically shoot and made the reticle mean a
  // different angle per metre. `ctx.distance` is kept on the signature (the
  // wire and the reticle still carry the traced range) but no longer scales
  // the cone.
  const base = w.aimError ?? w.spread;
  return base * position * (ads ? w.adsSpread : 1)
    * burst;
}

/** Fixed barrel-cone radius of a multi-pellet shell (P162), in radians —
 *  00 buck patterns are a BARREL property: no stance, no recoil bloom, no
 *  breath, no ADS. Returns 0 for single-projectile guns (their whole cone
 *  is aim error). */
export function pelletConeRadius(type) {
  const w = weaponOf(type);
  return (w.pellets || 1) > 1 ? w.spread : 0;
}

/**
 * Angular radius of the drawn reticle / the total shot spread (P162): the
 * aim-error circle PLUS the fixed pellet cone for shotguns (impacts can land
 * anywhere in aim ⊕ cone, and the worst case is the sum). Single-projectile
 * guns are unchanged — their cone is entirely aim error.
 */
export function spreadRadius(type, ctx = {}) {
  return aimRadius(type, ctx) + pelletConeRadius(type);
}

/**
 * Two independent uniforms from one integer seed.
 *
 * The old golden-ratio sequence (`angle = seed*2.399963`, `r = seed*0.618033`)
 * advanced BOTH with the shot seed. Consecutive shots stepped ~180° in angle
 * and ~0.5 in radius, so the samples traced one spiral through the centre —
 * measured correlation between horizontal and vertical impacts was -0.89 to
 * -1.00. The "cone" was a line, which is why every dust puff looked stamped
 * at the same spot even though the reticle circle changed size.
 */
function hash2(seed) {
  let x = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  let y = Math.imul((seed | 0) + 0x6d2b79f5, 0x85ebca6b);
  y ^= y >>> 13;
  y = Math.imul(y, 0xc2b2ae35);
  y ^= y >>> 16;
  return [(x >>> 0) / 4294967296, (y >>> 0) / 4294967296];
}

/**
 * Orthonormal `right` / `up` axes in the plane perpendicular to a launch
 * direction: `[rx,ry,rz, ux,uy,uz]`. The spread must be built on THESE axes —
 * the old world-fixed [x, 0.6y, 0.8z] plane changed shape with yaw and put half
 * the jitter along the barrel instead of across it.
 */
export function spreadBasis(dx, dy, dz, out = [0, 0, 0, 0, 0, 0]) {
  let rx, ry, rz;
  // Aiming straight up/down is parallel to world Y; fall back to world X.
  if (Math.abs(dy) < 0.99) { rx = -dz; ry = 0; rz = dx; }
  else { rx = 0; ry = dz; rz = -dy; }
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl; ry /= rl; rz /= rl;
  out[0] = rx; out[1] = ry; out[2] = rz;
  out[3] = ry * dz - rz * dy;
  out[4] = rz * dx - rx * dz;
  out[5] = rx * dy - ry * dx;
  return out;
}

/**
 * Tangent-plane offsets [right, up] in radians (P162):
 *  - single-projectile guns: uniform over the whole drawn disc (aim error
 *    IS the cone — unchanged since P138);
 *  - multi-pellet shells: ONE aim-error offset shared by the whole volley
 *    (derived from the SHOT seed — recovered by undoing the per-pellet
 *    `PELLET_SEED_STEP` — so all nine pellets point at the same wandering
 *    centre) plus a FIXED barrel-cone offset per pellet (`spread`, immune to
 *    stance/recoil/breath/ADS — a barrel property, P148/P162).
 *  The composite is bounded by `spreadRadius` = aim + cone, which is what
 *  keeps the reticle honest.
 */
export function spreadAngles(type, seed, ctx = {}) {
  const w = weaponOf(type);
  const coneR = pelletConeRadius(type);
  if (coneR > 0) {
    // Shotgun: aim centre from the shared shot seed, fixed cone per pellet.
    const aimSeed = (seed - (ctx.pellet || 0) * PELLET_SEED_STEP) | 0;
    const aimR = aimRadius(type, ctx);
    const [au, av] = hash2(aimSeed);
    const [cu, cv] = hash2((aimSeed ^ (ctx.pellet || 0)) * 31 + 0x5bf03635);
    const aa = au * Math.PI * 2;
    const ca = cu * Math.PI * 2;
    const ar = aimR * Math.sqrt(av);
    const cr = coneR * Math.sqrt(cv);
    // Vector sum of the two discs; worst case |ar + cr| = spreadRadius.
    return [
      Math.cos(aa) * ar + Math.cos(ca) * cr,
      Math.sin(aa) * ar + Math.sin(ca) * cr,
    ];
  }
  const s = spreadRadius(type, ctx);
  if (!s) return [0, 0];
  const [u, v] = hash2(seed);
  const a = u * Math.PI * 2;
  // sqrt keeps the area uniform; without it shots crowd the centre.
  const r = s * Math.sqrt(v);
  const rndX = Math.cos(a) * r;
  const rndY = Math.sin(a) * r;
  // P319 (owner: "连发走'之'字可以考虑加入") — sustained fire walks a SERPENTINE
  // inside the same disc instead of re-rolling an independent random point per
  // shot: rows alternate left→right / right→left while climbing, which is what
  // a real muzzle does as the barrel walks. No compensation is required — the
  // whole serpentine is bounded by the cone, so the reticle still contains it.
  // Blend in over the first shots so the FIRST round stays uniform random (a
  // deterministic first shot would always print at the same offset).
  const burst = Math.min(Math.max(ctx.burst || 0, 0), 8);
  const blend = Math.min(1, burst / 2) * 0.85;
  if (blend > 0 && ctx.shot) {
    const path = serpentineOffset(s, ctx.shot);
    return [rndX + (path[0] - rndX) * blend, rndY + (path[1] - rndY) * blend];
  }
  return [rndX, rndY];
}

/**
 * Deterministic "之" path inside a disc of radius `R`, one point per shot.
 *
 * Rows are horizontal sweeps; successive rows alternate direction and step UP,
 * so a 30-round dump reads as a zigzag climbing through the circle. Horizontal
 * amplitude is clipped to the circle at that height (`sqrt(R²-y²)`), which is
 * what keeps every point strictly inside the drawn cone.
 */
export function serpentineOffset(R, shot) {
  const ROWS = 4;
  const COLS = 6;
  const k = Math.abs(Math.round(shot));
  const cycle = k % (ROWS * COLS);
  const row = Math.floor(cycle / COLS);
  const col = cycle % COLS;
  const yn = -1 + (2 * row + 1) / ROWS; // -0.75 … 0.75
  const y = yn * R * 0.78;
  const span = Math.sqrt(Math.max(0, R * R - y * y)) * 0.9;
  const dir = row % 2 === 0 ? 1 : -1;
  const x = dir * (-1 + (2 * (col + 0.5)) / COLS) * span;
  return [x, y];
}

/** Deterministic per-shot jitter added to the unit launch direction.
 *  With `forward` the offset lies in the plane perpendicular to the barrel;
 *  its length is always <= spreadRadius, which is what makes the reticle
 *  honest. The 3-argument form is kept for legacy callers/tests. */
export function spreadOffset(type, seed, ctx = {}, forward = null, lift = 0, bias = null) {
  const [h0, v0] = spreadAngles(type, seed, ctx);
  // P317: the reticle's bottom vertex is pinned to the aim point and the circle
  // grows upward, so the PATTERN is lifted by one radius (`lift`, radians)
  // along the same up axis: group centre = +R, group radius <= R, lowest round
  // exactly on the aim point. See spreadLift() for the caller-side value.
  // P320: `bias` adds the breathing sway (radians, [right, up]) on top.
  const h = h0 + (bias ? bias[0] : 0);
  const v = v0 + lift + (bias ? bias[1] : 0);
  if (!forward) return [h, v, 0];
  const b = spreadBasis(forward[0], forward[1], forward[2]);
  return [
    h * b[0] + v * b[3],
    h * b[1] + v * b[4],
    h * b[2] + v * b[5],
  ];
}
