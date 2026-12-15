import {
  CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { completionRowClass } from "@orz/ui-codemirror/extensions/completion";
import { QueryClient } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import type {
  IssueListItem,
  IssueListPage,
  PrefixDirectory,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  issueCompletionQuery,
  issueCompletionSearchQuery,
} from "../src/api/issues.ts";
import { projectsQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import {
  searchIssueRefQuery as issueRefQuery,
  type ResolvedIssueRef,
} from "../src/api/search-refs.ts";
import {
  issueIconOption,
  issueOptionClass,
  issueStatusOption,
} from "../src/lib/editor/issue-completion.tsx";
import {
  projectIconOption,
  projectOptionClass,
} from "../src/lib/editor/project-completion.tsx";
import { refCompletionSource } from "../src/lib/editor/ref-completion.ts";
import {
  projectTriggerAt,
  type RefTriggerContext,
  rankCandidates,
  refTriggerAt,
} from "../src/lib/ref-completion.ts";
import { acceptInto } from "./cm.ts";

const DIRECTORY: PrefixDirectory = {
  entries: [
    { prefix: "M", slug: "mirror", from: "2020-01-01T00:00:00.000Z", to: null },
    { prefix: "X", slug: "hidden", from: "2020-01-01T00:00:00.000Z", to: null },
    { prefix: "C", slug: "one", from: "2020-01-01T00:00:00.000Z", to: null },
    { prefix: "C", slug: "two", from: "2020-01-01T00:00:00.000Z", to: null },
    // A prefix long enough to still be a prefix at three characters, which
    // is where the project panel starts offering.
    {
      prefix: "ACC",
      slug: "accel",
      from: "2020-01-01T00:00:00.000Z",
      to: null,
    },
  ],
  contested: [{ prefix: "C", from: "2020-01-01T00:00:00.000Z", to: null }],
};

const base: RefTriggerContext = {
  slug: "todou",
  prefix: null,
  readableSlugs: ["todou", "mirror"],
  directory: DIRECTORY,
  autolinks: [],
};

describe("refTriggerAt (when the panel opens, and on what)", () => {
  it("opens on this project's # and searches this project", () => {
    expect(refTriggerAt("see #", base)).toEqual({
      slug: "todou",
      anchor: "#",
      at: 4,
      query: "",
    });
    expect(refTriggerAt("see #12", base)?.query).toBe("12");
  });

  it("opens on this project's prefix when the format is PREFIX-N", () => {
    const prefixed = { ...base, prefix: "T" };
    expect(refTriggerAt("fixed by T-1", prefixed)).toEqual({
      slug: "todou",
      anchor: "T-",
      at: 9,
      query: "1",
    });
    // With T-N in force a bare # is not a reference at all.
    expect(refTriggerAt("see #12", prefixed)).toBeNull();
  });

  it("stays shut once a space follows, so # headings are undisturbed", () => {
    expect(refTriggerAt("# ", base)).toBeNull();
    expect(refTriggerAt("# Heading", base)).toBeNull();
  });

  it("wants a boundary before the token", () => {
    expect(refTriggerAt("channel#4", base)).toBeNull();
    expect(refTriggerAt("SOME-T-7", { ...base, prefix: "T" })).toBeNull();
  });

  it("opens on a qualified form for a project the viewer can read", () => {
    expect(refTriggerAt("mirror#1", base)).toEqual({
      slug: "mirror",
      anchor: "mirror#",
      at: 0,
      query: "1",
    });
    expect(refTriggerAt("see mirror/", base)).toEqual({
      slug: "mirror",
      anchor: "mirror/",
      at: 4,
      query: "",
    });
    expect(refTriggerAt("see mirror/#2", base)?.anchor).toBe("mirror/#");
  });

  it("stays shut for a project the viewer cannot read", () => {
    // And does not fall through to this project's own #N either: the
    // grammar consumes the whole shape as literal text.
    expect(refTriggerAt("hidden#1", base)).toBeNull();
  });

  it("opens on a bare prefix with exactly one holder", () => {
    expect(refTriggerAt("also M-3", base)).toEqual({
      slug: "mirror",
      anchor: "M-",
      at: 5,
      query: "3",
    });
  });

  it("stays shut on a contested or unclaimed bare prefix", () => {
    expect(refTriggerAt("also C-3", base)).toBeNull();
    expect(refTriggerAt("also ZZ-3", base)).toBeNull();
  });

  it("stays shut on foreign spellings when the directory is closed", () => {
    const closed = { ...base, directory: null };
    expect(refTriggerAt("mirror#1", closed)).toBeNull();
    expect(refTriggerAt("M-3", closed)).toBeNull();
    // This project's own format still completes.
    expect(refTriggerAt("#1", closed)?.slug).toBe("todou");
  });

  it("does not care which case any of it was typed in", () => {
    expect(refTriggerAt("see Mirror#1", base)).toEqual({
      slug: "mirror",
      anchor: "mirror#",
      at: 4,
      query: "1",
    });
    expect(refTriggerAt("see MIRROR/", base)?.anchor).toBe("mirror/");
    expect(refTriggerAt("also m-3", base)).toEqual({
      slug: "mirror",
      anchor: "M-",
      at: 5,
      query: "3",
    });
    expect(refTriggerAt("fixed by t-1", { ...base, prefix: "T" })?.anchor).toBe(
      "T-",
    );
  });

  it("keeps every other rule exactly as strict, whatever the case", () => {
    expect(refTriggerAt("Hidden#1", base)).toBeNull();
    expect(refTriggerAt("SOME-t-7", { ...base, prefix: "T" })).toBeNull();
    expect(refTriggerAt("also c-3", base)).toBeNull();
  });

  it("yields to an autolink rule holding the prefix", () => {
    const linked = {
      ...base,
      autolinks: [{ prefix: "M-", url_template: "https://x/<num>" }],
    };
    expect(refTriggerAt("M-3", linked)).toBeNull();
  });
});

describe("projectTriggerAt (the bare word a project name grows out of)", () => {
  it("takes the word the cursor sits at the end of", () => {
    expect(projectTriggerAt("see mir")).toEqual({ at: 4, typed: "mir" });
  });

  it("counts the start of the line as a boundary", () => {
    expect(projectTriggerAt("channel")).toEqual({ at: 0, typed: "channel" });
  });

  it("reads a hyphenated run as one word", () => {
    // `my-pro` has to be able to reach `my-project/`, so the run cannot stop
    // at the hyphen — and the `mir` in `x-mir` is therefore never a word of
    // its own to offer against.
    expect(projectTriggerAt("x-mir")).toEqual({ at: 0, typed: "x-mir" });
  });

  it("has nothing to offer once the word is finished", () => {
    expect(projectTriggerAt("see mir ")).toBeNull();
    expect(projectTriggerAt("写一句中文")).toBeNull();
  });
});

const item = (
  number: number,
  title: string,
  category: "open" | "closed" = "open",
): IssueListItem => ({
  number,
  id: number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: category === "open" ? "Todo" : "Done",
    category,
    color: "#000000",
    position: 0,
    is_default: true,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
});

describe("rankCandidates", () => {
  const items = [item(100, "hundred"), item(1, "one"), item(12, "twelve")];

  it("puts the exact number first, then prefixes smallest first", () => {
    expect(rankCandidates(items, "1").map((i) => i.number)).toEqual([
      1, 12, 100,
    ]);
    expect(rankCandidates(items, "12").map((i) => i.number)).toEqual([12]);
  });

  it("matches titles case-insensitively for word queries", () => {
    expect(rankCandidates(items, "TWEL").map((i) => i.number)).toEqual([12]);
  });

  it("keeps the recency order when nothing was typed", () => {
    expect(rankCandidates(items, "").map((i) => i.number)).toEqual([
      100, 1, 12,
    ]);
  });
});

function seededClient(options?: {
  prefix?: string | null;
  projects?: string[];
  pages?: Record<string, IssueListItem[]>;
}): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const config: ReferenceConfig = {
    format: { prefix: options?.prefix ?? null, history: [] },
    autolinks: [],
  };
  const directory: ReferenceDirectory = {
    entries: [...DIRECTORY.entries],
    contested: [...DIRECTORY.contested],
  };
  const readable = options?.projects ?? ["todou", "mirror", "accel"];
  for (const slug of readable) {
    client.setQueryData(referenceConfigQuery(slug).queryKey, config);
  }
  client.setQueryData(referenceDirectoryQuery.queryKey, directory);
  client.setQueryData(
    projectsQuery.queryKey,
    readable.map(
      (slug): Project => ({
        id: 1,
        slug,
        name: `The ${slug} project`,
        description: "",
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    ),
  );
  for (const [slug, items] of Object.entries(options?.pages ?? {})) {
    client.setQueryData(issueCompletionQuery(slug).queryKey, {
      items,
      next_cursor: null,
    } satisfies IssueListPage);
  }
  return client;
}

const completeAt = (
  client: QueryClient,
  slug: string,
  doc: string,
  pos = doc.length,
) =>
  refCompletionSource(
    slug,
    client,
  )(new CompletionContext(EditorState.create({ doc }), pos, false));

function applyFirst(result: CompletionResult | null, doc: string): string {
  if (result === null) throw new Error("expected a completion result");
  const option = result.options[0];
  if (option === undefined) throw new Error("expected a completion option");
  return acceptInto(option, doc, result.from, doc.length);
}

describe("refCompletionSource", () => {
  it("offers the project's issues and completes only the number", async () => {
    const client = seededClient({
      pages: { todou: [item(7, "Seventh potato"), item(70, "Seventieth")] },
    });
    const result = await completeAt(client, "todou", "fixed by #7");
    expect(result?.from).toBe("fixed by ".length);
    expect(result?.options.map((o) => o.label)).toEqual(["#7", "#70"]);
    expect(applyFirst(result, "fixed by #7")).toBe("fixed by #7 ");
    expect(result?.options[0]?.detail).toBe("Seventh potato");
  });

  it("keeps the spelling the typist chose", async () => {
    const client = seededClient({ pages: { mirror: [item(7, "Theirs")] } });
    const qualified = await completeAt(client, "todou", "see mirror#7");
    expect(applyFirst(qualified, "see mirror#7")).toBe("see mirror#7 ");
    const bare = await completeAt(client, "todou", "see M-7");
    expect(applyFirst(bare, "see M-7")).toBe("see M-7 ");
  });

  it("inserts the canonical spelling however the anchor was typed", async () => {
    const client = seededClient({ pages: { mirror: [item(7, "Theirs")] } });
    const result = await completeAt(client, "todou", "see Mirror#7");
    expect(applyFirst(result, "see Mirror#7")).toBe("see mirror#7 ");
  });

  it("spells this project's own refs in its current format", async () => {
    const client = seededClient({
      prefix: "T",
      pages: { todou: [item(9, "Ninth")] },
    });
    const result = await completeAt(client, "todou", "fixed by T-9");
    expect(applyFirst(result, "fixed by T-9")).toBe("fixed by T-9 ");
  });

  it("marks closed candidates apart from open ones", async () => {
    const client = seededClient({
      pages: { todou: [item(1, "Open one"), item(2, "Shut one", "closed")] },
    });
    const result = await completeAt(client, "todou", "#");
    expect(result?.options.map((o) => o.type)).toEqual([
      "issue-open",
      "issue-closed",
    ]);
  });

  it("draws a card's row as the reference picker does (T-747)", async () => {
    const shut = item(2, "Shut one", "closed");
    shut.status = { ...shut.status, color: "#22c55e" };
    const untitled = { ...item(3, ""), body_preview: "Only a body" };
    const client = seededClient({
      pages: { todou: [item(1, "Open one"), shut, untitled] },
    });
    const rows = (await completeAt(client, "todou", "#"))?.options ?? [];
    expect(rows.map((row) => issueOptionClass(row).split(" "))).toEqual([
      [completionRowClass.icon, "cm-completion-issue"],
      [completionRowClass.icon, "cm-completion-issue"],
      [
        completionRowClass.icon,
        "cm-completion-issue",
        "cm-completion-untitled",
      ],
    ]);

    const icon = issueIconOption();
    const status = issueStatusOption();
    const icons = rows.map((row) => icon.render(row) as HTMLElement);
    const pills = rows.map((row) => status.render(row) as HTMLElement);
    await act(async () => {});
    // As the browser reads the colour back, whichever way it was written.
    const colour = (hex: string) => {
      const probe = document.createElement("span");
      probe.style.color = hex;
      return probe.style.color;
    };
    const drawn = icons.map((host) => {
      const svg = host.querySelector("svg");
      return {
        icon: svg?.getAttribute("class")?.match(/lucide-circle-\w+/)?.[0],
        colour: svg?.style.color,
      };
    });
    expect(drawn.slice(0, 2)).toEqual([
      { icon: "lucide-circle-dot", colour: colour("#000000") },
      { icon: "lucide-circle-slash", colour: colour("#22c55e") },
    ]);
    expect(pills.map((host) => host.textContent)).toEqual([
      "Todo",
      "Done",
      "Todo",
    ]);

    const project = (await completeAt(client, "todou", "see acc"))?.options[0];
    if (project === undefined) throw new Error("expected a project row");
    expect(issueOptionClass(project)).toBe("");
    expect(icon.render(project)).toBeNull();
    expect(status.render(project)).toBeNull();
  });

  it.each(["future_category", "constructor", "__proto__"])(
    "keeps a candidate with unknown category %s neutral and insertable",
    async (category) => {
      const candidate = item(7, "Future status");
      candidate.status.category = category as typeof candidate.status.category;
      const result = await completeAt(
        seededClient({ pages: { todou: [candidate] } }),
        "todou",
        "#",
      );
      expect(result?.options[0]?.type).toBe("issue-unknown");
      expect(result?.options[0]?.detail).toBe("Future status");
      expect(applyFirst(result, "#")).toBe("#7 ");
    },
  );

  it.each([undefined, null, "", 42])(
    "rejects a missing or malformed candidate category %j",
    async (category) => {
      const candidate = item(7, "Invalid status");
      candidate.status.category = category as typeof candidate.status.category;
      await expect(
        completeAt(
          seededClient({ pages: { todou: [candidate] } }),
          "todou",
          "#",
        ),
      ).rejects.toThrow(TypeError);
    },
  );

  it("never offers a project the viewer cannot read", async () => {
    const client = seededClient({
      projects: ["todou"],
      pages: { hidden: [item(1, "Secret")] },
    });
    expect(await completeAt(client, "todou", "see hidden#1")).toBeNull();
  });

  it("stays quiet on a line with nothing to complete", async () => {
    const client = seededClient({ pages: { todou: [item(1, "One")] } });
    expect(await completeAt(client, "todou", "plain prose")).toBeNull();
    expect(await completeAt(client, "todou", "# Heading")).toBeNull();
  });

  it("finds an exact number past the recent window", async () => {
    const client = seededClient({ pages: { todou: [item(1, "One")] } });
    client.setQueryData(issueRefQuery("todou", 999).queryKey, item(999, "Old"));
    const result = await completeAt(client, "todou", "#999");
    expect(result?.options.map((o) => o.label)).toEqual(["#999"]);
    const found = result?.options[0];
    if (found === undefined) throw new Error("expected the card's row");
    expect(issueIconOption().render(found)).not.toBeNull();
    expect(issueStatusOption().render(found)).not.toBeNull();
    await act(async () => {});
  });

  it("completes a moved card at the number that was typed", async () => {
    const client = seededClient({
      pages: { todou: [item(1, "One")], mirror: [] },
    });
    const moved: ResolvedIssueRef = {
      ...item(45, "Landed in harbor"),
      at: { slug: "harbor", number: 45 },
    };
    client.setQueryData(issueRefQuery("mirror", 3).queryKey, moved);
    const result = await completeAt(client, "todou", "see mirror#3");
    // `mirror#45` is a different card, or none. The written form resolves to
    // the moved card when it is stored, so the typed number is the right one
    // to hand back (T-274).
    expect(applyFirst(result, "see mirror#3")).toBe("see mirror#3 ");
    expect(result?.options[0]?.detail).toBe("Landed in harbor");
  });

  it("falls back to a server search for a word query", async () => {
    const client = seededClient({ pages: { todou: [item(1, "One")] } });
    client.setQueryData(
      issueCompletionSearchQuery("todou", "potato").queryKey,
      {
        items: [item(42, "A potato")],
        next_cursor: null,
      } satisfies IssueListPage,
    );
    const result = await completeAt(client, "todou", "#potato");
    expect(result?.options.map((o) => o.label)).toEqual(["#42"]);
  });

  it("yields nothing rather than an empty panel", async () => {
    const client = seededClient({ pages: { todou: [item(1, "One")] } });
    expect(await completeAt(client, "todou", "#87")).toBeNull();
  });

  const labelsAt = async (client: QueryClient, doc: string) =>
    (await completeAt(client, "todou", doc))?.options.map((o) => o.label);

  describe("the card the editor sits on (T-865)", () => {
    // Recency order, as the completion page arrives: the card being worked
    // on is the one most recently updated.
    const PAGE = [item(13, "This card"), item(12, "Twelve"), item(130, "Far")];
    const onCard = async (client: QueryClient, doc: string, current = 13) =>
      (
        await refCompletionSource(
          "todou",
          client,
          current,
        )(new CompletionContext(EditorState.create({ doc }), doc.length, false))
      )?.options.map((o) => o.label);

    it("is left out of its project's list, the rest in order", async () => {
      const prefixed = seededClient({ prefix: "T", pages: { todou: PAGE } });
      expect(await onCard(prefixed, "see T-")).toEqual(["T-12", "T-130"]);
      const hashed = seededClient({ pages: { todou: PAGE } });
      expect(await onCard(hashed, "see #")).toEqual(["#12", "#130"]);
    });

    it("leads once its number is typed in full, and only then", async () => {
      const client = seededClient({ prefix: "T", pages: { todou: PAGE } });
      expect(await onCard(client, "see T-13")).toEqual(["T-13", "T-130"]);
      expect(await onCard(client, "see T-1")).toEqual(["T-12", "T-130"]);
    });

    it("is left out however this project is spelled, and no other's is", async () => {
      const client = seededClient({
        pages: { todou: PAGE, mirror: [item(13, "Theirs"), item(4, "Four")] },
      });
      expect(await onCard(client, "see todou#")).toEqual([
        "todou#12",
        "todou#130",
      ]);
      expect(await onCard(client, "see mirror#")).toEqual([
        "mirror#13",
        "mirror#4",
      ]);
    });

    it("is offered as any card is where the editor sits on none", async () => {
      const client = seededClient({ pages: { todou: PAGE } });
      expect(await labelsAt(client, "see #")).toEqual(["#13", "#12", "#130"]);
    });
  });

  describe("the project level", () => {
    it("offers a project against a word that names no shape yet", async () => {
      const client = seededClient();
      const result = await completeAt(client, "todou", "see mir");
      expect(result?.from).toBe("see ".length);
      // `M-` is not a prefix of `mir`, so it is the slug form's turn.
      expect(result?.options.map((o) => o.label)).toEqual(["mirror/"]);
      expect(result?.options[0]?.detail).toBe("The mirror project");
    });

    it("offers the prefix form until it stops being a prefix", async () => {
      const client = seededClient();
      expect(await labelsAt(client, "see acc")).toEqual(["ACC-"]);
      expect(await labelsAt(client, "see acce")).toEqual(["accel/"]);
    });

    it("does not care which case the word was typed in", async () => {
      const client = seededClient();
      expect(await labelsAt(client, "see ACC")).toEqual(["ACC-"]);
      expect(await labelsAt(client, "see MIR")).toEqual(["mirror/"]);
    });

    it("stays shut below three characters", async () => {
      const client = seededClient();
      expect(await completeAt(client, "todou", "see m")).toBeNull();
      expect(await completeAt(client, "todou", "see mi")).toBeNull();
    });

    it("leaves the field to the cards once a shape has matched", async () => {
      const client = seededClient({ pages: { mirror: [item(7, "Theirs")] } });
      expect(await labelsAt(client, "see mirror/")).toEqual(["mirror/7"]);
    });

    it("never offers a project the viewer cannot read", async () => {
      const client = seededClient({ projects: ["todou"] });
      expect(await completeAt(client, "todou", "see mir")).toBeNull();
      expect(await completeAt(client, "todou", "see acc")).toBeNull();
    });

    it("offers nothing against a word after a hyphen", async () => {
      const client = seededClient();
      expect(await completeAt(client, "todou", "see about-mir")).toBeNull();
    });

    it("draws the project's icon on its row and on no card's (T-743)", async () => {
      const client = seededClient({ pages: { mirror: [item(7, "Theirs")] } });
      const icon = projectIconOption(client);
      const project = (await completeAt(client, "todou", "see acc"))
        ?.options[0];
      if (project === undefined) throw new Error("expected a project row");
      expect(projectOptionClass(project)).toBe(completionRowClass.drawn);
      const host = icon.render(project) as HTMLElement;
      await act(async () => {});
      // No icon uploaded, so the fallback: the REF the row is spelling.
      expect(host.querySelector("[data-slot=avatar]")?.textContent).toBe("ACC");

      const card = (await completeAt(client, "todou", "see mirror/"))
        ?.options[0];
      if (card === undefined) throw new Error("expected a card row");
      expect(projectOptionClass(card)).toBe("");
      expect(icon.render(card)).toBeNull();
    });
  });
});
