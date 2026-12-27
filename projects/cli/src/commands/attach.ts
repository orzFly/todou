import { openAsBlob } from "node:fs";
import { lstat, open, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import {
  type Attachment,
  type AttachmentReference,
  apiPath,
  type TodouClient,
} from "@todou/shared";
import { Command, Option } from "clipanion";
import { ProjectCommand } from "../api-command.ts";
import { CliError } from "../errors.ts";
import { formatBytes, inline, makePainter, table } from "../format.ts";
import { confirm } from "../prompt.ts";
import { windowsNameProblem } from "../server-paths.ts";
import { shellArg } from "../shell-arg.ts";
import { pipeWebStream } from "../web-stream-sink.ts";

// openAsBlob never fills in a type, and the server stores whatever it gets —
// without this, every upload lands as application/octet-stream and the web
// UI cannot offer inline previews.
const MIME_BY_EXTENSION: Record<string, string> = {
  ".avif": "image/avif",
  ".csv": "text/csv",
  ".diff": "text/x-diff",
  ".gif": "image/gif",
  ".htm": "text/html",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".mp4": "video/mp4",
  ".patch": "text/x-patch",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".zip": "application/zip",
};

export function mimeTypeFor(path: string): string {
  return (
    MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream"
  );
}

/** One file of an `attach` run: the name it had on disk, and what was stored. */
export type Uploaded = { local: string; stored: Attachment };

/**
 * How to show uploaded images as a comparison (T-767): the line itself for
 * exactly two, in the order they were given, else the shape of one. An agent
 * that has just uploaded a before and an after is the reader this is for,
 * and right now is when it is about to write the markdown.
 */
export function compareHint(images: Uploaded[]): string {
  const [first, second] = images;
  if (images.length === 2 && first !== undefined && second !== undefined) {
    const image = ({ local, stored }: Uploaded) =>
      `![${local
        .slice(0, local.length - extname(local).length)
        .replace(/[\\[\]]/g, "\\$&")}](${stored.url})`;
    return [
      "hint: to compare the two images, put them alone in one paragraph:",
      `      ${image(first)} -> ${image(second)}`,
    ].join("\n");
  }
  return "hint: to compare two images, put them alone in one paragraph: ![before](<url>) -> ![after](<url>)";
}

export class AttachCommand extends ProjectCommand {
  // `attach add` is what six of the sessions in the T-165 survey reached for
  // before finding the bare form; both spellings upload.
  static paths = [["attach"], ["attach", "add"]];
  static usage = Command.Usage({
    description: "Upload files as attachments on an issue",
    details:
      "`<number>` also accepts `<project>/<number>` or a full issue URL. " +
      "See `attach list` for what an issue already carries and " +
      "`attach download` for getting it back.",
  });

  number = Option.String({ required: true });
  files = Option.Rest({ required: 1 });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const uploaded: Uploaded[] = [];
    for (const path of this.files) {
      let blob: Blob;
      try {
        blob = await openAsBlob(path);
      } catch (cause) {
        throw new CliError(`cannot read ${path}: ${String(cause)}`);
      }
      const file = new File([blob], basename(path), {
        type: blob.type || mimeTypeFor(path),
      });
      const stored = await client.uploadAttachment(project, number, file);
      uploaded.push({ local: basename(path), stored });
      // Filenames are unique within a card, so the server may have appended
      // an id (T-269). Say so when it did: the markdown someone writes next
      // has to use the stored name, not the one on their disk.
      this.note(
        stored.filename === basename(path)
          ? `uploaded ${basename(path)}`
          : `uploaded ${basename(path)} as ${inline(stored.filename)}`,
      );
    }
    const stored = uploaded.map((u) => u.stored);
    this.output(stored, () =>
      // `#id` first, the shape `attach list` prints and `attach download`
      // addresses — an upload otherwise had no way to name what it made.
      stored.map((a) => `#${a.id} ${inline(a.filename)} → ${a.url}`).join("\n"),
    );
    // On stderr, beside the `uploaded` lines: stdout is what `$(…)`, a pipe
    // and `--json` read, and a hint in it would break all three.
    const images = uploaded.filter((u) =>
      u.stored.content_type.startsWith("image/"),
    );
    if (
      images.length >= 2 ||
      images.some((u) => /before|after/i.test(u.local))
    ) {
      const paint = makePainter(this.context.stderr, this.context.env);
      this.note(paint("dim", compareHint(images)));
    }
  }
}

