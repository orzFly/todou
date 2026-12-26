import { CodeDiffBlock, FenceFrame, fenceFilename } from "@orz/ui-code";
import { DEFAULT_COMPARE_LABELS } from "@orz/ui-content/compare";
import {
  type ElementProps,
  type FenceProps,
  fenceTitle,
  type MarkdownPlugin,
} from "@orz/ui-markdown";
import { PAIR_ATTR, pairLabel } from "@orz/ui-markdown/lib/rehype-image-pairs";
import { cls } from "@orz/ui-markdown/names";
import { MermaidCompare } from "@orz/ui-mermaid";
import { type ComponentType, createContext, useContext } from "react";
import { useSwapSide } from "@/components/issue/attachment-markdown.tsx";
import {
  DiagramImages,
  ImageTextContext,
} from "@/components/shared/external-image.tsx";
import { useMarkdownPage } from "@/components/shared/markdown-view.tsx";
import { SwappedEmbed } from "@/components/spec/swapped-embed.tsx";
import { isSwapImgNode } from "@/lib/block-embeds.ts";
import {
  DEL_IMG_CLASS,
  INS_BLOCK_CLASS,
  SWAP_ALT_ATTR,
  SWAP_PLACE_ATTR,
  SWAP_SRC_ATTR,
  type SwapPlace,
} from "@/lib/rehype-decorations.ts";
import { FENCE_BASELINE_ATTR } from "@/lib/rehype-fence-baselines.ts";

/**
 * The baseline body of each code block edited in place, by the source line
 * it opens on (T-343). A context rather than the plugin's closure, so the
 * baseline changing with the compared version leaves the fence wrapper — and
 * so every mounted fence — alone.
 */
export const FenceBaselinesContext = createContext<
  ReadonlyMap<number, string> | undefined
>(undefined);

/** The baseline body of the one code block inside, where the pass says it. */
const FenceBaselineContext = createContext<string | undefined>(undefined);

/** What a swapped image's or diagram's two sides are called (T-722). */
export const CompareLabelsContext = createContext(DEFAULT_COMPARE_LABELS);

/** Whether the document around folds away the blocks that did not change. */
export const FoldUnchangedContext = createContext(false);

/**
 * A fence the compared version edited in place, drawn as the diff of its two
 * versions; any other fence goes on to the registry.
 */
function SpecFence({
  Next,
  ...fence
}: FenceProps & { Next: ComponentType<FenceProps> }) {
  const baselines = useContext(FenceBaselinesContext);
  const own = useContext(FenceBaselineContext);
  const labels = useContext(CompareLabelsContext);
  const images = useContext(ImageTextContext);
  const baseline =
    own ?? (fence.loc === null ? undefined : baselines?.get(fence.loc.start));
  if (baseline === undefined) return <Next {...fence} />;
  const title = fenceTitle(fence.meta);
  // A changed diagram is drawn as its two versions side by side (T-724). A
  // changed patch stays a source diff: a diff of a diff only reads as text.
  if (fence.lang?.toLowerCase() === "mermaid") {
    return (
      <DiagramImages text={images} drawing={`${baseline}\n\n${fence.code}`}>
        <MermaidCompare
          before={baseline}
          after={fence.code}
          labels={labels}
          title={title}
        />
      </DiagramImages>
    );
  }
  return (
    <FenceFrame text={fence.code} lang={fence.lang} title={title}>
      <CodeDiffBlock
        filename={fenceFilename(fence.lang)}
        before={baseline}
        after={fence.code}
      />
    </FenceFrame>
  );
}

/** Hands the baseline `rehypeFenceBaselines` left around a fence to it. */
function FenceBaseline({
  Next,
  node,
  children,
  ...props
}: ElementProps<"div"> & { Next: ComponentType<ElementProps<"div">> }) {
  const baseline = (props as Record<string, unknown>)[FENCE_BASELINE_ATTR];
  if (typeof baseline !== "string") {
    return (
      <Next node={node} {...props}>
        {children}
      </Next>
    );
  }
  return (
    <FenceBaselineContext.Provider value={baseline}>
      {children}
    </FenceBaselineContext.Provider>
  );
}

const MARKED = new RegExp(`\\b(?:${INS_BLOCK_CLASS}|${DEL_IMG_CLASS})\\b`);

