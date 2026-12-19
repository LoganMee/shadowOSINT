#!/usr/bin/env node
/*
 * Downloads OpenStreetMap vector tiles (Protomaps builds) for offline use.
 * Only the slice you ask for is fetched, once; the app itself never goes online.
 *
 *   node tools/map-tiles.js world [maxzoom]                 whole world, default zoom 0-8 (~570 MB)
 *   node tools/map-tiles.js area <name> <lat> <lon> <km>      street-level square around a point
 *   node tools/map-tiles.js area <name> <w,s,e,n>             street-level bounding box
 *   node tools/map-tiles.js list                              show installed areas
 *   node tools/map-tiles.js remove <name>
 *
 * Areas cover zoom 9-15 (streets, buildings, every named place). Rough sizes:
 * 50 km square ~60 MB, a mid-size country ~2-8 GB. Uses the official pmtiles CLI
 * (github.com/protomaps/go-pmtiles), downloaded to tools/bin on first use.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TILES = path.join(ROOT, 'data', 'tiles');
const BIN = path.join(__dirname, 'bin');
const AREAS = path.join(TILES, 'areas.json');
const CLI_VERSION = '1.31.2';

function get(url) {
  return new Promise((res, rej) => https.get(url, { headers: { 'User-Agent': 'shadowosint-map-tiles' } }, (r) => {
    if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) return get(r.headers.location).then(res, rej);
    if (r.statusCode !== 200) return rej(new Error(`${url}: HTTP ${r.statusCode}`));
    const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => res(Buffer.concat(chunks)));
  }).on('error', rej));
}

async function cli() {
  const exe = path.join(BIN, process.platform === 'win32' ? 'pmtiles.exe' : 'pmtiles');
  if (fs.existsSync(exe)) return exe;
  const os = { win32: 'Windows', darwin: 'Darwin', linux: 'Linux' }[process.platform];
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  const ext = process.platform === 'linux' ? 'tar.gz' : 'zip';
  const url = `https://github.com/protomaps/go-pmtiles/releases/download/v${CLI_VERSION}/go-pmtiles_${CLI_VERSION}_${os}_${arch}.${ext}`;
  console.log('Fetching pmtiles CLI…');
  fs.mkdirSync(BIN, { recursive: true });
  const archive = path.join(BIN, 'pmtiles.' + ext);
  fs.writeFileSync(archive, await get(url));
  if (ext === 'zip') {
    if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force '${archive}' '${BIN}'`]);
    else execFileSync('unzip', ['-o', archive, '-d', BIN]);
  } else execFileSync('tar', ['-xzf', archive, '-C', BIN]);
  fs.unlinkSync(archive);
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
  return exe;
}

async function latestBuild() {
  const builds = JSON.parse(await get('https://build-metadata.protomaps.dev/builds.json'));
  return 'https://build.protomaps.com/' + builds[builds.length - 1].key;
}

const readAreas = () => (fs.existsSync(AREAS) ? JSON.parse(fs.readFileSync(AREAS, 'utf8')) : []);

async function main() {
  const [cmd, ...a] = process.argv.slice(2);
  fs.mkdirSync(TILES, { recursive: true });
  if (cmd === 'world') {
    const exe = await cli(), src = await latestBuild();
    const mz = +a[0] || 8;
    console.log(`Extracting world, zoom 0-${mz}, from ${src}`);
    execFileSync(exe, ['extract', src, path.join(TILES, 'world.pmtiles'), `--maxzoom=${mz}`, '--download-threads=8'], { stdio: 'inherit' });
  } else if (cmd === 'area') {
    const name = a[0];
    if (!name || !/^[\w-]+$/.test(name)) throw new Error('give the area a simple name, e.g. carcassonne');
    let bbox;
    if (a.length >= 4) {
      const [lat, lon, km] = a.slice(1, 4).map(Number), dLat = km / 2 / 111.32, dLon = dLat / Math.cos(lat * Math.PI / 180);
      bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
    } else bbox = (a[1] || '').split(',').map(Number);
    if (bbox.length !== 4 || bbox.some((v) => !isFinite(v))) throw new Error('need <lat> <lon> <km> or <w,s,e,n>');
    const exe = await cli(), src = await latestBuild(), file = `area-${name}.pmtiles`;
    const b = bbox.map((v) => v.toFixed(5)).join(',');
    console.log(`Extracting ${name} [${b}], zoom 9-15`);
    execFileSync(exe, ['extract', src, path.join(TILES, file), '--minzoom=9', '--maxzoom=15', `--bbox=${b}`, '--download-threads=8'], { stdio: 'inherit' });
    const areas = readAreas().filter((x) => x.name !== name);
    areas.push({ name, file, bbox: bbox.map((v) => +v.toFixed(5)) });
    fs.writeFileSync(AREAS, JSON.stringify(areas, null, 2));
    console.log(`Added ${name}. Reload the app.`);
  } else if (cmd === 'list') {
    const areas = readAreas();
    if (!areas.length) console.log('No street-level areas installed.');
    for (const x of areas) {
      const f = path.join(TILES, x.file), mb = fs.existsSync(f) ? (fs.statSync(f).size / 1e6).toFixed(0) + ' MB' : 'missing';
      console.log(`${x.name.padEnd(20)} ${x.bbox.join(', ')}  ${mb}`);
    }
  } else if (cmd === 'remove') {
    const areas = readAreas(), x = areas.find((v) => v.name === a[0]);
    if (!x) throw new Error('no area called ' + a[0]);
    fs.rmSync(path.join(TILES, x.file), { force: true });
    fs.writeFileSync(AREAS, JSON.stringify(areas.filter((v) => v !== x), null, 2));
    console.log('Removed ' + x.name);
  } else {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\n?/, '').replace(/^ \* ?/gm, ''));
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
