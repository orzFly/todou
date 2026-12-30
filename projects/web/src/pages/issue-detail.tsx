import { AvatarGroup } from "@orz/ui/components/avatar";
import { Button } from "@orz/ui/components/button";
import { Card, CardContent, CardHeader } from "@orz/ui/components/card";
import { Input } from "@orz/ui/components/input";
import { Pane } from "@orz/ui/components/pane";
import { DelayedSkeleton, Skeleton } from "@orz/ui/components/skeleton";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { belowHeader } from "@orz/ui/hooks/viewport-chrome";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  usePrefetchQuery,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  type BlockRef,
  can,
  canOver,
  formatRef,
  type Issue,
  type Member,
  type Status,
} from "@todou/shared";
import { clsx } from "clsx";
import {
  CheckIcon,
  PanelRightIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { attachmentsQuery } from "@/api/attachments.ts";
import {
  issueQuery,
  useIssueStatusMutation,
  useRestoreIssueMutation,
} from "@/api/issues.ts";
import { useRefPlacement } from "@/api/prefs.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  projectWatchersQuery,
  statusesQuery,
  useCan,
  useViewerRole,
} from "@/api/queries.ts";
import { useRefPrefix } from "@/api/references.ts";
import { useIssueSpec } from "@/api/spec.ts";
import { useOpenedEvent } from "@/api/timeline.ts";
import { AssigneePicker } from "@/components/issue/assignee-picker.tsx";
import {
  AttachmentList,
  AttachmentSidebarSection,
} from "@/components/issue/attachment-list.tsx";
import { CardAttachmentViewer } from "@/components/issue/attachment-markdown.tsx";
import {
  type BlockDirection,
  BlockSection,
  blockSectionOf,
} from "@/components/issue/blocks-section.tsx";
import {
  EntryActionsMenu,
  EntryHeaderActions,
  QUOTE_HOST,
  useTimeOpensMenu,
} from "@/components/issue/entry-actions-menu.tsx";
import { HeadingControl } from "@/components/issue/heading-control.tsx";
import { IssueDetailsSheet } from "@/components/issue/issue-details-sheet.tsx";
import { IssueReturnRow } from "@/components/issue/issue-return-row.tsx";
import { LabelChips } from "@/components/issue/label-chip.tsx";
import {
  LabelPicker,
  useCanCreateLabels,
  useCreateLabel,
} from "@/components/issue/label-picker.tsx";
import { MarkReadOnView } from "@/components/issue/mark-read-on-view.tsx";
import {
  MetadataSection,
  useMetadataPresence,
} from "@/components/issue/metadata-section.tsx";
import {
  IssueActionsHost,
  IssueMoreActions,
  type SidebarAdd,
} from "@/components/issue/more-actions-menu.tsx";
import { MuteMenu } from "@/components/issue/mute-menu.tsx";
import {
  FieldValue,
  SidebarSection,
} from "@/components/issue/sidebar-section.tsx";
import {
  SpecEntryRow,
  SpecSidebarSection,
} from "@/components/issue/spec-entry.tsx";
import {
  StagedFileTray,
  StagedFileUploadButton,
  useStagedFiles,
} from "@/components/issue/staged-files.tsx";
import { StatusMenu } from "@/components/issue/status-menu.tsx";
import { StatusPill, statusColor } from "@/components/issue/status-pill.tsx";
import { TitleRefusal } from "@/components/issue/title-refusal.tsx";
import { usePageTicks } from "@/components/issue/use-page-ticks.ts";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import {
  COMMENT_BODY,
  COMMENT_CARD_HEADER,
  CommentHeaderIdentity,
  CommentHeaderLine,
  CommentHeaderMeta,
} from "@/components/shared/comment-header-meta.tsx";
import { NO_TITLE } from "@/components/shared/issue-title.tsx";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/shared/markdown-editor.tsx";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import {
  CollectionCloseLink,
  IssueReturnLink,
} from "@/components/shared/return-link.tsx";
import { RevisionHistory } from "@/components/shared/revision-history.tsx";
import {
  displayNameOf,
  UserAvatar,
  UserChip,
} from "@/components/shared/user-chip.tsx";
import {
  Composer,
  useCommentComposer,
} from "@/components/timeline/composer.tsx";
import {
  OpenQuestionsContext,
  useOpenQuestionsOnScreen,
} from "@/components/timeline/open-questions.tsx";
import {
  QuoteReplyProvider,
  useQuoteTarget,
} from "@/components/timeline/quote-reply.tsx";
import { RevealAllEye } from "@/components/timeline/reveal-all-eye.tsx";
import { RevealedRunsProvider } from "@/components/timeline/revealed-runs.tsx";
import { SelectionQuote } from "@/components/timeline/selection-quote.tsx";
import { Timeline } from "@/components/timeline/timeline.tsx";
import { TimelineDivider } from "@/components/timeline/timeline-divider.tsx";
import { useDiscardGuard } from "@/components/timeline/use-discard-guard.tsx";
import { LG_UP, SM_UP } from "@/lib/breakpoints.ts";
import { useLayoutContext, useWidthQuery } from "@/lib/content-width.tsx";
import { useRefCompletion } from "@/lib/editor/ref-completion.ts";
import { useIssueImages } from "@/lib/external-content.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { focusBack, focusHome } from "@/lib/focus-keeper.ts";
import { IN_HAND } from "@/lib/in-hand.ts";
import { coversCollection, useCardCollection } from "@/lib/layout.ts";
import { usePageInsets } from "@/lib/low-window.ts";
import { openInSight } from "@/lib/on-screen-keyboard.ts";
import { useShellHeader } from "@/lib/shell-header.ts";
import { wordUnfinished } from "@/lib/unfinished-word.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useHeaderHeight } from "@/lib/use-header-height.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

