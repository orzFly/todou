import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { Field } from "@orz/ui/components/field";
import { Input } from "@orz/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@orz/ui/components/select";
import { useDirtySource } from "@orz/ui/lib/unsaved-guard";
import { hashKey, useQuery } from "@tanstack/react-query";
import {
  MACRO_NAME_MAX,
  MACRO_TITLE_MAX,
  type Macro,
  type MacroKind,
} from "@todou/shared";
import { useRef, useState } from "react";
import { useMacroMutations } from "@/api/macros.ts";
import { projectsQuery } from "@/api/queries.ts";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
} from "@/components/shared/markdown-editor.tsx";
import { useAnsweredSave } from "@/lib/use-answered-save.ts";
import { useRefusedSave } from "@/lib/use-refused-save.tsx";

/** Whose list a macro is saved to. */
export type MacroOwner =
  | {
      personal: true;
      /**
       * A project the reader may also share it in, offered as one more
       * place in Where; only the comment box passes one, and only to a
       * reader who keeps that project's shared macros.
       */
      sharedIn?: { slug: string; name: string };
    }
  | { personal: false; slug: string };

const ALL = "all";
const SHARED = "shared";
const inProject = (id: number) => `project:${id}`;

/**
 * Where a personal macro applies, as the Select holds it: every project, one
 * of them, or — from the comment box — shared in that card's project.
 */
function whereOf(macro: Macro | undefined): string {
  if (macro === undefined || macro.project === null) return ALL;
  return inProject(macro.project.id);
}

/**
 * New and edited macros alike (T-1002). Opened from the account's settings,
 * from a project's, and from the comment box's Save draft as macro…, which
 * hands it the draft as `initial`.
 */
export function MacroDialog({
  open,
  onOpenChange,
  kind,
  owner,
  macro,
  initial,
  title,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: MacroKind;
  owner: MacroOwner;
  /** The macro being edited; none for a new one. */
  macro?: Macro;
  initial?: { name: string; body: string };
  /** The dialog's heading: the macro's name when editing one. */
  title: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {/* Mounted with the dialog, so each opening starts from the macro or
        draft it was opened for; the editor reads its text only once. */}
        {open && (
          <MacroForm
            kind={kind}
            owner={owner}
            macro={macro}
            initial={initial}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function MacroForm({
  kind,
  owner,
  macro,
  initial,
  onDone,
}: {
  kind: MacroKind;
  owner: MacroOwner;
  macro?: Macro;
  initial?: { name: string; body: string };
  onDone: () => void;
}) {
  const [name, setName] = useState(macro?.name ?? initial?.name ?? "");
  const [heading, setHeading] = useState(macro?.title ?? "");
  const [body, setBody] = useState(macro?.body ?? initial?.body ?? "");
  const [where, setWhere] = useState(whereOf(macro));
  // The macro a save goes to: the one being edited, or the one New macro has
  // made while more was typed in it.
  const [stored, setStored] = useState(macro);
  const editor = useRef<MarkdownEditorHandle>(null);
  const projects = useQuery({ ...projectsQuery, enabled: owner.personal });
  const mutations = useMacroMutations();

  const choices = [
    ...(projects.data ?? []).map((p) => ({
      value: inProject(p.id),
      label: `${p.name} only`,
    })),
  ];
  // A macro kept for a project its owner no longer reads still says where.
  if (
    macro?.project &&
    where === inProject(macro.project.id) &&
    !choices.some((c) => c.value === where)
  ) {
    choices.push({ value: where, label: `${macro.project.name} only` });
  }

  const read = () => ({
    name: name.trim(),
    heading: heading.trim(),
    // The editor's document, not the mirror `onChange` keeps: that one can
    // be a keystroke behind the press that saves.
    body: editor.current?.getValue() ?? body,
    where,
  });
  const saved = useAnsweredSave(read, onDone);
  const refused = useRefusedSave({
    fields: ["name", "project_id", "title", "body"],
    // A shared one has no Where to say it under.
    about: owner.personal ? { validation_failed: "project_id" } : {},
  });
  // What the form opened with, and after that what was last saved in it.
  const [opened] = useState(read);
  const base = useRef(opened);
  useDirtySource(() => hashKey([read()]) !== hashKey([base.current]));

  const pending = Object.values(mutations).some((m) => m.isPending);
  const ready = name.trim() !== "" && body.trim() !== "";

  const save = async () => {
    const sent = read();
    if (sent.name === "" || sent.body.trim() === "" || pending) return;
    const fields = {
      name: sent.name,
      body: sent.body,
      ...(kind === "issue" ? { title: sent.heading } : {}),
    };
    const sharedIn = !owner.personal
      ? owner.slug
      : where === SHARED
        ? owner.sharedIn?.slug
        : undefined;
    const project_id =
      where === ALL ? null : Number(where.slice("project:".length));
    const sending = refused.sending();
    try {
      const answer = await (sharedIn !== undefined
        ? stored === undefined
          ? mutations.createShared.mutateAsync({
              slug: sharedIn,
              input: { kind, ...fields },
            })
          : mutations.updateShared.mutateAsync({
              slug: sharedIn,
              id: stored.id,
              input: fields,
            })
        : stored === undefined
          ? mutations.createMine.mutateAsync({
              input: { kind, project_id, ...fields },
            })
          : mutations.updateMine.mutateAsync({
              id: stored.id,
              input: { project_id, ...fields },
            }));
      if (saved(sent)) return;
      setStored(answer);
      base.current = sent;
    } catch (error) {
      refused.refuse(sending, "Couldn't save the macro", error);
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="Name" error={refused.error("name")}>
        <Input
          ref={refused.box("name")}
          value={name}
          maxLength={MACRO_NAME_MAX}
          onChange={(event) => {
            setName(event.target.value);
            refused.edited("name");
          }}
          required
        />
      </Field>
      {owner.personal && (
        <Field label="Where" error={refused.error("project_id")}>
          <Select
            value={where}
            onValueChange={(next) => {
              setWhere(next);
              refused.edited("project_id");
            }}
            // A shared macro cannot become a personal one.
            disabled={stored !== undefined && !stored.personal}
          >
            <SelectTrigger ref={refused.box("project_id")} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All projects</SelectItem>
              {choices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
              {owner.sharedIn !== undefined && !stored?.personal && (
                <SelectItem value={SHARED}>
                  Shared in {owner.sharedIn.name}
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </Field>
      )}
      {kind === "issue" && (
        <Field label="Title" error={refused.error("title")}>
          <Input
            ref={refused.box("title")}
            value={heading}
            maxLength={MACRO_TITLE_MAX}
            onChange={(event) => {
              setHeading(event.target.value);
              refused.edited("title");
            }}
          />
        </Field>
      )}
      {/* No `box`: the editor takes no description, so the words are said as
          they appear instead. */}
      <Field label="Text" error={refused.error("body")}>
        {(control) => (
          <div id={control.id}>
            <MarkdownEditor
              ref={editor}
              ownerManagedDirty
              initialValue={body}
              ariaLabel="Text"
              onChange={(next) => {
                setBody(next);
                refused.edited("body");
              }}
              onSubmit={() => void save()}
              className="max-h-[40dvh] min-h-24"
            />
          </div>
        )}
      </Field>
      {refused.failures}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready || pending}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
