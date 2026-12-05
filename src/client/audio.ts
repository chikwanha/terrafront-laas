/**
 * Ballistic audio, Arma-style but simplified to what our netcode already knows.
 *
 * The three pillars it reproduces:
 *  1. Sound is slower than bullets. Every remote muzzle blast is delayed by
 *     dist / SOUND_SPEED, so a round fired 300 m away arrives as: crack first
 *     (the bullet outruns its own report), then the muzzle sound. This is the
 *     single most recognizable Arma listening cue.
 *  2. Two-layer gunshot. Near: a sharp crack with low-end thump (shot_close).
 *     Far: a rolling echo tail (shot_far). Crossfaded over a distance band,
 *     with a lowpass that closes as the distance grows (air eats high ends).
 *  3. Supersonic ballistics crack. For each remote round we compute the
 *     closest approach of its straight-line path to the listener; if it passes
 *     within earshot and is still supersonic there, a crack variant fires the
 *     moment the round reaches that point — spatialized at that point.
 *
 * Own shots skip all of this: the local player hears the report directly,
 * unpanned, at fixed volume (Arma does the same for the player's weapon).
 *
 * Assets are fetched from /sfx/*.mp3 and decode-verified lazily; a missing or
 * undecodable file only silences its own layer, never the rest of the game.
 */

import type { PerspectiveCamera } from 'three';

// ----------------------------------------------------------------- constants
/** Speed of sound at sea level, m/s. The whole delay model hangs off this. */
export const SOUND_SPEED = 343;
/** Perpendicular miss distance (m) inside which a round's crack is audible. */
const CRACK_RADIUS = 22;
/** Close/far gunshot crossfade band, metres. */
const NEAR_DIST = 90;
const FAR_DIST = 150;
/** Distance at which the air lowpass is fully closed, metres. */
const MUFFLE_DIST = 400;
const MUFFLE_MIN_HZ = 900;
const MUFFLE_MAX_HZ = 16000;
/** Master loudness. One knob for everything until a panel slider exists. */
const MASTER_GAIN = 0.6;
/** Hard cap on simultaneously live voices. Shotgun shells land 9 impacts per
 *  shot; without clustering the impact voices alone blow past any cap and the
 *  drop path in play() starts eating muzzle reports — the "silent shot" bug. */
const MAX_VOICES = 32;
/** A new report from the same shooter cuts the previous one's tail this fast.
 *  Without it a 100 ms SMG burst stacks 13 overlapping 1.3 s tails into mush. */
const REPORT_FADE = 0.025;
/** Ceiling on the speed-of-sound delay, seconds.
 *
 *  Physically a report from 150 m is 440 ms late and that IS what Arma sounds
 *  like. This shipped capped at 120 ms while the "my gunfire feels late"
 *  complaint was being chased; that turned out to be the trigger posture gate
 *  in TerrafrontGame, not this. Restored to full realism — the default now only
 *  exists to keep the F1 slider finite, and 3 s covers the whole 940 m map.
 *  Set to 0 for fully instant audio. */
let MAX_DELAY_S = 3;
/** Longest lead-in (s) we will strip off a sample. Real shots do have a few
 *  ms of air before the transient; mp3 encoder padding adds ~25 ms more. */
const LEAD_MAX_S = 0.15;

// ----------------------------------------------------------------- assets
/** Per-weapon close report. Keys mirror WEAPON_ORDER in shared/weapons.js. */
const WEAPON_SHOTS: Record<string, string> = {
  carbine: '/sfx/carbine.mp3',
  rifle: '/sfx/marksman.mp3',
  smg: '/sfx/smg.mp3',
  shotgun: '/sfx/shotgun.mp3',
};
/** Fallback close shot + the shared far echo tail + crack variant pool. */
const ASSETS = {
  close: '/sfx/shot_close.mp3',
  far: '/sfx/shot_far.mp3',
  cracks: ['/sfx/crack_1.mp3', '/sfx/crack_2.mp3', '/sfx/crack_3.mp3'],
};

