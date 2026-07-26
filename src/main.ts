import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";

import { Map as MapLibreMap } from "maplibre-gl";
import type { IControl } from "maplibre-gl";
import { MapboxOverlay } from "@deck.gl/mapbox";
import { ScatterplotLayer, ArcLayer } from "deck.gl";
import type { Feature, FeatureCollection, Point } from "geojson";

import stationsGeoJson from "./data/stockholm-transit-stations.json";
import {
  hourlyPulse,
  netFlow,
  commuteDirection,
  dayTypeFor,
  MODE_COLOR,
  type DayType,
  type StationProperties,
} from "./pulse";
import { createTrendsPanel } from "./trends";

type StationFeature = Feature<Point, StationProperties>;
type LngLat = [number, number];

const stations = (stationsGeoJson as FeatureCollection<Point, StationProperties>)
  .features as StationFeature[];

// Diverging: net boarding (red pole) <-> net alighting (blue pole), neutral
// gray at a balanced/quiet station. Same poles as the reference palette's
// dark-mode categorical red/blue steps, reused here for the diverging pair.
const FLOW_NEUTRAL: [number, number, number] = [56, 56, 53];
const FLOW_BOARDING: [number, number, number] = [230, 103, 103];
const FLOW_ALIGHTING: [number, number, number] = [57, 135, 229];

function netFlowColor(value: number): [number, number, number] {
  const t = Math.min(1, Math.abs(value));
  const pole = value >= 0 ? FLOW_BOARDING : FLOW_ALIGHTING;
  return [
    Math.round(FLOW_NEUTRAL[0] + (pole[0] - FLOW_NEUTRAL[0]) * t),
    Math.round(FLOW_NEUTRAL[1] + (pole[1] - FLOW_NEUTRAL[1]) * t),
    Math.round(FLOW_NEUTRAL[2] + (pole[2] - FLOW_NEUTRAL[2]) * t),
  ];
}

const cityHub =
  stations.find((f) => f.properties.name === "T-Centralen") ?? stations[0];
const cityHubPosition = cityHub.geometry.coordinates as LngLat;

