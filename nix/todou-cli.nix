# The supported install: the same single-file executable the releases ship
# (T-792), assembled from the neko.js runtime for this host and the CLI's
# QuickJS bytecode. The bytecode comes from the neko bundle that todou-cli-cjs
# builds alongside todou.cjs, so both packages carry one build of the code.
{ lib
, runCommand
, common
, version
, todou-cli-cjs
, openssl
, nginxMainline
, python3
}:

let
  tests = import ./tests.nix { inherit lib runCommand common version; };

  self = runCommand "todou-cli-${version}"
    {
      passthru.tests = tests.cli { todou-cli = self; inherit todou-cli-cjs openssl nginxMainline python3; };

      meta = {
        description = "todou CLI, a single-file neko.js executable";
        homepage = "https://github.com/orzFly/todou";
        license = lib.licenses.bsd3;
        mainProgram = "todou";
        platforms = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ];
      };
    }
    # NEKO_HOME: `neko run` is the neko CLI, which creates its home on start,
    # and the build sandbox's HOME is not writable.
    ''
      export NEKO_HOME="$TMPDIR/neko-home"
      mkdir -p "$out/bin"
      ${common.neko.host}/bin/neko run \
        ${todou-cli-cjs.src}/projects/cli/neko/compile.js \
        ${todou-cli-cjs}/lib/todou/todou.neko.mjs \
        ${common.neko.host}/bin/neko "$out/bin/todou"
    '';
in
self
