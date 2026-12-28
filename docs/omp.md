# todou × omp

The `todou` CLI recognizes when it runs inside an omp session and does two
things automatically — no flags, no configuration:

1. **Token selection.** If the server has a token stored under the `omp`
   profile, it is used instead of the default token:

   ```bash
   todou login https://todou.example --profile omp
   ```

   omp sets `OMPCODE=1` in every shell it spawns, which is what triggers the
   auto-selection. Your own shell keeps using the default token. A profile
   named `harness` serves *every* harness, for a fleet that shares one machine
   account; `omp` wins wherever both exist.

   omp also sets `CLAUDECODE=1`, deliberately, so that tools keyed on Claude
   Code behave inside it. todou tells the two apart anyway — by `OMPCODE` and
   by the process tree — so an omp session picks the `omp` profile and reports
   itself as omp, including when it was started from a Claude Code session or
   the other way round.

2. **Provenance metadata.** Every write carries an `X-Todou-Agent-Context`
   header recording `{ agent: "omp", session_id, model }`. Authorship is still
   the authenticated user — this is self-reported context for display and
   auditing, not authentication.

## The extension: `todou integration install omp`

omp exports nothing that says which session it is in. Without help, todou
infers it: among the session logs filed under this project, the most recently
written one is almost always the live session, because omp appends the user's
message before running the tool that invokes todou.

*Almost* always. Two omp instances open on the same project defeat that by
construction — there is nothing to tell them apart — and a write that lands
between the tool starting and todou reading can hand a session id to the wrong
instance. The fix is not a better guess:

```bash
todou integration install omp
```

This writes one file into omp's own extension directory, under your home
directory:

```
~/.omp/agent/extensions/todou-omp-session.ts
```

It follows omp wherever it keeps that directory — `PI_CODING_AGENT_DIR`,
`PI_CONFIG_DIR`, and `OMP_PROFILE` / `PI_PROFILE` are all honoured — and
`todou integration status` prints the path it resolved. **Restart omp
afterwards**: an extension is loaded when a session starts, so a running
session is unaffected.

The extension buys two things:

- **Exact session identification.** omp itself publishes which session it is
  in, and todou reads that instead of guessing. Two instances on one project
  each report their own session, and `/new` and `/resume` are followed as they
  happen.
- **Somewhere for `--follow=uds` to push.** See below.

It is per-user, not per-project: it lives in your home directory and applies to
every project you open omp in. There is no project-scoped install — an
extension that travelled with a checkout would install itself into every
person who opened that repository, and whether an agent integration is wanted
is a decision about a machine and a user, not about a repository.

An omp without the extension keeps working exactly as it did: the session
falls back to the log scan, every command still runs, and only `--follow=uds`
becomes unavailable. The same fallback covers a broken install — an
unreadable, malformed or stale record is treated as no record at all.

The record and the push socket are kept in `$XDG_RUNTIME_DIR/todou-omp`, or in
the temporary directory where that variable is not set. If they are deleted
while the session is open, the extension puts both back before the next request
to the model, unless another user has made the directory in the meantime. A
watch that finds them missing first stops, and one started with `todou_watch`
tells the session so, with the cursor to resume from. An extension older than
omp v11 (v6 for Pi) puts nothing back until the agent is restarted.

### Managing it

```bash
todou integration status                 # every integration, and where it resolved
todou integration install omp            # write it (or replace an older version)
todou integration install omp --dry-run  # say what would change, write nothing
todou integration uninstall omp          # remove it
todou integration install-all            # every agent found on this machine
todou integration uninstall-all
```

`install-all` and `uninstall-all` act on every agent this machine shows a sign
of, which is a question about the filesystem — they are meant to be typed into
an ordinary shell, where no agent is present in the environment at all.
Finding none is success.

The installed file is marked as todou's, in a header naming the integration
and its version. A file at that path *without* that marker is somebody else's:
it is never overwritten and never deleted, and the command says so and exits
non-zero. Put your own extensions in files beside it rather than editing it —
reinstalling replaces the whole file.

## Pushing activity into the session: `--follow=uds`

With the extension installed, `todou watch --follow=uds` and
`todou issue watch <n> --follow=uds` stay resident and deliver each batch of
activity as a message into the omp session that started them, instead of
printing one batch and exiting. Run one as a background task and the session
is told when something happens, rather than having to re-open the watch each
time — or forgetting to.