/** Surface impact buffers, keyed by the server's `impact.s` / victim flag. */
const IMPACT_SHOTS: Record<string, string> = {
  ground: '/sfx/impact_ground.mp3',
  tree: '/sfx/impact_tree.mp3',
  rock: '/sfx/impact_rock.mp3',
  flesh: '/sfx/impact_flesh.mp3',
};
/** Impact loudness by material: flesh is a soft thud, rock/tree crack sharp. */
const IMPACT_GAIN: Record<string, number> = {
  ground: 0.45,
  tree: 0.55,
  rock: 0.6,
  flesh: 0.7,
};
/** Pellet-cluster window: impacts on the same surface within one grid cell
 *  (10 m) this close in time collapse into ONE sound. A 9-pellet shell
 *  broadcasts 9 impact messages that land ~simultaneously on the same dirt —
 *  playing all nine stacks voices and turns the mix into mush. */
const IMPACT_CLUSTER_S = 0.08;
const IMPACT_CELL_M = 10;
/** impact_flesh.mp3 holds 7 different takes back-to-back (2.52 s). Play one
 *  slice per flesh hit instead of the whole file. Ranges include a few ms of
 *  the surrounding silence so no transient gets clipped at the boundaries. */
const FLESH_SEGMENTS: [number, number][] = [
  [0.060, 0.320], [0.370, 0.680], [0.715, 1.055], [1.083, 1.390],
  [1.446, 1.738], [1.798, 2.094], [2.158, 2.520],
];

/** Per-weapon loudness trim, multiplied into both local and remote near gain.
 *  Real shots aren't equally loud: the AR15 field recording rides hot, the
 *  sniper sample is quiet, so each gets a hand-set multiplier. */
const WEAPON_GAIN: Record<string, number> = {
  carbine: 0.7,
  rifle: 2.0,
  smg: 1.0,
  shotgun: 1.12,
};

type Layers = {
  close: AudioBuffer | null;
  far: AudioBuffer | null;
  cracks: (AudioBuffer | null)[];
  shots: Record<string, AudioBuffer | null>;
  impacts: Record<string, AudioBuffer | null>;
};

// ----------------------------------------------------------------- state
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
/** Post-limiter bus, shared with the F9 recorder so it captures the same mix. */
let limiter: DynamicsCompressorNode | null = null;
let layers: Layers = { close: null, far: null, cracks: [], shots: {}, impacts: {} };
/** Leading dead air per decoded buffer, seconds (mp3 padding + room tone).
 *  Playback starts at this offset instead of 0 — see measureLead(). */
const LEAD = new WeakMap<AudioBuffer, number>();
let crackIdx = 0;
/** Previous flesh segment, so consecutive hits never repeat the same take. */
let lastFleshSeg = -1;
/** Every scheduled voice with its start time, so a full voice bank can be
 *  drained oldest-first when a muzzle report needs a slot. */
type LiveVoice = { src: AudioBufferSourceNode; gain: GainNode; when: number };
const liveVoices = new Set<LiveVoice>();
/** Per (surface, grid cell) last-play time for pellet clustering. */
const lastImpactAt = new Map<string, number>();
/** Latest listener pose, written every frame by update(). Used to schedule
 *  impact sounds with the same sound-speed delay as muzzle reports. */
let listenerPos = { x: 0, y: 0, z: 0 };
/** Last muzzle report per shooter key, so a new round steals its tail. */
const reports = new Map<string, LiveVoice>();

function hasWebAudio(): boolean {
  return typeof window !== 'undefined' && ('AudioContext' in window || 'webkitAudioContext' in window);
}

/**
 * Distance (metres) -> audible delay (seconds), clamped.
 * The clamp is what keeps a 200 m firefight from sounding like lip-sync drift.
 */
function delayOf(dist: number): number {
  return Math.min(MAX_DELAY_S, Math.max(0, dist) / SOUND_SPEED);
}

/**
 * How much dead air a decoded sample starts with.
 *
 * Every one of these files was cut from a field recording and carries an mp3
 * encoder delay plus the room's pre-transient noise: measured 21 ms for the
 * carbine, 46 ms for the shotgun, 72 ms for the marksman sample. Scheduling
 * `start(when)` therefore puts the audible crack that far after the muzzle
 * flash — on top of the ~20 ms device output latency and up to a frame of
 * input lag, that is the "my gunshot feels late" report. Trimming it costs
 * nothing and removes the largest avoidable slice.
 *
 * Gate is 2 % of file peak so a soft tail (echo, reverb bed) is never eaten.
 */
