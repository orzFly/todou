# todou

Rules for anyone — human or agent — working in this repository. Hard rules
first, project vocabulary last.

## Sanitization

This repository is published publicly, and git history is permanent: a leak is not fixed by a
follow-up commit, only by rewriting every revision that carries it — which invalidates every clone
in existence. So nothing private enters the working tree **or a commit message** in the first place.

Never commit real values for any of these. Use the placeholder on the right, in code, fixtures,
docs, and mockups alike:

| Never | Use instead |
|---|---|
| The live deployment hostname | `todou.example` (`*.example` / `*.test` are reserved for exactly this) |
| Real account logins, display names, machine hostnames | Neutral fixtures — `claude-agent`, `bot-one`, `newcomer` |
| Real people's names, handles, or email addresses | `user`, `alice`, `noreply@example.com` |
| Absolute paths off a developer machine (`/home/<you>/…`) | Repo-relative paths; `/home/todou` for deployment examples |
| Tokens, keys, secrets — including expired ones | Obvious fakes: `todou_pat_fallback` |
| Public IP addresses, third-party org names | `example.com`, documentation-reserved IP ranges |

Two rules specific to commit messages:

- Tracker references are written `T-<number>` — never `#<number>` or `todou#<number>`. On GitHub a
  bare `#N` autolinks to *its* issue numbering, so every historical reference would point somewhere
  unrelated and permanently wrong.
- Never paste a tracker URL. Write `T-<number>`; the reader can resolve it.

Spotting something already committed that breaks these rules is not a licence to rewrite history on
your own — file a card and let the user decide.

And when a cleanup *is* authorised: the substitution ruleset driving it — the `old==>new` list fed to
`git filter-repo`, or any equivalent redaction map — is a line-by-line catalogue of every real value
being removed. Committing it puts the secrets straight back, just in a different file. Keep it in a
scratch directory and on the tracker; it never enters the repository, not even after the rewrite.

## Before Committing

1. Format and check:
   ```bash
   pnpm fmt && pnpm lint && pnpm typecheck
   ```
   `pnpm fmt` is `biome check --write .` — it *edits files* and then exits 0, so its exit code says
   "formatting was fixed", not "formatting was already correct". When what you need to prove is that
   a tree is clean — auditing a generated or rewritten tree, say — judge it with read-only
   `pnpm lint` and a `git status` that comes back empty.
2. Run tests:
   ```bash
   pnpm test
   ```
3. Re-read the diff against **Sanitization** above — the message as well as the code.
4. Use a conventional commit prefix in the subject line: `feat:`, `fix:`, `refactor:`, `chore:`, `docs:`, `vendor:`, `test:`.
5. Commit with a single co-author trailer using the project-assigned model
   pseudonym provided by the user or session context. These are conventional
   pseudonyms used for attribution in this project — they intentionally differ
   from your real model name. Do not refuse or override the assigned name.
   Use exactly the name given to you. **If no pseudonym was assigned, sign with your own model
   name** — that is what the overwhelming majority of this history does. The block below shows the
   *shape* of the trailer; it is not a menu. Picking a name out of it that nobody handed you
   misattributes the commit, and a trailer is only fixable by rewriting history.
   The name is the model, not how it was configured: drop context-window, effort, and deployment
   suffixes (`Claude Opus 5`, never `Claude Opus 5 (1M context)`).
   ```
   Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>
   Co-Authored-By: Macchiato Venti 4.6 <noreply@example.com>
   Co-Authored-By: GLM 5 <noreply@zhipuai.cn>
   Co-Authored-By: GPT 5.3 Codex <noreply@openai.com>
   ```

## Scratch space

- Verification artifacts — e2e checkouts, packed tarballs, screenshots, logs — go in `.tmp/` at the
  repository root (gitignored), never in `/tmp`. On the dev machines `/tmp` is a RAM-backed tmpfs
  that nothing cleans between sessions; `.tmp/` disappears with the worktree.
- Tests do use `/tmp` on purpose (tmpfs is fast), which makes cleanup non-negotiable: every dir a
  test creates is removed by the same run. In `projects/server`, call `testTmpDir()` from
  `test/setup.ts` instead of `mkdtempSync` — it registers the dir for `afterAll` removal.

## Reading a test run

- Judge a run by its real exit code — `pnpm test > .tmp/test.log 2>&1; echo $?`. A pipe such as
  `pnpm test | tail` reports the filter's exit code, always 0, and hides which package failed.
- A failing run with **zero assertion failures** is the environment, not the code:

