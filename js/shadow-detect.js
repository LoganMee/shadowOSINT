/*
 * shadow-detect.js — automatic shadow-tip finder.
 *
 * Given the object's base point (where object meets its shadow), and optionally
 * its top point, it:
 *   1. builds a "darkness" score per pixel (luminance, nudged by blue cast,
 *      since shadows are lit mostly by blue skylight);
 *   2. picks a threshold with Otsu's method inside a region around the base;
 *   3. casts rays from the base in 720 directions, measuring how far each ray
 *      stays inside shadow (allowing small gaps);
 *   4. ignores directions along the object itself, picks the direction with the
 *      strongest, most solid run, and returns the far end as the shadow tip.
 *
 * All coordinates in and out are in full-resolution image pixels.
 */
(function (root) {
  'use strict';

  const MAX_WORK = 1200;

  /** Prepare a downscaled darkness map for an image element. Cache per image. */
  function prepare(img) {
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    const scale = Math.min(1, MAX_WORK / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const dark = new Float32Array(w * h);
    for (let i = 0, p = 0; i < dark.length; i++, p += 4) {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      // blue cast lowers the score (more shadow-like)
      dark[i] = y - 0.3 * Math.max(0, b - (r + g) / 2);
    }
    return { w, h, scale, dark };
  }

  function otsu(values) {
    const hist = new Float64Array(256);
    let n = 0;
    for (const v of values) { hist[Math.max(0, Math.min(255, v | 0))]++; n++; }
    if (!n) return 128;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = n - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) ** 2;
      if (between > best) { best = between; thr = t; }
    }
    return thr;
  }

  /**
   * @param prep    result of prepare()
   * @param base    {x,y} full-res
   * @param top     {x,y} full-res or null
   * @param opts    { sensitivity: -60..60 (positive = more pixels count as shadow) }
   * @returns { tip, angle, threshold, confidence, mask:{w,h,scale,data:Uint8Array} } or null
   */
  function detect(prep, base, top, opts = {}) {
    const { w, h, scale, dark } = prep;
    const bx = base.x * scale, by = base.y * scale;
    const maxDim = Math.max(w, h);
    const objLen = top ? Math.hypot(top.x * scale - bx, top.y * scale - by) : 0;

    const roiR = objLen
      ? Math.min(Math.max(objLen * 5, maxDim * 0.2), maxDim)
      : maxDim * 0.5;

    // Threshold: a shadow is ground that is markedly darker than the sunlit
    // ground next to it. Estimate the sunlit level as the 65th percentile of an
    // annulus around the base (skipping the object itself), then call anything
    // below ratio × that level shadow. Sensitivity moves the ratio.
    const objAng0 = top ? Math.atan2(top.y * scale - by, top.x * scale - bx) : null;
    const r1 = Math.max(12, objLen ? objLen * 0.6 : maxDim * 0.05), r0 = r1 * 0.35;
    const ring = [];
    for (let k = 0; k < 360; k += 2) {
      const a = k * Math.PI / 180;
      if (objAng0 !== null) {
        let d = Math.abs(a - objAng0) % (2 * Math.PI);
        if (d > Math.PI) d = 2 * Math.PI - d;
        if (d < 0.35) continue;
      }
      for (let r = r0; r <= r1; r += Math.max(1, (r1 - r0) / 12)) {
        const x = Math.round(bx + Math.cos(a) * r), y = Math.round(by + Math.sin(a) * r);
        if (x >= 0 && y >= 0 && x < w && y < h) ring.push(dark[y * w + x]);
      }
    }
    ring.sort((p, q) => p - q);
    const lit = ring.length ? ring[Math.floor(ring.length * 0.65)] : otsu(dark) * 1.4;
    const ratio = Math.min(0.98, Math.max(0.3, 0.72 + (opts.sensitivity || 0) / 200));
    const threshold = lit * ratio;

    // Binary mask (+ 3x3 majority smoothing to kill speckle)
    const raw = new Uint8Array(w * h);
    for (let i = 0; i < raw.length; i++) raw[i] = dark[i] < threshold ? 1 : 0;
    const mask = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        let s = 0;
        for (let j = -1; j <= 1; j++)
          for (let i = -1; i <= 1; i++) s += raw[(y + j) * w + x + i];
        mask[y * w + x] = s >= 5 ? 1 : 0;
      }

    const inside = (x, y) => {
      const xi = Math.round(x), yi = Math.round(y);
      return xi >= 0 && yi >= 0 && xi < w && yi < h && mask[yi * w + xi] === 1;
    };

    // Ray casting
    const N = 720;
    const gap = Math.max(3, maxDim * 0.012);
    const startGap = Math.max(4, objLen * 0.08, maxDim * 0.01);
    const run = new Float32Array(N), fill = new Float32Array(N);
    const objAngle = top ? Math.atan2(top.y * scale - by, top.x * scale - bx) : null;
    const excl = 14 * Math.PI / 180;
    for (let k = 0; k < N; k++) {
      const a = (2 * Math.PI * k) / N;
      if (objAngle !== null) {
        let d = Math.abs(a - objAngle) % (2 * Math.PI);
        if (d > Math.PI) d = 2 * Math.PI - d;
        if (d < excl) continue;
      }
      const ca = Math.cos(a), sa = Math.sin(a);
      let last = 0, count = 0, out = 0, started = false;
      for (let r = 1; r < roiR; r += 1) {
        if (inside(bx + ca * r, by + sa * r)) {
          last = r; count++; out = 0; started = true;
        } else {
          out++;
          if ((started && out > gap) || (!started && r > startGap)) break;
        }
      }
      run[k] = last;
      fill[k] = last ? count / last : 0;
    }

    // Score = run length × solidity; smooth with a small median so a single
    // stray ray (e.g. along a crack) cannot win.
    const score = new Float32Array(N);
    for (let k = 0; k < N; k++) score[k] = run[k] * fill[k] ** 2;
    const W = 3;
    let bestK = -1, bestS = 0;
    for (let k = 0; k < N; k++) {
      const win = [];
      for (let j = -W; j <= W; j++) win.push(score[(k + j + N) % N]);
      win.sort((a, b) => a - b);
      const med = win[W];
      if (med > bestS) { bestS = med; bestK = k; }
    }
    if (bestK < 0 || bestS < 3) return { tip: null, threshold, mask: { w, h, scale, data: mask } };

    // Within ±2° of the best direction, take the longest solid ray as the tip.
    let tipK = bestK;
    for (let j = -4; j <= 4; j++) {
      const k = (bestK + j + N) % N;
      if (fill[k] > 0.6 && run[k] > run[tipK]) tipK = k;
    }
    const a = (2 * Math.PI * tipK) / N;
    const tip = { x: (bx + Math.cos(a) * run[tipK]) / scale, y: (by + Math.sin(a) * run[tipK]) / scale };

    // Confidence: solidity and how much the winner stands out from the median direction
    const sorted = Array.from(score).sort((p, q) => p - q);
    const medAll = sorted[N >> 1] || 1e-6;
    const dominance = Math.min(1, (bestS / (medAll + bestS)) * 1.2);
    const confidence = Math.max(0, Math.min(1, fill[tipK] * dominance));

    return { tip, angle: a, threshold, confidence, mask: { w, h, scale, data: mask } };
  }

  const ShadowDetect = { prepare, detect };
  if (typeof module !== 'undefined' && module.exports) module.exports = ShadowDetect;
  else root.ShadowDetect = ShadowDetect;
})(this);
