import { ansiContent, logContent } from "@orz/ui-ansi";
import { codeContent, patchContent } from "@orz/ui-code";
import type { ContentRenderer, ContentSource } from "@orz/ui-content";
import {
  attachmentCard,
  audioContent,
  htmlContent,
  imageContent,
  pdfContent,
  videoContent,
} from "@orz/ui-content/attachment";
import { jsonContent } from "@orz/ui-json/content";
import { tomlContent } from "@orz/ui-json/toml/content";
import { yamlContent } from "@orz/ui-json/yaml/content";
import { emlContent } from "@orz/ui-mail";
import { markdownContent } from "@orz/ui-markdown";
import { mermaidContent } from "@orz/ui-mermaid";
import { viewHrefFromDownload } from "@/lib/attachment-refs.ts";

/** `renderer`, taking only what it takes and `also` agrees to. */
function narrowed(
  renderer: ContentRenderer,
  also: (source: ContentSource) => boolean,
): ContentRenderer {
  return {
    ...renderer,
    accepts: (source, placement) =>
      also(source) && renderer.accepts(source, placement),
  };
}

/**
 * A PDF only when it is served as one. `pdfContent` also takes a `.pdf` whose
 * stored type is generic, but `/view` answers with the stored type, so the
 * frame would get `application/octet-stream`: an empty box while the browser
 * downloads the file.
 */
export function servedAsPdf(renderer: ContentRenderer): ContentRenderer {
  return narrowed(
    renderer,
    (source) => source.kind === "file" && source.mime === "application/pdf",
  );
}

/**
 * Files only. The log and ANSI renderers also take fences tagged `log` and
 * `ansi`, which they cap at a scrolling box; a spec review keeps every line
 * of a document on the page, so in a body those stay code blocks.
 */
export function filesOnly(renderer: ContentRenderer): ContentRenderer {
  return narrowed(renderer, (source) => source.kind === "file");
}

/** The first renderer that accepts a source draws it, so the narrow go first. */
export const CONTENT_RENDERERS: readonly ContentRenderer[] = [
  mermaidContent,
  attachmentCard(),
  imageContent(),
  videoContent(),
  audioContent(),
  servedAsPdf(pdfContent()),
  // Without `src` a file uploaded under a generic type would frame its
  // `/download` address, which the browser saves instead of showing.
  htmlContent({ src: (file) => viewHrefFromDownload(file.url ?? "") }),
  emlContent,
  jsonContent,
  yamlContent,
  tomlContent,
  filesOnly(ansiContent),
  filesOnly(logContent),
  markdownContent(),
  patchContent,
  codeContent,
];
