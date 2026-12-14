import { afterEach, describe, expect, it, vi } from "vitest";
import { issueQuery } from "@/api/issues.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  projectQuery,
  statusesQuery,
} from "@/api/queries.ts";
import { questionsQuery } from "@/api/questions.ts";
import { CARD_ROUTE_ID, SPEC_ROUTE_ID } from "@/lib/card-from.ts";
import {
  openingOf,
  openingQuestions,
  readOpeningCard,
} from "@/lib/card-reads.ts";
import {
  expectSettle,
  reportSettled,
  SETTLE_LIMIT_MS,
} from "@/lib/card-transition.ts";
import type { Place } from "@/lib/layout.ts";
import {
  cardQueryClient,
  comment,
  endsSoon,
  failure,
  issue,
  members,
  NUMBER,
  project,
  questionsOf,
  SLUG,
  serveCard,
  statuses,
} from "./card-reads-server.ts";

const card = { slug: SLUG, number: NUMBER, questions: false };
const questionsCard = { ...card, questions: true };

/** Every request names a read: the stub sends anything else to `unexpected`. */
let server: ReturnType<typeof serveCard> | undefined;
function serve(...args: Parameters<typeof serveCard>) {
  server = serveCard(...args);
  vi.spyOn(api, "flush").mockImplementation(() => {
    server?.log.push("flush");
  });
  return server;
}

