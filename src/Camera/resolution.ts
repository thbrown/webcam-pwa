/**
 * Resolution and aspect ratio are two independent user choices. Picking one
 * never changes the other (previously each button derived its numbers from
 * the other's *current* value, so e.g. Max after 1:1 silently stayed 1:1).
 *
 * Sizes are short-side lengths and aspects are long:short (>= 1), so the
 * same choice works whichever way the camera reports its orientation.
 */

export type SizePreset = "SD" | "HD" | "FHD" | "UHD" | "Max";
export type AspectPreset = "16:9" | "3:2" | "4:3" | "1:1";

export type ResolutionIntent = {
  /** Preset, or a custom short side in px. Undefined: keep the current size */
  size?: SizePreset | number;
  /** Preset, or a custom long:short ratio. Undefined: the camera's native shape */
  aspect?: AspectPreset | number;
};

export const SIZE_PRESETS: { key: SizePreset; label: string; short?: number }[] = [
  { key: "SD", label: "SD", short: 480 },
  { key: "HD", label: "HD", short: 720 },
  { key: "FHD", label: "FHD", short: 1080 },
  { key: "UHD", label: "4K", short: 2160 },
  { key: "Max", label: "Max" },
];

export const ASPECT_PRESETS: { key: AspectPreset; ratio: number }[] = [
  { key: "16:9", ratio: 16 / 9 },
  { key: "3:2", ratio: 3 / 2 },
  { key: "4:3", ratio: 4 / 3 },
  { key: "1:1", ratio: 1 },
];

type Range = { min?: number; max?: number };
export type SizeCaps = { width?: Range; height?: Range };

/** Largest size the camera reports, as long/short sides */
export const maxSides = (caps: SizeCaps | undefined) => {
  const w = caps?.width?.max;
  const h = caps?.height?.max;
  if (!w || !h) return undefined;
  return {
    long: Math.max(w, h),
    short: Math.min(w, h),
    /** Whether width is the long side in the camera's own coordinates */
    landscape: w >= h,
  };
};

export const nativeAspect = (caps: SizeCaps | undefined): number | undefined => {
  const m = maxSides(caps);
  return m ? m.long / m.short : undefined;
};

export const aspectRatioValue = (
  aspect: ResolutionIntent["aspect"],
  caps: SizeCaps | undefined
): number | undefined => {
  if (aspect === undefined) return nativeAspect(caps);
  if (typeof aspect === "number") return aspect >= 1 ? aspect : 1 / aspect;
  return ASPECT_PRESETS.find((p) => p.key === aspect)?.ratio;
};

/** "16:9" etc. for ratios close to a preset, else e.g. "1.85:1" */
export const formatAspect = (ratio: number | undefined): string => {
  if (!ratio || !isFinite(ratio)) return "?";
  const r = ratio >= 1 ? ratio : 1 / ratio;
  const preset = ASPECT_PRESETS.find((p) => Math.abs(p.ratio - r) < 0.01);
  if (preset) return preset.key;
  if (Math.abs(r - 2) < 0.01) return "2:1";
  return `${r.toFixed(2)}:1`;
};

export const formatSize = (w?: number, h?: number) =>
  w && h ? `${w}×${h}` : "?";

/** Short sides of the presets this camera can deliver */
export const availableSizePresets = (caps: SizeCaps | undefined) => {
  const m = maxSides(caps);
  return SIZE_PRESETS.filter(
    (p) => p.key === "Max" ? !!m : !m || (p.short as number) <= m.short
  );
};

/**
 * Turn an intent into the width/height/aspectRatio to ask the browser for,
 * in the camera's own orientation. `currentShort` is used when no size was
 * chosen. Results are clamped to what the camera says it supports.
 */
export const intentToConstraints = (
  intent: ResolutionIntent,
  caps: SizeCaps | undefined,
  currentShort: number | undefined
): { width: number; height: number; aspectRatio: number } | undefined => {
  const m = maxSides(caps);
  const ratio = aspectRatioValue(intent.aspect, caps) ?? 4 / 3;

  let short: number;
  let long: number;
  if (intent.size === "Max") {
    if (!m) return undefined;
    // Largest rectangle of this shape that fits the sensor
    if (ratio >= m.long / m.short) {
      long = m.long;
      short = Math.round(long / ratio);
    } else {
      short = m.short;
      long = Math.round(short * ratio);
    }
  } else {
    const preset = SIZE_PRESETS.find((p) => p.key === intent.size);
    const s =
      typeof intent.size === "number" ? intent.size : preset?.short ?? currentShort;
    if (!s) return undefined;
    short = s;
    long = Math.round(short * ratio);
    if (m && long > m.long) {
      long = m.long;
      short = Math.round(long / ratio);
    }
    if (m && short > m.short) {
      short = m.short;
      long = Math.round(short * ratio);
    }
  }

  const landscape = m ? m.landscape : true;
  const width = landscape ? long : short;
  const height = landscape ? short : long;
  return { width, height, aspectRatio: width / height };
};

/**
 * Whether the camera delivered (close to) what was asked for. Compares
 * long/short sides, as some browsers rotate the reported size with the screen.
 */
export const sizeMatches = (
  askedW: number,
  askedH: number,
  gotW: number | undefined,
  gotH: number | undefined
) => {
  if (!gotW || !gotH) return true;
  const a = [Math.max(askedW, askedH), Math.min(askedW, askedH)];
  const g = [Math.max(gotW, gotH), Math.min(gotW, gotH)];
  return a.every((v, i) => Math.abs(v - g[i]) <= Math.max(2, v * 0.01));
};
