#!/usr/bin/env bash
# The two flakes have to build against one nixpkgs and one neko.js. Upgrading
# either takes two commands — `nix flake update nixpkgs --flake ./.nix`, or the
# new commit in .nix/flake.nix and `nix flake lock ./.nix`, then `nix flake
# update dev` — and stopping after the first leaves the package flake on the
# old revision without any error.
#
# The two arguments exist so the check can be pointed at fixture lock files to
# confirm it still reports a mismatch.
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DEV_LOCK="${1:-$REPO_ROOT/.nix/flake.lock}"
ROOT_LOCK="${2:-$REPO_ROOT/flake.lock}"

# Found from the root, by input names: a lock file has a node for every nixpkgs
# any input brings, neko.js' own among them, and which one is called `nixpkgs`
# there depends on the order of the inputs' names.
#
# nix rather than jq: the devshell carries no jq, while anywhere this check
# means anything already has nix.
rev_of() { # <lockfile> <input>…
  local lock="$1" path
  shift
  path="$(printf '"%s" ' "$@")"
  nix --extra-experimental-features nix-command eval --impure --raw --expr "
    let
      inherit (builtins.fromJSON (builtins.readFile \"$(readlink -f "$lock")\")) nodes;
      # An input is the name of a node or, where it follows another, a path.
      walk = builtins.foldl'
        (node: name:
          let input = nodes.\${node}.inputs.\${name};
          in if builtins.isString input then input else walk \"root\" input);
    in
    nodes.\${walk \"root\" [ $path ]}.locked.rev"
}

failed=0
for input in nixpkgs nekojs; do
  dev_rev=$(rev_of "$DEV_LOCK" "$input")
  root_rev=$(rev_of "$ROOT_LOCK" dev "$input")
  # What the package flake calls nixpkgs has to be the devshell's too.
  [ "$input" != nixpkgs ] || own_rev=$(rev_of "$ROOT_LOCK" "$input")

  if [ "$dev_rev" != "$root_rev" ] || [ "${own_rev-$root_rev}" != "$root_rev" ]; then
    echo "the two lock files pin different $input revisions:" >&2
    echo "  $DEV_LOCK: $dev_rev" >&2
    echo "  $ROOT_LOCK: $root_rev${own_rev:+ (its own: $own_rev)}" >&2
    failed=1
  else
    echo "both lock files pin $input $dev_rev"
  fi
  unset own_rev
done
exit "$failed"
