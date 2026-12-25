import { DropdownMenuItem } from "@orz/ui/components/dropdown-menu";
import {
  ChoiceMark,
  MARK_ROOM,
  MarkPlace,
} from "@orz/ui/components/dropdown-menu/mark";
import { Timestamp } from "@orz/ui/components/timestamp";
import { ToolbarMenu } from "@orz/ui/components/toolbar";
import type { SpecVersionInfo } from "@todou/shared";
import { HistoryIcon } from "lucide-react";
import { SpecLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import type { SpecSearch } from "@/lib/spec-search.ts";
import { shownMessage } from "@/lib/spec-version-message.ts";

/** Both menus carry the same push messages, so they share one width. */
const MENU_WIDTH = "max-h-[60vh] w-[min(26rem,calc(100vw-2rem))]";

export function MessageText({ message }: { message: string | null }) {
  if (message === null) {
    return (
      <span className="todou-spec-version-menu-no-message">no message</span>
    );
  }
  return <>{message}</>;
}

/**
 * One row of a version menu: the number, the push message, who and when.
 * Shared by the version and baseline menus, which ask the same question
 * about the same objects; the trailing tag is the whole of the difference
 * (T-200).
 */
export function SpecVersionMenuRow({
  version,
  message,
  author,
  createdAt,
  withdrawal,
  tag,
}: {
  version: number;
  message: string | null;
  author: SpecVersionInfo["author"];
  createdAt: string;
  withdrawal?: SpecVersionInfo["withdrawal"];
  tag?: string;
}) {
  return (
    <>
      <span className="todou-spec-version-menu-number shrink-0">
        v{version}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2">
          <MessageText message={shownMessage(message, version)} />
        </span>
        <span className="todou-spec-version-menu-byline mt-1 flex items-baseline">
          <UserChip
            user={author}
            nameClassName="todou-spec-version-menu-actor"
            link={false}
          />
          <span aria-hidden>·</span>
          <Timestamp value={createdAt} className="truncate" />
        </span>
        {withdrawal && (
          <span className="todou-spec-version-menu-withdrawal">
            {"Previously withdrawn by "}
            <UserChip
              user={withdrawal.actor}
              nameClassName="todou-spec-version-menu-actor"
              link={false}
            />
            {" · "}
            <Timestamp value={withdrawal.created_at} />
            {withdrawal.reason !== null && (
              <>
                {" — "}
                {withdrawal.reason}
              </>
            )}
          </span>
        )}
      </span>
      {tag !== undefined && (
        <span className="todou-spec-version-menu-tag mt-0.5 shrink-0">
          {tag}
        </span>
      )}
    </>
  );
}

type MenuProps = {
  slug: string;
  issueNumber: number;
  /** All versions, oldest first, as `SpecInfo` carries them. */
  versions: SpecVersionInfo[];
  /** The version being viewed. */
  version: number;
  priority?: number;
};

/** The rows of a version menu, each a link to the page it names. */
function VersionLinks({
  slug,
  issueNumber,
  versions,
  chosen,
  previous,
  searchFor,
}: {
  slug: string;
  issueNumber: number;
  /** In menu order. */
  versions: SpecVersionInfo[];
  chosen: number;
  /** Tagged as the one before the version being viewed. */
  previous?: number;
  searchFor: (version: number) => SpecSearch;
}) {
  // Read here rather than threaded in as a prop: a version or baseline switch
  // stays on the spec page, and a reader who makes one must not lose the way
  // back to the collection they arrived from (T-407). `search` and history
  // `state` are independent fields — rewriting one must not drop the other.
  const returnState = useReturnLinkState();
  const params = { slug, number: String(issueNumber) };
  return versions.map((v) => {
    const active = v.number === chosen;
    // orz has no menu item for the current one of several links; these are
    // the parts its TabNav ⋯ marks one with, so the version on screen wears
    // a radio item's tick in a radio item's place (T-744).
    return (
      <DropdownMenuItem key={v.number} asChild className={MARK_ROOM}>
        <SpecLink
          slug={params.slug}
          number={params.number}
          search={searchFor(v.number)}
          state={returnState}
          aria-current={active ? "true" : undefined}
          // The row runs to two or three lines; a mark one line tall centres
          // on the version's own line, not on the whole row.
          className="todou-spec-version-menu-item items-start [&>.orz-dropdown-menu-mark-place]:h-lh"
        >
          {active && (
            <MarkPlace slot="spec-version-menu-mark">
              <ChoiceMark />
            </MarkPlace>
          )}
          <SpecVersionMenuRow
            version={v.number}
            message={v.message}
            author={v.author}
            createdAt={v.created_at}
            withdrawal={v.withdrawal}
            tag={v.number === previous ? "previous" : undefined}
          />
        </SpecLink>
      </DropdownMenuItem>
    );
  });
}

/** Which version is on screen; a submenu once the toolbar runs short. */
export function SpecVersionMenu({
  slug,
  issueNumber,
  versions,
  version,
  priority,
  searchFor,
}: MenuProps & { searchFor: (version: number) => SpecSearch }) {
  return (
    <ToolbarMenu
      icon={<HistoryIcon />}
      label="Version"
      value={`v${version}`}
      priority={priority}
      contentClassName={MENU_WIDTH}
    >
      <VersionLinks
        slug={slug}
        issueNumber={issueNumber}
        versions={[...versions].reverse()}
        chosen={version}
        searchFor={searchFor}
      />
    </ToolbarMenu>
  );
}

/**
 * What the version on screen is read against (T-192). Only while comparing,
 * and only the versions before the one being viewed.
 */
export function SpecBaselineMenu({
  slug,
  issueNumber,
  versions,
  version,
  baseline,
  priority,
  searchFor,
}: MenuProps & {
  baseline: number;
  searchFor: (baseline: number) => SpecSearch;
}) {
  const earlier = versions
    .filter((v) => v.number < version)
    .sort((a, b) => b.number - a.number);
  return (
    <ToolbarMenu
      label="Against"
      value={`v${baseline}`}
      active={baseline !== version - 1}
      priority={priority}
      contentClassName={MENU_WIDTH}
    >
      <VersionLinks
        slug={slug}
        issueNumber={issueNumber}
        versions={earlier}
        chosen={baseline}
        previous={version - 1}
        searchFor={searchFor}
      />
    </ToolbarMenu>
  );
}
