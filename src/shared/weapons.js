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

/** P436: multiplies hold/breath/move/bloom while SCOPED (owner: every non-barrel
 *  accuracy factor halves inside the MK14 scope). `mech` and the pellet cone
 *  are barrel properties and never scale. Must ride the input uplink so the
 *  authority fires the same cone the reticle draws. */
export const SCOPE_ACC_GAIN = 0.5;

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
  //
  // P323 (owner: "一般射手站姿无依托步枪大约 5–10 MOA") — `hold` is the
  // SHOOTER's own contribution in the same radius-MOA unit: the offhand wobble
  // an average body puts on a shouldered gun (5–7 MOA standing unsupported).
  // It combines with the mechanical base in QUADRATURE — independent angular
  // errors add as variances — so the standing first shot lands at:
  //   carbine √(2.5²+5²) ≈ 5.6 MOA   (breath swing 4.6 – 6.6)
  //   rifle   √(1.5²+6²) ≈ 6.2 MOA   (4.9 – 7.3)
  //   smg     √(3.0²+7²) ≈ 7.6 MOA   (6.1 – 9.0)
  //   shotgun √(2.0²+6²) ≈ 6.3 MOA   (bead, before the pellet cone)
  // all inside the published 5–10 MOA band, while the mechanical number stays
  // readable as the group a bench/prone shooter would get.
  carbine: {
    name: 'CARBINE', damage: 48, damageSpread: 0.10, cooldown: 0.08, mag: 30, reserve: 300,
    // P368: 5.56×45 M855 — 33-38 cm of 10 % gel, i.e. one torso and out. It
    // tumbles and dumps most of its energy in the first body, so it carries
    // through ONE more body at 65 % and no further.
    pierce: 1, pierceFalloff: 0.65,
    reload: 2.1, spread: 0.00073, hold: 0.0014544, adsSpread: 0.42, recoil: 1.0, recovery: 0.36,
    speed: 880, drag: 0.00104, effective: 500, pellets: 1, tracer: 0xffe29a,
    zero: 600,
    // P332: exponential saturation curve (weapon-spread-moa-spec v1.1 §4).
    curve: { max: 120, n95: 8, delay: 0.15, rate: 180, reset: 0.2 },
  },
  rifle: {
    // P370 (owner: "mk14 的伤害性参考现实再调一下") / P371 (owner: "mk14 改成
    // 1-2 枪死（2 枪几率更高）"): 55 → 96, spread 3 % → 8 %.
    //
    // Real M80 ball out of an 18" MK14 is 9.5 g at ~833 m/s = 3,296 J; M855 out
    // of the carbine is 4.0 g at ~900 m/s = 1,620 J (STANAG 4569 test data).
    // The cartridge is 2.03x the carbine's energy and the old 55 was only 1.15x
    // — the DMR hit like a slightly heavier M4, which is not what a full-power
    // battle-rifle round does. 96 / 48 = **2.00x**, i.e. the real ratio.
    //
    // 96 ±8 % = 88.32-103.68 rolls 100 HP down in ONE round 24 % of the time and
    // in TWO 76 % — the owner's "2 shots more likely" with a real chance of the
    // one-shot a 7.62 torso hit deserves. The band is wide on purpose: at ±3 %
    // the top is 98.9 and a one-shot is impossible; the 8 % is what buys it.
    // Never 3: the floor 88.32 × 2 = 176.6.
    damage: 96, damageSpread: 0.08, cooldown: 0.2, mag: 20, reserve: 160,
    // P368/P370: 7.62×51 M80 — 45-55 cm of gel, the deepest of the four. Two
    // extra bodies at 78 % each (74.9 / 58.4 on a 100 HP mob, i.e. each of them
    // still down in 2) is what a battle rifle actually does to a line of
    // unarmoured bodies; the old 75 % left the third body at 51.8, which is 2
    // rounds by a 1.8 HP margin and read as a coin flip. The chain never
    // one-shots (best second body 80.9), which is the point: the round has
    // already spent itself on the first torso.
    pierce: 2, pierceFalloff: 0.78,
    reload: 2.6, spread: 0.00044, hold: 0.0017453, adsSpread: 0.36, recoil: 1.45, recovery: 0.78,
    speed: 853, drag: 0.00062, effective: 800, pellets: 1, tracer: 0xffd28a,
    zero: 800,
    // MK14 EBR: ≤1.5 MOA first shot, but 220 MOA once it runs away. The reset
    // window must exceed the 0.2 s trigger interval or a rapid semi-auto tap
    // restarts the burst on every round and the gun never blooms.
    curve: { max: 220, n95: 5, delay: 0.15, rate: 180, reset: 0.35 },
    // P435: the MK14 carries the only scope. Wheel-up in ADS enters, wheel-down
    // exits (game-side state machine). The number is the magnification — the
    // scope fov derives from it against the NAKED-EYE (hip) fov, owner-confirmed:
    // 2·atan(tan(hipFov/2)/mag). Every other weapon has no `scope` key and the
    // wheel is dead weight for them.
    scope: 8,
  },
  smg: {
    name: 'VULTURE SMG', damage: 26, damageSpread: 0.12, cooldown: 0.075, mag: 30, reserve: 300,
    // P368: 9 mm FMJ is a drill — 55-65 cm of gel, it exits a torso with most of
    // its speed. One extra body only, and it pays the steepest falloff (50 %)
    // because a 124 gr ball round leaves little behind: it punches a hole, it
    // does not tear one.
    pierce: 1, pierceFalloff: 0.50,
    reload: 1.7, spread: 0.00087, hold: 0.0020362, adsSpread: 0.55, recoil: 0.60, recovery: 0.18,
    speed: 400, drag: 0.0028, effective: 200, pellets: 1, tracer: 0x9ad8ff,
    zero: 200,
    curve: { max: 25, n95: 12, delay: 0.15, rate: 180, reset: 0.2 },
  },
  shotgun: {
    name: 'BREACH', damage: 14, damageSpread: 0.06, cooldown: 0.25, mag: 8, reserve: 64,
    // P368: a single 00 pellet (8.4 mm, 3.5 g, ~400 m/s) reaches 30-38 cm of gel
    // and stays there, so pellets do NOT penetrate: `pierce: 0` keeps each one
    // in the first body it touches.
    pierce: 0, pierceFalloff: 1,
    reload: 2.9, spread: 0.013, aimError: 0.00058, hold: 0.0017453, adsSpread: 0.75,
    recoil: 1.70, recovery: 0.6,
    speed: 280, drag: 0.0060, effective: 70, pellets: 9, tracer: 0xffc878,
    zero: 100,
    curve: { max: 80, n95: 6, delay: 0.15, rate: 180, reset: 0.4 },
  },
};

