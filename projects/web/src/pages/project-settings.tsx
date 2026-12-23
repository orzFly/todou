import { cn } from "@orz/ui";
import { Badge } from "@orz/ui/components/badge";
import { Button } from "@orz/ui/components/button";
import { ColorPickerPopover } from "@orz/ui/components/color-picker";
import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { EmptyState } from "@orz/ui/components/empty-state";
import { FieldDescription, FieldError } from "@orz/ui/components/field";
import { Frame } from "@orz/ui/components/frame";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { InlineCode } from "@orz/ui/components/inline-code";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { List, ListItem } from "@orz/ui/components/list";
import { Switch } from "@orz/ui/components/switch";
import { Textarea } from "@orz/ui/components/textarea";
import { Timestamp } from "@orz/ui/components/timestamp";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, Outlet, useNavigate, useParams } from "@tanstack/react-router";
import {
  type AccessDenial,
  type Autolink,
  enumValue,
  formatRef,
  type LabelCreateInput,
  type Label as LabelEntity,
  type LabelUpdateInput,
  Login,
  MEMBER_ROLES,
  type Member,
  type MemberRole,
  type ProjectUpdateInput,
  roleRankOf,
  type TodouError,
} from "@todou/shared";
import {
  ChevronDownIcon,
  HashIcon,
  PlusIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  accessDenialsQuery,
  agentsQuery,
  api,
  labelsQuery,
  labelUsageQuery,
  membersQuery,
  meQuery,
  projectQuery,
  useCan,
  useNotRefused,
} from "@/api/queries.ts";
import { referenceConfigQuery } from "@/api/references.ts";
import { userQuery } from "@/api/users.ts";
import { LabelChip } from "@/components/issue/label-chip.tsx";
import { RolePicker } from "@/components/settings/role-picker.tsx";
import { StatusesSection } from "@/components/settings/statuses-section.tsx";
import { projectSettings } from "@/components/settings-categories.ts";
import { SettingsLayout } from "@/components/settings-layout.tsx";
import { AddAgentPicker } from "@/components/shared/add-agent-picker.tsx";
import { AvatarEditor } from "@/components/shared/avatar-editor.tsx";
import { IndentElbow } from "@/components/shared/indent-elbow.tsx";
import { projectIconFallback } from "@/components/shared/project-icon.tsx";
import { RolePermissionsDialog } from "@/components/shared/role-permissions-table.tsx";
import { displayNameOf, UserChip } from "@/components/shared/user-chip.tsx";
import { UserOption } from "@/components/shared/user-picker.tsx";
import { useComposedInput, VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { labelColorFor, PRESET_COLORS } from "@/lib/labels.ts";
import { cappedRole } from "@/lib/roles.ts";
import { useProjectRefs } from "@/lib/use-project-refs.ts";
import { MacrosSection } from "@/pages/macros-settings.tsx";

/** Exported so a test can hold the picker to the schema's own list. */
export const ROLES: readonly MemberRole[] = MEMBER_ROLES;

export { PRESET_COLORS };

function Group({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <GroupHeading asChild>
          <h2>{title}</h2>
        </GroupHeading>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Everything under /projects/$slug/settings, one category per route (T-557). */
export function ProjectSettingsLayout() {
  const slug = useSettingsSlug();
  const categories = useMemo(() => projectSettings(slug), [slug]);
  return (
    <SettingsLayout label="Project settings" categories={categories}>
      <Outlet />
    </SettingsLayout>
  );
}

function useSettingsSlug(): string {
  return useParams({ from: "/authed/projects/$slug" }).slug;
}

export function ProjectGeneralSettingsPage() {
  const slug = useSettingsSlug();
  return (
    <div className="space-y-8">
      <h1 className="font-heading text-title font-semibold">General</h1>
      <ProjectSection slug={slug} />
      <SlugSection slug={slug} />
    </div>
  );
}

export function ProjectMembersSettingsPage() {
  const slug = useSettingsSlug();
  return (
    <div className="space-y-8">
      <MembersSection slug={slug} />
      <AccessDenialsSection slug={slug} />
    </div>
  );
}

export function ProjectStatusesSettingsPage() {
  return <StatusesSection slug={useSettingsSlug()} />;
}

export function ProjectLabelsSettingsPage() {
  return <LabelsSection slug={useSettingsSlug()} />;
}

export function ProjectMacrosSettingsPage() {
  return <MacrosSection slug={useSettingsSlug()} />;
}

export function ProjectReferencesSettingsPage() {
  return <ReferencesSection slug={useSettingsSlug()} />;
}

export function SlugSection({ slug }: { slug: string }) {
  const project = useSuspenseQuery(projectQuery(slug));
  const mayRename = useCan(slug, "project.update");
  const [draft, setDraft] = useState(slug);
  const [reclaiming, setReclaiming] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const target = draft.trim();
  const dirty = target !== "" && target !== project.data.slug;
  const formerSlugs = project.data.former_slugs ?? [];
  const markClean = useDirtySource(() => dirty);
  const slugInput = useComposedInput(
    draft,
    (next) => {
      setDraft(next);
      setReclaiming(null);
    },
    (raw) => raw.trim().toLowerCase(),
  );

  const rename = useMutation({
    mutationFn: (vars: { slug: string; target: string; reclaim: boolean }) =>
      api.updateProject(vars.slug, {
        slug: vars.target,
        ...(vars.reclaim ? { reclaim: true } : {}),
      }),
    onSuccess: (updated, vars) => {
      setReclaiming(null);
      // Every cache key in the app is keyed by slug; none of them are
      // reachable under the new one, so drop the lot rather than remap.
      queryClient.invalidateQueries();
      // The rename is on the project the write named, but the page may have
      // been left for another one while the write was paused — yanking the
      // reader back to `p`'s settings would turn a finished rename into a
      // navigation bug, so only follow when still standing on it.
      if (vars.slug === slug) {
        // The draft still differs from the slug this page was opened under,
        // and the guard would ask before the redirect could land.
        markClean();
        navigate({
          to: "/projects/$slug/settings",
          params: { slug: updated.slug },
          replace: true,
        });
      }
      toast.success(`Renamed to ${updated.slug}`);
    },
    onError: (error, vars) => {
      if ((error as TodouError).code === "slug_reserved") {
        setReclaiming(vars.target);
        return;
      }
      setReclaiming(null);
      toastFailure(`Couldn't rename to ${vars.target}`, error);
    },
  });

  const alsoReachable = formerSlugs.length > 0 && (
    <p className="text-ui text-muted-foreground">
      Also reachable as{" "}
      {formerSlugs.map((former, i) => (
        <span key={former}>
          {i > 0 && ", "}
          <InlineCode>{former}</InlineCode>
        </span>
      ))}
      .
    </p>
  );

  if (!mayRename) {
    return (
      <Group title="Slug">
        <p>
          <InlineCode>{project.data.slug}</InlineCode>
        </p>
        {alsoReachable}
      </Group>
    );
  }

  return (
    <Group title="Slug">
      <p className="max-w-xl text-ui text-pretty text-muted-foreground">
        Renaming keeps the old slug working — it redirects here until some other
        project takes it over.
      </p>
      <form
        className="grid max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) rename.mutate({ slug, target, reclaim: false });
        }}
      >
        <div className="flex items-center gap-2">
          <Input
            {...slugInput}
            {...VERBATIM_FIELD}
            autoCapitalize="none"
            aria-label="Slug"
            aria-describedby="project-slug-rules"
            className="min-w-0 flex-1 font-mono"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!dirty || rename.isPending}
          >
            {rename.isPending ? "Renaming…" : "Rename"}
          </Button>
        </div>
        <FieldDescription id="project-slug-rules">
          Lowercase letters, digits and dashes.
        </FieldDescription>
      </form>
      {alsoReachable}
      <ConfirmDialog
        open={reclaiming !== null}
        onOpenChange={(open) => {
          if (!open) setReclaiming(null);
        }}
        title={`Take over ${reclaiming ?? ""}?`}
        description={
          <>
            <InlineCode>{reclaiming}</InlineCode> still redirects to the project
            that used it. Taking it over sends that project's existing links —
            including attachment URLs in its old comments — here instead.
          </>
        }
        confirmLabel="Take it over"
        destructive
        pending={rename.isPending}
        onConfirm={() => {
          if (reclaiming !== null) {
            rename.mutate({ slug, target: reclaiming, reclaim: true });
          }
        }}
      />
    </Group>
  );
}