export class AttachListCommand extends ProjectCommand {
  static paths = [["attach", "list"]];
  static usage = Command.Usage({
    description: "List the attachments on an issue",
    details:
      "The authoritative view of what an issue carries: the timeline only " +
      "records upload *events*, and a body only links what someone chose to " +
      "link. `--json` prints the raw array of attachment objects. The `#id` " +
      "column is what `attach download` addresses.",
    examples: [["List what is attached to issue 16", "$0 attach list 16"]],
  });

  number = Option.String({ required: true });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const attachments = await client.listAttachments(project, number);
    this.output(attachments, () =>
      attachments.length === 0
        ? "no attachments"
        : table(
            attachments.map((a) => [
              `#${a.id}`,
              inline(a.filename),
              formatBytes(a.size),
              a.url,
            ]),
          ),
    );
  }
}

/**
 * A digits-only argument is an id first and a filename second, so an
 * attachment literally named "42" stays reachable once no id matches.
 *
 * Names are matched with the server's own yardstick — NFC, case folded —
 * which is what `attachments_issue_filename_idx` enforces, so a name typed
 * in the wrong case still finds its file.
 */
function selectAttachment(list: Attachment[], key: string): Attachment {
  if (/^\d+$/.test(key)) {
    const byId = list.find((a) => a.id === Number(key));
    if (byId !== undefined) return byId;
  }
  const fold = (name: string) => name.normalize("NFC").toLowerCase();
  const named = list.filter((a) => fold(a.filename) === fold(key));
  const first = named[0];
  if (named.length === 1 && first !== undefined) return first;
  if (named.length > 1) {
    // Unreachable since T-269 made filenames unique within a card; kept as
    // the backstop for a server that predates the index, where guessing
    // would write the wrong bytes.
    throw new CliError(
      `${named.length} attachments are named "${key}":\n${table(
        named.map((a) => [`#${a.id}`, formatBytes(a.size), a.created_at]),
      )}`,
      "address the one you want by id",
    );
  }
  throw new CliError(
    `no attachment "${key}" on this issue`,
    list.length === 0
      ? "the issue has no attachments"
      : `attached: ${list.map((a) => `#${a.id} ${inline(a.filename)}`).join(", ")}`,
  );
}

export class AttachDeleteCommand extends ProjectCommand {
  static paths = [["attach", "delete"]];
  static usage = Command.Usage({
    description:
      "Delete an attachment (its uploader, or anyone's as a writer or admin)",
    details:
      "**Not reversible**: the stored file goes with it. Links to it in " +
      "issue bodies and comments stay and stop resolving, so the " +
      "confirmation lists every one of them in this project first; the " +
      "card's timeline records `attachment_deleted`.\n\n" +
      "`<id-or-name>` is an id from `attach list` or a filename, matched as " +
      "`attach download` matches it. Prompts unless `-y/--yes` is given, " +
      "and refuses to run unprompted off a TTY.",
    examples: [
      ["Delete a misattached file", "$0 attach delete 16 shot.png -y"],
    ],
  });

  number = Option.String({ required: true });
  target = Option.String({ required: true });
  yes = Option.Boolean("-y,--yes", false, {
    description: "Skip the confirmation prompt",
  });

  protected async run(client: TodouClient): Promise<number> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    const attachment = selectAttachment(
      await client.listAttachments(project, number),
      this.target,
    );
    const references = await client.listAttachmentReferences(
      project,
      attachment.id,
    );

    if (!this.yes) {
      if (!isTTY(this.context.stdin)) {
        throw new CliError(
          "refusing to delete without a confirmation",
          `pass -y/--yes: todou attach delete ${shellArg(this.number)} ${shellArg(this.target)} -y`,
        );
      }
      const linked =
        references.length === 0
          ? ""
          : ` Still linked from ${references.map(referenceLabel).join(", ")}.`;
      const ok = await confirm(
        this.context.stdin,
        this.context.stderr,
        `Delete #${attachment.id} ${inline(attachment.filename)} ` +
          `(${formatBytes(attachment.size)})?${linked}`,
      );
      if (!ok) {
        this.note("cancelled");
        return 1;
      }
    }

    await client.deleteAttachment(project, attachment.id);
    this.output({ ...attachment, deleted: true, references }, () =>
      [
        `deleted #${attachment.id} ${inline(attachment.filename)}`,
        ...(references.length === 0
          ? []
          : [`still linked from ${references.map(referenceLabel).join(", ")}`]),
      ].join("\n"),
    );
    return 0;
  }
}