export const WEAPON_ORDER = ['carbine', 'rifle', 'smg', 'shotgun'];

/**
 * P368 (owner: "加强伤害值…所有伤害可以是一个浮动值") — the damage ladder is now
 * anchored to the ZOMBIE's 100 HP (see `ENEMY_HP`), not to a per-gun feel
 * number, and every round rolls its own damage.
 *
 * P369 (owner: "既然是浮动伤害值，那么允许 m4 打躯干 2-3 枪死（3 枪死几率更高），
 * smg 则 4-5 枪死"): the roll is now PER GUN (`damageSpread`), because "how
 * often the count changes" is a design property of each weapon, not one global
 * percentage. A count only flips when the roll lands near the HP boundary, so
 * the width of the band is what buys the overlap:
 *
 *   carbine  48 ±10 %  → 2 shots ~17 %, 3 shots ~83 %   (48 × 2 = 96 mean)
 *   rifle    96 ±8 %   → 1 shot 24 %, 2 shots 76 %  (88.32 × 2 = 176.6, never 3)
 *   smg      26 ±12 %  → 4 shots ~86 %, 5 shots ~14 %   (26 × 4 = 104 mean)
 *   shotgun  14 ±6 %   → 9 pellets 118-134 = one shell at contact, ~7 = two
 *
 * The band widths are the smallest that produce the wanted overlap while
 * keeping the impossible cases impossible: the carbine's 3-shot floor is
 * 43.2 × 3 = 129.6 (never needs 4) and its 1-shot ceiling 52.8 (never kills in
 * 1); the SMG's 3-shot ceiling is 29.12 × 3 = 87.4 (never kills in 3).
 *
 * Heads (zombie tier multiplier 5, `ENEMY_HIT_TIERS`): carbine 216 at the worst
 * roll, rifle 480, SMG 114.4 — every one of them one-shot, and the SMG is why
 * the multiplier is 5 rather than 4: its ±12 % floor is 22.88, which × 4 is
 * 91.5 and would have made one headshot in three fail. A shotgun pellet is
 * 65.8-74.2, so TWO pellets (131.6 worst case) put a zombie down and one does
 * not.
 *
 * The roll is DETERMINISTIC on the round id, so a replay, a probe and the
 * authority all agree; clients never roll their own damage (they only see the
 * `mobHit` hp that came out of this).
 */
