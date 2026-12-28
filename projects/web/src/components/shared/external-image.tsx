import { Button } from "@orz/ui/components/button";
import { EmptyState } from "@orz/ui/components/empty-state";
import { Frame } from "@orz/ui/components/frame";
import { LinkChip } from "@orz/ui/components/link-chip";
import {
  ContentTitleBarControls,
  type ContentTitleBarSlot,
} from "@orz/ui-content";
import { AttachmentViewerScope } from "@orz/ui-content/attachment";
import type { ElementProps, MarkdownPlugin } from "@orz/ui-markdown";
import { cls } from "@orz/ui-markdown/names";
import { MermaidImageProvider } from "@orz/ui-mermaid";
import { clsx } from "clsx";
import type { Element, ElementContent } from "hast";
import { ImageOffIcon } from "lucide-react";
import {
  type ComponentType,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  type ImageText,
  isExternal,
  useExternalImages,
  useImageAnswers,
} from "@/lib/external-content.ts";

/**
 * Keeps an image of another host's out of the document until the reader lets
 * it in (T-1021), standing in for it meanwhile. Outermost of the plugins, so
 * an address is seen as it was written, before anything draws from it.
 */

/** The text being drawn, for letting its images in; null where nobody said. */
export const ImageTextContext = createContext<ImageText | null>(null);

/** `text`, for what is drawn below and for what the viewer opens from there. */
export function ImageTextProvider({
  text,
  children,
}: {
  text: ImageText | null;
  children?: ReactNode;
}) {
  const wrap = useMemo(
    () => (opened: ReactNode) => (
      <ImageTextContext.Provider value={text}>
        {opened}
      </ImageTextContext.Provider>
    ),
    [text],
  );
  return wrap(
    <AttachmentViewerScope wrap={wrap}>{children}</AttachmentViewerScope>,
  );
}

/**
 * True where the text is one line of a row (an action): an image in it is
 * part of the sentence even when it is all of it.
 */
export const InlineTextContext = createContext(false);

const InsideLinkContext = createContext(false);

const NO_IMAGES: ReadonlySet<Element> = new Set();
/** The images of the block around that have a line of it to themselves. */
const OwnLineContext = createContext<ReadonlySet<Element>>(NO_IMAGES);

type Wrapped<Tag extends keyof React.JSX.IntrinsicElements> =
  ElementProps<Tag> & { Next: ComponentType<ElementProps<Tag>> };

/**
 * What an image says rather than loads, as React and as the tree name it.
 * Every other string attribute is taken for an address: a comparison carries
 * its other image in one, and a plugin still to come may carry another.
 */
const WORDS = /^(?:alt|title)$|-(?:alt|title)$|[a-z](?:Alt|Title)$/;

/** The attributes, of an element or a node of the tree, that lead to another host. */
function externalIn(attributes: object): [name: string, address: string][] {
  return Object.entries(attributes).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" &&
      !WORDS.test(entry[0]) &&
      isExternal(entry[1]),
  );
}

const isImage = (node: ElementContent): boolean =>
  node.type === "element" && node.tagName === "img";

function isExternalImage(node: ElementContent): node is Element {
  if (node.type !== "element" || node.tagName !== "img") return false;
  return externalIn(node.properties).length > 0;
}

function externalImagesUnder(node: Element | undefined): Element[] {
  return (node?.children ?? []).flatMap((child) => {
    if (child.type !== "element") return [];
    return isExternalImage(child) ? [child] : externalImagesUnder(child);
  });
}

const isBlank = (node: ElementContent) =>
  node.type === "comment" || (node.type === "text" && node.value.trim() === "");
const isBreak = (node: ElementContent) =>
  node.type === "element" && node.tagName === "br";

/**
 * The outside images in `node` whose line holds images and nothing else.
 * Judged from the tree alone and not from what has loaded, because it decides
 * between `<p>` and `<div>`: an element that changed as an image came in
 * would be rebuilt, and a selection in it lost (T-60).
 */
