import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, compileUrlTemplate, loadConfig } from "../src/config.ts";

describe("loadConfig", () => {
  it("applies defaults with empty input", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.auth.mode).toBe("single");
    expect(config.http.port).toBe(8637);
    expect(config.database.system).toBe("pglite://./data/system");
    expect(config.database.projects.placement).toBe("shared");
    expect(config.storage.backend).toBe("fs");
    expect(config.storage.max_upload_mb).toBe(20);
    expect(config.http.max_json_body_mb).toBe(4);
    expect(config.projectUrlFor).toBeNull();
  });

  it("reads TOML values", () => {
    const config = loadConfig({
      tomlSource: ["[http]", "port = 4000"].join("\n"),
      env: {},
    });
    expect(config.http.port).toBe(4000);
  });

  it("lets ENV win over TOML", () => {
    const config = loadConfig({
      tomlSource: ["[http]", "port = 4000"].join("\n"),
      env: { TODOU_HTTP_PORT: "5000" },
    });
    expect(config.http.port).toBe(5000);
  });

  it("leaves static_dir unset by default", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.http.static_dir).toBeUndefined();
  });

  // serveStatic resolves a relative root against the CWD, which in production
  // is the state directory rather than the checkout.
  it("absolutises a relative static_dir", () => {
    const config = loadConfig({
      tomlSource: ["[http]", "static_dir = './projects/web/dist'"].join("\n"),
      env: {},
    });
    expect(config.http.static_dir).toBe(
      resolve(process.cwd(), "projects/web/dist"),
    );
  });

  it("reads static_dir from ENV", () => {
    const config = loadConfig({
      tomlSource: "",
      env: { TODOU_HTTP_STATIC_DIR: "/srv/todou/dist" },
    });
    expect(config.http.static_dir).toBe("/srv/todou/dist");
  });

  it("absolutises a relative cli_dist_dir", () => {
    const config = loadConfig({
      tomlSource: ["[http]", "cli_dist_dir = './cli-dist'"].join("\n"),
      env: {},
    });
    expect(config.http.cli_dist_dir).toBe(resolve(process.cwd(), "cli-dist"));
  });

  it("reads cli_dist_dir from ENV, unset by default", () => {
    expect(
      loadConfig({ tomlSource: "", env: {} }).http.cli_dist_dir,
    ).toBeUndefined();
    const config = loadConfig({
      tomlSource: "",
      env: { TODOU_HTTP_CLI_DIST_DIR: "/app/cli-dist" },
    });
    expect(config.http.cli_dist_dir).toBe("/app/cli-dist");
  });

  it("requires issuer, client_id, client_secret and public_origin for oidc mode", () => {
    const base = [
      "[http]",
      'public_origin = "https://todou.example"',
      "[auth]",
      'mode = "oidc"',
      "[auth.oidc]",
      'issuer = "https://auth.example.com"',
      'client_id = "todou"',
      'client_secret = "s3cret"',
    ];
    expect(() =>
      loadConfig({ tomlSource: base.join("\n"), env: {} }),
    ).not.toThrow();
    for (const [missing, key] of [
      ["issuer", "auth.oidc.issuer"],
      ["client_id", "auth.oidc.client_id"],
      ["client_secret", "auth.oidc.client_secret"],
      ["public_origin", "http.public_origin"],
    ] as const) {
      const lines = base.filter((l) => !l.startsWith(missing));
      expect(() =>
        loadConfig({ tomlSource: lines.join("\n"), env: {} }),
      ).toThrow(`${key} is required when auth.mode is "oidc"`);
    }
  });

  it("accepts oidc's public_origin from the environment", () => {
    const config = loadConfig({
      tomlSource: [
        "[auth]",
        'mode = "oidc"',
        "[auth.oidc]",
        'issuer = "https://auth.example.com"',
        'client_id = "todou"',
        'client_secret = "s3cret"',
      ].join("\n"),
      env: { TODOU_HTTP_PUBLIC_ORIGIN: "https://todou.example" },
    });
    expect(config.http.public_origin).toBe("https://todou.example");
  });

  it("fills oidc defaults for scopes, login_claim, and auto_create", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.auth.oidc.scopes).toBe("openid profile email");
    expect(config.auth.oidc.login_claim).toBe("preferred_username");
    expect(config.auth.oidc.auto_create).toBe(true);
    expect(config.auth.forward.auto_create).toBe(true);
  });

  it("requires user_header for forward mode", () => {
    expect(() =>
      loadConfig({ tomlSource: '[auth]\nmode = "forward"', env: {} }),
    ).toThrow(/user_header is required/);
    const config = loadConfig({
      tomlSource: [
        "[auth]",
        'mode = "forward"',
        "[auth.forward]",
        'user_header = "Remote-User"',
      ].join("\n"),
      env: {},
    });
    expect(config.auth.forward.user_header).toBe("Remote-User");
  });

  it("leaves every admission setting open by default", () => {
    const { oidc, forward } = loadConfig({ tomlSource: "", env: {} }).auth;
    expect(oidc.require_email_verified).toBe(false);
    expect(oidc.allowed_email_domains).toEqual([]);
    expect(oidc.allowed_groups).toEqual([]);
    expect(oidc.groups_claim).toBe("groups");
    expect(forward.allowed_email_domains).toEqual([]);
    expect(forward.allowed_groups).toEqual([]);
  });

  it("reads admission lists from ENV and normalises domains", () => {
    const { oidc } = loadConfig({
      tomlSource: "",
      env: {
        TODOU_AUTH_OIDC_ALLOWED_EMAIL_DOMAINS: "@Corp.Example, lab.example",
        TODOU_AUTH_OIDC_ALLOWED_GROUPS: "todou-users,ops",
        TODOU_AUTH_OIDC_REQUIRE_EMAIL_VERIFIED: "true",
      },
    }).auth;
    expect(oidc.allowed_email_domains).toEqual(["corp.example", "lab.example"]);
    expect(oidc.allowed_groups).toEqual(["todou-users", "ops"]);
    expect(oidc.require_email_verified).toBe(true);
  });

  it("refuses forward admission lists with no header to read them from", () => {
    const forward = (...lines: string[]) =>
      loadConfig({
        tomlSource: [
          "[auth]",
          'mode = "forward"',
          "[auth.forward]",
          'user_header = "Remote-User"',
          ...lines,
        ].join("\n"),
        env: {},
      });
    expect(() => forward('allowed_groups = ["ops"]')).toThrow(
      /allowed_groups needs auth\.forward\.groups_header/,
    );
    expect(() => forward('allowed_email_domains = ["corp.example"]')).toThrow(
      /allowed_email_domains needs auth\.forward\.email_header/,
    );
    expect(() =>
      forward(
        'allowed_groups = ["ops"]',
        'groups_header = "Remote-Groups"',
        'allowed_email_domains = ["corp.example"]',
        'email_header = "Remote-Email"',
      ),
    ).not.toThrow();
  });

  it("leaves the forward subject on the username by default", () => {
    const { forward } = loadConfig({ tomlSource: "", env: {} }).auth;
    expect(forward.subject_header).toBeUndefined();
    expect(forward.migrate_legacy_subjects).toBe(false);
  });

  it("reads the forward subject settings from ENV", () => {
    const { forward } = loadConfig({
      tomlSource: "",
      env: {
        TODOU_AUTH_FORWARD_SUBJECT_HEADER: "X-Uid",
        TODOU_AUTH_FORWARD_MIGRATE_LEGACY_SUBJECTS: "true",
      },
    }).auth;
    expect(forward.subject_header).toBe("X-Uid");
    expect(forward.migrate_legacy_subjects).toBe(true);
  });

  describe("forward subject settings that cannot work", () => {
    const forward = (...lines: string[]) =>
      loadConfig({
        tomlSource: [
          "[auth]",
          'mode = "forward"',
          "[auth.forward]",
          'user_header = "Remote-User"',
          ...lines,
        ].join("\n"),
        env: {},
      });

    it("refuses subject_header naming user_header in another case", () => {
      expect(() => forward('subject_header = "remote-user"')).toThrow(
        ConfigError,
      );
      expect(() => forward('subject_header = "remote-user"')).toThrow(
        /subject_header must name a different header than user_header/,
      );
    });

    it("refuses migrate_legacy_subjects without subject_header", () => {
      expect(() => forward("migrate_legacy_subjects = true")).toThrow(
        ConfigError,
      );
      expect(() => forward("migrate_legacy_subjects = true")).toThrow(
        /migrate_legacy_subjects requires auth\.forward\.subject_header/,
      );
    });

    it("accepts a distinct subject_header with the migration on", () => {
      expect(() =>
        forward('subject_header = "X-Uid"', "migrate_legacy_subjects = true"),
      ).not.toThrow();
    });
  });

  it("leaves cookie_secure a tri-state (absent = per request)", () => {
    expect(
      loadConfig({ tomlSource: "", env: {} }).auth.cookie_secure,
    ).toBeUndefined();
    expect(
      loadConfig({ tomlSource: "[auth]\ncookie_secure = false", env: {} }).auth
        .cookie_secure,
    ).toBe(false);
    expect(
      loadConfig({ tomlSource: "", env: { TODOU_AUTH_COOKIE_SECURE: "1" } })
        .auth.cookie_secure,
    ).toBe(true);
  });

  it("normalises public_origin and rejects non-origin shapes", () => {
    const config = loadConfig({
      tomlSource: '[http]\npublic_origin = "https://todou.example/"',
      env: {},
    });
    expect(config.http.public_origin).toBe("https://todou.example");
    for (const bad of [
      "todou.example",
      "ftp://todou.example",
      "https://todou.example/app",
      "https://todou.example/?x=1",
      "https://user:pw@todou.example",
    ]) {
      expect(() =>
        loadConfig({
          tomlSource: `[http]\npublic_origin = "${bad}"`,
          env: {},
        }),
      ).toThrow(/public_origin/);
    }
  });

  describe("http.usercontent_origin (T-873)", () => {
    const load = (
      usercontent: string | null,
      publicOrigin: string | null = "https://todou.test",
      env: Record<string, string> = {},
    ) =>
      loadConfig({
        tomlSource: [
          "[http]",
          ...(publicOrigin === null
            ? []
            : [`public_origin = "${publicOrigin}"`]),
          ...(usercontent === null
            ? []
            : [`usercontent_origin = "${usercontent}"`]),
        ].join("\n"),
        env,
      });

    it("is off unless configured", () => {
      expect(load(null).http.usercontent_origin).toBeUndefined();
    });

    it("takes a bare https origin on another site, without the slash", () => {
      expect(load("https://uc.test/").http.usercontent_origin).toBe(
        "https://uc.test",
      );
    });

    it("takes plain http on localhost alone", () => {
      const todou = "http://todou.localhost:8637";
      expect(
        load("http://uc.localhost:8637", todou).http.usercontent_origin,
      ).toBe("http://uc.localhost:8637");
      expect(load("http://localhost:9000", todou).http.usercontent_origin).toBe(
        "http://localhost:9000",
      );
    });

    it.each([
      [
        "no public_origin",
        "https://uc.test",
        null,
        "http.usercontent_origin requires http.public_origin",
      ],
      [
        "plain http off localhost",
        "http://uc.test",
        "https://todou.test",
        "http.usercontent_origin must be https (http only on localhost)",
      ],
      [
        "todou's own host",
        "https://todou.test",
        "https://todou.test",
        "http.usercontent_origin must be a different site from http.public_origin",
      ],
      [
        "a subdomain of todou",
        "https://uc.todou.test",
        "https://todou.test",
        "http.usercontent_origin must be a different site from http.public_origin",
      ],
      [
        "a parent of todou",
        "https://uc.test",
        "https://a.uc.test",
        "http.usercontent_origin must be a different site from http.public_origin",
      ],
      [
        "a path",
        "https://uc.test/x",
        "https://todou.test",
        "http.usercontent_origin must be a bare http(s) origin (no path, query, or credentials)",
      ],
      [
        "credentials",
        "https://user@uc.test",
        "https://todou.test",
        "http.usercontent_origin must be a bare http(s) origin (no path, query, or credentials)",
      ],
    ])("refuses %s", (_, usercontent, publicOrigin, message) => {
      expect(() => load(usercontent, publicOrigin)).toThrow(
        new ConfigError(message),
      );
    });

    it("reads TODOU_HTTP_USERCONTENT_ORIGIN, over the TOML", () => {
      expect(
        load(null, "https://todou.test", {
          TODOU_HTTP_USERCONTENT_ORIGIN: "https://env.test",
        }).http.usercontent_origin,
      ).toBe("https://env.test");
      expect(
        load("https://uc.test", "https://todou.test", {
          TODOU_HTTP_USERCONTENT_ORIGIN: "https://env.test",
        }).http.usercontent_origin,
      ).toBe("https://env.test");
    });
  });

  describe("external_content (T-1021)", () => {
    const load = (
      {
        http = ['public_origin = "https://todou.test"'],
        trusted,
        proxy = [],
      }: { http?: string[]; trusted?: string[]; proxy?: string[] },
      env: Record<string, string> = {},
    ) =>
      loadConfig({
        tomlSource: [
          "[http]",
          ...http,
          "[external_content]",
          ...(trusted === undefined
            ? []
            : [`trusted_origins = ${JSON.stringify(trusted)}`]),
          "[external_content.image_proxy]",
          ...proxy,
        ].join("\n"),
        env,
      }).external_content;

    it("trusts nobody and proxies nothing unless configured", () => {
      expect(loadConfig({ tomlSource: "", env: {} }).external_content).toEqual({
        trusted_origins: [],
        image_proxy: {
          allow_private_hosts: [],
          presign_expiry_seconds: 86_400,
          presign_align_seconds: 28_800,
        },
      });
    });

    it("takes bare origins and a leading wildcard label", () => {
      expect(
        load({
          trusted: [
            "https://img.example/",
            "http://IMG.example:8080",
            "https://*.example.com",
          ],
        }).trusted_origins,
      ).toEqual([
        "https://img.example",
        "http://img.example:8080",
        "https://*.example.com",
      ]);
    });

    it.each([
      ["a path", "https://img.example/a"],
      ["a query", "https://img.example/?a=1"],
      ["a bare *", "*"],
      ["* for the whole host", "https://*"],
      ["* inside a label", "https://img*.example"],
      ["* as an inner label", "https://img.*.example"],
      ["two leading wildcards", "https://*.*.example"],
      ["a bare host name", "img.example"],
      ["another scheme", "ftp://img.example"],
      ["credentials", "https://user@img.example"],
    ])("refuses %s as a trusted origin", (_, origin) => {
      expect(() => load({ trusted: [origin] })).toThrow(ConfigError);
    });

    it("takes a proxy origin on a subdomain of todou", () => {
      expect(
        load({ proxy: ['origin = "https://img.todou.test/"'] }).image_proxy
          .origin,
      ).toBe("https://img.todou.test");
    });

    const KEY = "external_content.image_proxy.origin";
    it.each([
      [
        "no public_origin",
        [],
        "https://img.test",
        `${KEY} requires http.public_origin`,
      ],
      [
        "todou's own host, whatever the port",
        ['public_origin = "https://todou.test"'],
        "https://todou.test:8443",
        `${KEY} must be a different host from http.public_origin`,
      ],
      [
        "another scheme",
        ['public_origin = "https://todou.test"'],
        "http://img.test",
        `${KEY} must use the same scheme as http.public_origin`,
      ],
      [
        "the user content host",
        [
          'public_origin = "https://todou.test"',
          'usercontent_origin = "https://uc.test"',
        ],
        "https://uc.test",
        `${KEY} must not be under http.usercontent_origin, which answers for every host below it`,
      ],
      [
        "a host under the user content host",
        [
          'public_origin = "https://todou.test"',
          'usercontent_origin = "https://uc.test"',
        ],
        "https://img.uc.test",
        `${KEY} must not be under http.usercontent_origin, which answers for every host below it`,
      ],
    ])("refuses a proxy origin with %s", (_, http, origin, message) => {
      expect(() => load({ http, proxy: [`origin = "${origin}"`] })).toThrow(
        new ConfigError(message),
      );
    });

    it("takes private hosts by name or address, lowercased", () => {
      expect(
        load({
          proxy: [
            'allow_private_hosts = ["IMG.corp.example", "10.0.0.5", "[::1]"]',
          ],
        }).image_proxy.allow_private_hosts,
      ).toEqual(["img.corp.example", "10.0.0.5", "[::1]"]);
    });

    it.each([
      "https://img.corp.example",
      "img.corp.example:8080",
      "img.corp.example/a",
      "*.corp.example",
      "2130706433",
    ])("refuses %s as a private host", (host) => {
      expect(() =>
        load({ proxy: [`allow_private_hosts = ["${host}"]`] }),
      ).toThrow(ConfigError);
    });

    it("needs the alignment window to be shorter than the expiry", () => {
      expect(() =>
        load({
          proxy: ["presign_expiry_seconds = 60", "presign_align_seconds = 60"],
        }),
      ).toThrow(/external_content\.image_proxy\.presign_align_seconds \(60\)/);
      expect(
        load({
          proxy: ["presign_expiry_seconds = 60", "presign_align_seconds = 0"],
        }).image_proxy.presign_align_seconds,
      ).toBe(0);
    });

    it("reads every key from the environment, over the TOML", () => {
      expect(
        load(
          {
            trusted: ["https://toml.example"],
            proxy: ['origin = "https://toml.test"'],
          },
          {
            TODOU_EXTERNAL_CONTENT_TRUSTED_ORIGINS:
              "https://a.example, https://b.example",
            TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_ORIGIN: "https://env.test",
            TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_ALLOW_PRIVATE_HOSTS:
              "img.corp.example",
            TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_PRESIGN_EXPIRY_SECONDS: "600",
            TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_PRESIGN_ALIGN_SECONDS: "60",
          },
        ),
      ).toEqual({
        trusted_origins: ["https://a.example", "https://b.example"],
        image_proxy: {
          origin: "https://env.test",
          allow_private_hosts: ["img.corp.example"],
          presign_expiry_seconds: 600,
          presign_align_seconds: 60,
        },
      });
    });
  });

  it("leaves the oidc internal address overrides unset by default", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.auth.oidc.internal_origin).toBeUndefined();
    expect(config.auth.oidc.token_endpoint).toBeUndefined();
    expect(config.auth.oidc.userinfo_endpoint).toBeUndefined();
    expect(config.auth.oidc.jwks_uri).toBeUndefined();
  });

  it("normalises auth.oidc.internal_origin and rejects non-origin shapes", () => {
    const config = loadConfig({
      tomlSource: '[auth.oidc]\ninternal_origin = "http://idp.internal:8080/"',
      env: {},
    });
    expect(config.auth.oidc.internal_origin).toBe("http://idp.internal:8080");
    for (const bad of [
      "idp.internal",
      "ftp://idp.internal",
      "http://idp.internal:8080/realms/x",
      "http://idp.internal:8080/?x=1",
      "http://user:pw@idp.internal:8080",
    ]) {
      expect(() =>
        loadConfig({
          tomlSource: `[auth.oidc]\ninternal_origin = "${bad}"`,
          env: {},
        }),
      ).toThrow(/internal_origin/);
    }
  });

  it("rejects single oidc endpoint overrides that are not http(s) URLs", () => {
    for (const key of ["token_endpoint", "userinfo_endpoint", "jwks_uri"]) {
      expect(() =>
        loadConfig({
          tomlSource: `[auth.oidc]\n${key} = "idp.internal/token"`,
          env: {},
        }),
      ).toThrow(new RegExp(key));
    }
  });

  it("lets TODOU_AUTH_OIDC_* env win for the internal address overrides", () => {
    const config = loadConfig({
      tomlSource: [
        "[auth.oidc]",
        'internal_origin = "http://from-toml.internal:8080"',
        'token_endpoint = "http://from-toml.internal:8080/token"',
        'userinfo_endpoint = "http://from-toml.internal:8080/userinfo"',
        'jwks_uri = "http://from-toml.internal:8080/jwks"',
      ].join("\n"),
      env: {
        TODOU_AUTH_OIDC_INTERNAL_ORIGIN: "http://from-env.internal:9090",
        TODOU_AUTH_OIDC_TOKEN_ENDPOINT: "http://from-env.internal:9090/t",
        TODOU_AUTH_OIDC_USERINFO_ENDPOINT: "http://from-env.internal:9090/u",
        TODOU_AUTH_OIDC_JWKS_URI: "http://from-env.internal:9090/j",
      },
    });
    expect(config.auth.oidc.internal_origin).toBe(
      "http://from-env.internal:9090",
    );
    expect(config.auth.oidc.token_endpoint).toBe(
      "http://from-env.internal:9090/t",
    );
    expect(config.auth.oidc.userinfo_endpoint).toBe(
      "http://from-env.internal:9090/u",
    );
    expect(config.auth.oidc.jwks_uri).toBe("http://from-env.internal:9090/j");
  });

  it("leaves auth.oidc.token_endpoint_auth_method unset by default", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.auth.oidc.token_endpoint_auth_method).toBeUndefined();
  });

  it("accepts both client authentication methods todou implements", () => {
    for (const method of ["client_secret_basic", "client_secret_post"]) {
      const config = loadConfig({
        tomlSource: `[auth.oidc]\ntoken_endpoint_auth_method = "${method}"`,
        env: {},
      });
      expect(config.auth.oidc.token_endpoint_auth_method).toBe(method);
    }
  });

  it("rejects a client authentication method todou does not implement", () => {
    let thrown: unknown;
    try {
      loadConfig({
        tomlSource:
          '[auth.oidc]\ntoken_endpoint_auth_method = "client_secret_jwt"',
        env: {},
      });
    } catch (cause) {
      thrown = cause;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    const message = String(thrown);
    expect(message).toContain("token_endpoint_auth_method");
    // Without this half the assertion also passes against z.string().
    expect(message).toContain("client_secret_basic");
  });

  it("lets TODOU_AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD win over TOML", () => {
    const config = loadConfig({
      tomlSource: [
        "[auth.oidc]",
        'token_endpoint = "http://from-toml.internal:8080/token"',
        'token_endpoint_auth_method = "client_secret_post"',
      ].join("\n"),
      env: {
        TODOU_AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD: "client_secret_basic",
      },
    });
    expect(config.auth.oidc.token_endpoint_auth_method).toBe(
      "client_secret_basic",
    );
    // One env name is a prefix of the other; neither may land on the other.
    expect(config.auth.oidc.token_endpoint).toBe(
      "http://from-toml.internal:8080/token",
    );
  });

  it("defaults trusted_proxies to loopback and splits the ENV form", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.http.trusted_proxies).toEqual(["127.0.0.1/32", "::1/128"]);
    expect(config.isTrustedPeer("127.0.0.1")).toBe(true);
    expect(config.isTrustedPeer("10.0.0.1")).toBe(false);

    const fromEnv = loadConfig({
      tomlSource: "",
      env: { TODOU_HTTP_TRUSTED_PROXIES: "10.0.0.0/8, 192.168.1.1" },
    });
    expect(fromEnv.http.trusted_proxies).toEqual(["10.0.0.0/8", "192.168.1.1"]);
    expect(fromEnv.isTrustedPeer("10.20.30.40")).toBe(true);
    expect(fromEnv.isTrustedPeer("127.0.0.1")).toBe(false);
  });

  it("rejects malformed trusted_proxies entries at startup", () => {
    for (const bad of ["proxy.internal", "10.0.0.0/33", "10.0.0.0/8/x"]) {
      expect(() =>
        loadConfig({
          tomlSource: `[http]\ntrusted_proxies = ["${bad}"]`,
          env: {},
        }),
      ).toThrow(ConfigError);
    }
  });

  it("fills database.pool defaults and reads overrides from ENV", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.database.pool).toEqual({
      max: 10,
      idle_timeout_ms: 10_000,
      connection_timeout_ms: 0,
    });
    const tuned = loadConfig({
      tomlSource: "",
      env: {
        TODOU_DATABASE_POOL_MAX: "25",
        TODOU_DATABASE_POOL_CONNECTION_TIMEOUT_MS: "3000",
      },
    });
    expect(tuned.database.pool.max).toBe(25);
    expect(tuned.database.pool.connection_timeout_ms).toBe(3000);
  });

  it("rejects non-database system URLs", () => {
    expect(() =>
      loadConfig({
        tomlSource: '[database]\nsystem = "mysql://nope"',
        env: {},
      }),
    ).toThrow(ConfigError);
  });

  it("requires url_template for dedicated placement", () => {
    expect(() =>
      loadConfig({
        tomlSource: '[database.projects]\nplacement = "dedicated"',
        env: {},
      }),
    ).toThrow(/url_template is required/);
  });

  it("defaults workers by placement: on for dedicated, off for shared", () => {
    const shared = loadConfig({ tomlSource: "", env: {} });
    expect(shared.database.projects.workers).toBe(false);

    const dedicated = loadConfig({
      tomlSource: [
        "[database.projects]",
        'placement = "dedicated"',
        "url_template = 'pglite://./data/projects/${project.id}'",
      ].join("\n"),
      env: {},
    });
    expect(dedicated.database.projects.workers).toBe(true);
  });

  it("lets an explicit workers value override the placement default", () => {
    const config = loadConfig({
      tomlSource: [
        "[database.projects]",
        'placement = "dedicated"',
        "url_template = 'pglite://./data/projects/${project.id}'",
        "workers = false",
      ].join("\n"),
      env: {},
    });
    expect(config.database.projects.workers).toBe(false);
  });

  it("compiles a dedicated template at load time", () => {
    const config = loadConfig({
      tomlSource: [
        "[database.projects]",
        'placement = "dedicated"',
        "url_template = 'pglite://./data/projects/${project.id}'",
      ].join("\n"),
      env: {},
    });
    expect(
      config.projectUrlFor?.({ id: 7, slug: "x", database_url: null }),
    ).toBe("pglite://./data/projects/7");
  });
});