afterEach(() => {
  expect(server?.unexpected ?? []).toEqual([]);
  server = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const place = (
  routeId: string,
  number: string,
  from: string | undefined = "list",
): Place => ({ routeId, params: { slug: SLUG, number }, search: { from } });

describe("openingOf (T-971)", () => {
  it("names the card a move opens from each collection, and its landing", () => {
    for (const from of ["list", "inbox", "board"]) {
      expect(openingOf(place(CARD_ROUTE_ID, "7", from), "")).toEqual({
        slug: SLUG,
        number: 7,
        questions: false,
      });
      // The router's hash comes without its `#`; a written one reads the same.
      for (const hash of ["unanswered-questions", "#unanswered-questions"]) {
        expect(openingOf(place(CARD_ROUTE_ID, "7", from), hash)).toEqual({
          slug: SLUG,
          number: 7,
          questions: true,
        });
      }
    }
  });

  it("reads nothing ahead for a spec, or for a number that names no card", () => {
    expect(openingOf(place(SPEC_ROUTE_ID, "7"), "")).toBeNull();
    for (const number of ["0", "-3", "1.5", "seven", ""]) {
      expect(openingOf(place(CARD_ROUTE_ID, number), "")).toBeNull();
    }
    expect(
      openingOf({ routeId: CARD_ROUTE_ID, params: {}, search: {} }, ""),
    ).toBeNull();
  });
});

describe("readOpeningCard (T-971)", () => {
  it("sends the card's reads and flushes them, then its spec's once the issue has one", async () => {
    const plain = serve();
    await readOpeningCard(cardQueryClient(), card);
    expect(plain.log).toEqual([
      "issue",
      "tail",
      "project",
      "statuses",
      "labels",
      "members",
      "attachments",
      "metadata",
      "questions",
      "flush",
    ]);
    expect(
      plain.calls
        .find((call) => call.name === "tail")
        ?.url.searchParams.has("last"),
    ).toBe(true);
    // Waiting on the issue, the spec's reads are out by the time it ends.
    expect(plain.requested("spec")).toBe(0);
    expect(plain.requested("latest-push")).toBe(0);

    const specced = serve({ issue: { spec_version: 3 } });
    await readOpeningCard(cardQueryClient(), card);
    expect(specced.log.slice(10)).toEqual(["spec", "latest-push", "flush"]);
  });

  it("ends once the reads the landing needs are in, the rest still out", async () => {
    const reads = serve({ issue: { spec_version: 3 } });
    const releaseTail = reads.hold("tail");
    for (const name of [
      "attachments",
      "metadata",
      "questions",
      "spec",
    ] as const) {
      reads.hold(name);
    }
    const done = readOpeningCard(cardQueryClient(), card);
    expect(await endsSoon(done), "ended with the newest page out").toBe(false);
    expect(reads.requested("spec")).toBe(1);
    releaseTail();
    expect(await endsSoon(done)).toBe(true);
  });

  it("neither sends nor waits for what the cache already holds", async () => {
    const reads = serve();
    const client = cardQueryClient();
    client.setQueryData(issueQuery(SLUG, NUMBER).queryKey, issue());
    client.setQueryData(projectQuery(SLUG).queryKey, project);
    client.setQueryData(statusesQuery(SLUG).queryKey, statuses);
    client.setQueryData(labelsQuery(SLUG).queryKey, []);
    client.setQueryData(membersQuery(SLUG).queryKey, members);
    const releaseTail = reads.hold("tail");
    const done = readOpeningCard(client, card);
    expect(await endsSoon(done), "ended with the newest page out").toBe(false);
    for (const name of ["issue", "project", "statuses", "labels", "members"]) {
      expect(reads.requested(name), name).toBe(0);
    }
    releaseTail();
    expect(await endsSoon(done)).toBe(true);
  });

  it("ends without rejecting when a read fails", async () => {
    const reads = serve({ replies: { issue: () => failure(404) } });
    const releaseTail = reads.hold("tail");
    const done = readOpeningCard(cardQueryClient(), card);
    expect(await endsSoon(done), "ended with the newest page out").toBe(false);
    releaseTail();
    await expect(done).resolves.toBeUndefined();
    expect(reads.requested("issue")).toBe(1);
  });

  it("reads the questions afresh for a question landing, and waits for them", async () => {
    const reads = serve();
    const client = cardQueryClient();
    client.setQueryData(questionsQuery(SLUG, NUMBER).queryKey, questionsOf([]));
    const releaseQuestions = reads.hold("questions");
    const done = readOpeningCard(client, questionsCard);
    expect(await endsSoon(done), "ended with the questions out").toBe(false);
    expect(reads.requested("questions")).toBe(1);
    releaseQuestions();
    expect(await endsSoon(done)).toBe(true);
    // The newest page reached the start: no head to read.
    expect(reads.requested("head")).toBe(0);
  });

  it("reads the head for a question landing when the newest page does not reach the start", async () => {
    const reads = serve({
      items: Array.from({ length: 60 }, (_, index) => comment(index + 1)),
    });
    const releaseHead = reads.hold("head");
    const done = readOpeningCard(cardQueryClient(), questionsCard);
    expect(await endsSoon(done), "ended with the head out").toBe(false);
    expect(reads.requested("head")).toBe(1);
    const head = reads.calls.find((call) => call.name === "head");
    expect(head?.url.searchParams.has("after")).toBe(false);
    expect(reads.log.slice(-2)).toEqual(["head", "flush"]);
    releaseHead();
    expect(await endsSoon(done)).toBe(true);

    // A row landing does not wait for the head.
    const rows = serve({
      items: Array.from({ length: 60 }, (_, index) => comment(index + 1)),
    });
    await readOpeningCard(cardQueryClient(), card);
    expect(rows.requested("head")).toBe(0);
  });
});

describe("openingQuestions (T-971)", () => {
  afterEach(async () => {
    // Ends whatever a case left registered, so the next starts with none.
    expectSettle("card");
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS);
    vi.useRealTimers();
  });

  /** A question landing opened with a transition, its questions held. */
  function open() {
    vi.useFakeTimers();
    const reads = serve();
    reads.hold("questions");
    expectSettle("card");
    void readOpeningCard(cardQueryClient(), questionsCard);
    return reads;
  }

  it("hands the opening's read to its own card, as often as it is asked", () => {
    open();
    const read = openingQuestions(SLUG, NUMBER);
    expect(read).toBeInstanceOf(Promise);
    expect(openingQuestions(SLUG, NUMBER)).toBe(read);
    expect(openingQuestions(SLUG, NUMBER + 1)).toBeUndefined();
    expect(openingQuestions("q", NUMBER)).toBeUndefined();
  });

  it("hands out nothing once the card has reported", () => {
    open();
    reportSettled("card");
    expect(openingQuestions(SLUG, NUMBER)).toBeUndefined();
  });

  it("hands out nothing past the limit", async () => {
    open();
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1);
    expect(openingQuestions(SLUG, NUMBER)).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(openingQuestions(SLUG, NUMBER)).toBeUndefined();
  });

  it("hands out nothing once the same card is opened again on its rows", () => {
    open();
    expectSettle("card");
    void readOpeningCard(cardQueryClient(), card);
    expect(openingQuestions(SLUG, NUMBER)).toBeUndefined();
  });
});
