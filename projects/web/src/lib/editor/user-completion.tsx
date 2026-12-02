import type { Completion } from "@codemirror/autocomplete";
import {
  completionRowClass,
  reactOption,
} from "@orz/ui-codemirror/extensions/completion";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UserAvatar } from "@/components/shared/user-chip.tsx";
import type { PickerUser } from "@/components/shared/user-picker.tsx";

/**
 * Completion rows that name a person draw that person the way every user
 * picker does (T-677): avatar, `@login`, display name. The login leads here,
 * unlike in the pickers, because it is what is being typed and inserted.
 *
 * A WeakMap rather than a field on the completion: CodeMirror owns the
 * `Completion` shape, and a source only has to say whose row this is.
 */
const people = new WeakMap<Completion, PickerUser>();

export function withUser<C extends Completion>(
  completion: C,
  user: PickerUser,
): C {
  people.set(completion, user);
  return completion;
}

export function userOf(completion: Completion): PickerUser | undefined {
  return people.get(completion);
}

/** A person's row trades its type icon for the avatar. */
export function userOptionClass(completion: Completion): string {
  return people.has(completion) ? completionRowClass.drawn : "";
}

/**
 * The avatar, as an `addToOptions` entry at the icon's position.
 *
 * Rendered by React because the avatar's fallback is the reader's own
 * preference (T-555), read through the query cache, and a hand-built copy
 * would drift from it.
 */
export function userAvatarOption(queryClient: QueryClient) {
  return reactOption(20, "cm-completionAvatar", (completion) => {
    const user = people.get(completion);
    if (user === undefined) return null;
    return (
      <QueryClientProvider client={queryClient}>
        <UserAvatar user={user} badge="inset" aria-hidden />
      </QueryClientProvider>
    );
  });
}
