import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/**
 * A minimal OpenID Provider for exercising the real openid-client flow:
 * discovery, jwks, token, and userinfo. Claims are mutable per test.
 */
export type StubIssuer = {
  /** The address discovery publishes and the ID token's `iss` — the public
   *  one, in the shape a real deployment has. */
  origin: string;
  /** A second listener over the same handler and signing key, named by
   *  nothing the discovery document publishes. */
  internalOrigin: string;
  /** Claims embedded in the next ID token (sub is always present). */
  idTokenClaims: Record<string, unknown>;
  /** Claims served by the userinfo endpoint (merged over { sub }). */
  userinfoClaims: Record<string, unknown>;
  /** When true, the token endpoint answers 500. */
  failTokenEndpoint: boolean;
  /** Paths answered with 500 on the public port while the internal port
   *  keeps serving them — the breakage an internal address routes around. */
  failOnPublic: string[];
  /** Where the last token request carried its client credentials. */
  lastTokenAuth: "basic" | "post" | "both" | "none" | null;
  /** The redirect_uri the last token request sent. Not checked against the
   *  authorize request's, which a real IdP does. */
  lastTokenRedirectUri: string | null;
  /** Methods the discovery document declares; `null` omits the key, which is
   *  both the existing cases' shape and the "nothing declared" input. */
  tokenAuthMethodsSupported: string[] | null;
  /** Set to accept only this one, answering 401 invalid_client otherwise. */
  requireTokenAuth?: "client_secret_basic" | "client_secret_post";
  subject: string;
  close: () => Promise<void>;
};

export async function startStubIssuer(clientId: string): Promise<StubIssuer> {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "stub-key",
    alg: "RS256",
  };

  const stub: Omit<StubIssuer, "close" | "origin" | "internalOrigin"> = {
    idTokenClaims: {},
    userinfoClaims: {},
    failTokenEndpoint: false,
    failOnPublic: [],
    lastTokenAuth: null,
    lastTokenRedirectUri: null,
    tokenAuthMethodsSupported: null,
    subject: "stub-sub",
  };

  let origin = "";
  let publicPort = 0;
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", origin);
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      // Discovery is exempt: a deployment reads that document over the public
      // address too, so breaking it would break every case rather than the
      // server-to-server leg under test.
      if (
        req.socket.localPort === publicPort &&
        url.pathname !== "/.well-known/openid-configuration" &&
        stub.failOnPublic.includes(url.pathname)
      ) {
        return send(500, { error: "server_error" });
      }

      switch (url.pathname) {
        case "/.well-known/openid-configuration":
          return send(200, {
            issuer: origin,
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            jwks_uri: `${origin}/jwks`,
            userinfo_endpoint: `${origin}/userinfo`,
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
            code_challenge_methods_supported: ["S256"],
            ...(stub.tokenAuthMethodsSupported === null
              ? {}
              : {
                  token_endpoint_auth_methods_supported:
                    stub.tokenAuthMethodsSupported,
                }),
          });
        // For a real browser, which goes wherever it is sent: whoever
        // `subject` names has signed in already.
        case "/authorize": {
          const back = new URL(url.searchParams.get("redirect_uri") ?? "");
          back.searchParams.set("code", "stub-code");
          back.searchParams.set("state", url.searchParams.get("state") ?? "");
          res.writeHead(302, { location: back.toString() });
          return res.end();
        }
        case "/jwks":
          return send(200, { keys: [jwk] });
        case "/token": {
          if (stub.failTokenEndpoint) {
            return send(500, { error: "server_error" });
          }
          let raw = "";
          for await (const chunk of req) raw += String(chunk);
          const form = new URLSearchParams(raw);
          stub.lastTokenRedirectUri = form.get("redirect_uri");
          // Both body keys count, not client_secret alone: the report's
          // fourth line is basic carrying a bare client_id in the body, and
          // reading only client_secret would record that as plain basic.
          // oauth4webapi's own token body is grant_type, code, redirect_uri
          // and code_verifier, so neither key arrives any other way.
          const inHeader =
            req.headers.authorization?.startsWith("Basic ") === true;
          const inBody = form.has("client_id") || form.has("client_secret");
          stub.lastTokenAuth = inHeader
            ? inBody
              ? "both"
              : "basic"
            : inBody
              ? "post"
              : "none";
          if (
            stub.requireTokenAuth !== undefined &&
            stub.lastTokenAuth !==
              (stub.requireTokenAuth === "client_secret_basic"
                ? "basic"
                : "post")
          ) {
            return send(401, { error: "invalid_client" });
          }
          const now = Math.floor(Date.now() / 1000);
          const idToken = await new SignJWT({
            sub: stub.subject,
            ...stub.idTokenClaims,
          })
            .setProtectedHeader({ alg: "RS256", kid: "stub-key" })
            .setIssuer(origin)
            .setAudience(clientId)
            .setIssuedAt(now)
            .setExpirationTime(now + 300)
            .sign(privateKey);
          return send(200, {
            access_token: "stub-access-token",
            token_type: "bearer",
            expires_in: 300,
            id_token: idToken,
          });
        }
        case "/userinfo":
          return send(200, { sub: stub.subject, ...stub.userinfoClaims });
        default:
          return send(404, { error: "not_found" });
      }
    })().catch((cause) => {
      res.writeHead(500).end(String(cause));
    });
  };

  const server: Server = createServer(handler);
  const internalServer: Server = createServer(handler);

  const listen = async (s: Server): Promise<number> => {
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    const address = s.address();
    if (address === null || typeof address === "string") {
      throw new Error("stub issuer failed to bind a port");
    }
    return address.port;
  };

  publicPort = await listen(server);
  origin = `http://127.0.0.1:${publicPort}`;
  const internalOrigin = `http://127.0.0.1:${await listen(internalServer)}`;

  return Object.assign(stub, {
    origin,
    internalOrigin,
    close: async (): Promise<void> => {
      await Promise.all(
        [server, internalServer].map(
          (s) =>
            new Promise<void>((resolve, reject) =>
              s.close((err) => (err ? reject(err) : resolve())),
            ),
        ),
      );
    },
  });
}
