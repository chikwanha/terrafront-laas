/**
 * EditorMode — the god-mode state machine that ties the editor together.
 *
 * Enter (G):
 *   - gameplay body frozen (no movement input, no prediction, no fire) and the
 *     editor asks the authority for invulnerability
 *   - QA free-fly rig released, editor camera takes the pose
 *   - pointer lock dropped, cursor visible (the palette is a DOM panel and the
 *     canvas is a placement surface)
 *   - HUD hidden, palette shown
 *
 * Why `controls.setPanelMode(true)` and not just `exitPointerLock()`: the
 * canvas click handler re-locks the pointer on the next click, which would
 * swallow exactly the click that places a prop. Panel mode is the existing
 * switch that means "the mouse belongs to the UI".
 */
import { Vector3 } from 'three';
import type { Engine } from '../core/Engine';
import type { FreeFlyControls } from '../client/freeFly';
import type { TerrafrontGame } from '../game/TerrafrontGame';
import { createEditorCam, type EditorCam } from './EditorCam';
import { dayNight, manualSun } from '../sky/dayNight';
import { groundInfo, pickGround, type GroundHit } from './GroundPick';
import { buildCatalog, type PropKind } from './PropCatalog';
import { PROP_CAP, PropWorld, type PlacedProp } from './PropWorld';
import { createPropPanel, type PropPanel } from './PropPanel';

interface ControlsLike {
  setPanelMode(on: boolean): void;
}

interface NetLike {
  sendGm(on: boolean): void;
  sendEditorFreeze(on: boolean): void;
  sendTime(patch: { h?: number; s?: number; a?: boolean; az?: number; el?: number }): void;
  onProps?: (msg: { props: PlacedProp[] }) => void;
}

export interface EditorMode {
  readonly active: boolean;
  enter(): void;
  exit(): void;
  toggle(): void;
  /** Live layer, for probes and the bake path. */
  readonly world: PropWorld;
  readonly cam: EditorCam;
  /** Headless-test surface: place a prop at a world xz on the ground. */
  debugPlace(kindId: string, x: number, z: number): { id: number; y: number } | null;
  /** Draw baked building records that the scatter batch has no class for. */
  loadBakedExtras(records: PlacedProp[]): void;
  debugState(): {
    active: boolean;
    kinds: { id: string; zh: string; parts: number; tris: number }[];
    placed: number;
    bakedExtras: number;
    camPos: [number, number, number];
    camPitchDeg: number;
    clock: { h: number; s: number; a: boolean };
  };
}

export interface EditorOptions {
  engine: Engine;
  game: TerrafrontGame;
  canvas: HTMLCanvasElement;
  freeFly: FreeFlyControls | null;
  /** The SAME VegLib the scatter pipeline built (null when ?ablate=veg). */
  lib: Parameters<typeof buildCatalog>[0];
}

const STEP_YAW = Math.PI / 12; // 15° per PageUp/PageDown press
const MAX_PICK = 800;
/** Pixels of travel before a left press counts as a pan instead of a click. */
const DRAG_SLOP = 5;
/** Opening pose: this far above the ground under the camera, looking down. */
const ENTER_HEIGHT = 50;
/** −55° — steep enough to read the map, shallow enough to keep the horizon. */
const ENTER_PITCH = -55 * (Math.PI / 180);
/** Noon. "Daylight" has to mean high sun, not just a clock value. */
const ENTER_HOUR = 12;

