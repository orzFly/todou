import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import {
  compileTrustedProxies,
  describeTrustedProxies,
  peerTrust,
  remoteAddrOf,
  requestOrigin,
  requestProto,
  trustedProxyWarnings,
} from "../src/http/proxy.ts";

function fakeRequest(options: {
  remoteAddress?: string;
  headers?: Record<string, string>;
}) {
  const headers = new Map(
    Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    req: {
      header: (name: string) => headers.get(name.toLowerCase()),
      url: "http://fallback.example/api/x",
    },
    env:
      options.remoteAddress === undefined
        ? {}
        : { incoming: { socket: { remoteAddress: options.remoteAddress } } },
  };
}

function configWith(toml: string) {
  return loadConfig({ tomlSource: toml, env: {} });
}

describe("peerTrust", () => {
  const config = configWith("");

  it("reports the address when the peer is trusted", () => {
    // 证伪: trusted branch without addr → red.
    expect(
      peerTrust(fakeRequest({ remoteAddress: "127.0.0.1" }), config),
    ).toEqual({
      trusted: true,
      addr: "127.0.0.1",
    });
  });

  it("reports not-listed with the address for a peer off the list", () => {
    // 证伪: merging both untrusted reasons into one → red. This is the
    // flattening this card exists to undo.
    expect(
      peerTrust(fakeRequest({ remoteAddress: "10.9.9.9" }), config),
    ).toEqual({
      trusted: false,
      reason: "not-listed",
      addr: "10.9.9.9",
    });
  });

  it("reports no-peer when the adapter has no socket address", () => {
    // 证伪: routing null remoteAddrOf through not-listed → red.
    expect(peerTrust(fakeRequest({}), config)).toEqual({
      trusted: false,
      reason: "no-peer",
    });
  });
});

describe("compileTrustedProxies rules", () => {
  it("exposes sorted, node-formatted rules — not a config echo", () => {
    // 证伪: echoing the input array → red (no Address:/Subnet: prefixes,
    // different order). With only the default list an echo would pass,
    // because the defaults happen to look like CIDRs.
    expect(compileTrustedProxies(["10.0.0.0/8", "192.168.1.5"]).rules).toEqual([
      "Address: IPv4 192.168.1.5",
      "Subnet: IPv4 10.0.0.0/8",
    ]);
  });

  it("sorts the default list deterministically", () => {
    // 证伪: dropping .sort() → red. node (v20 and v24 alike) emits the
    // IPv6 entry first here, so this distinguishes sorted from raw. Note
    // 127.0.0.1/32 carries a prefix length, so node files it under Subnet.
    expect(compileTrustedProxies(["127.0.0.1/32", "::1/128"]).rules).toEqual([
      "Subnet: IPv4 127.0.0.1/32",
      "Subnet: IPv6 ::1/128",
    ]);
  });
});

describe("describeTrustedProxies", () => {
  it("renders the compiled rules, not the configuration", () => {
    // 证伪: joining config.http.trusted_proxies instead of .rules → red.
    // toBe, not toContain: a half-built line must not pass.
    expect(
      describeTrustedProxies(
        configWith('[http]\ntrusted_proxies = ["10.0.0.0/8", "192.168.1.5"]'),
      ),
    ).toBe(
      "http.trusted_proxies compiled to: Address: IPv4 192.168.1.5 | Subnet: IPv4 10.0.0.0/8",
    );
  });

  it("says outright that an empty list trusts nobody", () => {
    // 证伪: joining an empty rules array without the special case → red
    // (a sentence ending in ": "). This is the legal config that 401s
    // every forward-mode request.
    expect(
      describeTrustedProxies(configWith("[http]\ntrusted_proxies = []")),
    ).toBe(
      "http.trusted_proxies compiled to: (nothing — no peer can ever be trusted)",
    );
  });
});

