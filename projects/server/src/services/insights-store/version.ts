/**
 * Raise this whenever what counts as activity, or what a stored point says,
 * changes. Each project holds the number it was last filled in by
 * (`project_meta.insights_version`), and one that is behind is filled in again
 * at the next start, or at the first read if that comes sooner (T-1226).
 */
export const INSIGHTS_VERSION = 1;
