import { getSolarEvents } from "./SolarCalc";

export interface CaptureTime {
  type: string;
  time: Date;
}

/**
 * Upcoming solar events, sorted, covering at least the next 24 hours.
 *
 * Yesterday's solar day is included because its late events (e.g. nadir,
 * astronomical dusk at high latitudes) can fall after local midnight.
 */
export const getTimes = (
  latitude: number,
  longitude: number,
  now: Date = new Date()
): CaptureTime[] => {
  const days = [-1, 0, 1, 2].map((offset) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return d;
  });

  const all = days.flatMap((d) => getSolarEvents(d, latitude, longitude));
  const upcoming = all
    .filter((e) => e.time.getTime() > now.getTime())
    .sort((a, b) => a.time.getTime() - b.time.getTime());

  // Adjacent solar days can produce the same instant for an event; drop dupes
  const seen = new Set<string>();
  return upcoming.filter((e) => {
    const key = `${e.type}@${Math.round(e.time.getTime() / 60_000)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** The next occurrence of each event type */
export const getUniqueTypes = (times: CaptureTime[]): CaptureTime[] => {
  const uniqueTypes: Set<string> = new Set();
  const uniqueObjects: CaptureTime[] = [];

  times.forEach((timeObject) => {
    if (!uniqueTypes.has(timeObject.type)) {
      uniqueTypes.add(timeObject.type);
      uniqueObjects.push(timeObject);
    }
  });

  return uniqueObjects;
};

export const millisecondsUntilDate = (
  targetDate: Date,
  currentTime?: number
): number => {
  const timeDifference = targetDate.getTime() - (currentTime ?? Date.now());
  return Math.max(timeDifference, 0);
};