export function IssueDetailPage() {
  const { slug, number: numberParam } = useParams({
    from: "/authed/projects/$slug/issues/$number",
  });
  const issueNumber = Number(numberParam);
  // Asked for along with the reads that suspend the page, not once it has
  // drawn: until the list is in, each picture in a body is a line high, and
  // all of them grow at once when it arrives (T-1022).
  usePrefetchQuery(attachmentsQuery(slug, issueNumber));
  return (
    <CardAttachmentViewer slug={slug} issueNumber={issueNumber}>
      <IssueDetail />
    </CardAttachmentViewer>
  );
}

function IssueDetail() {
  const { slug, number: numberParam } = useParams({
    from: "/authed/projects/$slug/issues/$number",
  });
  const issueNumber = Number(numberParam);

  const me = useSuspenseQuery(meQuery);
  const issue = useSuspenseQuery(issueQuery(slug, issueNumber));
  const statuses = useSuspenseQuery(statusesQuery(slug));
  const labels = useSuspenseQuery(labelsQuery(slug));
  const members = useSuspenseQuery(membersQuery(slug));
  // Not suspending: presence is decoration and must never hold the page.
  const watchers = useQuery(projectWatchersQuery(slug)).data?.issues[
    String(issueNumber)
  ];

  const composer = useCommentComposer(
    slug,
    issueNumber,
    me.data,
    issue.data.id,
  );
  // Wraps TitleBlock rather than living inside it, so the trigger for the
  // return row's title mirror is unaffected by the block swapping itself for
  // the rename form.
  const titleRef = useRef<HTMLDivElement>(null);
  // Reserve clearance for the title mirror and composer when jumping to a
  // timeline anchor, including before the mirror becomes visible (T-299).
  const rowRef = useRef<HTMLDivElement>(null);
  const titleEdge = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  // The shell's header first: the insets count only what they are given.
  const header = useShellHeader();
  usePageInsets({ top: [header, rowRef], bottom: [composerRef] });
  const headerHeight = useHeaderHeight();
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  const atEnd = useInView(end);
  const openQuestions = useOpenQuestionsOnScreen();
  // Which of the three homes the back control takes (T-461). The header's nav
  // keeps it below `sm`; from there it travels with the heading, inside the
  // column until the viewport leaves a gutter to hang it in. Beside the
  // collection it was opened from it takes none: the card closes with a ✕
  // at the title row's end instead (T-936).
  const layout = useLayoutContext();
  const withCollection = layout.card === "beside" ? layout.collection : null;
  const headingCarriesBack = useMediaQuery(SM_UP) && withCollection === null;
  // Alone in the collection's place, the collection is where back goes.
  const cardCollection = useCardCollection();
  const backTo = coversCollection(layout) ? cardCollection : null;
  // Where the details live (T-800): the column beside the timeline from
  // `lg` up, a sheet from the bottom edge under it. One `Sidebar` either way.
  // Asked of the box the page is in, which beside the pane is not the window
  // (T-904).
  const wide = useWidthQuery(LG_UP);
  // Not read off the member list, which a guest is refused and an instance
  // admin may be missing from.
  const role = useViewerRole(slug);
  const viewer = { id: me.data.id, role };
  const authored = issue.data.author.id === me.data.id;
  const trashed = issue.data.deleted_at !== null;
  const canTriage = can(role, "issue.triage") && !trashed;
  const canEdit = canOver(role, "issue.update", authored) && !trashed;
  const canTrash = canOver(role, "issue.trash", authored);
  // Without it the timeline ends the page, as it does in the trash (T-1092).
  const canComment = can(role, "comment.create") && !trashed;
  // Built from the route params, never from `location`: a `#comment-<id>`
  // permalink changes the location, and opening the run it names is exactly
  // what the reveal state is for (T-327).
  const cardKey = `${slug}/${issueNumber}`;
  const [detailsOpen, setDetailsOpen] = useState(false);
  // `/issues/7 → /issues/8` is one route with a changed param, so this state
  // would otherwise greet the next card with card 7's sheet still up.
  // Adjusted during the render that sees the new card, as RevealedRunsProvider
  // does, so no frame of the next card shows it open.
  const [detailsCard, setDetailsCard] = useState(cardKey);
  if (detailsCard !== cardKey) {
    setDetailsCard(cardKey);
    setDetailsOpen(false);
  }
  const canMove = can(role, "issue.move");
  const sidebar = (
    <Sidebar
      slug={slug}
      issue={issue.data}
      statuses={statuses.data}
      allLabels={labels.data}
      members={members.data}
      canDelete={canTrash}
      canMove={canMove}
      trashed={trashed}
      // A dialog over a sheet would leave the sheet standing behind it once
      // the dialog is done; the sheet goes first.
      onBeforeDialog={wide ? undefined : () => setDetailsOpen(false)}
    />
  );
  // What the title bar and the row under the heading carry on a phone, where
  // there is no column of details to keep Status in view.
  const statusControl = (
    <IssueStatusControl
      slug={slug}
      issue={issue.data}
      statuses={statuses.data}
      editable={canTriage}
    />
  );
  const detailsButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Details"
      aria-haspopup="dialog"
      onClick={() => setDetailsOpen(true)}
    >
      <PanelRightIcon />
    </Button>
  );

  return (
    <IssueActionsHost slug={slug} issue={issue.data} canMove={canMove}>
      {/* The column is `wide`'s, not a breakpoint's: a class asking the window
      would disagree with the details it is laid out for beside the pane. */}
      <div
        className={clsx(
          "grid gap-8",
          wide && "grid-cols-[minmax(0,1fr)_236px]",
        )}
      >
        {/* Nothing in the trash is ever unread, so there is no position to
        advance while looking at one — the endpoint would 404. */}
        {!trashed && <MarkReadOnView slug={slug} number={issueNumber} />}
        {/* Above both the row and the timeline: the row only mirrors the
        reveal entry the timeline's own section line carries (T-281). */}
        <RevealedRunsProvider card={cardKey}>
          {/* Inside, so one provider covers both the timeline the Quote reply
            entries live in and the Composer they write into. */}
          <QuoteReplyProvider>
            <OpenQuestionsContext.Provider value={openQuestions.value}>
              <div ref={columnRef} className="min-w-0">
                {/* Reserves nothing: it overlays this column with a mirror of the
                heading — and of the back control travelling with it — once the
                real one has scrolled away. */}
                <IssueReturnRow
                  slug={slug}
                  issue={issue.data}
                  watchTarget={titleRef}
                  rowRef={rowRef}
                  edgeRef={titleEdge}
                  backTo={backTo}
                  close={
                    withCollection === null ? undefined : (
                      <CollectionCloseLink
                        collection={withCollection}
                        mirrored
                      />
                    )
                  }
                  mirror={<RevealAllEye />}
                  controls={
                    wide ? undefined : (
                      <>
                        {statusControl}
                        {detailsButton}
                      </>
                    )
                  }
                />
                <div className="space-y-4">
                  {trashed && (
                    <TrashBanner
                      slug={slug}
                      issue={issue.data}
                      canRestore={canTrash}
                    />
                  )}
                  {/* The back control rides with the heading rather than with the
                  sticky row above, so it scrolls away with the title it
                  belongs to and comes back with the title mirror (T-461). It
                  sits outside `TitleBlock` on purpose: that block swaps itself
                  for a rename form, and a control nested inside would vanish
                  for as long as the reader is editing. */}
                  <div
                    ref={titleRef}
                    data-testid="issue-title-block"
                    className="todou-issue-header relative flex"
                  >
                    {headingCarriesBack && (
                      <HeadingControl className="todou-issue-header-back">
                        <IssueReturnLink
                          slug={slug}
                          collection={backTo}
                          scale="heading"
                        />
                      </HeadingControl>
                    )}
                    <div className="todou-issue-header-body min-w-0 flex-1">
                      {/* Keyed, as the body below is: one route draws every
                      card, and an edit left open would go on to the next one
                      with this card's words in it. */}
                      <TitleBlock
                        key={issue.data.id}
                        slug={slug}
                        issue={issue.data}
                        readOnly={!canEdit}
                      />
                      {!wide && (
                        <div
                          className="todou-issue-header-controls flex items-center"
                          data-testid="issue-title-controls"
                        >
                          {statusControl}
                          {!trashed && issue.data.assignees.length > 0 && (
                            <AssigneeButton
                              slug={slug}
                              issue={issue.data}
                              members={members.data}
                              editable={canTriage}
                            />
                          )}
                          <span className="ms-auto">{detailsButton}</span>
                        </div>
                      )}
                    </div>
                    {withCollection !== null && (
                      <HeadingControl className="todou-issue-header-close">
                        <CollectionCloseLink collection={withCollection} />
                      </HeadingControl>
                    )}
                  </div>
                  <BodyBlock
                    key={issue.data.id}
                    slug={slug}
                    issue={issue.data}
                    readOnly={!canEdit}
                  />
                  <SpecEntryRow slug={slug} issueNumber={issueNumber} />
                  {/* Keyed for the same reason as `Timeline` and `Composer`
                  below: `/issues/7 → /issues/8` is one route with a changed
                  param, so this instance is reused and its open card — "I am
                  reading the files on card 7" — would greet the reader on
                  card 8 (T-317). The prefix is what keeps the value off
                  its sibling `Timeline`'s: one value cannot hold two places
                  in React's list, so keyed alike the outgoing section is
                  neither matched nor removed and its DOM node stays on the
                  page, one more per jump (T-402). */}
                  <AttachmentList
                    key={`attachments-${cardKey}`}
                    slug={slug}
                    issueNumber={issueNumber}
                  />
                  <TimelineDivider />
                  <Timeline
                    // The row keys inside `Timeline` carry no card, so a jump to
                    // another card that shares a comment id would reuse the row's
                    // instance and let its in-flight write follow the new props.
                    // The slug is in the key because that reuse is what makes a
                    // cross-project jump destructive rather than a 404. Same remedy
                    // and same reason as the `Composer` below. Prefixed against
                    // the sibling above, as that comment sets out.
                    key={`timeline-${cardKey}`}
                    slug={slug}
                    issueNumber={issueNumber}
                    pendingComments={composer.pending}
                    sent={composer.sent}
                    viewer={viewer}
                    titleEdge={titleEdge}
                    page={columnRef}
                  />
                  {/* Out of flow, so it adds no gap, yet it sits where the dock's
                  own slot begins. Above the dock rather than inside or below
                  it, because the dock's height changes with what it shows: a
                  mark below that change moves with it, and the taller box
                  swapped in would push the mark off screen and swap itself
                  back out. */}
                  {canComment && (
                    <div ref={setEnd} aria-hidden className="absolute" />
                  )}
                  {/* Floats at the viewport bottom while the timeline scrolls by,
              and settles into flow at the end of the page (GitHub-style). */}
                  {canComment && (
                    <Pane
                      ref={composerRef}
                      // A folded composer (T-532) does not float at all on a
                      // phone: it waits at the end of the timeline as ordinary
                      // content, and a floating button of its own stands in for
                      // it everywhere else (T-585). The dock's bottom keeps
                      // clear of where a phone's edge swipes start, and rides
                      // the visual viewport's edge rather than the layout's, so
                      // the box an on-screen keyboard opened stays above it.
                      // orz writes `--orz-vv-bottom` only on an element marked
                      // `data-vv-follow` (UI-521).
                      data-vv-follow=""
                      data-makes-room=""
                      style={
                        {
                          bottom: "var(--orz-vv-bottom, 0px)",
                          "--row-top": `${headerHeight}px`,
                        } as CSSProperties
                      }
                      // What the box suggests is drawn in the box's own layer,
                      // and reaches up to the window's top where that is near:
                      // over the header and the title then, not under (T-1252).
                      className="todou-issue-dock sticky z-10 max-sm:has-[[data-collapsed]]:static has-[.cm-tooltip-autocomplete]:z-45"
                    >
                      <Composer
                        // `/issues/7 → /issues/8` is one route with a changed param,
                        // so the router keeps this subtree and nothing remounts. The
                        // key is what empties the box on arrival at the next card:
                        // the draft, the staged files and the editor's own document
                        // all go together, instead of a lit-up button over an empty
                        // box that submits nothing. Resetting from inside instead
                        // does not survive Strict Mode's double render of the
                        // transition (T-317). The slug is in it as well as the
                        // number: the draft kept for each card (T-800) is read
                        // as the box mounts, and `p/7 → q/7` has to mount anew.
                        key={cardKey}
                        slug={slug}
                        issueNumber={issueNumber}
                        issueId={issue.data.id}
                        viewerRole={role}
                        onSend={composer.send}
                        onSendWithCommands={composer.sendWithCommands}
                        // Standing aside while the box itself is in view, and
                        // while an unanswered question is.
                        openerHidden={atEnd || openQuestions.onScreen}
                        watchers={watchers}
                      />
                    </Pane>
                  )}
                </div>
              </div>
              <SelectionQuote />
            </OpenQuestionsContext.Provider>
          </QuoteReplyProvider>
        </RevealedRunsProvider>
        {wide ? (
          <DetailsColumn>{sidebar}</DetailsColumn>
        ) : (
          <IssueDetailsSheet open={detailsOpen} onOpenChange={setDetailsOpen}>
            {sidebar}
          </IssueDetailsSheet>
        )}
      </div>
    </IssueActionsHost>
  );
}

