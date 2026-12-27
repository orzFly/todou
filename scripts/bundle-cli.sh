#!/usr/bin/env bash
# The esbuild invocation, shared by scripts/build-cli.sh and the nix package so
# that the bundler flags exist in one place. Two copies drift silently: whoever
# edits one side gets no error from the other, and nix keeps shipping a bundle
# built to the old flags.
#
#   bundle-cli.sh [--runtime node|neko] <tree> <version> <outfile>
#   bundle-cli.sh --neko-flags <tree>
#
# `--runtime node`, the default, is todou.cjs. `--runtime neko` is the ESM
# bundle the single-file executables are compiled from (T-792).
# `--neko-flags` prints the neko flags one per line, for scripts that bundle a
# different entry with the same configuration (scripts/neko-conformance.mjs).
#
# `esbuild` is resolved from PATH rather than through `pnpm exec`, because the
# caller decides which copy runs — the lockfile's for release artifacts,
# nixpkgs' inside the nix build.
set -euo pipefail

# Every node module the CLI process may use is listed in design.md's subset
# table of T-792 and has a shim of the same name under neko/node/; `tty` is the
# one clipanion imports. A shim exports only the subset's names, so code that
# reaches past the subset fails this build with esbuild's "No matching export"
# naming the import. `--platform=neutral` is what makes any other node module
# fail to resolve at all, rather than being left for a runtime that has none.
# The `neko` condition selects the neko side of the package.json `imports`
# entries (#git-describe). process and Buffer come from the injected prelude.
# async_hooks is left external: clipanion requires it only when a command's
# output is captured into another stream, which the CLI never asks for, and
# esbuild would otherwise fail on it.
neko_flags() { # <tree>
  local neko="$1/projects/cli/neko"
  # esbuild reads an alias target without a leading `./` or `/` as a package.
  case "$neko" in
    /* | ./*) ;;
    *) neko="./$neko" ;;
  esac
  NEKO_FLAGS=(
    --bundle --platform=neutral --format=esm --target=es2024
    --main-fields=module,main --conditions=neko
    --external:'neko:*' --external:async_hooks
    "--inject:$neko/prelude.ts"
    "--alias:node:fs/promises=$neko/node/fs-promises.ts"
    "--alias:node:fs=$neko/node/fs.ts"
    "--alias:node:child_process=$neko/node/child-process.ts"
    "--alias:node:path=$neko/node/path.ts"
    "--alias:node:os=$neko/node/os.ts"
    "--alias:node:crypto=$neko/node/crypto.ts"
    "--alias:node:util=$neko/node/util.ts"
    "--alias:node:net=$neko/node/net.ts"
    "--alias:node:http=$neko/node/http.ts"
    "--alias:node:readline=$neko/node/readline.ts"
    "--alias:tty=$neko/node/tty.ts"
  )
}

if [ "${1-}" = --neko-flags ]; then
  if [ $# -ne 2 ]; then
    echo "usage: bundle-cli.sh --neko-flags <tree>" >&2
    exit 2
  fi
  neko_flags "$2"
  printf '%s\n' "${NEKO_FLAGS[@]}"
  exit 0
fi

RUNTIME=node
case "${1-}" in
  --runtime)
    RUNTIME="${2-}"
    shift $(($# > 1 ? 2 : 1))
    ;;
  --runtime=*)
    RUNTIME="${1#*=}"
    shift
    ;;
esac
if [ $# -ne 3 ] || { [ "$RUNTIME" != node ] && [ "$RUNTIME" != neko ]; }; then
  echo "usage: bundle-cli.sh [--runtime node|neko] <tree> <version> <outfile>" >&2
  exit 2
fi
TREE="$1"
VERSION="$2"
OUT="$3"

echo "==> esbuild $(esbuild --version) from $(command -v esbuild) ($RUNTIME)"

# build-info.ts is a tracked placeholder, and this overwrites it: the caller has
# to hand over a tree it is willing to have modified.
printf 'export const BUILD_VERSION: string | null = "%s";\n' "$VERSION" \
  > "$TREE/projects/shared/src/build-info.ts"

if [ "$RUNTIME" = neko ]; then
  neko_flags "$TREE"
  MSYS_NO_PATHCONV=1 esbuild "$TREE/projects/cli/neko/main.ts" \
    "${NEKO_FLAGS[@]}" \
    --outfile="$OUT"
  exit 0
fi

# `.cjs` rather than `.js` because the bundle is CommonJS: a bare `.js` is read
# as ESM whenever the nearest package.json says `"type": "module"`, which breaks
# the moment someone drops the file into a modern project. The extension is
# unconditional.
#
# MSYS_NO_PATHCONV: Git Bash on Windows rewrites arguments that look like POSIX
# paths before a native program sees them, which turned the banner into
# `#!C:/…/usr/bin/env node` (T-572). Other shells ignore the variable.
MSYS_NO_PATHCONV=1 esbuild "$TREE/projects/cli/src/index.ts" \
  --bundle --platform=node --format=cjs \
  --banner:js='#!/usr/bin/env node' \
  --outfile="$OUT"
chmod +x "$OUT"
