import React, { useEffect, useRef, useState } from "react";
import {
  Button,
  InputGroup,
  SegmentedControl,
  Slider,
  Spinner,
} from "@blueprintjs/core";
import {
  ChevronDown,
  ChevronRight,
  Lock,
  Minus,
  Plus,
  Undo,
} from "@blueprintjs/icons";
import { RecordingStatus } from "./Types";
import { Camera, GROUPED_SETTINGS, RESOLUTION_KEYS } from "./Camera/useCamera";
import { DesiredConstraints } from "./Camera/cameraSettingsStore";
import {
  ASPECT_PRESETS,
  availableSizePresets,
  formatAspect,
  formatSize,
  maxSides,
  nativeAspect,
  ResolutionIntent,
  SIZE_PRESETS,
  sizeMatches,
} from "./Camera/resolution";
import { showToast } from "./Utils/Toaster";

/*
 * Each setting is a row: bold name (tap to open/close its editor) and its
 * current value as plain text, so touching the row while scrolling can't
 * change anything. Edits apply to the camera live and are saved when the
 * editor closes.
 */

interface CameraSettingsProps {
  camera: Camera;
  recordingStatus: RecordingStatus;
}

type Range = { min: number; max: number; step?: number };
type Caps = Record<string, unknown>;

type Row =
  | { id: "resolution"; kind: "resolution"; label: string; keys: string[] }
  | { id: "aspect"; kind: "aspect"; label: string; keys: string[] }
  | {
      id: string;
      kind: "group";
      label: string;
      keys: string[];
      modeKey: string;
      valueKey: string;
      modes?: string[];
      range?: Range;
    }
  | { id: string; kind: "enum"; label: string; keys: string[]; options: unknown[] }
  | { id: string; kind: "range"; label: string; keys: string[]; range: Range };

// Not shown: identifiers, handled elsewhere (camera picker), or not settable
const HIDDEN = new Set([
  "deviceId",
  "groupId",
  "facingMode",
  ...RESOLUTION_KEYS,
]);

const LABELS: Record<string, string> = {
  whiteBalanceMode: "White balance",
  focusMode: "Focus",
  exposureMode: "Exposure",
  frameRate: "Frame rate",
  resizeMode: "Resize mode",
  exposureCompensation: "Exposure compensation",
  backgroundBlur: "Background blur",
  colorTemperature: "Color temperature",
  iso: "ISO",
};

const humanize = (key: string) =>
  LABELS[key] ??
  key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])/g, (_, c) => " " + c.toLowerCase());

const MODE_LABELS: Record<string, string> = {
  continuous: "Auto",
  manual: "Manual",
  "single-shot": "Once",
  none: "Off",
};
const modeLabel = (m: unknown) => MODE_LABELS[String(m)] ?? String(m);

const isRange = (v: unknown): v is Range =>
  !!v &&
  typeof v === "object" &&
  typeof (v as Range).min === "number" &&
  typeof (v as Range).max === "number" &&
  (v as Range).max > (v as Range).min;

/** Stored constraints may be plain values or { ideal/exact } (older data) */
const plain = (v: unknown): unknown =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as { exact?: unknown; ideal?: unknown }).exact ??
      (v as { ideal?: unknown }).ideal
    : v;

const round = (v: number, digits = 2) => {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
};

export const formatValue = (key: string, v: unknown): string => {
  if (v === undefined || v === null) return "–";
  if (typeof v === "boolean") return v ? "On" : "Off";
  if (typeof v !== "number") return String(v);
  switch (key) {
    case "exposureTime": {
      // Units of 100 µs
      const s = v / 10000;
      if (s >= 1) return `${round(s, 1)} s`;
      return `1/${Math.round(1 / s)} s`;
    }
    case "colorTemperature":
      return `${Math.round(v)} K`;
    case "frameRate":
      return `${round(v, 1)} fps`;
    case "zoom":
      return `${round(v, 1)}×`;
    default:
      return String(Math.abs(v) >= 100 ? Math.round(v) : round(v, 2));
  }
};

