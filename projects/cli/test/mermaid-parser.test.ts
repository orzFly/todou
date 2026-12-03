import { describe, expect, it } from "vitest";
import { loadDiagramParser } from "../src/mermaid/parser.ts";
import type { DiagramResult } from "../src/mermaid/types.ts";

async function check(source: string): Promise<DiagramResult | undefined> {
  const parse = await loadDiagramParser();
  return (await parse([source]))[0];
}

describe("the diagram parser", () => {
  it("accepts a valid flowchart and a valid pie", async () => {
    const parse = await loadDiagramParser();
    expect(
      await parse([
        "flowchart LR\n  A --> B",
        'pie title Pets\n  "Dogs" : 3\n  "Cats" : 2',
      ]),
    ).toEqual([{ ok: true }, { ok: true }]);
  });

  it("reports a syntax error with its line and the parser's own words", async () => {
    const result = await check(
      "flowchart LR\n  A[Start] --> B\n  B -->|SettingsEvent::Saved(Config)| C",
    );
    expect(result).toMatchObject({ ok: false, line: 3 });
    expect(result).toHaveProperty(
      "message",
      expect.stringContaining("Parse error on line 3:"),
    );
  });

  it("reports a pie's error with its line", async () => {
    expect(await check('pie title Pets\n  "Dogs" 3')).toMatchObject({
      ok: false,
      line: 2,
    });
  });

  it("has no line for an unrecognised diagram type", async () => {
    const result = await check("not a diagram at all");
    expect(result).toMatchObject({ ok: false, line: null });
    expect(result).toHaveProperty(
      "message",
      expect.stringContaining("No diagram type detected"),
    );
  });

  // diagram-report.ts adds the line to the fence's first line, which is the
  // frontmatter's opening `---` when there is one.
  it("counts frontmatter lines", async () => {
    expect(
      await check("---\ntitle: x\n---\nflowchart LR\n  a -->"),
    ).toMatchObject({ ok: false, line: 5 });
  });

  it("loads once per process", () => {
    expect(loadDiagramParser()).toBe(loadDiagramParser());
  });
});
