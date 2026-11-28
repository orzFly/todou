import { cn } from "@orz/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@orz/ui/components/select";
import { MEMBER_ROLES, type MemberRole, roleRankOf } from "@todou/shared";

/**
 * The one role control on Members, Add person, an agent's projects and Grant
 * access (T-752): one width, and one way of saying a role is out of reach —
 * greyed, with `ceilingSuffix` after its name, never a `title` a phone cannot
 * show.
 */
export function RolePicker({
  value,
  onValueChange,
  ceiling,
  ceilingSuffix,
  disabled,
  className,
  "aria-label": label,
}: {
  value: MemberRole;
  onValueChange: (role: MemberRole) => void;
  /** The highest role on offer; none means every role is. */
  ceiling?: MemberRole;
  /** Written after each role above `ceiling`, e.g. "— above the owner". */
  ceilingSuffix?: string;
  disabled?: boolean;
  className?: string;
  "aria-label": string;
}) {
  const ceilingRank = ceiling === undefined ? undefined : roleRankOf(ceiling);
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => onValueChange(next as MemberRole)}
    >
      <SelectTrigger
        size="sm"
        className={cn("w-28", className)}
        aria-label={label}
      >
        {/* The role alone: a stored role over the ceiling would otherwise
            carry its suffix into the trigger. */}
        <SelectValue>{value}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {MEMBER_ROLES.map((role) => {
          const rank = roleRankOf(role);
          const above =
            ceilingRank !== undefined &&
            rank !== undefined &&
            rank > ceilingRank;
          return (
            <SelectItem
              key={role}
              value={role}
              // The stored role stays selectable even when it is already over
              // the ceiling, or the control would show a role the project
              // does not hold. Writing it back is the server's to refuse.
              disabled={above && role !== value}
            >
              {above && ceilingSuffix ? `${role} ${ceilingSuffix}` : role}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
