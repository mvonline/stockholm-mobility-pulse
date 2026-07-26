# Stockholm Mobility Pulse

A small standalone demo inspired by [GeoLibre](https://github.com/opengeos/GeoLibre):
same open-source mapping stack (MapLibre GL JS + deck.gl + a free vector
basemap), applied to one focused idea instead of a general-purpose map editor.

**The idea:** render Stockholm's public transit network as a living, breathing
system. Drag the time slider (or hit Play) through a day and watch:

- Commuter flow arcs and travelling dots sweep *into* the city center in the
  morning and back *out* toward the suburbs in the evening.
- Every station's **circle size** track its modelled total passenger volume,
  and its **color** the net boarding (red) vs. alighting (blue) balance at
  that hour — gray means balanced or quiet.
- A day-of-week picker (Mon–Sun) switches the whole simulation between a
  weekday commute pattern and a flatter weekend one.
- A bottom-right panel charts and tables the weekday-vs-weekend trend per
  transit mode, always comparing both regardless of which day is selected for
  the map.
- **Zoom into a neighborhood** (past zoom 12) and both the flow arcs and the
  trend panel rescope to just that area — arcs re-center on a local hub (the
  station closest to the viewport's centroid) instead of T-Centralen, and the
  trend chart/table recompute from only the stations on screen. Zoom back out
  and both revert to the citywide view. The label under the play controls
  ("citywide flow" / "local flow · &lt;station&gt;") always shows which mode
  is active.

## Data

- **Station locations are real** — 198 Stockholm-area metro, rail, ferry and
  bus-hub stations pulled from OpenStreetMap via the Overpass API
  (`src/data/stockholm-transit-stations.json`).
- **Hourly pulse, boarding/alighting balance, and weekday/weekend curves are
  all synthetic** (`src/pulse.ts`) — modelled from station mode (metro moves
  more people than a ferry), distance from T-Centralen (suburbs get a sharp
  double-hump commuter curve on weekdays; the center stays busier all day),
  and day type (weekends drop the commute humps for a single broad
  midday/afternoon lift, with less metro/rail/bus and more leisure ferry
  traffic). This is **not** live SL ridership data — Stockholm's real transit
  API (Trafiklab) requires a registered key and isn't wired up here. Swapping
  the model in `pulse.ts` for a real feed would be the natural next step.

## Run it

```bash
npm install
npm run dev
```

Open the printed localhost URL, then drag the slider (or hit Play) to scrub
through the day, and use the Mon–Sun buttons to compare weekday vs. weekend.

## Stack

- [MapLibre GL JS](https://maplibre.org/) — basemap ([OpenFreeMap](https://openfreemap.org/) "Liberty" style)
- [deck.gl](https://deck.gl/) (`ScatterplotLayer` + `ArcLayer` via `@deck.gl/mapbox`) — the pulse/flow overlay and the SVG trend chart's data
- Vite + TypeScript, no framework

Pinned to `maplibre-gl@^5` — `@deck.gl/mapbox@9.3.7`'s custom-layer integration
does not yet support maplibre-gl v6's transform API.

Note: `@deck.gl/mapbox`'s "interleaved" custom layer only repaints as part of
MapLibre's own render cycle (camera move, source update, ...). Since nothing
here moves the camera, the animation loop in `main.ts` explicitly calls
`map.triggerRepaint()` every frame — without it the canvas silently stops
reflecting new layer props even though the JS state keeps updating correctly.
