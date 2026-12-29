import { type Completion, currentCompletions } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import {
  completionRowClass,
  reactOption,
} from "@orz/ui-codemirror/extensions/completion";
import { displayTitle, type IssueListItem, type Status } from "@todou/shared";
import { StatusGlyph, StatusName } from "@/components/issue/status-pill.tsx";
import { refColumnWidth } from "@/components/shared/issue-ref.tsx";

type CompletedIssue = {
  status: Status;
  untitled: boolean;
};

/**
 * Completion rows that name a card draw it as the reference picker does
 * (T-747): the glyph the reference will carry once written, the ref, the
 * title and, as the glyph is there already, the name of the status (T-1222).
 *
 * A WeakMap for the reason `user-completion.tsx` gives: CodeMirror owns the
 * `Completion` shape.
 */
const issues = new WeakMap<Completion, CompletedIssue>();

export function withIssue<C extends Completion>(
  completion: C,
  item: Pick<IssueListItem, "status" | "title" | "body_preview">,
): C {
  issues.set(completion, {
    status: item.status,
    untitled: displayTitle(item).untitled,
  });
  return completion;
}

/**
 * A card's row trades its type icon for the reference's icon. An untitled
 * card's stand-in stays muted, as `IssueTitle` draws it.
 */
export function issueOptionClass(completion: Completion): string {
  const issue = issues.get(completion);
  if (issue === undefined) return "";
  const row = `${completionRowClass.icon} cm-completion-issue`;
  return issue.untitled ? `${row} cm-completion-untitled` : row;
}

/** At 20, the type icon's position: the icon row class puts it in that column. */
export function issueIconOption() {
  return reactOption(20, "cm-completionIssueIcon", (completion) => {
    const issue = issues.get(completion);
    if (issue === undefined) return null;
    // In a box of its own: orz draws an `svg` there as wide as the column, which
    // is not a glyph's size, a cup's or that of a skin's (T-1222).
    return (
      <span className="flex">
        <StatusGlyph status={issue.status} />
      </span>
    );
  });
}

/**
 * At 90, past CodeMirror's detail (80), so the title is what gives ground on
 * a narrow panel. No `align-self` on the part: it stands on the row's
 * baseline with the title, and centring it in the row lifts it a pixel.
 */
export function issueStatusOption() {
  return reactOption(90, "cm-completionStatus", (completion) => {
    const issue = issues.get(completion);
    if (issue === undefined) return null;
    return <StatusName status={issue.status} />;
  });
}

const REF_COLUMN = "--completion-ref-column";

/**
 * The longest card ref the open panel lists, for every card row's ref to
 * take (T-879). Set on the editor, which the panel is inside, because only
 * the whole list knows its longest ref and CodeMirror gives a row a class,
 * never a style.
 */
export const issueRefColumn = EditorView.editorAttributes.of((view) => {
  const column = refColumnWidth(
    currentCompletions(view.state).flatMap((completion) =>
      issues.has(completion) ? [completion.label] : [],
    ),
  );
  return column === undefined ? null : { style: `${REF_COLUMN}: ${column}` };
});

/**
 * Colours, and the ref column. Height, padding and where the parts stand
 * come from orz, and `label-status-rendering.test.ts` fails on anything else
 * declared here.
 */
export const issueRowTheme = EditorView.theme({
  ".cm-completion-issue .cm-completionLabel": {
    color: "var(--orz-muted-foreground)",
    minWidth: `var(${REF_COLUMN}, auto)`,
  },
  ".cm-completion-issue .cm-completionDetail": {
    color: "inherit",
  },
  ".cm-completion-issue.cm-completion-untitled .cm-completionDetail": {
    color: "var(--orz-muted-foreground)",
  },
});
