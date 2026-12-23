import React from "react";
import { Tooltip as BpTooltip, TooltipProps } from "@blueprintjs/core";

/**
 * Tooltips are hover hints. On touch screens a tap "hovers", so the tooltip
 * popped up over the preview (covering e.g. the lock indicator) and stayed
 * there. Only show them where the primary pointer can actually hover.
 */
const canHover = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(hover: hover)").matches;

export const Tooltip = (props: TooltipProps) => (
  <BpTooltip {...props} disabled={props.disabled || !canHover()} />
);
