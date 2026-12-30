import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@orz/ui/components/dialog";
import { GroupHeading } from "@orz/ui/components/group-heading";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@orz/ui/components/table";
import {
  type CapabilityId,
  can,
  cardScoped,
  MEMBER_ROLES,
  type MemberRole,
  minRoleOf,
  ownOnly,
  ROLE_RANK,
} from "@todou/shared";

type DisplayRow = {
  group: string;
  label: string;
  caps: readonly CapabilityId[];
};

/**
 * The catalog is cut by gate, which is the wrong grain to read: nobody wants
 * a row for `issue.count`. These rows regroup it for humans and carry no
 * role of their own — every cell is computed from the capabilities named
 * here, so a gate that moves moves this table with it.
 *
 * A test asserts each capability appears in exactly one row, which is the
 * whole guarantee that the table is not quietly missing a permission.
 */
export const DISPLAY_ROWS: readonly DisplayRow[] = [
  {
    group: "Read",
    label: "Browse the project, its issues and their timelines",
    caps: [
      "project.read",
      "project.stream",
      "project.mute",
      "issue.list",
      "issue.count",
      "issue.read",
      "issue.mark_read",
      "issue.mute",
      "timeline.read",
      "activity.read",
      "inbox.read",
    ],
  },
  {
    group: "Read",
    label: "See the project's insights",
    caps: ["insights.read"],
  },
  {
    group: "Read",
    label: "Read comments, questions and edit history",
    caps: ["comment.read", "question.read", "revision.read"],
  },
  {
    group: "Read",
    label: "Download attachments and read specs",
    caps: ["attachment.read", "spec.read"],
  },
  {
    group: "Read",
    label: "Read the metadata tools keep on a card",
    caps: ["metadata.read"],
  },
  {
    group: "Read",
    label: "See labels, statuses and reference rules",
    caps: ["label.list", "status.list", "reference.read"],
  },
  {
    group: "Read",
    label: "See how many issues use each label",
    caps: ["label.usage"],
  },
  {
    group: "Read",
    label: "See how many issues use each status",
    caps: ["status.usage"],
  },
  {
    group: "Read",
    label: "See the project's shared macros",
    caps: ["macro.list"],
  },
  {
    group: "Read",
    label: "Search, and see members",
    caps: ["search.run", "member.list"],
  },

  {
    group: "Read",
    // In the Read group because that is what it costs (T-280): anyone who can
    // see the project may turn its access links off, and doing so grants
    // nothing. Undoing sits at the same role on purpose — see the catalog.
    label: "Decline an agent's requests for access here, and undo that",
    caps: ["access_denial.list", "access_denial.set", "access_denial.remove"],
  },

  {
    group: "Read",
    // In the Read group because that is what it costs (T-340), the same as the
    // row above: a machine's role is one its owner's covers, so arranging your
    // own reaches nothing you do not already hold. Grouped by what it costs
    // rather than by what it resembles — the members row further down is an
    // admin's, and putting this beside it would draw a reader's permission
    // inside the Administer block.
    label: "Add and remove the machines you own here, and set their role",
    caps: ["member.set_own_agent", "member.remove_own_agent"],
  },

  { group: "Report", label: "Open a new issue", caps: ["issue.create"] },
  { group: "Report", label: "Post a comment", caps: ["comment.create"] },
  {
    group: "Report",
    label: "Upload an attachment",
    caps: ["attachment.upload"],
  },
  {
    group: "Report",
    label: "Delete an attachment",
    caps: ["attachment.delete"],
  },
  {
    group: "Report",
    label: "Withdraw questions",
    caps: ["question.withdraw"],
  },
  {
    group: "Report",
    label: "Edit the title and body of an issue",
    caps: ["issue.update"],
  },
  {
    group: "Report",
    label: "Edit or delete a comment",
    caps: ["comment.modify"],
  },
  {
    group: "Report",
    label: "Move an issue to the trash",
    caps: ["issue.trash"],
  },

  {
    group: "Collaborate",
    label: "Change status, assignees and labels",
    caps: ["issue.triage"],
  },
  {
    group: "Collaborate",
    label: "Apply field commands from a comment",
    caps: ["comment.commands"],
  },
  {
    group: "Collaborate",
    label: "Answer questions",
    caps: ["question.answer"],
  },
  {
    group: "Collaborate",
    label: "Withdraw anyone's questions",
    caps: ["question.withdraw_any"],
  },
  {
    group: "Collaborate",
    label: "Hide and unhide comments",
    caps: ["comment.hide"],
  },
  {
    group: "Collaborate",
    label: "Delete anyone's attachment",
    caps: ["attachment.delete_any"],
  },
  {
    group: "Collaborate",
    label: "Push, withdraw, review and resolve specs",
    caps: ["spec.push", "spec.withdraw", "spec.review", "spec.resolve"],
  },
  {
    group: "Collaborate",
    label: "Record that one issue is waiting for another",
    caps: ["issue.block"],
  },
  {
    group: "Collaborate",
    label: "Create, recolor and delete labels",
    caps: ["label.create", "label.update", "label.delete"],
  },
  {
    group: "Collaborate",
    label: "Create, edit, reorder and delete shared macros",
    caps: ["macro.manage"],
  },
  {
    group: "Collaborate",
    label: "Write the metadata tools keep on a card",
    caps: ["metadata.write"],
  },

  {
    group: "Administer",
    label: "Rename or delete the project",
    caps: ["project.update", "project.delete"],
  },
  {
    group: "Administer",
    label:
      "Add and remove members, and change their role — anyone's but your own",
    caps: ["member.set", "member.remove", "invite.list", "invite.manage"],
  },
  { group: "Administer", label: "Manage statuses", caps: ["status.manage"] },
  {
    group: "Administer",
    label: "Move an issue to another project",
    caps: ["issue.move", "issue.move_in"],
  },
  {
    group: "Administer",
    label: "Manage reference rules",
    caps: ["reference.manage"],
  },
];

