/**
 * In-game QA panel (F1) for the LAAS derivative.
 *
 * The upstream panel is tied to terraform's grass/tree/cloud systems, which do
 * not exist here. This version keeps only the controls that drive live state in
 * this build: camera, muzzle/shoulder, bloom, torch, clock, weapon rigs and a
 * few QA shortcuts. Settings are merged into the same debug-settings.json the
 * server exposes at /api/debug-settings.
 */
import type { Engine } from '../core/Engine';
import { frameBox } from '../core/frame';
import type { TerrafrontGame } from '../game/TerrafrontGame';
import {
  muzzleOffset, setMuzzleOffset,
  setShoulderOffset, shoulderOffset,
} from '../shared/combat.js';
import {
  baseMoa, coneMoa, maxMoa, n95Of, recoveryDelayOf, recoveryRateOf, resetSpreadMoa,
  resetWindowOf, setBaseMoa, setConeMoa, setMaxMoa, setN95, setRecoveryDelay,
  setRecoveryRate, setResetWindow, setBreathGain, setBreathPeriod,
  setHoldScale, setMovePerMs, setMoveExponent, setMoveVertical, setZeroRange, sustainedMoa, weaponTuning, zeroRange,
} from '../shared/weapons.js';
import { resetReticleTuning, reticleTuning } from '../game/reticle';
import { scopeSettings, syncScopeDarkness } from './scopeOverlay.js';
import { resetTopDownSettings, topDownSettings } from './topDown.js';
import { occlusionSettings, xraySettings } from './occlusion.js';
import { syncEnemyXrayUniforms } from './enemyFleet.js';
import { canopyKnobs, setCanopyKnobs, canopySettings, setCanopyAlpha } from '../render/VegInstance.js';import { cameraSettings, DEFAULT_CAMERA, resetCameraSettings } from '../shared/camera.js';
import {
  setTorchAdaptTest, setTorchAxisFade, torchAngle, torchAxisFade,
  torchBeamGain, torchDustGain, torchFlareDayFloor,
  torchIntensity, torchMount, torchRange, touchTorchMount,
} from './player.js';
import {
  resetWeaponRig, rigFor, touchWeaponRig,
  WEAPON_TYPES, type WeaponRigType,
} from './weaponRig.js';
import { windU } from '../render/Wind.js';
import { setVegLodScale } from '../render/VegInstance.js';
import { audio } from './audio.js';
import {
  MOB_BODY_RADIUS, MOB_BODY_RADIUS_DEFAULT, PLAYER_BODY_RADIUS, setMobBodyRadius,
} from '../shared/playerHitbox.js';
import {
  GUN_HEARING_DEFAULT, HEARING_HOLD_DEFAULT, gunHearing, hearingHold,
  resetHearing, setGunHearing, setHearingHold,
} from '../shared/hearing.js';

export interface DebugPanelApi {
  setVisible(v: boolean): void;
  readonly visible: boolean;
  save(): Promise<void>;
  load(): Promise<void>;
}

type NumBinding = {
  key: string; label: string; min: number; max: number; step: number;
  get(): number; set(v: number): void;
  /** LAAS render tuning is session-only — never written to debug-settings.json. */
  persist?: boolean;
};

/** P332 (owner: "MOA 调节项太长，做成下拉按武器区分") — the four guns the
 *  spread group switches between. One block of rows is drawn per gun, and only
 *  the selected one is visible; every row still exists in the DOM, so probes and
 *  `debug-settings.json` keep addressing `moa.<gun>.<field>` regardless. */
const MOA_GUNS = WEAPON_TYPES;

const fmt = (v: number, step: number): string =>  step >= 1 ? String(Math.round(v)) : v.toFixed(step >= 0.1 ? 2 : 3).replace(/0+$/, '').replace(/\.$/, '');

const CSS = `
#qa-panel{position:fixed;top:0;right:0;width:328px;max-height:100vh;overflow-y:auto;overflow-x:hidden;
  background:rgba(12,16,22,.94);color:#d8e2ee;font:12px/1.45 ui-monospace,Consolas,monospace;
  border-left:1px solid #334158;z-index:9000;padding:10px 12px 26px;box-shadow:-8px 0 28px rgba(0,0,0,.45)}
#qa-panel.hidden{display:none}
#qa-panel h3{margin:2px 0 8px;font-size:12px;letter-spacing:.08em;color:#8fb6e8;text-transform:uppercase}
#qa-panel .grp{border-top:1px solid #263345;padding:8px 0 4px;margin-top:6px}
#qa-panel .row{display:flex;align-items:center;gap:6px;margin:3px 0}
#qa-panel .row label{flex:0 0 112px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#a9bad0}
#qa-panel .row input[type=range]{flex:1;min-width:0;accent-color:#5ea0e8}
#qa-panel .row .val{flex:0 0 48px;text-align:right;color:#f0d68a}
#qa-panel .row input[type=checkbox]{accent-color:#5ea0e8}
#qa-panel .btn{background:#24354a;color:#dbe8f7;border:1px solid #3d5470;border-radius:3px;
  padding:3px 8px;cursor:pointer;font:inherit;margin:2px 4px 2px 0}
#qa-panel .btn:hover{background:#335075}
#qa-panel select{background:#1a2534;color:#d8e2ee;border:1px solid #3d5470;font:inherit;padding:2px 4px;max-width:170px}
#qa-panel .stat{color:#8de0a8;white-space:pre-wrap}
#qa-panel .hint{color:#6b8099;font-size:11px}
#qa-tab{position:fixed;right:0;top:42%;z-index:9001;background:#24354a;color:#cfe0f4;
  border:1px solid #3d5470;border-right:none;border-radius:5px 0 0 5px;padding:8px 5px;
  cursor:pointer;font:11px ui-monospace,monospace;writing-mode:vertical-rl}
`;

