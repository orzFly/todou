import { type CliConfig, normalizeServer } from "./config.ts";
import { CliError } from "./errors.ts";
import { inline } from "./format.ts";
import { NotLoggedIn } from "./login-flow.ts";
import { escapeHtml } from "./redirect-page.ts";
import { isBareOrigin } from "./resolve.ts";
import { buildAliasTable } from "./server-alias.ts";
import { shellArg } from "./shell-arg.ts";

/**
 * Which addresses a login takes for the server it is for (T-1041).
 *
 * A token is worth something at the server that issued it and nowhere else,
 * and where a browser login is approved is not the CLI's to choose: the
 * server names an address to open, and its page may lead anywhere. So the
 * address that approved the login is compared with the ones this machine
 * knows the server by. Only the person's own config and command line add to
 * those; what a server says of itself does not.
 */
export type LoginTarget = {
  /** The base URL the CLI sends its requests to. */
  server: string;
  config: CliConfig;
  /** The origins that are this server: its own, and those written down. */
  origins: ReadonlySet<string>;
};

/** What a delivery brought, once its sender is one the login may trust. */
export type Approval =
  | { kind: "grant"; id: number; secret: string; issuer: string }
  /** From a page older than grants, which does not always say where it is. */
  | { kind: "token"; token: string; issuer: string | undefined };

function originOf(url: string): string | undefined {
  try {
    const { origin, protocol } = new URL(url);
    return /^https?:$/.test(protocol) ? origin : undefined;
  } catch {
    return undefined;
  }
}

/** The origins the config alone gives `server`. */
function knownOrigins(config: CliConfig, server: string): Set<string> {
  const urls = [
    server,
    ...buildAliasTable(config)
      .filter((row) => row.server === server)
      .map((row) => row.alias),
  ];
  return new Set(urls.map(originOf).filter((origin) => origin !== undefined));
}

/** `todou.example.` is `todou.example` to a resolver, and not to `URL`. */
function withoutFinalDot(origin: string): string {
  return origin.replace(/\.+(?=(?::\d+)?$)/, "");
}

/** The other server the config has at `origin`, as a person would name it. */
function otherServerAt(
  config: CliConfig,
  server: string,
  origin: string,
): string | undefined {
  const sought = withoutFinalDot(origin);
  for (const [key, entry] of Object.entries(config.servers)) {
    if (normalizeServer(key) === server) continue;
    const found = [key, ...entry.instead_of].some((url) => {
      const known = originOf(url);
      return known !== undefined && withoutFinalDot(known) === sought;
    });
    if (found) return entry.name ?? key;
  }
  return undefined;
}

export function loginTarget(
  config: CliConfig,
  server: string,
  sameAs?: string,
): LoginTarget {
  const origins = knownOrigins(config, server);
  if (sameAs === undefined) return { server, config, origins };
  if (!isBareOrigin(sameAs)) {
    throw new CliError(
      `--same-as takes a bare origin such as https://todou.example, got "${inline(sameAs)}"`,
    );
  }
  const other =
    sameAs === originOf(server)
      ? undefined
      : otherServerAt(config, server, sameAs);
  if (other !== undefined) {
    throw new CliError(
      `--same-as ${sameAs}: this machine has it as another server (${other})`,
      "one address cannot be two servers",
    );
  }
  return { server, config, origins: origins.add(sameAs) };
}

/**
 * The `instead_of` to store with a finished login so that `--same-as` need
 * not be given again; undefined when there is nothing to add. Judged on the
 * config as it is by then. The whole list, because a list in `config.toml`
 * replaces the one a fragment has.
 */
export function aliasesToStore(
  latest: CliConfig,
  server: string,
  sameAs: string | undefined,
): string[] | undefined {
  if (
    sameAs === undefined ||
    knownOrigins(latest, server).has(sameAs) ||
    // An entry made while the login waited: it would be read as this server.
    otherServerAt(latest, server, sameAs) !== undefined
  ) {
    return undefined;
  }
  return [...(latest.servers[server]?.instead_of ?? []), sameAs];
}

/**
 * The address a person is sent to: the one the server declares where this
 * machine knows it for the same server, or the server's own.
 */
