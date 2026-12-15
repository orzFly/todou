import type { ChangeEvent } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/bus.ts";
import {
  type WatcherRegistration,
  WatcherRegistry,
} from "../src/events/watchers.ts";
import { fakeClock } from "./watchers-helpers.ts";

function setup() {
  const bus = new EventBus();
  const published: Array<[number, ChangeEvent]> = [];
  bus.subscribe((projectId, event) => published.push([projectId, event]));
  const time = fakeClock();
  const registry = new WatcherRegistry(bus, { clock: time.clock });
  return { registry, published, time };
}

function reg(over: Partial<WatcherRegistration> = {}): WatcherRegistration {
  return {
    userId: 1,
    agentContext: { agent: "claude-code", session_id: "s1" },
    kind: "watch",
    connectionId: "c1",
    scopes: { projects: [10], issues: [] },
    ...over,
  };
}

describe("WatcherRegistry (T-540)", () => {
  it("lists a registration and publishes once per touched project", () => {
    const { registry, published } = setup();
    registry.register(
      reg({
        scopes: {
          projects: [10],
          issues: [
            [10, 3],
            [20, 5],
          ],
        },
      }),
    );
    expect(registry.projectWatchers(10).map((w) => w.scope)).toEqual([
      "project",
    ]);
    expect([...registry.issueWatchers(10).keys()]).toEqual([3]);
    expect([...registry.issueWatchers(20).keys()]).toEqual([5]);
    // Project 10 holds a project-level scope, so its event is project-wide;
    // project 20 only one card, so the event names it.
    expect(published).toEqual([
      [10, { entity: "watchers", action: "updated", id: 10 }],
      [20, { entity: "watchers", action: "updated", id: 20, issue_number: 5 }],
    ]);
  });

  it("keeps a released watcher for the linger, then removes it and publishes", () => {
    const { registry, published, time } = setup();
    const handle = registry.register(reg());
    published.length = 0;
    handle.release();
    time.advance(14_999);
    expect(registry.projectWatchers(10)).toHaveLength(1);
    expect(published).toEqual([]);
    time.advance(1);
    expect(registry.projectWatchers(10)).toEqual([]);
    expect(published).toEqual([
      [10, { entity: "watchers", action: "updated", id: 10 }],
    ]);
  });

  it("publishes an expiry once for every project the entry touched", () => {
    const { registry, published, time } = setup();
    registry
      .register(
        reg({
          scopes: {
            projects: [10, 20],
            issues: [[30, 1]],
          },
        }),
      )
      .release();
    published.length = 0;
    time.advance(15_000);
    expect(published.map(([id]) => id).sort()).toEqual([10, 20, 30]);
  });

  it("lets a reconnect inside the linger take over, keeping since and staying quiet", () => {
    const { registry, published, time } = setup();
    const first = registry.register(reg({ connectionId: "c1" }));
    const since = registry.projectWatchers(10)[0]?.since;
    first.release();
    time.advance(5_000);
    published.length = 0;
    registry.register(reg({ connectionId: "c2" }));
    time.advance(60_000);
    expect(published).toEqual([]);
    expect(registry.projectWatchers(10).map((w) => w.since)).toEqual([since]);
    expect(time.pending()).toBe(0);
  });

  it("collapses two live connections that share all five fields", () => {
    const { registry, published, time } = setup();
    const a = registry.register(reg({ connectionId: "c1" }));
    const b = registry.register(reg({ connectionId: "c2" }));
    expect(registry.projectWatchers(10)).toHaveLength(1);
    expect(published).toHaveLength(1);
    a.release();
    time.advance(60_000);
    expect(registry.projectWatchers(10)).toHaveLength(1);
    b.release();
    time.advance(15_000);
    expect(registry.projectWatchers(10)).toEqual([]);
  });

  it("keeps connections apart when any field differs", () => {
    const { registry } = setup();
    registry.register(reg());
    registry.register(reg({ kind: "spec_wait" }));
    registry.register(
      reg({ agentContext: { agent: "claude-code", session_id: "s2" } }),
    );
    registry.register(reg({ userId: 2 }));
    registry.register(reg({ scopes: { projects: [10, 11], issues: [] } }));
    expect(registry.projectWatchers(10)).toHaveLength(5);
  });

  it("uses the connection as the session when the harness reported none", () => {
    const { registry } = setup();
    const agentContext = { agent: "codex" };
    registry.register(reg({ agentContext, connectionId: "c1" }));
    registry.register(reg({ agentContext, connectionId: "c2" }));
    expect(registry.projectWatchers(10)).toHaveLength(2);
  });

  it("orders by since, then user id", () => {
    const { registry, time } = setup();
    registry.register(reg({ userId: 5 }));
    registry.register(reg({ userId: 3 }));
    time.advance(1);
    registry.register(reg({ userId: 1 }));
    expect(registry.projectWatchers(10).map((w) => w.userId)).toEqual([
      3, 5, 1,
    ]);
  });

  it("follows an all-projects entry's visible map, publishing what moved", () => {
    const { registry, published } = setup();
    const visible = new Map<number, unknown>([
      [10, {}],
      [20, {}],
    ]);
    const handle = registry.register(reg({ scopes: { all: visible } }));
    expect(published.map(([id]) => id)).toEqual([10, 20]);
    expect(registry.projectWatchers(20).map((w) => w.scope)).toEqual([
      "all_projects",
    ]);
    expect(registry.issueWatchers(20).size).toBe(0);

    published.length = 0;
    visible.delete(20);
    visible.set(30, {});
    handle.touch();
    expect(published.map(([id]) => id).sort()).toEqual([20, 30]);
    expect(registry.projectWatchers(20)).toEqual([]);
    expect(registry.projectWatchers(30)).toHaveLength(1);

    published.length = 0;
    handle.touch();
    expect(published).toEqual([]);
  });

  it("publishes a changed account to every project its watchers touch (T-571)", () => {
    const { registry, published } = setup();
    registry.register(reg({ scopes: { projects: [10], issues: [] } }));
    registry.register(
      reg({ connectionId: "c2", scopes: { projects: [], issues: [[20, 4]] } }),
    );
    registry.register(
      reg({ userId: 2, scopes: { projects: [30], issues: [] } }),
    );
    // A lingering entry is still listed, so it still has to be redrawn.
    registry
      .register(
        reg({ kind: "spec_wait", scopes: { projects: [40], issues: [] } }),
      )
      .release();
    published.length = 0;

    registry.userChanged(1);
    expect(published.map(([id]) => id).sort()).toEqual([10, 20, 40]);
    expect(published.find(([id]) => id === 20)?.[1]).toEqual({
      entity: "watchers",
      action: "updated",
      id: 20,
      issue_number: 4,
    });

    published.length = 0;
    registry.userChanged(99);
    expect(published).toEqual([]);
  });

  it("clears pending lingers on dispose and drops later releases at once", () => {
    const { registry, time } = setup();
    registry.register(reg()).release();
    const live = registry.register(reg({ userId: 2 }));
    expect(time.pending()).toBe(1);
    registry.dispose();
    expect(time.pending()).toBe(0);
    expect(registry.size()).toBe(1);
    live.release();
    expect(time.pending()).toBe(0);
    expect(registry.size()).toBe(0);
  });
});

