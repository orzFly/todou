import { configure } from "@testing-library/react";
import { beforeEach, vi } from "vitest";
import { installBoardViewport } from "./board-layout.ts";
import { stopLeftoverCases } from "./leftover-cases.ts";
import { offlineFetch } from "./offline-fetch.ts";
import { dropSonnerStylesheet, skipPageInFailedChecks } from "./query-cost.ts";

// Not testing-library's 1 s: the issue list's first render takes 640 ms of it
// on an idle machine, and with a full run's 31 workers on 8 CPUs the slowest
// wait took 6.9 s.
const WAIT_MS = 10_000;
configure({ asyncUtilTimeout: WAIT_MS });
stopLeftoverCases();
skipPageInFailedChecks();
dropSonnerStylesheet();

// vi.waitFor keeps a 1 s default of its own, with no setting to change it.
const { waitFor } = vi;
vi.waitFor = ((callback, options) =>
  waitFor(
    callback,
    typeof options === "number" ? options : { timeout: WAIT_MS, ...options },
  )) as typeof waitFor;

globalThis.fetch = offlineFetch;

// Reinstalled per test so a stub left behind by one case cannot silently
// serve the next. Setup-file hooks are registered before the test file's
// own, so a suite that stubs `fetch` in its `beforeEach` still wins.
beforeEach(() => {
  globalThis.fetch = offlineFetch;
});

// One localStorage serves a whole file, so a draft one case saved is restored
// by the next. Before each case, not after: the composer saves its unsent
// draft on unmount, which testing-library runs after every other afterEach.
beforeEach(() => {
  localStorage.clear();
});

// happy-dom has no Web Animations; the image viewer's height tween (T-551)
// cancels its running ones on every height change.
Element.prototype.getAnimations ??= () => [];

// happy-dom's styles have no `translate`, which the Toaster reads as a toast
// comes, to stand clear of an open overlay: it threw, uncaught.
Object.defineProperty(CSSStyleDeclaration.prototype, "translate", {
  configurable: true,
  get(this: CSSStyleDeclaration) {
    return this.getPropertyValue("translate");
  },
  set(this: CSSStyleDeclaration, value: string) {
    this.setProperty("translate", value);
  },
});

// happy-dom's IntersectionObserver never reports, and a code block waits for
// one to say it is near before it is drawn (T-1033). With none at all it is
// drawn as it mounts, and our own uses do nothing, as they did under one that
// says nothing; a case that needs an observer stubs its own.
Reflect.deleteProperty(globalThis, "IntersectionObserver");

installBoardViewport();
