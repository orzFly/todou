import { BlockList, isIP, SocketAddress } from "node:net";
import { ConfigError } from "@todou/shared/config";
import type { Config } from "../config.ts";

/**
 * The single source of proxy trust: forwarded headers (X-Forwarded-Proto,
 * X-Forwarded-Host, and the forward-mode identity header) are only believed
 * when the TCP peer matches http.trusted_proxies.
 */
export type TrustedPeerCheck = ((addr: string) => boolean) & {
  /** node BlockList's rules — what the matcher holds, not a config echo.
   *  Sorted lexicographically: node's own order is undocumented and groups
   *  by kind/family, so it must not leak into output or tests. */
  readonly rules: readonly string[];
  /** IPv6 entries that BlockList also matches IPv4 peers against, because
   *  they reach into ::ffff:0:0/96. `::/0` reads as "all of IPv6" and is
   *  not (T-643), so the startup output has to say what else it covers.
   *  In configuration order; `rule` is the entry's line in `rules`. */
  readonly alsoMatchesIPv4: readonly {
    entry: string;
    rule: string;
    ipv4: string;
  }[];
};

export function compileTrustedProxies(entries: string[]): TrustedPeerCheck {
  const list = new BlockList();
  const alsoMatchesIPv4: TrustedPeerCheck["alsoMatchesIPv4"][number][] = [];
  for (const entry of entries) {
    const [addr, prefix, ...rest] = entry.split("/");
    const family = familyOf(addr ?? "");
    if (!addr || family === null || rest.length > 0) {
      throw new ConfigError(
        `http.trusted_proxies: "${entry}" is not an IP address or CIDR block`,
      );
    }
    let bits: number | undefined;
    if (prefix !== undefined) {
      bits = Number(prefix);
      const max = family === "ipv4" ? 32 : 128;
      if (!/^\d+$/.test(prefix) || !Number.isInteger(bits) || bits > max) {
        throw new ConfigError(
          `http.trusted_proxies: "${entry}" has an invalid prefix length`,
        );
      }
    }
    const add = (target: BlockList) =>
      bits === undefined
        ? target.addAddress(addr, family)
        : target.addSubnet(addr, bits, family);
    add(list);
    if (family === "ipv6") {
      const alone = new BlockList();
      add(alone);
      const ipv4 = ipv4Reach(alone, addr, bits);
      if (ipv4 !== null) {
        alsoMatchesIPv4.push({ entry, rule: alone.rules[0] ?? entry, ipv4 });
      }
    }
  }
  const check = (addr: string) => {
    const normalized = normalizeMapped(addr);
    const family = familyOf(normalized);
    return family !== null && list.check(normalized, family);
  };
  return Object.assign(check, {
    rules: [...list.rules].sort(),
    alsoMatchesIPv4,
  });
}

function ipv4Reach(
  alone: BlockList,
  addr: string,
  bits: number | undefined,
): string | null {
  // Asks the matcher itself rather than doing prefix arithmetic, so the
  // annotation reports what BlockList does. A CIDR block is one contiguous
  // range: holding both ends of IPv4 means holding all of it.
  if (
    alone.check("0.0.0.0", "ipv4") &&
    alone.check("255.255.255.255", "ipv4")
  ) {
    return "0.0.0.0/0";
  }
  const embedded = mappedIPv4(addr);
  if (embedded === null) return null;
  // A mapped base with a prefix under 96 contains the whole mapped block
  // and was answered above, so bits - 96 is never negative here.
  return bits === undefined ? embedded : `${embedded}/${bits - 96}`;
}

/**
 * The one-line answer to "did my trusted_proxies actually compile", printed
 * once at startup before anything else can fail. Pure so the wording is
 * unit-testable; the caller owns the printing.
 */
export function describeTrustedProxies(config: Config): string {
  const { rules, alsoMatchesIPv4 } = config.isTrustedPeer;
  if (rules.length === 0) {
    return "http.trusted_proxies compiled to: (nothing — no peer can ever be trusted)";
  }
  const reach = new Map(alsoMatchesIPv4.map((r) => [r.rule, r.ipv4]));
  const shown = rules.map((rule) => {
    const ipv4 = reach.get(rule);
    return ipv4 === undefined ? rule : `${rule} (also matches IPv4 ${ipv4})`;
  });
  return `http.trusted_proxies compiled to: ${shown.join(" | ")}`;
}

