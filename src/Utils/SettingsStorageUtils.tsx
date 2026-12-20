import localforage from "localforage";
import { CapturedFrame } from "../Types";
import { normalizeFrame } from "./FrameUtils";

const SETTINGS_PREFIX = "settings_";
const FRAMES_PREFIX = "frame_";

function getSettingsKey(keyUuid: string) {
  return SETTINGS_PREFIX + keyUuid;
}

function getFramesKey(keyUuid: string) {
  return FRAMES_PREFIX + keyUuid;
}

export const updateSetting = async (key: string, setter: any) => {
  const value = await getSetting(key);
  if (value !== null) setter(value);
};

export const getSetting = async <T,>(
  settingName: string
): Promise<T | null> => {
  const result = await localforage.getItem<T | null>(
    getSettingsKey(settingName)
  );
  return result ?? null;
};

export const setSetting = async <T,>(
  settingName: string,
  settingValue: T
): Promise<void> => {
  await localforage.setItem<T | null>(
    getSettingsKey(settingName),
    settingValue
  );
};

// Frames of the in-progress recording are stored one key per frame, so each
// capture is a single small write rather than rewriting the whole array
export const getSavedFrames = async (): Promise<CapturedFrame[]> => {
  const allStoredPromises: Promise<unknown | null>[] = [];
  const keys = await localforage.keys();
  const filteredKeys = keys.filter((k) => k.startsWith(FRAMES_PREFIX));

  filteredKeys.sort((a, b) => {
    const numA = parseInt(a.match(/\d+/)[0]);
    const numB = parseInt(b.match(/\d+/)[0]);

    if (numA < numB) {
      return -1;
    } else if (numA > numB) {
      return 1;
    } else {
      // If numbers are equal, compare the entire string
      return a.localeCompare(b);
    }
  });

  console.log("Getting saved frames", filteredKeys);
  for (let key of filteredKeys) {
    allStoredPromises.push(localforage.getItem<unknown | null>(key));
  }
  const frames = await Promise.all(allStoredPromises);
  return frames.filter((f) => f != null).map(normalizeFrame);
};

export const saveFrame = async (frame: CapturedFrame, index: number) => {
  await localforage.setItem(getFramesKey(String(index)), frame);
};

export const clearFrames = async () => {
  const allStoredPromises: Promise<void>[] = [];
  const keys = await localforage.keys();
  for (let key of keys) {
    if (key && key.startsWith(FRAMES_PREFIX)) {
      allStoredPromises.push(localforage.removeItem(key));
    }
  }
  await Promise.all(allStoredPromises);
  return;
};
