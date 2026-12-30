import { type CommandInput, type TodouClient, TodouError } from "@todou/shared";

/** Repeatable, and good enough to pick with. */
export function seededRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (from: number, to: number) =>
      from + Math.floor(next() * (to - from + 1)),
    pick: <T>(from: readonly T[]): T =>
      from[Math.floor(next() * from.length)] as T,
  };
}

type Card = {
  slug: string;
  number: number;
  said: number[];
  asked: number[];
  noted: number[];
  spec: number;
  plan: string;
  edges: number[];
  trashed: boolean;
};

export type HistoryTally = Record<string, { done: number; refused: number }>;

/**
 * Use the API at random, as people and agents would, over some projects: every
 * kind of write that leaves an event, a comment or a revision, and every kind
 * that takes one away. What it does follows from the seed alone. Each write
 * that the server refuses, a spec approved twice say, is counted and let go.
 *
 * It asks for nothing of this repository but the client, so that the same
 * history can be written by an earlier release.
 */
export async function randomHistory(input: {
  /** Admins of every project below, whom the writes are spread over. */
  people: readonly TodouClient[];
  slugs: readonly string[];
  steps: number;
  seed: number;
  /** Write on the cards there are as well, which others may be writing on. */
  join?: boolean;
  /** After each write, once it is committed. */
  after?: (what: string, step: number) => Promise<void>;
}): Promise<HistoryTally> {
  const { next, int, pick } = seededRandom(input.seed);
  const [first] = input.people;
  if (first === undefined) throw new Error("a history needs somebody");
  const tally: HistoryTally = {};
  const cards: Card[] = [];
  const statuses = new Map<string, number[]>();
  const labels = new Map<string, number[]>();
  const accounts = await Promise.all(input.people.map((who) => who.me()));
  const ids = accounts.map((me) => me.id);
  for (const slug of input.slugs) {
    statuses.set(
      slug,
      (await first.listStatuses(slug)).map((status) => status.id),
    );
    const made = [];
    for (const name of ["one", "two", "three"]) {
      const label = { name: `${name} ${input.seed}`, color: "#336699" };
      made.push((await first.createLabel(slug, label)).id);
    }
    labels.set(slug, made);
  }
  const statusOf = (card: Card) => pick(statuses.get(card.slug) ?? []);
  const labelOf = (card: Card) => pick(labels.get(card.slug) ?? []);

  const known = (slug: string, number: number) =>
    cards.push({
      slug,
      number,
      said: [],
      asked: [],
      noted: [],
      spec: 0,
      plan: "",
      edges: [],
      trashed: false,
    });
  if (input.join) {
    for (const slug of input.slugs) {
      const { items } = await first.listIssues(slug, { limit: 100 });
      for (const { number } of items) known(slug, number);
    }
  }

  const create = async (who: TodouClient) => {
    const slug = pick(input.slugs);
    const untitled = next() < 0.3;
    const issue = await who.createIssue(slug, {
      title: untitled ? "" : `card ${int(1, 999)}`,
      body: untitled ? "a body" : pick(["", "a body", "another body"]),
      ...(next() < 0.4 ? { status_id: pick(statuses.get(slug) ?? []) } : {}),
      label_ids: next() < 0.3 ? [pick(labels.get(slug) ?? [])] : [],
      assignee_ids: next() < 0.3 ? [pick(ids)] : [],
    });
    known(slug, issue.number);
  };

  const command = (card: Card): CommandInput =>
    pick<() => CommandInput>([
      () => ({ type: "status", status_id: statusOf(card) }),
      () => ({ type: "status", status_id: statusOf(card) }),
      () => ({ type: "label_add", label_id: labelOf(card) }),
      () => ({ type: "label_remove", label_id: labelOf(card) }),
      () => ({ type: "assign", user_id: pick(ids) }),
      () => ({ type: "unassign", user_id: pick(ids) }),
    ])();

  type Step = (who: TodouClient, card: Card) => Promise<unknown>;
  const at = (card: Card) => [card.slug, card.number] as const;
  const steps: Record<string, { weight: number; run: Step }> = {
    create: { weight: 6, run: create },
    status: {
      weight: 10,
      run: (who, card) =>
        who.updateIssue(...at(card), { status_id: statusOf(card) }),
    },
    fields: {
      weight: 5,
      run: (who, card) =>
        who.updateIssue(...at(card), {
          // Refused on a card that has no body either.
          title: next() < 0.2 ? "" : `title ${int(1, 4)}`,
          status_id: statusOf(card),
          label_ids: next() < 0.5 ? [labelOf(card)] : [],
          assignee_ids: next() < 0.5 ? [pick(ids)] : [],
        }),
    },
    title: {
      weight: 4,
      run: (who, card) =>
        who.updateIssue(...at(card), {
          title: next() < 0.4 ? "" : `title ${int(1, 4)}`,
        }),
    },
    body: {
      weight: 4,
      run: (who, card) =>
        who.updateIssue(...at(card), { body: `body ${int(1, 99)}` }),
    },
    commands: {
      weight: 8,
      run: async (who, card) => {
        const { comment } = await who.submitCommands(...at(card), {
          body: next() < 0.5 ? "with a comment" : "",
          commands: Array.from({ length: int(1, 4) }, () => command(card)),
        });
        if (comment) card.said.push(comment.id);
      },
    },
    bulk: {
      weight: 3,
      run: (who, card) =>
        who.bulkIssueCommands(card.slug, {
          numbers: [
            ...new Set(
              cards
                .filter((one) => one.slug === card.slug && !one.trashed)
                .map((one) => one.number)
                .slice(0, int(1, 6)),
            ),
          ],
          commands: [{ type: "status", status_id: statusOf(card) }],
        }),
    },
    comment: {
      weight: 10,
      run: async (who, card) => {
        const said = await who.createComment(...at(card), `said ${int(1, 99)}`);
        card.said.push(said.id);
      },
    },
    action: {
      weight: 2,
      run: async (who, card) => {
        card.said.push((await who.createAction(...at(card), "waves")).id);
      },
    },
    edit: {
      weight: 7,
      run: (who, card) =>
        card.said.length === 0
          ? create(who)
          : who.updateComment(
              ...at(card),
              pick(card.said),
              `edited ${int(1, 99)}`,
            ),
    },
    unsay: {
      weight: 6,
      run: async (who, card) => {
        const all = [...card.said, ...card.asked, ...card.noted];
        if (all.length === 0) return create(who);
        const id = pick(all);
        await who.deleteComment(...at(card), id);
        for (const list of [card.said, card.asked, card.noted]) {
          if (list.includes(id)) list.splice(list.indexOf(id), 1);
        }
      },
    },
    hide: {
      weight: 3,
      run: (who, card) => {
        const all = [...card.said, ...card.asked, ...card.noted];
        if (all.length === 0) return create(who);
        return who.setCommentsHidden(...at(card), {
          hidden: next() < 0.8,
          comment_ids: [pick(all)],
        });
      },
    },
    ask: {
      weight: 3,
      run: async (who, card) => {
        const asked = await who.createComment(...at(card), "which?", {
          type: "questions",
          questions: [
            {
              key: "q1",
              question: "this?",
              multiple: false,
              options: [{ label: "yes" }, { label: "no" }],
            },
          ],
        } as Parameters<TodouClient["createComment"]>[3]);
        card.asked.push(asked.id);
      },
    },
    answer: {
      weight: 3,
      run: (who, card) => {
        if (card.asked.length === 0) return create(who);
        const id = pick(card.asked);
        if (next() < 0.2) return who.withdrawQuestions(...at(card), id, {});
        return who.submitAnswers(...at(card), id, {
          answers: [
            next() < 0.7
              ? { key: "q1", selected: [0], declined: false }
              : { key: "q1", selected: [], declined: true },
          ],
        });
      },
    },
    push: {
      weight: 4,
      run: async (who, card) => {
        card.plan = `plan ${int(1, 5)}\nline two\n`;
        const pushed = await who.pushSpec(...at(card), {
          files: [{ path: "plan.md", body: card.plan }],
        });
        card.spec = pushed.version;
      },
    },
    review: {
      weight: 4,
      run: async (who, card) => {
        if (card.spec === 0) return create(who);
        await who.submitSpecReview(...at(card), {
          version: card.spec,
          verdict: pick(["approve", "request_changes", "comment"] as const),
          body: "looked at it",
          comments: [
            {
              anchor: {
                path: "plan.md",
                version: card.spec,
                line_start: 1,
                line_end: 1,
              },
              body: "this line",
            },
          ],
        } as Parameters<TodouClient["submitSpecReview"]>[2]);
        const { items } = await who.getSpecComments(...at(card));
        card.noted = items.map((item) => item.comment_id);
      },
    },
    resolve: {
      weight: 2,
      run: (who, card) =>
        card.noted.length === 0
          ? create(who)
          : who.resolveSpecComments(...at(card), [pick(card.noted)]),
    },
    withdraw: {
      weight: 2,
      run: async (who, card) => {
        if (card.spec === 0) return create(who);
        await who.withdrawSpec(...at(card), { version: card.spec });
        if (next() < 0.3) return;
        // As it was: a new version in which no file differs.
        const pushed = await who.pushSpec(...at(card), {
          files: [{ path: "plan.md", body: card.plan }],
        });
        card.spec = pushed.version;
      },
    },
    attach: {
      weight: 3,
      run: (who, card) =>
        who.uploadAttachment(
          ...at(card),
          new File([`bytes ${next()}`], `file-${int(1, 1e9)}.txt`, {
            type: "text/plain",
          }),
        ),
    },
    block: {
      weight: 5,
      run: async (who, card) => {
        const other = pick(cards);
        await who.addIssueBlockedBy(
          ...at(card),
          `${other.slug}#${other.number}`,
        );
        const { blocked_by } = await who.getIssue(...at(card));
        card.edges = blocked_by.map((edge) => edge.edge_id);
      },
    },
    unblock: {
      weight: 4,
      run: async (who, card) => {
        const edge = card.edges.pop();
        if (edge === undefined) return create(who);
        await who.removeIssueBlockedBy(...at(card), edge);
      },
    },
    refer: {
      weight: 3,
      run: async (who, card) => {
        const other = pick(cards);
        const said = await who.createComment(
          ...at(card),
          `see ${other.slug}#${other.number}`,
        );
        card.said.push(said.id);
      },
    },
    trash: {
      weight: 3,
      run: async (who, card) => {
        await who.deleteIssue(...at(card));
        card.trashed = true;
      },
    },
    restore: {
      weight: 4,
      run: async (who) => {
        const card = cards.find((one) => one.trashed);
        if (card === undefined) return create(who);
        await who.restoreIssue(...at(card));
        card.trashed = false;
      },
    },
    move: {
      weight: 4,
      run: async (who, card) => {
        const moved = await who.moveIssue(...at(card), {
          to_project: pick(input.slugs.filter((slug) => slug !== card.slug)),
          dry_run: false,
        });
        if (moved.moved_to.number === null) return;
        card.slug = moved.moved_to.slug;
        card.number = moved.moved_to.number;
        // Its comments have other ids here.
        const { items } = await who.getTimeline(...at(card), { limit: 100 });
        const said = items.filter((item) => item.type === "comment");
        card.said = said
          .filter((item) => item.component === null)
          .map((item) => item.id);
        card.asked = said
          .filter((item) => item.component?.type === "questions")
          .map((item) => item.id);
        card.noted = said
          .filter((item) => item.component?.type === "spec_comment")
          .map((item) => item.id);
        card.edges = [];
      },
    },
    rename: {
      weight: 1,
      run: (who, card) =>
        who.updateStatus(card.slug, statusOf(card), {
          name: `status ${int(1, 1e9)}`,
        }),
    },
  };
  const wheel = Object.entries(steps).flatMap(([name, { weight }]) =>
    Array<string>(weight).fill(name),
  );

  for (let n = 0; n < 4; n++) await create(first);
  for (let step = 0; step < input.steps; step++) {
    const name = pick(wheel);
    const live = cards.filter((card) => !card.trashed);
    const card = pick(live.length === 0 ? cards : live);
    tally[name] ??= { done: 0, refused: 0 };
    const count = tally[name];
    try {
      await steps[name]?.run(pick(input.people), card);
      count.done++;
    } catch (cause) {
      if (!(cause instanceof TodouError) || cause.status >= 500) throw cause;
      count.refused++;
    }
    await input.after?.(name, step);
  }
  return tally;
}