/**
 * The details beside the timeline from `lg` up (T-63): sticky, so Status
 * and the Latest spec stay in view while the timeline scrolls, and scrolling
 * inside itself when taller than the room it has.
 */
function DetailsColumn({ children }: { children: ReactNode }) {
  // Under the header wherever the header is (it follows the visual viewport
  // and, on a phone, slides away), where `top-20` left the header to cover
  // the Status heading once the page had scrolled to its end.
  const headerHeight = useHeaderHeight();
  const top = headerHeight + SIDEBAR_GAP;
  const { sidebar, card } = useLayoutContext();
  const foot = sidebar && card !== "alone" ? SHELL_FOOT : SHELL_FOOT_VERSION;
  return (
    <Pane asChild>
      <aside
        aria-label="Details"
        data-header-follow=""
        className={clsx(
          "sticky min-w-0 self-start overflow-y-auto",
          DETAILS_COLUMN_ROOM,
        )}
        style={{
          // Raised by the room above its first row, so its text pins where
          // it always has. A look whose title bar runs over the column too
          // drops it by that bar's height.
          top: `calc(${belowHeader(top - DETAILS_COLUMN_RISE)} + ${DETAILS_DROP})`,
          // The column ends where the grid does, `foot` above the end of
          // the page; any taller and the sticky box is pushed back up under
          // the header there. The room above and below is outside that: the
          // negative margins give it back.
          maxHeight: `calc(100dvh - ${top}px - ${foot} + ${2 * DETAILS_COLUMN_RISE}px - ${DETAILS_DROP})`,
        }}
      >
        {children}
      </aside>
    </Pane>
  );
}

