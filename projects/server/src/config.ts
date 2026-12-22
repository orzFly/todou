import { resolve } from "node:path";
import {
  ConfigError,
  flexibleBool,
  loadTomlConfig,
  readTomlDocument,
} from "@todou/shared/config";
import { z } from "zod";
import { compileTrustedProxies, type TrustedPeerCheck } from "./http/proxy.ts";

export { ConfigError };

/** Client authentication methods todou implements, in the order negotiation
 *  prefers them: a declaration naming both lands on post, which is what
 *  openid-client has always sent. Implementing a new method means adding it
 *  here, so the configurable values and the negotiation candidates can never
 *  drift apart. */
export const CLIENT_AUTH_METHODS = [
  "client_secret_post",
  "client_secret_basic",
] as const;

// ENV delivers one comma-separated string; TOML delivers an array.
const stringList = z.preprocess(
  (v) =>
    typeof v === "string"
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "")
      : v,
  z.array(z.string()),
);

// Matched against the part after an email's last "@", lowercased.
const emailDomains = stringList
  .transform((list) =>
    list.map((d) => d.trim().toLowerCase().replace(/^@/, "")),
  )
  .default([]);

/** One OIDC client: `[auth.oidc]` itself, or a `[auth.oidc.providers.<id>]`.
 *  Nothing is inherited between them — each provider's admission and
 *  auto_create are its own. */
const OidcClientSchema = z.object({
  label: z.string().optional(),
  issuer: z.string().optional(),
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  scopes: z.string().default("openid profile email"),
  login_claim: z.string().default("preferred_username"),
  auto_create: flexibleBool.default(true),
  // Admission, checked on every login before an account is looked up or
  // created. Empty admits whoever the IdP authenticates.
  require_email_verified: flexibleBool.default(false),
  allowed_email_domains: emailDomains,
  allowed_groups: stringList.default([]),
  groups_claim: z.string().default("groups"),
  // Only the endpoints this server dials itself may move to a
  // cluster-internal address: the browser cannot reach one, and `issuer` is
  // compared verbatim against the ID token's `iss`. Paths stay as discovery
  // published them, so an IdP upgrade that moves them does not strand the
  // setting.
  internal_origin: z.string().optional(),
  // Escape hatch for deployments whose internal paths differ from the
  // published ones; each wins over internal_origin.
  token_endpoint: z.string().optional(),
  userinfo_endpoint: z.string().optional(),
  jwks_uri: z.string().optional(),
  // Overrides what the IdP's metadata declares, which can disagree with what
  // it accepts in either direction.
  token_endpoint_auth_method: z.enum(CLIENT_AUTH_METHODS).optional(),
});

export type OidcClientSettings = z.infer<typeof OidcClientSchema>;

export type OidcProvider = {
  id: string;
  label: string;
  /** "/api/auth/callback" (id oidc) or "/api/auth/callback/<id>". */
  callbackPath: string;
  settings: OidcClientSettings & {
    issuer: string;
    client_id: string;
    client_secret: string;
  };
};

/** Provider names the identity table uses for something other than a
 *  configured OIDC client. */
export const RESERVED_PROVIDER_IDS = ["single", "forward", "legacy"] as const;
export const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

