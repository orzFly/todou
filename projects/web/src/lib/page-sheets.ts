/**
 * Puts the page's stylesheets on (`vite/late-sheets.ts`), once every one of
 * them is here or is known not to come. All in one task: none of the app is
 * ever drawn with some of them.
 *
 * The window's own `load` says so as well, which waits for all that the page
 * links to. A browser that told of no stylesheet that applies to nothing would
 * otherwise leave the reader at the opening screen for good.
 */
export async function wearSheets(): Promise<void> {
  const sheets = [
    ...document.querySelectorAll<HTMLLinkElement>("link[data-sheet]"),
  ];
  const each = Promise.all(
    sheets
      .filter((sheet) => sheet.dataset.sheet === "")
      .map(
        (sheet) =>
          new Promise((done) => {
            sheet.addEventListener("load", done, { once: true });
            sheet.addEventListener("error", done, { once: true });
          }),
      ),
  );
  const whole = new Promise((done) => {
    if (document.readyState === "complete") done(null);
    else window.addEventListener("load", done, { once: true });
  });
  await Promise.race([each, whole]);
  for (const sheet of sheets) sheet.media = "all";
}
