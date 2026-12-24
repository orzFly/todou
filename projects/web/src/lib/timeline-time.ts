/**
 * Where a timeline row's time goes below `sm`, where the row is inline flow
 * that wraps like a sentence: against the right edge, on the row's last line
 * if it fits there and on a line of its own if it does not — the same side a
 * comment header's time takes when it wraps (T-696). A float placed after the
 * text does exactly that, which no inline element can.
 * `src/css/event-head-row.css` sets it on the baseline of the row.
 */
export const TIMELINE_TIME_NARROW = "max-sm:float-right max-sm:ms-2";

/** The row a `TIMELINE_TIME_NARROW` time floats in, which has to contain it. */
export const TIMELINE_ROW_NARROW = "max-sm:flow-root";