describe("IPv6 entries that reach into ::ffff:0:0/96 (T-643)", () => {
  it("still match IPv4 peers — node's BlockList behaviour, pinned", () => {
    // Undocumented in node: an IPv4 lookup consults IPv6 rules covering the
    // mapped block. The startup annotation describes exactly this, so a node
    // that stops doing it must turn this red before the annotation lies.
    for (const entry of ["::/0", "::/80"]) {
      const check = compileTrustedProxies([entry]);
      expect(check("203.0.113.7")).toBe(true);
      expect(check("::ffff:203.0.113.7")).toBe(true);
    }
    for (const entry of ["::/81", "2001:db8::/32", "fd00::/8"]) {
      expect(compileTrustedProxies([entry])("203.0.113.7")).toBe(false);
    }
    const mapped = compileTrustedProxies(["::ffff:10.0.0.0/104"]);
    expect(mapped("10.0.0.5")).toBe(true);
    expect(mapped("11.0.0.5")).toBe(false);
  });

  it("records the IPv4 range each one reaches", () => {
    // 证伪: dropping the both-ends probe → the ::/0 and ::/80 rows go red
    // (neither has a mapped base to fall back on).
    const reach = (entries: string[]) =>
      compileTrustedProxies(entries).alsoMatchesIPv4;
    expect(reach(["::/0"])).toEqual([
      { entry: "::/0", rule: "Subnet: IPv6 ::/0", ipv4: "0.0.0.0/0" },
    ]);
    expect(reach(["::/80"]).map((r) => r.ipv4)).toEqual(["0.0.0.0/0"]);
    expect(reach(["::ffff:0:0/96"])).toEqual([
      {
        entry: "::ffff:0:0/96",
        rule: "Subnet: IPv6 ::ffff:0.0.0.0/96",
        ipv4: "0.0.0.0/0",
      },
    ]);
    expect(reach(["::ffff:0:0/97"]).map((r) => r.ipv4)).toEqual(["0.0.0.0/1"]);
    expect(reach(["::ffff:10.0.0.0/104"]).map((r) => r.ipv4)).toEqual([
      "10.0.0.0/8",
    ]);
    expect(reach(["::ffff:10.0.0.1"])).toEqual([
      {
        entry: "::ffff:10.0.0.1",
        rule: "Address: IPv6 ::ffff:10.0.0.1",
        ipv4: "10.0.0.1",
      },
    ]);
  });

  it("records nothing for entries that stay out of the mapped block", () => {
    // 证伪: flagging every IPv6 entry → red.
    expect(
      compileTrustedProxies([
        "127.0.0.1/32",
        "::1/128",
        "::/81",
        "::/96",
        "64:ff9b::/96",
        "2001:db8::/32",
        "fd00::/8",
      ]).alsoMatchesIPv4,
    ).toEqual([]);
  });

  it("keeps configuration order and skips IPv4 entries", () => {
    // 证伪: deriving the list from the sorted rules → ::/0 first → red.
    expect(
      compileTrustedProxies([
        "::ffff:10.0.0.1",
        "10.0.0.0/8",
        "::/0",
      ]).alsoMatchesIPv4.map((r) => r.entry),
    ).toEqual(["::ffff:10.0.0.1", "::/0"]);
  });

  const reaching = configWith(
    '[http]\ntrusted_proxies = ["10.0.0.0/8", "::/0", "::ffff:192.168.0.0/112"]',
  );

  it("marks such rules on the startup line", () => {
    // 证伪: leaving describeTrustedProxies untouched → red. toBe: the
    // annotation must sit on its own rule, not trail the whole line.
    expect(describeTrustedProxies(reaching)).toBe(
      "http.trusted_proxies compiled to: Subnet: IPv4 10.0.0.0/8 | Subnet: IPv6 ::/0 (also matches IPv4 0.0.0.0/0) | Subnet: IPv6 ::ffff:192.168.0.0/112 (also matches IPv4 192.168.0.0/16)",
    );
  });

  it("warns once per such entry, quoting it as configured", () => {
    expect(trustedProxyWarnings(reaching)).toEqual([
      'http.trusted_proxies: IPv6 entry "::/0" also trusts IPv4 0.0.0.0/0',
      'http.trusted_proxies: IPv6 entry "::ffff:192.168.0.0/112" also trusts IPv4 192.168.0.0/16',
    ]);
    expect(trustedProxyWarnings(configWith(""))).toEqual([]);
  });
});

