import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import type { AppContext } from "../../bootstrap.ts";
import { canonicalAddress, isPublicAddress } from "./address.ts";
import { imageTypeOf } from "./sniff.ts";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** For all of it: the wait for a place, every redirect, and the body. */
export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 3;

/** How this module reaches the network; a test stands another in for it. */
export type ImageNetwork = {
  /** Every address of a host name. */
  resolve(hostname: string): Promise<string[]>;
  /**
   * Where an address that passed the check is really dialled. The checks run
   * on what `resolve` said, and a public address on port 80 is not something
   * a test can listen on.
   */
  dial?(address: string, port: number): { address: string; port: number };
  /** `FETCH_TIMEOUT_MS`, for a test that waits it out. */
  timeoutMs?: number;
};

const SYSTEM_NETWORK: ImageNetwork = {
  resolve: async (hostname) =>
    (await lookup(hostname, { all: true })).map((entry) => entry.address),
};

export type FetchedImage = { type: string; bytes: Buffer };

/** Why an image could not be had. For the server's log only. */
export class ImageRefusedError extends Error {}

function refuse(reason: string): never {
  throw new ImageRefusedError(reason);
}

/**
 * Fetches one image for the proxy (T-1021). Everything about the request is
 * built here from nothing, so no header of the reader's can be passed on by
 * accident, and every hop is checked from the start: scheme, port, and each
 * address the host resolves to, which is then the address dialled. The name
 * is not looked up a second time, so it cannot answer differently.
 */
export async function fetchExternalImage(
  ctx: AppContext,
  address: URL,
  signal: AbortSignal,
): Promise<FetchedImage> {
  const network = ctx.testHooks?.imageNetwork ?? SYSTEM_NETWORK;
  let url = address;
  for (let hop = 0; ; hop++) {
    const response = await untilAborted(
      open(ctx, network, url, signal),
      signal,
    );
    const status = response.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      response.destroy();
      if (hop === MAX_REDIRECTS) refuse("too many redirects");
      const { location } = response.headers;
      if (location === undefined) refuse("a redirect to nowhere");
      url = URL.parse(location, url) ?? refuse("a bad redirect");
      continue;
    }
    if (status !== 200) {
      response.destroy();
      refuse(`status ${status}`);
    }
    const bytes = await bodyOf(response);
    const type = imageTypeOf(bytes) ?? refuse("not an image");
    return { type, bytes };
  }
}

async function open(
  ctx: AppContext,
  network: ImageNetwork,
  url: URL,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const secure = url.protocol === "https:";
  if (!secure && url.protocol !== "http:") refuse(`scheme ${url.protocol}`);
  if (url.username !== "" || url.password !== "") refuse("credentials");
  const port = Number(url.port || (secure ? 443 : 80));
  if (port !== 80 && port !== 443) refuse(`port ${port}`);
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const addresses = isIP(hostname)
    ? [hostname]
    : await network.resolve(hostname);
  signal.throwIfAborted();
  if (addresses.length === 0) refuse(`${hostname} has no address`);
  const allowed = ctx.config.external_content.image_proxy.allow_private_hosts;
  if (!allowed.includes(url.hostname.replace(/\.$/, ""))) {
    const own = await ownAddresses(ctx, network);
    for (const address of addresses) {
      // One bad address among good ones is refused as well: which of them is
      // dialled is not up to this check.
      if (!isPublicAddress(address)) refuse(`${address} is not public`);
      if (own.has(canonicalAddress(address))) refuse(`${address} is todou`);
    }
  }
  const dialled = addresses.map(
    (address) => network.dial?.(address, port) ?? { address, port },
  );
  const [first] = dialled as [{ address: string; port: number }];
  const checked: LookupFunction = (_host, options, callback) => {
    const list = dialled.map(({ address }) => ({
      address,
      family: isIP(address),
    }));
    if (options.all) callback(null, list);
    else callback(null, first.address, isIP(first.address));
  };
  return new Promise((resolve, reject) => {
    const request = (secure ? httpsRequest : httpRequest)({
      // An address never goes through `lookup`, so it is put here directly.
      host: isIP(hostname) ? first.address : hostname,
      port: first.port,
      path: `${url.pathname}${url.search}`,
      // An agent of its own: no connection is kept, or shared with anything.
      agent: false,
      lookup: checked,
      signal,
      headers: {
        host: url.host,
        accept: "image/*",
        "user-agent": "todou",
      },
    });
    request.once("response", resolve);
    // Kept on for good: an abort after the response arrived is reported here
    // too, and with nobody listening it would end the process.
    request.on("error", reject);
    request.end();
  });
}

async function bodyOf(response: IncomingMessage): Promise<Buffer> {
  const tooBig = () => {
    response.destroy();
    return refuse(`over ${MAX_IMAGE_BYTES} bytes`);
  };
  if (Number(response.headers["content-length"]) > MAX_IMAGE_BYTES) tooBig();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += (chunk as Buffer).length;
    if (size > MAX_IMAGE_BYTES) tooBig();
    chunks.push(chunk as Buffer);
  }
  if (!response.complete) refuse("cut short");
  return Buffer.concat(chunks);
}

/** `work`, or the abort if it comes first: a DNS query cannot be stopped. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", stop);
    });
  });
}

const OWN_TTL_MS = 60_000;
const own = new WeakMap<
  AppContext,
  { until: number; addresses: Promise<Set<string>> }
>();

/**
 * Where this deployment itself answers: a public address is no protection
 * for whatever listens behind it. This machine's interfaces, and wherever
 * todou's own host names lead, which is a reverse proxy's address when that
 * runs elsewhere. A name that does not resolve from here adds nothing.
 */
function ownAddresses(
  ctx: AppContext,
  network: ImageNetwork,
): Promise<Set<string>> {
  const held = own.get(ctx);
  if (held !== undefined && held.until > Date.now()) return held.addresses;
  const { http, external_content } = ctx.config;
  const uc = http.usercontent_origin;
  const names = [
    http.public_origin,
    external_content.image_proxy.origin,
    uc,
    // Its bare host serves nothing and need not resolve; the cards' do.
    uc?.replace("://", "://todou."),
  ].flatMap((origin) =>
    origin === undefined ? [] : [new URL(origin).hostname],
  );
  const addresses = (async () => {
    const resolved = await Promise.all(
      names.map((name) => network.resolve(name).catch(() => [])),
    );
    const local = Object.values(networkInterfaces()).flatMap((entries) =>
      (entries ?? []).map((entry) => entry.address),
    );
    return new Set([...local, ...resolved.flat()].map(canonicalAddress));
  })();
  own.set(ctx, { until: Date.now() + OWN_TTL_MS, addresses });
  return addresses;
}
