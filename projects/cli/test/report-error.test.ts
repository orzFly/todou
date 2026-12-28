import { Writable } from "node:stream";
import { TodouError, TodouNetworkError } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reportError } from "../src/errors.ts";
import { withPlatform } from "./platform.ts";

const HINT =
  "hint: to trust a private CA, set NODE_EXTRA_CA_CERTS to its PEM file";
const SYSTEM_HINT =
  "hint: to trust a private CA, install it in the system as a trusted root, or set NODE_EXTRA_CA_CERTS to its PEM file";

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

function reportOn(platform: NodeJS.Platform, error: unknown) {
  return withPlatform(platform, async () => report(error));
}

/** What the executables' fetch throws when it trusts no CA of the server's. */
function executableTlsError(): TodouNetworkError {
  return new TodouNetworkError(
    new TypeError(
      "Network request failed: The certificate is not correctly signed by the trusted CA",
    ),
  );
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
  afterEach(() => vi.unstubAllEnvs());

  it("adds the CA hint to the executables' untrusted-chain error", async () => {
    expect(await reportOn("linux", executableTlsError())).toEqual([
      "error: cannot reach https://todou.example — Network request failed: The certificate is not correctly signed by the trusted CA",
      HINT,
    ]);
  });

  it("lists every check the executables' certificate failed, adding the CA hint when the untrusted CA is among them", async () => {
    const lines = await reportOn(
      "linux",
      new TodouNetworkError(
        new TypeError(
          "Network request failed: The certificate validity has expired; The certificate Common Name (CN) does not match with the expected CN; The certificate is not correctly signed by the trusted CA",
        ),
      ),
    );
    expect(lines).toEqual([
      "error: cannot reach https://todou.example — Network request failed: The certificate validity has expired; The certificate Common Name (CN) does not match with the expected CN; The certificate is not correctly signed by the trusted CA",
      HINT,
    ]);
  });

  // The executables read the system's CAs on these two only (T-1007).
  describe.each(["darwin", "win32"] as const)("on %s", (platform) => {
    const CA_VARS = [
      "NODE_USE_SYSTEM_CA",
      "NEKO_CA_BUNDLE",
      "TJS_CA_BUNDLE",
      "SSL_CERT_FILE",
    ];
    const hint = async (env: Record<string, string>, error: Error) => {
      for (const name of CA_VARS) vi.stubEnv(name, env[name]);
      return (await reportOn(platform, error))[1];
    };

    it("tells the executables' user about the system's CAs first", async () => {
      expect(await hint({}, executableTlsError())).toBe(SYSTEM_HINT);
      expect(
        await hint({ NODE_USE_SYSTEM_CA: "1" }, executableTlsError()),
      ).toBe(SYSTEM_HINT);
    });

    it.each([
      ["NODE_USE_SYSTEM_CA", "0"],
      ["NEKO_CA_BUNDLE", "bundle.pem"],
      ["TJS_CA_BUNDLE", "bundle.pem"],
      ["SSL_CERT_FILE", "bundle.pem"],
    ])(
      "does not where %s=%s keeps them from being read",
      async (name, value) => {
        expect(await hint({ [name]: value }, executableTlsError())).toBe(HINT);
      },
    );

    it("does not under node, which reads them only when told to", async () => {
      expect(
        await hint(
          {},
          nodeTlsError(
            "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
            "unable to verify the first certificate",
          ),
        ),
      ).toBe(HINT);
    });
  });

  it("leaves the hint off the executables' certificate failures when the CA is trusted", () => {
    const lines = report(
      new TodouNetworkError(
        new TypeError(
          "Network request failed: The certificate validity has expired; The certificate Common Name (CN) does not match with the expected CN",
        ),
      ),
    );
    expect(lines).toEqual([
      "error: cannot reach https://todou.example — Network request failed: The certificate validity has expired; The certificate Common Name (CN) does not match with the expected CN",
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