/**
 * The project's icon, for whoever may change it.
 *
 * Mounted only when the viewer may edit — the caller's check, not one in
 * here, because the directory query behind the REF fallback would otherwise
 * be fetched for a reader who never gets to see the control.
 */
function ProjectIconEditor({ slug }: { slug: string }) {
  const project = useSuspenseQuery(projectQuery(slug));
  const refs = useProjectRefs([project.data]);
  const queryClient = useQueryClient();

  // Everything that draws an icon: this page, the project list and the home
  // cards, and the bot list's project chips.
  const invalidate = (slug: string) => {
    queryClient.invalidateQueries({ queryKey: ["project", slug] });
    queryClient.invalidateQueries({ queryKey: ["projects"] });
    queryClient.invalidateQueries({ queryKey: ["agent-memberships"] });
  };
  const upload = useMutation({
    mutationFn: (vars: { slug: string; file: File }) =>
      api.uploadProjectIcon(vars.slug, vars.file),
    onError: (error) => toastFailure("Couldn't upload the icon", error),
    onSettled: (_data, _error, vars) => invalidate(vars.slug),
  });
  const remove = useMutation({
    mutationFn: (vars: { slug: string }) => api.deleteProjectIcon(vars.slug),
    onError: (error) => toastFailure("Couldn't remove the icon", error),
    onSettled: (_data, _error, vars) => invalidate(vars.slug),
  });

  const prefix = refs.get(slug)?.prefix ?? null;
  return (
    <AvatarEditor
      subject={{
        name: project.data.name,
        imageUrl: project.data.icon_url ?? null,
      }}
      shape="square"
      fallback={projectIconFallback({ slug, name: project.data.name, prefix })}
      onUpload={(file) => upload.mutate({ slug, file })}
      onRemove={() => remove.mutateAsync({ slug })}
      removeTitle={`Remove ${project.data.name}'s icon?`}
      pending={upload.isPending || remove.isPending}
    />
  );
}

export function ProjectSection({ slug }: { slug: string }) {
  const project = useSuspenseQuery(projectQuery(slug));
  const mayUpdate = useCan(slug, "project.update");
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const current = project.data;
  // null = untouched field; the control shows the live value until edited.
  const name = nameDraft ?? current.name;
  const description = descriptionDraft ?? current.description;

  const changes: ProjectUpdateInput = {};
  if (nameDraft !== null && nameDraft.trim() !== current.name) {
    changes.name = nameDraft.trim();
  }
  if (
    descriptionDraft !== null &&
    descriptionDraft.trim() !== current.description
  ) {
    changes.description = descriptionDraft.trim();
  }
  const edited = Object.keys(changes).length > 0;
  const dirty = edited && name.trim() !== "";
  useDirtySource(() => edited);

  const save = useMutation({
    mutationFn: (vars: { slug: string; changes: ProjectUpdateInput }) =>
      api.updateProject(vars.slug, vars.changes),
    onSuccess: (_data, vars) => {
      setNameDraft(null);
      setDescriptionDraft(null);
      queryClient.invalidateQueries({
        queryKey: ["project", vars.slug],
      });
      // The name rides along in the header, the switcher and the project list.
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      toast.success("Project updated");
    },
    onError: (error) => toastFailure("Couldn't update the project", error),
  });

  if (!mayUpdate) {
    return (
      <dl className="grid max-w-xl gap-5">
        <div className="grid gap-2">
          <dt className="text-ui leading-none font-medium">Name</dt>
          <dd className="text-ui">{current.name}</dd>
        </div>
        {current.description && (
          <div className="grid gap-2">
            <dt className="text-ui leading-none font-medium">Description</dt>
            <dd className="text-ui whitespace-pre-wrap">
              {current.description}
            </dd>
          </div>
        )}
      </dl>
    );
  }

  return (
    <>
      <ProjectIconEditor slug={slug} />
      <form
        className="grid max-w-xl gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) save.mutate({ slug, changes });
        }}
      >
        <div className="grid gap-2">
          <Label htmlFor="project-settings-name">Name</Label>
          <Input
            id="project-settings-name"
            value={name}
            onChange={(e) => setNameDraft(e.target.value)}
            placeholder="My potato field"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="project-settings-description">Description</Label>
          <Textarea
            id="project-settings-description"
            value={description}
            onChange={(e) => setDescriptionDraft(e.target.value)}
            placeholder="Optional"
          />
        </div>
        <div>
          <Button type="submit" disabled={!dirty || save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
      <Group title="Issues">
        <RequireTitleRow slug={slug} />
      </Group>
    </>
  );
}

