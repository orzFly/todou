import { useQuery } from "@tanstack/react-query";
import {
  EXTERNAL_IMAGE_URL_MAX_LENGTH,
  EXTERNAL_IMAGE_URLS_MAX,
  type ExternalImageSource,
  type ExternalImages,
  NETWORK_PARAM,
} from "@todou/shared";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { prefsQuery } from "@/api/prefs.ts";
import { api, versionQuery } from "@/api/queries.ts";
import { parseAttachmentHref } from "@/lib/attachment-refs.ts";

/**
 * What a card loads from hosts its author picked (T-1021): nothing, until
 * the reader lets it. A request alone tells that host who opened the card and
 * when. This is where the letting-in is kept; `external-image.tsx` and
 * `content-renderers.ts` are where it is asked for.
 *
 * It lives in memory, so a reload asks again. Loaded is not remembered per
 * component, though: a comment that scrolled out of the timeline and back has
 * been let in already.
 */

/** Whether drawing `address` makes the browser call a host other than todou's. */
export function isExternal(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address, window.location.href);
  } catch {
    // The browser reads it with the same parser, and asks nobody.
    return false;
  }
  // `data:` and `blob:` are the page's own, and no other scheme is fetched
  // for an image or a frame.
  return (
    /^https?:$/.test(url.protocol) && url.origin !== window.location.origin
  );
}

/** `address` as the server spells it in `ExternalImages`. */
function hrefOf(address: string): string {
  return new URL(address, window.location.href).href;
}

/** `https://img.example`, or `https://*.example`, as the operator wrote it. */
function isTrusted(href: string, trusted: readonly string[]): boolean {
  const { protocol, host, origin } = new URL(href);
  return trusted.some((entry) => {
    const [scheme, name] = entry.split("//") as [string, string];
    return name.startsWith("*.")
      ? scheme === protocol && host.endsWith(name.slice(1))
      : entry === origin;
  });
}

/** One stored text, as the images in it are let in and signed for. */
export type ImageText = {
  slug: string;
  /**
   * Where the server finds the text. The first names it; a second is another
   * text drawn into it, the old version a spec is compared with.
   */
  at: readonly [ExternalImageSource, ExternalImageSource?];
  /** The addresses that came along with those texts. */
  signed?: readonly (ExternalImages | undefined)[];
};

/** A comment's text: its body, and the questions and answers on it. */
export function useCommentImages(
  slug: string,
  issueNumber: number,
  comment: { id: number; external_images?: ExternalImages } | null,
): ImageText | null {
  const id = comment?.id;
  const signed = comment?.external_images;
  return useMemo(
    () =>
      id === undefined
        ? null
        : {
            slug,
            at: [{ kind: "comment", issue: issueNumber, comment: id }],
            signed: [signed],
          },
    [slug, issueNumber, id, signed],
  );
}

/** A card's own body. */
export function useIssueImages(
  slug: string,
  issue: { number: number; external_images?: ExternalImages } | undefined,
): ImageText | null {
  const number = issue?.number;
  const signed = issue?.external_images;
  return useMemo(
    () =>
      number === undefined
        ? null
        : { slug, at: [{ kind: "issue", issue: number }], signed: [signed] },
    [slug, number, signed],
  );
}

/**
 * An attached markdown or mermaid file, by any address it answers on.
 * `replaced` is the file it took the place of, where that one's images are
 * drawn into it as gone.
 */
export function attachmentImages(
  url: string | undefined,
  replaced?: string,
): ImageText | null {
  const ref = parseAttachmentHref(url);
  if (ref === null) return null;
  const { project, id } = ref;
  const slug = project.kind === "slug" ? project.slug : String(project.id);
  const own = { kind: "attachment", attachment: id } as const;
  const old = replaced === undefined ? null : attachmentImages(replaced);
  // The two are asked for in one request, which is one project's.
  return old?.slug === slug
    ? { slug, at: [own, old.at[0]] }
    : { slug, at: [own] };
}

const keyOf = (text: ImageText) => `${text.slug} ${JSON.stringify(text.at[0])}`;

/** Images of a text nobody named. Never let in, and never signed for. */
const UNNAMED = "";