export function trustedProxyWarnings(config: Config): string[] {
  return config.isTrustedPeer.alsoMatchesIPv4.map(
    ({ entry, ipv4 }) =>
      `http.trusted_proxies: IPv6 entry "${entry}" also trusts IPv4 ${ipv4}`,
  );
}

function familyOf(addr: string): "ipv4" | "ipv6" | null {
  const version = isIP(addr);
  return version === 4 ? "ipv4" : version === 6 ? "ipv6" : null;
}

function mappedIPv4(addr: string): string | null {
  // node's canonical form always renders a mapped address as
  // ::ffff:a.b.c.d, which folds ::FFFF:A00:1 and 0:0:0:0:0:ffff:10.0.0.1
  // into one recognisable shape.
  const canonical = new SocketAddress({ address: addr, family: "ipv6" })
    .address;
  if (!canonical.startsWith("::ffff:")) return null;
  const tail = canonical.slice("::ffff:".length);
  return isIP(tail) === 4 ? tail : null;
}

/** node reports IPv4 peers of dual-stack sockets as "::ffff:1.2.3.4". */
function normalizeMapped(addr: string): string {
  const lower = addr.toLowerCase();
  if (
    lower.startsWith("::ffff:") &&
    isIP(lower.slice("::ffff:".length)) === 4
  ) {
    return lower.slice("::ffff:".length);
  }
  return addr;
}

/**
 * Structural slice of a Hono context — narrow on purpose so unit tests can
 * pass plain objects and non-node adapters degrade to "no peer address".
 */
export type RequestLike = {
  req: { header: (name: string) => string | undefined; url: string };
  env: unknown;
};

export function remoteAddrOf(c: RequestLike): string | null {
  const env = c.env as
    | { incoming?: { socket?: { remoteAddress?: unknown } } }
    | undefined;
  const addr = env?.incoming?.socket?.remoteAddress;
  return typeof addr === "string" && addr !== "" ? addr : null;
}

/**
 * Why a request is not trusted. `addr` is for server logs only — returning
 * it in a response hands an address that may belong to another reverse
 * proxy to anyone who can reach the backend port (T-333).
 */
export type PeerTrust =
  | { trusted: true; addr: string }
  | { trusted: false; reason: "no-peer" }
  | { trusted: false; reason: "not-listed"; addr: string };

/**
 * What a request's connection and its forwarded headers settle about it.
 * Only `arrivalOf` goes by them; whatever else asks about a request asks it.
 */
type Arrival = {
  trust: PeerTrust;
  proto: "http" | "https";
  host: string;
  selfHosts: ReadonlySet<string>;
  clientAddress: string | null;
};

/** A symbol, so nothing a client sends can name it. */
const ARRIVAL = Symbol("arrival");

function arrivalOf(c: RequestLike, config: Config): Arrival {
  const settled = (c.env as { [ARRIVAL]?: Arrival } | undefined)?.[ARRIVAL];
  if (settled !== undefined) return settled;
  const trust = readPeerTrust(c, config);
  return {
    trust,
    proto: readProto(c, trust),
    host: readHost(c, trust),
    selfHosts: readSelfHosts(c, trust, config),
    clientAddress: readClientAddress(c, config),
  };
}

/**
 * The env for a request the server makes to itself to answer `c`: it is
 * taken to have arrived as `c` did, neither more trusted nor less, and its
 * own headers have no say in that.
 */
export function envOnBehalfOf(c: RequestLike, config: Config): object {
  return { ...(c.env as object | undefined), [ARRIVAL]: arrivalOf(c, config) };
}

export function peerTrust(c: RequestLike, config: Config): PeerTrust {
  return arrivalOf(c, config).trust;
}

function readPeerTrust(c: RequestLike, config: Config): PeerTrust {
  const addr = remoteAddrOf(c);
  if (addr === null) return { trusted: false, reason: "no-peer" };
  return config.isTrustedPeer(addr)
    ? { trusted: true, addr }
    : { trusted: false, reason: "not-listed", addr };
}

