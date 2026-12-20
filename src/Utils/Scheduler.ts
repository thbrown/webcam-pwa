/**
 * Fire a callback at a wall-clock time, robustly.
 *
 * A single long setTimeout (what solar mode used to do, up to ~24h) is
 * unreliable: timers are paused while the device sleeps, throttled in
 * background tabs, and coalesced, so the capture fires late by however long
 * the device was asleep, or not at all. Instead we wake up in short steps and
 * compare against Date.now(), and also re-check whenever the page becomes
 * visible again.
 */
const MAX_STEP_MS = 10_000;

export type ScheduledTask = {
  cancel: () => void;
  readonly target: number;
};

export const scheduleAt = (
  target: number,
  callback: (lateByMs: number) => void,
  options: { maxStepMs?: number } = {}
): ScheduledTask => {
  const maxStep = options.maxStepMs ?? MAX_STEP_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;

  const cleanup = () => {
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("pageshow", check);
  };

  function check() {
    if (done) return;
    if (timer !== undefined) clearTimeout(timer);
    const remaining = target - Date.now();
    if (remaining <= 0) {
      cleanup();
      callback(-remaining);
    } else {
      timer = setTimeout(check, Math.min(remaining, maxStep));
    }
  }

  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
  check();

  return { cancel: cleanup, target };
};

/**
 * Next capture time for a fixed-interval timelapse. Captures are anchored to
 * the start time (start + n*interval) so they don't drift the way chained
 * setInterval does. If we fell behind (slow capture, device slept) we skip
 * the missed slots rather than firing a burst to catch up.
 */
export const nextIntervalTarget = (
  anchor: number,
  interval: number,
  now: number = Date.now()
): number => {
  if (now < anchor) return anchor;
  const slots = Math.floor((now - anchor) / interval) + 1;
  return anchor + slots * interval;
};
