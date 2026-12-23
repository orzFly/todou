import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import {
  ACT_AS_HEADER,
  AGENT_CONTEXT_HEADER,
  formatCliAuthCode,
  type Me,
  TodouClient,
  TodouError,
} from "@todou/shared";
import { Command, Option } from "clipanion";
import { type CliContext, serverFetch } from "../api-command.ts";
import { systemClock } from "../clock.ts";
import {
  type CliConfig,
  configPath,
  loadCliConfigSet,
  normalizeServer,
  saveCliConfig,
  tildePath,
} from "../config.ts";
import { CliError, reportError } from "../errors.ts";
import { writeText } from "../format.ts";
import { detectAgentContext } from "../harness/index.ts";
import {
  openBrowser,
  POST_DELIVERY_PARAM,
  pollForApproval,
  promptHidden,
  waitForCallback,
} from "../login-flow.ts";
import { fetchWebOrigin } from "../resolve.ts";
import {
  buildAliasTable,
  buildNameTable,
  resolveServerInput,
  unknownServerError,
} from "../server-alias.ts";

/**
 * The server `default_server` stands for, or undefined when there is none.
 * A value that resolves to no server, or to two, comes back as written: by
 * the time this is asked a token has been issued, and failing over somebody's
 * default would lose it.
 */
function defaultServer(config: CliConfig): string | undefined {
  const written = config.default_server;
  if (!written) return undefined;
  try {
    const resolved = resolveServerInput(written, {
      names: buildNameTable(config),
      aliases: buildAliasTable(config),
    });
    return normalizeServer(resolved.server);
  } catch {
    return written;
  }
}

/** A token and the account the server says it belongs to. */
type Verified = { token: string; me: Me };

export class LoginCommand extends Command<CliContext> {
  static paths = [["login"]];
  static usage = Command.Usage({
    description: "Log in to a todou server and store a token",
    details:
      "Opens the browser to authorize the CLI; the token lands in ~/.config/todou/config.toml. Use --no-browser when the browser is on another machine: the CLI prints a one-time code and waits for you to authorize it there. Use --manual to paste a token instead. The first server logged in to becomes the default, which commands use where no directory config or git binding names a server; a later login leaves it as it is, and default_server in config.toml changes it.",
    examples: [
      [
        "Authorize this machine in a browser",
        "todou login https://todou.example",
      ],
      [
        "Store a separate token for an agent to pick up",
        "todou login https://todou.example --profile claude-code",
      ],
      [
        "Let a profile act as one of your agents with your default token",
        "todou login https://todou.example --profile harness --act-as claude-agent",
      ],
    ],
  });

  server = Option.String({ required: false });
  profile = Option.String("--profile", {
    description: "Store the token under this profile name instead of default",
  });
  manual = Option.Boolean("--manual", false, {
    description: "Paste a token instead of using the browser",
  });
  noBrowser = Option.Boolean("--no-browser", false, {
    description:
      "Authorize from a browser on any other machine (no local callback)",
  });
  actAs = Option.String("--act-as", {
    description:
      "Make --profile act as this agent with the default token; issues no token",
  });