const ConfigSchema = z.object({
  auth: z
    .object({
      mode: z.enum(["single", "oidc", "forward"]).default("single"),
      // Tri-state: absent = on where public_origin is https, else per request
      // (https carries Secure, http does not).
      cookie_secure: flexibleBool.optional(),
      oidc: OidcClientSchema.extend({
        providers: z.record(z.string(), OidcClientSchema).default({}),
      }).prefault({}),
      forward: z
        .object({
          user_header: z.string().optional(),
          // Unset keeps the normalized username as the subject.
          subject_header: z.string().optional(),
          migrate_legacy_subjects: flexibleBool.default(false),
          name_header: z.string().optional(),
          email_header: z.string().optional(),
          auto_create: flexibleBool.default(true),
          // Admission, checked on every request. A proxy asserts no
          // verified-email flag, so there is no require_email_verified.
          groups_header: z.string().optional(),
          allowed_email_domains: emailDomains,
          allowed_groups: stringList.default([]),
        })
        .prefault({}),
    })
    .prefault({}),
  http: z
    .object({
      port: z.coerce.number().int().min(1).max(65535).default(8637),
      static_dir: z.string().optional(),
      // Directory of packed CLI artifacts (scripts/pack-cli.sh) served by
      // /api/cli. Unset disables the endpoints entirely.
      cli_dist_dir: z.string().optional(),
      compression: flexibleBool.default(true),
      // Bounds every API request body except the multipart upload routes,
      // which get storage.max_upload_mb instead. Spec pushes travel as
      // JSON, so this needs generous headroom over typical issue bodies.
      max_json_body_mb: z.coerce.number().positive().default(4),
      public_origin: z.string().optional(),
      // The separate site HTML, XML and SVG attachments run on, one
      // subdomain per card (T-873). Unset keeps them on todou's own origin,
      // sandboxed to an opaque one.
      usercontent_origin: z.string().optional(),
      trusted_proxies: stringList.default(["127.0.0.1/32", "::1/128"]),
    })
    .prefault({}),
  database: z
    .object({
      system: z.string().default("pglite://./data/system"),
      auto_migrate: flexibleBool.optional(),
      projects: z
        .object({
          placement: z.enum(["shared", "dedicated"]).default("shared"),
          url_template: z.string().optional(),
          max_open: z.coerce.number().int().min(1).default(8),
          // Placement-dependent default, resolved in loadConfig: dedicated
          // deployments get worker-hosted PGlite unless opted out.
          workers: flexibleBool.optional(),
        })
        .prefault({}),
      // Applied to every postgres:// pool (system and dedicated project
      // databases); pglite ignores it. Defaults mirror pg's own.
      pool: z
        .object({
          max: z.coerce.number().int().min(1).default(10),
          idle_timeout_ms: z.coerce.number().int().min(0).default(10_000),
          connection_timeout_ms: z.coerce.number().int().min(0).default(0),
        })
        .prefault({}),
    })
    .prefault({}),
  storage: z
    .object({
      backend: z.enum(["fs", "s3"]).default("fs"),
      path: z.string().default("./data/attachments"),
      max_upload_mb: z.coerce.number().positive().default(20),
      s3: z
        .object({
          endpoint: z.string().default(""),
          // Presign target. Signatures are host-bound, so URLs handed to
          // browsers must be signed for the endpoint browsers actually
          // reach; empty falls back to `endpoint`.
          public_endpoint: z.string().default(""),
          region: z.string().default("us-east-1"),
          bucket: z.string().default(""),
          key_prefix: z.string().default(""),
          // Self-hosted stores (MinIO) generally lack the wildcard DNS
          // that virtual-host style needs.
          force_path_style: flexibleBool.default(true),
          access_key_id: z.string().default(""),
          secret_access_key: z.string().default(""),
          presign_expiry_seconds: z.coerce
            .number()
            .int()
            .positive()
            .default(86_400),
          // Download presigns are dated at the start of a window this long,
          // so one attachment keeps one URL — and a browser's cached copy —
          // for the whole window (T-932). 0 signs at the current second.
          presign_align_seconds: z.coerce.number().int().min(0).default(28_800),
          // Whether the bucket's CORS policy admits the web app's GETs. Only
          // the operator knows, and a wrong `true` fails in the browser, out
          // of the server's sight: so it is off until they say so, and then
          // a script's `/raw` read goes to the store as well (T-934).
          browser_cors: flexibleBool.default(false),
          // PUT presigns get a longer window: expiry is checked when the
          // upload starts, and slow links need room before that.
          upload_expiry_seconds: z.coerce
            .number()
            .int()
            .positive()
            .default(3600),
          request_timeout_ms: z.coerce
            .number()
            .int()
            .positive()
            .default(30_000),
          retries: z.coerce.number().int().min(0).default(3),
        })
        .prefault({}),
    })
    .prefault({}),
  // What a card may load from other hosts (T-1021).
  external_content: z
    .object({
      // Loaded without asking the reader, by the browser itself: images and
      // embedded HTML pages alike.
      trusted_origins: stringList.default([]),
      image_proxy: z
        .object({
          // The host the proxy answers on. Unset is off: the server then
          // requests no address a user wrote.
          origin: z.string().optional(),
          // Exempt from the public-address check, by exact host name.
          allow_private_hosts: stringList.default([]),
          // The same two settings as storage.s3's, with the same meaning.
          presign_expiry_seconds: z.coerce
            .number()
            .int()
            .positive()
            .default(86_400),
          presign_align_seconds: z.coerce.number().int().min(0).default(28_800),
        })
        .prefault({}),
    })
    .prefault({}),
});

