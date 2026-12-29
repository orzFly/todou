import { Button } from "@orz/ui/components/button";
import { CopyButton } from "@orz/ui/components/copy-button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@orz/ui/components/dialog";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@orz/ui/components/select";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  INVITE_EXPIRY_DAYS,
  INVITE_ROLES,
  type InviteCreateInput,
  type InviteExpiryDays,
  type InviteRole,
  Login,
  type MemberRole,
} from "@todou/shared";
import { PlusIcon } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  api,
  authModeQuery,
  invitesQuery,
  membersQuery,
  versionQuery,
} from "@/api/queries.ts";
import { userQuery } from "@/api/users.ts";
import { RolePicker } from "@/components/settings/role-picker.tsx";
import { UserOption } from "@/components/shared/user-picker.tsx";
import { useComposedInput, VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/** What the dialog has on it. */
type Step = { kind: "add" } | { kind: "made"; token: string };

/**
 * The two ways a person comes into a project, behind one button: somebody with
 * an account by their login, and anybody else by a link (T-674).
 *
 * A link's address is shown here and nowhere else again. So the dialog turns
 * into it, and back into it if it was closed while the link was being made,
 * and from then on only Done closes it.
 */
export function AddPersonDialog({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const step: Step | null =
    made !== null
      ? { kind: "made", token: made }
      : open
        ? { kind: "add" }
        : null;
  // As it closes it fades out with what was on it, and with that the address
  // leaves the page.
  const drawn = useRef<Step | null>(null);
  if (step !== null) drawn.current = step;
  const whileDrawn = useCallback((content: HTMLElement | null) => {
    if (content === null) drawn.current = null;
  }, []);
  const close = () => {
    setMade(null);
    setOpen(false);
  };
  const keepOpen = (e: Event) => {
    if (made !== null) e.preventDefault();
  };
  const shown = drawn.current;

  return (
    <Dialog
      open={step !== null}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <PlusIcon /> Add person
        </Button>
      </DialogTrigger>
      <DialogContent
        ref={whileDrawn}
        showCloseButton={shown?.kind !== "made"}
        onEscapeKeyDown={keepOpen}
        onInteractOutside={keepOpen}
      >
        {shown?.kind === "made" ? (
          <LinkMade token={shown.token} onDone={close} />
        ) : shown?.kind === "add" ? (
          <AddPerson slug={slug} onAdded={close} onMade={setMade} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AddPerson({
  slug,
  onAdded,
  onMade,
}: {
  slug: string;
  onAdded: () => void;
  onMade: (token: string) => void;
}) {
  // Null until one was picked: it opens on a login with the field ready to
  // type in, and a look at the other way and back leaves the focus alone.
  const [picked, setPicked] = useState<string | null>(null);
  // Kept here, so that a look at the other way takes nothing that was typed.
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<MemberRole>("reporter");
  useDirtySource(() => login.trim() !== "");
  // Everybody is the one administrator in single mode, so there a link would
  // bring in nobody new, and the server makes none.
  const mode = useQuery(authModeQuery).data?.mode;
  const hasLinks = mode !== undefined && mode !== "single";

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a person</DialogTitle>
      </DialogHeader>
      {hasLinks && (
        <SegmentedControl
          value={picked ?? "login"}
          onValueChange={setPicked}
          aria-label="How to add them"
          className="w-fit"
        >
          <SegmentedControlItem value="login">By login</SegmentedControlItem>
          <SegmentedControlItem value="link">With a link</SegmentedControlItem>
        </SegmentedControl>
      )}
      {hasLinks && picked === "link" ? (
        <LinkForm slug={slug} onMade={onMade} />
      ) : (
        <LoginForm
          slug={slug}
          login={login}
          onLogin={setLogin}
          role={role}
          onRole={setRole}
          autoFocus={picked === null}
          onAdded={onAdded}
        />
      )}
    </>
  );
}

const Fields = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-3">{children}</div>
);

/** A name on the left and its control beside it, on a phone as well. */
function Line({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

function Foot({ children }: { children: ReactNode }) {
  return (
    <DialogFooter>
      <DialogClose asChild>
        <Button type="button" variant="outline">
          Cancel
        </Button>
      </DialogClose>
      {children}
    </DialogFooter>
  );
}

/**
 * Add by exact login. No directory, no search box: a picker over every
 * account on the instance is a different thing to hand a project admin than
 * the ability to confirm one login they already knew.
 */
function LoginForm({
  slug,
  login,
  onLogin,
  role,
  onRole,
  autoFocus,
  onAdded,
}: {
  slug: string;
  login: string;
  onLogin: (login: string) => void;
  role: MemberRole;
  onRole: (role: MemberRole) => void;
  autoFocus: boolean;
  onAdded: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const added = useAnsweredSave(() => ({ login: login.trim(), role }), onAdded);
  const refused = useRefusedSave({
    fields: ["login"],
    about: { conflict: "login", not_found: "login" },
  });
  const add = useMutation({
    mutationFn: (vars: { slug: string; login: string; role: MemberRole }) =>
      api.addMember(vars.slug, { login: vars.login, role: vars.role }),
    onMutate: refused.sending,
    // Not returned: the form would wait for the list to be read again.
    onSuccess: (_data, { slug, login, role }) => {
      added({ login, role });
      queryClient.invalidateQueries({ queryKey: membersQuery(slug).queryKey });
    },
    onError: (error, vars, sent) =>
      refused.refuse(sent, `Couldn't add ${vars.login}`, error),
  });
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
      onLogin(next);
      refused.edited("login");
    },
    (raw) => raw.trim().toLowerCase(),
  );

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (login.trim()) add.mutate({ slug, login: login.trim(), role });
      }}
    >
      <Fields>
        <Line label="Login" htmlFor={`${id}-login`}>
          <Input
            id={`${id}-login`}
            {...loginInput}
            {...VERBATIM_FIELD}
            {...refused.control("login")}
            placeholder="their exact login"
            autoFocus={autoFocus}
          />
        </Line>
        {current && found.data !== undefined && (
          <div
            aria-live="polite"
            className="todou-add-person-dialog-found ml-20 flex items-center"
          >
            <UserOption user={found.data} />
          </div>
        )}
        {refused.errorLine("login", "ml-20")}
        <Line label="Role" htmlFor={`${id}-role`}>
          <RolePicker
            id={`${id}-role`}
            value={role}
            onValueChange={onRole}
            aria-label="Role"
            className="w-full"
          />
        </Line>
      </Fields>
      {refused.failures}
      <Foot>
        <Button type="submit" disabled={add.isPending || login.trim() === ""}>
          {add.isPending ? "Adding…" : "Add"}
        </Button>
      </Foot>
    </form>
  );
}

const USES = { one: "One person", any: "Anyone with the link" } as const;
type Uses = keyof typeof USES;

const inDays = (days: InviteExpiryDays) =>
  days === 1 ? "In 1 day" : `In ${days} days`;

function LinkForm({
  slug,
  onMade,
}: {
  slug: string;
  onMade: (token: string) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [role, setRole] = useState<InviteRole>("reporter");
  const [uses, setUses] = useState<Uses>("one");
  const [days, setDays] = useState<InviteExpiryDays>(7);
  const refused = useRefusedSave({ fields: [] });
  const make = useMutation({
    mutationFn: (vars: { slug: string; input: InviteCreateInput }) =>
      api.createInvite(vars.slug, vars.input),
    onMutate: refused.sending,
    // Also when the dialog has been closed since: the link is there by now,
    // and nobody could ever read its address again.
    onSuccess: (made, vars) => {
      onMade(made.token);
      queryClient.invalidateQueries({
        queryKey: invitesQuery(vars.slug).queryKey,
      });
    },
    onError: (error, _vars, sent) =>
      refused.refuse(sent, "Couldn't create the link", error),
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        make.mutate({
          slug,
          input: { role, single_use: uses === "one", expires_in_days: days },
        });
      }}
    >
      <Fields>
        <Line label="Role" htmlFor={`${id}-role`}>
          <RolePicker
            id={`${id}-role`}
            roles={INVITE_ROLES}
            value={role}
            onValueChange={setRole}
            aria-label="Role"
            className="w-full"
          />
        </Line>
        <Line label="For" htmlFor={`${id}-for`}>
          <Select value={uses} onValueChange={(next) => setUses(next as Uses)}>
            <SelectTrigger id={`${id}-for`} size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="one">{USES.one}</SelectItem>
              <SelectItem value="any">{USES.any}</SelectItem>
            </SelectContent>
          </Select>
        </Line>
        <Line label="Expires" htmlFor={`${id}-expires`}>
          <Select
            value={String(days)}
            onValueChange={(next) => setDays(Number(next) as InviteExpiryDays)}
          >
            <SelectTrigger id={`${id}-expires`} size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INVITE_EXPIRY_DAYS.map((choice) => (
                <SelectItem key={choice} value={String(choice)}>
                  {inDays(choice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Line>
      </Fields>
      {refused.failures}
      <Foot>
        <Button type="submit" disabled={make.isPending}>
          Create link
        </Button>
      </Foot>
    </form>
  );
}

function LinkMade({ token, onDone }: { token: string; onDone: () => void }) {
  // The admin may be here by an address nobody else reaches.
  const declared = useQuery(versionQuery).data?.public_origin;
  const url = `${declared ?? window.location.origin}/invite/${token}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Invite link created</DialogTitle>
      </DialogHeader>
      <div className="grid min-w-0 gap-2">
        <div className="flex items-center gap-2">
          <Input
            {...VERBATIM_FIELD}
            readOnly
            value={url}
            aria-label="Invite link"
            className="todou-code min-w-0 flex-1"
          />
          <CopyButton text={url} variant="outline" autoFocus>
            Copy link
          </CopyButton>
        </div>
        <DialogDescription>
          Copy it now. It won’t be shown again.
        </DialogDescription>
      </div>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}
