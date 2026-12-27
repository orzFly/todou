import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { startBrowser } from "../../lib/browser-cdp.mjs";
import { stopProcessGroup } from "../../lib/browser-stack.mjs";
import { Side } from "./side.mjs";
import { waitForMemory } from "./turn.mjs";

/** One of the browsers, started again when it needs the other pointer. */
export class Slot {
  #browser = null;
  #touch = null;
  #open = null;

  /** `served`: the builds to have a tab of each of, by name. */
  constructor(number, { dir, turn, say, served }) {
    this.dir = join(dir, `browser-${number}`);
    this.turn = turn;
    this.say = say;
    this.served = served;
  }

  static #last = Promise.resolve();
  /** One browser at a time, so that each sees the memory the last one took. */
  static #afterTheOthers(options, say) {
    const started = Slot.#last.then(async () => {
      await waitForMemory(say);
      return await startBrowser(options);
    });
    Slot.#last = started.catch(() => {});
    return started;
  }

  fits = ({ environment }) =>
    this.#touch === null || this.#touch === (environment.touch ?? false);

  /** A tab of every build, in this environment. */
  async sides(environment) {
    if (this.#open?.name === environment.name) return this.#open.sides;
    const touch = environment.touch ?? false;
    if (this.#touch !== touch) {
      await this.close();
      mkdirSync(this.dir, { recursive: true });
      // Headless Chromium has neither a mouse nor a finger unless told.
      const pointer = touch
        ? "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"
        : "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";
      this.#browser = await Slot.#afterTheOthers(
        {
          dir: this.dir,
          args: [
            `--blink-settings=${pointer}`,
            "--lang=en-US",
            // Pages gone by, six to a tab, are most of what a browser holds.
            "--disable-features=BackForwardCache",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
          ],
          registerChild: (child) => {
            this.turn.adopt(child);
            return () => stopProcessGroup(child);
          },
        },
        this.say,
      );
      this.#touch = touch;
    }
    const sides = {};
    for (const name of Object.keys(this.served)) {
      await this.#open?.sides[name].page.context.close();
      sides[name] = await Side.open(
        this.#browser,
        this.served[name],
        environment,
      );
    }
    this.#open = { name: environment.name, sides };
    return sides;
  }

  async close() {
    const browser = this.#browser;
    this.#browser = null;
    this.#open = null;
    if (browser === null) return;
    await browser.close();
  }
}
