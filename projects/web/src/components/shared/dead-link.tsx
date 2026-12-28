import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { Link } from "@tanstack/react-router";
import type { ComponentProps, ReactNode } from "react";
import { PageTitle } from "@/components/shared/page-title.tsx";
import { NOT_CURRENT } from "@/lib/nav-current.ts";

/** A link that leads nowhere, drawn as a card that is not there is. */
export function DeadLink({
  icon,
  title,
  children,
}: {
  icon: ComponentProps<typeof EmptyState>["icon"];
  title: string;
  /** What to do about it. */
  children: ReactNode;
}) {
  return (
    <EmptyState
      orientation="vertical"
      icon={icon}
      title={<PageTitle>{title}</PageTitle>}
      action={
        <Button asChild size="sm" variant="outline">
          <Link to="/projects" activeOptions={NOT_CURRENT}>
            All projects
          </Link>
        </Button>
      }
    >
      {children}
    </EmptyState>
  );
}
