/**
 * Which unit of the move (T-1077) a file under `projects/web/src` is in, and
 * so whose a sheet of `src/css/` is: a sheet carries the name of the module it
 * draws. A path ending in `*` is everything that starts with it.
 *
 * Complete from the start, so that units moved at the same time never edit
 * it: a sheet named after no module is claimed by `sheets` in the unit's own
 * file under `units/`. The ones here are those design.md names.
 */
const under = (dir, ...names) => names.map((name) => `${dir}/${name}`);
const parts = (dir, ...names) => under(`components/${dir}`, ...names);

export const UNITS = {
  1: {
    files: [
      ...parts(
        "issue",
        "issue-row",
        "status-pill",
        "status-menu",
        "label-chip",
        "mark-read-button",
        "group-unread-button",
        "unread-marker",
      ),
      ...parts(
        "shared",
        "issue-ref",
        "issue-title",
        "user-chip",
        "watcher-stack",
        "fallback-glyph",
        "group-count",
        "group-header",
        "action-failure",
        "indent-elbow",
      ),
      "components/unread-badge",
      "components/activity-calendar/activity-card-list",
    ],
    // The public parts, which stand for no module of their own.
    sheets: [
      "code",
      "emphasis",
      "note",
      "online-dot",
      "page-title",
      "plain-link",
      "quiet-button",
      "quiet-icon",
    ],
  },
  2: {
    files: [
      "pages/issue-detail",
      ...parts(
        "issue",
        "sidebar-section",
        "blocks-section",
        "issue-return-row",
        "attachment-list",
        "attachment-delete",
        "attachment-bulk",
        "spec-entry",
        "metadata-section",
        "more-actions-menu",
        "entry-actions-menu",
      ),
      ...parts("shared", "trashed-blocker", "return-link"),
    ],
  },
  3: { files: parts("timeline", "questions-card") },
  4: {
    files: [
      ...parts("timeline", "comment-item", "composer", "composer-watchers"),
      ...parts(
        "shared",
        "comment-header-meta",
        "agent-badge",
        "revision-history",
        "watcher-detail",
      ),
      "components/issue/staged-files",
    ],
  },
  5: {
    files: [
      ...parts(
        "timeline",
        "event-row",
        "event-head-row",
        "event-group",
        "action-item",
        "timeline",
        "timeline-rule",
        "timeline-run",
        "fold-block",
        "reveal-all-eye",
        "spec-version-card",
        "spec-comment-card",
      ),
      "lib/timeline-time",
    ],
  },
  6: {
    files: [
      "pages/project-settings",
      "pages/macros-settings",
      "components/settings/statuses-section",
      "components/settings/add-person-dialog",
      "components/settings-layout",
      "components/shared/role-permissions-table",
    ],
  },
  7: {
    files: [
      ...under(
        "components",
        "shell",
        "project-switcher",
        "connection-banner",
        "footer",
        "create-project-dialog",
        "layout/app-pane",
        "layout/page-paper",
        "home/*",
      ),
      ...parts(
        "shared",
        "sticky-cap",
        "project-card",
        "project-icon",
        "project-row",
      ),
      "pages/projects",
    ],
  },
  8: {
    files: [
      "pages/spec-view",
      ...parts(
        "spec",
        "spec-composer",
        "spec-toolbar",
        "spec-file-tree",
        "spec-version-menu",
      ),
    ],
    sheets: ["spec-document"],
  },
  9: {
    files: [
      ...parts(
        "spec",
        "annotated-markdown",
        "newer-version-toast",
        "review-submit",
      ),
      "components/shared/spec-annotation-hover-card",
    ],
  },
  10: {
    files: [
      ...parts(
        "shared",
        "issue-link",
        "rich-chip",
        "comment-reference",
        "mention-link",
        "ref-title",
        "external-image",
        "issue-hover-card",
        "blocked-hover-card",
        "comment-hover-card",
      ),
      "pages/attachment-frame",
      "lib/project-ref-completion",
      "lib/editor/metadata-bulk-lang",
    ],
  },
  11: {
    files: [
      ...under("pages", "issue-list", "board", "muted", "new-issue"),
      ...parts("issue", "filter-bar", "staged-blocks"),
      "components/inbox/*",
    ],
  },
  12: {
    files: [
      ...parts(
        "issue",
        "metadata-browse",
        "metadata-dialog",
        "metadata-editor-tab",
        "move-issue-dialog",
        "picker-row",
        "ref-picker",
        "references-dialog",
      ),
      "components/shared/user-picker",
    ],
  },
  13: {
    files: [
      "pages/search",
      ...under(
        "components",
        "search-box",
        "search-highlight",
        "search-toggle",
        "search/byline",
      ),
      ...under("api", "search", "search-comment-target"),
    ],
  },
  14: {
    files: [
      ...under("pages", "login", "cli-auth", "grant-access", "invite"),
      ...parts("shared", "auth-target-picker", "access-pair"),
    ],
  },
  15: {
    files: [
      ...under(
        "pages",
        "profile-settings",
        "sign-in-settings",
        "tokens-settings",
        "agent-settings",
        "agents-settings",
        "admin-*",
        "user-profile",
      ),
      "components/admin/*",
      "components/user/*",
      ...parts("shared", "agent-projects", "token-table", "avatar-editor"),
      ...parts("settings", "scope-checklist", "token-created-dialog"),
      "components/appearance-previews",
    ],
  },
  16: {
    files: [
      "components/activity-calendar/activity-calendar",
      "components/insights/*",
      "pages/insights",
    ],
  },
  17: { files: ["components/page-skeleton"] },
};

/** The units a source file, relative to `projects/web/src`, is in: one. */
export function unitsOf(file) {
  const path = file.replace(/\.tsx?$/, "");
  return Object.entries(UNITS)
    .filter(([, { files }]) =>
      files.some((f) =>
        f.endsWith("*") ? path.startsWith(f.slice(0, -1)) : f === path,
      ),
    )
    .map(([unit]) => Number(unit));
}

/** The sheets of a unit by file name, given every source file there is. */
export function sheetsOf(unit, sources, claimed = []) {
  return new Set(
    [
      ...sources
        .filter((file) => unitsOf(file).includes(unit))
        .map((file) =>
          file
            .split("/")
            .at(-1)
            .replace(/\.tsx?$/, ""),
        ),
      ...(UNITS[unit].sheets ?? []),
      ...claimed,
    ].map((name) => `${name}.css`),
  );
}
