# look-compare

Two builds of the web client, held against each other element by element. `run.mjs --help` has the
options, and the head of `run.mjs` says what is compared, what it cannot see and what each exit
code means.

```bash
pnpm --filter @todou/web exec vite build --outDir "$PWD/.tmp/after" --emptyOutDir
node scripts/look-compare/run.mjs --before <old dist> --after .tmp/after            # everything
node scripts/look-compare/run.mjs --before <old dist> --after .tmp/after --unit 5   # one unit
node scripts/look-compare/run.mjs --before <old dist> --after .tmp/after \
  --pages '^(list|u5-)' --env touch-390-dark --jobs 2                               # while working
```

The report goes to stdout and to `.tmp/look-compare/report.txt`, every difference to `report.json`
beside it, and both pictures of a page that differs to `<page>-<environment>-before.png` and
`-after.png`. A run waits for one of the two turns the machine has and for 8 GB of memory, uses four
browsers unless `--jobs` says more, and takes its servers, browsers and databases with it however it
ends.

Hover, keyboard focus and being held are forced on every part that `src/css` has a class for, and on
every element whose class list is not the same in both builds. A `hover:underline` that was taken off
a tag and written nowhere is therefore a difference, whether or not the tag has a `todou-` class.

A run for one unit opens every page of a build once, and compares the ones that show a part of the
unit, in either build, or an element whose class list has changed. The next run for any unit of the
same two builds goes straight to its pages.

`--self` holds the old build against itself, which shows what is timing. `--insert skin.css` adds a
stylesheet to the build after, so that the differences are what the skin changes.

## Units

`units/<two digits>-<name>.mjs`, one file per unit of T-1077, is all a unit adds. The runner reads
the directory, in order. `units/00-common.mjs` holds the data and the pages everything starts from,
and `units.mjs` which source files and sheets are whose. A file exports any of:

```js
/** Writes data. `kit.call(method, path, body)` answers as Alice, whose pages are compared. */
export async function seed(kit, seeded) {
  const { agent, cards } = seeded[0]; // what 00-common's `seed` returned
  await agent.call("POST", `/projects/alpha/issues/${cards[2]}/comments`, { body: "Hello" });
  return { ... };                     // seeded[5], for this file's `pages`
}

export const pages = (seeded) => [
  { name: "u5-pending", path: "/projects/alpha/issues/3", acts: [...], routes: [...] },
];

/** Rules of this unit's sheets that no page can show, and the test that asks `todouLook`. */
export const tested = [{ rule: ".todou-x[data-pending]:hover @media (hover: hover)", test: "x.test.ts" }];

/** Sheets of this unit that are not named after one of its modules. */
export const sheets = ["spec-thread"];
```

`rule` is the line the report prints for a rule that nothing was hit by. An entry whose rule a page
does hit fails the run, so that the list holds only what no page can show.

A page has a `name` no other page has (open it with the unit, `u5-`), a `path`, and maybe:

| | |
|---|---|
| `acts` | What to do before it is read, in order. `{ click }` and `{ hover }` take a pattern for the accessible name, looked for `among` a selector (buttons, links, tabs and comboboxes unless said), or a selector by itself; classes are written long (`.orz-list-item`, `.todou-composer`), and a build has no `data-testid` to look for. `{ type: "words" }` goes to what has the focus, `{ press: "Enter" }` too. `{ files: [paths], into: selector }` picks files for an `<input type="file">`. `in: [names]` keeps an act to some environments. An act that finds nothing fails the page, and so does a press that lands on something else (a disabled button takes none), or words with the focus on nothing that takes them. |
| `routes` | Answers in place of the server's, the first that fits: `url` is a pattern for the path after `/api`, `method` is `GET` unless said, and then one of `hold: true` (never answered: loading, sending), `status` and `json`, or `change: (json) => json` on what the server said. |
| `env` | The environments it exists in, by name; all of them unless said. |
| `loading` | `true` where the placeholders are what is compared. Without it a page is read once they are gone. |
| `tall`, `wide` | A window as high as the page, so that every block on it is drawn, or 1800 px wide. |
| `storage` | `localStorage` before the page starts. It is empty otherwise. |
| `throws` | `true` where an error on the page is expected. |

Nothing a page does reaches the database: every request that writes is held, so the page shows it as
being sent, unless one of its routes answers it. Seed what has to be there. Data of one unit shows
on the pages of all of them, which is fine: both builds have it.

A script of your own that opens these pages with `lib/side.mjs` starts its browser with
`pointerArgs(environment)` of `lib/pages.mjs`. Without it the browser has neither a mouse nor a
finger, and `Side.open` refuses it.
