import { PGlite, types } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QuickPGlite } from "../src/db/quick-pglite.ts";

/** Everything said to the database, and in how many messages. */
class Counted extends QuickPGlite {
  sent = 0;
  override execProtocolRaw(
    ...args: Parameters<PGlite["execProtocolRaw"]>
  ): Promise<Uint8Array> {
    this.sent++;
    return super.execProtocolRaw(...args);
  }
}

const SCHEMA = `
  create table card (id int primary key, title text unique, n numeric, big bigint,
    ok boolean, tags text[], nums int[], data jsonb, at timestamptz, raw bytea, day date);
`;

describe("the shorter way through query (T-1174)", () => {
  let plain: PGlite;
  let quick: Counted;

  beforeAll(async () => {
    plain = new PGlite();
    quick = new Counted();
    for (const db of [plain, quick]) await db.exec(SCHEMA);
  });
  afterAll(async () => {
    await plain.close();
    await quick.close();
  });

  /** The same of both, three times: first seen, then kept, then by its name. */
  const same = async (
    text: string,
    params?: unknown[],
    options?: Parameters<PGlite["query"]>[2],
  ) => {
    for (let time = 0; time < 3; time++) {
      const [theirs, ours] = await Promise.all(
        [plain, quick].map((db) =>
          db.query(text, params, options).catch((error) => ({
            code: error.code,
            message: error.message,
          })),
        ),
      );
      expect(ours).toEqual(theirs);
    }
  };

  const row = [
    7,
    "it's 一张卡\n",
    "12.50",
    9007199254740993n,
    true,
    ["a", 'q"', "", null],
    [1, -2],
    { a: [1, "二"], b: null },
    new Date("2026-12-28T06:14:00.123Z"),
    new Uint8Array([0, 1, 255]),
    "2026-12-28",
  ];

  it("writes and reads every type as PGlite does", async () => {
    await same("delete from card");
    const insert = `insert into card values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      on conflict (id) do update set title = excluded.title returning *`;
    await same(insert, row);
    await same("select * from card where id = $1", [7]);
    await same("select * from card where id = $1", [7], {
      rowMode: "array",
      parsers: { [types.TIMESTAMPTZ]: (text: string) => `at ${text}` },
    });
    await same("select id, id as id, null as x from card where title = $1", [
      row[1],
    ]);
    await same("select * from card where tags = $1 and data @> $2", [
      row[5],
      { b: null },
    ]);
    await same("select count(*) from card where id in ($1, $2)", [7, "8"]);
    await same("select $1::text as a, $2::int as b", [undefined, null]);
    await same("select * from card where id = $1", [-1]);
  });

  it("counts what was written", async () => {
    await same("update card set n = n + $1", [1]);
    await same("insert into card (id) select $1 where false", [1]);
    await same("delete from card where id = $1", [-1]);
    await same("select 1");
  });

  it("fails as PGlite does, and goes on", async () => {
    await same("selec 1");
    await same("select * from nowhere where id = $1", [1]);
    await same("insert into card (id) values ($1)", [7]);
    await same("select $1::int", ["not a number"]);
    await same("select 1 / $1::int", [0]);
    // The ones above are known by now, and have failed under their names.
    await same("select 1 / $1::int as q", [1]);
    expect((await quick.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
  });

  it("keeps to the transaction it is in", async () => {
    for (const db of [plain, quick]) {
      await db.query("delete from card");
      await expect(
        db.transaction(async (tx) => {
          await tx.query("insert into card (id) values ($1)", [1]);
          await tx.query("insert into card (id) values ($1)", [1]);
        }),
      ).rejects.toMatchObject({ code: "23505" });
      const done = await db.transaction(async (tx) => {
        await tx.query("savepoint one");
        await tx
          .query("insert into card (id) values ($1), ($1)", [2])
          .catch(() => tx.query("rollback to savepoint one"));
        await tx.query("insert into card (id) values ($1)", [3]);
        return (await tx.query("select id from card")).rows;
      });
      expect(done).toEqual([{ id: 3 }]);
      let left: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        left = tx.rollback().then(() => tx.query("select 1"));
        await left.catch(() => {});
      });
      await expect(left).rejects.toThrow("Transaction is closed");
      expect((await db.query("select id from card")).rows).toEqual([{ id: 3 }]);
    }
  });

  it("runs one at a time, a transaction as a whole", async () => {
    const seen: string[] = [];
    await Promise.all([
      quick.transaction(async (tx) => {
        await tx.query("select 1");
        seen.push("in");
        await tx.query("select 1");
        seen.push("in");
      }),
      quick.query("select 1").then(() => seen.push("after")),
      quick.query("select 1").then(() => seen.push("after")),
    ]);
    expect(seen).toEqual(["in", "in", "after", "after"]);
  });

  it("sends a statement it knows in one message", async () => {
    const text = "select id from card where id = $1 or id = $2";
    const sent: number[] = [];
    for (let time = 0; time < 4; time++) {
      const before = quick.sent;
      await quick.query(text, [time, 3]);
      sent.push(quick.sent - before);
    }
    expect(sent).toEqual([2, 1, 1, 1]);
    const kept = await quick.query<{ n: string }>(
      "select name as n from pg_prepared_statements where statement = $1",
      [text],
    );
    expect(kept.rows).toHaveLength(1);
  });

  it("plans by the values each time, also after a first transaction that failed", async () => {
    const db = new QuickPGlite();
    try {
      await db
        .transaction(async (tx) => {
          await tx.query("select 1");
          throw new Error("taken back");
        })
        .catch(() => {});
      await db.query("select 1");
      const mode = await db.query("show plan_cache_mode");
      expect(mode.rows).toEqual([{ plan_cache_mode: "force_custom_plan" }]);
    } finally {
      await db.close();
    }
  });

  it("asks again for the types once a table has changed", async () => {
    const text = "select * from shape where a = $1";
    for (const db of [plain, quick]) {
      await db.query("create table shape (a int)");
      await db.query("insert into shape values (1)");
      for (let time = 0; time < 3; time++) await db.query(text, [1]);
      await db.query("alter table shape alter a type text, add b int");
      expect((await db.query(text, ["1"])).rows).toEqual([{ a: "1", b: null }]);
      await db.exec("alter table shape drop b");
      expect((await db.query(text, ["1"])).rows).toEqual([{ a: "1" }]);
    }
  });

  it("keeps no more than so many", async () => {
    for (let n = 0; n < 700; n++) {
      const text = `select ${n} as n`;
      await quick.query(text);
      await quick.query(text);
    }
    const { rows } = await quick.query<{ n: number }>(
      "select count(*)::int as n from pg_prepared_statements",
    );
    expect(rows[0]?.n).toBeGreaterThan(400);
    expect(rows[0]?.n).toBeLessThanOrEqual(500);
    expect((await quick.query("select 0 as n")).rows).toEqual([{ n: 0 }]);
  });
});
