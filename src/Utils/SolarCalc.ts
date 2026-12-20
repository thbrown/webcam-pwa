/**
 * Sun position and event times using the NOAA Solar Calculator equations
 * (https://gml.noaa.gov/grad/solcalc/calcdetails.html), which are based on
 * Jean Meeus, "Astronomical Algorithms". Accuracy is well under a minute for
 * latitudes within +/-72 degrees, versus the ~1-2 minute errors of the
 * simplified algorithm in suncalc.
 *
 * Event times are solved iteratively: the sun's declination and the equation
 * of time are evaluated at the event itself, not at noon.
 */

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const toJulianCentury = (ms: number) =>
  (ms / DAY_MS + 2440587.5 - 2451545) / 36525;

const mod = (a: number, n: number) => ((a % n) + n) % n;
/** Wrap degrees to [-180, 180) */
const wrap180 = (deg: number) => mod(deg + 180, 360) - 180;

type SunState = {
  /** Declination, radians */
  declination: number;
  /** Equation of time, minutes */
  equationOfTime: number;
};

export const sunState = (ms: number): SunState => {
  const T = toJulianCentury(ms);
  const L0 = mod(280.46646 + T * (36000.76983 + T * 0.0003032), 360);
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    Math.sin(M * RAD) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M * RAD) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const meanObliq =
    23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const obliq = meanObliq + 0.00256 * Math.cos(omega * RAD);

  const declination = Math.asin(
    Math.sin(obliq * RAD) * Math.sin(appLong * RAD)
  );
  const y = Math.tan((obliq / 2) * RAD) ** 2;
  const eqRad =
    y * Math.sin(2 * L0 * RAD) -
    2 * e * Math.sin(M * RAD) +
    4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD) -
    0.5 * y * y * Math.sin(4 * L0 * RAD) -
    1.25 * e * e * Math.sin(2 * M * RAD);
  return { declination, equationOfTime: 4 * (eqRad / RAD) };
};

/** Sun hour angle (degrees, 0 at solar noon, negative in the morning) at a time */
const hourAngleAt = (ms: number, longitude: number): number => {
  const { equationOfTime } = sunState(ms);
  const utcMinutes = mod(ms, DAY_MS) / MINUTE_MS;
  const trueSolarMinutes = utcMinutes + equationOfTime + 4 * longitude;
  return wrap180(trueSolarMinutes / 4 - 180);
};

/** Sun elevation above the horizon in degrees (no refraction correction) */
export const sunElevation = (
  ms: number,
  latitude: number,
  longitude: number
): number => {
  const { declination } = sunState(ms);
  const ha = hourAngleAt(ms, longitude) * RAD;
  const lat = latitude * RAD;
  return (
    Math.asin(
      Math.sin(lat) * Math.sin(declination) +
        Math.cos(lat) * Math.cos(declination) * Math.cos(ha)
    ) / RAD
  );
};

/**
 * Solve for the time near `guess` when the sun's hour angle equals the target
 * returned by `targetHourAngle` (which may depend on declination at that time).
 */
const solveHourAngle = (
  guess: number,
  longitude: number,
  targetHourAngle: (state: SunState) => number | null
): number | null => {
  let t = guess;
  for (let i = 0; i < 5; i++) {
    const target = targetHourAngle(sunState(t));
    if (target === null) return null;
    // The sun moves ~0.25 degrees of hour angle per minute
    const deltaDeg = wrap180(target - hourAngleAt(t, longitude));
    t += deltaDeg * 4 * MINUTE_MS;
    if (Math.abs(deltaDeg) < 0.001) break;
  }
  return t;
};

/**
 * Hour angle (degrees, positive) at which the sun crosses `elevation`, or null
 * if it never does that day (polar day/night).
 */
const hourAngleForElevation =
  (latitude: number, elevation: number) =>
  ({ declination }: SunState): number | null => {
    const lat = latitude * RAD;
    const cosHA =
      (Math.sin(elevation * RAD) - Math.sin(lat) * Math.sin(declination)) /
      (Math.cos(lat) * Math.cos(declination));
    if (cosHA < -1 || cosHA > 1) return null;
    return Math.acos(cosHA) / RAD;
  };

/**
 * Event names and elevation angles. Names match the suncalc3 library this
 * replaces, so users' saved selections keep working.
 */
export const SOLAR_EVENTS: {
  rising: string;
  setting: string;
  elevation: number;
}[] = [
  { rising: "astronomicalDawn", setting: "astronomicalDusk", elevation: -18 },
  { rising: "amateurDawn", setting: "amateurDusk", elevation: -15 },
  { rising: "nauticalDawn", setting: "nauticalDusk", elevation: -12 },
  { rising: "blueHourDawnStart", setting: "blueHourDuskEnd", elevation: -8 },
  { rising: "civilDawn", setting: "civilDusk", elevation: -6 },
  { rising: "blueHourDawnEnd", setting: "blueHourDuskStart", elevation: -4 },
  { rising: "goldenHourDawnStart", setting: "goldenHourDuskEnd", elevation: -1 },
  // Upper limb touches the horizon (standard refraction + solar radius)
  { rising: "sunriseStart", setting: "sunsetEnd", elevation: -0.833 },
  // Lower limb touches the horizon
  { rising: "sunriseEnd", setting: "sunsetStart", elevation: -0.3 },
  { rising: "goldenHourDawnEnd", setting: "goldenHourDuskStart", elevation: 6 },
];

export type SolarEventTime = { type: string; time: Date };

/**
 * All solar events for the solar day whose transit is nearest to local noon
 * of `date` (the device's time zone). Events that don't happen that day (e.g.
 * astronomical dusk in a high-latitude summer) are omitted.
 */
export const getSolarEvents = (
  date: Date,
  latitude: number,
  longitude: number
): SolarEventTime[] => {
  const localNoon = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    12
  ).getTime();

  const transit = solveHourAngle(localNoon, longitude, () => 0);
  const events: SolarEventTime[] = [
    { type: "solarNoon", time: new Date(transit) },
  ];
  const nadir = solveHourAngle(transit + DAY_MS / 2, longitude, () => -180);
  events.push({ type: "nadir", time: new Date(nadir) });

  for (const { rising, setting, elevation } of SOLAR_EVENTS) {
    const ha = hourAngleForElevation(latitude, elevation);
    const rise = solveHourAngle(transit - 6 * 3600_000, longitude, (s) => {
      const h = ha(s);
      return h === null ? null : -h;
    });
    const set = solveHourAngle(transit + 6 * 3600_000, longitude, ha);
    if (rise !== null) events.push({ type: rising, time: new Date(rise) });
    if (set !== null) events.push({ type: setting, time: new Date(set) });
  }
  return events.sort((a, b) => a.time.getTime() - b.time.getTime());
};