function bearingFrom(origin: LngLat, coords: LngLat): number {
  const [lng, lat] = coords;
  const dLng = ((lng - origin[0]) * Math.PI) / 180;
  const lat1 = (origin[1] * Math.PI) / 180;
  const lat2 = (lat * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// The farthest metro/rail stations per 45° compass sector around T-Centralen,
// so commute flows radiate in every direction instead of clustering wherever
// the single longest lines happen to run (west/northwest, in Stockholm's case).
const SECTOR_COUNT = 8;
const STATIONS_PER_SECTOR = 2;
const cityCommuterHubs: StationFeature[] = Array.from({ length: SECTOR_COUNT }, (_, sector) =>
  stations
    .filter(
      (f) =>
        (f.properties.mode === "metro" || f.properties.mode === "rail") &&
        f.properties.dist_km > 3 &&
        Math.floor(
          bearingFrom(cityHubPosition, f.geometry.coordinates as LngLat) / (360 / SECTOR_COUNT),
        ) === sector,
    )
    .sort((a, b) => b.properties.dist_km - a.properties.dist_km)
    .slice(0, STATIONS_PER_SECTOR),
).flat();

// Multiple travelling dots per arc, evenly staggered so the stream reads as
// continuous rather than a single dot lapping the route.
const DOTS_PER_ARC = 4;
type FlowPoint = { hub: StationFeature; phaseOffset: number };
function buildFlowPoints(hubs: StationFeature[]): FlowPoint[] {
  return hubs.flatMap((hub) =>
    Array.from({ length: DOTS_PER_ARC }, (_, i) => ({
      hub,
      phaseOffset: i / DOTS_PER_ARC,
    })),
  );
}

// The flow arcs' hub-and-spoke center and its spokes. Citywide, that's
// T-Centralen and the farthest station per compass sector; zoomed into an
// area, updateScope() swaps these for a local hub picked from what's on
// screen, so the flow shown always matches the current viewport.
let activeHubPosition: LngLat = cityHubPosition;
let activeCommuterHubs: StationFeature[] = cityCommuterHubs;
let activeFlowPoints: FlowPoint[] = buildFlowPoints(cityCommuterHubs);

const map = new MapLibreMap({
  container: "map",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [18.0, 59.335],
  zoom: 10.3,
  pitch: 35,
  attributionControl: { compact: true },
});

const overlay = new MapboxOverlay({ interleaved: true, layers: [] });
map.addControl(overlay as unknown as IControl);

const trendsPanel = createTrendsPanel(stations);

// Past this zoom the user has clearly zoomed into a specific area rather
// than looking at the city as a whole (the initial view sits at 10.3), so
// both the trend panel and the flow arcs switch from the citywide picture to
// just what's on screen. Zooming back out below the threshold restores both.
const AREA_ZOOM_THRESHOLD = 12;
const MAX_LOCAL_SPOKES = 16;

// The station closest to the geometric centroid of what's in view — stands
// in for "the local hub" the same way T-Centralen stands in for the city.
function pickLocalHub(inView: StationFeature[]): StationFeature {
  const centroid: LngLat = [
    inView.reduce((sum, f) => sum + (f.geometry.coordinates as LngLat)[0], 0) / inView.length,
    inView.reduce((sum, f) => sum + (f.geometry.coordinates as LngLat)[1], 0) / inView.length,
  ];
  return inView.reduce((closest, f) => {
    const d = (a: StationFeature) => {
      const [lng, lat] = a.geometry.coordinates as LngLat;
      return (lng - centroid[0]) ** 2 + (lat - centroid[1]) ** 2;
    };
    return d(f) < d(closest) ? f : closest;
  }, inView[0]);
}

let flowScopeLabel = "citywide flow";

function resetToCityScope(label: string) {
  trendsPanel.setStations(stations, label);
  activeHubPosition = cityHubPosition;
  activeCommuterHubs = cityCommuterHubs;
  activeFlowPoints = buildFlowPoints(cityCommuterHubs);
  flowScopeLabel = "citywide flow";
}

function updateScope() {
  if (map.getZoom() < AREA_ZOOM_THRESHOLD) {
    resetToCityScope("Citywide");
    return;
  }
  const bounds = map.getBounds();
  const west = bounds.getWest();
  const east = bounds.getEast();
  const south = bounds.getSouth();
  const north = bounds.getNorth();
  const inView = stations.filter((s) => {
    const [lng, lat] = s.geometry.coordinates as LngLat;
    return lng >= west && lng <= east && lat >= south && lat <= north;
  });
  if (inView.length < 2) {
    resetToCityScope("Citywide (no stations in view)");
    return;
  }
  trendsPanel.setStations(inView, `This area (${inView.length} stations)`);

  const localHub = pickLocalHub(inView);
  activeHubPosition = localHub.geometry.coordinates as LngLat;
  activeCommuterHubs = inView
    .filter((f) => f !== localHub)
    .sort((a, b) => {
      const dist = (f: StationFeature) => {
        const [lng, lat] = f.geometry.coordinates as LngLat;
        return (lng - activeHubPosition[0]) ** 2 + (lat - activeHubPosition[1]) ** 2;
      };
      return dist(b) - dist(a);
    })
    .slice(0, MAX_LOCAL_SPOKES);
  activeFlowPoints = buildFlowPoints(activeCommuterHubs);
  flowScopeLabel = `local flow · ${localHub.properties.name}`;
}
map.on("moveend", updateScope);

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// t: 0 = at the suburb end, 1 = at T-Centralen, regardless of travel direction.
function positionAlongArc(from: LngLat, to: LngLat, t: number): [number, number, number] {
  const lng = lerp(from[0], to[0], t);
  const lat = lerp(from[1], to[1], t);
  const altitude = Math.sin(t * Math.PI) * 900; // mirrors the arcs' vertical bulge
  return [lng, lat, altitude];
}

function render(hourFloat: number, flowPhase: number, dayType: DayType) {
  const direction = commuteDirection(hourFloat);

  const scatter = new ScatterplotLayer<StationFeature>({
    id: "stations",
    data: stations,
    getPosition: (d) => d.geometry.coordinates as LngLat,
    // Size = total passenger volume (boarding + alighting); color = which
    // way that volume currently leans (red boarding, blue alighting, gray
    // balanced/quiet).
    getRadius: (d) => 40 + hourlyPulse(d.properties, hourFloat, dayType) * 260,
    getFillColor: (d) => [...netFlowColor(netFlow(d.properties, hourFloat, dayType)), 210],
    radiusUnits: "meters",
    pickable: true,
    updateTriggers: { getRadius: [dayType], getFillColor: [dayType] },
  });

  const arcs = new ArcLayer<StationFeature>({
    id: "flows",
    data: activeCommuterHubs,
    getSourcePosition: (d) =>
      direction === "inbound"
        ? (d.geometry.coordinates as LngLat)
        : activeHubPosition,
    getTargetPosition: (d) =>
      direction === "inbound"
        ? activeHubPosition
        : (d.geometry.coordinates as LngLat),
    getWidth: (d) => 1 + hourlyPulse(d.properties, hourFloat, dayType) * 6,
    getSourceColor: (d) => [...MODE_COLOR[d.properties.mode], 90],
    getTargetColor: [255, 255, 255, 40],
    getHeight: 0.35,
    updateTriggers: { getWidth: [dayType] },
  });

  // Speed and brightness of the travelling dots track the modelled pulse, so
  // rush hour reads as a faster, denser, brighter stream.
  const flowDots = new ScatterplotLayer<FlowPoint>({
    id: "flow-dots",
    data: activeFlowPoints,
    getPosition: (d) => {
      const pulse = hourlyPulse(d.hub.properties, hourFloat, dayType);
      const speed = 0.15 + pulse * 0.35; // laps per second
      const laneT = ((flowPhase * speed + d.phaseOffset) % 1 + 1) % 1;
      // laneT runs suburb(0) -> center(1); flip which end that is by direction.
      const t = direction === "inbound" ? laneT : 1 - laneT;
      const from = activeHubPosition;
      const to = d.hub.geometry.coordinates as LngLat;
      return positionAlongArc(from, to, 1 - t);
    },
    getRadius: (d) => 60 + hourlyPulse(d.hub.properties, hourFloat, dayType) * 90,
    getFillColor: (d) => [...MODE_COLOR[d.hub.properties.mode], 230],
    radiusUnits: "meters",
    updateTriggers: {
      getPosition: [flowPhase, hourFloat, direction, dayType],
      getRadius: [dayType],
    },
  });

  overlay.setProps({ layers: [arcs, flowDots, scatter] });
}

const slider = document.querySelector<HTMLInputElement>("#hour-slider")!;
const clock = document.querySelector<HTMLDivElement>("#clock")!;
const directionLabel = document.querySelector<HTMLSpanElement>("#direction-label")!;
const flowScopeEl = document.querySelector<HTMLDivElement>("#flow-scope-label")!;
const playBtn = document.querySelector<HTMLButtonElement>("#play-btn")!;
const dayButtons = document.querySelectorAll<HTMLButtonElement>(".day-btn");

let selectedDay = "Mon";
dayButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    selectedDay = btn.dataset.day!;
    dayButtons.forEach((b) => b.classList.toggle("active", b === btn));
  });
});

function minutesToLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.floor(minutes % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

let playing = true;
const MINUTES_PER_SECOND = 8;

// The authoritative clock. The <input type="range"> element snaps any value
// assigned to it to the nearest whole step, so it can only be used to DISPLAY
// the time — reading it back each frame as the source of truth means every
// sub-integer fractional advance gets rounded away before it can accumulate,
// and the clock never moves past its starting minute.
let minutes = Number(slider.value);

let lastTs = 0;
function frame(ts: number) {
  if (!lastTs) lastTs = ts;
  const dtSeconds = (ts - lastTs) / 1000;
  lastTs = ts;

  if (playing) {
    minutes = (minutes + dtSeconds * MINUTES_PER_SECOND) % 1440;
    slider.value = String(minutes);
  }

  const hourFloat = minutes / 60;
  const dayType = dayTypeFor(selectedDay);
  clock.textContent = minutesToLabel(minutes);
  const direction = commuteDirection(hourFloat);
  directionLabel.textContent =
    dayType === "weekend"
      ? "weekend — no commute peaks"
      : direction === "inbound"
        ? "morning inbound → center"
        : "evening outbound ← center";
  flowScopeEl.textContent = flowScopeLabel;

  render(hourFloat, ts / 1000, dayType);
  trendsPanel.update(hourFloat, dayType);
  // MapLibre only repaints an interleaved custom layer as part of its own
  // render cycle (camera move, source update, ...). Nothing here moves the
  // camera, so without an explicit nudge the canvas can silently stop
  // reflecting new deck.gl layer props even though this loop keeps computing
  // them correctly every frame.
  map.triggerRepaint();
  requestAnimationFrame(frame);
}

slider.addEventListener("input", () => {
  playing = false;
  playBtn.textContent = "▶ Play";
  minutes = Number(slider.value);
});

playBtn.addEventListener("click", () => {
  playing = !playing;
  playBtn.textContent = playing ? "⏸ Pause" : "▶ Play";
});

playBtn.textContent = playing ? "⏸ Pause" : "▶ Play";
map.on("load", () => {
  updateScope();
  requestAnimationFrame(frame);
});
