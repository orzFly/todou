#!/usr/bin/env bash
# The six single-file `todou` executables (T-792): the CLI bundled for
# neko.js, compiled to QuickJS bytecode by the build host's own neko, and
# appended to each target's runtime. Bytecode does not depend on the
# architecture, so one host produces all six.
#
#   build-cli-neko.sh <tree> <version> <runtimes-dir> <outdir>
#
# <tree> is a staged copy this may modify (bundle-cli.sh injects the version
# into it); <runtimes-dir> is the output of `nix build .#neko-runtimes`, whose
# file names are neko.js' own and say x86_64 where the CLI's say amd64.
# esbuild is taken from PATH, as bundle-cli.sh explains.
set -euo pipefail

if [ $# -ne 4 ]; then
  echo "usage: build-cli-neko.sh <tree> <version> <runtimes-dir> <outdir>" >&2
  exit 2
fi
TREE="$1"
VERSION="$2"
RUNTIMES="$3"
OUTDIR="$4"
SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Every runtime is cross-compiled, but only the build host's can run compile.js.
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) HOST=neko-linux-x86_64 ;;
  Linux/aarch64 | Linux/arm64) HOST=neko-linux-arm64 ;;
  Darwin/arm64) HOST=neko-macos-arm64 ;;
  Darwin/x86_64) HOST=neko-macos-x86_64 ;;
  MINGW64_NT-*/x86_64 | MSYS_NT-*/x86_64) HOST=neko-windows-x86_64.exe ;;
  *)
    echo "build-cli-neko.sh: no neko runtime runs on $(uname -s)/$(uname -m)" >&2
    exit 1
    ;;
esac
NEKO="$RUNTIMES/$HOST"
if [ ! -x "$NEKO" ]; then
  echo "build-cli-neko.sh: $NEKO is missing or not executable" >&2
  exit 1
fi

mkdir -p "$OUTDIR"
WORK="$(mktemp -d "$OUTDIR/.neko-build.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# `neko run` is the neko CLI, which creates its home directory on every start;
# pointed into the scratch directory, it leaves nothing in the builder's home.
export NEKO_HOME="$WORK/neko-home"

BUNDLE="$WORK/todou.mjs"
bash "$SCRIPTS/bundle-cli.sh" --runtime neko "$TREE" "$VERSION" "$BUNDLE"

echo "==> compiling to bytecode on $HOST"
"$NEKO" run "$TREE/projects/cli/neko/compile.js" "$BUNDLE" \
  "$RUNTIMES/neko-linux-x86_64" "$OUTDIR/todou-linux-amd64" \
  "$RUNTIMES/neko-linux-arm64" "$OUTDIR/todou-linux-arm64" \
  "$RUNTIMES/neko-macos-arm64" "$OUTDIR/todou-macos-arm64" \
  "$RUNTIMES/neko-macos-x86_64" "$OUTDIR/todou-macos-amd64" \
  "$RUNTIMES/neko-windows-x86_64.exe" "$OUTDIR/todou-windows-amd64.exe" \
  "$RUNTIMES/neko-windows-arm64.exe" "$OUTDIR/todou-windows-arm64.exe"
