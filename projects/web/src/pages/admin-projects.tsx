import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { Label } from "@orz/ui/components/label";
import { List, ListItem } from "@orz/ui/components/list";
import { NumberInput } from "@orz/ui/components/number-input";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type AdminProject,
  PROJECT_CREATION_LIMIT_MAX,
  type ProjectCreationSettings,
} from "@todou/shared";
import { clsx } from "clsx";
import { ChevronRightIcon, FolderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  adminProjectsQuery,
  api,
  myProjectCreationQuery,
  projectCreationSettingsQuery,
} from "@/api/queries.ts";
import { FORM_WIDTH } from "@/components/settings-layout.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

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

/** Who may create projects on this deployment (T-660), and every project
 *  there is (T-909). */
export function AdminProjectsPage() {
  return (
    <>
      <PageHead title="Projects" />
      <div className="space-y-8">
        <ProjectCreationForm />
        <AllProjectsSection />
      </div>
    </>
  );
}

function ProjectCreationForm() {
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

  const refused = useRefusedSave({ fields: [] });
  const save = useMutation({
    mutationFn: (input: ProjectCreationSettings) =>
      api.putProjectCreationSettings(input),
    onMutate: refused.sending,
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
    onError: (error, _input, sent) =>
      refused.refuse(sent, "Couldn't save who can create projects", error),
  });

  return (
    <form
      className={clsx("space-y-6", FORM_WIDTH)}
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !save.isPending) save.mutate(draft);
      }}
    >
      <section
        aria-labelledby="who-can-create"
        className="todou-settings-group todou-settings-group--area-account"
      >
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
      {refused.failures}
      <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
        Save
      </Button>
    </form>
  );
}

function AllProjectsSection() {
  const projects = useSuspenseQuery(adminProjectsQuery).data;
  const sorted = [...projects].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id - b.id,
  );
  return (
    <section
      aria-labelledby="all-projects"
      className="todou-settings-group todou-settings-group--area-account"
    >
      <GroupHeading asChild>
        <h2 id="all-projects">All projects</h2>
      </GroupHeading>
      {sorted.length === 0 ? (
        <EmptyState icon={FolderIcon} title="No projects yet" />
      ) : (
        <List variant="collection" framed className="@container">
          <ul>
            {sorted.map((project) => (
              <AdminProjectRow key={project.id} project={project} />
            ))}
          </ul>
        </List>
      )}
    </section>
  );
}

/**
 * The whole row links to the project itself: an instance admin reaches it
 * without being a member, and nothing else on the screen leads there.
 */
function AdminProjectRow({ project }: { project: AdminProject }) {
  return (
    <ListItem asChild>
      <li>
        <Link
          to="/projects/$slug"
          params={{ slug: project.slug }}
          className="todou-account-row todou-account-row--list-project flex flex-wrap items-center"
        >
          <span className="todou-account-row-body flex min-w-0 flex-1 basis-full items-center @md:basis-0">
            <ProjectIcon
              project={project}
              className="todou-project-icon shrink-0"
            />
            <span className="todou-account-row-name truncate">
              {project.name}
            </span>
            <span className="todou-account-row-note max-w-1/2 shrink-0 truncate">
              {project.slug}
            </span>
          </span>
          {/* Beside the project, half the row at the most, so that whose it is
              does not push out what it is (T-1260); under it, all of the line
              but the arrow's end. */}
          <span className="todou-account-row-note todou-account-row-note--place-end flex min-w-0 max-w-[calc(100%-1.75rem)] items-center @md:max-w-1/2">
            {project.created_by === null ? (
              <span>—</span>
            ) : (
              <UserChip user={project.created_by} link={false} />
            )}
            <span className="todou-account-row-count shrink-0">
              {project.member_count === 1
                ? "1 member"
                : `${project.member_count} members`}
            </span>
            <Timestamp
              value={project.created_at}
              format="date"
              className="shrink-0"
            />
          </span>
          <ChevronRightIcon
            aria-hidden
            className="todou-account-row-arrow ml-auto shrink-0"
          />
        </Link>
      </li>
    </ListItem>
  );
}
