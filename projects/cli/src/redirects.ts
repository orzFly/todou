import { CliError } from "./errors.ts";
import { shellArg } from "./shell-arg.ts";

/** What the Fetch standard follows; any other 3xx is an answer. */
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The Fetch standard's limit, and Node's. */
const MAX_REDIRECTS = 20;

/** Who is asking: for the server the request was addressed to, nobody else. */
const CREDENTIALS = /^(?:authorization|proxy-authorization|cookie|x-todou-.*)$/;

/** They describe a body, so they go where it goes. */
const BODY_HEADERS = /^content-/;

/**
 * `fetch` that follows redirects by the Fetch standard's rules, whatever the
 * runtime under it does (T-1045): the two builds run on different ones, and
 * neither knows that the `x-todou-*` headers are credentials too.
 */
export function followingRedirects(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    if ((init?.redirect ?? "follow") !== "follow") {
      return fetchImpl(input, init);
    }
    let url = String(input);
    let request: RequestInit = { ...init, redirect: "manual" };
    /** Where the credentials were left behind, once they have been. */
    let left: { from: URL; to: URL } | undefined;
    for (let followed = 0; ; followed++) {
      const res = await fetchImpl(url, request);
      const location = res.headers.get("location");
      if (!REDIRECTS.has(res.status) || location === null) {
        if (followed === 0) return res;
        if (res.status === 401 && left !== undefined) {
          await discard(res);
          throw notGivenTheToken(left.from, left.to);
        }
        // The client reads both to tell a moved card from the one it asked for.
        return Object.defineProperties(res, {
          url: { value: url },
          redirected: { value: true },
        });
      }
      await discard(res);
      if (followed === MAX_REDIRECTS) {
        throw new TypeError(
          `the server redirected more than ${MAX_REDIRECTS} times`,
        );
      }
      const from = new URL(url);
      const to = targetOf(location, from);
      const headers = new Headers(request.headers);
      // Never put back, even by a redirect that returns: the address it
      // returns to was picked by the host in between.
      if (to.origin !== from.origin) {
        if (headers.has("authorization")) left = { from, to };
        drop(headers, CREDENTIALS);
      }
      request = { ...request, headers };
      const method = (request.method ?? "GET").toUpperCase();
      if (
        res.status === 303
          ? method !== "GET" && method !== "HEAD"
          : res.status < 303 && method === "POST"
      ) {
        drop(headers, BODY_HEADERS);
        request = { ...request, method: "GET", body: undefined };
      }
      url = to.href;
    }
  };
}

/**
 * Read to its end rather than cancelled: cancelling closes the connection, and
 * the single-file build still sends the next request to that server down it.
 */
async function discard(res: Response): Promise<void> {
  const reader = res.body?.getReader();
  try {
    while (reader !== undefined && !(await reader.read()).done);
  } catch {
    // Where to go next came with the headers.
  }
}

function targetOf(location: string, from: URL): URL {
  let to: URL;
  try {
    to = new URL(location, from);
  } catch {
    throw new TypeError("the server redirected to something not an address");
  }
  // `fetch` takes other schemes in the single-file build, `file:` among them.
  // And `URL` and the runtimes do not read a user name in an address alike, so
  // the origin compared here might not be the host connected to.
  if (!/^https?:$/.test(to.protocol) || to.username || to.password) {
    throw new TypeError(
      "the server redirected to an address this cannot follow",
    );
  }
  return to;
}

function drop(headers: Headers, names: RegExp): void {
  for (const name of [...headers.keys()]) {
    if (names.test(name)) headers.delete(name);
  }
}

/** Left alone, this reads as a token gone bad, and logging in again as before. */
function notGivenTheToken(from: URL, to: URL): CliError {
  return new CliError(
    `${from.origin} redirects to ${to.origin}, which is not sent the token for ${from.origin}`,
    `if they are the same server, log in at the address it redirects to: todou login ${shellArg(to.origin)}`,
  );
}