export function installEditorMode(opts: EditorOptions): EditorMode {
  const { engine, game, canvas, freeFly, lib } = opts;
  const catalog: PropKind[] = buildCatalog(lib);
  const world = new PropWorld(engine.scene, catalog);
  /**
   * Baked kinds the scatter CANNOT draw — cabins, slabs. `loadFixedProps` drops
   * every record without a veg class, so in a normal boot those buildings would
   * be invisible collision boxes. They get their own read-only layer here: drawn
   * with the same geometry, never picked, never written back by 固化.
   */
  const bakedExtras = new PropWorld(engine.scene, catalog);
  const cam = createEditorCam(engine, engine.camera, canvas);
  const panel: PropPanel = createPropPanel(catalog);

  const controls = (game.refs.controls ?? null) as ControlsLike | null;
  const net = (game.refs.net ?? null) as NetLike | null;
  const hud = document.getElementById('hud');

  let active = false;
  let freeFlyWas = false;
  /**
   * `?props=edit` boot: the baked layout was loaded into `world` by main.ts
   * instead of being folded into the scatter batch, so this page can pick it.
   */
  const editBoot = new URLSearchParams(location.search).get('props') === 'edit';
  /** Records the button knows about, and the layout we started this page with. */
  let bakedCount = 0;
  let baseline: string | null = null;
  const signature = (): string => world
    .list()
    .map((p) => `${p.id}:${p.kind}:${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)},${p.yaw.toFixed(3)},${p.scale.toFixed(3)}`)
    .join('|');
  const unsaved = (): boolean => baseline !== null && signature() !== baseline;
  /**
   * The clock the editor borrowed. Entering forces midday + a stopped clock so
   * the ground is evenly lit and shadows do not crawl while you place things;
   * leaving puts the room's own values back.
   */
  let clockWas: { h: number; s: number; a: boolean; az: number; el: number } | null = null;

  /** current palette selection (kind id) */
  let kindId: string | null = null;
  /** prop currently lifted off the ground, following the cursor */
  let lifting: PlacedProp | null = null;
  /** where a lifted prop came from, so Esc can put it back */
  let liftHome: { x: number; y: number; z: number } | null = null;
  /** placement yaw, radians — PageUp/PageDown */
  let placeYaw = 0;
  let placeScale = 1;

  let mouseX = 0;
  let mouseY = 0;
  let lastHit: GroundHit | null = null;

  const tmpOrigin = new Vector3();
  const tmpDir = new Vector3();
  const ndc = { x: 0, y: 0 };

  const formFocused = (): boolean => {
    const el = document.activeElement;
    return !!el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
  };

  // ---- input ---------------------------------------------------------------

  addEventListener('mousemove', (e) => {
    mouseX = e.clientX;
    mouseY = e.clientY;
  });

  canvas.addEventListener('contextmenu', (e) => {
    if (active) e.preventDefault();
  });

  canvas.addEventListener('wheel', (e) => {
    if (!active) return;
    e.preventDefault();
    cam.onWheel(e.deltaY);
    panel.setSpeed(cam.speed);
  }, { passive: false });

  /**
   * Left button is two gestures now: a click places/lifts, a drag pans. The
   * click only fires when the pointer never left DRAG_SLOP, which is how map
   * editors avoid placing a tree every time the hand shakes on a pan.
   */
  let leftDown = false;
  let panning = false;
  let pressX = 0;
  let pressY = 0;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('mousedown', (e) => {
    if (!active || formFocused()) return;
    if (e.button !== 0) return;
    e.preventDefault();
    leftDown = true;
    panning = false;
    pressX = lastX = e.clientX;
    pressY = lastY = e.clientY;
  });

  addEventListener('mousemove', (e) => {
    if (!active || !leftDown) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (!panning && Math.hypot(e.clientX - pressX, e.clientY - pressY) > DRAG_SLOP) panning = true;
    if (!panning) return;
    const [cx, cy, cz] = cam.getPosition();
    const ground = groundInfo(cx, cz).y;
    cam.pan(dx, dy, Math.max(5, cy - ground));
    lastHit = null; // a stale hit would place the next prop behind the camera
  });

  addEventListener('mouseup', (e) => {
    if (e.button !== 0 || !leftDown) return;
    leftDown = false;
    const wasPan = panning;
    panning = false;
    if (!active || wasPan) return;
    onClick();
  });

  /**
   * `code` is the layout-stable identifier, but a real session can still lose
   * it: IME composition reports `key: "Process"` with a stale/absent `code`,
   * and a remapped keyboard sends a different `code` for the same physical G.
   * So match either, and never let a bare G hide behind a modifier combo.
   */
  const isToggleKey = (e: KeyboardEvent): boolean => {
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    if (e.code === 'KeyG') return true;
    return e.key?.toLowerCase() === 'g';
  };

  const onKey = (e: KeyboardEvent): void => {
    if (isToggleKey(e) && !e.repeat && !formFocused()) {
      e.preventDefault();
      toggle();
      return;
    }
    if (!active) return;
    switch (e.code) {
      case 'PageUp':
        e.preventDefault();
        turnProp(+STEP_YAW);
        break;
      case 'PageDown':
        e.preventDefault();
        turnProp(-STEP_YAW);
        break;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        deleteSelection();
        break;
      case 'Escape':
        e.preventDefault();
        cancelLift();
        break;
      default:
        break;
    }
  };
  addEventListener('keydown', onKey, true);

  // ---- screen → world ------------------------------------------------------

  function updateNdc(): void {
    const r = canvas.getBoundingClientRect();
    // The canvas may be letterboxed inside the window, so the rect (not
    // innerWidth/innerHeight) is what maps to the drawing buffer.
    ndc.x = ((mouseX - r.left) / Math.max(1, r.width)) * 2 - 1;
    ndc.y = -((mouseY - r.top) / Math.max(1, r.height)) * 2 + 1;
  }

  function currentHit(): GroundHit | null {
    updateNdc();
    return pickGround(engine.camera, ndc.x, ndc.y);
  }

  function ray(): { origin: Vector3; dir: Vector3 } {
    updateNdc();
    tmpOrigin.setFromMatrixPosition(engine.camera.matrixWorld);
    tmpDir.set(ndc.x, ndc.y, 0.5).unproject(engine.camera).sub(tmpOrigin).normalize();
    return { origin: tmpOrigin, dir: tmpDir };
  }

  // ---- actions -------------------------------------------------------------

  function selectKind(id: string | null): void {
    kindId = id;
    panel.select(id);
    world.setGhostKind(id);
    if (!id) world.hideGhost();
    placeYaw = 0;
    panel.setYaw(0);
  }

  function turnProp(d: number): void {
    if (lifting) {
      lifting.yaw += d;
      world.rotate(lifting.id, d);
    } else {
      placeYaw += d;
    }
    panel.setYaw(((lifting ? lifting.yaw : placeYaw) * 180) / Math.PI);
  }

  function deleteSelection(): void {
    const sel = lifting ?? world.selection;
    if (!sel) {
      panel.setStatus('没有选中物');
      return;
    }
    world.remove(sel.id);
    if (lifting) {
      lifting = null;
      liftHome = null;
      world.setGhostKind(kindId);
    }
    panel.setCount(world.count(), PROP_CAP);
    panel.setStatus('已删除');
  }

  function cancelLift(): void {
    if (!lifting || !liftHome) {
      selectKind(null);
      return;
    }
    world.add(lifting.kind, liftHome.x, liftHome.y, liftHome.z, lifting.yaw, lifting.scale);
    lifting = null;
    liftHome = null;
    world.setGhostKind(kindId);
    panel.setCount(world.count(), PROP_CAP);
    panel.setStatus('已放回原处');
  }

  function onClick(): void {
    // 1) A prop under the cursor is lifted (not duplicated): the editor's
    //    "click again to pick it up" rule.
    const r = ray();
    const under = world.pick(r.origin, r.dir, MAX_PICK);
    if (under && (!lifting || under.id !== lifting.id)) {
      if (lifting) cancelLift();
      liftHome = { x: under.x, y: under.y, z: under.z };
      lifting = { ...under };
      world.remove(under.id);
      world.setGhostKind(under.kind);
      panel.setCount(world.count(), PROP_CAP);
      panel.setStatus(`提起 ${catalog.find((k) => k.id === under.kind)?.zh ?? under.kind}`);
      return;
    }

    // 2) Otherwise drop whatever is in hand onto the ground.
    const hit = lastHit;
    if (!hit) return;
    if (lifting) {
      const kind = catalog.find((k) => k.id === lifting.kind);
      if (kind && !kind.allowWet && hit.wet) {
        panel.setStatus('水里不能放这个');
        return;
      }
      world.add(lifting.kind, hit.x, hit.y, hit.z, lifting.yaw, lifting.scale);
      lifting = null;
      liftHome = null;
      world.setGhostKind(kindId);
      panel.setCount(world.count(), PROP_CAP);
      panel.setStatus('已放置');
      return;
    }

    // 3) Plain placement from the palette.
    if (!kindId) {
      panel.setStatus('先在左下角选一个资源');
      return;
    }
    const kind = catalog.find((k) => k.id === kindId);
    if (!kind) return;
    if (!kind.allowWet && hit.wet) {
      panel.setStatus('水里不能放这个');
      return;
    }
    world.add(kindId, hit.x, hit.y, hit.z, placeYaw, placeScale);
    panel.setCount(world.count(), PROP_CAP);
    panel.setStatus(`已放置 ${kind.zh}`);
  }

  // ---- frame ---------------------------------------------------------------

  engine.onUpdate((dt) => {
    if (!active) return;
    cam.update(dt);

    lastHit = currentHit();
    const hit = lastHit;

    if (lifting) {
      if (hit) {
        world.setGhostKind(lifting.kind);
        const kind = catalog.find((k) => k.id === lifting.kind);
        const valid = !!kind && (kind.allowWet || !hit.wet);
        world.showGhost(hit.x, hit.y, hit.z, lifting.yaw, lifting.scale, valid);
      } else {
        world.hideGhost();
      }
    } else if (kindId) {
      if (hit) {
        const kind = catalog.find((k) => k.id === kindId);
        const valid = !!kind && (kind.allowWet || !hit.wet);
        world.showGhost(hit.x, hit.y, hit.z, placeYaw, placeScale, valid);
      } else {
        world.hideGhost();
      }
    } else {
      world.hideGhost();
    }

    panel.setSpeed(cam.speed);
  });

  // ---- mode ----------------------------------------------------------------

  function enter(): void {
    if (active) return;
    active = true;
    freeFlyWas = freeFly?.enabled ?? false;
    if (freeFly) freeFly.enabled = false;
    controls?.setPanelMode(true);
    game.setFreeCam(true);
    game.setEditFrozen(true);
    net?.sendGm(true);
    // P365: hold the mobs. Room-wide by necessity — they are authority-owned,
    // so a client-side freeze would snap back the moment the mode closes.
    net?.sendEditorFreeze(true);
    cam.enabled = true;
    // Camera: rise to ENTER_HEIGHT over the ground beneath it and look down.
    // Yaw is kept so opening the mode does not spin the map under the cursor.
    const [cx, , cz] = cam.getPosition();
    const pose = cam.getPose();
    cam.setPose(cx, groundInfo(cx, cz).y + ENTER_HEIGHT, cz, pose.yaw, ENTER_PITCH);
    // Clock: borrow it. Read the live values first (that is what exit restores)
    // — `sendTime` is server-authoritative, so a local edit would be pulled back
    // by the next `t:time` packet within half a second.
    clockWas = {
      h: dayNight.hours,
      s: dayNight.speed,
      a: dayNight.auto,
      az: manualSun.azimuthDeg,
      el: manualSun.elevationDeg,
    };
    // `a:true` matters: with auto off the sun follows the manual az/el sliders,
    // where "12:00" changes nothing and could still be night.
    net?.sendTime({ h: ENTER_HOUR, s: 0, a: true });
    canvas.style.cursor = 'crosshair';
    hud?.classList.add('hidden');
    panel.setVisible(true);
    panel.setCount(world.count(), PROP_CAP);
    panel.setSpeed(cam.speed);
    selectKind(null);
    // Seed the cursor at screen centre so the first hit is not stale.
    const r = canvas.getBoundingClientRect();
    mouseX = r.left + r.width * 0.5;
    mouseY = r.top + r.height * 0.5;
    panel.setStatus(editBoot
      ? '编辑已固化布局：改动后点「固化」才写盘 · 敌人已冻结'
      : (bakedCount > 0
        ? `上帝模式：还有 ${bakedCount} 个已固化物体，要改请点「编辑固化布局」（需重载一次） · 敌人已冻结`
        : '上帝模式：12:00 · 时间已暂停 · 敌人已冻结（退出恢复）'));
    if (editBoot && baseline === null) baseline = signature();
  }

  function exit(): void {
    if (!active) return;
    active = false;
    cancelLift();
    selectKind(null);
    cam.enabled = false;
    canvas.style.cursor = '';
    hud?.classList.remove('hidden');
    panel.setVisible(false);
    game.setEditFrozen(false);
    net?.sendGm(false);
    net?.sendEditorFreeze(false);
    // Hand the clock back exactly as it was found (midday/frozen is only ours
    // while the editor is open).
    if (clockWas) {
      net?.sendTime({ ...clockWas });
      clockWas = null;
    }
    game.setFreeCam(freeFlyWas);
    if (freeFly) freeFly.enabled = freeFlyWas;
    controls?.setPanelMode(false);
    panel.setStatus('已退出编辑');
  }

  function toggle(): void {
    if (active) exit();
    else enter();
  }

  // ---- panel wiring --------------------------------------------------------

  // ---- live sync ----------------------------------------------------------
  // The authority broadcasts the whole layout after any client bakes one, so a
  // second player in the room sees the edit without reloading. The live layer
  // is the only renderer of props during a session (the scatter injection only
  // happens at boot), so a full `load` is correct here.
  if (net) {
    net.onProps = (msg) => {
      if (!msg || !Array.isArray(msg.props)) return;
      world.load(msg.props);
      lifting = null;
      liftHome = null;
      panel.setCount(world.count(), PROP_CAP);
      panel.setStatus(`同步了 ${msg.props.length} 个摆放`);
    };
  }

  panel.onSelect((id) => {
    selectKind(id === kindId ? null : id);
  });
  panel.onClear(() => {
    world.clear();
    lifting = null;
    liftHome = null;
    panel.setCount(0, PROP_CAP);
    panel.setStatus('已清空');
  });
  panel.onExit(() => exit());

  /**
   * Reload with/without `?props=edit`. The scatter injection is a BOOT decision
   * (the records go straight into GPU instance buffers), so this is the only
   * lever that turns "baked and unpickable" into "baked and editable".
   */
  function reloadWith(editable: boolean): void {
    const url = new URL(location.href);
    if (editable) url.searchParams.set('props', 'edit');
    else url.searchParams.delete('props');
    location.replace(url.toString());
  }

  panel.onEditBaked(() => {
    if (editBoot) {
      if (unsaved() && !window.confirm('有未固化的改动，离开会丢失。继续？')) return;
      reloadWith(false);
      return;
    }
    if (bakedCount <= 0) return;
    panel.setStatus(`载入 ${bakedCount} 个固化物体…页面重载中`);
    reloadWith(true);
  });

  // How many records the server has on disk decides whether the door exists.
  void fetch('/terrain/fixed-props.json', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((json: unknown) => {
      const list = (json as { props?: unknown })?.props;
      bakedCount = Array.isArray(list) ? list.length : 0;
      panel.setBaked(bakedCount, editBoot);
    })
    .catch(() => { /* no file = no baked layout */ });
  panel.onBake(() => {
    // Footprint + height ride along: the collision bake is a Node script with
    // no access to the veg catalog, so the numbers that describe the volume
    // must be in the layout file itself.
    const live = world.list().map((p) => {
      const kind = catalog.find((k) => k.id === p.kind);
      return {
        ...p,
        h: kind ? +(kind.height * p.scale).toFixed(2) : 0,
        r: kind ? +(kind.radius * p.scale).toFixed(2) : 0,
      };
    });
    /**
     * A plain boot's `world` only holds what was placed THIS session — the baked
     * records live in the scatter batch, not here. Writing `live` alone would
     * therefore delete the whole previous layout. Merge instead; the server
     * re-numbers ids, so no collision between the two sets.
     */
    const existing: Promise<unknown[]> = editBoot
      ? Promise.resolve([])
      : fetch('/terrain/fixed-props.json', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: unknown) => {
          const list = (json as { props?: unknown })?.props;
          return Array.isArray(list) ? (list as unknown[]) : [];
        })
        .catch(() => []);
    void existing.then((prev) => {
      const props = [...prev, ...live];
      return fetch('/api/props', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ world: new URLSearchParams(location.search).get('world') ?? 'laas', props }),
      })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then((out: { count?: number; baked?: string }) => {
          panel.setStatus(`已固化 ${out.count ?? props.length} 个 · ${out.baked ?? ''}`);
          if (editBoot) {
            // Editable boot: once the layout is on disk the page should go back
            // to the fast path (props folded into the scatter batch). Baseline
            // is updated first so the reload is never a "lost edits" scare.
            baseline = signature();
            bakedCount = world.count();
            window.setTimeout(() => reloadWith(false), 1200);
          } else {
            bakedCount = props.length;
            panel.setBaked(bakedCount, editBoot);
          }
        })
        .catch((err: unknown) => {
          panel.setStatus(`固化失败：${err instanceof Error ? err.message : String(err)}`);
        });
    });
  });

  // Boot-time breadcrumb. If this line is absent from the console, the tab is
  // running a bundle from before the editor existed — reload, don't debug.
  console.info(`[editor] map editor ready — press G (${catalog.length} kinds)`);

  return {
    get active() { return active; },
    enter,
    exit,
    toggle,
    world,
    cam,
    loadBakedExtras: (records) => { bakedExtras.load(records); },
    debugPlace: (kindId, x, z) => {
      const info = groundInfo(x, z);
      const prop = world.add(kindId, x, info.y, z, 0, 1);
      if (prop) panel.setCount(world.count(), PROP_CAP);
      return prop ? { id: prop.id, y: info.y } : null;
    },
    debugState: () => ({
      active,
      kinds: catalog.map((k) => ({
        id: k.id,
        zh: k.zh,
        parts: k.parts.length,
        tris: k.parts.reduce(
          (n, p) => n + (p.geo.index ? p.geo.index.count / 3 : 0),
          0,
        ),
      })),
      placed: world.count(),
      bakedExtras: bakedExtras.count(),
      camPos: cam.getPosition(),
      camPitchDeg: cam.getPose().pitch * (180 / Math.PI),
      clock: { h: dayNight.hours, s: dayNight.speed, a: dayNight.auto },
    }),
  };
}
