/** What `projects/web/test/look-compare-sheets.test.ts` asks of `sheets.mjs`. */
export type SheetRule = {
  sheet: string;
  selector: string;
  conditions: { kind: string; query: string }[];
  key: string;
};

export function readSheets(root: string): Promise<{
  rules: SheetRule[];
  classes: Map<string, Set<string>>;
}>;

export function inAnyState(selector: string): string;

export function probesOf(
  rules: SheetRule[],
  shortNames: Record<string, string>,
): {
  id: number;
  css: string;
  where: string;
  element: string;
  state: boolean;
}[];

export function statefulParts(
  rules: SheetRule[],
  shortNames: Record<string, string>,
): string[];
