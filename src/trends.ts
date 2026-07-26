import type { Feature, Point } from "geojson";
import { hourlyPulse, MODE_COLOR, type DayType, type Mode, type StationProperties } from "./pulse";

type StationFeature = Feature<Point, StationProperties>;

const MODES: Mode[] = ["metro", "rail", "bus", "ferry"];
const DAY_TYPES: DayType[] = ["weekday", "weekend"];
const MODE_LABEL: Record<Mode, string> = {
  metro: "Metro",
  rail: "Rail",
  bus: "Bus",
  ferry: "Ferry",
  other: "Other",
};

const SAMPLE_COUNT = 48; // every 30 minutes, closed loop (0h..24h inclusive)

const SVG_NS = "http://www.w3.org/2000/svg";
const WIDTH = 280;
const HEIGHT = 130;
const MARGIN = { top: 16, right: 42, bottom: 18, left: 6 };
const INNER_WIDTH = WIDTH - MARGIN.left - MARGIN.right;
const INNER_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom;

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

function rgb([r, g, b]: [number, number, number]): string {
  return `rgb(${r}, ${g}, ${b})`;
}

export function createTrendsPanel(allStations: StationFeature[]) {
  let stationsByMode: Record<Mode, StationFeature[]>;
  let curves: Record<DayType, Record<Mode, number[]>>;
  let maxValue: number;
  let modeMaxOverall: Record<Mode, number>;

  function modeAverage(mode: Mode, hourFloat: number, dayType: DayType): number {
    const group = stationsByMode[mode];
    if (group.length === 0) return 0;
    let sum = 0;
    for (const s of group) sum += hourlyPulse(s.properties, hourFloat, dayType);
    return sum / group.length;
  }

  // Recomputed whenever the station subset changes (e.g. map zoomed to an
  // area) — the curves only depend on the (static) model + which stations
  // are in scope, so they're sampled once per subset rather than per frame.
  function recompute(stations: StationFeature[]) {
    stationsByMode = { metro: [], rail: [], bus: [], ferry: [], other: [] };
    for (const s of stations) stationsByMode[s.properties.mode].push(s);

    curves = {
      weekday: { metro: [], rail: [], bus: [], ferry: [], other: [] },
      weekend: { metro: [], rail: [], bus: [], ferry: [], other: [] },
    };
    for (const dayType of DAY_TYPES) {
      for (const mode of MODES) {
        for (let i = 0; i <= SAMPLE_COUNT; i++) {
          curves[dayType][mode].push(modeAverage(mode, (i * 24) / SAMPLE_COUNT, dayType));
        }
      }
    }
    // Shared scale across weekday AND weekend so the two are visually comparable.
    maxValue = Math.max(...DAY_TYPES.flatMap((d) => MODES.flatMap((m) => curves[d][m])), 0.001);
    modeMaxOverall = {} as Record<Mode, number>;
    for (const mode of MODES) {
      modeMaxOverall[mode] = Math.max(...DAY_TYPES.flatMap((d) => curves[d][mode]), 0.001);
    }
  }
  recompute(allStations);

  const xForHour = (hour: number) => MARGIN.left + (hour / 24) * INNER_WIDTH;
  const yForValue = (value: number) =>
    MARGIN.top + INNER_HEIGHT - (value / maxValue) * INNER_HEIGHT;

  const chartContainer = document.querySelector<HTMLDivElement>("#trend-chart-container")!;
  const svg = svgEl("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, width: WIDTH, height: HEIGHT });
  chartContainer.appendChild(svg);

  // Gridlines + hour ticks (recessive: thin, muted, behind the data).
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const y = MARGIN.top + INNER_HEIGHT * frac;
    svg.appendChild(
      svgEl("line", {
        x1: MARGIN.left,
        x2: MARGIN.left + INNER_WIDTH,
        y1: y,
        y2: y,
        stroke: "rgba(255,255,255,0.08)",
        "stroke-width": 1,
      }),
    );
  }
  for (const hour of [0, 6, 12, 18, 24]) {
    const x = xForHour(hour);
    const label = svgEl("text", {
      x,
      y: HEIGHT - 4,
      "font-size": 9,
      fill: "#7d818c",
      "text-anchor": hour === 24 ? "end" : hour === 0 ? "start" : "middle",
    });
    label.textContent = String(hour).padStart(2, "0");
    svg.appendChild(label);
  }

  // The chart title doubles as the active filter readout.
  const filterLabel = svgEl("text", {
    id: "trend-filter-label",
    x: MARGIN.left,
    y: 10,
    "font-size": 9,
    fill: "#7d818c",
  });
  svg.appendChild(filterLabel);

  // One polyline per mode — its points get swapped to the selected day
  // type's curve on change, so the chart filters along with the day picker.
  const polylines: Record<Mode, SVGPolylineElement> = {} as Record<Mode, SVGPolylineElement>;
  for (const mode of MODES) {
    polylines[mode] = svgEl("polyline", {
      points: "",
      fill: "none",
      stroke: rgb(MODE_COLOR[mode]),
      "stroke-width": 2,
      "stroke-linejoin": "round",
    });
    svg.appendChild(polylines[mode]);
  }

  function pointsFor(dayType: DayType, mode: Mode): string {
    return curves[dayType][mode]
      .map((v, i) => `${xForHour((i * 24) / SAMPLE_COUNT)},${yForValue(v)}`)
      .join(" ");
  }

  // Dynamic: current-time marker line, plus a live dot per mode on the
  // currently filtered curve.
  const timeMarker = svgEl("line", {
    x1: 0,
    x2: 0,
    y1: MARGIN.top,
    y2: MARGIN.top + INNER_HEIGHT,
    stroke: "rgba(255,255,255,0.5)",
    "stroke-width": 1,
    "stroke-dasharray": "3,3",
  });
  svg.appendChild(timeMarker);

  const markers: Record<Mode, SVGCircleElement> = {} as Record<Mode, SVGCircleElement>;
  const labels: Record<Mode, SVGTextElement> = {} as Record<Mode, SVGTextElement>;
  for (const mode of MODES) {
    markers[mode] = svgEl("circle", { cx: 0, cy: 0, r: 3, fill: rgb(MODE_COLOR[mode]) });
    svg.appendChild(markers[mode]);
    labels[mode] = svgEl("text", {
      x: 0,
      y: 0,
      "font-size": 9,
      fill: "#c4c8d1",
      "dominant-baseline": "middle",
    });
    labels[mode].textContent = MODE_LABEL[mode];
    svg.appendChild(labels[mode]);
  }

  // Table: always shows BOTH day types side by side, independent of which
  // one is currently driving the map animation — this is the direct
  // weekday-vs-weekend comparison the chart's shared scale only shows visually.
  const table = document.querySelector<HTMLTableElement>("#trend-table")!;
  table.innerHTML = `
    <thead><tr><th>Mode</th><th>Weekday</th><th>Weekend</th><th>Diff</th></tr></thead>
    <tbody>
      ${MODES.map(
        (mode) => `
        <tr data-mode="${mode}">
          <td><span class="swatch" style="background:${rgb(MODE_COLOR[mode])}"></span>${MODE_LABEL[mode]}</td>
          <td class="trend-weekday">–</td>
          <td class="trend-weekend">–</td>
          <td class="trend-diff">–</td>
        </tr>`,
      ).join("")}
    </tbody>
  `;
  const rows: Record<Mode, HTMLTableRowElement> = {} as Record<Mode, HTMLTableRowElement>;
  for (const mode of MODES) {
    rows[mode] = table.querySelector<HTMLTableRowElement>(`tr[data-mode="${mode}"]`)!;
  }

  const MIN_LABEL_GAP = 10;
  const panelTitle = document.querySelector<HTMLHeadingElement>("#trends-panel h2")!;
  let renderedDayType: DayType | null = null;
  let scopeLabel = "Citywide";
  let redrawPending = true;

  function redraw(selectedDayType: DayType) {
    renderedDayType = selectedDayType;
    redrawPending = false;
    for (const mode of MODES) {
      polylines[mode].setAttribute("points", pointsFor(selectedDayType, mode));
    }
    filterLabel.textContent =
      selectedDayType === "weekend" ? "Filtered: weekend" : "Filtered: weekday";
    panelTitle.textContent = `24h trend by mode — ${scopeLabel}`;
  }

  // Called when the map viewport changes scope (zoomed to an area vs.
  // citywide). Recomputes the curves from just the stations now in view and
  // forces a redraw even if the day-type filter didn't change.
  function setStations(stations: StationFeature[], label: string) {
    recompute(stations);
    scopeLabel = label;
    redrawPending = true;
  }

  function update(hourFloat: number, selectedDayType: DayType) {
    if (redrawPending || renderedDayType !== selectedDayType) {
      redraw(selectedDayType);
    }

    const x = xForHour(hourFloat % 24);
    timeMarker.setAttribute("x1", String(x));
    timeMarker.setAttribute("x2", String(x));

    // Markers stay at their true data position; only the text labels get
    // nudged apart when curves converge, so labels never overlap each other.
    const trueY: Partial<Record<Mode, number>> = {};
    for (const mode of MODES) {
      trueY[mode] = yForValue(modeAverage(mode, hourFloat, selectedDayType));
    }
    const order = [...MODES].sort((a, b) => trueY[a]! - trueY[b]!);
    const labelY: Partial<Record<Mode, number>> = { ...trueY };
    for (let i = 1; i < order.length; i++) {
      const prev = order[i - 1];
      const cur = order[i];
      if (labelY[cur]! - labelY[prev]! < MIN_LABEL_GAP) {
        labelY[cur] = labelY[prev]! + MIN_LABEL_GAP;
      }
    }

    for (const mode of MODES) {
      const weekdayNow = modeAverage(mode, hourFloat, "weekday");
      const weekendNow = modeAverage(mode, hourFloat, "weekend");

      markers[mode].setAttribute("cx", String(x));
      markers[mode].setAttribute("cy", String(trueY[mode]));
      labels[mode].setAttribute("x", String(Math.min(x + 6, WIDTH - MARGIN.right + 34)));
      labels[mode].setAttribute("y", String(labelY[mode]));

      const weekdayPercent = Math.round((weekdayNow / modeMaxOverall[mode]) * 100);
      const weekendPercent = Math.round((weekendNow / modeMaxOverall[mode]) * 100);
      const diffPercent =
        weekendNow > 0.001 ? Math.round(((weekdayNow - weekendNow) / weekendNow) * 100) : 0;

      const row = rows[mode];
      row.querySelector(".trend-weekday")!.textContent = `${weekdayPercent}%`;
      row.querySelector(".trend-weekend")!.textContent = `${weekendPercent}%`;
      row.querySelector(".trend-diff")!.textContent =
        diffPercent === 0 ? "≈" : diffPercent > 0 ? `+${diffPercent}%` : `${diffPercent}%`;
    }
  }

  return { update, setStations };
}
