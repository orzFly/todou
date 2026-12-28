import { Button } from "@orz/ui/components/button";
import {
  NavList,
  NavListHeading,
  NavListItem,
  NavListLink,
} from "@orz/ui/components/nav-list";
import { Pane } from "@orz/ui/components/pane";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@orz/ui/components/sheet";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { isPlainClick } from "@orz/ui/lib/link";
import { Link } from "@tanstack/react-router";
import { clsx } from "clsx";
import { ChevronDownIcon } from "lucide-react";
import { type MouseEvent, type ReactNode, Suspense, useState } from "react";
import { VersionFooter } from "@/components/footer.tsx";
import { PagePaper } from "@/components/layout/page-paper.tsx";
import { PagePending } from "@/components/page-skeleton.tsx";
import {
  groupCategories,
  type SettingsCategory,
} from "@/components/settings-categories.ts";
import { MD_UP } from "@/lib/breakpoints.ts";
import { useColumnScrollbar } from "@/lib/column-scrollbar.ts";
import { type NavCurrent, useNavCurrent } from "@/lib/nav-current.ts";
import { useSkinShell } from "@/lib/skin-shell.ts";
import { BORDER_OVERLAP, useHeaderHeight } from "@/lib/use-header-height.ts";

/**
 * How wide a settings page is (T-1182): a form is this, a list fills the
 * page, and a sample beside its control has a width of its own.
 */
export const FORM_WIDTH = "max-w-xl";
export const SAMPLE_WIDTH = "max-w-4xl";

/**
 * Categories on the left, the chosen one on the right (T-557). Below `md`
 * they move into a sheet, opened from a button naming the current one.
 * Exactly one of the two is mounted, so there is one nav to find.
 *
 * Every category is its own route, so the nav is links all the way down; the
 * Suspense here is what keeps the nav standing while a cold category loads,
 * where the shell's own boundary would have replaced it with the skeleton.
 */
export function SettingsLayout({
  label,
  categories,
  ownSidebar = false,
  children,
}: {
  label: string;
  categories: readonly SettingsCategory[];
  /**
   * The categories are the window's own sidebar, where the page stands beside
   * no other: the account's settings and the deployment's. A project's stand
   * on its paper, beside the chosen one.
   */
  ownSidebar?: boolean;
  children: ReactNode;
}) {
  const wide = useMediaQuery(MD_UP);
  const current = useNavCurrent();
  const headerHeight = useHeaderHeight();
  const { sidebarWidth } = useSkinShell();
  const scrollbar = useColumnScrollbar(ownSidebar && wide);
  const marks = categories.map((category) => current(category));
  const sheet = (
    <CategorySheet label={label} categories={categories} marks={marks} />
  );
  // In one place of the tree at every width: the window crossing `md` must not
  // take what is being typed there with it.
  const chosen = (
    <div className="min-w-0 flex-1">
      <Suspense fallback={<PagePending />}>{children}</Suspense>
    </div>
  );

  if (!ownSidebar) {
    return (
      <div
        className={clsx(
          "todou-settings-layout flex",
          wide ? "todou-settings-layout--on-paper" : "flex-col",
        )}
      >
        {wide ? (
          <nav aria-label={label} className="w-44 shrink-0">
            <CategoryLists categories={categories} marks={marks} />
          </nav>
        ) : (
          sheet
        )}
        {chosen}
      </div>
    );
  }
  return (
    <>
      {wide && (
        <Pane variant="sidebar" edge="end" asChild>
          <div
            data-header-follow=""
            className="todou-settings-layout-sidebar sticky flex shrink-0 flex-col self-start"
            style={{
              top: belowHeader(headerHeight),
              height: `calc(100dvh - ${headerHeight + BORDER_OVERLAP}px)`,
              width: sidebarWidth,
            }}
          >
            <div
              ref={scrollbar.slot}
              className="relative flex min-h-0 flex-1 flex-col"
            >
              <nav
                ref={scrollbar.viewport}
                aria-label={label}
                className={clsx(
                  "todou-settings-layout-sidebar-nav min-h-0 flex-1 overflow-y-auto overscroll-contain",
                  scrollbar.className,
                )}
              >
                <CategoryLists categories={categories} marks={marks} />
              </nav>
            </div>
            <VersionFooter className="todou-app-pane-footer shrink-0" />
          </div>
        </Pane>
      )}
      <PagePaper bare={!wide} className="flex-1">
        <div
          className={
            wide
              ? "todou-settings-layout-pane"
              : "todou-settings-layout flex flex-col"
          }
        >
          {wide ? null : sheet}
          {chosen}
        </div>
      </PagePaper>
    </>
  );
}

function CategorySheet({
  label,
  categories,
  marks,
}: {
  label: string;
  categories: readonly SettingsCategory[];
  marks: readonly NavCurrent[];
}) {
  const [open, setOpen] = useState(false);
  const here = categories.find((_, i) => marks[i] !== false);
  const Icon = here?.icon;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="outline" className="self-start">
          {Icon && <Icon />}
          {here?.label ?? label}
          <ChevronDownIcon className="todou-settings-layout-chevron" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" aria-describedby={undefined}>
        <SheetHeader>
          <SheetTitle>{label}</SheetTitle>
        </SheetHeader>
        <nav aria-label={label} className="todou-settings-layout-sheet-nav">
          <CategoryLists
            categories={categories}
            marks={marks}
            // A modified click opens a tab behind the sheet; the reader is
            // still choosing here, so it stays.
            onLinkClick={(event) => {
              if (isPlainClick(event)) setOpen(false);
            }}
          />
        </nav>
      </SheetContent>
    </Sheet>
  );
}

function CategoryLists({
  categories,
  marks,
  onLinkClick,
}: {
  categories: readonly SettingsCategory[];
  marks: readonly NavCurrent[];
  onLinkClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  let index = 0;
  return groupCategories(categories).map((run) => (
    <div key={run.items[0]?.to} className="not-first:mt-2">
      {run.group && <NavListHeading>{run.group}</NavListHeading>}
      <NavList>
        {run.items.map((category) => {
          const mark = marks[index++] ?? false;
          const Icon = category.icon;
          return (
            <NavListItem key={category.to}>
              <NavListLink asChild current={mark || undefined}>
                <Link
                  to={category.to}
                  params={category.params}
                  activeOptions={{ exact: true, includeSearch: false }}
                  onClick={onLinkClick}
                >
                  <Icon />
                  {category.label}
                </Link>
              </NavListLink>
            </NavListItem>
          );
        })}
      </NavList>
    </div>
  ));
}