describe("oidc providers", () => {
  const OIDC_HEAD = [
    "[http]",
    'public_origin = "https://todou.example"',
    "[auth]",
    'mode = "oidc"',
  ];
  const TOP = [
    "[auth.oidc]",
    'issuer = "https://auth.example.com"',
    'client_id = "todou"',
    'client_secret = "top-secret"',
  ];
  const provider = (id: string, ...extra: string[]) => [
    `[auth.oidc.providers.${id}]`,
    `issuer = "https://${id}.example.net/realms/x"`,
    'client_id = "todou"',
    `client_secret = "${id}-secret"`,
    ...extra,
  ];
  const load = (lines: string[], env: Record<string, string> = {}) =>
    loadConfig({ tomlSource: lines.join("\n"), env });

  it("makes [auth.oidc] alone the provider oidc, behaving as before", () => {
    const config = load([...OIDC_HEAD, ...TOP]);
    expect(config.oidcProviders).toHaveLength(1);
    const [only] = config.oidcProviders;
    expect(only?.id).toBe("oidc");
    expect(only?.callbackPath).toBe("/api/auth/callback");
    expect(only?.label).toBe("auth.example.com");
    expect(only?.settings).toBe(config.auth.oidc);
    expect(config.auth.oidc.issuer).toBe("https://auth.example.com");
    expect(config.auth.oidc.client_secret).toBe("top-secret");
    expect(config.auth.oidc.providers).toEqual({});
  });

  it("orders [auth.oidc] first, then the providers in file order", () => {
    const config = load([
      ...OIDC_HEAD,
      ...TOP,
      ...provider("zeta", 'label = "Zeta SSO"', "auto_create = false"),
      ...provider("alpha"),
    ]);
    expect(
      config.oidcProviders.map((p) => [p.id, p.label, p.callbackPath]),
    ).toEqual([
      ["oidc", "auth.example.com", "/api/auth/callback"],
      ["zeta", "Zeta SSO", "/api/auth/callback/zeta"],
      ["alpha", "alpha.example.net", "/api/auth/callback/alpha"],
    ]);
    const zeta = config.oidcProviders[1];
    expect(zeta?.settings.auto_create).toBe(false);
    // Nothing is inherited from [auth.oidc].
    expect(config.oidcProviders[2]?.settings.client_secret).toBe(
      "alpha-secret",
    );
  });

  it("takes providers alone, a provider may be called oidc then", () => {
    const config = load([...OIDC_HEAD, ...provider("oidc"), ...provider("b")]);
    expect(config.oidcProviders.map((p) => [p.id, p.callbackPath])).toEqual([
      ["oidc", "/api/auth/callback"],
      ["b", "/api/auth/callback/b"],
    ]);
  });

  it("refuses an id outside the pattern, in every mode", () => {
    for (const id of ["Cloud", "1cloud", "-x", "a".repeat(33), "c_d"]) {
      for (const head of [OIDC_HEAD, []]) {
        expect(() => load([...head, ...TOP, ...provider(id)])).toThrow(
          `auth.oidc.providers.${id}: a provider id is 1–32 lowercase letters, digits or "-", starting with a letter`,
        );
      }
    }
    expect(() =>
      load([...OIDC_HEAD, ...provider(`a${"-".repeat(31)}`)]),
    ).not.toThrow();
  });

  it("refuses a reserved id, in every mode", () => {
    for (const id of ["single", "forward", "legacy"]) {
      for (const head of [OIDC_HEAD, []]) {
        expect(() => load([...head, ...provider(id)])).toThrow(
          `auth.oidc.providers.${id}: "${id}" is reserved`,
        );
      }
    }
  });

  it("refuses providers.oidc beside an [auth.oidc] provider", () => {
    for (const head of [OIDC_HEAD, []]) {
      expect(() => load([...head, ...TOP, ...provider("oidc")])).toThrow(
        'auth.oidc.providers.oidc clashes with [auth.oidc], which is already the provider "oidc"',
      );
    }
  });

  it("names the provider's missing key in oidc mode only", () => {
    for (const key of ["issuer", "client_id", "client_secret"]) {
      const lines = [
        ...TOP,
        ...provider("cloud").filter((l) => !l.startsWith(key)),
      ];
      expect(() => load([...OIDC_HEAD, ...lines])).toThrow(
        `auth.oidc.providers.cloud.${key} is required when auth.mode is "oidc"`,
      );
      expect(() => load(lines)).not.toThrow();
    }
  });

  it("asks for auth.oidc.issuer when there is no provider at all", () => {
    expect(() => load(OIDC_HEAD)).toThrow(
      'auth.oidc.issuer is required when auth.mode is "oidc"',
    );
  });

  it("checks each provider's internal addresses in every mode", () => {
    expect(() =>
      load(provider("cloud", 'internal_origin = "http://idp.internal/x"')),
    ).toThrow("auth.oidc.providers.cloud.internal_origin");
    expect(() =>
      load(provider("cloud", 'jwks_uri = "idp.internal/jwks"')),
    ).toThrow("auth.oidc.providers.cloud.jwks_uri");
    const config = load([
      ...OIDC_HEAD,
      ...provider("cloud", 'internal_origin = "http://idp.internal:8080/"'),
    ]);
    expect(config.oidcProviders[0]?.settings.internal_origin).toBe(
      "http://idp.internal:8080",
    );
  });

  it("reads a provider's client_secret from its own variable", () => {
    const config = load(
      [
        ...OIDC_HEAD,
        ...provider("cloud-sso").filter((l) => !l.startsWith("client_secret")),
      ],
      { TODOU_AUTH_OIDC_PROVIDERS_CLOUD_SSO_CLIENT_SECRET: "from-env" },
    );
    expect(config.oidcProviders[0]?.settings.client_secret).toBe("from-env");
    const overridden = load([...OIDC_HEAD, ...provider("cloud-sso")], {
      TODOU_AUTH_OIDC_PROVIDERS_CLOUD_SSO_CLIENT_SECRET: "from-env",
    });
    expect(overridden.oidcProviders[0]?.settings.client_secret).toBe(
      "from-env",
    );
  });

  it("labels by the issuer's host unless told otherwise", () => {
    const config = load([...OIDC_HEAD, ...TOP], {
      TODOU_AUTH_OIDC_LABEL: "Example SSO",
    });
    expect(config.oidcProviders[0]?.label).toBe("Example SSO");
    const ported = load([
      ...OIDC_HEAD,
      ...provider("p").map((l) =>
        l.startsWith("issuer") ? 'issuer = "https://idp.example:8443/x"' : l,
      ),
    ]);
    expect(ported.oidcProviders[0]?.label).toBe("idp.example:8443");
  });

  it("lists no providers outside oidc mode", () => {
    expect(load([...TOP, ...provider("cloud")]).oidcProviders).toEqual([]);
  });
});