  async execute(): Promise<number | undefined> {
    try {
      const env = this.context.env;
      // Judged on the merged view, written to `config.toml` alone: a
      // fragment's profiles must not be flattened into the write target.
      const { config, own } = await loadCliConfigSet(env);
      const names = buildNameTable(config);
      const aliases = buildAliasTable(config);
      const given = this.server ?? config.default_server;
      if (!given) {
        throw new CliError(
          "no server given",
          "usage: todou login <origin>, e.g. todou login https://todou.example",
        );
      }
      // A token belongs on the entry the CLI will actually use. The address
      // a person logs in at may be an alias of it (T-311) — the public
      // hostname, say, while requests go to the proxy — or a name (T-366).
      // A name or alias resolves onto a key that is a URL by construction
      // or not at all; an input that resolved by neither route must still
      // be a URL, and the entry it lands on must be one too — a key that
      // is not a URL cannot hold a reachable origin.
      const resolved = resolveServerInput(given, { names, aliases });
      if (resolved.viaName === undefined && resolved.from === undefined) {
        if (!/^https?:\/\//.test(resolved.server)) {
          throw unknownServerError(given, names);
        }
      }
      const origin = normalizeServer(resolved.server);
      if (!/^https?:\/\//.test(origin)) {
        throw new CliError(`server must be an http(s) origin, got "${origin}"`);
      }
      if (this.profile === "default") {
        throw new CliError(
          '"default" is reserved for the default token',
          "omit --profile to store the default token",
        );
      }
      if (this.actAs !== undefined) {
        return await this.storeActAs(origin, config, own);
      }

      const anon = new TodouClient({
        baseUrl: origin,
        fetch: serverFetch(this.context),
      });
      /**
       * The pages below are opened by a person, whose browser need not be
       * able to reach the address the CLI talks to — that is the whole point
       * of --no-browser (T-295). Started here rather than at each print site
       * so the device flow's create call covers it, and after the checks
       * above so a rejected argument leaves no request behind.
       *
       * Bounded, unlike the other caller of `fetchWebOrigin`, which runs
       * after a request has already failed and so knows the server answers.
       * Here it is the command's first contact, and on two of the three paths
       * nothing was sent before it at all: a server that accepts the
       * connection and then goes quiet would hold back the link, and the
       * browser, with the flow's own 300s deadline not yet started. Five
       * seconds is far above this hop's real RTT.
       */
      const clock = this.context.clock ?? systemClock;
      const bound = new AbortController();
      const webOrigin = Promise.race([
        fetchWebOrigin(anon, origin),
        clock.sleep(5000, bound.signal).then(() => origin),
      ]);
      // Whichever won: an uncancelled timer keeps the process alive for the
      // rest of its five seconds after the command has printed its result.
      void webOrigin.finally(() => bound.abort());

      const { token, me } = this.manual
        ? await this.verified(origin, await this.manualToken(webOrigin))
        : this.noBrowser
          ? await this.verified(origin, await this.deviceToken(anon, webOrigin))
          : await this.browserToken(origin, webOrigin);

      // Read again: a browser approval takes minutes, and writing back what
      // was read before it would undo whatever was stored in the meantime.
      const latest = await loadCliConfigSet(env);
      const entry = latest.own.servers[origin] ?? { tokens: {} };
      if (this.profile) {
        entry.tokens = { ...entry.tokens, [this.profile]: token };
      } else {
        entry.token = token;
      }
      latest.own.servers[origin] = entry;
      // Only ever filled in, never replaced: logging in for one directory's
      // server says nothing about where every other directory's commands go.
      // Judged on the merged view, so a fragment's default counts.
      const current = defaultServer(latest.config);
      if (current === undefined) latest.own.default_server = origin;
      await saveCliConfig(latest.own, env);
      writeText(
        this.context.stderr,
        `logged in to ${origin} as ${me.login}${
          this.profile ? ` (profile "${this.profile}")` : ""
        }${
          current === undefined
            ? "; it is now the default server"
            : current === origin
              ? ""
              : `; the default server is still ${current}`
        }`,
      );
      if (current !== undefined && current !== origin) {
        // The place is spelled out because TOML reads a key added at the end
        // of the file as part of the last section, where nothing looks it up.
        writeText(
          this.context.stderr,
          `note: to change the default, set default_server in ${tildePath(configPath(env), env)}, above the first [section]`,
        );
      }
      // A fragment holding the default token for this server keeps doing so
      // in the file, but stops being what a command uses — worth one line
      // so nobody wonders which of the two is live. Sought in the
      // fragments themselves: the merged view's token is whichever file
      // won, which says nothing about what the others still hold.
      if (this.profile === undefined) {
        const fragment = [...latest.files]
          .reverse()
          .find(
            (f) =>
              f.path !== configPath(env) &&
              (
                f.doc.servers as Record<string, { token?: string }> | undefined
              )?.[origin]?.token !== undefined,
          );
        if (fragment) {
          writeText(
            this.context.stderr,
            `note: ${fragment.path} also stores a default token for ${origin}; ${tildePath(configPath(env), env)} wins from now on`,
          );
        }
      }
      return 0;
    } catch (error) {
      return reportError(error, this.context.stderr, this.server);
    }
  }

  /**
   * `--profile <name> --act-as <login>`: nothing is issued. The profile
   * borrows the default token, which the server must accept for this agent
   * before the profile is written.
   */
  private async storeActAs(
    origin: string,
    config: CliConfig,
    own: CliConfig,
  ): Promise<number> {
    if (this.manual || this.noBrowser) {
      throw new CliError(
        "--act-as cannot be combined with --manual or --no-browser",
        "--act-as issues no token, so there is nothing to authorize",
      );
    }
    const profile = this.profile;
    if (profile === undefined) {
      throw new CliError(
        "--act-as needs --profile",
        "the default token cannot act as an agent; name a profile for it",
      );
    }
    const token = config.servers[origin]?.token;
    if (!token) {
      throw new CliError(
        `no default token stored for ${origin}`,
        `run \`todou login ${origin}\` first`,
      );
    }
    const agentContext = await detectAgentContext(this.context.env);
    const me = await new TodouClient({
      baseUrl: origin,
      token,
      headers: {
        ...(agentContext
          ? { [AGENT_CONTEXT_HEADER]: JSON.stringify(agentContext) }
          : {}),
        [ACT_AS_HEADER]: this.actAs as string,
      },
      fetch: serverFetch(this.context),
    }).me();
    // A server that predates act-as ignores the header and answers as the
    // token's owner; storing that would make every later write the human's.
    // The server trims the header before resolving it, so compare likewise.
    if (me.login !== (this.actAs as string).trim()) {
      throw new CliError(
        `${origin} answered as ${me.login}, not ${this.actAs}; nothing was saved`,
        "acting as an agent needs a todou server at 0.6.8 or later",
      );
    }

    const entry = own.servers[origin] ?? { tokens: {} };
    entry.tokens = { ...entry.tokens, [profile]: { act_as: me.login } };
    own.servers[origin] = entry;
    await saveCliConfig(own, this.context.env);
    writeText(
      this.context.stderr,
      `logged in to ${origin} as ${me.login} (profile "${profile}", acting as ${me.login} with the default token)`,
    );
    return 0;
  }

