import { Checkbox, Divider, SegmentedControl } from "@blueprintjs/core";
import React, { useState } from "react";
import { OutputSpecProps } from "../OutputSpec";
import { NumberField, SettingRow } from "../SettingRow";
import { OutputSpec, RecordingStatus } from "../Types";
import { AUTO_MAX_FRAMES, AUTO_START_INTERVAL_MS } from "./pacing";

interface TimelapseParametersProps {
  timelapseInterval: number;
  outputFPS: number;
  outputDuration: number;
  outputSpec: OutputSpec;
  setTimelapseInterval: (interval: number) => void;
  setOutputFPS: (fps: number) => void;
  setOutputDuration: (duration: number) => void;
  setOutputSpec: (spec: OutputSpec) => void;
  recordingStatus: RecordingStatus;
  enableSavePictures: boolean;
  setEnableSavePictures: (value: boolean) => void;
  lockDuringTimelapse: boolean;
  setLockDuringTimelapse: (value: boolean) => void;
  lowPowerMode: boolean;
  setLowPowerMode: (value: boolean) => void;
  timelapseAuto: boolean;
  setTimelapseAuto: (value: boolean) => void;
  /** The auto interval right now (grows as the recording runs) */
  autoInterval: number;
  smartPacing: boolean;
  setSmartPacing: (value: boolean) => void;
}

const round = (v: number) => Math.round(v * 100) / 100;

export const formatInterval = (ms: number): string => {
  const s = ms / 1000;
  if (s < 60) return `${round(s)} s`;
  if (s < 3600) return `${round(s / 60)} min`;
  return `${round(s / 3600)} h`;
};

export function TimelapseParameters(
  props: TimelapseParametersProps
): JSX.Element {
  const [openId, setOpenId] = useState<string | undefined>();
  const stopped = props.recordingStatus === "Stopped";
  const editable = stopped || props.recordingStatus === "Paused";

  return (
    <div>
      {stopped ? (
        <>
          <div className="mode-description">
            <b>Timelapse</b> Captures a frame every so often. On Auto the gap
            between frames grows as you record, so the video stays a
            watchable length however long you leave it.
          </div>
          <Divider></Divider>
        </>
      ) : null}
      {editable ? (
        <>
          <div className="settings-list">
            <SettingRow
              label="Time between frames"
              value={
                props.timelapseAuto
                  ? stopped
                    ? "Auto"
                    : `Auto (now ${formatInterval(props.autoInterval)})`
                  : formatInterval(props.timelapseInterval)
              }
              open={openId === "interval"}
              onToggle={() =>
                setOpenId((cur) => (cur === "interval" ? undefined : "interval"))
              }
              modified={!props.timelapseAuto}
            >
              {stopped ? (
                <SegmentedControl
                  fill
                  options={[
                    { label: "Auto", value: "auto" },
                    { label: "Fixed", value: "fixed" },
                  ]}
                  value={props.timelapseAuto ? "auto" : "fixed"}
                  onValueChange={(v) => props.setTimelapseAuto(v === "auto")}
                />
              ) : null}
              {props.timelapseAuto ? (
                <div className="setting-hint">
                  Starts at one frame every{" "}
                  {formatInterval(AUTO_START_INTERVAL_MS)}. Each time{" "}
                  {AUTO_MAX_FRAMES} frames are reached, every other frame is
                  dropped and the gap doubles, so the video is always{" "}
                  {AUTO_MAX_FRAMES / 2}–{AUTO_MAX_FRAMES} frames (
                  {AUTO_MAX_FRAMES / 2 / 30}–{AUTO_MAX_FRAMES / 30} s at 30
                  fps).
                </div>
              ) : (
                <>
                  <NumberField
                    value={round(props.timelapseInterval / 1000)}
                    unit="seconds"
                    onChange={(s) =>
                      props.setTimelapseInterval(Math.max(1, Math.round(s * 1000)))
                    }
                  />
                  <div className="setting-hint">
                    One frame every this many seconds, for as long as you
                    record.
                  </div>
                </>
              )}
            </SettingRow>
          </div>
          {stopped ? (
            <div className="complex-radio-group">
              <Checkbox
                checked={props.lockDuringTimelapse}
                onChange={() =>
                  props.setLockDuringTimelapse(!props.lockDuringTimelapse)
                }
                label="Lock focus, exposure & white balance while recording"
              />
              <Checkbox
                checked={props.lowPowerMode}
                onChange={() => props.setLowPowerMode(!props.lowPowerMode)}
                label="Low power: turn the camera off between frames (when they're 30 s or more apart)"
              />
            </div>
          ) : null}
        </>
      ) : null}
      <Divider></Divider>
      <OutputSpecProps
        outputFPS={props.outputFPS}
        outputDuration={props.outputDuration}
        outputSpec={props.outputSpec}
        setOutputFPS={props.setOutputFPS}
        setOutputDuration={props.setOutputDuration}
        setOutputSpec={props.setOutputSpec}
        enableSavePictures={props.enableSavePictures}
        setEnableSavePictures={props.setEnableSavePictures}
        smartPacing={props.smartPacing}
        setSmartPacing={props.setSmartPacing}
      />
    </div>
  );
}