export type Config = z.infer<typeof ConfigSchema> & {
  projectUrlFor: ((project: ProjectRouteInfo) => string) | null;
  /** Compiled from http.trusted_proxies at load, like projectUrlFor.
   *  `.rules` exposes the compiled BlockList entries for the startup line. */
  isTrustedPeer: TrustedPeerCheck;
  /** Resolved at load; null unless storage.backend is "s3". */
  s3Credentials: S3Credentials | null;
  /**
   * The OIDC providers in order in oidc mode; empty in the other modes.
   * Computed in loadConfig, and each object keeps its identity for the life
   * of this Config: the discovery cache is keyed by it.
   */
  oidcProviders: readonly OidcProvider[];
};

export type S3Credentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Which of the three sources supplied the key pair — safe to log. */
  source: "config" | "env:TODOU_*" | "env:AWS_*";
};

export type ProjectRouteInfo = {
  id: number;
  slug: string;
  database_url?: string | null;
};

const DB_URL_PATTERN = /^(pglite|postgres(ql)?):\/\/.+/;

export function isValidDbUrl(url: string): boolean {
  return DB_URL_PATTERN.test(url);
}

/**
 * The template is admin-trusted config, compiled once at startup as a JS
 * template literal with `project` in scope, so routing logic (id ranges,
 * custom sharding) is expressible inline: e.g.
 * "postgres://${project.id > 100 ? 'pg-b' : 'pg-a'}/todou_${project.id}".
 */
export function compileUrlTemplate(
  template: string,
): (project: ProjectRouteInfo) => string {
  let fn: (project: ProjectRouteInfo) => unknown;
  try {
    fn = new Function("project", `"use strict"; return \`${template}\`;`) as (
      project: ProjectRouteInfo,
    ) => unknown;
  } catch (cause) {
    throw new ConfigError(
      `invalid database.projects.url_template: ${String(cause)}`,
    );
  }
  const resolve = (project: ProjectRouteInfo): string => {
    let url: unknown;
    try {
      url = fn(project);
    } catch (cause) {
      throw new ConfigError(
        `url_template threw for project ${project.id}: ${String(cause)}`,
      );
    }
    if (typeof url !== "string" || !isValidDbUrl(url)) {
      throw new ConfigError(
        `url_template resolved to an invalid database URL for project ${project.id}: ${String(url)}`,
      );
    }
    return url;
  };
  // Smoke-resolve a dummy project so syntax, runtime, and URL-shape errors
  // all surface at startup instead of on first project access.
  resolve({ id: 1, slug: "smoke-test" });
  return resolve;
}

function bareOrigin(value: string, key: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${key} must be an http(s) origin`);
  }
  if (
    !/^https?:$/.test(parsed.protocol) ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new ConfigError(
      `${key} must be a bare http(s) origin (no path, query, or credentials)`,
    );
  }
  return parsed.origin;
}

/**
 * The checks a user content origin has to pass (T-873). Whether the two
 * hosts share a registrable domain takes the Public Suffix List to answer,
 * so siblings such as `uc.corp.example` and `todou.corp.example` pass here,
 * and docs/deploy.md carries that rule instead.
 */
function usercontentOrigin(
  value: string,
  publicOrigin: string | undefined,
): string {
  const key = "http.usercontent_origin";
  const origin = bareOrigin(value, key);
  // The frames' `frame-ancestors` and the way back from a top-level visit
  // are both spelled with it.
  if (publicOrigin === undefined) {
    throw new ConfigError(`${key} requires http.public_origin`);
  }
  const uc = new URL(origin);
  // Its cookie is `Secure`, which a browser takes over plain HTTP only from
  // a host it already treats as a secure context.
  if (
    uc.protocol === "http:" &&
    uc.hostname !== "localhost" &&
    !uc.hostname.endsWith(".localhost")
  ) {
    throw new ConfigError(`${key} must be https (http only on localhost)`);
  }
  // On todou's own site, its pages could write cookies onto todou's domain,
  // and SameSite would not tell their requests from todou's. A single label
  // is never the parent here: with no suffix list entry it is a public
  // suffix of its own, so `localhost` and `todou.localhost` are two sites.
  const todou = new URL(publicOrigin).hostname;
  const under = (child: string, parent: string) =>
    parent.includes(".") && child.endsWith(`.${parent}`);
  if (
    uc.hostname === todou ||
    under(uc.hostname, todou) ||
    under(todou, uc.hostname)
  ) {
    throw new ConfigError(
      `${key} must be a different site from http.public_origin`,
    );
  }
  return origin;
}

/**
 * A trusted origin is written into three policies as it stands (T-1021), so
 * the only spelling besides a bare origin is CSP's own leading `*.`. The URL
 * parser takes a `*` anywhere in a host, which no policy reads as a wildcard.
 */
function trustedOrigin(value: string): string {
  const key = "external_content.trusted_origins";
  const origin = bareOrigin(value, key);
  const host = new URL(origin).hostname;
  if (host.replace(/^\*\./, "").includes("*")) {
    throw new ConfigError(
      `${key}: "*" is allowed only as a leading "*." (https://*.example.com)`,
    );
  }
  return origin;
}