type Load =
  | { state: "loading" | "failed" }
  /** `url` is where it came from: a later signature is another address. */
  | { state: "ready"; url: string };

const LOADING: Load = { state: "loading" };
const FAILED: Load = { state: "failed" };

/** One text's images. Replaced, never changed, so React sees each step. */
type Entry = {
  /** The reader pressed Load on it. */
  open: boolean;
  /** Images waiting on screen for the reader, and how many places draw each. */
  waiting: ReadonlyMap<string, number>;
  loads: ReadonlyMap<string, Load>;
  /** Addresses on the image proxy, by the image's own. */
  signed: ReadonlyMap<string, { url: string; expires: number }>;
};

const EMPTY: Entry = {
  open: false,
  waiting: new Map(),
  loads: new Map(),
  signed: new Map(),
};

const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
/**
 * Every image loaded, by the address it came from. Held on to: the browser
 * then has it for the `<img>` that takes its place, and for the same one
 * mounted again later, without another request to the host.
 */
const images = new Map<string, Promise<HTMLImageElement>>();

const entryOf = (key: string) => entries.get(key) ?? EMPTY;

function update(key: string, change: (entry: Entry) => Partial<Entry>): void {
  const entry = entryOf(key);
  entries.set(key, { ...entry, ...change(entry) });
  for (const listener of listeners.get(key) ?? []) listener();
}

const setLoads = (key: string, hrefs: readonly string[], load: Load) =>
  update(key, ({ loads }) => ({
    loads: new Map([...loads, ...hrefs.map((href) => [href, load] as const)]),
  }));

function subscribe(key: string, listener: () => void): () => void {
  let held = listeners.get(key);
  if (held === undefined) {
    held = new Set();
    listeners.set(key, held);
  }
  held.add(listener);
  return () => held.delete(listener);
}

/** For tests: as after a reload. */
export function resetExternalContent(): void {
  entries.clear();
  images.clear();
  network.clear();
}

function fetchImage(url: string): Promise<HTMLImageElement> {
  let held = images.get(url);
  if (held === undefined) {
    held = new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.referrerPolicy = "no-referrer";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("the image did not load"));
      image.src = url;
    });
    images.set(url, held);
    held.catch(() => images.delete(url));
  }
  return held;
}

async function load(key: string, href: string, url: string): Promise<void> {
  try {
    await fetchImage(url);
    setLoads(key, [href], { state: "ready", url });
  } catch {
    setLoads(key, [href], FAILED);
  }
}

/** Asked again this long before it runs out, so none expires on the way. */
const EXPIRY_MARGIN_MS = 60_000;

/** The address on the proxy a text brought or was given for `href`, if good. */
function signedFor(text: ImageText, href: string): string | null {
  const given = entryOf(keyOf(text)).signed.get(href);
  if (given !== undefined && given.expires - EXPIRY_MARGIN_MS > Date.now()) {
    return given.url;
  }
  for (const images of text.signed ?? []) {
    const url = images?.urls[href];
    if (
      images !== undefined &&
      url !== undefined &&
      Date.parse(images.expires_at) - EXPIRY_MARGIN_MS > Date.now()
    ) {
      return url;
    }
  }
  return null;
}

/** Images whose addresses are asked for in one request, once this turn ends. */
const asking = new Map<string, { text: ImageText; hrefs: Set<string> }>();

function ask(text: ImageText, href: string): void {
  const key = keyOf(text);
  const held = asking.get(key);
  if (held !== undefined) {
    held.hrefs.add(href);
    return;
  }
  asking.set(key, { text, hrefs: new Set([href]) });
  queueMicrotask(() => {
    const { hrefs } = asking.get(key) as { hrefs: Set<string> };
    asking.delete(key);
    const all = [...hrefs];
    for (let i = 0; i < all.length; i += EXTERNAL_IMAGE_URLS_MAX) {
      void sign(text, all.slice(i, i + EXTERNAL_IMAGE_URLS_MAX));
    }
  });
}

