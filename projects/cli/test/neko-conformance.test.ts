// The node side of the neko conformance cases (T-792): each case runs against
// Node's real module here, and against the neko shim through
// scripts/neko-conformance.mjs. A case that passes here and fails there is a
// shim that has drifted from Node.
import { describe, it } from "vitest";
import { suites } from "../neko/conformance/suites.ts";

for (const { module, cases, mod } of suites) {
  describe(module, () => {
    for (const [name, run] of Object.entries(cases)) {
      it(name, () => run(mod as never));
    }
  });
}
