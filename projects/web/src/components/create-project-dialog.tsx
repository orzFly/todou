import { Button } from "@orz/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@orz/ui/components/dialog";
import { FieldDescription, FieldError } from "@orz/ui/components/field";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { Textarea } from "@orz/ui/components/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { formatRef, TodouError } from "@todou/shared";
import { useRef, useState } from "react";
import { api, myProjectCreationQuery } from "@/api/queries.ts";
import { ActionFailure } from "@/components/shared/action-failure.tsx";
import { useComposedInput } from "@/lib/composed-input.ts";

const FIELDS = ["name", "slug", "description", "ref_prefix"] as const;
type Field = (typeof FIELDS)[number];
type Errors = { fields: Partial<Record<Field, string>>; form?: string };

const isField = (value: unknown): value is Field =>
  FIELDS.includes(value as Field);

/**
 * Where each refusal is said: a taken slug under Slug, a field the server's
 * schema rejected under that field, anything else under the form.
 */
function createErrors(error: Error): Errors {
  if (!(error instanceof TodouError))
    return { fields: {}, form: error.message };
  if (error.code === "conflict") return { fields: { slug: error.message } };
  if (error.code !== "validation_failed" || !Array.isArray(error.details)) {
    return { fields: {}, form: error.message };
  }
  const fields: Errors["fields"] = {};
  const rest: string[] = [];
  for (const issue of error.details as {
    path?: unknown[];
    message?: string;
  }[]) {
    const field = issue.path?.[0];
    const message = issue.message ?? error.message;
    if (isField(field)) fields[field] ??= message;
    else rest.push(message);
  }
  if (Object.keys(fields).length === 0) return { fields, form: error.message };
  return rest.length > 0 ? { fields, form: rest.join(" ") } : { fields };
}

const slugify = (value: string) =>
  value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");

/**
 * The New project dialog, opened by its page's address: `/?new=1` on home
 * (T-904), `/projects?new=1` on All projects (T-936). The sidebar and the
 * project switcher link there, so it opens on arrival and again on a second
 * click with the page already up. Closing drops the flag in place, so reload
 * and Back don't open it again.
 */
export function CreateProjectDialog({ at = "/" }: { at?: "/" | "/projects" }) {
  const open = (useSearch({ strict: false }) as { new?: unknown }).new === true;
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [refPrefix, setRefPrefix] = useState("");
  const [errors, setErrors] = useState<Errors>({ fields: {} });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const controls = useRef<Partial<Record<Field, HTMLElement | null>>>({});

  const onOpenChange = (next: boolean) => {
    if (next) return;
    navigate({
      to: at,
      search: ({ new: _closed, ...rest }) => rest,
      replace: true,
    });
  };

  const create = useMutation({
    mutationFn: () =>
      api.createProject({
        slug,
        name,
        description,
        ref_prefix: refPrefix.trim() || undefined,
      }),
    onMutate: () => setErrors({ fields: {} }),
    onSuccess: (project) => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({
        queryKey: myProjectCreationQuery.queryKey,
      });
      navigate({ to: "/projects/$slug", params: { slug: project.slug } });
    },
    onError: (error) => {
      const next = createErrors(error);
      setErrors(next);
      const first = FIELDS.find((field) => next.fields[field] !== undefined);
      if (first) controls.current[first]?.focus();
    },
  });

  /** An edit answers that field's refusal, so the refusal goes. */
  const edited = (field: Field) =>
    setErrors((prev) => {
      if (prev.fields[field] === undefined) return prev;
      const { [field]: _answered, ...fields } = prev.fields;
      return { ...prev, fields };
    });

  /** The control's half of a field: its ref, its error state and what describes it. */
  const field = (name: Field, rule?: string) => {
    const error = errors.fields[name];
    const ids = [
      rule,
      error === undefined ? undefined : `project-${name}-error`,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      ref: (el: HTMLElement | null) => {
        controls.current[name] = el;
      },
      // The answer leaves for the new project, and nothing typed until then
      // would go along (T-1126).
      readOnly: create.isPending,
      "aria-invalid": error === undefined ? undefined : true,
      "aria-describedby": ids === "" ? undefined : ids,
    };
  };
  const fieldError = (name: Field) =>
    errors.fields[name] === undefined ? null : (
      <FieldError id={`project-${name}-error`}>
        {errors.fields[name]}
      </FieldError>
    );
  const refPrefixInput = useComposedInput(
    refPrefix,
    (next) => {
      setRefPrefix(next);
      edited("ref_prefix");
    },
    (raw) => raw.toUpperCase().trim(),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="project-name">Name</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                edited("name");
                if (slug === "" || slug === slugify(name)) {
                  setSlug(slugify(e.target.value));
                  edited("slug");
                }
              }}
              placeholder="My potato field"
              required
              {...field("name")}
            />
            {fieldError("name")}
          </div>
          <div className="space-y-2">
            <Label htmlFor="project-slug">Slug</Label>
            <Input
              id="project-slug"
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
                edited("slug");
              }}
              pattern="[a-z0-9][a-z0-9-]*"
              placeholder="my-potato-field"
              required
              {...field("slug", "project-slug-rule")}
            />
            <FieldDescription id="project-slug-rule">
              Lowercase letters, digits and dashes.
            </FieldDescription>
            {fieldError("slug")}
          </div>
          <div className="space-y-2">
            <Label htmlFor="project-description">Description</Label>
            <Textarea
              id="project-description"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                edited("description");
              }}
              placeholder="Optional"
              {...field("description")}
            />
            {fieldError("description")}
          </div>
          <div className="space-y-2">
            <Label htmlFor="project-ref-prefix">Issue reference format</Label>
            <div className="flex items-center gap-2">
              <Input
                id="project-ref-prefix"
                {...refPrefixInput}
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                pattern="[A-Z][A-Z0-9_]{0,19}"
                placeholder="#"
                aria-label="reference format prefix"
                className="w-32"
                {...field("ref_prefix", "project-ref-prefix-rule")}
              />
              <span
                className="todou-note todou-note--size-ui todou-code"
                data-testid="ref-format-preview"
              >
                {formatRef(refPrefix.trim() || null, 1)}
              </span>
            </div>
            <FieldDescription id="project-ref-prefix-rule">
              Capital letters, digits and _, up to 20; empty uses #. Changeable
              later in Settings.
            </FieldDescription>
            {fieldError("ref_prefix")}
          </div>
          {errors.form !== undefined && (
            <ActionFailure
              message="Couldn't create the project."
              detail={errors.form}
            />
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={create.isPending}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
