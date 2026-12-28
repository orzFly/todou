import { Button } from "@orz/ui/components/button";
import { Input } from "@orz/ui/components/input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@orz/ui/components/popover";
import {
  SelectionAction,
  SelectionActionProvider,
  useSelectionRegion,
} from "@orz/ui/components/selection-action";
import { POINTER_FINE, useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { MessageSquarePlusIcon } from "lucide-react";
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { VERBATIM_FIELD } from "@/lib/composed-input.ts";
import { type PierreLines, sourcePassages } from "@/lib/source-passages.ts";
import {
  type PassageSurface,
  type Passages,
  passageQuery,
} from "@/lib/spec-passages.ts";

/** The page's own, which a document drawn anywhere else has none of. */
export const PassagesContext = createContext<Passages | null>(null);

/** Keeps a surface on the page's list for as long as `make` stays the same. */
export function usePassageSurface(make: () => PassageSurface | null) {
  const passages = useContext(PassagesContext);
  useLayoutEffect(() => {
    const surface = passages === null ? null : make();
    return surface === null ? undefined : passages?.register(surface);
  }, [passages, make]);
}

/**
 * Puts one file that pierre draws on the page's list. `rootRef` goes round it
 * and `onDrawn` hears of every drawing; a file with no `onStage` stays out.
 */
export function useSourcePassage({
  path,
  body,
  onStage,
}: {
  path: string;
  body: string;
  onStage?: (range: { start: number; end: number; old: boolean }) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const lines = useRef<PierreLines | null>(null);
  const stage = useRef(onStage);
  useLayoutEffect(() => {
    stage.current = onStage;
  });
  const mayStage = onStage !== undefined;
  usePassageSurface(
    useCallback(() => {
      const root = rootRef.current;
      if (root === null || !mayStage) return null;
      return sourcePassages({
        root,
        path,
        body,
        drawn: () => lines.current,
        stage: (range) => stage.current?.(range),
      });
    }, [path, body, mayStage]),
  );
  const onDrawn = useCallback(
    (instance: unknown, phase: "mount" | "update" | "unmount") => {
      lines.current = phase === "unmount" ? null : (instance as PierreLines);
    },
    [],
  );
  return { rootRef, onDrawn };
}

export function PassageButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  const pointerFine = useMediaQuery(POINTER_FINE);
  return (
    <Button size={pointerFine ? "sm" : "lg"} onClick={onClick}>
      <MessageSquarePlusIcon />
      Comment {label}
    </Button>
  );
}

/** The button a pointer's selection brought up, which `c` presses as well. */
export function OfferedPassage({
  label,
  at,
  onClick,
}: {
  label: string;
  /** Where the selection starts. */
  at: Node;
  onClick: () => void;
}) {
  const passages = useContext(PassagesContext);
  const press = useRef(onClick);
  useLayoutEffect(() => {
    press.current = onClick;
  });
  useEffect(() => passages?.offer(() => press.current(), at), [passages, at]);
  return <PassageButton label={label} onClick={onClick} />;
}

/** In front of a document; see `setGate`. Nowhere on the page to scroll to. */
export function PassageGate() {
  const passages = useContext(PassagesContext);
  return passages === null ? null : (
    // biome-ignore lint/a11y/noStaticElementInteractions: it holds the focus for no longer than it takes to hand it on
    <span
      ref={passages.setGate}
      tabIndex={-1}
      className="fixed top-1/2"
      data-passage-gate=""
      onFocus={passages.throughGate}
    />
  );
}

/**
 * The files of the source view, over which the place of the keyboard brings
 * up the button it has in the rendered one. A pointer comments there by the
 * line numbers, so a selection it makes in the text is offered nothing.
 */
export function SourcePassages({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <SelectionActionProvider>
      <SourceRegion className={className}>{children}</SourceRegion>
    </SelectionActionProvider>
  );
}

function SourceRegion({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const passages = useContext(PassagesContext);
  const region = useSelectionRegion(null);
  return (
    <div ref={region} className={className}>
      <PassageGate />
      {children}
      {passages !== null && (
        <SelectionAction<null>>
          {(selection) => {
            const own = passages.ownTarget(selection);
            return own === null ? null : (
              <PassageButton label={own.label} onClick={own.stage} />
            );
          }}
        </SelectionAction>
      )}
    </div>
  );
}

/** What moving by the keys says aloud: the focus says the text, not the lines. */
export function PassageStatus({ passages }: { passages: Passages }) {
  const { said } = useSyncExternalStore(
    passages.subscribe,
    passages.getSnapshot,
  );
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}

/**
 * Says where a comment goes instead of pointing at it: by its lines, or by
 * words that are in it. What it finds is shown in the document as it is typed.
 */
export function PassageFinder({
  passages,
  open,
  onOpenChange,
  anchor,
}: {
  passages: Passages;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What it hangs from, and gives the focus back to. */
  anchor: RefObject<HTMLElement | null>;
}) {
  const staged = useRef(false);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        align="end"
        aria-label="Comment on a passage"
        className="todou-passage-finder w-80"
        onOpenAutoFocus={() => {
          staged.current = false;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The comment's own box has the focus by now.
          if (!staged.current) anchor.current?.focus();
        }}
      >
        <FinderForm
          passages={passages}
          onStage={() => {
            staged.current = true;
            onOpenChange(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function FinderForm({
  passages,
  onStage,
}: {
  passages: Passages;
  onStage: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const matches = useMemo(() => {
    const query = passageQuery(typed);
    return query === null ? null : passages.find(query);
  }, [passages, typed]);
  const match = matches?.[at];
  useEffect(() => match?.show(), [match]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (matches === null || matches.length === 0) return;
    const by = event.key === "ArrowDown" ? 1 : matches.length - 1;
    setAt((at + by) % matches.length);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (match === undefined) return;
        passages.choose(match);
        onStage();
      }}
    >
      <Input
        aria-label="Lines or words"
        // Approved on T-1164: nothing else on the screen says how to write a
        // range.
        placeholder="120-128, or words"
        {...VERBATIM_FIELD}
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div className="todou-passage-finder-foot flex items-center">
        <span role="status" className="todou-passage-finder-count">
          {matches === null
            ? ""
            : matches.length === 0
              ? "No match"
              : matches.length > 1
                ? `${at + 1}/${matches.length}`
                : ""}
          {match !== undefined && (
            <span className="sr-only"> {match.label}</span>
          )}
        </span>
        <Button
          type="submit"
          size="sm"
          className="ml-auto touch:h-field-touch"
          disabled={match === undefined}
        >
          Comment{" "}
          {match !== undefined && (
            <>
              {match.path !== "" && `${match.path} `}
              {match.label}
            </>
          )}
        </Button>
      </div>
    </form>
  );
}
