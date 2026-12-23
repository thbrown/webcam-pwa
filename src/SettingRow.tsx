import React from "react";
import { Spinner } from "@blueprintjs/core";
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
