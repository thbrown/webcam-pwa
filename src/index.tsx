import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { registerServiceWorker } from "./Utils/ServiceWorkerRegistration";

const container = document.getElementById("app");
const root = ReactDOM.createRoot(container);
root.render(<App />);

// Service worker for PWA offline support
registerServiceWorker();
