/*
 * app.js — UI controller: image viewer with draggable measurement points,
 * auto shadow detection, known-data inputs, solver, and the map.
 */
(function () {
  'use strict';
  const A = window.Astro, S = window.Solver;
  const $ = (id) => document.getElementById(id);
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;

  // ------------------------------------------------------------------ state
  const state = {
    img: null, imgName: '', prep: null, exif: null,
    pts: { base: null, top: null, tip: null },
    tool: null, sequence: false,
    view: { s: 1, ox: 0, oy: 0 },
    detect: null, maskCanvas: null, tipAuto: false,
    selected: null, drag: null, hover: null, pan: null,
    meas: null, result: null, picking: false,
  };

  const COLORS = { base: '#f43f5e', top: '#f59e0b', tip: '#38bdf8', predicted: '#4ade80', ray: '#fde047' };
  const LABELS = { base: 'B', top: 'T', tip: 'S' };

  // ------------------------------------------------------------------ canvas / viewer
  const viewer = $('viewer'), canvas = $('imgCanvas'), ctx = canvas.getContext('2d');
  let dpr = window.devicePixelRatio || 1;

  function resizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    const r = viewer.getBoundingClientRect();
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    draw();
  }
  new ResizeObserver(resizeCanvas).observe(viewer);

  function fitView() {
    if (!state.img) return;
    const r = viewer.getBoundingClientRect();
    const s = Math.min(r.width / state.img.naturalWidth, r.height / state.img.naturalHeight) * 0.96;
    state.view = { s, ox: (r.width - state.img.naturalWidth * s) / 2, oy: (r.height - state.img.naturalHeight * s) / 2 };
    draw();
  }
  const toScreen = (p) => ({ x: p.x * state.view.s + state.view.ox, y: p.y * state.view.s + state.view.oy });
  const toImage = (x, y) => ({ x: (x - state.view.ox) / state.view.s, y: (y - state.view.oy) / state.view.s });

  function zoomAt(factor, sx, sy) {
    const v = state.view;
    const ns = Math.min(40, Math.max(0.02, v.s * factor));
    const f = ns / v.s;
    v.ox = sx - (sx - v.ox) * f; v.oy = sy - (sy - v.oy) * f; v.s = ns;
    draw();
  }

  // ------------------------------------------------------------------ drawing
  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!state.img) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const v = state.view;
    ctx.imageSmoothingEnabled = v.s < 2;
    ctx.drawImage(state.img, v.ox, v.oy, state.img.naturalWidth * v.s, state.img.naturalHeight * v.s);
    if ($('showMask').checked && state.maskCanvas) {
      ctx.globalAlpha = 0.45;
      ctx.drawImage(state.maskCanvas, v.ox, v.oy, state.img.naturalWidth * v.s, state.img.naturalHeight * v.s);
      ctx.globalAlpha = 1;
    }
    drawOverlay(ctx, toScreen, 1);
    drawLoupe();
  }

  /** Overlay drawn through a mapping fn (screen or export), with a size multiplier k. */
  function drawOverlay(g, map, k) {
    const P = state.pts, m = state.meas || {};
    const line = (a, b, color, w = 2.5, dash = null) => {
      const A1 = map(a), B1 = map(b);
      g.save();
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(0,0,0,.65)'; g.lineWidth = (w + 2.5) * k;
      if (dash) g.setLineDash(dash.map((d) => d * k));
      g.beginPath(); g.moveTo(A1.x, A1.y); g.lineTo(B1.x, B1.y); g.stroke();
      g.strokeStyle = color; g.lineWidth = w * k;
      g.beginPath(); g.moveTo(A1.x, A1.y); g.lineTo(B1.x, B1.y); g.stroke();
      g.restore();
    };
    const label = (p, text, color, dx = 10, dy = -10) => {
      const q = map(p);
      g.save();
      g.font = `600 ${12 * k}px system-ui, sans-serif`;
      const w = g.measureText(text).width;
      g.fillStyle = 'rgba(10,12,15,.8)';
      g.fillRect(q.x + dx * k - 4 * k, q.y + dy * k - 12 * k, w + 8 * k, 17 * k);
      g.fillStyle = color; g.fillText(text, q.x + dx * k, q.y + dy * k);
      g.restore();
    };
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

    // predicted shadow (verification mode)
    if (state.result && state.result.predicted && P.base) {
      const pr = predictedTip();
      if (pr) {
        line(P.base, pr, COLORS.predicted, 2, [6, 5]);
        label(pr, `expected (${state.result.predicted.elev.toFixed(1)}°)`, COLORS.predicted, 10, 16);
      }
    }
    // object, shadow, sun ray
    if (P.base && P.top) {
      line(P.base, P.top, COLORS.top, 3);
      label(mid(P.base, P.top), `object ${dist(P.base, P.top).toFixed(0)} px`, COLORS.top);
    }
    if (P.base && P.tip) {
      line(P.base, P.tip, COLORS.tip, 3);
      label(mid(P.base, P.tip), `shadow ${dist(P.base, P.tip).toFixed(0)} px`, COLORS.tip, 10, 18);
    }
    if (P.top && P.tip) {
      line(P.tip, P.top, COLORS.ray, 1.5, [5, 5]);
      if (m.elev != null) {
        // angle arc at tip between shadow (tip→base) and sun ray (tip→top)
        const t = map(P.tip), b = map(P.base), tp = map(P.top);
        const a1 = Math.atan2(b.y - t.y, b.x - t.x), a2 = Math.atan2(tp.y - t.y, tp.x - t.x);
        let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        g.save(); g.strokeStyle = COLORS.ray; g.lineWidth = 2 * k;
        g.beginPath(); g.arc(t.x, t.y, 34 * k, a1, a1 + d, d < 0); g.stroke(); g.restore();
        const am = a1 + d / 2;
        const lp = { x: t.x + Math.cos(am) * 48 * k, y: t.y + Math.sin(am) * 48 * k };
        label(map === toScreen ? toImage(lp.x, lp.y) : lp, `sun ${m.elev.toFixed(1)}°`, COLORS.ray, -20, 4);
      }
    }
    // handles
    for (const key of Object.keys(P)) {
      const p = P[key];
      if (!p) continue;
      const q = map(p);
      const color = COLORS[key.replace(/[AB]$/, '')] || '#fff';
      const r = (state.selected === key || state.hover === key ? 8 : 6) * k;
      g.save();
      g.fillStyle = 'rgba(0,0,0,.5)'; g.beginPath(); g.arc(q.x, q.y, r + 2.5 * k, 0, 7); g.fill();
      g.strokeStyle = color; g.lineWidth = 2.2 * k; g.beginPath(); g.arc(q.x, q.y, r, 0, 7); g.stroke();
      g.fillStyle = color; g.beginPath(); g.arc(q.x, q.y, 1.6 * k, 0, 7); g.fill();
      if (key === 'tip' && state.tipAuto) {
        g.setLineDash([3 * k, 3 * k]); g.beginPath(); g.arc(q.x, q.y, r + 6 * k, 0, 7); g.stroke();
      }
      g.restore();
      if (LABELS[key]) label(p, LABELS[key] + (key === 'tip' && state.tipAuto ? ' (auto)' : ''), color, 11, -11);
    }
  }

  function drawLoupe() {
    const key = state.drag ? state.drag.key : null;
    let p = key ? state.pts[key] : null;
    if (!p && state.tool && state.cursor) p = state.cursor;
    if (!p) return;
    const r = viewer.getBoundingClientRect();
    const size = 150, zoom = Math.max(4 * state.view.s, 2), x0 = r.width - size - 12, y0 = 12;
    const src = size / zoom;
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y0, size, size); ctx.clip();
    ctx.fillStyle = '#000'; ctx.fillRect(x0, y0, size, size);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(state.img, p.x - src / 2, p.y - src / 2, src, src, x0, y0, size, size);
    ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x0 + size / 2, y0); ctx.lineTo(x0 + size / 2, y0 + size);
    ctx.moveTo(x0, y0 + size / 2); ctx.lineTo(x0 + size, y0 + size / 2); ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = '#14b8a6'; ctx.lineWidth = 2; ctx.strokeRect(x0, y0, size, size);
  }

  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  // ------------------------------------------------------------------ geometry helpers
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const num = (id) => { const v = $(id).value; return v === '' ? null : +v; };

  // ------------------------------------------------------------------ measurement
  function measure() {
    const P = state.pts, m = { elev: null, az: null, notes: [] };
    const elevOv = num('elevOverride');
    const Lpx = P.base && P.tip ? dist(P.base, P.tip) : null;

    const Hpx = P.base && P.top ? dist(P.base, P.top) : null;
    const rh = num('realH'), rl = num('realL');
    m.Hpx = Hpx; m.Lpx = Lpx;
    if (elevOv != null) { m.elev = elevOv; m.elevSrc = 'manual override'; }
    else if (rh && rl) { m.elev = Math.atan2(rh, rl) * R2D; m.elevSrc = 'real lengths'; }
    else if (Hpx && Lpx) {
      m.ratio = Lpx / Hpx;
      m.rawElev = Math.atan2(Hpx, Lpx) * R2D;
      m.elev = m.rawElev; m.elevSrc = 'pixel ratio';
    }

    const src = $('azSource').value;
    if (src === 'manual') {
      const sb = num('shadowBearing');
      if (sb != null) { m.shadowBearing = A.norm360(sb); m.az = A.norm360(sb + 180); }
    }
    m.elevErr = num('elevErr') || 1.5;
    m.azErr = num('azErr') || 5;
    state.meas = m;
    return m;
  }

  function predictedTip() {
    // expected shadow length along the measured shadow direction
    const P = state.pts, pr = state.result.predicted, m = state.meas || {};
    if (!P.base || !P.top || !P.tip || pr.elev <= 0) return null;
    const len = dist(P.base, P.top) / Math.tan(pr.elev * D2R);
    const d = dist(P.base, P.tip) || 1;
    return { x: P.base.x + (P.tip.x - P.base.x) / d * len, y: P.base.y + (P.tip.y - P.base.y) / d * len };
  }

  function renderReadout(m) {
    const rows = [];
    const add = (k, v, key) => rows.push(`<dt class="${key ? 'key' : ''}">${k}</dt><dd class="${key ? 'key' : ''}">${v}</dd>`);
    if (m.elev != null) add('Sun elevation', `${m.elev.toFixed(2)}° <small>±${m.elevErr}</small>`, true);
    if (m.az != null) add('Sun azimuth', `${m.az.toFixed(1)}° <small>±${m.azErr}</small>`, true);
    if (m.elevSrc) add('Source', m.elevSrc);
    if (m.Hpx) add('Object', m.Hpx.toFixed(1) + ' px');
    if (m.Lpx) add('Shadow', m.Lpx.toFixed(1) + ' px');
    if (m.ratio) add('Shadow / height', m.ratio.toFixed(3));
    if (m.shadowBearing != null) add('Shadow bearing', m.shadowBearing.toFixed(1) + '°');
    $('readout').innerHTML = rows.join('') + m.notes.map((n) => `<div class="note">${esc(n)}</div>`).join('');
  }

  // ------------------------------------------------------------------ known data
  function known() {
    const k = {
      hasDate: $('kDate').checked && !!$('date').value,
      hasTime: $('kTime').checked && !!$('time').value,
      hasLoc: $('kLoc').checked && num('lat') != null && num('lon') != null,
      dateStr: $('date').value, timeStr: $('time').value,
      tzHours: num('tz') || 0, timeErrMin: num('timeErr') || 0,
      lat: num('lat'), lon: num('lon'),
      year: num('year') || new Date().getFullYear(),
    };
    $('yearRow').style.display = k.hasLoc && !k.hasDate ? '' : 'none';
    return k;
  }

  // ------------------------------------------------------------------ recompute
  let pending = 0;
  function recompute() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const m = measure();
      renderReadout(m);
      const k = known();
      state.known = k;
      state.result = S.solve(m, k);
      renderResults(state.result, k);
      renderMap(state.result);
      updateToolButtons();
      draw();
    });
  }

  // ------------------------------------------------------------------ results panel
  let nearPending = false;
  function renderResults(r, k) {
    const el = $('results');
    let h = r.messages.map((x) => `<div class="msg ${x.level}">${esc(x.text)}</div>`).join('');

    r.candidates.forEach((c, i) => {
      const nr = map.nearest(c.lat, c.lon), big = map.nearest(c.lat, c.lon, 100000);
      const nearTxt = (p) => `${esc(p.name)}, ${esc(p.cc)} · ${p.km < 1 ? '<1' : p.km.toFixed(0)} km`;
      let near = '';
      if (nr) near = `<span class="near">near ${nearTxt(nr)}${big && big.name !== nr.name ? ` · ${nearTxt(big)}` : ''}</span>`;
      else if (!nearPending) { nearPending = true; map.loadPlaces().then(() => { nearPending = false; if (state.result === r) renderResults(r, k); }); }
      h += `<div class="cand"><div class="ci"><span class="cl">${esc(c.label)}</span><b>${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}</b>${near}</div>
        <div class="acts"><button class="btn small" data-zoom="${i}" title="Zoom the map here">Show</button>
        <button class="btn small" data-use="${i}" title="Use as known location">Use</button></div></div>`;
    });

    if (r.times.length) {
      h += `<table class="res"><tr><th>Time (${esc(r.times[0].tz)})</th><th>UTC</th><th>Fits within ±tol</th><th>Sun el / az</th></tr>`;
      for (const t of r.times) {
        h += `<tr class="${t.cost <= 1 ? 'good' : ''}"><td>${t.local}${t.cost > 1 ? ' ~' : ''}</td><td>${t.utc}</td><td>${t.cost <= 1 ? t.window : `off by ${t.cost.toFixed(1)}×`}</td><td>${t.elev.toFixed(1)}° / ${t.az.toFixed(0)}°</td></tr>`;
      }
      h += '</table>';
    }

    if (r.dateRuns && r.dateRuns.length) {
      h += `<canvas class="chart" id="dateChart"></canvas>`;
      h += `<table class="res"><tr><th>Dates</th><th>Local time</th><th>Best match</th></tr>`;
      const fm = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(Math.round(x % 60)).padStart(2, '0')}`;
      for (const d of r.dateRuns.slice(0, 12)) {
        h += `<tr><td>${d.from === d.to ? d.from : `${d.from.slice(5)} → ${d.to.slice(5)}`}</td><td>${fm(d.tmin)}${d.tmax - d.tmin > 1 ? '–' + fm(d.tmax) : ''}</td><td>${d.best}</td></tr>`;
      }
      if (r.dateRuns.length > 12) h += `<tr><td colspan="3" class="muted">… ${r.dateRuns.length - 12} more runs</td></tr>`;
      h += '</table>';
    }
    if (!h) h = '<p class="hint">Nothing measured yet.</p>';
    el.innerHTML = h;

    el.querySelectorAll('[data-zoom]').forEach((b) => b.onclick = () => { const c = r.candidates[+b.dataset.zoom]; map.flyTo([c.lat, c.lon], 11); });
    el.querySelectorAll('[data-use]').forEach((b) => b.onclick = () => {
      const c = r.candidates[+b.dataset.use];
      $('lat').value = c.lat.toFixed(5); $('lon').value = c.lon.toFixed(5); $('kLoc').checked = true; syncKnown(); recompute();
    });
    if (r.chart) drawDateChart($('dateChart'), r.chart);
  }

  function drawDateChart(cv, chart) {
    if (!cv) return;
    const w = cv.clientWidth, h = cv.clientHeight, d = window.devicePixelRatio || 1;
    cv.width = w * d; cv.height = h * d;
    const g = cv.getContext('2d'); g.scale(d, d);
    const L = 34, R = 8, T = 10, B = 20;
    const days = chart.points.length ? 366 : 365;
    const X = (doy) => L + (doy / days) * (w - L - R);
    const Y = (min) => T + (min / 1440) * (h - T - B);
    g.strokeStyle = '#2a333d'; g.fillStyle = '#8b97a3'; g.font = '10px system-ui'; g.lineWidth = 1;
    for (let hr = 0; hr <= 24; hr += 6) {
      g.beginPath(); g.moveTo(L, Y(hr * 60)); g.lineTo(w - R, Y(hr * 60)); g.stroke();
      g.fillText(`${String(hr).padStart(2, '0')}h`, 4, Y(hr * 60) + 3);
    }
    const months = 'JFMAMJJASOND';
    for (let mo = 0; mo < 12; mo++) {
      const doy = (Date.UTC(chart.year, mo, 1) - Date.UTC(chart.year, 0, 1)) / 86400000;
      g.beginPath(); g.moveTo(X(doy), T); g.lineTo(X(doy), h - B); g.stroke();
      g.fillText(months[mo], X(doy) + 3, h - 6);
    }
    for (const p of chart.points) {
      const a = Math.max(0.25, 1 - p.cost);
      g.fillStyle = `rgba(20,184,166,${a})`;
      g.fillRect(X(p.doy) - 1, Y(p.min) - 1.5, 2.5, 3);
    }
  }

  // ------------------------------------------------------------------ map (offline, bundled outlines)
  const map = MapView.create($('map'));
  let lastFitKey = '';

  const lineStyles = {
    circle: { color: '#f43f5e', weight: 2.5 },
    'circle-err': { color: '#f43f5e', weight: 1.5, dashArray: '6 6', opacity: 0.8 },
    'circle-faint': { color: '#fb7185', weight: 1.2, opacity: 0.5, dashArray: '2 5' },
    track: { color: '#facc15', weight: 3 },
  };

  function renderMap(r) {
    map.clear();
    const legend = [];
    for (const pg of r.polygons) {
      const main = pg.style === 'region';
      map.polygon(pg.pts, { color: '#f43f5e', weight: main ? 1.5 : 0, fillColor: '#f43f5e', fillOpacity: main ? 0.22 : 0.1 });
    }
    if (r.polygons.length) legend.push('<i style="background:#f43f5e;opacity:.5;height:9px"></i>Uncertainty region');
    const seen = new Set();
    for (const ln of r.lines) {
      let st = lineStyles[ln.style];
      if (ln.style === 'hour-circle') st = { color: `hsl(${ln.hue},85%,60%)`, weight: 1.8 };
      map.polyline(ln.pts, st, ln.label ? esc(ln.label) : null);
      if (ln.style === 'hour-circle') map.label(ln.pts[0][0], ln.pts[0][1], ln.label.split(' ')[0], st.color);
      if (!seen.has(ln.style)) {
        seen.add(ln.style);
        const txt = { circle: 'Circle / line of position', 'circle-err': 'Elevation tolerance', 'circle-faint': 'Time-uncertainty edges', track: 'Location vs time of day', 'hour-circle': 'Position circles every 2 h' }[ln.style];
        legend.push(`<i style="background:${ln.style === 'hour-circle' ? 'linear-gradient(90deg,hsl(0,85%,60%),hsl(150,85%,60%),hsl(300,85%,60%))' : st.color}"></i>${txt}`);
      }
    }
    for (const mk of r.markers) {
      const tip = `${esc(mk.label)}<br><code>${mk.lat.toFixed(5)}, ${mk.lon.toFixed(5)}</code>`;
      if (mk.kind === 'sun') {
        continue;
      } else if (mk.kind === 'hour') {
        map.marker(mk.lat, mk.lon, { radius: 4, weight: 1, stroke: '#111', fill: '#facc15', label: mk.label.split(' ')[0], permanent: true, tip });
      } else if (mk.kind === 'fix') {
        map.marker(mk.lat, mk.lon, { radius: 8, weight: 2.5, fill: '#f43f5e', tip });
        legend.push('<i style="background:#f43f5e;width:10px;height:10px;border-radius:50%;border:2px solid #fff"></i>Best location fix');
      } else {
        map.marker(mk.lat, mk.lon, { radius: 7, weight: 2.5, fill: '#14b8a6', tip });
        legend.push('<i style="background:#14b8a6;width:10px;height:10px;border-radius:50%;border:2px solid #fff"></i>Known location');
      }
    }
    $('mapLegend').innerHTML = legend.join('<br>');

    // only refit when the kind of answer or the inputs change materially
    const key = r.mode + '|' + r.fit.length + '|' + (r.candidates[0] ? r.candidates[0].lat.toFixed(1) + r.candidates[0].lon.toFixed(1) : '') + '|' + (state.known && state.known.hasLoc ? state.known.lat + ',' + state.known.lon : '');
    if (r.fit.length && key !== lastFitKey) {
      lastFitKey = key;
      if (r.mode === 'verify' || r.mode === 'times' || r.mode === 'dates') map.setView(r.fit[0], Math.max(map.getZoom(), 6));
      else map.fitBounds(r.fit, { pad: 0.15, maxZoom: 8 });
    }
    map.render();
  }

  map.on('click', (ll) => {
    if (!state.picking) return;
    $('lat').value = ll.lat.toFixed(5); $('lon').value = ll.lon.toFixed(5);
    $('kLoc').checked = true;
    setPicking(false); syncKnown(); recompute();
  });
  function setPicking(on) {
    state.picking = on;
    $('pickBtn').classList.toggle('on', on);
    $('map').classList.toggle('picking', on);
    $('pickBtn').textContent = on ? 'click the map…' : 'pick';
  }
  $('pickBtn').onclick = () => setPicking(!state.picking);

  // ------------------------------------------------------------------ tools & interaction
  const toolHints = {
    base: 'Click the base of the object — exactly where it meets the ground / its shadow begins.',
    top: 'Click the top of the object (the point that casts the shadow tip).',
    tip: 'Click the tip of the shadow (the shadow of the object’s top).',
  };

  function setTool(t, sequence = false) {
    state.tool = t; state.sequence = sequence;
    document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('on', !!t && t.startsWith(b.dataset.tool)));
    $('toolHint').textContent = t ? toolHints[t] + '  (Esc to cancel)' : defaultHint();
    canvas.style.cursor = t ? 'crosshair' : 'default';
    draw();
  }
  function defaultHint() {
    if (!state.img) return 'Open an image first.';
    if (!state.pts.base) return 'Click “Place points”, then click the object’s base.';
    return 'Drag any point to adjust. Arrow keys nudge the selected point (Shift = 10 px). Scroll to zoom, drag empty space to pan.';
  }
  function updateToolButtons() {
    document.querySelectorAll('.tool').forEach((b) => {
      const t = b.dataset.tool;
      const set = state.pts[t];
      b.classList.toggle('set', !!set);
    });
    $('autoBtn').disabled = !state.img || !state.pts.base;
    $('exportBtn').disabled = !state.img;
  }

  document.querySelectorAll('.tool').forEach((b) => b.onclick = () => {
    if (!state.img) return;
    const t = b.dataset.tool;
    setTool(t);
  });
  $('startBtn').onclick = () => {
    if (!state.img) { $('fileInput').click(); return; }
    setTool('base', true);
  };

  function placeAt(p) {
    const t = state.tool;
    state.pts[t] = p; state.selected = t;
    if (t === 'tip') state.tipAuto = false;
    let next = null;
    if (state.sequence && t === 'base') next = 'top';
    if (state.sequence && t === 'top') next = runDetect() ? null : 'tip';
    setTool(next, state.sequence && !!next);
    recompute();
  }

  function hitTest(sx, sy) {
    let best = null, bd = 14;
    for (const [k, p] of Object.entries(state.pts)) {
      if (!p) continue;
      const q = toScreen(p), d = Math.hypot(q.x - sx, q.y - sy);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  const evPos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  canvas.addEventListener('pointerdown', (e) => {
    if (!state.img) return;
    canvas.setPointerCapture(e.pointerId);
    const s = evPos(e);
    if (state.tool && e.button === 0) { placeAt(toImage(s.x, s.y)); return; }
    const hit = e.button === 0 ? hitTest(s.x, s.y) : null;
    if (hit) {
      state.selected = hit; state.drag = { key: hit };
      if (hit === 'tip') state.tipAuto = false;
      draw(); return;
    }
    state.selected = null;
    state.pan = { x: s.x, y: s.y, ox: state.view.ox, oy: state.view.oy };
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!state.img) return;
    const s = evPos(e);
    const ip = toImage(s.x, s.y);
    state.cursor = ip;
    $('hud').textContent = `x ${ip.x.toFixed(1)}  y ${ip.y.toFixed(1)}  ·  ${(state.view.s * 100).toFixed(0)}%`;
    if (state.drag) {
      state.pts[state.drag.key] = ip;
      recompute(); return;
    }
    if (state.pan) {
      state.view.ox = state.pan.ox + s.x - state.pan.x; state.view.oy = state.pan.oy + s.y - state.pan.y;
      draw(); return;
    }
    const h = hitTest(s.x, s.y);
    if (h !== state.hover) { state.hover = h; }
    if (!state.tool) canvas.style.cursor = h ? 'move' : 'grab';
    draw();
  });
  const endPointer = () => {
    const wasDragging = state.drag;
    state.drag = null; state.pan = null;
    canvas.style.cursor = state.tool ? 'crosshair' : 'grab';
    // moving base/top after an auto-detect re-runs the detector
    if (wasDragging && (wasDragging.key === 'base' || wasDragging.key === 'top') && state.tipAuto) runDetect();
    recompute();
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => { state.cursor = null; $('hud').textContent = ''; draw(); });
  canvas.addEventListener('wheel', (e) => {
    if (!state.img) return;
    e.preventDefault();
    const s = evPos(e);
    zoomAt(Math.exp(-e.deltaY * 0.0015), s.x, s.y);
  }, { passive: false });

  $('zoomFit').onclick = fitView;
  $('zoomIn').onclick = () => { const r = viewer.getBoundingClientRect(); zoomAt(1.4, r.width / 2, r.height / 2); };
  $('zoomOut').onclick = () => { const r = viewer.getBoundingClientRect(); zoomAt(1 / 1.4, r.width / 2, r.height / 2); };

  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.key === 'Escape') { setTool(null); setPicking(false); return; }
    const k = state.selected;
    if (k && state.pts[k] && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const p = state.pts[k];
      if (e.key === 'ArrowLeft') p.x -= step; if (e.key === 'ArrowRight') p.x += step;
      if (e.key === 'ArrowUp') p.y -= step; if (e.key === 'ArrowDown') p.y += step;
      if (k === 'tip') state.tipAuto = false;
      recompute();
    }
    if (k && (e.key === 'Delete' || e.key === 'Backspace')) {
      state.pts[k] = null; state.selected = null; recompute();
    }
  });

  // ------------------------------------------------------------------ auto-detect
  function runDetect() {
    if (!state.img || !state.pts.base) return false;
    if (!state.prep) state.prep = ShadowDetect.prepare(state.img);
    const top = state.pts.top;
    const res = ShadowDetect.detect(state.prep, state.pts.base, top, { sensitivity: +$('sens').value });
    state.detect = res;
    buildMaskCanvas(res.mask);
    if (res.tip) {
      state.pts.tip = res.tip; state.tipAuto = true;
      const c = Math.round(res.confidence * 100);
      $('detectInfo').innerHTML = `Auto tip placed (confidence ~${c}%, threshold ${res.threshold.toFixed(0)}). ${c < 45 ? '<b style="color:#fbbf24">Low confidence — check it, adjust sensitivity or drag the tip.</b>' : 'Drag the blue point if it is off.'}`;
      recompute();
      return true;
    }
    $('detectInfo').innerHTML = '<b style="color:#fbbf24">No shadow found from that base.</b> Raise sensitivity, move the base onto where the shadow starts, or place the tip manually.';
    recompute();
    return false;
  }
  function buildMaskCanvas(mask) {
    const c = document.createElement('canvas');
    c.width = mask.w; c.height = mask.h;
    const g = c.getContext('2d'), id = g.createImageData(mask.w, mask.h);
    for (let i = 0; i < mask.data.length; i++) {
      if (mask.data[i]) { id.data[i * 4] = 56; id.data[i * 4 + 1] = 189; id.data[i * 4 + 2] = 248; id.data[i * 4 + 3] = 200; }
    }
    g.putImageData(id, 0, 0);
    state.maskCanvas = c;
  }
  $('autoBtn').onclick = runDetect;
  let sensTimer = 0;
  $('sens').oninput = () => {
    $('sensOut').textContent = $('sens').value;
    clearTimeout(sensTimer);
    sensTimer = setTimeout(() => { if (state.pts.base) runDetect(); }, 120);
  };
  $('showMask').onchange = () => { if ($('showMask').checked && !state.maskCanvas && state.pts.base) runDetect(); draw(); };

  function syncAz() {
    const v = $('azSource').value;
    $('azManualFields').hidden = v !== 'manual';
  }
  $('azSource').onchange = () => { syncAz(); recompute(); };

  function syncKnown() {
    $('date').disabled = !$('kDate').checked;
    $('time').disabled = !$('kTime').checked;
    $('timeErr').disabled = !$('kTime').checked;
    $('lat').disabled = $('lon').disabled = !$('kLoc').checked;
  }
  ['kDate', 'kTime', 'kLoc'].forEach((id) => $(id).addEventListener('change', () => { syncKnown(); recompute(); }));
  // typing a value implies it is known
  [['date', 'kDate'], ['time', 'kTime'], ['lat', 'kLoc'], ['lon', 'kLoc']].forEach(([f, c]) =>
    $(f).addEventListener('input', () => { if ($(f).value) $(c).checked = true; syncKnown(); }));
  document.querySelectorAll('.sidebar input, .sidebar select').forEach((el) => el.addEventListener('input', recompute));

  $('tzUtc').onclick = () => { $('tz').value = 0; recompute(); };
  $('tzLocal').onclick = () => { $('tz').value = -new Date().getTimezoneOffset() / 60; recompute(); };
  $('tzLon').onclick = () => {
    const lon = num('lon');
    if (lon == null) { toast('Enter a longitude first.'); return; }
    $('tz').value = Math.round(lon / 15); recompute();
  };

  // ------------------------------------------------------------------ image loading
  function loadImageFromBlob(blob, name) {
    state.imgName = name || 'image';
    blob.arrayBuffer().then((buf) => {
      try { state.exif = Exif.readExif(buf); } catch (_) { state.exif = null; }
      renderExif();
    });
    const url = URL.createObjectURL(blob);
    loadImageUrl(url);
  }
  function loadImageUrl(url, after) {
    const img = new Image();
    img.onload = () => {
      state.img = img; state.prep = null; state.detect = null; state.maskCanvas = null; state.tipAuto = false;
      for (const k in state.pts) state.pts[k] = null;
      $('dropHint').classList.add('hidden');
      $('detectInfo').textContent = '';
      fitView();
      if (after) after(); else setTool('base', true);
      recompute();
    };
    img.onerror = () => toast('Could not load that image.');
    img.src = url;
  }

  function renderExif() {
    const e = state.exif, box = $('exifBox');
    recompute();
    if (!e || (!e.dateTimeOriginal && !e.gps && !e.gpsTimeUTC)) {
      box.hidden = false;
      box.innerHTML = '<span class="muted">No usable EXIF time/GPS in this image (common for images from social media).</span>';
      return;
    }
    const parts = ['<b>EXIF metadata found</b>'];
    if (e.make || e.model) parts.push(`<div class="muted">${[e.make, e.model].filter(Boolean).join(' ')}</div>`);
    if (e.dateTimeOriginal) parts.push(`<div>Taken: ${e.dateTimeOriginal}${e.offsetTimeOriginal ? ' (' + e.offsetTimeOriginal + ')' : ' (no time zone)'}</div>`);
    if (e.gpsTimeUTC) parts.push(`<div>GPS time: ${e.gpsTimeUTC.toISOString().slice(0, 16).replace('T', ' ')} UTC</div>`);
    if (e.gps) parts.push(`<div>GPS: ${e.gps.lat.toFixed(5)}, ${e.gps.lon.toFixed(5)}</div>`);
    if (e.imgDirection != null) parts.push(`<div>Camera heading: ${e.imgDirection.toFixed(1)}° (${e.imgDirectionRef === 'M' ? 'magnetic' : 'true'})</div>`);
    parts.push('<div class="acts">' +
      (e.dateTimeOriginal || e.gpsTimeUTC ? '<button class="link" id="exifTime">use time</button>' : '') +
      (e.gps ? '<button class="link" id="exifLoc">use location</button>' : '') + '</div>');
    parts.push('<div class="warnline">EXIF can be stripped or forged — use the shadow to verify it, not the other way round.</div>');
    box.hidden = false; box.innerHTML = parts.join('');
    const bt = $('exifTime');
    if (bt) bt.onclick = () => {
      if (e.gpsTimeUTC) {
        const iso = e.gpsTimeUTC.toISOString();
        $('date').value = iso.slice(0, 10); $('time').value = iso.slice(11, 16); $('tz').value = 0;
      } else {
        const [d, t] = e.dateTimeOriginal.split(' ');
        $('date').value = d.replace(/:/g, '-'); $('time').value = (t || '00:00').slice(0, 5);
        if (e.offsetTimeOriginal) {
          const mm = /([+-])(\d\d):?(\d\d)/.exec(e.offsetTimeOriginal);
          if (mm) $('tz').value = (mm[1] === '-' ? -1 : 1) * (+mm[2] + mm[3] / 60);
        }
      }
      $('kDate').checked = $('kTime').checked = true; syncKnown(); recompute();
    };
    const bl = $('exifLoc');
    if (bl) bl.onclick = () => { $('lat').value = e.gps.lat.toFixed(5); $('lon').value = e.gps.lon.toFixed(5); $('kLoc').checked = true; syncKnown(); recompute(); };
  }

  $('fileInput').onchange = (e) => { const f = e.target.files[0]; if (f) loadImageFromBlob(f, f.name); e.target.value = ''; };
  viewer.addEventListener('dragover', (e) => { e.preventDefault(); viewer.classList.add('dragover'); });
  viewer.addEventListener('dragleave', () => viewer.classList.remove('dragover'));
  viewer.addEventListener('drop', (e) => {
    e.preventDefault(); viewer.classList.remove('dragover');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) loadImageFromBlob(f, f.name);
  });
  window.addEventListener('paste', (e) => {
    const it = [...(e.clipboardData || {}).items || []].find((x) => x.type.startsWith('image/'));
    if (it) loadImageFromBlob(it.getAsFile(), 'pasted image');
  });

  // ------------------------------------------------------------------ demo
  $('demoBtn').onclick = () => {
    // test photo: black bollard in the centre of the forecourt, shadow falling to the left
    const base = { x: 681, y: 1465 }, top = { x: 681, y: 1155 }; // shadow-side edge of the bollard: the auto tip sits one radius past the centre-line tip
    state.exif = null; $('exifBox').hidden = false;
    $('exifBox').innerHTML = '<b>Demo photo</b><div class="muted">Hotel forecourt with a black bollard and its shadow. Base and top are placed on the bollard and the shadow tip is auto-detected. Taken in Carcassonne, France on Thu 28 Jul 2022 at 13:34 (UTC+2). Date and time are filled in; tick Known location to verify instead of estimate.</div>';
    loadImageUrl('assets/demo.jpg', () => {
      $('realH').value = ''; $('realL').value = ''; $('elevOverride').value = '';
      // Thu 28 Jul 2022, 13:34 local (CEST, UTC+2), Carcassonne. Location is filled but left unchecked so the solver estimates it.
      $('date').value = '2022-07-28'; $('time').value = '13:34'; $('tz').value = 2; $('timeErr').value = 5;
      $('kDate').checked = $('kTime').checked = true; $('kLoc').checked = false;
      $('lat').value = '43.2130'; $('lon').value = '2.3491';
      syncKnown();
      state.pts.base = base; state.pts.top = top;
      setTool(null);
      runDetect();
    });
  };

  // ------------------------------------------------------------------ export / report
  $('exportBtn').onclick = () => {
    if (!state.img) return;
    const w = state.img.naturalWidth, h = state.img.naturalHeight;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.drawImage(state.img, 0, 0);
    const k = Math.max(1, Math.max(w, h) / 1100);
    drawOverlay(g, (p) => ({ x: p.x, y: p.y }), k);
    // caption
    const lines = reportLines().slice(0, 6);
    g.font = `${13 * k}px system-ui, sans-serif`;
    const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + 16 * k;
    g.fillStyle = 'rgba(10,12,15,.8)'; g.fillRect(8 * k, h - (lines.length * 18 + 14) * k, bw, (lines.length * 18 + 8) * k);
    g.fillStyle = '#fff';
    lines.forEach((l, i) => g.fillText(l, 16 * k, h - (lines.length - i) * 18 * k - 6 * k + 12 * k));
    c.toBlob((b) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = (state.imgName || 'image').replace(/\.[^.]+$/, '') + '-shadow-analysis.png';
      a.click();
    });
  };

  function reportLines() {
    const m = state.meas || {}, r = state.result || { messages: [], candidates: [], times: [] }, k = state.known || {};
    const L = ['ShadowOSINT analysis'];
    if (m.elev != null) L.push(`Sun elevation: ${m.elev.toFixed(2)}° ± ${m.elevErr}° (${m.elevSrc})`);
    if (m.az != null) L.push(`Sun azimuth: ${m.az.toFixed(1)}° ± ${m.azErr}° (shadow bearing ${m.shadowBearing.toFixed(1)}°)`);
    const tz = S.fmtTz(k.tzHours || 0);
    if (k.hasDate) L.push(`Known date: ${k.dateStr}`);
    if (k.hasTime) L.push(`Known time: ${k.timeStr} ${tz}${k.timeErrMin ? ' ± ' + k.timeErrMin + ' min' : ''}`);
    if (k.hasLoc) L.push(`Known location: ${k.lat}, ${k.lon}`);
    r.candidates.forEach((c) => L.push(`${c.label}: ${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`));
    r.times.filter((t) => t.cost <= 1).forEach((t) => L.push(`Matching time: ${t.date} ${t.local} ${t.tz} (window ${t.window})`));
    (r.dateRuns || []).slice(0, 6).forEach((d) => L.push(`Matching dates: ${d.from} → ${d.to}, best ${d.best}`));
    r.messages.forEach((x) => L.push(`[${x.level}] ${x.text}`));
    return L;
  }
  $('reportBtn').onclick = async () => {
    const txt = reportLines().join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Report copied to the clipboard'); }
    catch (_) { prompt('Copy the report:', txt); }
  };

  // ------------------------------------------------------------------ map search -> known location
  map.on('place', (p) => {
    const card = $('placeCard');
    card.innerHTML = `<div class="pc-name">${esc(p.name)}<small>${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}</small></div>
      <button class="btn small" id="pcUse">Set as known location</button><button class="x" id="pcClose" title="Close">×</button>`;
    card.hidden = false;
    $('pcUse').onclick = () => {
      $('lat').value = p.lat.toFixed(5); $('lon').value = p.lon.toFixed(5); $('kLoc').checked = true;
      card.hidden = true; syncKnown(); recompute(); toast(`Known location set to ${p.name}`);
    };
    $('pcClose').onclick = () => (card.hidden = true);
  });

  // ------------------------------------------------------------------ resizable image / map split
  (() => {
    const sp = $('splitter'), stage = $('stage');
    let drag = false;
    sp.addEventListener('pointerdown', (e) => { drag = true; sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); });
    sp.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const r = stage.getBoundingClientRect();
      const f = Math.max(0.18, Math.min(0.85, (e.clientY - r.top) / r.height));
      stage.style.setProperty('--split', (f * 100).toFixed(1) + '%');
    });
    sp.addEventListener('pointerup', () => { drag = false; sp.classList.remove('drag'); });
  })();

  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2200);
  }

  // ------------------------------------------------------------------ init
  const now = new Date();
  $('date').value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  $('time').value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(11, 16);
  $('tz').value = -now.getTimezoneOffset() / 60;
  $('year').value = now.getFullYear();
  syncAz();
  syncKnown();
  setTool(null);
  resizeCanvas();
})();
