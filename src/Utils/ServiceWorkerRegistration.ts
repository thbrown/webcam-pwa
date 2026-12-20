import { showToast } from "./Toaster";

/**
 * Registers the Workbox service worker (production builds only) and offers a
 * reload when a new version has been downloaded. The new worker only takes over
 * when the user accepts, so code is never swapped mid-recording.
 */
export const registerServiceWorker = (): void => {
  if (!("serviceWorker" in navigator) || process.env.NODE_ENV !== "production") {
    return;
  }
  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register(
        "/service-worker.js"
      );

      const promptForUpdate = (worker: ServiceWorker) => {
        showToast("A new version of timel.app is available.", "primary", {
          timeout: 0,
          action: {
            text: "Reload",
            onClick: () => worker.postMessage({ type: "SKIP_WAITING" }),
          },
        });
      };

      // An update finished downloading in a previous visit
      if (registration.waiting && navigator.serviceWorker.controller) {
        promptForUpdate(registration.waiting);
      }

      registration.addEventListener("updatefound", () => {
        const installing = registration.installing;
        installing?.addEventListener("statechange", () => {
          // Only prompt for updates, not the very first install
          if (
            installing.state === "installed" &&
            navigator.serviceWorker.controller
          ) {
            promptForUpdate(installing);
          }
        });
      });

      let reloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!reloading) {
          reloading = true;
          window.location.reload();
        }
      });

      // Long-lived PWA sessions: check for updates hourly
      setInterval(() => registration.update().catch(() => {}), 60 * 60 * 1000);
    } catch (error) {
      console.warn("Service Worker registration failed:", error);
    }
  });
};
