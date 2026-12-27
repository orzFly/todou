// Module indirection over the compile-time globals so components stay
// mockable (vi.mock) and never depend on how `define` behaves under vitest.
export const WEB_VERSION = __TODOU_VERSION__;
export const REPO_URL = __TODOU_REPO_URL__;

/** `<tag>-<commits since>-g<hash>-dirty`, of which only the tag is certain. */
const DESCRIBED = /^(.+?)(?:-(\d+)-g([0-9a-f]+))?(-dirty)?$/;

/**
 * Two versions on one line, by what tells them apart (T-1146): the commits
 * since the tag, the tags too where they differ, and the hashes only where
 * nothing else does, as on two branches of one length.
 */
export function versionChange(from: string, to: string): string {
  const [, tag, since, hash = "", dirty = ""] = DESCRIBED.exec(from) ?? [];
  const [, nextTag, nextSince, nextHash = "", nextDirty = ""] =
    DESCRIBED.exec(to) ?? [];
  const short = [tag, since].filter(Boolean).join("-") + dirty;
  const nextShort = [nextTag, nextSince].filter(Boolean).join("-") + nextDirty;
  if (short === nextShort) {
    return hash && nextHash
      ? `${hash.slice(0, 7)} → ${nextHash.slice(0, 7)}`
      : `${from} → ${to}`;
  }
  return tag === nextTag && since && nextSince
    ? `${short} → ${nextSince}${nextDirty}`
    : `${short} → ${nextShort}`;
}
