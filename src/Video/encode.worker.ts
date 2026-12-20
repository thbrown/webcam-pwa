import { encodeFrames, EncodeRequest } from "./encodeFrames";

export type WorkerMessage =
  | { type: "progress"; done: number; total: number }
  | {
      type: "result";
      buffer: ArrayBuffer;
      mimeType: string;
      width: number;
      height: number;
      codec: string;
    }
  | { type: "error"; message: string };

const post = (message: WorkerMessage, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);

self.onmessage = async (event: MessageEvent<EncodeRequest>) => {
  try {
    let lastReport = 0;
    const result = await encodeFrames(event.data, (done, total) => {
      // Throttle progress messages
      const now = Date.now();
      if (now - lastReport > 100 || done === total) {
        lastReport = now;
        post({ type: "progress", done, total });
      }
    });
    post({ type: "result", ...result }, [result.buffer]);
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
