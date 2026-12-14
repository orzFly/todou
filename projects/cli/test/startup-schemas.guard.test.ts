import { describe, expect, it } from "vitest";
import { z } from "zod";

// zod gives every instance it builds its `_zod` through one
// `Object.defineProperty` call, so intercepting that call counts builds of any
// kind — `z.coerce.number()`, `z.iso.*` and named imports included, which
// wrapping `z` would miss. That leans on a zod internal; the control case
// below fails if zod stops doing it, instead of the guard passing on nothing.
const FRAME = /(projects\/(?:shared|cli)\/src\/[^\s():]+):(\d+):(\d+)/;

function builtAt(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Number.POSITIVE_INFINITY;
  const stack = new Error().stack ?? "";
  Error.stackTraceLimit = limit;
  for (const line of stack.split("\n")) {
    const frame = FRAME.exec(line);
    if (frame && !frame[1]?.endsWith("/lazy-schema.ts")) {
      return `${frame[1]}:${frame[2]}:${frame[3]}`;
    }
  }
  return "<no frame under projects/shared/src or projects/cli/src>";
}

async function recordBuilds(run: () => Promise<unknown>): Promise<string[]> {
  const built: string[] = [];
  const defineProperty = Object.defineProperty;
  Object.defineProperty = ((target, key, descriptor) => {
    if (key === "_zod") built.push(builtAt());
    return defineProperty(target, key, descriptor);
  }) as typeof Object.defineProperty;
  try {
    await run();
  } finally {
    Object.defineProperty = defineProperty;
  }
  return built;
}

describe("CLI startup", () => {
  it("builds no zod schema while the CLI and every command load", async () => {
    const built = await recordBuilds(async () => {
      await import("../src/main.ts");
      await import("../src/commands/index.ts");
    });
    expect(
      built,
      "a module-level schema is built at import time; define it through lazySchema (T-989)",
    ).toEqual([]);
  });

  it("records a schema built while recording", async () => {
    const built = await recordBuilds(async () => {
      z.object({ a: z.string() });
    });
    expect(built.length).toBeGreaterThan(0);
  });
});
