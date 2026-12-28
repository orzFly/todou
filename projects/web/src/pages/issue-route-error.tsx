import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure } from "@orz/ui/components/load-failure";
import { useQueryClient } from "@tanstack/react-query";
import {
  type ErrorComponentProps,
  Link,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { formatRef, GoneError, MovedError } from "@todou/shared";
import { FileQuestionIcon, FileTextIcon } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { api } from "@/api/queries.ts";
import { useRefPrefix } from "@/api/references.ts";
import { MissingIssueError, SpecReadError } from "@/api/spec.ts";
import {
  CARD_ROUTE,
  SPEC_ROUTE,
  useCardSearch,
} from "@/components/shared/card-link.tsx";
import { PageTitle } from "@/components/shared/page-title.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { useReportSettled } from "@/lib/card-transition.ts";
import { NOT_CURRENT } from "@/lib/nav-current.ts";
import { isQuestionLandingHash } from "@/lib/question-landing.ts";
import { parseTimelineAnchor } from "@/lib/timeline-anchors.ts";

/**
 * The card a transition is opening will not come: what stands in its place
 * is all there is to show (T-962).
 */
function useReportShown() {
  const reportShown = useReportSettled("card");
  useLayoutEffect(() => reportShown(), [reportShown]);
}

/**
 * What the issue route shows when the card is not where the URL says.
 *
 * A move is a redirect the router has to perform itself: the address is
 * still a perfectly good link someone pasted, and landing on an error page
 * would make every one of those links dead the moment a card is tidied into
 * another project.
 */
export function IssueRouteError({ error }: { error: Error }) {
  useReportShown();
  if (error instanceof MovedError) return <FollowMove error={error} />;
  if (error instanceof GoneError) return <MovedAwayPage error={error} />;
  if ((error as { status?: number }).status !== 404) throw error;
  return <MissingIssue />;
}

/**
 * The card the address names is not there for this reader. Named by its
 * ref, so a reader who followed a link sees which card it was; and two ways
 * on, to the project's issues first, drawn as the project error page is.
 */
function MissingIssue() {
  const { slug, number } = useParams({ strict: false });
  const prefix = useRefPrefix(slug);
  const issueNumber = Number(number);
  const named =
    number === undefined || !Number.isInteger(issueNumber)
      ? "This issue"
      : formatRef(prefix, issueNumber);
  return (
    <EmptyState
      orientation="vertical"
      icon={FileQuestionIcon}
      title={
        <PageTitle>
          {named} does not exist, or you do not have access to it
        </PageTitle>
      }
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {slug !== undefined && (
            <Button asChild size="sm">
              <Link
                to="/projects/$slug"
                params={{ slug }}
                activeOptions={NOT_CURRENT}
              >
                Issues
              </Link>
            </Button>
          )}
          <Button asChild size="sm" variant="outline">
            <Link to="/projects" activeOptions={NOT_CURRENT}>
              All projects
            </Link>
          </Button>
        </div>
      }
    />
  );
}