const buildRows = (caps: Caps): Row[] => {
  const rows: Row[] = [];
  const range = (k: string) => (isRange(caps[k]) ? (caps[k] as Range) : undefined);
  const options = (k: string) =>
    Array.isArray(caps[k]) && (caps[k] as unknown[]).length > 1
      ? (caps[k] as unknown[])
      : undefined;

  if (isRange(caps.width) && isRange(caps.height)) {
    rows.push({ id: "resolution", kind: "resolution", label: "Resolution", keys: ["width", "height"] });
    rows.push({ id: "aspect", kind: "aspect", label: "Aspect ratio", keys: ["aspectRatio"] });
  }

  const grouped = new Set<string>();
  // Exposure first: it matters most for timelapses
  for (const [modeKey, valueKey] of [...GROUPED_SETTINGS].reverse()) {
    grouped.add(modeKey);
    grouped.add(valueKey);
    const modes = options(modeKey) as string[] | undefined;
    const r = range(valueKey);
    if (!modes && !r) continue;
    rows.push({
      id: modeKey,
      kind: "group",
      label: humanize(modeKey),
      keys: [modeKey, valueKey],
      modeKey,
      valueKey,
      modes,
      range: r,
    });
  }

  const rest: Row[] = [];
  for (const key of Object.keys(caps)) {
    if (HIDDEN.has(key) || grouped.has(key)) continue;
    const o = options(key);
    const r = range(key);
    if (o) rest.push({ id: key, kind: "enum", label: humanize(key), keys: [key], options: o });
    else if (r) rest.push({ id: key, kind: "range", label: humanize(key), keys: [key], range: r });
  }
  rest.sort((a, b) => a.label.localeCompare(b.label));
  return [...rows, ...rest];
};

const RangeEditor = ({
  k,
  range,
  value: raw,
  onChange,
}: {
  k: string;
  range: Range;
  value: unknown;
  onChange: (v: number) => void;
}) => {
  const { min, max } = range;
  const step = range.step && range.step > 0 ? range.step : (max - min) / 100;
  const value = Math.min(Math.max(typeof raw === "number" ? raw : min, min), max);
  const nudge = (dir: number) =>
    onChange(Math.min(Math.max(value + dir * step, min), max));
  return (
    <div className="setting-range">
      <Button minimal icon={<Minus />} onClick={() => nudge(-1)} aria-label="Decrease" />
      <div className="setting-slider">
        <Slider
          min={min}
          max={max}
          stepSize={step}
          value={value}
          labelValues={[min, max]}
          labelRenderer={(v) => formatValue(k, v)}
          onChange={onChange}
        />
      </div>
      <Button minimal icon={<Plus />} onClick={() => nudge(1)} aria-label="Increase" />
    </div>
  );
};

const CustomSize = ({
  width,
  height,
  onApply,
}: {
  width?: number;
  height?: number;
  onApply: (w: number, h: number) => void;
}) => {
  const [w, setW] = useState<string>(String(width ?? ""));
  const [h, setH] = useState<string>(String(height ?? ""));
  const W = parseInt(w);
  const H = parseInt(h);
  const valid = W > 0 && H > 0;
  return (
    <div className="setting-custom-size">
      <InputGroup type="number" inputMode="numeric" value={w} onChange={(e) => setW(e.target.value)} placeholder="width" />
      <span>×</span>
      <InputGroup type="number" inputMode="numeric" value={h} onChange={(e) => setH(e.target.value)} placeholder="height" />
      <Button disabled={!valid} onClick={() => onApply(W, H)}>
        Apply
      </Button>
    </div>
  );
};

