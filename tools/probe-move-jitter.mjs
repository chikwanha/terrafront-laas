// P262 probe: quantify movement stutter sourced from the server's 30 Hz
// truth stream. Records per-packet arrival jitter and the instantaneous
// velocity implied by consecutive truth samples while walking at full speed.
// High jitter (Windows setInterval granularity) with fixed dt=1/30 in
// simulate() means the truth timeline is non-uniform -> correction low-pass
// keeps tugging -> visible stutter.
import WebSocket from 'ws';

const PORT = process.env.PORT ?? '8791';
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);

const samples = []; // { tArrive, tick, x, z }
let myId = 0;

ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.t === 'welcome') myId = msg.id;
  if (msg.t === 'state') {
    const me = msg.players.find((p) => p[0] === myId);
    if (me) samples.push({ tArrive: performance.now(), tick: msg.tick, x: me[1], z: me[2] });
  }
});

await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

// Walk forward at full run for 4 s, feeding input at 30 Hz.
const inputTimer = setInterval(() => {
  ws.send(JSON.stringify({
    t: 'input', mx: 0, mz: 1, yaw: 0, pitch: 0,
    sprint: true, fire: false, reload: false, aiming: false, torch: false,
  }));
}, 33);

await new Promise((r) => setTimeout(r, 4000));
clearInterval(inputTimer);
ws.close();

// Drop the first second (acceleration ramp).
const run = samples.filter((s) => s.tArrive >= samples[0].tArrive + 1000);

const gaps = [];
const speeds = [];
for (let i = 1; i < run.length; i++) {
  const dtms = run[i].tArrive - run[i - 1].tArrive;
  gaps.push(dtms);
  const dx = run[i].x - run[i - 1].x;
  const dz = run[i].z - run[i - 1].z;
  const dist = Math.hypot(dx, dz);
  speeds.push(dist / (dtms / 1000));
  // duplicate ticks (same tick sent twice / skipped)
}
const ticksSeen = run.map((s) => s.tick);
const skippedTicks = ticksSeen.slice(1).filter((t, i) => t - ticksSeen[i] !== 1).length;

gaps.sort((a, b) => a - b);
speeds.sort((a, b) => a - b);
const q = (arr, p) => arr[Math.floor(p * (arr.length - 1))];
const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;

console.log('packets analyzed:', run.length);
console.log('packet gap ms  min/mean/p50/p95/max:', q(gaps, 0).toFixed(1), mean(gaps).toFixed(1), q(gaps, 0.5).toFixed(1), q(gaps, 0.95).toFixed(1), gaps[gaps.length - 1].toFixed(1));
console.log('skipped/dup ticks:', skippedTicks);
console.log('truth speed m/s min/mean/p05/p95/max:', q(speeds, 0).toFixed(2), mean(speeds).toFixed(2), q(speeds, 0.05).toFixed(2), q(speeds, 0.95).toFixed(2), speeds[speeds.length - 1].toFixed(2));
// stutter metric: how much instantaneous speed deviates from its own median
const med = q(speeds, 0.5);
const dev = speeds.map((s) => Math.abs(s - med));
dev.sort((a, b) => a - b);
console.log('speed deviation abs p50/p95 (m/s):', q(dev, 0.5).toFixed(3), q(dev, 0.95).toFixed(3));
