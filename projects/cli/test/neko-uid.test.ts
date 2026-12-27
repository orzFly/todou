// What `process.getuid()` answers in the neko build (T-1063): `userInfo` fails
// for a uid that no account on the machine has.
import { afterEach, expect, it, vi } from "vitest";

// Not a literal: this project's tsconfig does not have the neko types.
const SHIM = "../neko/platform.ts";

afterEach(() => vi.unstubAllGlobals());

async function uidOn(host: string, userInfo: () => { userId: number }) {
  vi.resetModules();
  const userAgentData = {
    platform: host,
    getHighEntropyValues: async () => ({}),
  };
  vi.stubGlobal("navigator", { userAgentData });
  vi.stubGlobal("neko", {
    system: {
      get userInfo() {
        return userInfo();
      },
    },
    stat: async (path: string) => {
      if (path !== "/proc/self") throw new Error(`unexpected stat: ${path}`);
      return { uid: 1234 };
    },
  });
  const shim = await import(SHIM);
  await shim.detectPlatform();
  return shim.uid;
}

it("is the account's uid, or that of this process where none has it", async () => {
  expect(await uidOn("Linux", () => ({ userId: 1000 }))).toBe(1000);
  const none = () => {
    throw new Error("ENOENT: no such file or directory");
  };
  expect(await uidOn("Linux", none)).toBe(1234);
  expect(await uidOn("macOS", none)).toBeUndefined();
});
