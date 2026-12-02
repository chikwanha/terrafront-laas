/**
 * Authoritative day/night clock, shared by the room server and the client.
 *
 * The server owns these numbers. The client only predicts between two server
 * packets (so the Sun does not move in 2 Hz steps) and lets every packet pull it
 * back onto the authority. Keeping the defaults, the bounds and the saved-file
 * migration here means both ends advance the clock with the exact same formula.
 */

/** Code defaults. Also the values the F1 panel's "reset" rows fall back to. */
export const TIME_DEFAULTS = Object.freeze({
  hours: 10.5,
  /** Game minutes per real second; 0 pauses the clock. */
  speed: 6,
  latitudeDeg: 30,
  dayOfYear: 172,
  auto: true,
  /** Sun direction while `auto` is off (the F1 sliders own it). */
  sunAzimuthDeg: 38,
  sunElevationDeg: 51,
});

export const TIME_LIMITS = Object.freeze({
  speed: [0, 60],
  latitudeDeg: [-60, 66],
  dayOfYear: [1, 365],
  sunAzimuthDeg: [0, 360],
  sunElevationDeg: [-10, 89],
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Wrap into [0, 24). */
export function wrapHours(h) {
  return ((h % 24) + 24) % 24;
}

/** Signed shortest distance from `a` to `b` on a 24-hour circle, in (-12, 12]. */
export function hourDelta(a, b) {
  let d = wrapHours(b - a);
  if (d > 12) d -= 24;
  return d;
}

/** One clock tick, identical on both ends. `dt` is real seconds. */
export function advanceHours(hours, dt, speed) {
  return speed > 0 ? wrapHours(hours + (dt * speed) / 60) : wrapHours(hours);
}

/**
 * Turn a client's `timeSet` message into a sanitized patch. Unknown fields and
 * non-finite values are dropped; a bad packet can never move the sun past the
 * panel's own slider ranges.
 */
export function sanitizeTimePatch(msg) {
  const out = {};
  if (!msg || typeof msg !== 'object') return out;
  const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : undefined;
  const put = (key, v) => { if (v !== undefined) out[key] = v; };
  // The panel's 24 h end wraps to midnight, not a stuck 24:00.
  const hours = num(msg.h, 0, 24);
  put('hours', hours === undefined ? undefined : wrapHours(hours));
  put('speed', num(msg.s, ...TIME_LIMITS.speed));
  put('latitudeDeg', num(msg.lat, ...TIME_LIMITS.latitudeDeg));
  put('dayOfYear', num(msg.d, ...TIME_LIMITS.dayOfYear));
  put('sunAzimuthDeg', num(msg.az, ...TIME_LIMITS.sunAzimuthDeg));
  put('sunElevationDeg', num(msg.el, ...TIME_LIMITS.sunElevationDeg));
  if (typeof msg.a === 'boolean') out.auto = msg.a;
  return out;
}

/**
 * Seed the server clock from `debug-settings.json`. The panel writes `savedAt`
 * on every save, so advancing from that stamp keeps the night cycle continuous
 * across a server restart (a save from yesterday still lands on today's hour).
 */
export function timeStateFromSaved(saved, now = Date.now()) {
  const s = { ...TIME_DEFAULTS };
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return s;
  const num = (v) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  const h = num(saved['dn.hours']);
  if (h !== undefined) s.hours = wrapHours(h);
  const speed = num(saved['dn.speed']);
  if (speed !== undefined) s.speed = clamp(speed, ...TIME_LIMITS.speed);
  const lat = num(saved['dn.latitude']);
  if (lat !== undefined) s.latitudeDeg = clamp(lat, ...TIME_LIMITS.latitudeDeg);
  const day = num(saved['dn.day']);
  if (day !== undefined) s.dayOfYear = clamp(Math.round(day), ...TIME_LIMITS.dayOfYear);
  if (typeof saved['toggle.dayCycle'] === 'boolean') s.auto = saved['toggle.dayCycle'];
  const az = num(saved['sun.azimuth']);
  if (az !== undefined) s.sunAzimuthDeg = clamp(az, ...TIME_LIMITS.sunAzimuthDeg);
  const el = num(saved['sun.elevation']);
  if (el !== undefined) s.sunElevationDeg = clamp(el, ...TIME_LIMITS.sunElevationDeg);
  const stamp = Date.parse(saved.savedAt);
  if (Number.isFinite(stamp) && now > stamp) {
    s.hours = advanceHours(s.hours, (now - stamp) / 1000, s.speed);
  }
  return s;
}

/** Wire form. One small message; the client predicts between broadcasts. */
export function timeMessage(state) {
  return {
    t: 'time',
    h: +state.hours.toFixed(4),
    s: state.speed,
    lat: state.latitudeDeg,
    d: state.dayOfYear,
    a: state.auto ? 1 : 0,
    az: +state.sunAzimuthDeg.toFixed(3),
    el: +state.sunElevationDeg.toFixed(3),
  };
}