function FollowMove({ error }: { error: MovedError }) {
  const navigate = useNavigate();
  const returnState = useReturnLinkState();
  const cardSearch = useCardSearch();
  const { slug: from } = useParams({ from: "/authed/projects/$slug" });
  const [hash, setHash] = useState<string | null>(null);
  const anchor =
    typeof window === "undefined" || window.location.hash === ""
      ? null
      : parseTimelineAnchor(window.location.hash);

  useEffect(() => {
    // A `#comment-N` in the URL names an id that only existed in the old
    // project, so the anchor has to be translated before the jump — landing
    // on the new card and scrolling nowhere is the failure this avoids.
    if (anchor?.kind !== "comment") {
      setHash(
        anchor !== null || isQuestionLandingHash(window.location.hash)
          ? window.location.hash
          : "",
      );
      return;
    }
    // Asked of the project the link came FROM: the id in the URL only ever
    // existed there, and its alias is what knows the new one.
    let cancelled = false;
    api
      .locateComment(from, anchor.id)
      .then((located) => {
        if (!cancelled) setHash(`#comment-${located.comment.id}`);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        const moved =
          cause instanceof MovedError ? cause.movedTo.comment_id : undefined;
        setHash(moved === undefined ? "" : `#comment-${moved}`);
      });
    return () => {
      cancelled = true;
    };
  }, [anchor, from]);

  useEffect(() => {
    if (hash === null) return;
    void navigate({
      to: CARD_ROUTE,
      params: {
        slug: error.movedTo.slug,
        number: String(error.movedTo.number),
      },
      search: cardSearch(),
      replace: true,
      ...(isQuestionLandingHash(hash) ? { hashScrollIntoView: false } : {}),
      // The entry this replaces is the one the reader followed a link onto,
      // and its origin goes with it — so the new address is given the same
      // way back rather than none (T-407).
      state: returnState,
      ...(hash === "" ? {} : { hash: hash.replace(/^#/, "") }),
    });
  }, [hash, navigate, error.movedTo, returnState, cardSearch]);

  return <Empty title="Taking you to the new address…" />;
}

/**
 * The same answer for the spec route, which is a sibling of the issue route
 * rather than a child — so `IssueRouteError` never sees its errors, and an
 * old spec deep link used to reach the router's generic crash screen.
 */
export function SpecRouteError({ error, reset }: ErrorComponentProps<Error>) {
  useReportShown();
  if (error instanceof MissingIssueError) return <MissingIssue />;
  if (error instanceof MovedError) return <FollowMoveToSpec error={error} />;
  if (error instanceof GoneError) return <MovedAwayPage error={error} />;
  if (error instanceof SpecReadError) {
    return <SpecReadFailure error={error} reset={reset} />;
  }
  if (error && typeof error === "object" && "status" in error) {
    if (error.status !== 404) throw error;
  } else {
    throw error;
  }
  return (
    <Empty
      icon={FileQuestionIcon}
      title="This spec does not exist, or you do not have access to it"
    />
  );
}

function SpecReadFailure({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  const queryClient = useQueryClient();
  const { slug, number } = useParams({
    from: "/authed/projects/$slug/issues/$number/spec",
  });
  const issueNumber = Number(number);
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    await Promise.all([
      queryClient.resetQueries({
        queryKey: ["spec", slug, issueNumber],
      }),
      queryClient.resetQueries({
        queryKey: ["spec-files", slug, issueNumber],
      }),
    ]);
    reset();
  };

  return (
    <LoadFailure
      orientation="vertical"
      icon={FileTextIcon}
      message="Couldn't load this spec"
      detail={error.message}
      onRetry={() => void retry()}
      retrying={retrying}
      className="py-16"
    />
  );
}

/**
 * Nothing to translate on the way, unlike `FollowMove` above: everything the
 * spec page keeps in the URL lives in the search (`file`, `v`, `compare`,
 * `view`), and not one of those is scoped to a project — a move preserves
 * spec version numbers and leaves file paths alone — while the page never
 * reads `location.hash` at all. Hence no `useParams` and no `useSearch`
 * either: the destination is all in `error.movedTo`, and reading the search
 * through the route it belongs to would bind this component to the very
 * route whose error boundary it is sitting in.
 */
function FollowMoveToSpec({ error }: { error: MovedError }) {
  const navigate = useNavigate();
  const returnState = useReturnLinkState();
  const cardSearch = useCardSearch();

  useEffect(() => {
    void navigate({
      to: SPEC_ROUTE,
      params: {
        slug: error.movedTo.slug,
        number: String(error.movedTo.number),
      },
      // The rest of the spec's address names a version and a file, which
      // move with the card; `from` is decided where every link to a card
      // decides it (T-936).
      search: (prev) => ({
        ...prev,
        from: cardSearch().from,
      }),
      replace: true,
      // As in `FollowMove`: the replaced entry takes its origin with it, so
      // the spec's way back has to be written again here (T-407).
      state: returnState,
    });
  }, [navigate, error.movedTo, returnState, cardSearch]);

  return <Empty title="Taking you to the new address…" />;
}

/** No link and no destination: the reader may not know where it went. */
function MovedAwayPage({ error }: { error: GoneError }) {
  const moved = "This issue moved to a project you do not have access to";
  // The card's title first, where the server still names it. Under a title
  // the same words are a description, which ends with a full stop; as the
  // title itself they end with nothing.
  return error.body.title === undefined || error.body.title === "" ? (
    <Empty icon={FileQuestionIcon} title={moved} />
  ) : (
    <Empty icon={FileQuestionIcon} title={error.body.title}>
      {`${moved}.`}
    </Empty>
  );
}

function Empty({
  icon,
  title,
  children,
}: {
  icon?: ComponentProps<typeof EmptyState>["icon"];
  title: string;
  children?: ReactNode;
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
