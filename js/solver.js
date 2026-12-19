/*
 * solver.js — turns measured sun angles + whatever the user already knows
 * into answers: locations, times of day, or dates.
 *
 *  known date+time          → location (fix point / circle / azimuth line)
 *  known date+time+location → verification (predicted vs measured)
 *  known location+date      → time(s) of day
 *  known location only      → date(s) and times across a year
 *  known date only          → track of possible locations over the day
 */
(function (root) {
  'use strict';
  const A = (typeof module !== 'undefined' && module.exports) ? require('./astro.js') : root.Astro;

  const MIN = 60000;

  /** Local date "YYYY-MM-DD" + time "HH:MM[:SS]" at UTC offset (hours) → Date (UTC instant). */
  function toInstant(dateStr, timeStr, tzHours) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const [hh, mm, ss] = (timeStr || '00:00').split(':').map(Number);
    return new Date(Date.UTC(y, m - 1, d, hh || 0, mm || 0, ss || 0) - tzHours * 3600000);
  }

  function localMidnight(dateStr, tzHours) { return toInstant(dateStr, '00:00', tzHours); }

  function fmtTime(date, tzHours) {
    const t = new Date(date.getTime() + tzHours * 3600000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;
  }
  function fmtDate(date, tzHours) {
    const t = new Date(date.getTime() + tzHours * 3600000);
    return t.toISOString().slice(0, 10);
  }
  function fmtTz(h) {
    const s = h < 0 ? '−' : '+';
    const a = Math.abs(h), hh = Math.floor(a), mm = Math.round((a - hh) * 60);
    return `UTC${s}${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  /** Normalised mismatch between predicted and measured sun angles (1 = at tolerance). */
  function costFn(m) {
    return (pred) => {
      if (pred.elevation <= 0) return Infinity;
      let c = 0, n = 0;
      if (m.elev != null) { c += ((pred.elevation - m.elev) / m.elevErr) ** 2; n++; }
      if (m.az != null) { c += (A.angDiff(pred.azimuth, m.az) / m.azErr) ** 2; n++; }
      return n ? Math.sqrt(c) : Infinity;
    };
  }

  /** Find local minima of cost over a sampled time window, refined, with the window where cost ≤ 1. */
  function scanTimes(lat, lon, t0, t1, stepMin, cost, maxCost) {
    const ts = [], cs = [];
    for (let t = t0; t <= t1; t += stepMin * MIN) {
      ts.push(t);
      cs.push(cost(A.sunPosition(t, lat, lon)));
    }
    const res = [];
    for (let i = 0; i < ts.length; i++) {
      const c = cs[i];
      if (!isFinite(c) || c > maxCost) continue;
      const l = i > 0 ? cs[i - 1] : Infinity, r = i < cs.length - 1 ? cs[i + 1] : Infinity;
      if (!(c <= l && c < r)) continue;
      // refine with golden-section search ±1 step
      let a = ts[i] - stepMin * MIN, b = ts[i] + stepMin * MIN;
      const f = (t) => cost(A.sunPosition(t, lat, lon));
      for (let k = 0; k < 30; k++) {
        const m1 = a + (b - a) * 0.382, m2 = a + (b - a) * 0.618;
        if (f(m1) < f(m2)) b = m2; else a = m1;
      }
      const best = (a + b) / 2;
      // tolerance window
      let ws = best, we = best;
      while (ws > t0 - 6 * 3600000 && f(ws - MIN) <= 1) ws -= MIN;
      while (we < t1 + 6 * 3600000 && f(we + MIN) <= 1) we += MIN;
      res.push({ t: best, cost: f(best), ws, we, pos: A.sunPosition(new Date(best), lat, lon) });
    }
    return res;
  }

  /**
   * Time windows in [day, day+24h] where the sun can be within the elevation band.
   * From sin e = sin φ sin δ + cos φ cos δ cos H we get the hour-angle range
   * analytically, so the year scan only samples those minutes instead of the whole day.
   * Margins (±1.5° elevation for refraction and declination drift, ±15 min) keep it conservative.
   */
  function elevationWindows(lat, lon, day, elev, err) {
    const D2R = Math.PI / 180, eph = A.sunEphemeris(new Date(day + 43200000));
    const sp = Math.sin(lat * D2R) * Math.sin(eph.dec * D2R), cp = Math.cos(lat * D2R) * Math.cos(eph.dec * D2R);
    if (cp < 1e-9) return [[day, day + 86400000]];
    const cosH = (e) => (Math.sin(Math.max(-1, Math.min(90, e)) * D2R) - sp) / cp;
    const cLo = cosH(elev - err - 1.5), cHi = cosH(elev + err + 1.5);
    if (cLo > 1) return []; // sun never gets that high
    const hLo = Math.acos(Math.max(-1, Math.min(1, cLo))) / D2R; // largest |H| (lowest elevation)
    const hHi = Math.acos(Math.max(-1, Math.min(1, cHi))) / D2R; // smallest |H|
    const pad = 15 * MIN, out = [];
    const noon0 = Math.floor(day / 86400000) * 86400000 + (720 - eph.eqTime - 4 * lon) * MIN;
    for (let kk = -1; kk <= 1; kk++) {
      const noon = noon0 + kk * 86400000;
      for (const [a, b] of [[noon - hLo * 4 * MIN, noon - hHi * 4 * MIN], [noon + hHi * 4 * MIN, noon + hLo * 4 * MIN]]) {
        const g = 4 * MIN; // align to the scan grid so samples match a full-day scan exactly
        const w0 = day + Math.max(0, Math.floor((a - pad - day) / g) * g), w1 = Math.min(day + 86400000, day + Math.ceil((b + pad - day) / g) * g);
        if (w1 > w0) out.push([w0, w1]);
      }
    }
    // merge overlaps
    out.sort((x, y) => x[0] - y[0]);
    const merged = [];
    for (const w of out) { const l = merged[merged.length - 1]; if (l && w[0] <= l[1]) l[1] = Math.max(l[1], w[1]); else merged.push(w.slice()); }
    return merged;
  }

  function solve(m, k) {
    const out = { mode: null, messages: [], markers: [], lines: [], polygons: [], times: [], candidates: [], chart: null, predicted: null, fit: [] };
    const say = (level, text) => out.messages.push({ level, text });

    const haveElev = m.elev != null && isFinite(m.elev);
    const haveAz = m.az != null && isFinite(m.az);
    if (haveElev && (m.elev <= 0 || m.elev >= 90)) {
      say('error', `Measured sun elevation ${m.elev.toFixed(1)}° is outside 0–90°. Check the points.`);
      return out;
    }
    if (!haveElev && !haveAz) {
      say('info', 'No sun angle yet. Place the object base, top and shadow tip on the image (or enter overrides).');
      return out;
    }
    const mm = { elev: haveElev ? m.elev : null, az: haveAz ? m.az : null, elevErr: Math.max(0.05, m.elevErr || 1), azErr: Math.max(0.1, m.azErr || 5) };
    const cost = costFn(mm);
    const tz = k.tzHours || 0;

    // ------------------------------------------------------------------
    if (k.hasDate && k.hasTime) {
      const t = toInstant(k.dateStr, k.timeStr, tz);
      const s = A.subsolarPoint(t);
      out.markers.push({ lat: s.lat, lon: s.lon, kind: 'sun', label: `Subsolar point at ${t.toISOString().slice(0, 16).replace('T', ' ')} UTC` });

      if (k.hasLoc) {
        out.mode = 'verify';
        const p = A.sunPosition(t, k.lat, k.lon);
        out.predicted = { elev: p.elevation, az: p.azimuth };
        out.markers.push({ lat: k.lat, lon: k.lon, kind: 'known', label: 'Known location' });
        out.fit.push([k.lat, k.lon]);
        let txt = `Predicted sun at the known place & time: elevation ${p.elevation.toFixed(1)}°, azimuth ${p.azimuth.toFixed(1)}°.`;
        if (haveElev) txt += ` Measured elevation differs by ${(mm.elev - p.elevation).toFixed(1)}°.`;
        if (haveAz) txt += ` Measured azimuth differs by ${A.angDiff(mm.az, p.azimuth).toFixed(1)}°.`;
        say('info', txt);
        const c = cost(p);
        if (p.elevation <= 0) say('error', 'The sun is below the horizon at that place and time — the data are inconsistent.');
        else if (c <= 1) say('ok', 'Consistent: the shadow matches the claimed time and place within tolerance.');
        else if (c <= 2.5) say('warn', `Borderline: mismatch is ${c.toFixed(1)}× your tolerance.`);
        else say('error', `Inconsistent: mismatch is ${c.toFixed(1)}× your tolerance. The time, date, or place claimed may be wrong (or the measurement is off).`);
        // Also: which times that day would fit at this place?
        const day = localMidnight(k.dateStr, tz).getTime();
        out.times = scanTimes(k.lat, k.lon, day, day + 24 * 3600000, 1, cost, 3).map((r) => decorateTime(r, tz));
        if (out.times.length) say('info', 'Times that day which would fit the shadow at the known location are listed below.');
        return out;
      }

      const dt = (k.timeErrMin || 0) * MIN;
      const tSamples = dt > 0 ? [-1, -0.5, 0, 0.5, 1].map((f) => new Date(t.getTime() + f * dt)) : [t];

      if (haveElev && haveAz) {
        out.mode = 'fix';
        const sols = A.locateFromAltAz(s, mm.elev, mm.az);
        sols.forEach((p, i) => {
          out.candidates.push({ lat: p.lat, lon: p.lon, label: `Best fix${sols.length > 1 ? ' ' + (i + 1) : ''}` });
          out.markers.push({ lat: p.lat, lon: p.lon, kind: 'fix', label: `Best fix ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}` });
          out.fit.push([p.lat, p.lon]);
        });
        // uncertainty region per time sample
        for (const ti of tSamples) {
          const si = A.subsolarPoint(ti);
          const ring = [];
          const e0 = mm.elev - mm.elevErr, e1 = mm.elev + mm.elevErr;
          const a0 = mm.az - mm.azErr, a1 = mm.az + mm.azErr;
          const n = 10;
          const push = (e, a) => { const r = A.locateFromAltAz(si, Math.min(89.9, Math.max(0.1, e)), A.norm360(a)); if (r.length) ring.push(r[0]); };
          for (let i = 0; i <= n; i++) push(e0, a0 + (a1 - a0) * i / n);
          for (let i = 0; i <= n; i++) push(e0 + (e1 - e0) * i / n, a1);
          for (let i = n; i >= 0; i--) push(e1, a0 + (a1 - a0) * i / n);
          for (let i = n; i >= 0; i--) push(e0 + (e1 - e0) * i / n, a0);
          if (ring.length > 3) {
            const pts = A.unwrapLongitudes(ring);
            out.polygons.push({ pts, style: ti.getTime() === t.getTime() ? 'region' : 'region-t' });
            pts.forEach((p) => out.fit.push(p));
          }
        }
        if (!sols.length) say('warn', 'No exact solution found; showing the uncertainty region only.');
        else say('ok', `Location fix: ${sols.map((p) => `${p.lat.toFixed(3)}°, ${p.lon.toFixed(3)}°`).join(' or ')}. Shaded area = possible locations given your tolerances${dt ? ' and time uncertainty' : ''}.`);
        // the circle too, for context
        out.lines.push({ pts: A.unwrapLongitudes(A.altitudeCircle(s, mm.elev)), style: 'circle', label: `Sun at ${mm.elev.toFixed(1)}° elevation` });
        return out;
      }

      if (haveElev) {
        out.mode = 'circle';
        for (const ti of tSamples) {
          const si = A.subsolarPoint(ti);
          const main = ti === t || tSamples.length === 1 || ti.getTime() === t.getTime();
          out.lines.push({ pts: A.unwrapLongitudes(A.altitudeCircle(si, mm.elev)), style: main ? 'circle' : 'circle-faint', label: `Sun at ${mm.elev.toFixed(1)}° — ${ti.toISOString().slice(11, 16)} UTC` });
          if (main) {
            out.lines.push({ pts: A.unwrapLongitudes(A.altitudeCircle(si, Math.min(89.9, mm.elev + mm.elevErr))), style: 'circle-err', label: `+${mm.elevErr}°` });
            out.lines.push({ pts: A.unwrapLongitudes(A.altitudeCircle(si, Math.max(0.1, mm.elev - mm.elevErr))), style: 'circle-err', label: `−${mm.elevErr}°` });
          }
        }
        out.lines.filter((l) => l.style === 'circle').forEach((l) => l.pts.forEach((p) => out.fit.push(p)));
        say('ok', 'Without a shadow direction, the location lies somewhere on the red circle (dashed = your elevation tolerance). Add an azimuth (north reference or manual bearing) to collapse it to a point.');
        return out;
      }

      // azimuth only
      out.mode = 'azline';
      const pts = [];
      for (let z = 1; z < 89.5; z += 0.5) {
        const r = A.locateFromZenithAz(s, z, mm.az);
        if (r.length) pts.push(r[0]);
      }
      out.lines.push({ pts: A.unwrapLongitudes(pts), style: 'circle', label: `Sun azimuth ${mm.az.toFixed(1)}°` });
      pts.forEach((p) => out.fit.push([p.lat, p.lon]));
      say('ok', 'With direction only (no elevation), the location lies along the line. Add object height or scale to pin it down.');
      return out;
    }

    // ------------------------------------------------------------------
    if (k.hasLoc) {
      out.markers.push({ lat: k.lat, lon: k.lon, kind: 'known', label: 'Known location' });
      out.fit.push([k.lat, k.lon]);

      if (k.hasDate) {
        out.mode = 'times';
        const day = localMidnight(k.dateStr, tz).getTime();
        const res = scanTimes(k.lat, k.lon, day, day + 24 * 3600000, 1, cost, 3);
        out.times = res.map((r) => decorateTime(r, tz));
        if (!out.times.length) {
          // explain why
          let maxE = -90;
          for (let t = day; t < day + 86400000; t += 10 * MIN) maxE = Math.max(maxE, A.sunPosition(new Date(t), k.lat, k.lon).elevation);
          say('error', `No time on ${k.dateStr} fits. The sun only reaches ${maxE.toFixed(1)}° there that day.`);
        } else {
          const good = out.times.filter((x) => x.cost <= 1);
          say(good.length ? 'ok' : 'warn', good.length
            ? `${good.length} matching time${good.length > 1 ? 's' : ''} on ${k.dateStr} (${fmtTz(tz)}).${!haveAz && good.length === 2 ? ' Elevation alone cannot tell morning from afternoon — add a shadow direction to decide.' : ''}`
            : 'No time fits within tolerance; closest candidates shown.');
        }
        return out;
      }

      // location only → scan a whole year
      out.mode = 'dates';
      const year = k.year || new Date().getUTCFullYear();
      const pts = [];
      const t0 = Date.UTC(year, 0, 1) - tz * 3600000;
      const days = ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 366 : 365;
      for (let d = 0; d < days; d++) {
        const day = t0 + d * 86400000;
        let s0 = day, s1 = day + 86400000;
        if (k.hasTime) {
          const [hh, mi] = k.timeStr.split(':').map(Number);
          const c = day + (hh * 60 + mi) * MIN;
          const tol = Math.max(5, k.timeErrMin || 0) * MIN;
          s0 = c - tol; s1 = c + tol;
        }
        const wins = k.hasTime || !haveElev ? [[s0, s1]] : elevationWindows(k.lat, k.lon, day, mm.elev, mm.elevErr);
        for (const [w0, w1] of wins) {
          const res = scanTimes(k.lat, k.lon, w0, w1, k.hasTime ? 1 : 4, cost, 1);
          for (const r of res) pts.push({ doy: d, min: ((r.t - day) / MIN), cost: r.cost, t: r.t });
        }
      }
      out.chart = { year, points: pts, tz };
      // group into runs of consecutive days with similar time
      const runs = [];
      for (const p of pts) {
        const run = runs.find((r) => r.last.doy === p.doy - 1 && Math.abs(r.last.min - p.min) < 40);
        if (run) { run.items.push(p); run.last = p; } else runs.push({ items: [p], last: p });
      }
      runs.sort((a, b) => a.items[0].doy - b.items[0].doy);
      out.dateRuns = runs.map((r) => {
        const best = r.items.reduce((a, b) => (a.cost < b.cost ? a : b));
        const mins = r.items.map((i) => i.min);
        return {
          from: fmtDate(new Date(r.items[0].t), tz), to: fmtDate(new Date(r.last.t), tz),
          best: fmtDate(new Date(best.t), tz) + ' ' + fmtTime(new Date(best.t), tz),
          tmin: Math.min(...mins), tmax: Math.max(...mins), days: r.items.length, bestT: best.t,
        };
      });
      if (!pts.length) say('error', `No date in ${year} fits at this location${k.hasTime ? ' at that time' : ''}.`);
      else say('ok', `Possible dates in ${year}${k.hasTime ? ` around ${k.timeStr}` : ''} (${fmtTz(tz)}). ${haveAz ? 'Each run is usually one of two dates mirrored around the solstice.' : 'Without shadow direction many dates fit; add an azimuth to narrow it down.'}`);
      return out;
    }

    // ------------------------------------------------------------------
    if (k.hasDate) {
      out.mode = 'track';
      const day = localMidnight(k.dateStr, tz).getTime();
      if (haveElev && haveAz) {
        const seg = [];
        let cur = [];
        for (let t = day; t <= day + 86400000; t += 5 * MIN) {
          const s = A.subsolarPoint(new Date(t));
          const r = A.locateFromAltAz(s, mm.elev, mm.az);
          if (r.length) {
            cur.push(r[0]);
            if ((t - day) % 3600000 === 0) {
              out.markers.push({ lat: r[0].lat, lon: r[0].lon, kind: 'hour', label: `${fmtTime(new Date(t), tz)} (${fmtTz(tz)})` });
            }
          } else if (cur.length) { seg.push(cur); cur = []; }
        }
        if (cur.length) seg.push(cur);
        seg.forEach((sg) => { const p = A.unwrapLongitudes(sg); out.lines.push({ pts: p, style: 'track', label: 'Possible location vs time of day' }); p.forEach((q) => out.fit.push(q)); });
        say('ok', `Unknown time: each point on the yellow track is where the photo would be if taken at that time on ${k.dateStr}. Hour markers are labelled — hover them. Add a time or rough time window to pick one.`);
      } else if (haveElev) {
        for (let h = 0; h < 24; h += 2) {
          const t = new Date(day + h * 3600000);
          const s = A.subsolarPoint(t);
          out.lines.push({ pts: A.unwrapLongitudes(A.altitudeCircle(s, mm.elev, 180)), style: 'hour-circle', hue: (h / 24) * 300, label: `${fmtTime(t, tz)} ${fmtTz(tz)}` });
        }
        out.fit.push([-60, -180], [70, 180]);
        say('warn', 'Elevation only, no time: every 2-hour circle is a possible family of locations. Add a time or shadow direction to narrow this down.');
      } else {
        say('warn', 'Direction only, without a time or elevation, does not constrain the location. Add object height/scale or a time.');
      }
      return out;
    }

    say('warn', 'Enter at least a date (with or without time) or a location so the shadow can be turned into an answer.');
    return out;
  }

  function decorateTime(r, tz) {
    const d = new Date(r.t);
    return {
      t: r.t, cost: r.cost,
      local: fmtTime(d, tz), date: fmtDate(d, tz), utc: d.toISOString().slice(11, 16),
      window: `${fmtTime(new Date(r.ws), tz)}–${fmtTime(new Date(r.we), tz)}`,
      elev: r.pos.elevation, az: r.pos.azimuth, tz: fmtTz(tz),
    };
  }

  const Solver = { solve, toInstant, fmtTz, fmtTime, fmtDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = Solver;
  else root.Solver = Solver;
})(this);
