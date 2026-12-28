import { Avatar } from "@orz/ui/components/avatar";
import { Button } from "@orz/ui/components/button";
import { FieldDescription } from "@orz/ui/components/field";
import { Frame } from "@orz/ui/components/frame";
import { GroupHeading } from "@orz/ui/components/group-heading";
import { InfoPopover } from "@orz/ui/components/info-popover";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@orz/ui/components/radio-group";
import { Switch } from "@orz/ui/components/switch";
import { ThemeMenu } from "@orz/ui/components/theme-menu";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import {
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import type {
  BoardRefPlacement,
  Me,
  MeUpdateInput,
  ProjectIconFallback,
  RefPlacement,
  UserAvatarFallback,
} from "@todou/shared";
import { clsx } from "clsx";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import {
  prefsQuery,
  useBoxedRefLinks,
  useOpenExternalLinksInNewTab,
  usePatchPrefs,
  useProjectIconFallback,
  useRefPlacement,
  useShowRepeatedRefTitle,
  useTruncateRefTitle,
  useUserAvatarFallback,
} from "@/api/prefs.ts";
import { api, meQuery } from "@/api/queries.ts";
import { useBoardWidth } from "@/api/useBoardWidth.ts";
import {
  BoardColumnPreview,
  BoardPreview,
  BodyReferencesPreview,
  DetailPreview,
  ListPreview,
  ReferencePreview,
} from "@/components/appearance-previews.tsx";
import { FORM_WIDTH, SAMPLE_WIDTH } from "@/components/settings-layout.tsx";
import { AvatarEditor } from "@/components/shared/avatar-editor.tsx";
import {
  type FallbackGenerator,
  FallbackGlyph,
} from "@/components/shared/fallback-glyph.tsx";
import { PageHead } from "@/components/shared/page-head.tsx";
import { ProjectIcon } from "@/components/shared/project-icon.tsx";
import { UserAvatar } from "@/components/shared/user-chip.tsx";
import { BOARD_WIDTH_NAME, BOARD_WIDTHS } from "@/lib/board-width.ts";
import { toastFailure } from "@/lib/failure-toast.ts";
import { LOGIN_PATTERN } from "@/lib/login-pattern.ts";
import {
  setPlainTextEditor,
  usePlainTextEditor,
} from "@/lib/plain-text-editor.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/** The signed-in user's own profile. Agents are edited via /settings/agents. */
export function ProfileSettingsPage() {
  const me = useSuspenseQuery(meQuery);
  const queryClient = useQueryClient();
  const [displayName, setDisplayName] = useState(me.data.display_name);
  const [login, setLogin] = useState(me.data.login);

  // Profile fields are denormalized into every issue/timeline/member
  // payload — after a change, drop the whole cache rather than chase keys.
  const applyUpdate = (updated: Me) => {
    queryClient.setQueryData(["me"], updated);
    queryClient.invalidateQueries();
  };

  const refused = useRefusedSave({
    fields: ["display_name", "login"],
    about: { conflict: "login" },
  });
  const save = useMutation({
    mutationFn: (input: MeUpdateInput) => api.updateMe(input),
    onMutate: refused.sending,
    onSuccess: (updated) => {
      applyUpdate(updated);
      toast.success("Profile updated");
    },
    onError: (error, _input, sent) =>
      refused.refuse(sent, "Couldn't update your profile", error),
  });
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadMyAvatar(file),
    onSuccess: (updated) => {
      applyUpdate(updated);
      toast.success("Avatar updated");
    },
    onError: (error) => toastFailure("Couldn't upload the avatar", error),
  });
  const removeAvatar = useMutation({
    mutationFn: () => api.deleteMyAvatar(),
    onSuccess: (updated) => {
      applyUpdate(updated);
      toast.success("Avatar removed");
    },
    onError: (error) => toastFailure("Couldn't remove the avatar", error),
  });

  const patch: MeUpdateInput = {};
  if (displayName !== me.data.display_name) patch.display_name = displayName;
  if (login !== me.data.login) patch.login = login;
  const dirty = Object.keys(patch).length > 0;
  // Clean again once a save lands: the cache then holds what was typed.
  useDirtySource(() => dirty);

  return (
    <>
      <PageHead title="Profile" />
      <div className={clsx("space-y-6", FORM_WIDTH)}>
        <AvatarEditor
          subject={{
            name: me.data.display_name,
            imageUrl: me.data.avatar_url,
          }}
          onUpload={(file) => upload.mutate(file)}
          onRemove={() => removeAvatar.mutateAsync()}
          removeTitle="Remove your avatar?"
          pending={upload.isPending || removeAvatar.isPending}
        />

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) save.mutate(patch);
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="profile-display">Display name</Label>
            <Input
              id="profile-display"
              {...refused.control("display_name")}
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                refused.edited("display_name");
              }}
              maxLength={200}
              required
            />
            {refused.errorLine("display_name")}
          </div>
          <div className="space-y-2">
            <div className="todou-profile-settings-label-line flex items-center">
              <Label htmlFor="profile-login">Login</Label>
              <InfoPopover label="About login">
                Your old login stops working at once, and someone else can take
                it. Scripts and CLI commands that spell it out need updating.
              </InfoPopover>
            </div>
            <Input
              id="profile-login"
              {...refused.control("login", "profile-login-rule")}
              value={login}
              onChange={(e) => {
                setLogin(e.target.value);
                refused.edited("login");
              }}
              pattern={LOGIN_PATTERN}
              maxLength={64}
              required
            />
            <FieldDescription id="profile-login-rule">
              Lowercase letters, digits and dashes, not all digits.
            </FieldDescription>
            {refused.errorLine("login")}
          </div>
          {refused.failures}
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
            Save changes
          </Button>
        </form>
      </div>
    </>
  );
}