describe("compileUrlTemplate", () => {
  it("supports arbitrary logic inside ${}", () => {
    const resolve = compileUrlTemplate(
      "postgres://${project.id > 100 ? 'pg-b' : 'pg-a'}/todou_${project.id}",
    );
    expect(resolve({ id: 7, slug: "s" })).toBe("postgres://pg-a/todou_7");
    expect(resolve({ id: 101, slug: "s" })).toBe("postgres://pg-b/todou_101");
  });

  it("rejects templates that fail to compile", () => {
    expect(() => compileUrlTemplate("pglite://${")).toThrow(ConfigError);
  });

  it("rejects templates resolving to non-database URLs at startup", () => {
    expect(() =>
      compileUrlTemplate("http://example.com/${project.id}"),
    ).toThrow(ConfigError);
  });

  it("rejects templates that throw at resolution", () => {
    expect(() =>
      compileUrlTemplate("pglite://${project.missing.deep}"),
    ).toThrow(ConfigError);
  });
});

describe("storage.s3 config", () => {
  const S3_BASE = [
    "[storage]",
    'backend = "s3"',
    "[storage.s3]",
    'endpoint = "http://127.0.0.1:9000"',
    'bucket = "todou-test"',
    'access_key_id = "ak"',
    'secret_access_key = "sk"',
  ];

  it("stays inert on the default fs backend", () => {
    const config = loadConfig({ tomlSource: "", env: {} });
    expect(config.storage.backend).toBe("fs");
    expect(config.s3Credentials).toBeNull();
  });

  it("parses a full s3 block with defaults filled in", () => {
    const config = loadConfig({ tomlSource: S3_BASE.join("\n"), env: {} });
    expect(config.storage.s3.region).toBe("us-east-1");
    expect(config.storage.s3.force_path_style).toBe(true);
    expect(config.storage.s3.presign_expiry_seconds).toBe(86_400);
    expect(config.storage.s3.presign_align_seconds).toBe(28_800);
    expect(config.storage.s3.upload_expiry_seconds).toBe(3600);
    expect(config.storage.s3.request_timeout_ms).toBe(30_000);
    expect(config.storage.s3.retries).toBe(3);
  });

  it("reads presign_align_seconds from TODOU_STORAGE_S3_PRESIGN_ALIGN_SECONDS", () => {
    const config = loadConfig({
      tomlSource: S3_BASE.join("\n"),
      env: { TODOU_STORAGE_S3_PRESIGN_ALIGN_SECONDS: "3600" },
    });
    expect(config.storage.s3.presign_align_seconds).toBe(3600);
  });

  // T-934: only the operator knows whether the bucket answers CORS.
  it("reads browser_cors, off unless the operator turns it on", () => {
    const off = loadConfig({ tomlSource: S3_BASE.join("\n"), env: {} });
    expect(off.storage.s3.browser_cors).toBe(false);
    const fromToml = loadConfig({
      tomlSource: [...S3_BASE, "browser_cors = true"].join("\n"),
      env: {},
    });
    expect(fromToml.storage.s3.browser_cors).toBe(true);
    const fromEnv = loadConfig({
      tomlSource: S3_BASE.join("\n"),
      env: { TODOU_STORAGE_S3_BROWSER_CORS: "true" },
    });
    expect(fromEnv.storage.s3.browser_cors).toBe(true);
  });

  // A link signed at the end of a window carries the window's start as its
  // date, so a window as long as the expiry would hand out dead links.
  it("rejects an alignment window not shorter than the expiry", () => {
    for (const align of [300, 600]) {
      const toml = [
        ...S3_BASE,
        "presign_expiry_seconds = 300",
        `presign_align_seconds = ${align}`,
      ].join("\n");
      expect(() => loadConfig({ tomlSource: toml, env: {} })).toThrow(
        new RegExp(
          `storage\\.s3\\.presign_align_seconds \\(${align}\\) must be less ` +
            "than presign_expiry_seconds \\(300\\)",
        ),
      );
    }
  });

  it("loads a short expiry once alignment is turned off", () => {
    const toml = [
      ...S3_BASE,
      "presign_expiry_seconds = 300",
      "presign_align_seconds = 0",
    ].join("\n");
    const config = loadConfig({ tomlSource: toml, env: {} });
    expect(config.storage.s3.presign_expiry_seconds).toBe(300);
    expect(config.storage.s3.presign_align_seconds).toBe(0);
  });

  it("requires endpoint and bucket when backend is s3", () => {
    for (const missing of ["endpoint", "bucket"]) {
      const toml = S3_BASE.filter((l) => !l.startsWith(missing)).join("\n");
      expect(() => loadConfig({ tomlSource: toml, env: {} })).toThrow(
        new RegExp(`storage\\.s3\\.${missing} is required`),
      );
    }
  });

  it("rejects a non-http endpoint", () => {
    const toml = S3_BASE.map((l) =>
      l.startsWith("endpoint") ? 'endpoint = "ftp://oops"' : l,
    ).join("\n");
    expect(() => loadConfig({ tomlSource: toml, env: {} })).toThrow(
      ConfigError,
    );
  });

  it("defaults public_endpoint to endpoint, trimming trailing slashes", () => {
    const toml = S3_BASE.map((l) =>
      l.startsWith("endpoint") ? 'endpoint = "http://127.0.0.1:9000//"' : l,
    ).join("\n");
    const config = loadConfig({ tomlSource: toml, env: {} });
    expect(config.storage.s3.endpoint).toBe("http://127.0.0.1:9000");
    expect(config.storage.s3.public_endpoint).toBe("http://127.0.0.1:9000");
  });

  it("keeps an explicit public_endpoint", () => {
    const toml = [...S3_BASE, 'public_endpoint = "https://files.example.com"'];
    const config = loadConfig({ tomlSource: toml.join("\n"), env: {} });
    expect(config.storage.s3.public_endpoint).toBe("https://files.example.com");
  });

  it("normalizes a key_prefix to end with a slash", () => {
    const toml = [...S3_BASE, 'key_prefix = "todou/prod"'];
    const config = loadConfig({ tomlSource: toml.join("\n"), env: {} });
    expect(config.storage.s3.key_prefix).toBe("todou/prod/");
  });

  it("labels TOML credentials as config", () => {
    const config = loadConfig({ tomlSource: S3_BASE.join("\n"), env: {} });
    expect(config.s3Credentials).toEqual({
      accessKeyId: "ak",
      secretAccessKey: "sk",
      source: "config",
    });
  });

  it("lets TODOU_STORAGE_S3_* env win over TOML and labels it", () => {
    const config = loadConfig({
      tomlSource: S3_BASE.join("\n"),
      env: {
        TODOU_STORAGE_S3_ACCESS_KEY_ID: "env-ak",
        TODOU_STORAGE_S3_SECRET_ACCESS_KEY: "env-sk",
      },
    });
    expect(config.s3Credentials).toEqual({
      accessKeyId: "env-ak",
      secretAccessKey: "env-sk",
      source: "env:TODOU_*",
    });
  });

  it("falls back to AWS_* env, carrying the session token", () => {
    const toml = S3_BASE.filter((l) => !l.startsWith("access_key_id")).filter(
      (l) => !l.startsWith("secret_access_key"),
    );
    const config = loadConfig({
      tomlSource: toml.join("\n"),
      env: {
        AWS_ACCESS_KEY_ID: "aws-ak",
        AWS_SECRET_ACCESS_KEY: "aws-sk",
        AWS_SESSION_TOKEN: "aws-st",
      },
    });
    expect(config.s3Credentials).toEqual({
      accessKeyId: "aws-ak",
      secretAccessKey: "aws-sk",
      sessionToken: "aws-st",
      source: "env:AWS_*",
    });
  });

  it("rejects s3 backend with no resolvable credentials", () => {
    const toml = S3_BASE.filter((l) => !l.startsWith("access_key_id")).filter(
      (l) => !l.startsWith("secret_access_key"),
    );
    expect(() => loadConfig({ tomlSource: toml.join("\n"), env: {} })).toThrow(
      /credentials missing/,
    );
  });

  it("half-configured TOML credentials fall through to the error", () => {
    const toml = S3_BASE.filter((l) => !l.startsWith("secret_access_key"));
    expect(() => loadConfig({ tomlSource: toml.join("\n"), env: {} })).toThrow(
      /credentials missing/,
    );
  });
});
