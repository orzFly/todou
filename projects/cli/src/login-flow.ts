import { spawn } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Readable, Writable } from "node:stream";
import { type TodouClient, TodouError } from "@todou/shared";
import { LOGO, LOGO_ON_LIGHT, logoPaths } from "@todou/shared/logo";
import { type Clock, systemClock } from "./clock.ts";
import type { Env } from "./config.ts";
import { CliError } from "./errors.ts";
import { windowsSystemProgram } from "./programs.ts";
import { ask } from "./prompt.ts";
import { redirectPage } from "./redirect-page.ts";

/**
 * Asks a page older than grants to deliver its token as a form POST rather
 * than in the query (T-634). A page that hands out grants does not read it.
 */
export const POST_DELIVERY_PARAM = ["delivery", "post"] as const;

function resultPage(title: string, html: string): string {
  return (
    '<!doctype html><meta charset="utf-8"><title>todou</title>' +
    '<body style="font-family: system-ui; text-align: center; padding-top: 4rem">' +
    `<svg viewBox="0 0 ${LOGO.size} ${LOGO.size}" width="48" height="48" aria-hidden="true">${logoPaths(LOGO, LOGO_ON_LIGHT)}</svg>` +
    `<h1>${title}</h1><p>${html}</p>`
  );
}

const LOGGED_IN_PAGE = resultPage(
  "Logged in",
  "You can close this page and return to the terminal.",
);

/**
 * What `accept` throws to end the login with a page that says so: `html` is
 * for the browser, `reason` is the error the command reports.
 */
export class NotLoggedIn extends Error {
  readonly reason: unknown;
  readonly html: string;

  constructor(reason: unknown, html: string) {
    super("not logged in");
    this.reason = reason;
    this.html = html;
  }
}

/** Far above any token and state; a local client must not make us buffer without end. */
const MAX_FORM_BYTES = 8 * 1024;

function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_FORM_BYTES) {
        req.removeAllListeners("data");
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () =>
      resolve(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))),
    );
    req.on("error", () => resolve(null));
  });
}

/**
 * One-shot loopback listener for the browser's delivery. The page the user
 * has open knows this process by its port number alone, so the port stays
 * held until a delivery is accepted or the wait is over. A request that is
 * malformed, has a wrong state, or that `accept` turns down gets a 400 and
 * the wait goes on; only a failure that `accept` throws ends it.
 *
 * A delivery is answered with a redirect to `/done`, so the address the
 * browser settles on — and keeps in its history — carries no secret (T-634).
 * The login is over once `/done` is served, or after `doneGraceMs` for a
 * browser that never follows: closing the listener before then would leave
 * the browser on a connection error instead of the confirmation.
 */
export function waitForCallback<T>(options: {
  state: string;
  timeoutMs: number;
  doneGraceMs?: number;
  onListening: (port: number) => void;
  /**
   * What the login makes of a delivery: its fields, and the `Origin` header
   * it came with. Undefined turns it down.
   */
  accept: (
    fields: URLSearchParams,
    origin: string | undefined,
  ) => Promise<T | undefined>;
}): Promise<T> {
  return new Promise((resolve, reject) => {
    /** How the login ends, once a delivery has decided it. */
    let outcome: { page: string; settle: () => void } | undefined;
    let judging = 0;
    let expired = false;
    let settled = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      server.close();
      settle();
    };
    /** Ends the wait once the response is out, or without its reader. */
    const finishAfter = (
      res: ServerResponse,
      body: string,
      settle: () => void,
    ) => {
      clearTimeout(grace);
      grace = setTimeout(() => finish(settle), options.doneGraceMs ?? 5_000);
      res.end(body, () => finish(settle));
    };
    const refuse = (res: ServerResponse) => {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("invalid callback\n");
    };
    const giveUp = () =>
      finish(() =>
        reject(
          new CliError(
            "login timed out",
            "re-run `todou login`, or paste a token with --manual",
          ),
        ),
      );
    const conclude = (
      res: ServerResponse,
      status: 302 | 303,
      page: string,
      settle: () => void,
    ) => {
      outcome = { page, settle };
      clearTimeout(timer);
      grace = setTimeout(() => finish(settle), options.doneGraceMs ?? 5_000);
      res.writeHead(status, { location: "/done" });
      res.end();
    };
    const deliver = async (
      req: IncomingMessage,
      res: ServerResponse,
      status: 302 | 303,
      fields: URLSearchParams,
    ) => {
      if (outcome !== undefined || fields.get("state") !== options.state) {
        refuse(res);
        return;
      }
      let value: T | undefined;
      let failure: { error: unknown } | undefined;
      judging += 1;
      try {
        value = await options.accept(fields, req.headers.origin);
      } catch (error) {
        failure = { error };
      }
      judging -= 1;
      if (outcome !== undefined) {
        refuse(res);
      } else if (failure?.error instanceof NotLoggedIn) {
        const { html, reason } = failure.error;
        conclude(res, status, resultPage("Not logged in", html), () =>
          reject(reason),
        );
      } else if (failure !== undefined) {
        const { error } = failure;
        clearTimeout(timer);
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        finishAfter(res, "login failed\n", () => reject(error));
      } else if (value === undefined) {
        refuse(res);
        if (expired && judging === 0) giveUp();
      } else {
        const accepted = value;
        conclude(res, status, LOGGED_IN_PAGE, () => resolve(accepted));
      }
    };
    const server = createServer((req, res) => {
      // Split by hand: `new URL` throws on some targets, and the wait has to
      // survive whatever a request holds.
      const target = req.url ?? "/";
      const mark = target.indexOf("?");
      const path = mark === -1 ? target : target.slice(0, mark);
      if (path === "/callback" && req.method === "GET") {
        const query = mark === -1 ? "" : target.slice(mark + 1);
        void deliver(req, res, 302, new URLSearchParams(query));
      } else if (path === "/callback" && req.method === "POST") {
        // 303, not 302: the follow-up must be a GET that cannot re-submit.
        void readForm(req).then((form) =>
          form ? deliver(req, res, 303, form) : refuse(res),
        );
      } else if (
        path === "/done" &&
        req.method === "GET" &&
        outcome !== undefined
      ) {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          connection: "close",
        });
        finishAfter(res, outcome.page, outcome.settle);
      } else {
        refuse(res);
      }
    });
    // A delivery being judged when the time is up may be the user's own.
    const timer = setTimeout(() => {
      expired = true;
      if (judging === 0) giveUp();
    }, options.timeoutMs);
    server.listen(0, "127.0.0.1", () => {
      options.onListening((server.address() as AddressInfo).port);
    });
  });
}

