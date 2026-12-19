<img src="assets/icon.svg" width="64" height="64" alt="">

# ShadowOSINT

Work out **where** or **when** a photo was taken from an object and its shadow.

Run `start.cmd` (Windows) or `./start.sh`, which starts a small local server (`node tools/serve.js`) and opens http://localhost:8765/. Nothing is fetched from the internet while you use it: the map, fonts and place index are all local files. (Opening `index.html` directly works for everything except the map, because browsers block the range reads it needs on `file://`.)

First-time setup if `data/tiles/world.pmtiles` is missing: `node tools/map-tiles.js world`.

## Workflow

1. **Load an image**: open, drag-drop or paste. If the JPEG has EXIF time/GPS it is shown, so you can check it against the shadow.
2. **Measure**: click **Place points**, then click the object's **base** and its **top**. The shadow tip is **auto-detected**. Drag any point (a magnifier appears) or nudge it with the arrow keys if it's off. The detector sensitivity slider and the shadow mask overlay help when it misfires.
3. **Enter what you know**: date, time (± uncertainty), time zone, location (type it, pick it on the map, or search a town and click **Use as known location**).
4. **Read the answer** in the results panel and on the map.

| You know | You get |
|---|---|
| date + time | location: a point (with elevation + direction), a circle (elevation only) or a line (direction only), plus an uncertainty region |
| date + time + location | verification: predicted vs measured shadow, drawn on the image as a green “expected” line |
| location + date | the matching time(s) of day, with tolerance windows |
| location only | matching dates across a year (chart + table) |
| date only | a track of possible locations for each time of day |

## Measuring

- **Sun elevation** = atan(height / shadow length), from the pixel ratio or from the real lengths if you know them.
- **Sun azimuth** = shadow bearing + 180°. Enter the bearing the shadow points toward (from a map of the scene or a compass). Without it you get a circle of possible locations rather than a point.

## Offline map

The map is [MapLibre GL](https://maplibre.org/) rendering OpenStreetMap vector tiles in the [Protomaps](https://protomaps.com/) basemap style, read from local `.pmtiles` files. No tile server, no API key.

- `data/tiles/world.pmtiles`: the whole world at zoom 0-8 (~570 MB): countries, cities, towns, main roads.
- Street-level areas (zoom 9-15: streets, buildings, every named place) are added per region:

```
node tools/map-tiles.js area carcassonne 43.21 2.35 50     # 50 km square around a point (~60 MB)
node tools/map-tiles.js area france -5.2,42.3,8.3,51.1     # bounding box w,s,e,n (~8 GB)
node tools/map-tiles.js list
node tools/map-tiles.js remove carcassonne
```

  This downloads only that slice of the latest Protomaps planet build (once), using the official pmtiles CLI, which is fetched into `tools/bin/` on first use. Reload the app afterwards.
- `data/places.js`: GeoNames cities500 (~227,000 places, population ≥ 500) for the map search and the "near …" hint on each location fix. Rebuild with `tools/build-places.js`.
- Libraries, fonts and sprites are vendored in `vendor/` (MapLibre GL 5, pmtiles 4, @protomaps/basemaps 5, Noto Sans glyphs).

Map data © OpenStreetMap contributors (ODbL); places © GeoNames (CC BY 4.0).

## Caveats

Assumes a vertical object on level ground. Photos are perspective-distorted, so widen the tolerances or use real lengths. The sun model is NOAA/Meeus (≈0.01°) with refraction; measurement error dominates. Use **Demo** to try a synthetic photo with a known answer.

## Files

- `js/astro.js`: sun position, subsolar point, spherical geometry, inverse location solver
- `js/solver.js`: combines measurements and known data into answers
- `js/shadow-detect.js`: automatic shadow-tip detection (local-contrast threshold + ray casting)
- `js/exif.js`: minimal JPEG EXIF reader
- `js/app.js`: UI and image viewer
- `js/mapview.js`: MapLibre map, analysis overlays, place search
- `tools/serve.js`: local server (range requests for .pmtiles)
- `tools/map-tiles.js`: download the world map or street-level areas
- `tools/build-places.js`: rebuild `data/places.js` from GeoNames
- `vendor/`: MapLibre, pmtiles, Protomaps style, fonts, sprites
- `js/demo.js`: synthetic demo photo
