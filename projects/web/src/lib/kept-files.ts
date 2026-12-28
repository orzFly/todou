/**
 * Files put in a comment box and not uploaded yet, kept in this browser
 * (T-1231). The draft that places them is in `localStorage`, which holds no
 * files; its placeholders name them by the keys used here.
 *
 * Nothing here throws. A file the browser does not keep, for want of room or
 * of a database, is one a reload takes, and the draft comes back without it.
 */

type KeptFile = { key: string; file: Blob; name: string; at: number };

const STORE = "files";
/** How long a file that no draft names stays: it may be one just put in. */
const UNNAMED_FOR = 24 * 60 * 60 * 1000;

function database(): IDBFactory | null {
  try {
    return typeof indexedDB === "undefined" ? null : indexedDB;
  } catch {
    return null;
  }
}

/** Whether there is anywhere to keep one, without waiting for it. */
export const keepsFiles = (): boolean => database() !== null;

let opening: Promise<IDBDatabase | null> | undefined;

function opened(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    const factory = database();
    if (factory === null) return resolve(null);
    try {
      const request = factory.open("todou.drafts", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(STORE, { keyPath: "key" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function run<T>(
  mode: IDBTransactionMode,
  act: (store: IDBObjectStore) => IDBRequest<T>,
  again = true,
): Promise<T | undefined> {
  const db = await opened();
  if (db === null) return undefined;
  try {
    return await new Promise((resolve) => {
      const transaction = db.transaction(STORE, mode);
      const request = act(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => resolve(undefined);
    });
  } catch {
    // iOS closes the database of a page it has put to sleep.
    opening = undefined;
    return again ? run(mode, act, false) : undefined;
  }
}

export async function keepFile(key: string, file: File): Promise<void> {
  const kept: KeptFile = { key, file, name: file.name, at: Date.now() };
  await run("readwrite", (store) => store.put(kept));
}

export async function keptFile(key: string): Promise<File | null> {
  const kept = await run<KeptFile | undefined>("readonly", (store) =>
    store.get(key),
  );
  if (kept === undefined) return null;
  return new File([kept.file], kept.name, { type: kept.file.type });
}

export async function dropFile(key: string): Promise<void> {
  await run("readwrite", (store) => store.delete(key));
}

/** Clears out the files no draft names any more. */
export async function dropUnnamedFiles(
  named: (key: string) => boolean,
): Promise<void> {
  const all = await run<KeptFile[]>("readonly", (store) => store.getAll());
  for (const { key, at } of all ?? [])
    if (Date.now() - at > UNNAMED_FOR && !named(key)) await dropFile(key);
}
