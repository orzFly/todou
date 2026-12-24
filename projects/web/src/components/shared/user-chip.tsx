import { Avatar, AvatarBadge, AvatarImage } from "@orz/ui/components/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { Link } from "@tanstack/react-router";
import type { UserKind, UserRef } from "@todou/shared";
import { clsx } from "clsx";
import { BotIcon } from "lucide-react";
import { useUserAvatarFallback } from "@/api/prefs.ts";
import { FallbackGlyph } from "@/components/shared/fallback-glyph.tsx";
import type { SizedClassName } from "@/components/shared/project-icon.tsx";

/**
 * The name to show a human for a user. `?.` is not paranoia: the client casts
 * responses instead of parsing them, so a server older than `display_name`
 * would otherwise render the string "undefined".
 */
export function displayNameOf(user: {
  display_name?: string;
  login: string;
}): string {
  return user.display_name?.trim() || user.login;
}

export function initialsOf(displayName: string): string {
  return displayName
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

type AriaHidden = React.AriaAttributes["aria-hidden"];

function UserGlyph({ name, hidden }: { name: string; hidden?: AriaHidden }) {
  const generator = useUserAvatarFallback();
  return (
    <FallbackGlyph
      text={initialsOf(name)}
      generator={generator}
      seed={name}
      aria-hidden={hidden}
    />
  );
}

/**
 * What an avatar box draws for a person who has not uploaded one: its
 * `AvatarFallback`. Exported for the same reason as `projectIconFallback`:
 * `AvatarEditor` draws the same box without going through `UserAvatar`.
 */
export function userAvatarFallback(displayName: string, hidden?: AriaHidden) {
  return <UserGlyph name={displayName} hidden={hidden} />;
}

/**
 * Marks a watching account's avatar: the top-right corner, which the bot
 * badge leaves free. Static; the pulse belongs to the stacks that lead a
 * surface, so a list of rows does not blink at the reader.
 */
export function LiveDot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      data-live-dot=""
      className={clsx(
        "pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success ring-2 ring-background",
        className,
      )}
    />
  );
}

/**
 * Separate from UserChip so a row that lays out its own name still takes the
 * chip's avatar size from here instead of picking one of its own.
 *
 * Beside a name, pass `aria-hidden`. The initials fallback is an image
 * labelled with its own text, so an avatar left in the accessibility tree is
 * read in front of the name: "AL Alice Liddell" (T-817). The attribute hides
 * the face and never the badge, which keeps its "agent" label, the one thing
 * telling an agent from a person: beside the `Avatar` it lands on the
 * `Avatar`, and with the badge inside it, on the initials.
 */
export function UserAvatar({
  user,
  className,
  badge = false,
  live = false,
  "aria-hidden": hidden,
  ...props
}: {
  user: {
    display_name?: string;
    login: string;
    avatar_url?: string | null;
    kind?: UserKind;
  };
  /**
   * Mark machine users with the bot badge. Off by default: a list that holds
   * nothing but agents gains no information from it (T-236).
   *
   * `"inset"` puts it inside the avatar as its `AvatarBadge`, for an orz part
   * that sizes the avatar itself: a completion row does, and centres it on a
   * column narrower than it is, so a badge hung beside it keeps its own size
   * and lands on the name after it (T-881). No size of ours goes with it: a
   * class here beats that part's own.
   */
  badge?: boolean | "inset";
  /** This account is watching what the avatar sits on (T-540). */
  live?: boolean;
  className?: SizedClassName;
} & Omit<React.ComponentProps<typeof Avatar>, "className">) {
  const machine = badge !== false && user.kind === "machine";
  const inset = machine && badge === "inset";
  const avatar = (
    <Avatar
      className={clsx(
        "inline-flex align-middle",
        className ?? (badge !== "inset" && "size-5"),
      )}
      aria-hidden={inset ? undefined : hidden}
      {...props}
    >
      {user.avatar_url && <AvatarImage src={user.avatar_url} alt="" />}
      {userAvatarFallback(displayNameOf(user), inset ? hidden : undefined)}
      {inset && (
        <AvatarBadge>
          <BotIcon aria-label="agent" />
        </AvatarBadge>
      )}
    </Avatar>
  );

  if (!machine || inset) {
    if (!live) return avatar;
    return (
      <span className="relative inline-flex align-middle">
        {avatar}
        <LiveDot />
      </span>
    );
  }
  // The badge is absolutely positioned, so these two offsets put it 6px past
  // the right edge and 4px past the bottom edge of the chip's own box, and
  // that overhang is not part of any element's width. A container that clips
  // has to reserve the space itself, or the badge gets cut. The board's meta
  // row reserves it from these same two numbers, in board.tsx (T-361).
  return (
    <span className="relative inline-flex align-middle">
      {avatar}
      <BotIcon
        aria-label="agent"
        className="absolute -right-1.5 -bottom-1 size-3 rounded-full bg-background text-muted-foreground"
      />
      {live && <LiveDot />}
    </span>
  );
}

/**
 * Uniform user rendering across the app. Machine users get a bot badge and
 * an ownership tooltip so agents are always visually distinct from humans.
 */
