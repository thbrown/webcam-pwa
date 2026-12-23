import React, { useEffect, useState } from "react";
import { InputGroup, Spinner } from "@blueprintjs/core";
import { ChevronDown, ChevronRight, Lock } from "@blueprintjs/icons";

/**
 * One setting: bold name (the only tappable part; opens the editor directly
 * below) and the current value as plain text, so touching the row while
 * scrolling can't change anything. Shared by camera and output settings.
 */
export const SettingRow = (props: {
  label: string;
  value: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  /** Changed from its default (blue dot, italic name) */
  modified?: boolean;
  /** Frozen by the timelapse lock */
  locked?: boolean;
  /** The camera delivered something else: what was asked for */
  asked?: string;
  busy?: boolean;
  children?: React.ReactNode;
}) => (
  <div className={"setting" + (props.open ? " open" : "")}>
    <div className="setting-row">
      <button
        type="button"
        className={"setting-name" + (props.modified ? " modified" : "")}
        onClick={props.onToggle}
        aria-expanded={props.open}
      >
        {props.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="setting-label">{props.label}</span>
        {props.modified ? (
          <span className="setting-dot" title="Changed from default" />
        ) : null}
        {props.locked ? (
          <Lock size={12} className="setting-lock" title="Locked for this timelapse" />
        ) : null}
      </button>
      <div className={"setting-value" + (props.asked ? " mismatch" : "")}>
        {props.busy ? <Spinner size={12} /> : null}
        <span>{props.value}</span>
        {props.asked ? <span className="setting-asked">asked {props.asked}</span> : null}
      </div>
    </div>
    {props.open ? <div className="setting-editor">{props.children}</div> : null}
  </div>
);

/** Number field that keeps what's being typed; reports valid values (> 0) */
export const NumberField = (props: {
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

