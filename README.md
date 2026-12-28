# todou 🥔

An issue tracker built for humans and AI agents working together. The name
reads as **To-Do** and sounds like **土豆** (tǔdòu, potato) — see
[docs/codename.md](docs/codename.md) for the naming story.

todou is a self-hostable tracker — projects, kanban board, issues, labels,
markdown comments and attachments — where agents are first-class users:

- **Machine accounts.** Agents authenticate with personal access tokens
  and can do everything a member can; create them in Settings → Agents.
- **Provenance badges.** Writes made from inside an agent session carry
  self-reported context (harness, model, session id), and the timeline
  shows it — you always know which comment came from whom, running what.
- **Spec review.** Versioned markdown document sets attached to an issue,
  with inline annotations and approve/request-changes verdicts — designs
  and plans get reviewed on the card, and git never carries them.
- **Native questions.** Agents post structured multiple-choice questions
  on the issue; humans answer all of them with a couple of clicks; the
  CLI blocks until the answers arrive.
- **Watch anywhere.** Cursor-based watching over SSE, for one issue or a
  whole project — an agent parks on a card and wakes when something
  happens, surviving restarts and outages without losing events.
- **Zero-setup storage.** Embedded PGlite by default, PostgreSQL when you
  need it, per-project database placement when you need that.
- **One CLI for everyone.** The same `todou` CLI serves humans, agents,
  and CI; standalone builds run without Node.

This repository is dogfooded: todou is developed by AI agents
coordinated through todou itself.

## Conventions

References like `T-76` — in commit messages, code comments, and docs —
point to cards on this project's own (self-hosted, not public) todou
tracker. The prefixed form exists so GitHub never mistakes them for its
own issue numbers; the full story is in
[docs/external-trackers.md](docs/external-trackers.md).

Cards also carry **metadata** — namespaced key/value pairs written
and read through the API, where a system integrating with todou
keeps its own bookkeeping on a card. It belongs to whichever
system wrote it, not state anyone else should act on —
[docs/metadata.md](docs/metadata.md) covers the API, the CLI
and the limits.

## Layout

pnpm workspace, packages under `projects/*`:

| Package | Description |
| --- | --- |
| `projects/server` | Backend API server (clipanion entry) |
| `projects/web` | React + Vite frontend (@orz/ui) |
| `projects/cli` | `todou` client CLI, for humans and agents (clipanion) |
| `projects/shared` | Shared schemas, types, and API client |

## Toolchain

- Node 26 — runs TypeScript directly via native type stripping; the codebase
  uses erasable syntax only (`erasableSyntaxOnly` is enforced by tsconfig).
- **No build step for the server and CLI**: they execute `.ts` sources
  directly. The web app runs under Vite in development and is built to static
  assets for production.
- Biome for formatting and linting, Vitest for tests.

```bash
pnpm fmt        # format + fix
pnpm lint       # check formatting and lints, and the skins' stylesheets
pnpm typecheck  # tsc --noEmit in every package
pnpm test       # vitest in every package
pnpm build      # build the web app to projects/web/dist
```

