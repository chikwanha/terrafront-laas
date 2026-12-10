// F1 -> authority sync check for P409 hearing sliders.
const ws = new WebSocket('ws://127.0.0.1:8791/ws');
ws.addEventListener('open', () => {
  ws.send(JSON.stringify({ t: 'hearing', shotgun: 500, smg: 60, carbine: 250, rifle: 320, hold: 15 }));
  ws.send(JSON.stringify({ t: 'enter', name: 'hearingsync' }));
  setTimeout(async () => {
    const d = await fetch('http://127.0.0.1:8791/debug-hearing?id=1000001').then((r) => r.json());
    console.log('authority ranges', JSON.stringify(d.ranges), 'hold', d.hold);
    const ok = d.ranges?.shotgun === 500 && d.ranges?.smg === 60 && d.hold === 15;
    console.log(ok ? 'OK: F1 hearing values reached the authority' : 'FAIL: authority did not apply the packet');
    ws.close();
    process.exit(ok ? 0 : 1);
  }, 900);
});
setTimeout(() => { console.log('TIMEOUT'); process.exit(1); }, 8000);
