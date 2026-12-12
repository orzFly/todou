// A probe for scripts/smoke-omp-integration.sh: push.mts <socket> <body>.
//
// The sender, which is the CLI's own — a hand-written frame would prove only
// that the extension parses hand-written frames. Opened for an omp receiver,
// as a watch running inside omp opens it: left unnamed, the receiver is
// Claude Code, and every body goes out wrapped in an envelope no omp is sent.
import { readFileSync } from "node:fs";
import { openPeerPush } from "../../src/peer-push.ts";

const [target, body] = process.argv.slice(2);

/**
 * The token the session published, out of the record beside the socket, which
 * is where a real watch reads it. omp refuses a `user` frame that opens with
 * no auth line, so a probe that sends none measures the refusal and never the
 * delivery. A socket with no record leaves it unset — the unreachable case.
 */
function token(socket: string): string | undefined {
  try {
    const record: unknown = JSON.parse(
      readFileSync(socket.replace(/\.sock$/, ".json"), "utf8"),
    );
    const value = (record as { token?: unknown }).token;
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

const push = await openPeerPush<string>({
  target: target as string,
  token: token(target as string),
  receiver: "omp",
  render: (items) => items.join("\n"),
});
await push.send([body as string], "c0", "c1");
// One receipt window is what the sender itself waits before calling silence a
// delivery; a refusal arrives well inside it.
await new Promise((resolve) => setTimeout(resolve, 1500));
console.log(JSON.stringify({ rejected: push.rejected }));
await push.close();
