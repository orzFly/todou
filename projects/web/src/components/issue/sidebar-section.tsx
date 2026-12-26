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
      className={clsx("todou-sidebar-section", className)}
      data-sidebar-section={name}
      data-testid={testId}
    >
      {titleHidden ? (
        <h2 id={headingId} className="sr-only">
          {title}
        </h2>
      ) : (
        <div className="todou-sidebar-section-head flex items-center justify-between">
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

/** The value's box, the same whether it opens something or only shows. */
const FIELD_VALUE =
  "todou-field-value flex h-auto flex-wrap items-center justify-start text-left whitespace-normal";

const FIELD_VALUE_WIDTH = "-mx-2 w-[calc(100%+1rem)]";
const FIELD_VALUE_WIDTH_BEFORE_CONTROLS =
  "todou-field-value--kind-status w-fit max-w-full";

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
 * Status has the bell and the ⋯: a block as wide as what it holds, which
 * `sidebar-section.css` draws in the status's colour (T-1085).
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
        className={clsx(FIELD_VALUE, width, className)}
        data-field-value=""
        data-readonly=""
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
        "touch:min-h-field-touch",
        className,
      )}
      data-field-value=""
      data-empty={empty === undefined ? undefined : ""}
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
