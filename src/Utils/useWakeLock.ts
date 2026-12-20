import { useEffect } from "react";

/**
 * Keep the screen on while `active`. Without this the screen sleeps, at which
 * point Android freezes the page and iOS suspends the camera, so the
 * recording silently stops.
 *
 * The lock is released by the browser whenever the page is hidden, so it is
 * re-acquired when the page becomes visible again.
 */
export const useWakeLock = (active: boolean) => {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;

    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (document.visibilityState !== "visible" || (sentinel && !sentinel.released)) {
        return;
      }
      try {
        sentinel = await navigator.wakeLock.request("screen");
        if (cancelled) sentinel.release();
      } catch (e) {
        // e.g. battery saver mode; nothing we can do
        console.warn("Wake lock unavailable", e);
      }
    };

    acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", acquire);
      sentinel?.release().catch(() => {});
    };
  }, [active]);
};
