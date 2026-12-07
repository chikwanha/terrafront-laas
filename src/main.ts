/** Derivative entry point — LAAS world engine + Terrafront authoritative gameplay. */

import { BootUI } from './core/BootUI';
import { browserGate } from './core/BrowserGate';
import {
  describeDiagnostics,
  failLoud,
  installGlobalErrorHooks,
  probeWebGPU,
} from './core/Diagnostics';
import { Engine } from './core/Engine';
import { initHooks } from './core/Hooks';
import { armPipelineWatch } from './core/PipelineWatch';
import { armFreezeWatch } from './core/FreezeWatch';
import { parseCamString, parseParams } from './core/Params';
import { WorldSeed } from './core/Seed';
import { buildGalleryScene } from './debug/GalleryScene';
import { buildSanityScene } from './debug/SanityScene';
import { buildShadowTestScene } from './debug/ShadowTestScene';
import { buildTerrainScene } from './debug/TerrainScene';
import { buildScene, registerScene, type WorldContext } from './debug/Scenes';
import { installTerrafrontGame } from './game/TerrafrontGame';
import { initDebugPanel } from './client/debugPanel';
import { installFreeFly, type FreeFlyControls } from './client/freeFly';
import { installEditorMode } from './editor/EditorMode';
import { installMinimap } from './client/minimap';
import { installHeightmap } from './shared/heightmap.js';
import { installObstacles, obstaclesInfo, appendObstacles } from './shared/obstacles.js';
import { loadFixedPropRecords, PROP_CLS } from './shared/fixedProps.js';
import { setWorld } from './shared/terrain.js';

/** Current island = a cut-down copy of the default map. Only the bin differs. */
const ISLAND_HEIGHTMAP = 'island-heightmap.bin';

