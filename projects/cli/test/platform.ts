/**
 * Runs `body` with `process.platform` reading as `platform`. Paths keep this
 * host's rules: `node:path` chose its half when it loaded.
 */
export async function withPlatform<T>(
  platform: NodeJS.Platform,
  body: () => Promise<T>,
): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...own, value: platform });
  try {
    return await body();
  } finally {
    Object.defineProperty(process, "platform", own as PropertyDescriptor);
  }
}