describe("WatcherRegistry marks (T-669)", () => {
  const MIN = 60_000;
  const target = {
    userId: 1,
    agentContext: { agent: "claude-code", session_id: "s1" },
    projectId: 10,
    number: 3,
  };
  const cardEvent: [number, ChangeEvent] = [
    10,
    { entity: "watchers", action: "updated", id: 10, issue_number: 3 },
  ];

  it("lists a mark under its card and publishes once", () => {
    const { registry, published, time } = setup();
    const { since, expiresAt } = registry.mark({ ...target, ttlMs: 15 * MIN });
    expect(expiresAt.getTime() - since.getTime()).toBe(15 * MIN);
    expect(published).toEqual([cardEvent]);
    expect(registry.issueWatchers(10).get(3)).toEqual([
      {
        userId: 1,
        agentContext: target.agentContext,
        kind: "marked",
        scope: "issue",
        since,
        expiresAt,
      },
    ]);
    expect(registry.projectWatchers(10)).toEqual([]);
    expect(time.pending()).toBe(1);
  });

  it("renews quietly, keeping since, and expires at the renewed time", () => {
    const { registry, published, time } = setup();
    const first = registry.mark({ ...target, ttlMs: 15 * MIN });
    time.advance(10 * MIN);
    published.length = 0;
    const renewed = registry.mark({
      ...target,
      agentContext: { ...target.agentContext, model: "claude-opus-5-5" },
      ttlMs: 15 * MIN,
    });
    expect(published).toEqual([]);
    expect(renewed.since).toEqual(first.since);
    expect(renewed.expiresAt.getTime()).toBe(first.since.getTime() + 25 * MIN);
    expect(registry.issueWatchers(10).get(3)?.[0]?.agentContext.model).toBe(
      "claude-opus-5-5",
    );

    time.advance(14 * MIN);
    expect(registry.issueWatchers(10).get(3)).toHaveLength(1);
    expect(published).toEqual([]);
    time.advance(1 * MIN);
    expect(registry.issueWatchers(10).get(3)).toBeUndefined();
    expect(published).toEqual([cardEvent]);
    expect(registry.size()).toBe(0);
  });

  it("unmarks at once, publishing and clearing the expiry", () => {
    const { registry, published, time } = setup();
    registry.mark({ ...target, ttlMs: 15 * MIN });
    published.length = 0;
    expect(registry.unmark(target)).toBe(true);
    expect(registry.issueWatchers(10).get(3)).toBeUndefined();
    expect(published).toEqual([cardEvent]);
    expect(time.pending()).toBe(0);
    expect(registry.unmark(target)).toBe(false);
    expect(published).toHaveLength(1);
  });

  it("keeps a mark apart from the same session's own watch on the card", () => {
    const { registry } = setup();
    registry.mark({ ...target, ttlMs: 15 * MIN });
    registry.register(reg({ scopes: { projects: [], issues: [[10, 3]] } }));
    expect(
      registry
        .issueWatchers(10)
        .get(3)
        ?.map((w) => w.kind),
    ).toEqual(["marked", "watch"]);
    expect(registry.size()).toBe(2);
  });

  it("clears mark timers and drops marks on dispose", () => {
    const { registry, time } = setup();
    registry.mark({ ...target, ttlMs: 15 * MIN });
    registry.mark({ ...target, number: 4, ttlMs: 15 * MIN });
    expect(time.pending()).toBe(2);
    registry.dispose();
    expect(time.pending()).toBe(0);
    expect(registry.size()).toBe(0);
  });
});