  /** The token's name in the browser and in token lists afterwards. */
  private tokenName(): string {
    const name = `cli @ ${hostname()}${
      this.profile ? ` (${this.profile})` : ""
    }`;
    return name.slice(0, 100);
  }

  private timeoutMs(): number {
    return Number(this.context.env.TODOU_LOGIN_TIMEOUT_MS ?? "") || 300_000;
  }

  /** Checked before it is stored, so a mis-paste fails loudly, not later. */
  private async verified(origin: string, token: string): Promise<Verified> {
    const agentContext = await detectAgentContext(this.context.env);
    const client = new TodouClient({
      baseUrl: origin,
      token,
      headers: agentContext
        ? { [AGENT_CONTEXT_HEADER]: JSON.stringify(agentContext) }
        : undefined,
      fetch: serverFetch(this.context),
    });
    return { token, me: await client.me() };
  }

  private async browserToken(
    origin: string,
    webOrigin: Promise<string>,
  ): Promise<Verified> {
    const state = randomBytes(16).toString("hex");
    const base = await webOrigin;
    let opened: ReturnType<typeof openBrowser> | undefined;
    try {
      return await waitForCallback({
        state,
        timeoutMs: this.timeoutMs(),
        onListening: (port) => {
          const url = new URL(`${base}/cli-auth`);
          url.searchParams.set("port", String(port));
          url.searchParams.set("state", state);
          url.searchParams.set("name", this.tokenName());
          url.searchParams.set(...POST_DELIVERY_PARAM);
          writeText(
            this.context.stderr,
            `Authorize the CLI in your browser:\n  ${url}`,
          );
          if (this.context.openBrowser) {
            this.context.openBrowser(url.toString());
          } else {
            opened = openBrowser(
              url.toString(),
              process.platform,
              this.context.env,
              (line) => writeText(this.context.stderr, line),
            );
          }
          writeText(
            this.context.stderr,
            "Waiting for the browser… (Ctrl-C aborts; --manual pastes a token)",
          );
        },
        accept: async (fields) => {
          const token = fields.get("token");
          // No token has other characters, and a header cannot carry them.
          if (!token || !/^[\x21-\x7e]+$/.test(token)) return undefined;
          try {
            return await this.verified(origin, token);
          } catch (error) {
            if (!(error instanceof TodouError && error.status === 401)) {
              throw error;
            }
            writeText(
              this.context.stderr,
              `${origin} does not know the token that was delivered; still waiting for the browser…`,
            );
            return undefined;
          }
        },
      });
    } finally {
      await opened?.close();
    }
  }

  /**
   * Nothing listens locally here: the browser talks only to the server, so
   * it may live on another machine entirely. The code printed below is what
   * ties the page the user opens to this terminal — it is shown on both
   * ends precisely so they can be compared before authorizing.
   */
  private async deviceToken(
    client: TodouClient,
    webOrigin: Promise<string>,
  ): Promise<string> {
    let request: Awaited<ReturnType<typeof client.createCliAuthRequest>>;
    try {
      request = await client.createCliAuthRequest({ name: this.tokenName() });
    } catch (error) {
      if (
        error instanceof TodouError &&
        (error.status === 404 || error.status === 405)
      ) {
        throw new CliError(
          "this server does not support --no-browser login",
          "upgrade the server, or paste a token with --manual",
        );
      }
      throw error;
    }

    const code = formatCliAuthCode(request.code);
    const url = new URL(`${await webOrigin}/cli-auth`);
    url.searchParams.set("code", code);
    writeText(
      this.context.stderr,
      `First, copy your one-time code: ${code}\n` +
        `Then open this page on any machine and authorize:\n  ${url}\n` +
        "Waiting for approval… (Ctrl-C aborts; --manual pastes a token instead)",
    );

    return pollForApproval({
      client,
      requestId: request.id,
      pollSecret: request.poll_secret,
      intervalMs: request.interval * 1000,
      timeoutMs: this.timeoutMs(),
      clock: this.context.clock,
    });
  }

  private async manualToken(webOrigin: Promise<string>): Promise<string> {
    writeText(
      this.context.stderr,
      `Create a token under ${await webOrigin}/settings/tokens, then paste it.`,
    );
    const token = await promptHidden(
      this.context.stdin,
      this.context.stderr,
      "token: ",
    );
    if (!token) throw new CliError("no token given");
    return token;
  }
}
