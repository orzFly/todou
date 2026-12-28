import {
  PGlite,
  protocol,
  type QueryOptions,
  type Results,
  type Transaction,
} from "@electric-sql/pglite";
import { spentInDatabase } from "../load.ts";

type Messages = Awaited<ReturnType<PGlite["execProtocolStream"]>>;
type Field = { name: string; dataTypeID: number };

/** What is known of a statement that has been run before. */
type Known = {
  /** The types PostgreSQL gave its parameters. */
  types: number[];
  fields: Field[];
  /** Its name in the database, once it has been kept there. */
  name?: string;
};

/**
 * How many statements are known at a time. A list of ids makes a statement of
 * its own for each length it has, so there is no end to them.
 */
const KNOWN_MAX = 500;

/** Kept in the database, a statement takes memory by its length. */
const KEPT_LENGTH_MAX = 10_000;

/** What may change the types of a statement that is known. */
const CHANGES_TYPES = /^\s*(create|alter|drop|do|truncate)\b/i;

const { serialize } = protocol;

function joined(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/**
 * PGlite with a shorter way through `query` (T-1174).
 *
 * PGlite takes a statement to its PostgreSQL in six messages, one at a time,
 * and has it parsed again each time it is run. The server runs a dozen small
 * statements for a request, each of which was mostly that: 0.9 ms to read one
 * account by its id, where the reading takes 0.1. Here a statement is sent in
 * one piece, and one that comes again is kept in the database under a name.
 *
 * It is planned anew every time all the same (`plan_cache_mode`), by the
 * values it is run with. A plan made for no values in particular is made once
 * and kept, right or wrong, and one wrong plan has stopped the site (T-1172).
 */
export class QuickPGlite extends PGlite {
  /** The least recently used first. */
  #known = new Map<string, Known>();
  #names = 0;
  /** Statements to be dropped with the next one that is sent. */
  #dropped: string[] = [];
  #planning = false;

  override async query<T>(
    text: string,
    params?: unknown[],
    options?: QueryOptions,
  ): Promise<Results<T>> {
    if (!isPlain(options)) return super.query<T>(text, params, options);
    await this._checkReady();
    return this._runExclusiveTransaction(() =>
      this.#run<T>(text, params, options),
    );
  }

  override transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
    return super.transaction((tx) => {
      const { query } = tx;
      tx.query = <R>(
        text: string,
        params?: unknown[],
        options?: QueryOptions,
      ) =>
        isPlain(options) && !tx.closed
          ? this.#run<R>(text, params, options)
          : query<R>(text, params, options);
      return run(tx);
    });
  }

  override async exec(
    text: string,
    options?: QueryOptions,
  ): Promise<Results[]> {
    try {
      return await super.exec(text, options);
    } finally {
      this.#forgetAll();
    }
  }

  #run<T>(
    text: string,
    params: unknown[] = [],
    options?: QueryOptions,
  ): Promise<Results<T>> {
    return this._runExclusiveQuery(async () => {
      const began = performance.now();
      try {
        return await this.#runNow<T>(text, params, options);
      } finally {
        spentInDatabase(performance.now() - began);
      }
    });
  }

  async #runNow<T>(
    text: string,
    params: unknown[],
    options?: QueryOptions,
  ): Promise<Results<T>> {
    // Set in a transaction it would go with it, if that is taken back.
    if (!this.#planning && !this.isInTransaction()) {
      await this.#send([
        serialize.query("set plan_cache_mode = force_custom_plan"),
      ]);
      this.#planning = true;
    }
    const known = this.#known.get(text);
    const results =
      known === undefined
        ? await this.#first(text, params)
        : await this.#again(text, known, params);
    if (CHANGES_TYPES.test(text)) this.#forgetAll();
    if (!this.isInTransaction()) await this.syncToFs();
    return read<T>(results.messages, results.fields, this.parsers, options);
  }

  /** Asks for the types first, since the values are written out by them. */
  async #first(text: string, params: unknown[]) {
    let types: number[];
    try {
      const described = await this.#send([
        serialize.parse({ text }),
        serialize.describe({ type: "S" }),
      ]);
      types = [];
      for (const message of described) {
        if (message.name === "parameterDescription") {
          types = (message as unknown as { dataTypeIDs: number[] }).dataTypeIDs;
        }
      }
    } catch (error) {
      await this.#send([serialize.sync()]);
      throw error;
    }
    const messages = await this.#send([
      serialize.bind({ values: this.#written(params, types) }),
      serialize.describe({ type: "P" }),
      serialize.execute({}),
      serialize.sync(),
    ]);
    const fields = fieldsOf(messages);
    this.#remember(text, { types, fields });
    return { messages, fields };
  }

  async #again(text: string, known: Known, params: unknown[]) {
    const { types } = known;
    const values = this.#written(params, types);
    this.#known.delete(text);
    const parts = this.#dropped
      .splice(0)
      .map((name) => serialize.close({ type: "S", name }));
    let { name } = known;
    const kept = name !== undefined;
    if (!kept) {
      if (text.length <= KEPT_LENGTH_MAX) name = `q${this.#names++}`;
      parts.push(serialize.parse({ name, text, types }));
    }
    parts.push(
      serialize.bind({ statement: name, values }),
      ...(kept ? [] : [serialize.describe({ type: "P" })]),
      serialize.execute({}),
      serialize.sync(),
    );
    try {
      const messages = await this.#send(parts);
      const fields = kept ? known.fields : fieldsOf(messages);
      this.#remember(text, { types, fields, name });
      return { messages, fields };
    } catch (error) {
      // Whether it was kept before it failed is not known. Dropping one that
      // is not there is no error.
      if (name !== undefined) this.#dropped.push(name);
      throw error;
    }
  }

  #send(parts: Uint8Array[]): Promise<Messages> {
    return this.execProtocolStream(joined(parts), { syncToFs: false });
  }

  #written(params: unknown[], types: number[]): (string | null)[] {
    return params.map((param, i) => {
      if (param === null || param === undefined) return null;
      const write = this.serializers[types[i] as number];
      return write ? write(param) : String(param);
    });
  }

  #remember(text: string, known: Known): void {
    this.#known.set(text, known);
    if (this.#known.size <= KNOWN_MAX) return;
    const [oldest] = this.#known;
    if (oldest === undefined) return;
    this.#known.delete(oldest[0]);
    if (oldest[1].name !== undefined) this.#dropped.push(oldest[1].name);
  }

  #forgetAll(): void {
    for (const { name } of this.#known.values()) {
      if (name !== undefined) this.#dropped.push(name);
    }
    this.#known.clear();
  }
}

