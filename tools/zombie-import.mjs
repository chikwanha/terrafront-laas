/**
 * P390 — one-command import of a new zombie model or animation.
 *
 * The owner's rule (owner: "以后我新加入模型和动画你都要快捷方便地加进去"):
 * drop the GLB into `E:\Downloads\export\motions` (or `characters`), run this,
 * and the project is consistent again. It does the four things that used to be
 * four chances to get it wrong:
 *
 *   1. copies the file into `public/models/zombie/…` (the served path),
 *   2. reads the animation name and duration out of the GLB (no hand-typing a
 *      clip name that silently falls back to animations[0]),
 *   3. prints the exact `MOTIONS` line to paste, with the right `slot`,
 *   4. tells you what still has to be re-baked.
 *
 * It never edits source. Registration stays a deliberate one-line edit in
 * `src/shared/motions.js`, because that table's ORDER is a baked index (see the
 * header there) — a tool that reorders it silently would re-point every row of
 * every texture.
 *
 * Usage:
 *   node tools/zombie-import.mjs                     # scan the export folder
 *   node tools/zombie-import.mjs zombie_walk_mid3.glb   # copy + inspect one
 *   EXPO="D:/other/dir" node tools/zombie-import.mjs
 */
import { existsSync, copyFileSync, readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOTIONS } from '../src/shared/motions.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXPO = process.env.EXPO ?? 'E:/Downloads/export';
const DEST = join(ROOT, 'public', 'models', 'zombie');
const MOTION_DEST = join(DEST, 'motions');

/** Minimal GLB JSON-chunk reader — the same field the loader cares about. */
function inspect(path) {
  const buf = readFileSync(path);
  const total = buf.readUInt32LE(8);
  let off = 12;
  let json = null;
  while (off < total) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    if (type === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder().decode(buf.subarray(off + 8, off + 8 + len)));
      break;
    }
    off += 8 + len + ((len % 4) ? 4 - (len % 4) : 0);
  }
  const anims = (json?.animations ?? []).map((a) => {
    // Duration is the largest input-accessor max; sampling it from the samplers
    // is what the loader ends up doing anyway.
    let dur = 0;
    for (const s of a.samplers ?? []) {
      const acc = json.accessors?.[s.input];
      if (acc?.max?.[0] > dur) dur = acc.max[0];
    }
    return { name: a.name ?? '(unnamed)', duration: dur, channels: (a.channels ?? []).length };
  });
  const meshes = (json?.meshes ?? []).length;
  const mats = (json?.materials ?? []).length;
  const skins = (json?.skins ?? []).length;
  const verts = (json?.accessors ?? [])
    .filter((a) => a.type === 'VEC3' && a.count > 64)
    .reduce((m, a) => Math.max(m, a.count), 0);
  return { anims, meshes, mats, skins, verts, bytes: buf.length };
}

/** Which slot a filename probably fills. Only a hint — the human decides. */
function guessSlot(name) {
  const n = name.toLowerCase();
  if (n.includes('idle')) return 'idle';
  if (n.includes('slow')) return 'walk'; // 慢走
  if (n.includes('walk')) return 'stride'; // 标准速度
  if (n.includes('run') || n.includes('sprint')) return 'sprint'; // needs a tier in enemies.js
  if (n.includes('attack') || n.includes('scratch') || n.includes('kick')) return 'attack';
  if (n.includes('death') || n.includes('dying')) return 'death';
  if (n.includes('scream')) return 'null';
  return 'idle';
}

/** Already registered under this file name? */
function registered(file) {
  return Object.entries(MOTIONS).find(([, d]) => d.file === file)?.[0] ?? null;
}

const arg = process.argv[2];

