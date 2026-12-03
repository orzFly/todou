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
  PROJECT_CREATION_LIMIT_MAX,
  type ProjectCreationSettings,
} from "@todou/shared";
import { useState } from "react";
import { toast } from "sonner";
import {
  api,
  myProjectCreationQuery,
  projectCreationSettingsQuery,
} from "@/api/queries.ts";
import { toastFailure } from "@/lib/failure-toast.ts";

/** The three choices the page offers; the setting stores them as two fields. */
type Who = "everyone" | "limited" | "admins";

const WHO_VALUES: readonly Who[] = ["everyone", "limited", "admins"];

/** What the number field shows before any limit was ever stored. */
const SUGGESTED_LIMIT = 10;

function draftOf(settings: ProjectCreationSettings): {
  who: Who;
  limit: number;
} {
  if (settings.who === "admins")
    return { who: "admins", limit: SUGGESTED_LIMIT };
  if (settings.per_user_limit === null) {
    return { who: "everyone", limit: SUGGESTED_LIMIT };
  }
  return { who: "limited", limit: settings.per_user_limit };
}

function settingsOf(who: Who, limit: number): ProjectCreationSettings {
  if (who === "admins") return { who: "admins", per_user_limit: null };
  return { who: "everyone", per_user_limit: who === "limited" ? limit : null };
}

/** Who may create projects on this deployment (T-660). */
export function AdminProjectsPage() {
  const stored = useSuspenseQuery(projectCreationSettingsQuery).data;
  const queryClient = useQueryClient();
  const [who, setWho] = useState(() => draftOf(stored).who);
  // Kept while another choice is picked, so picking the limit again brings
  // back the number that was there.
  const [limit, setLimit] = useState(() => draftOf(stored).limit);

  const draft = settingsOf(who, limit);
  const dirty =
    draft.who !== stored.who || draft.per_user_limit !== stored.per_user_limit;
  useDirtySource(() => dirty);

  const save = useMutation({
    mutationFn: (input: ProjectCreationSettings) =>
      api.putProjectCreationSettings(input),
    onSuccess: (saved) => {
      queryClient.setQueryData(projectCreationSettingsQuery.queryKey, saved);
      void queryClient.invalidateQueries({
        queryKey: projectCreationSettingsQuery.queryKey,
      });
      void queryClient.invalidateQueries({
        queryKey: myProjectCreationQuery.queryKey,
      });
      toast.success("Project creation updated");
    },
    onError: (error) =>
      toastFailure("Couldn't save who can create projects", error),
  });

  return (
    <div className="max-w-lg space-y-6">
      <h1 className="font-heading text-title font-semibold">Projects</h1>
      <form
        className="space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !save.isPending) save.mutate(draft);
        }}
      >
        <section aria-labelledby="who-can-create" className="space-y-4">
          <GroupHeading asChild>
            <h2 id="who-can-create">Who can create projects</h2>
          </GroupHeading>
          <RadioGroup
            aria-labelledby="who-can-create"
            value={who}
            onValueChange={(next) => {
              const picked = WHO_VALUES.find((value) => value === next);
              if (picked !== undefined) setWho(picked);
            }}
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem id="who-everyone" value="everyone" />
              <Label htmlFor="who-everyone">Everyone</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem
                id="who-limited"
                value="limited"
                // The number sits inside the sentence, so the label alone
                // would read "Everyone, up to" and stop.
                aria-label={`Everyone, up to ${limit} projects each`}
              />
              <Label htmlFor="who-limited">Everyone, up to</Label>
              <NumberInput
                aria-label="Projects per person"
                min={1}
                max={PROJECT_CREATION_LIMIT_MAX}
                value={limit}
                onValueChange={setLimit}
                disabled={who !== "limited"}
                className="w-20"
              />
              <Label htmlFor="who-limited">projects each</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="who-admins" value="admins" />
              <Label htmlFor="who-admins">Instance admins only</Label>
            </div>
          </RadioGroup>
        </section>
        <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
          Save
        </Button>
      </form>
    </div>
  );
}
