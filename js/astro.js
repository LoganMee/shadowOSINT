/*
 * astro.js — solar position + spherical geometry.
 *
 * Sun model: NOAA solar calculator equations (Meeus, low precision),
 * accurate to roughly 0.01° in declination and a few seconds in the
 * equation of time between 1800 and 2100 — far below the error of any
 * shadow measured from a photograph.
 *
 * The sun's position for an observer is derived from the subsolar point
 * (the place on Earth where the sun is directly overhead):
 *   elevation = 90° − (angular distance from observer to subsolar point)
 *   azimuth   = initial great-circle bearing from observer to subsolar point
 */
(function (root) {
  'use strict';

  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;

  const norm360 = (a) => ((a % 360) + 360) % 360;
  const norm180 = (a) => {
    const x = norm360(a);
    return x > 180 ? x - 360 : x;
  };
  /** Signed smallest difference a − b in degrees, in (−180, 180]. */
  const angDiff = (a, b) => norm180(a - b);

  /** Solar ephemeris at a JS Date (UTC instant). */
  function sunEphemeris(date) {
    const jd = date.getTime() / 86400000 + 2440587.5;
    const T = (jd - 2451545.0) / 36525.0;

    const L0 = norm360(280.46646 + T * (36000.76983 + T * 0.0003032));
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const Mr = M * D2R;
    const C =
      Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
      Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
      Math.sin(3 * Mr) * 0.000289;
    const trueLong = L0 + C;
    const omega = 125.04 - 1934.136 * T;
    const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * D2R);
    const eps0 =
      23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
    const eps = eps0 + 0.00256 * Math.cos(omega * D2R);

    const dec = Math.asin(Math.sin(eps * D2R) * Math.sin(lambda * D2R)) * R2D;

    const y = Math.tan((eps / 2) * D2R) ** 2;
    const L0r = L0 * D2R;
    const eqTime =
      4 *
      R2D *
      (y * Math.sin(2 * L0r) -
        2 * e * Math.sin(Mr) +
        4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
        0.5 * y * y * Math.sin(4 * L0r) -
        1.25 * e * e * Math.sin(2 * Mr)); // minutes

    const utcMin =
      date.getUTCHours() * 60 +
      date.getUTCMinutes() +
      date.getUTCSeconds() / 60 +
      date.getUTCMilliseconds() / 60000;
    // Local apparent solar time = 12:00 where the sun is overhead.
    const subLon = norm180((720 - utcMin - eqTime) / 4);

    return { dec, eqTime, subLat: dec, subLon };
  }

  /** Subsolar point {lat, lon} at a Date. */
  function subsolarPoint(date) {
    const s = sunEphemeris(date);
    return { lat: s.subLat, lon: s.subLon };
  }

  // ---------- spherical geometry (degrees) ----------

  function angularDistance(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * D2R, p2 = lat2 * D2R;
    const dp = p2 - p1, dl = (lon2 - lon1) * D2R;
    const a =
      Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))) * R2D;
  }

  function initialBearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return norm360(Math.atan2(y, x) * R2D);
  }

  function destination(lat, lon, bearing, distDeg) {
    const p1 = lat * D2R, l1 = lon * D2R, b = bearing * D2R, d = distDeg * D2R;
    const p2 = Math.asin(
      Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b)
    );
    const l2 =
      l1 +
      Math.atan2(
        Math.sin(b) * Math.sin(d) * Math.cos(p1),
        Math.cos(d) - Math.sin(p1) * Math.sin(p2)
      );
    return { lat: p2 * R2D, lon: norm180(l2 * R2D) };
  }

  // ---------- refraction ----------

  /** Atmospheric refraction (deg) for an apparent elevation (Bennett 1982). */
  function refraction(apparentElev) {
    if (apparentElev < -1) return 0;
    const h = apparentElev;
    return 1 / Math.tan((h + 7.31 / (h + 4.4)) * D2R) / 60;
  }

  // ---------- forward model ----------

  /**
   * Sun position seen from (lat, lon) at date.
   * Returns { elevation (apparent, incl. refraction), trueElevation, azimuth }.
   */
  // Declination and equation of time change by < 0.02°/h, so interpolating them
  // linearly between cached hourly values is exact to ~1e-6°. The subsolar
  // longitude (Earth's rotation) is still computed exactly from the instant.
  const HOUR = 3600000, knots = new Map();
  function knot(h) {
    let k = knots.get(h);
    if (!k) {
      if (knots.size > 50000) knots.clear();
      const e = sunEphemeris(new Date(h * HOUR));
      k = [e.dec, e.eqTime];
      knots.set(h, k);
    }
    return k;
  }
  function fastSubsolar(ms) {
    const h = Math.floor(ms / HOUR), f = (ms - h * HOUR) / HOUR;
    const a = knot(h), b = knot(h + 1);
    const dec = a[0] + (b[0] - a[0]) * f, eqTime = a[1] + (b[1] - a[1]) * f;
    const utcMin = (((ms % 86400000) + 86400000) % 86400000) / 60000;
    return { lat: dec, lon: norm180((720 - utcMin - eqTime) / 4) };
  }

  function sunPosition(date, lat, lon) {
    const s = fastSubsolar(typeof date === 'number' ? date : date.getTime());
    const trueElev = 90 - angularDistance(lat, lon, s.lat, s.lon);
    const az = initialBearing(lat, lon, s.lat, s.lon);
    // invert Bennett approximately: apparent = true + R(apparent)
    let app = trueElev;
    for (let i = 0; i < 3; i++) app = trueElev + refraction(app);
    return { elevation: app, trueElevation: trueElev, azimuth: az };
  }

  // ---------- inverse: locations from sun angles ----------

  /** Circle of equal altitude around subsolar point s for apparent elevation elev. */
  function altitudeCircle(s, apparentElev, steps = 360) {
    const z = 90 - (apparentElev - refraction(apparentElev));
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      pts.push(destination(s.lat, s.lon, (360 * i) / steps, z));
    }
    return pts;
  }

  /**
   * Observer positions that see the sun at apparent elevation `elev`
   * and azimuth `az` when the subsolar point is s.
   * Searches the circle of equal altitude for points whose bearing to s
   * equals az. Normally exactly one solution.
   */
  function locateFromAltAz(s, apparentElev, az) {
    const z = 90 - (apparentElev - refraction(apparentElev));
    return locateFromZenithAz(s, z, az);
  }

  /*
   * Closed form. Observer O at latitude φ sees the sun at bearing az, angular
   * distance z, so walking from O along az for z lands on the subsolar point S:
   *   sin δ = sin φ cos z + cos φ sin z cos az     (δ = S.lat)
   * i.e. A sin φ + B cos φ = sin δ with A = cos z, B = sin z cos az. With R, ψ
   * from A, B: sin(φ + ψ) = sin δ / R → up to two latitudes. The longitude then
   * follows from where that walk ends up.
   */
  function locateFromZenithAz(s, z, az) {
    const zr = z * D2R, ar = az * D2R;
    const Aa = Math.cos(zr), Bb = Math.sin(zr) * Math.cos(ar);
    const R = Math.hypot(Aa, Bb), q = Math.sin(s.lat * D2R) / R;
    if (R < 1e-12 || Math.abs(q) > 1) return [];
    const psi = Math.atan2(Bb, Aa), as = Math.asin(q);
    const out = [];
    for (const phi of [as - psi, Math.PI - as - psi]) {
      const p = Math.atan2(Math.sin(phi), Math.cos(phi)); // wrap to (−π, π]
      if (Math.abs(p) > Math.PI / 2 + 1e-12) continue;
      const lat = p * R2D;
      const d = destination(lat, 0, az, z);
      if (Math.abs(d.lat - s.lat) > 1e-6) continue;
      const o = { lat, lon: norm180(s.lon - d.lon) };
      if (!out.some((x) => Math.abs(x.lat - o.lat) < 1e-7 && Math.abs(x.lon - o.lon) < 1e-7)) out.push(o);
    }
    return out;
  }

  function locateFromZenithAzSearch(s, z, az) {
    const f = (theta) => {
      const o = destination(s.lat, s.lon, theta, z);
      return angDiff(initialBearing(o.lat, o.lon, s.lat, s.lon), az);
    };
    const N = 720;
    const out = [];
    let prevT = 0, prevF = f(0);
    for (let i = 1; i <= N; i++) {
      const t = (360 * i) / N;
      const v = f(t);
      // a real root changes sign with small magnitudes (ignore ±180 wraps)
      if (Math.sign(v) !== Math.sign(prevF) && Math.abs(v - prevF) < 90) {
        let a = prevT, b = t, fa = prevF;
        for (let k = 0; k < 40; k++) {
          const m = (a + b) / 2, fm = f(m);
          if (Math.sign(fm) === Math.sign(fa)) { a = m; fa = fm; } else b = m;
        }
        const o = destination(s.lat, s.lon, (a + b) / 2, z);
        out.push(o);
      }
      prevT = t; prevF = v;
    }
    return out;
  }

  /** Make a polyline's longitudes continuous so the map draws across ±180. */
  function unwrapLongitudes(pts) {
    if (!pts.length) return [];
    const res = [[pts[0].lat, pts[0].lon]];
    let prev = pts[0].lon;
    for (let i = 1; i < pts.length; i++) {
      let lon = pts[i].lon;
      while (lon - prev > 180) lon -= 360;
      while (lon - prev < -180) lon += 360;
      res.push([pts[i].lat, lon]);
      prev = lon;
    }
    return res;
  }

  const Astro = {
    D2R, R2D, norm360, norm180, angDiff,
    sunEphemeris, subsolarPoint, sunPosition, refraction,
    angularDistance, initialBearing, destination,
    altitudeCircle, locateFromAltAz, locateFromZenithAz, locateFromZenithAzSearch, unwrapLongitudes,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Astro;
  else root.Astro = Astro;
})(this);
