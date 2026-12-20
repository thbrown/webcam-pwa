import { humanFileSize } from "./VideoStorageUtils";
import { showToast } from "./Toaster";

/**
 * Ask the browser not to evict our IndexedDB data under storage pressure.
 * Without this, browsers may clear "best effort" storage (Safari after 7 days
 * without a visit), taking saved recordings with it. Chrome decides silently
 * (granted for installed PWAs); Firefox may show a prompt, so this is only
 * called when the user starts recording.
 */
export const ensurePersistentStorage = async (): Promise<void> => {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      const granted = await navigator.storage.persist();
      console.log("Persistent storage", granted ? "granted" : "not granted");
    }
  } catch (e) {
    console.warn("Persistent storage request failed", e);
  }
};

const LOW_SPACE_FRACTION = 0.9;
let lastWarning = 0;

/** Warn (at most every 10 minutes) when storage is nearly full */
export const checkStorageSpace = async (): Promise<void> => {
  try {
    const { usage, quota } = (await navigator.storage?.estimate?.()) ?? {};
    if (!usage || !quota) return;
    if (usage / quota > LOW_SPACE_FRACTION && Date.now() - lastWarning > 600_000) {
      lastWarning = Date.now();
      showToast(
        `Storage is almost full (${humanFileSize(usage)} of ${humanFileSize(
          quota
        )} used). Delete saved videos or images, or new frames may fail to save.`,
        "warning",
        { timeout: 15000 }
      );
    }
  } catch (e) {
    console.warn("Storage estimate failed", e);
  }
};
