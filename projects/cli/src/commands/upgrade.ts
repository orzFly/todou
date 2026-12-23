import { unlink } from "node:fs/promises";
import { resolveVersion } from "@todou/shared/version";
import { Command, Option } from "clipanion";
import { type CliContext, serverFetch } from "../api-command.ts";
import { loadCliConfig } from "../config.ts";
import { gitRemoteUrl, resolveContext } from "../context.ts";
import { discoverDirConfig, displayPath } from "../dir-config.ts";
import { CliError, reportError } from "../errors.ts";
import { inline, printableJson, writeText } from "../format.ts";
import { confirm } from "../prompt.ts";
import { buildNameTable, unknownServerError } from "../server-alias.ts";
import { currentInstall, type InstallForm } from "../upgrade/install-form.ts";
import {
  type From,
  type Plan,
  planUpgrade,
  type Step,
} from "../upgrade/plan.ts";
import {
  adoptMode,
  DownloadError,
  download,
  type Reserved,
  reserve,
  smokeVersion,
  swap,
  sweepAside,
  VerificationError,
} from "../upgrade/replace.ts";
import {
  GITHUB_REPO,
  type Probe,
  probeGithub,
  probeServer,
} from "../upgrade/sources.ts";

/** What `upgrade` reads about the running process; tests replace all of it. */
export type UpgradeSeam = {
  install?: InstallForm;
  currentVersion?: string;
  smoke?: (argv: string[]) => Promise<string>;
};

const FROM: readonly From[] = ["auto", "github", "server"];

/** The server to consult, and the directory config that chose it, if one did. */
type Consulted = {
  origin: string;
  dirConfig: {
    path: string;
    /** `path` as the user reads it. */
    shown: string;
    /** Nothing of the user's own names the server: `--yes` stops short of it. */
    only: boolean;
  } | null;
};

/** The server's address, and which file chose it when that was not the user. */
function named({ origin, dirConfig }: Consulted): string {
  if (dirConfig === null) return origin;
  return `${origin} (${choice(dirConfig)})`;
}

function choice(dirConfig: NonNullable<Consulted["dirConfig"]>): string {
  return `${dirConfig.only ? "named only" : "chosen"} by ${dirConfig.shown}`;
}

export class UpgradeCommand extends Command<CliContext> {
  static paths = [["upgrade"]];
  static usage = Command.Usage({
    description: "Replace this todou with a newer build",
    details:
      "Looks at the latest GitHub release and at the server's `/api/cli`, " +
      "and installs whichever is newer. A server build installs without a " +
      "question only when GitHub published the same version with the same " +
      "sha256; anything GitHub cannot vouch for asks first, and without a " +
      "terminal is declined unless `--yes` is given. A download that does " +
      "not hash to the expected sha256 is never installed.\n\n" +
      "`--yes` does not cover a server that only a directory config names: " +
      "whoever wrote the checkout chose it. Such a server's own builds are " +
      "passed over for GitHub's release; pass `--server` or set " +
      "`TODOU_SERVER` to name the server yourself. `default_server` and " +
      "every server with an entry in your config are covered.\n\n" +
      "The new build replaces the running file in one rename, after it has " +
      "answered `--version` with the version it claims. Installs this " +
      "cannot replace — a nix store path, a source checkout, a directory " +
      "you cannot write — are refused before anything is downloaded.",
    examples: [
      ["Upgrade", "$0 upgrade"],
      ["See what an upgrade would do", "$0 upgrade --check"],
      ["Only take GitHub releases", "$0 upgrade --from github"],
      [
        "Take a named server's build, non-interactively",
        "$0 upgrade --from server --server work --yes",
      ],
    ],
  });

