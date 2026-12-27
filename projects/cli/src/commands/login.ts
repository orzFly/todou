import { createHash, randomBytes } from "node:crypto";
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
import { CliError, networkDetail, reportError } from "../errors.ts";
import { inline, writeText } from "../format.ts";
import { detectAgentContext } from "../harness/index.ts";
import {
  openBrowser,
  POST_DELIVERY_PARAM,
  pollForApproval,
  promptHidden,
  waitForCallback,
} from "../login-flow.ts";
import {
  type Approval,
  aliasesToStore,
  isToken,
  judgeDelivery,
  type LoginTarget,
  loginTarget,
  notCompleted,
  webAddress,
} from "../login-trust.ts";
import { declaredPublicOrigin } from "../resolve.ts";
import {
  buildAliasTable,
  buildNameTable,
  resolveServerInput,
  unknownServerError,
} from "../server-alias.ts";
import { shellArg } from "../shell-arg.ts";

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
type Verified = {
  token: string;
  me: Me;
  /** Where a browser login was approved, as far as the page said. */
  issuer?: string;
};

/** What a request came to, for a sentence that already names the server. */
function reasonOf(error: unknown): string {
  if (error instanceof TodouError) return `HTTP ${error.status}`;
  return inline(error instanceof Error ? networkDetail(error) : String(error));
}

