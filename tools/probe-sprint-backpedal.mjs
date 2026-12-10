// P405/P417 probe: backpedal tax in stepPlayer (pure node, flat terrain).
// P417 shelved the tax (BACKPEDAL_FACTOR 0.5 -> 1), so every "backward" row below must
// now read PLAYER_SPEED (1.8) / sprint (5.4) like its forward control.
import { stepPlayer } from '../src/shared/movement.js';

// move straight "backward" relative to the aim yaw (yaw 0 -> forward is -Z, backward is +Z)
const BACK = { mx: 0, mz: 1 };
const cases = [
  ['sprint, crosshair behind (was halved, must be ~5.4)', { ...BACK, yaw: 0, sprint: true }],
  ['sprint + aiming, backward (P417 no tax → ADS cap, ~1.0)', { ...BACK, yaw: 0, sprint: true, aiming: true }],
  ['sprint + fire, backward (P417 no tax → rifle-up cap, ~1.8)', { ...BACK, yaw: 0, sprint: true, fire: true }],
  ['walk backward, no aim (P417, ~1.8)', { ...BACK, yaw: 0 }],
  ['sprint forward (control, ~5.4)', { mx: 0, mz: -1, yaw: 0, sprint: true }],
];

for (const [name, input] of cases) {
  const p = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0 };
  const dt = 1 / 60;
  for (let i = 0; i < 180; i++) stepPlayer(p, input, dt, null); // 3 s to reach terminal speed
  console.log(`${name}: speed ${Math.hypot(p.vx, p.vz).toFixed(2)} m/s`);
}