function imageProxyOrigin(
  value: string,
  publicOrigin: string | undefined,
  usercontent: string | undefined,
): string {
  const key = "external_content.image_proxy.origin";
  const origin = bareOrigin(value, key);
  if (publicOrigin === undefined) {
    throw new ConfigError(`${key} requires http.public_origin`);
  }
  const proxy = new URL(origin);
  const todou = new URL(publicOrigin);
  // By host name, not by origin: the server tells the two apart by the name,
  // and cookies reach every port of a host.
  if (proxy.hostname === todou.hostname) {
    throw new ConfigError(
      `${key} must be a different host from http.public_origin`,
    );
  }
  // An https page does not load http images, and the other way round means
  // one of the two addresses is wrong.
  if (proxy.protocol !== todou.protocol) {
    throw new ConfigError(
      `${key} must use the same scheme as http.public_origin`,
    );
  }
  if (usercontent !== undefined) {
    const uc = new URL(usercontent).hostname;
    if (proxy.hostname === uc || proxy.hostname.endsWith(`.${uc}`)) {
      throw new ConfigError(
        `${key} must not be under http.usercontent_origin, which answers for every host below it`,
      );
    }
  }
  return origin;
}

function privateHost(value: string): string {
  const key = "external_content.image_proxy.allow_private_hosts";
  let host: string;
  try {
    host = new URL(`http://${value}`).hostname;
  } catch {
    host = "";
  }
  // Spelled some other way than the URL parser would, it would never match.
  if (host === "" || host !== value.toLowerCase() || host.includes("*")) {
    throw new ConfigError(
      `${key}: ${JSON.stringify(value)} must be a host name or an address, with no scheme, port or path`,
    );
  }
  return host;
}

/**
 * A link signed late in a window still carries the window's start as its
 * date, so a window as long as the expiry would hand out dead links.
 */
function checkPresignWindow(
  settings: { presign_expiry_seconds: number; presign_align_seconds: number },
  prefix: string,
): void {
  if (
    settings.presign_align_seconds > 0 &&
    settings.presign_align_seconds >= settings.presign_expiry_seconds
  ) {
    throw new ConfigError(
      `${prefix}.presign_align_seconds (${settings.presign_align_seconds}) must ` +
        `be less than presign_expiry_seconds (${settings.presign_expiry_seconds}), ` +
        "or 0 to sign at the current time",
    );
  }
}

function absoluteHttpUrl(value: string, key: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ConfigError(`${key} must be an absolute http(s) URL`);
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new ConfigError(`${key} must be an absolute http(s) URL`);
  }
}