export class LoginCommand extends Command<CliContext> {
  static paths = [["login"]];
  static usage = Command.Usage({
    description: "Log in to a todou server and store a token",
    details:
      "Opens the browser to authorize the CLI; the token lands in ~/.config/todou/config.toml. Use --no-browser when the browser is on another machine: the CLI prints a one-time code and waits for you to authorize it there. Use --manual to paste a token instead. Use --same-as when people open the server at another address than the one the CLI talks to; it is kept as that server's instead_of. The first server logged in to becomes the default, which commands use where no directory config or git binding names a server; a later login leaves it as it is, and default_server in config.toml changes it.",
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
      [
        "Log in at an internal address of a server people open at another one",
        "todou login http://198.51.100.7/todou --same-as https://todou.example",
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
  sameAs = Option.String("--same-as", {
    description:
      "Treat this address as the same server: the one people open in a browser when it differs from the one the CLI talks to",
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

      const target = loginTarget(config, origin, this.sameAs);
      const anon = new TodouClient({
        baseUrl: origin,
        fetch: serverFetch(this.context),
      });
      /**
       * The pages below are opened by a person, whose browser need not be
       * able to reach the address the CLI talks to — that is the whole point
       * of --no-browser (T-295). Decided before anything else is done, so a
       * login that is refused here has opened nothing, asked the server for
       * nothing and read no token.
       *
       * Bounded, unlike the other callers of `declaredPublicOrigin`, which
       * run once the server has answered something. Here it is the command's
       * first contact: a server that accepts the connection and then goes
       * quiet would hold back the link, and the browser, with the flow's own
       * 300s deadline not yet started. Five seconds is far above this hop's
       * real RTT.
       */
      const clock = this.context.clock ?? systemClock;
      const bound = new AbortController();
      const declared = await Promise.race([
        declaredPublicOrigin(anon),
        clock.sleep(5000, bound.signal).then(() => undefined),
        // Whichever wins: an uncancelled timer keeps the process alive for the
        // rest of its five seconds after the command has printed its result.
      ]).finally(() => bound.abort());
      const web = webAddress(target, declared);

      const { token, me, issuer } = this.manual
        ? await this.verified(origin, await this.manualToken(origin, web))
        : this.noBrowser
          ? await this.verified(origin, await this.deviceToken(anon, web))
          : await this.browserToken(target, web);

      // Read again: a browser approval takes minutes, and writing back what
      // was read before it would undo whatever was stored in the meantime.
      const latest = await loadCliConfigSet(env);
      const entry = latest.own.servers[origin] ?? { tokens: {} };
      if (this.profile) {
        entry.tokens = { ...entry.tokens, [this.profile]: token };
      } else {
        entry.token = token;
      }
      const insteadOf = aliasesToStore(latest.config, origin, this.sameAs);
      if (insteadOf !== undefined) entry.instead_of = insteadOf;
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
          issuer === undefined || issuer === new URL(origin).origin
            ? ""
            : `, approved at ${issuer}`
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
    if (this.sameAs !== undefined) {
      throw new CliError(
        "--act-as cannot be combined with --same-as",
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
        `run \`todou login ${shellArg(origin)}\` first`,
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
    target: LoginTarget,
    web: string,
  ): Promise<Verified> {
    const { server } = target;
    const state = randomBytes(16).toString("hex");
    // Stays here until the grant is redeemed, so that whoever else may come
    // to receive the delivery has nothing to redeem it with.
    const verifier = randomBytes(32).toString("hex");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    let opened: ReturnType<typeof openBrowser> | undefined;
    try {
      return await waitForCallback({
        state,
        timeoutMs: this.timeoutMs(),
        onListening: (port) => {
          const url = new URL(`${web}/cli-auth`);
          url.searchParams.set("port", String(port));
          url.searchParams.set("state", state);
          url.searchParams.set("name", this.tokenName());
          url.searchParams.set(...POST_DELIVERY_PARAM);
          url.searchParams.set("grant", "1");
          url.searchParams.set("challenge", challenge);
          writeText(
            this.context.stderr,
            `Authorize the CLI in your browser:\n  ${url}\n` +
              "This login uses no one-time code. If a page asks you for one, close it.",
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
        accept: async (fields, origin) => {
          const approval = judgeDelivery(target, fields, origin);
          if (approval === undefined) return undefined;
          const { issuer } = approval;
          if (approval.kind === "grant") {
            try {
              const token = await this.redeem(server, approval, verifier);
              return { ...(await this.verified(server, token)), issuer };
            } catch (error) {
              throw notCompleted(server, error);
            }
          }
          try {
            return { ...(await this.verified(server, approval.token)), issuer };
          } catch (error) {
            if (!(error instanceof TodouError && error.status === 401)) {
              throw error;
            }
            writeText(
              this.context.stderr,
              `${server} does not know the token that was delivered; still waiting for the browser…`,
            );
            return undefined;
          }
        },
      });
    } finally {
      await opened?.close();
    }
  }

  /** Turns what the page delivered into the token it stands for, once. */
  private async redeem(
    server: string,
    grant: Extract<Approval, { kind: "grant" }>,
    verifier: string,
  ): Promise<string> {
    const follow = serverFetch(this.context);
    const client = new TodouClient({
      baseUrl: server,
      // A 307 or a 308 would carry the body, and with it all that redeems
      // the grant, to an address the server picked.
      fetch: (input, init) => follow(input, { ...init, redirect: "manual" }),
    });
    const incomplete = (reason: string) =>
      new CliError(
        `${server} could not complete the login that ${grant.issuer} approved (${reason})`,
        `if a proxy in front of ${server} turns away requests without a token, use \`todou login ${shellArg(server)} --manual\``,
      );
    let result: Awaited<ReturnType<typeof client.pollCliAuthRequest>>;
    try {
      result = await client.pollCliAuthRequest(grant.id, {
        poll_secret: grant.secret,
        verifier,
      });
    } catch (error) {
      if (error instanceof TodouError && error.status === 404) {
        throw new CliError(
          `${server} did not accept the login that ${grant.issuer} approved`,
          `an approval works once, within two minutes; re-run \`todou login\`. If this repeats, ${grant.issuer} and ${server} are not one server`,
        );
      }
      throw incomplete(reasonOf(error));
    }
    if (result.status === "denied") {
      throw new CliError(
        "the approval was withdrawn before a token was issued",
        "re-run `todou login`",
      );
    }
    if (result.status !== "approved" || !isToken(result.token)) {
      throw incomplete("no token in the answer");
    }
    return result.token;
  }

  /**
   * Nothing listens locally here: the browser talks only to the server, so
   * it may live on another machine entirely. The code printed below is what
   * ties the page the user opens to this terminal, which is why they carry
   * it over by hand.
   */
  private async deviceToken(client: TodouClient, web: string): Promise<string> {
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
    const url = new URL(`${web}/cli-auth`);
    // A server that asks for the code reads none from the link; an older one
    // has nowhere to type it.
    const typed = request.enter_code === true;
    if (!typed) url.searchParams.set("code", code);
    writeText(
      this.context.stderr,
      `First, copy your one-time code: ${code}\n` +
        `Then open this page on any machine${typed ? ", enter the code," : ""} and authorize:\n  ${url}\n` +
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

  private async manualToken(server: string, web: string): Promise<string> {
    writeText(
      this.context.stderr,
      `Create a token under ${web}/settings/tokens, then paste it.`,
    );
    const token = await promptHidden(
      this.context.stdin,
      this.context.stderr,
      `token to send to ${server}: `,
    );
    if (!token) throw new CliError("no token given");
    return token;
  }
}
