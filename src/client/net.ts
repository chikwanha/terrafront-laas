/**
 * The wire. Server snapshots are the truth for everyone but the local player,
 * whose position the client predicts and then quietly corrects.
 */
import { terrainHeight } from '../shared/terrain.js';
import { ENEMY_HP, enemyKindOf } from '../shared/enemies.js';

export interface NetPlayer {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  alive: boolean;
  /** Trigger level from the server input; drives the remote body facing. */
  fire: boolean;
  /** Authoritative loadout weapon type (shared/weapons.js). */
  weapon: string;
  /** ADS level; remotes mirror the `aim` pose while this is true. */
  aiming: boolean;
  /** P146: chest flashlight on (cosmetic; the server just echoes it). */
  torch: boolean;
  /** P325: the upper-body pitch layer is allowed (alive, on foot, gun out).
   *  Broader than `aiming` — the hip carry bends too. */
  pitchFollow: boolean;
  /** P406: the rifle is shouldered because the crosshair rests on a body (the
   *  shooter's own "aim pose" bit). Cosmetic only — it never means ADS. */
  aimPose: boolean;
}

/**
 * P223: enemies use a separate id space and a separate Map. 8 columns:
 * [id,x,y,z,yaw,hp,alive,kind]. `kind` is reserved for future archetypes.
 */
export interface NetEnemy {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  alive: boolean;
  kind: number;
  /** P388: the authority's own speed (near tier only). The client draws the
   *  gait from this instead of integrating a 1 cm-quantised position stream. */
  spd?: number;
  /** P388b: this row carried yaw. Far-tier rows are 4 fields and omit it. */
  yawOk?: boolean;
}

type Input = {
  mx: number;
  mz: number;
  yaw: number;
  pitch: number;
  sprint: boolean;
  fire: boolean;
  reload: boolean;
  aiming: boolean;
  /** P406: the rifle is shouldered because the crosshair is on a body (see
   *  `NetPlayer.aimPose`). A visual bit only; combat stays the hip carry. */
  aimPose?: boolean;
  /** P436: inside the MK14 scope — halves hold/breath/move/bloom in the
   *  shared `dispersion()`, so the authority fires the halved cone too. */
  scoped?: boolean;
  /** P146: flashlight level, toggled on F. */
  torch: boolean;
  /**
   * P218: the visual muzzle crown in world space, sampled from the live hand
   * bone. The authority fires from this instead of its skeleton-free fixed
   * offset, so the round actually leaves the barrel on screen in every pose.
   * Millimetre-rounded to keep the 30 Hz uplink small; absent for old clients.
   */
  muzzle?: [number, number, number];
  /**
   * P256: predicted-shot event count since the last uplink. The authority
   * drains it one round per tick against its own cooldown/ammo — a held
   * trigger level alone let the client and authority metronomes drift, so
   * heard shots and spent rounds parted company. `fire` remains the stance
   * level; `shot` is what actually spends rounds.
   */
  shot?: number;
  /**
   * P437: the spread seed of each shot in `shot`, in the same order. The
   * authority re-rolls the cone from it, so the client's tracer and the
   * authoritative round are the same draw instead of two independent ones —
   * at full auto the two used to land up to 8 m apart at 230 m.
   *
   * Trust model: a seed can only choose a point INSIDE the cone the reticle
   * drew (the radius still comes from the authority's own `spreadRadius`), so
   * this leaks no accuracy a player could not already get by aiming.
   */
  seeds?: number[];
  /**
   * P401: the aim is being solved from a CURSOR (top-down rig), not from a
   * boom behind the body. The authority needs it to start the sight line at the
   * shoulder (see CURSOR_SIGHT_BOOM) — without it, a steep cursor aim puts the
   * fictional boom camera inside the hill behind the player and the convergence
   * point collapses to nearby terrain.
   */
  td?: boolean;
};

