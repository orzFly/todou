import { types } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { lazySchema } from "../src/lazy-schema.ts";

const buildUser = () =>
  z.object({ name: z.string().min(1), age: z.number().int().optional() });

const samples: unknown[] = [
  { name: "alice", age: 3 },
  { name: "alice" },
  { name: "", age: 3 },
  { name: "alice", age: 1.5 },
  null,
  "alice",
];

describe("lazySchema", () => {
  it("builds on first access, and only once", () => {
    const build = vi.fn(buildUser);
    const User = lazySchema(build);
    expect(build).not.toHaveBeenCalled();
    User.parse({ name: "alice" });
    User.safeParse({ name: "" });
    void User.shape;
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("is an instance of the built class and parses as the built schema does", () => {
    const User = lazySchema(buildUser);
    const direct = buildUser();
    expect(User).toBeInstanceOf(z.ZodObject);
    expect(User).toBeInstanceOf(z.ZodType);
    for (const sample of samples) {
      expect(User.safeParse(sample)).toEqual(direct.safeParse(sample));
    }
    expect(User.parse({ name: "alice", age: 3 })).toEqual({
      name: "alice",
      age: 3,
    });
    expect(() => User.parse({ name: "" })).toThrow(z.ZodError);
  });

  it("derives ordinary schemas, not proxies", () => {
    const User = lazySchema(buildUser);
    const optional = User.optional();
    const extended = User.extend({ admin: z.boolean() });
    const refined = User.refine((u) => u.name !== "root", "reserved");
    for (const derived of [optional, extended, refined]) {
      expect(types.isProxy(derived)).toBe(false);
    }
    expect(types.isProxy(User)).toBe(true);
    expect(optional.parse(undefined)).toBeUndefined();
    expect(optional.parse({ name: "alice" })).toEqual({ name: "alice" });
    expect(extended.parse({ name: "alice", admin: true })).toEqual({
      name: "alice",
      admin: true,
    });
    expect(extended.safeParse({ name: "alice" }).success).toBe(false);
    expect(refined.parse({ name: "alice" })).toEqual({ name: "alice" });
    expect(refined.safeParse({ name: "root" }).error?.issues[0]?.message).toBe(
      "reserved",
    );
  });

  it("keeps a description set through it", () => {
    const User = lazySchema(buildUser);
    expect(User.describe("x").description).toBe("x");
  });

  it("parses as a member of other schemas", () => {
    const User = lazySchema(buildUser);
    const Kind = lazySchema(() =>
      z.object({ kind: z.literal("a"), user: User }),
    );
    const Other = lazySchema(() =>
      z.object({ kind: z.literal("b"), count: z.number() }),
    );

    const Wrapper = z.object({ a: User });
    expect(Wrapper.parse({ a: { name: "alice" } })).toEqual({
      a: { name: "alice" },
    });
    expect(Wrapper.safeParse({ a: { name: "" } }).success).toBe(false);

    const Union = z.discriminatedUnion("kind", [Kind, Other]);
    expect(Union.parse({ kind: "a", user: { name: "alice" } })).toEqual({
      kind: "a",
      user: { name: "alice" },
    });
    expect(Union.parse({ kind: "b", count: 2 })).toEqual({
      kind: "b",
      count: 2,
    });
    expect(Union.safeParse({ kind: "b", count: "2" }).success).toBe(false);
    expect(Union.safeParse({ kind: "c" }).success).toBe(false);

    const List = z.array(User);
    expect(List.parse([{ name: "alice" }, { name: "bob", age: 2 }])).toEqual([
      { name: "alice" },
      { name: "bob", age: 2 },
    ]);
    expect(List.safeParse([{ name: "alice" }, { name: "" }]).success).toBe(
      false,
    );
  });

  it("answers reflection as the built schema does", () => {
    const User = lazySchema(buildUser);
    const direct = buildUser();
    expect(Object.keys(User)).toEqual(Object.keys(direct));
    expect(Reflect.ownKeys(User)).toEqual(Reflect.ownKeys(direct));
    expect("shape" in User).toBe("shape" in direct);
    expect("_zod" in User).toBe(true);
    expect(Object.keys(User.shape)).toEqual(Object.keys(direct.shape));

    const lazyDescriptor = Object.getOwnPropertyDescriptor(User, "_zod");
    const directDescriptor = Object.getOwnPropertyDescriptor(direct, "_zod");
    expect(directDescriptor?.configurable).toBe(false);
    expect(lazyDescriptor?.configurable).toBe(true);
    expect(lazyDescriptor?.enumerable).toBe(directDescriptor?.enumerable);
    expect(lazyDescriptor?.writable).toBe(directDescriptor?.writable);
    expect(lazyDescriptor?.value).toBe(User._zod);
  });

  it("rethrows a failed build on every access, rebuilding each time", () => {
    const build = vi.fn((): z.ZodString => {
      throw new Error("probe");
    });
    const Broken = lazySchema(build);
    expect(build).not.toHaveBeenCalled();
    expect(() => Broken.parse("x")).toThrow("probe");
    expect(() => Broken.parse("x")).toThrow("probe");
    expect(() => Object.keys(Broken)).toThrow("probe");
    expect(build).toHaveBeenCalledTimes(3);
  });
});
