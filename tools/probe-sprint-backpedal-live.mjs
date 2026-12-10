// P405 live-server probe: sprint with the crosshair behind the body must NOT
// be halved. Connects to ws://127.0.0.1:8791/ws, enters, then sprints
// "backward" (mz=1, yaw=0) for ~2.5 s and measures authority travel speed.
// Control: the same body sprinting forward must match (~equal speeds => no tax).
const URL = 'ws://127.0.0.1:8791/ws';
const dtSend = 50; // ms input cadence

const ws = new WebSocket(URL);
let id = null;
const pos = [];
let phase = null; // 'back' | 'fwd'
const t0 = Date.now();

function send(o) { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.t === 'hello') { id = msg.id; send({ t: 'enter' }); }
  else if (msg.t === 'welcome') {
    // give the body a moment to spawn, then start the backward sprint
    setTimeout(() => { phase = 'back'; }, 500);
    setTimeout(() => { phase = 'fwd'; }, 3000);
    setTimeout(() => finish(), 5500);
  }
  else if (msg.t === 'state' && id !== null && phase) {
    for (const p of msg.players) {
      if (Number(p[0]) === id) pos.push({ t: Date.now(), z: Number(p[3]), phase });
    }
  }
};

const timer = setInterval(() => {
  if (phase === 'back') send({ t: 'input', mx: 0, mz: 1, yaw: 0, sprint: true });
  else if (phase === 'fwd') send({ t: 'input', mx: 0, mz: -1, yaw: 0, sprint: true });
  else send({ t: 'input', mx: 0, mz: 0, yaw: 0 });
}, dtSend);

function speedBetween(a, b) {
  const rec = pos.filter((r) => r.phase === a || r.phase === b);
  if (rec.length < 10) return NaN;
  // use steady-state middle window: skip the first 40% of each phase
  const pick = (ph) => {
    const rs = rec.filter((r) => r.phase === ph);
    if (rs.length < 8) return NaN;
    const s = rs[Math.floor(rs.length * 0.4)];
    const e = rs[rs.length - 1];
    const dt = (e.t - s.t) / 1000;
    return Math.abs(e.z - s.z) / dt;
  };
  return [pick(a), pick(b)];
}

function finish() {
  clearInterval(timer);
  try { ws.close(); } catch {}
  const [back, fwd] = speedBetween('back', 'fwd');
  const ratio = fwd > 0 ? back / fwd : NaN;
  const pass = ratio > 0.9 && ratio < 1.1;
  console.log(`sprint backward: ${back.toFixed(2)} m/s | sprint forward: ${fwd.toFixed(2)} m/s | ratio ${ratio.toFixed(2)}`);
  console.log(pass ? 'PASS: sprint away from the crosshair is no longer halved' : 'FAIL: backward sprint still taxed');
  process.exit(pass ? 0 : 1);
}

ws.onerror = (e) => { console.log('WS error', e.message || e); process.exit(2); };
setTimeout(() => { console.log('TIMEOUT: no welcome/state'); process.exit(2); }, 15000);
