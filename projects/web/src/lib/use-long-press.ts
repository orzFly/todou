import {
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
} from "react";

/** As long as iOS and Android wait. */
const HOLD_MS = 500;
/** How far a finger that is held still may stray. */
const STRAY_PX = 10;

/**
 * For what a finger holds: `onHold` is called while it is still down, and the
 * click that lifting it ends with goes nowhere. No event says a finger is held
 * in every browser; iOS sends no `contextmenu` for one.
 *
 * Spread on the element around what is pressed, so that the click is stopped
 * on its way down.
 */
export function useLongPress(onHold: () => void) {
  const latest = useRef(onHold);
  latest.current = onHold;
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);
  const handlers = useMemo(() => {
    const letGo = () => {
      if (press.current !== null) window.clearTimeout(press.current.timer);
      press.current = null;
    };
    return {
      onPointerDown: ({ pointerType, clientX, clientY }: PointerEvent) => {
        letGo();
        held.current = false;
        if (pointerType === "mouse") return;
        press.current = {
          x: clientX,
          y: clientY,
          timer: window.setTimeout(() => {
            press.current = null;
            held.current = true;
            latest.current();
          }, HOLD_MS),
        };
      },
      onPointerMove: ({ clientX, clientY }: PointerEvent) => {
        const from = press.current;
        if (from === null) return;
        if (Math.hypot(clientX - from.x, clientY - from.y) > STRAY_PX) letGo();
      },
      onPointerUp: letGo,
      onPointerCancel: letGo,
      onClickCapture: (event: MouseEvent) => {
        if (!held.current) return;
        held.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
      // Android's own answer to the same press.
      onContextMenu: (event: MouseEvent) => {
        if (press.current !== null || held.current) event.preventDefault();
      },
    };
  }, []);
  useEffect(() => handlers.onPointerCancel, [handlers]);
  return handlers;
}