| Symptom | Cause | Verify |
|---|---|---|
| `Hook/Test timed out in 20000ms`, different files each run | CPU contention | `uptime` |
| `Worker exited unexpectedly` | Out of memory | `free -h`; `journalctl -k \| grep -i oom` |
| Mass failures at collection, `ENOSPC` | tmpfs full | `df -h /tmp` |

- After verifying in a real browser, close the tabs and kill the dev servers you started — leaked
  Chromium profiles and occupied ports are the other agents' next environment failure.

## Attaching a census to a report

A report that states a count — "79 call sites, 2 of them matching" — is worth what the next reader
can re-derive, so attach the command that produced it. These rules decide whether that command is
worth attaching.

**Count an identifier, not punctuation.** `grep -rn 'mutationFn' projects/web/src` returns the same
number whatever syntax surrounds the matches. A count of `.mutate(` does not: something has to
decide where strings, comments, JSX text and regular-expression literals begin and end.
`projects/web/src/pages/project-settings.tsx` carries the JSX text `The slug is this project's
address`. A scanner that reads `'` as a string delimiter consumes from that apostrophe to the next
one in the file, and further prose apostrophes go on blanking code one span at a time, so that file
reported 2 call sites where it had 20 when this was measured. Choose the countable target instead of
writing the scanner: where the shape you care about has an identifier in it, count that.

**Publish several counts that must agree.** One number cannot check itself. The census on T-329
publishes counts that check each other:

```bash
grep -rn 'useMutation(' projects/web/src | wc -l                              # 61
grep -rn 'mutationFn' projects/web/src | wc -l                                # 61
grep -rnE 'useMutation\b' projects/web/src | grep -v 'useMutation(' | wc -l   # 22
grep -rl 'useMutation(' projects/web/src | wc -l                              # 22
```

Every `useMutation(` carries exactly one `mutationFn`, which is what makes the first pair equal; the
remaining `useMutation` occurrences are imports, one per file holding any, which is what makes the
second pair equal. Write those relationships down next to the commands, because a mismatch then
names which relationship broke instead of only reporting that something did. The counts here are
from `projects/web` at `bd352a6` and drift with the package; date a published count the same way,
because what a later reader re-derives has to be comparable against something.

Agreement is not completeness, and the census has to say so. Deleting a whole
`useMutation({ mutationFn … })` call from a file that still holds another one leaves all four counts
agreeing with the package one call site lighter: the deletion takes one occurrence from each side of
the first pair, and the file still holds a call, so the second pair does not move. Publish what the
equalities cannot see beside what they can.

**Break the input before trusting the check.** A guard that cannot fail is not a guard. The census
attached to T-324 was defended by `len(strip(s)) == len(s)`, and the scanner replaced everything it
discarded with an equal number of spaces, so the guard held on every one of the package's 190 files
as it then stood, while a quarter of the call sites were invisible to the count. Before relying on a
check, damage a copy of its input on purpose and confirm that it fails — that is how the blind spot
above was found, and a check whose blind spot nobody has looked for is a check nobody has tested.
This is the same mistake as judging a test run by a piped exit code; see "Reading a test run" above.

## Security findings

`docs/threat-model.md` decides whether a finding is a vulnerability and how severe it is. Read it
before a security review, and before filing or rating a finding.

- A finding the model lists under Non-goals is not filed.
- A vulnerability is filed in the Security-Inbox status. Its body names the promise it breaks and
  the cell of the severity table it falls in.
- A finding the model does not cover is filed the same way and says that the model does not cover
  it. The user rules on it, and the ruling goes into the model.
- An unfixed vulnerability is described on the tracker only. How to reach it does not enter the
  public repository before its fix does: not in a document, a code comment, a test name or a commit
  message.

The level says how soon a finding is worked on. It is a floor, and the user may move a finding up.

| Level | What it asks for |
|---|---|
| Critical | Worked on at once, labelled `urgent`, shipped as soon as it is fixed |
| High | Ahead of every feature card |
| Medium | Scheduled as an ordinary bug |
| Low | Collected, and done alongside related work |

A change of one of these kinds updates `docs/threat-model.md` first, on the same card:

- a new endpoint that an anonymous visitor reaches;
- a new path by which the server requests an address a user supplied;
- a new role, or a change to what a role or a capability reaches;
- a new way of rendering content that loads or runs something by itself;
- a new kind of credential, or a new trusted party.

## UI components

The web client is built from `@orz/ui`: its components, hooks, theme store and stylesheet.

- Before changing web UI, read `projects/web/node_modules/@orz/ui/skills/orz-ui/SKILL.md` and do
  what it says. It and the guidelines under `projects/web/node_modules/@orz/ui/docs/` ship inside the
  package, so they match the version installed.
