import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import type { IssueSearch } from "@/api/issues.ts";

/**
 * What a list's Keyword box holds (T-797), and its way into the address: the
 * project list's and the trash's alike. The page keeps it rather than the
 * box, because the rows have to narrow themselves by it while the server's
 * answer is still out (T-381).
 */
export function useKeyword(slug: string, search: IssueSearch) {
  const navigate = useNavigate();
  const router = useRouter();
  const write = (next: IssueSearch) =>
    navigate({
      to: "/projects/$slug",
      params: { slug },
      search: next,
      replace: true,
    });
  const [typed, setTyped] = useState(search.q ?? "");
  const word = typed.trim() === "" ? undefined : typed.trim();
  // The last value this page wrote into the URL, for telling our own write
  // apart from somebody else's down in the render-time sync.
  const written = useRef(search.q);
  const latest = useRef({ search, write });
  useEffect(() => {
    latest.current = { search, write };
  });
  const timer = useRef(0);
  const put = useCallback(
    (next: string | undefined) => {
      clearTimeout(timer.current);
      const { search: current, write } = latest.current;
      if (next === current.q) return;
      // On the way somewhere, a card just pressed say: a write now would turn
      // back to the list from it (T-1137).
      if (router.state.status === "pending") {
        timer.current = window.setTimeout(() => put(next), 50);
        return;
      }
      written.current = next;
      write({ ...current, q: next });
    },
    [router],
  );
  // Only the word may restart the timer, which is why the current search and
  // the writer are read through a ref. With them in the dependency array —
  // the writer being a fresh arrow every render — a settling mutation, an SSE
  // invalidation or an arriving query pushed the write out by another 300ms,
  // and under a busy feed it never landed at all.
  useEffect(() => {
    timer.current = window.setTimeout(() => put(word), 300);
    return () => clearTimeout(timer.current);
  }, [word, put]);
  // Nor may a press outrun it: one on a card leads away from the list, and
  // Back would come to it without the word (T-1137).
  useEffect(() => {
    const press = () => put(word);
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [word, put]);

  // A `?q=` link or a history step has to reach the box; the debounce landing
  // must not, or a write that fires mid-word resets the box to the word as it
  // stood 300ms ago and eats whatever was typed since.
  const [lastUrlQ, setLastUrlQ] = useState(search.q);
  if (lastUrlQ !== search.q) {
    setLastUrlQ(search.q);
    if (search.q !== written.current) setTyped(search.q ?? "");
  }

  // The URL is not where the effective search word lives: the debounce writes
  // `q` 300ms after the last keystroke, and leaving the page inside that
  // window drops the write entirely. A reader who types and opens a visible
  // card must come back to the list they were looking at, so the snapshot
  // takes `typed` — trimmed, empty meaning no param — over `search.q`.
  //
  // Its slot in the object is load-bearing too: targets are compared by
  // `JSON.stringify`, and a restored one arrives through `issueSearchSchema`,
  // which spells `q` first. Rebuilt in that order, the two spellings match
  // even when the URL has no `q` yet.
  const { q: _urlQ, ...rest } = search;
  const shown: IssueSearch = { q: word, ...rest };
  return { typed, setTyped, shown };
}
