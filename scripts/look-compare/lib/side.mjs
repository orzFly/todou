/** One build in one browser tab: going to a page, opening things, reading it. */
import { setTimeout as sleep } from "node:timers/promises";
import { install } from "./in-page.mjs";
import { shorten } from "./sheets.mjs";

const CALL_MS = 60_000;
/** How long a page may take to come to rest, and how long rest has to last. */
const REST_WITHIN_MS = 45_000;
const REST_MS = 1_000;
const REST_AFTER_ACT_MS = 400;
/**
 * Longer than the 600 ms in which orz's header takes any scrolling for the
 * finger's own and slides away: the next act scrolls to what it presses.
 */
const REST_AFTER_TOUCH_MS = 700;
/** The window of a page that says `wide`, and the most one `tall` grows to. */
const WIDE = 1_800;
const TALLEST = 14_000;
/** A finger's or a pointer's worth of nowhere. */
const NOWHERE = { x: 0, y: 0 };

/** A page that cannot be compared, as opposed to one that differs. */
export class PageFailed extends Error {}

const KEYS = {
  Enter: { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Escape: { code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { code: "Tab", windowsVirtualKeyCode: 9 },
  ArrowDown: { code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowUp: { code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowLeft: { code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { code: "ArrowRight", windowsVirtualKeyCode: 39 },
  Space: { code: "Space", key: " ", windowsVirtualKeyCode: 32, text: " " },
};

export class Side {
  /** What the page asked for and has not been given yet, held ones left out. */
  #open = new Map();
  #held = new Set();
  #quietSince = 0;
  /** The document that is open, and the one the last visit left. */
  #loader = null;
  #left = null;
  #script = null;
  #routes = [];
  #errors = [];

  /** `build`: where it is served, its orz names, and `install`'s settings. */
  constructor(page, build, environment) {
    this.page = page;
    this.url = build.url;
    this.shortNames = build.shortNames;
    this.config = build.config;
    this.environment = environment;
  }

  static async open(browser, build, environment) {
    const context = await browser.newContext();
    const page = await context.newPage({
      cookie: { ...build.cookie, url: build.url },
    });
    const side = new Side(page, build, environment);
    await side.#prepare();
    return side;
  }

  async #prepare() {
    const { page, environment } = this;
    page.on("Network.requestWillBeSent", (event) => {
      const { requestId, request, type, loaderId, frameId } = event;
      if (type === "Document" && frameId === page.targetId) {
        this.#loader = loaderId;
      }
      // The page being left can still ask for something, as when the window is
      // made wider for the next one, and is gone before it hears the end of it
      // (T-1292).
      if (loaderId === this.#left) return;
      // A worker's own script has no loader, and its end is told to nobody;
      // that of a frame's page is told to the frame.
      if (type === "EventSource" || type === "Document" || loaderId === "") {
        return;
      }
      // The two domains tell of a request in either order.
      if (this.#held.has(requestId)) return;
      this.#open.set(requestId, request.url);
    });
    const over = ({ requestId }) => {
      if (this.#open.delete(requestId)) this.#quietSince = Date.now();
    };
    page.on("Network.loadingFinished", over);
    page.on("Network.loadingFailed", over);
    page.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
      this.#errors.push(
        (
          exceptionDetails.exception?.description ?? exceptionDetails.text
        ).split("\n")[0],
      );
    });
    // A page with something unsent on it asks before it is left, and going to
    // the next one waits behind the question.
    page.on("Page.javascriptDialogOpening", () => {
      page
        .send("Page.handleJavaScriptDialog", { accept: true })
        .catch((error) => this.#errors.push(String(error)));
    });
    page.on("Fetch.requestPaused", (event) => {
      this.#answer(event).catch((error) => {
        // The page has dropped the request in the meantime.
        if (/Invalid InterceptionId/.test(error.message)) return;
        this.#errors.push(String(error));
      });
    });
    await Promise.all([
      page.send("DOM.enable"),
      page.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
      page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" }),
      ...(environment.touch
        ? [page.send("Emulation.setTouchEmulationEnabled", { enabled: true })]
        : []),
    ]);
    const { result } = await page.send("Runtime.evaluate", {
      expression: 'matchMedia("(hover: hover) and (pointer: fine)").matches',
      returnByValue: true,
    });
    if (result.value === (environment.touch ?? false)) {
      throw new Error(
        `this browser does not have the pointer of ${environment.name}: start it with pointerArgs`,
      );
    }
    // After DOM.enable, which it needs.
    await page.send("CSS.enable", {}, CALL_MS);
    await this.motion("reduce");
  }

  motion(value) {
    return this.page.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-reduced-motion", value },
        {
          name: "prefers-color-scheme",
          value: this.environment.dark ? "dark" : "light",
        },
      ],
    });
  }

  async call(method, ...args) {
    const { result, exceptionDetails } = await this.page.send(
      "Runtime.evaluate",
      {
        expression: `window.__look.${method}(...${JSON.stringify(args)})`,
        returnByValue: true,
      },
      CALL_MS,
    );
    if (exceptionDetails) {
      throw new Error(
        `${method}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
      );
    }
    return result.value;
  }

  async #answer(event) {
    const { requestId, request, networkId, responseStatusCode } = event;
    const { page } = this;
    const path = new URL(request.url).pathname.replace(/^\/api/, "");
    const { method } = request;
    const fits = (route) =>
      (route.method ?? "GET") === method &&
      route.url.test(request.url.slice(this.url.length + "/api".length));
    const route = this.#routes.find(fits);
    const go = (params = {}) =>
      page.send("Fetch.continueRequest", { requestId, ...params });
    const hold = () => {
      this.#held.add(networkId);
      this.#open.delete(networkId);
      this.#quietSince = Date.now();
    };
    const give = (status, json) =>
      page.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: status,
        responseHeaders: [{ name: "content-type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(json)).toString("base64"),
      });

    if (responseStatusCode !== undefined || event.responseErrorReason) {
      if (route?.change === undefined) return await go();
      const { body, base64Encoded } = await page.send("Fetch.getResponseBody", {
        requestId,
      });
      const json = JSON.parse(
        Buffer.from(body, base64Encoded ? "base64" : "utf8").toString(),
      );
      return await give(responseStatusCode, route.change(json) ?? json);
    }
    if (path === "/batch" && this.#routes.length > 0) {
      // Told there is no such address, the client asks for each thing by
      // itself, where a route can see it.
      return await give(404, { error: { code: "not_found", message: "" } });
    }
    if (route?.hold) return hold();
    if (route?.change === undefined && route !== undefined) {
      return await give(route.status ?? 200, route.json ?? {});
    }
    // Nothing a page does reaches the database: the next page, and the other
    // build, would find another one.
    if (method !== "GET" && path !== "/batch") return hold();
    await go();
  }

  /** Goes to a page and does what it says; throws PageFailed. */
  async visit(spec) {
    const { page, environment, config } = this;
    this.#routes = spec.routes ?? [];
    this.#errors = [];
    this.#left = this.#loader;
    this.#open.clear();
    this.#held.clear();
    if (this.#script !== null) {
      await page.removeScriptToEvaluateOnNewDocument(this.#script);
    }
    this.#script = await page.addScriptToEvaluateOnNewDocument(
      `(${install})(${JSON.stringify({ ...config, storage: spec.storage })})`,
    );
    const window = (height) =>
      page.send("Emulation.setDeviceMetricsOverride", {
        width: spec.wide ? WIDE : environment.width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    await window(environment.height);
    await page.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*/api/*", requestStage: "Request" },
        ...(this.#routes.some((route) => route.change)
          ? [{ urlPattern: "*/api/*", requestStage: "Response" }]
          : []),
      ],
    });
    await this.#pointer("mouseMoved", NOWHERE);
    const { errorText, loaderId } = await page.navigate(this.url + spec.path);
    if (errorText) throw new PageFailed(`did not load: ${errorText}`);
    if (loaderId === undefined) {
      // An address with a hash, of the page that is open: Chromium stays on
      // it, with what the last comparison wrote into it and without the
      // routes of this one. Until the reload is under way it still answers.
      await page.send("Runtime.evaluate", {
        expression: "delete window.__look",
      });
      await page.send("Page.reload");
    }
    this.#quietSince = Date.now();
    await this.#rest(REST_MS, !spec.loading);
    // A block is drawn once it nears the window, so the window grows until it
    // holds the page: one below its foot was drawn on one side in ten.
    for (let height = environment.height; spec.tall && height < TALLEST; ) {
      const wanted = Math.min(TALLEST, await this.call("height"));
      if (wanted <= height) break;
      height = wanted;
      await window(height);
      await this.#rest(REST_MS, !spec.loading);
    }
    for (const act of spec.acts ?? []) {
      if (act.in !== undefined && !act.in.includes(environment.name)) continue;
      await this.#act(act);
      await this.#rest(
        environment.touch ? REST_AFTER_TOUCH_MS : REST_AFTER_ACT_MS,
        !spec.loading,
      );
    }
    if (this.#errors.length > 0 && !spec.throws) {
      throw new PageFailed(`the page threw: ${this.#errors[0]}`);
    }
  }

  /** Waits once more for a page that was read too soon. */
  settle(spec) {
    return this.#rest(2 * REST_MS, !spec.loading);
  }

  async #rest(lasting, waits) {
    const until = Date.now() + REST_WITHIN_MS;
    let last = null;
    let since = Date.now();
    for (;;) {
      const at = await this.call("still", waits).catch(() => "loading");
      const quiet = this.#open.size === 0;
      if (typeof at !== "number" || !quiet || at !== last) {
        last = at;
        since = Date.now();
      } else if (
        Date.now() - since >= lasting &&
        Date.now() - this.#quietSince >= lasting / 2
      ) {
        return;
      }
      if (Date.now() > until) {
        const why = !quiet
          ? `waiting for ${[...this.#open.values()][0]}`
          : typeof at === "string"
            ? at
            : "things keep moving";
        const threw = this.#errors[0];
        throw new PageFailed(
          `never came to rest: ${why}${threw ? `; the page threw: ${threw}` : ""}`,
        );
      }
      await sleep(80);
    }
  }

  #pointer(type, { x, y }, more = {}) {
    return this.page.send(
      "Input.dispatchMouseEvent",
      { type, x, y, ...more },
      CALL_MS,
    );
  }

  async #act(act) {
    const { page } = this;
    if (act.type !== undefined) {
      const { name, takes } = await this.call("focused");
      if (!takes) {
        throw new PageFailed(
          `nowhere to type “${act.type.slice(0, 20)}”: the focus is on ${name}`,
        );
      }
      await page.send("Input.insertText", { text: act.type }, CALL_MS);
      return;
    }
    if (act.press !== undefined) {
      const key = KEYS[act.press];
      if (key === undefined) throw new Error(`no key called ${act.press}`);
      const event = { key: act.press, ...key };
      for (const type of ["keyDown", "keyUp"]) {
        await page.send("Input.dispatchKeyEvent", { type, ...event }, CALL_MS);
      }
      return;
    }
    if (act.files !== undefined) {
      const { root } = await page.send("DOM.getDocument", { depth: 0 });
      const { nodeId } = await page.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: act.into,
      });
      if (nodeId === 0) throw new PageFailed(`found nothing for ${act.into}`);
      await page.send("DOM.setFileInputFiles", { nodeId, files: act.files });
      return;
    }
    const target = act.click ?? act.hover;
    if (target === undefined) {
      throw new Error(`cannot do ${JSON.stringify(act)}`);
    }
    const what = {
      press: act.click !== undefined,
      selector: shorten(
        typeof target === "string"
          ? target
          : (act.among ?? "button,a,[role=tab],[role=combobox]"),
        this.shortNames,
      ),
      ...(typeof target === "string"
        ? {}
        : { name: target.source, flags: target.flags }),
    };
    const at = await this.#find(what);
    if (at === null) {
      const why = await this.call("missed", what);
      throw new PageFailed(`found nothing for ${target}${why}`);
    }
    if (this.environment.touch && act.click !== undefined) {
      // A menu opens under a mouse as it goes down, and takes its letting go
      // for a choice; a finger opens it as it lifts.
      const touch = (type, touchPoints) =>
        page.send("Input.dispatchTouchEvent", { type, touchPoints }, CALL_MS);
      await this.#felt("released", async () => {
        await touch("touchStart", [at]);
        await touch("touchEnd", []);
      });
      await this.#landed(target);
      return;
    }
    const press = { button: "left", clickCount: 1 };
    await this.#felt("moved", () => this.#pointer("mouseMoved", at));
    if (act.click === undefined) return;
    await this.#felt("released", async () => {
      await this.#pointer("mousePressed", at, press);
      await this.#pointer("mouseReleased", at, press);
    });
    await this.#landed(target);
  }

  /** The page can move between the look for a control and the press on it. */
  async #landed(target) {
    const { astray } = await this.call("felt");
    if (astray !== null) {
      throw new PageFailed(`the press on ${target} landed on ${astray}`);
    }
  }

  /**
   * Where to press, once it is the same place twice: scrolled to, a control
   * can lie under a bar that has yet to notice.
   */
  async #find(what) {
    const until = Date.now() + 3_000;
    let last = null;
    for (;;) {
      const at = await this.call("find", what);
      if (at !== null && last?.x === at.x && last.y === at.y) return at;
      if (Date.now() > until) return null;
      last = at;
      await sleep(80);
    }
  }

  /**
   * Does something with the pointer and waits until the page has felt it. On
   * a busy machine Chromium answers a press before it hands it on, and one
   * press in a hundred landed on the page after this one.
   */
  async #felt(what, act) {
    const before = (await this.call("felt"))[what];
    await act();
    const until = Date.now() + 10_000;
    while ((await this.call("felt"))[what] === before) {
      if (Date.now() > until) throw new PageFailed("the pointer was not felt");
      await sleep(30);
    }
  }

  async nodeIds() {
    const { root } = await this.page.send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await this.page.send(
      "DOM.querySelectorAll",
      { nodeId: root.nodeId, selector: "[data-look-compare]" },
      CALL_MS,
    );
    return nodeIds;
  }

  async force(nodeId, forcedPseudoClasses) {
    try {
      await this.page.send("CSS.forcePseudoState", {
        nodeId,
        forcedPseudoClasses,
      });
    } catch (error) {
      if (!/Invalid parameters|Could not find node/.test(String(error))) {
        throw error;
      }
      throw new PageFailed("an element left the page while it was being read");
    }
  }

  async screenshot() {
    const { data } = await this.page.send(
      "Page.captureScreenshot",
      { format: "png" },
      CALL_MS,
    );
    return data;
  }
}
