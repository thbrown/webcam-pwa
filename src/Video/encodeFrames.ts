import {
  BufferTarget,
  CanvasSource,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  OutputFormat,
  QUALITY_HIGH,
  VideoCodec,
  WebMOutputFormat,
} from "mediabunny";

/**
 * Encodes a list of still images into a video using WebCodecs (hardware
 * accelerated where available) and mediabunny for muxing.
 *
 * Frames are decoded one at a time, so memory use is roughly one decoded frame
 * plus the encoded output, regardless of how many frames there are. Works on
 * the main thread or in a worker.
 */

export type EncodeRequest = {
  frames: Blob[];
  fps: number;
};

export type EncodeResult = {
  buffer: ArrayBuffer;
  mimeType: string;
  width: number;
  height: number;
  codec: VideoCodec;
};

type Candidate = {
  format: () => OutputFormat;
  codecs: VideoCodec[];
};

// MP4/H.264 first: it plays and shares everywhere (including iOS Photos).
// WebM is the fallback for browsers that can't encode H.264 (e.g. some Linux
// Firefox builds).
const CANDIDATES: Candidate[] = [
  {
    format: () => new Mp4OutputFormat({ fastStart: "in-memory" }),
    codecs: ["avc", "hevc", "vp9", "av1"],
  },
  { format: () => new WebMOutputFormat(), codecs: ["vp9", "vp8", "av1"] },
];

// When the encoder can't handle the native size (e.g. 4K on an older phone)
// step down through these heights (of the shorter side).
const FALLBACK_SHORT_SIDES = [2160, 1440, 1080, 720, 480];

// Screens show at most ~60 fps; frames beyond that are never seen, but a
// phone still has to decode them (1,200 fps of 4K stutters badly). Above this
// rate frames are evenly skipped so the video keeps its requested length.
export const MAX_OUTPUT_FPS = 60;

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

export const isVideoEncodingSupported = (): boolean =>
  typeof VideoEncoder !== "undefined";

const pickEncoding = async (
  nativeWidth: number,
  nativeHeight: number
): Promise<{
  candidate: Candidate;
  codec: VideoCodec;
  width: number;
  height: number;
}> => {
  const shortSide = Math.min(nativeWidth, nativeHeight);
  const sizes: { width: number; height: number }[] = [
    { width: even(nativeWidth), height: even(nativeHeight) },
  ];
  for (const target of FALLBACK_SHORT_SIDES) {
    if (target < shortSide) {
      const scale = target / shortSide;
      sizes.push({
        width: even(nativeWidth * scale),
        height: even(nativeHeight * scale),
      });
    }
  }

  for (const size of sizes) {
    for (const candidate of CANDIDATES) {
      const codec = await getFirstEncodableVideoCodec(candidate.codecs, {
        ...size,
        quality: QUALITY_HIGH,
      });
      if (codec) {
        return { candidate, codec, ...size };
      }
    }
  }
  throw new Error("This browser can't encode video at any supported size");
};

const createCanvas = (
  width: number,
  height: number
): OffscreenCanvas | HTMLCanvasElement => {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

export const encodeFrames = async (
  { frames, fps }: EncodeRequest,
  onProgress: (done: number, total: number) => void
): Promise<EncodeResult> => {
  if (frames.length === 0) {
    throw new Error("No frames to encode");
  }
  if (!isVideoEncodingSupported()) {
    throw new Error("This browser doesn't support WebCodecs video encoding");
  }

  const first = await createImageBitmap(frames[0]);
  const { candidate, codec, width, height } = await pickEncoding(
    first.width,
    first.height
  );
  first.close();
  const outFps = Math.min(fps, MAX_OUTPUT_FPS);
  const step = fps / outFps; // source frames per output frame (>= 1)
  const outCount = Math.max(1, Math.floor(frames.length / step));
  console.log(
    `Encoding ${outCount} of ${frames.length} frames as ${codec} ${width}x${height} @ ${outFps}fps`
  );

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D;

  const format = candidate.format();
  const output = new Output({ format, target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH });
  // Note: no frameRate metadata - it snaps timestamps and fps may be fractional
  output.addVideoTrack(source);
  await output.start();

  try {
    const frameDuration = 1 / outFps;
    for (let i = 0; i < outCount; i++) {
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(frames[Math.floor(i * step)]);
      } catch (e) {
        // A corrupt frame shouldn't sink the whole video; hold the last frame
        console.warn("Skipping undecodable frame", i, e);
        await source.add(i * frameDuration, frameDuration);
        continue;
      }

      // Letterbox frames whose size differs from the first (e.g. restored sets)
      const scale = Math.min(width / bitmap.width, height / bitmap.height);
      const drawW = bitmap.width * scale;
      const drawH = bitmap.height * scale;
      if (drawW !== width || drawH !== height) {
        ctx.fillStyle = "black";
        ctx.fillRect(0, 0, width, height);
      }
      ctx.drawImage(
        bitmap,
        (width - drawW) / 2,
        (height - drawH) / 2,
        drawW,
        drawH
      );
      bitmap.close();

      // Awaiting respects encoder backpressure, keeping memory flat
      await source.add(i * frameDuration, frameDuration);
      onProgress(i + 1, outCount);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }

  const buffer = (output.target as BufferTarget).buffer;
  return { buffer, mimeType: format.mimeType, width, height, codec };
};