export class Net {
  id = 0;
  players = new Map<number, NetPlayer>();
  /** P223: authority-owned mobs, never merged into `players`. */
  mobs = new Map<number, NetEnemy>();
  /** P412: scratch id set for the per-snapshot mob pass. Allocated once — the
   *  old code minted a fresh 1024-entry Set 30×/s (and `[...keys]` beside it). */
  private readonly mobSeen = new Set<number>();
  /** P412: same trick for the player rows of a `state` packet. */
  private readonly playerSeen = new Set<number>();
  connected = false;
  onWelcome?: (id: number, spawn?: number[]) => void;
  onHit?: (msg: { id: number; by: number; hp: number }) => void;
  onDown?: (msg: { id: number; by: number }) => void;
  /** A round left the muzzle: origin, unit direction, speed, round id. The
   *  client replays the flight locally — no per-bullet position stream. */
  onShot?: (msg: { id: number; b: number; o: number[]; d: number[]; s: number; k?: number; w?: string; n?: number; g?: number; ds?: number[][] }) => void;
  /** Where a round stopped (`v` = victim id, 0 for terrain; `t` is the packet type). */
  onImpact?: (msg: { b: number; o: number[]; v: number; k: number; s?: number; n?: number[] }) => void;
  /**
   * Authoritative ammo state, owner-only: `a` = rounds in the magazine, `r` =
   * spare rounds, `rl` = reload in flight, `d` = the reload duration the server
   * is using. Sent on every change (shot, reload start/finish, respawn), so the
   * HUD is corrected instead of merely predicted.
   */
  onAmmo?: (msg: { a: number; r: number; rl: number; d: number; w?: string; m?: number }) => void;
  /** A player equipped a different weapon. */
  onWeapon?: (msg: { id: number; w: string }) => void;
  /** Authoritative day/night clock. The client predicts between these packets. */
  onTime?: (msg: { h: number; s: number; lat: number; d: number; a: number; az: number; el: number }) => void;
  /** Map-editor layout pushed by the authority after someone bakes one. */
  onProps?: (msg: { props: { id: number; kind: string; x: number; y: number; z: number; yaw: number; scale: number }[] }) => void;
  /** A mob took a hit / died. Death is where a ragdoll will attach later. */
  onMobHit?: (msg: { id: number; by: number; hp: number; k?: number; z?: number }) => void;
  onMobDown?: (msg: { id: number; by: number }) => void;
  /** P361: a mob swung at somebody; drives the attack clip on the fleet.
   *  P367: `s` is the authority's monotonic swing id (dedupe). */
  onMobAttack?: (msg: { id: number; by: number; s?: number }) => void;
  /**
   * P300: `hello` — the socket is up but the room does not have a body for us
   * yet. Carries the id and the landing point so the menu camera can look at
   * the place the player will spawn. No player exists in any snapshot until
   * `enter()` is called.
   */
  onHello?: (msg: { id: number; spawn?: number[]; players?: number }) => void;