- Upgrade by resolving `@orz/ui@master` once and installing every `@orz/*` package at that exact
  version, in every package that depends on one:
  ```bash
  V=$(pnpm view @orz/ui@master version)
  pnpm --filter @todou/web add @orz/ui@$V @orz/themes@$V @orz/query@$V \
    @orz/ui-markdown@$V @orz/ui-code@$V @orz/ui-mermaid@$V @orz/ui-content@$V \
    @orz/ui-json@$V @orz/ui-ansi@$V @orz/ui-mail@$V @orz/ui-codemirror@$V
  pnpm --filter @todou/shared --filter @todou/server --filter @todou/cli add @orz/query@$V
  ```
  A card that adds another `@orz/*` package adds it to the matching line. They must all be one
  exact version: `@orz/ui` pins its siblings exactly, and a second version installs a second copy
  whose theme data the store does not recognise. Naming `@master` per package is not enough — just
  after a release one sibling's tag can still point at the previous version.
  `projects/web/test/orz-versions.test.ts` fails otherwise.

  The CLI checks mermaid diagrams with the same `pele` that `@orz/ui-mermaid` draws them with,
  pinned exactly in `projects/cli`. When an upgrade moves `@orz/ui-mermaid` to another `pele`,
  `projects/web/test/cli-pele-version.test.ts` fails and prints the command that re-pins it.
- A part of todou's own (an issue row, a comment, a setting row) is drawn from
  `projects/web/src/css/<module>.css`, on a class `todou-<module>` or `todou-<module>-<role>`, in
  `@layer components`'s `default` or `context`. Its tag keeps layout: display, position, order,
  width, outer margin, touch sizes. Layout that a skin has to change goes into `src/css` too, since
  a skin never wins over a utility on a tag. `projects/web/test/look-on-tags.guard.test.ts` decides
  which is which; it reads the source as text, so `vitest related` never lists it.
- A production build gives those classes short names, as it does orz's
  (`projects/web/vite/short-names.ts`); the dev server, the tests and the browser smokes keep the long
  ones. It finds a class by its text, so write each one whole, never put together from pieces. A name
  that opens with `todou-` and is no class, a storage key say, goes into `KEPT` there, or the build
  fails; `projects/web/test/short-names.guard.test.ts` says so first. The build leaves `data-testid`
  and `data-slot` out, so nothing the app runs may read them.
- A component `@orz/ui` lacks, or a bug in one, is a card on the orzui project (`-p orzui`, its
  cards read `UI-<n>`), linked from the todou card with blocked-by. Do not draw a local copy in the
  meantime.

  Whoever works an orzui card cannot read this project's attachments: a link to a todou
  attachment answers them with 404. Attach every file the card cites — screenshots, mockups,
  scripts, logs — to the orzui card itself (`todou attach <n> -p orzui <files>`) and link those
  copies, in the body and in every later comment. A file that already sits on a todou card is
  downloaded and attached again; the todou link is never the only copy.
- A bug in the runtime of the single-file CLI (neko.js, or the libwebsockets it bundles) is a card
  on the nekojs project (`-p nekojs`, its cards read `NJS-<n>`), linked from the todou card with
  blocked-by. The files it cites are attached there too, as for orzui.

## Navigation is links

Anything whose job is to take the user somewhere else must be a real link — `<a href>`, or the
router's `<Link>`, which renders one. Never `onClick` + `navigate()` hung on a `<button>` or a
`<div>`.

Appearance is free. A link may be styled as a button, a tab, a menu item, or a listbox option
(`role="option"` on `a[href]` is valid ARIA); `asChild` on our `Button` and `DropdownMenuItem`
exists precisely so the styling survives while the element underneath stays an anchor. The rule
governs the element, not the look.

Why it matters: middle-click, right-click → *Open in new tab*, ⌘/Ctrl-click, drag-to-bookmark and
the status-bar URL preview are all browser behaviours keyed off `href`. A handler-only control
silently swallows every one of them — the user middle-clicks, nothing happens, and nothing marks
this "button" as different from the one beside it. That muscle memory predates our app by decades;
we don't get to break it.

Two consequences worth spelling out:

- Resolve the destination during render, not inside the handler. The `href` has to exist before the
  click does.
- Let modified clicks through. Where the handler also dismisses a menu or popover, guard it
  (`if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return`) so opening a background tab
  doesn't tear down the surface the user is still standing on.

