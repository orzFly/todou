import { Button } from "@orz/ui/components/button";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Label } from "@orz/ui/components/label";
import { NumberInput } from "@orz/ui/components/number-input";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import {
  type AdminUser,
  PROJECT_CREATION_LIMIT_MAX,
  type ProjectCreationSettings,
  type UserProjectLimit,
} from "@todou/shared";
import { clsx } from "clsx";
import { useState } from "react";
import { toast } from "sonner";
import {
  api,
  projectCreationSettingsQuery,
  userProjectLimitQuery,
} from "@/api/queries.ts";
import { FORM_WIDTH } from "@/components/settings-layout.tsx";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/** The three choices; the stored override nests them as two levels. */
type Choice = "deployment" | "limited" | "unlimited";

const CHOICES: readonly Choice[] = ["deployment", "limited", "unlimited"];

/** What the number field shows when neither side has a number to offer. */
const SUGGESTED_LIMIT = 10;

function deploymentRule(settings: ProjectCreationSettings): string {
  if (settings.who === "admins") return "instance admins only";
  if (settings.per_user_limit === null) return "no limit";
  return `up to ${settings.per_user_limit} projects`;
}

function choiceOf(stored: UserProjectLimit): Choice {
  if (stored.override === null) return "deployment";
  return stored.override.limit === null ? "unlimited" : "limited";
}

function overrideOf(choice: Choice, limit: number): UserProjectLimit {
  if (choice === "deployment") return { override: null };
  return { override: { limit: choice === "limited" ? limit : null } };
}

function sameOverride(a: UserProjectLimit, b: UserProjectLimit): boolean {
  if (a.override === null || b.override === null) {
    return a.override === b.override;
  }
  return a.override.limit === b.override.limit;
}

/**
 * One person's own limit on creating projects (T-660's override, given its
 * page by T-909). Saved with Save, like the deployment's own setting.
 */
export function ProjectLimitSection({ account }: { account: AdminUser }) {
  const deployment = useSuspenseQuery(projectCreationSettingsQuery).data;
  const limitQuery = userProjectLimitQuery(account.id);
  const stored = useSuspenseQuery(limitQuery).data;
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState(() => choiceOf(stored));
  // Kept while another choice is picked, so picking the limit again brings
  // back the number that was there.
  const [limit, setLimit] = useState(
    () =>
      stored.override?.limit ?? deployment.per_user_limit ?? SUGGESTED_LIMIT,
  );

  const draft = overrideOf(choice, limit);
  const dirty = !sameOverride(draft, stored);
  useDirtySource(() => dirty);

  const refused = useRefusedSave({ fields: [] });
  const save = useMutation({
    mutationFn: (input: UserProjectLimit) =>
      api.putUserProjectLimit(account.id, input),
    onMutate: refused.sending,
    onSuccess: (saved) => {
      queryClient.setQueryData(limitQuery.queryKey, saved);
      toast.success("Project limit updated");
    },
    onError: (error, _input, sent) =>
      refused.refuse(sent, "Couldn't save the project limit", error),
  });

  const id = (part: string) => `admin-user-${account.id}-limit-${part}`;
  return (
    <section
      aria-labelledby={id("heading")}
      className={clsx(
        "todou-settings-group todou-settings-group--area-account",
        FORM_WIDTH,
      )}
    >
      <GroupHeading asChild>
        <h2 id={id("heading")}>Project limit</h2>
      </GroupHeading>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !save.isPending) save.mutate(draft);
        }}
      >
        <RadioGroup
          aria-labelledby={id("heading")}
          value={choice}
          onValueChange={(next) => {
            const picked = CHOICES.find((value) => value === next);
            if (picked !== undefined) setChoice(picked);
          }}
        >
          <div className="flex items-center gap-2">
            <RadioGroupItem id={id("deployment")} value="deployment" />
            <Label htmlFor={id("deployment")}>
              Deployment setting ({deploymentRule(deployment)})
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem
              id={id("limited")}
              value="limited"
              // The number sits inside the sentence, so the label alone would
              // read "Up to" and stop.
              aria-label={`Up to ${limit} projects`}
            />
            <Label htmlFor={id("limited")}>Up to</Label>
            <NumberInput
              aria-label={`Project limit for ${account.login}`}
              min={1}
              max={PROJECT_CREATION_LIMIT_MAX}
              value={limit}
              onValueChange={setLimit}
              disabled={choice !== "limited"}
              className="w-20"
            />
            <Label htmlFor={id("limited")}>projects</Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem id={id("unlimited")} value="unlimited" />
            <Label htmlFor={id("unlimited")}>No limit</Label>
          </div>
        </RadioGroup>
        {refused.failures}
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          Save
        </Button>
      </form>
    </section>
  );
}
