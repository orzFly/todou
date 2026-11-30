import { cn } from "@orz/ui";
import { Button } from "@orz/ui/components/button";
import { GroupHeading } from "@orz/ui/components/group-heading";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useId,
} from "react";

/** The id of the section heading a `FieldValue` is the value of. */
const SectionHeading = createContext<string | undefined>(undefined);

/**
 * One header row for every section of the issue sidebar (T-403): the title,
 * and an optional control pinned to the right of it.
 *
 * The sections without a control use it too. Sharing it only where there is a
 * button would leave two header implementations behind, and a later edit to
 * one of them is exactly the drift this replaced — the controls were four
 * different shapes when they lived under their sections' content.
 *
 * `title` takes a node because Latest spec's version, Attachments' count and
 * the links those two titles became are part of the title itself.
 *
 * The heading is an `h2`: the issue title is the page's `h1`, and a section
 * of the sidebar is one level under it, not two.
 */
export function SidebarSection({
  name,
  title,
  action,
  testId,
  focusRef,
  children,
}: {
  /** The `data-sidebar-section` value the order test reads. */
  name: string;
  title: ReactNode;
  action?: ReactNode;
  testId?: string;
  /**
   * Takes focus coming back from an overlay whose opener has unmounted while
   * it was up, which is the section's last resort once nothing inside it
   * survives (T-430). The `tabIndex` and the ring ride along rather than being
   * props of their own: without the first `.focus()` does nothing, without the
   * second a keyboard user is given no sign of where focus went, and the
   * sections needing none of it keep an unfocusable `<section>`.
   */
  focusRef?: Ref<HTMLElement>;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      ref={focusRef}
      tabIndex={focusRef === undefined ? undefined : -1}
      className={
        focusRef === undefined
          ? "space-y-1.5"
          : "space-y-1.5 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      }
      data-sidebar-section={name}
      data-testid={testId}
    >
      <div className="flex min-h-6 items-center justify-between gap-2">
        <GroupHeading asChild>
          <h2 id={headingId}>{title}</h2>
        </GroupHeading>
        {action}
      </div>
      <SectionHeading.Provider value={headingId}>
        {children}
      </SectionHeading.Provider>
    </section>
  );
}

/**
 * The value's box, the same whether it opens something or only shows.
 *
 * Its edge is the 1px transparent border every `Button` draws, written here
 * so the read-only box has one too; the padding is that pixel short of the
 * 8px the box reaches out by, or every value would start a pixel right of
 * its heading and of the Blocks rows above its Add (T-746).
 */
const FIELD_VALUE =
  "-mx-2 flex h-auto min-h-control-sm w-[calc(100%+1rem)] flex-wrap items-center justify-start gap-1.5 border border-transparent px-[calc(--spacing(2)-1px)] py-1 text-left text-ui font-normal whitespace-normal";

/**
 * A sidebar field's value, which is also what opens its picker or menu
 * (T-746): there is no pencil beside the heading to find first. Full width,
 * reaching out by its own padding so the value lines up with the heading
 * above it, and as tall as what it holds.
 *
 * Its name is the field's and then the value — "Status Todo" — read from the
 * heading of the `SidebarSection` it sits in. An `aria-label` of its own
 * replaces both, for a row whose text is not a value ("Add").
 *
 * `readOnly` draws the same box as plain text: in the trash, or without the
 * right to change it, the value is still shown and nothing offers to change
 * it. An empty value reads "None".
 */
export function FieldValue({
  readOnly = false,
  empty = false,
  className,
  children,
  ...props
}: ComponentProps<typeof Button> & {
  readOnly?: boolean;
  empty?: boolean;
}) {
  const heading = useContext(SectionHeading);
  const ownId = useId();
  const id = props.id ?? ownId;
  const content = empty ? (
    <span className="text-muted-foreground">None</span>
  ) : (
    children
  );
  if (readOnly) {
    return (
      <div className={cn(FIELD_VALUE, className)} data-field-value="">
        {content}
      </div>
    );
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      {...props}
      id={id}
      aria-labelledby={
        props["aria-label"] !== undefined || heading === undefined
          ? undefined
          : `${heading} ${id}`
      }
      className={cn(FIELD_VALUE, className)}
      data-field-value=""
    >
      {content}
    </Button>
  );
}
