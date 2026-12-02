/**
 * Day/night clock + solar path (ported from terrafront's `client/sky/dayNight`).
 *
 * Two things this fixes that the old laas `SunSky.setTimeOfDay` could not:
 *
 *  1. CONTINUOUS MOTION. The room broadcasts `t:time` every 0.5 s and the old
 *     code moved the sun *only* when a packet arrived, so the sun (and every
 *     shadow in the scene) teleported twice a second. It read as stutter even
 *     at 60 fps. Here the client advances its own predicted clock every frame
 *     and lets packets pull it back — the sun never steps.
 *
 *  2. A REAL SOLAR PATH. `SunSky.sunDirection` was a hand-tuned sin over a
 *     fixed 05:24–20:36 daylight window: noon elevation never changed with
 *     season and latitude did nothing. Spencer (1971) declination + hour angle
 *     gives the same numbers terrafront uses, so both games agree about where
 *     the sun is at 09:00 in June.
 *
 * The clock stays server-authoritative: `advance()` is a *prediction* between
 * packets, and disconnecting freezes it rather than letting one browser invent
 * its own sky.
 */
import { TIME_DEFAULTS, hourDelta, wrapHours } from '../shared/time.js';

const rad = Math.PI / 180;

export interface DayNightState {
  /** Time of day, hours 0..24 (wrapped mirror of `totalHours`). */
  hours: number;
  /** Un-wrapped clock — feeds any formula that counts days. */
  totalHours: number;
  /** Game minutes per real second; 0 pauses the clock. */
  speed: number;
  latitudeDeg: number;
  /** Day of year 1..365. */
  dayOfYear: number;
  /** true = az/el from the clock; false = the F1 sliders own the sun. */
  auto: boolean;
}

export const dayNight: DayNightState = {
  ...TIME_DEFAULTS,
  totalHours: TIME_DEFAULTS.hours,
};

/** Manual sun direction, written by the server while `auto` is off. */
export const manualSun: { azimuthDeg: number; elevationDeg: number } = {
  azimuthDeg: TIME_DEFAULTS.sunAzimuthDeg,
  elevationDeg: TIME_DEFAULTS.sunElevationDeg,
};

/** Per-frame resolved sun elevation (deg), published by SunSky.applyClock —
 *  terrafront's `sunState.elevationDeg` equivalent. Combat lamps (tracer
 *  lamp, muzzle-flash lamp, torch eye adaptation) read this in their frame
 *  update instead of recomputing the solar path, so every consumer shares
 *  one sun and manual-server sun / art-sky branches stay honoured. */
export const sunState: { elevationDeg: number } = { elevationDeg: TIME_DEFAULTS.sunElevationDeg };

/** True once at least one authoritative packet has arrived. */
export let timeSynced = false;
/** Residual correction (hours) still to be eased in after a packet. */
let correction = 0;
const CORRECT_SECONDS = 0.25;
/** Anything bigger than this is a snap (panel edit, late join, reconnect). */
const SNAP_HOURS = 0.35;

export interface ServerTime {
  h: number; s: number; lat: number; d: number; a: number; az: number; el: number;
}

/** Apply an authoritative packet; small errors ease in, big jumps snap. */
export function applyServerTime(msg: ServerTime): void {
  if (!Number.isFinite(msg?.h)) return;
  const err = hourDelta(wrapHours(dayNight.totalHours), msg.h);
  if (!timeSynced || Math.abs(err) > SNAP_HOURS) {
    dayNight.totalHours += err;
    correction = 0;
  } else {
    correction = err;
  }
  timeSynced = true;
  if (Number.isFinite(msg.s)) dayNight.speed = msg.s;
  if (Number.isFinite(msg.lat)) dayNight.latitudeDeg = msg.lat;
  if (Number.isFinite(msg.d)) dayNight.dayOfYear = msg.d;
  if (Number.isFinite(msg.a)) dayNight.auto = msg.a !== 0;
  if (Number.isFinite(msg.az)) manualSun.azimuthDeg = msg.az;
  if (Number.isFinite(msg.el)) manualSun.elevationDeg = msg.el;
  syncHours();
}

function syncHours(): void {
  dayNight.hours = wrapHours(dayNight.totalHours);
}

/** Advance the predicted clock; call once per frame. */
export function advance(dt: number, connected = true): void {
  if (!timeSynced || !connected) return;
  if (dayNight.speed > 0) dayNight.totalHours += (dt * dayNight.speed) / 60;
  if (correction !== 0) {
    const step = correction * Math.min(1, dt / CORRECT_SECONDS);
    dayNight.totalHours += step;
    correction -= step;
    if (Math.abs(correction) < 1e-6) correction = 0;
  }
  syncHours();
}

