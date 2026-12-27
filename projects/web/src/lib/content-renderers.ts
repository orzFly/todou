import { ansiContent, logContent } from "@orz/ui-ansi";
import { codeContent, patchContent } from "@orz/ui-code";
import {
  ContentLoading,
  type ContentRenderer,
  type ContentRendererProps,
  type ContentSource,
  ContentTitleBarControls,
  useContentStatusBar,
  useContentTitleBar,
} from "@orz/ui-content";
import {
  attachmentCard,
  audioContent,
  type FileSource,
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
import {
  type ComponentType,
  createElement,
  Fragment,
  useContext,
  useMemo,
} from "react";
import { versionQuery } from "@/api/queries.ts";
import {
  DiagramImages,
  IMAGE_GATE,
  IMAGE_GATE_PARAGRAPHS,
  ImageTextContext,
  ImageTextProvider,
} from "@/components/shared/external-image.tsx";
import { mailPage } from "@/components/shared/mail-page.tsx";
import { NetworkToggle } from "@/components/shared/network-toggle.tsx";
import { variantHref } from "@/lib/attachment-refs.ts";
import {
  attachmentImages,
  useHtmlNetwork,
  withNetwork,
} from "@/lib/external-content.ts";
import { isMailPart, mailPartHref } from "@/lib/mail-part.ts";
import {
  previewFrameSrc,
  stagedFiles,
  usePreviewFrame,
} from "@/lib/staged-preview.ts";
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
 * downloads the file. A mail's part is at an address typed by what it is.
 */
export function servedAsPdf(renderer: ContentRenderer): ContentRenderer {
  return narrowed(
    renderer,
    (source) =>
      source.kind === "file" &&
      (source.mime === "application/pdf" || isMailPart(source.url)),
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

// Without `src` it frames the address a new tab has, and that of a file not
// sent yet is a page of todou's, which nothing may frame.
const pdfSrc = ({ url = "" }: HtmlFile) => variantHref(url, "view");

// Without `src` a file uploaded under a generic type would frame its
// `/download` address, which the browser saves instead of showing, and one
// not sent yet its object URL.
const htmlSrc = ({ url = "" }: HtmlFile) =>
  stagedFiles.has(url) ? previewFrameSrc(url) : variantHref(url, "view");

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
 * the opaque one otherwise. One `htmlContent` per combination, so its
 * options read no state of the app's, and this picks one by `/api/version`
 * and by whether the reader opened the file's network (T-1021). Nothing is
 * framed before those answers: framed under the opaque one and then sent to
 * the site, the page would run there on an opaque origin and be refused every
 * file it loads.
 */
export function deploymentHtmlContent(): ContentRenderer {
  const variant = (usercontent: boolean, external: boolean) =>
    htmlContent({
      src: (file) =>
        external ? withNetwork(htmlSrc(file)) : (htmlSrc(file) as string),
      // By the address without the parameter: `frameSandbox` knows an
      // attachment by its whole address.
      sandbox: (file) => frameSandbox(htmlSrc(file), usercontent),
    });
  const variants = [
    [variant(false, false), variant(false, true)],
    [variant(true, false), variant(true, true)],
  ] as const;
  const [[plain]] = variants;
  return {
    name: plain.name,
    // Not a mail's part either as what comes after `mailPartContent`, which
    // hands the part on to have its source shown.
    accepts: (source, placement) =>
      !(source.kind === "file" && isMailPart(source.url)) &&
      plain.accepts(source, placement),
    ...(plain.display === undefined ? {} : { display: plain.display }),
    loadComponent: async () => {
      const [opaque, own] = await Promise.all(
        variants.map((pair) => Promise.all(pair.map(componentOf))),
      );
      return function DeploymentHtml(props: ContentRendererProps) {
        const version = useQuery(versionQuery);
        const { source } = props;
        const titleBar = useContentTitleBar(source);
        const url = source.kind === "file" ? source.url : undefined;
        const network = useHtmlNetwork(url);
        usePreviewFrame(url, stagedFiles.get(url ?? ""));
        if (version.isPending || network?.settled === false) {
          return createElement(ContentLoading, { className: props.className });
        }
        const on = network?.on ?? false;
        const usercontent = version.data?.usercontent_origin !== undefined;
        const Page = (usercontent ? own : opaque)?.[
          on ? 1 : 0
        ] as ComponentType<ContentRendererProps>;
        return createElement(
          Fragment,
          null,
          network !== null &&
            titleBar !== undefined &&
            createElement(
              ContentTitleBarControls,
              { slot: titleBar },
              createElement(NetworkToggle, {
                on,
                onToggle: network.toggle,
              }),
            ),
          // A frame of its own each way. One whose `src` changed would add
          // to the history, and Back would step the frame and not the page.
          createElement(Page, { key: on ? "open" : "closed", ...props }),
        );
      };
    },
  };
}

/**
 * An HTML part of a mail, drawn by what draws the body of one: the same sender
 * wrote both, so it runs no script and loads nothing from another host either,
 * and has no switch for that (T-1062).
 */
export function mailPartContent(): ContentRenderer {
  const page = servedAsHtml(htmlContent());
  return {
    name: "mail-part",
    accepts: (source, placement) =>
      source.kind === "file" &&
      isMailPart(source.url) &&
      page.accepts(source, placement),
    loadComponent: async () => mailPage(await componentOf(emlContent())),
  };
}

/**
 * Where a tab shows a part of a mail: on a page of todou's, as the viewer
 * draws it. A part the viewer cannot draw stays at its own address, where a
 * browser saves it.
 */
const mailPartTab = (part: FileSource) =>
  CONTENT_RENDERERS.some((renderer) => renderer.accepts(part, "viewer"))
    ? mailPartHref(part)
    : undefined;

/**
 * An embedded or opened markdown file, its outside images let in apart from
 * those of the text around it (T-1021): somebody else may have written it.
 * With no document around, as in the viewer, it gets the gate from here.
 */
export function gatedMarkdownContent(): ContentRenderer {
  const inner = markdownContent({
    plugins: [IMAGE_GATE, IMAGE_GATE_PARAGRAPHS],
  });
  const Inner = inner.Component as ComponentType<ContentRendererProps>;
  return {
    name: inner.name,
    accepts: (source, placement) => inner.accepts(source, placement),
    ...(inner.display === undefined ? {} : { display: inner.display }),
    Component: function MarkdownFile(props: ContentRendererProps) {
      const { source } = props;
      const url = source.kind === "file" ? source.url : undefined;
      const text = useMemo(() => attachmentImages(url), [url]);
      return createElement(
        ImageTextProvider,
        { text },
        createElement(Inner, props),
      );
    },
  };
}

/**
 * A diagram whose outside images wait for the reader (T-1021): a fence's with
 * those of the text it stands in, a file's apart, as an embedded document's.
 */
export function gatedMermaidContent(): ContentRenderer {
  const inner = mermaidContent;
  const Inner = inner.Component as ComponentType<ContentRendererProps>;
  return {
    name: inner.name,
    accepts: (source, placement) => inner.accepts(source, placement),
    ...(inner.display === undefined ? {} : { display: inner.display }),
    Component: function MermaidDiagram(props: ContentRendererProps) {
      const { source } = props;
      const around = useContext(ImageTextContext);
      const status = useContentStatusBar(source);
      const url = source.kind === "file" ? source.url : undefined;
      const own = useMemo(() => attachmentImages(url), [url]);
      return createElement(
        DiagramImages,
        {
          text: source.kind === "file" ? own : around,
          drawing: source.kind === "file" ? (url ?? source.name) : source.text,
          status,
        },
        createElement(Inner, props),
      );
    },
  };
}

/** The first renderer that accepts a source draws it, so the narrow go first. */
export const CONTENT_RENDERERS: readonly ContentRenderer[] = [
  gatedMermaidContent(),
  attachmentCard(),
  imageContent(),
  videoContent(),
  audioContent(),
  servedAsPdf(pdfContent({ src: pdfSrc })),
  mailPartContent(),
  servedAsHtml(deploymentHtmlContent()),
  emlContent({ viewHref: mailPartTab }),
  jsonContent,
  yamlContent,
  tomlContent,
  filesOnly(ansiContent),
  filesOnly(logContent),
  gatedMarkdownContent(),
  patchContent,
  codeContent,
];
