import { useCallback, useEffect, useRef, useState } from "react";
import { CameraStatus } from "../Types";
import {
  clearDeviceConstraints,
  DesiredConstraints,
  getLastDeviceId,
  loadDeviceConstraints,
  sanitizeConstraints,
  saveDeviceConstraints,
  setLastDeviceId,
} from "./cameraSettingsStore";

/**
 * Settings that must be applied together (and in this order: later groups win).
 * A "*Mode" key controls whether its value key has any effect.
 */
export const GROUPED_SETTINGS: string[][] = [
  ["whiteBalanceMode", "colorTemperature"],
  ["focusMode", "focusDistance"],
  ["exposureMode", "exposureTime"],
];
const RESOLUTION_KEYS = ["width", "height", "aspectRatio"];

/** Mode/value pairs that "lock" turns from continuous to manual */
const LOCKABLE: [mode: string, value: string][] = [
  ["exposureMode", "exposureTime"],
  ["focusMode", "focusDistance"],
  ["whiteBalanceMode", "colorTemperature"],
];

export type CameraError =
  | "denied"
  | "notFound"
  | "inUse"
  | "unsupported"
  | "other";

type CameraState = {
  status: CameraStatus;
  permission: PermissionState | undefined;
  error?: { kind: CameraError; message: string };
  track?: MediaStreamTrack;
  deviceId?: string;
  capabilities?: MediaTrackCapabilities;
  settings: MediaTrackSettings;
  /** The track exists but isn't delivering frames (backgrounded, interrupted) */
  muted: boolean;
  /** Camera intentionally released between captures (low power mode) */
  suspended: boolean;
};

const errorKind = (e: unknown): CameraError => {
  const name = (e as DOMException)?.name;
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "notFound";
    case "NotReadableError":
    case "AbortError":
      return "inUse";
    case "TypeError":
      return "unsupported";
    default:
      return "other";
  }
};

const isNumber = (v: unknown): v is number => typeof v === "number";

/** Turn a stored value (plain number/string) into an `ideal` constraint */
const ideal = (v: unknown) => (isNumber(v) || typeof v === "string" ? { ideal: v } : v);

const buildOpenConstraints = (
  deviceId: string | undefined,
  desired: DesiredConstraints
): MediaTrackConstraints => {
  const video: MediaTrackConstraints = {};
  if (deviceId) {
    // `exact`: a deviceId in `advanced` (as before) is only a hint, and
    // browsers often handed back the previously used camera
    video.deviceId = { exact: deviceId };
  } else {
    // Timelapses are usually shot with the rear camera
    video.facingMode = { ideal: "environment" };
  }
  // Open directly at the desired resolution rather than reconfiguring after
  for (const key of RESOLUTION_KEYS) {
    const value = desired[key as keyof DesiredConstraints];
    if (value !== undefined) {
      (video as Record<string, unknown>)[key] = ideal(value);
    }
  }
  return video;
};

/**
 * Splits a patch into the applyConstraints calls it needs. Resolution goes in
 * one call using `ideal` (never throws; the browser picks the closest mode).
 * Each mode/value group gets its own `advanced` set. Mixing video-source and
 * image-capture constraints in one set causes overconstrained errors.
 */
const splitPatch = (
  patch: DesiredConstraints
): MediaTrackConstraints[] => {
  const calls: MediaTrackConstraints[] = [];
  const entries = Object.entries(patch);

  const resolution = entries.filter(([k]) => RESOLUTION_KEYS.includes(k));
  if (resolution.length > 0) {
    const c: Record<string, unknown> = {};
    for (const [k, v] of resolution) c[k] = ideal(v);
    calls.push(c as MediaTrackConstraints);
  }

  const grouped = new Set(GROUPED_SETTINGS.flat());
  for (const [k, v] of entries) {
    if (!RESOLUTION_KEYS.includes(k) && !grouped.has(k)) {
      calls.push({ advanced: [{ [k]: v } as MediaTrackConstraintSet] });
    }
  }
  for (const group of GROUPED_SETTINGS) {
    const set: Record<string, unknown> = {};
    for (const [k, v] of entries) if (group.includes(k)) set[k] = v;
    if (Object.keys(set).length > 0) {
      calls.push({ advanced: [set as MediaTrackConstraintSet] });
    }
  }
  return calls;
};

/**
 * Owns the camera MediaStream: opening, switching, applying settings,
 * persisting them per device, and recovering when the track goes away.
 */
