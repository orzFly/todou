// First, so the app's stylesheet is in <head> before the theme store
// appends its rule: the two tie on specificity and the later one wins.
import "./styles.css";
import { ThemeProvider } from "@orz/ui/theme";
import { CodeWorkerProvider } from "@orz/ui-code";
import { ContentRenderers } from "@orz/ui-content";
import { CompareModeProvider } from "@orz/ui-content/compare";
import { MermaidImageProvider } from "@orz/ui-mermaid";
import PierreWorker from "@pierre/diffs/worker/worker.js?worker";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/api/queries.ts";
import { CONTENT_RENDERERS } from "@/lib/content-renderers.ts";
import { reloadFramesWhenAsked } from "@/lib/frame-reload.ts";
import { closeOpeningScreen } from "@/lib/opening-screen.ts";
import { trackPageScrollbarWidth } from "@/lib/page-scrollbar.ts";
import { wearSheets } from "@/lib/page-sheets.ts";
import { themeStore } from "@/lib/theme-store.ts";
import { holdFormsForWords, watchWords } from "@/lib/unfinished-word.ts";
import { router } from "@/router.tsx";

// Before anything is drawn, or measured.
await wearSheets();

trackPageScrollbarWidth();
reloadFramesWhenAsked();
watchWords(document);
holdFormsForWords(document);

// The first fence in a language compiles its grammar, 520 ms for TypeScript
// at 4× CPU throttling: in a worker that stays off the page's first load
// (T-602).
function newPierreWorker(): Worker {
  return new PierreWorker();
}

const noImage = () => null;

const root = document.getElementById("root");
if (root) {
  closeOpeningScreen(root);
  createRoot(root).render(
    <StrictMode>
      <ThemeProvider store={themeStore}>
        <CodeWorkerProvider workerFactory={newPierreWorker}>
          {/* A document card embeds one level deep; the documents inside
              it show their own documents as links. */}
          <ContentRenderers renderers={CONTENT_RENDERERS} maxDepth={1}>
            {/* One comparison mode for the whole app, as it has always
                been: switching one comparison switches every other. */}
            <CompareModeProvider>
              {/* A diagram drawn by any way but the renderer's or the spec
                  comparison's has nobody to ask for its images (T-1021). */}
              <MermaidImageProvider resolve={noImage}>
                <QueryClientProvider client={queryClient}>
                  <RouterProvider router={router} />
                </QueryClientProvider>
              </MermaidImageProvider>
            </CompareModeProvider>
          </ContentRenderers>
        </CodeWorkerProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}
