const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ahead = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/**
 * When something ends, as the end of a sentence: "expires in 7 days",
 * "expires tomorrow", "expires in 3 hours". Rounded, because a link made for
 * seven days a second ago is one for seven days and not for six.
 */
export function expiresIn(ends: string, now: number): string {
  const left = Date.parse(ends) - now;
  if (left <= 0) return "expired";
  const hours = Math.round(left / HOUR);
  if (hours >= 24)
    return `expires ${ahead.format(Math.round(left / DAY), "day")}`;
  if (hours >= 1) return `expires ${ahead.format(hours, "hour")}`;
  return `expires ${ahead.format(Math.max(1, Math.round(left / MINUTE)), "minute")}`;
}