/**
 * Saved on toggle, apart from the form above and its Save button (T-785):
 * orz keeps a Switch out of a form that has one.
 */
function RequireTitleRow({ slug }: { slug: string }) {
  const project = useSuspenseQuery(projectQuery(slug));
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (vars: { slug: string; require: boolean }) =>
      api.updateProject(vars.slug, { require_title: vars.require }),
    onSuccess: (_data, vars) =>
      queryClient.invalidateQueries({ queryKey: ["project", vars.slug] }),
    onError: (error, vars) =>
      toastFailure(
        `Couldn't turn ${vars.require ? "on" : "off"} Require a title`,
        error,
      ),
  });
  const checked = toggle.isPending
    ? toggle.variables.require
    : project.data.require_title === true;
  return (
    <div className="flex max-w-xl items-center justify-between gap-4">
      <Label htmlFor="project-settings-require-title">Require a title</Label>
      <Switch
        id="project-settings-require-title"
        checked={checked}
        disabled={toggle.isPending}
        onCheckedChange={(require) => toggle.mutate({ slug, require })}
      />
    </div>
  );
}

export function ReferencesSection({ slug }: { slug: string }) {
  const config = useSuspenseQuery(referenceConfigQuery(slug));
  const mayManage = useCan(slug, "reference.manage");
  const [prefixDraft, setPrefixDraft] = useState<string | null>(null);
  const [linkPrefix, setLinkPrefix] = useState("");
  const [linkTemplate, setLinkTemplate] = useState("");
  const queryClient = useQueryClient();
  const invalidate = (slug: string) =>
    queryClient.invalidateQueries({ queryKey: ["reference-config", slug] });
  const current = config.data.format.prefix;
  // null = untouched form; the input shows the live value until edited.
  const draft = prefixDraft ?? current ?? "";
  const dirty = prefixDraft !== null && (prefixDraft || null) !== current;
  useDirtySource(() => dirty || linkPrefix !== "" || linkTemplate !== "");

  const prefixInput = useComposedInput(draft, setPrefixDraft, (raw) =>
    raw.toUpperCase().trim(),
  );
  const linkPrefixInput = useComposedInput(linkPrefix, setLinkPrefix, (raw) =>
    raw.trim(),
  );
  const linkTemplateInput = useComposedInput(
    linkTemplate,
    setLinkTemplate,
    (raw) => raw.trim(),
  );

  const setFormat = useMutation({
    mutationFn: (vars: { slug: string; prefix: string | null }) =>
      api.setReferenceFormat(vars.slug, { prefix: vars.prefix }),
    onSuccess: (_data, vars) => {
      setPrefixDraft(null);
      invalidate(vars.slug);
      toast.success("Reference format updated");
    },
    onError: (error) =>
      toastFailure("Couldn't change the reference format", error),
  });
  const addAutolink = useMutation({
    mutationFn: (vars: { slug: string; prefix: string; urlTemplate: string }) =>
      api.createAutolink(vars.slug, {
        prefix: vars.prefix,
        url_template: vars.urlTemplate,
      }),
    onSuccess: (_data, vars) => {
      setLinkPrefix("");
      setLinkTemplate("");
      invalidate(vars.slug);
    },
    onError: (error, vars) =>
      toastFailure(`Couldn't add the autolink ${vars.prefix}`, error),
  });
  const restoreAutolink = useMutation({
    mutationFn: (vars: { slug: string; prefix: string; urlTemplate: string }) =>
      api.createAutolink(vars.slug, {
        prefix: vars.prefix,
        url_template: vars.urlTemplate,
      }),
    onSuccess: (_data, vars) => invalidate(vars.slug),
    onError: (error, vars) =>
      toastFailure(`Couldn't restore the autolink ${vars.prefix}`, error),
  });
  const removeAutolink = useMutation({
    mutationFn: (vars: { slug: string; rule: Autolink }) =>
      api.deleteAutolink(vars.slug, vars.rule.id),
    onSuccess: (_data, vars) => {
      invalidate(vars.slug);
      toast(`Autolink ${vars.rule.prefix} removed`, {
        action: {
          label: "Undo",
          onClick: () =>
            restoreAutolink.mutate({
              slug: vars.slug,
              prefix: vars.rule.prefix,
              urlTemplate: vars.rule.url_template,
            }),
        },
      });
    },
    onError: (error, vars) =>
      toastFailure(`Couldn't remove the autolink ${vars.rule.prefix}`, error),
  });

  const autolinks = config.data.autolinks;

  return (
    <div className="space-y-8">
      <h1 className="font-heading text-title font-semibold">References</h1>
      <Group title="Issue reference format">
        {mayManage ? (
          <form
            className="grid max-w-md gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (dirty) {
                setFormat.mutate({ slug, prefix: draft.trim() || null });
              }
            }}
          >
            <div className="flex items-center gap-3">
              <Input
                {...prefixInput}
                {...VERBATIM_FIELD}
                autoCapitalize="characters"
                placeholder="#"
                aria-label="Issue reference format"
                aria-describedby="ref-format-rules"
                className="w-32 font-mono"
              />
              <span
                className="font-mono text-ui text-muted-foreground"
                data-testid="ref-format-preview"
              >
                {formatRef(draft.trim() || null, 76)}
              </span>
              <Button type="submit" disabled={!dirty || setFormat.isPending}>
                {setFormat.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
            <FieldDescription id="ref-format-rules">
              Capital letters, digits and _, up to 20; empty uses #.
            </FieldDescription>
          </form>
        ) : (
          <p className="font-mono" data-testid="ref-format-preview">
            {formatRef(current, 76)}
          </p>
        )}
      </Group>
      <Group title="Autolinks">
        {autolinks.length === 0 ? (
          <EmptyState
            icon={HashIcon}
            title="No autolinks yet"
            orientation="horizontal"
          />
        ) : (
          <List variant="collection" framed className="max-w-2xl">
            <ul>
              {autolinks.map((rule) => (
                <ListItem key={rule.id} asChild>
                  <li className="flex min-h-row items-center gap-3 py-1 pr-1 pl-2.5 touch:has-[button]:min-h-touch">
                    <span className="min-w-16 shrink-0 font-mono">
                      {rule.prefix}
                    </span>
                    <span className="min-w-0 flex-1 font-mono text-ui-sm break-all text-muted-foreground">
                      {rule.url_template}
                    </span>
                    {mayManage && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove autolink ${rule.prefix}`}
                        disabled={removeAutolink.isPending}
                        onClick={() => removeAutolink.mutate({ slug, rule })}
                      >
                        <Trash2Icon />
                      </Button>
                    )}
                  </li>
                </ListItem>
              ))}
            </ul>
          </List>
        )}
        {mayManage && (
          <form
            // Labels, fields and the rule under the template each take a row
            // of the grid on a wide screen, so Add lines up with the fields.
            className="grid max-w-2xl gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_auto] sm:gap-x-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (linkPrefix && linkTemplate)
                addAutolink.mutate({
                  slug,
                  prefix: linkPrefix,
                  urlTemplate: linkTemplate,
                });
            }}
          >
            <Label
              htmlFor="autolink-prefix"
              className="sm:col-start-1 sm:row-start-1"
            >
              Prefix
            </Label>
            <Input
              id="autolink-prefix"
              {...linkPrefixInput}
              {...VERBATIM_FIELD}
              autoCapitalize="none"
              placeholder="#"
              className="font-mono sm:col-start-1 sm:row-start-2"
            />
            <Label
              htmlFor="autolink-template"
              className="mt-3 sm:col-start-2 sm:row-start-1 sm:mt-0"
            >
              URL template
            </Label>
            <Input
              id="autolink-template"
              {...linkTemplateInput}
              {...VERBATIM_FIELD}
              autoCapitalize="none"
              placeholder="https://tracker.example/issues/<num>"
              aria-describedby="autolink-template-rules"
              className="font-mono sm:col-start-2 sm:row-start-2"
            />
            <FieldDescription
              id="autolink-template-rules"
              className="sm:col-start-2 sm:row-start-3"
            >
              Put {"<num>"} where the number after the prefix goes.
            </FieldDescription>
            <Button
              type="submit"
              variant="outline"
              className="justify-self-start sm:col-start-3 sm:row-start-2"
              disabled={!linkPrefix || !linkTemplate || addAutolink.isPending}
            >
              <PlusIcon /> Add
            </Button>
          </form>
        )}
      </Group>
    </div>
  );
}

const ORPHAN_NOTE =
  "They rejoin the list above by themselves once their owner is a member again.";

/**
 * One owner and the machines of theirs that are in this project. `owner` is
 * their membership row where they have one; an owner who holds no row still
 * heads a group, because their machines have to be filed under somebody.
 */
type Group = {
  key: number;
  owner: Member | null;
  ownerRef: Member["user"]["owner"] | Member["user"];
  machines: Member[];
};

type RemoveVars = { slug: string; member: Member };

/**
 * Members as an indented tree: a human, then the machines they own here
 * beneath them (T-340). The grouping is computed here rather than served,
 * because `listMembers` already carries every fact it needs — who owns each
 * machine, and what its owner's role here is.
 */
export function MembersSection({ slug }: { slug: string }) {
  const members = useSuspenseQuery(membersQuery(slug));
  const agents = useSuspenseQuery(agentsQuery);
  const me = useSuspenseQuery(meQuery);
  // Only the removal dialog names the project; the page shell has it cached.
  const project = useQuery(projectQuery(slug));
  const queryClient = useQueryClient();
  const [addingPerson, setAddingPerson] = useState(false);
  // A person whose machines here would leave with them: asked before.
  const [confirming, setConfirming] = useState<{
    member: Member;
    machines: Member[];
  } | null>(null);
  const invalidate = (slug: string) =>
    queryClient.invalidateQueries({ queryKey: ["members", slug] });

  const setRole = useMutation({
    mutationFn: (vars: { slug: string; userId: number; role: MemberRole }) =>
      api.setMember(vars.slug, vars.userId, vars.role),
    onSuccess: (_data, vars) => invalidate(vars.slug),
    onError: (error) => toastFailure("Couldn't change the role", error),
  });
  // Back as they were, by login: once out of here they may be an account I
  // cannot see, which an id does not add. My own agent goes back by id,
  // because adding by login takes an admin and removing it did not.
  const restore = useMutation({
    mutationFn: (vars: RemoveVars) =>
      vars.member.user.owner?.id === me.data.id
        ? api.setMember(vars.slug, vars.member.user.id, vars.member.role)
        : api
            .addMember(vars.slug, {
              login: vars.member.user.login,
              role: vars.member.role,
            })
            .then(() => undefined),
    onSuccess: (_data, vars) => invalidate(vars.slug),
    onError: (error, vars) =>
      toastFailure(
        `Couldn't add ${displayNameOf(vars.member.user)} back`,
        error,
      ),
  });
  const remove = useMutation({
    mutationFn: (vars: RemoveVars & { undoable: boolean }) =>
      api.removeMember(vars.slug, vars.member.user.id),
    onSuccess: (_data, vars) => {
      setConfirming(null);
      invalidate(vars.slug);
      if (!vars.undoable) return;
      toast(`Removed ${displayNameOf(vars.member.user)}`, {
        action: {
          label: "Undo",
          onClick: () =>
            restore.mutate({ slug: vars.slug, member: vars.member }),
        },
      });
    },
    onError: (error, vars) =>
      toastFailure(`Couldn't remove ${displayNameOf(vars.member.user)}`, error),
  });
  const addPerson = useMutation({
    mutationFn: (vars: { slug: string; login: string; role: MemberRole }) =>
      api.addMember(vars.slug, { login: vars.login, role: vars.role }),
    onSuccess: (_data, vars) => {
      setAddingPerson(false);
      invalidate(vars.slug);
    },
  });

  const rows = members.data;
  // The same rule `projectRoleOf` applies server-side: an instance admin is
  // an admin here while holding no membership row, so reading my role off the
  // table alone would show them the page a stranger gets.
  const myRole: MemberRole | null = me.data.is_instance_admin
    ? "admin"
    : (rows.find((m) => m.user.id === me.data.id)?.role ?? null);
  const iAmAdmin = myRole === "admin";

  const { groups, orphans } = groupByOwner(rows);
  const memberIds = new Set(rows.map((m) => m.user.id));
  // A reporter who adds their agent as a writer would only meet the ceiling
  // as a 409; offer what they may actually grant instead.
  const addAgentRole = cappedRole("writer", myRole);

  const rowProps: RowProps = {
    me: me.data,
    iAmAdmin,
    onRole: (member, role) =>
      setRole.mutate({ slug, userId: member.user.id, role }),
    onRemove: (member, machines) => {
      if (machines.length > 0) setConfirming({ member, machines });
      else remove.mutate({ slug, member, undoable: true });
    },
  };

  return (
    <section className="space-y-3">
      <h1 className="font-heading text-title font-semibold">Members</h1>
      <MemberList groups={groups} {...rowProps} />
      <div className="flex max-w-3xl flex-wrap items-center gap-2">
        <AddAgentPicker
          agents={agents.data}
          memberIds={memberIds}
          busy={setRole.isPending || addAgentRole === null}
          onAdd={(agent) => {
            // Null means no role of my own to hand down; the picker is not
            // offered a write it cannot make.
            if (addAgentRole === null) return;
            setRole.mutate({ slug, userId: agent.id, role: addAgentRole });
          }}
        />
        {iAmAdmin && !addingPerson && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setAddingPerson(true)}
          >
            <PlusIcon /> Add person
          </Button>
        )}
        <span className="ml-auto">
          <RolePermissionsDialog />
        </span>
      </div>
      {iAmAdmin && addingPerson && (
        <AddPersonForm
          busy={addPerson.isPending}
          error={addPerson.error?.message ?? null}
          onEdit={() => addPerson.reset()}
          onCancel={() => {
            addPerson.reset();
            setAddingPerson(false);
          }}
          onAdd={(login, role) => addPerson.mutate({ slug, login, role })}
        />
      )}
      {orphans.length > 0 && (
        <div className="space-y-3 pt-5">
          <GroupHeading asChild>
            <h2>Owner is not a member here</h2>
          </GroupHeading>
          <p className="max-w-xl text-ui text-muted-foreground">
            {ORPHAN_NOTE}
          </p>
          <MemberList groups={orphans} {...rowProps} />
        </div>
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={
          confirming
            ? `Remove ${displayNameOf(confirming.member.user)} from ${project.data?.name ?? slug}?`
            : ""
        }
        description={
          confirming &&
          `Their agents here leave with them: ${confirming.machines
            .map((m) => displayNameOf(m.user))
            .join(", ")}.`
        }
        confirmLabel="Remove"
        destructive
        pending={remove.isPending}
        onConfirm={() => {
          if (confirming) {
            remove.mutate({ slug, member: confirming.member, undoable: false });
          }
        }}
      />
    </section>
  );
}

/**
 * Machines filed under their owner, and the ones whose owner has no role here
 * split off. The split is `owner_role`, not "is the owner in the list": an
 * instance admin owns machines in projects they hold no row in, and those are
 * ordinary rows with an ordinary ceiling.
 *
 * A missing `owner_role` — a server from before the field — stays in the main
 * list rather than being called an orphan, and reads as an unknown ceiling,
 * which `roleControl` renders read-only.
 */
function groupByOwner(rows: Member[]): { groups: Group[]; orphans: Group[] } {
  // Only known machines join an owner's group. Future kinds retain a normal
  // membership row without being classified as a person or an agent.
  const standalone = new Map<number, Member>();
  for (const row of rows) {
    if (enumValue(row.user.kind, "user kind") !== "machine") {
      standalone.set(row.user.id, row);
    }
  }
  const byOwner = new Map<number, Group>();
  const orphanOwners = new Set<number>();
  for (const row of rows) {
    const owner = row.user.owner;
    if (row.user.kind !== "machine" || owner === null) continue;
    let group = byOwner.get(owner.id);
    if (!group) {
      group = {
        key: owner.id,
        owner: standalone.get(owner.id) ?? null,
        ownerRef: standalone.get(owner.id)?.user ?? owner,
        machines: [],
      };
      byOwner.set(owner.id, group);
    }
    group.machines.push(row);
    if (row.owner_role === null) orphanOwners.add(owner.id);
  }
  for (const [id, row] of standalone) {
    if (!byOwner.has(id)) {
      byOwner.set(id, {
        key: id,
        owner: row,
        ownerRef: row.user,
        machines: [],
      });
    }
  }

  const byName = (a: Group, b: Group) =>
    nameOf(a.ownerRef).localeCompare(nameOf(b.ownerRef));
  const all = [...byOwner.values()];
  for (const group of all) {
    group.machines.sort((a, b) =>
      displayNameOf(a.user).localeCompare(displayNameOf(b.user)),
    );
  }
  return {
    groups: all.filter((g) => !orphanOwners.has(g.key)).sort(byName),
    orphans: all.filter((g) => orphanOwners.has(g.key)).sort(byName),
  };
}

/** An owner reference carries no display name; its login has to stand in. */
const nameOf = (ref: Group["ownerRef"]): string =>
  ref === null ? "" : displayNameOf(ref);

/** What every row in either list needs, carried as one bundle. */
type RowProps = {
  me: { id: number };
  iAmAdmin: boolean;
  onRole: (member: Member, role: MemberRole) => void;
  /** `machines` are the member's own rows here, which leave with them. */
  onRemove: (member: Member, machines: Member[]) => void;
};

function MemberList({ groups, ...rowProps }: RowProps & { groups: Group[] }) {
  return (
    <List variant="collection" framed className="@container max-w-3xl">
      <ul>
        {groups.map((group) => (
          <GroupRows key={group.key} group={group} {...rowProps} />
        ))}
      </ul>
    </List>
  );
}

function GroupRows({ group, ...rowProps }: RowProps & { group: Group }) {
  const owner = group.owner;
  return (
    <>
      {owner === null ? (
        <OwnerHeaderRow group={group} />
      ) : (
        <MemberRow member={owner} machines={group.machines} {...rowProps} />
      )}
      {group.machines.map((machine) => (
        <MemberRow
          key={machine.user.id}
          member={machine}
          machines={[]}
          indented
          {...rowProps}
        />
      ))}
    </>
  );
}

/**
 * Who the row is on the left; on the right its role and remove button, which
 * drop under the name when the list is narrower than 28rem, lined up with
 * the name rather than the row's edge.
 */
function MemberRowFrame({
  indented = false,
  who,
  controls,
}: {
  indented?: boolean;
  who: ReactNode;
  controls: ReactNode;
}) {
  return (
    <ListItem asChild>
      <li
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 pr-1.5 pl-2.5",
          indented && "pl-8",
        )}
      >
        <span className="flex min-h-7 min-w-0 flex-1 basis-full items-center gap-2 @md:basis-0">
          {indented && <IndentElbow />}
          {who}
        </span>
        <span
          className={cn("flex items-center gap-1", indented && "pl-5 @md:pl-0")}
        >
          {controls}
        </span>
      </li>
    </ListItem>
  );
}

