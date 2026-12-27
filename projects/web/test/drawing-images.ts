import { vi } from "vitest";

/** A browser that draws every image, or none. */
export function drawingImages(draws = true) {
  vi.stubGlobal(
    "Image",
    class {
      onload?: () => void;
      onerror?: () => void;
      set src(_url: string) {
        queueMicrotask(() => (draws ? this.onload : this.onerror)?.());
      }
    },
  );
}
