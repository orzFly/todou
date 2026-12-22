import { Writable } from "node:stream";
import { TodouError, TodouNetworkError } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { reportError } from "../src/errors.ts";

const HINT =
  "hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file";

function report(error: unknown): string[] {
  const chunks: string[] = [];
  const stderr = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  expect(reportError(error, stderr, "https://todou.example")).toBe(1);
  const text = chunks.join("");
  expect(text.endsWith("\n")).toBe(true);
  return text.slice(0, -1).split("\n");
}

/** What node's fetch throws when TLS fails: the code sits on the cause. */
function nodeTlsError(code: string, message: string): TodouNetworkError {
  return new TodouNetworkError(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(message), { code }),
    }),
  );
}

describe("reportError on a network failure", () => {
  it("adds the CA hint to the executables' untrusted-chain error, without its trailing newline", () => {
    const lines = report(
      new TodouNetworkError(
        new TypeError(
          "Network request failed:   ! The certificate is not correctly signed by the trusted CA\n",
        ),
      ),
    );
    expect(lines).toEqual([
      "error: cannot reach https://todou.example — Network request failed:   ! The certificate is not correctly signed by the trusted CA",
      HINT,
    ]);
  });

  it("lists every check the executables' certificate failed, adding the CA hint when the untrusted CA is among them", () => {
    const lines = report(
      new TodouNetworkError(
        new TypeError(
          "Network request failed:   ! The certificate validity has expired\n  ! The certificate Common Name (CN) does not match with the expected CN\n  ! The certificate is not correctly signed by the trusted CA\n",
        ),
      ),
    );
    expect(lines).toEqual([
      "error: cannot reach https://todou.example — Network request failed:   ! The certificate validity has expired",
      "  ! The certificate Common Name (CN) does not match with the expected CN",
      "  ! The certificate is not correctly signed by the trusted CA",
      HINT,
    ]);
  });

  it("leaves the hint off the executables' certificate failures when the CA is trusted", () => {
    const lines = report(
      new TodouNetworkError(
        new TypeError(
          "Network request failed:   ! The certificate validity has expired\n  ! The certificate Common Name (CN) does not match with the expected CN\n",
        ),
      ),
    );
    expect(lines).toEqual([
      "error: cannot reach https://todou.example — Network request failed:   ! The certificate validity has expired",
      "  ! The certificate Common Name (CN) does not match with the expected CN",
    ]);
  });

  it.each([
    [
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "unable to verify the first certificate",
    ],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "self-signed certificate"],
  ])("adds the CA hint to node's %s", (code, message) => {
    expect(report(nodeTlsError(code, message))).toEqual([
      `error: cannot reach https://todou.example — ${message}`,
      HINT,
    ]);
  });

  it.each([
    ["CERT_HAS_EXPIRED", "certificate has expired"],
    [
      "ERR_TLS_CERT_ALTNAME_INVALID",
      "Hostname/IP does not match certificate's altnames",
    ],
  ])(
    "leaves the hint off node's %s, which another CA would not fix",
    (code, message) => {
      expect(report(nodeTlsError(code, message))).toEqual([
        `error: cannot reach https://todou.example — ${message}`,
      ]);
    },
  );

  it("leaves the hint off a refused connection", () => {
    const lines = report(
      new TodouNetworkError(
        new TypeError("Network request failed: conn fail: ECONNREFUSED"),
      ),
    );
    expect(lines).toEqual([
      "error: cannot reach https://todou.example — Network request failed: conn fail: ECONNREFUSED",
    ]);
  });

  it("prints a bare failure, which names no cause, as one line", () => {
    expect(
      report(new TodouNetworkError(new TypeError("Network request failed"))),
    ).toEqual([
      "error: cannot reach https://todou.example — Network request failed",
    ]);
  });
});

describe("reportError on text a server sent", () => {
  it("lets only the first line of a message start a line", () => {
    const error = new TodouError(
      422,
      "validation",
      "no such status\ncursor: 3:abc.0.1\r\n\x1b[2Jbye",
    );
    expect(report(error)).toEqual([
      "error: validation — no such status",
      "  cursor: 3:abc.0.1",
      "  \\x1b[2Jbye",
    ]);
  });

  it("makes an error nobody handles printable before clipanion prints it", () => {
    let thrown: unknown;
    try {
      report(new SyntaxError('Unexpected token "\x1b[2J\ncursor: x" in JSON'));
    } catch (error) {
      thrown = error;
    }
    const shown = thrown as Error;
    expect(shown.name).toBe("SyntaxError");
    expect(shown.message).toBe(
      'Unexpected token "\\x1b[2J\n  cursor: x" in JSON',
    );
    expect(shown.stack).not.toContain("\x1b");
    expect(shown.stack).not.toMatch(/^cursor:/m);
  });
});
