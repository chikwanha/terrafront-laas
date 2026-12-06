/**
 * P362 unit probe: authority body-part hit tiers.
 * Pure Node — no browser, no GPU. Verifies that a round aimed at a zombie's
 * head / torso / arm / leg resolves to the intended zone and multiplier.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { castSegment } from '../src/shared/combat.js';
import { makeEnemy, ENEMY_HIT_TIERS } from '../src/shared/enemies.js';
import { installHeightmap } from '../src/shared/heightmap.js';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const hm = readFileSync(join(ROOT, 'public', 'terrain', 'laas-heightmap.bin'));
installHeightmap(hm.buffer.slice(hm.byteOffset, hm.byteOffset + hm.byteLength));

const cases = [
  ['head', 1.62, 0, 2],
  ['torso', 1.02, 1, 1],
  ['arm', 1.42, 2, 0.75],
  ['leg', 0.49, 2, 0.65],
];
let pass = 0;
for (const [name, y, wantZone, wantMult] of cases) {
  const e = makeEnemy(1, 0, 20);
  // Float both ends above the ridge so the test measures the hit tiers, not
  // the terrain march. `castSegment` only uses t.y as the body's feet.
  e.y = 1000;
  const out = { dist: 0, target: 0, head: false, zone: 1, mult: 1, kind: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, nx: 0, ny: 0, nz: 0 };
  const hit = castSegment(0, e.y + y, 0, 0, e.y + y, 30, [e], out, 0, 2);
  const ok = hit >= 0 && out.target === 1 && out.zone === wantZone && Math.abs(out.mult - wantMult) < 1e-6;
  if (ok) pass++;
  console.log(`[zones] ${name.padEnd(6)} d=${hit.toFixed(1)} target=${out.target} zone=${out.zone} mult=${out.mult} ${ok ? 'PASS' : 'FAIL'}`);
}
console.log(`[zones] VERDICT ${pass}/${cases.length} PASS; ENEMY_HEIGHT tier top=${(ENEMY_HIT_TIERS.at(-1).y + ENEMY_HIT_TIERS.at(-1).r).toFixed(2)} m`);
process.exitCode = pass === cases.length ? 0 : 1;