function ownLineImages(node: Element | undefined): ReadonlySet<Element> {
  const children = node?.children ?? [];
  if (!children.some(isExternalImage)) return NO_IMAGES;
  const found = new Set<Element>();
  let line: ElementContent[] = [];
  const end = () => {
    if (line.every((child) => isBlank(child) || isImage(child))) {
      for (const child of line) if (isExternalImage(child)) found.add(child);
    }
    line = [];
  };
  for (const child of children) {
    if (isBreak(child)) end();
    else line.push(child);
  }
  end();
  return found;
}

function useOwnLineImages(node: Element | undefined): ReadonlySet<Element> {
  const inline = useContext(InlineTextContext);
  return useMemo(
    () => (inline ? NO_IMAGES : ownLineImages(node)),
    [inline, node],
  );
}

/** A block that has room for a box, where an image has a line of its own. */
function roomIn<Tag extends "p" | "li" | "td" | "th">() {
  return function ImageRoom({ Next, node, ...props }: Wrapped<Tag>) {
    const images = useOwnLineImages(node);
    const next = (
      <Next {...({ node, ...props } as unknown as ElementProps<Tag>)} />
    );
    return images.size === 0 ? (
      next
    ) : (
      <OwnLineContext.Provider value={images}>{next}</OwnLineContext.Provider>
    );
  };
}

/** A box cannot stand in a `<p>`: orz's own stand-in for one, as embeds take. */
function ImageParagraph({ Next, node, ...props }: Wrapped<"p">) {
  const images = useOwnLineImages(node);
  if (images.size === 0) return <Next node={node} {...props} />;
  const { children, className, ...rest } = props;
  return (
    <div {...rest} className={clsx(cls("orz-markdown-paragraph"), className)}>
      {children}
    </div>
  );
}

function GatedImage({ Next, node, ...props }: Wrapped<"img">) {
  const external = externalIn(props);
  if (external.length === 0) return <Next node={node} {...props} />;
  return (
    <ExternalImage Next={Next} node={node} props={props} external={external} />
  );
}

function ExternalImage({
  Next,
  node,
  props,
  external,
}: {
  Next: ComponentType<ElementProps<"img">>;
  node: Element | undefined;
  props: Omit<ElementProps<"img">, "node">;
  external: readonly [name: string, address: string][];
}) {
  const text = useContext(ImageTextContext);
  const inLink = useContext(InsideLinkContext);
  const ownLine = useContext(OwnLineContext);
  const images = useExternalImages(
    text,
    external.map(([, address]) => address),
  );
  if (images.state === "settling") return null;
  if (images.state === "ready") {
    return (
      <Next
        node={node && withAddresses(node, images.resolve)}
        {...props}
        {...Object.fromEntries(
          external.map(([name, address]) => [name, images.resolve(address)]),
        )}
        referrerPolicy="no-referrer"
      />
    );
  }
  const labels = labelsOf(props, external);
  const load = images.open && (
    <LoadButton
      waiting={images.waiting}
      loading={images.state === "loading"}
      onLoad={images.open}
      inline={node === undefined || !ownLine.has(node)}
    />
  );
  const failed = images.state === "failed";
  if (node !== undefined && ownLine.has(node)) {
    return (
      // The line break that ends the image's line would leave a blank one
      // under a box; it is the image's again once that is drawn.
      <div
        data-annotation-ui=""
        className={clsx(cls("orz-markdown-embed"), "[&+br]:hidden")}
      >
        <Frame inset className={props.className}>
          <EmptyState
            icon={ImageOffIcon}
            title={[labels.name, labels.host].filter(Boolean).join(" · ")}
            action={load}
            className="todou-external-image-empty [&_p]:m-0"
          >
            {failed && FAILURE}
          </EmptyState>
        </Frame>
      </div>
    );
  }
  return (
    <span data-annotation-ui="">
      <LinkChip
        asChild
        boxed={!inLink}
        icon={ImageOffIcon}
        className={clsx(
          "todou-external-image-chip",
          inLink && "todou-external-image-chip--place-link",
          props.className,
        )}
      >
        <span>{labels.name || labels.host}</span>
      </LinkChip>
      {/* A link holds no button: its own wrapper puts this after it. */}
      {!inLink && <InlineLoad failed={failed}>{load}</InlineLoad>}
    </span>
  );
}

