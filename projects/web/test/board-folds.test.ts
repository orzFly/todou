import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { Me, Project, Status } from "@todou/shared";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { meQuery, projectQuery, statusesQuery } from "../src/api/queries.ts";
import { useBoardFolds } from "../src/api/useBoardFolds.ts";
import {
  boardFoldsKey,
  boardFoldsValue,
  parseBoardFolds,
} from "../src/lib/board-folds.ts";
import { testQueryClient } from "./render.tsx";

/**
 * `localStorage` is a stand-in installed with `vi.stubGlobal`: on happy-dom a
 * spy on the real one, on the prototype or the instance, never fires. Keys
 * that are not folds go through to the real storage.
 */
let stored: Map<string, string>;
let broken: boolean;
let writes: number;

function installStorage() {
  const real = globalThis.localStorage;
  stored = new Map();
  broken = false;
  writes = 0;
  const mine = (key: string) => key.startsWith("todou:board-folds:");
  const refuse = () => {
    throw new DOMException("storage is disabled", "SecurityError");
  };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => {
      if (!mine(key)) return real.getItem(key);
      if (broken) refuse();
      return stored.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (!mine(key)) return real.setItem(key, value);
      if (broken) refuse();
      writes++;
      stored.set(key, value);
    },
    removeItem: (key: string) =>
      mine(key) ? stored.delete(key) : real.removeItem(key),
    clear: () => stored.clear(),
    key: (i: number) => real.key(i),
    get length() {
      return real.length;
    },
  });
}

beforeEach(installStorage);

afterEach(() => {
  vi.unstubAllGlobals();
});

const SLUG = "p";
const STATUSES = [1, 2, 3].map(
  (id): Status => ({
    id,
    name: `S${id}`,
    category: "open",
    color: "#6b7280",
    position: id,
    is_default: id === 1,
    remind_once: false,
  }),
);

/**
 * A client already holding what the hook keys on. Every test picks its own
 * ids: folds that storage refused stay in memory for the page's lifetime,
 * which in a test file is the whole file.
 */
function seeded({
  userId,
  projectId,
}: {
  userId?: number;
  projectId?: number;
}) {
  const client = testQueryClient();
  if (userId !== undefined) {
    client.setQueryData(meQuery.queryKey, { id: userId } as Me);
  }
  if (projectId !== undefined) {
    client.setQueryData(projectQuery(SLUG).queryKey, {
      id: projectId,
    } as Project);
  }
  client.setQueryData(statusesQuery(SLUG).queryKey, STATUSES);
  return client;
}

function renderFolds(client: ReturnType<typeof seeded>) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(() => useBoardFolds(SLUG), { wrapper });
}

const foldedIds = (hook: ReturnType<typeof renderFolds>) =>
  [...hook.result.current.folded].sort((a, b) => a - b);

describe("board fold storage (T-915)", () => {
  it("keys the folds by account and project", () => {
    expect(boardFoldsKey(4, 9)).toBe("todou:board-folds:v1:4:9");
    expect(boardFoldsKey(5, 9)).not.toBe(boardFoldsKey(4, 9));
    expect(boardFoldsKey(4, 10)).not.toBe(boardFoldsKey(4, 9));
  });

  it.each([
    ["nothing stored", null],
    ["an empty string", ""],
    ["text that is not JSON", "folded"],
    ["an object", '{"1":true}'],
    ["a number", "3"],
    ["an array holding a string", '[1,"2"]'],
    ["an array holding null", "[1,null]"],
  ])("reads %s as nothing folded", (_, raw) => {
    expect(parseBoardFolds(raw)).toEqual([]);
  });

  it("reads a list of ids as those columns folded", () => {
    expect(parseBoardFolds("[3,1]")).toEqual([3, 1]);
  });

  it("stores the folds as a list that reads back the same", () => {
    expect(parseBoardFolds(boardFoldsValue([1, 2]))).toEqual([1, 2]);
    expect(boardFoldsValue([])).toBe("[]");
  });

  it("drops ids that match no current status on the way", () => {
    expect(boardFoldsValue([99, 1, 2], [1, 2, 3])).toBe("[1,2]");
  });
});

