import { useMarkAllRead } from "../src/components/issue/use-mark-all-read.ts";

/** The command as a toolbar draws it, with no toolbar around it. */
export function MarkAllReadButton({
  slug,
  scopeName,
}: {
  slug?: string;
  scopeName?: string;
}) {
  const { label, pending, markAllRead } = useMarkAllRead(slug, scopeName);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={pending}
      onClick={markAllRead}
    >
      Mark all read
    </button>
  );
}
