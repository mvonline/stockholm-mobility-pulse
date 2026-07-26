export type Mode = "metro" | "rail" | "ferry" | "bus" | "other";

export interface StationProperties {
  name: string;
  mode: Mode;
  dist_km: number;
}

// Shared identity color per mode — reused everywhere a mode is drawn (map
// dots, flow arcs, legend, trend chart) so color always maps to the same
// entity across the app.
export const MODE_COLOR: Record<Mode, [number, number, number]> = {
  metro: [255, 92, 138],
  rail: [94, 198, 255],
  bus: [255, 209, 102],
  ferry: [111, 227, 180],
  other: [180, 180, 180],
};

// Relative throughput capacity per mode (metro moves the most people/hour).
const MODE_WEIGHT: Record<Mode, number> = {
  metro: 1.0,
  rail: 0.8,
  bus: 0.5,
  ferry: 0.35,
  other: 0.4,
};

// Weekends drop sharply for commuter modes but pick up for leisure ferry
// traffic (archipelago boats), on top of the shape change below.
const WEEKEND_MODE_MULTIPLIER: Record<Mode, number> = {
  metro: 0.7,
  rail: 0.75,
  bus: 0.6,
  ferry: 1.35,
  other: 0.75,
};

export type DayType = "weekday" | "weekend";

export function dayTypeFor(day: string): DayType {
  return day === "Sat" || day === "Sun" ? "weekend" : "weekday";
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// Gaussian bump around hour `mu`, wrapped across midnight so a peak near
// 23:30 still influences 00:30.
function wrappedGaussian(hour: number, mu: number, sigma: number): number {
  const d = Math.min(
    Math.abs(hour - mu),
    Math.abs(hour - mu + 24),
    Math.abs(hour - mu - 24),
  );
  return Math.exp(-(d * d) / (2 * sigma * sigma));
}

// Core-of-the-city stations (T-Centralen, Slussen, ...): busy most of the
// day with soft morning/evening lifts rather than sharp commuter spikes.
function centerCurveWeekday(hour: number): number {
  return (
    0.18 +
    0.55 * wrappedGaussian(hour, 13, 6) +
    0.45 * wrappedGaussian(hour, 8, 2) +
    0.55 * wrappedGaussian(hour, 17.5, 2.5)
  );
}

// Suburban/commuter stations: sharp double hump, quiet otherwise.
function suburbCurveWeekday(hour: number): number {
  return (
    0.05 +
    1.0 * wrappedGaussian(hour, 8, 1.3) +
    1.1 * wrappedGaussian(hour, 17.5, 1.6)
  );
}

// Weekends: no commute, so no double hump — a single broad late-morning to
// evening lift (brunch, shopping, days out) that's lower overall than a
// weekday rush but doesn't fully hollow out at midday like a weekday does.
function centerCurveWeekend(hour: number): number {
  return 0.14 + 0.6 * wrappedGaussian(hour, 15, 5);
}

function suburbCurveWeekend(hour: number): number {
  return 0.05 + 0.45 * wrappedGaussian(hour, 13.5, 4.5);
}

function suburbWeightFor(station: StationProperties): number {
  return clamp(station.dist_km / 9, 0, 1);
}

// The day/mode-independent shape of activity at this station and hour —
// factored out of hourlyPulse so netFlow() can reuse it as an intensity
// envelope without duplicating the curve logic.
function activityShape(station: StationProperties, hour: number, dayType: DayType): number {
  const suburbWeight = suburbWeightFor(station);
  const centerCurve = dayType === "weekend" ? centerCurveWeekend : centerCurveWeekday;
  const suburbCurve = dayType === "weekend" ? suburbCurveWeekend : suburbCurveWeekday;
  return (1 - suburbWeight) * centerCurve(hour) + suburbWeight * suburbCurve(hour);
}

/**
 * Synthetic 0..~1.6 "pulse" for a station at a given hour (0-23.99) and day
 * type. Not real ridership data — modelled from distance-to-center + transit
 * mode + weekday/weekend to approximate how commuter traffic breathes in and
 * out of the city. Represents total activity (boarding + alighting combined).
 */
export function hourlyPulse(
  station: StationProperties,
  hour: number,
  dayType: DayType = "weekday",
): number {
  const modeMultiplier =
    dayType === "weekend"
      ? (MODE_WEIGHT[station.mode] ?? 0.4) * (WEEKEND_MODE_MULTIPLIER[station.mode] ?? 0.75)
      : (MODE_WEIGHT[station.mode] ?? 0.4);
  return activityShape(station, hour, dayType) * modeMultiplier;
}

// Is this hour on the morning (outbound-to-center) or evening
// (outbound-from-center) side of the commute? Used to orient flow arcs.
export function commuteDirection(hour: number): "inbound" | "outbound" {
  return hour < 13 ? "inbound" : "outbound";
}

/**
 * Synthetic net boarding/alighting balance at a station, in [-1, 1].
 * +1 = purely passengers boarding (leaving from here), -1 = purely
 * alighting (arriving here), 0 = balanced or too quiet to have a clear
 * direction. Suburbs board in the morning and alight in the evening;
 * the city center is the mirror image.
 */
export function netFlow(station: StationProperties, hour: number, dayType: DayType = "weekday"): number {
  const signedSuburb = suburbWeightFor(station) * 2 - 1; // -1 center .. +1 suburb
  const direction = commuteDirection(hour);
  const sign = direction === "inbound" ? signedSuburb : -signedSuburb;
  const intensity = clamp(activityShape(station, hour, dayType) / 1.3, 0, 1);
  return sign * intensity;
}