describe("compileTrustedProxies", () => {
  it("matches bare addresses and CIDR blocks per family", () => {
    const check = compileTrustedProxies([
      "192.168.1.5",
      "10.0.0.0/8",
      "fd00::/8",
      "::1/128",
    ]);
    expect(check("192.168.1.5")).toBe(true);
    expect(check("192.168.1.6")).toBe(false);
    expect(check("10.255.0.1")).toBe(true);
    expect(check("11.0.0.1")).toBe(false);
    expect(check("fd12::1")).toBe(true);
    expect(check("::1")).toBe(true);
    expect(check("2001:db8::1")).toBe(false);
  });

  it("normalises IPv4-mapped IPv6 peers before matching", () => {
    const check = compileTrustedProxies(["127.0.0.1/32"]);
    expect(check("::ffff:127.0.0.1")).toBe(true);
    expect(check("::FFFF:127.0.0.1")).toBe(true);
    expect(check("::ffff:10.0.0.1")).toBe(false);
  });

  it("never matches garbage peer addresses", () => {
    const check = compileTrustedProxies(["10.0.0.0/8"]);
    expect(check("")).toBe(false);
    expect(check("not-an-ip")).toBe(false);
  });
});

describe("remoteAddrOf", () => {
  it("digs the node socket address out of the adapter env", () => {
    expect(remoteAddrOf(fakeRequest({ remoteAddress: "10.1.2.3" }))).toBe(
      "10.1.2.3",
    );
  });

  it("degrades to null without a node socket (tests, other adapters)", () => {
    expect(remoteAddrOf(fakeRequest({}))).toBeNull();
    expect(
      remoteAddrOf({
        req: { header: () => undefined, url: "http://x.example/" },
        env: undefined,
      }),
    ).toBeNull();
  });
});

describe("requestProto", () => {
  const config = configWith("");

  it("believes X-Forwarded-Proto only from a trusted peer", () => {
    const trusted = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: { "X-Forwarded-Proto": "https" },
    });
    expect(requestProto(trusted, config)).toBe("https");

    const untrusted = fakeRequest({
      remoteAddress: "10.9.9.9",
      headers: { "X-Forwarded-Proto": "https" },
    });
    expect(requestProto(untrusted, config)).toBe("http");
  });

  it("takes the first token of a chained header and defaults to http", () => {
    const chained = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: { "X-Forwarded-Proto": "https, http" },
    });
    expect(requestProto(chained, config)).toBe("https");
    expect(
      requestProto(fakeRequest({ remoteAddress: "127.0.0.1" }), config),
    ).toBe("http");
  });
});

describe("requestOrigin", () => {
  it("prefers a configured public_origin over everything", () => {
    const config = configWith(
      '[http]\npublic_origin = "https://todou.example"',
    );
    const c = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: { Host: "internal:8637", "X-Forwarded-Host": "evil.example" },
    });
    expect(requestOrigin(c, config)).toBe("https://todou.example");
  });

  it("derives from forwarded headers when the peer is trusted", () => {
    const config = configWith("");
    const c = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: {
        Host: "internal:8637",
        "X-Forwarded-Host": "todou.example",
        "X-Forwarded-Proto": "https",
      },
    });
    expect(requestOrigin(c, config)).toBe("https://todou.example");
  });

  it("falls back to the Host header for direct or untrusted peers", () => {
    const config = configWith("");
    const untrusted = fakeRequest({
      remoteAddress: "10.9.9.9",
      headers: { Host: "internal:8637", "X-Forwarded-Host": "evil.example" },
    });
    expect(requestOrigin(untrusted, config)).toBe("http://internal:8637");
  });

  it("falls back to the request URL host when no Host header exists", () => {
    const config = configWith("");
    expect(requestOrigin(fakeRequest({}), config)).toBe(
      "http://fallback.example",
    );
  });
});