export const DAMAGE_JITTER = 0.06;

/** One 32-bit integer hash -> [0,1). Same mixer as `hash2` below. */
function hash1(seed) {
  let x = Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * A round's damage: base ±`spread` (the weapon's own `damageSpread`, falling
 * back to `DAMAGE_JITTER`), deterministic on `seed`.
 */
export function rollDamage(base, seed, spread = DAMAGE_JITTER) {
  const b = Number(base);
  if (!Number.isFinite(b)) return 0;
  const j = Number(spread);
  if (!(j > 0)) return b;
  return b * (1 + (hash1(seed) * 2 - 1) * j);
}

/**
 * P324 (owner: "武器上抬归零范围按对应武器设定，超过最大归零后只能按最大归零
 * 上抬弹道") — the range the sights are ZEROED at, in metres:
 *
 *   carbine  600  — iron sights, the owner's figure for a rifle
 *   rifle    800  — the marksman gun's OPTIC zero (its effective range)
 *   smg      200  — short-range iron sights, 9 mm drops like a stone past it
 *   shotgun  100  — bead, buckshot
 *
 * The barrel is only ever elevated enough to put the round on the crosshair AT
 * THIS RANGE. Closer than it, the solve still aims true (a 100 m shot with a
 * 600 m zero is flat anyway); past it the barrel stays at the zero elevation
 * and the round falls progressively lower than the reticle — the player has to
 * hold over, exactly like a real rifle. Before P324 the solver compensated at
 * any distance, which made every gun a laser at 1 km.
 */
const ZERO_RANGE = Object.fromEntries(
  Object.entries(WEAPONS).map(([k, w]) => [k, w.zero ?? 300]),
);
/** Live overrides from the F1 panel (`zero.<type>` rows); none by default. */
const zeroOverride = {};
export function zeroRange(type) {
  const v = zeroOverride[type];
  return Number.isFinite(v) ? v : (ZERO_RANGE[type] ?? 300);
}
export function setZeroRange(type, v) {
  const n = Number(v);
  if (!(n > 0)) return zeroRange(type);
  zeroOverride[type] = Math.min(1200, Math.max(25, n));
  return zeroOverride[type];
}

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
export const BLOOM_PER_RECOIL = 5.0;

/**
 * P323 (owner: "把所有影响散布的因素都量化成 MOA"): every term of the cone is
 * now an ANGULAR RADIUS IN MOA and they combine in quadrature, so the number in
 * the F1 panel is the number the rounds obey. Units:
 *   - `bloomPerRecoil` — MOA of extra radius each shot adds, per unit of the
 *     weapon's recoil impulse. Carbine (recoil 1.0) at 8 shots = 40 MOA, which
 *     reproduces the P316 "×17 of a 2.5 MOA cone" look without expressing bloom
 *     as a multiplier any more.
 *   - `movePerMs` — MOA per m/s of ground speed (walk 1.8 m/s → 18 MOA).
 *   - `breathGain`/`breathPeriod` — the ±fraction and cycle of the hold wobble.
 *   - `holdScale` — one multiplier on the shooter's own hold.
 * Mirrored to the authority with `{t:'bloom'}` / `{t:'breath'}`.
 */
export const weaponTuning = {
  bloomPerRecoil: BLOOM_PER_RECOIL,
  breathGain: 0.22,
  breathPeriod: 4,
  holdScale: 1,
  movePerMs: 10,
  /** P333: cone ∝ v^moveExponent instead of ∝ v — a walk's bob amplitude, its
   *  step rate AND the shooter's failing upper-body isolation all grow with
   *  speed, so 3× the speed is ~5.8× the cone, not 3×. Anchored at the walk
   *  speed, so `movePerMs` keeps meaning "MOA per m/s at 1.8 m/s". */
  moveExponent: 1.6,
  /** P333: the vertical axis degrades more than the lateral one. Real running
   *  shooters' hit patterns stretch in y far more than in x (Kerkhoff et al.,
   *  J Forensic Sci 2016) because the gait bobs vertically and roll is smaller. */
  moveVertical: 1.4,
};

/** Clamp to a range where bloom stays a cone, not a firehose. */
export function setBloomPerRecoil(v) {
  const n = Number(v);
  weaponTuning.bloomPerRecoil = Math.min(20, Math.max(0, Number.isFinite(n) ? n : BLOOM_PER_RECOIL));
  return weaponTuning.bloomPerRecoil;
}