const FAILURE = "Couldn't load the image";

function InlineLoad({
  failed,
  children,
}: {
  failed: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {failed && (
        // After a press of Load, which stays where it is (T-1165).
        <span role="status" className="todou-external-image-failure ms-1.5">
          {FAILURE}
        </span>
      )}
      {children}
    </>
  );
}

function LoadButton({
  waiting,
  loading,
  onLoad,
  inline,
}: {
  waiting: number;
  loading: boolean;
  onLoad: () => void;
  inline: boolean;
}) {
  return (
    <Button
      type="button"
      size={inline ? "xs" : "sm"}
      variant={inline ? "ghost" : "outline"}
      disabled={loading}
      // `-my-1`: the line it stands in keeps its height.
      className={inline ? "-my-1 ms-1 align-baseline" : undefined}
      onClick={(event: MouseEvent) => {
        // The option row and the fold this may sit in take a click too.
        event.stopPropagation();
        onLoad();
      }}
    >
      {waiting > 1 ? `Load all ${waiting}` : "Load"}
    </Button>
  );
}

/** A link around outside images: their Load goes behind it, as it cannot hold one. */
function LinkAroundImages({ Next, node, ...props }: Wrapped<"a">) {
  const images = useMemo(() => externalImagesUnder(node), [node]);
  if (images.length === 0) return <Next node={node} {...props} />;
  return (
    <>
      <InsideLinkContext.Provider value={true}>
        <Next node={node} {...props} />
      </InsideLinkContext.Provider>
      <LinkLoad images={images} />
    </>
  );
}

function LinkLoad({ images: nodes }: { images: readonly Element[] }) {
  const text = useContext(ImageTextContext);
  const images = useExternalImages(
    text,
    nodes.flatMap((node) =>
      externalIn(node.properties).map(([, address]) => address),
    ),
  );
  if (
    images.open === undefined ||
    images.state === "settling" ||
    images.state === "ready"
  ) {
    return null;
  }
  return (
    <span data-annotation-ui="">
      <InlineLoad failed={images.state === "failed"}>
        <LoadButton
          waiting={images.waiting}
          loading={images.state === "loading"}
          onLoad={images.open}
          inline
        />
      </InlineLoad>
    </span>
  );
}

const NO_HREFS: readonly string[] = [];

/**
 * A diagram, or two compared, without the images the reader has not let in:
 * drawn with a gap for each, and those listed under it with one Load, or in
 * `status` where a viewer lends its footer. `drawing` is what is drawn, so
 * that another one starts the list over.
 */
export function DiagramImages({
  text,
  drawing,
  status,
  children,
}: {
  text: ImageText | null;
  drawing: string;
  status?: ContentTitleBarSlot;
  children?: ReactNode;
}) {
  const answer = useImageAnswers(text);
  // biome-ignore lint/correctness/useExhaustiveDependencies: see `drawing`
  const asked = useMemo(() => new Set<string>(), [drawing]);
  const [seen, setSeen] = useState({ asked, hrefs: NO_HREFS });
  // The drawing is asked which images it has by letting it ask for them: its
  // own parser is the one reading of the source that cannot miss any. It asks
  // while it renders, when nothing else may be told.
  const resolve = useMemo(
    () => (href: string) => {
      if (isExternal(href) && !asked.has(href)) {
        asked.add(href);
        queueMicrotask(() => setSeen({ asked, hrefs: [...asked] }));
      }
      return answer(href);
    },
    [answer, asked],
  );
  const hrefs = seen.asked === asked ? seen.hrefs : NO_HREFS;
  const left = hrefs.length > 0 && (
    <LeftOut
      text={text}
      hrefs={hrefs}
      // The footer keeps what it is lent to one line and to its full width.
      className={
        status === undefined
          ? "mt-2 flex"
          : "inline-flex max-w-[calc(100vw-9rem)] whitespace-normal align-middle sm:max-w-[min(60vw,45rem)]"
      }
    />
  );
  return (
    <>
      <MermaidImageProvider resolve={resolve}>{children}</MermaidImageProvider>
      {status === undefined ? (
        left
      ) : (
        <ContentTitleBarControls slot={status}>{left}</ContentTitleBarControls>
      )}
    </>
  );
}