async function boot(): Promise<void> {
  const hooks = initHooks();
  installGlobalErrorHooks();
  // LAAS keeps its fail-loud WebGPU gate; WebGL2 fallback and mobile are gone
  // in this derivative by design.
  if (!browserGate()) return;
  const params = parseParams();
  // The baked heightmap (public/terrain/laas-heightmap.bin) was generated
  // at preset=low (2048²). Force this preset so the GPU-rendered terrain and
  // the authoritative lookup use the exact same grid — a high/low mismatch
  // reintroduces two heightfields and the old submerged-avatar bug.
  //
  // The island world is BAKED, not synthesised: its grid comes from the bin's
  // own header (2048² heights + 1024² water), and Heightfield.fromBaked()
  // ignores `preset` entirely — so it is not forced here either.
  if (params.world === 'laas') params.preset = 'low';
  const bootUI = new BootUI(hooks);

  bootUI.set(0.02, 'probing WebGPU');
  const diag = await probeWebGPU();
  hooks.diag = diag;
  if (!diag.ok) {
    failLoud('WebGPU unavailable — this derivative has no fallback', [
      diag.reason ?? 'unknown reason',
      '',
      'Chrome exposes WebGPU here, but no usable GPU adapter came up. Check:',
      '  • chrome://gpu — WebGPU should read “Hardware accelerated”',
      '  • Settings → System → hardware acceleration ON, then relaunch',
      '  • update Chrome and the GPU driver',
    ]);
    return;
  }
  // eslint-disable-next-line no-console
  console.log('[terrafront-laas] webgpu ok\n' + describeDiagnostics(diag).join('\n'));

  bootUI.set(0.08, 'creating renderer');
  const engine = await Engine.create(params, hooks);
  bootUI.mark('renderer created');

  // Terrafront gameplay must update BEFORE the world systems: they copy camera
  // state in their own updateFns, and a one-frame-stale boom reads as cloud and
  // aerial-perspective lag during fast motion.
  bootUI.set(0.09, 'loading baked heightfield');
  // One world per process: heightmap.js holds a single module-level grid, so
  // the island preset REPLACES the LAAS one rather than coexisting with it.
  const heightmapUrl = params.world === 'island'
    ? `/terrain/${ISLAND_HEIGHTMAP}`
    : '/terrain/laas-heightmap.bin';
  const hmRes = await fetch(heightmapUrl);
  if (!hmRes.ok) throw new Error(`heightmap fetch failed: ${hmRes.status} (${heightmapUrl})`);
  installHeightmap(await hmRes.arrayBuffer());
  // Must be set before anything queries terrain.js: it switches clampToWorld
  // off the PLAY_RADIUS disc and PostStack off the boundary fog card.
  setWorld(params.world);
  bootUI.mark('heightfield installed');

  // Trunks/rocks are GPU-scattered (positions never reach the CPU), so the
  // collision volumes ship as a baked table next to the baked heightfield.
  // Must be installed before the game module: the holster probe queries
  // pointObstacle() on its first frame.
  //
  // The current island still has no collision table of its own. Its terrain is
  // a copy of the default map but the coast cut moves the land, so loading the
  // LAAS table would put trunks and rocks in the wrong place (and out at sea).
  // It boots with an EMPTY table; obstacles() degrades to "no collision".
  bootUI.set(0.09, 'loading baked collision table');
  if (params.world === 'island') {
    bootUI.mark('obstacles skipped (island: none baked yet)');
  } else {
    const obRes = await fetch('/terrain/laas-obstacles.bin');
    if (!obRes.ok) throw new Error(`obstacles fetch failed: ${obRes.status}`);
    installObstacles(await obRes.arrayBuffer());
    // Map-editor props baked as their own table (tools/bake-props-obstacles.mjs).
    // Merged into the scattered one so the walker and the round resolver read a
    // single grid; a missing file simply means "this world has no props yet".
    // The static handler answers unknown paths with index.html, so the MIME
    // type — not the status — is what tells "table" from "no table".
    //
    // `props=edit`: skip it. Those rows belong to the layout the editor is about
    // to load into its own layer, and merging them would leave collision behind
    // for every prop the user deletes during this session. The bake rewrites the
    // table on save, and the next plain boot merges it back.
    const propOb = params.editProps
      ? null
      : await fetch('/terrain/fixed-props-obstacles.bin').catch(() => null);
    if (propOb?.ok && (propOb.headers.get('content-type') ?? '').includes('octet-stream')) {
      try {
        const info = appendObstacles(await propOb.arrayBuffer());
        bootUI.mark(`props collision +${info.count}`);
      } catch (err) {
        // A corrupt prop table must never take the boot down: the world is
        // still playable, only the placed props lose collision.
        // eslint-disable-next-line no-console
        console.warn('[terrafront-laas] prop collision table ignored:', err);
      }
    }
    bootUI.mark('obstacles installed');
  }
  // Publish the counts for the F1 panel: a module-level import there would get
  // its own HMR instance and read an empty table.
  (window as unknown as { __obstacles?: unknown }).__obstacles = obstaclesInfo();

  bootUI.set(0.09, 'connecting to room');
  const game = installTerrafrontGame(engine, hooks);
  bootUI.mark('game installed');

  const seed = new WorldSeed(params.seed);
  registerScene('sanity', buildSanityScene);
  registerScene('terrain', buildTerrainScene);
  registerScene('gallery', buildGalleryScene);
  registerScene('shadowtest', buildShadowTestScene);
  registerScene('world', buildTerrainScene);

  const ctx: WorldContext = {
    engine,
    params,
    seed,
    hooks,
    progress: (p, msg) => bootUI.set(0.1 + p * 0.85, msg),
  };
  await buildScene(params.scene, ctx);
  bootUI.mark('scene built');

  // Both sides now read the same baked LAAS heightfield — no render-Y remap.

  // Now that LAAS lights exist, feed them into Terrafront's light registry so
  // soldier/weapon node materials exclude their own torch correctly.
  game.bindSceneLights();
  // God-mode free camera. Registered AFTER game.update's onUpdate callback, so
  // its per-frame camera overwrite wins over the normal third-person boom.
  const viewCanvas = document.querySelector<HTMLCanvasElement>('canvas:not(#minimap)');
  const freeFly: FreeFlyControls | null = viewCanvas
    ? installFreeFly(engine, engine.camera, viewCanvas, (on) => game.setFreeCam(on))
    : null;
  // Terrafront's F1 QA panel, adapted to the systems that exist in this build.
  initDebugPanel(game, engine, freeFly);
  // Map editor (G). Installed after the world is built: it paints with the
  // scatter pipeline's own pool geometry, which only exists once
  // `buildVegLibrary` has run (published on `__laasEditor` by TerrainScene).
  const editorRefs = (window as unknown as { __laasEditor?: { lib: unknown } }).__laasEditor;
  if (viewCanvas && editorRefs) {
    const editor = installEditorMode({
      engine,
      game,
      canvas: viewCanvas,
      freeFly,
      lib: editorRefs.lib as Parameters<typeof installEditorMode>[0]['lib'],
    });
    (window as unknown as { __laasMapEditor?: unknown }).__laasMapEditor = editor;
    // `?props=edit`: the baked layout becomes editable state instead of scatter
    // instances. Loaded in the background (a fetch), then the editor opens
    // itself the moment the player presses 进入战场 — before that there is no
    // room body to freeze, and `net.sendGm` would go out for nobody.
    if (params.editProps) {
      const ready = loadFixedPropRecords().then((records) => {
        editor.world.load(records);
        bootUI.mark(`editable props: ${records.length}`);
      });
      const play = document.getElementById('play');
      play?.addEventListener('click', () => { void ready.then(() => editor.enter()); }, { once: true });
    } else {
      // Buildings (cabin/slab) have no veg class, so the scatter batch cannot
      // draw them — a baked house would be an invisible collider. Draw those
      // records in the editor's read-only layer instead; everything with a veg
      // class keeps riding the 190k batch.
      void loadFixedPropRecords().then((records) => {
        const extras = records.filter((r) => !(r.kind in PROP_CLS));
        if (extras.length > 0) {
          editor.loadBakedExtras(extras);
          bootUI.mark(`baked buildings drawn: ${extras.length}`);
        }
      });
    }
  }
  // Island-only navigation aid. Lives on a 2D canvas, so it adds no WebGPU
  // pipeline and cannot perturb the default world's HUD.
  installMinimap(engine, game, params.world);

  if (params.cam !== null) {
    const pose = parseCamString(params.cam);
    if (pose) game.setPose(pose.p, pose.yaw, pose.pitch);
  }

  // No LAAS diagnostics HUD / F3 toggle: the only in-game HUD is Terrafront's
  // (index.html), and F3/fps chip from the demo would collide with it.

  hooks.setPose = (p) => game.setPose(p.p, p.yaw, p.pitch);
  hooks.getPose = () => game.getPose();
  hooks.settle = (frames?: number) => engine.settle(frames ?? 8);
  // God-mode camera is the fly rig for tooling and the F1 checkbox.
  hooks.flyCamEnabled = (on) => { if (freeFly) freeFly.enabled = on; };

  engine.start();
  // The opening frames of a session compile every pipeline the scene needs.
  // That is the single largest block of the boot timeline (13 s cold, and it
  // is only six frames), so it gets a wide slice of the bar and a per-frame
  // counter: a percentage that moves 0.2% while the screen is frozen for two
  // seconds reads as a hang, a frame counter does not.
  await engine.settle(6, (done, total) => {
    bootUI.set(0.95 + 0.035 * (done / total), `编译着色器 ${done}/${total}`);
  });
  bootUI.mark('first frames drawn');
  // P291: pay the shader/pipeline compilation of all four guns behind the
  // boot overlay — otherwise the player's first swap to each slot stalls
  // 110–150 ms on a fresh session.
  await game.warmupWeapons(bootUI.span(0.985, 0.992, '预热武器'));
  bootUI.mark('weapons warm');
  // P292: same idea for impact dust/spark materials — a 10-round burst used
  // to compile one new shader per hit, stuttering for its first second.
  bootUI.set(0.993, '预热命中特效');
  await game.warmupFx();
  bootUI.mark('fx warm');
  // P293: enemy render/shadow pipelines (unique plain MeshStandardMaterial).
  bootUI.set(0.996, '预热敌人');
  await game.warmupEnemies();
  bootUI.mark('enemies warm');
  // P294: foot-splash compute kernels (first dispatch only happens in water).
  bootUI.set(0.998, '预热水面');
  await game.warmupSplash();
  bootUI.mark('water warm');
  // P300: only now may the start card be clicked — that click is what asks the
  // room server for a body (see Net.enter / server `waiting`). Boot failures
  // therefore never leave a ghost player standing in the world.
  game.setClientReady();
  bootUI.hide();
  hooks.ready = true;
  // P294: from here on, any new shader program is a lazy compile the player
  // will feel. The watch logs it with the frame time so the next one is found
  // by measurement instead of by "it stuttered when I did X".
  armPipelineWatch();
  // P299: boot's own multi-second first frames must not read as freezes.
  armFreezeWatch();
  // eslint-disable-next-line no-console
  console.log('[terrafront-laas] ready');
}

boot().catch((e: unknown) => {
  const msg = e instanceof Error ? `${e.message}\n\n${e.stack ?? ''}` : String(e);
  failLoud('Boot failed', [msg]);
});
