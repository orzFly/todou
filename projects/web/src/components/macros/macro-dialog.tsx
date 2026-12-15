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
import { useQuery } from "@tanstack/react-query";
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

  const pending = Object.values(mutations).some((m) => m.isPending);
  const ready = name.trim() !== "" && body.trim() !== "";
  const titleField = kind === "issue" ? heading.trim() : undefined;

  const save = async () => {
    // The editor's document, not the mirror `onChange` keeps: that one can
    // be a keystroke behind the press that saves.
    const text = editor.current?.getValue() ?? body;
    if (name.trim() === "" || text.trim() === "" || pending) return;
    const fields = {
      name: name.trim(),
      body: text,
      ...(titleField === undefined ? {} : { title: titleField }),
    };
    try {
      if (!owner.personal) {
        if (macro === undefined) {
          await mutations.createShared.mutateAsync({
            slug: owner.slug,
            input: { kind, ...fields },
          });
        } else {
          await mutations.updateShared.mutateAsync({
            slug: owner.slug,
            id: macro.id,
            input: fields,
          });
        }
      } else if (where === SHARED && owner.sharedIn !== undefined) {
        await mutations.createShared.mutateAsync({
          slug: owner.sharedIn.slug,
          input: { kind, ...fields },
        });
      } else {
        const project_id =
          where === ALL ? null : Number(where.slice("project:".length));
        if (macro === undefined) {
          await mutations.createMine.mutateAsync({
            input: { kind, project_id, ...fields },
          });
        } else {
          await mutations.updateMine.mutateAsync({
            id: macro.id,
            input: { project_id, ...fields },
          });
        }
      }
      onDone();
    } catch {
      // The mutation's own toast said why; the form stays as typed.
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
      <Field label="Name">
        <Input
          value={name}
          maxLength={MACRO_NAME_MAX}
          onChange={(event) => setName(event.target.value)}
          required
        />
      </Field>
      {owner.personal && (
        <Field label="Where">
          <Select value={where} onValueChange={setWhere}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All projects</SelectItem>
              {choices.map((choice) => (
                <SelectItem key={choice.value} value={choice.value}>
                  {choice.label}
                </SelectItem>
              ))}
              {owner.sharedIn !== undefined && macro === undefined && (
                <SelectItem value={SHARED}>
                  Shared in {owner.sharedIn.name}
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </Field>
      )}
      {kind === "issue" && (
        <Field label="Title">
          <Input
            value={heading}
            maxLength={MACRO_TITLE_MAX}
            onChange={(event) => setHeading(event.target.value)}
          />
        </Field>
      )}
      <Field label="Text">
        {(control) => (
          <div id={control.id}>
            <MarkdownEditor
              ref={editor}
              initialValue={body}
              ariaLabel="Text"
              onChange={setBody}
              onSubmit={() => void save()}
              className="max-h-[40dvh] min-h-24"
            />
          </div>
        )}
      </Field>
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
