/*
 * exif.js — minimal JPEG EXIF reader for the fields useful to shadow analysis:
 * capture time (+ offset), GPS position, GPS image direction, camera.
 * Returns null if the file has no EXIF block.
 */
(function (root) {
  'use strict';

  function readExif(buffer) {
    const v = new DataView(buffer);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null; // not JPEG
    let off = 2;
    while (off + 4 <= v.byteLength) {
      const marker = v.getUint16(off);
      if ((marker & 0xff00) !== 0xff00) return null;
      const size = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966 /* Exif */) {
        return parseTiff(v, off + 10);
      }
      if (marker === 0xffda) return null; // start of scan: no more metadata
      off += 2 + size;
    }
    return null;
  }

  function parseTiff(v, start) {
    const little = v.getUint16(start) === 0x4949;
    const u16 = (o) => v.getUint16(start + o, little);
    const u32 = (o) => v.getUint32(start + o, little);
    const s32 = (o) => v.getInt32(start + o, little);
    const typeSize = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

    function readIFD(o) {
      const tags = {};
      if (o <= 0 || start + o + 2 > v.byteLength) return tags;
      const n = u16(o);
      for (let i = 0; i < n; i++) {
        const e = o + 2 + i * 12;
        if (start + e + 12 > v.byteLength) break;
        const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
        const bytes = (typeSize[type] || 1) * count;
        const vo = bytes > 4 ? u32(e + 8) : e + 8;
        try { tags[tag] = readValue(type, count, vo); } catch (_) { /* skip bad tag */ }
      }
      return tags;
    }

    function readValue(type, count, o) {
      const vals = [];
      for (let i = 0; i < count; i++) {
        switch (type) {
          case 2: {
            let s = '';
            for (let j = 0; j < count; j++) {
              const c = v.getUint8(start + o + j);
              if (c === 0) break;
              s += String.fromCharCode(c);
            }
            return s;
          }
          case 1: case 7: vals.push(v.getUint8(start + o + i)); break;
          case 3: vals.push(u16(o + i * 2)); break;
          case 4: vals.push(u32(o + i * 4)); break;
          case 9: vals.push(s32(o + i * 4)); break;
          case 5: { const d = u32(o + i * 8 + 4); vals.push(d ? u32(o + i * 8) / d : 0); break; }
          case 10: { const d = s32(o + i * 8 + 4); vals.push(d ? s32(o + i * 8) / d : 0); break; }
          default: return undefined;
        }
      }
      return count === 1 ? vals[0] : vals;
    }

    const ifd0 = readIFD(u32(4));
    const exif = ifd0[0x8769] ? readIFD(ifd0[0x8769]) : {};
    const gps = ifd0[0x8825] ? readIFD(ifd0[0x8825]) : {};

    const out = {
      make: ifd0[0x010f], model: ifd0[0x0110],
      dateTimeOriginal: exif[0x9003] || ifd0[0x0132] || null,
      offsetTimeOriginal: exif[0x9011] || exif[0x9010] || null,
      focalLength35: exif[0xa405] || null,
    };

    const dms = (a) => (Array.isArray(a) ? a[0] + (a[1] || 0) / 60 + (a[2] || 0) / 3600 : a);
    if (gps[2] != null && gps[4] != null) {
      let lat = dms(gps[2]), lon = dms(gps[4]);
      if (gps[1] === 'S') lat = -lat;
      if (gps[3] === 'W') lon = -lon;
      if (isFinite(lat) && isFinite(lon) && !(lat === 0 && lon === 0)) out.gps = { lat, lon };
    }
    if (gps[0x11] != null) {
      out.imgDirection = gps[0x11];
      out.imgDirectionRef = gps[0x10] || 'T'; // T = true north, M = magnetic
    }
    if (gps[0x1d] && Array.isArray(gps[7])) {
      // GPS date+time is always UTC
      const [y, m, d] = gps[0x1d].split(':').map(Number);
      const [hh, mm, ss] = gps[7];
      const t = Date.UTC(y, m - 1, d, hh, mm, Math.floor(ss));
      if (isFinite(t)) out.gpsTimeUTC = new Date(t);
    }
    return out;
  }

  const Exif = { readExif };
  if (typeof module !== 'undefined' && module.exports) module.exports = Exif;
  else root.Exif = Exif;
})(this);