/** Columns run the way the ladder does, so each one adds to the last. */
const COLUMNS: readonly MemberRole[] = [...MEMBER_ROLES].reverse();

/** Per cell, because where the author gate lifts differs by row (T-650). */
const ownerOnly = (role: MemberRole, row: DisplayRow): boolean =>
  row.caps.some((cap) => ownOnly(role, cap));

/** A row is granted only where every capability behind it is. */
const grants = (role: MemberRole, row: DisplayRow): boolean =>
  row.caps.every((cap) => can(role, cap));

/** The strictest gate the row covers — what the row effectively costs. */
const rowMinRole = (row: DisplayRow): MemberRole =>
  row.caps.reduce<MemberRole>((highest, cap) => {
    const min = minRoleOf(cap);
    return ROLE_RANK[min] > ROLE_RANK[highest] ? min : highest;
  }, "reader");

/** The rows in their groups, in the order the catalog lists them. */
const GROUPS: readonly { name: string; rows: readonly DisplayRow[] }[] =
  DISPLAY_ROWS.reduce<{ name: string; rows: DisplayRow[] }[]>((groups, row) => {
    const last = groups.at(-1);
    if (last?.name === row.group) last.rows.push(row);
    else groups.push({ name: row.group, rows: [row] });
    return groups;
  }, []);

/**
 * The header and every row over the same five columns, each a grid of its own.
 * Reporter's is the wider: on a 320px phone an even fifth is less than its name.
 */
const OVER_MARKS = "@max-xl:grid @max-xl:grid-cols-[1fr_1fr_1.15fr_1fr_1fr]";

/**
 * In a container, whose width decides how it is laid out. Below `@3xl` the
 * descriptions wrap. Below `@xl` they leave the roles no room beside them, so
 * each stands over its own row of marks, and the header over the marks alone.
 */
export function RolePermissionsTable() {
  return (
    <Table fill="inset" className="todou-role-permissions @max-xl:block">
      <TableHeader className="@max-xl:block">
        <TableRow className={OVER_MARKS}>
          <TableHead className="@max-xl:sr-only">Can</TableHead>
          {COLUMNS.map((role) => (
            <TableHead
              key={role}
              className="todou-role-permissions-role w-24 text-center @max-3xl:w-18 @max-xl:w-auto"
            >
              {role}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      {/* A body per group, so its heading row heads the rows it names for a
          screen reader too (scope="rowgroup") rather than only to the eye. */}
      {GROUPS.map((group) => (
        <TableBody key={group.name} className="@max-xl:block">
          <TableRow className="todou-role-permissions-section @max-xl:block">
            <TableHead
              scope="rowgroup"
              colSpan={COLUMNS.length + 1}
              className="todou-role-permissions-section-name h-auto @max-xl:block"
            >
              <GroupHeading>{group.name}</GroupHeading>
            </TableHead>
          </TableRow>
          {group.rows.map((row) => (
            <TableRow
              key={row.label}
              data-min-role={rowMinRole(row)}
              className={`todou-role-permissions-row ${OVER_MARKS}`}
            >
              <TableCell className="todou-role-permissions-can @max-xl:col-span-full">
                {row.label}
              </TableCell>
              {COLUMNS.map((role) => (
                <TableCell
                  key={role}
                  className="todou-role-permissions-mark text-center"
                  aria-label={`${row.label} · ${role}`}
                >
                  {grants(role, row) ? "✓" : "—"}
                  {grants(role, row) && ownerOnly(role, row) && (
                    <span className="todou-role-permissions-limit">
                      {cardScoped(role) ? " †" : " *"}
                    </span>
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      ))}
    </Table>
  );
}

export function RolePermissionsDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="link"
          size="sm"
          className="todou-role-permissions-trigger"
        >
          What can each role do?
        </Button>
      </DialogTrigger>
      {/* The `sm:` variant, because DialogContent's own default is
          `sm:max-w-sm` and a plain `max-w-*` never outranks it. */}
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>What each role can do</DialogTitle>
          <DialogDescription>
            ✓ * only reaches what you posted yourself. ✓ † only reaches the
            issues you opened yourself.
          </DialogDescription>
        </DialogHeader>
        <div className="@container flex max-h-[60vh] flex-col">
          <RolePermissionsTable />
        </div>
      </DialogContent>
    </Dialog>
  );
}
