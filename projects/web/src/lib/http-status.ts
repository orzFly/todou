/**
 * Every `/api` failure the client throws is a `TodouError`, which carries the
 * HTTP status the server answered with; network-level failures carry none.
 * The three error states in `AuthedLayout` and the custom `throwOnError` in
 * `ProjectLayout` all branch on this, so the cast lives here rather than
 * being repeated per call site.
 */
export function statusOf(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

/**
 * Whether a page's read found nothing at its address. The server answers 422
 * and not 404 where the address could name nothing in the first place, a slug
 * in capitals or `/issues/abc` (T-1248), and a reader has the same to do about
 * either. Only for a read that sends nothing but its address: a search too
 * long to run is a 422 as well.
 */
export function isMissing(error: unknown): boolean {
  const status = statusOf(error);
  return status === 404 || status === 422;
}

/**
 * Classifies read failures by whether cached content is still safe to show.
 * A refused request makes that cache known-stale, while session loss belongs
 * to AuthedLayout so page-level reads stay silent.
 */
export type ReadFailureKind = "transient" | "refused" | "session";

export function classifyReadFailure(error: unknown): ReadFailureKind {
  const status = statusOf(error);
  if (status === 401) return "session";
  if (status !== undefined && status >= 400 && status < 500) return "refused";
  return "transient";
}
