#!/usr/bin/env node
/*
 * Builds data/places.js (search + "near ..." hints) from GeoNames. Run once.
 *
 *   node tools/build-places.js <source-dir>
 *
 * <source-dir> must contain, from download.geonames.org/export/dump/ (CC BY 4.0):
 *   cities500.txt (unzipped from cities500.zip), admin1CodesASCII.txt saved as admin1.txt
 */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = process.argv[2];
if (!SRC) { console.error('usage: node tools/build-places.js <source-dir>'); process.exit(1); }
const OUT = path.join(__dirname, '..', 'data');
// ---------------------------------------------------------------- places
console.log('places…');
const admin1 = new Map();
for (const line of fs.readFileSync(path.join(SRC, 'admin1.txt'), 'utf8').split('\n')) {
  const [code, name] = line.split('\t'); if (code && name) admin1.set(code, name);
}
const adminNames = [], adminIdx = new Map();
const rows = [];
for (const line of fs.readFileSync(path.join(SRC, 'cities500.txt'), 'utf8').split('\n')) {
  const c = line.split('\t'); if (c.length < 15) continue;
  const fcode = c[7], pop = +c[14] || 0;
  if (c[6] !== 'P' || fcode === 'PPLH' || fcode === 'PPLW' || fcode === 'PPLQ' || fcode === 'PPLX') continue; // historical / destroyed / abandoned / city sections
  const a1 = admin1.get(c[8] + '.' + c[10]) || '';
  let ai = adminIdx.get(a1); if (ai == null) { ai = adminNames.length; adminNames.push(a1); adminIdx.set(a1, ai); }
  const flag = fcode === 'PPLC' ? 'C' : fcode === 'PPLA' ? 'A' : '';
  rows.push({ name: c[1].replace(/\|/g, '/'), lat: Math.round(+c[4] * 1e4), lon: Math.round(+c[5] * 1e4), pop, cc: c[8], ai, flag });
}
rows.sort((a, b) => b.pop - a.pop || (a.name < b.name ? -1 : 1));
const fmt = (r) => `${r.name}|${r.lat}|${r.lon}|${r.pop}|${r.cc}|${r.ai}|${r.flag}`;

const pls = `/* GeoNames cities500 (CC BY 4.0, geonames.org): name|lat*1e4|lon*1e4|population|country|admin1 index|flag (C capital, A region seat), sorted by population */\nShadowMapData.places(${JSON.stringify(adminNames)},${JSON.stringify(rows.map(fmt).join('\n'))});\n`;
fs.writeFileSync(path.join(OUT, 'places.js'), pls);
console.log(`  places ${rows.length}, ${(pls.length / 1e6).toFixed(1)} MB`);
