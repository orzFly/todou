// node:os for the neko build. libuv answers all three for both runtimes, with
// the same environment lookups ($HOME, $TMPDIR and its fallbacks).
export function homedir(): string {
  return neko.homeDir;
}

export function tmpdir(): string {
  return neko.tmpDir;
}

export function hostname(): string {
  return neko.hostName;
}