if (arg && !arg.startsWith('-')) {
  const src = existsSync(join(EXPO, arg)) ? join(EXPO, arg)
    : existsSync(join(EXPO, 'motions', arg)) ? join(EXPO, 'motions', arg)
      : existsSync(join(EXPO, 'characters', arg)) ? join(EXPO, 'characters', arg)
        : null;
  if (!src) {
    console.error(`not found: ${arg}\nlooked in ${EXPO}/{,motions/,characters/}`);
    process.exit(1);
  }
  const info = inspect(src);
  const isMotion = info.anims.length > 0 && info.meshes === 0;
  const destDir = isMotion ? MOTION_DEST : DEST;
  mkdirSync(destDir, { recursive: true });
  const dest = join(destDir, basename(src));
  copyFileSync(src, dest);
  console.log(`copied -> ${dest.slice(ROOT.length + 1).replace(/\\/g, '/')}`);
  console.log(`  ${info.bytes} B  meshes=${info.meshes} materials=${info.mats} `
    + `skins=${info.skins} verts~${info.verts}`);
  for (const a of info.anims) {
    console.log(`  anim "${a.name}" ${a.duration.toFixed(3)}s ${a.channels} channels`);
  }
  if (!isMotion) {
    console.log('\nThis looks like a BODY (mesh). Registering one is a code change:');
    console.log('  src/shared/enemies.js  ENEMY_BODIES  +  ENEMY_BODY_COUNT');
    console.log('  src/client/enemyFleet.ts  BODY_URLS / BODY_RIGS');
    console.log('  tools/zombie-metrics.mjs + bake-hit-capsules.mjs  BODY_URLS');
    console.log('Body scale differs per file, so run tools/body-metrics.mjs for its bind height.');
    process.exit(0);
  }
  const key = basename(src).replace(/^zombie_/, '').replace(/\.glb$/i, '').replace(/[^a-z0-9_]/gi, '');
  const entry = registered(basename(src));
  console.log(entry
    ? `\nAlready registered as "${entry}" — nothing to add.`
    : `\nAdd to src/shared/motions.js MOTIONS (append at the END, never in the middle):\n\n`
      + `  ${key}: { file: '${basename(src)}', clip: '${info.anims[0]?.name ?? ''}', `
      + `loop: ${info.anims.length && /death|attack|dying|kick|scratch/i.test(basename(src)) ? 'false' : 'true'}, `
      + `slot: '${guessSlot(basename(src))}' },\n`);
  console.log('Then: node tools/bake-hit-capsules.mjs (the capsule table is indexed by pool order)');
  console.log('      npx tsc --noEmit && npm run build && restart 8791');
  process.exit(0);
}

// No argument: inventory both export folders against what is registered.
const rows = [];
for (const sub of ['motions', 'characters']) {
  const dir = join(EXPO, sub);
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).filter((x) => x.toLowerCase().endsWith('.glb'))) {
    const info = inspect(join(dir, f));
    rows.push({ sub, f, info, key: registered(f) });
  }
}
const missing = rows.filter((r) => !r.key && r.sub === 'motions');
const known = rows.filter((r) => r.key);
console.log(`${known.length} registered / ${rows.length} on disk (${EXPO})`);
for (const r of known) {
  const a = r.info.anims[0];
  console.log(`  [${r.key.padEnd(9)}] ${r.sub}/${r.f}  ${a ? `${a.name} ${a.duration.toFixed(2)}s` : 'no anim'}`);
}
if (missing.length) {
  console.log('\nNOT registered yet (run with the file name to copy + get the line):');
  for (const r of missing) {
    const a = r.info.anims[0];
    console.log(`  ${r.f}  ${a ? `${a.name} ${a.duration.toFixed(2)}s` : 'no anim'}  (slot? ${guessSlot(r.f)})`);
  }
}
const dangling = Object.entries(MOTIONS)
  .filter(([, d]) => !existsSync(join(MOTION_DEST, d.file)))
  .map(([k, d]) => `${k} -> ${d.file}`);
if (dangling.length) {
  console.log('\nREGISTERED BUT MISSING FROM public/models/zombie/motions:');
  for (const d of dangling) console.log(`  ${d}`);
}