export const useCamera = (videoRef: React.RefObject<HTMLVideoElement>) => {
  const [state, setState] = useState<CameraState>({
    status: "idle",
    permission: undefined,
    settings: {},
    muted: false,
    suspended: false,
  });
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  /** Keys with an applyConstraints call in flight (for spinners) */
  const [pendingKeys, setPendingKeys] = useState<string[]>([]);

  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const deviceIdRef = useRef<string | undefined>(undefined);
  /** What the user asked for on the current device (persisted) */
  const desiredRef = useRef<DesiredConstraints>({});
  /** Temporary overrides on top of desired (e.g. locked exposure) */
  const overridesRef = useRef<DesiredConstraints>({});
  /** Serializes open/close/apply so they never interleave */
  const opChain = useRef<Promise<unknown>>(Promise.resolve());
  /** Patches waiting to be applied; merged so rapid slider moves collapse */
  const pendingPatch = useRef<DesiredConstraints>({});
  const flushPromise = useRef<Promise<void> | null>(null);
  const suspendedRef = useRef(false);

  const enqueue = <T,>(op: () => Promise<T>): Promise<T> => {
    const next = opChain.current.then(op, op);
    opChain.current = next.catch(() => {});
    return next;
  };

  const refreshSettings = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    setState((s) => ({
      ...s,
      settings: { ...track.getSettings() },
      muted: track.muted,
    }));
  }, []);

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    trackRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "videoinput" && d.deviceId));
    } catch (e) {
      console.warn("enumerateDevices failed", e);
    }
  }, []);

  const applyToTrack = async (patch: DesiredConstraints) => {
    const track = trackRef.current;
    if (!track || Object.keys(patch).length === 0) return;
    for (const constraints of splitPatch(patch)) {
      try {
        await track.applyConstraints(constraints);
      } catch (e) {
        // Unsupported values are expected on some devices; keep going
        console.warn("applyConstraints failed", constraints, e);
      }
    }
  };

  const openInner = async (requestedDeviceId?: string) => {
    stopTracks();
    setState((s) => ({ ...s, status: "initializing", error: undefined }));

    const deviceId = requestedDeviceId ?? (await getLastDeviceId());
    let desired = deviceId ? await loadDeviceConstraints(deviceId) : {};

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: buildOpenConstraints(deviceId, desired),
        audio: false,
      });
    } catch (e) {
      if (deviceId && errorKind(e) === "notFound") {
        // Remembered camera is gone (unplugged, or ids reset): use any camera
        console.warn("Saved camera unavailable, falling back", e);
        desired = {};
        stream = await navigator.mediaDevices.getUserMedia({
          video: buildOpenConstraints(undefined, {}),
          audio: false,
        });
      } else {
        throw e;
      }
    }

    const track = stream.getVideoTracks()[0];
    streamRef.current = stream;
    trackRef.current = track;
    const actualDeviceId = track.getSettings().deviceId;
    deviceIdRef.current = actualDeviceId;
    desiredRef.current = desired;
    if (actualDeviceId) await setLastDeviceId(actualDeviceId);

    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      // autoplay alone isn't always honored after srcObject swaps (iOS)
      videoRef.current.play().catch(() => {});
    }

    // Non-resolution settings (focus, exposure, ...) go after opening, then
    // any temporary overrides (locks) on top
    const nonResolution = Object.fromEntries(
      Object.entries(desired).filter(([k]) => !RESOLUTION_KEYS.includes(k))
    );
    await applyToTrack(nonResolution);
    await applyToTrack(overridesRef.current);

    track.addEventListener("mute", refreshSettings);
    track.addEventListener("unmute", refreshSettings);
    track.addEventListener("ended", () => {
      // Only react if this is still the current track
      if (trackRef.current === track) {
        console.warn("Camera track ended");
        trackRef.current = null;
        setState((s) => ({ ...s, status: "idle", track: undefined }));
      }
    });

    setState((s) => ({
      ...s,
      status: "initialized",
      suspended: false,
      permission: "granted",
      error: undefined,
      track,
      deviceId: actualDeviceId,
      // Firefox has no getCapabilities
      capabilities: track.getCapabilities
        ? track.getCapabilities()
        : ({} as MediaTrackCapabilities),
      settings: { ...track.getSettings() },
      muted: track.muted,
    }));
    // Labels are only available after permission is granted
    await refreshDevices();
  };

  /** Open (or re-open) the camera. Optionally switch to a specific device. */
  const open = useCallback(
    (deviceId?: string): Promise<void> =>
      enqueue(async () => {
        suspendedRef.current = false;
        try {
          await openInner(deviceId);
        } catch (e) {
          stopTracks();
          const kind = errorKind(e);
          console.warn("Could not open camera", e);
          setState((s) => ({
            ...s,
            status: "idle",
            track: undefined,
            permission: kind === "denied" ? "denied" : s.permission ?? "prompt",
            error: { kind, message: (e as Error)?.message ?? String(e) },
          }));
        }
      }),
    []
  );

  /**
   * Apply a settings change. Changes made while another is in flight are
   * merged and applied together, and every caller's promise resolves (the
   * previous debounce silently dropped calls and their promises never settled).
   */
  const applyConstraints = useCallback(
    (patch: DesiredConstraints): Promise<void> => {
      Object.assign(pendingPatch.current, patch);
      desiredRef.current = { ...desiredRef.current, ...patch };
      if (deviceIdRef.current) {
        saveDeviceConstraints(deviceIdRef.current, desiredRef.current);
      }
      // Optimistic UI update
      setState((s) => ({
        ...s,
        settings: { ...s.settings, ...(patch as unknown as MediaTrackSettings) },
      }));

      if (!flushPromise.current) {
        flushPromise.current = enqueue(async () => {
          try {
            while (Object.keys(pendingPatch.current).length > 0) {
              const batch = pendingPatch.current;
              pendingPatch.current = {};
              setPendingKeys(Object.keys(batch));
              await applyToTrack(batch);
            }
          } finally {
            flushPromise.current = null;
            setPendingKeys([]);
            refreshSettings();
          }
        });
      }
      return flushPromise.current;
    },
    [refreshSettings]
  );

  const switchDevice = useCallback(
    (deviceId: string) => {
      if (deviceId === deviceIdRef.current) return Promise.resolve();
      return open(deviceId);
    },
    [open]
  );

  /** Forget this camera's saved settings and reopen it with defaults */
  const resetSettings = useCallback(async () => {
    if (deviceIdRef.current) {
      await clearDeviceConstraints(deviceIdRef.current);
    }
    overridesRef.current = {};
    await open(deviceIdRef.current);
  }, [open]);

  /**
   * Switch auto exposure/focus/white balance to manual at their current
   * values, so a timelapse doesn't flicker or hunt. Not persisted.
   */
  const lockAutoSettings = useCallback(async () => {
    const track = trackRef.current;
    if (!track?.getCapabilities) return;
    const caps = track.getCapabilities() as Record<string, unknown>;
    const current = track.getSettings() as Record<string, unknown>;
    const overrides: Record<string, unknown> = {};
    for (const [modeKey, valueKey] of LOCKABLE) {
      const modes = caps[modeKey];
      if (
        Array.isArray(modes) &&
        modes.includes("manual") &&
        current[modeKey] !== "manual" &&
        // Without the current value, "manual" could jump to an arbitrary
        // exposure/focus; better to leave it on auto
        isNumber(current[valueKey])
      ) {
        overrides[modeKey] = "manual";
        overrides[valueKey] = current[valueKey];
      }
    }
    overridesRef.current = overrides as DesiredConstraints;
    if (Object.keys(overrides).length > 0) {
      console.log("Locking camera settings", overrides);
      await enqueue(() => applyToTrack(overridesRef.current));
      refreshSettings();
    }
  }, [refreshSettings]);

  /** Undo lockAutoSettings: restore what the user had chosen */
  const unlockAutoSettings = useCallback(async () => {
    const overrides = overridesRef.current;
    overridesRef.current = {};
    if (Object.keys(overrides).length === 0) return;
    const restore: Record<string, unknown> = {};
    for (const [modeKey, valueKey] of LOCKABLE) {
      if (modeKey in overrides) {
        const desired = desiredRef.current as Record<string, unknown>;
        restore[modeKey] = desired[modeKey] ?? "continuous";
        if (desired[valueKey] !== undefined) restore[valueKey] = desired[valueKey];
      }
    }
    await enqueue(() => applyToTrack(restore as DesiredConstraints));
    refreshSettings();
  }, [refreshSettings]);

  /** Release the camera entirely (low power mode between captures) */
  const suspend = useCallback(
    () =>
      enqueue(async () => {
        suspendedRef.current = true;
        stopTracks();
        setState((s) => ({ ...s, track: undefined, muted: false, suspended: true }));
      }),
    []
  );

  /** Re-open after suspend(), with the same device, settings and locks */
  const resume = useCallback(async () => {
    if (!suspendedRef.current && trackRef.current?.readyState === "live") {
      return;
    }
    await open(deviceIdRef.current);
  }, [open]);

  // If permission was already granted, start right away
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await navigator.permissions.query({
          name: "camera" as PermissionName,
        });
        if (cancelled) return;
        setState((s) => ({ ...s, permission: status.state }));
        if (status.state === "granted") open();
        status.onchange = () =>
          setState((s) => ({ ...s, permission: status.state }));
      } catch {
        // Permissions API doesn't know "camera" (older Safari/Firefox)
        if (!cancelled) setState((s) => ({ ...s, permission: "prompt" }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Recover when the camera was taken away while the app was in background
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible" || suspendedRef.current) return;
      const track = trackRef.current;
      if (state.status === "idle" && state.permission === "granted" && !track) {
        open(deviceIdRef.current);
      } else if (track && track.readyState === "ended") {
        open(deviceIdRef.current);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [open, state.status, state.permission]);

  useEffect(() => {
    navigator.mediaDevices?.addEventListener?.("devicechange", refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.("devicechange", refreshDevices);
      stopTracks();
    };
  }, [refreshDevices]);

  return {
    ...state,
    devices,
    pendingKeys,
    open,
    switchDevice,
    applyConstraints,
    resetSettings,
    lockAutoSettings,
    unlockAutoSettings,
    suspend,
    resume,
  };
};

export type Camera = ReturnType<typeof useCamera>;

export { sanitizeConstraints };