export function initDebugPanel(
  game: TerrafrontGame,
  engine: Engine,
  freeFly: import('./freeFly').FreeFlyControls | null = null,
): DebugPanelApi {
  const controls = game.refs.controls as { setPanelMode(on: boolean): void; adsToggle?: boolean };
  const net = game.refs.net as {
    id: number;
    players: Map<number, { weapon?: string; a?: number }>;
    sendMuzzle(r: number, f: number, u: number): void;
    sendShoulder(r: number, u: number): void;
    sendBloom(v: number): void;
    sendZero(weapon: string, v: number): void;
    sendBreath(gain: number, period: number, holdScale: number, movePerMs: number, moveExponent?: number, moveVertical?: number): void;
    sendMoa(weapon: string, v: {
      base: number; max: number; n95: number;
      delay: number; rate: number; reset: number; cone: number;
    } | null): void;
    sendMobRadius(v: number): void;
    sendHearing(v: { shotgun: number; smg: number; carbine: number; rifle: number; hold: number }): void;
    sendTime(p: { h?: number; s?: number; lat?: number; d?: number }): void;
    onTime?: (m: { h: number; s?: number; lat?: number; d?: number }) => void;
  };

  // Mirror the authoritative clock without replacing the game's own handler.
  let clockHour = 10.5;
  let clockSpeed = 6;
  let clockLat = 30;
  let clockDay = 172;
  /** P276: mirrors a broadcast from ANOTHER client's panel into the slider
   *  rows — assigned once the bindings exist, null before that. */
  let mirrorClockRows: (() => void) | null = null;
  const prevOnTime = net.onTime;
  net.onTime = (m) => {
    clockHour = m.h;
    if (Number.isFinite(m.s)) clockSpeed = m.s;
    if (Number.isFinite(m.lat)) clockLat = m.lat;
    if (Number.isFinite(m.d)) clockDay = m.d;
    mirrorClockRows?.();
    prevOnTime?.(m);
  };

  let weaponType: WeaponRigType = 'carbine';
  const bindings: NumBinding[] = [];
  const add = (b: NumBinding): void => { bindings.push(b); };

  // --- camera ----------------------------------------------------------------
  (['hipBoom', 'adsBoom', 'fov', 'adsFov', 'sprintFov', 'kick', 'kickRate', 'kickRoll', 'bob', 'bobRate', 'bobRoll'] as const)
    .forEach((k) => {
      const def = DEFAULT_CAMERA[k];
      const range: [number, number] = k === 'fov' ? [45, 90]
        : k === 'adsFov' ? [20, 70]
          : k === 'sprintFov' ? [0, 20]
            : k.includes('Boom') ? [0.5, 8] : [0, 3];
      add({
        key: `cam.${k}`, label: k, min: range[0], max: range[1],
        step: Number.isInteger(def) ? 1 : 0.05,
        get: () => cameraSettings[k],
        set: (v) => { cameraSettings[k] = v; },
      });
    });

  // God-mode flight speed. Session-only: a debug camera setting must never
  // leak into debug-settings.json (same rule as perf/quality knobs).
  add({
    key: 'fly.speed', label: '飞行速度 (m/s)', min: 1, max: 300, step: 1, persist: false,
    get: () => freeFly?.speed ?? 40,
    set: (v) => { if (freeFly) freeFly.speed = v; },
  });

  // --- top-down view (P392) --------------------------------------------------
  // The camera distance and angle of the fixed overhead rig. These are framing
  // preferences, so they persist like `cam.*`; the mode switch itself is a
  // checkpoint below (localStorage + `?td=0`), not a number.
  add({
    key: 'td.dist', label: '相机距离 (m)', min: 4, max: 40, step: 0.5,
    get: () => topDownSettings.dist,
    set: (v) => { topDownSettings.dist = v; },
  });
  add({
    key: 'td.pitch', label: '俯角 (°)', min: 15, max: 89, step: 1,
    get: () => topDownSettings.pitchDeg,
    set: (v) => { topDownSettings.pitchDeg = v; },
  });
  add({
    key: 'td.fov', label: '视野 (°)', min: 25, max: 85, step: 1,
    get: () => topDownSettings.fov,
    set: (v) => { topDownSettings.fov = v; },
  });
  add({
    key: 'td.yaw', label: '朝向 (°)', min: -180, max: 180, step: 1,
    get: () => topDownSettings.yawDeg,
    set: (v) => { topDownSettings.yawDeg = v; },
  });
  add({
    key: 'td.aimMin', label: '准星最近 (m)', min: 0.5, max: 6, step: 0.1,
    get: () => topDownSettings.aimMin,
    set: (v) => { topDownSettings.aimMin = v; },
  });
  // P417 (owner: "准星距离玩家越远，相机会跟随过去，并且稍微抬高相机高度"):
  // the trail. Strength × the aim's distance past the dead zone, capped, and the
  // height gain at full trail. All four are feel knobs, not measurements.
  add({
    key: 'td.panFollow', label: '牵引强度', min: 0, max: 4, step: 0.05,
    get: () => topDownSettings.panFollow,
    set: (v) => { topDownSettings.panFollow = v; },
  });
  add({
    key: 'td.panStart', label: '起跟距离 (m)', min: 0, max: 40, step: 0.5,
    get: () => topDownSettings.panStartM,
    set: (v) => { topDownSettings.panStartM = v; },
  });
  add({
    key: 'td.panMax', label: '最大平移 (m)', min: 0, max: 60, step: 0.5,
    get: () => topDownSettings.panMaxM,
    set: (v) => { topDownSettings.panMaxM = v; },
  });
  add({
    key: 'td.panLift', label: '牵引抬升 (m)', min: 0, max: 30, step: 0.1,
    get: () => topDownSettings.panLiftM,
    set: (v) => { topDownSettings.panLiftM = v; },
  });
  add({
    key: 'td.panRate', label: '跟随速率', min: 1, max: 40, step: 0.5,
    get: () => topDownSettings.panRate,
    set: (v) => { topDownSettings.panRate = v; },
  });
  // P396: the aim magnetism. `hover` is the radius where the aim point IS the
  // chest; `snap` is the outer edge of the blend band. Raising `snap` alone
  // widens the pull; setting it equal to `hover` turns the blend off.
  add({
    key: 'td.hoverRad', label: '躯干吸附半径 (m)', min: 0.1, max: 3, step: 0.05,
    get: () => topDownSettings.hoverRadius,
    set: (v) => {
      topDownSettings.hoverRadius = v;
      topDownSettings.snapRadius = Math.max(topDownSettings.snapRadius, v);
    },
  });
  add({
    key: 'td.snapRad', label: '吸附外沿 (m)', min: 0.1, max: 8, step: 0.1,
    get: () => topDownSettings.snapRadius,
    set: (v) => { topDownSettings.snapRadius = Math.max(v, topDownSettings.hoverRadius); },
  });
  // P406b: height offset of the locked entry's aim point from the body's chest,
  // METRES (+ = above the chest, − = lower, ~−1.0 = the feet). A displacement
  // instead of a degree bias, so the same number means the same body part at
  // every range. Only the locked entry uses it; a free cursor still levels.
  add({
    key: 'td.adsChestOff', label: 'ADS 进镜瞄准高度偏移 (m)', min: -1.2, max: 1.2, step: 0.05,
    get: () => topDownSettings.adsChestOffsetM,
    set: (v) => { topDownSettings.adsChestOffsetM = v; },
  });
  // P394: the occlusion gate's feel knobs. `budget` stays code-side (it is a
  // performance guard, not a taste), the two timers are what the owner tunes.
  add({
    key: 'td.occFade', label: '遮挡淡出 (s)', min: 0.02, max: 0.6, step: 0.01,
    get: () => occlusionSettings.fade,
    set: (v) => { occlusionSettings.fade = v; },
  });
  add({
    key: 'td.occHold', label: '遮挡判定保持 (s)', min: 0.02, max: 0.6, step: 0.01,
    get: () => occlusionSettings.hold,
    set: (v) => { occlusionSettings.hold = v; },
  });
  // P395/P411: translucent occluders — how far around the sight line the
  // crowns/trunks fade, and how much of them survives the cut.
  // `inner` is the fully-see-through radius, `outer` where they are solid
  // again; both are metres, measured at the crown surface to the camera→player
  // line.
  add({
    key: 'td.canopyAlpha', label: '遮挡物保留不透明度', min: 0, max: 1, step: 0.02,
    get: () => canopySettings.alpha,
    set: (v) => { canopySettings.alpha = v; setCanopyAlpha(v); },
  });
  add({
    key: 'td.canopyIn', label: '冠层净空 (m)', min: 0, max: 20, step: 0.5,
    get: () => canopyKnobs().inner,
    set: (v) => setCanopyKnobs(v, Math.max(canopyKnobs().outer, v + 0.5)),
  });
  add({
    key: 'td.canopyOut', label: '冠层恢复距离 (m)', min: 1, max: 40, step: 0.5,
    get: () => canopyKnobs().outer,
    set: (v) => setCanopyKnobs(Math.min(canopyKnobs().inner, v - 0.5), v),
  });
  // P398: understory (shrub/fern) self-bubble. Shrubs no longer follow the
  // camera sight line — only the crowns hugging the player dissolve, out to
  // this clearance. 0 = shrubs never fade (they then hide the player body).
  add({
    key: 'td.canopySelf', label: '灌木自身净空 (m)', min: 0, max: 12, step: 0.1,
    get: () => canopyKnobs().self,
    set: (v) => setCanopyKnobs(canopyKnobs().inner, canopyKnobs().outer, v),
  });

  // --- top-down x-ray silhouettes (P410) --------------------------------------
  // A body the player can SEE whose overhead view is under canopy draws as a
  // highlighted silhouette instead of vanishing into the leaves.
  add({
    key: 'xray.width', label: '轮廓厚度 (m)', min: 0.01, max: 0.2, step: 0.01,
    get: () => xraySettings.width,
    set: (v) => { xraySettings.width = v; syncEnemyXrayUniforms(); },
  });
  add({
    key: 'xray.fill', label: '轮廓填充不透明度', min: 0.05, max: 0.8, step: 0.05,
    get: () => xraySettings.fill,
    set: (v) => { xraySettings.fill = v; syncEnemyXrayUniforms(); },
  });
  add({
    key: 'xray.coverage', label: '冠层判定阈值', min: 0.1, max: 0.9, step: 0.05,
    get: () => xraySettings.coverage,
    set: (v) => { xraySettings.coverage = v; },
  });
  add({
    key: 'xray.range', label: '轮廓距离 (m)', min: 10, max: 90, step: 5,
    get: () => xraySettings.range,
    set: (v) => { xraySettings.range = v; },
  });

  // --- player / mob body collision (P418) ------------------------------------
  // The single knob the owner asked for: how close the player can walk to a
  // live zombie. Stop distance = PLAYER_BODY_RADIUS + this value, so 0.4 keeps
  // the authored 0.75 m. It must reach the authority: `blockOutOfMobs` runs on
  // both ends and a client-only change would rubber-band back every tick.
  // Claw reach is intentionally NOT derived from this — it stays at centre
  // distance 1.45 m, so tuning body collision cannot silently buff the claw.
  add({
    key: 'mob.radius', label: '丧尸碰撞半径 (m)', min: 0.05, max: 1.2, step: 0.01,
    get: () => MOB_BODY_RADIUS,
    set: (v) => { setMobBodyRadius(v); net.sendMobRadius(MOB_BODY_RADIUS); },
  });

  // --- zombie hearing (P409) --------------------------------------------------
  // Radii follow real gunshot reports (12 ga < 9 mm SMG < 5.56 carbine < 7.62
  // rifle), scaled down to the ~1.1 km map. AI runs on the authority, so every
  // edit is mirrored; the payload is replayed after a reconnect.
  const pushHearing = () => net.sendHearing({ ...gunHearing, hold: hearingHold });
  for (const [gun, label] of [
    ['shotgun', '霰弹枪'], ['smg', '冲锋枪'], ['carbine', '卡宾枪'], ['rifle', '步枪'],
  ] as const) {
    add({
      key: `hear.${gun}`, label: `${label}枪声吸引半径 (m)`, min: 20, max: 600, step: 5,
      get: () => gunHearing[gun],
      set: (v) => { setGunHearing(gun, v); pushHearing(); },
    });
  }
  add({
    key: 'hear.hold', label: '听到后追击时长 (s)', min: 1, max: 40, step: 0.5,
    get: () => hearingHold,
    set: (v) => { setHearingHold(v); pushHearing(); },
  });

  // --- ballistics / mount ----------------------------------------------------
  // P332: the global 「后坐 每发 MOA」 row is GONE. The burst is no longer a fixed
  // per-shot increment (its shape now comes from each gun's N95/max in the spread
  // group below), so `bloomPerRecoil` had no consumer left and the row was a
  // promise the panel could not keep.
  // P322/P323 (owner: "把影响散布的因素都量化成 MOA，参数放 F1") — the rest of
  // the shooter-side budget, all in MOA so the numbers add up on screen.
  // P333: seven stance knobs now, and every one of them has to reach the
  // authority (`dispersion()` runs on both ends). One `pushStance()` instead of
  // seven copies of the same six-argument call — the previous style silently
  // dropped the new field at the four call sites it did not know about.
  const pushStance = (): void => {
    const t = weaponTuning;
    net.sendBreath(t.breathGain, t.breathPeriod, t.holdScale, t.movePerMs, t.moveExponent, t.moveVertical);
  };
  add({ key: 'wp.hold', label: '持枪晃动 ×', min: 0, max: 3, step: 0.05,
    get: () => weaponTuning.holdScale,
    set: (v) => { setHoldScale(v); pushStance(); } });
  add({ key: 'wp.move', label: '移动 走速每m/s MOA', min: 0, max: 60, step: 0.5,
    get: () => weaponTuning.movePerMs,
    set: (v) => { setMovePerMs(v); pushStance(); } });
  add({ key: 'wp.moveExp', label: '移动 加速指数 (1=线性)', min: 1, max: 2.5, step: 0.05,
    get: () => weaponTuning.moveExponent,
    set: (v) => { setMoveExponent(v); pushStance(); } });
  add({ key: 'wp.moveVert', label: '移动 竖向倍数', min: 1, max: 2, step: 0.05,
    get: () => weaponTuning.moveVertical,
    set: (v) => { setMoveVertical(v); pushStance(); } });
  add({ key: 'wp.breath', label: '呼吸幅度 ±x', min: 0, max: 1, step: 0.01,
    get: () => weaponTuning.breathGain,
    set: (v) => { setBreathGain(v); pushStance(); } });
  add({ key: 'wp.breathT', label: '呼吸周期 (s)', min: 1, max: 12, step: 0.1,
    get: () => weaponTuning.breathPeriod,
    set: (v) => { setBreathPeriod(v); pushStance(); } });
  // P324: per-weapon ZERO range — the barrel is only elevated for this distance,
  // past it the rounds fall below the reticle (holdover is the player's job).
  (['carbine', 'rifle', 'smg', 'shotgun'] as const).forEach((w) => {
    add({ key: `wp.zero.${w}`, label: `归零 ${w} (m)`, min: 25, max: 1200, step: 5,
      get: () => zeroRange(w),
      set: (v) => { setZeroRange(w, v); net.sendZero(w, v); } });
  });
  // P330/P332 (owner: "各武器的基准 MOA、后坐力 MOA、最大 MOA 参数也加进 F1" +
  // "MOA 调节项太长，做成下拉按武器区分") — the doc's curve, one block per gun,
  // only the selected block is drawn. `sendMoa` mirrors ALL fields of that gun at
  // once, because `dispersion()` runs on BOTH ends: a local-only slider would
  // leave the drawn circle and the real spread on different guns.
  MOA_GUNS.forEach((w) => {
    const push = (): void => {
      net.sendMoa(w, {
        base: baseMoa(w), max: maxMoa(w), n95: n95Of(w),
        delay: recoveryDelayOf(w), rate: recoveryRateOf(w), reset: resetWindowOf(w),
        cone: coneMoa(w),
      });
    };
    add({ key: `moa.${w}.base`, label: '基准 MOA', min: 0, max: 100, step: 0.1,
      get: () => baseMoa(w), set: (v) => { setBaseMoa(w, v); push(); } });
    add({ key: `moa.${w}.max`, label: '最大 MOA (渐近)', min: 1, max: 300, step: 1,
      get: () => maxMoa(w), set: (v) => { setMaxMoa(w, v); push(); } });
    add({ key: `moa.${w}.n95`, label: 'N95 (发到 95%)', min: 1, max: 40, step: 0.5,
      get: () => n95Of(w), set: (v) => { setN95(w, v); push(); } });
    add({ key: `moa.${w}.delay`, label: '恢复延迟 (s)', min: 0, max: 1, step: 0.01,
      get: () => recoveryDelayOf(w), set: (v) => { setRecoveryDelay(w, v); push(); } });
    add({ key: `moa.${w}.rate`, label: '恢复速率 (MOA/s)', min: 0, max: 1200, step: 5,
      get: () => recoveryRateOf(w), set: (v) => { setRecoveryRate(w, v); push(); } });
    add({ key: `moa.${w}.reset`, label: '短点射重置 (s)', min: 0.02, max: 2, step: 0.01,
      get: () => resetWindowOf(w), set: (v) => { setResetWindow(w, v); push(); } });
    if (w === 'shotgun') {
      // The shotgun's cone is ALL pellet cone (≈45 MOA), so its "base" row alone
      // would look inert — the barrel cone needs its own handle.
      add({ key: `moa.${w}.cone`, label: '弹丸锥 MOA', min: 0, max: 300, step: 0.5,
        get: () => coneMoa(w), set: (v) => { setConeMoa(w, v); push(); } });
    }
  });
  add({ key: 'muzzle.right', label: '枪口 右向 (m)', min: -1.2, max: 1.2, step: 0.01,
    get: () => muzzleOffset.right,
    set: (v) => { setMuzzleOffset(v, muzzleOffset.fwd, muzzleOffset.up); net.sendMuzzle(muzzleOffset.right, muzzleOffset.fwd, muzzleOffset.up); } });
  add({ key: 'muzzle.fwd', label: '枪口 前向 (m)', min: -1.2, max: 1.2, step: 0.01,
    get: () => muzzleOffset.fwd,
    set: (v) => { setMuzzleOffset(muzzleOffset.right, v, muzzleOffset.up); net.sendMuzzle(muzzleOffset.right, muzzleOffset.fwd, muzzleOffset.up); } });
  add({ key: 'muzzle.up', label: '枪口 高度 (m)', min: 0, max: 2.5, step: 0.01,
    get: () => muzzleOffset.up,
    set: (v) => { setMuzzleOffset(muzzleOffset.right, muzzleOffset.fwd, v); net.sendMuzzle(muzzleOffset.right, muzzleOffset.fwd, muzzleOffset.up); } });
  add({ key: 'cam.shoulderRight', label: '准星 右偏 (m)', min: -1, max: 1, step: 0.01,
    get: () => shoulderOffset.right,
    set: (v) => { setShoulderOffset(v, shoulderOffset.up); net.sendShoulder(shoulderOffset.right, shoulderOffset.up); } });
  add({ key: 'cam.shoulderUp', label: '准星 上偏 (m)', min: -0.6, max: 0.8, step: 0.01,
    get: () => shoulderOffset.up,
    set: (v) => { setShoulderOffset(shoulderOffset.right, v); net.sendShoulder(shoulderOffset.right, shoulderOffset.up); } });

  // --- reticle drawing (P322) ------------------------------------------------
  // Display-only: none of these reach the authority. `minRingPx` is the reason
  // the standing breathing pulse is invisible — the honest 0.4–0.6 px circle
  // sits under a 1.2 px floor, so drop the floor to ~0.25 to watch it breathe.
  add({ key: 'xh.min', label: '圈 显示阈值 (px)', min: 0.1, max: 6, step: 0.05,
    get: () => reticleTuning.minRingPx, set: (v) => { reticleTuning.minRingPx = v; } });
  add({ key: 'xh.gain', label: '圈 显示倍数 ×', min: 1, max: 30, step: 0.5,
    get: () => reticleTuning.displayGain, set: (v) => { reticleTuning.displayGain = v; } });
  add({ key: 'xh.alpha', label: '圈 透明度', min: 0.05, max: 1, step: 0.01,
    get: () => reticleTuning.ringAlpha, set: (v) => { reticleTuning.ringAlpha = v; } });

  // --- MK14 scope (P435) ------------------------------------------------------
  // Display-only knobs; the state machine in TerrafrontGame reads these live.
  add({ key: 'scope.zoom', label: '倍率（相对肉眼）', min: 2, max: 12, step: 0.5,
    get: () => scopeSettings.zoom,
    set: (v) => { scopeSettings.zoom = Math.max(1, v); } });
  add({ key: 'scope.darkness', label: '镜外暗度', min: 0, max: 1, step: 0.05,
    get: () => scopeSettings.darkness, set: (v) => { scopeSettings.darkness = v; syncScopeDarkness(); } });

  // --- torch -----------------------------------------------------------------
  // P338: 40 -> 60 default, and the slider now reaches 120 so the throw can be
  // pushed without a rebuild. Range alone only moves the fade window: decay 1.6
  // means the far edge is dim regardless, so keep `torch.gain` next to it.
  add({ key: 'torch.range', label: '手电射程 (m)', min: 8, max: 120, step: 0.5,
    get: () => Number(torchRange.value), set: (v) => { torchRange.value = v; } });
  add({ key: 'torch.gain', label: '手电亮度 (cd)', min: 20, max: 800, step: 5,
    get: () => Number(torchIntensity.value), set: (v) => { torchIntensity.value = v; } });
  add({ key: 'torch.angle', label: '手电半角 (°)', min: 5, max: 30, step: 0.1,
    get: () => Number(torchAngle.value) * 180 / Math.PI,
    set: (v) => { torchAngle.value = v * Math.PI / 180; } });
  // P343: 屏幕空间光柱的总体强度（terrafront 原值 0.065，按本工程测光重调）
  add({ key: 'torch.beam', label: '光柱强度', min: 0, max: 0.6, step: 0.005,
    get: () => Number(torchBeamGain.value), set: (v) => { torchBeamGain.value = v; } });
  // P347: 光柱里的悬浮尘埃（丁达尔散射）。与光柱强度分开，方便只调"颗粒感"。
  add({ key: 'torch.dust', label: '尘埃丁达尔', min: 0, max: 6, step: 0.05,
    get: () => Number(torchDustGain.value), set: (v) => { torchDustGain.value = v; } });
  // P344: 顺着光轴看时把光柱淡掉（0 = 一直显示，1 = 同轴时隐藏）
  add({ key: 'torch.axisFade', label: '同轴淡出', min: 0, max: 1, step: 0.05,
    get: () => torchAxisFade, set: (v) => { setTorchAxisFade(v); } });
  add({ key: 'torch.flareDay', label: '白天炫光下限', min: 0, max: 0.6, step: 0.01,
    get: () => Number(torchFlareDayFloor.value), set: (v) => { torchFlareDayFloor.value = v; } });
  (['x', 'y', 'z'] as const).forEach((k) => {
    add({ key: `torch.${k}`, label: `手电挂点 ${k}`, min: k === 'y' ? 0 : -1, max: k === 'y' ? 2.5 : 1, step: 0.005,
      get: () => torchMount[k], set: (v) => { torchMount[k] = v; touchTorchMount(); } });
  });

  // --- clock -----------------------------------------------------------------
  // The room owns the clock, so every row here writes through `sendTime` and
  // waits for the broadcast — EXCEPT that the panel also feeds the reply into
  // the client's predicted clock immediately, so dragging feels instant instead
  // of waiting a round trip.
  const optimistic = (patch: { h?: number; s?: number; lat?: number; d?: number }): void => {
    net.sendTime(patch);
    window.__laas.onTimePacket?.({
      h: patch.h ?? Number.NaN,
      s: patch.s ?? Number.NaN,
      lat: patch.lat ?? Number.NaN,
      d: patch.d ?? Number.NaN,
      a: Number.NaN,
      az: Number.NaN,
      el: Number.NaN,
    });
  };
  add({ key: 'dn.hours', label: '时间 (h)', min: 0, max: 24, step: 0.1,
    get: () => clockHour, set: (v) => { clockHour = v; optimistic({ h: v }); } });
  add({ key: 'dn.speed', label: '时间流速 ×', min: 0, max: 60, step: 0.5,
    get: () => clockSpeed, set: (v) => { clockSpeed = v; optimistic({ s: v }); } });
  add({ key: 'dn.latitude', label: '纬度 (°)', min: -60, max: 66, step: 0.5,
    get: () => clockLat, set: (v) => { clockLat = v; optimistic({ lat: v }); } });
  add({ key: 'dn.day', label: '一年中的第几天', min: 1, max: 365, step: 1,
    get: () => clockDay, set: (v) => { clockDay = v; optimistic({ d: v }); } });

  // --- LAAS render tuning (session only, never persisted) --------------------
  // Handles are published by TerrainScene into window.__laasDbg after build.
  type LaasDbg = {
    sunSky?: unknown;
    clouds?: {
      coverage: { value: number };
      density: { value: number };
      refreshShadow(r: unknown): Promise<void>;
    };
    froxels?: { fogK: { value: number } } | null;
    terrainSpec?: { scale: number; apply(): void } | null;
    canopyShell?: { visible: boolean } | null;
    terrainFarShell?: { visible: boolean } | null;
    forests?: { setCasterCascades(n: number): number } | null;
    /** P301: the sun CSM rig. `maxFar` is the shadow budget in metres; `camera`
     *  stays null until the node's first render, so it is the guard for whether
     *  `updateFrustums()` may be called. */
    shadowRig?: {
      csm?: { maxFar: number; camera: unknown; updateFrustums(): void } | null;
    } | null;
    post?: {
      grade: { saturation: number; contrast: number; shadowAmt: number; highlightAmt: number };
      refreshGrade(): void;
      gradeLocked?: boolean;
      /** P279 film-grain amplitude (0 = clean) */
      grainAmount: number;
      /** P308 auto-exposure state (uniform nodes, live) */
      exposureKey: { value: number };
      exposureCap: { value: number };
      exposureMin: { value: number };
      exposureSoftK: { value: number };
      exposureAdapt: { value: number };
      exposureComp: { value: number };
      /** P413 QA gains: 1 = as authored, 0 = layer off (same-frame A/B) */
      aoGain?: { value: number };
      sscsGain?: { value: number };
    };
    /** P308: the JS-side auto-exposure curve, driven at 4 Hz by TerrainScene */
    exposureTuning?: {
      key: number;
      duskComp: number;
      comp: number;
      duskCap: number;
      dayCap: number;
      skyGain: number;
      capScale: number;
    };
  };
  const laas = (window as unknown as { __laasDbg?: LaasDbg }).__laasDbg;

  // --- sky / night -------------------------------------------------------------
  // The moon/night rig lives on SunSky (applyLight overwrites sun.intensity and
  // hemi.intensity every tick, so panels must write the SCALES, not the lights).
  // All three persist to debug-settings.json and survive reloads.
  type SunSkyDbg = {
    /** moonlight multiplier — terrafront's 月光照明 equivalent (1 = physical) */
    qaMoonScale: number;
    qaHemiScale: number;
    /** night-side exposure-ceiling scale (daylight is gated out, see TerrainScene) */
    expCapScale: number;
    /** night hemisphere-ambient scale (backlit-face brightness) */
    nightAmbScale: number;
    /** global gain on the probe-GI bounce field (shadow fill brightness) */
    giScale: number;
    atmosphere: { starGain: { value: number }; nightHaze: { value: number } };
  };
  const sunSky = laas?.sunSky as unknown as SunSkyDbg | undefined;
  if (sunSky) {
    add({ key: 'sky.moonLight', label: '月光照明', min: 0, max: 3, step: 0.05,
      get: () => sunSky.qaMoonScale, set: (v) => { sunSky.qaMoonScale = v; } });
    add({ key: 'sky.expCapScale', label: '夜间曝光倍率', min: 0.3, max: 1.5, step: 0.01,
      get: () => sunSky.expCapScale, set: (v) => { sunSky.expCapScale = v; } });
    add({ key: 'sky.nightAmbient', label: '夜间环境光', min: 0.2, max: 2, step: 0.05,
      get: () => sunSky.nightAmbScale, set: (v) => { sunSky.nightAmbScale = v; } });
    add({ key: 'sky.giScale', label: 'GI 反弹光强度', min: 0, max: 2, step: 0.05,
      get: () => sunSky.giScale, set: (v) => { sunSky.giScale = v; } });
    add({ key: 'sky.starGain', label: '星空亮度', min: 0, max: 2, step: 0.01,
      get: () => Number(sunSky.atmosphere.starGain.value),
      set: (v) => { sunSky.atmosphere.starGain.value = v; } });
    add({ key: 'sky.nightHaze', label: '夜间空气透视', min: 0, max: 1.5, step: 0.05,
      get: () => Number(sunSky.atmosphere.nightHaze.value),
      set: (v) => { sunSky.atmosphere.nightHaze.value = v; } });
  }

  // --- auto exposure -----------------------------------------------------------
  // The curve is the one P304/P306/P307 kept retuning by hand. It is driven at
  // 4 Hz (the cap/key write) plus live uniforms (min gain / soft-ceiling band /
  // adaptation rate), so every row here lands while you watch the dusk ramp
  // instead of after a rebuild. Colors: `exp.key` shifts the whole look; the
  // rest shape the ramp only.
  const postE = laas?.post;
  const exp = laas?.exposureTuning;
  if (postE && exp) {
    add({ key: 'exp.key', label: '测光基准 key', min: 0.03, max: 0.25, step: 0.005,
      get: () => exp.key, set: (v) => { exp.key = v; } });
    add({ key: 'exp.duskComp', label: '黄昏负补偿', min: 0, max: 0.9, step: 0.02,
      get: () => exp.duskComp, set: (v) => { exp.duskComp = v; } });
    add({ key: 'exp.comp', label: '全局曝光补偿', min: 0.4, max: 2, step: 0.02,
      get: () => exp.comp, set: (v) => { exp.comp = v; } });
    add({ key: 'exp.duskCap', label: '暮光曝光上限', min: 1, max: 16, step: 0.1,
      get: () => exp.duskCap, set: (v) => { exp.duskCap = v; } });
    add({ key: 'exp.dayCap', label: '白天上限基数', min: 0.5, max: 4, step: 0.05,
      get: () => exp.dayCap, set: (v) => { exp.dayCap = v; } });
    add({ key: 'exp.skyGain', label: '天光上限增益', min: 0, max: 6, step: 0.05,
      get: () => exp.skyGain, set: (v) => { exp.skyGain = v; } });
    add({ key: 'exp.capScale', label: '上限总倍率', min: 0.3, max: 2, step: 0.02,
      get: () => exp.capScale, set: (v) => { exp.capScale = v; } });
    add({ key: 'exp.min', label: '最低增益', min: 0.05, max: 1, step: 0.01,
      get: () => postE.exposureMin.value, set: (v) => { postE.exposureMin.value = v; } });
    add({ key: 'exp.softK', label: '软上限带宽', min: 0, max: 0.8, step: 0.02,
      get: () => postE.exposureSoftK.value, set: (v) => { postE.exposureSoftK.value = v; } });
    add({ key: 'exp.adapt', label: '适应速度 /帧', min: 0.01, max: 0.3, step: 0.005,
      get: () => postE.exposureAdapt.value, set: (v) => { postE.exposureAdapt.value = v; } });
  }

  // --- terrain specular --------------------------------------------------------
  // Scales every terrain material's specularIntensity (authored 0.35 for both
  // the CDLOD tiles and the far shell). Persists like the sky knobs.
  const tspec = laas?.terrainSpec;
  if (tspec) {
    add({ key: 'terrain.specular', label: '地形/植被反光', min: 0, max: 1.5, step: 0.05,
      get: () => tspec.scale,
      set: (v) => { tspec.scale = v; tspec.apply(); } });
  }

  // canopy far-forest shell on/off (P252e: its dither-fade band reads as a
  // black hole-punched blob at dusk when backlit — user A/B toggle). P301: now
  // session-only, because the low render tier switches it off and the autosave
  // bakes every persisted row — a weak client would otherwise write its own
  // quality cut into the room's shared debug-settings.json.
  const cshell = laas?.canopyShell;
  if (cshell) {
    add({ key: 'terrain.canopyShell', label: '远景森林壳(0关1开)', min: 0, max: 1, step: 1, persist: false,
      get: () => (cshell.visible ? 1 : 0),
      set: (v) => { cshell.visible = v > 0.5; } });
  }
  // terrain far shell (world-edge ring to the horizon) on/off
  const fshell = laas?.terrainFarShell;
  if (fshell) {
    add({ key: 'terrain.farShell', label: '地形远景壳(0关1开)', min: 0, max: 1, step: 1,
      get: () => (fshell.visible ? 1 : 0),
      set: (v) => { fshell.visible = v > 0.5; } });
  }

  let shadowTimer = 0;
  const rebakeClouds = (): void => {
    if (shadowTimer !== 0) return;
    shadowTimer = window.setTimeout(() => {
      shadowTimer = 0;
      void laas?.clouds?.refreshShadow(engine.renderer);
    }, 180);
  };

  if (laas?.clouds) {
    const c = laas.clouds;
    add({ key: 'cloud.coverage', label: '云 覆盖率', min: 0, max: 1, step: 0.01, persist: false,
      get: () => Number(c.coverage.value), set: (v) => { c.coverage.value = v; rebakeClouds(); } });
    add({ key: 'cloud.density', label: '云 密度', min: 0, max: 2, step: 0.01, persist: false,
      get: () => Number(c.density.value), set: (v) => { c.density.value = v; rebakeClouds(); } });
  }
  if (laas?.froxels) {
    const f = laas.froxels;
    add({ key: 'fog.k', label: '谷雾浓度', min: 0, max: 1, step: 0.005, persist: false,
      get: () => Number(f.fogK.value), set: (v) => { f.fogK.value = v; } });
  }
  if (laas?.post) {
    const p = laas.post;
    add({ key: 'grade.saturation', label: '调色 饱和度', min: 0.4, max: 1.8, step: 0.01, persist: false,
      get: () => p.grade.saturation, set: (v) => { p.grade.saturation = v; p.refreshGrade(); } });
    add({ key: 'grade.contrast', label: '调色 对比度', min: 0.7, max: 1.5, step: 0.005, persist: false,
      get: () => p.grade.contrast, set: (v) => { p.grade.contrast = v; p.refreshGrade(); } });
    add({ key: 'grade.shadowAmt', label: '暗部染色', min: 0, max: 1, step: 0.01, persist: false,
      get: () => p.grade.shadowAmt, set: (v) => { p.grade.shadowAmt = v; p.refreshGrade(); } });
    add({ key: 'grade.highlightAmt', label: '高光染色', min: 0, max: 1, step: 0.01, persist: false,
      get: () => p.grade.highlightAmt, set: (v) => { p.grade.highlightAmt = v; p.refreshGrade(); } });
    // P310: this one PERSISTS even though its neighbours do not. `grade.*` is
    // overwritten every frame by `gradeParamsAt(tod)` (unless the lock is on),
    // so saving it would only persist a value the clock immediately discards.
    // Grain amplitude is multiplied in after that curve and nothing else writes
    // it, so "how grainy do I want this" is a real, durable preference — it was
    // session-only by grouping accident, and every restart reset it to 0.012.
    add({ key: 'post.grain', label: '胶片噪点', min: 0, max: 0.06, step: 0.001,
      get: () => p.grainAmount, set: (v) => { p.grainAmount = v; p.refreshGrade(); } });
  }
  add({ key: 'wind.strength', label: '风 强度', min: 0, max: 2, step: 0.01, persist: false,
    get: () => Number(windU.strength.value), set: (v) => { windU.strength.value = v; } });
  // Render resolution as a PERCENT of the boot pixel ratio. The old `render.dpr`
  // row asked for a raw ratio ("1.5 of what?"), and a ratio means something
  // different on every display scale. Percent + the real buffer size next to it
  // answers the only question that matters: how many pixels am I paying for.
  // P311: `setSize` must stay on the 16:9 frame — sizing to the window here
  // would letterbox-break the picture until the next resize event.
  add({ key: 'res.scale', label: '渲染分辨率', min: 30, max: 100, step: 5, persist: false,
    get: () => Math.round(resScale * 100),
    set: (v) => { applyRes(v / 100, true); } });
  // Speed-of-sound delay ceiling: 0 = every shot instant, 3 s = full realism
  // (343 m/s, uncapped across the 940 m map).
  add({ key: 'snd.maxDelay', label: '声音延迟上限 (s)', min: 0, max: 3, step: 0.05, persist: false,
    get: () => audio.info().maxDelayMs / 1000,
    set: (v) => { audio.setMaxDelay(v); } });
  // Trigger-to-first-round posture gate. Upstream shipped 220 ms (this port
  // measured 213 ms of dead trigger travel on every pull from the sling);
  // 0.07 s is snappy without looking like the rifle fires from the hip.
  add({ key: 'fire.raiseMs', label: '抬枪到可开火 (ms)', min: 20, max: 400, step: 5, persist: false,
    get: () => game.raiseReadyMs(),
    set: (v) => { game.setRaiseReady(v / 1000); } });
  // P335 (owner: "开火门控有按角色武器指向到准星吗？灵敏度阈值放 F1") — the
  // SECOND gate: how far the body may lag the crosshair and still fire. It
  // compares the BODY yaw (where the rifle is carried) with the VIEW yaw (where
  // the crosshair points), not the muzzle: inside the window the upper-body IK
  // keeps the gun on the crosshair, past it the shot would leave the shoulder
  // pointing somewhere else. Upstream hard-coded 0.85 rad (~48.7 deg); 180
  // disables the gate entirely (any turn rate is "aimed"), 5 forces you to face
  // the target before the trigger works.
  add({ key: 'fire.faceGate', label: '开火 朝向容差 (°)', min: 5, max: 180, step: 1, persist: false,
    get: () => game.faceGateDeg(),
    set: (v) => { game.setFaceGateDeg(v); } });
  // P336 (owner: "俯仰也参与") — the vertical half of the same gate: how far the
  // crosshair may sit PAST the spine's ±35° travel and still fire. 0 = only
  // fire when the body can actually follow the aim; 30 (default) leaves the
  // authored 38°/60° window untouched, since its worst overhang is 60−35 = 25°.
  add({ key: 'fire.pitchGate', label: '开火 俯仰容差 (°)', min: 0, max: 89, step: 1, persist: false,
    get: () => game.pitchGateDeg(),
    set: (v) => { game.setPitchGateDeg(v); } });
  // P336: the aim window itself, now live. It is also the authority's
  // `elevBlocked` predicate (sendElev), so raising the limit is a server change
  // too — the client alone would predict hits the server refuses.
  add({ key: 'aim.up', label: '瞄准 抬射上限 (°)', min: 1, max: 89, step: 1, persist: false,
    get: () => game.elevationLimitDeg(),
    set: (v) => { game.setElevationLimitDeg(v); } });
  add({ key: 'aim.down', label: '瞄准 俯射上限 (°)', min: 1, max: 89, step: 1, persist: false,
    get: () => game.depressionLimitDeg(),
    set: (v) => { game.setDepressionLimitDeg(v); } });
  // P337: the spine itself. It is the floor under everything vertical: the bone
  // clamp in player.ts and the gate's overhang both read this one number, so
  // lowering it is the only way to make "he really cannot bend that far" true.
  add({ key: 'aim.spineMax', label: '脊柱 俯仰行程 (°)', min: 5, max: 80, step: 1, persist: false,
    get: () => game.spinePitchMaxDeg(),
    set: (v) => { game.setSpinePitchMaxDeg(v); } });
  // Vegetation shadow budget — the single biggest frame-time knob in the build
  // (each cascade crop is one draw call per pool/ring, and shadows were ~2/3 of
  // the 1100 draws/frame). 1 = nearest cascade only, 4 = upstream look.
  let castCascades = Number(new URLSearchParams(location.search).get('vegcast')) || 4;
  let vegLodScale = (() => {
    const v = Number(new URLSearchParams(location.search).get('lodscale'));
    return Number.isFinite(v) && v > 0.15 ? Math.min(v, 2) : 1;
  })();  if (laas?.forests) {
    const f = laas.forests;
    add({ key: 'veg.castCascades', label: '植被投影级联', min: 1, max: 4, step: 1, persist: false,
      get: () => castCascades,
      set: (v) => { castCascades = Math.round(v); f.setCasterCascades(castCascades); } });
  }
  // LOD ring distance — the only vegetation knob that changes VERTEX count
  // (resolution and draw count do not move this frame's bottleneck).
  add({ key: 'veg.lodScale', label: '植被 LOD 距离', min: 0.4, max: 1.2, step: 0.05, persist: false,
    get: () => vegLodScale,
    set: (v) => { vegLodScale = v; setVegLodScale(v); } });

  // --- render tiers (P301) ---------------------------------------------------
  // owner: "F1 面板里加入 3 档渲染档位". One dropdown that moves the four levers
  // that actually cost GPU time on this build — they are the same knobs the
  // sliders below drive, so a tier is just a named preset, not a second system:
  //   • vegetation shadow casters (4 → 1 cascade): ~half of all draw calls
  //   • vegetation LOD ring distance: the only knob that moves VERTEX count
  //   • CSM far budget: shorter = fewer casters AND sharper near cascades
  //   • render resolution: the one lever that scales EVERYTHING, coast included
  // Persisted per machine in localStorage (not debug-settings.json, which is
  // shared by the whole room — a weak client must not change the host's画面).
  type RenderTier = 'high' | 'mid' | 'low';
  // `res` is a FRACTION of the boot pixel ratio, not a dpr cap. As a cap
  // (2 / 1 / 0.7) 高 and 中 were the SAME picture on a 1× display — the exact
  // machines that need the middle step — while both scaled on a 1.5× one.
  const TIER_INFO: Record<RenderTier, { label: string; cast: number; lod: number; csmFar: number; canopy: boolean; res: number }> = {
    high: { label: '高（原生，默认）', cast: 4, lod: 1.0, csmFar: 3200, canopy: true, res: 1 },
    mid: { label: '中（弱独显 / 2K）', cast: 2, lod: 0.85, csmFar: 1700, canopy: true, res: 0.85 },
    low: { label: '低（核显 / 先保帧）', cast: 1, lod: 0.62, csmFar: 900, canopy: false, res: 0.7 },
  };
  const TIER_KEY = 'laas.renderTier';
  const RES_KEY = 'laas.resScale';
  const bootDpr = engine.renderer.getPixelRatio();
  const readTier = (): RenderTier => {
    try {
      const v = localStorage.getItem(TIER_KEY);
      if (v === 'mid' || v === 'low' || v === 'high') return v;
    } catch { /* private mode */ }
    return 'high';
  };
  const readRes = (): number | null => {
    try {
      const v = Number(localStorage.getItem(RES_KEY));
      if (Number.isFinite(v) && v >= 0.3 && v <= 1) return v;
    } catch { /* private mode */ }
    return null;
  };
  const storedRes = readRes();
  /** Fraction of `bootDpr` the frame is rendered at (1 = native CSS pixels). */
  let resScale = storedRes ?? 1;
  /** Repaints the "画面 W×H → 渲染 W×H" line; a no-op until the row exists. */
  let paintResInfo: () => void = () => undefined;
  let renderTier = readTier();
  /** Set once the DOM rows exist, so a tier change re-syncs the sliders. */
  let afterTier: (() => void) | null = null;
  const applyRes = (scale: number, persist: boolean): void => {
    resScale = Math.min(1, Math.max(0.3, scale));
    engine.renderer.setPixelRatio(bootDpr * resScale);
    engine.applyFrame();
    if (persist) {
      try { localStorage.setItem(RES_KEY, String(resScale)); } catch { /* private mode */ }
    }
    paintResInfo();
  };
  const applyTier = (t: RenderTier, persist = true): void => {
    renderTier = t;
    const p = TIER_INFO[t];
    castCascades = p.cast;
    laas?.forests?.setCasterCascades(p.cast);
    vegLodScale = p.lod;
    setVegLodScale(p.lod);
    const csm = laas?.shadowRig?.csm;
    if (csm) {
      csm.maxFar = p.csmFar;
      // `camera` is null until the node's first render (_init assigns it). The
      // first `_init` runs `updateFrustums()` itself, so setting maxFar before
      // that already lands — calling it early would throw on a null camera.
      if (csm.camera) csm.updateFrustums();
    }
    if (laas?.canopyShell) laas.canopyShell.visible = p.canopy;
    applyRes(p.res, persist);
    if (persist) {
      try { localStorage.setItem(TIER_KEY, t); } catch { /* private mode */ }
    }
    afterTier?.();
  };

  // --- weapon rig ------------------------------------------------------------
  (['px', 'py', 'pz', 'rx', 'ry', 'rz', 'scale', 'mtx', 'mty', 'mtz'] as const).forEach((k) => {
    add({
      key: `weapon.${k}`, label: `枪模 ${k}`, min: -40, max: 40, step: k === 'scale' ? 0.01 : 0.05,
      get: () => (rigFor(weaponType) as unknown as Record<string, number>)[k] ?? 0,
      set: (v) => {
        (rigFor(weaponType) as unknown as Record<string, number>)[k] = v;
        touchWeaponRig(weaponType);
      },
    });
  });

  // --- DOM -------------------------------------------------------------------
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'qa-panel';
  panel.className = 'hidden';
  const rowHtml = (b: NumBinding): string =>
    `<div class="row" data-row="${b.key}"><label title="${b.key}">${b.label}</label>` +
    `<input type="range" data-key="${b.key}" min="${b.min}" max="${b.max}" step="${b.step}" value="${b.get()}">` +
    `<span class="val" data-val="${b.key}"></span></div>`;
  panel.innerHTML = `
    <h3>QA 面板 · F1</h3>
    <div class="grp"><div class="stat" id="qa-stat"></div></div>
    <div class="grp"><h3>渲染档位</h3>
      <select id="qa-tier">${(Object.keys(TIER_INFO) as RenderTier[])
        .map((k) => `<option value="${k}">${TIER_INFO[k].label}</option>`).join('')}</select>
      <div class="stat" id="qa-tier-info"></div>
      <label class="hint">一次改四项：植被投影级联 / LOD 距离 / 阴影距离 / 渲染分辨率。只影响本机，记在 localStorage；想细调下面的单行滑块。</label></div>
    <div class="grp"><h3>渲染分辨率</h3>
      ${bindings.filter((b) => b.key === 'res.scale').map(rowHtml).join('')}
      <div class="stat" id="qa-res-info"></div>
      <label class="hint">100% = 画面原生像素。调低按面积省显卡（70% ≈ 一半像素）；档位会重置这一项。</label></div>
    <div class="grp"><h3>相机</h3>${bindings.filter((b) => b.key.startsWith('cam.') && !b.key.includes('shoulder')).map(rowHtml).join('')}
      <button class="btn" data-act="cam-reset">复位相机</button>
      <label><input type="checkbox" id="qa-godfly"> 上帝模式（自由飞行；WASD 移动，Space/Ctrl 升降，Shift 加速）</label>
      <div class="row" data-row="fly.speed"><label title="fly.speed">飞行速度</label>
        <input type="range" data-key="fly.speed" min="1" max="300" step="1" value="40">
        <span class="val" data-val="fly.speed"></span></div>
      <label class="hint">鼠标转向需先点击画面锁定指针；F1 面板打开时飞行按键暂停。</label></div>
    <div class="grp"><h3>俯视角射击（P392）</h3>
      <label><input type="checkbox" id="qa-topdown"> 俯视角模式（准星跟鼠标，指到丧尸自动瞄躯干）</label>
      <label><input type="checkbox" id="qa-occlusion"> 遮挡剔除（树/石/建筑/地形挡住的不渲染）</label>
      <label><input type="checkbox" id="qa-xray"> 透视轮廓（已弃置：冠层/树干挡住时角色亮剪影，仅留作对照）</label>
      <label><input type="checkbox" id="qa-canopy-fade"> 遮挡半透明（俯视下相机→玩家视线上的树冠/树干变半透明）</label>
      <label><input type="checkbox" id="qa-td-ads-lock"> ADS 锁定进镜（锁定敌人时按它的高低取俯仰，未锁定才拉平）</label>
      <label><input type="checkbox" id="qa-ads-toggle"> 第三人称右键切换 ADS（点击进镜/再点退出；勾掉＝按住右键才保持）</label>
      ${bindings.filter((b) => b.key.startsWith('td.') || b.key.startsWith('xray.')).map(rowHtml).join('')}
      <button class="btn" data-act="td-reset">复位俯视角</button>
      <label class="hint">相机固定空中俯视，距离/俯角/朝向只改取景。准星是<b>动态位移</b>：鼠标停在画面哪里，准星就落到那个世界点；指到丧尸时吸附到它胸口。开火散布、归零、服务器校验全部沿用第三人称那套。上帝模式（G / 自由飞行）会接管相机，本模式暂停。</label>
      <label class="hint"><b>牵引相机（P417）</b>：准星离人越远，相机越往准星方向平移并略微升高，玩家始终留在画面里。<b>牵引强度</b>0 = 完全关掉（旧行为）；<b>起跟距离</b>是开始牵引的死区；<b>最大平移</b>是上限；<b>牵引抬升</b>是满牵引时相机多高；<b>跟随速率</b>越大跟得越硬。</label></div>
    <div class="grp"><h3>玩家 / 丧尸碰撞</h3>
      ${bindings.filter((b) => b.key === 'mob.radius').map(rowHtml).join('')}
      <button class="btn" data-act="mob-reset">复位半径 0.4</button>
      <label class="hint">停下距离 = 玩家半径 ${PLAYER_BODY_RADIUS.toFixed(2)} + 此值（默认 0.4 → 0.75 m）。只改体碰，不影响爪击的 1.45 m 中心距。前后端同步、自动存档。</label></div>
    <div class="grp"><h3>丧尸听觉（枪声）</h3>
      ${bindings.filter((b) => b.key.startsWith('hear.')).map(rowHtml).join('')}
      <button class="btn" data-act="hear-reset">复位真实枪声参数</button>
      <label class="hint">默认按真实枪声由近到远：霰弹 ${GUN_HEARING_DEFAULT.shotgun} / 冲锋 ${GUN_HEARING_DEFAULT.smg} / 卡宾 ${GUN_HEARING_DEFAULT.carbine} / 步枪 ${GUN_HEARING_DEFAULT.rifle} m，听到后追 ${HEARING_HOLD_DEFAULT} s。圈内丧尸会直奔开枪者（不只最近的人）。半径 20–600 m，前后端同步。</label></div>
    <div class="grp"><h3>弹道 / 挂点</h3>${bindings.filter((b) => b.key.startsWith('wp.') || b.key.startsWith('muzzle.') || b.key.includes('shoulder')).map(rowHtml).join('')}
      <label><input type="checkbox" id="qa-tracers"> 全部曳光弹（每发都画曳光）</label></div>
    <div class="grp"><h3>散布 MOA（按武器）</h3>
      <select id="qa-moa-sel">${MOA_GUNS.map((w) => `<option value="${w}">${w}</option>`).join('')}</select>
      <div class="stat" id="qa-moa">-</div>
      ${MOA_GUNS.map((w) => `<div data-moa-block="${w}">${bindings.filter((b) => b.key.startsWith(`moa.${w}.`)).map(rowHtml).join('')}</div>`).join('')}
      <button class="btn" data-act="moa-reset">按代码默认复位</button>
      <label class="hint">曲线 S(n)=基+(最大−基)(1−e^(−3n/N95))；N95 越小升得越快。恢复 = 停火 N 秒后按速率回收；重置 = 停多久忘记发数（必须大于射速间隔）。全部同步到服务器。</label></div>
    <div class="grp"><h3>准星圈（仅显示，不改弹道）</h3>${bindings.filter((b) => b.key.startsWith('xh.')).map(rowHtml).join('')}
      <button class="btn" data-act="xh-reset">复位准星圈</button>
      <label class="hint">圈 = 枪械机械精度 ⊕ 射手晃动（正交叠加，默认站姿 5–6 MOA）</label></div>
    <div class="grp"><h3>瞄准镜（P435 · MK14）</h3>
      <label><input type="checkbox" id="qa-scope-enabled"> 瞄准镜开关（关掉＝ADS 里滚轮无效）</label>
      ${bindings.filter((b) => b.key.startsWith('scope.')).map(rowHtml).join('')}
      <label class="hint">ADS 下滚轮<b>上</b>进镜、滚轮<b>下</b>退出（仅 MK14）。倍率是“相对肉眼”的：8 = 视野收到约 7.6°。镜头内灵敏度自动 ÷ 倍率，鼠标移动 1:1。</label></div>
    <div class="grp"><h3>手电</h3>${bindings.filter((b) => b.key.startsWith('torch.')).map(rowHtml).join('')}
      <label><input type="checkbox" id="qa-adapt"> 白天可用手电 (adapt test)</label></div>
    <div class="grp"><h3>时间</h3>${bindings.filter((b) => b.key.startsWith('dn.')).map(rowHtml).join('')}</div>
    <div class="grp"><h3>天空 / 夜景</h3>${bindings.filter((b) => b.key.startsWith('sky.')).map(rowHtml).join('')}
      <label class="hint">改动 1 s 后自动保存到 debug-settings.json</label></div>
    <div class="grp"><h3>自动曝光</h3>${bindings.filter((b) => b.key.startsWith('exp.')).map(rowHtml).join('')}
      <label class="hint">key 越大越亮；黄昏负补偿越大越暗</label></div>
    <div class="grp"><h3>画面</h3>${bindings.filter((b) => b.key.startsWith('post.')).map(rowHtml).join('')}
      <label class="hint">0 = 干净；改动 1 s 后自动保存</label></div>
    <div class="grp"><h3>地形</h3>${bindings.filter((b) => b.key.startsWith('terrain.')).map(rowHtml).join('')}</div>
    <div class="grp"><h3>LAAS 渲染 / 音频（仅本次会话）</h3>${bindings.filter((b) => b.persist === false && b.key !== 'res.scale').map(rowHtml).join('')}
      <label><input type="checkbox" id="qa-grade-lock"> 锁定调色（不被时钟覆盖）</label>
      <label><input type="checkbox" id="qa-sscs"> 屏幕空间接触阴影（关掉＝贴脚那圈暗部消失，低太阳更干净）</label></div>
    <div class="grp"><h3>枪模挂点</h3>
      <select id="qa-weapon">${WEAPON_TYPES.map((w) => `<option value="${w}">${w}</option>`).join('')}</select>
      ${bindings.filter((b) => b.key.startsWith('weapon.')).map(rowHtml).join('')}
      <button class="btn" data-act="rig-reset">复位当前枪</button></div>
    <div class="grp"><h3>QA</h3>
      <label><input type="checkbox" id="qa-lowcarry"> 钉住低姿收枪</label>
      <label><input type="checkbox" id="qa-hitbox"> 显示丧尸命中盒</label>
      <div><button class="btn" data-act="spawn">回到出生点</button><button class="btn" data-act="origin">传送到 (0,0)</button></div>
      <div><button class="btn" data-act="save">保存设置</button><button class="btn" data-act="load">读取设置</button>
      <button class="btn" data-act="export">导出参数</button></div>
      <div id="qa-msg" class="stat"></div></div>`;
  document.body.appendChild(panel);
  const tab = document.createElement('button');
  tab.id = 'qa-tab';
  tab.textContent = 'QA';
  tab.title = 'F1 切换调试面板';
  document.body.appendChild(tab);

  const msg = panel.querySelector('#qa-msg') as HTMLDivElement;
  const stat = panel.querySelector('#qa-stat') as HTMLDivElement;
  // P301: the render-tier dropdown. The four values it moves are the same
  // bindings the individual sliders own, so after every change the rows are
  // re-synced instead of keeping stale thumbs.
  const tierSel = panel.querySelector('#qa-tier') as HTMLSelectElement;
  const tierInfo = panel.querySelector('#qa-tier-info') as HTMLDivElement;
  const resInfo = panel.querySelector('#qa-res-info') as HTMLDivElement;
  tierSel.value = renderTier;
  // Resolution is its own row: tiers pick a default, the slider overrides it,
  // and the line below always states the two numbers the user is trading off.
  paintResInfo = (): void => {
    const box = frameBox();
    const w = Math.round(box.width * bootDpr * resScale);
    const h = Math.round(box.height * bootDpr * resScale);
    resInfo.textContent = `画面 ${box.width}×${box.height} → 渲染 ${w}×${h}（${Math.round(resScale * 100)}%）`;
  };
  const paintTierInfo = (): void => {
    const p = TIER_INFO[renderTier];
    // Two lines: the panel is 328 px wide and one line wraps mid-number.
    tierInfo.textContent =
      `投影级联 ${p.cast} · LOD ×${p.lod.toFixed(2)}\n阴影 ${p.csmFar}m · 分辨率 ${Math.round(p.res * 100)}%`;
  };
  paintTierInfo();
  paintResInfo();
  tierSel.addEventListener('change', () => {
    applyTier(tierSel.value as RenderTier);
    paintTierInfo();
    msg.textContent = `渲染档位 → ${TIER_INFO[renderTier].label}`;
  });
  const adapt = panel.querySelector('#qa-adapt') as HTMLInputElement;
  const lowCarry = panel.querySelector('#qa-lowcarry') as HTMLInputElement;
  const hitbox = panel.querySelector('#qa-hitbox') as HTMLInputElement;
  hitbox.checked = game.hitboxes();
  hitbox.addEventListener('change', () => {
    game.hitboxes(hitbox.checked);
    msg.textContent = hitbox.checked ? '命中盒：开（头红 / 胸蓝 / 四肢黄，命中闪白）' : '命中盒：关';
  });
  const godFly = panel.querySelector('#qa-godfly') as HTMLInputElement;
  // P392: the top-down switch. Default ON (owner's request), remembered per
  // machine; `?td=0|1` overrides it for a single page.
  const tdBox = panel.querySelector('#qa-topdown') as HTMLInputElement;
  tdBox.checked = game.topdown();
  // P394: occlusion gate. Read by the culler every frame, so it is a live A/B.
  const occBox = panel.querySelector('#qa-occlusion') as HTMLInputElement;
  occBox.checked = occlusionSettings.enabled;
  occBox.addEventListener('change', () => {
    occlusionSettings.enabled = occBox.checked;
    msg.textContent = occBox.checked
      ? '遮挡剔除：开（挡住的不画，松手/开镜自动恢复）'
      : '遮挡剔除：关（所有模型照常渲染）';
  });
  // P410: x-ray silhouettes — SHELVED in P411 (owner switched to translucent
  // occluders). The checkbox stays for a live A/B against the old behaviour;
  // default is off and nothing is built while it is.
  const xrayBox = panel.querySelector('#qa-xray') as HTMLInputElement;
  xrayBox.checked = xraySettings.enabled;
  xrayBox.addEventListener('change', () => {
    xraySettings.enabled = xrayBox.checked;
    syncEnemyXrayUniforms();
    msg.textContent = xrayBox.checked
      ? '透视轮廓：开（已弃置的方案，仅作对照）'
      : '透视轮廓：关（当前方案：遮挡物半透明）';
  });
  // P411: the translucent cut — crowns and trunks on the camera→player line
  // keep only `canopySettings.alpha` of their pixels, so the player body reads
  // through them without the trees vanishing.
  const cfBox = panel.querySelector('#qa-canopy-fade') as HTMLInputElement;
  cfBox.checked = canopySettings.enabled;
  cfBox.addEventListener('change', () => {
    canopySettings.enabled = cfBox.checked;
    setCanopyAlpha(canopySettings.alpha);
    msg.textContent = cfBox.checked
      ? '遮挡半透明：开（俯视时挡在相机与玩家之间的树冠/树干变半透明）'
      : '遮挡半透明：关（树冠/树干保持实体）';
  });
  // P404: locked ADS entry keeps the body's elevation. Session-only (default
  // ON), so it needs no persistence — a reload restores the wanted behaviour.
  const adsLockBox = panel.querySelector('#qa-td-ads-lock') as HTMLInputElement;
  adsLockBox.checked = topDownSettings.adsLockPitch;
  adsLockBox.addEventListener('change', () => {
    topDownSettings.adsLockPitch = adsLockBox.checked;
    msg.textContent = adsLockBox.checked
      ? 'ADS 锁定进镜：开（锁定时按敌人高低取俯仰，空地才拉平）'
      : 'ADS 锁定进镜：关（进镜一律拉平俯仰）';
  });
  // P434: third-person ADS as a right-click TOGGLE (owner default ON).
  // Session-only, same policy as adsLockPitch — a reload restores the default.
  const adsToggleBox = panel.querySelector('#qa-ads-toggle') as HTMLInputElement;
  adsToggleBox.checked = controls.adsToggle !== false;
  adsToggleBox.addEventListener('change', () => {
    controls.adsToggle = adsToggleBox.checked;
    msg.textContent = adsToggleBox.checked
      ? 'ADS：右键点击切换（点一下进镜，再点一下退出）'
      : 'ADS：按住右键进镜，松开退出';
  });
  // P435: the scope master gate. Session-only, default ON.
  const scopeBox = panel.querySelector('#qa-scope-enabled') as HTMLInputElement;
  scopeBox.checked = scopeSettings.enabled;
  scopeBox.addEventListener('change', () => {
    scopeSettings.enabled = scopeBox.checked;
    msg.textContent = scopeBox.checked
      ? '瞄准镜：开（ADS 滚轮上进镜，滚轮下退出，仅 MK14）'
      : '瞄准镜：关（滚轮在 ADS 里无作用）';
  });
  const weaponSel = panel.querySelector('#qa-weapon') as HTMLSelectElement;
  // P332: the spread dropdown. Rows for the other three guns stay in the DOM
  // (hidden) so `rangeOf`/`syncValues`/the autosave keep working unchanged.
  const moaSel = panel.querySelector('#qa-moa-sel') as HTMLSelectElement;
  const moaBlocks = Array.from(panel.querySelectorAll<HTMLDivElement>('[data-moa-block]'));
  const showMoaBlock = (w: string): void => {
    for (const el of moaBlocks) el.style.display = el.dataset.moaBlock === w ? '' : 'none';
  };
  showMoaBlock(moaSel.value);
  moaSel.addEventListener('change', () => { showMoaBlock(moaSel.value); syncValues(); });
  const rangeOf = (key: string): HTMLInputElement | null => panel.querySelector(`input[data-key="${key}"]`);
  const valOf = (key: string): HTMLSpanElement | null => panel.querySelector(`span[data-val="${key}"]`);
  const syncValues = (): void => {
    for (const b of bindings) {
      const input = rangeOf(b.key);
      const val = valOf(b.key);
      const v = b.get();
      if (input) input.value = String(v);
      if (val) val.textContent = fmt(v, b.step);
    }
    // Tooling (hooks.flyCamEnabled) can flip the rig without touching the DOM.
    godFly.checked = freeFly?.enabled ?? false;
  };
  syncValues();
  // P301: rows exist → a tier change can now re-sync them, and the saved tier
  // is applied once. URL overrides win (probes pass ?lodscale / ?vegcast /
  // ?dpr and must not be silently rewritten by a tier someone left on 'low').
  afterTier = (): void => { syncValues(); paintTierInfo(); paintResInfo(); };
  {
    const q = new URLSearchParams(location.search);
    // URL params are the probe baseline: a stored tier or a manual scale must
    // not silently shrink a frame someone pinned with ?dpr / ?lodscale.
    if (q.has('lodscale') || q.has('vegcast') || q.has('dpr')) {
      applyRes(1, false);
    } else {
      applyTier(renderTier, false);
      // The tier seeds resolution; a hand-tuned scale outranks it on reload,
      // and picking a tier again overwrites both (one click = one whole preset).
      if (storedRes !== null) applyRes(storedRes, false);
    }
  }

  // P276: the clock is server-authoritative and shared by every client, so a
  // packet can carry a value the local player never dragged. Write it back into
  // the rows or the panel keeps showing the old hour while the sky has already
  // moved. The row the user is currently dragging is skipped (a broadcast
  // landing mid-drag would yank the thumb out from under the cursor).
  const CLOCK_ROWS = ['dn.hours', 'dn.speed', 'dn.latitude', 'dn.day'];
  let visible = false;
  let lastEditKey = '';
  let lastEditAt = 0;
  mirrorClockRows = (): void => {
    if (!visible) return;
    for (const key of CLOCK_ROWS) {
      if (key === lastEditKey && performance.now() - lastEditAt < 1200) continue;
      const b = bindings.find((x) => x.key === key);
      if (!b) continue;
      const input = rangeOf(key);
      const val = valOf(key);
      const v = b.get();
      if (input) input.value = String(v);
      if (val) val.textContent = fmt(v, b.step);
    }
  };

  for (const b of bindings) {
    rangeOf(b.key)?.addEventListener('input', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      b.set(v);
      lastEditKey = b.key;
      lastEditAt = performance.now();
      const val = valOf(b.key);
      if (val) val.textContent = fmt(v, b.step);
      if (b.key === 'dn.hours') clockHour = v;
      // auto-persist tuned values 1 s after the last drag (P251 request)
      if (b.persist !== false) queueAutosave();
    });
  }
  weaponSel.addEventListener('change', () => {
    weaponType = weaponSel.value as WeaponRigType;
    syncValues();
  });
  adapt.addEventListener('change', () => setTorchAdaptTest(adapt.checked));

  // P322: the tracer switch moved back from its own F2 drawer into this panel.
  const tracers = panel.querySelector('#qa-tracers') as HTMLInputElement;
  const debugRefs = game.refs as unknown as { debug?: { allTracers(v?: boolean): boolean } };
  tracers.checked = debugRefs.debug?.allTracers() === true;
  tracers.addEventListener('change', () => {
    debugRefs.debug?.allTracers(tracers.checked);
    msg.textContent = tracers.checked ? '全部曳光弹：开' : '全部曳光弹：关';
  });

  const gradeLock = panel.querySelector('#qa-grade-lock') as HTMLInputElement;
  gradeLock.addEventListener('change', () => {
    if (!laas?.post) return;
    laas.post.gradeLocked = gradeLock.checked;
    if (gradeLock.checked) laas.post.refreshGrade();
  });

  // P413: the contact-shadow march is the one post term that can print a pale
  // band beside the feet at a low sun, so the owner gets a switch instead of a
  // console one-liner. Session-only (same rule as the other LAAS render knobs).
  const sscsBox = panel.querySelector('#qa-sscs') as HTMLInputElement;
  sscsBox.checked = (laas?.post?.sscsGain?.value ?? 1) > 0.5;
  sscsBox.addEventListener('change', () => {
    if (!laas?.post?.sscsGain) return;
    laas.post.sscsGain.value = sscsBox.checked ? 1 : 0;
    msg.textContent = sscsBox.checked
      ? '屏幕空间接触阴影：开（脚下贴地暗部由它补）'
      : '屏幕空间接触阴影：关（贴脚暗部消失，只剩太阳阴影 + AO）';
  });

  const setVisible = (v: boolean): void => {
    visible = v;
    panel.classList.toggle('hidden', !v);
    tab.style.display = v ? 'none' : '';
    controls.setPanelMode(v);
    freeFly?.setPanelMode(v);
    if (v) {
      // P332: land the spread dropdown on the gun in hand — the panel is opened
      // to tune what you are holding, not to hunt for it in a list.
      const held = net.players?.get(net.id)?.weapon;
      if (held && (MOA_GUNS as readonly string[]).includes(held)) {
        moaSel.value = held;
        showMoaBlock(held);
      }
      syncValues();
      gradeLock.checked = laas?.post?.gradeLocked === true;
      sscsBox.checked = (laas?.post?.sscsGain?.value ?? 1) > 0.5;
    }
  };
  tab.addEventListener('click', () => setVisible(true));
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'F1') return;
    // Ignore only while typing into a text-like input. Checkboxes, radios and
    // ranges must NOT swallow F1: after ticking 上帝模式 the checkbox keeps
    // focus, and the old blanket INPUT guard made the panel impossible to
    // close (so pointer lock never came back).
    const tag = (e.target as HTMLElement | null)?.tagName;
    const type = (e.target as HTMLInputElement | null)?.type;
    if (tag === 'INPUT' && !/^(range|checkbox|radio|button|submit)$/.test(type ?? '')) return;
    e.preventDefault();
    setVisible(!visible);
  });

  const act = (name: string, fn: () => void | Promise<void>): void => {
    panel.querySelector(`[data-act="${name}"]`)?.addEventListener('click', () => {
      void Promise.resolve(fn()).then(() => syncValues()).catch((err: unknown) => {
        msg.textContent = `错误: ${err instanceof Error ? err.message : String(err)}`;
      });
    });
  };
  act('cam-reset', () => { resetCameraSettings(); msg.textContent = '相机已复位'; });
  act('rig-reset', () => { resetWeaponRig(weaponType); touchWeaponRig(weaponType); msg.textContent = `${weaponType} 挂点已复位`; });
  act('xh-reset', () => { resetReticleTuning(); msg.textContent = '准星圈显示参数已复位'; });
  act('td-reset', () => { resetTopDownSettings(); msg.textContent = '俯视角取景参数已复位（模式开关不动）'; });
  // P418: reset BOTH ends and the saved snapshot — a local-only reset would be
  // re-applied by boot restore on the next reload (the P196 trap).
  act('mob-reset', async () => {
    setMobBodyRadius(MOB_BODY_RADIUS_DEFAULT);
    net.sendMobRadius(MOB_BODY_RADIUS_DEFAULT);
    await save();
    msg.textContent = '丧尸碰撞半径已复位到 0.4 m（前后端一致）';
  });
  act('hear-reset', async () => {
    resetHearing();
    pushHearing();
    await save();
    msg.textContent = '丧尸听觉已复位到真实枪声参数（前后端一致）';
  });
  // P330: back to the code ladder — clears every per-gun override locally AND on
  // the authority (a reset that only touched this client would leave the server
  // firing the tuned cone, so the reticle would lie again).
  act('moa-reset', async () => {
    resetSpreadMoa();
    for (const w of ['carbine', 'rifle', 'smg', 'shotgun'] as const) net.sendMoa(w, null);
    // The autosave bakes EVERY persisted row, so a reset has to drop the keys it
    // just stopped using as well — otherwise the next boot restores the numbers
    // this button was supposed to forget (the P196 trap in debug-settings.json).
    const old = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    let dropped = 0;
    for (const k of Object.keys(old)) {
      if (k.startsWith('moa.')) { delete old[k]; dropped++; }
    }
    await fetch('/api/debug-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...old, savedAt: new Date().toISOString() }),
    });
    msg.textContent = `散布 MOA 已复位（前后端同时，清掉 ${dropped} 条存档键）`;
  });
  act('spawn', () => { game.setPose([0, 0, 0]); msg.textContent = '已回到出生点'; });
  act('origin', () => { game.setPose([0, 0, 0]); msg.textContent = '已传送到 (0,0)'; });
  lowCarry.addEventListener('change', () => {
    game.lowCarry(lowCarry.checked);
    msg.textContent = lowCarry.checked ? '低姿收枪已钉住' : '低姿收枪已解除';
  });
  godFly.addEventListener('change', () => {
    if (freeFly) freeFly.enabled = godFly.checked;
    msg.textContent = godFly.checked
      ? '上帝模式已开：WASD / Space / Ctrl 飞行，Shift×4，点击画面锁定鼠标'
      : '上帝模式已关：相机交还角色';
  });
  tdBox.addEventListener('change', () => {
    tdBox.checked = game.topdown(tdBox.checked);
    msg.textContent = tdBox.checked
      ? '俯视角：开（鼠标移动出准星，指到丧尸自动瞄躯干）'
      : '俯视角：关（回到第三人称）';
  });

  const collect = (): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const b of bindings) {
      if (b.persist === false) continue;
      out[b.key] = Number(b.get().toFixed(5));
    }
    return out;
  };
  const save = async (): Promise<void> => {
    const old = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const body = { ...old, ...collect(), savedAt: new Date().toISOString() };
    await fetch('/api/debug-settings', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    msg.textContent = '已保存到 debug-settings.json';
  };
  const load = async (): Promise<void> => {
    const data = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    let applied = 0;
    for (const b of bindings) {
      if (b.persist === false) continue;
      const raw = data[b.key];
      if (typeof raw === 'number' && Number.isFinite(raw)) { b.set(raw); applied++; }
    }
    syncValues();
    msg.textContent = `已读取 ${applied} 项`;
  };
  act('save', save);
  act('load', load);

  // Debounced auto-save for the persisted bindings (fires 1 s after the last
  // slider drag). Session-only bindings (persist:false) are excluded — they
  // are rebuild-specific and would pollute the shared snapshot.
  let autosaveTimer = 0;
  function queueAutosave(): void {
    if (autosaveTimer) window.clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(() => {
      autosaveTimer = 0;
      void save().then(() => { if (visible) msg.textContent = '已自动保存'; });
    }, 1000);
  }

  // Boot restore: re-apply the saved snapshot so tuned values survive reloads.
  // `dn.*` is deliberately skipped — the SERVER seeds its clock from the same
  // file at boot, and a client re-send would snap the clock backwards.
  void (async () => {
    const data = await fetch('/api/debug-settings').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    let applied = 0;
    for (const b of bindings) {
      if (b.persist === false || b.key.startsWith('dn.')) continue;
      const raw = data[b.key];
      if (typeof raw === 'number' && Number.isFinite(raw)) { b.set(raw); applied++; }
    }
    if (applied > 0) syncValues();
  })();

  // Export: every live binding (including session-only ones) as JSON — copy to
  // the clipboard, fall back to a download when the clipboard is unavailable.
  // The blob is what you hand to an agent to bake values into the source.
  act('export', async () => {
    const out: Record<string, number> = {};
    for (const b of bindings) out[b.key] = Number(b.get().toFixed(5));
    const text = JSON.stringify({ ...out, exportedAt: new Date().toISOString() }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      msg.textContent = `已复制 ${Object.keys(out).length} 项参数到剪贴板`;
    } catch {
      const blob = new Blob([text], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'debug-settings-export.json';
      a.click();
      URL.revokeObjectURL(a.href);
      msg.textContent = '剪贴板不可用，已下载 debug-settings-export.json';
    }
  });

  // P323: the cone printed as an itemised MOA budget — the same numbers the
  // rounds obey, so "why is it this wide" is answered without a probe.
  const dispText = (x?: { disp?: Record<string, number> }): string => {
    const d = x?.disp;
    if (!d) return '-';
    const one = (v: number): string => (v >= 0 ? `+${v.toFixed(1)}` : v.toFixed(1));
    return `${(d.total ?? 0).toFixed(1)} MOA = 枪 ${(d.mech ?? 0).toFixed(1)}`
      + ` ⊕ 持 ${(d.hold ?? 0).toFixed(1)} ⊕ 呼吸 ${one(d.breath ?? 0)}`
      + ` ⊕ 移 ${(d.move ?? 0).toFixed(1)} ⊕ 连射 ${(d.bloom ?? 0).toFixed(1)}`
      + ` (S=${(d.curve ?? 0).toFixed(0)})`
      + ((d.pellet ?? 0) > 0 ? ` ＋ 弹丸锥 ${(d.pellet ?? 0).toFixed(1)}` : '')
      + (d.cappedMoa > 0 ? ` ⟵ 已被最大 ${d.cappedMoa.toFixed(0)} 压住` : '');
  };

  // P332: the selected gun's whole curve on one line, so every slider has a
  // reference: 基 → 最大 的曲线由 N95 决定，恢复/重置决定连射之间的手感。
  const moaLine = (w: string): string =>
    `基 ${baseMoa(w).toFixed(1)} → 顶 ${maxMoa(w).toFixed(0)}`
    + ` · N95 ${n95Of(w).toFixed(1)} · 8发 ${sustainedMoa(w).toFixed(0)}`
    + ` · 恢复 ${recoveryDelayOf(w).toFixed(2)}s 后 ${recoveryRateOf(w).toFixed(0)} MOA/s`
    + ` · 重置 ${resetWindowOf(w).toFixed(2)}s`
    + (coneMoa(w) > 0 ? ` · 锥 ${coneMoa(w).toFixed(0)}` : '');
  const moaText = (cur?: string, sel?: string): string =>
    MOA_GUNS.map((w) => `${cur === w ? '▶' : ' '}${sel === w ? '◆' : ' '}${w.padEnd(8)}${moaLine(w)}`).join('\n');

  // Live stats, throttled; only while open.
  window.setInterval(() => {    if (!visible) return;
    const p = game.getPose().p;
    const self = net.players?.get(net.id);
    const mag = document.getElementById('ammo-mag')?.textContent ?? '-';
    const a = audio.info();
    // Collision table is installed by main.ts before this panel exists; read it
    // off the global rather than importing the module (Vite's HMR query strings
    // give each importer its own module instance, so an import here can see an
    // un-installed copy).
    const obs = (window as unknown as { __obstacles?: { trunks: number; rocks: number } }).__obstacles;
    const xhair = (window as unknown as { __tf?: { xhair?: { spread: number; gap: number; disp?: Record<string, number> } } }).__tf?.xhair;
    const collision = obs ? `${obs.trunks} trunks / ${obs.rocks} rocks` : 'not installed';
    const moaEl = panel.querySelector('#qa-moa') as HTMLDivElement | null;
    if (moaEl) moaEl.textContent = moaText(self?.weapon, moaSel.value);
    stat.textContent =
      `FPS       ${engine.stats.fps.toFixed(0)}\n` +
      `frame     ${engine.stats.frameMs.toFixed(1)} ms (p95 ${engine.stats.frameMsP95.toFixed(0)})\n` +
      `cpu       upd ${(engine.stats.counters['cpu.updateMs100'] / 100).toFixed(2)} / sub ${(engine.stats.counters['cpu.submitMs100'] / 100).toFixed(2)} ms\n` +
      `gpu       ${Object.entries(engine.stats.gpuPasses).sort((x, y) => Number(y[1]) - Number(x[1])).slice(0, 3).map(([k, v]) => `${k} ${Number(v).toFixed(1)}`).join(' ') || '-'}\n` +
      `audio     ${a.state} ${a.rate}Hz  base ${a.baseMs} / out ${a.outMs} ms\n` +
      `pos       ${p[0].toFixed(1)} / ${p[1].toFixed(1)} / ${p[2].toFixed(1)}\n` +
      `weapon    ${self?.weapon ?? '-'}\n` +
      `cone      ${dispText(xhair)} · ${(xhair?.gap ?? 0).toFixed(2)} px\n` +
      `ammo      ${mag}\n` +
      `exposure  key ${laas?.post?.exposureKey.value.toFixed(3)} · cap ${laas?.post?.exposureCap.value.toFixed(2)} · comp ${laas?.post?.exposureComp.value.toFixed(2)}\n` +
      `collide   ${collision}`;
  }, 250);

  return {
    setVisible,
    get visible() { return visible; },
    save,
    load,
  };
}
