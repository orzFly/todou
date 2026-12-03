import type { DiagramParser, DiagramResult } from "./types.ts";

let loading: Promise<DiagramParser> | undefined;

/**
 * pele, loaded on first use and kept for the process. Imported rather than
 * required up front so that a source run pays for it only when a body holds
 * a diagram; a bundle inlines it behind the same lazy initialisation.
 */
export function loadDiagramParser(): Promise<DiagramParser> {
  loading ??= import("pele").then(({ render }) => {
    // The web's @orz/ui-mermaid shows a diagram's source and error instead
    // of the drawing exactly when render() throws, so this is the same
    // question asked the same way. The options the web passes only decide
    // layout and output; the limits they leave alone are pele's defaults on
    // both sides.
    const check = (source: string): DiagramResult => {
      try {
        render(source);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
          line: errorLine(error),
        };
      }
    };
    return async (sources) => sources.map(check);
  });
  return loading;
}

/**
 * The 1-based line within the diagram, frontmatter and comment lines
 * included. pele reports 0 when it cannot tell what kind of diagram it is
 * reading, and anything it throws that is not its own error has no line.
 */
function errorLine(error: unknown): number | null {
  const line = (error as { line?: unknown } | null)?.line;
  return typeof line === "number" && line > 0 ? line : null;
}
