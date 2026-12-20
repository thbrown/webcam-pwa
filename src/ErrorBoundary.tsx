import { Button, NonIdealState } from "@blueprintjs/core";
import { Error as ErrorIcon } from "@blueprintjs/icons";
import React from "react";

/**
 * Catches render errors anywhere below it. (A try/catch around JSX in a
 * component body never sees errors thrown while rendering children.)
 * In-progress frames are in IndexedDB, so reloading resumes the recording.
 */
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error?: Error }
> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("Unhandled render error", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <NonIdealState
          icon={<ErrorIcon size={48} />}
          title="Something went wrong"
          description={
            <>
              <p>{this.state.error.message}</p>
              <p>Any frames captured so far are saved and will be restored.</p>
            </>
          }
          action={
            <Button intent="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        />
      );
    }
    return this.props.children;
  }
}
