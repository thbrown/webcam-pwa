import { CapturedFrame, CaptureType } from "../Types";

/** Decode a base64 data URL to a Blob without going through fetch(). */
export const dataUrlToBlob = (dataUrl: string): Blob => {
  const comma = dataUrl.indexOf(",");
  const header = dataUrl.substring(0, comma);
  const mimeType = header.match(/^data:([^;]+)/)?.[1] ?? "image/png";
  const binary = atob(dataUrl.substring(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
};

/**
 * Frames used to be stored as base64 data URL strings. Accept either shape so
 * existing saved image sets and in-progress recordings keep working.
 */
export const normalizeFrame = (raw: unknown): CapturedFrame => {
  const frame = raw as { image: Blob | string; type: CaptureType };
  if (typeof frame.image === "string") {
    return { ...frame, image: dataUrlToBlob(frame.image) };
  }
  return frame as CapturedFrame;
};

export const JPEG_QUALITY = 0.92;

/**
 * Draws the current video frame and encodes it as JPEG. JPEG is supported by
 * every browser's canvas encoder (Safari silently returns PNG for WebP), and is
 * much cheaper to encode than WebP or PNG.
 */
export const grabFrame = async (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement
): Promise<Blob> => {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) {
    throw new Error("Camera isn't producing frames");
  }
  // Size from the live video every time: a resolution or camera change would
  // otherwise leave the canvas at stale dimensions
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  canvas.getContext("2d").drawImage(video, 0, 0, width, height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("Frame encoding failed")),
      "image/jpeg",
      JPEG_QUALITY
    );
  });
};