  private ws?: WebSocket;
  /** P300: `enter()` was called — replayed on every reconnect, because a lost
   *  socket means the server dropped the old body with it. */
  private entered = false;
  private queue: string[] = [];
  /** Last muzzle tuning, replayed after every reconnect (see sendMuzzle). */
  private muzzlePayload: string | null = null;
  /** Last shoulder framing, replayed after every reconnect (see sendShoulder). */
  private shoulderPayload: string | null = null;
  /** Last bloom tuning, replayed after every reconnect (see sendBloom). */
  private bloomPayload: string | null = null;
  /** Last breathing tuning, replayed after every reconnect (see sendBreath). */
  private breathPayload: string | null = null;
  /** P330: per-weapon spread MOA, replayed after every reconnect (sendMoa). */
  private moaPayloads = new Map<string, string>();
  /** P336: aim window (degrees up/down), replayed after every reconnect. */
  private elevPayload: string | null = null;
  /** P418: mob collision radius from the F1 panel, replayed after reconnect. */
  private mobRadiusPayload: string | null = null;
  /** P409: gunshot hearing radii + chase hold, replayed after reconnect. */
  private hearingPayload: string | null = null;

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      for (const msg of this.queue.splice(0)) ws.send(msg);
      // Panel tuning is client state; replay it on every (re)connect, otherwise
      // a page load before the socket was up would leave the server on defaults.
      if (this.muzzlePayload) ws.send(this.muzzlePayload);
      if (this.shoulderPayload) ws.send(this.shoulderPayload);
      if (this.bloomPayload) ws.send(this.bloomPayload);
      if (this.breathPayload) ws.send(this.breathPayload);
      for (const p of this.zeroPayloads.values()) ws.send(p);
      for (const p of this.moaPayloads.values()) ws.send(p);
      if (this.elevPayload) ws.send(this.elevPayload);
      if (this.mobRadiusPayload) ws.send(this.mobRadiusPayload);
      if (this.hearingPayload) ws.send(this.hearingPayload);
      // P300: a reconnect means the server dropped our body → claim a new seat.
      if (this.entered) ws.send(JSON.stringify({ t: 'enter' }));
    };
    ws.onclose = () => {
      this.connected = false;
      setTimeout(() => this.connect(), 1200);
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (event) => {
      let msg: any;
      try {
        msg = JSON.parse(event.data as string);
      } catch {
        return;
      }
      switch (msg.t) {
        case 'hello':
          this.id = msg.id;
          this.onHello?.(msg);
          break;
        case 'welcome':
          this.id = msg.id;
          this.onWelcome?.(msg.id, Array.isArray(msg.spawn) ? (msg.spawn as number[]) : undefined);
          break;
        case 'state': {
          const seen = this.playerSeen;
          seen.clear();
          for (const p of msg.players as (number | string)[][]) {
            const [id, x, y, z, yaw, pitch, hp, alive, fire, weapon, aiming, torchRaw, pfRaw, apRaw] = p;
            seen.add(Number(id));
            const w = String(weapon ?? 'carbine');
            const ads = aiming === 1;
            const torch = torchRaw === 1;
            // P325: 13th column; absent from an older authority → fall back to
            // the ADS flag, which is what the layer used before.
            const pf = pfRaw === undefined ? ads : pfRaw === 1;
            // P406: 14th column — "shouldered because the crosshair is on a
            // body". Absent from an older authority → never on.
            const ap = apRaw === 1;
            const cur = this.players.get(Number(id));
            if (cur) {
              cur.x = Number(x);
              cur.y = Number(y);
              cur.z = Number(z);
              cur.yaw = Number(yaw);
              cur.pitch = Number(pitch);
              cur.hp = Number(hp);
              cur.alive = alive === 1;
              cur.fire = fire === 1;
              cur.weapon = w;
              cur.aiming = ads;
              cur.torch = torch;
              cur.pitchFollow = pf;
              cur.aimPose = ap;
            } else {
              this.players.set(Number(id), { id: Number(id), x: Number(x), y: Number(y), z: Number(z), yaw: Number(yaw), pitch: Number(pitch), hp: Number(hp), alive: alive === 1, fire: fire === 1, weapon: w, aiming: ads, torch, pitchFollow: pf, aimPose: ap });
            }
          }
          // Deleting from a Map while iterating its own keys is defined: the
          // walk never visits a removed entry, so no `[...keys]` copy is needed.
          for (const id of this.players.keys()) if (!seen.has(id)) this.players.delete(id);
          // Mobs arrive in their own array; an old server that omits it simply
          // clears the local list (no enemies exist there anyway).
          //
          // P360: with a 1024-strong population the snapshot carries two row
          // shapes. 8-field rows are the near tier (everything the player can
          // actually see up close) and arrive every tick. 4-field rows
          // (`[id,x,z,alive]`) are the far tier: they are only present on
          // `mf` frames, and they omit y/yaw because the client owns the same
          // baked heightfield — y is re-derived here. Deletion is likewise
          // gated on `mf`, otherwise the seven frames between far updates would
          // erase every distant body and rebuild it on the eighth.
          const mobileFull = msg.mf === 1;
          const mobSeen = this.mobSeen;
          mobSeen.clear();
          for (const m of (Array.isArray(msg.mobs) ? msg.mobs : []) as (number | string)[][]) {
            const id = Number(m[0]);
            mobSeen.add(id);
            const cur = this.mobs.get(id);
            if (m.length >= 8) {
              const [, x, y, z, yaw, hp, alive, kind] = m;
              // P388: 9th field is the authority's speed. Absent from an older
              // server (and from every far row) — the fleet then falls back to
              // integrating position over a whole far row.
              const spd = m.length >= 9 ? Number(m[8]) : undefined;
              if (cur) {
                cur.x = Number(x); cur.y = Number(y); cur.z = Number(z);
                cur.yaw = Number(yaw); cur.hp = Number(hp);
                cur.alive = alive === 1; cur.kind = Number(kind) || 1;
                cur.spd = spd; cur.yawOk = true;
              } else {
                this.mobs.set(id, { id, x: Number(x), y: Number(y), z: Number(z), yaw: Number(yaw), hp: Number(hp), alive: alive === 1, kind: Number(kind) || 1, spd, yawOk: true });
              }
            } else {
              const x = Number(m[1]);
              const z = Number(m[2]);
              const y = terrainHeight(x, z);
              const alive = m[3] === 1;
              // P388: the far row carries its speed as a 5th field (an older
              // server sends 4 and the fleet then integrates position instead).
              const spd = m.length >= 5 ? Number(m[4]) : undefined;
              // P376: the far-tier row omits `kind`, but the authority assigns
              // the skin deterministically from the id. Derive the same number
              // here so a distant woman does not pop into a man when she walks
              // into the near tier.
              const kind = enemyKindOf(id);
              if (cur) {
                cur.x = x; cur.y = y; cur.z = z; cur.alive = alive; cur.kind = kind;
                // A far row carries no yaw (the fleet uses the travel direction),
                // but it does carry speed — dropping that would regress the gait.
                cur.spd = spd; cur.yawOk = false;
              } else {
                this.mobs.set(id, { id, x, y, z, yaw: 0, hp: alive ? ENEMY_HP : 0, alive, kind, spd, yawOk: false });
              }
            }
          }
          if (mobileFull) {
            for (const id of this.mobs.keys()) if (!mobSeen.has(id)) this.mobs.delete(id);
          }
          break;
        }
        case 'hit':
          this.onHit?.(msg);
          break;
        case 'down':
          this.onDown?.(msg);
          break;
        case 'mobHit':
          this.onMobHit?.(msg);
          break;
        case 'mobDown':
          this.onMobDown?.(msg);
          break;
        case 'mobAttack':
          this.onMobAttack?.(msg);
          break;
        case 'shot':
          this.onShot?.(msg);
          break;
        case 'impact':
          this.onImpact?.(msg);
          break;
        case 'ammo':
          this.onAmmo?.(msg);
          break;
        case 'weapon':
          this.onWeapon?.(msg);
          break;
        case 'time':
          this.onTime?.(msg);
          break;
        case 'props':
          this.onProps?.(msg);
          break;
        default:
          break;
      }
    };
  }

  /**
   * P300: ask the room for a body. Called once the client can actually render
   * (boot finished) — before this the socket is only a clock/hello channel, so
   * nobody in the room sees a player who is still staring at the load bar.
   */
  enter() {
    if (this.entered) return;
    this.entered = true;
    const payload = JSON.stringify({ t: 'enter' });
    if (this.ws?.readyState === 1) this.ws.send(payload);
    else this.queue.push(payload);
  }

  sendInput(input: Input) {
    // P300: no body before `enter` — the server would drop these anyway.
    if (!this.entered) return;
    const payload = JSON.stringify({ t: 'input', ...input });
    if (this.ws?.readyState === 1) this.ws.send(payload);
    else if (this.queue.length < 4) this.queue.push(payload);
  }

  /**
   * Map editor: ask the authority for damage immunity. Sent on editor enter and
   * again on exit — a client that closes the tab while editing must not leave a
   * permanently immune body behind, so the flag is re-asserted every entry.
   */
  sendGm(on: boolean) {
    const payload = JSON.stringify({ t: 'gm', on: !!on });
    if (this.ws?.readyState === 1) this.ws.send(payload);
    else this.queue.push(payload);
  }

  /**
   * Map editor: hold the mob simulation while the map is being laid out. The
   * flag rides the player object on the server, so a socket that dies in the
   * editor releases the room without a goodbye packet.
   */
  sendEditorFreeze(on: boolean) {
    const payload = JSON.stringify({ t: 'editorFreeze', on: !!on });
    if (this.ws?.readyState === 1) this.ws.send(payload);
    else this.queue.push(payload);
  }

  sendSwitch(weapon: string) {    const payload = JSON.stringify({ t: 'switch', w: weapon });
    if (this.ws?.readyState === 1) this.ws.send(payload);
  }

  /**
   * F1 clock control. There is no optimistic replay here on purpose: the room
   * server is the only writer, and its `time` broadcast reaches every client.
   */
  sendTime(patch: { h?: number; s?: number; lat?: number; d?: number; a?: boolean; az?: number; el?: number }) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ t: 'timeSet', ...patch }));
  }

  /** Move the authoritative muzzle to match the debug panel's tuning. */
  sendMuzzle(right: number, fwd: number, up: number) {
    this.muzzlePayload = JSON.stringify({ t: 'muzzle', r: right, f: fwd, u: up });
    if (this.ws?.readyState === 1) this.ws.send(this.muzzlePayload);
  }

  /**
   * Framing offsets of the camera shoulder. The authoritative crosshair ray
   * starts at that point (`viewPoint`), so a client-only slider would put the
   * local crosshair on a line parallel to the server's — same direction, but
   * every hit point shifted sideways by the offset.
   */
  sendShoulder(right: number, up: number) {
    this.shoulderPayload = JSON.stringify({ t: 'shoulder', r: right, u: up });
    if (this.ws?.readyState === 1) this.ws.send(this.shoulderPayload);
  }

  /**
   * P213g: mirror the F1 panel's quick-fire bloom to the authority. The cone
   * is computed on BOTH ends (client reticle, server hit calc), so a local-only
   * slider would leave the drawn circle smaller than the real spread.
   */
  sendBloom(v: number) {
    this.bloomPayload = JSON.stringify({ t: 'bloom', v });
    if (this.ws?.readyState === 1) this.ws.send(this.bloomPayload);
  }

  /** Last zero-range tuning, replayed after every reconnect (see sendZero). */
  private zeroPayloads = new Map<string, string>();

  sendZero(weapon: string, v: number) {
    const payload = JSON.stringify({ t: 'zero', w: weapon, v });
    this.zeroPayloads.set(weapon, payload);
    if (this.ws?.readyState === 1) this.ws.send(payload);
  }

  /**
   * P322/P323: same contract for the shooter-side dispersion knobs — breathing
   * gain + period, the hold multiplier and the movement MOA rate. `dispersion()`
   * runs on BOTH ends, so the slider has to reach the authority or the circle
   * stops describing the real spread.
   */
  /**
   * P333: the stance knobs, all in one packet because `dispersion()` runs on
   * BOTH ends and a half-synced set would make the drawn circle and the
   * authoritative hits disagree. `e` = speed exponent, `vg` = vertical gain of
   * the movement term.
   */
  sendBreath(gain: number, period: number, holdScale: number, movePerMs: number,
    moveExponent = 1, moveVertical = 1) {
    this.breathPayload = JSON.stringify({
      t: 'breath', g: gain, p: period, h: holdScale, m: movePerMs, e: moveExponent, vg: moveVertical,
    });
    if (this.ws?.readyState === 1) this.ws.send(this.breathPayload);
  }

  /**
   * P330/P332: the per-weapon spread rows (base / max / N95 / recovery clocks /
   * pellet cone). `dispersion()` runs on BOTH ends — the drawn circle, the
   * predicted tracers and the authoritative hit test — so the authority has to
   * ride the same numbers or the reticle stops describing the real spread.
   * `null` clears the overrides for that gun (back to code defaults).
   */
  sendMoa(weapon: string, v: {
    base: number; max: number; n95: number;
    delay: number; rate: number; reset: number; cone: number;
  } | null) {
    const payload = v
      ? JSON.stringify({
        t: 'moa', w: weapon,
        b: v.base, m: v.max, n: v.n95,
        d: v.delay, r: v.rate, s: v.reset, c: v.cone,
      })
      : JSON.stringify({ t: 'moa', w: weapon, reset: true });
    this.moaPayloads.set(weapon, payload);
    if (this.ws?.readyState === 1) this.ws.send(payload);
  }

  /**
   * P418: the F1 mob collision radius. `blockOutOfMobs` runs on BOTH ends, so a
   * client-only slider would be pulled straight back by the authority. Replay
   * on reconnect like the other panel knobs; the setter clamps server-side.
   */
  sendMobRadius(v: number) {
    this.mobRadiusPayload = JSON.stringify({ t: 'mobradius', v });
    if (this.ws?.readyState === 1) this.ws.send(this.mobRadiusPayload);
  }

  /**
   * P409: the F1 gunshot-hearing radii. The authority owns the AI, so a
   * client-only slider would show a number the zombies never obey. Replayed on
   * reconnect like every other panel knob; the setters clamp server-side.
   */
  sendHearing(v: { shotgun: number; smg: number; carbine: number; rifle: number; hold: number }) {
    this.hearingPayload = JSON.stringify({ t: 'hearing', ...v });
    if (this.ws?.readyState === 1) this.ws.send(this.hearingPayload);
  }

  /**
   * P336: the aim window the authority validates against (`elevBlocked`). It
   * has to move with the panel or raising the limit above 38° gets every shot
   * refused server-side while the client happily predicts a hit.
   */
  sendElev(upDeg: number, downDeg: number) {
    this.elevPayload = JSON.stringify({ t: 'elev', u: upDeg, d: downDeg });
    if (this.ws?.readyState === 1) this.ws.send(this.elevPayload);
  }
}