export interface SunPath {
  /** Astronomical azimuth, degrees clockwise from north (N0 E90 S180 W270). */
  azimuthNorthDeg: number;
  /** Elevation above the horizon; negative = below. */
  elevationDeg: number;
}

/**
 * Sun position for an instant. Spencer (1971) Fourier declination is accurate
 * to ~0.03°, far beyond what a game sky needs.
 *
 * `declOffsetDeg` shifts the declination — the moon uses it to ride its own
 * 5.1° orbital inclination instead of the ecliptic.
 */
export function sunPath(
  hours: number,
  dayOfYear: number,
  latitudeDeg: number,
  declOffsetDeg = 0,
): SunPath {
  const g = (2 * Math.PI * (dayOfYear - 1)) / 365;
  const decl =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g) +
    declOffsetDeg * rad;
  const lat = latitudeDeg * rad;
  // Hour angle: -pi at sunrise, 0 at noon, +pi at sunset.
  const H = ((hours - 12) / 12) * Math.PI;
  const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(H);
  const el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  const cosEl = Math.cos(el);
  let cosAz = (Math.sin(decl) - sinEl * Math.sin(lat)) / Math.max(1e-6, cosEl * Math.cos(lat));
  cosAz = Math.max(-1, Math.min(1, cosAz));
  let azN = Math.acos(cosAz);
  if (H > 0) azN = 2 * Math.PI - azN; // afternoon: sun is west of the meridian
  return { azimuthNorthDeg: azN / rad, elevationDeg: el / rad };
}

/**
 * Astronomic (north-based) azimuth → game azimuth.
 * Game axes: +X east, +Z south, so game az = azN - 90.
 */
export function gameAzimuthDeg(azNorthDeg: number): number {
  let a = azNorthDeg - 90;
  if (a < 0) a += 360;
  if (a >= 360) a -= 360;
  return a;
}

/**
 * Game az/el → world unit direction. Same construction as the old
 * `SunSky.sunDirection` (and terrafront's `sunOffset`), so every consumer
 * (CSM, clouds, froxels, terrain) keeps its axes.
 */
export function directionFromAzEl(azDeg: number, elDeg: number, out: { x: number; y: number; z: number }): void {
  const az = azDeg * rad;
  const el = elDeg * rad;
  const c = Math.cos(el);
  out.x = c * Math.cos(az);
  out.y = Math.sin(el);
  out.z = c * Math.sin(az);
}

/* ---------------------------------------------------------------------------
 * Sidereal frame (the star field's clock)
 *
 * Stars are not allowed to sit still: the sky turns once per SIDEREAL day,
 * 3 min 56 s faster than the solar day, so over one game night the field drifts
 * ~15°/h and the Milky Way changes orientation with latitude and season.
 *
 * LST = solar hour angle + solar right ascension. The RA term needs the day
 * count since J2000, which is why this takes the UN-wrapped `totalHours`:
 * feeding the wrapped 0..24 value loses a day at every midnight and the whole
 * field jumps ~1°.
 * ------------------------------------------------------------------------- */
const EPOCH_YEAR = 2026;
/** J2000.0 (2000-01-01 12:00 UT) → this project's calendar epoch. */
const J2000_AT_EPOCH = (Date.UTC(EPOCH_YEAR, 0, 1) - Date.UTC(2000, 0, 1, 12)) / 86400000;
const OBLIQUITY_J2000 = 23.4392911;

function daysSinceJ2000(hours: number, dayOfYear: number): number {
  return J2000_AT_EPOCH + (dayOfYear - 1) + hours / 24;
}

function obliquityDeg(days: number): number {
  return OBLIQUITY_J2000 - 0.0130042 * (days / 36525);
}

/** Low-precision solar ecliptic longitude (USNO/suncalc J2000 series), deg. */
function solarLongitudeDeg(days: number): number {
  const T = days / 36525;
  const L = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M * rad) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M * rad) +
    0.000289 * Math.sin(3 * M * rad);
  return (((L + C) % 360) + 360) % 360;
}

/** Right ascension of the sun (deg) — the only conversion the sidereal clock needs. */
function solarRightAscensionDeg(days: number): number {
  const lam = solarLongitudeDeg(days) * rad;
  const e = obliquityDeg(days) * rad;
  const ra = Math.atan2(Math.sin(lam) * Math.cos(e), Math.cos(lam));
  return ((ra / rad) % 360 + 360) % 360;
}

/**
 * Local sidereal time in hours 0..24.
 * `totalHours` must be the UN-wrapped clock (see DayNightState.totalHours).
 */