/** How issues, references and icons are drawn for this account (T-557). */
export function AppearanceSettingsPage() {
  return (
    <>
      <PageHead title="Appearance" />
      <div className={clsx("@container space-y-8", SAMPLE_WIDTH)}>
        <ThemeRow />
        <DisplaySection />
        <BoardSection />
        <BodyReferencesSection />
        <FallbackAvatarsSection />
        <ExternalContentSection />
        <TextEditorSection />
      </div>
    </>
  );
}

export function InboxSettingsPage() {
  return (
    <>
      <PageHead title="Inbox" />
      <div className={FORM_WIDTH}>
        <UnreadIndicatorsSection />
      </div>
    </>
  );
}

/**
 * The top bar's own menu, so a pick here and a pick there are one setting:
 * both write the theme store the provider holds.
 */
function ThemeRow() {
  return (
    <div className={PREVIEW_GRID}>
      <div className="todou-profile-settings-row flex items-center justify-between">
        <Label>Theme</Label>
        <ThemeMenu />
      </div>
    </div>
  );
}

function SettingsGroup({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="todou-settings-group todou-settings-group--area-account"
    >
      <GroupHeading asChild>
        <h2 id={id}>{title}</h2>
      </GroupHeading>
      {children}
    </section>
  );
}

/**
 * The weak-unread toggle (T-97). Server-side preference: the same value
 * drives the dot markers here and the weak-unread filter inside
 * GET /me/inbox, so every browser agrees.
 */
function UnreadIndicatorsSection() {
  const prefs = useQuery(prefsQuery);
  const patch = usePatchPrefs();
  const showWeak = prefs.data?.show_weak_unread ?? true;

  return (
    <SettingsGroup id="unread-indicators" title="Unread indicators">
      <ToggleRow
        id="weak-unread-toggle"
        label="Weak unread hints"
        info="Show a dot on issues whose only news is events — no new comments — and list them in the Inbox."
        checked={showWeak}
        disabled={prefs.isPending}
        onChange={(checked) => patch.mutate({ show_weak_unread: checked })}
      />
    </SettingsGroup>
  );
}

const FLAT_PLACEMENTS: ReadonlyArray<{ value: RefPlacement; label: string }> = [
  { value: "before", label: "Before title" },
  { value: "after", label: "After title" },
];

const BOARD_PLACEMENTS: ReadonlyArray<{
  value: BoardRefPlacement;
  label: string;
}> = [
  { value: "before", label: "Before title" },
  { value: "after", label: "After title, in the meta row" },
  { value: "own_line", label: "On its own line" },
];