  from = Option.String("--from", "auto", {
    description: "Where to look: auto (default), github or server",
  });
  serverFlag = Option.String("--server", {
    description: "Server origin or name whose /api/cli to consult",
  });
  check = Option.Boolean("--check", false, {
    description: "Report what an upgrade would do; download nothing",
  });
  yes = Option.Boolean("-y,--yes", false, {
    description:
      "Install a server build GitHub cannot vouch for without asking " +
      "(not from a server only a directory config names)",
  });
  force = Option.Boolean("--force", false, {
    description: "Reinstall the same version, or install an older one",
  });
  json = Option.Boolean("--json", false, {
    description: "Print the outcome as JSON",
  });

  private get seam(): UpgradeSeam {
    return this.context.upgrade ?? {};
  }

  /** The file the new build is written to; whatever holds it at exit is removed. */
  private reserved: Reserved | null = null;

  async execute(): Promise<number> {
    try {
      const from = this.from as From;
      if (!FROM.includes(from)) {
        throw new CliError(
          `--from takes auto, github or server, not "${this.from}"`,
        );
      }
      const install = this.seam.install ?? (await currentInstall());
      const current =
        this.seam.currentVersion ??
        this.cli.binaryVersion ??
        (await resolveVersion());

      if (!this.check) {
        if (install.kind === "refused") {
          throw new CliError(`cannot upgrade: ${install.reason}`, install.hint);
        }
        if (install.artifact === null) {
          throw new CliError(
            `no build of todou is published for ${install.platform}/${process.arch}`,
            "todou.cjs runs on any node>=20.12 — install that instead",
          );
        }
        // Before any network: a refusal costs nothing to report, and a
        // 100 MB download that cannot be installed is the worst way to learn it.
        await sweepAside(install.path);
        this.reserved = await reserve(install.path);
      }

      const consulted = from === "github" ? null : await this.consulted(from);
      const fetchImpl = this.context.fetchImpl ?? fetch;
      const [github, server] = await Promise.all([
        probeGithub(fetchImpl, GITHUB_REPO),
        consulted === null
          ? Promise.resolve(null)
          : probeServer(fetchImpl, consulted.origin),
      ]);

      if (install.kind === "refused" || install.artifact === null) {
        return this.report(current, install, github, consulted, server, null);
      }
      const plan = planUpgrade({
        current,
        artifact: install.artifact,
        from,
        force: this.force,
        github,
        server:
          consulted === null || server === null
            ? null
            : {
                origin: consulted.origin,
                probe: server,
                ...(this.yes && consulted.dirConfig?.only
                  ? {
                      barred:
                        "--yes does not cover a server only " +
                        `${consulted.dirConfig.shown} names — pass --server ` +
                        "<address> if you trust it",
                    }
                  : {}),
              },
      });
      if (this.check) {
        return this.report(current, install, github, consulted, server, plan);
      }

      if (plan.kind === "unavailable") {
        throw new CliError(
          "nothing to upgrade from:",
          plan.reasons.map((r) => `  ${inline(r)}`).join("\n"),
        );
      }
      for (const note of plan.notes) this.note(`note: ${note}`);
      if (plan.kind === "current") {
        this.done(
          { upgraded: false, version: current },
          `todou ${current} is up to date`,
        );
        return 0;
      }
      return await this.installSteps(plan.steps, install, current, consulted);
    } catch (error) {
      return reportError(error, this.context.stderr);
    } finally {
      await this.release();
    }
  }