/** Chained proxies append to X-Forwarded-*; the first token is the origin-facing value. */
function firstToken(value: string): string {
  return (value.split(",")[0] ?? "").trim();
}

export function requestProto(c: RequestLike, config: Config): "http" | "https" {
  return arrivalOf(c, config).proto;
}

function readProto(c: RequestLike, trust: PeerTrust): "http" | "https" {
  if (trust.trusted) {
    const forwarded = c.req.header("x-forwarded-proto");
    if (forwarded !== undefined && firstToken(forwarded) === "https") {
      return "https";
    }
  }
  // The server itself only speaks plain HTTP; TLS always terminates upstream.
  return "http";
}

/**
 * The host the request was addressed to, port included, as sent: a trusted
 * proxy's X-Forwarded-Host, else the Host header.
 */
export function requestHost(c: RequestLike, config: Config): string {
  return arrivalOf(c, config).host;
}

function readHost(c: RequestLike, trust: PeerTrust): string {
  const forwardedHost = trust.trusted
    ? c.req.header("x-forwarded-host")
    : undefined;
  return (
    (forwardedHost !== undefined ? firstToken(forwardedHost) : undefined) ??
    c.req.header("host") ??
    // Synthetic requests (tests, non-node adapters) carry the host only in
    // the URL.
    new URL(c.req.url).host
  );
}

/**
 * That host's bare name, for telling todou's hosts apart: lowercased, with
 * no port and no trailing dot, since `uc.example.` is the same name as
 * `uc.example`. Null when what was sent is not a host at all.
 */
export function requestHostname(c: RequestLike, config: Config): string | null {
  try {
    return new URL(`http://${requestHost(c, config)}`).hostname.replace(
      /\.$/,
      "",
    );
  } catch {
    return null;
  }
}

/**
 * Every host this request may legitimately call its own: the declared
 * public origin, a trusted proxy's X-Forwarded-Host and the Host header,
 * all at once rather than requestOrigin's first match. A proxy that rewrites
 * Host without saying so still leaves the declared origin, and a deployment
 * that declares nothing still has the Host the browser sent. Lowercased,
 * port kept, as URL.host renders them.
 */
export function selfHosts(c: RequestLike, config: Config): ReadonlySet<string> {
  return arrivalOf(c, config).selfHosts;
}

function readSelfHosts(
  c: RequestLike,
  trust: PeerTrust,
  config: Config,
): Set<string> {
  const hosts = new Set<string>();
  if (config.http.public_origin !== undefined) {
    hosts.add(new URL(config.http.public_origin).host);
  }
  const forwardedHost = trust.trusted
    ? c.req.header("x-forwarded-host")
    : undefined;
  if (forwardedHost !== undefined) {
    hosts.add(firstToken(forwardedHost).toLowerCase());
  }
  hosts.add((c.req.header("host") ?? new URL(c.req.url).host).toLowerCase());
  return hosts;
}

/**
 * The address the request came from, for showing to a person and for
 * keying a rate limit. X-Forwarded-For is read right to left: each trusted
 * proxy appended the peer it saw, so the first entry that is not itself a
 * trusted proxy is the furthest hop anyone vouched for — entries further
 * left are whatever the client wrote. Without a trusted peer the header is
 * ignored, and a malformed entry ends the walk at the proxy that sent it.
 */
export function clientAddress(c: RequestLike, config: Config): string | null {
  return arrivalOf(c, config).clientAddress;
}

function readClientAddress(c: RequestLike, config: Config): string | null {
  const peer = remoteAddrOf(c);
  if (peer === null) return null;
  let client = normalizeMapped(peer);
  if (!config.isTrustedPeer(client)) return client;
  const hops = (c.req.header("x-forwarded-for") ?? "").split(",").reverse();
  for (const raw of hops) {
    const hop = normalizeMapped(raw.trim());
    if (familyOf(hop) === null) break;
    client = hop;
    if (!config.isTrustedPeer(hop)) break;
  }
  return client;
}
