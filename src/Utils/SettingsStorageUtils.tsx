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

/**
 * Frame writes and deletes run one at a time, in call order: otherwise a
 * frame's save can land after the delete that thinned it, bringing it back.
 */
let frameQueue: Promise<unknown> = Promise.resolve();
const queued = <T,>(task: () => Promise<T>): Promise<T> => {
  const run = frameQueue.then(task, task);
  frameQueue = run.catch(() => {});
  return run;
};

export const saveFrame = (frame: CapturedFrame, index: number) =>
  queued(async () => {
    await localforage.setItem(getFramesKey(String(frame.seq ?? index)), frame);
  });

/**
 * Drop some frames of the in-progress recording (auto interval thinning).
 * Frames keyed by index (saved before seq existed) can't be removed one by
 * one, so then the whole set is rewritten.
 */
export const removeFrames = (dropped: CapturedFrame[], kept: CapturedFrame[]) =>
  queued(async () => {
    if (dropped.every((f) => f.seq !== undefined)) {
      await Promise.all(
        dropped.map((f) => localforage.removeItem(getFramesKey(String(f.seq))))
      );
      return;
    }
    // Only touch the index-keyed (legacy) frames: frames with a seq keep
    // their keys
    const keys = await localforage.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith(FRAMES_PREFIX))
        .filter((k) => Number(k.slice(FRAMES_PREFIX.length)) < SEQ_START)
        .map((k) => localforage.removeItem(k))
    );
    const legacy = kept.filter((f) => f.seq === undefined);
    for (let i = 0; i < legacy.length; i++) {
      await localforage.setItem(getFramesKey(String(i)), legacy[i]);
    }
  });

/**
 * Frame seqs are capture times (ms since 1970), far above any legacy index,
 * so they sort after them and never collide.
 */
const SEQ_START = 1e12;
export const nextFrameSeq = (() => {
  let last = 0;
  return () => (last = Math.max(Date.now(), last + 1));
})();

export const clearFrames = () => queued(clearFramesNow);
const clearFramesNow = async () => {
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