  private async installSteps(
    steps: Step[],
    install: Extract<InstallForm, { kind: "binary" | "script" }>,
    current: string,
    consulted: Consulted | null,
  ): Promise<number> {
    const origin = consulted?.origin;
    // Read only where a server's step was declined, so there was a server.
    const untrusted = () =>
      `${inline(named(consulted as Consulted))} was not trusted`;
    let declined: Step | null = null;
    let failure: CliError | null = null;
    let failureNoted = false;
    for (const [i, step] of steps.entries()) {
      const where = step.source === "github" ? "GitHub" : (origin as string);
      if (
        step.trust !== null &&
        !(await this.trusts(step, consulted as Consulted))
      ) {
        declined = step;
        continue;
      }
      if (i > 0 && failure !== null) {
        this.note(`trying ${where} instead`);
      }
      // A failed attempt's bytes go with its file; every attempt starts clean.
      this.reserved ??= await reserve(install.path);
      const reserved = this.reserved;
      this.note(`downloading todou ${step.version} from ${step.url}`);
      try {
        await download(serverFetch(this.context), step, reserved.handle);
        await reserved.handle.close();
        await adoptMode(reserved.path, install.path, install.platform);
        const argv =
          install.kind === "script"
            ? [...install.runner, reserved.path, "--version"]
            : [reserved.path, "--version"];
        const said = await (this.seam.smoke ?? smokeVersion)(argv).catch(
          (error: unknown) => {
            throw new VerificationError(
              `the downloaded build does not start: ${String(error)}`,
            );
          },
        );
        if (said !== step.version) {
          throw new VerificationError(
            `the downloaded build reports ${said || "nothing"}, expected ${step.version} — not installed`,
          );
        }
        await swap(reserved.path, install.path, install.platform);
      } catch (error) {
        if (
          !(
            error instanceof DownloadError || error instanceof VerificationError
          )
        ) {
          throw error;
        }
        failure = error;
        await this.release();
        // The last failure is the command's own error; earlier ones are notes.
        if (i < steps.length - 1) {
          this.note(`error: ${error.message}`);
          failureNoted = true;
        } else {
          failureNoted = false;
        }
        continue;
      }
      const record = {
        upgraded: true,
        from: current,
        version: step.version,
        source: step.source === "github" ? "github" : origin,
        sha256: step.sha256,
        path: install.path,
      };
      this.done(
        record,
        `upgraded todou ${current} → ${step.version} (${install.path})`,
      );
      return 0;
    }
    if (failure !== null) {
      throw failureNoted
        ? new CliError(
            `nothing was installed: ${declined === null ? "every source failed" : untrusted()}`,
          )
        : failure;
    }
    throw new CliError(
      `not installing ${inline(`${declined?.version}`)}: ${untrusted()}`,
      `rerun with ${consulted?.dirConfig?.only ? "--server <address> --yes" : "--yes"} to trust it, or --from github for GitHub's release`,
    );
  }

  private async release(): Promise<void> {
    const reserved = this.reserved;
    this.reserved = null;
    if (reserved === null) return;
    await reserved.handle.close().catch(() => {});
    // After a successful swap the name is already gone; nothing to remove.
    await unlink(reserved.path).catch(() => {});
  }

  /** The prompt is the whole of the trust decision: nothing is remembered. */
  private async trusts(step: Step, consulted: Consulted): Promise<boolean> {
    const { origin, dirConfig } = consulted;
    const lines = [
      `${origin} offers todou ${step.version}, which GitHub cannot vouch for:`,
      `  ${step.trust}`,
      `  sha256 ${step.sha256}`,
      ...(dirConfig === null ? [] : [`  this server is ${choice(dirConfig)}`]),
    ];
    if (this.yes) {
      for (const line of lines) this.note(line);
      this.note("installing it anyway: --yes");
      return true;
    }
    if (!(this.context.stdin as { isTTY?: boolean }).isTTY) {
      for (const line of lines) this.note(line);
      this.note(
        `declined: no terminal to ask on (--yes accepts it${dirConfig?.only ? " only with --server" : ""})`,
      );
      return false;
    }
    for (const line of lines) this.note(line);
    return confirm(
      this.context.stdin,
      this.context.stderr,
      inline(`Install it from ${named(consulted)}?`),
    );
  }