/** The card's status, as a menu where it may change and as text where not. */
function IssueStatusControl({
  slug,
  issue,
  statuses,
  editable,
}: {
  slug: string;
  issue: Issue;
  statuses: Status[];
  editable: boolean;
}) {
  const statusMutation = useIssueStatusMutation();
  return (
    <StatusMenu
      status={issue.status}
      statuses={statuses}
      onStatus={
        editable
          ? (s) =>
              statusMutation.mutate({
                slug,
                issueNumber: issue.number,
                status: s,
              })
          : undefined
      }
    />
  );
}

/**
 * Who has the card, under its title on a phone (T-800): their avatars,
 * stacked, as the button that opens the assignee picker, or on their own for
 * a reader who may not assign. Named in full for a screen reader, which the
 * avatars alone are not.
 */
function AssigneeButton({
  slug,
  issue,
  members,
  editable,
}: {
  slug: string;
  issue: Issue;
  members: Member[];
  editable: boolean;
}) {
  const { toggleAssignee } = usePageTicks(slug, issue, members);
  const name = `Assignees: ${issue.assignees.map(displayNameOf).join(", ")}`;
  const avatars = issue.assignees.map((user) => (
    <UserAvatar key={user.id} user={user} aria-hidden />
  ));
  if (!editable) {
    return (
      // As far from the status before it as a row's parts stand from each
      // other, where the button's own edge parts the two.
      <AvatarGroup role="img" aria-label={name} className="ms-1">
        {avatars}
      </AvatarGroup>
    );
  }
  return (
    <AssigneePicker
      members={members}
      selectedIds={issue.assignees.map((a) => a.id)}
      onToggle={toggleAssignee}
      trigger={
        <Button variant="ghost" size="sm" aria-label={name}>
          <AvatarGroup>{avatars}</AvatarGroup>
        </Button>
      }
    />
  );
}

/** Whether any of `el` is on screen. Engines without the observer say no. */
function useInView(el: Element | null): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (el === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setInView(entry.isIntersecting),
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      setInView(false);
    };
  }, [el]);
  return inView;
}

/**
 * What a trashed card wears instead of its edit affordances. The restore
 * button sits in the banner rather than the sidebar because it is the one
 * thing to do on this page, and the banner is what explains why. Not everyone
 * who sees the banner may press it: an author reads their own trashed card
 * whatever they have since become here.
 */