/**
 * An embed marked as new or as gone by itself, in a table's cell or in a
 * paragraph that stayed. The mark is a box around it: the frame, the picture
 * or the link it is drawn as has corners and a ground of its own. A picture a
 * table lost is the one that wears its class, which says how high it may be.
 */
function MarkedImage({
  slug,
  issueNumber,
  embed: { className, ...embed },
  Next,
}: {
  slug: string;
  issueNumber: number;
  embed: ElementProps<"img">;
  Next: ComponentType<ElementProps<"img">>;
}) {
  const { src = "", alt = "" } = embed;
  const { picture } = useSwapSide(slug, issueNumber, { src, alt });
  if (picture && className?.includes(DEL_IMG_CLASS)) {
    return <Next {...embed} className={className} />;
  }
  return (
    <span className={className}>
      <Next {...embed} />
    </span>
  );
}

/**
 * An embed the compared version replaced, drawn from both (T-722, T-1037).
 * Where it is one side of a pair the author wrote, the pair's own tags name
 * the sides (T-767).
 */
function SpecImage({
  Next,
  node,
  ...marked
}: ElementProps<"img"> & { Next: ComponentType<ElementProps<"img">> }) {
  const page = useMarkdownPage();
  const pageLabels = useContext(CompareLabelsContext);
  const fold = useContext(FoldUnchangedContext);
  const {
    [SWAP_SRC_ATTR]: swapSrc,
    [SWAP_ALT_ATTR]: swapAlt,
    [SWAP_PLACE_ATTR]: place,
    ...props
  } = marked as typeof marked & Record<string, unknown>;
  if (page?.issueNumber === undefined) {
    return <Next node={node} {...marked} />;
  }
  if (typeof swapSrc !== "string") {
    return MARKED.test(marked.className ?? "") ? (
      <MarkedImage
        slug={page.slug}
        issueNumber={page.issueNumber}
        embed={{ node, ...marked }}
        Next={Next}
      />
    ) : (
      <Next node={node} {...marked} />
    );
  }
  const before = {
    src: swapSrc,
    alt: typeof swapAlt === "string" ? swapAlt : "",
  };
  const after = { src: props.src ?? "", alt: props.alt ?? "" };
  const labels =
    (props as Record<string, unknown>)[PAIR_ATTR] === undefined
      ? pageLabels
      : {
          before: pairLabel(
            before.alt,
            before.src,
            DEFAULT_COMPARE_LABELS.before,
          ),
          after: pairLabel(after.alt, after.src, DEFAULT_COMPARE_LABELS.after),
        };
  return (
    <SwappedEmbed
      slug={page.slug}
      issueNumber={page.issueNumber}
      before={before}
      after={after}
      labels={labels}
      place={place as SwapPlace}
      foldUnchanged={fold}
      elements={EMBEDDED_ELEMENTS}
      embed={{ node, ...props }}
      Next={Next}
    />
  );
}

/**
 * A comparison is block content, which HTML forbids inside `<p>`: a paragraph
 * holding a swapped embed is a `<div>` with the paragraph's typography.
 */
function SpecParagraph({
  Next,
  node,
  ...props
}: ElementProps<"p"> & { Next: ComponentType<ElementProps<"p">> }) {
  if (!(node?.children ?? []).some(isSwapImgNode)) {
    return <Next node={node} {...props} />;
  }
  const { children, className, ...rest } = props;
  return (
    // A decoration class on the paragraph (a wholly-new pair, T-767) joins
    // this one rather than replacing it.
    <div
      {...rest}
      className={[cls("orz-markdown-paragraph"), className]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>
  );
}

/**
 * The review's own elements, for the document under review alone: a file it
 * embeds is drawn without them. Module-level, so nothing the review does
 * remounts an element (T-60).
 */
export const SPEC_ELEMENTS: MarkdownPlugin = {
  name: "spec-elements",
  inherited: false,
  components: { img: SpecImage, p: SpecParagraph },
  fence: SpecFence,
};

/** The same for an embedded document drawn as what changed in it. */
const EMBEDDED_ELEMENTS: MarkdownPlugin = {
  ...SPEC_ELEMENTS,
  components: { ...SPEC_ELEMENTS.components, div: FenceBaseline },
};