  private async consulted(from: From): Promise<Consulted | null> {
    const env = this.context.env;
    const config = await loadCliConfig(env);
    const ctx = await resolveContext({
      flags: { server: this.serverFlag },
      env,
      config,
      remoteUrl: await gitRemoteUrl(this.context.cwd),
      dirConfig: await discoverDirConfig(this.context.cwd, env),
    });
    if (ctx.server === undefined) return null;
    const dirConfig =
      ctx.serverSource === "dir-config" && ctx.dirConfig !== null
        ? {
            path: ctx.dirConfig.path,
            shown: displayPath(ctx.dirConfig.path, this.context.cwd),
            only: ctx.serverOnlyInDirConfig,
          }
        : null;
    if (ctx.serverUnknownName) {
      // Only fatal when the server is the point; otherwise GitHub still answers.
      if (from === "server" || this.serverFlag !== undefined) {
        throw unknownServerError(ctx.server, buildNameTable(config));
      }
      this.note(
        `note: server "${ctx.server}"${dirConfig === null ? "" : ` (${choice(dirConfig)})`} is not configured — skipped`,
      );
      return null;
    }
    return { origin: ctx.server, dirConfig };
  }

  private report(
    current: string,
    install: InstallForm,
    github: Probe,
    consulted: Consulted | null,
    server: Probe | null,
    plan: Plan | null,
  ): number {
    const dirConfig = consulted?.dirConfig ?? null;
    const side = (probe: Probe | null) =>
      probe === null
        ? { version: null, reason: "not consulted" }
        : probe.ok
          ? { version: probe.offer.version }
          : { version: null, reason: probe.reason };
    const outcome =
      install.kind === "refused"
        ? `cannot upgrade: ${install.reason} (${install.hint})`
        : install.artifact === null
          ? `no build of todou is published for ${install.platform}/${process.arch}`
          : plan === null || plan.kind === "unavailable"
            ? "nothing to upgrade from"
            : plan.kind === "current"
              ? "up to date"
              : plan.steps
                  .map((s, i) => {
                    const verb = i === 0 ? "would install" : "otherwise";
                    if (s.source === "github" || consulted === null) {
                      return `${verb} ${s.version} from GitHub`;
                    }
                    if (s.trust === null) {
                      return `${verb} ${s.version} from ${consulted.origin}`;
                    }
                    const why = `${s.trust}${dirConfig?.only ? "; --yes does not accept it" : ""}`;
                    return `${verb} ${s.version} from ${named(consulted)} after asking (${why})`;
                  })
                  .join("; ");
    const record = {
      current,
      install:
        install.kind === "refused"
          ? { kind: "refused", reason: install.reason }
          : {
              kind: install.kind,
              path: install.path,
              artifact: install.artifact,
            },
      github: side(github),
      server:
        consulted === null
          ? null
          : {
              origin: consulted.origin,
              ...(dirConfig === null
                ? {}
                : {
                    dir_config: dirConfig.path,
                    only_dir_config: dirConfig.only,
                  }),
              ...side(server),
            },
      plan,
      outcome,
    };
    const show = (s: { version: string | null; reason?: string }) =>
      s.version ?? `- (${s.reason})`;
    this.done(record, () =>
      [
        `current  ${current}${install.kind === "refused" ? "" : `  ${install.path}`}`,
        `github   ${show(record.github)}`,
        ...(record.server === null
          ? []
          : [
              `server   ${show(record.server)}  ${named(consulted as Consulted)}`,
            ]),
        ...(plan !== null && plan.kind !== "unavailable"
          ? plan.notes.map((n) => `note     ${n}`)
          : []),
        ...(plan?.kind === "unavailable"
          ? plan.reasons.map((r) => `skipped  ${r}`)
          : []),
        `→ ${outcome}`,
      ]
        .map(inline)
        .join("\n"),
    );
    return 0;
  }

  private done(record: unknown, human: string | (() => string)): void {
    const text = this.json
      ? printableJson(record, 2)
      : typeof human === "string"
        ? human
        : human();
    writeText(this.context.stdout, text);
  }

  private note(line: string): void {
    // One line each, whatever a version or an address in it holds: the lines
    // above the question are what the user decides by.
    writeText(this.context.stderr, inline(line));
  }
}
