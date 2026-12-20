import { Intent, OverlayToaster, Toaster, ToastProps } from "@blueprintjs/core";

let toaster: Toaster | undefined;

const getToaster = (): Toaster => {
  if (toaster === undefined) {
    toaster = OverlayToaster.create({ position: "top" });
  }
  return toaster;
};

/**
 * Non-blocking replacement for alert(). alert() freezes the page, which stops
 * timers and therefore frame capture mid-recording.
 */
export const showToast = (
  message: React.ReactNode,
  intent: Intent = "none",
  extra: Partial<ToastProps> = {}
): string => {
  return getToaster().show({ message, intent, timeout: 6000, ...extra });
};

export const showError = (message: string, error?: unknown): string => {
  console.error(message, error);
  const detail =
    error instanceof Error ? error.message : error ? String(error) : "";
  return showToast(detail ? `${message}: ${detail}` : message, "danger", {
    timeout: 10000,
  });
};
