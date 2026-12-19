/*
 * Map view: MapLibre GL rendering OpenStreetMap vector tiles (Protomaps basemap)
 * from local .pmtiles files. No tile servers, no API keys: everything is read from
 * data/tiles/ by the bundled local server (tools/serve.js).
 *
 *   data/tiles/world.pmtiles   whole world, zoom 0-8
 *   data/tiles/areas.json      optional street-level areas added with tools/add-area.js
 *
 * GeoNames places (data/places.js) power search and the "near ..." hints.
 * Exposes the same small API the app uses: clear / polygon / polyline / marker /
 * label / render / setView / flyTo / fitBounds / getZoom / nearest / search / on.
 */
(function (root) {
  'use strict';

  // GeoNames place index, filled by data/places.js
  const store = { placesRaw: null, listeners: [], places(admins, str) { this.placesRaw = { admins, str }; this.listeners.forEach((f) => f()); } };
  root.ShadowMapData = store;

  const loaded = new Map();
  function loadScript(src) {
    if (!loaded.has(src)) loaded.set(src, new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.async = true; s.onload = res; s.onerror = () => rej(new Error('missing ' + src));
      document.head.appendChild(s);
    }));
    return loaded.get(src);
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, ' ').trim();
  function haversine(a, b, c, d) {
    const R = Math.PI / 180, x = Math.sin((c - a) * R / 2) ** 2 + Math.cos(a * R) * Math.cos(c * R) * Math.sin((d - b) * R / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(x));
  }

  // ------------------------------------------------------------------ places (search / nearest)
  function placeIndex(dataRoot) {
    const P = { n: 0, full: false };
    function ingest() {
      const { admins, str } = store.placesRaw, lines = str.split('\n'), n = lines.length;
      const name = new Array(n), cc = new Array(n), lat = new Float32Array(n), lon = new Float32Array(n), pop = new Float64Array(n), ai = new Int32Array(n);
      const grid = new Map();
      for (let i = 0; i < n; i++) {
        const f = lines[i].split('|');
        name[i] = f[0]; lat[i] = f[1] / 1e4; lon[i] = f[2] / 1e4; pop[i] = +f[3]; cc[i] = f[4]; ai[i] = +f[5];
        const k = (Math.floor(lat[i]) + 90) * 360 + (Math.floor(lon[i]) + 180);
        let b = grid.get(k); if (!b) grid.set(k, (b = [])); b.push(i);
      }
      Object.assign(P, { n, name, cc, lat, lon, pop, ai, admins, grid, full: true, norm: null });
    }
    const ensure = () => P.full ? Promise.resolve() : loadScript(dataRoot + '/places.js').then(() => { if (!P.full) ingest(); });
    const info = (i) => ({ name: P.name[i], lat: P.lat[i], lon: P.lon[i], pop: P.pop[i], cc: P.cc[i], admin: P.admins[P.ai[i]] || '' });
    function search(q, limit = 8) {
      const nq = norm(q);
      if (!nq || !P.full) return [];
      if (!P.norm) P.norm = P.name.map(norm);
      const exact = [], pre = [], word = [], sub = [];
      for (let i = 0; i < P.n; i++) {
        const s = P.norm[i];
        if (s === nq) exact.push(i);
        else if (s.startsWith(nq)) pre.length < 400 && pre.push(i);
        else if (s.includes(' ' + nq)) word.length < 200 && word.push(i);
        else if (nq.length >= 4 && s.includes(nq)) sub.length < 100 && sub.push(i);
        if (exact.length >= limit) break;
      }
      return exact.concat(pre, word, sub).slice(0, limit).map(info);
    }
    function nearest(lat, lon, minPop = 0) {
      if (!P.full) return null;
      let best = null, bd = Infinity;
      const la0 = Math.floor(lat), lo0 = Math.floor(lon);
      for (let r = 0; r <= 6; r++) {
        for (let la = la0 - r; la <= la0 + r; la++) for (let lo = lo0 - r; lo <= lo0 + r; lo++) {
          if (Math.max(Math.abs(la - la0), Math.abs(lo - lo0)) !== r) continue;
          const b = P.grid.get((la + 90) * 360 + ((((lo + 180) % 360) + 360) % 360));
          if (!b) continue;
          for (const i of b) { if (P.pop[i] < minPop) break; const d = haversine(lat, lon, P.lat[i], P.lon[i]); if (d < bd) { bd = d; best = i; } }
        }
        if (best != null && bd < r * 111 * Math.cos(lat * Math.PI / 180)) break;
      }
      return best == null ? null : Object.assign(info(best), { km: bd });
    }
    return { ensure, search, nearest };
  }

  // ------------------------------------------------------------------ style
  // Quieter label sizes than the stock Protomaps style (capitals were shouting at low zoom).
  function tuneLayers(layers) {
    for (const l of layers) {
      if (l.id.startsWith('places_locality')) {
        l.layout['text-size'] = ['interpolate', ['linear'], ['zoom'],
          2, ['case', ['>=', ['get', 'population_rank'], 13], 10, 8.5],
          5, ['case', ['>=', ['get', 'population_rank'], 13], 11.5, ['>=', ['get', 'population_rank'], 11], 10.5, 9.5],
          8, ['case', ['>=', ['get', 'population_rank'], 11], 13, ['>=', ['get', 'population_rank'], 9], 11.5, 10.5],
          12, ['case', ['>=', ['get', 'population_rank'], 9], 15, 12.5],
          16, ['case', ['>=', ['get', 'population_rank'], 8], 17, 14]];
      } else if (l.id.startsWith('places_country')) {
        l.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 2, 9.5, 5, 11.5, 8, 13];
        l.layout['text-letter-spacing'] = 0.08;
      } else if (l.id.startsWith('places_region')) {
        l.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 3, 9.5, 7, 12];
      }
    }
    return layers;
  }

  function create(el, opts = {}) {
    const dataRoot = (opts.dataRoot || 'data').replace(/\/$/, '');
    const places = placeIndex(dataRoot);
    const handlers = { click: [], place: [] };
    let items = [], ready = false, pinMarker = null, sunMarkers = [];

    el.classList.add('mv');
    const tip = add('mv-tip'); tip.hidden = true;
    const ui = add('mv-ui');
    ui.innerHTML = `<div class="mv-search">
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="M13 13l4 4"/></svg>
        <input type="search" placeholder="Search places" spellcheck="false" autocomplete="off" aria-label="Search places">
        <div class="mv-results" hidden></div></div>`;
    const coord = add('mv-coord');
    function add(cls) { const d = document.createElement('div'); d.className = cls; el.appendChild(d); return d; }

    // The tiles are read with HTTP range requests, which browsers refuse on file://.
    if (location.protocol === 'file:') {
      const n = add('mv-offline');
      n.innerHTML = `<b>The map needs the local server</b><span>Double-click <code>start.cmd</code> (or run <code>node tools/serve.js</code>) and open the address it prints. Nothing leaves your machine.</span>`;
      return stub();
    }

    const protocol = new pmtiles.Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);
    const base = new URL('.', location.href).href;
    const flavor = basemaps.namedFlavor('dark');
    const style = {
      version: 8,
      glyphs: base + 'vendor/fonts/{fontstack}/{range}.pbf',
      sprite: base + 'vendor/sprites/dark',
      sources: { world: { type: 'vector', url: `pmtiles://${base}${dataRoot}/tiles/world.pmtiles`, attribution: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a> · Protomaps · GeoNames' } },
      layers: tuneLayers(basemaps.layers('world', flavor, { lang: 'en' })),
    };
    const map = new maplibregl.Map({
      container: el, style, center: [0, 25], zoom: 1.6, maxZoom: 16, minZoom: 0.5,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false,
      fadeDuration: 150,
    });
    map.touchZoomRotate.disableRotation();
    map.on('error', (e) => console.warn('map:', e.error && e.error.message));
    map.on('styleimagemissing', (e) => { if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) }); });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 110 }), 'bottom-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    // ---- street-level areas listed in data/tiles/areas.json
    fetch(`${dataRoot}/tiles/areas.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []).then((areas) => {
      const go = () => {
        const firstSym = map.getStyle().layers.find((l) => l.type === 'symbol').id;
        areas.forEach((a, i) => {
          const sid = 'area' + i;
          map.addSource(sid, { type: 'vector', url: `pmtiles://${base}${dataRoot}/tiles/${a.file}` });
          const ls = tuneLayers(basemaps.layers(sid, flavor, { lang: 'en' })).filter((l) => l.type !== 'background');
          for (const l of ls) {
            l.id += '@' + sid;
            // geometry goes under every label; labels go on top so they win label collisions
            if (l.type === 'symbol') map.addLayer(l); else map.addLayer(l, firstSym);
          }
        });
        moveOverlaysUp();
      };
      if (map.isStyleLoaded()) go(); else map.once('load', go);
    });

    // ---- analysis overlays
    const empty = { type: 'FeatureCollection', features: [] };
    function moveOverlaysUp() {
      if (!ready) return;
      const firstSym = map.getStyle().layers.find((l) => l.type === 'symbol' && !l.id.startsWith('ov-')).id;
      for (const id of ['ov-fill', 'ov-fill-line', 'ov-line-halo', 'ov-line', 'ov-line-d1', 'ov-line-d2']) map.moveLayer(id, firstSym);
      for (const id of ['ov-pt', 'ov-pt-label', 'ov-label']) map.moveLayer(id);
    }
    map.on('load', () => {
      for (const s of ['ov-polys', 'ov-lines', 'ov-pts', 'ov-labels']) map.addSource(s, { type: 'geojson', data: empty });
      map.addLayer({ id: 'ov-fill', type: 'fill', source: 'ov-polys', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['get', 'fo'] } });
      map.addLayer({ id: 'ov-fill-line', type: 'line', source: 'ov-polys', filter: ['>', ['get', 'w'], 0], paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'w'] } });
      const lineBase = { type: 'line', source: 'ov-lines', layout: { 'line-join': 'round', 'line-cap': 'round' } };
      map.addLayer({ ...lineBase, id: 'ov-line-halo', filter: ['==', ['get', 'dash'], 0], paint: { 'line-color': '#000', 'line-opacity': 0.35, 'line-width': ['+', ['get', 'w'], 2.5] } });
      map.addLayer({ ...lineBase, id: 'ov-line', filter: ['==', ['get', 'dash'], 0], paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'w'], 'line-opacity': ['get', 'op'] } });
      map.addLayer({ ...lineBase, id: 'ov-line-d1', filter: ['==', ['get', 'dash'], 1], layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'w'], 'line-opacity': ['get', 'op'], 'line-dasharray': [4, 4] } });
      map.addLayer({ ...lineBase, id: 'ov-line-d2', filter: ['==', ['get', 'dash'], 2], layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'w'], 'line-opacity': ['get', 'op'], 'line-dasharray': [1, 4] } });
      map.addLayer({ id: 'ov-pt', type: 'circle', source: 'ov-pts', paint: {
        'circle-radius': ['get', 'r'], 'circle-color': ['get', 'fill'], 'circle-stroke-color': ['get', 'stroke'], 'circle-stroke-width': ['get', 'sw'] } });
      map.addLayer({ id: 'ov-pt-label', type: 'symbol', source: 'ov-pts', filter: ['has', 'label'], layout: {
        'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 11, 'text-offset': [0.8, 0], 'text-anchor': 'left', 'text-allow-overlap': true },
        paint: { 'text-color': '#f4f4f5', 'text-halo-color': '#000', 'text-halo-width': 1.4 } });
      map.addLayer({ id: 'ov-label', type: 'symbol', source: 'ov-labels', layout: {
        'text-field': ['get', 'label'], 'text-font': ['Noto Sans Medium'], 'text-size': 11, 'text-allow-overlap': true },
        paint: { 'text-color': ['get', 'color'], 'text-halo-color': '#000', 'text-halo-width': 1.4 } });
      ready = true;
      moveOverlaysUp();
      push();
    });

    const dashOf = (d) => (!d ? 0 : /^\s*[12]\s/.test(d) ? 2 : 1);
    function push() {
      if (!ready) return;
      const polys = [], lines = [], pts = [], labels = [];
      sunMarkers.forEach((m) => m.remove()); sunMarkers = [];
      for (const it of items) {
        if (it.type === 'polygon') {
          const ring = it.pts.map(([la, lo]) => [lo, la]); ring.push(ring[0]);
          polys.push({ type: 'Feature', properties: { color: it.style.fillColor || it.style.color, fo: it.style.fillOpacity ?? 0.2, w: it.style.weight || 0 }, geometry: { type: 'Polygon', coordinates: [ring] } });
        } else if (it.type === 'line') {
          lines.push({ type: 'Feature', properties: { color: it.style.color, w: it.style.weight || 2, op: it.style.opacity ?? 1, dash: dashOf(it.style.dashArray), tip: it.tip || '' }, geometry: { type: 'LineString', coordinates: it.pts.map(([la, lo]) => [lo, la]) } });
        } else if (it.type === 'marker' && it.text) {
          const d = document.createElement('div'); d.className = 'mv-sun'; d.title = (it.tip || '').replace(/<[^>]+>/g, ' ');
          sunMarkers.push(new maplibregl.Marker({ element: d }).setLngLat([it.lon, it.lat]).addTo(map));
        } else if (it.type === 'marker') {
          const p = { r: it.radius || 6, fill: it.fill || '#f43f5e', stroke: it.stroke || '#fff', sw: it.weight || 0, tip: it.tip || '' };
          if (it.permanent && it.label) p.label = it.label;
          pts.push({ type: 'Feature', properties: p, geometry: { type: 'Point', coordinates: [it.lon, it.lat] } });
        } else if (it.type === 'label') {
          labels.push({ type: 'Feature', properties: { label: it.label, color: it.color || '#e5e7eb' }, geometry: { type: 'Point', coordinates: [it.lon, it.lat] } });
        }
      }
      map.getSource('ov-polys').setData({ type: 'FeatureCollection', features: polys });
      map.getSource('ov-lines').setData({ type: 'FeatureCollection', features: lines });
      map.getSource('ov-pts').setData({ type: 'FeatureCollection', features: pts });
      map.getSource('ov-labels').setData({ type: 'FeatureCollection', features: labels });
    }

    // ---- hover tooltips, coordinates, clicks
    map.on('mousemove', (e) => {
      coord.textContent = `${e.lngLat.lat.toFixed(5)}, ${e.lngLat.wrap().lng.toFixed(5)}`;
      if (!ready) return;
      const f = map.queryRenderedFeatures([[e.point.x - 4, e.point.y - 4], [e.point.x + 4, e.point.y + 4]], { layers: ['ov-pt', 'ov-line', 'ov-line-d1', 'ov-line-d2'] }).find((x) => x.properties.tip);
      tip.hidden = !f;
      if (f) { tip.innerHTML = f.properties.tip; tip.style.left = Math.min(e.point.x + 14, el.clientWidth - 230) + 'px'; tip.style.top = e.point.y + 14 + 'px'; }
    });
    map.getCanvas().addEventListener('mouseleave', () => { tip.hidden = true; coord.textContent = ''; });
    map.on('click', (e) => { const ll = e.lngLat.wrap(); handlers.click.forEach((f) => f({ lat: ll.lat, lon: ll.lng })); });

    // ---- search box
    const sInput = ui.querySelector('input'), sRes = ui.querySelector('.mv-results');
    let sel = 0, results = [], sTimer = 0;
    const fmtPop = (p) => p >= 1e6 ? (p / 1e6).toFixed(1) + 'M' : p >= 1e3 ? Math.round(p / 1e3) + 'k' : String(p);
    function showResults() {
      const q = sInput.value.trim();
      if (!results.length) { sRes.innerHTML = q ? '<div class="mv-empty">No matches</div>' : ''; sRes.hidden = !q; return; }
      sRes.innerHTML = results.map((p, i) => `<button type="button" class="mv-r${i === sel ? ' sel' : ''}" data-i="${i}">
        <span>${esc(p.name)}<small>${esc([p.admin, p.cc].filter(Boolean).join(', '))}</small></span><em>${fmtPop(p.pop)}</em></button>`).join('');
      sRes.hidden = false;
    }
    function choose(p) {
      sRes.hidden = true; sInput.blur();
      if (pinMarker) pinMarker.remove();
      const d = document.createElement('div'); d.className = 'mv-pin';
      pinMarker = new maplibregl.Marker({ element: d, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
      map.flyTo({ center: [p.lon, p.lat], zoom: p.pop > 1e6 ? 10 : p.pop > 1e5 ? 11.5 : 13, speed: 1.6 });
      handlers.place.forEach((f) => f(p));
    }
    sInput.addEventListener('input', () => {
      clearTimeout(sTimer);
      sTimer = setTimeout(() => {
        const q = sInput.value;
        places.ensure().then(() => { if (sInput.value !== q) return; results = places.search(q); sel = 0; showResults(); });
      }, 60);
    });
    sInput.addEventListener('focus', () => { places.ensure(); if (results.length) showResults(); });
    sInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { sel = Math.min(results.length - 1, sel + 1); showResults(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); showResults(); e.preventDefault(); }
      else if (e.key === 'Enter' && results[sel]) choose(results[sel]);
      else if (e.key === 'Escape') { sRes.hidden = true; sInput.blur(); }
      e.stopPropagation();
    });
    sInput.addEventListener('blur', () => setTimeout(() => (sRes.hidden = true), 150));
    sRes.addEventListener('pointerdown', (e) => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); choose(results[+b.dataset.i]); } });

    return {
      clear() { items = []; },
      polygon(pts, style) { items.push({ type: 'polygon', pts, style }); },
      polyline(pts, style, tipText) { items.push({ type: 'line', pts, style, tip: tipText }); },
      marker(lat, lon, o = {}) { items.push({ type: 'marker', lat, lon, ...o }); },
      label(lat, lon, text, color) { items.push({ type: 'label', lat, lon, label: text, color }); },
      render: push,
      getZoom: () => map.getZoom(),
      setView([lat, lon], z) { map.jumpTo({ center: [lon, lat], zoom: z ?? map.getZoom() }); },
      flyTo([lat, lon], z) { map.flyTo({ center: [lon, lat], zoom: z ?? map.getZoom(), speed: 1.6 }); },
      fitBounds(pts, { pad = 0.15, maxZoom = 8 } = {}) {
        if (!pts.length) return;
        const lons = pts.map((p) => ((p[1] + 180) % 360 + 360) % 360 - 180).sort((a, b) => a - b);
        let gap = 360 - (lons[lons.length - 1] - lons[0]), start = lons[0];
        for (let i = 1; i < lons.length; i++) { const d = lons[i] - lons[i - 1]; if (d > gap) { gap = d; start = lons[i]; } }
        const span = Math.max(360 - gap, 0.01), lats = pts.map((p) => p[0]);
        const s = Math.max(-80, Math.min(...lats)), n = Math.min(84, Math.max(...lats));
        const padPx = Math.round(Math.min(el.clientWidth, el.clientHeight) * pad);
        map.fitBounds([[start, s], [start + span, n]], { padding: padPx, maxZoom, duration: 600 });
      },
      nearest: (lat, lon, minPop) => places.nearest(lat, lon, minPop),
      loadPlaces: () => places.ensure(),
      search: (q) => places.search(q),
      on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
      map,
    };

    function stub() {
      const noop = () => {};
      return { clear: noop, polygon: noop, polyline: noop, marker: noop, label: noop, render: noop, getZoom: () => 2, setView: noop, flyTo: noop, fitBounds: noop,
        nearest: (lat, lon, minPop) => places.nearest(lat, lon, minPop), loadPlaces: () => places.ensure(), search: (q) => places.search(q), on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); } };
    }
  }

  root.MapView = { create };
})(this);
