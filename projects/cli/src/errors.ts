import type { Writable } from "node:stream";
import {
  GoneError,
  MovedError,
  TodouError,
  TodouNetworkError,
} from "@todou/shared";
import { ConfigError } from "@todou/shared/config";
import { printable, writeText } from "./format.ts";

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
      `error: ${title === undefined || title === "" ? "this issue" : `"${title}"`} moved to a project you cannot read`,
    );
  } else if (error instanceof MovedError) {
    writeText(
      stderr,
      `error: moved to ${error.movedTo.slug}/${error.movedTo.number}`,
    );
  } else if (error instanceof TodouError) {
    writeText(stderr, `error: ${error.code} — ${hanging(error.message)}`);
  } else if (error instanceof CliError) {
    writeText(stderr, `error: ${error.message}`);
    if (error.hint) writeText(stderr, error.hint);
    return error.exitCode;
  } else if (error instanceof ConfigError) {
    writeText(stderr, `error: ${error.message}`);
  } else if (error instanceof TodouNetworkError || error instanceof TypeError) {
    const cause = error.cause;
    const detail =
      cause instanceof Error
        ? cause.cause instanceof Error
          ? cause.cause.message
          : cause.message
        : error.message;
    // txiki's messages end in a newline of their own.
    writeText(
      stderr,
      `error: cannot reach ${serverHint ?? "the server"} — ${hanging(detail.trim())}`,
    );
    if (isUntrustedIssuer(error)) {
      writeText(
        stderr,
        "hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file",
      );
    }
  } else {
    throw uncaught(error);
  }
  return 1;
}

/** A message the CLI did not word: only its first line may start one. */
function hanging(message: string): string {
  return message
    .split(/\r?\n/)
    .map((line, i) => (i === 0 || /^[ \t]|^$/.test(line) ? line : `  ${line}`))
    .join("\n");
}

/**
 * Clipanion prints an error nobody handled, stack and all, straight to stdout.
 * The message can quote a response — `JSON.parse` does — so it is made
 * printable before it gets there.
 */
function uncaught(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = printable(hanging(error.message));
  const stack = printable(hanging(error.stack ?? ""));
  if (message === error.message && stack === (error.stack ?? "")) return error;
  // A new error: `message` is read-only on some, DOMException among them.
  const shown = new Error(message, { cause: error });
  shown.name = error.name;
  shown.stack = stack;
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

/** The executables' errors carry no code, only mbedtls' text. */
function isUntrustedIssuer(error: Error): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if (current.message.includes("not correctly signed by the trusted CA")) {
      return true;
    }
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && UNTRUSTED_ISSUER_CODES.has(code)) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
