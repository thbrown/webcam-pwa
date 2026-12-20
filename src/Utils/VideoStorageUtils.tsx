import localforage from "localforage";
import {
  CapturedFrame,
  CompiledVideo,
  RecordingMode,
  SaveImageMetadata,
  SavedVideoMetadata,
} from "../Types";
import { encodeFrames, EncodeResult } from "../Video/encodeFrames";
import type { WorkerMessage } from "../Video/encode.worker";
import { normalizeFrame } from "./FrameUtils";

const newId = (): string => crypto.randomUUID();

export const savePictures = async (
  input: CapturedFrame[],
  previewImage: string,
  reloadSavedImages: () => void,
  width: number,
  height: number
) => {
  const keyUuid = newId();

  const imageMetadata: SaveImageMetadata = {
    size: input.reduce((sum, frame) => sum + frame.image.size, 0),
    timestamp: Date.now(),
    previewImage: previewImage,
    saveUuid: keyUuid,
    width,
    height,
  };

  // Write the frames before the metadata so a partially-written set never
  // shows up in the list
  await localforage.setItem(getImageKey(keyUuid), input);
  await localforage.setItem(getImageMetadataKey(keyUuid), imageMetadata);
  reloadSavedImages();
  return imageMetadata;
};

const encodeInWorker = (
  frames: Blob[],
  fps: number,
  onProgress: (done: number, total: number) => void
): Promise<EncodeResult> => {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("../Video/encode.worker.ts", import.meta.url)
    );
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "progress") {
        onProgress(message.done, message.total);
        return;
      }
      worker.terminate();
      if (message.type === "result") {
        resolve(message as EncodeResult);
      } else {
        reject(new Error(message.message));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "Video encoder worker failed"));
    };
    // Blobs are passed by reference, not copied
    worker.postMessage({ frames, fps });
  });
};

const workerEncodingSupported = (): boolean =>
  typeof Worker !== "undefined" &&
  typeof OffscreenCanvas !== "undefined" &&
  // Worker scope must also have WebCodecs; true wherever the window has it
  typeof VideoEncoder !== "undefined";

export const compileVideo = async (
  inputFrames: Blob[],
  outputFPS: number,
  updateProgress: (message: string) => void
): Promise<CompiledVideo> => {
  if (inputFrames.length === 0) {
    throw new Error("No frames to compile");
  }
  const onProgress = (done: number, total: number) =>
    updateProgress(`Encoding frame ${done} of ${total}`);

  let result: EncodeResult;
  if (workerEncodingSupported()) {
    try {
      result = await encodeInWorker(inputFrames, outputFPS, onProgress);
    } catch (e) {
      // e.g. OffscreenCanvas without 2d context support in workers
      console.warn("Worker encoding failed, retrying on main thread", e);
      result = await encodeFrames({ frames: inputFrames, fps: outputFPS }, onProgress);
    }
  } else {
    result = await encodeFrames({ frames: inputFrames, fps: outputFPS }, onProgress);
  }

  return {
    blob: new Blob([result.buffer], { type: result.mimeType }),
    previewImage: await makeThumbnail(inputFrames[0]),
    width: result.width,
    height: result.height,
  };
};

const METADATA_PREFIX = "metadata_";
const IMAGE_METADATA_PREFIX = "img_metadata_";

function getMetadataKey(keyUuid: string) {
  return METADATA_PREFIX + keyUuid;
}

function getBlobKey(keyUuid: string) {
  return "blob_" + keyUuid;
}

function getImageMetadataKey(keyUuid: string) {
  return IMAGE_METADATA_PREFIX + keyUuid;
}

function getImageKey(keyUuid: string) {
  return "img_blob_" + keyUuid;
}

export const extensionForMimeType = (mimeType: string): string => {
  const base = mimeType.split(";")[0].trim();
  switch (base) {
    case "video/mp4":
      return "mp4";
    case "video/webm":
      return "webm";
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      return base.split("/")[1] ?? "bin";
  }
};