/** Where the issue number sits relative to the title, per surface (T-157). */
function DisplaySection() {
  const prefs = useQuery(prefsQuery);
  const patch = usePatchPrefs();
  const pending = prefs.isPending;
  const list = useRefPlacement("list");
  const board = useRefPlacement("board");
  const detail = useRefPlacement("detail");
  const reference = useRefPlacement("reference");

  return (
    <SettingsGroup id="issue-number-placement" title="Issue number placement">
      <PreviewRow preview={<ListPreview />}>
        <ChoiceRow
          id="ref-placement-list"
          label="Issue lists & Inbox"
          value={list}
          options={FLAT_PLACEMENTS}
          disabled={pending}
          onChange={(value) => patch.mutate({ ref_placement_list: value })}
        />
      </PreviewRow>
      <PreviewRow preview={<BoardPreview />}>
        <ChoiceRow
          id="ref-placement-board"
          label="Board cards"
          value={board}
          options={BOARD_PLACEMENTS}
          disabled={pending}
          onChange={(value) => patch.mutate({ ref_placement_board: value })}
        />
      </PreviewRow>
      <PreviewRow preview={<DetailPreview />}>
        <ChoiceRow
          id="ref-placement-detail"
          label="Issue page title"
          value={detail}
          options={FLAT_PLACEMENTS}
          disabled={pending}
          onChange={(value) => patch.mutate({ ref_placement_detail: value })}
        />
      </PreviewRow>
      <PreviewRow preview={<ReferencePreview />}>
        <ChoiceRow
          id="ref-placement-reference"
          label="Issue references"
          value={reference}
          options={FLAT_PLACEMENTS}
          disabled={pending}
          onChange={(value) => patch.mutate({ ref_placement_reference: value })}
        />
      </PreviewRow>
    </SettingsGroup>
  );
}

const BOARD_WIDTH_OPTIONS = BOARD_WIDTHS.map((width) => ({
  value: width,
  label: BOARD_WIDTH_NAME[width],
}));

/**
 * How wide a board's columns stand (T-941). The width is this browser's, and
 * the board's ⋯ holds the same one.
 */
function BoardSection() {
  const signedIn = useQuery(meQuery).data !== undefined;
  const { width, setWidth } = useBoardWidth();

  return (
    <SettingsGroup id="board" title="Board">
      <PreviewRow preview={<BoardColumnPreview width={width} />}>
        <ChoiceRow
          id="board-column-width"
          label="Column width"
          value={width}
          options={BOARD_WIDTH_OPTIONS}
          disabled={!signedIn}
          onChange={setWidth}
        />
      </PreviewRow>
    </SettingsGroup>
  );
}

/** How a rich reference is drawn inside a description or a comment (T-371). */
function BodyReferencesSection() {
  const prefs = useQuery(prefsQuery);
  const patch = usePatchPrefs();
  const pending = prefs.isPending;
  const boxed = useBoxedRefLinks();
  const truncate = useTruncateRefTitle();
  const repeated = useShowRepeatedRefTitle();
  const newTab = useOpenExternalLinksInNewTab();

  return (
    <SettingsGroup id="references-in-text" title="References in text">
      <div className={PREVIEW_GRID}>
        {/* One sample answers all four switches, so it stays beside them
            while they scroll; first in the DOM so that, stacked, it leads. */}
        <div className="@2xl:sticky @2xl:top-6 @2xl:col-start-2 @2xl:row-start-1">
          <PreviewFrame>
            <BodyReferencesPreview />
          </PreviewFrame>
        </div>
        <div className="space-y-4 @2xl:col-start-1 @2xl:row-start-1">
          <ToggleRow
            id="boxed-ref-links"
            label="Bordered references"
            checked={boxed}
            disabled={pending}
            onChange={(checked) => patch.mutate({ boxed_ref_links: checked })}
          />
          <ToggleRow
            id="truncate-ref-title"
            label="Shorten long titles"
            checked={truncate}
            disabled={pending}
            onChange={(checked) =>
              patch.mutate({ truncate_ref_title: checked })
            }
          />
          <ToggleRow
            id="show-repeated-ref-title"
            label="Title on every mention"
            checked={repeated}
            disabled={pending}
            onChange={(checked) =>
              patch.mutate({ show_repeated_ref_title: checked })
            }
          />
          <ToggleRow
            id="open-external-links-in-new-tab"
            label="Open external links in a new tab"
            checked={newTab}
            disabled={pending}
            onChange={(checked) =>
              patch.mutate({ open_external_links_in_new_tab: checked })
            }
          />
        </div>
      </div>
    </SettingsGroup>
  );
}