function TrashBanner({
  slug,
  issue,
  canRestore,
}: {
  slug: string;
  issue: Issue;
  canRestore: boolean;
}) {
  const restore = useRestoreIssueMutation();
  return (
    // A grid on a phone, so the icon and the sentence share the first line
    // and Restore takes the next one at the right, where a wrapping flex row
    // stood the icon alone on a line and put Restore on the fourth. A card,
    // as anything standing on the page's ground on its own is (T-883), and a
    // neutral one: someone chose to delete it, and orz keeps an intent for
    // what waits on the reader, failed or finished; red is the icon's (T-910).
    <Card
      size="sm"
      className="todou-issue-trash-banner grid grid-cols-[auto_minmax(0,1fr)] items-center sm:flex sm:flex-row"
    >
      <Trash2Icon className="todou-issue-trash-banner-icon shrink-0" />
      <span>
        In the trash — deleted by{" "}
        {issue.deleted_by ? <UserChip user={issue.deleted_by} /> : "someone"}
        {issue.deleted_at && (
          <>
            {" "}
            on <Timestamp value={issue.deleted_at} format="date" />
          </>
        )}
        .
      </span>
      {canRestore && (
        <Button
          size="sm"
          variant="outline"
          className="col-start-2 justify-self-end sm:ml-auto"
          disabled={restore.isPending}
          onClick={() => restore.mutate({ slug, issueNumber: issue.number })}
        >
          Restore
        </Button>
      )}
    </Card>
  );
}

export function TitleBlock({
  slug,
  issue,
  readOnly = false,
}: {
  slug: string;
  issue: Issue;
  readOnly?: boolean;
}) {
  const refPrefix = useRefPrefix(slug);
  const refLeads = useRefPlacement("detail") === "before";
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(issue.title);
  const requireTitle = useQuery(projectQuery(slug)).data?.require_title;
  // The server refuses a card with neither title nor body (T-785).
  const blankRefused =
    title.trim() === "" && (requireTitle === true || issue.body.trim() === "");
  const queryClient = useQueryClient();
  const saved = useAnsweredSave(
    () => (editing ? title.trim() : null),
    () => setEditing(false),
  );
  const refused = useRefusedSave({
    fields: ["title"],
    about: { validation_failed: "title" },
    form: editing ? "title" : null,
  });
  const rename = useMutation({
    // In turn, as the description's saves are.
    scope: { id: `issue-title-${issue.id}` },
    // The card is sealed in when the form is submitted, not read back off the
    // closure: this is one route with a changed param, so the page keeps
    // running across `/issues/7 → /issues/8` and every settle-time callback
    // would otherwise run against the new card.
    mutationFn: (target: { slug: string; number: number; title: string }) =>
      api.updateIssue(target.slug, target.number, { title: target.title }),
    onMutate: refused.sending,
    onSuccess: (_updated, target) => {
      queryClient.invalidateQueries({
        queryKey: ["issue", target.slug, target.number],
      });
      queryClient.invalidateQueries({ queryKey: ["issues", target.slug] });
      queryClient.invalidateQueries({
        queryKey: ["timeline", target.slug, target.number],
      });
      refused.clear();
      saved(target.title.trim());
    },
    onError: (error, _target, sent) =>
      refused.refuse(sent, "Couldn't save the title", error),
  });

  // An `Input` reports nothing to the guard on its own, as the editors do: not
  // the title typed in it, nor one sent that has not landed.
  useDirtySource(
    () => rename.isPending || (editing && title.trim() !== issue.title.trim()),
  );

  // Not the body preview the rest of the app shows: the body is the next
  // thing on this page, so its first line would be said twice.
  const heading =
    issue.title === "" ? (
      <span data-untitled className="todou-issue-title-untitled">
        {NO_TITLE}
      </span>
    ) : (
      issue.title
    );

  // The pencil makes room for the field, so the focus goes on into it.
  const field = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    if (editing) field.current?.focus({ preventScroll: true });
  }, [editing]);

  if (editing) {
    const { ref: refusable, ...marks } = refused.control("title");
    const words = refused.errorLine("title") ?? refused.failures;
    return (
      <form
        className="todou-issue-title-form relative flex items-center"
        {...IN_HAND}
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate({ slug, number: issue.number, title });
        }}
      >
        <Input
          {...marks}
          ref={(input) => {
            field.current = input;
            refusable(input);
          }}
          aria-label="Title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            refused.clear();
          }}
          className="todou-issue-title-input h-auto"
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label="save title"
          disabled={blankRefused}
        >
          <CheckIcon />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label="cancel"
          onClick={() => {
            setTitle(issue.title);
            setEditing(false);
          }}
        >
          <XIcon />
        </Button>
        {words !== null && <TitleRefusal>{words}</TitleRefusal>}
      </form>
    );
  }
  return (
    // As high as the pencil makes it whoever reads it, as its placeholder is:
    // under a finger the pencil is higher than a line of the title.
    <div className="todou-issue-title-row flex justify-between touch:min-h-field-touch">
      {/* `wrap-break-word` is not enough here: `min-width: auto` still sizes
          this flex item to its longest word, so a title carrying one long
          unbroken token stretches the box past the viewport and the whole page
          scrolls sideways. `anywhere` is the variant that also folds the
          soft-wrap opportunities into the min-content width. */}
      <h1 className="todou-issue-title wrap-anywhere">
        {refLeads ? (
          <>
            <span className="todou-issue-title-ref">
              {formatRef(refPrefix, issue.number)}
            </span>{" "}
            {heading}
          </>
        ) : (
          <>
            {heading}{" "}
            <span className="todou-issue-title-ref">
              {formatRef(refPrefix, issue.number)}
            </span>
          </>
        )}
      </h1>
      {!readOnly && (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="edit title"
          onClick={() => setEditing(true)}
        >
          <PencilIcon />
        </Button>
      )}
    </div>
  );
}

