import {
  Board,
  BoardCard,
  BoardCards,
  BoardColumn,
  BoardColumnHeader,
} from "@orz/ui/components/board";
import { Card } from "@orz/ui/components/card";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import type {
  Issue,
  IssueListItem,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
} from "@todou/shared";
import { type ReactNode, useState } from "react";
import { issueRefQuery } from "@/api/issue-refs.ts";
import { prefsQuery, useBoardColumnTint } from "@/api/prefs.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "@/api/references.ts";
import { ISSUE_ROWS_CARD, IssueRow } from "@/components/issue/issue-row.tsx";
import {
  StatusHeading,
  statusColumnColor,
} from "@/components/issue/status-pill.tsx";
import { IssueLink } from "@/components/shared/issue-link.tsx";
import {
  refWidthStyle,
  useRefColumnWidth,
} from "@/components/shared/issue-ref.tsx";
import { MarkdownView } from "@/components/shared/markdown-view.tsx";
import {
  BOARD_WIDTH_SAMPLE_CLASS,
  type BoardWidth,
} from "@/lib/board-width.ts";
import { BoardCardContent } from "@/pages/board.tsx";
import { TitleBlock } from "@/pages/issue-detail.tsx";

const SLUG = "design";

const CONFIG: ReferenceConfig = {
  format: { prefix: "DES", history: [] },
  autolinks: [],
};

function previewIssue(
  number: number,
  title: string,
  category: "open" | "closed",
  extra: Partial<IssueListItem> = {},
): IssueListItem {
  return {
    id: number,
    number,
    title,
    body_preview: null,
    status: {
      id: category === "open" ? 1 : 2,
      name: category === "open" ? "In Progress" : "Done",
      category,
      color: category === "open" ? "#1a7f37" : "#8250df",
      position: category === "open" ? 1 : 2,
      is_default: false,
      remind_once: false,
    },
    author: ALICE,
    assignees: [],
    labels: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    body_edited_at: null,
    open_questions: 0,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    deleted_at: null,
    deleted_by: null,
    unread: false,
    unread_comments: 0,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    muted: null,
    blocked_by: [],
    blocks: [],
    moves: [],
    ...extra,
  };
}

const ALICE = {
  id: 1,
  login: "alice",
  display_name: "Alice Liddell",
  kind: "human",
  avatar_url: null,
  owner: null,
} satisfies IssueListItem["author"];

const SIGN_IN = previewIssue(
  12,
  "Sign-in forgets the page you came from",
  "open",
  {
    assignees: [ALICE],
    labels: [{ id: 1, name: "bug", color: "#d73a4a" }],
  },
);
const EXPORT = previewIssue(
  31,
  "Exported CSV drops every row after the first one with an empty description",
  "closed",
);
const SHORT = previewIssue(9, "Dark mode for the board", "open");

const BODY = [
  `Blocked on [DES-12](/projects/${SLUG}/issues/12), which also broke`,
  `[DES-31](/projects/${SLUG}/issues/31). Retest once`,
  `[DES-12](/projects/${SLUG}/issues/12) lands.`,
].join(" ");

/**
 * Every query the samples below read, answered up front. The samples are the
 * real components, so a key left out here would go to the server asking for a
 * card that does not exist.
 */
function createPreviewClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { enabled: false, staleTime: Infinity, gcTime: Infinity },
    },
  });
  client.setQueryData(referenceConfigQuery(SLUG).queryKey, CONFIG);
  client.setQueryData<ReferenceDirectory | null>(
    referenceDirectoryQuery.queryKey,
    null,
  );
  client.setQueryData<Project[]>(projectsQuery.queryKey, []);
  for (const issue of [SIGN_IN, EXPORT, SHORT]) {
    client.setQueryData(issueRefQuery(SLUG, issue.number).queryKey, issue);
  }
  return client;
}

/**
 * Samples drawn by the components every other surface uses, against made-up
 * cards held in a cache of their own: seeding them into the app's cache would
 * put them behind a real project's slug, and the next invalidation would
 * fetch them. Hidden from assistive tech, inert so nothing in them can be
 * hovered or followed.
 */
