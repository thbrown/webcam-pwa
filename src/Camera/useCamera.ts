import { useCallback, useEffect, useRef, useState } from "react";
import { CameraStatus } from "../Types";
import {
  clearDeviceConstraints,
  DesiredConstraints,
  getLastDeviceId,
  loadDeviceConstraints,
  loadResolutionIntent,
  sanitizeConstraints,
  saveResolutionIntent,
  saveDeviceConstraints,
  setLastDeviceId,
} from "./cameraSettingsStore";
import { intentToConstraints, ResolutionIntent } from "./resolution";
import { FrameStats, measureAverage, settledStats } from "./frameStats";

/**
 * Settings that must be applied together (and in this order: later groups win).
 * A "*Mode" key controls whether its value key has any effect.
 */
export const GROUPED_SETTINGS: string[][] = [
  ["whiteBalanceMode", "colorTemperature"],
  ["focusMode", "focusDistance"],
  // ISO only applies in manual exposure; it must go in the same set
  ["exposureMode", "exposureTime", "iso"],
];
export const RESOLUTION_KEYS = ["width", "height", "aspectRatio"];

/** The keys that must change together with `key` (its mode/value group) */
export const groupOf = (key: string): string[] =>
  GROUPED_SETTINGS.find((g) => g.includes(key)) ??
  (RESOLUTION_KEYS.includes(key) ? RESOLUTION_KEYS : [key]);