/** Exported so tests can mount just the body editor; the page needs seven queries seeded. */
export function BodyBlock({
  slug,
  issue,
  readOnly = false,
}: {
  slug: string;
  issue: Issue;
  readOnly?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const editor = useRef<MarkdownEditorHandle>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const timeOpensMenu = useTimeOpensMenu();
  const quoteRef = useQuoteTarget(issue.body, bodyRef);
  const images = useIssueImages(slug, issue);
  const opened = useOpenedEvent(slug, issue.number);
  const refCompletion = useRefCompletion(slug, issue.number);
  const [uploading, setUploading] = useState(false);
  const staging = useStagedFiles();
  const refused = useRefusedSave({
    fields: ["body"],
    about: { validation_failed: "body" },
    form: editing ? "body" : null,
  });
  const queryClient = useQueryClient();
  const save = useMutation({
    // The editor stays open for more typing, so a second save can follow
    // before the first is answered; in turn, or the older text could land last.
    scope: { id: `issue-body-${issue.id}` },
    mutationFn: (vars: {
      slug: string;
      issueNumber: number;
      body: string;
      /** The text as the editor held it, its files not uploaded yet. */
      typed: string;
      onRefused: () => void;
    }) => api.updateIssue(vars.slug, vars.issueNumber, { body: vars.body }),
    onMutate: refused.sending,
    onSuccess: (_updated, vars) => {
      queryClient.invalidateQueries({
        queryKey: ["issue", vars.slug, vars.issueNumber],
      });
      refused.clear();
      discard.saved(vars.typed);
    },
    onError: (error, vars, sent) => {
      vars.onRefused();
      refused.refuse(sent, "Couldn't save the body", error);
    },
  });

  const discard = useDiscardGuard({
    editor,
    original: issue.body,
    close: () => {
      staging.discard();
      setEditing(false);
    },
    closeSaved: () => {
      staging.clear();
      setEditing(false);
    },
  });

  function toggleEditor() {
    if (editing) {
      discard.requestClose();
      return;
    }
    // The editor mounts fresh off issue.body, so entering edit mode always
    // starts from what is on screen.
    staging.discard();
    setEditing(true);
  }

  /** The menu's Edit opens and never closes: it is not the pencil's toggle. */
  function openEditor() {
    if (!editing) openInSight(() => flushSync(toggleEditor));
  }

  async function handleSave() {
    if (uploading || wordUnfinished()) return;
    // Read before the first `await`, for the same reason the composer does:
    // the upload is a real request, and by the time it answers the page may be
    // showing another card — whose body this PATCH would then overwrite with
    // this card's draft.
    const target = { slug, issueNumber: issue.number };
    const body = (editor.current?.getValue() ?? issue.body).trimEnd();
    let full = body;
    if (staging.pending(body)) {
      const sent = refused.sending();
      setUploading(true);
      try {
        full = await staging.resolve(body, target.slug, target.issueNumber);
      } catch (error) {
        refused.refuse(sent, "Couldn't upload the files", error, {});
        return;
      } finally {
        setUploading(false);
      }
    }
    save.mutate({
      ...target,
      body: full,
      typed: body,
      onRefused: staging.keepUploaded(),
    });
  }

  return (
    <article>
      <Card className="todou-issue-description">
        {/* The comment header, to the class: this block is the first entry on
          the card and drifting from the ones under it made the description
          look like a different kind of thing. Everything that decides the
          shape comes from comment-header-meta.tsx, so the two can only move
          together. */}
        <CardHeader className={COMMENT_CARD_HEADER}>
          <CommentHeaderLine>
            <CommentHeaderIdentity>
              <UserChip user={issue.author} hung />
              {/* The harness that opened the card. The issue itself records
                none, so this comes from its `opened` event — the same
                provenance the timeline row for that event carries, and it
                arrives with the timeline rather than before it.

                An agent account has a badge coming, so the place for it is
                held while the timeline lands; a human's card would hold a
                place for something that never arrives. */}
              {opened.event ? (
                <AgentContextBadge
                  context={opened.event.agent_context}
                  className="self-center"
                />
              ) : (
                opened.pending &&
                issue.author.kind === "machine" && (
                  <DelayedSkeleton
                    aria-hidden="true"
                    className="shrink-0 self-center"
                  >
                    <Skeleton className="todou-issue-description-badge-loading w-24" />
                  </DelayedSkeleton>
                )
              )}
              {issue.body_edited_at && (
                <RevisionHistory
                  label="description"
                  editedAt={issue.body_edited_at}
                  filename="description.md"
                  queryKey={["revisions", slug, issue.number, "issue_body"]}
                  fetchRevisions={() =>
                    api.getIssueRevisions(slug, issue.number)
                  }
                />
              )}
            </CommentHeaderIdentity>
            <CommentHeaderMeta
              createdAt={issue.created_at}
              timed={!timeOpensMenu}
            >
              <EntryHeaderActions
                className="todou-issue-description-actions"
                pencil={
                  !readOnly && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="edit body"
                      onClick={editing ? toggleEditor : openEditor}
                      {...focusHome("description")}
                    >
                      <PencilIcon />
                    </Button>
                  )
                }
                menu={
                  <EntryActionsMenu
                    slug={slug}
                    issueNumber={issue.number}
                    body={issue.body}
                    bodyRef={bodyRef}
                    label="Description actions"
                    time={
                      timeOpensMenu ? (
                        <Timestamp value={issue.created_at} />
                      ) : undefined
                    }
                    edit={
                      readOnly
                        ? undefined
                        : {
                            open: openEditor,
                            name: "description",
                          }
                    }
                  />
                }
              />
            </CommentHeaderMeta>
          </CommentHeaderLine>
        </CardHeader>
        <CardContent className={COMMENT_BODY}>
          {editing ? (
            <div
              ref={refused.box("body")}
              className="todou-issue-description-editor"
              {...focusBack("description")}
              {...IN_HAND}
            >
              <MarkdownEditor
                ref={editor}
                autoFocus
                ownerManagedDirty
                initialValue={issue.body}
                ariaLabel="Issue description"
                className="todou-issue-description-field"
                placeholder="Describe the issue… (paste or drop files)"
                extensions={refCompletion}
                onChange={() => refused.edited("body")}
                onSubmit={() => void handleSave()}
                onCancel={discard.requestClose}
                staging={staging.editor}
              />
              {refused.errorLine("body")}
              <StagedFileTray
                staged={staging.staged}
                onRemove={staging.remove}
                disabled={uploading}
              />
              {refused.failures}
              <div className="todou-issue-description-buttons flex justify-end">
                <StagedFileUploadButton
                  onFiles={staging.stage}
                  disabled={uploading}
                  label="Attach files"
                  className="mr-auto"
                />
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={discard.requestClose}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={uploading}
                  onClick={() => void handleSave()}
                >
                  {uploading ? "Uploading…" : "Save"}
                </Button>
              </div>
            </div>
          ) : issue.body.trim() === "" ? (
            <p className="todou-issue-description-empty">No description.</p>
          ) : (
            <div ref={quoteRef}>
              <MarkdownView
                source={images}
                slug={slug}
                issueNumber={issue.number}
                host={QUOTE_HOST}
              >
                {issue.body}
              </MarkdownView>
            </div>
          )}
        </CardContent>
        {discard.dialog}
      </Card>
    </article>
  );
}