export function siderealHours(totalHours: number, dayOfYear: number): number {
  const d = daysSinceJ2000(totalHours, dayOfYear);
  return ((((totalHours - 12) + solarRightAscensionDeg(d) / 15) % 24) + 24) % 24;
}

/* ---------------------------------------------------------------------------
 * Moon
 *
 * Night light has exactly one physical source: the moon. Without it a moonless
 * sky is dark — starlight is ~1e-4 of daylight and reads as black. So the moon
 * is not decoration here, it is the night light rig: its phase decides how much
 * sky light exists at all, and its elevation decides where shadows fall.
 *
 * Model: low-precision geocentric Meeus/suncalc orbit (0.3° class), converted
 * to the same equatorial frame the sun and the star field use. It actually
 * orbits ~13.2°/day and cycles through all phases; the old approximation
 * (synodic phase + the sun's own arc shifted by phase×24 h) could never leave
 * the sun's trajectory, which is why the moon read as "a small sun at night".
 *
 * P250 (ported from terrafront P208): `hours` must be the UN-wrapped clock
 * (`dayNight.totalHours`). The Meeus elements are linear in days-since-J2000,
 * so feeding the wrapped time-of-day made the moon slide BACK ~13° every
 * game-midnight — the visible trajectory hiccup at 24:00.
 * ------------------------------------------------------------------------- */

export interface MoonPath {
  /** Unit direction in game/world axes (+X east, +Y up, +Z south). */
  direction: { x: number; y: number; z: number };
  /** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  phase: number;
  /** Illuminated fraction of the disc, 0 (new) .. 1 (full). */
  illumination: number;
  /** Sun–Moon elongation, degrees, −180..180 (positive = waxing). */
  elongationDeg: number;
  /** Elevation above the horizon, degrees (negative = below). */
  elevationDeg: number;
  declinationDeg: number;
}

/** Hour angle / declination → game direction. Same frame as the star field's
 *  RA/dec inverse mapping — verified against sunPath's az/el over the year. */
function equatorialDirection(hourAngleDeg: number, declDeg: number, latDeg: number): { x: number; y: number; z: number } {
  const H = hourAngleDeg * rad;
  const dec = declDeg * rad;
  const lat = latDeg * rad;
  return {
    x: -Math.cos(dec) * Math.sin(H),
    y: Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H),
    z: Math.sin(lat) * Math.cos(dec) * Math.cos(H) - Math.cos(lat) * Math.sin(dec),
  };
}

interface Equatorial { ra: number; dec: number }

/** Ecliptic (λ, β) → equatorial (RA, dec), degrees. */
function equatorialRaDec(lonDeg: number, latDeg: number, epsDeg: number): Equatorial {
  const lam = lonDeg * rad;
  const beta = latDeg * rad;
  const e = epsDeg * rad;
  const dec = Math.asin(Math.sin(beta) * Math.cos(e) + Math.cos(beta) * Math.sin(e) * Math.sin(lam));
  const ra = Math.atan2(
    Math.sin(lam) * Math.cos(e) - Math.tan(beta) * Math.sin(e),
    Math.cos(lam),
  );
  return { ra: ((ra / rad) % 360 + 360) % 360, dec: dec / rad };
}

/** Moon position for an instant. `hours` = UN-wrapped clock. */
export function moonPath(hours: number, dayOfYear: number, latitudeDeg: number): MoonPath {
  const d = daysSinceJ2000(hours, dayOfYear);
  const sunLon = solarLongitudeDeg(d);
  // Meeus low-accuracy lunar elements (day count from J2000, degrees).
  const meanLon = 218.316 + 13.176396 * d;
  const meanAnom = 134.963 + 13.064993 * d;
  const argLat = 93.272 + 13.229350 * d;
  const lon = meanLon + 6.289 * Math.sin(meanAnom * rad);
  const lat = 5.128 * Math.sin(argLat * rad);
  const eq = equatorialRaDec(lon, lat, obliquityDeg(d));
  const lstDeg = siderealHours(hours, dayOfYear) * 15;
  const direction = equatorialDirection(lstDeg - eq.ra, eq.dec, latitudeDeg);
  let elongationDeg = (lon - sunLon) % 360;
  if (elongationDeg > 180) elongationDeg -= 360;
  if (elongationDeg < -180) elongationDeg += 360;
  return {
    direction,
    // 0 new, 0.5 full (the panel/probe convention in this project).
    phase: (((elongationDeg / 360) % 1) + 1) % 1,
    illumination: (1 - Math.cos(elongationDeg * rad)) / 2,
    elongationDeg,
    elevationDeg: Math.asin(Math.max(-1, Math.min(1, direction.y))) / rad,
    declinationDeg: eq.dec,
  };
}