function measureLead(buf: AudioBuffer): number {
  const ch0 = buf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < ch0.length; i += 2) {
    const v = Math.abs(ch0[i]!);
    if (v > peak) peak = v;
  }
  if (peak <= 1e-4) return 0;
  const gate = peak * 0.02;
  const limit = Math.min(ch0.length, Math.floor(LEAD_MAX_S * buf.sampleRate));
  for (let i = 0; i < limit; i++) {
    if (Math.abs(ch0[i]!) > gate) return i / buf.sampleRate;
  }
  return 0;
}

async function loadBuffer(url: string): Promise<AudioBuffer | null> {
  const c = ctx;
  if (!c) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.arrayBuffer();
    const buf = await c.decodeAudioData(data);
    LEAD.set(buf, measureLead(buf));
    return buf;
  } catch {
    // 404 HTML payloads and unsupported codecs both land here; the layer just
    // stays silent until the file is dropped in.
    return null;
  }
}

async function loadAll(): Promise<void> {
  const c = ctx;
  if (!c) return;
  const [close, far, ...rest] = await Promise.all([
    loadBuffer(ASSETS.close),
    loadBuffer(ASSETS.far),
    ...ASSETS.cracks.map((u) => loadBuffer(u)),
    ...Object.values(WEAPON_SHOTS).map((u) => loadBuffer(u)),
    ...Object.values(IMPACT_SHOTS).map((u) => loadBuffer(u)),
  ]);
  const crackCount = ASSETS.cracks.length;
  const shots: Record<string, AudioBuffer | null> = {};
  const weaponKeys = Object.keys(WEAPON_SHOTS);
  weaponKeys.forEach((key, i) => { shots[key] = rest[crackCount + i] ?? null; });
  const impacts: Record<string, AudioBuffer | null> = {};
  const impactKeys = Object.keys(IMPACT_SHOTS);
  impactKeys.forEach((key, i) => { impacts[key] = rest[crackCount + weaponKeys.length + i] ?? null; });
  layers = { close, far, cracks: rest.slice(0, crackCount), shots, impacts };
}