/**
 * One option's own generator, whatever the setting currently is — which is
 * why this is not `ProjectIcon` or `UserAvatar`: those draw with the stored
 * choice.
 */
function GeneratorSample({
  generator,
  shape,
  text,
  seed,
}: {
  generator: FallbackGenerator;
  shape: "square" | "circle";
  text: string;
  seed: string;
}) {
  return (
    <Avatar
      aria-hidden="true"
      data-generator-sample={generator}
      shape={shape}
      className="inline-flex size-5 align-middle"
    >
      <FallbackGlyph text={text} generator={generator} seed={seed} />
    </Avatar>
  );
}

function projectSample(generator: ProjectIconFallback) {
  return (
    <GeneratorSample
      generator={generator}
      shape="square"
      text="DES"
      seed="design"
    />
  );
}

function userSample(generator: UserAvatarFallback) {
  return (
    <GeneratorSample
      generator={generator}
      shape="circle"
      text="AL"
      seed="Alice Liddell"
    />
  );
}

const PROJECT_ICON_FALLBACKS: ReadonlyArray<{
  value: ProjectIconFallback;
  label: string;
  sample: ReactNode;
}> = [
  {
    value: "monochrome_text",
    label: "Monochrome text",
    sample: projectSample("monochrome_text"),
  },
  {
    value: "colorful_text",
    label: "Colorful text",
    sample: projectSample("colorful_text"),
  },
];

const USER_AVATAR_FALLBACKS: ReadonlyArray<{
  value: UserAvatarFallback;
  label: string;
  sample: ReactNode;
}> = [
  {
    value: "monochrome_text",
    label: "Monochrome text",
    sample: userSample("monochrome_text"),
  },
];

const PREVIEW_PROJECTS = [
  { slug: "design", name: "Design", prefix: "DES" },
  { slug: "api", name: "API", prefix: "API" },
  { slug: "growth", name: "Growth", prefix: "GRW" },
];

const PREVIEW_PEOPLE = [
  { login: "alice", display_name: "Alice Liddell" },
  { login: "bot-one", display_name: "bot-one" },
  { login: "newcomer", display_name: "Wei Wang" },
];

/**
 * Samples drawn by the same components as every other surface, so they follow
 * the cached prefs the moment a choice changes them (T-558). Hidden from
 * assistive tech: they repeat the chosen option in pictures.
 */
function FallbackPreview({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden="true"
      data-fallback-preview=""
      className="todou-profile-settings-sample-avatars flex"
    >
      {children}
    </div>
  );
}

/** What a project or a person without an uploaded image is drawn as (T-555). */
function FallbackAvatarsSection() {
  const prefs = useQuery(prefsQuery);
  const patch = usePatchPrefs();
  const pending = prefs.isPending;
  const project = useProjectIconFallback();
  const user = useUserAvatarFallback();

  return (
    <SettingsGroup id="icons-without-an-image" title="Icons without an image">
      <PreviewRow
        preview={
          <FallbackPreview>
            {PREVIEW_PROJECTS.map((sample) => (
              <ProjectIcon
                key={sample.slug}
                project={sample}
                className="size-8"
              />
            ))}
          </FallbackPreview>
        }
      >
        <ChoiceRow
          id="project-icon-fallback"
          label="Projects"
          value={project}
          options={PROJECT_ICON_FALLBACKS}
          disabled={pending}
          onChange={(value) => patch.mutate({ project_icon_fallback: value })}
        />
      </PreviewRow>
      <PreviewRow
        preview={
          <FallbackPreview>
            {PREVIEW_PEOPLE.map((sample) => (
              <UserAvatar key={sample.login} user={sample} className="size-8" />
            ))}
          </FallbackPreview>
        }
      >
        <ChoiceRow
          id="user-avatar-fallback"
          label="People"
          value={user}
          options={USER_AVATAR_FALLBACKS}
          disabled={pending}
          onChange={(value) => patch.mutate({ user_avatar_fallback: value })}
        />
      </PreviewRow>
    </SettingsGroup>
  );
}

