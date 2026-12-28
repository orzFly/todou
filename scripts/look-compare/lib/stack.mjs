/**
 * One seeded database behind a server for each build. The database is written
 * once, by a server that is then stopped, and copied, so both builds draw the
 * same rows down to their ids and times.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { seedingKit } from "./seeding.mjs";

/** `git describe`, as the footer writes it. */
const VERSION = /v\d+\.\d+\.\d+-\d+-g[0-9a-f]{7,}(?:-dirty)?/g;
/** The app reads it for words alone; addresses are made of the origin. */
const HOST = /\bwindow\.location\.host\b/g;

/**
 * A copy of a build whose footer says no version: two commits have two, of
 * two widths, and that moves everything beside it. Nor do its words name the
 * port it is served on, which is one for each build.
 */
function copyBuild(from, to) {
  if (!existsSync(join(from, "index.html"))) {
    throw new Error(`no build at ${from}`);
  }
  cpSync(from, to, { recursive: true });
  for (const name of readdirSync(join(to, "assets"))) {
    if (!name.endsWith(".js")) continue;
    const file = join(to, "assets", name);
    const text = readFileSync(file, "utf8");
    const same = text
      .replace(VERSION, "v0.0.0-compared")
      .replace(HOST, '"todou.example"');
    if (same !== text) writeFileSync(file, same);
  }
  return to;
}

/**
 * The short name a build gives each class, by its long one: orz's, and todou's
 * own, which a build older than T-1206 writes long.
 */
export function shortNames(build) {
  const map = (kit) => join(build, `.vite/${kit}-class-map.json`);
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  const own = map("todou");
  return { ...read(map("orz")), ...(existsSync(own) ? read(own) : {}) };
}

function configFor(dir, name, build) {
  const data = join(dir, name);
  mkdirSync(data, { recursive: true });
  const file = join(dir, `${name}.toml`);
  writeFileSync(
    file,
    [
      "[auth]",
      'mode = "single"',
      "[http]",
      ...(build ? [`static_dir = ${JSON.stringify(build)}`] : []),
      "[database]",
      `system = ${JSON.stringify(`pglite://${join(data, "db")}`)}`,
      "auto_migrate = true",
      "[database.projects]",
      'placement = "shared"',
      "[storage]",
      'backend = "fs"',
      `path = ${JSON.stringify(join(data, "files"))}`,
      "",
    ].join("\n"),
  );
  return file;
}

async function serve(root, config, adopt) {
  const child = spawn(
    process.execPath,
    [
      join(root, "projects/server/src/index.ts"),
      "serve",
      "--config",
      config,
      "--port",
      "0",
    ],
    {
      cwd: root,
      detached: true,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith("TODOU_")),
      ),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  adopt(child);
  let log = "";
  const url = await new Promise((done, fail) => {
    const listen = (chunk) => {
      log = (log + chunk).slice(-8_000);
      const port = /listening on :(\d+)/.exec(log)?.[1];
      if (port) done(`http://127.0.0.1:${port}`);
    };
    child.stdout.on("data", listen);
    child.stderr.on("data", listen);
    child.once("exit", (code) =>
      fail(new Error(`the server ended with ${code}\n${log}`)),
    );
  });
  const stop = async () => {
    const gone = once(child, "exit");
    process.kill(-child.pid, "SIGTERM");
    await gone;
  };
  return { url, stop };
}

/**
 * Seeds with every unit's `seed` in turn and serves the builds. Returns what
 * the seeds returned, by unit number, and a `{ url, shortNames }` per build.
 */
export async function startStack({ root, dir, builds, units, adopt }) {
  const seeding = await serve(root, configFor(dir, "seed"), adopt);
  const kit = await seedingKit(seeding.url);
  const seeded = {};
  for (const [number, unit] of units) {
    seeded[number] = (await unit.seed?.(kit, seeded)) ?? {};
  }
  const { cookie } = kit;
  await seeding.stop();
  const served = {};
  for (const [name, build] of Object.entries(builds)) {
    const copy = copyBuild(build, join(dir, `${name}-build`));
    const config = configFor(dir, name, copy);
    cpSync(join(dir, "seed"), join(dir, name), { recursive: true });
    const { url } = await serve(root, config, adopt);
    served[name] = { url, shortNames: shortNames(copy), cookie };
  }
  return { seeded, served };
}
