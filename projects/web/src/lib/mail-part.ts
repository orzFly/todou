import { sel } from "@orz/ui-mail/names";
import {
  htmlText,
  isUtf8,
  readStagedTab,
  stagedFiles,
} from "@/lib/staged-preview.ts";

/**
 * Whether `url` is a part of a mail (T-1062). `@orz/ui-mail` makes an object
 * URL for each, and the only others a file has are those of the composer's
 * tray, whose file the reader picked.
 */
export function isMailPart(url: string | undefined): boolean {
  return url?.startsWith("blob:") === true && !stagedFiles.has(url);
}

/** A mail that says nothing but the HTML page in `file`. */
export async function mailOf(file: Blob): Promise<string> {
  const html = await htmlText(
    file,
    (await isUtf8(file)) ? "utf-8" : "windows-1252",
  );
  return [
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    html,
  ].join("\r\n");
}

const MAIL_PART = "/mail-part#";

/** Where a new tab shows a part of a mail, written as `stagedTabHref` is. */
export function mailPartHref(name: string, url: string): string {
  return `${MAIL_PART}${new URLSearchParams({ name, url })}`;
}

/**
 * Keeps a tab from opening a part of a mail at its own address, an object URL
 * of todou's origin, where the sender's page would stand as todou's. The
 * viewer inside `@orz/ui-mail` takes no address for its links from the app, so
 * a part's link is given one as the reader reaches for it, before the browser
 * reads it for a click, a drag or a menu. A part the viewer does not open is
 * saved, as it was at its own address, and so is one whose Download is pressed
 * with a modifier.
 */
export function keepMailPartsInTodou(): () => void {
  const mail = sel("orz-mail-message");
  const linkAt = (event: Event, address: string) =>
    event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>(`${mail} a[href^="${address}"]`)
      : null;

  const onReach = (event: Event) => {
    const link = linkAt(event, "blob:");
    if (link === null || link.hasAttribute("download")) return;
    link.setAttribute("href", mailPartHref(nameOf(link), link.href));
  };
  const onPress = (event: MouseEvent) => {
    onReach(event);
    const link = linkAt(event, "blob:");
    if (link === null || event.button === 2 || !opensTab(event)) return;
    event.preventDefault();
    save(link.download, link.href);
  };
  const onUnopened = (event: MouseEvent) => {
    if (event.defaultPrevented || opensTab(event)) return;
    const part = readStagedTab(linkAt(event, MAIL_PART)?.hash ?? "");
    if (part === null) return;
    event.preventDefault();
    save(part.name, part.url);
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  for (const type of ["pointerdown", "keydown"] as const) {
    document.addEventListener(type, onReach, { capture: true, signal });
  }
  for (const type of ["click", "auxclick"] as const) {
    document.addEventListener(type, onPress, { capture: true, signal });
  }
  document.addEventListener("click", onUnopened, { signal });
  return () => listeners.abort();
}

/** A click the browser answers with a tab or a window. */
const opensTab = ({ button, metaKey, ctrlKey, shiftKey }: MouseEvent) =>
  button !== 0 || metaKey || ctrlKey || shiftKey;

/** The part's name, which its Download has to itself. */
function nameOf(link: HTMLAnchorElement): string {
  const saves = document.querySelectorAll<HTMLAnchorElement>("a[download]");
  return [...saves].find(({ href }) => href === link.href)?.download ?? "";
}

function save(name: string, url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}
