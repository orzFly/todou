# The toolchain versions, imported by both flakes so that the devshell and the
# package build cannot end up on different ones.
#
# This lives under `.nix/` rather than `nix/` because a nested flake only sees
# its own directory: `.nix/flake.nix` cannot read `../nix/`.
{ pkgs, nekojs }:
let
  # The six the CLI ships for. neko.js also builds glibc variants for Linux,
  # which can load shared libraries; the CLI never does, and static ones also
  # start on Alpine.
  nekoTargets = [
    "linux-x86_64"
    "linux-arm64"
    "macos-arm64"
    "macos-x86_64"
    "windows-x86_64"
    "windows-arm64"
  ];
in
{
  nodejs = pkgs.nodejs_26;

  # `pkgs.pnpm` is an alias. package.json's devEngines.packageManager asks for
  # ^11.20.0, so the day nixpkgs points that alias at pnpm 12 the build would
  # silently change package managers.
  #
  # pnpm_11 otherwise runs on nixpkgs' default node line rather than `nodejs`
  # above, which leaves a second, older node in the devshell and the package
  # build that a node bump does not move.
  pnpm = pkgs.pnpm_11.override { nodejs-slim = pkgs.nodejs-slim_26; };

  # Only the package build uses this; the devshell deliberately leaves esbuild
  # off PATH so that a hand-run scripts/bundle-cli.sh says `command not found`
  # instead of quietly bundling with a different version than `pnpm exec` picks.
  esbuild = pkgs.esbuild;

  # neko.js, the runtime the single-file `todou` executables are assembled on.
  # It is cross-compiled, so one host produces every target, and the release CI,
  # the docker image and the nix package all take their runtimes from here.
  #
  # Null on x86_64-darwin: neko.js builds with nixpkgs 26.11, which no longer
  # supports that host. `todou-macos-amd64` is not affected, since any other
  # host builds it.
  neko =
    let
      hostTarget = {
        x86_64-linux = "linux-x86_64";
        aarch64-linux = "linux-arm64";
        aarch64-darwin = "macos-arm64";
      }.${pkgs.stdenv.hostPlatform.system} or null;
      packages = nekojs.packages.${pkgs.stdenv.hostPlatform.system};
    in
    if hostTarget == null then null else {
      # The very derivation that goes into `runtimes`: bytecode compiled by one
      # build of neko.js is only sure to load in the same build.
      host = packages."nekojs-${hostTarget}";

      # Under the names neko.js gives its own release files.
      runtimes = pkgs.runCommand "neko-runtimes" { } (pkgs.lib.concatMapStrings
        (name: ''
          for exe in ${packages."nekojs-${name}"}/bin/*; do
            base=''${exe##*/}
            install -Dm755 "$exe" "$out/neko-${name}''${base#neko}"
          done
        '')
        nekoTargets);
    };
}