function LeftOut({
  text,
  hrefs,
  className,
}: {
  text: ImageText | null;
  hrefs: readonly string[];
  className: string;
}) {
  const images = useExternalImages(text, hrefs);
  if (images.state === "settling" || images.state === "ready") return null;
  return (
    <span
      data-annotation-ui=""
      className={clsx(
        "todou-external-image-left-out flex-wrap items-center",
        className,
      )}
    >
      {hrefs.map((href) => (
        <LeftOutImage key={href} text={text} href={href} />
      ))}
      {images.open !== undefined && (
        <LoadButton
          waiting={images.waiting}
          loading={images.state === "loading"}
          onLoad={images.open}
          inline
        />
      )}
    </span>
  );
}

/** One image a drawing lacks. Fetches it too, once it may be. */
function LeftOutImage({
  text,
  href,
}: {
  text: ImageText | null;
  href: string;
}) {
  const { state } = useExternalImages(text, [href]);
  if (state === "settling" || state === "ready") return null;
  const { name, host } = labelsOf({}, [["href", href]]);
  return (
    <span>
      <LinkChip
        asChild
        boxed
        icon={ImageOffIcon}
        className="todou-external-image-chip"
      >
        <span>{name || host}</span>
      </LinkChip>
      <InlineLoad failed={state === "failed"}>{null}</InlineLoad>
    </span>
  );
}

/** What stands for the image: the author's words, else the file's name. */
function labelsOf(
  props: object,
  external: readonly [name: string, address: string][],
): { name: string; host: string } {
  const words = Object.entries(props).flatMap(([name, value]) =>
    /(?:^|-)alt$/.test(name) && typeof value === "string" ? [value.trim()] : [],
  );
  // Of the two images in one, the other's words come second and it is the
  // older: `before → after`.
  const said = [...new Set(words.reverse())].filter((word) => word !== "");
  const names =
    said.length > 0 ? said : external.map(([, address]) => fileName(address));
  const hosts = new Set(
    external.map(([, address]) => new URL(address, location.href).host),
  );
  return {
    name: [...new Set(names)].filter((name) => name !== "").join(" → "),
    host: [...hosts].join(", "),
  };
}

function fileName(address: string): string {
  const last = new URL(address, location.href).pathname.split("/").at(-1) ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** `node` with its addresses replaced: a comparison reads its pair off it. */
function withAddresses(
  node: Element,
  resolve: (address: string) => string,
): Element {
  return {
    ...node,
    properties: {
      ...node.properties,
      ...Object.fromEntries(
        externalIn(node.properties).map(([name, address]) => [
          name,
          resolve(address),
        ]),
      ),
    },
  };
}

/** Goes ahead of every other plugin, a host's own included. */
export const IMAGE_GATE: MarkdownPlugin = {
  name: "external-images",
  components: {
    img: GatedImage,
    a: LinkAroundImages,
    p: roomIn<"p">(),
    li: roomIn<"li">(),
    td: roomIn<"td">(),
    th: roomIn<"th">(),
  },
};

/** Goes behind them: a paragraph another plugin rebuilt is no `<p>` already. */
export const IMAGE_GATE_PARAGRAPHS: MarkdownPlugin = {
  name: "external-image-paragraphs",
  components: { p: ImageParagraph },
};
