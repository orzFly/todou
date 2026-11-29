import { ToolbarButton, ToolbarGroup } from "@orz/ui/components/toolbar";
import type { ReactNode } from "react";

/**
 * A toggle drawn as orz draws one that is on: a group of one with
 * `selection="multiple"`, a check item once in the ⋯. A lone `ToolbarButton`
 * with `aria-pressed` looks the same on as off under the default style
 * (T-850).
 * Counted on the ⋯ only when `active` says so: on is as often how the page
 * opens, or a preference the reader keeps, as a departure from either.
 */
export function ToolbarToggle({
  value,
  on,
  active = false,
  disabled,
  priority,
  onToggle,
  children,
}: {
  value: string;
  on: boolean;
  active?: boolean;
  disabled?: boolean;
  priority?: number;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <ToolbarGroup
      // Radix gives a `multiple` group `role="toolbar"`, an unnamed toolbar
      // nested in the bar (UI-336).
      role="group"
      selection="multiple"
      priority={priority}
      active={active}
      value={on ? [value] : []}
      onValueChange={(next) => {
        if (next.includes(value) !== on) onToggle();
      }}
    >
      <ToolbarButton value={value} disabled={disabled}>
        {children}
      </ToolbarButton>
    </ToolbarGroup>
  );
}