/** ENV names → config paths. ENV always wins over TOML. */
const ENV_MAP: Array<[string, string[]]> = [
  ["TODOU_AUTH_MODE", ["auth", "mode"]],
  ["TODOU_HTTP_PORT", ["http", "port"]],
  ["TODOU_HTTP_STATIC_DIR", ["http", "static_dir"]],
  ["TODOU_HTTP_CLI_DIST_DIR", ["http", "cli_dist_dir"]],
  ["TODOU_HTTP_COMPRESSION", ["http", "compression"]],
  ["TODOU_HTTP_MAX_JSON_BODY_MB", ["http", "max_json_body_mb"]],
  ["TODOU_DATABASE_SYSTEM", ["database", "system"]],
  ["TODOU_DATABASE_AUTO_MIGRATE", ["database", "auto_migrate"]],
  ["TODOU_DATABASE_PROJECTS_PLACEMENT", ["database", "projects", "placement"]],
  [
    "TODOU_DATABASE_PROJECTS_URL_TEMPLATE",
    ["database", "projects", "url_template"],
  ],
  ["TODOU_DATABASE_PROJECTS_MAX_OPEN", ["database", "projects", "max_open"]],
  ["TODOU_DATABASE_PROJECTS_WORKERS", ["database", "projects", "workers"]],
  ["TODOU_STORAGE_BACKEND", ["storage", "backend"]],
  ["TODOU_STORAGE_PATH", ["storage", "path"]],
  ["TODOU_STORAGE_MAX_UPLOAD_MB", ["storage", "max_upload_mb"]],
  ["TODOU_HTTP_PUBLIC_ORIGIN", ["http", "public_origin"]],
  ["TODOU_HTTP_USERCONTENT_ORIGIN", ["http", "usercontent_origin"]],
  ["TODOU_HTTP_TRUSTED_PROXIES", ["http", "trusted_proxies"]],
  ["TODOU_AUTH_COOKIE_SECURE", ["auth", "cookie_secure"]],
  ["TODOU_AUTH_OIDC_LABEL", ["auth", "oidc", "label"]],
  ["TODOU_AUTH_OIDC_ISSUER", ["auth", "oidc", "issuer"]],
  ["TODOU_AUTH_OIDC_CLIENT_ID", ["auth", "oidc", "client_id"]],
  ["TODOU_AUTH_OIDC_CLIENT_SECRET", ["auth", "oidc", "client_secret"]],
  ["TODOU_AUTH_OIDC_SCOPES", ["auth", "oidc", "scopes"]],
  ["TODOU_AUTH_OIDC_LOGIN_CLAIM", ["auth", "oidc", "login_claim"]],
  ["TODOU_AUTH_OIDC_AUTO_CREATE", ["auth", "oidc", "auto_create"]],
  [
    "TODOU_AUTH_OIDC_REQUIRE_EMAIL_VERIFIED",
    ["auth", "oidc", "require_email_verified"],
  ],
  [
    "TODOU_AUTH_OIDC_ALLOWED_EMAIL_DOMAINS",
    ["auth", "oidc", "allowed_email_domains"],
  ],
  ["TODOU_AUTH_OIDC_ALLOWED_GROUPS", ["auth", "oidc", "allowed_groups"]],
  ["TODOU_AUTH_OIDC_GROUPS_CLAIM", ["auth", "oidc", "groups_claim"]],
  ["TODOU_AUTH_OIDC_INTERNAL_ORIGIN", ["auth", "oidc", "internal_origin"]],
  ["TODOU_AUTH_OIDC_TOKEN_ENDPOINT", ["auth", "oidc", "token_endpoint"]],
  ["TODOU_AUTH_OIDC_USERINFO_ENDPOINT", ["auth", "oidc", "userinfo_endpoint"]],
  ["TODOU_AUTH_OIDC_JWKS_URI", ["auth", "oidc", "jwks_uri"]],
  [
    "TODOU_AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD",
    ["auth", "oidc", "token_endpoint_auth_method"],
  ],
  ["TODOU_AUTH_FORWARD_USER_HEADER", ["auth", "forward", "user_header"]],
  ["TODOU_AUTH_FORWARD_NAME_HEADER", ["auth", "forward", "name_header"]],
  ["TODOU_AUTH_FORWARD_EMAIL_HEADER", ["auth", "forward", "email_header"]],
  ["TODOU_AUTH_FORWARD_AUTO_CREATE", ["auth", "forward", "auto_create"]],
  ["TODOU_AUTH_FORWARD_SUBJECT_HEADER", ["auth", "forward", "subject_header"]],
  [
    "TODOU_AUTH_FORWARD_MIGRATE_LEGACY_SUBJECTS",
    ["auth", "forward", "migrate_legacy_subjects"],
  ],
  ["TODOU_AUTH_FORWARD_GROUPS_HEADER", ["auth", "forward", "groups_header"]],
  [
    "TODOU_AUTH_FORWARD_ALLOWED_EMAIL_DOMAINS",
    ["auth", "forward", "allowed_email_domains"],
  ],
  ["TODOU_AUTH_FORWARD_ALLOWED_GROUPS", ["auth", "forward", "allowed_groups"]],
  ["TODOU_DATABASE_POOL_MAX", ["database", "pool", "max"]],
  [
    "TODOU_DATABASE_POOL_IDLE_TIMEOUT_MS",
    ["database", "pool", "idle_timeout_ms"],
  ],
  [
    "TODOU_DATABASE_POOL_CONNECTION_TIMEOUT_MS",
    ["database", "pool", "connection_timeout_ms"],
  ],
  ["TODOU_STORAGE_S3_ENDPOINT", ["storage", "s3", "endpoint"]],
  ["TODOU_STORAGE_S3_PUBLIC_ENDPOINT", ["storage", "s3", "public_endpoint"]],
  ["TODOU_STORAGE_S3_REGION", ["storage", "s3", "region"]],
  ["TODOU_STORAGE_S3_BUCKET", ["storage", "s3", "bucket"]],
  ["TODOU_STORAGE_S3_KEY_PREFIX", ["storage", "s3", "key_prefix"]],
  ["TODOU_STORAGE_S3_FORCE_PATH_STYLE", ["storage", "s3", "force_path_style"]],
  ["TODOU_STORAGE_S3_ACCESS_KEY_ID", ["storage", "s3", "access_key_id"]],
  [
    "TODOU_STORAGE_S3_SECRET_ACCESS_KEY",
    ["storage", "s3", "secret_access_key"],
  ],
  [
    "TODOU_STORAGE_S3_PRESIGN_EXPIRY_SECONDS",
    ["storage", "s3", "presign_expiry_seconds"],
  ],
  [
    "TODOU_STORAGE_S3_PRESIGN_ALIGN_SECONDS",
    ["storage", "s3", "presign_align_seconds"],
  ],
  ["TODOU_STORAGE_S3_BROWSER_CORS", ["storage", "s3", "browser_cors"]],
  [
    "TODOU_STORAGE_S3_UPLOAD_EXPIRY_SECONDS",
    ["storage", "s3", "upload_expiry_seconds"],
  ],
  [
    "TODOU_STORAGE_S3_REQUEST_TIMEOUT_MS",
    ["storage", "s3", "request_timeout_ms"],
  ],
  ["TODOU_STORAGE_S3_RETRIES", ["storage", "s3", "retries"]],
  [
    "TODOU_EXTERNAL_CONTENT_TRUSTED_ORIGINS",
    ["external_content", "trusted_origins"],
  ],
  [
    "TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_ORIGIN",
    ["external_content", "image_proxy", "origin"],
  ],
  [
    "TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_ALLOW_PRIVATE_HOSTS",
    ["external_content", "image_proxy", "allow_private_hosts"],
  ],
  [
    "TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_PRESIGN_EXPIRY_SECONDS",
    ["external_content", "image_proxy", "presign_expiry_seconds"],
  ],
  [
    "TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_PRESIGN_ALIGN_SECONDS",
    ["external_content", "image_proxy", "presign_align_seconds"],
  ],
];

