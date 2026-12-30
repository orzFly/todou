import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@orz/ui/components/select";
import {
  MEMBER_ROLES,
  type MemberRole,
  roleCovers,
  roleRankOf,
} from "@todou/shared";
import { clsx } from "clsx";

/**
 * The one role control on Members, Add person, an agent's projects and Grant
 * access (T-752): one width, and one way of saying a role is out of reach —
 * greyed, with `ceilingSuffix` after its name, never a `title` a phone cannot
 * show.
 */
export function RolePicker<R extends MemberRole = MemberRole>({
  id,
  value,
  onValueChange,
  roles = MEMBER_ROLES as readonly MemberRole[] as readonly R[],
  ceiling,
  ceilingSuffix,
  disabled,
  size = "sm",
  className,
  "aria-label": label,
}: {
  /** For the `Label` beside it, where it has one. */
  id?: string;
  value: R;
  onValueChange: (role: R) => void;
  /** What there is to pick from: every role, but for an invite link. */
  roles?: readonly R[];
  /** Only the roles this one covers are on offer; none means every role is. */
  ceiling?: MemberRole;
  /**
   * Written after each refused role ranked above `ceiling`, e.g. "— above the
   * owner". Guest under a reader ranks below it, and says what it can do that
   * a reader cannot.
   */
  ceilingSuffix?: string;
  disabled?: boolean;
  /** `default` where the role is what the page is about, not one of a row. */
  size?: "sm" | "default";
  className?: string;
  "aria-label": string;
}) {
  const ceilingRank = ceiling === undefined ? undefined : roleRankOf(ceiling);
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => onValueChange(next as R)}
    >
      <SelectTrigger
        id={id}
        size={size}
        className={clsx("w-28", className)}
        aria-label={label}
      >
        {/* The role alone: a stored role over the ceiling would otherwise
            carry its suffix into the trigger. */}
        <SelectValue>{value}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {roles.map((role) => {
          const refused =
            ceiling !== undefined &&
            ceilingRank !== undefined &&
            !roleCovers(ceiling, role);
          const above = refused && (roleRankOf(role) ?? 0) > ceilingRank;
          const suffix = above
            ? ceilingSuffix
            : refused
              ? "— can open issues"
              : undefined;
          return (
            <SelectItem
              key={role}
              value={role}
              // The stored role stays selectable even when it is already
              // beyond the ceiling, or the control would show a role the
              // project does not hold. Writing it back is the server's to
              // refuse.
              disabled={refused && role !== value}
            >
              {suffix ? `${role} ${suffix}` : role}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