/** A block being added from the ⋯, and whether its picker has taken a card. */
type Adding = {
  direction: BlockDirection;
  picked: boolean;
  /** The card as it was when the pick landed; the next one carries the row. */
  pickedOn: Issue | null;
};

export function Sidebar({
  slug,
  issue,
  statuses,
  allLabels,
  members,
  canDelete,
  canMove,
  trashed,
  onBeforeDialog,
}: {
  slug: string;
  issue: Issue;
  statuses: Status[];
  allLabels: Array<{ id: number; name: string; color: string }>;
  members: Member[];
  canDelete: boolean;
  canMove: boolean;
  trashed: boolean;
  /** Runs before ⋯ opens a card action's dialog: the sheet closes first. */
  onBeforeDialog?: () => void;
}) {
  const statusMutation = useIssueStatusMutation();
  const canCreateLabels = useCanCreateLabels(slug);
  const createLabel = useCreateLabel(slug);
  const { toggleLabel, toggleAssignee } = usePageTicks(slug, issue, members);
  const canBlock = useCan(slug, "issue.block") && !trashed;
  // Below it the three fields are read, not opened; one that holds nothing is
  // left out, as in the trash.
  const canTriage = useCan(slug, "issue.triage") && !trashed;
  // The blocks' own queries, read again here to know which of them draw:
  // one cache entry each, so this costs no request.
  const { spec } = useIssueSpec(slug, issue.number);
  const attachments = useQuery(attachmentsQuery(slug, issue.number));
  const metadata = useMetadataPresence(slug, issue.number);
  const root = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [metadataOpener, setMetadataOpener] = useState<HTMLElement | null>(
    null,
  );

  const refsOf = (direction: BlockDirection): BlockRef[] =>
    (direction === "blocked_by" ? issue.blocked_by : issue.blocks) ?? [];
  const [adding, setAdding] = useState<Adding | null>(null);
  // Picked, and then the card has come back with the row in it, or come back
  // at all: from here the block stands on its content (T-891). Adjusted
  // during render, so no frame draws the block both ways.
  if (
    adding?.picked === true &&
    (refsOf(adding.direction).length > 0 || adding.pickedOn !== issue)
  ) {
    setAdding(null);
  }
  const drawsBlock = (direction: BlockDirection) =>
    refsOf(direction).length > 0 || adding?.direction === direction;

  // A block that goes away takes the focus inside it along: the × that
  // removed its last row, the picker closed without a pick. ⋯ is where
  // its add has just come back to.
  const drawn = {
    blocked_by: drawsBlock("blocked_by"),
    blocks: drawsBlock("blocks"),
  };
  const wasDrawn = useRef(drawn);
  useLayoutEffect(() => {
    const before = wasDrawn.current;
    wasDrawn.current = drawn;
    const gone =
      (before.blocked_by && !drawn.blocked_by) ||
      (before.blocks && !drawn.blocks);
    const active = document.activeElement;
    if (gone && (active === null || active === document.body)) {
      (more.current ?? root.current)?.focus({ preventScroll: true });
    }
  });

  const adds: SidebarAdd[] = [];
  for (const direction of ["blocked_by", "blocks"] as const) {
    if (!canBlock || drawsBlock(direction)) continue;
    const { title } = blockSectionOf(direction);
    adds.push({
      key: direction === "blocked_by" ? "blocked-by" : "blocks",
      text: title,
      label: `Add a ${title.toLowerCase()} entry`,
      onSelect: () => setAdding({ direction, picked: false, pickedOn: null }),
    });
  }
  if (metadata.state === "empty" && metadata.canWrite && !trashed) {
    adds.push({
      key: "metadata",
      text: "Metadata",
      label: "Add metadata",
      onSelect: () => {
        setMetadataOpener(more.current);
        setMetadataOpen(true);
      },
    });
  }

  const blockSection = (direction: BlockDirection) =>
    drawsBlock(direction) && (
      <BlockSection
        key={direction}
        slug={slug}
        issueNumber={issue.number}
        direction={direction}
        refs={refsOf(direction)}
        editable={canBlock}
        startAdding={adding?.direction === direction}
        onPickerClose={(picked) => {
          if (adding?.direction !== direction) return;
          setAdding(
            picked ? { direction, picked: true, pickedOn: issue } : null,
          );
        }}
      />
    );
  // In the order they stand, each only where it has something to show.
  const blocks = [
    blockSection("blocked_by"),
    blockSection("blocks"),
    spec.data != null && (
      <SpecSidebarSection key="spec" slug={slug} issueNumber={issue.number} />
    ),
    (attachments.data?.length ?? 0) > 0 && (
      <AttachmentSidebarSection
        key="attachments"
        slug={slug}
        issueNumber={issue.number}
      />
    ),
  ].filter((block) => block !== false);
  return (
    // The same rows and blocks in the same order wherever they are drawn:
    // the column beside the timeline, or the sheet a phone opens them in.
    // Focusable so the focus has somewhere to go when the last thing in it
    // that could take the focus is gone.
    <div
      ref={root}
      tabIndex={-1}
      className="todou-issue-sidebar min-w-0"
      data-testid="issue-sidebar"
    >
      <div className="todou-issue-sidebar-fields">
        <div className="todou-issue-sidebar-status flex items-center">
          <SidebarSection
            name="status"
            title="Status"
            titleHidden
            className="min-w-0 flex-1"
          >
            {!canTriage ? (
              <FieldValue
                readOnly
                beforeControls
                style={statusColor(issue.status)}
              >
                <StatusPill status={issue.status} />
              </FieldValue>
            ) : (
              <StatusMenu
                status={issue.status}
                statuses={statuses}
                onStatus={(s) =>
                  statusMutation.mutate({
                    slug,
                    issueNumber: issue.number,
                    status: s,
                  })
                }
                trigger={
                  <FieldValue beforeControls style={statusColor(issue.status)}>
                    <StatusPill status={issue.status} />
                  </FieldValue>
                }
              />
            )}
          </SidebarSection>
          <MuteMenu slug={slug} issueNumber={issue.number} />
          <IssueMoreActions
            slug={slug}
            issue={issue}
            canMove={canMove}
            adds={adds}
            cardActions={canDelete && !trashed}
            triggerRef={more}
            onBeforeDialog={onBeforeDialog}
          />
        </div>

        {(canTriage || issue.labels.length > 0) && (
          <SidebarSection name="labels" title="Labels" titleHidden>
            {!canTriage ? (
              <FieldValue readOnly>
                <LabelChips labels={issue.labels} />
              </FieldValue>
            ) : (
              <LabelPicker
                allLabels={allLabels}
                selected={issue.labels}
                onToggle={toggleLabel}
                onCreate={canCreateLabels ? createLabel : undefined}
                trigger={
                  <FieldValue
                    empty={issue.labels.length === 0 ? "Labels" : undefined}
                  >
                    <LabelChips labels={issue.labels} />
                  </FieldValue>
                }
              />
            )}
          </SidebarSection>
        )}

        {(canTriage || issue.assignees.length > 0) && (
          <SidebarSection name="assignees" title="Assignees" titleHidden>
            {!canTriage ? (
              <FieldValue readOnly>
                <AssigneeChips assignees={issue.assignees} />
              </FieldValue>
            ) : (
              <AssigneePicker
                members={members}
                selectedIds={issue.assignees.map((a) => a.id)}
                onToggle={toggleAssignee}
                trigger={
                  <FieldValue
                    empty={
                      issue.assignees.length === 0 ? "Assignees" : undefined
                    }
                  >
                    <AssigneeChips assignees={issue.assignees} />
                  </FieldValue>
                }
              />
            )}
          </SidebarSection>
        )}
      </div>

      {blocks}
      {/* Always mounted, for its dialog: the ⋯ opens it on a card with no
          entries, and deleting the last one must not close it. */}
      <MetadataSection
        slug={slug}
        issueNumber={issue.number}
        readOnly={trashed}
        open={metadataOpen}
        onOpenChange={setMetadataOpen}
        // Kept past the close: it is read as the dialog hands focus back,
        // after it has said it closed. A click in the block outranks it.
        opener={metadataOpener}
        fallbackFocus={() => more.current ?? root.current}
      />
    </div>
  );
}

