import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { clsx } from "clsx";
import { membersQuery } from "@/api/queries.ts";
import { MENTION_CHIP_STRUCTURE } from "@/components/shared/rich-chip.ts";
import { displayNameOf, UserAvatar } from "@/components/shared/user-chip.tsx";

/**
 * A stored @mention, rendered as a chip: the member's CURRENT login and
 * avatar, linked to their page at its current address. The link in the text
 * is anchored on the permanent user id; what the reader sees is id →
 * today's login, the same id-first contract an issue reference renders
 * under (T-373).
 *
 * Unknown id or login — someone who left the project, or an account deleted
 * — falls back to the author's own spelling, not a link: the degradation an
 * unreadable reference takes, for the same reason. The address is already
 * in the text; rendering it would promise a page this project can no longer
 * vouch for.
 */
export function MentionLink({
  slug,
  userId,
  login,
  fallback,
}: {
  /** The project the text was written in — whose member list answers. */
  slug: string;
  userId?: number;
  login?: string;
  /** The author's typed spelling, for the fallback. */
  fallback: string;
}) {
  const members = useQuery(membersQuery(slug));
  const list = members.data ?? [];
  const member =
    userId !== undefined
      ? list.find((m) => m.user.id === userId)
      : list.find((m) => m.user.login === login);
  if (member === undefined) return <>{fallback}</>;
  const user = member.user;
  return (
    <Link
      to="/users/$ref"
      params={{ ref: user.login }}
      data-mention-link={user.id}
      className={MENTION_CHIP_STRUCTURE}
      title={displayNameOf(user)}
    >
      {/* The avatar's fallback is the reader's initials as real text, and the
          badge is a second box beside it — both are picture, not identity.

          Nothing on the copy path may be a flex box, the avatar included. A
          flex item is blockified, and Chromium ends a block box with a newline
          in `text/plain` whatever `user-select` says: measured on Chromium
          153, a real drag across `« @user »` pasted `« \n@user »` while the
          avatar was a flex container. Its fallback initials therefore centre
          on their line box. */}
      <span
        data-mention-decoration
        className={clsx(
          "todou-mention-link-avatar inline-block align-middle [&_img]:inline-block [&_span]:inline-block",
          // Where UserAvatar hangs the badge past its 20px, as shares of it.
          "[&_svg]:-right-[0.3em] [&_svg]:-bottom-[0.2em]",
        )}
      >
        {/* The avatar's size, as a share of the text it is drawn beside rather
            than a length of its own. A mention inside an `# h1` is set at 28px
            and the avatar stayed at the `size-5` UserAvatar gives every caller,
            so the same picture was 0.71 of the text in a heading and 1.43 of it
            in a paragraph (T-499).

            `1em` is the same ratio T-495 gave the other three chips' glyphs,
            and it is the only one a heading's line can hold. The avatar is an
            atomic inline, so a box taller than the strut pushes the line apart
            — which is what T-460 bought and this must not spend. Measured
            against a chipless row of the same tag: at 1.43em, the ratio that
            would have kept a paragraph's 20px exactly as it was, h1 grew
            5.00px, h2 3.75px and h3 3.13px; at 1.25em, 2.05/1.28/1.41; at
            1.15em, 0.64/0.22/0.53, still over T-460's 0.05. At 1em every tier
            is 0.00. A paragraph's avatar is 14px rather than 20px as a result,
            which is the visible half of this trade and the deliberate one. */}
        <UserAvatar
          user={user}
          badge
          className="size-[1em] mr-0.5"
          aria-hidden
        />
      </span>
      <span data-mention-token>{`@${user.login}`}</span>
    </Link>
  );
}