export function webAddress(
  { server, config, origins }: LoginTarget,
  declared: string | undefined,
): string {
  if (declared === undefined) return server;
  if (origins.has(declared)) return declared;
  const gives = `${server} gives ${declared} as the address people open it at`;
  const sent = `a token approved at ${declared} would be sent to ${server}`;
  const other = otherServerAt(config, server, declared);
  if (other !== undefined) {
    throw new CliError(
      `${gives}, and this machine has ${declared} as another server (${other})`,
      `${sent}; nothing was opened. \`todou config show\` lists both`,
    );
  }
  throw new CliError(
    `${gives}, but nothing on this machine says they are one server`,
    `${sent}. ${logInThere(declared)}. ${orSameServer(server)}`,
  );
}

function logInThere(origin: string): string {
  return `To log in to ${origin} itself, run \`todou login ${shellArg(origin)}\``;
}

/**
 * Names the flag and never spells the command out: the address came from the
 * other side, and with it the line would be one to paste.
 */
function orSameServer(server: string): string {
  return `If ${server} is another address of that server, see --same-as in \`todou login --help\``;
}

/**
 * What a delivery that has this login's `state` amounts to; undefined for
 * one that is no kind of delivery. Throws `NotLoggedIn` for one approved
 * somewhere else, so nothing of it reaches the server.
 */
export function judgeDelivery(
  target: LoginTarget,
  fields: URLSearchParams,
  origin: string | undefined,
): Approval | undefined {
  const issuer = fields.get("issuer");
  if (issuer !== null) {
    const id = fields.get("grant_id") ?? "";
    const secret = fields.get("grant_secret");
    if (!/^[1-9]\d{0,14}$/.test(id) || !secret) return undefined;
    if (!trusts(target, issuer)) throw refusedGrant(target, issuer);
    return { kind: "grant", id: Number(id), secret, issuer };
  }
  const token = fields.get("token");
  if (!isToken(token)) return undefined;
  // An https page posting to http://127.0.0.1 sends "null", so most of these
  // pages cannot be told apart. The ones that can are held to the same rule.
  if (origin === undefined || origin === "null") {
    return { kind: "token", token, issuer: undefined };
  }
  if (!trusts(target, origin)) throw refusedToken(target, origin);
  return { kind: "token", token, issuer: origin };
}

/** No token has other characters, and a header cannot carry them. */
export function isToken(text: unknown): text is string {
  return typeof text === "string" && /^[\x21-\x7e]+$/.test(text);
}

function trusts({ origins }: LoginTarget, issuer: string): boolean {
  return isBareOrigin(issuer) && origins.has(issuer);
}

/** `issuer` is shown only where it is an address and nothing else. */
function refusal(
  server: string,
  issuer: string,
  message: string,
  hint: string,
): NotLoggedIn {
  const where = isBareOrigin(issuer)
    ? `<code>${escapeHtml(issuer)}</code>`
    : "an address that could not be read";
  const target = `<code>${escapeHtml(server)}</code>`;
  return new NotLoggedIn(
    new CliError(message, hint),
    `This login was started for ${target}, and the page that answered it is ${where}. ` +
      `Nothing was sent to ${target}. You can close this page and return to the terminal.`,
  );
}

function refusedGrant(
  { server, config }: LoginTarget,
  issuer: string,
): NotLoggedIn {
  const started = `this login was started for ${server}, but the page that approved it`;
  const nothing = `nothing was sent to ${server}, and no token was issued`;
  if (!isBareOrigin(issuer)) {
    return refusal(
      server,
      issuer,
      `${started} gave no readable address`,
      nothing,
    );
  }
  const other = otherServerAt(config, server, issuer);
  return refusal(
    server,
    issuer,
    `${started} is ${issuer}`,
    other === undefined
      ? `${nothing}. ${logInThere(issuer)}. ${orSameServer(server)}`
      : `${nothing}. This machine has ${issuer} as another server (${other})`,
  );
}

function refusedToken({ server }: LoginTarget, issuer: string): NotLoggedIn {
  const started = `this login was started for ${server}, but the page that delivered the token`;
  const unsent = `the token was not sent to ${server}`;
  return isBareOrigin(issuer)
    ? refusal(
        server,
        issuer,
        `${started} is ${issuer}`,
        `${unsent}; revoke the newest token under ${issuer}/settings/tokens. ${logInThere(issuer)}`,
      )
    : refusal(
        server,
        issuer,
        `${started} gave no readable address`,
        `${unsent}; revoke it on the server that issued it`,
      );
}

/** The browser's page when the server did not take up an approval it gave. */
export function notCompleted(server: string, reason: unknown): NotLoggedIn {
  return new NotLoggedIn(
    reason,
    `<code>${escapeHtml(server)}</code> did not complete this login. ` +
      "You can close this page and return to the terminal.",
  );
}