/** Create the context and start fetching buffers. Safe to call repeatedly. */
function ensureCtx(): AudioContext | null {
  if (!hasWebAudio()) return null;
  if (!ctx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    // 'interactive' asks the device for the smallest buffer it can give us.
    // Everything in this mix is a transient cue, so the extra xruns a bigger
    // buffer would buy us are worthless compared to 20-40 ms of lag.
    ctx = new Ctor({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = MASTER_GAIN;
    // Per-weapon trims push some samples past unity (rifle ×2.0). A limiter on
    // the bus keeps stacked near+far layers from hard-clipping at the device.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -3;
    comp.knee.value = 3;
    comp.ratio.value = 20;
    comp.attack.value = 0.002;
    // Must recover between SMG rounds (100 ms apart) or consecutive shots
    // stay compressed into one flat blob with no per-shot articulation.
    comp.release.value = 0.04;
    limiter = comp;
    master.connect(comp);
    comp.connect(ctx.destination);
    void loadAll();
    // Autoplay policies start contexts suspended; any real input unlocks them.
    const unlock = () => { void ctx?.resume(); };
    document.addEventListener('pointerdown', unlock);
    document.addEventListener('keydown', unlock);
  }
  return ctx;
}

// ------------------------------------------------------------- tiny helpers
function trackVoice(src: AudioBufferSourceNode, gain: GainNode, when: number, reportKey?: string): void {
  const v: LiveVoice = { src, gain, when };
  liveVoices.add(v);
  src.onended = () => {
    liveVoices.delete(v);
    // Only drop the slot if this source is still the current one: a stolen
    // voice's onended fires after its replacement already owns the key.
    if (reportKey && reports.get(reportKey)?.src === src) reports.delete(reportKey);
  };
}

/** Fade a voice out quickly instead of hard-stopping it (avoids a click). */
function killVoice(v: LiveVoice, now: number): void {
  v.gain.gain.cancelScheduledValues(now);
  v.gain.gain.setValueAtTime(v.gain.gain.value, now);
  v.gain.gain.linearRampToValueAtTime(0, now + REPORT_FADE);
  try { v.src.stop(now + REPORT_FADE + 0.005); } catch { /* already ended */ }
}

/** Web Audio param write that survives older engines without AudioParams. */
function setPos(node: PannerNode, x: number, y: number, z: number): void {
  if (node.positionX) {
    node.positionX.value = x;
    node.positionY.value = y;
    node.positionZ.value = z;
  } else {
    node.setPosition(x, y, z);
  }
}

function makePanner(x: number, y: number, z: number): PannerNode {
  const p = ctx!.createPanner();
  p.panningModel = 'HRTF';
  p.distanceModel = 'inverse';
  p.refDistance = 6;
  p.maxDistance = 2000;
  p.rolloffFactor = 1;
  setPos(p, x, y, z);
  return p;
}

function makeMuffle(dist: number): BiquadFilterNode {
  const f = ctx!.createBiquadFilter();
  f.type = 'lowpass';
  const t = Math.min(1, dist / MUFFLE_DIST);
  f.frequency.value = MUFFLE_MAX_HZ * Math.pow(MUFFLE_MIN_HZ / MUFFLE_MAX_HZ, t);
  f.Q.value = 0.5;
  return f;
}

function play(buffer: AudioBuffer, when: number, gain: number, chain: AudioNode[], reportKey?: string,
  opts?: { rate?: number; segment?: readonly [number, number] }): void {
  const c = ctx;
  const dst = master;
  if (!c || !dst) return;
  // A full voice bank must never eat a muzzle report — that was the "shotgun
  // sometimes silent" bug. Low-priority layers just skip; reports steal the
  // OLDEST tails (earliest scheduled start) until there is room.
  while (liveVoices.size >= MAX_VOICES) {
    if (!reportKey) return;
    let oldest: LiveVoice | null = null;
    for (const v of liveVoices) {
      if (!oldest || v.when < oldest.when) oldest = v;
    }
    if (!oldest) break;
    killVoice(oldest, c.currentTime);
  }
  // A new report from the same muzzle silences the previous one's tail. This
  // is what makes a 10 Hz SMG burstsound like 10 discrete shots instead of a
  // 2.8 s wash of 13 overlapping samples. 25 ms fade avoids a click.
  if (reportKey) {
    const prev = reports.get(reportKey);
    if (prev) killVoice(prev, Math.max(c.currentTime, when));
  }
  const src = c.createBufferSource();
  src.buffer = buffer;
  if (opts?.rate) src.playbackRate.value = opts.rate;
  let node: AudioNode = src;
  for (const n of chain) {
    node.connect(n);
    node = n;
  }
  const g = c.createGain();
  g.gain.value = gain;
  node.connect(g);
  g.connect(dst);
  trackVoice(src, g, when, reportKey);
  if (reportKey) reports.set(reportKey, { src, gain: g, when });
  const seg = opts?.segment;
  if (seg) src.start(when, seg[0], seg[1] - seg[0]);
  else {
    // Skip the sample's dead air so the transient lands on `when`, not 20-90 ms
    // after it. Segment slices carry their own offsets and are left alone.
    const lead = LEAD.get(buffer) ?? 0;
    if (lead > 0) src.start(when, lead);
    else src.start(when);
  }
}

// ------------------------------------------------------------- wading water
/**
 * There is no recorded splash asset in /sfx, and a synthetic one is actually
 * the better fit here: a splash is broadband noise with a falling spectral
 * centroid, which is exactly what a filtered noise burst gives us — and it can
 * be scaled per footfall by depth and effort instead of playing one fixed take.
 */
let noiseBuf: AudioBuffer | null = null;
function noiseBuffer(): AudioBuffer | null {
  const c = ctx;
  if (!c) return null;
  if (!noiseBuf) {
    const n = Math.floor(c.sampleRate * 2);
    noiseBuf = c.createBuffer(1, n, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

/** Persistent slosh bed: one looping noise source whose gain follows the
 *  wading speed. Created on first use and then left running at gain 0. */
let wadeSrc: AudioBufferSourceNode | null = null;
let wadeGain: GainNode | null = null;
let wadeBand: BiquadFilterNode | null = null;

// ----------------------------------------------------------------- public API
export const audio = {
  /** Warm the context early (called once at boot). */
  warm(): void {
    ensureCtx();
  },

  /**
   * Post-limiter tap for the F9 recorder: a live audio track carrying exactly
   * the game mix (local report, delayed remote shots, impacts) without a
   * getDisplayMedia prompt and without any desktop/system audio. The speaker
   * path stays connected, so gameplay sound is unaffected.
   */
  captureStream(): { stream: MediaStream; dispose: () => void } | null {
    const c = ensureCtx();
    const bus = limiter;
    if (!c || !bus || typeof c.createMediaStreamDestination !== 'function') return null;
    try {
      const dest = c.createMediaStreamDestination();
      bus.connect(dest);
      if (!dest.stream.getAudioTracks().length) return null;
      void c.resume().catch(() => { /* autoplay unlock comes from real input */ });
      return {
        stream: dest.stream,
        dispose: () => {
          try { bus.disconnect(dest); } catch { /* already detached */ }
          dest.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* already stopped */ } });
        },
      };
    } catch {
      return null;
    }
  },

  /**
   * Latency / mix readout for the F1 panel. `out` is what the device adds on
   * top of everything this module controls — if it reads >60 ms the user is on
   * a Bluetooth or HDMI sink and no amount of scheduling can fix the lag.
   */
  info(): { state: string; rate: number; baseMs: number; outMs: number; voices: number; maxDelayMs: number; trimmedMs: number } {
    const c = ctx;
    const ext = c as (AudioContext & { outputLatency?: number }) | null;
    const leads: number[] = [];
    for (const b of [...Object.values(layers.shots), ...Object.values(layers.impacts), layers.close, layers.far]) {
      if (b) leads.push(LEAD.get(b) ?? 0);
    }
    return {
      state: c ? c.state : 'none',
      rate: c ? c.sampleRate : 0,
      baseMs: c ? Math.round((c.baseLatency ?? 0) * 1000) : 0,
      outMs: ext ? Math.round((ext.outputLatency ?? 0) * 1000) : 0,
      voices: liveVoices.size,
      maxDelayMs: Math.round(MAX_DELAY_S * 1000),
      trimmedMs: leads.length ? Math.round(Math.max(...leads) * 1000) : 0,
    };
  },

  /** Speed-of-sound delay ceiling, seconds. 0 = every shot is instant. */
  setMaxDelay(seconds: number): void {
    MAX_DELAY_S = Math.max(0, Math.min(3, seconds));
  },

  /**
   * One footfall in water. `depth` is how much of the leg is under the surface
   * (m) and `effort` is 0..1 from the travel speed.
   *
   * Two layers, because a real step into water is not one sound: a bright
   * spray whose band falls as the sheet collapses, and a dull low plunge from
   * the displaced volume. The deeper the leg, the longer and duller both are.
   */
  wadeStep(depth: number, effort: number): void {
    const c = ensureCtx();
    if (!c || c.state !== 'running' || !master) return;
    const buf = noiseBuffer();
    if (!buf) return;
    const t = c.currentTime;
    const d = Math.max(0, Math.min(1, depth / 0.6));
    const e = Math.max(0, Math.min(1, effort));
    const dur = 0.2 + 0.24 * d;

    // --- spray: bandpass sweeping down
    const s1 = c.createBufferSource();
    s1.buffer = buf;
    s1.playbackRate.value = 0.85 + Math.random() * 0.4;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(1500 + 1300 * e, t);
    bp.frequency.exponentialRampToValueAtTime(360, t + dur);
    const g1 = c.createGain();
    const peak = (0.05 + 0.15 * e) * (0.4 + 0.6 * d);
    g1.gain.setValueAtTime(0.0001, t);
    g1.gain.exponentialRampToValueAtTime(peak, t + 0.014);
    g1.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s1.connect(bp); bp.connect(g1); g1.connect(master);
    s1.start(t, Math.random() * 1.3, dur + 0.05);
    trackVoice(s1, g1, t);

    // --- plunge: the body of displaced water
    const s2 = c.createBufferSource();
    s2.buffer = buf;
    s2.playbackRate.value = 0.6 + Math.random() * 0.2;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 240 + 120 * e;
    const g2 = c.createGain();
    g2.gain.setValueAtTime(0.0001, t);
    g2.gain.exponentialRampToValueAtTime(peak * 1.5, t + 0.02);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.14 + 0.1 * d);
    s2.connect(lp); lp.connect(g2); g2.connect(master);
    s2.start(t, Math.random() * 1.3, 0.3);
    trackVoice(s2, g2, t);
  },

  /**
   * Per-frame wading bed: a continuous slosh whose level follows how fast the
   * legs are moving through the water. Call every frame; `depth` 0 (or not
   * wading) fades it out. Kept well under the footfalls so the steps still
   * articulate.
   */
  wadeLevel(depth: number, speed: number): void {
    const c = ctx;
    if (!c || c.state !== 'running' || !master) return;
    if (!wadeSrc) {
      const buf = noiseBuffer();
      if (!buf) return;
      wadeSrc = c.createBufferSource();
      wadeSrc.buffer = buf;
      wadeSrc.loop = true;
      wadeBand = c.createBiquadFilter();
      wadeBand.type = 'bandpass';
      wadeBand.Q.value = 0.7;
      wadeBand.frequency.value = 520;
      wadeGain = c.createGain();
      wadeGain.gain.value = 0;
      wadeSrc.connect(wadeBand); wadeBand.connect(wadeGain); wadeGain.connect(master);
      wadeSrc.start();
    }
    const sp = Math.max(0, Math.min(1, speed / 2.2));
    const level = depth > 0.02 ? Math.min(1, depth / 0.6) * (0.25 + 0.75 * sp) : 0;
    wadeGain!.gain.setTargetAtTime(level * 0.07, c.currentTime, 0.09);
    wadeBand!.frequency.setTargetAtTime(430 + 620 * sp, c.currentTime, 0.12);
  },

  /** Per-frame: point the Web Audio listener with the render camera. */
  update(camera: PerspectiveCamera): void {
    const c = ctx;
    if (!c || c.state !== 'running') return;
    // Camera-local basis straight off matrixWorld (three's column-major
    // elements: index 8..10 = -Z axis i.e. forward, 4..6 = +Y i.e. up).
    const e = camera.matrixWorld.elements;
    const l = c.listener;
    const p = camera.position;
    listenerPos.x = p.x; listenerPos.y = p.y; listenerPos.z = p.z;
    if (l.positionX) {
      l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
      l.forwardX.value = -e[8]; l.forwardY.value = -e[9]; l.forwardZ.value = -e[10];
      l.upX.value = e[4]; l.upY.value = e[5]; l.upZ.value = e[6];
    } else {
      const ll = l as unknown as {
        setPosition(x: number, y: number, z: number): void;
        setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void;
      };
      ll.setPosition(p.x, p.y, p.z);
      ll.setOrientation(-e[8], -e[9], -e[10], e[4], e[5], e[6]);
    }
  },

  /** The local player's own report: direct, loud, unpanned. */
  localShot(weapon = 'carbine'): void {
    const c = ensureCtx();
    if (!c) return;
    const buf = layers.shots[weapon] ?? layers.close;
    if (!buf) return;
    play(buf, c.currentTime, 0.85 * (WEAPON_GAIN[weapon] ?? 1), [], 'local');
  },

  /**
   * A round left someone else's muzzle. `dir` must be normalized, `drag` is
   * the cartridge's 1/m quadratic coefficient. Everything below is derived
   * from the shared ballistics, not networked.
   */
  remoteShot(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, speed: number, drag: number, weapon = 'carbine', shooter = 0): void {
    const c = ensureCtx();
    if (!c || c.state !== 'running') return;
    const l = c.listener;
    const lx = l.positionX ? l.positionX.value : 0;
    const ly = l.positionY ? l.positionY.value : 0;
    const lz = l.positionZ ? l.positionZ.value : 0;

    // --- muzzle blast, delayed by the speed of sound
    const muzzleDist = Math.hypot(ox - lx, oy - ly, oz - lz);
    const muzzleDelay = delayOf(muzzleDist);
    const nearGain = Math.max(0, Math.min(1, (FAR_DIST - muzzleDist) / (FAR_DIST - NEAR_DIST)));
    const farGain = 1 - nearGain;
    // One spatial chain serves both layers when both are audible.
    const chain: AudioNode[] = [];
    if (nearGain > 0.05 && farGain > 0.05) {
      const pan = makePanner(ox, oy, oz);
      const muffle = makeMuffle(muzzleDist);
      pan.connect(muffle);
      chain.push(pan, muffle);
    }
    const nearBuf = layers.shots[weapon] ?? layers.close;
    const nearTrim = WEAPON_GAIN[weapon] ?? 1;
    if (nearBuf && nearGain > 0.05) {
      play(nearBuf, c.currentTime + muzzleDelay, nearGain * nearTrim, chain, `r${shooter}:n`);
    }
    if (layers.far && farGain > 0.05) {
      play(layers.far, c.currentTime + muzzleDelay, farGain, chain, `r${shooter}:f`);
    }

    // --- supersonic crack at the closest approach of the round's path
    // Quadratic drag has closed forms per metre of path:
    //   v(s) = v0 * e^(-k*s),  t(s) = (e^(k*s) - 1) / (k * v0)
    // (gravity bends the path but shifts the timing by single-digit ms.)
    const relX = lx - ox, relY = ly - oy, relZ = lz - oz;
    const sCa = relX * dx + relY * dy + relZ * dz;
    if (sCa <= 0) return; // closest approach is behind us; no crack
    const missX = relX - dx * sCa, missY = relY - dy * sCa, missZ = relZ - dz * sCa;
    const miss = Math.hypot(missX, missY, missZ);
    if (miss > CRACK_RADIUS) return;
    const k = drag > 0 ? drag : 0.00104;
    const vAt = speed * Math.exp(-k * sCa);
    if (vAt <= SOUND_SPEED) return; // already transonic: no crack
    const tFlight = (Math.exp(k * sCa) - 1) / (k * speed);
    const pool = layers.cracks.filter((b): b is AudioBuffer => b !== null);
    if (pool.length === 0) return;
    const buf = pool[crackIdx++ % pool.length];
    const gain = Math.pow(1 - miss / CRACK_RADIUS, 1.5) * 0.9;
    const pan = makePanner(ox + dx * sCa, oy + dy * sCa, oz + dz * sCa);
    play(buf, c.currentTime + tFlight, gain, [pan]);
  },

  /**
   * A round ended on a surface or a player. `surface` is one of ground/tree/
   * rock/flesh (derived client-side from the server's impact.s and victim id).
   * Spatialized at the hit point and delayed by distance / sound speed, so a
   * distant hit on a tree arrives AFTER you saw the spark — as in reality.
   */
  impact(x: number, y: number, z: number, surface: string): void {
    const c = ensureCtx();
    if (!c || c.state !== 'running') return;
    const buf = layers.impacts[surface];
    if (!buf) return;
    const dist = Math.hypot(x - listenerPos.x, y - listenerPos.y, z - listenerPos.z);
    const when = c.currentTime + delayOf(dist);
    // Pellet clustering: a 9-pellet shell broadcasts 9 impact messages that
    // land on the same patch within milliseconds — collapse them into ONE
    // sound or the voice bank floods and muzzle reports start getting eaten.
    const cellKey = surface + ':' + Math.floor(x / IMPACT_CELL_M) + ',' + Math.floor(z / IMPACT_CELL_M);
    if (when - (lastImpactAt.get(cellKey) ?? -Infinity) < IMPACT_CLUSTER_S) return;
    lastImpactAt.set(cellKey, when);
    const pan = makePanner(x, y, z);
    const chain: AudioNode[] = [pan];
    if (dist > NEAR_DIST) chain.push(makeMuffle(dist));
    // Pick one of the 7 takes in impact_flesh.mp3, never the same twice in a
    // row. Pitch jitter adds variation to the other, single-take surfaces.
    let segment: readonly [number, number] | undefined;
    if (surface === 'flesh' && layers.impacts.flesh) {
      let i = Math.floor(Math.random() * FLESH_SEGMENTS.length);
      if (i === lastFleshSeg) i = (i + 1) % FLESH_SEGMENTS.length;
      lastFleshSeg = i;
      segment = FLESH_SEGMENTS[i];
    }
    play(buf, when, IMPACT_GAIN[surface] ?? 0.5, chain,
      undefined, { rate: 0.94 + Math.random() * 0.12, segment });
  },
};