/** What a card loads from other hosts without asking first (T-1021). */
function ExternalContentSection() {
  const prefs = useQuery(prefsQuery);
  const patch = usePatchPrefs();
  return (
    <SettingsGroup id="external-content" title="External content">
      <div className={PREVIEW_GRID}>
        <div className="space-y-4">
          <ToggleRow
            id="load-external-images"
            label="Load external images"
            checked={prefs.data?.load_external_images ?? false}
            disabled={prefs.isPending}
            onChange={(checked) =>
              patch.mutate({ load_external_images: checked })
            }
          />
          <ToggleRow
            id="html-network-access"
            label="Network access for HTML pages"
            checked={prefs.data?.html_network_access ?? false}
            disabled={prefs.isPending}
            onChange={(checked) =>
              patch.mutate({ html_network_access: checked })
            }
          />
        </div>
      </div>
    </SettingsGroup>
  );
}

/**
 * The textarea way out of CodeMirror (T-709). Kept in this browser alone, so
 * unlike the sections above it never waits on the server's prefs.
 */
function TextEditorSection() {
  const plain = usePlainTextEditor();
  return (
    <SettingsGroup id="text-editor" title="Text editor">
      <div className={PREVIEW_GRID}>
        <ToggleRow
          id="plain-text-editor"
          label="Plain text box in this browser"
          info="Gives up suggestions after #, @ and /, and pasting rich text as markdown."
          checked={plain}
          disabled={false}
          onChange={setPlainTextEditor}
        />
      </div>
    </SettingsGroup>
  );
}

/**
 * Controls in the first column, what they draw in the second; one column on a
 * narrow container, where the sample drops under its control (T-729).
 */
const PREVIEW_GRID =
  "todou-profile-settings-columns grid items-start @2xl:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]";

/**
 * The one frame every sample on this page sits in (T-729): orz's frame for a
 * sample shown on its own (T-883).
 */
function PreviewFrame({ children }: { children: ReactNode }) {
  return (
    <Frame inset className="todou-profile-settings-sample min-w-0">
      {children}
    </Frame>
  );
}

function PreviewRow({
  preview,
  children,
}: {
  preview: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={PREVIEW_GRID}>
      {children}
      <PreviewFrame>{preview}</PreviewFrame>
    </div>
  );
}

function ToggleRow({
  id,
  label,
  info,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  /** Said behind an (i) after the label: what the switch does, when its name does not say. */
  info?: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="todou-profile-settings-row flex items-center justify-between">
      <div className="todou-profile-settings-label-line flex items-center">
        <Label htmlFor={id}>{label}</Label>
        {info && (
          <InfoPopover label={`About ${label.toLowerCase()}`}>
            {info}
          </InfoPopover>
        )}
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/** One of a few options, all in view: a setting that applies as it is picked. */
function ChoiceRow<V extends string>({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: V;
  options: ReadonlyArray<{ value: V; label: string; sample?: ReactNode }>;
  disabled: boolean;
  onChange: (value: V) => void;
}) {
  return (
    <div className="todou-profile-settings-choice">
      <Label id={`${id}-label`}>{label}</Label>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        value={value}
        disabled={disabled}
        // Radix hands back a bare string; the options are the only values it
        // can hand back.
        onValueChange={(next) => onChange(next as V)}
        className="todou-profile-settings-choice-options flex flex-wrap"
      >
        {options.map((option) => (
          <div
            key={option.value}
            className="todou-profile-settings-choice-option flex items-center"
          >
            <RadioGroupItem id={`${id}-${option.value}`} value={option.value} />
            <Label htmlFor={`${id}-${option.value}`}>
              {option.sample}
              {option.label}
            </Label>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}
