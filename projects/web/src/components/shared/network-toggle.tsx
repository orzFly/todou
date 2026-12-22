import {
  ToolbarButton,
  ToolbarLabel,
  useToolbar,
} from "@orz/ui/components/toolbar";
import { GlobeIcon } from "lucide-react";

/**
 * Lets one HTML page reach the network (T-1021), held down while it may.
 * Built as orz's `ContentSourceToggle`, which it stands beside.
 */
export function NetworkToggle({
  on,
  onToggle,
}: {
  on: boolean;
  onToggle: () => void;
}) {
  const inBar = useToolbar() !== null;
  return (
    <ToolbarButton
      type="button"
      size={inBar ? undefined : "xs"}
      aria-pressed={on}
      onClick={onToggle}
      priority={0.5}
    >
      <GlobeIcon />
      <ToolbarLabel>Network</ToolbarLabel>
    </ToolbarButton>
  );
}
