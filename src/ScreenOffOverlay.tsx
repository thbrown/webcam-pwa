import React from "react";

/**
 * A black full-screen layer shown while recording. Pixels that are black use
 * almost no power on OLED screens, and nothing changes on screen except a
 * small, slowly updating label. The page (and wake lock) stay active, so
 * capture keeps running. Tap anywhere to return.
 */
export function ScreenOffOverlay(props: {
  framesCaptured: number;
  onWake: () => void;
}): JSX.Element {
  return (
    <div
      className="screen-off-overlay"
      onClick={props.onWake}
      role="button"
      aria-label="Tap to turn the display back on"
    >
      <div>
        Recording - {props.framesCaptured} frame
        {props.framesCaptured === 1 ? "" : "s"}
        <br />
        Tap to wake
      </div>
    </div>
  );
}
