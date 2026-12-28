/**
 * Puts the page's stylesheets on (`vite/late-sheets.ts`), once every one of
 * them is here or is known not to come. All in one task: none of the app is
 * ever drawn with some of them.
 */
export async function wearSheets(): Promise<void> {
  const sheets = [
    ...document.querySelectorAll<HTMLLinkElement>("link[data-sheet]"),
  ];
  await Promise.all(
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
  for (const sheet of sheets) sheet.media = "all";
}