`--follow=stdout` (or a bare `--follow`) is the transport for everything else.
The transport is never inferred from the environment: a supervisor that runs a
command and reads its output is started *by* the session and has the same
variables set, so guessing would send exactly the batches that belong on
stdout down the push channel instead.

Without the extension, `--follow=stdout` is no help inside omp itself: omp
wakes the session when a background job *ends*, not when it prints — what a
running job writes goes to the model that draws the job's status line, never
to the agent (measured on omp 18.12.6). What does wake it is a watch without
`--follow`, started with the bash tool's `async: true` and `timeout: 0`: it
returns one batch and exits, omp announces the exit as a message that starts
the next turn, and the agent starts it again from the `cursor:` it printed.
`todou agent how-to-watch` says this in a session that has no channel.

A named bash service (`bash` with `name`) runs under a broker process omp
starts, not under the session that asked for it, and `--follow=uds` works
from one. On omp 18 the service's `PATH` is reset to the system default, so
the `todou` it finds need not be the one the agent's own shell resolves; an
`async: true` job keeps the `PATH` omp was started with. On omp 19 a service
gets the agent shell's `PATH` as it stands, including what earlier commands
exported, and so does an `async: true` job.

Sessions share that broker when they run under one home directory and one
omp agent directory: on omp 18, the sessions open in the same directory; on
omp 19, all of them, whatever directory each was opened in. It is the child
of whichever session started a service first. todou therefore takes the
session from the service's environment rather than from the process tree,
checking the state file it names against the `PI_SESSION_ID` omp sets for
each command. omp older than 18.12.4 sets no `PI_SESSION_ID`, so there a
service binds to the session that started the broker: pushes go to that
session, and the watch skips that session's activity instead of its own. Run
the watch as an `async: true` job, or through `todou_watch`, when several
sessions share a directory on such an omp.

A pushed batch carries nothing but the activity. To add your own words before
or after it, set `follow_header` or `follow_footer` on the server's entry in the
CLI config; the README shows where.

## `todou_watch`: the tool the extension registers

The extension also registers a `todou_watch` tool the model can call, which
runs those watches as children of omp itself — no bash job to keep alive. Its
`loadMode` is omp's default `discoverable`, so it is not listed among the
session's tools; omp mounts it instead, and how depends on omp's version:

| omp | Mounted as | Its documentation | A call |
|---|---|---|---|
| before 19.1 | a device | `read xd://todou_watch` | write `{"action": "start", "issue": "T-16"}` to `xd://todou_watch` |
| 19.1 on | a command in the bash tool | `todou_watch --help` | `todou_watch start --issue T-16` |

The extension reads omp's version when it loads and publishes the mount that
version implies in its state record, as `tool_mount` (`device` or
`command`). `todou agent how-to-watch` gives the session that mount's
spelling and no other, the tool's own documentation and replies spell their
examples the same way, and `todou agent doctor` prints the mount beside the
tool name. A record without `tool_mount` — written by an extension from
before the field, or by one that could not read omp's version — gets an
answer that names both mounts and leaves the call to omp's system prompt,
which lists the tool under the mount omp chose. `todou integration status`
reports an extension that old as due for `reinstall`.

The mount follows the version and nothing else. Turning off `tools.xdev`
(before 19.1) or `tools.commands` (19.1 on), or running 19.1 without the bash
tool, makes every discoverable tool a top-level tool, and the extension cannot
see that: omp gives extensions no stable way to read its settings. The record
then names a mount the session does not have, and the call it advises fails
in omp's own words — `xd:// is not mounted in this session.` before 19.1,
`todou_watch: command not found` from the bash tool on 19.1 — while
`todou_watch` sits in the session's tool list, where the model can call it
directly with the same arguments as JSON.

Three actions: `start` with an `issue` follows one card, and without one
follows every card of a project; `list` reports what is running, and `stop`
with an `id` ends one. As a command, the action comes first and each field is
a flag of the same name (`--issue`, `--profile`).
`project` and `server` are optional and resolved from the directory omp is
running in when left out; a directory that settles neither fails the call
rather than guessing. `profile` is the token profile to watch as: the watch
runs in omp's environment, not the agent's last shell command, so an agent
that picks its account with `--profile` on each command passes the same name
here. `since` resumes from a cursor an earlier command printed.