/**
 * Waits for a browser — anywhere, on any machine — to authorize a pending
 * request. The counterpart to waitForCallback for the case that has no
 * loopback to deliver to: nothing listens locally, the CLI only asks.
 */
export async function pollForApproval(options: {
  client: TodouClient;
  requestId: number;
  pollSecret: string;
  intervalMs: number;
  timeoutMs: number;
  clock?: Clock;
}): Promise<string> {
  const clock = options.clock ?? systemClock;
  const deadline = clock.now() + options.timeoutMs;
  while (clock.now() < deadline) {
    try {
      const result = await options.client.pollCliAuthRequest(
        options.requestId,
        { poll_secret: options.pollSecret },
      );
      if (result.status === "approved") return result.token;
      if (result.status === "denied") {
        throw new CliError(
          "login request was denied",
          "re-run `todou login --no-browser` to ask again",
        );
      }
    } catch (error) {
      if (error instanceof CliError) throw error;
      if (error instanceof TodouError && error.status === 404) {
        throw new CliError(
          "login request expired or was not found",
          "re-run `todou login --no-browser`",
        );
      }
      // Anything else is a blip between two polls — a restarted server, a
      // dropped connection — and must not lose a login the user may already
      // have authorized. The total timeout is the only thing that gives up.
    }
    await clock.sleep(Math.min(options.intervalMs, deadline - clock.now()));
  }
  throw new CliError(
    "login timed out",
    "re-run `todou login`, or paste a token with --manual",
  );
}

/**
 * What opens `target`, an address or a file, in the user's browser. On win32,
 * `cmd /c start` would truncate an address at the first `&` (an unquoted `&`
 * is a command separator to cmd); rundll32 receives it as a plain argument
 * with no shell parsing at all. Undefined where the environment does not say
 * which directory Windows is in.
 */
export function browserCommand(
  target: string,
  platform: NodeJS.Platform,
  env: Env = process.env,
): [string, string[]] | undefined {
  if (platform === "darwin") return ["open", [target]];
  if (platform !== "win32") return ["xdg-open", [target]];
  const rundll32 = windowsSystemProgram("rundll32.exe", env);
  if (rundll32 === undefined) return undefined;
  return [rundll32, ["url.dll,FileProtocolHandler", target]];
}

function startBrowser(
  target: string,
  platform: NodeJS.Platform,
  env: Env,
): void {
  const command = browserCommand(target, platform, env);
  if (command === undefined) return;
  const [cmd, args] = command;
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The printed URL is the fallback.
  }
}

/**
 * Best-effort; the auth URL is always printed as the fallback. `close`
 * removes what was put on disk for the browser and is awaited once the login
 * is over, however it ended.
 *
 * On Linux and macOS any account can read the opener's arguments, and on
 * Linux the browser's as well, so they name a redirect page and never `url`.
 * Windows opens a process to read its command line, and by default denies
 * that to every account but its own, SYSTEM and administrators.
 */
export function openBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
  note: (line: string) => void = () => {},
): { close(): Promise<void> } {
  if (platform === "win32") {
    startBrowser(url, platform, env);
    return { close: async () => {} };
  }
  const page = redirectPage(url, env);
  let closed = false;
  void page.written.then(
    (path) => {
      if (!closed) startBrowser(path, platform, env);
    },
    (error: Error) =>
      note(`note: the browser was not opened: ${error.message}`),
  );
  return {
    close: () => {
      closed = true;
      return page.close();
    },
  };
}

/** Prompt on stderr, read one line without echoing it on a TTY. */
export async function promptHidden(
  stdin: Readable,
  stderr: Writable,
  prompt: string,
): Promise<string> {
  stderr.write(prompt);
  // No output stream at all is what keeps the token off the screen: on a
  // terminal readline echoes typed characters only to `output`, and guards
  // every write to it. A muted Writable did the same, but node:stream is not
  // among the modules the single-file build provides (T-792).
  const answer = await ask(stdin, undefined, "");
  stderr.write("\n");
  return answer.trim();
}
