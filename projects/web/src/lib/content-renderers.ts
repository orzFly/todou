import { ansiContent, logContent } from "@orz/ui-ansi";
import { codeContent, patchContent } from "@orz/ui-code";
import {
  ContentLoading,
  type ContentRenderer,
  type ContentRendererProps,
  type ContentSource,
} from "@orz/ui-content";
import {
  attachmentCard,
  audioContent,
  type HtmlContentOptions,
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
import { useQuery } from "@tanstack/react-query";
import { type ComponentType, createElement } from "react";
import { versionQuery } from "@/api/queries.ts";
import { viewHrefFromDownload } from "@/lib/attachment-refs.ts";
import { frameSandbox } from "@/lib/usercontent.ts";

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

const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);

/**
 * An HTML page only when it is served as one, for the same reason as a PDF:
 * `/view` answers with the stored type, and an `.html` stored as
 * `application/octet-stream` (every file the CLI uploaded before T-27) never
 * becomes a page in the frame. No `mime` at all is an address whose type
 * todou cannot look up — a file on another card of the project — and is left
 * to the renderer's own reading of the name, as the viewer always did; its
 * source is still one switch away if the guess is wrong.
 */
export function servedAsHtml(renderer: ContentRenderer): ContentRenderer {
  return narrowed(
    renderer,
    (source) =>
      source.kind === "file" &&
      (source.mime === undefined ||
        HTML_TYPES.has(source.mime.split(";")[0].trim().toLowerCase())),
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

type HtmlFile = Parameters<NonNullable<HtmlContentOptions["src"]>>[0];

// Without `src` a file uploaded under a generic type would frame its
// `/download` address, which the browser saves instead of showing.
const htmlSrc = (file: HtmlFile) => viewHrefFromDownload(file.url ?? "");

function componentOf(
  renderer: ContentRenderer,
): Promise<ComponentType<ContentRendererProps>> {
  return renderer.Component !== undefined
    ? Promise.resolve(renderer.Component)
    : renderer.loadComponent();
}

/**
 * HTML files in the viewer and in a body's card, under the sandbox this
 * deployment allows them (T-873): the user content site's where it has one,
 * `allow-scripts` alone otherwise. Two `htmlContent`s, so the sandbox option
 * reads no state of the app's, and this picks one by `/api/version`. Nothing
 * is framed before the answer: framed under `allow-scripts` and then sent to
 * the site, the page would run there on an opaque origin and be refused every
 * file it loads.
 */
export function deploymentHtmlContent(): ContentRenderer {
  const opaque = htmlContent({ src: htmlSrc });
  const own = htmlContent({
    src: htmlSrc,
    sandbox: (file) => frameSandbox(htmlSrc(file), true),
  });
  return {
    name: opaque.name,
    accepts: (source, placement) => opaque.accepts(source, placement),
    ...(opaque.display === undefined ? {} : { display: opaque.display }),
    loadComponent: async () => {
      const [Opaque, Own] = await Promise.all([
        componentOf(opaque),
        componentOf(own),
      ]);
      return function DeploymentHtml(props: ContentRendererProps) {
        const version = useQuery(versionQuery);
        if (version.isPending) {
          return createElement(ContentLoading, { className: props.className });
        }
        const usercontent = version.data?.usercontent_origin !== undefined;
        return createElement(usercontent ? Own : Opaque, props);
      };
    },
  };
}

/** The first renderer that accepts a source draws it, so the narrow go first. */
export const CONTENT_RENDERERS: readonly ContentRenderer[] = [
  mermaidContent,
  attachmentCard(),
  imageContent(),
  videoContent(),
  audioContent(),
  servedAsPdf(pdfContent()),
  servedAsHtml(deploymentHtmlContent()),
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