describe("WatcherRegistry leases (T-992)", () => {
  const TTL = 10_000;
  const leased = (over: { userId?: number } = {}) => {
    const { registry, time } = setup();
    let lapses = 0;
    const before = time.pending();
    const handle = registry.lease({
      connectionId: "c1",
      userId: over.userId ?? 1,
      ttlMs: TTL,
      onLapse: () => {
        lapses += 1;
      },
    });
    return { registry, time, handle, before, lapses: () => lapses };
  };

  it("lapses once at the ttl, and is gone by then", () => {
    const { registry, time, handle, lapses } = leased();
    expect(handle.expiresAt.getTime()).toBe(time.clock.now() + TTL);
    time.advance(TTL - 1);
    expect(lapses()).toBe(0);
    time.advance(1);
    expect(lapses()).toBe(1);
    expect(registry.renewLease("c1", 1)).toBeNull();
    time.advance(TTL);
    expect(lapses()).toBe(1);
  });

  it("moves the expiry to now + ttl on a renewal", () => {
    const { registry, time, lapses } = leased();
    time.advance(9_000);
    const renewed = registry.renewLease("c1", 1);
    expect(renewed).toEqual({
      expiresAt: new Date(time.clock.now() + TTL),
      ttlMs: TTL,
    });
    time.advance(TTL - 1);
    expect(lapses()).toBe(0);
    time.advance(1);
    expect(lapses()).toBe(1);
  });

  it("refuses another account's renewal and keeps the original expiry", () => {
    const { registry, time, lapses } = leased();
    time.advance(9_000);
    expect(registry.renewLease("c1", 2)).toBeNull();
    time.advance(1_000);
    expect(lapses()).toBe(1);
  });

  it("ends without lapsing, and ends twice without complaint", () => {
    const { registry, time, handle, before, lapses } = leased();
    handle.end();
    expect(registry.renewLease("c1", 1)).toBeNull();
    expect(time.pending()).toBe(before);
    handle.end();
    time.advance(TTL);
    expect(lapses()).toBe(0);
  });

  it("clears lease timers on dispose", () => {
    const { registry, time, before, lapses } = leased();
    expect(time.pending()).toBe(before + 1);
    registry.dispose();
    expect(time.pending()).toBe(0);
    expect(registry.renewLease("c1", 1)).toBeNull();
    time.advance(TTL);
    expect(lapses()).toBe(0);
  });
});
