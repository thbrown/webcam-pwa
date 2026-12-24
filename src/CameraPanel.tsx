import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Radio,
  RadioGroup,
  Spinner,
  Tab,
  Tabs,
} from "@blueprintjs/core";
import React, { useRef, useState, useEffect } from "react";
import {
  Time,
  Stopwatch,
  Camera as CameraIcon,
  MobileVideo,
  Flash,
  Moon,
  Lock,
} from "@blueprintjs/icons";
import {
  compileVideo,
  makeThumbnail,
  savePictures,
  saveVideo,
} from "./Utils/VideoStorageUtils";
import { grabFrame, waitForVideoFrames } from "./Utils/FrameUtils";
import { useWakeLock } from "./Utils/useWakeLock";
import { checkStorageSpace, ensurePersistentStorage } from "./Utils/StorageUtils";
import { ScreenOffOverlay } from "./ScreenOffOverlay";

/** Low power mode only kicks in when frames are at least this far apart */
export const LOCK_NAMES: Record<string, string> = {
  exposureMode: "exposure",
  focusMode: "focus",
  whiteBalanceMode: "white balance",
};
const LOW_POWER_MIN_INTERVAL_MS = 30_000;
/** How long before a capture the camera is turned back on in low power mode */
const WARMUP_MS = 4_000;
import { showError, showToast } from "./Utils/Toaster";
import { Tooltip } from "./Utils/HoverTooltip";
import { TimelapseRecordingStats } from "./Timelapse/TimelapseRecordingStats";
import { StopMotionRecordingStats } from "./StopMotion/StopMotionRecordingStats";
import { TimelapseControl } from "./Timelapse/TimelapseControl";
import { StopMotionControl } from "./StopMotion/StopMotionControl";
import { SolarControl } from "./Solar/SolarControl";
import { CameraSettings } from "./CameraSettings";
import { TimelapseParameters } from "./Timelapse/TimelapseParameters";
import { StopMotionParameters } from "./StopMotion/StopMotionParameters";
import { SolarParameters } from "./Solar/SolarParameters";
import { CaptureTime, getTimes } from "./Utils/SolarTimeUtil";
import {
  nextIntervalTarget,
  scheduleAt,
  ScheduledTask,
} from "./Utils/Scheduler";
import { SolarRecordingStats } from "./Solar/SolarRecordingStats";
import {
  setSetting,
  getSavedFrames,
  saveFrame,
  clearFrames,
  updateSetting,
  removeFrames,
  nextFrameSeq,
} from "./Utils/SettingsStorageUtils";
import {
  AUTO_MAX_FRAMES,
  AUTO_START_INTERVAL_MS,
  frameSignature,
  pacedIndices,
  signatureFromBlob,
} from "./Timelapse/pacing";
import {
  OutputSpec,
  RecordingStatus,
  Location,
  CapturedFrame,
  RecordingMode,
} from "./Types";
import { assertNever } from "./Utils/GenericUtils";
import { useCamera } from "./Camera/useCamera";

interface CameraPanelProps {
  /** The Camera tab is showing (the panel stays mounted on other tabs) */
  active: boolean;
  recordingStatus: RecordingStatus;
  setRecordingStatus: (v: RecordingStatus) => void;
  reloadSavedMedia: () => void;
  setVideoToShow: (video: Blob) => void;
  setInfoDialogContent: (value: React.ReactNode) => void;
  initializing: boolean;
  setInitializing: (value: boolean) => void;
  recordingMode: RecordingMode;
  setRecordingMode: (value: RecordingMode) => void;
  capturedFrames: CapturedFrame[];
  setCapturedFrames: (
    value: CapturedFrame[] | ((prevFrames: CapturedFrame[]) => CapturedFrame[])
  ) => void;
  /** Set when a saved image set is restored: re-apply its resolution */
  restoreResolution?: { width: number; height: number };
  clearRestoreResolution: () => void;
}

/** Persist a value whenever it changes (after initial state has loaded) */
const usePersistOnChange = (
  value: unknown,
  key: string,
  initializing: boolean
) => {
  useEffect(() => {
    if (!initializing) {
      setSetting(key, value);
    }
  }, [value]);
};

/** Release the camera this long after it stops being in use */
const IDLE_RELEASE_MS = 2_000;

const usePageVisible = (): boolean => {
  const [visible, setVisible] = useState(
    () => document.visibilityState === "visible"
  );
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("pageshow", onChange);
    window.addEventListener("pagehide", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("pageshow", onChange);
      window.removeEventListener("pagehide", onChange);
    };
  }, []);
  return visible;
};

