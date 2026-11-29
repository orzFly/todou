import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

// No stopLeftoverCases() here: what these pairs exercise is the guard
// test/setup.ts installs for every web test, so they fail if it stops.

// Each describe is a pair run in order: the first case leaves a wait running
// past its own end, as a timed-out case does, and the second watches that wait
// finish. The second case's own wait returns only after the leftover's has
// fully played out -- testing-library ends every wait on a later timer -- so
// what `events` holds by then is final.

describe("a leftover wait that finds what it waited for", () => {
  let ready = false;
  const events: string[] = [];

  it("starts in one case", () => {
    void waitFor(() => {
      if (!ready) throw new Error("not yet");
      events.push("found");
    }).then(
      () => events.push("resumed"),
      () => events.push("rejected"),
    );
  });

  it("never resumes that case", async () => {
    ready = true;
    await waitFor(() => expect(events).toContain("found"));
    expect(events).toEqual(["found"]);
  });
});

describe("a leftover wait that gives up", () => {
  const events: string[] = [];

  it("starts in one case", () => {
    void waitFor(
      () => {
        throw new Error("never there");
      },
      {
        timeout: 100,
        onTimeout: (error) => {
          events.push("timed out");
          return error;
        },
      },
    ).then(
      () => events.push("resumed"),
      () => events.push("rejected"),
    );
  });

  it("never hands that case its error", async () => {
    await waitFor(() => expect(events).toContain("timed out"));
    expect(events).toEqual(["timed out"]);
  });
});
