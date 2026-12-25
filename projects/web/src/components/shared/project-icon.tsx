import { Avatar, AvatarImage } from "@orz/ui/components/avatar";
import { clsx } from "clsx";
import { useProjectIconFallback } from "@/api/prefs.ts";
import { FallbackGlyph } from "@/components/shared/fallback-glyph.tsx";
import { initialsOf } from "@/components/shared/user-chip.tsx";

/**
 * A project's icon — `UserAvatar`'s opposite number, square where people are
 * round so the two never read as the same kind of thing.
 *
 * The fallback is the REF rather than initials because most projects will
 * never upload an icon, which makes the fallback the everyday case: a bare
 * `CH` identifies a project far better than `H` does. Initials are the last
 * resort, for a project holding no usable prefix.
 */
/**
 * As much of a REF as a box this size can hold. Prefixes run to 20 characters
 * and the box is 14–40px, so the whole of a long one is never legible here —
 * and unclipped it draws straight across the card.
 */
const GLYPH_LIMIT = 3;

interface FallbackSubject {
  slug: string;
  name: string;
  prefix?: string | null;
}

function ProjectGlyph({ slug, text }: { slug: string; text: string }) {
  const generator = useProjectIconFallback();
  return <FallbackGlyph text={text} generator={generator} seed={slug} />;
}

/**
 * What an avatar box draws for a project that has no icon.
 *
 * Exported because the settings page's icon editor draws the same box through
 * `AvatarEditor` instead of through `ProjectIcon`, and for as long as each of
 * them spelled this rule out separately the two drifted apart.
 */
export function projectIconFallback(project: FallbackSubject) {
  const text = project.prefix
    ? project.prefix.slice(0, GLYPH_LIMIT)
    : initialsOf(project.name);
  return <ProjectGlyph slug={project.slug} text={text} />;
}

/**
 * A caller's class for an avatar box. It stands in for the default
 * (`todou-project-icon`, `todou-user-avatar`) rather than beside it, so it has
 * to open with a size of its own, or with a class of ours whose rule states
 * one.
 */
export type SizedClassName = `size-${string}` | `todou-${string}`;

export function ProjectIcon({
  project,
  className = "todou-project-icon",
  ...props
}: {
  project: FallbackSubject & { icon_url?: string | null };
  className?: SizedClassName;
} & Omit<React.ComponentProps<typeof Avatar>, "className">) {
  return (
    <Avatar
      shape="square"
      className={clsx("inline-flex align-middle", className)}
      {...props}
    >
      {/* Absent rather than empty: an <AvatarImage> with no src would cost a
          404 on every project that has no icon, which is most of them. */}
      {project.icon_url && <AvatarImage src={project.icon_url} alt="" />}
      {projectIconFallback(project)}
    </Avatar>
  );
}
