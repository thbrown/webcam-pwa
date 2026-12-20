import React, { useEffect, useState } from "react";
import { Main } from "./MainTabs";
import { HotkeysProvider } from "@blueprintjs/core";

import "./App.scss";
import { setSetting } from "./Utils/SettingsStorageUtils";
import { RecordingStatus } from "./Types";
import { ErrorBoundary } from "./ErrorBoundary";

export const App: React.FC = () => {
  const [recordingStatus, setRecordingStatus] =
    useState<RecordingStatus>("Stopped");
  const [initializing, setInitializing] = useState<boolean>(true);
  // Viewport width (not screen.availWidth, which ignores split-screen and
  // desktop window sizes)
  const [screenWidth, setScreenWidth] = useState(window.innerWidth);

  useEffect(() => {
    const handleResize = () => setScreenWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Persist select fields on change
  useEffect(() => {
    if (!initializing) {
      const storeRecordingMode = async () => {
        await setSetting("recordingStatus", recordingStatus);
      };
      storeRecordingMode();
    }
  }, [recordingStatus]);

  let backgroundColor;

  switch (recordingStatus) {
    case "Stopped":
      backgroundColor = "white";
      break;
    case "Recording":
      backgroundColor = "#ff6947";
      break;
    case "Paused":
      backgroundColor = "#fffa7e";
      break;
    default:
      backgroundColor = "white";
      break;
  }
  return (
    <ErrorBoundary>
      <HotkeysProvider>
        <div className="wrapper">
          <div className="page-background" style={{ backgroundColor }}></div>
          <div className="main-margin">
            <Main
              recordingStatus={recordingStatus}
              setRecordingStatus={setRecordingStatus}
              initializing={initializing}
              setInitializing={setInitializing}
              screenWidth={screenWidth}
            ></Main>
          </div>
        </div>
      </HotkeysProvider>
    </ErrorBoundary>
  );
};