/** Whether there is nothing in the options that only PGlite itself can do. */
function isPlain(options: QueryOptions | undefined): boolean {
  return (
    options === undefined ||
    Object.keys(options).every((key) => key === "rowMode" || key === "parsers")
  );
}

function fieldsOf(messages: Messages): Field[] {
  for (const message of messages) {
    if (message.name === "rowDescription") {
      return (message as unknown as { fields: Field[] }).fields.map(
        ({ name, dataTypeID }) => ({ name, dataTypeID }),
      );
    }
  }
  return [];
}

function read<T>(
  messages: Messages,
  fields: Field[],
  parsers: PGlite["parsers"],
  options: QueryOptions | undefined,
): Results<T> {
  const parse = fields.map(
    ({ dataTypeID }) =>
      options?.parsers?.[dataTypeID] ?? parsers[dataTypeID] ?? undefined,
  );
  const rows: unknown[] = [];
  let affectedRows = 0;
  for (const message of messages) {
    if (message.name === "dataRow") {
      const cells = (
        message as unknown as { fields: (string | null)[] }
      ).fields.map((cell, i) => {
        const convert = parse[i];
        return cell === null || convert === undefined
          ? cell
          : convert(cell, fields[i]?.dataTypeID);
      });
      rows.push(
        options?.rowMode === "array"
          ? cells
          : Object.fromEntries(cells.map((cell, i) => [fields[i]?.name, cell])),
      );
    } else if (message.name === "commandComplete") {
      affectedRows = countOf((message as unknown as { text: string }).text);
    }
  }
  return { rows: rows as T[], fields, affectedRows };
}

/** As PGlite counts: what was written, and nothing for what was read. */
function countOf(tag: string): number {
  const written = /^(?:INSERT \d+|UPDATE|DELETE|MERGE|COPY) (\d+)$/.exec(tag);
  return written === null ? 0 : Number(written[1]);
}
