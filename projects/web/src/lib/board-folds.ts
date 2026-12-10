/**
 * Which board columns a reader folded (T-915), kept in this browser only.
 * Per account and per project: a status id is unique within its project
 * alone, since a project may live in a database of its own. The project's id
 * rather than its slug, so a rename keeps the folds.
 */
export function boardFoldsKey(userId: number, projectId: number): string {
  return `todou:board-folds:v1:${userId}:${projectId}`;
}

/**
 * The folded status ids in a stored payload. Anything malformed reads as
 * nothing folded rather than as a partial list, and the next toggle writes
 * over it.
 */
export function parseBoardFolds(raw: string | null): number[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  if (!parsed.every((id) => typeof id === "number")) return [];
  return parsed;
}

/**
 * The folds after toggling one column. Ids no longer among `known` — the
 * project's current statuses — are dropped on the way, so a deleted status
 * does not linger in storage; without `known`, every stored id is kept.
 */
export function toggleBoardFold(
  raw: string | null,
  statusId: number,
  known?: readonly number[],
): number[] {
  const kept = parseBoardFolds(raw).filter(
    (id) => known === undefined || known.includes(id),
  );
  return kept.includes(statusId)
    ? kept.filter((id) => id !== statusId)
    : [...kept, statusId];
}