function referenceLabel(ref: AttachmentReference): string {
  return ref.comment_id === null
    ? `${ref.issue_ref} (body)`
    : `${ref.issue_ref}#comment-${ref.comment_id}`;
}

function isTTY(stream: unknown): boolean {
  return Boolean((stream as { isTTY?: boolean })?.isTTY);
}

export class AttachDownloadCommand extends ProjectCommand {
  static paths = [["attach", "download"]];
  static usage = Command.Usage({
    description: "Download an attachment, reusing the stored login",
    details:
      "Authenticates the same way every other command does, so there is " +
      "never a reason to read a token out of the config file and hand-write " +
      "a request. Permissions are the server's usual ones: whoever can read " +
      "the issue can download its files.\n\n" +
      "`<id-or-name>` is an id from `attach list` or a filename; filenames " +
      "are unique within an issue, so a name is never ambiguous, and the " +
      "match ignores case. Without `-o` the file lands in the current " +
      "directory under its own name and an existing file is never " +
      "overwritten. `-o <dir>` writes " +
      "into that directory under the same rule, `-o <file>` writes exactly " +
      "there and may overwrite, and `-o -` streams the bytes to stdout.",
    examples: [
      ["Download by id", "$0 attach download 16 42"],
      [
        "Download by name into a directory",
        "$0 attach download 16 shot.png -o ./downloads",
      ],
      [
        "Pipe an attachment onward",
        "$0 attach download 16 shot.png -o - | wc -c",
      ],
    ],
  });

  number = Option.String({ required: true });
  target = Option.String({ required: true });
  destination = Option.String("-o,--output", {
    description: "Destination file, directory, or - for stdout",
  });

  protected async run(client: TodouClient): Promise<void> {
    const { project, number } = await this.resolveIssueRef(client, this.number);
    if (this.destination === "-" && this.json) {
      throw new CliError(
        "-o - and --json both want stdout",
        "drop one — the bytes and the metadata cannot share the stream",
      );
    }

    const attachment = selectAttachment(
      await client.listAttachments(project, number),
      this.target,
    );
    const save =
      this.destination === "-" ? null : await this.pathFor(attachment);

    const res = await client.requestRaw(
      "GET",
      apiPath`/projects/${project}/attachments/${attachment.id}/download`,
    );
    const summary = `#${attachment.id} ${inline(attachment.filename)} (${formatBytes(attachment.size)})`;

    if (save === null) {
      if (res.body !== null) await pipeWebStream(res.body, this.context.stdout);
      this.note(summary);
      return;
    }
    const { path, derived } = save;
    const file = await open(path, derived ? "wx" : "w").catch((error) => {
      if (derived && error.code === "EEXIST") throw occupied(path);
      throw error;
    });
    try {
      if (res.body !== null) await pipeWebStream(res.body, file);
    } finally {
      await file.close();
    }
    this.output(
      { ...attachment, saved_to: path },
      () => `${summary} → ${inline(path)}`,
    );
  }

  /** `derived`: the name is the server's, not one the user typed. */
  private async pathFor(
    attachment: Attachment,
  ): Promise<{ path: string; derived: boolean }> {
    const { destination } = this;
    const given =
      destination === undefined
        ? this.context.cwd
        : resolve(this.context.cwd, destination);
    if (
      destination !== undefined &&
      !(await stat(given).catch(() => null))?.isDirectory()
    ) {
      // A path the user typed is a target they chose, so it may be
      // overwritten; only the paths we derived for them are protected.
      return { path: given, derived: false };
    }
    // basename() over a name the server already sanitized: one stale server
    // must not be enough to write outside the directory the user picked.
    const filename = basename(attachment.filename);
    const problem =
      process.platform === "win32" ? windowsNameProblem(filename) : null;
    if (problem !== null) {
      throw new CliError(
        `cannot save as ${inline(filename)}: ${problem}`,
        "pass -o <path> to name the file yourself",
      );
    }
    const path = join(given, filename);
    // lstat, because a link to nowhere holds the name too, and writing
    // through it creates a file wherever it points.
    if ((await lstat(path).catch(() => null)) !== null) throw occupied(path);
    return { path, derived: true };
  }
}

function occupied(path: string): CliError {
  return new CliError(
    `${inline(path)} already exists`,
    "pass -o <path> to write somewhere else",
  );
}