/** Space between the header and the sidebar pinned under it. */
const SIDEBAR_GAP = 16;

/**
 * What the shell draws under the page's grid: `main`'s `pb-6`, and the version
 * line under it where that is not at the foot of the window's sidebar. The
 * details' sticky box cannot outrun the grid, so it is that much shorter than
 * the room under the header.
 */
const SHELL_FOOT = "1.5rem";
const SHELL_FOOT_VERSION = "4rem";

/**
 * Room around the column for what its rows draw past their text: a
 * `FieldValue` reaches 8px out at the sides, and its focus ring 4px beyond
 * that, which the first row's ring also does above it (T-891). The column
 * scrolls, which clips on both axes, so with no room the reach was a
 * sideways scrollbar and the ring was cut off (T-890). The negative margins
 * keep the text where it was, on the grid's 240px.
 */
const DETAILS_COLUMN_ROOM = "-mx-3 px-3 -my-1 py-1";

/** The room above, in pixels: `-my-1`. */
const DETAILS_COLUMN_RISE = 4;

/** How much lower a look wants the column (T-1075). */
const DETAILS_DROP = "var(--todou-details-drop, 0px)";

/**
 * The people on a card, inside the field that opens their picker: chips
 * without their links, since a link inside a button is a control inside a
 * control. `min-w-0` lets the box narrow to the field, so a long display name
 * is cut short by the chip's own ellipsis instead of widening the column
 * (T-1004).
 */
function AssigneeChips({ assignees }: { assignees: Issue["assignees"] }) {
  return (
    <span className="todou-issue-sidebar-assignees flex min-w-0 flex-wrap">
      {assignees.map((user) => (
        <UserChip key={user.id} user={user} link={false} />
      ))}
    </span>
  );
}