/**
 * P322: breathing is a live knob too. `breathGain` is the ± fraction the cone
 * swings by (0 = no breathing at all, 0.22 = the realistic ±22 %), and
 * `breathPeriod` is the cycle in seconds (a relaxed adult sits at 4 s).
 * Both are mirrored to the authority with `{t:'breath'}`, because the server
 * computes the same cone — a client-only slider would desync the drawn circle
 * from the real spread.
 */
export function setBreathGain(v) {
  const n = Number(v);
  weaponTuning.breathGain = Math.min(1.5, Math.max(0, Number.isFinite(n) ? n : 0.22));
  return weaponTuning.breathGain;
}
export function setBreathPeriod(v) {
  const n = Number(v);
  weaponTuning.breathPeriod = Math.min(12, Math.max(1, Number.isFinite(n) ? n : 4));
  return weaponTuning.breathPeriod;
}

/**
 * P323: one multiplier on the SHOOTER's hold, applied to every weapon. 1 = the
 * per-gun `hold` MOA as authored (5–7 MOA, average standing shooter); 0 = a
 * machine rest, 2 = a tired recruit. Mirrored to the authority with the same
 * `{t:'breath'}` packet (field `h`).
 */
export function setHoldScale(v) {
  const n = Number(v);
  weaponTuning.holdScale = Math.min(3, Math.max(0, Number.isFinite(n) ? n : 1));
  return weaponTuning.holdScale;
}

/** P323: how much cone a metre per second of ground speed buys, in MOA. */
export function setMovePerMs(v) {
  const n = Number(v);
  weaponTuning.movePerMs = Math.min(30, Math.max(0, Number.isFinite(n) ? n : 10));
  return weaponTuning.movePerMs;
}

