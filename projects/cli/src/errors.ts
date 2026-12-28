import type { Writable } from "node:stream";
import {
  GoneError,
  MovedError,
  TodouError,
  TodouNetworkError,
} from "@todou/shared";
import { ConfigError } from "@todou/shared/config";
import { continued, inline, writeText } from "./format.ts";

/** A user-facing failure: printed as one line, optionally with a hint. */
export class CliError extends Error {
  readonly hint?: string;
  readonly exitCode: number = 1;

  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
  }
}

/**
 * watch/poll exhausted its retry budget against transient network failures.
 * Exit code 4 lets loop scripts tell "server unreachable — rerun with the
 * same cursor" apart from 1 (fatal: bad flags, 4xx, config).
 */
export class RetriesExhaustedError extends CliError {
  override readonly exitCode = 4;
}

/**
 * A failure that names a project this account cannot reach (T-280), so the
 * reporter can offer a link asking someone who can for a role there.
 *
 * Raised where the judgement is made — which for a bare prefix is
 * `locator.ts`, a pure module that knows nothing of HTTP. It therefore
 * carries the target and no link: constructing one takes two requests, and
 * those belong to the reporter.
 */
export class NoAccessError extends CliError {
  /** The project as the user spelled it; never a server-resolved form. */
  readonly target: string;

  constructor(target: string, message: string, hint?: string) {
    super(message, hint);
    this.target = target;
  }
}

/**
 * One-line stderr rendering + exit code 1; unknown errors keep their stack.
 *
 * `extra` is appended last, whatever branch answered: it is the access-link
 * block (T-280), which the caller has to go and fetch — this stays a pure
 * function so every command that cannot produce that failure keeps calling it
 * unchanged.
 */
export function reportError(
  error: unknown,
  stderr: Writable,
  serverHint?: string,
  extra?: readonly string[],
): number {
  const code = renderError(error, stderr, serverHint);
  for (const line of extra ?? []) writeText(stderr, line);
  return code;
}

function renderError(
  error: unknown,
  stderr: Writable,
  serverHint?: string,
): number {
  if (error instanceof GoneError) {
    // The card existed and is gone from here; where it went is deliberately
    // not something this reader is told.
    const title = error.body.title;
    writeText(
      stderr,
      `error: ${title === undefined || title === "" ? "this issue" : `"${inline(title)}"`} moved to a project you cannot read`,
    );
  } else if (error instanceof MovedError) {
    writeText(
      stderr,
      `error: moved to ${error.movedTo.slug}/${error.movedTo.number}`,
    );
  } else if (error instanceof TodouError) {
    writeText(stderr, `error: ${error.code} — ${continued(error.message)}`);
  } else if (error instanceof CliError) {
    writeText(stderr, `error: ${error.message}`);
    if (error.hint) writeText(stderr, error.hint);
    return error.exitCode;
  } else if (error instanceof ConfigError) {
    writeText(stderr, `error: ${error.message}`);
  } else if (error instanceof TodouNetworkError || error instanceof TypeError) {
    writeText(
      stderr,
      `error: cannot reach ${serverHint ?? "the server"} — ${networkDetail(error)}`,
    );
    const untrusted = untrustedIssuer(error);
    if (untrusted !== null) writeText(stderr, privateCaHint(untrusted));
  } else {
    throw uncaught(error);
  }
  return 1;
}

/** What went wrong, from under the runtime's own "fetch failed". */
export function networkDetail(error: Error): string {
  const cause = error.cause;
  return cause instanceof Error
    ? cause.cause instanceof Error
      ? cause.cause.message
      : cause.message
    : error.message;
}

/**
 * Clipanion prints an error nobody handled, stack and all, straight to stdout.
 * The message can quote a response — `JSON.parse` does — so it is made
 * printable before it gets there.
 */
function uncaught(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = continued(error.message);
  if (message === error.message) return error;
  // A new error: `message` is read-only on some, DOMException among them.
  const shown = new Error(message, { cause: error });
  shown.name = error.name;
  shown.stack = continued(error.stack ?? "");
  return shown;
}

/**
 * Node's codes for a chain that ends at a CA it does not trust. An expired
 * certificate or a wrong hostname is left out: trusting another CA fixes
 * neither, so the hint would send the user the wrong way.
 */
const UNTRUSTED_ISSUER_CODES = new Set([
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
]);

/**
 * Which build met a CA it does not trust, or null when that is not what went
 * wrong. The executables' errors carry no code, only mbedtls' text.
 */
function untrustedIssuer(error: Error): "executable" | "node" | null {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current.message.includes("not correctly signed by the trusted CA")) {
      return "executable";
    }
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && UNTRUSTED_ISSUER_CODES.has(code)) {
      return "node";
    }
    current = current.cause;
  }
  return null;
}

/** Each names a file of CAs to trust in place of every default one. */
const CA_BUNDLE_VARS = ["NEKO_CA_BUNDLE", "TJS_CA_BUNDLE", "SSL_CERT_FILE"];

/**
 * On macOS and Windows the executables also trust what the system trusts, as
 * a browser does, unless a variable turned that off. This is only printed
 * where the system does not trust the CA, or was not asked.
 */
function privateCaHint(build: "executable" | "node"): string {
  const asksSystem =
    build === "executable" &&
    (process.platform === "darwin" || process.platform === "win32") &&
    process.env.NODE_USE_SYSTEM_CA !== "0" &&
    !CA_BUNDLE_VARS.some((name) => process.env[name]);
  return asksSystem
    ? "hint: to trust a private CA, install it in the system as a trusted root, or set NODE_EXTRA_CA_CERTS to its PEM file"
    : "hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file";
}