async function sign(text: ImageText, hrefs: string[]): Promise<void> {
  const key = keyOf(text);
  try {
    const answer = await api.signExternalImages(text.slug, {
      in: text.at.filter((at) => at !== undefined),
      urls: hrefs,
    });
    const expires = Date.parse(answer.expires_at);
    const given = hrefs.flatMap((href) => {
      const url = answer.urls[href];
      return url == null ? [] : [[href, { url, expires }] as const];
    });
    update(key, ({ signed }) => ({ signed: new Map([...signed, ...given]) }));
    const refused = hrefs.filter((href) => answer.urls[href] == null);
    if (refused.length > 0) setLoads(key, refused, FAILED);
    for (const [href, { url }] of given) void load(key, href, url);
  } catch {
    setLoads(key, hrefs, FAILED);
  }
}

type Policy = {
  proxy: boolean;
  trusted: readonly string[];
};

/** The address `href` is loaded from, once it may be; null while unsigned. */
function addressFor(
  text: ImageText | null,
  href: string,
  policy: Policy,
): string | null {
  if (!policy.proxy || isTrusted(href, policy.trusted)) return href;
  return text === null ? null : signedFor(text, href);
}

function start(
  text: ImageText | null,
  hrefs: Iterable<string>,
  policy: Policy,
  again: boolean,
): void {
  const key = text === null ? UNNAMED : keyOf(text);
  const { loads } = entryOf(key);
  const fresh = [...hrefs].filter((href) => {
    const held = loads.get(href);
    return held === undefined || (again && held.state === "failed");
  });
  if (fresh.length === 0) return;
  setLoads(key, fresh, LOADING);
  for (const href of fresh) {
    const url = addressFor(text, href, policy);
    if (url !== null) void load(key, href, url);
    else if (text !== null && href.length <= EXTERNAL_IMAGE_URL_MAX_LENGTH) {
      ask(text, href);
    } else {
      setLoads(key, [href], FAILED);
    }
  }
}

export type ImageState =
  /** Nothing to show yet, and nothing to press: an answer is on its way. */
  "settling" | "blocked" | "loading" | "failed" | "ready";

/** What is known of the images of `text`, and which of them may load. */
function useGate(text: ImageText | null) {
  const version = useQuery(versionQuery);
  const prefs = useQuery(prefsQuery);
  const key = text === null ? UNNAMED : keyOf(text);
  const entry = useSyncExternalStore(
    useCallback((listener) => subscribe(key, listener), [key]),
    () => entryOf(key),
  );
  const external = version.data?.external_content;
  const proxy = external?.image_proxy ?? false;
  const trusted = external?.trusted_origins;
  // Neither is waited for past its first failure. A proxy nobody knows of
  // then is still safe: the page's own policy lets no image past it.
  const settled = isSettled(version) && isSettled(prefs);
  const always = prefs.data?.load_external_images ?? false;
  return useMemo(() => {
    const policy: Policy = { proxy, trusted: trusted ?? [] };
    // Nobody can vouch to the proxy for an image of a text that has no name.
    const signable = !proxy || key !== UNNAMED;
    const letIn = signable && (entry.open || always);
    return {
      key,
      entry,
      policy,
      settled,
      mayLoad: (href: string) => letIn || isTrusted(href, policy.trusted),
    };
  }, [key, entry, proxy, trusted, settled, always]);
}

/**
 * Where the images at `addresses` stand, drawn as one in `text`: an image, or
 * the two of a comparison. Whatever is trusted or let in is fetched behind
 * the scenes first, and only then `ready`, so the page moves once and a dead
 * image never shows as a broken one.
 */
