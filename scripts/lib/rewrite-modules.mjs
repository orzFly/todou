/**
 * The page served one of the app's modules with a string in it replaced: a
 * self-test fault in the app's own code, out of reach of a page script.
 * The dev server serves each module as a file of its own, so the fault is
 * exactly the edit, and reaches only this page. Each rewrite notes whether
 * it found its string, so a fault that was never injected is not taken for
 * one no check caught.
 */
export async function rewriteModules(page, rewrites) {
  await page.send("Network.enable");
  await page.send("Network.setCacheDisabled", { cacheDisabled: true });
  await page.send("Fetch.enable", {
    patterns: rewrites.map(({ module }) => ({
      urlPattern: `*/${module}*`,
      requestStage: "Response",
    })),
  });
  page.on("Fetch.requestPaused", (event) => {
    void (async () => {
      const { requestId } = event;
      const rewrite = rewrites.find(({ module }) =>
        new URL(event.request.url).pathname.endsWith(`/${module}`),
      );
      try {
        if (!rewrite || event.responseStatusCode !== 200) {
          await page.send("Fetch.continueRequest", { requestId });
          return;
        }
        const { body, base64Encoded } = await page.send(
          "Fetch.getResponseBody",
          { requestId },
        );
        const text = base64Encoded
          ? Buffer.from(body, "base64").toString("utf8")
          : body;
        rewrite.applied = text.includes(rewrite.from);
        await page.send("Fetch.fulfillRequest", {
          requestId,
          responseCode: 200,
          // Not cached under its own validators, so no later page is
          // served the fault from the cache.
          responseHeaders: [
            ...event.responseHeaders.filter(
              ({ name }) =>
                !/^(etag|last-modified|cache-control|content-length)$/i.test(
                  name,
                ),
            ),
            { name: "Cache-Control", value: "no-store" },
          ],
          body: Buffer.from(text.replace(rewrite.from, rewrite.to)).toString(
            "base64",
          ),
        });
      } catch {
        // The page closed under it.
      }
    })();
  });
}