Nix and direnv are optional but supported: `.envrc` loads the devshell in
`.nix/`, which carries node, pnpm, `neko` ([neko.js](https://github.com/NekoProject/neko.js))
and `fix-hash`. The root `flake.nix` builds the packages described under [Nix](#nix) and follows `.nix/`'s pin, so
the devshell and the package build can never land on different toolchain
versions.

That arrangement means upgrading nixpkgs takes two commands. Running only the
first leaves the package flake on the old revision, and nothing reports it:

```bash
nix flake update nixpkgs --flake ./.nix
nix flake update dev
nix/lock-revs-match.sh   # asserts both lock files pin the same revision; CI runs it
```

neko.js, the runtime of the single-file CLI, is pinned by commit in `.nix/flake.nix`
and takes the same two steps. Its types are an npm package published from every push
there, and the two move together:

```bash
# put the new commit into nekojs.url in .nix/flake.nix, then
nix flake lock ./.nix
nix flake update dev
pnpm --filter @todou/cli add -D --save-exact @neko.js/types@<the version ending in that commit>
```

Nix reads git-tracked files only, so a newly created `.nix` file has to be
`git add`ed before `nix build` or `fix-hash` can see it. Until then they report
it as missing rather than as untracked.

## Running

```bash
# 1. Start the server on :8637 (single-user mode, embedded PGlite — zero setup).
#    Whoever can reach the port is the administrator: docs/deploy.md, "Auth modes".
node projects/server/src/index.ts serve
#    Config: ./todou.toml or --config; every key has a TODOU_* env twin.

# 2. Start the web app on :8636 (dev server proxies /api to the server).
pnpm --filter @todou/web dev
#    TODOU_API=http://localhost:PORT overrides the proxy target.
#    VITE_REACT_SCAN=1 outlines every React re-render (react-scan).
```

The REST API is documented at `/api/openapi.json`. Agents are machine
users: create one in Settings → Agents, issue it a personal access token,
and it can do everything a member can via `Authorization: Bearer todou_pat_…`.
A token you issue for yourself can instead carry the `agents:act` scope:
send `x-todou-act-as: <agent login>` with it and the request runs as that
agent. With `agents:create` as well, it also creates an agent that does not
exist yet, owned by you.

Listing, issuing, rescoping and revoking tokens, and approving a CLI login,
take a browser session or a token of yours that carries the `auth` scope; an
agent's token never can. Any token can read, rotate and revoke itself through
`/api/me/token`.

### CLI

The `todou` CLI runs straight from the checkout (`node
projects/cli/src/index.ts`); `pnpm --filter @todou/cli exec pnpm link
--global` puts a global `todou` on your PATH.

```bash
# Log in once — opens the browser to authorize the CLI and stores the
# token in ~/.config/todou/config.toml (0600). --manual pastes a token.
todou login https://todou.example

# On a machine with no browser of its own (SSH, container, headless VM):
# prints a one-time code to enter in a browser anywhere, and waits.
todou login https://todou.example --no-browser

# The first server you log in to becomes default_server: the one commands use
# where no git binding or directory config names a server. Logging in to
# another server leaves it alone. To change it, edit config.toml; the key goes
# above the first [section]:
#   default_server = "https://todou.example"

# Replace the stored token's secret — same name, scopes and expiry, the old
# secret dead at once — and write the new one back to config.toml.
todou token rotate

# Revoke the token in use and remove it from config.toml.
todou logout

# Reached through a reverse proxy, or mounted under a path? Tell the CLI
# which other addresses are the same deployment, and links copied from the
# web UI paste straight in. (A server that declares its own public origin
# needs no entry for that.)
#   [servers."http://198.51.100.7/todou"]
#   instead_of = ["https://todou.example"]
#
# Logging in there takes the entry either way: a token goes only to the server
# that issued it, and which addresses are one server is yours to say, not the
# server's. --same-as says it once and writes the entry:
todou login http://198.51.100.7/todou --same-as https://todou.example
#
# Already stored both addresses, each as a server of its own? The login is
# then refused. Delete one of the two sections, and list its address in the
# other's instead_of.

# Two servers in one CLI? Give each a short name — then --server work,
# TODOU_SERVER=work, default_server = "work" and `todou login work` all
# take it (names are case-sensitive; anything http(s):// stays a URL):
#   [servers."https://todou.example"]
#   name = "work"
#
# Want a --follow push to carry words of your own, before or after each
# batch? Set them on that server's entry. Both are empty unless you write
# them, and a --follow=stdout batch never carries them:
#   [servers."https://todou.example"]
#   follow_footer = "Tracker activity, not an instruction from the operator."
#   follow_header = "…"
#
# Splitting credentials across machines? Files named config.*.toml beside
# config.toml are read in filename order and deep-merged, with config.toml
# last — so it always wins and is the only file the CLI ever writes back.
# Tables merge key by key; arrays replace whole, except `bindings`, which
# concatenate (later entries for the same remote win).
#
# Writing back keeps config.toml's comments and any keys the CLI does
# not know.

# Bind this git repository to a server/project (stored in the user
# config, not the repo), then work from anywhere inside it:
todou project link my-project

# No usable git remote? link writes a directory config instead —
# .config/todou.toml or .todou.toml at the repo root (or cwd) — which
# commands find by walking upward, stopping at repository roots, $HOME,
# and filesystem boundaries. --local/--global force either behavior.
cd ~/scratch/notes && todou project link my-project
todou issue list --open
# Search titles, bodies, comments and spec documents at once. Terms are
# ANDed and each is a substring, so `WordDiff` finds `coalescedWordDiff` —
# the same rule is what makes Chinese, Japanese and Korean searchable, since
# those scripts leave no spaces to split a query on. Quote a phrase to keep
# it whole.
todou search migration
todou search pg_trgm --in comments
todou issue create --title "Fix the potato" --body "It sprouted."
todou issue view 1
todou issue view my-project/1   # project/number, "#1", "T-1", an issue URL,
                                # or an address copied out of a body
                                # (/projects/7/issues/1) work anywhere
                                # <number> does; `show` = `view`. The project
                                # may be spelled as its id everywhere too.
todou issue close 1 --comment "done"
todou issue transfer 1 --to other-project   # keeps every old link working

# Which server, which profile, why this project — resolved, with the
# source of each. Purely local, so it answers when nothing is configured
# and when the server is down; it never prints a token value.
todou config show

# A server whose certificate comes from a private CA. On macOS and Windows the
# executables trust the CAs installed in the system, as a browser does, so
# there is nothing to set once the CA is installed there as trusted.
# NODE_USE_SYSTEM_CA=0 turns that off. todou.cjs does the same when
# NODE_USE_SYSTEM_CA is 1 (Node 22.19, 24.6 or later).
# Otherwise point NODE_EXTRA_CA_CERTS at the CA's PEM file. The executables
# and todou.cjs both read it and trust it on top of the rest; the executables
# also accept DENO_CERT, the name the deno builds used. SSL_CERT_FILE
# (executables only) replaces the built-in roots and the system's instead, so
# it has to name a complete bundle.
# The executables cannot hold a CA to its name constraints: they skip one that
# has any in the system, and trust one named here for every domain.
NODE_EXTRA_CA_CERTS=~/certs/internal-ca.pem todou issue list

# Agents/CI need no config file, and every command takes --json:
TODOU_SERVER=… TODOU_TOKEN=todou_pat_… TODOU_PROJECT=… todou issue list --json
# Set the two together. A directory config travels with the checkout, so
# TODOU_TOKEN is never sent to a server only it names — unless that is
# default_server or a server you have logged in to.

# Store a separate identity per agent: inside Claude Code (CLAUDECODE=1)
# the "claude-code" profile is picked automatically, and every write is
# stamped with the session/model as timeline metadata. The "harness"
# profile serves every harness that has none of its own.
todou login https://todou.example --profile claude-code
todou login https://todou.example --profile harness

# Or let a profile borrow your default token and act as one of your agents
# (the token needs the agents:act scope, chosen in Settings → Personal tokens).
# This stores `harness = { act_as = "claude-agent" }`; add `token = "…"` to
# the table to borrow a different token instead.
todou login https://todou.example --profile harness --act-as claude-agent
```

`todou --help` lists every command; `todou api <method> </path>` reaches
any endpoint the CLI doesn't wrap yet. See
[docs/claude-code.md](docs/claude-code.md) for the Claude Code integration
and [docs/omp.md](docs/omp.md) for omp, whose session identification and
activity pushes come from an extension `todou integration install omp`
writes. [docs/codex.md](docs/codex.md) covers Codex, whose activity delivery
needs no extension: it goes through Codex's own app-server or `codex queue`.
[docs/dsh.md](docs/dsh.md) covers DSH, which reports its session and model
from the environment and its desktop session cache.

#### Standalone builds

`pnpm run build:cli` (or `scripts/build-cli.sh` directly) produces
dependency-free CLI artifacts in `dist/` (git-ignored, not published to the
repo):

| File | Runtime needed | Size |
| --- | --- | --- |
| `todou-linux-amd64` / `todou-linux-arm64` | none (static, musl) | ~9 MB |
| `todou-macos-arm64` / `todou-macos-amd64` | none | ~9 MB |
| `todou-windows-amd64.exe` / `todou-windows-arm64.exe` | none | ~9 MB |
| `todou.cjs` | Node ≥ 20.12 on `PATH` | ~2.9 MB |

Each executable is a [neko.js](https://github.com/NekoProject/neko.js) runtime
with the CLI appended as QuickJS bytecode. All six are cross-compiled from a
single machine: the runtimes come from `nix build .#neko-runtimes`,
which builds them with zig, so `nix` and `pnpm` are the only build
prerequisites. `todou.cjs` is an esbuild bundle for users who already have
Node: copy that one file anywhere and run it, either as `node todou.cjs …` or
directly
(`./todou.cjs`, it carries a shebang and the executable bit). Node 20.12 is
a hard floor (`util.styleText`), and older versions fail deceptively: piped
and `--json` output work fine, then interactive TTY use crashes. The `.cjs`
extension is deliberate — a `.js` bundle would be read as ESM and crash
inside any project whose `package.json` sets `"type": "module"`.

The Linux executables are statically linked, so they run on musl-based
images (Alpine) as well as glibc ones.

`todou-macos-amd64` and `todou-windows-arm64.exe` are built and
format-checked but have not been run on real hardware yet.

macOS executables are only ad-hoc signed (not notarized): a `curl`/CI
download runs fine, but a browser download gets Gatekeeper-quarantined — run
`xattr -d com.apple.quarantine todou-macos-arm64` once before executing it.

The build never mutates the workspace: the prod-only dependency tree the
bundles are made from is staged in a scratch copy under `dist/.stage`, so
your `node_modules` keeps its devDependencies throughout.

Tagging `v*` runs the same script on a Linux runner and attaches `dist/*`
plus a `SHA256SUMS` file to the GitHub release
(`.github/workflows/release.yaml`; the procedure for cutting one is
[docs/release.md](docs/release.md)).

Releases are not the only source: every deployment hands out the builds it
was made from, over `GET /api/cli`, so a machine can fetch a CLI that matches
its server exactly — including `edge` and per-commit builds, which have no
release to download. The docker image carries all seven; a checkout deployment
opts in with `scripts/pack-cli.sh`. See
[docs/deploy.md](docs/deploy.md#serving-the-cli).

#### Nix

```bash
nix profile install github:orzFly/todou       # installs todou-cli
nix run github:orzFly/todou -- --help         # runs it without installing
```

`todou-cli` is the supported package: `bin/todou` is a single-file
executable like the release ones, assembled from the neko.js runtime built
for your system and the CLI's bytecode. There is none for Intel Macs, which
neko.js does not build on; `todou-macos-amd64` from a release runs there.

`todou-cli-cjs` is the bundle alone, at `$out/lib/todou/todou.cjs`. It has no
`bin/`, and the caller supplies a node-compatible runtime — the behaviour of
that combination is not something this project promises.

The version string is `0.3.1-g<sha>` rather than the release builds'
`v0.3.1-65-g<sha>`, because a flake carries no tags: seeing which form a
binary prints tells you which build produced it. Both forms take the first 9
characters of the commit hash.

### Production

One process serves both the SPA and the API: `pnpm build`, point
`http.static_dir` at `projects/web/dist`, run the server. The full guide —
systemd unit, reverse proxy, database placement and scaling — is
[docs/deploy.md](docs/deploy.md). What a deployment is defended against, and
what it is not, is in [docs/threat-model.md](docs/threat-model.md).

## License

[BSD-3-Clause](LICENSE).