/**
 * The config file as a document for `loadConfig`: `--config`'s file, which
 * has to be readable, or else ./todou.toml, which need not exist.
 */
export function readConfigDocument(
  configPath?: string,
): Promise<Record<string, unknown>> {
  return readTomlDocument(
    configPath ?? "./todou.toml",
    configPath === undefined,
  );
}

export function loadConfig(options?: {
  document?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  tomlSource?: string;
}): Config {
  const config = loadTomlConfig({
    schema: ConfigSchema,
    document: options?.document,
    tomlSource: options?.tomlSource,
    envMap: (raw) => [...ENV_MAP, ...providerSecretEnv(raw)],
    env: options?.env,
  });

  // serveStatic resolves a relative root against the process CWD, which in
  // production is the state directory rather than the checkout. Absolutising
  // here keeps the setting independent of where the server was launched from.
  if (config.http.static_dir !== undefined) {
    config.http.static_dir = resolve(config.http.static_dir);
  }
  if (config.http.cli_dist_dir !== undefined) {
    config.http.cli_dist_dir = resolve(config.http.cli_dist_dir);
  }

  const { providers, ...topClient } = config.auth.oidc;
  const topIsProvider = OIDC_REQUIRED_KEYS.some(
    (key) => topClient[key] !== undefined && topClient[key] !== "",
  );
  for (const id of Object.keys(providers)) {
    if (!PROVIDER_ID_PATTERN.test(id)) {
      throw new ConfigError(
        `auth.oidc.providers.${id}: a provider id is 1–32 lowercase letters, digits or "-", starting with a letter`,
      );
    }
    if ((RESERVED_PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new ConfigError(`auth.oidc.providers.${id}: "${id}" is reserved`);
    }
  }
  if (topIsProvider && providers.oidc !== undefined) {
    throw new ConfigError(
      'auth.oidc.providers.oidc clashes with [auth.oidc], which is already the provider "oidc"',
    );
  }

  if (config.auth.mode === "oidc") {
    if (topIsProvider) {
      for (const key of OIDC_REQUIRED_KEYS) {
        if (!topClient[key]) {
          throw new ConfigError(
            `auth.oidc.${key} is required when auth.mode is "oidc"`,
          );
        }
      }
    }
    for (const [id, client] of Object.entries(providers)) {
      for (const key of OIDC_REQUIRED_KEYS) {
        if (!client[key]) {
          throw new ConfigError(
            `auth.oidc.providers.${id}.${key} is required when auth.mode is "oidc"`,
          );
        }
      }
    }
    if (!topIsProvider && Object.keys(providers).length === 0) {
      throw new ConfigError(
        'auth.oidc.issuer is required when auth.mode is "oidc"',
      );
    }
    // The redirect_uri is built from it. Derived from the request instead,
    // it would name whatever host the client put in Host, and an IdP that
    // matches redirect URIs loosely would deliver the code there (T-644).
    if (!config.http.public_origin) {
      throw new ConfigError(
        'http.public_origin is required when auth.mode is "oidc"',
      );
    }
  }
  if (config.auth.mode === "forward" && !config.auth.forward.user_header) {
    throw new ConfigError(
      'auth.forward.user_header is required when auth.mode is "forward"',
    );
  }
  if (config.auth.mode === "forward") {
    const forward = config.auth.forward;
    // Header names are case-insensitive. One header for both would make the
    // subject a case-sensitive username — still reissuable.
    if (
      forward.subject_header !== undefined &&
      forward.subject_header.toLowerCase() ===
        forward.user_header?.toLowerCase()
    ) {
      throw new ConfigError(
        "auth.forward.subject_header must name a different header than user_header",
      );
    }
    if (forward.migrate_legacy_subjects && !forward.subject_header) {
      throw new ConfigError(
        "auth.forward.migrate_legacy_subjects requires auth.forward.subject_header",
      );
    }
  }
  // Without the header to read, the setting would refuse everybody — a
  // lockout that looks like a broken proxy rather than a config mistake.
  if (config.auth.mode === "forward") {
    const forward = config.auth.forward;
    if (forward.allowed_groups.length > 0 && !forward.groups_header) {
      throw new ConfigError(
        "auth.forward.allowed_groups needs auth.forward.groups_header",
      );
    }
    if (forward.allowed_email_domains.length > 0 && !forward.email_header) {
      throw new ConfigError(
        "auth.forward.allowed_email_domains needs auth.forward.email_header",
      );
    }
  }
  if (config.http.public_origin !== undefined) {
    config.http.public_origin = bareOrigin(
      config.http.public_origin,
      "http.public_origin",
    );
  }
  if (config.http.usercontent_origin !== undefined) {
    config.http.usercontent_origin = usercontentOrigin(
      config.http.usercontent_origin,
      config.http.public_origin,
    );
  }
  const external = config.external_content;
  external.trusted_origins = external.trusted_origins.map(trustedOrigin);
  if (external.image_proxy.origin !== undefined) {
    external.image_proxy.origin = imageProxyOrigin(
      external.image_proxy.origin,
      config.http.public_origin,
      config.http.usercontent_origin,
    );
  }
  external.image_proxy.allow_private_hosts =
    external.image_proxy.allow_private_hosts.map(privateHost);
  checkPresignWindow(external.image_proxy, "external_content.image_proxy");
  // Unconditional, like public_origin: whether a value parses has nothing to
  // do with which auth mode happens to be running.
  checkOidcAddresses(config.auth.oidc, "auth.oidc");
  for (const [id, client] of Object.entries(providers)) {
    checkOidcAddresses(client, `auth.oidc.providers.${id}`);
  }
  if (!isValidDbUrl(config.database.system)) {
    throw new ConfigError(
      `database.system must be a pglite:// or postgres:// URL`,
    );
  }

  let projectUrlFor: Config["projectUrlFor"] = null;
  if (config.database.projects.placement === "dedicated") {
    const template = config.database.projects.url_template;
    if (!template) {
      throw new ConfigError(
        "database.projects.url_template is required when placement is dedicated",
      );
    }
    projectUrlFor = compileUrlTemplate(template);
  }
  config.database.projects.workers ??=
    config.database.projects.placement === "dedicated";

  // Bad entries surface at startup, not on first proxied request.
  const isTrustedPeer = compileTrustedProxies(config.http.trusted_proxies);

  let s3Credentials: Config["s3Credentials"] = null;
  if (config.storage.backend === "s3") {
    s3Credentials = resolveS3Settings(config, options?.env ?? process.env);
  }

  const oidcProviders: OidcProvider[] = [];
  if (config.auth.mode === "oidc") {
    // The very objects in config.auth.oidc, so anything that reads a
    // provider's settings sees the same values the rest of the config does.
    if (topIsProvider) {
      oidcProviders.push(oidcProvider("oidc", config.auth.oidc));
    }
    for (const [id, client] of Object.entries(providers)) {
      oidcProviders.push(oidcProvider(id, client));
    }
  }

  return {
    ...config,
    projectUrlFor,
    isTrustedPeer,
    s3Credentials,
    oidcProviders,
  };
}

const OIDC_REQUIRED_KEYS = ["issuer", "client_id", "client_secret"] as const;

/** Only called once loadConfig has checked the required keys. */
function oidcProvider(id: string, client: OidcClientSettings): OidcProvider {
  const settings = client as OidcProvider["settings"];
  let host: string;
  try {
    host = new URL(settings.issuer).host;
  } catch {
    host = settings.issuer;
  }
  return {
    id,
    label: settings.label || host,
    callbackPath:
      id === "oidc" ? "/api/auth/callback" : `/api/auth/callback/${id}`,
    settings,
  };
}

function checkOidcAddresses(client: OidcClientSettings, prefix: string): void {
  if (client.internal_origin !== undefined) {
    client.internal_origin = bareOrigin(
      client.internal_origin,
      `${prefix}.internal_origin`,
    );
  }
  for (const key of [
    "token_endpoint",
    "userinfo_endpoint",
    "jwks_uri",
  ] as const) {
    const value = client[key];
    if (value !== undefined) absoluteHttpUrl(value, `${prefix}.${key}`);
  }
}

/**
 * Only client_secret gets a variable per provider: it is the one key that
 * has to stay out of todou.toml. The variable exists for the providers the
 * file declares, since a variable alone cannot say where the issuer is.
 */
function providerSecretEnv(
  raw: Record<string, unknown>,
): Array<[string, string[]]> {
  const auth = raw.auth;
  const oidc =
    typeof auth === "object" && auth !== null
      ? (auth as Record<string, unknown>).oidc
      : undefined;
  const providers =
    typeof oidc === "object" && oidc !== null
      ? (oidc as Record<string, unknown>).providers
      : undefined;
  if (typeof providers !== "object" || providers === null) return [];
  return Object.keys(providers).map((id) => [
    `TODOU_AUTH_OIDC_PROVIDERS_${id.toUpperCase().replaceAll("-", "_")}_CLIENT_SECRET`,
    ["auth", "oidc", "providers", id, "client_secret"],
  ]);
}

/**
 * Validate and normalize [storage.s3] in place, and resolve credentials.
 * loadConfig runs this when the serving backend is s3; `storage migrate`
 * calls it explicitly so an fs-serving deployment can still address the
 * s3 end of a copy.
 */
export function resolveS3Settings(
  config: Pick<z.infer<typeof ConfigSchema>, "storage">,
  env: Record<string, string | undefined> = process.env,
): S3Credentials {
  const s3 = config.storage.s3;
  for (const key of ["endpoint", "bucket"] as const) {
    if (!s3[key]) {
      throw new ConfigError(
        `storage.s3.${key} is required to use the s3 backend`,
      );
    }
  }
  for (const key of ["endpoint", "public_endpoint"] as const) {
    if (s3[key] && !/^https?:\/\/.+/.test(s3[key])) {
      throw new ConfigError(`storage.s3.${key} must be an http(s) URL`);
    }
    s3[key] = s3[key].replace(/\/+$/, "");
  }
  if (!s3.public_endpoint) s3.public_endpoint = s3.endpoint;
  if (s3.key_prefix !== "" && !s3.key_prefix.endsWith("/")) {
    s3.key_prefix += "/";
  }
  checkPresignWindow(s3, "storage.s3");
  return resolveS3Credentials(s3, env);
}

/**
 * TODOU_STORAGE_S3_* env already beats TOML via ENV_MAP; what's left to
 * decide is the fallback to the standard AWS variables, so key-manager
 * tooling (vault agents, CI secrets) works without renaming. The session
 * token only ever rides along with the AWS_* pair — mixing it into
 * explicitly configured credentials would sign with mismatched halves.
 */
function resolveS3Credentials(
  s3: { access_key_id: string; secret_access_key: string },
  env: Record<string, string | undefined>,
): S3Credentials {
  if (s3.access_key_id && s3.secret_access_key) {
    const fromEnv =
      env.TODOU_STORAGE_S3_ACCESS_KEY_ID !== undefined ||
      env.TODOU_STORAGE_S3_SECRET_ACCESS_KEY !== undefined;
    return {
      accessKeyId: s3.access_key_id,
      secretAccessKey: s3.secret_access_key,
      source: fromEnv ? "env:TODOU_*" : "config",
    };
  }
  if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
      source: "env:AWS_*",
    };
  }
  throw new ConfigError(
    "storage.s3 credentials missing: set storage.s3.access_key_id/" +
      "secret_access_key (TOML or TODOU_STORAGE_S3_*), or provide " +
      "AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY in the environment",
  );
}