export function useExternalImages(
  text: ImageText | null,
  addresses: readonly string[],
): {
  state: ImageState;
  /** Images of this text that wait for the reader. */
  waiting: number;
  /** Lets in the whole text. Undefined where there is nothing to press. */
  open: (() => void) | undefined;
  /** What to draw instead of an address, once `ready`. */
  resolve: (address: string) => string;
} {
  const { key, entry, policy, settled, mayLoad } = useGate(text);
  const hrefs = addresses.filter(isExternal).map(hrefOf);
  const allowed = hrefs.every(mayLoad);
  const loads = hrefs.map((href) => entry.loads.get(href)?.state);

  let state: ImageState;
  if (!settled) state = "settling";
  else if (!allowed) state = "blocked";
  else if (loads.includes("failed")) state = "failed";
  else if (loads.every((load) => load === "ready")) state = "ready";
  else state = entry.open ? "loading" : "settling";

  // Strings and not the arrays and objects made anew above, so an effect runs
  // again only for another address or another answer.
  const wanted = settled && allowed ? hrefs.join("\n") : "";
  const policyKey = JSON.stringify(policy);
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (wanted !== "") start(text, wanted.split("\n"), policy, false);
  }, [key, wanted, policyKey]);

  // What pressing Load here would fetch.
  const waits =
    state === "blocked"
      ? hrefs.filter((href) => !mayLoad(href))
      : state === "failed" || state === "loading"
        ? hrefs.filter((_, i) => loads[i] !== "ready")
        : [];
  const waiting = waits.join("\n");
  useLayoutEffect(() => {
    if (waiting === "") return;
    const hrefs = waiting.split("\n");
    count(key, hrefs, 1);
    return () => count(key, hrefs, -1);
  }, [key, waiting]);

  return {
    state,
    waiting: entry.waiting.size,
    open:
      text === null
        ? undefined
        : () => {
            update(key, () => ({ open: true }));
            start(text, entryOf(key).waiting.keys(), policy, true);
          },
    resolve: (address) => {
      if (!isExternal(address)) return address;
      const load = entry.loads.get(hrefOf(address));
      return load?.state === "ready" ? load.url : address;
    },
  };
}

/**
 * What a drawing of `text` puts at an address its author wrote for an image:
 * where the image was loaded from, once it was, and null until then. The
 * function is another one whenever an answer may have changed.
 */
export function useImageAnswers(
  text: ImageText | null,
): (address: string) => string | null {
  const { entry, settled, mayLoad } = useGate(text);
  return useCallback(
    (address) => {
      if (!isExternal(address)) {
        return /^https?:/i.test(address) ? address : null;
      }
      const href = hrefOf(address);
      const load = entry.loads.get(href);
      return settled && mayLoad(href) && load?.state === "ready"
        ? load.url
        : null;
    },
    [entry, settled, mayLoad],
  );
}

const isSettled = (query: { isPending: boolean; failureCount: number }) =>
  !query.isPending || query.failureCount > 0;

function count(key: string, hrefs: readonly string[], by: 1 | -1): void {
  update(key, ({ waiting }) => {
    const next = new Map(waiting);
    for (const href of hrefs) {
      const places = (next.get(href) ?? 0) + by;
      if (places > 0) next.set(href, places);
      else next.delete(href);
    }
    return { waiting: next };
  });
}

/** Files whose network the reader switched, over what their settings say. */
const network = new Map<string, boolean>();
const networkListeners = new Set<() => void>();

/**
 * Whether the HTML, XML or SVG page at `url` may reach the network, and the
 * switch for it, shared by every place that frames the file. Null where there
 * is nothing to switch: an address that is no attachment's, or a server that
 * does not hold such pages back.
 */
export function useHtmlNetwork(url: string | undefined): {
  on: boolean;
  /** False until the reader's own setting is known; frame nothing before. */
  settled: boolean;
  toggle: () => void;
} | null {
  const version = useQuery(versionQuery);
  const prefs = useQuery(prefsQuery);
  const ref = parseAttachmentHref(url);
  const key =
    ref === null
      ? null
      : `${ref.project.kind === "slug" ? ref.project.slug : ref.project.id}/${ref.id}`;
  const chosen = useSyncExternalStore(
    useCallback((listener) => {
      networkListeners.add(listener);
      return () => networkListeners.delete(listener);
    }, []),
    () => (key === null ? undefined : network.get(key)),
  );
  if (key === null || version.data?.external_content === undefined) return null;
  const on = chosen ?? prefs.data?.html_network_access ?? false;
  return {
    on,
    settled: chosen !== undefined || isSettled(prefs),
    toggle: () => {
      network.set(key, !on);
      for (const listener of networkListeners) listener();
    },
  };
}

/**
 * An attachment's `/view` address, asking for the page with its network on.
 * The answer has `reloadFramesWhenAsked` load the frame with a pass in place
 * of the `on`: one address to render, and one place where passes are made.
 */
export function withNetwork(viewUrl: string): string {
  return `${viewUrl}${viewUrl.includes("?") ? "&" : "?"}${NETWORK_PARAM}=on`;
}