export const CameraSettings = (props: CameraSettingsProps): JSX.Element => {
  const { camera, recordingStatus } = props;
  const [expanded, setExpanded] = useState(false);
  const [openId, setOpenId] = useState<string | undefined>();
  const recording = recordingStatus !== "Stopped";

  // Save live edits when an editor closes (or the whole list does)
  const saveRef = useRef(camera.saveSettings);
  saveRef.current = camera.saveSettings;
  const editingRef = useRef(false);
  useEffect(() => {
    if (editingRef.current) saveRef.current();
    editingRef.current = openId !== undefined;
  }, [openId, expanded]);
  useEffect(
    () => () => {
      if (editingRef.current) saveRef.current();
    },
    []
  );

  if (camera.status !== "initialized") return <></>;

  const caps = (camera.capabilities ?? {}) as Caps;
  // Real largest mode once measured; capabilities until then
  const sizeCaps = camera.nativeMax
    ? { width: { max: camera.nativeMax.width }, height: { max: camera.nativeMax.height } }
    : (caps as never);
  const settings = camera.settings as Record<string, unknown>;
  const desired = camera.desired as Record<string, unknown>;
  const intent = camera.resolutionIntent;
  const pending = camera.pendingKeys.length > 0;

  let rows: Row[] = [];
  let renderError: string | undefined;
  try {
    rows = buildRows(caps);
  } catch (e) {
    // Some cameras report odd capability shapes; don't take the app down
    console.error("Camera settings error", e);
    renderError = String(e);
  }

  const apply = (patch: Record<string, unknown>) =>
    camera.applyConstraints(patch as DesiredConstraints, { persist: false });
  const setResolution = (next: ResolutionIntent) =>
    camera.setResolution(next, { persist: false });

  const toggle = (id: string) => setOpenId((cur) => (cur === id ? undefined : id));

  // ---- markers --------------------------------------------------------

  const isModified = (row: Row): boolean => {
    if (row.kind === "resolution")
      return intent ? intent.size !== undefined : "height" in desired;
    if (row.kind === "aspect")
      return intent ? intent.aspect !== undefined : "aspectRatio" in desired;
    return row.keys.some((k) => k in desired);
  };

  const isLocked = (row: Row) => row.keys.some((k) => camera.lockedKeys.includes(k));

  /** What was asked for, if the camera delivered something else */
  const mismatch = (row: Row): string | undefined => {
    if (pending) return undefined;
    const numberOff = (k: string, r?: Range) => {
      const want = plain(desired[k]);
      const got = settings[k];
      if (typeof want !== "number" || typeof got !== "number") return false;
      const tol = Math.max(r?.step ?? 0, r ? (r.max - r.min) * 0.01 : 0, 1e-6);
      return Math.abs(want - got) > tol;
    };
    const valueOff = (k: string) => {
      const want = plain(desired[k]);
      return want !== undefined && settings[k] !== undefined && String(want) !== String(settings[k]);
    };
    switch (row.kind) {
      case "resolution": {
        const w = plain(desired.width);
        const h = plain(desired.height);
        if (typeof w !== "number" || typeof h !== "number") return undefined;
        return sizeMatches(w, h, settings.width as number, settings.height as number)
          ? undefined
          : formatSize(w, h);
      }
      case "aspect": {
        const want = plain(desired.aspectRatio);
        const got =
          (settings.width as number) / (settings.height as number) || undefined;
        if (typeof want !== "number" || !got) return undefined;
        const g = got >= 1 ? got : 1 / got;
        const w = want >= 1 ? want : 1 / want;
        return Math.abs(g - w) / w > 0.01 ? formatAspect(w) : undefined;
      }
      case "group": {
        if (valueOff(row.modeKey)) return modeLabel(plain(desired[row.modeKey]));
        // (modeLabel: Auto/Manual/Once rather than continuous/manual/...)
        // Values only stick in manual mode
        if (settings[row.modeKey] === "manual" && numberOff(row.valueKey, row.range))
          return formatValue(row.valueKey, plain(desired[row.valueKey]));
        return undefined;
      }
      case "enum":
        return valueOff(row.id) ? formatValue(row.id, plain(desired[row.id])) : undefined;
      case "range":
        return numberOff(row.id, row.range)
          ? formatValue(row.id, plain(desired[row.id]))
          : undefined;
    }
  };

  // ---- values ---------------------------------------------------------

  const sizeLabel = () => {
    const actual = formatSize(settings.width as number, settings.height as number);
    if (!intent || intent.size === undefined) return actual;
    const preset = SIZE_PRESETS.find((p) => p.key === intent.size);
    return `${preset ? preset.label : "Custom"} · ${actual}`;
  };

  const aspectLabel = () => {
    const actual = formatAspect(
      (settings.width as number) / (settings.height as number)
    );
    const native = intent ? intent.aspect === undefined : !("aspectRatio" in desired);
    if (native) return `Native · ${actual}`;
    return actual;
  };

  const valueText = (row: Row): string => {
    switch (row.kind) {
      case "resolution":
        return sizeLabel();
      case "aspect":
        return aspectLabel();
      case "group": {
        const mode = settings[row.modeKey];
        const value = settings[row.valueKey];
        const parts: string[] = [];
        if (mode !== undefined) parts.push(modeLabel(mode));
        if (value !== undefined) parts.push(formatValue(row.valueKey, value));
        return parts.join(" · ") || "–";
      }
      default:
        return formatValue(row.id, settings[row.id]);
    }
  };

  // ---- reset ----------------------------------------------------------

  const resetRow = async (row: Row) => {
    if (row.kind === "aspect") {
      if (intent?.size !== undefined) {
        await setResolution({ size: intent.size, aspect: undefined });
      } else {
        await camera.resetKeys(RESOLUTION_KEYS, !recording);
      }
      return;
    }
    if (row.kind === "resolution") {
      const keepAspect = intent?.aspect;
      const ok = await camera.resetKeys(RESOLUTION_KEYS, !recording);
      if (ok && keepAspect !== undefined) {
        await camera.setResolution({ aspect: keepAspect });
      }
      if (!ok) showToast("Can't reset this while recording", "warning");
      return;
    }
    const ok = await camera.resetKeys(row.keys, !recording);
    if (!ok) {
      showToast(
        "Resetting this needs a camera restart; stop recording first",
        "warning"
      );
    }
  };

  // ---- editors --------------------------------------------------------

  const options = (values: unknown[], label: (v: unknown) => string) =>
    values.map((v) => ({ label: label(v), value: String(v) }));

  /** A typed-in ratio that is really 16:9 etc. counts as that preset */
const asPreset = (ratio: number): ResolutionIntent["aspect"] =>
  ASPECT_PRESETS.find((p) => Math.abs(p.ratio - ratio) < 0.005)?.key ?? ratio;

const fromOption = (values: unknown[], s: string) =>
    values.find((v) => String(v) === s);

  const renderEditor = (row: Row) => {
    if ((row.kind === "resolution" || row.kind === "aspect") && recording) {
      return <i>Can't be changed while recording</i>;
    }
    switch (row.kind) {
      case "resolution": {
        const presets = availableSizePresets(sizeCaps);
        const m = camera.nativeMax ? maxSides(sizeCaps) : undefined;
        const current =
          typeof intent?.size === "string" ? intent.size : intent?.size !== undefined ? "custom" : undefined;
        return (
          <>
            <SegmentedControl
              fill
              options={[
                ...presets.map((p) => ({ label: p.label, value: p.key })),
                { label: "Custom", value: "custom" },
              ]}
              value={current ?? ""}
              onValueChange={(v) =>
                v === "custom"
                  ? setResolution({
                      ...intent,
                      size: Math.min(settings.width as number, settings.height as number),
                    })
                  : setResolution({ ...intent, size: v as ResolutionIntent["size"] })
              }
            />
            {current === "custom" ? (
              <CustomSize
                width={settings.width as number}
                height={settings.height as number}
                onApply={(W, H) =>
                  setResolution({
                    size: Math.min(W, H),
                    aspect: asPreset(Math.max(W, H) / Math.min(W, H)),
                  })
                }
              />
            ) : null}
            <div className="setting-hint">
              Short side: SD 480 · HD 720 · FHD 1080 · 4K 2160
              {m ? ` · Max ${formatSize(m.long, m.short)}` : ""}. Keeps the
              chosen aspect ratio.
            </div>
          </>
        );
      }
      case "aspect": {
        // Only known once measured (see useCamera measureNativeMax)
        const native = camera.nativeMax ? nativeAspect(sizeCaps) : undefined;
        const current =
          !intent && "aspectRatio" in desired
            ? "" // saved before choices were tracked: nothing selected
            : intent?.aspect === undefined
            ? "native"
            : typeof intent.aspect === "number"
            ? "custom"
            : intent.aspect;
        return (
          <>
            <SegmentedControl
              fill
              options={[
                { label: native ? `Native ${formatAspect(native)}` : "Native", value: "native" },
                ...ASPECT_PRESETS.filter(
                  (p) => !native || Math.abs(p.ratio - native) > 0.01
                ).map((p) => ({ label: p.key, value: p.key })),
                ...(current === "custom"
                  ? [{ label: formatAspect(intent?.aspect as number), value: "custom" }]
                  : []),
              ]}
              value={current}
              onValueChange={(v) =>
                v !== "custom" &&
                setResolution({
                  ...intent,
                  aspect: v === "native" ? undefined : (v as ResolutionIntent["aspect"]),
                })
              }
            />
            <div className="setting-hint">
              Native is the camera's full sensor shape. Keeps the chosen
              resolution.
            </div>
          </>
        );
      }
      case "group": {
        const { modeKey, valueKey, modes, range } = row;
        const setMode = (mode: string) => {
          const patch: Record<string, unknown> = { [modeKey]: mode };
          // Manual without a value can jump anywhere: pin the current one
          const cur = settings[valueKey];
          if (mode === "manual" && range && typeof cur === "number") {
            patch[valueKey] = Math.min(Math.max(cur, range.min), range.max);
          }
          apply(patch);
        };
        return (
          <>
            {modes ? (
              <SegmentedControl
                fill
                options={options(modes, modeLabel)}
                value={String(settings[modeKey] ?? "")}
                onValueChange={setMode}
              />
            ) : null}
            {range ? (
              <>
                <RangeEditor
                  k={valueKey}
                  range={range}
                  value={settings[valueKey]}
                  onChange={(v) =>
                    apply({
                      ...(modes?.includes("manual") ? { [modeKey]: "manual" } : {}),
                      [valueKey]: v,
                    })
                  }
                />
                {modes?.includes("manual") && settings[modeKey] !== "manual" ? (
                  <div className="setting-hint">
                    Adjusting the {humanize(valueKey).toLowerCase()} switches to
                    Manual.
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        );
      }
      case "enum":
        return (
          <SegmentedControl
            fill
            options={options(row.options, (v) => formatValue(row.id, v))}
            value={String(settings[row.id] ?? "")}
            onValueChange={(s) => apply({ [row.id]: fromOption(row.options, s) })}
          />
        );
      case "range":
        return (
          <RangeEditor k={row.id} range={row.range} value={settings[row.id]} onChange={(v) => apply({ [row.id]: v })} />
        );
    }
  };

  const renderRow = (row: Row) => {
    const open = openId === row.id;
    const modified = isModified(row);
    const asked = mismatch(row);
    const locked = isLocked(row);
    const busy = row.keys.some((k) => camera.pendingKeys.includes(k)) ||
      (row.kind === "aspect" && camera.pendingKeys.some((k) => RESOLUTION_KEYS.includes(k)));
    return (
      <div key={row.id} className={"setting" + (open ? " open" : "")}>
        <div className="setting-row">
          <button
            type="button"
            className={"setting-name" + (modified ? " modified" : "")}
            onClick={() => toggle(row.id)}
            aria-expanded={open}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span className="setting-label">{row.label}</span>
            {modified ? <span className="setting-dot" title="Changed from default" /> : null}
            {locked ? <Lock size={12} className="setting-lock" title="Locked for this timelapse" /> : null}
          </button>
          <div className={"setting-value" + (asked ? " mismatch" : "")}>
            {busy ? <Spinner size={12} /> : null}
            <span>{valueText(row)}</span>
            {asked ? <span className="setting-asked">asked {asked}</span> : null}
          </div>
        </div>
        {open ? (
          <div className="setting-editor">
            {locked ? (
              <div className="setting-hint">
                Locked at its current value for this timelapse. Changing it
                takes over from the lock.
              </div>
            ) : null}
            {renderEditor(row)}
            {modified &&
            !(recording && (row.kind === "resolution" || row.kind === "aspect")) ? (
              <Button small minimal icon={<Undo />} onClick={() => resetRow(row)}>
                Reset to {row.kind === "group" ? "auto" : "default"}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <div className={"expansion-button-container"}>
        <Button
          icon={expanded ? <ChevronDown /> : <ChevronRight />}
          alignText={"left"}
          onClick={() => {
            setExpanded((e) => !e);
            setOpenId(undefined);
          }}
          fill={true}
          minimal={true}
        >
          {expanded ? "Hide" : "Show"} Camera Settings
        </Button>
      </div>
      {expanded ? (
        <div className="expansion-content">
          {renderError ? (
            <i>Camera settings couldn't be displayed: {renderError}</i>
          ) : rows.length === 0 ? (
            <i>No camera settings available</i>
          ) : (
            <>
              <div className="settings-list">{rows.map(renderRow)}</div>
              <div className="settings-legend">
                <span><span className="setting-dot" /> changed</span>
                <span className="mismatch">red: camera gave something else</span>
                <span><Lock size={11} /> locked for timelapse</span>
              </div>
              <Button
                fill={true}
                onClick={() => {
                  setOpenId(undefined);
                  camera.resetSettings();
                }}
                disabled={recording}
              >
                Reset all settings
              </Button>
            </>
          )}
        </div>
      ) : null}
    </>
  );
};