export const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before revoking
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

export const downloadVideo = async (videoBlob: Blob) => {
  const dateString = new Date().toISOString().replace(/[:.]/g, "-");
  // Older saves are webm blobs; newer ones are usually mp4
  const ext = extensionForMimeType(videoBlob.type || "video/webm");
  downloadBlob(videoBlob, `timelapse-${dateString}.${ext}`);
};

export const saveVideo = async (
  inputBlob: Blob,
  previewImage: string,
  recordingMode: RecordingMode,
  reloadSavedMedia: () => void,
  width: number,
  height: number
): Promise<SavedVideoMetadata> => {
  const keyUuid = newId();

  const videoMetadata: SavedVideoMetadata = {
    type: recordingMode,
    size: inputBlob.size,
    timestamp: Date.now(),
    previewImage: previewImage,
    saveUuid: keyUuid,
    width,
    height,
  };

  await localforage.setItem(getBlobKey(keyUuid), inputBlob);
  await localforage.setItem(getMetadataKey(keyUuid), videoMetadata);
  reloadSavedMedia();
  return videoMetadata;
};

export const getImageArray = async (
  keyUuid: string
): Promise<CapturedFrame[] | null> => {
  const frames = await localforage.getItem<unknown[] | null>(
    getImageKey(keyUuid)
  );
  // Older saves stored base64 data URLs; convert on read
  return frames ? frames.map(normalizeFrame) : null;
};

export const getVideoBlob = async (keyUuid: string) => {
  return await localforage.getItem<Blob | null>(getBlobKey(keyUuid));
};

export const deleteVideo = async (keyUuid: string) => {
  await localforage.removeItem(getMetadataKey(keyUuid));
  await localforage.removeItem(getBlobKey(keyUuid));
};

export const deleteImages = async (keyUuid: string) => {
  await localforage.removeItem(getImageMetadataKey(keyUuid));
  await localforage.removeItem(getImageKey(keyUuid));
};

const getAllWithPrefix = async <T,>(prefix: string): Promise<T[]> => {
  const keys = (await localforage.keys()).filter((k) => k.startsWith(prefix));
  const values = await Promise.all(keys.map((k) => localforage.getItem<T>(k)));
  return values.filter((v) => v !== null);
};

export const getAllSavedVideosMetadata = async () => {
  const videos = await getAllWithPrefix<SavedVideoMetadata>(METADATA_PREFIX);
  return videos.sort((a, b) => b.timestamp - a.timestamp);
};

export const getAllSavedImageMetadata = async () => {
  const images = await getAllWithPrefix<SaveImageMetadata>(
    IMAGE_METADATA_PREFIX
  );
  return images.sort((a, b) => b.timestamp - a.timestamp);
};

/**
 * Small preview image for the saved media lists, as a data URL (it's stored in
 * the metadata record and rendered directly).
 */
export async function makeThumbnail(
  image: Blob,
  width = 50,
  height = 41
): Promise<string> {
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.8);
}

/**
 * Format bytes as human-readable text.
 * https://stackoverflow.com/questions/10420352/converting-file-size-in-bytes-to-human-readable-string
 */
export const humanFileSize = (bytes: number, si = false, dp = 1) => {
  const thresh = si ? 1000 : 1024;

  if (Math.abs(bytes) < thresh) {
    return bytes + " B";
  }

  const units = si
    ? ["kB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"]
    : ["KiB", "MiB", "GiB", "TiB", "PiB", "EiB", "ZiB", "YiB"];
  let u = -1;
  const r = 10 ** dp;

  do {
    bytes /= thresh;
    ++u;
  } while (
    Math.round(Math.abs(bytes) * r) / r >= thresh &&
    u < units.length - 1
  );

  return bytes.toFixed(dp) + " " + units[u];
};