const useScreenOrientation = (): "portrait" | "landscape" => {
  const query = "(orientation: portrait)";
  const [portrait, setPortrait] = useState(
    () => window.matchMedia(query).matches
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setPortrait(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return portrait ? "portrait" : "landscape";
};

export function CameraPanel(props: CameraPanelProps): JSX.Element {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const camera = useCamera(videoRef);
  const screenOrientation = useScreenOrientation();
  const pageVisible = usePageVisible();

  // Close the camera (and the browser's "camera in use" indicator) while
  // nobody is looking and nothing is recording; reopen on return with the
  // same device, settings and locks. Only reopens what it closed itself, so
  // it never triggers a permission prompt.
  const idleReleasedRef = useRef(false);
  const inUse = props.active && pageVisible;
  useEffect(() => {
    if (props.recordingStatus === "Recording") return;
    if (!inUse) {
      if (camera.status !== "initialized" || camera.suspended) return;
      const timer = setTimeout(() => {
        idleReleasedRef.current = true;
        camera.suspend();
      }, IDLE_RELEASE_MS);
      return () => clearTimeout(timer);
    }
    if (idleReleasedRef.current) {
      idleReleasedRef.current = false;
      camera.resume();
    }
  }, [inUse, props.recordingStatus, camera.status, camera.suspended]);

  const [savingVideo, setSavingVideo] = useState<boolean>(false);
  const [videoSaveMessage, setVideoSaveMessage] = useState<string>("");
  /** Timelapse lock progress, shown over the preview */
  const [lockPhase, setLockPhase] = useState<
    { kind: "locking" } | { kind: "done"; failed: string[] } | undefined
  >();
  const lockPhaseTimer = useRef<ReturnType<typeof setTimeout>>();
  const showLockPhase = (phase: typeof lockPhase, hideAfterMs?: number) => {
    clearTimeout(lockPhaseTimer.current);
    setLockPhase(phase);
    if (hideAfterMs) {
      lockPhaseTimer.current = setTimeout(() => setLockPhase(undefined), hideAfterMs);
    }
  };
  const [statusMessages, setStatusMessages] = useState<{
    [key: string]: string;
  }>({});
  const [isCameraSelectDialogOpen, setIsCameraSelectDialogOpen] =
    useState<boolean>(false);

  const [outputSpec, setOutputSpec] = useState<OutputSpec>("FPS");
  const [outputDuration, setOutputDuration] = useState<number>(1000);
  const [outputFPS, setOutputFPS] = useState<number>(30);
  const [enableSavePictures, setEnableSavePictures] = useState<boolean>(true);
  const [lockDuringTimelapse, setLockDuringTimelapse] = useState<boolean>(true);
  const [lowPowerMode, setLowPowerMode] = useState<boolean>(false);
  const [screenOff, setScreenOff] = useState<boolean>(false);
  /** Whether the running recording turns the camera off between frames */
  const lowPowerActiveRef = useRef(false);

  // Timelapse State
  const [timelapseInterval, setTimelapseInterval] = useState<number>(1000);
  /** Auto: the interval grows as the recording runs (see Timelapse/pacing) */
  const [timelapseAuto, setTimelapseAuto] = useState<boolean>(true);
  const [autoInterval, setAutoInterval] = useState<number>(AUTO_START_INTERVAL_MS);
  /** Read by the running capture chain, which outlives renders */
  const autoIntervalRef = useRef(AUTO_START_INTERVAL_MS);
  const updateAutoInterval = (ms: number) => {
    autoIntervalRef.current = ms;
    setAutoInterval(ms);
  };
  const [smartPacing, setSmartPacing] = useState<boolean>(false);

  // Solar State
  const [captureTimes, setCaptureTimes] = useState<string[]>([]);
  const [location, setLocation] = useState<Location>({
    // Denver default
    longitude: -104.991531,
    latitude: 39.742043,
  });
  const [captureQueue, setCaptureQueue] = useState<CaptureTime[]>([]);

  usePersistOnChange(props.recordingMode, "recordingMode", props.initializing);
  usePersistOnChange(location, "location", props.initializing);
  usePersistOnChange(captureTimes, "captureTimes", props.initializing);
  usePersistOnChange(timelapseInterval, "timelapseInterval", props.initializing);
  usePersistOnChange(enableSavePictures, "enableSavePictures", props.initializing);
  usePersistOnChange(outputSpec, "outputSpec", props.initializing);
  usePersistOnChange(outputFPS, "outputFPS", props.initializing);
  usePersistOnChange(outputDuration, "outputDuration", props.initializing);
  usePersistOnChange(lockDuringTimelapse, "lockDuringTimelapse", props.initializing);
  usePersistOnChange(lowPowerMode, "lowPowerMode", props.initializing);
  usePersistOnChange(timelapseAuto, "timelapseAuto", props.initializing);
  usePersistOnChange(autoInterval, "timelapseAutoInterval", props.initializing);
  usePersistOnChange(smartPacing, "smartPacing", props.initializing);

  // Keep the screen (and with it the page and camera) awake while recording
  useWakeLock(props.recordingStatus === "Recording");

  // Recording is when losing storage would hurt: ask for it to be persistent
  useEffect(() => {
    if (props.recordingStatus === "Recording") {
      ensurePersistentStorage();
      checkStorageSpace();
    }
  }, [props.recordingStatus]);
  useEffect(() => {
    if (props.capturedFrames.length > 0 && props.capturedFrames.length % 50 === 0) {
      checkStorageSpace();
    }
  }, [props.capturedFrames.length]);

  // Frames are persisted one at a time (rewriting the array each capture is slow)
  useEffect(() => {
    if (props.initializing) return;
    if (props.capturedFrames.length === 0) {
      clearFrames();
    } else {
      const last = props.capturedFrames.length - 1;
      saveFrame(props.capturedFrames[last], last).catch((e) =>
        showError("Couldn't store frame (device storage may be full)", e)
      );
    }
  }, [props.capturedFrames]);

  // Load saved state on mount. This no longer waits for the camera, so
  // settings and in-progress frames show up even before permission is granted.
  useEffect(() => {
    (async () => {
      await updateSetting("recordingMode", props.setRecordingMode);
      await updateSetting("recordingStatus", props.setRecordingStatus);
      await updateSetting("timelapseInterval", setTimelapseInterval);
      await updateSetting("location", setLocation);
      await updateSetting("captureTimes", setCaptureTimes);
      await updateSetting("enableSavePictures", setEnableSavePictures);
      await updateSetting("outputSpec", setOutputSpec);
      await updateSetting("outputFPS", setOutputFPS);
      await updateSetting("outputDuration", setOutputDuration);
      await updateSetting("lockDuringTimelapse", setLockDuringTimelapse);
      await updateSetting("lowPowerMode", setLowPowerMode);
      await updateSetting("timelapseAuto", setTimelapseAuto);
      await updateSetting("timelapseAutoInterval", updateAutoInterval);
      await updateSetting("smartPacing", setSmartPacing);

      const frames = await getSavedFrames();
      if (frames.length > 0) props.setCapturedFrames(frames);

      props.setInitializing(false);
    })();
  }, []);

  // Resume an interrupted recording once both state and camera are ready
  const resumedRef = useRef(false);
  useEffect(() => {
    if (
      resumedRef.current ||
      props.initializing ||
      camera.status !== "initialized"
    ) {
      return;
    }
    resumedRef.current = true;
    if (props.recordingStatus !== "Recording") {
      return;
    }
    console.log("Status was 'Recording', resuming...", props.recordingMode);

    switch (props.recordingMode) {
      case "Timelapse":
        startTimelapse();
        break;
      case "StopMotion":
        props.setRecordingStatus("Paused");
        break;
      case "Solar":
        scheduleSolarTimelapse();
        break;
      default:
        assertNever(props.recordingMode);
    }
  }, [props.initializing, camera.status]);

  // Restoring a saved image set: match its resolution
  useEffect(() => {
    if (props.restoreResolution && camera.status === "initialized") {
      const { width, height } = props.restoreResolution;
      camera.applyConstraints({ width, height });
      props.clearRestoreResolution();
    }
  }, [props.restoreResolution, camera.status]);

  /** The pending scheduled capture, if any */
  const taskRef = useRef<ScheduledTask | null>(null);
  /** Bumped on every start/pause/stop so stale capture chains end themselves */
  const runIdRef = useRef(0);

  const cancelSchedule = () => {
    runIdRef.current++;
    taskRef.current?.cancel();
    taskRef.current = null;
  };

  const setStatusMessage = (key: string, message: string | undefined) =>
    setStatusMessages(({ [key]: _old, ...rest }) =>
      message === undefined ? rest : { ...rest, [key]: message }
    );

  const captureFrame = async (
    solarEvent?: string
  ): Promise<CapturedFrame | undefined> => {
    if (!canvasRef.current || !videoRef.current) return;
    let image: Blob;
    try {
      // No-op when the camera is already streaming
      await waitForVideoFrames(videoRef.current);
      image = await grabFrame(videoRef.current, canvasRef.current);
    } catch (e) {
      showError("Failed to capture frame", e);
      return;
    }
    const extra = {
      seq: nextFrameSeq(),
      // From the full-size canvas just drawn: same picture as the JPEG
      signature: frameSignature(canvasRef.current),
    };
    const newFrame: CapturedFrame =
      props.recordingMode === "Solar"
        ? { image, type: { mode: "Solar", solarEvent }, ...extra }
        : { image, type: { mode: props.recordingMode }, ...extra };
    props.setCapturedFrames((prevFrames) => [...prevFrames, newFrame]);
    return newFrame;
  };

  const captureStopMotionFrame = async (): Promise<void> => {
    props.setRecordingStatus("Recording");
    // Set timeout for button perf
    setTimeout(async () => {
      await captureFrame();
      setTimeout(() => {
        props.setRecordingStatus("Paused");
      }, 100);
    }, 1);
  };

  /**
   * Schedule a capture at `target`. In low power mode the camera is turned
   * off between captures and turned back on WARMUP_MS before the target.
   */
  const scheduleCaptureAt = (
    runId: number,
    target: number,
    onFire: (lateByMs: number) => Promise<void>
  ) => {
    const isCurrent = () => runId === runIdRef.current;
    const fire = async (lateByMs: number) => {
      if (!isCurrent()) return;
      if (lowPowerActiveRef.current) {
        // Woken late (device slept) or never suspended: make sure it's on
        await camera.resume();
        await waitForVideoFrames(videoRef.current, { settleFrames: 2 });
      }
      if (!isCurrent()) return;
      await onFire(lateByMs);
    };

    if (lowPowerActiveRef.current && target - Date.now() > 2 * WARMUP_MS) {
      camera.suspend();
      taskRef.current = scheduleAt(target - WARMUP_MS, async () => {
        if (!isCurrent()) return;
        await camera.resume();
        if (!isCurrent()) return;
        taskRef.current = scheduleAt(target, fire);
      });
    } else {
      taskRef.current = scheduleAt(target, fire);
    }
  };

  /** Undo recording-only camera changes (low power, locked exposure) */
  const restoreCamera = () => {
    showLockPhase(undefined);
    lowPowerActiveRef.current = false;
    camera.resume();
    camera.unlockAutoSettings();
  };

  const scheduleSolarTimelapse = (): void => {
    if (captureTimes.length === 0) {
      props.setInfoDialogContent(
        <div>
          In solar mode, you must select at least one solar position for which
          to capture frames, otherwise no frames will be captured!
        </div>
      );
      return;
    }
    cancelSchedule();
    const runId = runIdRef.current;
    props.setRecordingStatus("Recording");
    // Solar captures are hours apart: always worth turning the camera off
    lowPowerActiveRef.current = lowPowerMode;

    const queue = getTimes(location.latitude, location.longitude).filter((v) =>
      captureTimes.includes(v.type)
    );
    setCaptureQueue(queue);

    if (queue.length === 0) {
      // e.g. no astronomical dusk during a high-latitude summer
      setStatusMessage(
        "solar",
        "None of the selected solar positions occur in the next two days at this location. Checking again later."
      );
      taskRef.current = scheduleAt(Date.now() + 6 * 3600_000, () => {
        if (runId === runIdRef.current) scheduleSolarTimelapse();
      });
      return;
    }
    setStatusMessage("solar", undefined);

    const next = queue[0];
    scheduleCaptureAt(runId, next.time.getTime(), async (lateByMs) => {
      setStatusMessage(
        "late",
        lateByMs > 60_000
          ? `The ${next.type} frame was captured ${Math.round(
              lateByMs / 60_000
            )} min late (the device was likely asleep). Keep the screen on for accurate captures.`
          : undefined
      );
      await captureFrame(next.type);
      if (runId === runIdRef.current) scheduleSolarTimelapse();
    });
  };

  const startTimelapse = (): void => {
    cancelSchedule();
    const runId = runIdRef.current;
    props.setRecordingStatus("Recording");
    setStatusMessage("slow", undefined);

    // Captures are anchored to the start time (no drift); see nextIntervalTarget
    const anchor = Date.now();
    const auto = timelapseAuto;
    // A new auto recording starts fast; resuming one carries on where it was
    if (auto && props.capturedFrames.length === 0) {
      updateAutoInterval(AUTO_START_INTERVAL_MS);
    }
    // Auto doubles this while recording, so always read it fresh
    const currentInterval = () =>
      auto ? autoIntervalRef.current : timelapseInterval;

    const scheduleNext = () => {
      if (runId !== runIdRef.current) return;
      const interval = currentInterval();
      lowPowerActiveRef.current =
        lowPowerMode && interval >= LOW_POWER_MIN_INTERVAL_MS;
      scheduleCaptureAt(runId, nextIntervalTarget(anchor, interval), async () => {
        await timedCapture();
        scheduleNext();
      });
    };

    // Warn if a capture takes longer than the interval (slots get skipped)
    const timedCapture = async () => {
      const before = Date.now();
      await captureFrame();
      setStatusMessage(
        "slow",
        // Auto: slow captures just mean a longer effective interval
        !auto && Date.now() - before > currentInterval()
          ? "WARNING - this device can't capture frames as often as the selected interval. Some frames will be skipped."
          : undefined
      );
    };

    // Delay the first capture a tick so the start button stays responsive
    setTimeout(async () => {
      if (runId !== runIdRef.current) return;
      // First frame right away, on auto: that's the look the lock matches
      await timedCapture();
      // Then fix exposure/focus/white balance so the timelapse doesn't
      // flicker (also makes low-power wake-ups instant). Later frames wait
      // for this; with anchored scheduling at worst a slot is skipped.
      if (lockDuringTimelapse && runId === runIdRef.current) {
        showLockPhase({ kind: "locking" });
        const { locked, failed } = await camera.lockAutoSettings();
        if (runId !== runIdRef.current) {
          // Stopped while calibrating: don't leave the camera locked
          showLockPhase(undefined);
          await camera.unlockAutoSettings();
          return;
        }
        if (locked.length === 0 && failed.length === 0) {
          // Nothing lockable on this camera
          showLockPhase(undefined);
        } else {
          showLockPhase({ kind: "done", failed }, failed.length ? 5000 : 2000);
        }
      }
      scheduleNext();
    }, 1);
  };

  // Auto interval: at AUTO_MAX_FRAMES drop every other frame and double the
  // gap. Kept frames stay on the start-anchored grid (slots 0, 2, 4, ...),
  // which is exactly the grid of the doubled interval.
  useEffect(() => {
    if (
      !timelapseAuto ||
      props.recordingMode !== "Timelapse" ||
      props.recordingStatus !== "Recording" ||
      props.capturedFrames.length < AUTO_MAX_FRAMES
    ) {
      return;
    }
    const snapshot = props.capturedFrames;
    const kept = snapshot.filter((_, i) => i % 2 === 0);
    const dropped = snapshot.filter((_, i) => i % 2 === 1);
    updateAutoInterval(autoIntervalRef.current * 2);
    // Frames captured since the snapshot (if any) are kept as they are
    props.setCapturedFrames((prev) => [...kept, ...prev.slice(snapshot.length)]);
    removeFrames(dropped, kept).catch((e) =>
      console.error("Couldn't remove thinned frames", e)
    );
    console.log(
      `Auto interval: ${snapshot.length} frames -> ${kept.length}, now every ${autoIntervalRef.current} ms`
    );
  }, [props.capturedFrames.length]);

  const discardFrames = async (): Promise<void> => {
    cancelSchedule();
    restoreCamera();
    props.setRecordingStatus("Stopped");
    props.setCapturedFrames([]);
  };

  // Group solar frames by event (stable sort keeps chronological order within)
  const solarCapturesComparator = (
    captureA: CapturedFrame,
    captureB: CapturedFrame
  ) => {
    if (captureA.type.mode !== "Solar" || captureB.type.mode !== "Solar") {
      return 0;
    }
    return captureA.type.solarEvent.localeCompare(captureB.type.solarEvent);
  };

  const stopAndSave = () => {
    setSavingVideo(true);
    cancelSchedule();
    restoreCamera();
    props.setRecordingStatus("Stopped");

    let processedCaptures = props.capturedFrames;
    if (props.recordingMode === "Solar") {
      processedCaptures = [...props.capturedFrames].sort(
        solarCapturesComparator
      );
    }
    const { width, height } = camera.settings;

    // Wait for the last frames to be captured before compiling the video
    setTimeout(async () => {
      try {
        if (processedCaptures.length > 0) {
          // Save images first (in case there is some issue with compiling the video)
          if (enableSavePictures) {
            setVideoSaveMessage("Saving images");
            await savePictures(
              processedCaptures,
              await makeThumbnail(processedCaptures[0].image),
              props.reloadSavedMedia,
              width,
              height
            );
          }

          if (props.recordingMode === "Timelapse" && smartPacing) {
            setVideoSaveMessage("Analysing motion");
            const signatures: (Uint8Array | undefined)[] = [];
            for (let i = 0; i < processedCaptures.length; i++) {
              const frame = processedCaptures[i];
              signatures.push(
                frame.signature ?? (await signatureFromBlob(frame.image))
              );
            }
            const picked = pacedIndices(signatures);
            console.log(
              `Smart pacing: ${picked.length} of ${processedCaptures.length} frames`
            );
            processedCaptures = picked.map((i) => processedCaptures[i]);
          }

          const calculatedFPS =
            outputSpec === "FPS"
              ? outputFPS
              : (processedCaptures.length / outputDuration) * 1000;
          const video = await compileVideo(
            processedCaptures.map((v) => v.image),
            calculatedFPS,
            setVideoSaveMessage
          );
          await saveVideo(
            video.blob,
            video.previewImage,
            props.recordingMode,
            props.reloadSavedMedia,
            video.width,
            video.height
          );
          props.setVideoToShow(video.blob);
        } else {
          props.setInfoDialogContent(<div>No frames were captured!</div>);
        }
      } catch (e) {
        if (!enableSavePictures && processedCaptures.length > 0) {
          // Don't throw the recording away: keep the frames so the user can
          // retry (Images tab -> Restore) or download them
          try {
            await savePictures(
              processedCaptures,
              await makeThumbnail(processedCaptures[0].image),
              props.reloadSavedMedia,
              width,
              height
            );
          } catch (saveError) {
            console.error("Fallback image save failed", saveError);
          }
        }
        showError(
          "Error saving video (your frames were kept in the Images tab)",
          e
        );
      } finally {
        props.setCapturedFrames([]);
        setSavingVideo(false);
        setVideoSaveMessage("");
      }
    }, 100);
  };

  const pauseTimelapse = (): void => {
    if (props.recordingStatus !== "Recording") {
      return;
    }
    cancelSchedule();
    // Keep exposure locked across pause/resume, but bring the preview back
    lowPowerActiveRef.current = false;
    camera.resume();
    props.setRecordingStatus("Paused");
  };

  // Stop taking frames on unmount
  useEffect(() => cancelSchedule, []);

  const isRecordingOrPaused =
    props.recordingStatus === "Recording" ||
    props.recordingStatus === "Paused";

  const getCameraOverlay = (): JSX.Element | null => {
    const placeholder = (color: string, content: React.ReactNode) => (
      <div style={{ backgroundColor: color }} className="video-placeholder">
        {content}
      </div>
    );
    if (camera.suspended) {
      return placeholder(
        "#222",
        <div style={{ color: "white" }}>
          {props.recordingStatus === "Recording"
            ? "Camera off to save power. It turns back on a few seconds before the next frame."
            : "Camera off while not in use. Turning it back on…"}
        </div>
      );
    }
    if (camera.status === "initialized") {
      return null;
    }
    if (camera.status === "initializing") {
      return placeholder("LightGray", <Spinner size={64} />);
    }

    switch (camera.error?.kind) {
      case "denied":
        return placeholder(
          "grey",
          <>
            <div>
              Camera permissions have been denied, however this app requires
              camera permission to function!
            </div>
            <img
              style={{ marginTop: "10px", width: "35vw", maxWidth: "400px" }}
              src="CameraPerms.gif"
            />
          </>
        );
      case "inUse":
      case "notFound":
      case "unsupported":
      case "other":
        return placeholder(
          "orange",
          <>
            <div style={{ marginBottom: "5px" }}>
              {camera.error.kind === "inUse"
                ? "The camera is being used by another app."
                : camera.error.kind === "notFound"
                ? "No camera was found."
                : camera.error.kind === "unsupported"
                ? "Camera access isn't supported in this browser."
                : `Couldn't start the camera: ${camera.error.message}`}
            </div>
            <Button onClick={() => camera.open()} icon={<CameraIcon />}>
              Try Again
            </Button>
          </>
        );
    }

    if (camera.permission === "granted" || camera.permission === undefined) {
      // Waiting for the permission check or for the camera to come back
      return placeholder(
        "LightGray",
        camera.permission === "granted" ? (
          <Button onClick={() => camera.open()} icon={<CameraIcon />}>
            Start Camera
          </Button>
        ) : (
          <Spinner size={64} />
        )
      );
    }

    return placeholder(
      camera.permission === "denied" ? "grey" : "orange",
      <>
        <div style={{ marginBottom: "5px" }}>
          This app requires access to your camera to function.
        </div>
        <Button onClick={() => camera.open()} icon={<CameraIcon />}>
          Grant Camera Permission
        </Button>
      </>
    );
  };

  const getControls = () => {
    switch (props.recordingMode) {
      case "StopMotion":
        return (
          <StopMotionControl
            recordingStatus={props.recordingStatus}
            onStart={captureStopMotionFrame}
            onSnapshot={captureStopMotionFrame}
            onStop={stopAndSave}
            onDiscard={discardFrames}
          />
        );
      case "Timelapse":
        return (
          <TimelapseControl
            recordingStatus={props.recordingStatus}
            onStart={startTimelapse}
            onStop={stopAndSave}
            onPause={pauseTimelapse}
            onDiscard={discardFrames}
          />
        );
      default:
        return (
          <SolarControl
            recordingStatus={props.recordingStatus}
            onStart={scheduleSolarTimelapse}
            onStop={stopAndSave}
          />
        );
    }
  };

  const cameraSettingsPanel = (
    <CameraSettings camera={camera} recordingStatus={props.recordingStatus} />
  );

  const { width, height } = camera.settings;
  const resolutionLabel =
    screenOrientation === "portrait"
      ? `${height ?? "?"} x ${width ?? "?"} (portrait)`
      : `${width ?? "?"} x ${height ?? "?"}`;

  return (
    <div className="Main">
      {screenOff && props.recordingStatus === "Recording" ? (
        <ScreenOffOverlay
          framesCaptured={props.capturedFrames.length}
          onWake={() => setScreenOff(false)}
        />
      ) : null}
      <Dialog
        title="Select Camera"
        isOpen={isCameraSelectDialogOpen}
        onClose={() => setIsCameraSelectDialogOpen(false)}
      >
        <DialogBody>
          <RadioGroup
            onChange={(v: React.ChangeEvent<HTMLInputElement>) => {
              camera.switchDevice(v.target.value);
            }}
            selectedValue={camera.deviceId}
            disabled={camera.status === "initializing" || isRecordingOrPaused}
          >
            {camera.devices.map((device, i) => (
              <Radio
                label={device.label || `Camera ${i + 1}`}
                value={device.deviceId}
                key={device.deviceId}
              />
            ))}
          </RadioGroup>
          {isRecordingOrPaused ? (
            <i>The camera can't be changed while recording.</i>
          ) : null}
        </DialogBody>
        <DialogFooter
          actions={
            <Button
              intent="primary"
              text="Okay"
              onClick={() => setIsCameraSelectDialogOpen(false)}
            />
          }
        />
      </Dialog>
      <div className="parent">
        {getCameraOverlay()}
        {camera.status === "initialized" && camera.devices.length > 1 ? (
          <div
            className={"overlay-button"}
            style={{ top: "10px", right: "10px", opacity: ".8" }}
          >
            <Tooltip content="Select camera">
              <Button
                large={true}
                icon={<MobileVideo />}
                onClick={() => setIsCameraSelectDialogOpen(true)}
              ></Button>
            </Tooltip>
          </div>
        ) : null}
        {camera.status === "initialized" && !savingVideo ? getControls() : null}
        {props.recordingStatus === "Recording" ? (
          <div
            className={"overlay-button"}
            style={{ top: "60px", right: "10px", opacity: ".8" }}
          >
            <Tooltip content="Turn display off (keeps recording)">
              <Button
                large={true}
                icon={<Moon />}
                onClick={() => setScreenOff(true)}
              ></Button>
            </Tooltip>
          </div>
        ) : null}
        {camera.status === "initialized" ? (
          <div className="resolution-badge">
            {camera.pendingKeys.length === 0 ? (
              resolutionLabel
            ) : (
              <Spinner size={16} />
            )}
            {camera.muted ? " - camera paused by device" : null}
            {camera.lockedKeys.length > 0 ? (
              <Lock size={12} className="badge-lock" title="Exposure/focus/white balance locked" />
            ) : null}
          </div>
        ) : null}
        {lockPhase ? (
          <div
            className={
              "lock-indicator" +
              (lockPhase.kind === "done" && lockPhase.failed.length ? " warn" : "")
            }
            role="status"
            aria-live="polite"
          >
            {lockPhase.kind === "locking" ? (
              <>
                <Spinner size={14} />
                <span>Locking exposure, focus &amp; white balance…</span>
              </>
            ) : lockPhase.failed.length === 0 ? (
              <>
                <Lock size={14} />
                <span>Locked</span>
              </>
            ) : (
              <>
                <Lock size={14} />
                <span>
                  {lockPhase.failed
                    .map((k) => LOCK_NAMES[k] ?? k)
                    .join(" & ")
                    .replace(/^./, (c) => c.toUpperCase())}{" "}
                  left on auto (couldn't match the picture)
                </span>
              </>
            )}
          </div>
        ) : null}
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="camera-preview"
          style={{
            display:
              camera.status === "initialized" && !camera.suspended
                ? "block"
                : "none",
          }}
        />
      </div>
      {/* Sized from the live video on each capture (see grabFrame) */}
      <canvas ref={canvasRef} style={{ display: "none" }} />
      {savingVideo ? (
        <div>
          <div style={{ padding: "20px", textAlign: "center" }}>
            <b>Saving Video...</b>
            <br></br>
            <div>{videoSaveMessage}</div>
          </div>
          <Spinner size={64} />
        </div>
      ) : (
        <div>
          <Tabs
            fill={true}
            large={true}
            onChange={(id) => props.setRecordingMode(id as RecordingMode)}
            selectedTabId={props.recordingMode}
            // Otherwise all three panels (each with its own camera settings UI)
            // are rendered and re-rendered on every captured frame
            renderActiveTabPanelOnly={true}
          >
            <Tab
              className="no-highlight minimal-top-margin"
              id="Timelapse"
              title={<div className="spacer">Timelapse</div>}
              panel={
                <>
                  {isRecordingOrPaused ? (
                    <TimelapseRecordingStats
                      mode={props.recordingMode}
                      framesCaptured={props.capturedFrames.length}
                      outputFPS={outputFPS}
                      outputSpec={outputSpec}
                      outputDuration={outputDuration}
                      timelapseInterval={
                        timelapseAuto ? autoInterval : timelapseInterval
                      }
                      auto={timelapseAuto}
                      recordingStatus={props.recordingStatus}
                      statusMessages={statusMessages}
                    />
                  ) : null}
                  <div>
                    <TimelapseParameters
                      timelapseInterval={timelapseInterval}
                      outputFPS={outputFPS}
                      outputDuration={outputDuration}
                      outputSpec={outputSpec}
                      setTimelapseInterval={setTimelapseInterval}
                      setOutputFPS={setOutputFPS}
                      setOutputDuration={setOutputDuration}
                      setOutputSpec={setOutputSpec}
                      recordingStatus={props.recordingStatus}
                      enableSavePictures={enableSavePictures}
                      setEnableSavePictures={setEnableSavePictures}
                      lockDuringTimelapse={lockDuringTimelapse}
                      setLockDuringTimelapse={setLockDuringTimelapse}
                      lowPowerMode={lowPowerMode}
                      setLowPowerMode={setLowPowerMode}
                      timelapseAuto={timelapseAuto}
                      setTimelapseAuto={setTimelapseAuto}
                      autoInterval={autoInterval}
                      smartPacing={smartPacing}
                      setSmartPacing={setSmartPacing}
                    />
                    {cameraSettingsPanel}
                  </div>
                </>
              }
              icon={<Time />}
              disabled={isRecordingOrPaused}
            />
            <Tab
              className="no-highlight minimal-top-margin"
              id="StopMotion"
              title={<div className="spacer">Stop Motion</div>}
              panel={
                <>
                  {isRecordingOrPaused ? (
                    <StopMotionRecordingStats
                      mode={props.recordingMode}
                      framesCaptured={props.capturedFrames.length}
                      outputFPS={outputFPS}
                      outputSpec={outputSpec}
                      outputDuration={outputDuration}
                      timelapseInterval={timelapseInterval}
                      recordingStatus={props.recordingStatus}
                      statusMessages={statusMessages}
                    />
                  ) : null}
                  <div>
                    <StopMotionParameters
                      outputFPS={outputFPS}
                      outputDuration={outputDuration}
                      outputSpec={outputSpec}
                      setOutputFPS={setOutputFPS}
                      setOutputDuration={setOutputDuration}
                      setOutputSpec={setOutputSpec}
                      recordingStatus={props.recordingStatus}
                      enableSavePictures={enableSavePictures}
                      setEnableSavePictures={setEnableSavePictures}
                    />
                    {cameraSettingsPanel}
                  </div>
                </>
              }
              icon={<Stopwatch />}
              disabled={isRecordingOrPaused}
            />
            <Tab
              className="no-highlight minimal-top-margin"
              id="Solar"
              title={<div className="spacer">Solar</div>}
              panel={
                <>
                  {props.recordingStatus === "Recording" ? (
                    <SolarRecordingStats
                      mode={props.recordingMode}
                      framesCaptured={props.capturedFrames.length}
                      outputFPS={outputFPS}
                      outputSpec={outputSpec}
                      outputDuration={outputDuration}
                      timelapseInterval={timelapseInterval}
                      captureQueue={captureQueue}
                      location={location}
                      recordingStatus={props.recordingStatus}
                      statusMessages={statusMessages}
                    />
                  ) : null}
                  <div>
                    <SolarParameters
                      location={location}
                      captureTimes={captureTimes}
                      setLocation={setLocation}
                      setCaptureTimes={setCaptureTimes}
                      outputFPS={outputFPS}
                      outputDuration={outputDuration}
                      outputSpec={outputSpec}
                      setOutputFPS={setOutputFPS}
                      setOutputDuration={setOutputDuration}
                      setOutputSpec={setOutputSpec}
                      recordingStatus={props.recordingStatus}
                      enableSavePictures={enableSavePictures}
                      setEnableSavePictures={setEnableSavePictures}
                      lowPowerMode={lowPowerMode}
                      setLowPowerMode={setLowPowerMode}
                    />
                    {cameraSettingsPanel}
                  </div>
                </>
              }
              icon={<Flash />}
              disabled={isRecordingOrPaused}
            />
          </Tabs>
        </div>
      )}
    </div>
  );
}
