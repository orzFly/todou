import { readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MEMBER_ROLES,
  MemberRole,
  type ProjectUpdateInput,
  type TodouClient,
} from "@todou/shared";
import { Command, Option } from "clipanion";
import { parse as parseToml } from "smol-toml";
import { ApiCommand, type CliContext, ProjectCommand } from "../api-command.ts";
import {
  configPath,
  loadCliConfigSet,
  renderToml,
  saveCliConfig,
} from "../config.ts";
import { gitRemoteUrl, gitToplevel } from "../context.ts";
import {
  DIR_CONFIG_NAMES,
  discoverDirConfig,
  displayPath,
  realpathOr,
} from "../dir-config.ts";
import { CliError, reportError } from "../errors.ts";
import { inline, makePainter, plural, table, writeText } from "../format.ts";
import { shellArg } from "../shell-arg.ts";

async function statOrNull(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

async function readOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Where a directory config for `cwd` belongs: the repository root when
 * inside one — "link" binds the whole unit, and the discovery walk stops
 * at the root, so a file deeper down would cover only a corner of it —
 * and cwd itself otherwise. Resolved, because it is compared with the path
 * the walk answers, and the walk resolves (T-1221).
 */
async function linkTarget(cwd: string): Promise<string> {
  return realpathOr((await gitToplevel(cwd)) ?? cwd);
}

const [CONFIG_VARIANT, PLAIN_VARIANT] = DIR_CONFIG_NAMES;

/**
 * The file link writes inside `dir`: an existing config first — writing
 * the preferred name beside an existing .todou.toml would shadow it — then
 * the .config/ variant when that directory already exists.
 */
async function dirConfigFileIn(dir: string): Promise<string> {
  const preferred = join(dir, CONFIG_VARIANT);
  const plain = join(dir, PLAIN_VARIANT);
  if ((await statOrNull(preferred))?.isFile()) return preferred;
  if ((await statOrNull(plain))?.isFile()) return plain;
  return (await statOrNull(join(dir, ".config")))?.isDirectory()
    ? preferred
    : plain;
}

export class ProjectListCommand extends ApiCommand {
  static paths = [["project", "list"]];
  static usage = Command.Usage({ description: "List visible projects" });

  protected async run(client: TodouClient): Promise<void> {
    const projects = await client.listProjects();
    this.output(projects, () =>
      table(
        projects.map((p) => [p.slug, inline(p.name), inline(p.description)]),
      ),
    );
  }
}

export class ProjectMembersCommand extends ProjectCommand {
  static paths = [["project", "members"]];
  static usage = Command.Usage({
    description: "List a project's members, their names and their roles",
    details:
      "Where a login comes from. The `login` column is what `issue edit " +
      "-a/--assignee`, `issue list -a` and `issue watch --exclude-actor` " +
      "take — display names are not accepted there, and guessing one from " +
      "a name in the timeline is how an assignment ends up on nobody.\n\n" +
      "`--json` prints the raw array of member objects.",
    examples: [["Who can be assigned here", "$0 project members -p todou"]],
  });

  protected async run(client: TodouClient): Promise<void> {
    const members = await client.listMembers(this.requireProject());
    const paint = makePainter(this.context.stdout, this.context.env);
    this.output(members, () => {
      if (members.length === 0) return "no members";
      const rows = table(
        members.map((m) => [
          m.user.login,
          inline(m.user.display_name ?? ""),
          m.role,
        ]),
      );
      const count = `${members.length} ${plural(members.length, "member")}`;
      return `${rows}\n${paint("dim", count)}`;
    });
  }
}

export class ProjectMembersAddCommand extends ProjectCommand {
  static paths = [["project", "members", "add"]];
  static usage = Command.Usage({
    description: "Add someone to a project by their exact login",
    details:
      "The login has to be exact. There is no user directory and no search " +
      "— an unknown login comes back as `no such user` with no suggestion " +
      "of a near spelling, and only a project's admins may ask at all.\n\n" +
      "This adds; it never rewrites. Somebody already in the project comes " +
      "back as `already a member`, so a role change stays a separate, " +
      "deliberate act.\n\n" +
      "A machine login works too, and is the only way to put an agent you " +
      "do not own into a project. Its role may allow no more than its " +
      "owner's does here — a reader's agent cannot be a guest, which opens " +
      "issues — and it is refused when the owner has none.",
    examples: [
      [
        "Add a person as a reporter",
        "$0 project members add newcomer --role reporter -p todou",
      ],
    ],
  });

  login = Option.String();
  role = Option.String("--role", "reader", {
    description:
      "admin, writer, reporter, reader or guest (default: reader); a guest " +
      "sees only the issues it opened",
  });

  protected async run(client: TodouClient): Promise<void> {
    const role = MemberRole.safeParse(this.role);
    if (!role.success) {
      throw new CliError(
        `unknown role "${this.role}" — use one of ${MEMBER_ROLES.join(", ")}`,
      );
    }
    const member = await client.addMember(this.requireProject(), {
      login: this.login,
      role: role.data,
    });
    const paint = makePainter(this.context.stdout, this.context.env);
    this.output(
      member,
      () => `added ${member.user.login} as ${paint("bold", member.role)}`,
    );
  }
}

export class ProjectEditCommand extends ProjectCommand {
  static paths = [["project", "edit"]];
  static usage = Command.Usage({
    description: "Rename a project or change its description",
    details:
      "The slug positional is optional: without it the project comes from " +
      "-p/--project, TODOU_PROJECT, or this directory's link. --slug moves " +
      "the project to a new address; the old one keeps redirecting until " +
      "another project takes it over, but bindings on other machines are " +
      "worth updating with `todou project link`.",
  });

  slug = Option.String({ required: false });
  name = Option.String("--name", { description: "New display name" });
  description = Option.String("--description", {
    description: 'New description ("" clears it)',
  });
  newSlug = Option.String("--slug", {
    description: "New slug (the project's address in URLs and bindings)",
  });
  reclaim = Option.Boolean("--reclaim", false, {
    description: "Take a slug that still redirects to another project",
  });
  // No default: absent leaves the setting alone, `--no-require-title` turns it off.
  requireTitle = Option.Boolean("--require-title", {
    description: "Refuse new cards and renames that leave the title empty",
  });

  protected async run(client: TodouClient): Promise<void> {
    const slug = this.targetProject();

    const input: ProjectUpdateInput = {};
    if (this.name !== undefined) input.name = this.name;
    if (this.description !== undefined) input.description = this.description;
    if (this.newSlug !== undefined) input.slug = this.newSlug;
    if (this.reclaim) input.reclaim = true;
    if (this.requireTitle !== undefined)
      input.require_title = this.requireTitle;
    if (
      input.name === undefined &&
      input.description === undefined &&
      input.slug === undefined &&
      input.require_title === undefined
    ) {
      throw new CliError(
        "nothing to change",
        "pass --name, --description, --slug or --require-title",
      );
    }

    const project = await client.updateProject(slug, input).catch((error) => {
      if ((error as { code?: string }).code === "slug_reserved") {
        throw new CliError(
          inline((error as Error).message),
          "re-run with --reclaim to take it over — that project's existing " +
            "links, including attachment URLs in its old comments, will " +
            "point here afterwards",
        );
      }
      throw error;
    });
    this.output(project, () =>
      project.slug === slug
        ? `updated project ${project.slug} — ${inline(project.name)}`
        : `renamed ${slug} → ${project.slug}\n` +
          `"${slug}" keeps redirecting here; other machines bound to it ` +
          `still work — run \`todou project link ${shellArg(project.slug)}\` on each ` +
          "when convenient",
    );
  }

  /** The positional is as explicit as -p; only a contradiction is an error. */
  private targetProject(): string {
    if (this.slug === undefined) return this.requireProject();
    if (this.project !== undefined && this.project !== this.slug) {
      throw new CliError(
        `"${this.slug}" and -p/--project "${this.project}" name different projects`,
        "drop one of them — they must agree",
      );
    }
    return this.slug;
  }
}

export class ProjectLinkCommand extends ApiCommand {
  static paths = [["project", "link"]];
  static usage = Command.Usage({
    description: "Bind this repository or directory to a server/project",
    details:
      "With a usable git remote the binding lives in ~/.config/todou/config.toml. " +
      "Without one (or with --local) a directory config is written instead — " +
      ".config/todou.toml or .todou.toml at the repository root, or at the current " +
      "directory outside a repository. Commands discover it by walking upward, " +
      "stopping at repository roots, $HOME, and filesystem boundaries.",
  });

  slug = Option.String({ required: true });
  local = Option.Boolean("--local", false, {
    description: "Write a directory config even when a git remote exists",
  });
  global = Option.Boolean("--global", false, {
    description: "Write the remote-keyed user-config binding",
  });

  protected async run(client: TodouClient): Promise<void> {
    if (this.local && this.global) {
      throw new CliError("--local and --global contradict each other");
    }
    const remote = this.ctx.remoteUrl;
    const useLocal = this.local || (!this.global && !remote);
    if (!useLocal && !remote) {
      throw new CliError(
        "--global needs a git remote to key the binding",
        "run inside a repository with an origin (or single) remote, or drop --global",
      );
    }
    const server = this.ctx.server as string;
    // Fail on typos now rather than on the first bound command later. The
    // response also settles the spelling: linking by a retired slug should
    // write the one the project answers to today, not the one that was typed.
    const slug = (await client.getProject(this.slug)).slug;

    if (!useLocal) {
      const { own, files } = await loadCliConfigSet(this.context.env);
      // The binding is written to `config.toml` alone; with fragments in
      // play the merged view's bindings belong to several files at once.
      const previous = own.bindings.filter((b) => b.remote !== remote);
      own.bindings = [
        ...previous,
        { remote: remote as string, server, project: slug },
      ];
      await saveCliConfig(own, this.context.env);
      this.note(`linked ${remote} → ${server} · ${slug}`);
      // Concat-plus-later-wins means this file's binding outranks a
      // fragment's; say so, or a stale binding in a fragment reads as if
      // the link did not take.
      const fragment = [...files]
        .reverse()
        .find(
          (f) =>
            f.path !== configPath(this.context.env) &&
            Array.isArray(f.doc.bindings) &&
            (f.doc.bindings as Array<{ remote?: string }>).some(
              (b) => b.remote === remote,
            ),
        );
      if (fragment) {
        this.note(
          `note: ${fragment.path} also binds ${remote}; the new binding in ${configPath(this.context.env)} takes effect`,
        );
      }
      return;
    }

    const cwd = this.context.cwd;
    const file = await dirConfigFileIn(await linkTarget(cwd));
    // The server is written as the origin — a name is this machine's user
    // config, and this file may be committed and travel to a machine that
    // never defined it. Everything else in the file is kept, comments
    // included. A file that does not parse can only get here shadowed by a
    // nearer one, so nothing reads it today; it is replaced outright.
    let existing = await readOrUndefined(file);
    let prior: Record<string, unknown> = {};
    try {
      if (existing !== undefined) prior = parseToml(existing);
    } catch {
      existing = undefined;
    }
    await writeFile(
      file,
      renderToml(existing, {
        ...prior,
        server,
        project: slug,
      }),
    );
    this.note(`linked ${await displayPath(file, cwd)} → ${server} · ${slug}`);
    this.note(
      "note: this file is not auto-gitignored and carries the server origin — commit or ignore it deliberately",
    );
    // If the walk would not hand this very file back, "link succeeded but
    // commands go elsewhere" is undebuggable — say who wins instead.
    let winner: Awaited<ReturnType<typeof discoverDirConfig>> = null;
    try {
      winner = await discoverDirConfig(cwd, this.context.env);
    } catch {
      // A nearer, broken file shadows it; the next command names the path.
    }
    if (winner?.path !== file) {
      this.note(
        winner
          ? `note: ${await displayPath(winner.path, cwd)} is nearer and takes precedence here`
          : "note: this location is never searched, so the file has no effect here",
      );
    }
  }
}

/** Purely local: works logged-out, so it skips ApiCommand entirely. */
export class ProjectUnlinkCommand extends Command<CliContext> {
  static paths = [["project", "unlink"]];
  static usage = Command.Usage({
    description: "Remove this directory's server/project link",
    details:
      "Deletes the directory config at the repository root (or the current " +
      "directory outside one), falling back to the remote-keyed binding. " +
      "--local/--global restrict it to one side.",
  });

  local = Option.Boolean("--local", false, {
    description: "Remove only the directory config",
  });
  global = Option.Boolean("--global", false, {
    description: "Remove only the remote-keyed user-config binding",
  });

  async execute(): Promise<number | undefined> {
    try {
      return await this.unlink();
    } catch (error) {
      return reportError(error, this.context.stderr);
    }
  }

  private async unlink(): Promise<number> {
    if (this.local && this.global) {
      throw new CliError("--local and --global contradict each other");
    }
    const cwd = this.context.cwd;
    const target = await linkTarget(cwd);

    if (!this.global) {
      // Deleted by existence, never parsed — a broken file must stay
      // removable, because it blocks every context-resolving command.
      const files: string[] = [];
      for (const name of DIR_CONFIG_NAMES) {
        const path = join(target, name);
        if ((await statOrNull(path))?.isFile()) files.push(path);
      }
      const file = files[0];
      if (file !== undefined) {
        await unlink(file);
        writeText(
          this.context.stderr,
          `unlinked ${await displayPath(file, cwd)}`,
        );
        const rest = files[1];
        if (rest !== undefined) {
          writeText(
            this.context.stderr,
            `note: ${await displayPath(rest, cwd)} remains and takes effect now`,
          );
        }
        return 0;
      }
      // A file elsewhere governs this directory; removing the binding
      // would change nothing, so point at the file instead of deleting it
      // — reaching outside the target is more than one CLI call should do.
      const governing = await discoverDirConfig(cwd, this.context.env);
      if (governing !== null) {
        throw new CliError(
          `the directory config in effect here is ${await displayPath(governing.path, cwd)}`,
          "unlink only removes the one at the repository root (or cwd outside a repository) — delete that file directly if you mean it",
        );
      }
      if (this.local) {
        throw new CliError(`no directory config at ${target}`);
      }
    }
    const remote = await gitRemoteUrl(cwd);
    const checked = `checked ${CONFIG_VARIANT} and ${PLAIN_VARIANT} at ${target}, and the user-config bindings`;
    if (!remote) {
      throw new CliError(
        this.global ? "no usable git remote here" : "nothing to unlink here",
        this.global
          ? "run inside a repository with an origin (or single) remote"
          : checked,
      );
    }
    const { own, files } = await loadCliConfigSet(this.context.env);
    const remaining = own.bindings.filter((b) => b.remote !== remote);
    if (remaining.length === own.bindings.length) {
      // The binding may still exist — in a fragment this command must not
      // touch. "no binding for <remote>" would be a lie there; the file
      // that holds it is the fact the reader needs.
      const fragment = [...files]
        .reverse()
        .find(
          (f) =>
            f.path !== configPath(this.context.env) &&
            Array.isArray(f.doc.bindings) &&
            (f.doc.bindings as Array<{ remote?: string }>).some(
              (b) => b.remote === remote,
            ),
        );
      if (fragment) {
        throw new CliError(
          `binding for ${remote} comes from ${fragment.path}`,
          `delete it there — this command only writes ${configPath(this.context.env)}`,
        );
      }
      throw new CliError(
        `no binding for ${remote}`,
        this.global ? undefined : checked,
      );
    }
    own.bindings = remaining;
    await saveCliConfig(own, this.context.env);
    writeText(this.context.stderr, `unlinked ${remote}`);
    // Concat order put config.toml last, so removing its binding hands the
    // remote back to whatever a fragment still holds — say so. Judged on
    // the files themselves: `config` and `own` come from two separate zod
    // parses, so object identity between them never holds.
    const stillBound = files.some(
      (f) =>
        f.path !== configPath(this.context.env) &&
        Array.isArray(f.doc.bindings) &&
        (f.doc.bindings as Array<{ remote?: string }>).some(
          (b) => b.remote === remote,
        ),
    );
    if (stillBound) {
      writeText(
        this.context.stderr,
        `note: a binding for ${remote} remains in a config fragment and takes effect now`,
      );
    }
    return 0;
  }
}
