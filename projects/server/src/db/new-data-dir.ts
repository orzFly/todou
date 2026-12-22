import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { WorkerPgliteClient } from "./worker-client.ts";

/** The file PGlite itself goes by when it decides whether to run initdb. */
const MARKER = "PG_VERSION";

export function isInitialized(dataDir: string): boolean {
  return existsSync(join(dataDir, MARKER));
}

type Template = {
  dirs: string[];
  files: { path: string; mode: number; data: Buffer }[];
};

/** What initdb made for the first database this process created, ~40 MB. */
let template: Promise<Template> | null = null;

/**
 * Prepare an empty data directory, so that opening it costs what opening an
 * existing database does.
 *
 * PGlite runs initdb in a second, complete PGlite, which takes about 600 MB
 * and almost three seconds. Eight projects created at once would take that
 * eight times over (T-1031). So initdb runs once per process, and every later
 * database starts as a copy of what it made.
 */
export async function initDataDir(dataDir: string): Promise<void> {
  while (template) {
    let ready: Template;
    try {
      ready = await template;
    } catch {
      // That was somebody else's directory, and says nothing about this one.
      continue;
    }
    return writeTemplate(dataDir, ready);
  }
  const mine = runInitdb(dataDir).then(() => readTemplate(dataDir));
  template = mine;
  try {
    await mine;
  } catch (err) {
    template = null;
    throw err;
  }
}

/**
 * In a worker that ends afterwards. One that went on to host the database
 * would never collect what initdb leaves behind: an open database allocates
 * too little to set off a collection.
 */
async function runInitdb(dataDir: string): Promise<void> {
  const client = new WorkerPgliteClient(dataDir);
  try {
    await client.query("SELECT 1");
  } finally {
    await client.close();
  }
}

async function readTemplate(dataDir: string): Promise<Template> {
  const read: Template = { dirs: [], files: [] };
  const entries = await readdir(dataDir, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    const full = join(entry.parentPath, entry.name);
    const path = relative(dataDir, full);
    if (entry.isDirectory()) read.dirs.push(path);
    else {
      const { mode } = await stat(full);
      read.files.push({ path, mode, data: await readFile(full) });
    }
  }
  return read;
}

async function writeTemplate(dataDir: string, from: Template): Promise<void> {
  for (const dir of from.dirs) {
    await mkdir(join(dataDir, dir), { recursive: true });
  }
  // The marker goes last. A copy cut short is then still a directory without
  // a database, and the next attempt writes all of it again.
  const last = from.files.filter((file) => file.path === MARKER);
  const rest = from.files.filter((file) => file.path !== MARKER);
  for (const { path, mode, data } of [...rest, ...last]) {
    await writeFile(join(dataDir, path), data, { mode });
  }
}
