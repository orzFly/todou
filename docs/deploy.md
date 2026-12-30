# Deploying todou

A single systemd **user** unit runs one process that serves both the API and
the built web app. No reverse proxy is required; put one in front only for TLS.

## Layout

State lives outside the checkout, so `git pull` never touches data:

```
~/todou/                    the checkout (disposable — rebuildable from git)
~/todou-data/
├── config.toml             configuration
├── cli-dist/               packed CLI builds, optional — see Serving the CLI
└── data/
    ├── system/             PGlite database
    └── attachments/        uploaded blobs
```

Relative paths in `config.toml` resolve against the process working
directory, which the unit sets to `~/todou-data`. `http.static_dir` is
absolutised at load, so it may be given relative or absolute.

## Prerequisites

Node 26 (the server runs `.ts` sources natively) and pnpm. On a Debian host,
`libpam-systemd`, `dbus`, and `git`; the first two are what make
`systemctl --user` and lingering work at all.

```bash
apt-get install -y libpam-systemd dbus git
useradd -m -s /bin/bash todou
loginctl enable-linger todou      # so the unit starts at boot with no login
```

Then, as that user, install the toolchain — e.g. with mise:

```bash
curl https://mise.run | sh
mise use -g node@26 pnpm@11
```

## Install

```bash
git clone <repo> ~/todou
cd ~/todou && pnpm install --frozen-lockfile && pnpm build
mkdir -p ~/todou-data
```

`~/todou-data/config.toml`:

```toml
[http]
port = 8637
static_dir = "/home/todou/todou/projects/web/dist"

[database]
system = "pglite://./data/system"

[storage]
path = "./data/attachments"
```

