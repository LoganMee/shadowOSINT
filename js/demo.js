/*
 * demo.js — renders a synthetic side-on photo of a post whose shadow is
 * computed from a real place and time, so the tool can be tried (and checked)
 * against a known answer.
 */
(function (root) {
  'use strict';

  const DEMO = {
    lat: 40.4168, lon: -3.7038,          // Madrid, Puerta del Sol
    date: '2025-05-14', time: '18:30', tz: 2,
    base: { x: 420, y: 640 },
    postPx: 300,                         // post height in pixels
  };

  function makeDemo() {
    const W = 1400, H = 900;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');

    const t = root.Solver.toInstant(DEMO.date, DEMO.time, DEMO.tz);
    const sun = root.Astro.sunPosition(t, DEMO.lat, DEMO.lon);
    const shadowPx = DEMO.postPx / Math.tan(sun.elevation * Math.PI / 180);
    const b = DEMO.base, top = { x: b.x, y: b.y - DEMO.postPx };

    // sky, distant wall, paving
    const sky = g.createLinearGradient(0, 0, 0, 420);
    sky.addColorStop(0, '#7fb2e5'); sky.addColorStop(1, '#bcd9f2');
    g.fillStyle = sky; g.fillRect(0, 0, W, 420);
    g.fillStyle = '#d8cbb3'; g.fillRect(0, 300, W, 130);
    g.fillStyle = '#c2b49a';
    for (let x = 0; x < W; x += 90) g.fillRect(x + 20, 330, 40, 60);   // windows
    g.fillStyle = '#c8b892'; g.fillRect(0, 430, W, H - 430);
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 14000; i++) {
      g.fillStyle = `rgba(90,70,40,${rnd() * 0.22})`;
      g.fillRect(rnd() * W, 430 + rnd() * (H - 430), 3, 3);
    }
    g.strokeStyle = 'rgba(110,90,60,.35)'; g.lineWidth = 2;
    for (let y = 470; y < H; y += 60) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }

    // shadow (multiply so the paving texture shows through)
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = 'rgb(110,115,150)';
    g.fillRect(b.x, b.y - 6, shadowPx, 12);
    g.beginPath(); g.ellipse(b.x + shadowPx - 8, b.y, 12, 8, 0, 0, 7); g.fill(); // lamp head
    g.globalCompositeOperation = 'source-over';

    // the post
    g.fillStyle = '#3a3d42'; g.fillRect(b.x - 5, top.y, 10, DEMO.postPx);
    g.fillStyle = '#2a2c30'; g.beginPath(); g.ellipse(top.x, top.y, 14, 8, 0, 0, 7); g.fill();

    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(W - 330, H - 50, 320, 40);
    g.fillStyle = '#fff'; g.font = '15px system-ui, sans-serif';
    g.fillText('SYNTHETIC DEMO · side-on view', W - 318, H - 24);

    const shadowBearing = (sun.azimuth + 180) % 360;
    return { dataUrl: c.toDataURL('image/png'), config: { ...DEMO, top, shadowBearing }, sun };
  }

  root.Demo = { makeDemo, DEMO };
})(this);