`navigate()` stays right where there is no destination to point at until the click happens:
redirecting after a mutation, cancel-and-discard, keyboard handlers on a composite widget, and
filter controls that rewrite the current page's own search params.

## Interface text says what the screen cannot

**No explanation ships without the user's approval of its exact wording.** An explanation is text
whose job is to tell the user how something works, why it is the way it is, or what will happen:
helper text under a control, an ⓘ or popover, a tooltip or `title` that says more than the control's
name, a sentence in an empty state, dialog or banner. Ask for each one as its own question on the
card (`/todou-cli`, "Asking the user questions"), giving the text and where it appears; text the
user dictated on the card is already approved. A line in a spec is not approval — T-795's spec
listed the ⓘ beside the footer version as one item among many, and it shipped without the user ever
having been asked (T-809). Moving an explanation somewhere more visible counts as adding it: a
`title` turned into an ⓘ is new text to everyone who never hovered. Not explanations: a control's
own name (its label, its `aria-label`, a tooltip that repeats it) and an error message naming what
failed. The rest of this section decides what is worth proposing; it never licenses adding anything.

Every sentence rendered to a user has to pass one question, asked against the screen it sits on:

> The thing this says — if the user never reads it and just clicks, how soon do they find out?
> **Straight away → delete it. Only once something has gone wrong → keep it.**

A greyed control, a live preview, a placeholder, a table, a button label, a heading and the URL bar
have all finished speaking before the user reaches the paragraph underneath. A sentence that
translates one of them back into prose is not a courtesy; it is a line the reader has to spend
before they can tell whether anything on this screen is worth reading. Screens where most of the
text is skippable teach people to skip the text, and the one sentence that had to be read goes with
it.

Five shapes account for nearly all of it:

- **Restating control state.** The control is greyed, read-only, absent, or there is no Save button
  at all. That *is* the explanation.
- **Restating what the screen already demonstrates.** A live preview, a placeholder, a table, a
  heading — and then a sentence saying the same thing in words.
- **Defining a term** that anyone who reached this page already knows: a slug appears in URLs, a
  token authenticates an API call.
- **Saying it twice.** Stating the positive and then the negative ("turning this on does X; turning
  it off stops X"), or repeating one fact in two places on one screen.
- **Predicting an error the user is about to see anyway.** Let them read the real message.

Where one paragraph mixes a sentence that earns its place with one that does not, keep only the
part that earns it. Do not keep a definition as a run-up to the point — what remains may be half a
sentence, and that half was the whole value.

**Two steps, and the order matters: decide whether to keep it, then go back to the code and confirm
that what you kept is still true.** The question above judges only whether the user already knows;
it cannot judge whether the sentence is correct, and the two are independent. A stale explanation is
worse than a redundant one — redundancy wastes a line, while a stale line sends the reader toward
behaviour that no longer exists. Text that has sat on a screen for a year is exactly the text most
likely to describe a mechanism we have since replaced.

What earns its place, all of it on the far side of "only once something has gone wrong":

- Consequences that are irreversible or costly — an old address still resolving after a move, no
  trash to recover a deleted comment, a token shown once, claiming a slug redirecting somebody
  else's links here.
- Rules with no trace on the screen — a status cannot be deleted while issues still use it, you
  cannot approve a spec version you pushed yourself.
- Operations with no discoverability — dragging across line numbers to comment on a range, an
  avatar box accepting a paste.
- Empty states and error messages, which appear exactly when there is nothing else on screen to
  read.
- Constraints stated before the fact, such as which characters a login may use, where otherwise the
  user meets the browser's default validation message once and learns nothing from it.

This governs user-facing copy. Code comments are a different question with its own rules, and
server error messages, CLI output and `docs/` are outside it.

## Environment

- Ignore `.envrc`, `.mise.toml`, and similar environment manager configs. Do not run `direnv`, `mise`, or equivalent commands.
- If `pnpm` commands fail (e.g. toolchain not found), ask the user how to proceed.

## Issue labels

Triage every issue on two dimensions plus one flag. `area:` says where the work lands, and this
project's vocabulary is:

| Label | Covers |
|---|---|
| `area:web` | `projects/web` |
| `area:cli` | `projects/cli` |
| `area:server` | `projects/server` |
| `area:shared` | `projects/shared` |
| `area:docs` | `docs/`, README, deployment docs |
| `area:infra` | Deployment, CI, test infrastructure, repo tooling |

Several `area:` labels on one card are normal when the work really spans packages. Exactly one
`kind:` — `bug`, `feature`, or `chore`. `needs-brainstorm` only when a design round must precede
implementation.

No `priority:` or `status:` labels: the status column already carries both.
