import { beforeEach } from "vitest";
import { installBoardViewport } from "./board-layout.ts";
import { offlineFetch } from "./offline-fetch.ts";

globalThis.fetch = offlineFetch;

// Reinstalled per test so a stub left behind by one case cannot silently
// serve the next. Setup-file hooks are registered before the test file's
// own, so a suite that stubs `fetch` in its `beforeEach` still wins.
beforeEach(() => {
  globalThis.fetch = offlineFetch;
});

// happy-dom has no Web Animations; the image viewer's height tween (T-551)
// cancels its running ones on every height change.
Element.prototype.getAnimations ??= () => [];

installBoardViewport();