describe("useBoardFolds (T-915)", () => {
  it("reads the folds stored for this account and project only", () => {
    stored.set(boardFoldsKey(1, 10), "[2]");
    stored.set(boardFoldsKey(2, 10), "[3]");
    stored.set(boardFoldsKey(1, 11), "[1]");
    const hook = renderFolds(seeded({ userId: 1, projectId: 10 }));
    expect(foldedIds(hook)).toEqual([2]);
  });

  it("stores the folds and reads them back on the next mount", () => {
    const client = seeded({ userId: 1, projectId: 20 });
    const first = renderFolds(client);
    act(() => first.result.current.setFolded([2]));
    expect(foldedIds(first)).toEqual([2]);
    expect(stored.get(boardFoldsKey(1, 20))).toBe("[2]");
    first.unmount();

    const again = renderFolds(client);
    expect(foldedIds(again)).toEqual([2]);
    act(() => again.result.current.setFolded([]));
    expect(foldedIds(again)).toEqual([]);
    expect(stored.get(boardFoldsKey(1, 20))).toBe("[]");
  });

  it("drops a deleted status's id when it next writes", () => {
    stored.set(boardFoldsKey(1, 30), "[99]");
    const hook = renderFolds(seeded({ userId: 1, projectId: 30 }));
    // Read as folded but matching no column, so nothing on the board shows it.
    expect(foldedIds(hook)).toEqual([99]);
    act(() => hook.result.current.setFolded([99, 1]));
    expect(stored.get(boardFoldsKey(1, 30))).toBe("[1]");
  });

  it("writes over a malformed value", () => {
    stored.set(boardFoldsKey(1, 35), '[1,"x"]');
    const hook = renderFolds(seeded({ userId: 1, projectId: 35 }));
    expect(foldedIds(hook)).toEqual([]);
    act(() => hook.result.current.setFolded([2]));
    expect(stored.get(boardFoldsKey(1, 35))).toBe("[2]");
  });

  it("tells the other readers in this tab about its own write", () => {
    const client = seeded({ userId: 1, projectId: 40 });
    const writer = renderFolds(client);
    const reader = renderFolds(client);
    act(() => writer.result.current.setFolded([3]));
    expect(foldedIds(reader)).toEqual([3]);
  });

  it("follows a write from another tab", () => {
    const hook = renderFolds(seeded({ userId: 1, projectId: 50 }));
    expect(foldedIds(hook)).toEqual([]);
    stored.set(boardFoldsKey(1, 50), "[1,3]");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: boardFoldsKey(1, 50) }),
      );
    });
    expect(foldedIds(hook)).toEqual([1, 3]);
  });

  it("keeps folding in memory when storage refuses both reads and writes", () => {
    broken = true;
    const hook = renderFolds(seeded({ userId: 1, projectId: 60 }));
    expect(foldedIds(hook)).toEqual([]);
    act(() => hook.result.current.setFolded([2]));
    expect(foldedIds(hook)).toEqual([2]);
    act(() => hook.result.current.setFolded([1, 2]));
    expect(foldedIds(hook)).toEqual([1, 2]);
    act(() => hook.result.current.setFolded([1]));
    expect(foldedIds(hook)).toEqual([1]);
    expect(writes).toBe(0);
  });

  it("reads nothing folded and writes nothing until both ids arrive", () => {
    stored.set(boardFoldsKey(1, 70), "[2]");
    for (const ids of [{ userId: 1 }, { projectId: 70 }]) {
      const hook = renderFolds(seeded(ids));
      expect(foldedIds(hook)).toEqual([]);
      act(() => hook.result.current.setFolded([1]));
      expect(foldedIds(hook)).toEqual([]);
      hook.unmount();
    }
    expect(writes).toBe(0);
  });
});