/** P333: how fast the cone grows with speed (1 = straight line). */
export function setMoveExponent(v) {
  const n = Number(v);
  weaponTuning.moveExponent = Math.min(2.5, Math.max(1, Number.isFinite(n) ? n : 1.6));
  return weaponTuning.moveExponent;
}
/** P333: how much wider the vertical axis is than the lateral one. */
export function setMoveVertical(v) {
  const n = Number(v);
  weaponTuning.moveVertical = Math.min(2, Math.max(1, Number.isFinite(n) ? n : 1.4));
  return weaponTuning.moveVertical;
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
 * Breathing as a cone-size cycle: ±22 % around 1, 4 s period. The owner
 * (P321) asked for exactly this visual — "准星圈放大缩小模拟" — so breathing is
 * back on the RADIUS channel; the positional figure-of-eight (P320) is retired.
 * Amplitude lives in `BREATH_GAIN` so it can be tuned without touching the
 * shape of the curve.
 */
export const BREATH_GAIN = 0.22;
export function breathFactor(seed = 0, time = Date.now() / 1000) {
  const gain = weaponTuning.breathGain;
  const period = weaponTuning.breathPeriod;
  return 1 + gain * Math.sin(time * (Math.PI * 2 / period) + (seed % 16) * 0.7);
}

/** One MOA in radians (1/60 degree). */
export const MOA = 0.0002908882;

/**
 * P330/P332 (owner: "各武器的基准 MOA、后坐力 MOA、最大 MOA 参数也加入到 F1
 * 面板里") — the numbers a shooter would actually name, per gun, each an ANGULAR
 * RADIUS in MOA (the same unit the panel budget prints, so the slider value and
 * the printed line are the same number):
 *
 *   base    the BARREL alone — bench/prone mechanical precision. This is
 *           `w.spread` for single-projectile guns and `w.aimError` for the
 *           shotgun (whose `spread` is the pellet cone, see `cone`).
 *   max     the cone a sustained burst saturates at, and a hard ceiling on the
 *           whole aim disc. Finite per gun since P332 (the curve needs an
 *           asymptote); the panel can drag it, the reset button restores it.
 *   n95     rounds to reach ~95 % of `max` — the SHAPE of the curve. This
 *           replaced the old "MOA per shot" row: the doc's model derives the
 *           per-shot increment from base/max/n95, so there is no fixed step to
 *           tune any more.
 *   delay   seconds of silence before the cone starts relaxing.
 *   rate    MOA/s the cone relaxes at after `delay`.
 *   reset   seconds of silence after which the round count is forgotten (must
 *           exceed the weapon's cooldown, see the P332 note below).
 *   cone    the fixed barrel cone of a multi-pellet shell (shotgun only): immune
 *           to stance, breath, recoil and ADS — a barrel property (P148/P162).
 *
 * Everything is read through the getters below, so a panel override reaches the
 * reticle, the client's predicted tracers AND the authority's hit calc at once.
 * Overrides live in memory; the panel persists them to debug-settings.json the
 * same way it does `wp.bloom` / `wp.zero.*`.
 */
/**
 * P332 (owner handed over `weapon-spread-moa-spec-realistic.md` v1.1, "按这个
 * 文档的方法改进当前后坐力 MOA 因素") — the per-shot bloom is no longer a fixed
 * increment. A burst follows the doc's exponential saturation:
 *
 *   S(n) = Base + (Max − Base) · (1 − e^(−3n/N95)),  clamped to Max
 *
 * n counts the rounds ALREADY fired in this burst (the shot about to leave uses
 * the value for the rounds before it, so a cold first round is pure Base), Base
 * is `baseMoa()` (the barrel), Max is `maxMoa()` (the ceiling the curve
 * asymptotes to), and N95 is "rounds to reach ~95 % of Max" (1 − e^−3 = 0.9502).
 *
 * Recovery is the doc's §3: nothing for `delay` seconds after the last round,
 * then the cone shrinks linearly at `rate` MOA/s; once `reset` seconds of
 * silence have passed the ROUND COUNT is forgotten too, so the next tap
 * restarts the curve from n = 1 instead of resuming a 30-round asymptote. The
 * cone itself is never snapped back to Base — it keeps relaxing at `rate`,
 * which is the only difference from the doc's pseudocode (`S = Base`) and it
 * is deliberate: an instant snap after a 0.2 s pause reads as a glitch on the
 * reticle, and the numeric difference is gone within a few hundred ms.
 *
 * `reset` MUST be longer than the weapon's cooldown, or every round of a rapid
 * semi-auto restarts the burst and the gun never blooms (rifle 0.35 s vs 0.2 s
 * trigger interval, shotgun 0.4 s vs 0.25 s).
 *
 * `recovery` on the weapon (P160) is now only used by the camera kick.
 */
const SPREAD_MOA_LIMITS = {
  base: [0, 100], max: [1, 300], n95: [1, 40], delay: [0, 1], rate: [0, 1200], reset: [0.02, 2], cone: [0, 300],
};
/** type -> { base?, max?, n95?, delay?, rate?, reset?, cone? }; a missing key
 *  means "code default" (the `curve` block authored on the weapon). */
const spreadMoaOverride = new Map();
const moaSlot = (type) => {
  let s = spreadMoaOverride.get(type);
  if (!s) { s = {}; spreadMoaOverride.set(type, s); }
  return s;
};

/** Rounds in a burst the panel prints as the reference figure. No longer a
 *  clamp — the exponential curve saturates on its own. */
export const BURST_CLAMP = 8;

/** Code default of a gun's mechanical radius, in MOA. */
export function naturalBaseMoa(type) {
  const w = weaponOf(type);
  return (w.aimError ?? w.spread) / MOA;
}
/** Code default fixed pellet cone (0 for single-projectile guns). */
export function naturalConeMoa(type) {
  const w = weaponOf(type);
  return (w.pellets || 1) > 1 ? w.spread / MOA : 0;
}
/** The authored curve block, with the live overrides on top. */
function curveOf(type) {
  const w = weaponOf(type);
  const c = w.curve || {};
  const o = spreadMoaOverride.get(type) || {};
  const pick = (k, d) => (Number.isFinite(o[k]) ? o[k] : (Number.isFinite(c[k]) ? c[k] : d));
  return {
    max: pick('max', 120),
    n95: pick('n95', 8),
    delay: pick('delay', 0.15),
    rate: pick('rate', 180),
    reset: pick('reset', 0.2),
  };
}

export function baseMoa(type) {
  const o = spreadMoaOverride.get(type)?.base;
  return Number.isFinite(o) ? o : naturalBaseMoa(type);
}
export function coneMoa(type) {
  const o = spreadMoaOverride.get(type)?.cone;
  return Number.isFinite(o) ? o : naturalConeMoa(type);
}
/** Ceiling (and the asymptote of the curve) in MOA — always finite now. */
export function maxMoa(type) { return curveOf(type).max; }
export function n95Of(type) { return curveOf(type).n95; }
export function recoveryDelayOf(type) { return curveOf(type).delay; }
export function recoveryRateOf(type) { return curveOf(type).rate; }
export function resetWindowOf(type) { return curveOf(type).reset; }

/**
 * The doc's §2 formula: cone radius in MOA after `n` rounds of the burst.
 * A cold gun (n <= 0) returns Base, so the first round of a magazine is exactly
 * the mechanical precision — the P331 fix ("首发不该吃掉一发后坐").
 */
export function curveMoa(type, n) {
  const base = baseMoa(type);
  const max = Math.max(base, maxMoa(type));
  const shots = Number.isFinite(n) ? Math.max(0, n) : 0;
  if (shots <= 0) return base;
  const s = base + (max - base) * (1 - Math.exp(-3 * shots / Math.max(0.5, n95Of(type))));
  return Math.min(s, max);
}

/** A fresh burst clock — one per player per life (both ends own one). */
export function newSpreadState() {
  return { shots: 0, moa: 0, last: -1e9 };
}

/**
 * Cone in MOA RIGHT NOW, given the burst clock: the value at the last round,
 * minus whatever the recovery clock has given back. Pure — safe to call from
 * the render loop, the reticle HUD and the fire solver alike.
 */
export function spreadMoaAt(state, type, now) {
  const base = baseMoa(type);
  if (!state || !(state.moa > 0)) return base;
  const idle = Math.max(0, now - state.last);
  const delay = recoveryDelayOf(type);
  if (idle <= delay) return Math.max(base, Math.min(state.moa, maxMoa(type)));
  const relaxed = state.moa - recoveryRateOf(type) * (idle - delay);
  return Math.max(base, Math.min(relaxed, maxMoa(type)));
}

/**
 * Forget the round count once the burst is over (doc §3: ShortBurstResetWindow).
 * Called every tick/frame; cheap and idempotent. Returns the cone right now.
 */
export function stepSpread(state, type, now) {
  if (!state) return baseMoa(type);
  if (state.shots > 0 && now - state.last > resetWindowOf(type)) state.shots = 0;
  return spreadMoaAt(state, type, now);
}

/**
 * Register a round that was just fired: advance n, move the cone to the curve's
 * new value (never BELOW what the recovery clock already left) and stamp the
 * clock. Both ends call this AFTER solving the round, so the round itself is
 * laid out with the cone the player was shown.
 */
export function noteShot(state, type, now) {
  if (!state) return baseMoa(type);
  const idle = now - state.last;
  if (!(state.shots > 0) || idle > resetWindowOf(type)) state.shots = 0;
  state.shots += 1;
  const current = spreadMoaAt(state, type, now);
  state.moa = Math.max(current, curveMoa(type, state.shots));
  state.last = now;
  return state.moa;
}

/**
 * Cone the curve reaches after BURST_CLAMP rounds — the number the F1 panel
 * prints next to `max` so the ceiling has a reference.
 */
export function sustainedMoa(type) {
  return curveMoa(type, BURST_CLAMP);
}

function writeMoa(type, key, v) {
  if (!weaponChecksOut(type)) return; // unknown type: ignore, never throw
  const n = Number(v);
  const [lo, hi] = SPREAD_MOA_LIMITS[key];
  const c = Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
  moaSlot(type)[key] = c;
  return c;
}
function weaponChecksOut(type) {
  return Object.prototype.hasOwnProperty.call(WEAPONS, type);
}
export function setBaseMoa(type, v) { return writeMoa(type, 'base', v); }
export function setConeMoa(type, v) { return writeMoa(type, 'cone', v); }
export function setMaxMoa(type, v) { return writeMoa(type, 'max', v); }
export function setN95(type, v) { return writeMoa(type, 'n95', v); }
export function setRecoveryDelay(type, v) { return writeMoa(type, 'delay', v); }
export function setRecoveryRate(type, v) { return writeMoa(type, 'rate', v); }
export function setResetWindow(type, v) { return writeMoa(type, 'reset', v); }
/** Drop every override for one gun (or all of them) — back to code defaults. */
export function resetSpreadMoa(type) {
  if (type) spreadMoaOverride.delete(type);
  else spreadMoaOverride.clear();
}

/**
 * Angular radius of the AIM-ERROR circle (P162), in radians — where the gun's
 * whole muzzle is pointed, i.e. the random aim position the reticle describes.
 * P323: now a thin wrapper on `dispersion()` (see below), which itemises the
 * budget in MOA; callers here only ever need the total.
 */
export function aimRadius(type, ctx = {}) {
  return dispersion(type, ctx).aim;
}

/**
 * P323 (owner: "把所有影响散布的因素都量化成 MOA，弹道按这个 MOA 散布") —
 * the cone as an ITEMISED BUDGET, every line an angular radius in radians
 * (multiply by 1/MOA for the number shown in the F1 panel):
 *
 *   mech    the gun alone: bench/prone mechanical precision (2.5 MOA carbine,
 *           1.5 match rifle, 3.0 SMG, 2.0 shotgun bead). ADS multiplier rides
 *           here — it is a sight/barrel property, not a body one.
 *   hold    the SHOOTER's own wobble: 5-7 MOA of offhand hold for an average
 *           shooter standing unsupported (owner's reference band 5-10 MOA for a
 *           rifle). `holdScale` in the panel scales all four guns at once.
 *   breath  the breathing part of `hold`, as a signed ± swing of it (an inhale
 *           steadies or loosens the hold; the cone grows and shrinks).
 *   move    ground speed × `movePerMs` — walking 1.8 m/s adds 18 MOA, so a walk
 *           costs ~3.4x the standing cone (FM 3-22.9: walking fire is a
 *           desperation skill, not a technique).
 *   bloom   what the burst adds ON TOP of the barrel: `curve − base`, where
 *           `curve` is the P332 saturation curve S(n) of the doc (see
 *           `curveMoa`). Zero on a cold first round; approaches `max − base`
 *           once the burst saturates. `recoil` is kept as an alias.
 *
 * The total is the QUADRATURE sum: independent angular errors add as variances,
 * which is why a 2.5 MOA barrel in 5 MOA hands is a 5.6 MOA cone and not 7.5.
 * The reticle draws `total`, and `spreadOffset` samples a disc of exactly that
 * radius — one number, both jobs.
 */
export function dispersion(type, ctx = {}) {
  const w = weaponOf(type);
  if (typeof ctx === 'boolean') ctx = { aiming: ctx }; // old (type, seed, bool) callers
  const ads = ADS_GAINS && ctx.aiming;
  // P436 (owner: "进瞄准镜后除武器基准 MOA 外其它精准因素降一半"): hold, breath,
  // movement and burst bloom each × 0.5 while scoped. `mech` and the shotgun
  // `pellet` cone are BARREL properties and stay untouched. `ctx.scoped` rides
  // the input uplink (client + server build the same flag), so the authority
  // fires the same halved cone the reticle promises.
  const scoped = ctx.scoped === true ? SCOPE_ACC_GAIN : 1;
  const base = baseMoa(type);
  const mech = base * MOA * (ads ? w.adsSpread : 1);
  const hold = (w.hold ?? 0) * weaponTuning.holdScale * scoped;
  const breath = hold * ((ctx.breath ?? 1) - 1);
  // P333: 3.5× the walk speed instead of 2.5× — a sprint is 3× (5.4 m/s) and the
  // old clamp quietly charged it as 4.5, so the fastest gait was the one the
  // model under-priced most.
  const speed = Math.min(Math.max(ctx.speed || 0, 0), PLAYER_SPEED * 3.5);
  const over = speed / PLAYER_SPEED;
  const move = speed * weaponTuning.movePerMs * MOA
    * Math.pow(over, weaponTuning.moveExponent - 1) * scoped;
  // P332: the burst term is the doc's saturation curve, not `perShot × shots`.
  // `ctx.spreadMoa` is the live clock value (both ends own one); without it we
  // fall back to the closed form so probes and unit maths keep working.
  const curve = Number.isFinite(ctx.spreadMoa)
    ? Math.max(base, Math.min(ctx.spreadMoa, maxMoa(type)))
    : curveMoa(type, ctx.burst || 0);
  // What the burst ADDS on top of the barrel. base + bloom = curve, so the
  // standing still n = 0 cone is exactly the old mechanical one (P323/P314c).
  const bloom = Math.max(0, curve - base) * MOA * (ads ? 0.5 : 1) * scoped;
  // Buckshot adds its own fixed barrel cone, and a pellet can land anywhere in
  // aim ⊕ cone, so the worst case is the LINEAR sum (P148/P162 behaviour kept).
  const pellet = coneMoa(type) * MOA;
  // P333: the cone is an ELLIPSE, not a disc. Everything the body adds is
  // isotropic, but the movement term is not: a walk bobs vertically far more
  // than it rolls, so its vertical share is `moveVertical` times its lateral
  // one. `aim` stays the WORST axis (so the drawn circle still contains every
  // round) and `aimX`/`aimY` are what `spreadAngles` samples.
  let body = Math.hypot(mech, hold + breath, bloom);
  // P333: `max` governs the SHOOTER (hold + breath + recoil), never the gait.
  // Capping movement too made a low-ceiling gun blind to running — the SMG's
  // 25 MOA ceiling swallowed a whole walk, so sprinting with it was literally
  // as accurate as a slow shuffle. Movement is a separate physical channel, so
  // it adds on top of the capped body term.
  const cap = maxMoa(type);
  let capped = false;
  if (cap > 0 && body > cap * MOA) {
    body = cap * MOA;
    capped = true;
  }
  const aimX = Math.hypot(body, move);
  const aimY = Math.hypot(body, move * weaponTuning.moveVertical);
  const aim = Math.max(aimX, aimY);
  return {
    mech, hold, breath, move, bloom, curve, pellet,
    moveY: move * weaponTuning.moveVertical,
    // P332: `recoil` is the pre-P332 name of the burst term. Kept as an alias so
    // older debug readers keep printing a number instead of `undefined`.
    recoil: bloom,
    aimX, aimY, aim, total: aim + pellet, cap, capped,
  };
}

/** Fixed barrel-cone radius of a multi-pellet shell (P162), in radians —
 *  00 buck patterns are a BARREL property: no stance, no recoil bloom, no
 *  breath, no ADS. Returns 0 for single-projectile guns (their whole cone
 *  is aim error). P330: the number now comes from the `cone` MOA row. */
export function pelletConeRadius(type) {
  return coneMoa(type) * MOA;
}

/**
 * Angular radius of the drawn reticle / the total shot spread (P162): the
 * aim-error circle PLUS the fixed pellet cone for shotguns (impacts can land
 * anywhere in aim ⊕ cone, and the worst case is the sum). Single-projectile
 * guns are unchanged — their cone is entirely aim error.
 */
export function spreadRadius(type, ctx = {}) {
  return dispersion(type, ctx).total;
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
  // P333: sample the aim error on the ELLIPSE the budget describes (`aimX`
  // lateral, `aimY` vertical) rather than on a disc of the worst axis. The
  // drawn circle is still `spreadRadius`, so every round stays inside it; what
  // changed is that a moving shot is now more likely to miss HIGH or LOW.
  const disp = dispersion(type, ctx);
  const aimX = disp.aimX;
  const aimY = disp.aimY;
  if (coneR > 0) {
    // Shotgun: aim centre from the shared shot seed, fixed cone per pellet.
    const aimSeed = (seed - (ctx.pellet || 0) * PELLET_SEED_STEP) | 0;
    const [au, av] = hash2(aimSeed);
    const [cu, cv] = hash2((aimSeed ^ (ctx.pellet || 0)) * 31 + 0x5bf03635);
    const aa = au * Math.PI * 2;
    const ca = cu * Math.PI * 2;
    const ar = Math.sqrt(av);
    const cr = coneR * Math.sqrt(cv);
    // Vector sum of the two discs; worst case |ar + cr| = spreadRadius.
    return [
      Math.cos(aa) * ar * aimX + Math.cos(ca) * cr,
      Math.sin(aa) * ar * aimY + Math.sin(ca) * cr,
    ];
  }
  if (!aimX && !aimY) return [0, 0];
  const [u, v] = hash2(seed);
  const a = u * Math.PI * 2;
  // sqrt keeps the area uniform; without it shots crowd the centre.
  const r = Math.sqrt(v);
  const rndX = Math.cos(a) * r * aimX;
  const rndY = Math.sin(a) * r * aimY;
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
    // The "之" path lives on a UNIT disc now and is stretched onto the ellipse,
    // so its rows still climb the full height of a moving cone.
    const path = serpentineOffset(1, ctx.shot);
    const px = path[0] * aimX;
    const py = path[1] * aimY;
    return [rndX + (px - rndX) * blend, rndY + (py - rndY) * blend];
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
export function spreadOffset(type, seed, ctx = {}, forward = null, lift = 0) {
  const [h, v0] = spreadAngles(type, seed, ctx);
  // P317: the reticle's bottom vertex is pinned to the aim point and the circle
  // grows upward, so the PATTERN is lifted by one radius (`lift`, radians)
  // along the same up axis: group centre = +R, group radius <= R, lowest round
  // exactly on the aim point. See spreadLift() for the caller-side value.
  const v = v0 + lift;
  if (!forward) return [h, v, 0];
  const b = spreadBasis(forward[0], forward[1], forward[2]);
  return [
    h * b[0] + v * b[3],
    h * b[1] + v * b[4],
    h * b[2] + v * b[5],
  ];
}