/**
 * An owner with no membership row of their own. Display only: giving it the
 * member row's template would put a role control and a remove button on a
 * membership that does not exist.
 */
function OwnerHeaderRow({ group }: { group: Group }) {
  const ref = group.ownerRef;
  const login = ref === null ? "?" : ref.login;
  const orphaned = group.machines.some((m) => m.owner_role === null);
  return (
    <MemberRowFrame
      who={
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{login}</span>
          <Badge intent="warning">not a member of this project</Badge>
        </span>
      }
      controls={
        <span className="w-28 text-muted-foreground">
          {orphaned ? "—" : "admin"}
        </span>
      }
    />
  );
}

function MemberRow({
  member,
  machines,
  indented = false,
  me,
  iAmAdmin,
  onRole,
  onRemove,
}: RowProps & { member: Member; machines: Member[]; indented?: boolean }) {
  const isSelf = member.user.id === me.id;
  const isMine =
    member.user.kind === "machine" && member.user.owner?.id === me.id;
  const mayWrite = isSelf ? false : iAmAdmin || isMine;
  const name = displayNameOf(member.user);

  return (
    <MemberRowFrame
      indented={indented}
      who={<UserChip user={member.user} showLogin />}
      controls={
        <>
          <RoleCell
            member={member}
            name={name}
            isSelf={isSelf}
            mayWrite={mayWrite}
            onPick={(role) => onRole(member, role)}
          />
          {mayWrite || isSelf ? (
            // Disabled on your own row, not absent: it is meaningful to the
            // person looking at it, it is simply not theirs to press.
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${name}`}
              disabled={isSelf}
              onClick={() => onRemove(member, machines)}
            >
              <Trash2Icon />
            </Button>
          ) : null}
        </>
      }
    />
  );
}

/**
 * Three states, deliberately told apart. A row you may write gets a live
 * select capped at the owner's role; your own row keeps the control disabled;
 * a row you hold no authority over becomes plain text,
 * because a greyed control there only invites "did I misclick?".
 */
function RoleCell({
  member,
  name,
  isSelf,
  mayWrite,
  onPick,
}: {
  member: Member;
  name: string;
  isSelf: boolean;
  mayWrite: boolean;
  onPick: (role: MemberRole) => void;
}) {
  const isMachine = member.user.kind === "machine";
  const ceiling = isMachine ? member.owner_role : undefined;
  const rank = roleRankOf(member.role);
  const ceilingRank = ceiling == null ? undefined : roleRankOf(ceiling);
  // Missing or future ceilings cannot authorize a machine role. A future
  // stored role is displayed as-is, but cannot be submitted by this client.
  const locked = rank === undefined || (isMachine && ceilingRank === undefined);

  if (locked) {
    return (
      <span className="w-28 text-muted-foreground">
        {member.role} <span className="opacity-70">(locked)</span>
      </span>
    );
  }
  if (!mayWrite && !isSelf) {
    return <span className="w-28">{member.role}</span>;
  }
  return (
    <RolePicker
      value={member.role}
      disabled={isSelf}
      onValueChange={onPick}
      ceiling={isSelf || ceiling == null ? undefined : ceiling}
      ceilingSuffix="— above the owner"
      aria-label={`Role of ${name}`}
    />
  );
}

/**
 * Add by exact login. No directory, no search box: a picker over every
 * account on the instance is a different thing to hand a project admin than
 * the ability to confirm one login they already knew.
 */
function AddPersonForm({
  busy,
  error,
  onAdd,
  onEdit,
  onCancel,
}: {
  busy: boolean;
  /** The server's refusal of the last Add. */
  error: string | null;
  onAdd: (login: string, role: MemberRole) => void;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<MemberRole>("reporter");
  // Who the login names, shown before Add (T-677): this is the one user
  // picker whose result is otherwise invisible until it has been written.
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(login), 250);
    return () => clearTimeout(timer);
  }, [login]);
  // An all-digit ref reads as a user id, never a login (T-637).
  const lookable = Login.safeParse(settled).success && !/^\d+$/.test(settled);
  // A 404 says nothing: an account that shares no project with you reads as
  // missing here, and Add still finds it.
  const found = useQuery({
    ...userQuery(settled),
    enabled: lookable,
    retry: false,
  });
  const current = lookable && settled === login;
  const loginInput = useComposedInput(
    login,
    (next) => {
      setLogin(next);
      onEdit();
    },
    (raw) => raw.trim().toLowerCase(),
  );

  return (
    // A box set in the settings pane's flow is orz's frame (T-883).
    <Frame inset asChild>
      <form
        className="grid max-w-xl gap-2 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (login.trim()) onAdd(login.trim(), role);
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">@</span>
          <Input
            {...loginInput}
            {...VERBATIM_FIELD}
            autoCapitalize="none"
            placeholder="their exact login"
            aria-label="login to add"
            aria-invalid={error !== null}
            aria-describedby={error !== null ? "add-person-error" : undefined}
            className="w-56"
            autoFocus
          />
          <RolePicker
            value={role}
            onValueChange={setRole}
            aria-label="Role to add as"
          />
          <Button
            type="submit"
            size="sm"
            disabled={busy || login.trim() === ""}
          >
            {busy ? "Adding…" : "Add"}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </div>
        {current && found.data !== undefined && (
          <div
            aria-live="polite"
            // A picker row's height without its inset: the avatar starts on the
            // form's own left edge, under the `@`, not 8px in from it.
            className="flex min-h-7.5 w-fit max-w-full items-center gap-2 py-1 text-ui"
          >
            <UserOption user={found.data} />
          </div>
        )}
        {error !== null && (
          <FieldError id="add-person-error">{error}</FieldError>
        )}
      </form>
    </Frame>
  );
}

/**
 * Agents somebody told to stop asking for access here (T-280). Undone from
 * this page rather than from the agent's own settings, because the person who
 * clicked Decline may only be a reader — and this is where the people of a
 * project manage who reaches it.
 */
export function AccessDenialsSection({ slug }: { slug: string }) {
  const denials = useSuspenseQuery(accessDenialsQuery(slug));
  const queryClient = useQueryClient();

  const allow = useMutation({
    mutationFn: (vars: { slug: string; userId: number; name: string }) =>
      api.allowAccess(vars.slug, vars.userId),
    onSuccess: (_data, vars) =>
      queryClient.invalidateQueries({
        queryKey: ["access-denials", vars.slug],
      }),
    onError: (error, vars) =>
      toastFailure(`Couldn't allow ${vars.name} to ask again`, error),
  });

  if (denials.data.length === 0) return null;

  return (
    <Group title="Declined access requests">
      <List variant="collection" framed className="max-w-3xl">
        <ul>
          {denials.data.map((denial: AccessDenial) => (
            <ListItem key={denial.user.id} asChild>
              <li className="flex items-center gap-3 py-1.5 pr-1.5 pl-2.5">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <UserChip user={denial.user} showLogin />
                  <span className="flex flex-wrap items-center gap-x-1 text-ui-sm text-muted-foreground">
                    Declined by <UserChip user={denial.denied_by} /> ·{" "}
                    <Timestamp value={denial.created_at} />
                  </span>
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={allow.isPending}
                  aria-label={`allow ${displayNameOf(denial.user)} to ask again`}
                  onClick={() =>
                    allow.mutate({
                      slug,
                      userId: denial.user.id,
                      name: displayNameOf(denial.user),
                    })
                  }
                >
                  Allow again
                </Button>
              </li>
            </ListItem>
          ))}
        </ul>
      </List>
    </Group>
  );
}

/**
 * One list, a row per label; a row opens into its editor in place (T-713).
 * The open row's chip is the editor's preview, which is why the draft lives
 * here and not in the editor.
 */
export function LabelsSection({ slug }: { slug: string }) {
  const labels = useSuspenseQuery(labelsQuery(slug));
  const mayCreate = useCan(slug, "label.create");
  const mayUpdate = useCan(slug, "label.update");
  const mayDelete = useCan(slug, "label.delete");
  // A heavier read than the catalog; the list does not wait for it.
  const usage = useQuery({
    ...labelUsageQuery(slug),
    enabled: useNotRefused(slug, "label.usage"),
  });
  const usageById = new Map(usage.data?.map((u) => [u.id, u]));
  const [open, setOpen] = useState<number | "new" | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState("");
  // Until one is picked, a new label's colour follows its name, the way the
  // label picker's on-the-fly create colours it.
  const [colorPicked, setColorPicked] = useState(false);
  const [deleting, setDeleting] = useState<LabelEntity | null>(null);
  const queryClient = useQueryClient();
  const invalidate = (slug: string) =>
    queryClient.invalidateQueries({ queryKey: ["labels", slug] });

  const create = useMutation({
    mutationFn: (vars: { slug: string; input: LabelCreateInput }) =>
      api.createLabel(vars.slug, vars.input),
    onSuccess: (_data, vars) => {
      setOpen(null);
      invalidate(vars.slug);
    },
    onError: (error, vars) =>
      toastFailure(`Couldn't create the label ${vars.input.name}`, error),
  });
  const update = useMutation({
    mutationFn: (vars: {
      slug: string;
      id: number;
      name: string;
      input: LabelUpdateInput;
    }) => api.updateLabel(vars.slug, vars.id, vars.input),
    onSuccess: (_data, vars) => {
      setOpen(null);
      invalidate(vars.slug);
      // Issue rows and board cards embed label names and colours.
      queryClient.invalidateQueries({ queryKey: ["issues", vars.slug] });
    },
    onError: (error, vars) =>
      toastFailure(`Couldn't save the label ${vars.name}`, error),
  });
  const remove = useMutation({
    mutationFn: (vars: { slug: string; id: number; name: string }) =>
      api.deleteLabel(vars.slug, vars.id),
    onSuccess: (_data, vars) => {
      setDeleting(null);
      setOpen(null);
      invalidate(vars.slug);
      queryClient.invalidateQueries({ queryKey: ["issues", vars.slug] });
    },
    onError: (error, vars) =>
      toastFailure(`Couldn't delete the label ${vars.name}`, error),
  });

  function toggle(label: LabelEntity) {
    if (open === label.id) return setOpen(null);
    setName(label.name);
    setColor(label.color);
    setOpen(label.id);
  }
  function startNew() {
    setName("");
    setColor(labelColorFor(""));
    setColorPicked(false);
    setOpen("new");
  }

  const trimmed = name.trim();
  const editing =
    open === null
      ? undefined
      : open === "new"
        ? null
        : labels.data.find((l) => l.id === open);
  const edited =
    editing === null
      ? trimmed !== "" || colorPicked
      : editing !== undefined &&
        (trimmed !== editing.name || color !== editing.color);
  useDirtySource(() => edited);
  const deletingUses = deleting ? usageById.get(deleting.id)?.issues : 0;

  return (
    <section className="space-y-4">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h1 className="font-heading text-title font-semibold">Labels</h1>
        {mayCreate && open !== "new" && (
          <Button variant="outline" onClick={startNew}>
            <PlusIcon /> New label
          </Button>
        )}
      </div>
      {labels.data.length === 0 && open !== "new" ? (
        <EmptyState icon={TagIcon} title="No labels yet" />
      ) : (
        <List variant="collection" framed className="@container">
          <ul>
            {open === "new" && (
              <ListItem asChild>
                <li className="bg-muted/45">
                  <div className="flex min-h-row items-center py-1 pr-1.5 pl-3">
                    {trimmed ? (
                      <LabelChip label={{ id: 0, name: trimmed, color }} />
                    ) : (
                      <span className="text-muted-foreground">New label</span>
                    )}
                  </div>
                  <LabelEditor
                    name={name}
                    color={color}
                    onName={(next) => {
                      setName(next);
                      if (!colorPicked) setColor(labelColorFor(next.trim()));
                    }}
                    onColor={(next) => {
                      setColor(next);
                      setColorPicked(true);
                    }}
                    submitLabel="Create"
                    canSubmit={trimmed !== ""}
                    pending={create.isPending}
                    onCancel={() => setOpen(null)}
                    onSubmit={() =>
                      create.mutate({ slug, input: { name: trimmed, color } })
                    }
                  />
                </li>
              </ListItem>
            )}
            {labels.data.map((label) => {
              const isOpen = mayUpdate && open === label.id;
              const uses = usageById.get(label.id);
              const renamed = trimmed !== label.name;
              const recolored = color !== label.color;
              const count = uses && (
                <Link
                  to="/projects/$slug"
                  params={{ slug }}
                  search={{ label: String(label.id) }}
                  className="text-ui whitespace-nowrap text-muted-foreground tabular-nums underline-offset-3 hover:text-foreground hover:underline"
                >
                  {uses.open_issues} open
                </Link>
              );
              return (
                <ListItem key={label.id} asChild>
                  <li className={cn(isOpen && "bg-muted/45")}>
                    {mayUpdate ? (
                      <div
                        className={cn(
                          "flex min-h-row items-center gap-3 py-1 pr-1.5 pl-3",
                          !isOpen && "hover:bg-muted/60",
                        )}
                      >
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          aria-label={`edit label ${label.name}`}
                          className="flex min-w-0 flex-1 cursor-pointer items-center self-stretch rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                          onClick={() => toggle(label)}
                        >
                          <LabelChip
                            label={
                              isOpen && trimmed
                                ? { id: label.id, name: trimmed, color }
                                : label
                            }
                          />
                        </button>
                        {count}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          tabIndex={-1}
                          aria-hidden
                          onClick={() => toggle(label)}
                        >
                          <ChevronDownIcon
                            className={cn(
                              "text-muted-foreground transition-transform",
                              isOpen && "rotate-180",
                            )}
                          />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex min-h-row items-center gap-3 py-1 pr-3 pl-3">
                        <span className="flex min-w-0 flex-1 items-center">
                          <LabelChip label={label} />
                        </span>
                        {count}
                      </div>
                    )}
                    {isOpen && (
                      <LabelEditor
                        name={name}
                        color={color}
                        onName={setName}
                        onColor={setColor}
                        submitLabel="Save"
                        canSubmit={trimmed !== "" && (renamed || recolored)}
                        pending={update.isPending}
                        onCancel={() => setOpen(null)}
                        onDelete={
                          mayDelete ? () => setDeleting(label) : undefined
                        }
                        onSubmit={() =>
                          update.mutate({
                            slug,
                            id: label.id,
                            name: label.name,
                            input: {
                              ...(renamed && { name: trimmed }),
                              ...(recolored && { color }),
                            },
                          })
                        }
                      />
                    )}
                  </li>
                </ListItem>
              );
            })}
          </ul>
        </List>
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setDeleting(null);
        }}
        title="Delete this label?"
        description={
          deleting && (
            <>
              <LabelChip label={deleting} />{" "}
              {deletingUses === 0
                ? "No issue carries it."
                : deletingUses === undefined
                  ? "It comes off every issue that carries it, and there is no undo."
                  : `It comes off ${deletingUses} ${deletingUses === 1 ? "issue" : "issues"} at once, and there is no undo.`}
            </>
          )
        }
        confirmLabel="Delete label"
        destructive
        pending={remove.isPending}
        onConfirm={() => {
          if (deleting) {
            remove.mutate({ slug, id: deleting.id, name: deleting.name });
          }
        }}
      />
    </section>
  );
}

function LabelEditor({
  name,
  color,
  onName,
  onColor,
  submitLabel,
  canSubmit,
  pending,
  onCancel,
  onDelete,
  onSubmit,
}: {
  name: string;
  color: string;
  onName: (name: string) => void;
  onColor: (color: string) => void;
  submitLabel: string;
  canSubmit: boolean;
  pending: boolean;
  onCancel: () => void;
  onDelete?: () => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="grid gap-4 px-3 pt-1 pb-3 @xl:grid-cols-[minmax(0,18rem)_auto] @xl:gap-x-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) onSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) onCancel();
      }}
    >
      <div className="grid gap-2">
        <Label htmlFor="label-editor-name">Name</Label>
        <Input
          id="label-editor-name"
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder="area:web"
          autoComplete="off"
          autoFocus
        />
      </div>
      <div className="grid content-start gap-2">
        <div className="text-ui leading-none font-medium">Color</div>
        <ColorPickerPopover
          value={color}
          onValueChange={onColor}
          format="hex"
          alpha={false}
          swatches={PRESET_COLORS}
          aria-label={`Color of ${name.trim() || "new label"}`}
        />
      </div>
      <div className="flex items-center gap-2 border-t pt-3 @xl:col-span-2">
        {onDelete && (
          <Button type="button" variant="destructive" onClick={onDelete}>
            <Trash2Icon /> Delete…
          </Button>
        )}
        <span className="flex-1" />
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSubmit || pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
