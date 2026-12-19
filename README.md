<p align="center">
  <img src="assets/icon.svg" width="80" height="80" alt="ShadowOSINT logo">
</p>

<h1 align="center">ShadowOSINT</h1>

<p align="center">
  <b>Work out where, or when, a photo was taken from an object and its shadow.</b><br>
  Runs entirely in your browser and offline. No uploads, no API keys, no tile server.
</p>

<p align="center">
  <img src="docs/screenshot-fix.png" alt="ShadowOSINT estimating a location from a shadow in a hotel forecourt photo" width="900">
</p>

A shadow is a sundial. The length of a shadow compared with the height of the thing casting it gives the **sun's elevation**. The direction it points gives the **sun's azimuth**. The sun is only at a given elevation and azimuth at particular places and times, so those angles can be turned into a **location**, or checked against a **claimed time and place**.

ShadowOSINT does that maths (NOAA/Meeus solar model, about 0.01° accuracy, with atmospheric refraction) and draws the answer on an offline map.

## What you can do with it

| You know | You get |
|---|---|
| **Date + time** | **Where**: a single point (if you also know the shadow's compass bearing), a circle of possible locations (elevation only) or a line (direction only), with an uncertainty region |
| **Date + time + location** | **Verification**: predicted vs measured sun angles, and the expected shadow drawn on the photo, to check a claim about when and where a photo was taken |
| **Location + date** | **When**: the time(s) of day that match the shadow, with tolerance windows |
| **Location only** | **Which dates**: matching dates across a year (chart and table) |
| **Date only** | A track of possible locations for each time of day |
| **Nothing** | The sun's **elevation and azimuth** at the moment of the photo |

## Example: finding where a photo was taken

The bundled demo is a photo of a hotel forecourt, taken in Carcassonne, France at 13:34 on 28 July 2022. Click **Demo** to load it.

**1. Measure.** Mark the base and top of a vertical object (here a bollard). The shadow tip is auto-detected, and you can drag any point to adjust it. With a date and time entered but no shadow direction, the location lies on a circle:

<p align="center">
  <img src="docs/screenshot-circle.png" alt="Elevation-only result: a circle of possible locations on the map" width="900">
</p>

**2. Add the shadow direction.** Enter the compass bearing the shadow points toward (from a map of the scene, or a compass). The circle collapses to a point with an uncertainty region. In the demo the fix lands in southern France, about 60 km from the true location, which is within the tolerance of a pixel-ratio measurement from a perspective photo:

<p align="center">
  <img src="docs/screenshot-fix.png" alt="Location fix with uncertainty region in southern France" width="900">
</p>

**3. Or verify a claim.** Tick **Known location** and the tool predicts the sun for that place and time and compares it with what the shadow shows:

<p align="center">
  <img src="docs/screenshot-verify.png" alt="Verification mode: the known location is shown and predicted sun angles are compared with the measurement" width="900">
</p>

> Predicted sun at the known place and time: elevation 65.2°, azimuth 166.9°. Measured elevation differs by -0.6°. Measured azimuth differs by 0.1°.
> **Consistent: the shadow matches the claimed time and place within tolerance.**

## Quick start

You need [Node.js](https://nodejs.org/). There are no dependencies to install.

```
git clone https://github.com/LoganMee/shadowOSINT.git
cd shadowOSINT
node tools/map-tiles.js world     # one-time, ~570 MB, for the offline map
```

Then start it:

- **Windows:** double-click `start.cmd`
- **macOS / Linux:** `./start.sh`
- **Any platform:** `node tools/serve.js 8765` and open http://localhost:8765/

The map, fonts and place index are all local files. Nothing is fetched from the internet while you use it. Opening `index.html` directly works for everything except the map, because browsers block the range reads it needs on `file://`.

## Workflow

1. **Load an image**: open, drag-drop or paste. If the JPEG has EXIF time and GPS data it is shown, so you can check it against the shadow.
2. **Measure**: click **Place points**, then click the object's **base** and its **top**. The shadow tip is auto-detected. Drag any point (a magnifier appears) or nudge it with the arrow keys. The detector sensitivity slider and the shadow mask overlay help when it misfires.
3. **Enter what you know**: date, time (± uncertainty), time zone, location (type it, pick it on the map, or search a town and click **Use as known location**).
4. **Read the answer** in the results panel and on the map. **Export PNG** saves the annotated photo, and **Copy report** copies the numbers.

## Measuring well

- **Sun elevation** = atan(height / shadow length), from the pixel ratio, or from the real lengths if you know them. Real lengths are better, since photos are perspective-distorted.
- **Sun azimuth** = shadow bearing + 180°. Without a bearing you get a circle of possible locations rather than a point.
- **Mind the object's thickness.** The shadow of a thick object ends in a rounded cap that sticks out about one radius past the shadow of its centre line. If the auto-detected tip is at the outer end of the shadow, put the base and top on the object's shadow-side edge instead of its centre. For thin poles this doesn't matter.
- Assumes a **vertical object on level ground**. Widen the tolerances if the photo is taken at an angle or the ground slopes.
- Measurement error dominates the sun model's accuracy. Treat the output as a region, not a pin.

## Offline map

The map is [MapLibre GL](https://maplibre.org/) rendering OpenStreetMap vector tiles in the [Protomaps](https://protomaps.com/) basemap style, read from local `.pmtiles` files.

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

## Project layout

| Path | Purpose |
|---|---|
| `js/astro.js` | Sun position, subsolar point, spherical geometry, inverse location solver |
| `js/solver.js` | Combines measurements and known data into answers |
| `js/shadow-detect.js` | Automatic shadow-tip detection (local-contrast threshold + ray casting) |
| `js/exif.js` | Minimal JPEG EXIF reader |
| `js/app.js` | UI and image viewer |
| `js/mapview.js` | MapLibre map, analysis overlays, place search |
| `js/demo.js` | Synthetic demo photo generator |
| `tools/serve.js` | Local server (range requests for `.pmtiles`) |
| `tools/map-tiles.js` | Download the world map or street-level areas |
| `tools/build-places.js` | Rebuild `data/places.js` from GeoNames |
| `vendor/` | MapLibre, pmtiles, Protomaps style, fonts, sprites |

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Places © [GeoNames](https://www.geonames.org/) (CC BY 4.0). Basemap style by [Protomaps](https://protomaps.com/).