export function UserChip({
  user,
  compact = false,
  showLogin = false,
  nameClassName = "text-sm",
  link = true,
  live = false,
}: {
  user: UserRef;
  compact?: boolean;
  /** Add the secondary `@login` — for places where two people may share a name. */
  showLogin?: boolean;
  /** Replaces the name's size too, so it names one. */
  nameClassName?: string;
  /**
   * Defaults on: the user page was reachable from nothing but an @mention
   * before it did, and a display that quietly forgets to link is an omission
   * nobody ever notices (T-391). Turn it off where the chip only echoes a
   * control's current value — inside a `DropdownMenuItem`, a `<label>`
   * carrying a radio, or a `<button>` — because there an anchor either
   * steals the click the control wanted or is invalid content outright.
   */
  link?: boolean;
  /** Compact only: the live dot and "· watching" in the tooltip (T-540). */
  live?: boolean;
}) {
  const watching = compact && live ? " · watching" : "";
  const body = (
    <>
      {compact ? (
        <UserAvatar user={user} badge live={live} />
      ) : (
        // Out of flow, so that the chip's box is the name's line box and
        // nothing else. In flow the avatar decided two things it has no
        // business deciding: `align-middle` put its centre half an x-height
        // above the baseline, 1.3px below the centre of the name beside it,
        // and its 20px box made the chip taller than the text, which is what
        // carried a comment header's baseline 2px off where the header's own
        // text puts it (T-487). Centred here against that box, so the rule is
        // "the avatar's centre is the name's centre" and not an offset that
        // happens to come out right at one font size.
        <span className="absolute inset-y-0 start-0 flex items-center">
          <UserAvatar user={user} badge aria-hidden />
        </span>
      )}
      {!compact && (
        // Everything the chip is willing to lose, in one box that clips
        // (T-486). The clip is here and not on the chip because the chip also
        // holds the avatar, whose badge hangs outside its box on purpose: a
        // chip that clipped would be clipping that badge, and T-416 grades the
        // badge against the event row's summary span by walking out from it to
        // the first box that clips. Nothing hangs out of this one, so it needs
        // no clip margin either.
        //
        // Only the inline axis clips. Safari skips a line box inside a block
        // that clips vertically when it looks for an inline-block's baseline,
        // so the chip fell back to its bottom edge and, where it sits in a
        // sentence (the event row below `sm`), carried the name 5px above the
        // words beside it (T-574). The ellipsis only ever needed this axis.
        <span className="block overflow-x-clip text-ellipsis">
          <span className={clsx("ml-1.5", nameClassName)}>
            {displayNameOf(user)}
          </span>
          {/* A screen reader and the clipboard take the text alone, where a
          margin is nothing: "Alice Liddell@user" (T-823). The space is for
          them; at zero size it leaves the gap to the margin, the same 6px
          as before the name. */}
          {showLogin && (
            <>
              <span className="text-[0px]"> </span>
              <span className="ml-1.5 text-muted-foreground text-sm">
                @{user.login}
              </span>
            </>
          )}
        </span>
      )}
    </>
  );

  // Not a flex container, because one takes its baseline from its first flex
  // item — here the avatar. Showing an image that box has no text baseline to
  // give, so the chip sat on the line's own baseline and carried the name 5px
  // above the sentence around it, then jumped the moment the image replaced
  // the initials, which do have one.
  //
  // The anchor takes these classes rather than sitting outside them: the chip
  // is a flex item in the comment header, the event row and the board's meta
  // row, and wrapping it would hand that slot to an element with rules of its
  // own, in exactly the dense rows the chip is used in.
  //
  // Whether the chip may narrow is decided by whether it has anything to give
  // up. Only an avatar, and it is 20px of pure identity: `shrink-0`, because a
  // dense row squeezing that buys nothing and there is no text to ellipsise.
  // With a name, the name is the slack — a legal 32-character one used to take
  // the issue header to 445px of chip inside a 390px viewport, because the box
  // refused to narrow by any amount and the timestamp beside it was the only
  // thing that could (T-486). What the name gives up it gives up in the box
  // around it, above; this one only stops refusing.
  //
  // `max-w-full` is the same bargain for a chip that is *not* a flex item. In
  // a sentence an inline-block is sized shrink-to-fit with no upper bound, and
  // `whitespace-nowrap` leaves the line nothing to break, so an event row's
  // author simply ran off the side: 455px of chip ending 85px past a 390px
  // viewport (T-501). A percentage cap resolves against the line's own
  // containing block, which hands the name the same ellipsis it gets under
  // flex pressure. It is a bound and not a layout, so at any width where the
  // chip already fits it changes nothing — measured identical at 700px, where
  // the row is flex and the chip was never the thing overflowing.
  //
  // `text-sm` restates the name's own size on the box the avatar is centred
  // in. Inherited instead, a hover card's `text-base` would give the chip a
  // 24px strut and hang the avatar 2px below the 14px name it belongs to.
  // `ps-5` is the width the out-of-flow avatar no longer claims, and `min-w-5`
  // is that same width as a floor: the avatar is positioned against this box,
  // so a chip allowed past it would leave its own avatar hanging outside it.
  const box = clsx(
    "inline-block whitespace-nowrap",
    compact ? "shrink-0" : "relative max-w-full min-w-5 ps-5 text-sm",
  );

  // The avatar's `alt` is empty and the fallback only carries initials, so a
  // compact chip reaching for a name of its own has none to find.
  const label = compact ? `${displayNameOf(user)}${watching}` : undefined;

  // Somebody the reader may not be told of (T-1055): there is no page to open.
  const chip =
    link && user.hidden !== true ? (
      <Link
        to="/users/$ref"
        params={{ ref: user.login }}
        className={clsx(box, "hover:underline")}
        aria-label={label}
        title={label}
      >
        {body}
      </Link>
    ) : (
      <span className={box}>{body}</span>
    );

  if (user.kind !== "machine") return chip;
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>{chip}</TooltipTrigger>
        <TooltipContent>
          agent{user.owner ? ` · belongs to @${user.owner.login}` : ""}
          {watching}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
