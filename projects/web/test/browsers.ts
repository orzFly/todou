import { afterEach } from "vitest";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

/** What a browser says it is, and whether it is one of iOS's. */
export const BROWSERS = {
  "Safari on an iPhone": {
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
    maxTouchPoints: 5,
    ios: true,
  },
  "Safari on an iPad": {
    userAgent: `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15`,
    platform: "MacIntel",
    maxTouchPoints: 5,
    ios: true,
  },
  "Safari on an iPad asked for the mobile site": {
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1",
    platform: "iPad",
    maxTouchPoints: 5,
    ios: true,
  },
  "Safari on a Mac": {
    userAgent: `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15`,
    platform: "MacIntel",
    maxTouchPoints: 0,
    ios: false,
  },
  "Chrome on a Windows laptop with a touch screen": {
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
    platform: "Win32",
    maxTouchPoints: 10,
    ios: false,
  },
  "Chrome on Android": {
    userAgent:
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36",
    platform: "Linux armv81",
    maxTouchPoints: 5,
    ios: false,
  },
} as const;

export type Browser = keyof typeof BROWSERS;

export const browsersOf = (ios: boolean) =>
  (Object.keys(BROWSERS) as Browser[]).filter(
    (name) => BROWSERS[name].ios === ios,
  );

const SAID = ["userAgent", "platform", "maxTouchPoints"] as const;

/** Has `navigator` say what `name` says, until the test is over. */
export function pretend(name: Browser): void {
  for (const key of SAID) {
    Object.defineProperty(navigator, key, {
      configurable: true,
      value: BROWSERS[name][key],
    });
  }
}

afterEach(() => {
  for (const key of SAID) Reflect.deleteProperty(navigator, key);
});
