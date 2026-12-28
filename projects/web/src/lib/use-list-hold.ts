import { hashKey, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef } from "react";
import { holdLists } from "@/api/held-lists.ts";

/**
 * On what the list is held for: the head of a group, and the marker that
 * reads a card.
 */
export const HOLDS_LIST = { "data-holds-list": "" } as const;

const ON_IT = "[data-holds-list]";

/**
 * How long a mouse may lie still and the list with it. One left on a head by a
 * reader who has gone would keep the list as it was for as long.
 */
export const STILL_MS = 10_000;

/** A finger's click comes after its `pointerup`, and this much later at most. */
const CLICK_MS = 350;

const MODIFIERS = ["Shift", "Control", "Alt", "Meta"];

/**
 * Holds the lists drawn in `root` while the mouse is on what `HOLDS_LIST`
 * marks there, and for a finger, which rests on nothing, from when it goes
 * down there until it has clicked (T-1158).
 *
 * It takes a mouse that moved: one that lies where a list is drawn, or where a
 * head comes to lie as a row is pressed and its card opens beside the list,
 * aims at nothing. After a press on a head it still does, at the next one. A
 * key lets go, whatever it does, since who types does not aim, and what the key
 * did is then drawn whole.
 */
export function useListHold(
  root: RefObject<HTMLElement | null>,
  keys: readonly QueryKey[],
): void {
  const client = useQueryClient();
  const latest = useRef(keys);
  latest.current = keys;
  const id = hashKey(keys);
  // biome-ignore lint/correctness/useExhaustiveDependencies(id): the trigger, not an input — another list is not the one the mouse was aimed at.
  useEffect(() => {
    const list = root.current;
    if (list === null) return;
    const listening = new AbortController();
    let letGo: (() => void) | undefined;
    let aiming = false;
    let at = "";
    let still: ReturnType<typeof setTimeout> | undefined;
    let clicked: ReturnType<typeof setTimeout> | undefined;

    /** From now, for as long as a mouse may lie still. */
    const hold = () => {
      letGo ??= holdLists(client, latest.current);
      clearTimeout(still);
      still = setTimeout(rest, STILL_MS);
    };
    const release = () => {
      clearTimeout(still);
      clearTimeout(clicked);
      letGo?.();
      letGo = undefined;
    };
    const rest = () => {
      aiming = false;
      release();
    };
    const onIt = (event: Event) =>
      event.target instanceof Element && event.target.closest(ON_IT) !== null;

    // `pointerover` as well, which says that something else has come under a
    // mouse that lies still.
    const onMouse = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      let moved = false;
      if (event.type === "pointermove") {
        const now = `${event.clientX} ${event.clientY}`;
        moved = now !== at;
        at = now;
      }
      if (moved) aiming = true;
      if (!aiming || !onIt(event)) release();
      else if (moved || letGo === undefined) hold();
    };
    const onPress = (event: PointerEvent) => {
      if (event.pointerType !== "touch" && !onIt(event)) rest();
    };
    const onTouch = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      if (event.type === "pointerdown") {
        clearTimeout(clicked);
        if (onIt(event)) hold();
        else release();
      } else if (event.type === "pointerup") {
        clicked = setTimeout(release, CLICK_MS);
      } else {
        release();
      }
    };

    const { signal } = listening;
    const passive = { passive: true, signal };
    list.addEventListener("pointermove", onMouse, passive);
    list.addEventListener("pointerover", onMouse, passive);
    list.addEventListener("pointerleave", onMouse, passive);
    list.addEventListener("pointerdown", onTouch, passive);
    window.addEventListener("pointerdown", onPress, passive);
    window.addEventListener("pointerup", onTouch, passive);
    window.addEventListener("pointercancel", onTouch, passive);
    window.addEventListener(
      "keydown",
      ({ key }) => {
        if (!MODIFIERS.includes(key)) rest();
      },
      { capture: true, signal },
    );
    window.addEventListener("blur", rest, { signal });
    document.addEventListener("visibilitychange", rest, { signal });
    return () => {
      listening.abort();
      release();
    };
  }, [client, root, id]);
}
