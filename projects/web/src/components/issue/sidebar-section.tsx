import { Button } from "@orz/ui/components/button";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { clsx } from "clsx";
import { PlusIcon } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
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
 *
 * `titleHidden` keeps that heading for a screen reader alone (T-891): Status,
 * Labels and Assignees are told apart by their values, and the heading is
 * still what names each value's button.
 */
export function SidebarSection({
  name,
  title,
  titleHidden = false,
  action,
  testId,
  className,
  children,
}: {
  /** The `data-sidebar-section` value the order test reads. */
  name: string;
  title: ReactNode;
  titleHidden?: boolean;
  action?: ReactNode;
  testId?: string;
  className?: string;
  children?: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      className={clsx("space-y-1.5", className)}
      data-sidebar-section={name}
      data-testid={testId}
    >
      {titleHidden ? (
        <h2 id={headingId} className="sr-only">
          {title}
        </h2>
      ) : (
        <div className="flex min-h-6 items-center justify-between gap-2">
          <GroupHeading asChild>
            <h2 id={headingId}>{title}</h2>
          </GroupHeading>
          {action}
        </div>
      )}
      <SectionHeading.Provider value={headingId}>
        {children}
      </SectionHeading.Provider>
    </section>
  );
}

/**
 * The value's box, the same whether it opens something or only shows.
 *
 * Its edge is the 1px transparent border every `Button` draws. The read-only
 * box writes one to match; the button leaves orz's alone, because a border
 * colour written in a class outranks the one orz gives it on hover. The
 * padding is that pixel short of the 8px the box reaches out by, or every
 * value would start a pixel right of its heading and of the Blocks rows above
 * its Add (T-746).
 */
const FIELD_VALUE =
  "-mx-2 flex h-auto min-h-control-sm flex-wrap items-center justify-start gap-1.5 px-[calc(--spacing(2)-1px)] py-1 text-left text-ui font-normal whitespace-normal";

const FIELD_VALUE_WIDTH = "w-[calc(100%+1rem)]";
const FIELD_VALUE_WIDTH_BEFORE_CONTROLS = "w-[calc(100%+0.5rem)]";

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
 * it. A read-only field that holds nothing is the caller's to leave out.
 *
 * `beforeControls` is for a value with controls after it on its row, as
 * Status has the bell and the ⋯: it stops at its own edge on the right rather
 * than reaching under them as a full-width value does.
 *
 * `empty` stands in for a value the field does not hold (T-891): a plus and
 * the field's name, where the heading that would have said it is hidden.
 * Empty or not it is one `Button` with other children, so the picker it
 * opens survives the first pick instead of losing its trigger.
 */
export function FieldValue({
  readOnly = false,
  beforeControls = false,
  empty,
  className,
  children,
  ...props
}: ComponentProps<typeof Button> & { beforeControls?: boolean } & (
    | { readOnly: true; empty?: never }
    | { readOnly?: false; empty?: string }
  )) {
  const heading = useContext(SectionHeading);
  const ownId = useId();
  const width = beforeControls
    ? FIELD_VALUE_WIDTH_BEFORE_CONTROLS
    : FIELD_VALUE_WIDTH;
  if (readOnly) {
    return (
      <div
        className={clsx(
          FIELD_VALUE,
          width,
          "border border-transparent",
          className,
        )}
        data-field-value=""
      >
        {children}
      </div>
    );
  }
  const id = props.id ?? ownId;
  const label =
    props["aria-label"] ??
    (empty === undefined ? undefined : `Add ${empty.toLowerCase()}`);
  return (
    <Button
      variant="ghost"
      size="sm"
      {...props}
      id={id}
      aria-label={label}
      aria-labelledby={
        label !== undefined || heading === undefined
          ? undefined
          : `${heading} ${id}`
      }
      className={clsx(
        FIELD_VALUE,
        width,
        // At least a touch target, not exactly one: a value that wraps
        // grows past it.
        "hover:text-foreground aria-expanded:text-foreground touch:min-h-field-touch",
        empty !== undefined && "text-muted-foreground",
        className,
      )}
      data-field-value=""
    >
      {empty === undefined ? (
        children
      ) : (
        <>
          {/* The 14px icon narrowed to the status dot's 8px, centred where
              the dot is, so the word after it starts where a status name
              does (T-891, measured in the browser). */}
          <PlusIcon className="-mx-0.75" />
          {empty}
        </>
      )}
    </Button>
  );
}