This runs in [`single` mode](#single-default), where whoever can reach the
port is the administrator. Choose another [auth mode](#auth-modes) before
anyone else can.

PGlite auto-migrates on open, so there is nothing to run for a fresh install.
For PostgreSQL, set `database.system` to a `postgres://` URL and apply
migrations explicitly: `todou-server migrate` applies pending migrations to
the system database and every project database.

Migrations of one database queue: a second `todou-server migrate`, or a server
starting with `database.auto_migrate = true`, waits until the one already
running is done. The queue is a session-level lock, so todou needs a direct
connection to every database it migrates, not one through a
transaction-pooling proxy such as PgBouncer: `database.system` and, under
dedicated placement, every project database, which todou also migrates when
it creates a project.

Migration 0013 is the one that changes existing data rather than only its
shape: it renames stored attachment filenames so that no two on one card
collide. See [Relabelling attachment links after the filename
migration](#relabelling-attachment-links-after-the-filename-migration).

### What project search needs from PostgreSQL

Project search runs on `pg_trgm`, so a `postgres://` deployment has two
requirements. Neither applies to PGlite, which links the extension into its
own bundle.

- **`contrib` must be installed.** The project migrations run `CREATE
  EXTENSION IF NOT EXISTS pg_trgm`, and without the contrib package (the
  standard `postgresql-contrib` on every distribution, already present in the
  official images) that statement fails and the migration stops. The
  extension is *trusted*, so the database owner can create it — no superuser
  needed.
- **The database needs a UTF-8 ctype.** Trigram extraction goes through the
  database's ctype, and under `lc_ctype=C` a multi-byte character is not a
  word character: `show_trgm('全局搜索')` comes back empty, so no Chinese
  query can be answered from the index and every one of them falls back to
  scanning. Results stay correct — this is a speed cliff, not a wrong
  answer — but nothing reports it, so check it when creating the database:

  ```sql
  SELECT datctype FROM pg_database WHERE datname = current_database();
  -- want en_US.utf8, C.UTF-8, or any other UTF-8 ctype; plain "C" is the bad one
  ```

  ASCII, including code identifiers, indexes fine either way.

## Docker

The same server + built SPA, prepackaged:

```bash
docker run -d -p 127.0.0.1:8637:8637 -v todou-data:/data ghcr.io/orzfly/todou:latest
```

The port is published to this machine only, because the image starts in
[`single` mode](#single-default), where whoever can reach it is the
administrator. Choose another [auth mode](#auth-modes) before you publish it
further.

Tags: `latest` is the most recent release, `x.y.z` a specific one, `edge`
the tip of master, and `sha-*` an exact commit. Every build also carries
`YYYYMMDD-HHmmss-<sha>`, the commit's UTC date — it pins one build the way
`sha-*` does, but sorting those tags alphabetically sorts them by age, so a
rollback target is a matter of reading the list rather than of guessing.

The image also carries the CLI builds and hands them out over `/api/cli` —
see [Serving the CLI](#serving-the-cli). That is what takes the compressed
image from ~67 MB to ~169 MB.

Everything under [Layout](#layout) that lives in `~/todou-data` lives in the
`/data` volume here. Configure with `TODOU_*` environment variables (each
config key has one; see the sections below), or drop a `todou.toml` into the
volume — the process working directory is `/data`, so the default config
path finds it. Environment variables win over the file.

The image runs as the unprivileged uid 65532 and contains no shell. A named
volume inherits the right ownership automatically; a bind mount must be
`chown -R 65532:65532` on the host first. Administrative commands go through
the image's `todou-server` command — with PostgreSQL, migrations stay
explicit:

```bash
docker run --rm -e TODOU_DATABASE_SYSTEM=postgres://… \
  ghcr.io/orzfly/todou:latest todou-server migrate
```

## Serving the SPA

With `http.static_dir` set, one process serves both the SPA and the API —
there is no second process and no proxy to configure. Hashed files under
`/assets` are served immutable; `index.html` is revalidated, and any
unmatched non-`/api` path returns it so the client router can resolve deep
links. Because the SPA is then same-origin with the API, the session cookie
and the SSE stream need no CORS or reverse-proxy buffering setup.

## Serving the CLI

A deployment can hand out the `todou` CLI itself, so any machine that reaches
the server can fetch a build whose version matches it exactly — no GitHub
access needed, and `edge`/`sha-*` builds have no release to fetch anyway.

Two public endpoints, unauthenticated like `/api/version` (the binaries are
public artifacts, and bootstrapping a new machine happens before it has a
token):

```bash
curl -fsS https://todou.example/api/cli | jq -r .version   # compare with todou --version
curl -fsSL --compressed -o todou https://todou.example/api/cli/todou-linux-amd64
echo "<the sha256 from the manifest>  todou" | sha256sum -c && chmod +x todou
```

`GET /api/cli` lists every artifact with its `os`, `arch`, uncompressed
`size`, `sha256` and download URL. `GET /api/cli/<name>` streams that file,
decompressing it on the way out; its `ETag` is the sha256, so a client that
already holds the build gets a 304 for free. Clients that accept `zstd`
(`curl --compressed`) receive the stored bytes instead — a third of the
transfer, and no decompression on the server.

Once installed, `todou upgrade` reads this endpoint itself. A build the
GitHub release also carries — same version, same sha256 — installs from the
server without a question; anything else (a commit past the last tag, or
GitHub out of reach) asks the user to trust the server first, or takes
`--yes` for the answer. `--yes` does not reach a server that only the
directory config of a checkout names: name it with `--server` or
`TODOU_SERVER`, or log in to it once. Release tags built by the docker
image, or by `push-cli.sh` on a Linux machine, are byte-identical to the
GitHub release: every one of them assembles its executables from the
neko.js runtimes `.nix/` pins.

The docker image ships all seven builds and enables this by default. A
checkout deployment is handed them from a development machine instead:

```bash
scripts/push-cli.sh todou@todou.example    # builds, packs, ~35 MB over scp
```

Building on the host itself is not worth arranging: `build-cli.sh` needs
nix, `pack-cli.sh` needs zstd, and a server should not grow a toolchain to
make one command work. So the script builds here — refusing, unless
`--force`, to build a tree that is dirty or off `origin/master`, since the
version it bakes in would then describe something the host will never run —
and leaves the packed result on the far side as `~/todou-data/cli-dist.new`,
after checking every uploaded file against its own manifest. The update
script activates it with one `rename`, and refuses to deploy at all when no
drop names the commit it is about to move to (see [Updating](#updating)) —
so push, then deploy, and the manifest ends up describing the commit that is
actually running whether or not anybody remembered the order.

The host end asks for nothing beyond coreutils — `wc`, `mv`, `find` and
friends — and a preflight says so before anything is built. That is not
frugality for its own sake: `ssh host <command>` runs with
`PATH=/usr/local/bin:/usr/bin:/bin:/usr/games`, and a toolchain installed
through mise or nvm is on none of it, so the drop's contents are read and
judged on the machine that packed them.

The preflight also reads the host's own update script — `deploy.sh` in the
remote home, or whatever `--deploy-script` names — and warns when it carries
no `cli-dist` activation step. That host takes the upload and then never
swaps it in, so `/api/cli` goes on serving the previous build; a stale
manifest answers exactly like a current one, and without this warning
nothing in the pipeline is in a position to notice. A `git describe` in that
script without `--abbrev=9` is fatal instead: the host would compute the
version with its own abbreviation length and refuse the drop as staged for
another commit.

`--activate` performs the swap, the restart and the version check from here
instead, for a CLI refresh with no deploy behind it — it additionally wants
`curl`, `git` and a `systemctl --user` whose session bus the ssh session can
see, and checks for those too (the update-script warning is skipped there:
that path does the activating itself). `--dry-run` prints the whole remote
sequence without touching anything, but still runs the preflight for real;
`--data-dir` / `--checkout` / `--deploy-script` move the remote paths, and
`TODOU_DEPLOY_HOST` stands in for the argument.

```toml
[http]
cli_dist_dir = "./cli-dist"     # relative to the working directory, absolutised at load
```

Unset — the default — turns both endpoints into a 404 carrying
`cli_dist_not_configured`. Set, the manifest is read and verified at startup:
a missing or truncated artifact refuses the boot rather than failing a
download weeks later.

These are the largest public responses the server serves (~94 MB each), so it
sends at most three at a time, over all clients together. A fourth waits up to
30 seconds for one of them to end and is then answered 429 with `Retry-After`;
a download whose client has taken nothing for 60 seconds is cut off. That
bounds memory, not traffic: if the link matters, rate-limit `/api/cli/` at the
reverse proxy.

## Database placement

```toml
[database]
system = "pglite://./data/system"        # or postgres://…

[database.projects]
placement = "shared"                     # project data lives in the system db
# placement = "dedicated"                # …or route each project by template:
# url_template = "pglite://./data/projects/${project.id}"
# url_template = "postgres://${project.id > 100 ? 'pg-b' : 'pg-a'}/todou_${project.id}"
# workers = false                        # opt out of worker-thread PGlite hosts
#                                        # (they default to on under dedicated placement)
```

`url_template` is compiled once at startup as a JS template literal with
`project = {id, slug}` in scope — keep it deterministic; per-project moves
go through the registry's `database_url` override column.

A template that reads `project.slug` would reroute a project the moment
somebody renames it, so a rename pins that project to the URL it is
already using by writing `database_url` for it. The project then stops
following later edits to the template — an `id`-keyed template avoids
the whole question.

### Worker-hosted project databases

With `workers` enabled — the default under dedicated placement — each
PGlite project database runs in its own `worker_threads` worker; a
main-thread proxy forwards drizzle's query surface over a `MessagePort`.
PGlite is single-connection WASM — hosted inline, every project's queries
compute on the main thread, so total database throughput is capped at one
core no matter how many projects are busy. Only PGlite project databases
under dedicated placement are affected; the system database always runs
inline, and `postgres://` targets ignore the flag.

Trade-offs, measured with `pnpm --filter @todou/server bench:db` (32-core
host; rerun it on yours):

- The proxy hop costs ~0.2 ms per query. That is visible only on
  sub-millisecond single-client writes (~30% lower throughput); reads and
  heavier queries are at parity even with a single project.
- With several busy project databases, throughput scales with cores
  instead of plateauing: at 8 projects, 3.7× on writes, 4.5× on aggregate
  reads, and heavy ~100 ms queries keep a flat p50 where inline latency
  grows linearly with the number of busy projects.
- Each worker adds a thread and V8 isolate on top of the WASM heap the
  PGlite instance needs in either mode — budget roughly one thread and
  200 MB of memory per open handle (160 MB without workers). Opening and
  closing many at once takes more for a while: at the default `max_open`
  of 8, creating 16 projects eight at a time, or one user batching over
  all 16, took the whole server up to about 3.7 GB. Raise `max_open`
  where more projects than that are busy and the memory is there.
  `max_open` bounds the idle cache, not the peak: a database
  is never closed while a statement, a transaction or a cross-project
  request is using it, so a burst of concurrent requests holds a few extra
  handles open, and they are closed about a second after it. A database
  closed meanwhile is reopened by the next statement that needs it, which
  takes about half a second. With more busy projects than `max_open`,
  requests get slower rather than fail.
- If a worker crashes, in-flight queries on that database fail (they are
  never retried automatically) and a fresh worker reopens the data
  directory, recovering committed data; other projects never notice.
  After three consecutive crashes without a successful query in between,
  the handle stops respawning and fails fast instead.

### PostgreSQL pool sizing

Every `postgres://` target gets its own `pg.Pool`, tunable in one place
(defaults shown — they are pg's own):

```toml
[database.pool]
max = 10                    # connections per pool
idle_timeout_ms = 10000
connection_timeout_ms = 0   # 0 = wait forever
```

Under `dedicated` placement each open project database is a separate pool.
`database.projects.max_open` bounds the idle handle cache, and a handle in
use is not closed: every cross-project request in flight can hold up to
`max_open` of them, and any other request the one its statement runs on. So
the theoretical connection ceiling is
`(database.projects.max_open × (1 + C) + R) × pool.max` (plus one pool for
the system database), where C is the number of cross-project requests
allowed to run at once and R the number of other requests. Work backwards
from the PostgreSQL server's `max_connections`: either lower `max_open` or
`pool.max`, or cap C and R at the reverse proxy.

## The unit

`~/.config/systemd/user/todou.service`:

```ini
[Unit]
Description=todou server 🥔
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/todou-data
ExecStart=%h/.local/share/mise/shims/node %h/todou/projects/server/src/index.ts serve --config %h/todou-data/config.toml
Restart=on-failure
RestartSec=2
TimeoutStopSec=10
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
```

Calling the mise **shim** directly means the unit needs no shell activation.

On SIGTERM the server ends its SSE streams, drains in-flight requests for
up to a second, and force-exits itself after five — so a stop normally
completes in well under a second. `TimeoutStopSec=10` caps the outage if
that ever regresses; without it, systemd's default gives a hung stop ~90s
of 502s per deploy before the SIGKILL.

```bash
systemctl --user daemon-reload
systemctl --user enable --now todou
```

## Updating

Keep this as a script on the host rather than in the repo — a script that
`git pull`s itself while the shell is still reading it is a footgun. What
follows is the reference for what that script has to contain:

```bash
set -eu
# `ssh host ./deploy.sh` runs with PATH=/usr/local/bin:/usr/bin:/bin:/usr/games,
# which holds neither pnpm nor node when the toolchain came from mise — and the
# shims are not on a non-interactive login shell's PATH either. Say where they
# are rather than depending on how the script was invoked.
export PATH="$HOME/.local/share/mise/shims:$PATH"

DATA="$HOME/todou-data"
PORT=8637
cd "$HOME/todou"

manifest_version() {  # <dir> — empty when there is no readable manifest there
  node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1] + "/manifest.json", "utf8")).version' "$1" 2>/dev/null
}

# The CLI blocks below only mean something where /api/cli is switched on: with
# cli_dist_dir unset nothing is ever staged and the endpoint is a 404 by design.
if grep -Eq '^[[:space:]]*cli_dist_dir[[:space:]]*=' "$DATA/config.toml"; then
  CLI=1
else
  CLI=0
fi
if [ "${TODOU_DEPLOY_SKIP_CLI:-0}" != 0 ]; then
  echo "warn: TODOU_DEPLOY_SKIP_CLI is set — deploying the server alone" >&2
  CLI=0
fi

# Fetched rather than pulled, so the drop can be judged against the commit this
# run is about to move to while the checkout is still untouched.
git fetch origin
TARGET="$(git describe --tags --always --abbrev=9 origin/master)"

# Refuse before anything moves. A deploy with no drop for TARGET succeeds at
# everything it was asked to do and still leaves /api/cli handing out an older
# commit's CLI, with nothing anywhere saying so.
if [ "$CLI" = 1 ]; then
  STAGED="$(manifest_version "$DATA/cli-dist.new")" || STAGED=""
  LIVE="$(manifest_version "$DATA/cli-dist")" || LIVE=""
  # A stale staging directory is its own failure: activating it would downgrade
  # the served CLI, and it does so silently whenever cli-dist already happens
  # to hold TARGET.
  if [ -n "$STAGED" ] && [ "$STAGED" != "$TARGET" ]; then
    echo "error: the drop staged here is $STAGED, but this deploy moves to $TARGET" >&2
    echo "       rerun scripts/push-cli.sh <host> from the commit being deployed" >&2
    exit 1
  fi
  if [ -z "$STAGED" ] && [ "$LIVE" != "$TARGET" ]; then
    echo "error: no CLI drop for $TARGET (serving: ${LIVE:-none})" >&2
    echo "       run scripts/push-cli.sh <host> on a dev machine, then rerun this" >&2
    echo "       TODOU_DEPLOY_SKIP_CLI=1 ./deploy.sh deploys the server without it" >&2
    exit 1
  fi
fi

git merge --ff-only origin/master
pnpm install --frozen-lockfile
pnpm build

# Activate a CLI drop staged by scripts/push-cli.sh, if one is waiting. Its
# manifest is uploaded last and describes the rest, so a directory holding it
# plus exactly its artifacts is a whole one; anything else must not go live,
# because the server refuses to boot on an incomplete distribution.
if [ "$CLI" = 1 ] && [ -d "$DATA/cli-dist.new" ]; then
  node -e '
    const fs = require("node:fs"), dir = process.argv[1];
    const m = JSON.parse(fs.readFileSync(dir + "/manifest.json", "utf8"));
    if (fs.readdirSync(dir).length !== m.artifacts.length + 1) {
      console.error(dir + " is incomplete — push it again");
      process.exit(1);
    }
  ' "$DATA/cli-dist.new"
  rm -rf "$DATA/cli-dist.old"
  if [ -d "$DATA/cli-dist" ]; then mv "$DATA/cli-dist" "$DATA/cli-dist.old"; fi
  mv "$DATA/cli-dist.new" "$DATA/cli-dist"      # atomic: no half-built cli-dist
fi

systemctl --user restart todou

# The check before the build read a manifest; this one asks the process that
# had to boot on it. cli-dist.old outlives the restart for exactly this window.
if [ "$CLI" = 1 ]; then
  DEPLOYED="$(git describe --tags --always --abbrev=9)"
  SERVED=""
  # The server needs a few seconds to listen after the restart, so refused
  # connections are expected here; only the last attempt's error is worth showing.
  BODY=""
  for _ in $(seq 30); do
    if BODY="$(curl -fsS --max-time 5 "localhost:$PORT/api/cli" 2>&1)"; then
      SERVED="$(printf '%s' "$BODY" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version')" || SERVED=""
      break
    fi
    sleep 1
  done
  if [ "$SERVED" != "$DEPLOYED" ]; then
    [ -n "$SERVED" ] || echo "last probe: $BODY" >&2
    echo "ALARM: /api/cli serves ${SERVED:-nothing}, the checkout is at $DEPLOYED" >&2
    echo "       $DATA/cli-dist.old is kept — put it back if the server refused to boot" >&2
    exit 1
  fi
  rm -rf "$DATA/cli-dist.old"
fi
```

**The order is push, then deploy, and the script enforces it.** Run
`scripts/push-cli.sh <host>` on a dev machine first. Without a drop naming the
commit being deployed, the refusal above fires while the checkout is still
where it was: nothing is fetched into the working tree, nothing is built,
nothing is restarted, and rerunning after the push is all it takes.
`TODOU_DEPLOY_SKIP_CLI=1 ./deploy.sh` is the way past it when only the server
needs to go out — it leaves `/api/cli` serving whatever it was already serving.

That refusal is the whole reason `git pull --ff-only` is split into a `fetch`
and a `merge`: the target version has to be readable before the checkout moves,
or the check has nowhere to stand that costs nothing to fail from.

Both CLI blocks belong to deployments that set `http.cli_dist_dir`; without
it nothing is ever staged and `/api/cli` is a 404 by design. Two edges to
know before the first run:

- **The first push** finds no `cli-dist` to move aside, so the inner `mv` is
  skipped and the drop simply becomes the first one. The refusal does not fire
  for it either: a staged drop for the target commit is all it asks for.
- **A refused boot** — `journalctl --user -u todou` naming a missing or
  short artifact — is why `cli-dist.old` outlives the restart and is only
  removed once the served version has been confirmed. Put it back and rerun
  `push-cli.sh` from a dev machine:

  ```bash
  rm -rf ~/todou-data/cli-dist
  mv ~/todou-data/cli-dist.old ~/todou-data/cli-dist
  systemctl --user restart todou
  ```

## Verifying

```bash
systemctl --user status todou
journalctl --user -u todou -n 30        # "todou server listening on :8637 🥔"

curl -sSI http://localhost:8637/                 # 200 text/html, no-cache
curl -sSI http://localhost:8637/settings/tokens  # 200 text/html — deep link
curl -sS  http://localhost:8637/api/version      # {"version":"v0.2.0"} — see docs/release.md
curl -sS  http://localhost:8637/api/cli          # the CLI manifest, or a 404 if none is packed
curl -sS  http://localhost:8637/api/openapi.json # the API document
curl -sS  http://localhost:8637/api/nope         # JSON error, never HTML

loginctl show-user todou | grep Linger           # expect Linger=yes
```

## When it is slow

Every request is answered on one thread, and with PGlite the database runs on
it too. Every hour in which there were requests, the server logs how busy that
thread was and which kinds of request took the most of it. When it is stopped it
logs the same of the time since, unless that is less than a minute:

```bash
journalctl --user -u todou | grep 'load:'
# load: last 60.0 min, main thread 31% busy | GET /api/projects/:slug/search 310 requests 2.1 min | …
```

The time is what a kind of request spent in the database. An open event stream
(`GET /api/events`) goes on taking time after the hour it was opened in, so it
can be there with `0 requests`. PostgreSQL, and project databases in workers of
their own, are not on that thread and take no time in this count; what is left
is ordered by the number of requests. Requests are named by their route: no project, card or account is in the line.

## Behind a reverse proxy

Forward everything on one origin to `:8637` — do not split `/api` from the
static files, or the session cookie and SSE stream stop being same-origin.

Have the proxy set `X-Forwarded-Proto` (and `X-Forwarded-Host` if it
rewrites hosts), and append the client to `X-Forwarded-For`: the CLI
authorization page shows that address, and `todou login --no-browser` is
capped at 10 new codes per address (per /64 for IPv6) per 10 minutes. A
proxy the server does not trust puts every user behind its one address,
sharing that cap.
Forwarded headers are only believed when the TCP peer matches
`http.trusted_proxies`, which defaults to loopback:

```toml
[http]
trusted_proxies = ["127.0.0.1/32", "::1/128"]   # add your proxy's address/CIDR
public_origin = "https://todou.example"          # required with oidc; see below
```

At startup the server prints what `trusted_proxies` actually compiled to,
before anything else it does — so "did my configuration take effect" is
answered by the first line of the log, no shell on the host required:

```text
http.trusted_proxies compiled to: Address: IPv4 192.168.1.5 | Subnet: IPv4 10.0.0.0/8
```

An IPv6 entry that reaches into the IPv4-mapped block `::ffff:0:0/96`
matches IPv4 peers as well: `::/0`, and any `::/N` with N ≤ 80, matches
every IPv4 address, and `::ffff:10.0.0.0/104` matches `10.0.0.0/8`. The
startup line marks such a rule with the IPv4 range it reaches, and a warning
on stderr names the entry:

```text
http.trusted_proxies compiled to: Subnet: IPv6 ::/0 (also matches IPv4 0.0.0.0/0)
http.trusted_proxies: IPv6 entry "::/0" also trusts IPv4 0.0.0.0/0
```

The session cookie is `HttpOnly; SameSite=Lax`. It is also `Secure` when
`http.public_origin` is `https`, whatever the proxy reports, or when a trusted
proxy says `X-Forwarded-Proto: https`. A `Secure` cookie is named
`__Host-todou_session`, a name browsers let no other host set. One without
the flag is named `todou_session`, and is ignored wherever the cookie would be
`Secure`.

Browsers store a `Secure` cookie from a plain `http://` address only when that
address is localhost, and some not even then. A deployment whose
`public_origin` is `https` therefore cannot be signed in to at, say,
`http://192.168.1.5:8637`. `[auth] cookie_secure = false` allows that, and
costs the public address its protection: the session cookie then also travels
over plain HTTP, and another host under the same domain can replace it. The
server prints a warning at startup while it is set that way.

todou sends no `Strict-Transport-Security` header; have the reverse proxy
that terminates TLS send it.

For SSE (`/api/projects/:slug/events`), response buffering must be off.
Traefik and Caddy stream by default; nginx needs `proxy_buffering off`.

### Cross-origin writes

In every auth mode the server refuses a state-changing request (anything
but GET, HEAD and OPTIONS) that a browser sent from another site's page,
with 403 `cross_origin_request`. Requests carrying a Bearer token are
exempt, so the CLI and agents are unaffected wherever they connect from.

The browser's `Sec-Fetch-Site` header decides: `same-origin` and `none`
pass, `same-site` and `cross-site` do not. The proxy must pass that header
through, which every common proxy does by default. Browsers too old to send
it fall back to `Origin`, whose host must be the request's `Host`, a
trusted proxy's `X-Forwarded-Host`, or the host of `http.public_origin`. A
proxy that rewrites `Host` without saying so therefore needs one of the
other two for those browsers.

Writes that name an `application/json` body must send it as
`application/json`; any other content type is 415.

A path-prefix mount shares its origin with everything else served on that
host, so another application under the same origin counts as this
deployment's own pages. Give todou its own hostname if those applications
are not trusted with your users' sessions.

### Mounted under a subpath

Serving the API under a path prefix (`https://todou.example/tracker/api/…`)
works, provided both the proxy and the clients are configured for it.

The proxy must add the prefix to the `Location` header of every response it
forwards. Redirects are sent as root-absolute paths, so an unmodified
`Location` resolves against the origin root: the request leaves the mount
point and reaches whatever the proxy serves there instead. A card that has
moved to another project is the case where this shows up.

Point clients at the prefix rather than the origin —
`TODOU_SERVER=https://todou.example/tracker` for the CLI. A relocation is
recognised by comparing the address a redirect landed on against the
configured base URL, so a client holding the bare origin reads the moved
card's new address as an ordinary response and goes on using the old one.

The web UI needs the origin root. Its asset paths are root-absolute, so the
browser requests them from the origin whichever path the app was loaded from.

The web UI and the CLI therefore hold different base URLs by design, and a
link copied out of the browser names the origin while the CLI is pointed at
the prefix. `instead_of` on the CLI's server entry is what bridges them: the
list names the other addresses the same deployment answers at, and a pasted
link at one of them is localized before anything else looks at it. Setting
`http.public_origin` makes the CLI accept those links with no client
configuration at all — a URL whose origin the server declares as its own
addresses this deployment, so it needs no entry — and `instead_of` remains
the answer for a server that declares nothing and for a second alias.

Logging in asks for more than that. `todou login` sends a token only to the
server that issued it, and compares origins to tell. A prefix on the public
origin therefore needs nothing. Where the CLI is pointed at another origin,
such as an internal forwarding address, a declared `public_origin` is not
enough: whoever runs the CLI has to say that the two are one deployment,
either in `instead_of` beforehand or once on the command line, which stores
it there:

```bash
todou login http://198.51.100.7/todou --same-as https://todou.example
```

A server without `http.public_origin` declares nothing, so the CLI opens the
authorization page at the address it was given, which has to be one that
person's browser reaches.

## User content domain

By default an HTML, XML or SVG attachment runs in a sandbox on an opaque
origin: its scripts, forms and downloads work, but it has no cookies or
storage and cannot load the other files on its card. With a user content
domain, todou frames these files from a separate site instead, on one
subdomain per card. There a page keeps its own cookies and storage and loads
the files on its card by relative address, by name, or by their todou
attachment URLs. Files on other cards stay out of its reach. A file previewed
before it is sent is on no card yet, and runs in the default sandbox.

```toml
[http]
public_origin = "https://todou.example"                   # required with it
usercontent_origin = "https://todou-usercontent.example"  # or TODOU_HTTP_USERCONTENT_ORIGIN
```

The server refuses to start when:

- `public_origin` is not set;
- the user content origin uses `http` on a host other than `localhost` or
  `*.localhost` (its cookie is `Secure`);
- its host is todou's host, a subdomain of it, or a parent of it.

**The two must be different sites**, that is, different registrable domains
as the Public Suffix List counts them. `todou.example` with
`todou-usercontent.example` is right. Pages on todou's own site could write
cookies onto todou's domain, so the server refuses every request that the
browser marks as coming from the same site. The startup check cannot see
every case: `todou.corp.example` with `uc.corp.example` starts, and then no
framed file opens.

Each card gets a subdomain such as
`parasol-873-2d27dafdsgdxzv.todou-usercontent.example`, so the site needs a
wildcard DNS record (`*.todou-usercontent.example`) and a wildcard
certificate.

The reverse proxy forwards the wildcard to the same port as todou; the server
tells the two apart by host. It must pass the `Host` header through, or set
`X-Forwarded-Host` from a trusted proxy, and pass `Sec-Fetch-Site` and
`Sec-Fetch-Dest` through: the site decides from them which requests to
answer. With `forward` auth, do not put the proxy's sign-in in front of the
user content domain. The site authenticates with a cookie of its own and
never reads the identity headers, so a sign-in redirect there breaks every
framed file.

Users must open todou at `public_origin`. Only that origin may frame the
site's pages (`frame-ancestors`), so on any other address the browser blocks
every framed file.

The site's cookie is partitioned (`Partitioned`). Chrome, Edge, Firefox,
Safari 18.4 and Safari 26.2 and later accept it. Safari 18.5 to 26.1 do not,
and show "Couldn't open this file." in the frame.

A page's own cookies are set from a frame on another site than the tab's.
Chromium keeps only the ones the page writes with
`SameSite=None; Secure; Partitioned`; a plain `document.cookie = "a=1"` is
dropped there, while Firefox keeps it.

What the site does not protect against:

- **A page can set cookies on the whole user content domain, and pages of
  other cards can read them.** Browsers let a subdomain write cookies onto its
  parent domain; only listing the domain in the Public Suffix List stops
  that. The server is not affected: it reads only its own `__Host-` cookie,
  which no other card can write or overwrite. A page can also write enough
  large cookies that this browser's requests to other cards exceed the
  request header limit; those cards' pages then fail to open in that browser
  until its cookies are cleared.
- **Storage stays in the browser.** A card's localStorage and IndexedDB
  remain after the attachment is deleted, until the browser clears them.
- **Dialogs block the whole todou tab.** A page can use `prompt` to ask the
  reader for a password, and the dialog names only the card's subdomain.
- **A page can start a download without a click**, of content it generated
  itself, as it can without this setting.
- **Some browsers let a page out all the same**, by the channels listed under
  [External content](#external-content), as they do without this setting.

## External content

A card is text that other people wrote, and an image in it can sit on any
host. Loading it tells that host who opened the card and when. So nothing on a
card is loaded from another host until its reader allows it:

- An image of another host is an empty box with a `Load` button. In a mermaid
  diagram it is an empty place in the drawing, with the button below.
- An HTML, XML or SVG attachment runs, but without network access. `Network`
  in its title bar turns access on for that one file.

Each account can make either the default, under Settings › Appearance ›
External content.

### Origins you trust

```toml
[external_content]
# or TODOU_EXTERNAL_CONTENT_TRUSTED_ORIGINS, comma-separated
trusted_origins = ["https://fonts.googleapis.com", "https://fonts.gstatic.com"]
```

Images and HTML pages load from these origins without asking, straight from
the reader's browser. The two above are what a page with Google Fonts needs:
the first serves the stylesheet, the second the font files.

- Write bare origins: scheme, host and port, with no path. A leading `*.`
  covers every host below a name, `https://*.example.com`, but not the name
  itself.
- List the origin the content is served from in the end. Chromium does not
  let an HTML page follow a redirect, even from one listed origin to another.
- The list is public: `/api/version` and the page's own policy carry it.

### Image proxy

By default an image the reader allowed is loaded by the browser, so its host
sees the reader's address and browser. With the image proxy on, the server
fetches the image instead. Readers are still asked first, because the fetch
itself tells the host that somebody opened the card.

```toml
[http]
public_origin = "https://todou.example"      # required with it

[external_content.image_proxy]
origin = "https://img.todou.example"         # or TODOU_EXTERNAL_CONTENT_IMAGE_PROXY_ORIGIN
# allow_private_hosts = ["img.corp.example"] # …_IMAGE_PROXY_ALLOW_PRIVATE_HOSTS
# presign_expiry_seconds = 86400             # …_IMAGE_PROXY_PRESIGN_EXPIRY_SECONDS
# presign_align_seconds = 28800              # …_IMAGE_PROXY_PRESIGN_ALIGN_SECONDS
```

Setting `origin` turns the proxy on. The host needs a DNS record and a
certificate, and the reverse proxy forwards it to the same port as todou; the
server tells the two apart by host, so the `Host` header has to come through,
or `X-Forwarded-Host` from a trusted proxy. With `forward` auth, do not put
the proxy's sign-in in front of it: nothing there reads a sign-in.

The server refuses to start when `public_origin` is not set, or when the
origin has the same host as `public_origin`, another scheme, or a host under
the user content domain. A subdomain of todou is fine.

What the proxy holds to:

- **It reaches public addresses only.** Every address a name resolves to is
  checked, on every redirect, and the one that was checked is the one
  connected to. Private, loopback and link-local addresses are refused, and so
  are this machine's own and those of todou's own hosts. Ports are 80 and 443.
- **It passes on images only**: PNG, JPEG, GIF, WebP, AVIF and SVG, told by
  their content, up to 10 MB each and 10 seconds each, 16 at a time. One that
  its reader has not finished taking still counts.
- **It tells the image's host nothing about the reader.** The request carries
  `Accept` and `User-Agent: todou`.
- **It is no open proxy.** It fetches only addresses that todou signed, and
  todou signs an address only for somebody reading a text that contains it.

A signed address works for whoever has it until it expires, signed in or not,
as a presigned storage link does. It names one image and cannot be turned into
another. Expiry and alignment follow the rules of `storage.s3`'s settings of
the same names: an address is dated at the start of its 8-hour window and
expires 24 hours after that. Browsers keep an image for the alignment time; at
0 they keep none.

`allow_private_hosts` lists hosts, by exact name or address, that are exempt
from the address check, such as an image host on your own network. Anyone who
can write on a card can then have the server request any path on ports 80 and
443 of that host, and what follows from that is the operator's. A redirect
from such a host to another private one is refused.

### What a browser cannot close

Four channels are closed only by the `Connection-Allowlist` header, which
Chromium alone implements. In other browsers an HTML page written to do so
reaches its author by them, even with network access off, whether it is on a
card or previewed before it is sent. Images and markdown cannot use them.

| Channel | What the author learns | Chromium 152 and later | Earlier Chromium | Firefox | Safari |
|---|---|---|---|---|---|
| `preconnect` | When the card was opened, and the reader's IP address | Closed | Open | Open | Not tested |
| WebRTC | When the card was opened, and the reader's IP address | Closed | Open | Open | Not tested |
| DNS prefetch | When the card was opened, and the reader's DNS server | Closed | Open | Closed | Not tested |
| A frame sent to another host, or the page itself | When the card was opened, and the reader's IP address | Closed | Open: a connection, but no request | Closed | Not tested |

Measured on Chromium 156 and Firefox 153. "152 and later" is from Chromium's
release notes; the column for earlier versions was measured on 156 with the
header removed.

## Auth modes

`auth.mode` picks how HUMANS sign in — exactly one per deployment. Bearer
PATs (agents, the CLI) work identically in every mode and may hit the
backend port directly, bypassing any auth proxy. `GET /api/auth/mode` is
public; the web login page branches on it.

### `single` (default)

Zero-input login as the built-in `user` account. What this document
described so far; nothing to configure.

**It is for trying todou out, at an address only you can reach.** It asks
nobody for a credential: everyone who can reach the server is signed in as its
instance admin, reads and changes every project, and can issue tokens. The
server listens on every network interface and has no setting for that, so what
keeps others out is a firewall, or a container port published to `127.0.0.1`
alone. The server prints a warning at every start in this mode. To let anyone
else in, [move to another mode](#migrating-from-single-mode). That signs out
every browser, but [the tokens](#tokens-issued-in-single-mode) issued in this
mode stay valid until you revoke them.

### `oidc`

Authorization-code + PKCE against any OpenID Connect provider
(Keycloak, Authelia, Authentik, Google, …); the callback creates the same
30-day sliding DB session single mode uses. On a public provider like
Google, read [Who can sign in](#who-can-sign-in) first: unconfigured,
every account there can sign in.

```toml
[http]
public_origin = "https://todou.example"   # required; or TODOU_HTTP_PUBLIC_ORIGIN

[auth]
mode = "oidc"

[auth.oidc]
issuer = "https://auth.example.com"
client_id = "todou"
client_secret = "…"                  # or TODOU_AUTH_OIDC_CLIENT_SECRET
# label = "Example SSO"              # the sign-in button's name; default: the issuer's host
# scopes = "openid profile email"    # defaults
# login_claim = "preferred_username"
# auto_create = true

# Admission — unset by default, which admits anyone the IdP signs in.
# See "Who can sign in" below before leaving these empty.
# require_email_verified = true
# allowed_email_domains = ["example.com"]
# allowed_groups = ["todou-users"]
# groups_claim = "groups"           # default
```

The server refuses to start in this mode without `http.public_origin`. The
redirect URI of `[auth.oidc]` is always `<public_origin>/api/auth/callback`
([several providers](#several-providers) each have their own), never built
from the request's `Host` or `X-Forwarded-Host`: those carry whatever the
client sends, and an IdP that matches redirect URIs loosely would deliver
the authorization code to a host an attacker named.

Users sign in at `public_origin` only. A login started at any other
address the server answers on fails with `state_mismatch` when the IdP
sends the browser back.

Register the client with that redirect URI, exactly. If your IdP only
takes wildcard or regex patterns, scope them no wider than
`<public_origin>/api/auth/` — never the whole origin: todou serves
user-uploaded attachments on the same origin, and an origin-wide pattern
lets an authorization code be redirected onto user-controlled content.

Login maps the `login_claim` value to a todou login: lowercased, and a
value that is not already letters, digits and dashes is folded into one —
`alice@example.com` becomes `alice`, `John.Doe` becomes `john-doe`,
accents are dropped, and a name with nothing left (all CJK, say) becomes
`user`. Accounts are matched by the provider and the IdP's
`sub` claim alone — an asserted username is a public, re-registrable
name, never proof of owning an existing account, so it never matches
one. Unknown subjects are auto-created when `auto_create` is on, with
the username as the login; a taken login (human or machine alike), a
reserved one (`me`, `ghost`), or one made only of digits (which
`/users/<id>` would read as an id), gets a random `-xxxx` suffix instead.

Logging out ends the todou session only; the IdP session stays, so a
user who holds several accounts there can sign back in as another. The
next sign-in from that browser sends `prompt=login`, asking the IdP for
credentials again rather than reusing its session. An IdP that ignores
`prompt` signs the previous account straight back in, so on shared
machines users must also sign out at the IdP.

#### Several providers

One deployment can take sign-ins from several IdPs at once — one in the
house and one outside it, say, so that people still get in while either
is down. `[auth.oidc]` stays as it is and is the provider `oidc`; each
further one is a table of its own, named by an id you choose:

```toml
[auth.oidc]                          # the provider "oidc"
issuer = "https://auth.example.com"
client_id = "todou"
client_secret = "…"
label = "Example SSO"

[auth.oidc.providers.cloud]          # the provider "cloud"
label = "Cloud SSO"
issuer = "https://sso.example.net"
client_id = "todou"
client_secret = "…"                  # or TODOU_AUTH_OIDC_PROVIDERS_CLOUD_CLIENT_SECRET
auto_create = false
```

- A provider table takes every key `[auth.oidc]` does, and inherits
  none of them: admission settings, `auto_create`, the internal
  endpoints and `token_endpoint_auth_method` each apply to their own
  provider only.
- An id is 1–32 lowercase letters, digits or `-`, starting with a
  letter; `single`, `forward` and `legacy` are reserved. With no
  `issuer`, `client_id` or `client_secret` under `[auth.oidc]`, a
  provider table may itself be called `oidc`.
- Only `client_secret` has a variable per provider:
  `TODOU_AUTH_OIDC_PROVIDERS_<ID>_CLIENT_SECRET`, the id upper-cased
  with `-` turned into `_`. The other keys go in `todou.toml`.
- Each provider has its own redirect URI:
  `<public_origin>/api/auth/callback` for `oidc`,
  `<public_origin>/api/auth/callback/<id>` for the others. Register each
  with its own IdP. Separate addresses are what stop a code one IdP
  issued from being redeemed at another (the mix-up attack).
- Accounts are matched by the id together with the `sub`, so an IdP that
  moves to another domain keeps its accounts as long as only `issuer`
  changes. Renaming an id detaches every account from it — move them
  with `todou-server user move-provider --from <old> --to <new>`. And a
  different IdP needs a new id: under the old one, its `sub` values
  would be matched against the old IdP's accounts.

With more than one provider, the login page lists a "Sign in with
<label>" button for each, in the order of the config, instead of going
straight to an IdP. A provider that cannot be reached sends the person
back there with the error, and the other buttons still work.

People link the other providers to their account themselves, under
Settings → Sign-in, which appears once two or more providers are
configured. Link sends them through that IdP's sign-in, which is asked
for credentials (`prompt=login`); Unlink removes one as long as another
configured provider still signs the account in. An identity already
linked to a different account is refused — joining two accounts is
`todou-server user adopt`. Unlinking does not end the account's existing
sessions or tokens.

#### Who can sign in

**With the admission settings unset — the default — anyone the IdP will
authenticate for this client can sign in, and with `auto_create` on,
gets an account.** Every account can upload attachments and reach
every endpoint that only asks for a signed-in user, and can create
projects unless you restrict that ([Who can create
projects](#who-can-create-projects)). Connecting an IdP is not access
control by itself: the IdP's own rules are then the only boundary. On a public provider such as Google
or GitLab.com, or an IdP with self-registration, that boundary is
"anyone with an account there", which makes the deployment an open
signup service.

Narrow it at the IdP (assign the client to specific users or groups,
turn self-registration off), or here, or both:

| Setting | Admits a sign-in when |
|---|---|
| `require_email_verified = true` | the `email_verified` claim is `true` |
| `allowed_email_domains = [...]` | the `email` claim's domain is one of these, matched exactly and case-insensitively (`corp.example` does not admit `dev.corp.example`) |
| `allowed_groups = [...]` | the `groups_claim` claim (default `groups`, a list or a single string) shares at least one entry with this list, case-sensitively |

Every setting given must hold. A claim missing from the ID token is
read from userinfo; a claim the IdP sends in neither place refuses the
sign-in, so make sure the client's scopes and claim mappers actually
emit it (Keycloak, for one, sends `groups` only through a mapper you
add). The refused user lands on the login page with
`admission_denied`; the subject and the reason go to the server log.

`allowed_email_domains` trusts the `email` claim as the IdP states it.
On an IdP where users can type in any address unverified, a domain
list without `require_email_verified` admits anyone who claims an
address at your domain; turn both on unless your IdP only issues
addresses it controls.

The check runs on every sign-in, existing accounts included, before
any account is looked up or created. Two things it does not reach:

- **Sessions and tokens already issued.** A web session lasts 30 days
  and slides on use; PATs, including those the CLI obtained through
  device authorization, do not expire by themselves, and neither do
  the agents the account owns. Removing someone from the IdP group
  stops their next sign-in and nothing else. To end the rest, deactivate
  the account under **Administration → Users**: its sessions end at
  once, and its tokens and those of its agents stop working while it
  stays deactivated. Reactivating it brings the tokens and agents back
  as they were; the person signs in again.
- **The first instance admin.** The bootstrap below still applies, but
  only to the first sign-in that passes admission — so set the
  settings before the first sign-in, and make sure your own account
  passes them.

Invite links do not change who gets in. A project admin can hand one to
somebody without an account, and that person still has to pass the
settings above and, with `auto_create` off, needs an account first. The
link's token is part of the address of its page, so the reverse proxy's
access log holds it; a link expires within 30 days.

#### Who can create projects

Every account can create projects until an instance admin chooses
otherwise under **Administration → Projects** in the account menu:

| Rule | Who can create a project |
|---|---|
| Everyone (the default) | any account |
| Everyone, up to N projects each | any account that has fewer than N, N from 1 to 1000 |
| Instance admins only | instance admins |

The server enforces it, so the web app, `todou api` and agents' tokens
meet the same check; a refusal is a 403 with the code
`project_creation_restricted` or `project_limit_reached`.

- **Agents count against their owner.** A person's projects and those
  of all their agents are counted together against the person's limit,
  and an agent may create a project only when its owner may.
- **Instance admins are never limited**, nor are their agents, under
  any of the three rules.
- **Existing projects stay.** Lowering the limit below what someone
  already has deletes nothing; they cannot create another until they
  are under it again. Deleting a project frees its place.
- **A project stays with its creator** until the creator is removed
  from it. It then counts against the admin who joined it earliest, or
  against nobody if it has no admin left. Projects created before this
  setting existed were assigned the same way when the server was
  upgraded.

One person can have a limit of their own, replacing the deployment's
for them and their agents. An instance admin sets it on the person's
page under **Administration → Users**, or with `todou api`:

```sh
todou api PUT /admin/users/alice/project-limit --body '{"override":{"limit":20}}'
todou api PUT /admin/users/alice/project-limit --body '{"override":{"limit":null}}'  # no limit
todou api PUT /admin/users/alice/project-limit --body '{"override":null}'            # back to the deployment's
```

It has no effect under "Instance admins only". An agent with an owner
has no limit of its own; set its owner's.

#### The first sign-in becomes instance admin

On a database with no human accounts yet, the first account created
becomes instance admin: implicitly admin of every project, private ones
included, and able to manage every agent. That is whoever completes a
sign-in first, and nothing ties it to the operator — on an IdP that
lets other people in (a public provider such as Google, open
registration, a shared tenant), anyone who reaches a freshly started
deployment before you do takes the bit, and with it every project you
create afterwards.

So on a new deployment:

1. Sign in yourself before the deployment is reachable by anyone else,
   or before the IdP admits anyone but you.
2. Check `todou-server user list`: the `admin` column should name your
   account and nobody else.
3. Only then open the IdP or the deployment up.

An instance admin grants or revokes the bit on a person's page under
**Administration → Users**, for anyone but themselves; through a token,
that token needs the `auth` scope. On the server,
`todou-server user promote <login>` grants the bit and
`todou-server user demote <login>` revokes it; stop the server first on
PGlite. Either way it takes effect from that account's next request.
Demoting keeps the project memberships the account holds in its own
right, which includes every project one of its agents is in. A
deployment migrated from `single` mode already has its admin (the
builtin account), so no sign-in becomes one.

Discovery publishes one set of addresses, but two different parties
dial them. The browser is sent to `authorization_endpoint`, and
`issuer` stops being an address once discovery is done — it is the
identity compared verbatim against the ID token's `iss`. The other
three, `token_endpoint`, `userinfo_endpoint` and `jwks_uri`, are dialled
by the todou server itself, and that traffic can be pointed somewhere
shorter than the public load balancers:

```toml
[auth.oidc]
issuer = "https://auth.example.com"   # stays public: browsers, and `iss`

# Rebases only the addresses the server dials. Paths stay as discovery
# published them, so an IdP upgrade that moves them changes nothing here.
internal_origin = "http://keycloak.identity.svc:8080"

# Where an internal path differs from the published one, write the whole
# URL. Each of these wins over internal_origin.
# token_endpoint = "http://keycloak.identity.svc:8080/realms/x/token"
# userinfo_endpoint = "…"
# jwks_uri = "…"
```

All four are optional, take `TODOU_AUTH_OIDC_*` env equivalents
(`…_INTERNAL_ORIGIN`, `…_TOKEN_ENDPOINT`, `…_USERINFO_ENDPOINT`,
`…_JWKS_URI`), and are validated at startup, so a malformed value is a
boot error instead of a surprise at someone's first login:
`internal_origin` must be a bare origin (no path, query or credentials),
the single-endpoint keys absolute http(s) URLs. An https `issuer`
reached over a plaintext-http internal address is supported.

The discovery document itself is still fetched over the public issuer.
It is read once per process, and `openid-client` requires the `issuer`
inside it to equal the URL it came from.

There is no fallback to the public address. An unreachable internal
address fails the login — `exchange_failed`, or `claim_missing` when it
is userinfo — with the reason in the server log. Falling back would make
every login pay an internal timeout first, and would hide a wrong
address indefinitely behind a deployment that looks healthy.

Proving todou is the client it claims to be happens once per login, on
the token endpoint. By default the method comes from what discovery
declared in `token_endpoint_auth_methods_supported`: `client_secret_post`
when the list offers it, `client_secret_basic` when that is the only one
of the two offered, and `client_secret_post` when the IdP declares
nothing or declares only methods todou does not implement. A declaration
todou cannot read is never a refusal to log in.

Some IdPs declare one method and accept another. Override the
negotiation for those:

```toml
[auth.oidc]
issuer = "https://auth.example.com"
client_id = "todou"
client_secret = "…"

# This IdP declares support for post and accepts only basic.
token_endpoint_auth_method = "client_secret_basic"
```

The values are `client_secret_post` and `client_secret_basic` — what the
`client_secret` that oidc mode requires can support. The env equivalent
is `TODOU_AUTH_OIDC_TOKEN_ENDPOINT_AUTH_METHOD`, and the value is checked
at startup like the addresses above, so a misspelling is a boot error.
The key is named after the field in your IdP's *client* settings, not
after the server-side `…_methods_supported` list it overrides; whatever
that field is set to is what belongs here.

**Upgrading:** a deployment whose IdP declares only `client_secret_basic`
while accepting only post logs in today and stops after this version,
because the declaration is now believed. Add
`token_endpoint_auth_method = "client_secret_post"` to restore it.
Nothing can catch this at startup — the declaration is todou's only
information about the IdP, and it is the thing that is wrong.

A method the IdP rejects fails the login with `exchange_failed`, the
server log carrying the IdP's 401 `invalid_client`. A wrong
`client_secret` looks exactly the same, because that is all the IdP
says. todou does not retry with the other method: a 401 does not
distinguish the two causes, and retrying would leave a misconfigured
deployment looking healthy while every failed login paid for two round
trips.

#### Switching to another IdP

1. Add the new IdP as [a provider of its own](#several-providers), with
   `auto_create = false`, and restart. Both sign people in now — the new
   one only into accounts that have linked it.
2. Everybody signs in with the old one and links the new one under
   Settings → Sign-in.
3. `todou-server user list` shows who has: the new id appears among
   their `identities`.
4. Bind anyone who could not link it themselves: on their page under
   **Administration → Users**, or with
   `todou-server user bind-subject <login> --provider <new id> --subject
   <their sub at the new IdP>`. Signing in at the new IdP with no
   account shows them the subject to send you.
5. Remove the old provider and restart. Identities left under it no
   longer sign anyone in, and no longer show under Settings → Sign-in.

### Migrating from `single` mode

The builtin account holds your history, and nothing adopts it
automatically. Hand it your IdP identity explicitly:

1. Switch `auth.mode`, restart, and sign in once — this creates a fresh
   account bound to your IdP identity. That first start signs out every
   browser, since `single` mode signed in whoever asked.
2. Stop the server if it runs on PGlite (the data directory is
   single-process; postgres deployments can stay up).
3. `todou-server user adopt --into user --from <your-idp-username>` —
   the history account takes over every sign-in of the new account
   *and* its login; the emptied shell is renamed `…-retired-<id>` and
   deactivated. Add `--keep-login` if the history account already has the
   login you want (the shell then carries a suffixed variant of it).
4. Start the server and sign in again: you are your history.
5. Decide what happens to [the tokens issued in `single`
   mode](#tokens-issued-in-single-mode), which are still valid.

`todou-server user list` shows every account's sign-ins as
`provider:subject`;
`user bind-subject <login> --subject <value> [--provider <id>] [--force|--clear]`
repairs a wrong one. `--provider` can be left out where there is only
one: `forward` in forward mode, `single` in single mode, the oidc
provider when exactly one is configured. The history account keeps its
`single:builtin` sign-in through the adopt, so switching back to single
mode signs in that same account.

#### Tokens issued in `single` mode

They keep working after the switch, CLI logins and agents' tokens included.
In `single` mode anyone who could reach the server could issue one, for the
administrator or for an agent, so revoke them unless that was only you. Stop
the server first on PGlite:

```bash
# Lists what was issued before the switch. Run it again without --dry-run to
# revoke it; --all in place of --before takes everything.
todou-server user revoke-credentials --before 2026-01-31T09:00:00Z --dry-run
```

A rotated token counts from when it was first issued. One that was issued
after the switch, by somebody holding an older one, looks like any other, and
only `--all` is sure to catch it. Afterwards, log the CLI in again
(`todou login`) and issue each affected agent a new token.

The command ends sessions as well. A server that left `single` mode on v0.6.8
or earlier needs it for those too: the mode was not recorded then, so no start
has ended them, and the same goes for upgrading from such a version and
switching in one restart. Starting the new version once in `single` mode
before the switch avoids that. `todou-server user list` shows when each
account was created, which dates the switch where the first sign-in created
one.

Deployments that ran forward mode before subject keying existed carry
humans with no subject binding — those accounts will not be matched
again; bind each once with `user bind-subject <login> --subject <the
forwarded username>`.

### `forward`

Trust an authenticating reverse proxy (Authelia forward-auth,
oauth2-proxy, Tailscale serve, …) to assert the user on every request via
a header. No sessions, no cookies; logout lives in the proxy, and the web
UI hides its logout button.

```toml
[auth]
mode = "forward"

[auth.forward]
user_header = "Remote-User"          # Authelia
# subject_header = "X-Auth-Request-User"  # a stable id; see "Stable subjects"
# migrate_legacy_subjects = false
# name_header = "Remote-Name"        # optional, read only when creating the user
# email_header = "Remote-Email"
# auto_create = true

# Admission — unset by default, which admits anyone the proxy lets through.
# groups_header = "Remote-Groups"     # oauth2-proxy: "X-Auth-Request-Groups"
# allowed_groups = ["todou-users"]    # needs groups_header
# allowed_email_domains = ["example.com"]  # needs email_header
```

Two hard requirements, both enforced:

- the request must come from a peer in `http.trusted_proxies`, and
- **the proxy must strip/overwrite the identity header on every route** —
  a client that can reach the backend port directly, or a proxy that
  passes the header through, is an impersonation hole.

The proxy attaches the identity to whatever the browser sends it, so a
request another site's page triggers arrives authenticated. todou refuses
those writes itself (see [Cross-origin writes](#cross-origin-writes)),
which covers proxies without any cookie, such as Tailscale serve. Still set
the proxy's own session cookie to `SameSite=Lax` or `Strict`
(oauth2-proxy: `--cookie-samesite=lax`): oauth2-proxy sets no SameSite by
default, and the server-side check cannot help a browser that sends neither
`Sec-Fetch-Site` nor `Origin`.

The 401 messages keep the failure modes distinguishable. "Untrusted peer"
(check `http.trusted_proxies`), "identity header missing" (the proxy must
set it), and "no peer address at all" (a socket-level anomaly no
configuration can fix) each say which side is misconfigured. The peer
address the server observed is written to the server log only — it may
belong to another reverse proxy, so it never appears in a response.

Provisioning follows the same rules as oidc (subject keying, auto-create
with suffixing, and [the first sign-in becomes instance
admin](#the-first-sign-in-becomes-instance-admin) — here any request the
proxy authenticates counts as one), and the login comes from
`user_header` the same way — so Tailscale serve's email-shaped
`Tailscale-User-Login` signs in fine. Without `subject_header` the
`user_header` value, lowercased but otherwise as sent, doubles as the
stored subject, so
renaming a login inside todou never detaches the identity.

**Admission works the same way as oidc's, and leaving it unset carries
the same risk**: anyone the proxy authenticates gets an account, so the
proxy's own access rules (Authelia's access control, oauth2-proxy's
`--allowed-group` / `--email-domain`) are the only boundary unless the
settings above are set. `allowed_groups` reads `groups_header` as a
comma-separated list, the form oauth2-proxy and Authelia send;
`allowed_email_domains` reads `email_header`. The server refuses to
start with either list set but its header not. A refused request gets a
403 `admission_denied`, with the reason in the server log; the person
sees only that they have no access. With `auto_create = false`, somebody
without an account gets a 403 `provision_denied` and sees the subject to
send you, which `user bind-subject` or Administration → Users binds to an
account.

Because forward mode has no sessions, the check runs on every request,
so an account the proxy stops vouching for loses web access straight
away. Bearer PATs skip the identity headers entirely and keep working,
as they do in oidc mode. There is no `require_email_verified`: proxies
do not forward a verified-email flag, so whether `email_header` carries
a verified address is up to the proxy and its IdP.

#### Stable subjects

Without `subject_header`, the username is the identity: whoever the
upstream later hands the same username to — after the original holder
left, or in different capitals, since it is lowercased — signs in to the
original holder's account. That is safe only while the upstream never
reissues usernames. A proxy that can forward a stable per-user id should
send it in a second header and name that header `subject_header`. Its
value is stored and compared exactly as sent, case included, like an
oidc `sub`; `user_header` still supplies the login. A request without it
gets the same 401 as a missing `user_header` — never a fall-back to the
username.

oauth2-proxy with an OIDC provider (and `--set-xauthrequest`):

```toml
user_header = "X-Auth-Request-Preferred-Username"
subject_header = "X-Auth-Request-User"
```

With an OIDC provider, `X-Auth-Request-User` is the IdP's `sub`, not a
username. With oauth2-proxy's GitHub provider it is the GitHub handle,
which can be renamed and re-registered by someone else, so it is no
stable id there.

Authentik:

```toml
user_header = "X-authentik-username"
subject_header = "X-authentik-uid"
```

The uid changes if Authentik is reinstalled; rebind each account then
with `user bind-subject`.

Authelia and Tailscale serve forward no stable id. Behind them, the only
protection is an upstream that never reissues usernames.

#### Moving an existing deployment onto a stable subject

Every account an existing forward deployment created is keyed by its old
subject, so configuring `subject_header` alone makes each person a new,
empty, suffixed account on their next request. Move them across:

1. Set `subject_header`, set `migrate_legacy_subjects = true`, restart.
2. Have everybody sign in once. Each first request re-keys that account
   onto the stable id (matched by the lowercased username or the
   lowercased old subject); the server log reports every one, by login
   and account id.
3. Remove `migrate_legacy_subjects` and restart.
4. Anyone who missed the window: `todou-server user bind-subject <login>
   --subject <id> --force`.

While the switch is on, a username can still claim any account that has
not been re-keyed yet, which is the hole this closes; the server warns at
startup until the switch is off.

Deployments that followed earlier versions of this guide and set
`user_header = "X-Auth-Request-User"` for oauth2-proxy have the IdP's
`sub` (a UUID or a long number) as everybody's login. After switching to
the configuration above, users can change their login in their profile
settings.

### Upgrading to provider-keyed sign-ins

Sign-ins used to be one subject per account, matched against whichever
mode was running. They are now kept per provider — `oidc` or an id from
`[auth.oidc.providers]`, `forward`, and `single` for the builtin
account — and the upgrade's migration cannot read the config to tell
which provider an existing subject came from:

- The first start after the upgrade hands them to the provider of the
  running mode: `forward` in forward mode, `oidc` in oidc mode when
  `[auth.oidc]` is configured. That is the provider they were matched
  against before, so nothing changes for these deployments.
- A deployment configured with `[auth.oidc.providers]` alone has no
  provider to hand them to. The server logs a warning at every start
  with how many are left; `todou-server user move-provider --from legacy
  --to <id>` files them under the provider they belong to.
- The builtin account's subject `builtin` becomes its `single` sign-in,
  which no forward header or IdP `sub` can reach any more. Every account
  bound to `builtin` is taken for the builtin one, so a forward or oidc
  user whose upstream id really was `builtin` loses that sign-in; restore
  it with `todou-server user bind-subject <login> --provider <forward or
  the oidc id> --subject builtin`.
- Forward and native oidc no longer share sign-ins. Switching a
  deployment from one to the other against the same IdP, where the
  forwarded subject is the IdP's `sub`, takes
  `todou-server user move-provider --from forward --to oidc` (or the
  other way round), or a `bind-subject` per person.

## Attachment caching

On local disk (`backend = "fs"`, the default) todou streams every attachment
itself. On S3 it streams two things only: the HTML, XML and SVG that `/view`
hands to a frame, and, while `browser_cors` is off, `/raw`, the address the
web app's scripts read a file's bytes from (text previews, downloading
several files at once). The responses todou streams let the browser keep
the file:

- `Cache-Control: private, max-age=28800`: eight hours, fixed on fs. On S3
  `/raw` follows `presign_align_seconds` instead, and at `0` answers
  `private, no-cache`, which has the browser store the file but ask before
  each use.
- An `ETag`. Asked again with `If-None-Match`, todou checks access as it
  always does and answers `304 Not Modified` without reading the file.

HTML, XML and SVG on `/view` are the exception: one address answers a frame
and a tab differently, so they stay `no-store`, with no `ETag`. The [user
content domain](#user-content-domain) is `no-store` throughout.

What that costs: a browser uses a file it keeps for up to eight hours
without asking, so in that browser moving the attachment to the trash,
removing someone from the project or deleting the card takes effect within
eight hours. The cache belongs to the browser profile, not the account:
someone signing in to another account in the same profile sees the cached
files too. An fs deployment has no setting to turn this off.

On S3, downloads and every other `/view` are redirects to the store, cached
as [Download links and caching](#download-links-and-caching) describes.

## Image sizes

todou reads the pixel size of every PNG, JPEG, GIF, WebP and AVIF as it is
uploaded, so that a page can keep an image's place before the image arrives.

Files uploaded before a deployment had this are read once, after the first
start on the new version. It happens in the background, while the server is
already answering: the first 256 KB of each old image, four at a time. With
S3 that is one ranged GET per image. The log says `attachment sizes: … image(s)
measured` when it is done. Stopping the server midway loses nothing; the next
start does the rest, and tries again any file the store failed to return.

## S3 attachment storage

Attachments and avatars default to local disk (`[storage] path`). Setting
`backend = "s3"` moves the blobs to any S3-compatible store (MinIO, AWS
S3, R2). Public URLs never change — the API still serves
`/api/projects/<slug>/attachments/<id>/download/<name>` and friends — but
downloads, and `/view` for every type except HTML, XML and SVG, answer with a
302 to a presigned URL (see *Download links and caching* below); so does
`/raw`, the address the web app's scripts read, once `browser_cors` is on.
Browsers upload straight to the store via a presigned PUT (the multipart API
stays as the fallback and keeps old CLI binaries working).

```toml
[storage]
backend = "s3"
# path stays meaningful: it is the fs end of `storage migrate`.
path = "./data/attachments"

[storage.s3]
endpoint = "http://127.0.0.1:9000"     # server-side operations
# Browsers must reach this one; presigned signatures are host-bound.
# Empty = same as endpoint.
public_endpoint = "https://files.example.com"
region = "us-east-1"
bucket = "todou-attachments"
# key_prefix = "todou/"                # namespace inside a shared bucket
# force_path_style = true              # default; AWS virtual-host: false
access_key_id = ""                     # or TODOU_STORAGE_S3_ACCESS_KEY_ID,
secret_access_key = ""                 # or AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY
# presign_expiry_seconds = 86400       # download links, from the window start
# presign_align_seconds = 28800        # one download link per window; 0 = off
# browser_cors = false                 # true once the bucket's CORS admits GETs
# upload_expiry_seconds = 3600         # direct-upload PUT window
# request_timeout_ms = 30000
# retries = 3
```

Credentials resolve in order: `TODOU_STORAGE_S3_*` environment >
`todou.toml` > standard `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`
(+ `AWS_SESSION_TOKEN`). The startup log names the source; the server
refuses to boot if the bucket is unreachable.

Three operational requirements:

- **Bucket CORS.** Direct uploads (PUT) are cross-origin requests from the
  browser. So are the web app's reads of a file's bytes (text previews,
  downloading several files at once) once `browser_cors = true`; with it
  off, the default, todou streams those reads itself, and the bucket needs
  no GET rule. Turn it on only once the policy admits GET: todou cannot see
  the policy, and a read the bucket refuses fails in the browser. MinIO's
  default configuration already reflects any origin. On AWS, attach a CORS
  policy to the bucket, e.g.:

  ```json
  [{ "AllowedMethods": ["GET", "PUT"],
     "AllowedOrigins": ["https://todou.example"],
     "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"] }]
  ```

  With `browser_cors` off, a missing CORS policy is not an outage: clients
  fall back to the multipart upload API automatically, and plain
  link/image downloads (top-level navigations) don't need CORS at all.

- **Keep `public_endpoint` on its own origin**, not a path under the API
  host. HTML, XML and SVG attachments never come from the bucket in a form
  a browser renders: the server streams them through `/view` itself, and
  only into a sandboxed frame on todou's own pages — opening a `/view`
  address directly lands on todou's page that frames the file under a bar
  saying it is not part of todou. That needs HTTPS: the server tells a
  frame from a tab by the browser's `Sec-Fetch-Dest` header, which browsers
  send only to secure origins (and `localhost`), so over plain HTTP the file
  opens on its own, CSP-sandboxed as before. Every other type opened through
  `/view` — an image, a PDF, a text file — does come from the bucket, inline
  and without todou's CSP sandbox, which is safe only on an origin of its
  own. A separate origin also removes the whole class of same-origin
  confusion.

- **Set `X-Content-Type-Options: nosniff` as a default response header**
  on the bucket, or at the CDN in front of it. Attachment responses the
  server streams carry it itself, but a download or a view here is a 302 to
  a presigned URL, and S3 replays only a fixed set of `response-*` overrides
  that does not include this one — nothing in the presign can add the
  header. Without it, a stored
  `text/javascript` served from the bucket's origin is executable in a
  `script` destination. The separate-origin requirement above is what
  keeps this from being urgent: a presigned URL on its own origin is a
  capability that authenticates itself, and an attacker's script host on
  an origin that is not the application's gains them nothing they could
  not get from their own server. It becomes a real hole only when that
  origin is shared with the app, which is what that bullet forbids — so a
  deployment already following it can set this header on whatever
  schedule it likes, and one that is not has a reason to fix the origin
  first.

### Download links and caching

A download link is signed as of the start of the current
`presign_align_seconds` window — with the default 28800, the windows begin
at 00:00, 08:00 and 16:00 UTC — and expires `presign_expiry_seconds` after
that start. Every request for an attachment within a window therefore gets
the same link, valid for 16 to 24 hours from when it is handed out with the
defaults. `/view` and `/raw` links are signed the same way, so an
attachment has three links per window — a download, a view and a script's
read — each kept under its own URL. A browser caches by URL, so that is
what lets it keep images:

- The 302 carries `Cache-Control: private, max-age=<seconds left in the
  window>`.
- The link asks the store, through the signed `response-cache-control`
  parameter, to answer with `Cache-Control: private,
  max-age=<presign_align_seconds>, immutable`. AWS S3 and MinIO honour the
  parameter; a store that ignores it still serves the file, only without
  that header.

A browser then fetches each image once per window. What that costs:

- A link works without a session until it expires. Moving an attachment to
  the trash or removing someone from the project does not revoke links
  already handed out; erasing a project deletes its objects, and their links
  then answer 404.
- A browser keeps the redirect until the window ends, so in that browser a
  trashed attachment or a revoked membership takes effect at the next window
  boundary at the latest. The cache belongs to the browser profile, not the
  account: someone signing in to another account in the same profile
  follows the cached redirects too.

`presign_align_seconds` must be less than `presign_expiry_seconds`, or the
server refuses to start; a deployment that pinned `presign_expiry_seconds`
to 28800 or less has to lower `presign_align_seconds` below it as well. `0`
turns alignment off: links are signed at the current second and the 302 is
`no-store`, which with `presign_expiry_seconds = 300` is how earlier
releases behaved. `presign_align_seconds` also sets how long a browser keeps
`/raw` while todou streams it itself; see [Attachment
caching](#attachment-caching).

### Migrating existing attachments

```sh
todou-server storage migrate --to s3 --dry-run   # inventory, writes nothing
todou-server storage migrate --to s3             # idempotent, resumable
# … verify the counts, then flip backend = "s3" and restart …
```

The copy walks the databases (avatars + every project's attachments), so
it never lists the bucket; keys already present with the right size are
skipped, which makes interrupted runs safely re-runnable. The source is
never deleted. Rolling back is the same command with `--to fs` (to pick
up anything uploaded to s3 since the switch) plus flipping
`backend = "fs"` back.

### Reaping abandoned direct uploads

A direct upload that is requested but never completed leaves an object
with no attachment row. A completed one can too: completing copies the
file to the attachment's own key and deletes the uploaded object, but the
upload URL keeps accepting writes until it expires. Every issued upload is
recorded in the database, so cleanup is database-driven, and the server
does it on its own: the hourly housekeeping tick deletes what is left at
the upload key once it is older than expiry+24h and logs
each one as `housekeeping: deleted orphan object …`. The tick only runs
this on the s3 backend; rows left over from an earlier s3 deployment are
kept, since they name objects in a bucket the server no longer uses.

The same pass is available by hand, to preview it or to reap sooner:

```sh
todou-server storage gc --dry-run    # list what would be reaped
todou-server storage gc              # delete orphans older than expiry+24h
todou-server storage gc --min-age 0  # anything past its presign expiry
```

It exits 1 if any project database could not be walked; the other
projects are still reaped.

### Reaping unsent draft attachments

The web editors upload a file as a *draft* the moment its comment or
description is submitted, and the draft only becomes an attachment when that
text is saved. When the save fails and the text is abandoned, the draft is
left behind, seen by nobody but its uploader. The same hourly tick deletes
drafts uploaded more than 60 days ago — row and object, on every backend, fs
included — and logs `housekeeping: deleted draft attachment …`.

The time is that long because a comment that was not sent waits in its
writer's browser, for 30 days from when they last opened the card or changed
the text, and it links the files that already went up. Counting 60 days from
the upload keeps the files for every such comment last opened within 30 days
of it.

`storage gc` runs that pass too, after the direct-upload one, with the same
60 days. `--min-age` does not apply to it; the draft's age in hours is
`--draft-min-age`:

```sh
todou-server storage gc --dry-run --draft-min-age 720   # drafts over 30 days old
```

With fewer than 1440 hours, a comment sent later from such a browser shows
broken images.

### Files of deleted projects

Deleting a project deletes its attachments, its icon and its direct-upload
objects on the spot. Before anything is removed, every one of those keys is
written to a list in the system database, in the same transaction that takes
the project out of the registry; a delete that fails there stays on the list.
So does an upload key whose URL has not expired yet, because the URL keeps
accepting writes after the project is gone. The hourly tick works through
the list — failed deletes at once, upload keys at expiry+24h — on every
backend, and `storage gc` runs the same pass after the other two. A key that
a live project's attachment still names, such as one on a card moved out
before the deletion, is dropped from the list and its file kept.

If a project's database cannot be read, deleting the project fails with a
500 and nothing is removed, rather than leaving files nobody can find again.

Projects deleted before this list existed left their files behind with no
record anywhere. `storage orphans` finds them by listing the store itself —
the whole bucket or fs root, so it runs only when you ask:

```sh
todou-server storage orphans            # list orphans; deletes nothing
todou-server storage orphans --delete   # delete what it lists
```

It considers only keys of the shape this server mints, older than
`--min-age` hours (default 24), that no avatar, icon, attachment, direct
upload or pending list entry names; other objects in a shared bucket are never
touched. `--delete` reads the databases again before deleting and spares
anything named by then. Read the list once without `--delete` first. It exits
1 if any project database cannot be read, deleting nothing.

### Storing references as links, once

A reference used to be a token the reader resolved on every render, under a
pile of rules about who owned the card and how it spelled its numbers back
then. It is now resolved when it is submitted and stored as an explicit link
onto the target's permanent address (see
[external-trackers.md](external-trackers.md#how-a-reference-is-stored)).

Text written before that change still holds tokens, and one walk converted
it: `todou-server refs migrate`, which read each piece under the rules that
were in force where and when it was written. **That command shipped in 0.4.0
and is gone from this version; 0.5.1 is the last release that carries it.**
The machinery behind it went with it — the server no longer reads any
project's prefix as of a past instant.

**If this deployment never ran the pass, do not upgrade straight to this
version.** Upgrade to 0.5.1 first, run the pass there, then upgrade the rest
of the way:

```sh
todou-server refs migrate --dry-run    # on 0.5.1: report what would be rewritten
todou-server refs migrate              # rewrite it
todou-server refs migrate --dry-run    # confirm: nothing left to do
```

Run it by hand rather than from the deploy script. It is idempotent, so a
real run after a `--dry-run` is safe, and `--project <slug>` limits the walk
to one project. It refuses to start while any project's slug is all digits,
naming them: an all-digit path segment is read as a project id, so such a
slug would make `/projects/12/` mean two things. Rename them first. New
projects cannot take one. If `todou-server attachments relabel` is also
pending, run that one on 0.5.1 too, after this one (see below).

What it rewrote: bodies, comments and every version of every spec document,
plus the reference events, whose `cross_referenced` type became `referenced`
and whose rows gained the id of the project that wrote them. A rewritten body
or comment records a revision holding the original text, and nothing outside
the spans holding a reference changed. The dry run ended with the spellings
it could not resolve — a target that never existed, or one that is gone.
Those stay verbatim, which is the intended answer, but the list is worth
reading once before the real run.

Skipping the pass costs correctness rather than breaking the server. Stored
text keeps its bare tokens, and from this version on a bare token is read
under whoever holds that prefix **now** rather than under whoever held it
when the text was written, so a reference can end up pointing at a different
project. Nothing repairs that afterwards.

### Relabelling attachment links after the filename migration

Migration 0013 makes attachment filenames unique within a card, which renames
the files that clashed and every stored `image.<ext>` — the name browsers give
a pasted screenshot. It runs with the rest of the migrations; nothing to do.

No link breaks: an attachment URL addresses the file by id and the last
segment is decoration. What goes stale is what a reader sees — link text that
spelled out the old filename, and that last URL segment. Fixing it is one
optional pass afterwards:

```sh
todou-server attachments relabel --dry-run    # report what would change
todou-server attachments relabel              # change it
todou-server attachments relabel --dry-run    # must now report nothing
```

The old name moves in the two places a reader sees it: link text that is
character-for-character the old filename, and the last segment of a URL —
the destination's, and the text's own when the text is nothing but the
attachment's URL, which is the shape `refs migrate` left behind for an
address that was pasted bare. Captions someone wrote themselves are left
alone. `--project <slug>` limits the walk, and each rewritten body or
comment records a revision holding the original text.

If `refs migrate` is also pending, both belong on 0.5.1 (see above), and this
one goes second. Either order gives the same text — the two passes touch
different parts of a link — but the bare addresses `refs migrate` wrapped are
only worth relabelling once they are links.
