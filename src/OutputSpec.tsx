import React, { useEffect, useState } from "react";
import { Button, InputGroup, SegmentedControl } from "@blueprintjs/core";
import { ChevronDown, ChevronRight, Undo } from "@blueprintjs/icons";

import { OutputSpec } from "./Types";
import { SettingRow } from "./SettingRow";

interface OutputSpecProps {
  outputFPS: number;
  outputDuration: number;
  outputSpec: OutputSpec;
  setOutputFPS: (fps: number) => void;
  setOutputDuration: (duration: number) => void;
  setOutputSpec: (spec: OutputSpec) => void;
  enableSavePictures: boolean;
  setEnableSavePictures: (value: boolean) => void;
}

const DEFAULT_FPS = 30;
const DEFAULT_DURATION_MS = 1000;

const round = (v: number) => Math.round(v * 100) / 100;

/** Number field that keeps what's being typed; reports valid values (> 0) */
const NumberField = (props: {
  value: number;
  unit: string;
  onChange: (v: number) => void;
}) => {
  const [draft, setDraft] = useState(String(props.value));
  useEffect(() => {
    if (Number(draft) !== props.value) setDraft(String(props.value));
    // Only follow outside changes, not our own keystrokes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.value]);
  return (
    <InputGroup
      type="number"
      inputMode="decimal"
      value={draft}
      rightElement={<span className="input-unit">{props.unit}</span>}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value !== "" && isFinite(v) && v > 0) props.onChange(v);
      }}
      onBlur={() => setDraft(String(props.value))}
    />
  );
};

/** Output options, in the same row/editor style as the camera settings */
export function OutputSpecProps(props: OutputSpecProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [openId, setOpenId] = useState<string | undefined>();
  const toggle = (id: string) => setOpenId((cur) => (cur === id ? undefined : id));

  const byFps = props.outputSpec === "FPS";
  const playbackModified =
    !byFps || props.outputFPS !== DEFAULT_FPS;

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
          {expanded ? "Hide" : "Show"} Output Options
        </Button>
      </div>
      {expanded ? (
        <div className="expansion-content">
          <div className="settings-list">
            <SettingRow
              label="Video speed"
              value={
                byFps
                  ? `${round(props.outputFPS)} fps`
                  : `${round(props.outputDuration / 1000)} s long`
              }
              open={openId === "speed"}
              onToggle={() => toggle("speed")}
              modified={playbackModified}
            >
              <SegmentedControl
                fill
                options={[
                  { label: "Frame rate", value: "FPS" },
                  { label: "Total length", value: "Duration" },
                ]}
                value={props.outputSpec}
                onValueChange={(v) => props.setOutputSpec(v as OutputSpec)}
              />
              {byFps ? (
                <NumberField
                  value={props.outputFPS}
                  unit="fps"
                  onChange={props.setOutputFPS}
                />
              ) : (
                <NumberField
                  value={round(props.outputDuration / 1000)}
                  unit="seconds"
                  onChange={(s) => props.setOutputDuration(Math.round(s * 1000))}
                />
              )}
              <div className="setting-hint">
                {byFps
                  ? "Each captured frame plays for 1/fps of a second, so the video gets longer as you capture more."
                  : "The video is always this long; frames are spread evenly across it. It plays at up to 60 fps, so if you capture more frames than that, some are skipped."}
              </div>
              {playbackModified ? (
                <Button
                  small
                  minimal
                  icon={<Undo />}
                  onClick={() => {
                    props.setOutputSpec("FPS");
                    props.setOutputFPS(DEFAULT_FPS);
                    props.setOutputDuration(DEFAULT_DURATION_MS);
                  }}
                >
                  Reset to default
                </Button>
              ) : null}
            </SettingRow>
            <SettingRow
              label="Save images"
              value={props.enableSavePictures ? "On" : "Off"}
              open={openId === "images"}
              onToggle={() => toggle("images")}
              modified={!props.enableSavePictures}
            >
              <SegmentedControl
                fill
                options={[
                  { label: "On", value: "on" },
                  { label: "Off", value: "off" },
                ]}
                value={props.enableSavePictures ? "on" : "off"}
                onValueChange={(v) => props.setEnableSavePictures(v === "on")}
              />
              <div className="setting-hint">
                Also keep every frame as a JPEG in the Images tab (you can
                download them all as a zip).
              </div>
            </SettingRow>
          </div>
        </div>
      ) : null}
    </>
  );
}
