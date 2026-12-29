import type { StoredPoint } from "../../db/project-schema.ts";
import type {
  ReplayedIssue,
  ReplayPoint,
  ReplayReason,
} from "../insights/replay.ts";

/** Stored by place: put a new kind at the end. */
const POINT_KINDS: readonly ReplayPoint["kind"][] = [
  "created",
  "moved_in",
  "status",
  "deleted",
  "restored",
];

export function storePoints(points: readonly ReplayPoint[]): StoredPoint[] {
  return points.map((point) => [
    point.at.getTime(),
    Math.max(point.id, 0),
    POINT_KINDS.indexOf(point.kind),
    point.beforeStatusId,
    point.afterStatusId,
    point.known ? 1 : 0,
    ...(point.reason === undefined ? [] : [point.reason]),
  ]) as StoredPoint[];
}

export function readPoints(
  issueId: number,
  stored: readonly StoredPoint[],
): Pick<ReplayedIssue, "issueId" | "points"> {
  return {
    issueId,
    points: stored.map(([at, id, kind, before, after, known, reason]) => ({
      // The creation has no event of its own and comes before all that do.
      id: id === 0 ? Number.MIN_SAFE_INTEGER : id,
      at: new Date(at),
      kind: POINT_KINDS[kind] as ReplayPoint["kind"],
      beforeStatusId: before,
      afterStatusId: after,
      known: known === 1,
      ...(reason === undefined ? {} : { reason: reason as ReplayReason }),
    })),
  };
}