/** Mode/value keys that "lock" may set (restored on unlock) */
const LOCKABLE: [mode: string, ...values: string[]][] = [
  ["exposureMode", "exposureTime", "iso"],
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
  /** What the user chose on this device (not necessarily what they got) */
  desired: DesiredConstraints;
  /** The resolution/aspect choice behind desired width/height/aspectRatio */
  resolutionIntent?: ResolutionIntent;
  /** Keys temporarily frozen by lockAutoSettings (timelapse lock) */
  lockedKeys: string[];
  /** Largest uncropped mode the camera actually delivers (measured once) */
  nativeMax?: { width: number; height: number };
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
const isRange = (v: any): v is { min: number; max: number; step?: number } =>
  !!v && isNumber(v.min) && isNumber(v.max) && v.max > v.min;
const clamp = (v: number, min: number, max: number) =>
  Math.min(Math.max(v, min), max);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether the <video> shows new frames within `ms`. Uses
 * requestVideoFrameCallback where available; otherwise (or if that stays
 * silent, e.g. the preview is scrolled off screen) compares two snapshots,
 * since a live sensor always has some noise.
 */
const framesArriving = async (video: HTMLVideoElement, ms: number) => {
  const v = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  if (v.requestVideoFrameCallback) {
    const ok = await new Promise<boolean>((resolve) => {
      const id = v.requestVideoFrameCallback!(() => resolve(true));
      setTimeout(() => {
        v.cancelVideoFrameCallback?.(id);
        resolve(false);
      }, ms);
    });
    if (ok) return true;
  }
  const a = snapshot(video);
  await sleep(v.requestVideoFrameCallback ? 300 : ms);
  const b = snapshot(video);
  if (!a || !b) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return true;
  return false;
};

let snapCanvas: HTMLCanvasElement | undefined;
const snapshot = (video: HTMLVideoElement) => {
  if (!video.videoWidth) return undefined;
  snapCanvas ??= document.createElement("canvas");
  snapCanvas.width = 64;
  snapCanvas.height = 48;
  const ctx = snapCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return undefined;
  ctx.drawImage(video, 0, 0, 64, 48);
  return ctx.getImageData(0, 0, 64, 48).data;
};

export type LockResult = {
  /** Mode keys locked to match the auto picture */
  locked: string[];
  /** Mode keys left on auto because the picture couldn't be matched */
  failed: string[];
};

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
    desired: {},
    lockedKeys: [],
  });
  const stateRef = useRef(state);
  stateRef.current = state;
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
  const resolutionIntentRef = useRef<ResolutionIntent | undefined>(undefined);
  /** Per device: measured largest native mode (capabilities can't be trusted:
   * desktop Chrome reports e.g. 1920x1920 for a 1920x1080 webcam) */
  const nativeMaxRef = useRef<Record<string, { width: number; height: number }>>({});

  /** Mirror desiredRef (and the resolution choice) into state for the UI */
  const publishDesired = () =>
    setState((s) => ({
      ...s,
      desired: { ...desiredRef.current },
      resolutionIntent: resolutionIntentRef.current,
    }));

  const persist = async () => {
    const id = deviceIdRef.current;
    if (!id) return;
    await saveDeviceConstraints(id, desiredRef.current);
    await saveResolutionIntent(id, resolutionIntentRef.current);
  };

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
    // Re-opening the same camera (low power resume, recovery, reset) keeps
    // the in-memory settings, including live edits not saved yet
    const sameDevice = !!deviceId && deviceId === deviceIdRef.current;
    let desired = sameDevice
      ? desiredRef.current
      : deviceId
      ? await loadDeviceConstraints(deviceId)
      : {};
    let intent = sameDevice
      ? resolutionIntentRef.current
      : deviceId
      ? await loadResolutionIntent(deviceId)
      : undefined;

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
        intent = undefined;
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
    resolutionIntentRef.current = intent;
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
      desired: { ...desired },
      resolutionIntent: intent,
      lockedKeys: Object.keys(overridesRef.current),
      nativeMax: actualDeviceId ? nativeMaxRef.current[actualDeviceId] : undefined,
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
    (
      patch: DesiredConstraints,
      options: { persist?: boolean } = {}
    ): Promise<void> => {
      Object.assign(pendingPatch.current, patch);
      desiredRef.current = { ...desiredRef.current, ...patch };
      // Editing a locked setting takes it over from the timelapse lock
      const released = Object.keys(patch).flatMap(groupOf);
      if (released.some((k) => k in overridesRef.current)) {
        const o = { ...overridesRef.current } as Record<string, unknown>;
        released.forEach((k) => delete o[k]);
        overridesRef.current = o as DesiredConstraints;
      }
      if (options.persist !== false) persist();
      // Optimistic UI update
      setState((s) => ({
        ...s,
        settings: { ...s.settings, ...(patch as unknown as MediaTrackSettings) },
        desired: { ...desiredRef.current },
        lockedKeys: Object.keys(overridesRef.current),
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

  /** Save live edits made with { persist: false } */
  const saveSettings = useCallback(() => persist(), []);

  /**
   * Ask for the largest mode without cropping/scaling and see what the camera
   * really gives. Done once per device, the first time a resolution or
   * aspect ratio is chosen.
   */
  const measureNativeMax = () =>
    enqueue(async () => {
      const id = deviceIdRef.current;
      const track = trackRef.current;
      if (id && nativeMaxRef.current[id]) return nativeMaxRef.current[id];
      const caps = (track?.getCapabilities?.() ?? {}) as Record<string, any>;
      if (!track || !caps.width?.max || !caps.height?.max) return undefined;
      const c: Record<string, unknown> = {
        width: { ideal: caps.width.max },
        height: { ideal: caps.height.max },
      };
      if (Array.isArray(caps.resizeMode) && caps.resizeMode.includes("none")) {
        c.resizeMode = { exact: "none" };
      }
      try {
        await track.applyConstraints(c as MediaTrackConstraints);
      } catch (e) {
        delete c.resizeMode;
        await track.applyConstraints(c as MediaTrackConstraints).catch(() => {});
      }
      const s = track.getSettings();
      if (!s.width || !s.height) return undefined;
      const m = { width: s.width, height: s.height };
      if (id) nativeMaxRef.current[id] = m;
      setState((st) => ({ ...st, nativeMax: m }));
      return m;
    });

  /** Choose resolution/aspect (see resolution.ts) and apply it */
  const setResolution = useCallback(
    async (intent: ResolutionIntent, options: { persist?: boolean } = {}) => {
      const before = trackRef.current?.getSettings();
      const currentShort =
        before?.width && before?.height
          ? Math.min(before.width, before.height)
          : undefined;
      const m = await measureNativeMax();
      const sizeCaps = m
        ? { width: { max: m.width }, height: { max: m.height } }
        : trackRef.current?.getCapabilities?.();
      const c = intentToConstraints(intent, sizeCaps, currentShort);
      if (!c) return;
      resolutionIntentRef.current = intent;
      publishDesired();
      return applyConstraints(c as DesiredConstraints, options);
    },
    [applyConstraints]
  );

  /**
   * Forget the user's choice for these keys (and their groups). Auto modes
   * are switched back to "continuous" in place; anything else has no way to
   * ask for "the default", so the camera is re-opened without it.
   * Returns false if it needed a re-open but `allowReopen` was false.
   */
  const resetKeys = useCallback(
    async (keys: string[], allowReopen = true): Promise<boolean> => {
      const all = Array.from(new Set(keys.flatMap(groupOf)));
      const track = trackRef.current;
      const caps = (track?.getCapabilities?.() ?? {}) as Record<string, unknown>;
      const autoPatch: Record<string, unknown> = {};
      let needsReopen = false;
      const chosen = (k: string) =>
        RESOLUTION_KEYS.includes(k) ||
        groupOf(k).some((g) => g in desiredRef.current);
      for (const k of all) {
        if (!chosen(k)) continue;
        if (k.endsWith("Mode")) {
          const modes = caps[k];
          if (Array.isArray(modes) && modes.includes("continuous")) {
            autoPatch[k] = "continuous";
            continue;
          }
        }
        // Values whose mode goes back to auto need nothing else
        const group = groupOf(k);
        const mode = group.find((g) => g.endsWith("Mode") && g !== k);
        if (mode && all.includes(mode)) continue;
        needsReopen = true;
      }
      if (needsReopen && !allowReopen) return false;

      const d = { ...desiredRef.current } as Record<string, unknown>;
      all.forEach((k) => delete d[k]);
      desiredRef.current = d as DesiredConstraints;
      if (all.some((k) => RESOLUTION_KEYS.includes(k))) {
        resolutionIntentRef.current = undefined;
      }
      const o = { ...overridesRef.current } as Record<string, unknown>;
      all.forEach((k) => delete o[k]);
      overridesRef.current = o as DesiredConstraints;
      await persist();
      publishDesired();
      setState((s) => ({ ...s, lockedKeys: Object.keys(o) }));

      if (needsReopen) {
        await open(deviceIdRef.current);
      } else if (Object.keys(autoPatch).length > 0) {
        await enqueue(() => applyToTrack(autoPatch as DesiredConstraints));
        refreshSettings();
      }
      return true;
    },
    [open, refreshSettings]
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
    desiredRef.current = {};
    resolutionIntentRef.current = undefined;
    overridesRef.current = {};
    await open(deviceIdRef.current);
  }, [open]);

  /**
   * Freeze exposure, white balance and focus at what auto is currently
   * giving, so a timelapse doesn't flicker or hunt. Not persisted.
   *
   * There's no "AE lock" on the web: we can only switch to manual and supply
   * values. The values reported while on auto are often stale (and ISO isn't
   * carried over), which made the picture jump dark. So each lock is checked
   * against the preview: exposure is adjusted until brightness matches,
   * white balance until colour matches, focus until it's as sharp. Anything
   * that can't be matched is left on auto and reported in `failed`.
   */
  const lockAutoSettings = useCallback(async (): Promise<LockResult> => {
    const result: LockResult = { locked: [], failed: [] };
    const track = trackRef.current;
    const video = videoRef.current;
    if (!track?.getCapabilities || !video) return result;
    const caps = track.getCapabilities() as Record<string, any>;
    const current = track.getSettings() as Record<string, any>;
    const desired = desiredRef.current as Record<string, unknown>;
    const overrides: Record<string, unknown> = {};
    const t0 = performance.now();

    const lockable = (mode: string, value: string) =>
      Array.isArray(caps[mode]) &&
      caps[mode].includes("manual") &&
      current[mode] !== "manual" &&
      isRange(caps[value]);
    const doExposure = lockable("exposureMode", "exposureTime");
    const doWhite = lockable("whiteBalanceMode", "colorTemperature");
    const doFocus = lockable("focusMode", "focusDistance");
    if (!doExposure && !doWhite && !doFocus) return result;

    const base = await measureAverage(video, 2);
    if (!base) return result;

    /** Apply, wait until the preview reflects it, measure */
    const tryValues = async (patch: Record<string, unknown>) => {
      Object.assign(overrides, patch);
      await enqueue(() => applyToTrack(patch as DesiredConstraints));
      return settledStats(video);
    };
    const giveUp = async (mode: string, keys: string[]) => {
      keys.forEach((k) => delete overrides[k]);
      await enqueue(() =>
        applyToTrack({ [mode]: desired[mode] ?? "continuous" } as DesiredConstraints)
      );
      result.failed.push(mode);
    };
    /** Coordinate search: nudge `key` up/down with halving steps */
    const search = async (
      key: string,
      start: number,
      startErr: number,
      step: number,
      range: { min: number; max: number },
      error: (s: FrameStats) => number,
      good: number
    ) => {
      let best = start;
      let bestErr = startErr;
      let last = start;
      for (let round = 0; round < 2 && bestErr > good; round++, step /= 2) {
        for (const v of [best - step, best + step]) {
          if (v < range.min || v > range.max || bestErr <= good) continue;
          const st = await tryValues({ [key]: v });
          last = v;
          const e = st ? error(st) : Infinity;
          if (e < bestErr) {
            bestErr = e;
            best = v;
          }
        }
      }
      if (last !== best) await tryValues({ [key]: best });
      return bestErr;
    };

    const lumaErr = (st: FrameStats) => Math.abs(Math.log((base.luma + 1) / (st.luma + 1)));
    const colorErr = (st: FrameStats) => Math.abs(Math.log(st.redBlue / base.redBlue));
    const focusTarget = base.sharpness * 0.85;
    const focusErr = (st: FrameStats) =>
      Math.max(0, focusTarget - st.sharpness) / (focusTarget || 1);

    // 1) Lock everything at the reported values in one go. Cameras that
    // report accurate values are done after this single check.
    const tCaps = caps.exposureTime;
    const isoCaps = isRange(caps.iso) ? caps.iso : undefined;
    const tMax = doExposure
      ? Math.min(tCaps.max, current.frameRate ? 10000 / current.frameRate : tCaps.max)
      : 0;
    let t = doExposure
      ? clamp(isNumber(current.exposureTime) ? current.exposureTime : tMax / 2, tCaps.min, tMax)
      : 0;
    let iso = isoCaps
      ? clamp(isNumber(current.iso) ? current.iso : isoCaps.min, isoCaps.min, isoCaps.max)
      : undefined;
    const wb = doWhite
      ? clamp(isNumber(current.colorTemperature) ? current.colorTemperature : 5000, caps.colorTemperature.min, caps.colorTemperature.max)
      : 0;
    const fd = doFocus
      ? clamp(isNumber(current.focusDistance) ? current.focusDistance : (caps.focusDistance.min + caps.focusDistance.max) / 2, caps.focusDistance.min, caps.focusDistance.max)
      : 0;
    let st = await tryValues({
      ...(doExposure
        ? { exposureMode: "manual", exposureTime: t, ...(iso !== undefined ? { iso } : {}) }
        : {}),
      ...(doWhite ? { whiteBalanceMode: "manual", colorTemperature: wb } : {}),
      ...(doFocus ? { focusMode: "manual", focusDistance: fd } : {}),
    });
    if (!st) return result;
    let steps = 1;

    // 2) Exposure: scale exposure time, then ISO once time hits one frame
    if (doExposure) {
      for (let i = 0; i < 5 && lumaErr(st) >= 0.06; i++) {
        const ratio = (base.luma + 1) / (st.luma + 1);
        // Output is gamma-encoded: light needed grows ~ratio^2.2
        const want = t * clamp(Math.pow(ratio, 2.2), 1 / 8, 8);
        const [prevT, prevIso] = [t, iso];
        if (want > tMax && iso !== undefined && isoCaps) {
          iso = clamp(iso * (want / tMax), isoCaps.min, isoCaps.max);
          t = tMax;
        } else if (want < tCaps.min && iso !== undefined && isoCaps) {
          iso = clamp(iso * (want / tCaps.min), isoCaps.min, isoCaps.max);
          t = tCaps.min;
        } else {
          t = clamp(want, tCaps.min, tMax);
        }
        // At the camera's limits: nothing left to try
        if (Math.abs(t - prevT) < 0.5 && (iso ?? 0) === (prevIso ?? 0)) break;
        const next = await tryValues({ exposureTime: t, ...(iso !== undefined ? { iso } : {}) });
        steps++;
        if (!next) break;
        st = next;
      }
      if (lumaErr(st) < 0.2) result.locked.push("exposureMode");
      else await giveUp("exposureMode", ["exposureMode", "exposureTime", "iso"]);
    }

    // 3) White balance and focus: search only if the first check was off
    if (doWhite) {
      const k = caps.colorTemperature;
      const tol = 0.04;
      // Colour responds roughly linearly to mireds (1e6 / kelvin), so after
      // one probe a secant step lands close to the match, across the whole
      // range (the old ±1200 K search could fall short of a stale value)
      const mired = (kelvin: number) => 1e6 / kelvin;
      const signed = (s: FrameStats) => Math.log(s.redBlue / base.redBlue);
      let k1 = wb;
      let e1 = signed(st);
      let best = { k: k1, err: Math.abs(e1) };
      // Too red: tell the camera the light is warmer (lower K), and v.v.
      let k2 = clamp(k1 + (e1 > 0 ? -800 : 800), k.min, k.max);
      for (let i = 0; i < 4 && best.err > tol && k2 !== k1; i++) {
        const next = await tryValues({ colorTemperature: k2 });
        steps++;
        if (!next) break;
        const e2 = signed(next);
        if (Math.abs(e2) < best.err) best = { k: k2, err: Math.abs(e2) };
        const slope = (e2 - e1) / (mired(k2) - mired(k1));
        if (!isFinite(slope) || Math.abs(slope) < 1e-6) break; // ignored
        const kNext = clamp(1e6 / (mired(k2) - e2 / slope), k.min, k.max);
        [k1, e1, k2] = [k2, e2, Math.round(kNext / (k.step || 1)) * (k.step || 1)];
      }
      if (overrides.colorTemperature !== best.k) {
        const s2 = await tryValues({ colorTemperature: best.k });
        if (s2) best.err = Math.abs(signed(s2));
      }
      if (best.err < 0.1) result.locked.push("whiteBalanceMode");
      else await giveUp("whiteBalanceMode", ["whiteBalanceMode", "colorTemperature"]);
    }
    if (doFocus) {
      const f = caps.focusDistance;
      const err =
        focusErr(st) === 0
          ? 0
          : await search("focusDistance", fd, focusErr(st), (f.max - f.min) / 4, f, focusErr, 0);
      if (err < 0.3) result.locked.push("focusMode");
      else await giveUp("focusMode", ["focusMode", "focusDistance"]);
    }

    overridesRef.current = { ...overrides } as DesiredConstraints;
    setState((s) => ({ ...s, lockedKeys: Object.keys(overrides) }));
    refreshSettings();
    console.log(
      `Camera lock in ${Math.round(performance.now() - t0)} ms, ${steps}+ steps`,
      result,
      overrides
    );
    return result;
  }, [refreshSettings]);

  /** Undo lockAutoSettings: restore what the user had chosen */
  const unlockAutoSettings = useCallback(async () => {
    const overrides = overridesRef.current;
    overridesRef.current = {};
    setState((s) => ({ ...s, lockedKeys: [] }));
    if (Object.keys(overrides).length === 0) return;
    const restore: Record<string, unknown> = {};
    for (const [modeKey, ...valueKeys] of LOCKABLE) {
      if (modeKey in overrides) {
        const desired = desiredRef.current as Record<string, unknown>;
        restore[modeKey] = desired[modeKey] ?? "continuous";
        for (const k of valueKeys) {
          if (desired[k] !== undefined) restore[k] = desired[k];
        }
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

  /**
   * Recover a frozen preview. After the app has been in the background the
   * track can stay "live" while delivering nothing (muted, or the <video>
   * paused by the OS), so checking readyState alone wasn't enough; only a
   * full re-open (e.g. "Reset all settings") brought it back.
   */
  const checkingRef = useRef(false);
  const ensureAlive = useCallback(async (reason: string) => {
    if (checkingRef.current || suspendedRef.current) return;
    if (document.visibilityState !== "visible") return;
    const track = trackRef.current;
    const video = videoRef.current;
    if (!track) {
      if (stateRef.current.permission === "granted" && stateRef.current.status === "idle") {
        open(deviceIdRef.current);
      }
      return;
    }
    if (stateRef.current.status !== "initialized") return;
    checkingRef.current = true;
    try {
      if (track.readyState === "ended" || !video) {
        console.warn(`Camera ended (${reason}); re-opening`);
        await open(deviceIdRef.current);
        return;
      }
      if (video.paused) await video.play().catch(() => {});
      if (await framesArriving(video, 2500)) return;
      // Re-check: the track may have been re-opened meanwhile
      if (trackRef.current !== track || suspendedRef.current) return;
      console.warn(`Camera preview frozen (${reason}); re-opening`);
      await open(deviceIdRef.current);
    } finally {
      checkingRef.current = false;
    }
  }, [open]);

  useEffect(() => {
    const onVisible = () => ensureAlive("visible");
    const onPageShow = () => ensureAlive("pageshow");
    const onFocus = () => ensureAlive("focus");
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onFocus);
    // Watchdog while in use (cheap: waits for one video frame)
    const timer = setInterval(() => ensureAlive("watchdog"), 10000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onFocus);
      clearInterval(timer);
    };
  }, [ensureAlive]);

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
    saveSettings,
    setResolution,
    resetKeys,
    resetSettings,
    lockAutoSettings,
    unlockAutoSettings,
    suspend,
    resume,
  };
};

export type Camera = ReturnType<typeof useCamera>;

export { sanitizeConstraints };
