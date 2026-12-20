import { getSetting, setSetting } from "../Utils/SettingsStorageUtils";
import { ResolutionIntent } from "./resolution";

/**
 * Camera settings are stored per device. Each camera has different
 * capabilities, so applying one camera's focus/exposure/resolution to another
 * produced odd results (or overconstrained errors) after switching.
 *
 * We store the constraints the *user asked for*, not track.getSettings(): the
 * latter includes read-only fields (groupId, resizeMode, ...) and values the
 * browser picked on its own.
 */

export type DesiredConstraints = Partial<
  Record<keyof MediaTrackConstraintSet, ConstrainDOMString | ConstrainDouble | ConstrainULong | string | number>
>;

const LAST_DEVICE_KEY = "lastCameraDeviceId";
const deviceKey = (deviceId: string) => `cameraConstraints_${deviceId}`;
const resolutionKey = (deviceId: string) => `cameraResolution_${deviceId}`;
const LEGACY_KEY = "cameraSettings";

// Keys that are never user-settable constraints
const READ_ONLY_KEYS = new Set(["deviceId", "groupId", "resizeMode", "facingMode"]);

export const sanitizeConstraints = (
  input: Record<string, unknown>
): DesiredConstraints => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!READ_ONLY_KEYS.has(key) && value !== undefined && value !== null) {
      out[key] = value;
    }
  }
  return out as DesiredConstraints;
};

export const getLastDeviceId = async (): Promise<string | undefined> => {
  const last = await getSetting<string>(LAST_DEVICE_KEY);
  if (last) return last;
  // Migrate from the single shared "cameraSettings" record
  const legacy = await getSetting<MediaTrackSettings>(LEGACY_KEY);
  if (legacy?.deviceId) {
    await setSetting(LAST_DEVICE_KEY, legacy.deviceId);
    const { width, height, aspectRatio } = legacy;
    await saveDeviceConstraints(
      legacy.deviceId,
      sanitizeConstraints({ width, height, aspectRatio })
    );
    return legacy.deviceId;
  }
  return undefined;
};

export const setLastDeviceId = (deviceId: string) =>
  setSetting(LAST_DEVICE_KEY, deviceId);

export const loadDeviceConstraints = async (
  deviceId: string
): Promise<DesiredConstraints> =>
  (await getSetting<DesiredConstraints>(deviceKey(deviceId))) ?? {};

export const saveDeviceConstraints = (
  deviceId: string,
  constraints: DesiredConstraints
) => setSetting(deviceKey(deviceId), constraints);

/** The resolution/aspect choice behind the stored width/height/aspectRatio */
export const loadResolutionIntent = async (
  deviceId: string
): Promise<ResolutionIntent | undefined> =>
  (await getSetting<ResolutionIntent>(resolutionKey(deviceId))) ?? undefined;

export const saveResolutionIntent = (
  deviceId: string,
  intent: ResolutionIntent | undefined
) => setSetting(resolutionKey(deviceId), intent ?? null);

export const clearDeviceConstraints = (deviceId: string) =>
  Promise.all([
    setSetting(deviceKey(deviceId), {}),
    setSetting(resolutionKey(deviceId), null),
  ]);