The tool finds the CLI on PATH — the PATH of the shell omp was started from,
inherited — and `TODOU_BIN` overrides that. Nothing is recorded at install
time: the shell `todou integration install omp` runs in has a different PATH
from the one omp later inherits, so an install-time check would name the
wrong one.

### `/todou` and the widget

The user sees one line in omp's interface — `todou watch - todou, T-16, T-18`
— naming what is being followed right now, with more folded into an
`and <n> more` tail past four. `/todou` says the same in a notification and
is how the user stops them: `/todou stop` ends every watch, `/todou stop w1`
ends one.

Stopping from `/todou` notifies the agent — one message naming every watch
that ended, what each had not handed over, and the cursor to resume from.
The same message arrives when a watch dies on its own; a watch the model
stopped through the tool says nothing, because that call's return already
did.

`todou agent how-to-watch` reports whether this session can, and where the
extension's tool is present its answer is the tool. It talks to no server
and resolves no project, so it answers at any point in a session, including
one that starts with the tracker down.

When follow does not work, `todou agent doctor` prints what that answer was
built from: which harness was detected and by which rule, the process tree
with each ancestor's markers, the variables follow reads, which `todou` is
running and which ones `PATH` finds, the account a bare command would use, the
push channel and the published record, and each integration's installed
version. Run it where the failing watch runs — a service's ancestors are not
the agent shell's, and on omp 18 neither is its `PATH`. No todou token
appears in it — stored, exported or published — but each ancestor's command
line is printed, cut at 120 characters, and anything else a command line
carried comes with it.

Give a command that has to outlive a single tool call `timeout: 0` when it
runs as a bash job — `spec push --wait`, `spec wait`, `question wait`. The
deadline belongs to omp's bash tool rather than to todou: it defaults to 300
seconds and ends the command with no signal it can catch, so a command that
reaches it stops without printing the cursor a restart would resume from,
and whatever arrived in between is never read. A watch started through
`todou_watch` is not under that deadline; these days it is the way to run
one.

A batch that arrives cuts into the turn the session is running rather than
waiting for that turn to end. omp makes room for it by backgrounding the
foreground bash command early — it reports
`Backgrounded early to handle an incoming message` when it does — and that
command goes on running. How often this happens is set by the batching
window, `--debounce`, which is 15 seconds by default here; references,
attachments and other minor events wait up to 5 minutes (`--defer`) for
something else to ride along with.

Delivery guarantees, the degradation when a push cannot be confirmed, and
`todou agent opt-out-uds` are as [docs/claude-code.md](claude-code.md)
describes them, with the differences below.

An omp session is not asked to approve a push, so the "held for approval"
outcome does not arise. And where Claude Code tolerates a missing or wrong
auth line on POSIX, omp requires one: every connection has to open with
`{"type":"auth","token":"…"}` carrying the token the session published, and a
`user` frame that arrives without it is refused with a receipt — the sender
learns its batch went nowhere instead of reading the silence as delivery.
Only `user` frames are answered that way; a `control` frame is never replied
to, so two sessions exchanging receipts cannot ping-pong. A connection that
opens with a *wrong* token is closed with no receipt at all, which is what
Claude Code does on the platform where it checks: holding the wrong
credential is a fact about the sender, not something this side confirms.

The other difference is the envelope. Claude Code's receiver reads a
`<cross-session-message>` wrapper off every pushed body and re-serializes
its attributes to decide whether to believe them; omp's extension hands the
body to the session as it stands, so a todou pushing to omp writes no
envelope at all. What survives either way is the frame's `from` — the reply
address a receipt travels back over.

## Where the metadata comes from

- `session_id` — the extension's record, when it is installed; otherwise the
  most recently written session log filed under this project, matched against
  its own recorded cwd. Both are *unofficial* in the sense that omp does not
  promise either format, and a read that fails falls back rather than erroring.
- `model` — read from the tail of the session log: the newest `model_change`
  or assistant message, whichever came later, which is what omp itself
  resolves the live model from. It therefore follows a model switched
  mid-session. The extension deliberately does not publish a `model` of its
  own — it changes every turn, and a second copy would only be one more thing
  that can go stale.
