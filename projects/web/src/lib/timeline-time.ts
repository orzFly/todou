/**
 * Where a timeline row's time goes below `sm`, where the row is inline flow
 * that wraps like a sentence: against the right edge, on the row's last line
 * if it fits there and on a line of its own if it does not — the same side a
 * comment header's time takes when it wraps (T-696). A float placed after the
 * text does exactly that, which no inline element can.
 *
 * A float starts a line of its own, and lines of 12px and 13px text of one
 * height put their baselines apart. So the float is set as the row is,
 * `text-ui` on `leading-5`, and only the `<time>` inside it is drawn at
 * `text-ui-sm`: it sits on the float's 13px baseline, which is the row's.
 */
export const TIMELINE_TIME_NARROW =
  "max-sm:float-right max-sm:ms-2 max-sm:text-ui max-sm:leading-5 max-sm:*:text-ui-sm";

/** The row a `TIMELINE_TIME_NARROW` time floats in, which has to contain it. */
export const TIMELINE_ROW_NARROW = "max-sm:flow-root";