function PreviewSandbox({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const prefs = useQuery(prefsQuery).data;
  const [client] = useState(createPreviewClient);
  // Copied during render rather than in an effect, so the samples draw the
  // value a switch was just flipped to in the same frame as the switch.
  if (
    prefs !== undefined &&
    client.getQueryData(prefsQuery.queryKey) !== prefs
  ) {
    client.setQueryData(prefsQuery.queryKey, prefs);
  }
  return (
    <QueryClientProvider client={client}>
      <div
        aria-hidden="true"
        inert
        data-appearance-preview=""
        className={className}
      >
        {children}
      </div>
    </QueryClientProvider>
  );
}

const LIST_SAMPLE = [SHORT, SIGN_IN];

function ListSample() {
  const refWidth = useRefColumnWidth(
    LIST_SAMPLE.map((issue) => ({ slug: SLUG, number: issue.number })),
  );
  // The list's own card, as a sample shows what it stands for (T-883).
  return (
    <Card className={ISSUE_ROWS_CARD}>
      <ul style={refWidthStyle(refWidth)}>
        {LIST_SAMPLE.map((issue) => (
          <IssueRow
            key={issue.id}
            slug={SLUG}
            issue={issue}
            readMarker={false}
            badges={false}
            blocked={false}
            returnAnchor={false}
          />
        ))}
      </ul>
    </Card>
  );
}

export function ListPreview() {
  return (
    <PreviewSandbox>
      <ListSample />
    </PreviewSandbox>
  );
}

const PREVIEW_CARD = String(SIGN_IN.number);
const PREVIEW_COLUMNS = [{ id: "preview", items: [PREVIEW_CARD] }];
const stayPut = () => undefined;

export function BoardPreview() {
  // A lane of the board with one card in it, drawn by the board itself, so
  // the sample is the card as it stands there (T-888).
  return (
    <PreviewSandbox>
      <Board
        aria-label="Board"
        columns={PREVIEW_COLUMNS}
        onMove={stayPut}
        disabled
        className="todou-appearance-previews-board"
      >
        <BoardColumn id="preview" className="w-72 flex-none">
          <BoardCards>
            <BoardCard id={PREVIEW_CARD}>
              <BoardCardContent slug={SLUG} issue={SIGN_IN} />
            </BoardCard>
          </BoardCards>
        </BoardColumn>
      </Board>
    </PreviewSandbox>
  );
}

const TINT_STATUS = { name: "In Progress", color: "#3b82f6" };

/**
 * Inside the sandbox, so it reads the tint the sandbox was just handed. The
 * width comes in from outside: it is this browser's, not a pref, and the
 * sandbox's cache holds no account to key it by.
 */
function ColumnTintSample({ width }: { width: BoardWidth }) {
  const tint = useBoardColumnTint();
  return (
    <Board
      aria-label="Board"
      columns={PREVIEW_COLUMNS}
      onMove={stayPut}
      disabled
      tint={tint}
      className="todou-appearance-previews-board"
    >
      <BoardColumn
        id="preview"
        name={TINT_STATUS.name}
        color={statusColumnColor(TINT_STATUS)}
        exact
        // At most the frame's width, which a narrow window makes narrower
        // than Wide.
        className={`${BOARD_WIDTH_SAMPLE_CLASS[width]} max-w-full flex-none`}
      >
        <BoardColumnHeader className="todou-status-heading">
          <StatusHeading status={TINT_STATUS} />
        </BoardColumnHeader>
        <BoardCards>
          <BoardCard id={PREVIEW_CARD}>
            <BoardCardContent slug={SLUG} issue={SIGN_IN} />
          </BoardCard>
        </BoardCards>
      </BoardColumn>
    </Board>
  );
}

export function BoardColumnPreview({ width }: { width: BoardWidth }) {
  return (
    <PreviewSandbox>
      <ColumnTintSample width={width} />
    </PreviewSandbox>
  );
}

const DETAIL: Issue = { ...SHORT, body: "" };

export function DetailPreview() {
  return (
    <PreviewSandbox>
      <TitleBlock slug={SLUG} issue={DETAIL} readOnly />
    </PreviewSandbox>
  );
}

export function ReferencePreview() {
  return (
    <PreviewSandbox className="todou-appearance-previews-reference">
      <IssueLink slug={SLUG} number={SIGN_IN.number} pageSlug={SLUG} />
    </PreviewSandbox>
  );
}

export function BodyReferencesPreview() {
  return (
    <PreviewSandbox>
      <MarkdownView source={null} slug={SLUG}>
        {BODY}
      </MarkdownView>
    </PreviewSandbox>
  );
}
