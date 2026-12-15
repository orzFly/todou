import { z } from "zod";
import { lazySchema } from "../lazy-schema.ts";
import { Id, Timestamp } from "./common.ts";

// Macros (T-1002): a saved draft — a name and text that may carry command
// lines — which one press sends. The server only stores them; the client
// hands the text to the same path a typed draft takes, so a macro's commands
// are judged against the card it is pressed on, not when it is saved.

export const MACRO_NAME_MAX = 100;
/** The same as an issue title's. */
export const MACRO_TITLE_MAX = 300;
/** The same as a comment body's. */
export const MACRO_BODY_MAX = 65536;
/** How many macros one list holds: one person's of one kind, or one project's. */
export const MACRO_LIST_MAX = 50;

export const MacroKind = lazySchema(() => z.enum(["comment", "issue"]));
export type MacroKind = z.infer<typeof MacroKind>;

export const Macro = lazySchema(() =>
  z.object({
    id: Id,
    kind: MacroKind,
    /** A personal macro's: null is every project. A shared one's: its project. */
    project: z
      .object({ id: Id, slug: z.string(), name: z.string() })
      .nullable(),
    /** False for a macro shared in a project. */
    personal: z.boolean(),
    name: z.string(),
    /** Only an `issue` macro may have one. */
    title: z.string().nullable(),
    body: z.string(),
    position: z.number().int(),
    created_at: Timestamp,
    updated_at: Timestamp,
  }),
);
export type Macro = z.infer<typeof Macro>;

const macroName = () => z.string().trim().min(1).max(MACRO_NAME_MAX);
/** An empty title is stored as null. */
const macroTitle = () => z.string().trim().max(MACRO_TITLE_MAX);
const macroBody = () =>
  z
    .string()
    .max(MACRO_BODY_MAX)
    .refine((s) => s.trim() !== "", { error: "a macro needs some text" });

const NO_FIELDS = "give at least one field to change";

/** Only a macro that opens a new issue has a title to fill in. */
function refineTitle(
  v: { kind: MacroKind; title?: string | null },
  ctx: z.RefinementCtx,
) {
  if (v.kind === "comment" && (v.title ?? "") !== "") {
    ctx.addIssue({
      code: "custom",
      path: ["title"],
      message: "a comment macro has no title",
    });
  }
}

/** `POST /me/macros` */
export const MyMacroCreateInput = lazySchema(() =>
  z
    .strictObject({
      kind: MacroKind,
      project_id: Id.nullable().default(null),
      name: macroName(),
      title: macroTitle().nullish(),
      body: macroBody(),
    })
    .superRefine(refineTitle),
);
export type MyMacroCreateInput = z.infer<typeof MyMacroCreateInput>;

/** `POST /projects/{slug}/macros` */
export const ProjectMacroCreateInput = lazySchema(() =>
  z
    .strictObject({
      kind: MacroKind,
      name: macroName(),
      title: macroTitle().nullish(),
      body: macroBody(),
    })
    .superRefine(refineTitle),
);
export type ProjectMacroCreateInput = z.infer<typeof ProjectMacroCreateInput>;

/** `PATCH /me/macros/{id}` */
export const MyMacroUpdateInput = lazySchema(() =>
  z
    .strictObject({
      project_id: Id.nullable().optional(),
      name: macroName().optional(),
      title: macroTitle().nullish(),
      body: macroBody().optional(),
    })
    .refine((v) => Object.values(v).some((field) => field !== undefined), {
      error: NO_FIELDS,
    }),
);
export type MyMacroUpdateInput = z.infer<typeof MyMacroUpdateInput>;

/** `PATCH /projects/{slug}/macros/{id}` */
export const ProjectMacroUpdateInput = lazySchema(() =>
  z
    .strictObject({
      name: macroName().optional(),
      title: macroTitle().nullish(),
      body: macroBody().optional(),
    })
    .refine((v) => Object.values(v).some((field) => field !== undefined), {
      error: NO_FIELDS,
    }),
);
export type ProjectMacroUpdateInput = z.infer<typeof ProjectMacroUpdateInput>;

/** `PUT …/macros/order`: every macro of the list, in its new order. */
export const MacroOrderInput = lazySchema(() =>
  z.strictObject({
    kind: MacroKind,
    ids: z.array(Id).max(MACRO_LIST_MAX),
  }),
);
export type MacroOrderInput = z.infer<typeof MacroOrderInput>;
