import {
  type ContentRendererProps,
  ContentTitleBarControls,
  rawUrlOf,
  useContentTitleBar,
  useContentView,
} from "@orz/ui-content";
import {
  ContentSourceToggle,
  ContentTextGate,
  type FileSource,
} from "@orz/ui-content/attachment";
import { clsx } from "clsx";
import { type ComponentType, useMemo } from "react";
import { mailOf } from "@/lib/mail-part.ts";

/**
 * An HTML page drawn as the body of a mail that holds nothing else, by
 * `Message`, which draws mails, and beside it its source.
 */
export function mailPage(
  Message: ComponentType<ContentRendererProps>,
): ComponentType<ContentRendererProps> {
  return function MailPage({ source, placement, className, Next }) {
    const file = source.kind === "file" ? source : undefined;
    const slot = useContentTitleBar(source);
    const { view, setView } = useContentView(source, {
      initial: "rendered",
      rendered: true,
    });
    const name = file?.name ?? "";
    const url = file && rawUrlOf(file);
    const message = useMemo(
      (): FileSource => ({
        kind: "file",
        name,
        mime: "message/rfc822",
        load: async (signal) =>
          mailOf(await (await fetch(url ?? "", { signal })).blob()),
      }),
      [name, url],
    );
    if (file === undefined) return null;
    const asSource = view === "source";
    return (
      <>
        {slot !== undefined && (
          <ContentTitleBarControls slot={slot}>
            <ContentSourceToggle
              on={asSource}
              onToggle={() => setView(asSource ? "rendered" : "source")}
            />
          </ContentTitleBarControls>
        )}
        {asSource ? (
          <ContentTextGate file={file} placement={placement}>
            <Next source={source} placement={placement} className={className} />
          </ContentTextGate>
        ) : (
          <Message
            source={message}
            placement="viewer"
            className={clsx("todou-mail-page", className)}
            Next={Next}
          />
        )}
      </>
    );
  };
}
