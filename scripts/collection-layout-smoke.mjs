#!/usr/bin/env node
/**
 * Manual real-Chromium smoke for the shell's collections (T-936): the inbox,
 * a project's list and its board in the pane beside the sidebar, and a card
 * or its spec opened from one beside it or alone in its place (T-965).
 * Usage: node scripts/collection-layout-smoke.mjs [--self-test] [--keep] [--help]
 * Requires the devshell's Node 24+, installed dependencies, flock and
 * CHROMIUM (default /usr/bin/chromium), as browser-layout-smoke.mjs does.
 * Owns an isolated stack, API-seeded projects and cards, browser contexts
 * and cleanup.
 * Exit: 0 every check passes; 1 a check fails; 2 infrastructure, or a
 * self-test fault that no check caught.
 */
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evaluate, startBrowser } from "./lib/browser-cdp.mjs";
import { createBrowserStack } from "./lib/browser-stack.mjs";
import { rewriteModules } from "./lib/rewrite-modules.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NAME = "collection-layout-smoke";
const HELP = `${NAME} — the collections beside, under and instead of a card, in real Chromium

Usage: node scripts/${NAME}.mjs [--self-test] [--keep] [--help]

Seeds four projects, one of them with thirty cards and a spec, two cards of
another labelled, and an agent whose comments fill the inbox, one of them a
question, then checks, each at the page's layout width (the root's box, the
window less the scrollbar's gutter):

  same-address  At 1800 and 1600, a row of the inbox and of the list links
                its card without \`from\`. Ctrl+click leaves the tab where it
                is and opens that link in a new one. A plain click goes to
                the link with \`from\` added and opens the card beside the
                collection, the sidebar there at 1800 and gone at 1600; a
                card of the board, linked the same way, opens alone over it,
                beside the sidebar, the board still mounted and not drawn.
                The row's link opened in a tab of its own is the card on its
                own: the sidebar and no collection. The address the click
                went to, opened in a tab of its own and reloaded, is drawn
                as the click drew it. The ✕ adds the collection's address, in the
                tab it was opened in, where Back then opens the card again,
                and in a tab of its own.
  clean-hrefs   At 1600, the inbox, the list and the board, a card opened
                from each, and the spec page of one opened from the inbox:
                no link anywhere on them carries from=inbox, list or board.
  narrow        At 390 the card slides in over the inbox, and its ← goes
                back to the inbox, sliding out.
  page          At 1024, 1267, 1268, 1440 and 1479 from the inbox and the
                list, and at 1480, 1600 and 1800 from the board, the card
                opens alone, and is the card on its own: opened by a click,
                and opened directly at the address with from, its <main>,
                title and arrow back stand within a pixel of where they do at
                the address without it. No part of a page over the collection
                is left, nothing wears a focus ring, and the collection is
                mounted but not drawn. From 1268, which holds a card and the
                sidebar, the sidebar is drawn beside it; below, nothing of
                the pane is. Pictures at 1440 and 1800, from and without, are
                kept beside the report.
  close         A card alone closes back to its collection by its arrow and
                by Back: the list and the inbox at 1152, scrolled 300px down,
                and the board at 1600, scrolled 200px across, are the same
                element and scrolled where they were. Escape leaves the card
                where it is.
  board-cards   At 1600, alpha's column of the board scrolled 300px, a card
                opened from it and closed by its arrow, and another opened,
                reloaded and left by Back: every card in sight of the column
                stands within a pixel of where it did, with its first card as
                far below the column's top, and no frame that draws the
                column draws it without a card.
  slide         At 900 and 1440 from the list and at 1800 from the board, a
                card alone slides in over the collection and back out: its
                group stacked over the collection's and the sidebar's and
                under the header's, the collection and the sidebar left
                standing under it as it comes in, and its page wearing a
                shadow while it moves. Landed, that page is the layout's
                width, or what the sidebar leaves of it, reaches the window's
                foot and is opaque. Frames at 0,
                100 and 200ms of each move are kept beside the report. Asked
                for less motion, the card fades in and out, and nothing
                moves.
  cross-project At 1600, a link in the description of a card beside alpha's
                list to a card of beacon's keeps from: beacon's card opens
                beside beacon's list, no transition plays, and its ✕ goes to
                beacon's list. Back is the first card beside alpha's list,
                scrolled where it was. At 1440 beacon's card opens alone, its
                arrow to beacon's list. Pictures at 1600 before, after and
                after Back are kept beside the report.
  card-history  At 1800 and 1600, from the inbox and from alpha's list: a
                card opened from its row, the collection scrolled 400px, and
                another of alpha's opened from a row then in sight add an
                entry each, and the second plays no transition. With the
                collection scrolled 250px up, Back is the first card again
                beside the same collection element, the first card's row
                marked current, and no transition plays; the row that was
                first on screen when the second was picked, the second's own
                aside, stands within a pixel of where it did, whether or not
                the second has left the inbox. The first card's own row
                clicked then takes its entry again, and a second Back is the
                collection. Pictures at 1800 from the inbox, the second card
                open, after Back, and after Back with the first card's row
                scrolled into sight, are kept beside the report.
  card-place    At 1800, the card with the long timeline taken up by a wheel
                to about 600px down its page, and left by a link to a user
                page, beside alpha's list and alone, by another of alpha's
                cards picked beside the list, and by a reload: back on it,
                the first comment that stood 160px or lower stands within a
                pixel of where it stood, 300ms, 1000ms and 2500ms after the
                card is back. Read on 200px from there, left by Forward and
                Back again, the comment first on screen then is put back.
                Left at its end and given a comment meanwhile, it is back
                at its end 2500ms after, the comment drawn; so too with the
                user page reloaded before Back, which reads the card again
                with the comment in its first read.
  page-place    At 1600 and 800, a spec read down 400px and left by a link of
                the header, and then reloaded: back on it, and loaded again,
                it is scrolled within a pixel of where it was a second later.
                At 1600, a card with a spec opened beside the inbox, the inbox
                scrolled 200px, and the card's spec opened from it: the inbox
                is the same element, scrolled where it was.
  resize        A card open beside the list, the window dragged through
                1800, 1692, 1691, 1600, 1480, 1479, 1268, 1267, 1152, 1480,
                1479, 900 and back to 1800: the card and the list stay the
                same elements until the pane goes below 1024, and the list,
                drawn again at 1480, is scrolled where it was. The card is
                1056px at 1692, 1057px at 1480 and 1268px at 1691. Alone, its <main>
                is 1152px at 1479, 1267 and 1152, and 1056px at 1268, where
                the sidebar is beside it as it is at 1479. No transition
                plays.
  pinned-row    At 1800 and 1600, Beacon's group put at the top of the
                inbox, from a row below it whose card leaves the inbox once
                read, with a row after it in its project and a title above
                it that wraps beside a card: the card opened from it, labels
                on rows above it go up onto a line of their own, and the row
                stands within a pixel of where it was. Closed, the labels
                come back down, the row is gone and the row after it stands
                within a pixel of where the row stood. Each width closes a
                card by the Inbox, the left column's at 1800 and the
                header's at 1600, and another by its ✕. Pictures at 1800
                with the card open and closed by the Inbox are kept beside
                the report.
  row-away      At 1800 and 1600, alpha's list scrolled 300px and a card
                opened from a row in sight. Another opened in its place whose
                row is out of sight, and closed by its ✕: the row that was
                first on screen before the first card stands within a pixel
                of where it stood. The card opened again, the list read on
                beside it until its row is out of sight, and closed: the row
                that was first on screen then stands within a pixel of where
                it stood.
  motion        At 1880 and 1600, opening a card from the list slides the
                list from where its content stood centred to the column
                beside the sidebar, by the distance the router wrote, and
                fades the card in 50ms later; closing slides it back as the
                card fades out. Frames at 0, 100 and 200ms of each are kept
                beside the report. Asked for less motion, no animation in the
                transition moves anything.
  theme         At 1880 with a card beside the list, and at 1280 on the
                list: another theme picked in the menu lifts no part of the
                page over it. orz fades the page over with a transition of
                its own, and a part named for the card's is drawn on top of
                everything for as long as one is on.
  window-scroll Beside the list, alone over it and on a narrow window: a
                #comment- address puts its comment in the middle of the
                strip the page leaves between its pinned layers and its
                comment box, or at the strip's top where it does not fit,
                and keeps it there; alone and narrow, where the card on its
                own puts it. A reply lands the page at its end.
  paste-ref     A card's address with ?from=inbox, put in a comment, is drawn
                as a reference to the card.
  spec-review   From a card beside the inbox, its spec opens beside it too,
                with its ✕ and no back arrow, and a Comment review submitted
                there reaches the server.
  pinned        A card and then its spec beside the inbox and alone over it,
                scrolled 300px: from the window's top down to the layer
                pinned in <main>, every point is that layer.
  list-pinned   At 1600 and 1880 with ALP-4 beside alpha's list, and at
                1600 and 1152 with the list on its own, the list scrolled
                200px in its column: its toolbar pins at the column's top
                edge and its group's header at the toolbar's foot, and from
                the column's top edge down to the header's foot every point
                is one of the two, but for the header's last 2px, which it
                leaves to the edge of an open row.
  still         A card beside the inbox scrolled from its top, by a pixel,
                past its title mirror and to its end: the pane, its first
                place and its collection never move. And back over the pixels
                in which the card's heading, wrapped on many lines, goes under
                the header: a ✕ takes the pointer at each of them, all of the
                time in one place.
  one-switch    At 1880 and 800, a card opened from its inbox row, the
                first time and a second time, is in <main> at its end when
                its transition is ready; opened from a row's question badge,
                or from the title of a row with a question waiting, it is at
                its question then, where it stays. All but the second opening
                are made 200ms away from the server, so that only the wait for
                the card's reads puts it there. No second transition follows.
  capture       At 1880, between a transition's start and its update,
                opening a card and closing it by its ✕ and by Back, nothing
                under <main> changes and the inbox keeps its width.
  close-still   At 1880, a card scrolled by a wheel and closed by its ✕ and
                by Back stays where it was until the inbox has its width
                back. At 800, Back from a card keeps it where it was until
                the inbox is drawn, and the inbox is drawn where it was left,
                then and a second later; Back from a project's list puts the
                row that was at the top of the screen back where it was.
  close-restyle At 1880 a card beside the inbox closed by its ✕, and at 800
                one alone over it closed by its arrow, each scrolled by a
                wheel first: from the click until the card leaves the page,
                no style recalculation reaches half of what restyling the
                whole page reaches.
  reload        At 800 and 1880, the inbox scrolled to its last project and
                reloaded: the row that was at the top of the screen comes
                back within 2px of where it was, once the page has stopped
                growing.
  reload-frame  At 1600 and 800, the inbox and alpha's list without groups
                scrolled 400px and reloaded, with every frame the app asks
                for a frame late: the first frame that shows a row shows the
                row that was first on screen first on screen.
  inbox-row     At 1880 and in the 424px column beside a card, the inbox's
                labelled rows wear their labels, and every row the picker;
                a picture of each is kept beside the report.
  centred       At 2560 the inbox's and the list's content is 1120px and
                centred in the pane, the scrollbar at the pane's edge; a card
                beside the inbox is 1152px and starts where its column does,
                at 2560 and at 1600. At 1280 the inbox fills its pane, and at 2560
                the board is not held to a page's width. Pictures at 2560 are
                kept beside the report.
  aimed         At 1600, the mouse on what reads a group or a card while
                others change the list. In the inbox, on the unread count of
                the first project, whose cards get two comments more as the
                project below gets one, which puts it on top: neither project
                nor its count moves; pressed, the first project is read but
                for the two, and the other is not; once the mouse leaves, the
                other is on top. In a list, on the first row's count as
                another row's card is written on: the row stays under it. On
                the board, on a column's count as the column is read
                elsewhere: it stays there, where the button that folds the
                column would come.

A tab of its own here is a page opened at the card's address in the same
browser; CDP opens it on about:blank first, so its own first entry is the
one at index 0 rather than a history one entry long.

--self-test  Also injects the faults below. Each is a case of its own in the
             report, under the name it has here, and must turn the check
             before its colon red, for its own reason rather than because
             the check could not reach what it looks at.

             In the page:

  fault-from-dropped            same-address: the router drops \`from\` from
                                every address.
  fault-close-steps-back        same-address: the ✕ steps back wherever
                                the card has an entry before it.
  fault-card-replaces-card      card-history: a card opened from another
                                card takes that card's entry.
  fault-card-view-dropped       card-history: the collection's view never
                                reaches a card's entry in the browser.
  fault-1480-a-pixel-short      resize: the page is measured a pixel
                                narrower than it is.
  fault-list-remounted          resize: the list is replaced by a new
                                element before the card opens.
  fault-page-narrower           page: a card alone is drawn 1056px wide,
                                as the page over the collection was.
  fault-card-centred            centred: a card beside the inbox is centred
                                in its column.
  fault-page-see-through        slide: the page a card alone slides in on
                                is see-through.
  fault-href-from-same-address  same-address: every link to a card or its
                                spec is given \`from\`.
  fault-href-from-clean-hrefs   clean-hrefs: the same fault.
  fault-editor-late             one-switch: the comment box's editor is only
                                its border high until its view mounts.
  fault-column-padded           list-pinned: the list's column holds its
                                top padding itself, not its content.
  fault-group-gap               list-pinned: the group headers pin 16px
                                below the toolbar.
  fault-mirror-late             still: the title mirror waits until none of
                                the heading is left below the header.
  fault-close-leaves            still: the ✕ goes under the header with the
                                first line of the heading.
  fault-selection-on-root       close-restyle: a \`::selection\` rule
                                reaches the root.
  fault-root-restyle-in-update  close-restyle: each transition's update
                                restyles the page from its root before it
                                runs.
  fault-font-missing            the wait every check starts with: a font with
                                a file to download never arrives, and is the
                                one named; a stand-in the machine lacks,
                                declared beside it, is passed over.

             In the app's own modules, served to the page as it loads them.
             One that no longer finds the text it replaces fails its case
             with fault-not-injected:

  fault-router-top              one-switch: the router puts a card back at
                                its top after it has landed.
  fault-collection-restored     close-still: a collection's entry lets the
                                browser restore its scroll.
  fault-content-unbounded       centred: the content's width is unbounded.
  fault-collection-still        motion: the collection's slide is set to
                                nothing.
  fault-named-throughout        theme: the page's parts keep the names of the
                                card's transition in every other.
  fault-no-capture-wait         capture: a commit goes ahead while the old
                                screen is still being captured.
  fault-restore-not-held        reload: the restore is not held past its
                                first placement.
  fault-restore-a-frame-late    reload-frame: a restore is first placed on the
                                frame after the rows are drawn.
  fault-reads-at-render         one-switch: opening a card sends none of its
                                reads, which the card sends as it renders.
  fault-no-reads-wait           one-switch: the card's transition renders it
                                without waiting for its reads.
  fault-questions-read-again    one-switch: the question landing reads the
                                questions again rather than taking the
                                opening's.
  fault-question-waits-for-read one-switch: a question landing waits for the
                                timeline of a card opened again to be read
                                once more, its question already drawn.
  fault-board-measured-undrawn  board-cards: a column takes its sizes while
                                the board is mounted and not drawn.
  fault-row-kept-on-close       pinned-row: the inbox keeps the open card's
                                row once no card is open.
  fault-pin-no-fallback         pinned-row: a card closing keeps no row in
                                place once its own row is gone.
  fault-labels-after-pin        pinned-row: the rows' labels are settled
                                only by their observer, after the row is
                                kept in place.
  fault-row-away-kept           row-away: the open card's row is the one kept
                                in place wherever it is.
  fault-place-ignored           card-place: a card returned to does not
                                read its place, and lands at its end.
  fault-place-not-held          card-place: a card returned to puts its
                                place back once and does not hold it.
  fault-end-dropped             card-place: a place is read as never at
                                its end.
  fault-page-place-ignored      page-place: a page returned to is left where
                                the router puts it, at its top.
  fault-anchor-jumps-again      window-scroll: the router scrolls a
                                #comment- address's comment into view
                                again each time the card writes its entry.
  fault-list-not-held           aimed: a list goes on changing under the
                                mouse.
  fault-list-held-for-good      aimed: a list is not let go once the mouse
                                has left.
  fault-read-to-now             aimed: a group is read to the moment it is
                                pressed, not to when it was drawn.

--keep       Retain the isolated stack under .tmp/ after cleanup.
CHROMIUM overrides /usr/bin/chromium. Uses en-US / UTC for reproducibility.
Exit codes: 0 pass, 1 a check failed, 2 infrastructure or an uncaught fault.
`;

const SIDEBAR = 212;
const COLUMN = 424;
const CARD = 1056;
/** Room for the sidebar beside a card that is alone, for the collection, and for all three. */
const FRAMED = SIDEBAR + CARD;
const TWO = COLUMN + CARD;
const THREE = SIDEBAR + COLUMN + CARD;
/**
 * A card's width beside its collection: what the columns leave, and the pixel
 * of the collection it lies over (T-1112), which the gap after the sidebar
 * takes back.
 */
const besideWidth = (width) =>
  width >= THREE ? width - SIDEBAR - COLUMN : width - COLUMN + 1;
/** The width every page's content is at most, `<main>`'s `max-w-6xl`. */
const CONTENT_MAX = 1152;
const TOLERANCE = 1;

const PROJECTS = [
  ["alpha", "Alpha", "ALP", 30],
  ["beacon", "Beacon", "BEA", 4],
  ["cobalt", "Cobalt", null, 4],
  ["delta", "Delta", "DEL", 4],
];

const TITLES = [
  "tidy the importer",
  "speed up the startup",
  "a title long enough to wrap in the narrow column, and then some more",
  "fix the flaky export",
  "review the onboarding copy",
];

const LABELS = [
  ["area:web", "#3b82f6"],
  ["kind:bug", "#ef4444"],
];

async function seed(stack) {
  let cookie = "";
  const call = async (method, path, body, { token, context } = {}) => {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    else if (cookie) headers.cookie = cookie;
    if (context) headers["x-todou-agent-context"] = JSON.stringify(context);
    const response = await fetch(`${stack.serverUrl}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie && !token) cookie = setCookie.split(";", 1)[0];
    if (!response.ok) {
      throw new Error(
        `${method} ${path}: ${response.status} ${await response.text()}`,
      );
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await call("POST", "/auth/login");
  const me = await call("GET", "/me");
  await call("PATCH", "/me", { display_name: "Alice Neutral" });
  const agent = await call("POST", "/agents", {
    login: "claude-agent",
    display_name: "Claude Agent",
  });
  const { token } = await call("POST", `/agents/${agent.id}/tokens`, {
    name: NAME,
  });
  const cards = [];
  for (const [slug, name, prefix, count] of PROJECTS) {
    await call("POST", "/projects", { slug, name, description: "" });
    if (prefix) {
      await call("PUT", `/projects/${slug}/references/format`, { prefix });
    }
    await call("POST", `/projects/${slug}/members`, {
      login: agent.login,
      role: "writer",
    });
    // Labels on two of beacon's cards, which the inbox's rows show too.
    const labels = [];
    if (slug === "beacon") {
      for (const [label, color] of LABELS) {
        labels.push(
          (
            await call("POST", `/projects/${slug}/labels`, {
              name: label,
              color,
            })
          ).id,
        );
      }
    }
    for (let n = 0; n < count; n++) {
      const issue = await call("POST", `/projects/${slug}/issues`, {
        title: `${name} ${n + 1}: ${TITLES[n % TITLES.length]}`,
        body: `${"A paragraph of the card's description. ".repeat(30)}`,
        label_ids: labels.slice(n),
      });
      cards.push({ slug, number: issue.number, n });
    }
  }
  // A card of alpha's whose description names one of beacon's, written once
  // beacon is there to name (T-965). Not a labelled one: the card it names
  // leaves the reader's inbox, where inbox-row counts those.
  const crossCard = cards.find((card) => card.slug === "alpha" && card.n === 3);
  const crossTarget = cards.find(
    (card) => card.slug === "beacon" && card.n === 3,
  );
  await call("PATCH", `/projects/alpha/issues/${crossCard.number}`, {
    body: `The other half is BEA-${crossTarget.number}. ${"A paragraph of the card's description. ".repeat(10)}`,
  });
  // The reader's frontier in each project starts at their first look at the
  // inbox: what came before it is history rather than news.
  await call("GET", "/me/inbox");
  await sleep(50);
  const comments = [];
  for (const card of cards) {
    const path = `/projects/${card.slug}/issues/${card.number}`;
    const deep = card.slug === "alpha" && card.n === 0;
    // A card long enough to scroll whose news is a question: its row's
    // question badge lands on the question rather than at the end.
    if (card.slug === "alpha" && card.n === 1) {
      for (let k = 0; k < 6; k++) {
        await call(
          "POST",
          `${path}/comments`,
          { body: `Before the question ${k + 1}. ${"Context. ".repeat(60)}` },
          { token },
        );
      }
      await call(
        "POST",
        `${path}/comments`,
        {
          body: "Which way should the scope go?",
          component: {
            type: "questions",
            questions: [
              {
                question: "Should the cache be keyed by site?",
                options: [
                  { label: "By site", description: "Fewer entries." },
                  { label: "By request", description: "Safer." },
                ],
              },
            ],
          },
        },
        { token },
      );
      continue;
    }
    for (let k = 0; k < (deep ? 10 : 1); k++) {
      const comment = await call(
        "POST",
        `${path}/comments`,
        {
          // Every one names an account: a run of comments has its author in
          // the first alone (T-1161), and a reader leaves by such a link.
          body: deep
            ? `Timeline entry ${k + 1} by @${agent.login}. ${"More of it. ".repeat(40)}`
            : `An update from the agent. ${"More words. ".repeat(card.n % 4)}`,
        },
        { token },
      );
      if (deep) comments.push(comment.id);
    }
  }
  // The card with the long timeline, so it and its spec both scroll.
  const specCard = cards[0];
  await call(
    "POST",
    `/projects/${specCard.slug}/issues/${specCard.number}/spec/push`,
    {
      message: "plan v1",
      files: [
        {
          path: "proposal.md",
          body: `# Proposal\n\n${"A line of the proposal.\n\n".repeat(30)}`,
        },
        {
          path: "design.md",
          body: `# Design\n\n${"A line of the design.\n\n".repeat(30)}`,
        },
      ],
    },
    { token },
  );
  if (!cookie.includes("=")) throw new Error("seed received no auth cookie");
  return {
    me,
    cookie,
    web: stack.webUrl,
    specCard,
    deepCard: { slug: "alpha", number: cards[0].number, comments },
    questionCard: { slug: "alpha", number: cards[1].number },
    crossCard: {
      slug: "alpha",
      number: crossCard.number,
      target: { slug: "beacon", number: crossTarget.number },
    },
    timeline: (slug, number) =>
      call("GET", `/projects/${slug}/issues/${number}/timeline?limit=100`),
    /**
     * The top of the inbox the same for every round: Beacon's four rows,
     * Beacon 1 first with both labels and Beacon 3 with the title that
     * wraps beside a card, then Alpha's, Alpha 5 and Alpha 6 first. The
     * checks before leave Alpha's other rows, its question and its spec
     * among them, and Beacon 4 in or out of the inbox, in whatever order
     * they last touched them; each such row between Beacon 1 and the row
     * picked is another row that can push Beacon 1 out of sight above.
     */
    labelledFirst: async () => {
      const order = [
        ["alpha", 5],
        ["alpha", 4],
        ["beacon", 3],
        ["beacon", 2],
        ["beacon", 1],
        ["beacon", 0],
      ];
      for (const [slug, n] of order) {
        const card = cards.find((each) => each.slug === slug && each.n === n);
        await call(
          "POST",
          `/projects/${slug}/issues/${card.number}/comments`,
          { body: "An update from the agent." },
          { token },
        );
      }
    },
    /**
     * Two projects of their own, each with four cards of one unread comment,
     * the second one's the newer: the inbox has it first, then the other.
     */
    twoProjects: async (round) => {
      const made = [];
      for (const name of [`Echo ${round}`, `Foxtrot ${round}`]) {
        const slug = name.toLowerCase().replace(" ", "-");
        await call("POST", "/projects", { slug, name, description: "" });
        await call("POST", `/projects/${slug}/members`, {
          login: agent.login,
          role: "writer",
        });
        await call("GET", "/me/inbox");
        await sleep(20);
        const paths = [];
        for (const title of TITLES.slice(0, 4)) {
          const { number } = await call("POST", `/projects/${slug}/issues`, {
            title,
            body: "Words.",
          });
          paths.push(`/projects/${slug}/issues/${number}`);
        }
        for (const path of paths) {
          await call(
            "POST",
            `${path}/comments`,
            { body: "An update from the agent." },
            { token },
          );
        }
        made.push({ slug, name, paths });
      }
      return made;
    },
    /** Read by the reader, somewhere else than on the page. */
    readElsewhere: (slugs) => call("PUT", "/me/read", { projects: slugs }),
    /** The unread comments of one project, as the server has them. */
    unreadIn: async (slug) =>
      (await call("GET", "/me/inbox")).unread_comment_counts[slug] ?? 0,
    /** The agent comments on the card at `path`, putting it in the inbox. */
    agentComment: (path) =>
      call(
        "POST",
        `${path}/comments`,
        { body: "An update from the agent." },
        { token },
      ),
  };
}

/**
 * A page whose root lays out `width` pixels: the window is made wider by the
 * gutter the root keeps for a scrollbar (T-821), which Chromium also counts
 * in `clientWidth`, so the window is fitted until the root's own box is it.
 */
async function openPage(
  context,
  fixture,
  width,
  path,
  { scripts = [], reduced = false, rewrites = [] } = {},
) {
  const height = width < 640 ? 844 : 900;
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: {
      width: width + (width < 640 ? 0 : fixture.gutter),
      height,
      deviceScaleFactor: 1,
      mobile: width < 640,
    },
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url: fixture.web,
    },
    scripts: [RECORD_TRANSITIONS, ...scripts],
  });
  page.layoutWidth = width;
  page.artifactDir = fixture.artifactDir;
  keepRecords(page);
  await page.send("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
  if (reduced) {
    await page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
  }
  if (rewrites.length > 0) await rewriteModules(page, rewrites);
  await page.navigate(`${fixture.web}${path}`);
  await until(
    page,
    "the shell",
    () => document.querySelector("header") !== null,
  );
  await fitWidth(page, width, fixture.gutter);
  return page;
}

/**
 * The requests a page has sent and not yet had back, and the last ten errors
 * it threw or logged, kept from its first navigation on so that a wait that
 * runs out can say what the page was still waiting for (T-988).
 */
function keepRecords(page) {
  page.pending = new Map();
  page.errors = [];
  page.on("Network.requestWillBeSent", ({ requestId, request }) => {
    page.pending.set(requestId, {
      method: request.method,
      path: request.url.replace(/^https?:\/\/[^/]+/, "").slice(0, 200),
      // A redirect is sent again under the same id: it has waited since the
      // first.
      at: page.pending.get(requestId)?.at ?? Date.now(),
    });
  });
  const done = ({ requestId }) => page.pending.delete(requestId);
  page.on("Network.loadingFinished", done);
  page.on("Network.loadingFailed", done);
  const note = (text) => {
    page.errors.push(String(text).slice(0, 200));
    if (page.errors.length > 10) page.errors.shift();
  };
  page.on("Runtime.exceptionThrown", ({ exceptionDetails }) =>
    note(exceptionDetails.exception?.description ?? exceptionDetails.text),
  );
  page.on("Runtime.consoleAPICalled", ({ type, args }) => {
    if (type !== "error") return;
    note(
      args
        .map((arg) => arg.value ?? arg.description ?? arg.unserializableValue)
        .join(" "),
    );
  });
}

/**
 * Resize until the root lays out exactly `width` pixels. Measured by its
 * computed width, which no script the page runs can misreport: one of the
 * self-test's faults is exactly that.
 */
async function fitWidth(page, width, gutter = 0) {
  const height = width < 640 ? 844 : 900;
  // Straight to the window the gutter says, so a resize passes through no
  // width on the way that the reader's would not.
  let window = width + (width < 640 ? 0 : gutter);
  for (let i = 0; i < 4; i++) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: window,
      height,
      deviceScaleFactor: 1,
      mobile: width < 640,
    });
    await sleep(150);
    const root = await evaluate(page, () =>
      Math.round(
        Number.parseFloat(getComputedStyle(document.documentElement).width),
      ),
    );
    if (root === width) {
      page.layoutWidth = width;
      return;
    }
    window += width - root;
  }
  throw new Error(`could not fit the root to ${width}px`);
}

/**
 * Every view transition animation seen, by pseudo-element and name, and
 * whether any of them moves anything: collected from the first frame, so a
 * transition over before a check looks is still on the record.
 */
const RECORD_TRANSITIONS = `(() => {
  window.__vt = [];
  window.__vtMoves = [];
  // Every transition started, by its types, and whether it played: under
  // load a frame can come too late to see a 150ms animation run, and the
  // router's own start is the record that cannot be missed.
  window.__vtStarts = [];
  // What the screen was at each step of a transition (T-962): when it was
  // started, when its update began and ended, and when it was ready to play.
  // From the start until the update begins, the old screen is being
  // captured: whatever changes under <main> in that time is recorded too.
  // Where the comment the address names stands on screen, as a question
  // landing names the question it landed on.
  const anchorTop = () => {
    if (!location.hash.startsWith("#comment-")) return null;
    const anchor = document.getElementById(location.hash.slice(1));
    return anchor ? anchor.getBoundingClientRect().top : null;
  };
  window.__anchorTop = anchorTop;
  const place = () => {
    const collection = document.querySelector("[data-pane-collection]");
    return {
      t: Math.round(performance.now()),
      card:
        document.querySelector('main [data-testid="issue-title-block"] h1') !==
        null,
      scrollY: window.scrollY,
      fromEnd:
        document.documentElement.scrollHeight - window.scrollY - innerHeight,
      collection: collection
        ? Math.round(collection.getBoundingClientRect().width)
        : null,
      path: location.pathname + location.search,
      hash: location.hash,
      anchorTop: anchorTop(),
    };
  };
  // Every animation of the transition held at its first frame, so what each
  // group starts from can be read off its computed style.
  const readAtReady = () => {
    const animations = document.getAnimations().filter((animation) => {
      const pseudo = animation.effect && animation.effect.pseudoElement;
      return pseudo && pseudo.startsWith("::view-transition");
    });
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = 0;
    }
    // Each named group's stacking, and whether it is in this transition at
    // all: a group the transition captured is sized to its element, one it
    // did not is left at auto.
    const groups = {};
    for (const name of [
      "todou-header",
      "todou-card",
      "todou-collection",
      "todou-sidebar",
    ]) {
      const style = getComputedStyle(
        document.documentElement,
        "::view-transition-group(" + name + ")",
      );
      groups[name] = { width: style.width, zIndex: style.zIndex };
    }
    const pseudo = (selector) =>
      getComputedStyle(document.documentElement, selector);
    const read = {
      groups,
      collection: pseudo("::view-transition-new(todou-collection)").transform,
      // What a card alone slides over, and the shadow it slides with (T-965).
      stays: {
        collection: pseudo("::view-transition-old(todou-collection)").display,
        sidebar: pseudo("::view-transition-old(todou-sidebar)").display,
      },
      shadow: {
        new: pseudo("::view-transition-new(todou-card)").boxShadow,
        old: pseudo("::view-transition-old(todou-card)").boxShadow,
      },
      animations: animations.map((animation) => ({
        pseudo: animation.effect.pseudoElement,
        name: animation.animationName,
        delay: animation.effect.getTiming().delay,
        duration: animation.effect.getTiming().duration,
        easing: animation.effect.getKeyframes()[0]?.easing ?? null,
        properties: [
          ...new Set(
            animation.effect
              .getKeyframes()
              .flatMap((frame) => Object.keys(frame))
              .filter(
                (key) =>
                  !["offset", "computedOffset", "easing", "composite"].includes(key),
              ),
          ),
        ],
      })),
    };
    for (const animation of animations) animation.play();
    return read;
  };
  const start = document.startViewTransition;
  if (start) {
    document.startViewTransition = function (arg) {
      const entry = {
        types: arg && arg.types ? [...arg.types] : [],
        played: null,
        events: [],
        captureMutations: null,
      };
      const note = (event) => entry.events.push({ event, ...place() });
      const main = document.querySelector("main");
      const observer = new MutationObserver(() => {});
      if (main) {
        observer.observe(main, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      const wrap = (update) => async () => {
        entry.captureMutations = observer.takeRecords().length;
        observer.disconnect();
        note("update-begin");
        try {
          return await update();
        } finally {
          note("update-end");
        }
      };
      let call = arg;
      if (typeof arg === "function") call = wrap(arg);
      else if (arg && typeof arg.update === "function") {
        call = { ...arg, update: wrap(arg.update) };
      }
      note("start");
      const transition = start.call(document, call);
      window.__vtStarts.push(entry);
      transition.ready.then(
        () => {
          note("ready");
          entry.played = true;
          if (window.__readAtReady) entry.atReady = readAtReady();
        },
        (error) => { entry.played = String(error && error.message); },
      );
      transition.finished.then(
        () => note("finished"),
        () => note("finished"),
      );
      return transition;
    };
  }
  const seen = new Set();
  const tick = () => {
    for (const animation of document.getAnimations()) {
      const pseudo = animation.effect && animation.effect.pseudoElement;
      if (!pseudo || !pseudo.startsWith("::view-transition")) continue;
      if (seen.has(animation)) continue;
      seen.add(animation);
      const name = pseudo + " " + animation.animationName;
      window.__vt.push(name);
      const moves = animation.effect
        .getKeyframes()
        .some((frame) => frame.transform !== undefined && frame.transform !== "none");
      if (moves) window.__vtMoves.push(name);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

async function until(page, what, fn, ...args) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(page, fn, ...args);
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what} (last: ${last})`);
}

/**
 * Reload, and return once reads reach the new document. Until it commits, the
 * old page answers every read and stays drawn, and the router's `beforeunload`
 * listener holds the navigation back for as long as the old page's main
 * thread is busy: no fixed sleep covers that (T-991).
 */
async function reload(page) {
  await evaluate(page, () => {
    window.__beforeReload = true;
  });
  await page.send("Page.reload");
  await until(
    page,
    "the reloaded page",
    () => window.__beforeReload === undefined,
  );
}

/**
 * Ask for every font face the page declares, and once none is on its way
 * return the ones that failed. One written with nothing but `local(…)` is not
 * among them: it stands in for a font still downloading, and where the
 * machine lacks it the browser goes on to the next (T-1039).
 */
function loadFonts() {
  const rules = [];
  const visit = (list) => {
    for (const rule of list) {
      if (rule instanceof CSSFontFaceRule) rules.push(rule.style);
      else visit(rule.styleSheet?.cssRules ?? rule.cssRules ?? []);
    }
  };
  for (const sheet of document.styleSheets) visit(sheet.cssRules);
  const bare = (family) => family.replaceAll('"', "");
  // A FontFace does not say where it comes from; its rule does.
  const sourceOf = (face) =>
    rules
      .find((style) => {
        const read = (name, initial) => style.getPropertyValue(name) || initial;
        return (
          bare(read("font-family", "")) === bare(face.family) &&
          read("font-weight", "normal") === face.weight &&
          read("font-style", "normal") === face.style &&
          read("unicode-range", "U+0-10FFFF") === face.unicodeRange
        );
      })
      ?.getPropertyValue("src") ?? "";
  const loading = [];
  const failed = [];
  for (const face of document.fonts) {
    face.load().catch(() => {});
    if (face.status === "loaded") continue;
    const source = sourceOf(face);
    const file = /url\("?([^")]+)/.exec(source)?.[1].split("/").at(-1);
    const name = `${bare(face.family)} ${face.weight} ${face.style} (${file ?? (source || "no rule found")})`;
    if (face.status !== "error") loading.push(name);
    else if (file !== undefined || source === "") failed.push(name);
  }
  // Thrown, so that a wait that runs out says which.
  if (loading.length > 0) throw new Error(`loading ${loading.join(", ")}`);
  return document.fonts.status === "loaded" && { failed };
}

/** Rows in the collection, every font face loaded, and nothing still growing. */
async function collectionReady(page, where = "[data-pane-collection]") {
  await until(
    page,
    "the collection's rows",
    (selector) =>
      document.querySelectorAll(`${selector} [data-return-id]`).length >= 4,
    where,
  );
  const { failed } = await until(page, "the page's fonts", loadFonts);
  if (failed.length > 0) {
    throw new Error(`fonts that failed to load: ${failed.join(", ")}`);
  }
  const signature = (selector) =>
    JSON.stringify(
      [...document.querySelectorAll(`${selector} [data-return-id]`)].map(
        (row) => Math.round(row.getBoundingClientRect().height),
      ),
    );
  let last = await evaluate(page, signature, where);
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    const now = await evaluate(page, signature, where);
    if (now === last) return;
    last = now;
  }
  throw new Error("the collection never settled");
}

/**
 * The card in <main>, and every transition over: a card opened from its
 * collection is in the page from its transition's update on (T-971), while the
 * transition still has to play, and until it has, a click or a hit test lands
 * on its pictures rather than on the page.
 */
async function cardReady(page, what = "the card page") {
  const deadline = Date.now() + 30_000;
  let last = { error: "no query came back" };
  let poll = null;
  while (Date.now() < deadline) {
    const started = Date.now();
    try {
      last = await evaluate(page, cardState);
    } catch (error) {
      last = { error: error.message };
    }
    poll = Date.now() - started;
    if (last.card && last.title) {
      await transitionsOver(page);
      return;
    }
    await sleep(100);
  }
  throw await cardTimedOut(page, what, last, poll);
}

/**
 * Where the page is, and whether `<main>` has drawn a card's title block yet.
 * Drawn, not only there: a card left for another can stay in the page undrawn
 * until the next one draws, and that title block is the old card's (T-1015).
 */
function cardState() {
  return {
    address: location.pathname + location.search + location.hash,
    card: /\/issues\/\d+$/.test(location.pathname),
    title: [
      ...document.querySelectorAll('main [data-testid="issue-title-block"]'),
    ].some((block) => block.getBoundingClientRect().width > 0),
  };
}

/** What `<main>` showed, and every view transition the page started. */
function pageHeld() {
  const main = document.querySelector("main");
  return {
    main: main
      ? {
          skeleton:
            main.querySelector('[data-testid="page-skeleton"]') !== null,
          text: main.innerText.slice(0, 160),
        }
      : null,
    transitions: (window.__vtStarts ?? []).map((start) => ({
      types: start.types,
      events: start.events.map(({ event }) => event),
    })),
  };
}

let timeouts = 0;

/**
 * The error a card page that never came says itself with (T-988): which of
 * the address and the title block was missing, and what the page held then,
 * so a run that goes red once in a dozen can be read from its CASE line.
 */
async function cardTimedOut(page, what, last, poll) {
  const missing =
    last.error ??
    `at ${last.address}, ${last.card ? "no title block in <main>" : "not a card's address"}`;
  const error = new Error(`timed out waiting for ${what}: ${missing}`);
  const shot = `timeout-${++timeouts}`;
  try {
    const now = Date.now();
    error.details = {
      address: last.address ?? null,
      title: last.title ?? null,
      poll,
      ...(await evaluate(page, pageHeld)),
      // Only a page `openPage` opened keeps these.
      ...(page.pending && {
        requests: [...page.pending.values()]
          .filter(({ path }) => !/^\/api\/events(\?|$)/.test(path))
          .sort((a, b) => a.at - b.at)
          .slice(0, 10)
          .map(({ method, path, at }) => ({ method, path, ms: now - at })),
        errors: page.errors,
      }),
      shot: await keepShot(page, page.artifactDir, shot),
    };
  } catch (failure) {
    error.details = { error: failure.message };
  }
  return error;
}

async function click(page, center, { modifiers = 0 } = {}) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      x: center.x,
      y: center.y,
      modifiers,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }
}

/** CDP's modifier bit for Ctrl. */
const CTRL = 2;

/**
 * Ctrl+click `center`, and the address of the tab the browser opens for it,
 * or null when it opens none in ten seconds. The tab is closed again.
 */
async function ctrlClick(page, center) {
  const tabs = async () =>
    (await page.cdp.send("Target.getTargets")).targetInfos.filter(
      (target) =>
        target.type === "page" &&
        target.browserContextId === page.context.browserContextId,
    );
  const before = new Set((await tabs()).map((target) => target.targetId));
  await click(page, center, { modifiers: CTRL });
  const deadline = Date.now() + 10_000;
  let opened;
  while (Date.now() < deadline) {
    opened = (await tabs()).find((target) => !before.has(target.targetId));
    if (opened?.url.startsWith("http")) break;
    await sleep(100);
  }
  if (opened) {
    await page.cdp.send("Target.closeTarget", { targetId: opened.targetId });
  }
  return opened?.url.startsWith("http") ? opened.url : null;
}

/**
 * Where a click on `selector` would land: the first match with a box whose
 * centre is in the window and hit-tests to it, or, when none is, the same once
 * the first match is scrolled to the middle. A match with a box can still take
 * no click there: the title mirror's copy of the ✕ is laid out under the
 * header, inert (T-1015).
 */
function aimAt(wanted) {
  const matches = [...document.querySelectorAll(wanted)];
  const sized = matches.filter((each) => {
    const box = each.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  });
  const reading = (element) => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const inWindow = x >= 0 && x < innerWidth && y >= 0 && y < innerHeight;
    const there = inWindow ? document.elementFromPoint(x, y) : null;
    const name = (node) =>
      node
        ? `${node.localName}${node.id ? `#${node.id}` : ""}${node.getAttribute("aria-label") ? `[aria-label="${node.getAttribute("aria-label")}"]` : ""}`
        : null;
    return {
      index: matches.indexOf(element),
      box: {
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
      },
      x,
      y,
      hit: there !== null && element.contains(there),
      at: name(there),
    };
  };
  const pick = () => sized.map(reading).find(({ hit }) => hit) ?? null;
  if (sized.length === 0) return { matches: matches.length, picked: null };
  let picked = pick();
  if (!picked) {
    sized[0].scrollIntoView({ block: "center" });
    picked = pick() ?? reading(sized[0]);
  }
  return { matches: matches.length, picked };
}

/** The same match read again: its box, and whether its centre still hits it. */
function aimAgain(wanted, index) {
  const element = document.querySelectorAll(wanted)[index];
  if (!element) return null;
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const there = document.elementFromPoint(x, y);
  return {
    index,
    box: { left: box.left, top: box.top, width: box.width, height: box.height },
    x,
    y,
    hit: there !== null && element.contains(there),
  };
}

/**
 * Click a match of `selector` once the click is sure to reach it: its centre
 * hits it, and its box has not moved in 100ms. A card's timeline drawn in two
 * passes moves a link out from under a point measured before the second, and
 * a card left at its end pins the window there until the reader's first input,
 * which a script's scroll is not (T-1015).
 */
async function clickSelector(page, selector) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    try {
      const aimed = await evaluate(page, aimAt, selector);
      last = aimed;
      if (aimed.picked?.hit) {
        await sleep(100);
        const again = await evaluate(
          page,
          aimAgain,
          selector,
          aimed.picked.index,
        );
        last = { ...aimed, again };
        const held =
          again?.hit &&
          ["left", "top", "width", "height"].every(
            (side) => Math.abs(again.box[side] - aimed.picked.box[side]) <= 0.5,
          );
        if (held) {
          await click(page, again);
          return;
        }
      }
    } catch (error) {
      last = { error: error.message };
    }
    await sleep(100);
  }
  throw new Error(
    `${selector} never held still under the pointer (last: ${JSON.stringify(last)})`,
  );
}

/** A row's title link in the collection, wholly inside its visible box. */
function visibleRow(scope, skip) {
  const column =
    document.querySelector(scope) ?? document.querySelector("main");
  const box = column.getBoundingClientRect();
  const top = Math.max(box.top, 0);
  const bottom = Math.min(box.bottom, innerHeight);
  const rows = [...column.querySelectorAll("[data-return-id]")];
  let found = 0;
  for (const row of rows) {
    // A `from` is still found, so a link given one (HREF_FROM) goes red on
    // the check's assertion rather than as a row it never reached.
    const link = [...row.querySelectorAll("a")].find((a) =>
      /\/issues\/\d+(\?from=\w+)?$/.test(a.getAttribute("href") ?? ""),
    );
    if (!link) continue;
    const r = link.getBoundingClientRect();
    const x = r.left + Math.min(r.width / 2, 40);
    // Across too: a board scrolled sideways leaves a lane's cards half out.
    if (r.left < box.left || x > box.right) continue;
    if (r.top > top + 60 && r.bottom < bottom - 60) {
      const y = r.top + r.height / 2;
      // Under the pinned head of its group, which would take the click (T-1118).
      if (!link.contains(document.elementFromPoint(x, y))) continue;
      if (found++ < skip) continue;
      return {
        id: row.dataset.returnId,
        href: link.getAttribute("href"),
        top: row.getBoundingClientRect().top,
        x,
        y,
      };
    }
  }
  return null;
}

/**
 * What `visibleRow` had to choose from: how many rows `scope` holds, its box,
 * and the card links of its first three rows, so that a `no-row` says why it
 * found none (T-1015).
 */
function rowsSeen(scope) {
  const column =
    document.querySelector(scope) ?? document.querySelector("main");
  const boxOf = (element) => {
    const box = element.getBoundingClientRect();
    return {
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
    };
  };
  const rows = [...column.querySelectorAll("[data-return-id]")];
  return {
    count: rows.length,
    scope: boxOf(column),
    first: rows.slice(0, 3).map((row) => {
      const link = [...row.querySelectorAll("a")].find((a) =>
        /\/issues\/\d+(\?from=\w+)?$/.test(a.getAttribute("href") ?? ""),
      );
      return link
        ? { href: link.getAttribute("href"), box: boxOf(link) }
        : null;
    }),
  };
}

/**
 * What the screen is: the sidebar and the collection as drawn, the pane's
 * display, whether the card is alone (T-965, T-1085: its collection mounted
 * and not drawn, nothing beside `<main>` but the sidebar at most), and the
 * width of the box the card is laid out in: the column beside the collection,
 * or `<main>` itself where it is alone. The boxes `<main>` stands in elsewhere
 * are none of their own.
 */
function shape() {
  const main = document.querySelector("main");
  const pane = document.querySelector("[data-pane]");
  const collection = document.querySelector("[data-pane-collection]");
  const drawn = (element) =>
    element !== null && element.getBoundingClientRect().width > 0;
  const paneDisplay = pane ? getComputedStyle(pane).display : null;
  let box = main?.parentElement ?? null;
  while (box && getComputedStyle(box).display === "contents") {
    box = box.parentElement;
  }
  const page = pane !== null && drawn(main) && !drawn(collection);
  const measured = page ? main : box;
  return {
    path: location.pathname + location.search,
    sidebar: drawn(
      document.querySelector('[data-pane] nav[aria-label="Home"]'),
    ),
    collection: collection?.dataset.paneCollection ?? null,
    collectionWidth: collection
      ? Math.round(collection.getBoundingClientRect().width)
      : null,
    pane: paneDisplay,
    page,
    card:
      main && measured && main.getBoundingClientRect().width > 0
        ? Math.round(measured.getBoundingClientRect().width)
        : 0,
    root: Math.round(document.documentElement.getBoundingClientRect().width),
  };
}

const sameShape = (a, b) =>
  a.sidebar === b.sidebar &&
  a.collection === b.collection &&
  a.page === b.page &&
  Math.abs(a.card - b.card) <= TOLERANCE;

const CLOSE = 'main a[aria-label^="Back to"]:has(svg.lucide-x)';
/** A card's arrow back, the one a card alone and a card on its own wear. */
const BACK = 'main a[aria-label^="Back to"]:not(:has(svg.lucide-x))';

/**
 * The ✕ stepping back over the card's entry wherever there is one before it,
 * as it did for a card opened straight from the collection before T-995. A
 * tab of its own is left alone: there a step back leaves the app.
 */
const CLOSE_STEPS_BACK = `(() => {
  addEventListener(
    "click",
    (event) => {
      if (event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      if (!event.target.closest?.(${JSON.stringify(CLOSE)})) return;
      if (!(history.state?.__TSR_index > 0)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      history.back();
    },
    true,
  );
})();`;

/** A card's address, or its spec's. */
const CARD_PATH = /^\/projects\/[^/]+\/issues\/\d+(\/spec)?$/;

/** A card opened from another card replaces its entry, as before T-995. */
const CARD_REPLACES_CARD = `(() => {
  const card = ${CARD_PATH};
  const push = History.prototype.pushState;
  History.prototype.pushState = function (state, title, url) {
    const to = new URL(url ?? location.href, location.href).pathname;
    if (card.test(location.pathname) && card.test(to) && to !== location.pathname)
      return this.replaceState(state, title, url);
    return push.call(this, state, title, url);
  };
})();`;

/**
 * The view a collection writes into the card's entry beside it never
 * reaches the browser, so Back to that card finds none to put back.
 */
const CARD_VIEW_DROPPED = `(() => {
  const card = ${CARD_PATH};
  const replace = History.prototype.replaceState;
  History.prototype.replaceState = function (state, title, url) {
    const to = new URL(url ?? location.href, location.href).pathname;
    const held = state?.todouReturn;
    if (card.test(to) && held && "view" in held) {
      const { view: _view, ...rest } = held;
      state = { ...state, todouReturn: rest };
    }
    return replace.call(this, state, title, url);
  };
})();`;

/** Every address the router writes, with `from` taken off it. */
const DROP_FROM = `(() => {
  for (const method of ["pushState", "replaceState"]) {
    const real = History.prototype[method];
    History.prototype[method] = function (state, title, url) {
      const strip = typeof url === "string"
        ? url.replace(/([?&])from=(inbox|list|board)&?/, "$1").replace(/[?&]$/, "")
        : url;
      return real.call(this, state, title, strip);
    };
  }
})();`;

/** The root reported a pixel narrower than it lays out. */
const PIXEL_SHORT = `(() => {
  const real = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const box = real.call(this);
    if (this !== document.documentElement) return box;
    return new DOMRect(box.x, box.y, box.width - 1, box.height);
  };
})();`;

/** Every link to a card or to its spec given `from=inbox`, as T-936 drew them. */
const HREF_FROM = `(() => {
  const give = (a) => {
    if (a.localName !== "a") return;
    const href = a.getAttribute("href");
    if (!href || !href.startsWith("/projects/")) return;
    const url = new URL(href, location.origin);
    const parts = url.pathname.split("/");
    const card =
      parts[3] === "issues" &&
      /^[0-9]+$/.test(parts[4] ?? "") &&
      (parts.length === 5 || (parts.length === 6 && parts[5] === "spec"));
    if (!card || url.searchParams.has("from")) return;
    url.searchParams.set("from", "inbox");
    a.setAttribute("href", url.pathname + url.search + url.hash);
  };
  const sweep = (node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    give(node);
    for (const a of node.querySelectorAll("a[href]")) give(a);
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") give(record.target);
      else for (const node of record.addedNodes) sweep(node);
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["href"],
  });
})();`;

/** A style the page is given as it loads. */
const injectStyle = (css) => `(() => {
  const add = () => {
    const style = document.createElement("style");
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
  };
  if (document.head) add();
  else document.addEventListener("DOMContentLoaded", add);
})();`;

/**
 * The comment box's editor is only its border high until its view mounts, as
 * it was before orz drew a stand-in where the view goes (orzui UI-511).
 */
const NO_STAND_IN = `(() => {
  const add = () => {
    const style = document.createElement("style");
    style.textContent =
      '[data-slot="code-editor-stand-in"] { display: none !important; }';
    document.head.append(style);
  };
  if (document.head) add();
  else document.addEventListener("DOMContentLoaded", add);
})();`;

/** A card alone drawn as wide as the page over the collection was. */
const PAGE_NARROWER = injectStyle(
  `[data-pane][class~="hidden"] + [data-vt="card"] > main { max-width: ${CARD}px !important; }`,
);

/** The page a card alone slides in on, see-through. */
const PAGE_SEE_THROUGH = injectStyle(
  '[data-vt="card"] { background: transparent !important; }',
);

/** A card beside its collection centred in its column, as before T-1112. */
const CARD_CENTRED = injectStyle(
  '[data-vt="card"] > main { margin-inline: auto !important; }',
);

/**
 * The element a click at (`x`, `y`) lands on: its tag, the link it is in and
 * the start of its text, so a click that missed its link says what it hit.
 */
function pointAt(x, y) {
  const element = document.elementFromPoint(x, y);
  if (!element) return null;
  return {
    tag: element.localName,
    href: element.closest("a")?.getAttribute("href") ?? null,
    text: (element.innerText ?? element.textContent ?? "").trim().slice(0, 40),
  };
}

/** `path` with `from=<kind>` added, where a plain click on a link to it goes. */
const withFrom = (path, kind) => {
  const hash = path.indexOf("#");
  const [rest, tail] =
    hash === -1 ? [path, ""] : [path.slice(0, hash), path.slice(hash)];
  return `${rest}${rest.includes("?") ? "&" : "?"}from=${kind}${tail}`;
};

async function checkSameAddress(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const seen = {};
  // The step under way, for a check that throws to say where it was (T-988).
  let step = "";
  try {
    const sources = [
      ["inbox", "/"],
      ["list", "/projects/alpha"],
    ];
    for (const width of [1800, 1600]) {
      for (const [kind, path] of sources) {
        const where = `${width}:${kind}`;
        step = `${where}:row`;
        const page = await openPage(context, fixture, width, path, { scripts });
        let href;
        let clicked;
        let opened;
        try {
          await collectionReady(page);
          const row = await evaluate(
            page,
            visibleRow,
            "[data-pane-collection]",
            1,
          );
          if (!row) {
            return {
              failures: [`${where}:no-row`],
              coverage: true,
              rows: await evaluate(page, rowsSeen, "[data-pane-collection]"),
              step,
              seen,
            };
          }
          href = row.href;
          clicked = withFrom(href, kind);
          if (href.includes("from="))
            failures.push(`${where}:row-href-${href}`);
          // Ctrl+click is the browser's: a new tab at the link, this one still.
          step = `${where}:ctrl-click`;
          const here = () => ({ url: location.href, length: history.length });
          const before = await evaluate(page, here);
          const tab = await ctrlClick(page, row);
          await sleep(300);
          const after = await evaluate(page, here);
          seen[`${where}:ctrl-click`] = { tab, before, after };
          if (after.url !== before.url || after.length !== before.length)
            failures.push(`${where}:ctrl-click-moved-this-tab`);
          if (tab === null) failures.push(`${where}:ctrl-click-opened-no-tab`);
          else if (tab !== `${fixture.web}${href}`)
            failures.push(`${where}:ctrl-click-opened-${tab}`);

          const length = after.length;
          step = `${where}:click`;
          seen[`${where}:click-target`] = await evaluate(
            page,
            pointAt,
            row.x,
            row.y,
          );
          await click(page, row);
          await cardReady(page, `the card page (${step})`);
          await sleep(400);
          opened = await evaluate(page, shape);
          seen[`${where}:open`] = opened;
          if (opened.path !== clicked)
            failures.push(`${where}:opened-${opened.path}`);
          if (opened.collection !== kind)
            failures.push(`${where}:no-${kind}-beside`);
          if (opened.page) failures.push(`${where}:alone-not-beside`);
          if (opened.sidebar !== width >= THREE) {
            failures.push(`${where}:sidebar-${opened.sidebar}`);
          }
          const room = besideWidth(width);
          if (Math.abs(opened.card - room) > TOLERANCE) {
            failures.push(`${where}:card-${opened.card}-not-${room}`);
          }
          // A card drawn on its own has no ✕ to close it with: said above.
          if (!opened.collection) continue;
          // Closed in the tab it was opened in: an entry of its own.
          step = `${where}:close`;
          await clickSelector(page, CLOSE);
          await until(
            page,
            "the collection again",
            (p) => location.pathname === p,
            path,
          );
          await sleep(300);
          const closed = await evaluate(page, () => ({
            length: history.length,
            path: location.pathname,
          }));
          if (closed.length !== length + 2) {
            failures.push(
              `${where}:close-left-${closed.length}-entries-not-${length + 2}`,
            );
          }
          step = `${where}:back`;
          await evaluate(page, () => history.back());
          const back = await until(
            page,
            "Back",
            (h) =>
              location.pathname + location.search === h && location.pathname,
            clicked,
          ).catch(() => null);
          seen[`${where}:close`] = { before: length, ...closed, back };
          if (!back) failures.push(`${where}:back-did-not-reopen`);
        } finally {
          await page.close();
        }
        // The row's link in a tab of its own: the card and the sidebar.
        step = `${where}:own-tab`;
        const alone = await openPage(context, fixture, width, href, {
          scripts,
        });
        try {
          await cardReady(alone, `the card page (${step})`);
          await sleep(400);
          const drawn = await evaluate(alone, shape);
          seen[`${where}:href-tab`] = drawn;
          if (drawn.collection !== null)
            failures.push(`${where}:href-tab-beside-${drawn.collection}`);
          if (drawn.sidebar !== width >= FRAMED)
            failures.push(`${where}:href-tab-sidebar-${drawn.sidebar}`);
        } finally {
          await alone.close();
        }
        // The address the click went to in a tab of its own, and that tab
        // reloaded.
        step = `${where}:new-tab`;
        const fresh = await openPage(context, fixture, width, clicked, {
          scripts,
        });
        try {
          await cardReady(fresh, `the card page (${step})`);
          await sleep(400);
          const again = await evaluate(fresh, shape);
          if (!sameShape(again, opened))
            failures.push(`${where}:new-tab-drawn-differently`);
          step = `${where}:reload`;
          await reload(fresh);
          await cardReady(fresh, `the card page (${step})`);
          await sleep(400);
          const reloaded = await evaluate(fresh, shape);
          if (!sameShape(reloaded, opened))
            failures.push(`${where}:reload-drawn-differently`);
          seen[`${where}:fresh`] = { again, reloaded };
          // Drawn on its own after all: said above, and nothing to close.
          if (!reloaded.collection) continue;
          step = `${where}:new-tab-close`;
          const length = await evaluate(fresh, () => history.length);
          await clickSelector(fresh, CLOSE);
          await until(
            fresh,
            "the collection",
            (p) => location.pathname === p,
            path,
          );
          await sleep(300);
          const after = await evaluate(fresh, () => ({
            length: history.length,
            index: history.state?.__TSR_index,
          }));
          seen[`${where}:fresh-close`] = { before: length, ...after };
          if (after.length !== length + 1 || after.index !== 1) {
            failures.push(
              `${where}:fresh-close-replaced-${JSON.stringify(after)}`,
            );
          }
        } finally {
          await fresh.close();
        }
      }
    }
    // The board: a card alone over it, at every width the pane is drawn.
    step = "board:cards";
    const page = await openPage(
      context,
      fixture,
      1600,
      "/projects/alpha/board",
      { scripts },
    );
    try {
      await until(
        page,
        "the board's cards",
        () =>
          document.querySelectorAll(
            '[data-pane-collection="board"] [data-return-id]',
          ).length > 3,
      );
      await sleep(500);
      const card = await until(page, "a card's title link", () => {
        const link = [
          ...document.querySelectorAll(
            '[data-pane-collection="board"] [data-return-id] a[href*="/issues/"]:not([href*="#"]):not([href*="/spec"])',
          ),
        ].find((each) => each.getBoundingClientRect().width > 0);
        if (!link) return null;
        link.scrollIntoView({ block: "center" });
        const box = link.getBoundingClientRect();
        return {
          href: link.getAttribute("href"),
          x: box.left + Math.min(box.width / 2, 40),
          y: box.top + box.height / 2,
        };
      });
      if (card.href.includes("from=")) failures.push(`board:href-${card.href}`);
      step = "board:click";
      seen["board:click-target"] = await evaluate(
        page,
        pointAt,
        card.x,
        card.y,
      );
      await click(page, card);
      await cardReady(page, `the card page (${step})`);
      await sleep(400);
      const board = await evaluate(page, shape);
      seen["1600:board"] = { href: card.href, ...board };
      if (board.path !== withFrom(card.href, "board"))
        failures.push(`board:opened-${board.path}`);
      if (board.collection !== "board") failures.push("board:no-board-under");
      // Still mounted under the card, out of sight.
      if (!board.page) failures.push("board:not-alone");
      if (!board.sidebar) failures.push("board:no-sidebar");
    } finally {
      await page.close();
    }
    return { failures, seen };
  } catch (error) {
    error.partial = { step, seen };
    throw error;
  }
}

/**
 * Every link on the page that carries a collection, by its `href`: none
 * should, wherever it is drawn (T-963).
 */
const HREFS_WITH_FROM = () =>
  [
    ...document.querySelectorAll(
      'a[href*="from=inbox"], a[href*="from=list"], a[href*="from=board"]',
    ),
  ].map((a) => a.getAttribute("href"));

async function checkCleanHrefs(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const counted = {};
  const count = async (page, where) => {
    const found = await evaluate(page, HREFS_WITH_FROM);
    counted[where] = found.length;
    if (found.length > 0) {
      failures.push(`${where}:${found.length}:${found.slice(0, 3).join(",")}`);
    }
  };
  // The card's own content drawn: its title, and the timeline under it.
  const contentReady = (page) =>
    until(
      page,
      "the card's timeline",
      () => document.querySelector("main [id^='comment-']") !== null,
    );
  for (const [kind, path, scope] of [
    ["inbox", "/", "[data-pane-collection]"],
    ["list", "/projects/alpha", "[data-pane-collection]"],
    ["board", "/projects/alpha/board", '[data-pane-collection="board"]'],
  ]) {
    const page = await openPage(context, fixture, 1600, path, { scripts });
    try {
      await collectionReady(page, scope);
      await count(page, kind);
      const row = await evaluate(page, visibleRow, scope, 1);
      if (!row) return { failures: [`${kind}:no-row`], coverage: true };
      await click(page, row);
      await cardReady(page);
      await contentReady(page);
      await sleep(400);
      await count(page, `${kind}:card`);
    } finally {
      await page.close();
    }
  }
  const page = await openPage(context, fixture, 1600, "/", { scripts });
  try {
    await openSpecCardBesideInbox(page, fixture);
    await contentReady(page);
    await count(page, "inbox:spec-card");
    // The row's spec badge, not a link in the card: once earlier checks have
    // replied on this card, the timeline's "Spec v1" has a box but a reply
    // drawn over it, and a click there lands on the reply.
    const { specCard } = fixture;
    await clickSelector(
      page,
      `[data-pane-collection] a[href^="/projects/${specCard.slug}/issues/${specCard.number}/spec"]`,
    );
    await specReady(page);
    await sleep(400);
    await count(page, "inbox:spec");
  } finally {
    await page.close();
  }
  return { failures, counted };
}

async function checkNarrow(context, fixture) {
  const failures = [];
  const page = await openPage(context, fixture, 390, "/");
  try {
    await collectionReady(page, "main");
    const row = await evaluate(page, visibleRow, "main", 1);
    if (!row) return { failures: ["no-row"], coverage: true };
    const length = await evaluate(page, () => history.length);
    await click(page, row);
    await cardReady(page);
    await sleep(500);
    const played = (types) =>
      window.__vtStarts.some(
        (start) => start.played === true && start.types.join() === types,
      );
    const opened = await evaluate(page, () => ({
      path: location.pathname + location.search,
      vt: [...window.__vt],
      starts: [...window.__vtStarts],
      back:
        document
          .querySelector('header a[aria-label="Back to Inbox"]')
          ?.getAttribute("href") ?? null,
    }));
    if (!opened.path.endsWith("from=inbox"))
      failures.push(`opened-${opened.path}`);
    if (!(await evaluate(page, played, "card-slide-in"))) {
      failures.push("did-not-slide-in");
    }
    if (opened.back !== "/") failures.push(`back-goes-to-${opened.back}`);
    await clickSelector(page, 'header a[aria-label="Back to Inbox"]');
    await until(page, "the inbox again", () => location.pathname === "/");
    await sleep(500);
    const closed = await evaluate(page, () => ({
      vt: [...window.__vt],
      starts: [...window.__vtStarts],
      length: history.length,
    }));
    if (!(await evaluate(page, played, "card-slide-out"))) {
      failures.push("did-not-slide-out");
    }
    if (closed.length !== length + 1) failures.push("back-added-an-entry");
    return { failures, opened, closed };
  } finally {
    await page.close();
  }
}

async function checkResize(
  context,
  fixture,
  { scripts = [], remount = false } = {},
) {
  const failures = [];
  const page = await openPage(context, fixture, 1800, "/projects/alpha", {
    scripts,
  });
  const steps = [];
  try {
    await collectionReady(page);
    const before = await evaluate(page, () => {
      const column = document.querySelector("[data-pane-collection]");
      column.scrollTop = 300;
      column.__layoutProbe = true;
      return column.scrollTop;
    });
    if (before < 300) return { failures: ["list-too-short"], coverage: true };
    if (remount) {
      await evaluate(page, () => {
        const column = document.querySelector("[data-pane-collection]");
        const copy = column.cloneNode(true);
        column.replaceWith(copy);
        copy.scrollTop = 300;
      });
    }
    await sleep(300);
    const row = await evaluate(page, visibleRow, "[data-pane-collection]", 0);
    await click(page, row);
    await cardReady(page);
    await sleep(500);
    await evaluate(page, () => {
      document.querySelector("main").__layoutProbe = true;
    });
    // A row of the list `remount` copied is dead to React, so its click is
    // the browser's: it loads the row's link, the card on its own, with no
    // list to read. That is the fault's red, not a check that threw.
    const scrolled = await evaluate(
      page,
      () => document.querySelector("[data-pane-collection]")?.scrollTop ?? null,
    );
    const started = (await transitionsOf(page)).length;
    // Out of sight under the card alone and back beside it at 1480, before
    // the pane goes below 1024.
    for (const width of [
      1800, 1692, 1691, 1600, 1480, 1479, 1268, 1267, 1152, 1480, 1479, 900,
      1800,
    ]) {
      await fitWidth(page, width, fixture.gutter);
      await sleep(400);
      const at = await evaluate(page, () => {
        const column = document.querySelector("[data-pane-collection]");
        // The first row wholly in the column's view: where the reader is.
        const top = column?.getBoundingClientRect().top ?? 0;
        const first = column
          ? [...column.querySelectorAll("[data-return-id]")].find(
              (row) => row.getBoundingClientRect().top >= top,
            )
          : undefined;
        return {
          same: column?.__layoutProbe === true,
          scrollTop: column?.scrollTop ?? null,
          firstRow: first?.dataset.returnId ?? null,
          cardSame: document.querySelector("main").__layoutProbe === true,
        };
      });
      const s = await evaluate(page, shape);
      steps.push({ width, ...s, ...at });
    }
    for (const step of steps) {
      const w = step.width;
      if (!step.cardSame) failures.push(`${w}:card-remounted`);
      if (w === 900) {
        if (step.collection !== null)
          failures.push("900:pane-on-a-narrow-window");
        continue;
      }
      if (w >= TWO) {
        const room = besideWidth(w);
        if (step.page) failures.push(`${w}:alone-not-beside`);
        if (step.sidebar !== w >= THREE)
          failures.push(`${w}:sidebar-${step.sidebar}`);
        if (Math.abs(step.card - room) > TOLERANCE)
          failures.push(`${w}:card-${step.card}-not-${room}`);
      } else {
        const framed = w >= FRAMED;
        const room = Math.min(CONTENT_MAX, w - (framed ? SIDEBAR : 0));
        if (!step.page) failures.push(`${w}:beside-not-alone`);
        if (step.sidebar !== framed)
          failures.push(`${w}:sidebar-${step.sidebar}`);
        if (Math.abs(step.card - room) > TOLERANCE)
          failures.push(`${w}:card-${step.card}-not-${room}`);
      }
      // Across 1692 and 1480, and out of sight under the card alone, the
      // list is the one it was; below 1024 it leaves the pane and comes back
      // new.
      const before900 =
        steps.indexOf(step) < steps.findIndex((s) => s.width === 900);
      if (before900 && !step.same) failures.push(`${w}:list-remounted`);
      // While it stays a column, the list does not move at all, and back
      // from out of sight it is where it was: the same row first in view.
      // Not drawn, it has no scroll or rows on screen to read.
      if (before900 && w >= TWO) {
        if (
          step.scrollTop === null ||
          Math.abs(step.scrollTop - scrolled) > TOLERANCE
        ) {
          failures.push(`${w}:list-scrolled-${scrolled}-to-${step.scrollTop}`);
        }
        if (step.firstRow !== steps[0].firstRow) {
          failures.push(
            `${w}:first-row-${steps[0].firstRow}-to-${step.firstRow}`,
          );
        }
      }
    }
    // Nothing a resize does is a move a transition plays.
    const moves = (await transitionsOf(page)).slice(started);
    if (moves.length > 0)
      failures.push(`transitions-${moves.map((m) => m.types.join("+"))}`);
    // Beside the list the card keeps its column's width across 1692 and
    // 1480; alone, it is as wide as a card on its own, and as wide as beside
    // the list where the sidebar has just come in.
    for (const [w, card] of [
      [1692, CARD],
      [1691, 1268],
      [1480, CARD + 1],
      [1479, CONTENT_MAX],
      [1268, CARD],
      [1267, CONTENT_MAX],
    ]) {
      const step = steps.find((s) => s.width === w);
      if (step && Math.abs(step.card - card) > TOLERANCE)
        failures.push(`${w}:card-not-${card}`);
    }
    return { failures, steps };
  } finally {
    await page.close();
  }
}

/**
 * A card page as drawn: where `<main>`, its title and its arrow back stand
 * on the page, the window's scroll added back so a card landed further down
 * measures the same; what the arrow goes to; whatever is left of a page over
 * the collection; what wears a focus ring; and which of the pane's columns are
 * drawn.
 */
function cardPlace(back) {
  const at = (element) => {
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { left: box.left, top: box.top + window.scrollY, width: box.width };
  };
  // Not its copy in the title's mirror, which waits up under the header.
  const arrow = [...document.querySelectorAll(back)].find(
    (link) =>
      !link.closest('[data-testid="floating-title-bar"]') &&
      link.getBoundingClientRect().width > 0,
  );
  const drawn = (selector) =>
    (document.querySelector(selector)?.getBoundingClientRect().width ?? 0) > 0;
  const ring = document.querySelector(":focus-visible");
  return {
    path: location.pathname + location.search,
    main: at(document.querySelector("main")),
    // The drawn card's, as `cardState` waits for.
    title: at(
      [...document.querySelectorAll('main [data-testid="issue-title-block"]')]
        .find((block) => block.getBoundingClientRect().width > 0)
        ?.querySelector("h1") ?? null,
    ),
    back: at(arrow ?? null),
    backName: arrow?.getAttribute("aria-label") ?? null,
    backHref: arrow?.getAttribute("href") ?? null,
    modalPage: document.querySelectorAll('[data-slot^="modal-page"]').length,
    focusVisible: ring
      ? `${ring.localName}${ring.id ? `#${ring.id}` : ""}${ring.getAttribute("role") ? `[role=${ring.getAttribute("role")}]` : ""}`
      : null,
    sidebar: drawn('[data-pane] nav[aria-label="Home"]'),
    collection: drawn("[data-pane-collection]"),
  };
}

/** Every key of `places` within a pixel of `own`'s: left, top and width. */
function placesApart(place, own) {
  const apart = [];
  for (const key of ["main", "title", "back"]) {
    const a = place[key];
    const b = own[key];
    if (a === null || b === null) {
      apart.push(`${key}-${a === null ? "missing" : "missing-on-its-own"}`);
      continue;
    }
    for (const side of ["left", "top", "width"]) {
      if (Math.abs(a[side] - b[side]) > TOLERANCE) {
        apart.push(
          `${key}-${side}-${Math.round(a[side])}-not-${Math.round(b[side])}`,
        );
      }
    }
  }
  return apart;
}

/** A card page, drawn, at rest: once twice in a row it measures the same. */
async function settledPlace(page) {
  await cardReady(page);
  let last = null;
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    const now = await evaluate(page, cardPlace, BACK);
    if (last !== null && JSON.stringify(now) === JSON.stringify(last)) {
      return now;
    }
    last = now;
  }
  return last;
}

/** A picture of the window, kept beside the report. */
async function keepShot(page, artifactDir, name) {
  if (!artifactDir) return null;
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  const file = resolve(artifactDir, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

/**
 * `keepShot` of the card where it lands, the end of its timeline, once the
 * window has stopped moving: no scrolling of the check's own, since a card
 * whose content is still arriving can put the window back at its landing
 * after a scroll.
 */
async function landedShot(page, artifactDir, name) {
  const where = () =>
    `${Math.round(window.scrollY)} ${document.documentElement.scrollHeight}`;
  let last = null;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    const now = await evaluate(page, where);
    if (now === last) break;
    last = now;
  }
  return keepShot(page, artifactDir, name);
}

/**
 * Design test 1 (T-965): where a card does not fit beside the collection
 * (the inbox and the list from 1024 to 1479, the board at every width), it
 * opens alone, and is the card on its own: opened by a click and opened
 * directly at the address with `from`, `<main>`, the title and the arrow
 * back stand where they do at the address without it. No page over the
 * collection is left, nothing wears a focus ring, and the collection is
 * mounted but not drawn, the sidebar beside the card where it fits (T-1085).
 */
async function checkPage(context, fixture, { scripts = [], artifactDir } = {}) {
  const failures = [];
  const measured = {};
  const configs = [];
  for (const width of [1024, 1267, 1268, 1440, 1479]) {
    configs.push([width, "inbox", "/", "[data-pane-collection]"]);
    configs.push([width, "list", "/projects/alpha", "[data-pane-collection]"]);
  }
  for (const width of [1480, 1600, 1800]) {
    configs.push([
      width,
      "board",
      "/projects/alpha/board",
      '[data-pane-collection="board"]',
    ]);
  }
  for (const [width, kind, path, scope] of configs) {
    const where = `${width}:${kind}`;
    const shots = artifactDir && [1440, 1800].includes(width);
    let href;
    const page = await openPage(context, fixture, width, path, { scripts });
    try {
      await collectionReady(page, scope);
      const row = await evaluate(page, visibleRow, scope, 1);
      if (!row) {
        return {
          failures: [`${where}:no-row`],
          coverage: true,
          rows: await evaluate(page, rowsSeen, scope),
        };
      }
      href = row.href;
      await click(page, row);
      const opened = await settledPlace(page);
      measured[`${where}:clicked`] = opened;
      if (shots) {
        measured[`${where}:clicked:file`] = await landedShot(
          page,
          artifactDir,
          `page-${width}-${kind}-from`,
        );
      }
      if (opened.path !== withFrom(href, kind))
        failures.push(`${where}:opened-${opened.path}`);
      judgeAlone(where, "clicked", opened, width);
    } finally {
      await page.close();
    }
    const direct = await openPage(
      context,
      fixture,
      width,
      withFrom(href, kind),
      { scripts },
    );
    let typed;
    try {
      typed = await settledPlace(direct);
      measured[`${where}:direct`] = typed;
      judgeAlone(where, "direct", typed, width);
    } finally {
      await direct.close();
    }
    const own = await openPage(context, fixture, width, href, { scripts });
    try {
      const alone = await settledPlace(own);
      measured[`${where}:own`] = alone;
      if (shots) {
        measured[`${where}:own:file`] = await landedShot(
          own,
          artifactDir,
          `page-${width}-${kind}-own`,
        );
      }
      for (const [step, place] of [
        ["clicked", measured[`${where}:clicked`]],
        ["direct", typed],
      ]) {
        for (const apart of placesApart(place, alone)) {
          failures.push(`${where}:${step}:${apart}`);
        }
      }
    } finally {
      await own.close();
    }
  }
  return { failures, measured };

  function judgeAlone(where, step, place, width) {
    if (place.modalPage > 0)
      failures.push(`${where}:${step}:modal-page-${place.modalPage}`);
    if (place.focusVisible !== null)
      failures.push(`${where}:${step}:focus-ring-on-${place.focusVisible}`);
    if (place.collection) failures.push(`${where}:${step}:collection-drawn`);
    if (place.sidebar !== width >= FRAMED)
      failures.push(`${where}:${step}:sidebar-${place.sidebar}`);
    if (place.back === null) failures.push(`${where}:${step}:no-arrow`);
  }
}

async function pressEscape(page) {
  for (const type of ["keyDown", "keyUp"]) {
    await page.send("Input.dispatchKeyEvent", {
      type,
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
  }
}

/**
 * Run in the page: how far `scope`'s collection is scrolled, down its
 * column or, for the board, across its lanes, after scrolling it to `to`
 * when that is given; and whether it is the element marked earlier.
 */
function collectionScroll(scope, axis, to, mark) {
  const column = document.querySelector(scope);
  if (!column) return null;
  const property = axis === "x" ? "scrollLeft" : "scrollTop";
  const scroller =
    axis === "x"
      ? [column, ...column.querySelectorAll("*")].find(
          (element) =>
            element.scrollWidth > element.clientWidth + 1 &&
            /auto|scroll/.test(getComputedStyle(element).overflowX),
        )
      : column;
  if (!scroller) return { value: null, same: column.__smokeMark === true };
  if (to !== null) scroller[property] = to;
  if (mark) column.__smokeMark = true;
  return { value: scroller[property], same: column.__smokeMark === true };
}

/**
 * Design test 2 (T-965): a card alone closes back to its collection by its
 * arrow and by Back, the collection the same element and scrolled where it
 * was: the list and the inbox at 1152 down their column, the board at 1600
 * across its lanes. Escape leaves the card where it is.
 */
async function checkClose(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const measured = {};
  for (const [width, kind, path, scope, axis, to] of [
    [1152, "list", "/projects/alpha", "[data-pane-collection]", "y", 300],
    [1152, "inbox", "/", "[data-pane-collection]", "y", 300],
    [
      1600,
      "board",
      "/projects/alpha/board",
      '[data-pane-collection="board"]',
      "x",
      200,
    ],
  ]) {
    const where = `${width}:${kind}`;
    const page = await openPage(context, fixture, width, path, { scripts });
    try {
      await collectionReady(page, scope);
      const before = await evaluate(
        page,
        collectionScroll,
        scope,
        axis,
        to,
        true,
      );
      if (before?.value == null || before.value < to) {
        return {
          failures: [`${where}:scrolled-only-${before?.value}`],
          coverage: true,
        };
      }
      await sleep(300);
      for (const way of ["arrow", "back", "escape"]) {
        const key = `${where}:${way}`;
        const row = await evaluate(page, visibleRow, scope, 1);
        if (!row) return { failures: [`${key}:no-row`], coverage: true };
        await click(page, row);
        await cardReady(page, `${key}: the card page`);
        // A click while a transition plays lands on its picture, not on
        // the page under it.
        await transitionsOver(page);
        await sleep(600);
        const opened = await evaluate(page, shape);
        if (!opened.page) {
          failures.push(`${key}:not-alone`);
          break;
        }
        if (way === "escape") {
          const at = await evaluate(page, () => location.href);
          await pressEscape(page);
          await sleep(300);
          const after = await evaluate(page, () => location.href);
          measured[key] = { at, after };
          if (after !== at) failures.push(`${key}:moved-to-${after}`);
          break;
        }
        if (way === "arrow") {
          const center = await until(page, "the arrow back", linkInView, BACK);
          await click(page, center);
        } else await evaluate(page, () => history.back());
        await until(
          page,
          `${key}: the collection again`,
          (p) => location.pathname === p,
          path,
        );
        await transitionsOver(page);
        await sleep(600);
        const back = await evaluate(
          page,
          collectionScroll,
          scope,
          axis,
          null,
          false,
        );
        measured[key] = { before: before.value, back };
        if (!back?.same) failures.push(`${key}:collection-remounted`);
        if (
          back?.value == null ||
          Math.abs(back.value - before.value) > TOLERANCE
        )
          failures.push(`${key}:scrolled-${before.value}-to-${back?.value}`);
      }
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

/**
 * Run in the page: the cards in sight of the board's fullest column, each
 * with its top, and how far below the start of what the column scrolls its
 * first card stands, where that one is drawn.
 */
function boardCards(selector) {
  const columns = [...document.querySelectorAll(selector)];
  const column = columns.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
  if (!column || column.clientHeight === 0) return null;
  const box = column.getBoundingClientRect();
  const cards = [...column.querySelectorAll("[data-return-id]")].map((card) => {
    const { top, bottom } = card.getBoundingClientRect();
    return {
      id: card.dataset.returnId,
      index: card.dataset.index,
      top,
      bottom,
    };
  });
  const first = cards.find(({ index }) => index === "0");
  return {
    seen: cards
      .filter(({ top, bottom }) => bottom > box.top && top < box.bottom)
      .map(({ id, top }) => [id, Math.round(top * 10) / 10]),
    start: first ? Math.round(first.top - box.top + column.scrollTop) : null,
    scrolled: column.scrollTop,
  };
}

/** Run in the page: count the frames drawn with a column that holds no card. */
function watchEmptyColumns(selector) {
  window.__columns = { drawn: 0, empty: 0 };
  const { port1, port2 } = new MessageChannel();
  // Read once the frame is painted: what a frame's own callbacks still put in
  // place is not something the reader saw missing.
  port1.onmessage = () => {
    const full = [...document.querySelectorAll(selector)].filter(
      (column) => column.clientHeight > 0 && column.scrollHeight > 200,
    );
    const tall = full.filter((c) => c.scrollHeight > c.clientHeight);
    if (tall.length > 0) {
      window.__columns.drawn += 1;
      if (tall.some((c) => c.querySelector("[data-return-id]") === null)) {
        window.__columns.empty += 1;
      }
    }
    requestAnimationFrame(() => port2.postMessage(0));
  };
  requestAnimationFrame(() => port2.postMessage(0));
}

/**
 * The board under a card in its place is mounted and not drawn, and measures
 * 0 there (T-1152): its cards come back drawn, on the first frame, and where
 * they were, whether they were there before the card or were first mounted
 * under it, as after a reload on the card.
 */
async function checkBoardCards(context, fixture, { rewrites = [] } = {}) {
  const width = 1600;
  const path = "/projects/alpha/board";
  const column = "[data-pane-collection=board] ul.todou-board-cards";
  const failures = [];
  const measured = {};
  const page = await openPage(context, fixture, width, path, { rewrites });
  const coverage = (what) => ({ failures: [what], coverage: true, measured });
  try {
    await collectionReady(page);
    await sleep(400);
    await evaluate(
      page,
      (selector) => {
        const columns = [...document.querySelectorAll(selector)];
        columns.sort((a, b) => b.scrollHeight - a.scrollHeight)[0].scrollTop =
          300;
      },
      column,
    );
    await sleep(500);
    const before = await evaluate(page, boardCards, column);
    measured.before = before;
    if (before.scrolled < 300) return coverage("too-short-to-scroll");
    // Scrolled this little, the first card is still drawn above the edge.
    if (before.start === null) return coverage("no-first-card");
    for (const way of ["arrow", "reload"]) {
      const row = await evaluate(
        page,
        visibleRow,
        '[data-pane-collection="board"]',
        1,
      );
      if (!row) return coverage(`${way}:no-row`);
      await click(page, row);
      await cardReady(page, `${way}: the card page`);
      await transitionsOver(page);
      await sleep(600);
      if (way === "reload") {
        await reload(page);
        await cardReady(page, `${way}: the card page again`);
        await sleep(600);
      }
      if ((await evaluate(page, boardCards, column)) !== null) {
        return coverage(`${way}:board-drawn-under-the-card`);
      }
      await evaluate(page, watchEmptyColumns, column);
      if (way === "arrow") {
        const center = await until(page, "the arrow back", linkInView, BACK);
        await click(page, center);
      } else await evaluate(page, () => history.back());
      await until(
        page,
        `${way}: the board again`,
        (p) => location.pathname === p,
        path,
      );
      await transitionsOver(page);
      await sleep(800);
      const after = await evaluate(page, boardCards, column);
      const frames = await evaluate(page, () => window.__columns);
      measured[way] = { after, frames };
      if (frames.drawn === 0) return coverage(`${way}:no-frame-seen`);
      if (frames.empty > 0)
        failures.push(`${way}:empty-${frames.empty}-frames`);
      const at = new Map(after?.seen);
      const moved = before.seen.filter(
        ([id, y]) => !(Math.abs(at.get(id) - y) <= TOLERANCE),
      );
      if (moved.length > 0) {
        const [id, y] = moved[0];
        failures.push(
          `${way}:${moved.length}-moved-${id}-${y}-to-${at.get(id)}`,
        );
      }
      if (after?.start !== before.start) {
        failures.push(`${way}:starts-at-${after?.start}-not-${before.start}`);
      }
    }
  } finally {
    await page.close();
  }
  return { failures, measured };
}

/**
 * Run in the page: the page a card alone slides in on, once it has landed
 * (T-965): its width against the page's layout width, its foot against the
 * window's, and how opaque its ground is.
 */
function slidPage() {
  const layer = document.querySelector('[data-vt="card"]');
  if (!layer) return null;
  const box = layer.getBoundingClientRect();
  const background = getComputedStyle(layer).backgroundColor;
  // Painted, so any colour syntax the computed value comes in reads alike.
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const paint = canvas.getContext("2d");
  paint.fillStyle = background;
  paint.fillRect(0, 0, 1, 1);
  return {
    element: layer.localName,
    width: box.width,
    layout: Number.parseFloat(getComputedStyle(document.documentElement).width),
    bottom: box.bottom,
    foot: innerHeight,
    background,
    alpha: paint.getImageData(0, 0, 1, 1).data[3] / 255,
  };
}

/**
 * Design test 3 (T-965): a card alone slides in over the collection and back
 * out, the same way at every width: at 900 and 1440 from the list, at 1800
 * from the board. Each transition is read as it becomes ready: the card's
 * group stacked over the collection's and the sidebar's and under the
 * header's, the collection and the sidebar left standing under it as it
 * slides in, and the card's page wearing a shadow while it moves. Landed,
 * that page is the layout's width, less the sidebar's where that stays, down
 * to the window's foot at least, and opaque. Frames at 0, 100 and 200ms of each move are kept beside the
 * report. Asked for less motion, the card fades in and out, and nothing
 * moves.
 */
async function checkSlide(
  context,
  fixture,
  { scripts = [], artifactDir } = {},
) {
  const failures = [];
  const frames = [];
  const read = {};
  const z = (group) =>
    group.zIndex === "auto" ? 0 : Number.parseInt(group.zIndex, 10);
  for (const [width, kind, path, scope] of [
    [900, "list", "/projects/alpha", "main"],
    [1440, "list", "/projects/alpha", "[data-pane-collection]"],
    [1800, "board", "/projects/alpha/board", '[data-pane-collection="board"]'],
  ]) {
    const where = `${width}:${kind}`;
    const page = await openPage(context, fixture, width, path, {
      scripts: [READ_AT_READY, ...scripts],
    });
    try {
      await collectionReady(page, scope);
      const row = await evaluate(page, visibleRow, scope, 1);
      if (!row) return { failures: [`${where}:no-row`], coverage: true };
      await page.send("Animation.enable");
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
      await click(page, row);
      frames.push(
        ...(await transitionFrames(
          page,
          `slide-${width}-open`,
          1,
          artifactDir,
        )),
      );
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await cardReady(page);
      await transitionsOver(page);
      await sleep(600);
      const landed = await evaluate(page, slidPage);
      read[`${where}:landed`] = landed;
      if (landed === null) failures.push(`${where}:no-card-group`);
      else {
        const room = landed.layout - (width >= FRAMED ? SIDEBAR : 0);
        if (Math.abs(landed.width - room) > TOLERANCE)
          failures.push(`${where}:page-${landed.width}-not-${room}`);
        if (landed.bottom < landed.foot - TOLERANCE)
          failures.push(
            `${where}:page-ends-${landed.bottom}-not-${landed.foot}`,
          );
        if (landed.alpha !== 1)
          failures.push(`${where}:page-ground-${landed.background}`);
      }
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
      const center = await until(page, "the arrow back", linkInView, BACK);
      await click(page, center);
      frames.push(
        ...(await transitionFrames(
          page,
          `slide-${width}-close`,
          2,
          artifactDir,
        )),
      );
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await until(
        page,
        "the collection again",
        (p) => location.pathname === p,
        path,
      );
      await transitionsOver(page);
      const starts = await transitionsOf(page);
      for (const [move, type, image] of [
        ["open", "card-slide-in", "new"],
        ["close", "card-slide-out", "old"],
      ]) {
        const key = `${where}:${move}`;
        const start = starts.find((each) => each.types.includes(type));
        if (!start) {
          failures.push(`${key}:no-${type}`);
          continue;
        }
        if (start.played !== true) {
          failures.push(`${key}:played-${start.played}`);
          continue;
        }
        if (!start.atReady) {
          return { failures: [`${key}:not-read`], coverage: true, starts };
        }
        const { groups, stays, shadow, animations } = start.atReady;
        read[key] = { groups, stays, shadow, animations };
        const present = (name) => groups[name].width !== "auto";
        const card = z(groups["todou-card"]);
        if (card !== 1) failures.push(`${key}:card-z-${card}`);
        for (const name of ["todou-collection", "todou-sidebar"]) {
          if (present(name) && !(card > z(groups[name])))
            failures.push(`${key}:card-under-${name}`);
        }
        if (!(z(groups["todou-header"]) > card))
          failures.push(`${key}:card-over-header`);
        if (shadow[image] === "none") failures.push(`${key}:no-shadow`);
        if (move === "open" && width >= 1024) {
          // The pane's columns are in the old screen only: what the card
          // slides over.
          for (const [group, name] of [
            ["todou-collection", "collection"],
            ["todou-sidebar", "sidebar"],
          ]) {
            if (!present(group)) {
              return {
                failures: [`${key}:no-${name}-group`],
                coverage: true,
                read,
              };
            }
            if (stays[name] === "none") failures.push(`${key}:${name}-dropped`);
          }
        }
      }
    } finally {
      await page.close();
    }
  }
  const reduced = await openPage(context, fixture, 1440, "/projects/alpha", {
    scripts: [READ_AT_READY, ...scripts],
    reduced: true,
  });
  try {
    await collectionReady(reduced);
    const row = await evaluate(
      reduced,
      visibleRow,
      "[data-pane-collection]",
      1,
    );
    if (!row) return { failures: ["reduced:no-row"], coverage: true };
    await click(reduced, row);
    await cardReady(reduced);
    await transitionsOver(reduced);
    await sleep(400);
    const center = await until(reduced, "the arrow back", linkInView, BACK);
    await click(reduced, center);
    await until(
      reduced,
      "the list again",
      () => location.pathname === "/projects/alpha",
    );
    await transitionsOver(reduced);
    const seen = await evaluate(reduced, () => ({
      moves: [...window.__vtMoves],
      starts: window.__vtStarts,
    }));
    read.reduced = { moves: seen.moves };
    for (const [move, type, pseudo, fade] of [
      [
        "open",
        "card-slide-in",
        "::view-transition-new(todou-card)",
        "card-fade-in",
      ],
      [
        "close",
        "card-slide-out",
        "::view-transition-old(todou-card)",
        "card-fade-out",
      ],
    ]) {
      const start = seen.starts.find((each) => each.types.includes(type));
      if (!start?.atReady) {
        return { failures: [`reduced:${move}:not-read`], coverage: true, read };
      }
      const names = start.atReady.animations
        .filter((each) => each.pseudo === pseudo)
        .map((each) => each.name);
      read[`reduced:${move}`] = names;
      if (names.join() !== fade)
        failures.push(`reduced:${move}:card-animates-${names.join("+")}`);
    }
    for (const name of seen.moves) failures.push(`reduced-moves:${name}`);
  } finally {
    await reduced.close();
  }
  return { failures, frames, read };
}

/**
 * Design test 4 (T-965): a link in a card's description to another
 * project's card keeps `from`, and the collection follows the card. At 1600
 * beside alpha's list, beacon's card opens beside beacon's list, with no
 * transition, its ✕ to beacon's list; Back is alpha's card beside alpha's
 * list again, scrolled where it was. At 1440, alone, beacon's card takes the
 * page, its arrow to beacon's list. Pictures at 1600 before the click, after
 * it and after Back are kept beside the report.
 */
async function checkCrossProject(context, fixture, { artifactDir } = {}) {
  const failures = [];
  const seen = {};
  const { crossCard } = fixture;
  const { target } = crossCard;
  const home = `/projects/${crossCard.slug}/issues/${crossCard.number}`;
  const away = `/projects/${target.slug}/issues/${target.number}`;
  const link = `main a[href="${away}"]`;
  const drawn = () => ({
    path: location.pathname + location.search,
    rows: [
      ...document.querySelectorAll(
        '[data-pane-collection] [data-return-id] a[href*="/issues/"]',
      ),
    ].map((a) => a.getAttribute("href")),
  });
  const outside = (rows, slug) =>
    rows.length === 0
      ? ["none"]
      : rows.filter((href) => !href.startsWith(`/projects/${slug}/`));
  const page = await openPage(context, fixture, 1600, `${home}?from=list`);
  try {
    await cardReady(page);
    await collectionReady(page);
    const before = await evaluate(
      page,
      collectionScroll,
      "[data-pane-collection]",
      "y",
      200,
      false,
    );
    if (before?.value == null || before.value < 200) {
      return {
        failures: [`1600:scrolled-only-${before?.value}`],
        coverage: true,
      };
    }
    await sleep(400);
    seen.before = {
      scroll: before.value,
      file: await keepShot(page, artifactDir, "cross-project-1600-before"),
    };
    const started = (await transitionsOf(page)).length;
    await clickSelector(page, link);
    await until(
      page,
      "the other project's card",
      (p) => location.pathname === p,
      away,
    );
    await cardReady(page);
    await collectionReady(page);
    await sleep(600);
    const after = {
      ...(await evaluate(page, drawn)),
      close: await evaluate(
        page,
        (close) => document.querySelector(close)?.getAttribute("href") ?? null,
        CLOSE,
      ),
    };
    seen.after = {
      ...after,
      file: await keepShot(page, artifactDir, "cross-project-1600-after"),
    };
    if (after.path !== `${away}?from=list`)
      failures.push(`1600:opened-${after.path}`);
    const strangers = outside(after.rows, target.slug);
    if (strangers.length > 0) failures.push(`1600:rows-${strangers[0]}`);
    if (after.close !== `/projects/${target.slug}`)
      failures.push(`1600:close-to-${after.close}`);
    const moves = (await transitionsOf(page)).slice(started);
    if (moves.length > 0)
      failures.push(`1600:transitions-${moves.map((m) => m.types.join("+"))}`);
    await evaluate(page, () => history.back());
    await until(
      page,
      "the first card again",
      (p) => location.pathname === p,
      home,
    );
    await cardReady(page);
    await collectionReady(page);
    await sleep(800);
    const back = await evaluate(page, drawn);
    const scroll = await evaluate(
      page,
      collectionScroll,
      "[data-pane-collection]",
      "y",
      null,
      false,
    );
    seen.back = {
      ...back,
      scroll: scroll?.value ?? null,
      file: await keepShot(page, artifactDir, "cross-project-1600-back"),
    };
    if (back.path !== `${home}?from=list`)
      failures.push(`1600:back-to-${back.path}`);
    const others = outside(back.rows, crossCard.slug);
    if (others.length > 0) failures.push(`1600:back-rows-${others[0]}`);
    if (
      scroll?.value == null ||
      Math.abs(scroll.value - before.value) > TOLERANCE
    )
      failures.push(`1600:back-scrolled-${before.value}-to-${scroll?.value}`);
  } finally {
    await page.close();
  }
  const alone = await openPage(context, fixture, 1440, `${home}?from=list`);
  try {
    await cardReady(alone);
    await sleep(600);
    await clickSelector(alone, link);
    await until(
      alone,
      "the other project's card",
      (p) => location.pathname === p,
      away,
    );
    const place = await settledPlace(alone);
    const shown = await evaluate(alone, shape);
    seen.alone = { ...shown, back: place.backHref };
    if (shown.path !== `${away}?from=list`)
      failures.push(`1440:opened-${shown.path}`);
    if (!shown.page) failures.push("1440:not-alone");
    if (place.backHref !== `/projects/${target.slug}`)
      failures.push(`1440:back-to-${place.backHref}`);
  } finally {
    await alone.close();
  }
  return { failures, seen };
}

/** `until` for `ms` only, and null rather than a throw once it is up. */
async function soon(page, ms, fn, ...args) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const last = await evaluate(page, fn, ...args);
      if (last) return last;
    } catch {
      // A page between documents answers nothing; ask again.
    }
    await sleep(100);
  }
  return null;
}

const cardPath = ({ slug, number }) => `/projects/${slug}/issues/${number}`;

/**
 * The first row of `scope` whose title links one of alpha's cards other than
 * `avoid`'s, its link 80px clear of both edges of what is on screen of the
 * column (the list's toolbar and group header pin over its top), and the
 * point a click on that link lands on.
 */
function laterRow(scope, avoid) {
  const column = document.querySelector(scope);
  const box = column.getBoundingClientRect();
  const top = Math.max(box.top, 0) + 80;
  const bottom = Math.min(box.bottom, innerHeight) - 80;
  for (const row of column.querySelectorAll("[data-return-id]")) {
    const link = [...row.querySelectorAll("a")].find((a) =>
      /^\/projects\/alpha\/issues\/\d+$/.test(a.getAttribute("href") ?? ""),
    );
    if (!link || avoid.includes(link.getAttribute("href"))) continue;
    const r = link.getBoundingClientRect();
    if (r.top < top || r.bottom > bottom) continue;
    const x = r.left + Math.min(r.width / 2, 40);
    const y = r.top + r.height / 2;
    if (document.elementFromPoint(x, y)?.closest("a") !== link) continue;
    return {
      id: row.dataset.returnId,
      href: link.getAttribute("href"),
      x,
      y,
    };
  }
  return null;
}

/** Run in the page: the first comment standing 160px or lower on screen. */
function commentLeft() {
  for (const el of document.querySelectorAll('main [id^="comment-"]')) {
    const top = el.getBoundingClientRect().top;
    if (top >= 160) {
      return { id: el.id, top: Math.round(top * 10) / 10, y: scrollY };
    }
  }
  return null;
}

/** Run in the page: where comment `id` stands, and the window. */
function commentAt(id) {
  const el = document.getElementById(id);
  return {
    top: el ? Math.round(el.getBoundingClientRect().top * 10) / 10 : null,
    y: scrollY,
    end: document.documentElement.scrollHeight - innerHeight,
  };
}

/** Where the window stands at 300ms, 1000ms and 2500ms after now. */
async function afterReturn(page, id) {
  const readings = {};
  let waited = 0;
  for (const ms of [300, 1000, 2500]) {
    await sleep(ms - waited);
    waited = ms;
    readings[ms] = await evaluate(page, commentAt, id);
  }
  return readings;
}

/** Each reading of the comment left on screen within a pixel of its place. */
function placeKept(key, left, readings) {
  const failures = [];
  for (const [ms, now] of Object.entries(readings)) {
    if (now.top === null) failures.push(`${key}:${ms}ms:${left.id}-undrawn`);
    else if (Math.abs(now.top - left.top) > TOLERANCE) {
      failures.push(`${key}:${ms}ms:${left.id}-at-${now.top}-not-${left.top}`);
    }
  }
  return failures;
}

/**
 * Back to a card puts it where the reader left it (T-1005). The card lands at
 * its end, and a wheel takes it up to about 600px down its page, where the
 * place left is the first comment standing 160px or lower, as T-1005 was
 * reported against.
 */
async function readUp(page) {
  await sleep(2500);
  const y = await evaluate(page, () => scrollY);
  await wheel(page, 600 - y);
  await sleep(500);
  await scrollAtRest(page);
  return evaluate(page, commentLeft);
}

/** Leave by a link to a user page in sight, as a reader's click does. */
async function leaveForUser(page) {
  const link = await until(
    page,
    "a link to a user page",
    linkInView,
    'main a[href^="/users/"]',
  );
  await click(page, link);
  await until(page, "the user page", () =>
    location.pathname.startsWith("/users/"),
  );
}

/** Back to card A, and the card in <main>. */
async function backTo(page, path, step = "back") {
  await evaluate(page, (go) => history[go](), step);
  await until(page, "the card again", (p) => location.pathname === p, path);
  await cardReady(page, "the card again");
}

/**
 * Back to a card, from a user page its link went to or from another card
 * picked beside the list, and a reload, put the comment that was first on
 * screen under the title back where it was, then and once the card has filled
 * in above it (T-1005); a card left at its end comes back to its end, with
 * what was said meanwhile.
 */
async function checkCardPlace(context, fixture, { rewrites = [] } = {}) {
  const failures = [];
  const measured = {};
  const a = cardPath(fixture.deepCard);
  const scope = "[data-pane-collection]";
  const ownRow = `${scope} [data-return-id] a[href="${a}"]`;
  const open = async (beside) => {
    const page = await openPage(
      context,
      fixture,
      1800,
      beside ? "/projects/alpha" : a,
      { rewrites },
    );
    if (beside) {
      await collectionReady(page);
      await clickSelector(page, ownRow);
      await until(page, "A's card", (p) => location.pathname === p, a);
    }
    await cardReady(page, "A's card");
    return page;
  };
  const coverage = (failure) => ({
    failures: [failure],
    coverage: true,
    measured,
  });

  for (const [key, beside] of [
    ["beside", true],
    ["alone", false],
  ]) {
    const page = await open(beside);
    try {
      const left = await readUp(page);
      if (left === null) return coverage(`${key}:no-comment-on-screen`);
      await leaveForUser(page);
      await sleep(1500);
      await backTo(page, a);
      const readings = await afterReturn(page, left.id);
      measured[key] = { left, readings };
      failures.push(...placeKept(key, left, readings));
    } finally {
      await page.close();
    }
  }

  let read = null;
  const page = await open(true);
  try {
    const left = await readUp(page);
    if (left === null) return coverage("card-to-card:no-comment-on-screen");
    const b = await evaluate(page, laterRow, scope, [
      a,
      cardPath(fixture.questionCard),
    ]);
    if (!b) return coverage("card-to-card:no-row");
    await click(page, b);
    read = b.href;
    await until(page, "B's card", (p) => location.pathname === p, b.href);
    await cardReady(page, "B's card");
    await sleep(1500);
    await backTo(page, a);
    const readings = await afterReturn(page, left.id);
    measured["card-to-card"] = { b: b.href, left, readings };
    failures.push(...placeKept("card-to-card", left, readings));

    // Read on from the place put back: the entry follows the reader again.
    await wheel(page, 200);
    await sleep(500);
    await scrollAtRest(page);
    const on = await evaluate(page, commentLeft);
    if (on === null) return coverage("read-on:no-comment-on-screen");
    await backTo(page, b.href, "forward");
    await sleep(1500);
    await backTo(page, a);
    const again = await afterReturn(page, on.id);
    measured["read-on"] = { left: on, readings: again };
    failures.push(...placeKept("read-on", on, again));
  } finally {
    await page.close();
    // Reading B took it out of the inbox; the agent's comment puts it back
    // for the checks after this one, as `cardHistoryRound` does.
    if (read !== null) await fixture.agentComment(read);
  }

  // Left at its end, with a comment arriving while the reader is away: read
  // again once the card is back, and, with the user page reloaded before
  // Back, in the card's first read. Only then is the end below what the
  // place's unit puts on screen when it is first put back.
  for (const [key, fresh] of [
    ["end", false],
    ["end-fresh", true],
  ]) {
    const end = await open(false);
    try {
      await sleep(2500);
      const landed = await evaluate(end, commentAt, "");
      await leaveForUser(end);
      const added = await fixture.agentComment(a);
      await sleep(1500);
      if (fresh) await reload(end);
      await backTo(end, a);
      const ready = Date.now();
      const drawn = await soon(
        end,
        10_000,
        (id) => document.getElementById(id) !== null,
        `comment-${added.id}`,
      );
      if (!drawn) return coverage(`${key}:new-comment-undrawn`);
      await sleep(Math.max(0, 2500 - (Date.now() - ready)));
      const back = await evaluate(end, commentAt, `comment-${added.id}`);
      measured[key] = { landed, back };
      if (Math.abs(back.end - back.y) > TOLERANCE) {
        failures.push(`${key}:at-${back.y}-not-${back.end}`);
      }
    } finally {
      await end.close();
    }
  }

  const reloaded = await open(false);
  try {
    const left = await readUp(reloaded);
    if (left === null) return coverage("reload:no-comment-on-screen");
    await reload(reloaded);
    await cardReady(reloaded, "A's card reloaded");
    const readings = await afterReturn(reloaded, left.id);
    measured.reload = { left, readings };
    failures.push(...placeKept("reload", left, readings));
  } finally {
    await reloaded.close();
  }
  return { failures, measured };
}

/**
 * A page that is neither a collection nor a card is put back by the shell
 * (T-1139). The spec is one that is loaded and read before it is drawn: the
 * browser has scrolled by then, and the router puts the window at the top
 * after it. The spec also opens beside a collection, and does not draw the
 * shell round itself anew, which put the collection back at its top.
 */
async function checkPagePlace(context, fixture, { rewrites = [] } = {}) {
  const failures = [];
  const measured = {};
  const { slug, number } = fixture.specCard;
  const spec = `/projects/${slug}/issues/${number}/spec?v=1&file=design.md`;
  const elsewhere = `/projects/${slug}/board`;
  for (const width of [1600, 800]) {
    const page = await openPage(context, fixture, width, spec, { rewrites });
    try {
      await specReady(page);
      await until(page, "the spec scrolled 400px", () => {
        window.scrollTo(0, 400);
        return window.scrollY >= 400;
      });
      await sleep(600);
      const left = await evaluate(page, () => window.scrollY);
      const link = await until(
        page,
        "a link of the header",
        linkInView,
        `header a[href="${elsewhere}"]`,
      );
      await click(page, link);
      await until(
        page,
        "the other page",
        (p) => location.pathname === p,
        elsewhere,
      );
      await sleep(800);
      await evaluate(page, () => history.back());
      await specReady(page);
      await sleep(1000);
      const back = await evaluate(page, () => window.scrollY);
      await reload(page);
      await specReady(page);
      await sleep(1000);
      const reloaded = await evaluate(page, () => window.scrollY);
      measured[width] = { left, back, reloaded };
      if (Math.abs(back - left) > TOLERANCE) {
        failures.push(`${width}:back-at-${back}-not-${left}`);
      }
      if (Math.abs(reloaded - left) > TOLERANCE) {
        failures.push(`${width}:reloaded-at-${reloaded}-not-${left}`);
      }
    } finally {
      await page.close();
    }
  }
  const page = await openPage(context, fixture, 1600, "/", { rewrites });
  try {
    const scope = "[data-pane-collection]";
    await openSpecCardBesideInbox(page, fixture);
    const before = await evaluate(
      page,
      collectionScroll,
      scope,
      "y",
      200,
      true,
    );
    if (before?.value !== 200) {
      return {
        failures: [`beside:scrolled-only-${before?.value}`],
        coverage: true,
        measured,
      };
    }
    await clickSelector(page, `main a[href*="/issues/${number}/spec"]`);
    await specReady(page);
    await sleep(800);
    const after = await evaluate(
      page,
      collectionScroll,
      scope,
      "y",
      null,
      false,
    );
    measured.beside = after;
    if (!after?.same) failures.push("beside:collection-remounted");
    if (after?.value !== before.value) {
      failures.push(`beside:scrolled-200-to-${after?.value}`);
    }
  } finally {
    await page.close();
  }
  return { failures, measured };
}

/**
 * Back and Forward between cards picked beside a collection (T-995): each row
 * picked adds an entry, and Back is the card before, beside the same
 * collection element, put back where it was when the next card was picked.
 * In a real browser because that place travels in the entry's `state` and
 * comes back on Back, which happy-dom's history cannot show. Where the card
 * itself stands in the window is T-1005's, not judged here.
 *
 * The place is judged by a row and not by the scroll offset: a card read
 * leaves the inbox, and with its row gone from above the others the same place
 * is a smaller offset (T-1153).
 */
async function checkCardHistory(
  context,
  fixture,
  { scripts = [], artifactDir } = {},
) {
  const failures = [];
  const measured = {};
  for (const width of [1800, 1600]) {
    for (const [kind, path] of [
      ["inbox", "/"],
      ["list", "/projects/alpha"],
    ]) {
      const where = `${width}:${kind}`;
      const shots = artifactDir && width === 1800 && kind === "inbox";
      const round = await cardHistoryRound(context, fixture, width, kind, {
        path,
        scripts,
        artifactDir: shots ? artifactDir : undefined,
      });
      measured[where] = round.measured;
      if (round.coverage) {
        return {
          failures: [`${where}:${round.coverage}`],
          coverage: true,
          measured,
        };
      }
      failures.push(...round.failures.map((failure) => `${where}:${failure}`));
    }
  }
  return { failures, measured };
}

/**
 * One round of `checkCardHistory`: A, the card with the long timeline, which
 * stays in the inbox once read for its spec, then B, picked from what is on
 * screen of the collection, since the inbox draws only each project's latest.
 */
async function cardHistoryRound(
  context,
  fixture,
  width,
  kind,
  { path, scripts, artifactDir },
) {
  const scope = "[data-pane-collection]";
  const a = cardPath(fixture.deepCard);
  const opened = withFrom(a, kind);
  const ownRow = `${scope} [data-return-id] a[href="${a}"]`;
  const failures = [];
  const measured = {};
  const address = () => location.pathname + location.search;
  let read = null;
  const page = await openPage(context, fixture, width, path, { scripts });
  try {
    await collectionReady(page);
    await evaluate(page, collectionScroll, scope, "y", null, true);
    measured.length = await evaluate(page, () => history.length);

    await clickSelector(page, ownRow);
    await until(page, "A's card", (p) => location.pathname === p, a);
    await cardReady(page, "A's card");
    await evaluate(page, collectionScroll, scope, "y", 400, false);
    await sleep(600);
    const left = await evaluate(
      page,
      collectionScroll,
      scope,
      "y",
      null,
      false,
    );
    measured.left = left?.value ?? null;
    if (left?.value == null || left.value < 250) {
      return { coverage: `scrolled-only-${left?.value}`, measured };
    }
    const b = await evaluate(page, laterRow, scope, [
      a,
      cardPath(fixture.questionCard),
    ]);
    if (!b) return { coverage: "no-row", measured };
    measured.b = b.href;
    const stood = await evaluate(page, rowOnTop, scope, b.id);
    if (!stood) return { coverage: "no-row-beside-b", measured };

    // B is in sight already: `clickSelector` would scroll it to the middle.
    const started = (await transitionsOf(page)).length;
    await click(page, b);
    read = b.href;
    await until(page, "B's card", (p) => location.pathname === p, b.href);
    await cardReady(page, "B's card");
    const bShot = await landedShot(
      page,
      artifactDir,
      `card-history-${width}-${kind}-b`,
    );
    const up = await evaluate(
      page,
      (selector, by) => {
        const column = document.querySelector(selector);
        column.scrollTop -= by;
        return column.scrollTop;
      },
      scope,
      250,
    );
    await sleep(600);
    measured.up = up;
    measured.lengthB = await evaluate(page, () => history.length);
    if (measured.lengthB !== measured.length + 2) {
      failures.push(`length-${measured.lengthB}`);
    }
    const moves = (await transitionsOf(page)).slice(started);
    if (moves.length > 0) {
      failures.push(`transitions-${moves.map((m) => m.types.join("+"))}`);
    }

    const backStarted = (await transitionsOf(page)).length;
    await evaluate(page, () => history.back());
    const landed = await soon(
      page,
      10_000,
      (want) => location.pathname + location.search === want,
      opened,
    );
    if (!landed) {
      failures.push(`back-to-${await evaluate(page, address)}`);
      return { failures, measured };
    }
    await cardReady(page, "A's card again");
    await collectionReady(page);
    await sleep(800);
    const back = await evaluate(
      page,
      collectionScroll,
      scope,
      "y",
      null,
      false,
    );
    measured.back = back?.value ?? null;
    if (!back?.same) failures.push("remounted");
    const backMoves = (await transitionsOf(page)).slice(backStarted);
    if (backMoves.length > 0) {
      failures.push(
        `back-transitions-${backMoves.map((m) => m.types.join("+"))}`,
      );
    }
    const stands = await evaluate(page, rowAt, stood.id, scope);
    measured.row = { id: stood.id, left: stood.top, back: stands?.top ?? null };
    if (!stands || Math.abs(stands.top - stood.top) > TOLERANCE) {
      failures.push(`row-${stood.id}-at-${stands?.top}-not-${stood.top}`);
    }
    const current = await evaluate(
      page,
      (selector) =>
        document.querySelector(selector)?.getAttribute("aria-current") ?? null,
      ownRow,
    );
    if (current !== "page") failures.push(`current-${current}`);
    const backShot = await keepShot(
      page,
      artifactDir,
      `card-history-${width}-${kind}-back`,
    );
    if (bShot) {
      // At the place put back, A's own row can be out of sight. The column
      // alone is scrolled: `scrollIntoView` would move the window too.
      await evaluate(
        page,
        (selector, link) => {
          const column = document.querySelector(selector);
          const row = document.querySelector(link);
          if (!column || !row) return;
          const box = column.getBoundingClientRect();
          column.scrollTop +=
            row.getBoundingClientRect().top - (box.top + box.height / 2);
        },
        scope,
        ownRow,
      );
      await sleep(300);
      const rowShot = await keepShot(
        page,
        artifactDir,
        `card-history-${width}-${kind}-back-row`,
      );
      measured.shots = [bShot, backShot, rowShot];
    }

    // Its own row again: the entry it is on, not one more of the same card.
    measured.index = await evaluate(page, () => history.state?.__TSR_index);
    await clickSelector(page, ownRow);
    await sleep(600);
    measured.indexAgain = await evaluate(
      page,
      () => history.state?.__TSR_index,
    );
    if (measured.indexAgain !== measured.index) {
      failures.push("same-page-pushed");
    }

    await evaluate(page, () => history.back());
    const home = await soon(page, 10_000, (p) => location.pathname === p, path);
    if (!home) {
      failures.push(`second-back-to-${await evaluate(page, address)}`);
    }
    return { failures, measured };
  } finally {
    await page.close();
    // Reading B took it out of the inbox; the agent's comment puts it back
    // for the checks after this one, as `pinnedRound` does.
    if (read !== null) await fixture.agentComment(read);
  }
}

/**
 * The row a card opens from in the inbox, and the row of the card closing
 * (T-936, T-994). The row is one whose card leaves the inbox once read, so
 * it is the row the inbox keeps while the card is open, and closing the card
 * lets it go; the row after it in its project takes its place. Opening keeps
 * the row where it was, and closing keeps the row after it where the row
 * was.
 *
 * Each width closes a card twice, once by each way home: the Inbox, at 1800
 * the left column's and at 1600, where the card has taken the column's room,
 * the header's; and the ✕. Both are a new entry (the ✕ since T-995), so only
 * the pane's pin keeps the place, and nothing of T-407's puts the inbox back.
 * Pictures at 1800, the card open and closed by the Inbox, are kept beside
 * the report.
 *
 * Each round puts Beacon's group at the top of the inbox first, so the row
 * has rows above it whose labels go up onto a line of their own in the
 * column beside a card, and come back down once it closes (T-1008).
 */
async function checkPinnedRow(
  context,
  fixture,
  { rewrites = [], artifactDir } = {},
) {
  const failures = [];
  const measured = {};
  const rounds = [
    [1800, "inbox", '[data-pane] nav[aria-label="Home"] a[href="/"]'],
    [1800, "close", CLOSE],
    [1600, "inbox", 'header a[href="/"][aria-label^="Inbox"]'],
    [1600, "close", CLOSE],
  ];
  for (const [width, way, home] of rounds) {
    const name = `${width}:${way}`;
    const shots = artifactDir && width === 1800 && way === "inbox";
    const round = await pinnedRound(context, fixture, width, home, {
      rewrites,
      artifactDir: shots ? artifactDir : undefined,
    });
    if (round.coverage) {
      return {
        failures: [`${name}:${round.coverage}`],
        coverage: true,
        measured,
      };
    }
    failures.push(...round.failures.map((failure) => `${name}:${failure}`));
    measured[name] = round.measured;
  }
  return { failures, measured };
}

/**
 * One card opened from the inbox at `width` and closed by `home`: what moved,
 * or `coverage` naming what the round could not reach. Beacon's group goes
 * to the top of the inbox first, so labelled rows stand above the row; left
 * where the checks before it leave it, the group is below, and a row above
 * that changes height when its labels move would never be in sight. With
 * Alpha's group after it, Alpha 5 and Alpha 6 first, the row picked is
 * Alpha 6 every round.
 */
async function pinnedRound(
  context,
  fixture,
  width,
  home,
  { rewrites, artifactDir },
) {
  await fixture.labelledFirst();
  // Read, these two are still in the inbox: a question, and a spec to review.
  const stays = [fixture.questionCard, fixture.specCard].map(
    ({ slug, number }) => `/projects/${slug}/issues/${number}`,
  );
  const scrolled = () =>
    document.querySelector("[data-pane-collection]").scrollTop;
  const topOf = (id) =>
    document
      .querySelector(`[data-pane-collection] [data-return-id="${id}"]`)
      ?.getBoundingClientRect().top ?? null;
  const failures = [];
  let read = null;
  const page = await openPage(context, fixture, width, "/", { rewrites });
  try {
    await collectionReady(page);
    const id = await evaluate(
      page,
      followedRow,
      "[data-pane-collection]",
      5,
      stays,
      TITLES[2],
    );
    if (!id) return { coverage: "no-row" };
    await sleep(300);
    const row = await until(page, "the row's link at its point", rowPoint, id);
    const scrollBefore = await evaluate(page, scrolled);
    const upBefore = await evaluate(page, labelsUp, row.id, false);
    await click(page, row);
    read = row.href;
    await cardReady(page);
    await sleep(500);
    const opened = await evaluate(page, topOf, row.id);
    const upOpened = await evaluate(page, labelsUp, row.id, true);
    const column = await evaluate(
      page,
      () =>
        document.querySelector("[data-pane-collection]").getBoundingClientRect()
          .width,
    );
    if (Math.abs(column - COLUMN) > TOLERANCE) {
      return { coverage: "column-not-narrowed" };
    }
    // Under 10px, the row after it lands where the row was whether or not
    // anything keeps it there.
    const scroll = (await evaluate(page, scrolled)) - scrollBefore;
    if (scroll < 10) return { coverage: `scrolled-only-${scroll}` };
    const wentUp = upOpened.filter((each) => !upBefore.includes(each));
    if (wentUp.length === 0) return { coverage: "no-labels-went-up" };
    if (opened === null || Math.abs(opened - row.top) > TOLERANCE) {
      failures.push(`open-moved-${Math.round(row.top)}-to-${opened}`);
    }
    // Drawn read: the inbox no longer has it, and it is the row kept.
    await until(
      page,
      "the open card's row drawn read",
      (id) => {
        const kept = document.querySelector(
          `[data-pane-collection] [data-return-id="${id}"]`,
        );
        return (
          kept !== null &&
          kept.querySelector('button[aria-label$="mark as read"]') === null
        );
      },
      row.id,
    );
    const next = await evaluate(
      page,
      (id) =>
        document.querySelector(
          `[data-pane-collection] [data-return-id="${id}"] + [data-return-id]`,
        )?.dataset.returnId ?? null,
      row.id,
    );
    if (next === null) return { coverage: "no-row-after" };
    const openShot = await keepShot(
      page,
      artifactDir,
      `pinned-row-${width}-open`,
    );
    const upBeforeClose = await evaluate(page, labelsUp, next, true);
    await clickSelector(page, home);
    await until(page, "home again", () => location.pathname === "/");
    await transitionsOver(page);
    await sleep(500);
    const closed = await evaluate(page, topOf, next);
    const upClosed = await evaluate(page, labelsUp, next, false);
    const cameDown = upBeforeClose.filter((each) => !upClosed.includes(each));
    if (cameDown.length === 0) return { coverage: "no-labels-came-down" };
    if ((await evaluate(page, topOf, row.id)) !== null) {
      failures.push("closed-row-kept");
    }
    if (closed === null || Math.abs(closed - opened) > TOLERANCE) {
      failures.push(`close-moved-${opened}-to-${closed}`);
    }
    const closedShot = await keepShot(
      page,
      artifactDir,
      `pinned-row-${width}-closed`,
    );
    return {
      failures,
      measured: {
        before: row.top,
        opened,
        scroll,
        next,
        closed,
        wentUp,
        cameDown,
        ...(openShot && { shots: [openShot, closedShot] }),
      },
    };
  } finally {
    await page.close();
    // Reading the card took it out of the inbox, and a whole --self-test
    // reads nearly every card the seed gives it: four rounds a run, three
    // runs with the faults, would leave the checks after them without
    // rows. The agent's comment puts it back, at the top of its project.
    if (read !== null) await fixture.agentComment(read);
  }
}

/**
 * A card closing whose row is out of the reader's sight (T-1150): it was
 * opened from another card, or the list was read on beside it. Every row
 * between that one and those in sight wraps again as the list gets its width
 * back, so keeping it in place would move what the reader is looking at.
 *
 * The second card is opened by a click made in the page on a row's link out
 * of sight, which the router follows as it follows a link in the first card.
 */
async function checkRowAway(context, fixture, { rewrites = [] } = {}) {
  const scope = "[data-pane-collection]";
  const home = "/projects/alpha";
  const failures = [];
  const measured = {};
  for (const width of [1800, 1600]) {
    const read = [];
    const page = await openPage(context, fixture, width, home, { rewrites });
    const coverage = (what) => ({
      failures: [`${width}:${what}`],
      coverage: true,
      measured,
    });
    const scrollTo = async (to) => {
      await evaluate(page, collectionScroll, scope, "y", to, false);
      await sleep(400);
    };
    /** A card's row, once its card is drawn: whether any of it is on screen. */
    const inSight = (href) => {
      const column = document.querySelector("[data-pane-collection]");
      const row = column
        .querySelector(`[data-return-id] a[href="${href}"]`)
        .closest("[data-return-id]");
      const box = row.getBoundingClientRect();
      const { top, bottom } = column.getBoundingClientRect();
      return box.bottom > top && box.top < bottom;
    };
    const closeCard = async () => {
      await clickSelector(page, CLOSE);
      await until(page, "the list", (p) => location.pathname === p, home);
      await transitionsOver(page);
      await sleep(500);
    };
    try {
      await collectionReady(page);
      await scrollTo(300);
      const before = await evaluate(page, rowOnTop, scope);
      const a = await evaluate(page, laterRow, scope, []);
      if (!before || !a) return coverage("no-row");
      const openA = async () => {
        const row = await evaluate(page, laterRow, scope, []);
        await click(page, row);
        await until(
          page,
          "the first card",
          (p) => location.pathname === p,
          row.href,
        );
        await cardReady(page);
        await transitionsOver(page);
        await sleep(500);
      };
      await openA();
      read.push(a.href);
      const gap = () => {
        const rows = document.querySelectorAll(
          "[data-pane-collection] [data-return-id]",
        );
        const last = rows[rows.length - 1].getBoundingClientRect();
        return last.top - rows[0].getBoundingClientRect().top;
      };
      const gapBeside = await evaluate(page, gap);
      const b = await evaluate(page, () => {
        const links = document.querySelectorAll(
          '[data-pane-collection] [data-return-id] a[href^="/projects/alpha/issues/"]',
        );
        const link = links[links.length - 1];
        link.click();
        return link.getAttribute("href");
      });
      await until(page, "the second card", (p) => location.pathname === p, b);
      await cardReady(page);
      read.push(b);
      await sleep(500);
      if (await evaluate(page, inSight, b)) return coverage("second-in-sight");
      await closeCard();
      const wrapped = gapBeside - (await evaluate(page, gap));
      if (wrapped < 10) return coverage(`wrapped-only-${wrapped}`);
      const after = await evaluate(page, rowAt, before.id, scope);
      if (Math.abs(after.top - before.top) > TOLERANCE) {
        failures.push(`${width}:second-${before.top}-to-${after.top}`);
      }

      // Read on until its row is out, and short of the list's end: closed,
      // the list is shorter, and would be held at the end of itself.
      await openA();
      await scrollTo(1100);
      if (await evaluate(page, inSight, a.href)) {
        return coverage("first-in-sight");
      }
      const left = await evaluate(page, rowOnTop, scope);
      await closeCard();
      const now = await evaluate(page, rowAt, left.id, scope);
      if (Math.abs(now.top - left.top) > TOLERANCE) {
        failures.push(`${width}:read-on-${left.top}-to-${now.top}`);
      }
      measured[width] = {
        wrapped,
        second: [before.top, after.top],
        readOn: [left.top, now.top],
      };
    } finally {
      await page.close();
      // Back in the inbox for the checks after this one, as `pinnedRound`
      // does.
      for (const href of read) await fixture.agentComment(href);
    }
  }
  return { failures, measured };
}

/**
 * The first row, from the `skip`th on, whose card is none of `stays`'s
 * addresses, which has a row after it in its own group, and which has a row
 * titled `wrap` somewhere above it, scrolled to the middle of the column.
 * That title is one line across the browsed collection and two in the
 * column beside a card, so opening the row's card scrolls the column. Read
 * from the whole column rather than what is on screen: the checks before
 * this one have read many of the inbox's cards, and what is left at its top
 * may have neither (T-994).
 */
function followedRow(scope, skip, stays, wrap) {
  const column = document.querySelector(scope);
  let wraps = false;
  for (const [index, row] of [
    ...column.querySelectorAll("[data-return-id]"),
  ].entries()) {
    const link = [...row.querySelectorAll("a")].find((a) =>
      /\/issues\/\d+$/.test(a.getAttribute("href") ?? ""),
    );
    if (!link) continue;
    const found =
      index >= skip &&
      wraps &&
      !stays.includes(link.getAttribute("href")) &&
      row.nextElementSibling?.matches("[data-return-id]");
    if (link.textContent.includes(wrap)) wraps = true;
    if (!found) continue;
    const box = column.getBoundingClientRect();
    column.scrollTop +=
      row.getBoundingClientRect().top - (box.top + box.height / 2);
    return row.dataset.returnId;
  }
  return null;
}

/**
 * The rows before the row `id` in the column whose labels are up on a line
 * of their own; with `inView`, only those that are at least partly in sight.
 * A row wholly above the column's top edge that changes height moves
 * nothing under it: Chromium's scroll anchoring makes up the difference, so
 * its labels moving or not proves nothing about the row kept in place.
 */
function labelsUp(id, inView) {
  const column = document.querySelector("[data-pane-collection]");
  const box = column.getBoundingClientRect();
  const rows = [...column.querySelectorAll("[data-return-id]")];
  const at = rows.findIndex((row) => row.dataset.returnId === id);
  return rows
    .slice(0, Math.max(at, 0))
    .filter((row) => {
      if (row.querySelector("[data-above]") === null) return false;
      if (!inView) return true;
      const r = row.getBoundingClientRect();
      return r.bottom > box.top && r.top < box.bottom;
    })
    .map((row) => row.dataset.returnId);
}

/**
 * Where a row of the collection stands, where to click it, and its card;
 * null until that point is the row's own link.
 */
function rowPoint(id) {
  const row = document.querySelector(
    `[data-pane-collection] [data-return-id="${id}"]`,
  );
  const link = [...(row?.querySelectorAll("a") ?? [])].find((a) =>
    /\/issues\/\d+$/.test(a.getAttribute("href") ?? ""),
  );
  if (!link) return null;
  const r = link.getBoundingClientRect();
  const x = r.left + Math.min(r.width / 2, 40);
  const y = r.top + r.height / 2;
  if (document.elementFromPoint(x, y)?.closest("a") !== link) return null;
  return {
    id,
    href: link.getAttribute("href"),
    top: row.getBoundingClientRect().top,
    x,
    y,
  };
}

/** `collectionShift` in `lib/layout.ts`: how far the collection slides. */
function collectionShift(width, tier) {
  const margin = Math.max(0, (width - SIDEBAR - CONTENT_MAX) / 2);
  return tier === "three" ? margin : tier === "two" ? SIDEBAR + margin : 0;
}

/** The horizontal part of a computed `transform`. */
function translateXOf(transform) {
  const matrix = /^matrix\(([^)]*)\)$/.exec(transform ?? "");
  return matrix ? Number.parseFloat(matrix[1].split(",")[4]) : 0;
}

const READ_AT_READY = "window.__readAtReady = true;";

/**
 * A tenth of the speed transitions are played at while they are pictured, so
 * a screenshot, which takes longer than a frame, still lands at the moment
 * it is named for.
 */
const SLOW = 10;

/**
 * Pictures of the `count`th transition the page starts at 0, 100 and 200ms
 * of its playing, played at a tenth of its speed, kept beside the report as
 * `<name>-<ms>ms.png`.
 */
async function transitionFrames(page, name, count, artifactDir) {
  await until(
    page,
    `the ${name} transition ready`,
    (n) =>
      window.__vtStarts.length >= n && window.__vtStarts[n - 1].played === true,
    count,
  );
  const frames = [];
  const started = Date.now();
  for (const at of [0, 100, 200]) {
    const wait = started + at * SLOW - Date.now();
    if (wait > 0) await sleep(wait);
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
    });
    const file = artifactDir
      ? resolve(artifactDir, `${name}-${at}ms.png`)
      : null;
    if (file) writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ name, at, taken: (Date.now() - started) / SLOW, file });
  }
  return frames;
}

/**
 * Motion C (T-962): opening a card from the list, the collection slides from
 * where its content stood centred to the column beside the sidebar, and the
 * card fades in a moment after; closing, the card fades out and the
 * collection slides back. At 1880 (three columns) and 1600 (two, where the
 * sidebar makes way too), with frames at 0, 100 and 200ms of each move kept
 * beside the report. Each transition is held at its first frame as it
 * becomes ready: the collection starts from the router's distance, the
 * card's animation changes only its opacity, and opening waits 50ms. Asked
 * for less motion, no animation in the transition moves anything.
 */
async function checkMotion(
  context,
  fixture,
  { artifactDir, rewrites = [] } = {},
) {
  const failures = [];
  const frames = [];
  const read = {};
  const shots = async (page, name, count) =>
    frames.push(
      ...(await transitionFrames(page, `motion-${name}`, count, artifactDir)),
    );
  for (const [width, tier] of [
    [1880, "three"],
    [1600, "two"],
  ]) {
    const page = await openPage(context, fixture, width, "/projects/alpha", {
      scripts: [READ_AT_READY],
      rewrites,
    });
    try {
      await collectionReady(page);
      const row = await evaluate(page, visibleRow, "[data-pane-collection]", 1);
      if (!row) return { failures: [`${width}:no-row`], coverage: true };
      await page.send("Animation.enable");
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
      await click(page, row);
      await shots(page, `${width}-open`, 1);
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await cardReady(page);
      await sleep(1000);
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
      const center = await evaluate(page, linkInView, CLOSE);
      if (!center) return { failures: [`${width}:no-close`], coverage: true };
      await click(page, center);
      await shots(page, `${width}-close`, 2);
      await page.send("Animation.setPlaybackRate", { playbackRate: 1 });
      await until(
        page,
        "the list again",
        () => location.pathname === "/projects/alpha",
      );
      await sleep(500);
      const starts = await transitionsOf(page);
      const shift = collectionShift(width, tier);
      if (shift < 10)
        return { failures: [`${width}:no-shift`], coverage: true };
      for (const [move, sign, card] of [
        ["open", 1, "::view-transition-new(todou-card)"],
        ["close", -1, "::view-transition-old(todou-card)"],
      ]) {
        const key = `${width}:${move}`;
        const start = starts.find((each) =>
          each.types.includes(`card-${move}-${tier}`),
        );
        if (!start?.atReady) {
          return { failures: [`${key}:not-read`], coverage: true, starts };
        }
        read[key] = start.atReady;
        const from = translateXOf(start.atReady.collection);
        if (Math.abs(from - sign * shift) > TOLERANCE) {
          failures.push(`${key}:collection-from-${from}-not-${sign * shift}`);
        }
        const cards = start.atReady.animations.filter(
          (each) => each.pseudo === card,
        );
        if (cards.length !== 1) {
          failures.push(`${key}:card-animations-${cards.length}`);
          continue;
        }
        if (cards[0].properties.join() !== "opacity") {
          failures.push(
            `${key}:card-animates-${cards[0].properties.join("+")}`,
          );
        }
        if (cards[0].delay !== (move === "open" ? 50 : 0)) {
          failures.push(`${key}:card-delay-${cards[0].delay}`);
        }
      }
    } finally {
      await page.close();
    }
  }
  const reduced = await openPage(context, fixture, 1600, "/projects/alpha", {
    reduced: true,
    rewrites,
  });
  try {
    await collectionReady(reduced);
    const row = await evaluate(
      reduced,
      visibleRow,
      "[data-pane-collection]",
      1,
    );
    await click(reduced, row);
    await cardReady(reduced);
    await sleep(400);
    await clickSelector(reduced, CLOSE);
    await until(
      reduced,
      "the list again",
      () => location.pathname === "/projects/alpha",
    );
    await sleep(400);
    const seen = await evaluate(reduced, () => ({
      vt: [...window.__vt],
      moves: [...window.__vtMoves],
    }));
    if (seen.vt.length === 0)
      return { failures: ["reduced:no-transition"], coverage: true };
    for (const name of seen.moves) failures.push(`reduced-moves:${name}`);
    return { failures, frames, read, reduced: seen };
  } finally {
    await reduced.close();
  }
}

async function postReply(page, text) {
  await clickSelector(page, "main .cm-content");
  await until(page, "the composer's editor", () => {
    const editor = document.querySelector("main .cm-content");
    if (!editor) return false;
    editor.focus();
    return document.activeElement === editor;
  });
  await page.send("Input.insertText", { text });
  await until(page, "Comment to be enabled", () =>
    [...document.querySelectorAll("main button")].some(
      (b) => b.textContent.trim() === "Comment" && !b.disabled,
    ),
  );
  await evaluate(page, () =>
    [...document.querySelectorAll("main button")]
      .find((b) => b.textContent.trim() === "Comment")
      .click(),
  );
}

/**
 * Where a `#comment-` address put its comment, against what is pinned over it
 * and the comment box under it, and the strip between them the page declares
 * through the root's scroll-padding, which `useScrollInsets` writes from those
 * same layers and orz's `revealBlock` centres a block in, and through the
 * comment's own scroll-margin.
 */
function landing(id) {
  const header = document
    .querySelector("header")
    .getBoundingClientRect().bottom;
  const bar = document.querySelector('[data-testid="issue-return-row"]');
  const target = document.getElementById(`comment-${id}`);
  // The strip at the head of a run stands under the title over every comment
  // of the run, at every width (T-1161). A run that starts with a comment has
  // none, nor has a comment by itself.
  const head = target.closest("[data-run-headed]")
    ? document.querySelector("[data-run-head] > [data-header-follow]")
    : null;
  const pinned =
    (bar ? Math.max(header, bar.getBoundingClientRect().bottom) : header) +
    (head ? head.getBoundingClientRect().height : 0);
  const follow = document.querySelector("main [data-vv-follow]");
  const root = getComputedStyle(document.documentElement);
  // `auto` where nothing is written, which is no inset.
  const inset = (value) => Number.parseFloat(value) || 0;
  const comment = target.getBoundingClientRect();
  return {
    top: comment.top,
    bottom: comment.bottom,
    pinned,
    composer: follow ? follow.getBoundingClientRect().top : innerHeight,
    strip: {
      top:
        inset(root.scrollPaddingTop) +
        inset(getComputedStyle(target).scrollMarginTop),
      bottom: innerHeight - inset(root.scrollPaddingBottom),
    },
    scrollY,
    // A comment too near the end to come up that far.
    atEnd: document.documentElement.scrollHeight - innerHeight - scrollY < 2,
    // Alone over the collection: the pane mounted, not drawn (T-965).
    layer:
      getComputedStyle(document.querySelector("[data-pane]") ?? document.body)
        .display === "none"
        ? "page"
        : null,
    pane: document.querySelector("[data-pane]") !== null,
  };
}

async function landOn(context, fixture, width, path, id, rewrites = []) {
  const page = await openPage(context, fixture, width, path, { rewrites });
  await until(
    page,
    "the comment",
    (wanted) => document.getElementById(`comment-${wanted}`) !== null,
    id,
  );
  await sleep(1500);
  const landed = await evaluate(page, landing, id);
  await sleep(1500);
  const later = await evaluate(page, landing, id);
  return { page, landed, later };
}

/**
 * Where a `#comment-` address landed its comment, failing as `layout`: inside
 * the strip the page declares, clear of what is pinned over it and of the
 * comment box, in the strip's middle, or at its top where it does not fit,
 * and still there 1500ms on.
 */
function landingApart(layout, { landed, later }) {
  const failures = [];
  const { top, bottom, pinned, composer, strip, atEnd } = landed;
  const round = Math.round;
  // The strip is the page's own word for where a block may land: held to
  // the layers it is drawn from, so that centring in it is not the page
  // checked against itself.
  if (strip.top < pinned - TOLERANCE || strip.bottom > composer + TOLERANCE)
    failures.push(`${layout}:strip-${round(strip.top)}-${round(strip.bottom)}`);
  const fits = bottom - top <= strip.bottom - strip.top;
  if (top < pinned - TOLERANCE)
    failures.push(`${layout}:under-pinned-${round(top)}-${round(pinned)}`);
  if (fits && bottom > composer + TOLERANCE)
    failures.push(
      `${layout}:under-composer-${round(bottom)}-${round(composer)}`,
    );
  // At the page's end the comment cannot come up as far as the rule says.
  if (!atEnd) {
    const above = top - strip.top;
    const below = strip.bottom - bottom;
    if (fits && Math.abs(above - below) > 2)
      failures.push(`${layout}:off-centre-${round(above)}-${round(below)}`);
    if (!fits && Math.abs(top - strip.top) > TOLERANCE)
      failures.push(`${layout}:not-at-top-${round(top)}-${round(strip.top)}`);
  }
  if (Math.abs(later.top - top) > TOLERANCE)
    failures.push(`${layout}:moved-${round(top)}-${round(later.top)}`);
  return failures;
}

async function checkWindowScroll(context, fixture, { rewrites = [] } = {}) {
  const failures = [];
  const measured = {};
  const { deepCard } = fixture;
  // Early in the timeline, so there is page enough below it to bring it up.
  const target = deepCard.comments[2];
  const card = `/projects/${deepCard.slug}/issues/${deepCard.number}`;
  for (const [layout, width] of [
    ["beside", 1800],
    ["page", 1152],
    ["alone", 390],
  ]) {
    const path = `${card}?from=list#comment-${target}`;
    const { page, landed, later } = await landOn(
      context,
      fixture,
      width,
      path,
      target,
      rewrites,
    );
    try {
      measured[layout] = { landed, later };
      if (landed.pane !== (layout !== "alone"))
        failures.push(`${layout}:pane-${landed.pane}`);
      if ((landed.layer === "page") !== (layout === "page"))
        failures.push(`${layout}:layer-${landed.layer}`);
      if (landed.scrollY < 100) failures.push(`${layout}:did-not-scroll`);
      failures.push(...landingApart(layout, { landed, later }));
      // As the card on its own lands at this width. Not beside the list,
      // where the card is narrower than on its own and its comments wrap
      // otherwise.
      if (layout !== "beside") {
        const own = await landOn(
          context,
          fixture,
          width,
          `${card}#comment-${target}`,
          target,
          rewrites,
        );
        await own.page.close();
        measured[layout].own = own.landed;
        if (Math.abs(own.landed.top - landed.top) > TOLERANCE) {
          failures.push(
            `${layout}:landed-${Math.round(landed.top)}-on-its-own-${Math.round(own.landed.top)}`,
          );
        }
      }
      await evaluate(page, () => window.scrollTo(0, 0));
      await sleep(300);
      const text = `A reply from ${NAME} at ${layout}.`;
      await postReply(page, text);
      await until(
        page,
        "the reply",
        (wanted) =>
          [...document.querySelectorAll("main [id^='comment-']")].some((c) =>
            c.textContent.includes(wanted),
          ),
        text,
      );
      await sleep(1200);
      const end = await evaluate(page, () => ({
        scrollY,
        max: document.documentElement.scrollHeight - innerHeight,
      }));
      measured[layout].end = end;
      if (end.max - end.scrollY > 2)
        failures.push(`${layout}:reply-not-at-end`);
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

async function checkPasteRef(context, fixture) {
  const failures = [];
  const page = await openPage(context, fixture, 1800, "/");
  try {
    await collectionReady(page);
    const row = await evaluate(page, visibleRow, "[data-pane-collection]", 0);
    await click(page, row);
    await cardReady(page);
    const address = `${fixture.web}/projects/beacon/issues/2?from=inbox`;
    await postReply(page, address);
    const drawn = await until(page, "the comment with the address", () => {
      const link = [
        ...document.querySelectorAll(
          "main [id^='comment-'] a[data-issue-link]",
        ),
      ].at(-1);
      return link
        ? { href: link.getAttribute("href"), text: link.textContent }
        : null;
    }).catch(() => null);
    if (!drawn) failures.push("address-not-a-reference");
    else if (!drawn.href.startsWith("/projects/beacon/issues/2"))
      failures.push(`reference-to-${drawn.href}`);
    return { failures, drawn };
  } finally {
    await page.close();
  }
}

async function openSpecCardBesideInbox(page, fixture) {
  const { specCard } = fixture;
  const card = `/projects/${specCard.slug}/issues/${specCard.number}`;
  await collectionReady(page);
  // The row with a `from` too, for HREF_FROM, as `visibleRow` finds one.
  await clickSelector(
    page,
    `[data-pane-collection] :is(a[href="${card}"], a[href="${card}?from=inbox"])`,
  );
  await cardReady(page);
}

const specReady = (page) =>
  until(
    page,
    "the spec page",
    () =>
      /\/spec$/.test(location.pathname) &&
      [...document.querySelectorAll("main button")].some((b) =>
        b.textContent.includes("Finish review"),
      ),
  );

async function checkSpecReview(context, fixture) {
  const { specCard } = fixture;
  const page = await openPage(context, fixture, 1800, "/");
  const token = `${NAME}-${Date.now()}`;
  try {
    await openSpecCardBesideInbox(page, fixture);
    await clickSelector(page, 'main a[href*="/spec?v=1"]');
    await specReady(page);
    const state = await evaluate(page, () => ({
      path: location.pathname + location.search,
      pane: document.querySelector('[data-pane-collection="inbox"]') !== null,
      close: document.querySelectorAll('main a[aria-label="Back to Inbox"]')
        .length,
      arrows: document.querySelectorAll("main svg.lucide-arrow-left").length,
    }));
    await evaluate(page, () =>
      [...document.querySelectorAll("main button")]
        .find((b) => b.textContent.includes("Finish review"))
        .click(),
    );
    await until(page, "the review dialog's editor", () => {
      const editor = document.querySelector('[role="dialog"] .cm-content');
      if (!editor) return false;
      editor.focus();
      return document.activeElement === editor;
    });
    await page.send("Input.insertText", { text: token });
    await until(page, "Comment to be enabled", () =>
      [...document.querySelectorAll('[role="dialog"] button')].some(
        (b) => b.textContent.trim() === "Comment" && !b.disabled,
      ),
    );
    await evaluate(page, () =>
      [...document.querySelectorAll('[role="dialog"] button')]
        .find((b) => b.textContent.trim() === "Comment")
        .click(),
    );
    await until(
      page,
      "the dialog to close",
      () => document.querySelector('[role="dialog"]') === null,
    );
    const failures = [];
    if (!state.path.includes("from=inbox"))
      failures.push(`spec-without-from:${state.path}`);
    if (!state.pane) failures.push("no-inbox-beside-spec");
    if (state.close !== 1) failures.push(`close-controls-${state.close}`);
    if (state.arrows > 0) failures.push("back-arrow-beside-inbox");
    const timeline = await fixture.timeline(specCard.slug, specCard.number);
    if (!JSON.stringify(timeline).includes(token))
      failures.push("review-not-on-server");
    return { failures, state };
  } finally {
    await page.close();
  }
}

/**
 * What shows above the layer pinned at the top of `<main>`, scrolled well
 * past it: the header over it is see-through, so the band from the window's
 * top to the pinned layer has to be that layer's ground, not the text
 * scrolled beneath. Hit-testing follows paint order, so with the header and
 * the ground let through to the pointer, every point in the band must land
 * on the pinned layer.
 */
function abovePinned() {
  const main = document.querySelector("main");
  const pinned = [...main.querySelectorAll(".sticky")].filter((element) => {
    const style = getComputedStyle(element);
    return (
      style.position === "sticky" &&
      Math.abs(
        element.getBoundingClientRect().top - Number.parseFloat(style.top),
      ) < 1
    );
  });
  if (pinned.length === 0) return { pinned: 0, band: 0, leaks: [] };
  const top = Math.min(...pinned.map((e) => e.getBoundingClientRect().top));
  const box = main.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const probe = document.createElement("style");
  probe.textContent =
    "header { pointer-events: none !important; } main .sticky::after { pointer-events: auto !important; }";
  document.head.append(probe);
  const leaks = [];
  for (let y = 1; y < top; y += 4) {
    const hit = document.elementFromPoint(x, y);
    if (!pinned.some((layer) => layer.contains(hit))) {
      leaks.push({ y, hit: hit?.tagName ?? null });
    }
  }
  probe.remove();
  return { pinned: pinned.length, band: Math.round(top), leaks };
}

async function checkPinned(context, fixture) {
  const measured = {};
  const failures = [];
  for (const width of [1800, 1152]) {
    const page = await openPage(context, fixture, width, "/");
    const judge = async (where) => {
      // The page grows as its text arrives after the toolbar does.
      await until(page, `${where} scrolled 300px`, () => {
        window.scrollTo(0, 300);
        return window.scrollY >= 300;
      });
      await sleep(300);
      const m = await evaluate(page, abovePinned);
      measured[`${width}:${where}`] = m;
      if (m.pinned === 0 || m.band < 8)
        return `${width}:${where}:nothing-pinned`;
      if (m.leaks.length > 0)
        failures.push(`${width}:${where}:text-above-pinned`);
      return null;
    };
    try {
      await openSpecCardBesideInbox(page, fixture);
      const card = await judge("card");
      if (card) return { failures: [card], coverage: true, measured };
      // The spec by its address, which is all the layout reads.
      const { specCard } = fixture;
      await page.navigate(
        `${fixture.web}/projects/${specCard.slug}/issues/${specCard.number}/spec?v=1&from=inbox`,
      );
      await specReady(page);
      const spec = await judge("spec");
      if (spec) return { failures: [spec], coverage: true, measured };
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

/**
 * The list scrolled in its column, from the column's top edge down to the
 * foot of its first group's header. The toolbar and the header are pinned
 * over the rows scrolled up behind them, and hit-testing follows paint
 * order, so a point in a gap above or between them lands on one of those
 * rows.
 */
function listPinned() {
  const column = document.querySelector('[data-pane-collection="list"]');
  if (!column) return null;
  const box = column.getBoundingClientRect();
  const edge = box.top + column.clientTop;
  const scrollTop = column.scrollTop;
  let bar = column.querySelector('[role="toolbar"][aria-label="Issues"]');
  while (bar && bar !== column && getComputedStyle(bar).position !== "sticky")
    bar = bar.parentElement;
  const group = column.querySelector("section [data-header-follow]");
  if (!bar || bar === column || !group) return { scrollTop, edge, bar: null };
  const barBox = bar.getBoundingClientRect();
  const groupBox = group.getBoundingClientRect();
  const x = box.left + column.clientLeft + column.clientWidth / 2;
  const misses = [];
  // The header leaves its last 2px to the edge of an open row (T-1160).
  for (let y = edge + 1; y <= groupBox.bottom - 3; y += 2) {
    const hit = document.elementFromPoint(x, y);
    if (!bar.contains(hit) && !group.contains(hit)) {
      misses.push({ y: Math.round(y), hit: hit?.tagName ?? null });
    }
  }
  return {
    scrollTop,
    edge,
    bar: [barBox.top, barBox.bottom],
    group: [groupBox.top, groupBox.bottom],
    pinned:
      group.closest("section").getBoundingClientRect().top < groupBox.top - 1,
    misses,
  };
}

async function checkListPinned(context, fixture, { scripts = [] } = {}) {
  const { crossCard } = fixture;
  const card = `/projects/${crossCard.slug}/issues/${crossCard.number}?from=list`;
  const failures = [];
  const measured = {};
  for (const [width, where, path] of [
    [1600, "beside", card],
    [1880, "beside", card],
    [1600, "alone", "/projects/alpha"],
    [1152, "alone", "/projects/alpha"],
  ]) {
    const key = `${width}:${where}`;
    const page = await openPage(context, fixture, width, path, { scripts });
    try {
      await collectionReady(page);
      if (where === "beside") await cardReady(page);
      const scrolled = await until(page, `${key}: the list scrolled`, () => {
        const column = document.querySelector('[data-pane-collection="list"]');
        if (!column) return false;
        // The page grows as its fonts and rows arrive after it is drawn.
        column.scrollTop = 200;
        return column.scrollTop >= 200;
      }).catch(() => false);
      if (!scrolled) {
        return { failures: [`${key}:not-scrolled`], coverage: true, measured };
      }
      await sleep(300);
      const m = await evaluate(page, listPinned);
      const round = (values) => values?.map((v) => Math.round(v * 10) / 10);
      measured[key] = m && {
        scrollTop: m.scrollTop,
        edge: m.edge,
        bar: round(m.bar),
        group: round(m.group),
        misses: m.misses?.length ?? 0,
        firstMisses: m.misses?.slice(0, 5) ?? [],
      };
      if (!m || m.scrollTop < 200) {
        return { failures: [`${key}:not-scrolled`], coverage: true, measured };
      }
      if (!m.bar || !m.pinned) {
        return {
          failures: [`${key}:nothing-pinned`],
          coverage: true,
          measured,
        };
      }
      if (Math.abs(m.bar[0] - m.edge) > TOLERANCE)
        failures.push(`${key}:bar-off-edge`);
      if (Math.abs(m.group[0] - m.bar[1]) > TOLERANCE)
        failures.push(`${key}:group-off-bar`);
      if (m.misses.length > 0) failures.push(`${key}:rows-show`);
    } finally {
      await page.close();
    }
  }
  return { failures, measured };
}

/** The list's column holding its top padding itself, as before T-979. */
const COLUMN_PADDED = injectStyle(
  '[data-pane-collection="list"] { padding-top: 16px !important; } [data-pane-collection="list"] > div { padding-top: 0 !important; }',
);

/** The group headers pinned 16px below the toolbar. */
const GROUP_GAP = injectStyle(
  "[data-pane-collection] section [data-header-follow] { top: calc(var(--group-sticky-top) + 16px) !important; }",
);

/** The title mirror told of the header's own height and nothing of the rest. */
const MIRROR_LATE = `(() => {
  const Observer = window.IntersectionObserver;
  window.IntersectionObserver = class extends Observer {
    constructor(callback, options) {
      const header = document.querySelector("header");
      super(
        callback,
        options?.rootMargin?.startsWith("-") && header
          ? {
              ...options,
              rootMargin: \`-\${header.getBoundingClientRect().height}px 0px 0px 0px\`,
            }
          : options,
      );
    }
  };
})();`;

/** The heading's ✕ scrolled away with the line it stands on. */
const CLOSE_LEAVES = injectStyle(
  '[data-testid="issue-title-block"] [data-header-follow] { position: static !important; }',
);

/**
 * Where the pane stands, and the first thing in each of its columns. Not a
 * row: opening a card marks it read, which can move the rows inside a column
 * that has not moved.
 */
function panePlace() {
  const pane = document.querySelector("[data-pane]");
  const top = (selector) =>
    pane.querySelector(selector)?.getBoundingClientRect().top ?? null;
  const box = pane.getBoundingClientRect();
  return {
    scrollY: window.scrollY,
    top: box.top,
    bottom: box.bottom,
    place: top('nav[aria-label="Home"] a'),
    collection: top("[data-pane-collection]"),
    pageEnd: pane.parentElement.getBoundingClientRect().bottom,
    foot: window.innerHeight,
    mirror:
      document.querySelector('[data-testid="floating-title-bar"]')?.dataset
        .state ?? null,
  };
}

/** The page made to end three quarters of the way through a pixel. */
function endInAFraction() {
  const grid = document.querySelector("[data-pane]").parentElement;
  const end = grid.getBoundingClientRect().bottom + window.scrollY;
  const spacer = document.createElement("div");
  spacer.style.height = `${(((0.75 - (end % 1)) % 1) + 1) % 1}px`;
  document.querySelector("main").append(spacer);
}

/**
 * The card scrolled a pixel at a time while its heading, made to wrap, goes
 * under the header: how much of the heading was left at each place where no ✕
 * took the pointer, and the heights at which one did.
 */
async function headingLeaves(close) {
  const frames = async () => {
    for (let i = 0; i < 3; i++)
      await new Promise((next) => requestAnimationFrame(next));
  };
  const heading = document.querySelector(
    'main [data-testid="issue-title-block"]',
  );
  const left = () =>
    heading.getBoundingClientRect().bottom -
    document.querySelector("header").getBoundingClientRect().bottom;
  const takes = (link) => {
    const box = link.getBoundingClientRect();
    for (let y = box.top + 0.5; y < box.bottom; y++) {
      const hit = document.elementFromPoint(box.left + box.width / 2, y);
      if (link.contains(hit)) return true;
    }
    return false;
  };
  const more = document.createElement("span");
  more.textContent = " and more of the title".repeat(12);
  heading.querySelector("h1").append(more);
  window.scrollTo(0, 0);
  await frames();
  const gone = window.scrollY + left();
  const lefts = [];
  const bare = [];
  const heights = new Set();
  const { height } = heading.getBoundingClientRect();
  for (let y = gone - height; y <= gone + 3; y++) {
    window.scrollTo(0, y);
    await frames();
    lefts.push(left());
    const link = [...document.querySelectorAll(close)].find(takes);
    if (link === undefined) bare.push(left());
    else heights.add(Math.round(link.getBoundingClientRect().top));
  }
  more.remove();
  return { from: lefts[0], to: lefts.at(-1), bare, heights: [...heights] };
}

/**
 * The pane holds still while the card beside it scrolls: at rest, at the
 * first pixel of scroll, once the card's title mirror is up, and at the
 * page's end (T-931). The card is never without a ✕ while its heading goes
 * under the header (T-1016), however many lines that has (T-1142).
 */
async function checkStill(context, fixture, { scripts = [] } = {}) {
  const page = await openPage(context, fixture, 1800, "/", { scripts });
  try {
    await openSpecCardBesideInbox(page, fixture);
    let height = null;
    let steady = 0;
    for (let i = 0; i < 80 && steady < 4; i++) {
      await sleep(250);
      const now = await evaluate(
        page,
        () => document.documentElement.scrollHeight,
      );
      steady = now === height ? steady + 1 : 0;
      height = now;
    }
    if (steady < 4) return { failures: ["card-never-settled"], coverage: true };
    const center = await evaluate(page, () => {
      const box = document.querySelector("main").getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...center,
      deltaX: 0,
      deltaY: -100,
    });
    await sleep(300);
    // Once more from the top: the first scroll after landing can still be
    // put back at the end.
    await evaluate(page, () => window.scrollTo(0, 0));
    await sleep(300);
    await evaluate(page, endInAFraction);
    const places = [];
    for (const y of [0, 1, 300, "end"]) {
      // Again until it stays: the card's landing hold can still put a
      // scrolled page back at its end once.
      for (let tries = 0; tries < 5; tries++) {
        await evaluate(
          page,
          (to) =>
            window.scrollTo(
              0,
              to === "end" ? document.documentElement.scrollHeight : to,
            ),
          y,
        );
        await sleep(300);
        const at = await evaluate(page, () => window.scrollY);
        if (y === "end" || at === y) break;
      }
      places.push(await evaluate(page, panePlace));
    }
    const [rest, first, mirrored, end] = places;
    const coverage = [];
    if (rest.scrollY !== 0 || first.scrollY !== 1 || mirrored.scrollY !== 300)
      coverage.push("scroll-not-placed");
    if (end.scrollY <= mirrored.scrollY) coverage.push("card-too-short");
    if (rest.mirror !== "hidden" || mirrored.mirror !== "shown")
      coverage.push("title-mirror-not-crossed");
    if (coverage.length > 0)
      return { failures: coverage, coverage: true, places };
    const failures = [];
    for (const at of [first, mirrored, end]) {
      for (const key of ["top", "bottom", "place", "collection"]) {
        if (at[key] === null || Math.abs(at[key] - rest[key]) > 0.01) {
          failures.push(`${at.scrollY}:${key}-${rest[key]}-to-${at[key]}`);
        }
      }
    }
    const heading = await evaluate(page, headingLeaves, CLOSE);
    if (heading.from < 60 || heading.to > -2)
      return { failures: ["heading-not-crossed"], coverage: true, heading };
    if (heading.bare.length > 0) failures.push("no-close-under-header");
    if (heading.heights.length > 1) failures.push("close-moves");
    return { failures, places, heading };
  } finally {
    await page.close();
  }
}

/** The transitions a page has started, with what the screen was at each step. */
const transitionsOf = (page) => evaluate(page, () => window.__vtStarts);

/** Until every transition the page has started has finished playing. */
const transitionsOver = (page) =>
  until(page, "the transitions to finish", () =>
    window.__vtStarts.every((start) =>
      start.events.some(({ event }) => event === "finished"),
    ),
  );

const OPENS = ["card-open-three", "card-open-two", "card-slide-in"];
const CLOSES = ["card-close-three", "card-close-two", "card-slide-out"];
const isMove = (moves) => (start) =>
  start.types.some((type) => moves.includes(type));

/** Every answer from the server `latency` ms late; 0 puts it back. */
async function serverAway(page, latency) {
  await page.send("Network.enable");
  await page.send("Network.emulateNetworkConditions", {
    offline: false,
    latency,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
}

/**
 * Opening a card switches the screen once (T-962): at 1880 beside the inbox
 * and at 800 in its place, a card is in <main> at its landing when its
 * transition is ready — opened by its row a second time and the first time,
 * the end of the page (T-972); opened by a row's question badge, its question,
 * standing where it still stands once the card is at rest (T-971). The
 * transition plays from that picture: until it is taken no frame runs, nor
 * any ResizeObserver, so a card short of its landing then is caught up only
 * after the transition has begun, which is the jump the reader sees. On the
 * production build the landing's hold catches up within a frame or two, so a
 * few frames later there is nothing left to see.
 *
 * The first opening and the badge's are made 200ms away from the server, so
 * the card's reads come back after the old screen is captured, when its
 * update has begun: only the update's wait for them puts the card at its
 * landing then. A server on this machine can answer before the capture, and
 * a card that did not wait would be drawn whole all the same.
 *
 * Not judged here, measured on the production build instead (probe-open.mjs
 * on T-962): that nothing moves afterwards, since on the development build
 * StrictMode's second mount lets go of that hold and the rows filled in above
 * later push the card down.
 *
 * No second transition follows the first.
 */
async function checkOneSwitch(
  context,
  fixture,
  { scripts = [], rewrites = [] } = {},
) {
  const failures = [];
  const timelines = {};
  const { deepCard, questionCard } = fixture;
  for (const width of [1880, 800]) {
    const where = width < 1024 ? "main" : "[data-pane-collection]";
    const page = await openPage(context, fixture, width, "/", {
      scripts,
      rewrites,
    });
    try {
      await collectionReady(page, where);
      const opens = [
        ["first", deepCard, ""],
        ["again", deepCard, ""],
        ["question", questionCard, "#unanswered-questions", "[title]"],
        ["title", questionCard, "#unanswered-questions", ":not([title])"],
      ];
      for (const [way, card, hash, which] of opens) {
        const key = `${width}:${way}`;
        // A click lands on the transition's pictures while one plays.
        await transitionsOver(page);
        const before = (await transitionsOf(page)).length;
        const again = way === "again";
        if (!again) await serverAway(page, 200);
        await clickSelector(page, cardLinks(where, card, hash, which));
        await until(
          page,
          `the card for ${key}`,
          (number) => location.pathname.endsWith(`/issues/${number}`),
          card.number,
        );
        await cardReady(page);
        await sleep(2000);
        const rest = await scrollAtRest(page);
        const after = await evaluate(page, () => ({
          scrollY: window.scrollY,
          fromEnd:
            document.documentElement.scrollHeight -
            window.scrollY -
            window.innerHeight,
          path: location.pathname + location.search + location.hash,
          anchorTop: window.__anchorTop(),
          room: document.documentElement.scrollHeight - window.innerHeight,
        }));
        if (!again) await serverAway(page, 0);
        const started = (await transitionsOf(page)).slice(before);
        const opening = started.filter(isMove(OPENS));
        timelines[key] = { types: started.map((s) => s.types), opening, after };
        if (opening[0]?.played !== true) {
          return { failures: [`${key}:no-transition`], coverage: true };
        }
        // A card too short to scroll stands at its top wherever it landed,
        // which would leave nothing here to tell. One with room that stands
        // at its top has lost its landing: every opening lands within the
        // commit its update waits for (T-971), so a top put on it after
        // that commit undoes the landing whichever way it was opened.
        if (after.room < 100) {
          return { failures: [`${key}:card-too-short`], coverage: true };
        }
        if (rest < 100) failures.push(`${key}:card-left-at-its-top`);
        if (opening.length > 1) failures.push(`${key}:${opening.length}-opens`);
        const shown = opening[0].events.find(({ event }) => event === "ready");
        if (!shown) failures.push(`${key}:never-shown`);
        else if (!shown.card) failures.push(`${key}:no-card-when-shown`);
        else if (hash === "") {
          if (shown.fromEnd > TOLERANCE) {
            failures.push(`${key}:${shown.fromEnd}px-from-its-end-when-shown`);
          }
        } else if (
          !shown.hash.startsWith("#comment-") ||
          shown.anchorTop === null
        ) {
          failures.push(`${key}:not-at-its-question-when-shown`);
        } else {
          const off = Math.round(
            Math.abs((after.anchorTop ?? Number.NaN) - shown.anchorTop),
          );
          if (!(off <= TOLERANCE)) {
            failures.push(`${key}:question-${off}px-off-when-shown`);
          }
        }
        await evaluate(page, () => window.history.back());
        await until(
          page,
          "the collection again",
          (path) => location.pathname + location.search === path,
          "/",
        );
        await collectionReady(page, where);
      }
    } finally {
      await page.close();
    }
  }
  return { failures, timelines };
}

/**
 * Nothing changes under the screen a card's transition captures (T-962):
 * from its start until its update begins, <main> holds still and the
 * collection keeps its width. At 1880 beside the inbox, opening a card and
 * closing it by its ✕, and again closing by Back.
 */
async function checkCapture(context, fixture, { rewrites = [] } = {}) {
  const page = await openPage(context, fixture, 1880, "/", { rewrites });
  try {
    await collectionReady(page);
    for (const [close, skip] of [
      ["x", 1],
      ["back", 2],
    ]) {
      const row = await evaluate(
        page,
        visibleRow,
        "[data-pane-collection]",
        skip,
      );
      if (!row) return { failures: [`${close}:no-row`], coverage: true };
      await click(page, row);
      await cardReady(page);
      // A click while a transition plays lands on its picture, not on the
      // page under it, and under load a close outlasts the second waited.
      await transitionsOver(page);
      await sleep(1000);
      if (close === "x") await clickSelector(page, CLOSE);
      else await evaluate(page, () => history.back());
      await until(page, "the inbox again", () => location.pathname === "/");
      await transitionsOver(page);
      await sleep(1000);
    }
    const starts = (await transitionsOf(page)).filter(
      (start) => isMove(OPENS)(start) || isMove(CLOSES)(start),
    );
    if (starts.length !== 4) {
      return {
        failures: [`transitions-${starts.length}-not-4`],
        coverage: true,
        starts,
      };
    }
    const failures = [];
    const seen = starts.map((start, index) => {
      const name = `${["open", "close-x", "open", "close-back"][index]}`;
      const at = (event) => start.events.find((each) => each.event === event);
      const begin = at("update-begin");
      if (!begin) failures.push(`${name}:update-never-began`);
      else if (begin.collection !== at("start").collection) {
        failures.push(
          `${name}:collection-${at("start").collection}-to-${begin.collection}`,
        );
      }
      if (start.captureMutations !== 0) {
        failures.push(`${name}:main-changed-${start.captureMutations}`);
      }
      return { name, types: start.types, mutations: start.captureMutations };
    });
    return { failures, seen };
  } finally {
    await page.close();
  }
}

/**
 * The window's scroll, sampled every few milliseconds from now on, with the
 * collection's width and whether the card is in <main>: timers keep running
 * while a transition holds the screen, frames and scroll events do not.
 */
function sampleScroll() {
  window.__samples = [];
  const sample = () => {
    const collection = document.querySelector("[data-pane-collection]");
    window.__samples.push({
      t: Math.round(performance.now()),
      y: window.scrollY,
      collection: collection
        ? Math.round(collection.getBoundingClientRect().width)
        : null,
      card:
        document.querySelector('main [data-testid="issue-title-block"]') !==
        null,
    });
  };
  sample();
  window.__sampler = setInterval(sample, 5);
}

function stopSampling() {
  clearInterval(window.__sampler);
  return window.__samples;
}

/** The middle of a link matching `selector` that a click there would hit. */
function linkInView(selector) {
  for (const link of document.querySelectorAll(selector)) {
    const box = link.getBoundingClientRect();
    if (box.width === 0 || box.top < 0 || box.bottom > innerHeight) continue;
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (hit && link.contains(hit)) return { x, y };
  }
  return null;
}

/**
 * The links in `where` to a card's own address, with `from` or without: a
 * click goes to the address with it, whatever the link's `href` says.
 */
const cardLinks = (where, { slug, number }, hash = "", which = "") =>
  [`?from=inbox${hash}`, hash]
    .map(
      (tail) =>
        `${where} a[href="/projects/${slug}/issues/${number}${tail}"]${which}`,
    )
    .join(", ");

/** Wait until the window's scroll has held for 600ms, and return it. */
async function scrollAtRest(page) {
  let last = null;
  for (let i = 0; i < 40; i++) {
    const now = await evaluate(page, () => window.scrollY);
    if (now === last) return now;
    last = now;
    await sleep(600);
  }
  return last;
}

/** Scroll the page under <main> by a wheel, the way a reader does. */
async function wheel(page, deltaY) {
  const center = await evaluate(page, () => {
    const box = document.querySelector("main").getBoundingClientRect();
    return {
      x: box.left + box.width / 2,
      y: Math.min(box.top + box.height / 2, innerHeight / 2),
    };
  });
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    ...center,
  });
  await page.send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...center,
    deltaX: 0,
    deltaY,
  });
}

/**
 * Closing a card, the browser does not scroll the window on its own (T-962):
 * at 1880, closed by its ✕ and by Back, the card stays where the reader left
 * it until the collection beside it has its width back. At 800, Back from a
 * card keeps it where it was until the inbox is drawn in its place, and the
 * inbox is drawn where it was left, then and a second later. Back to the
 * inbox from a project's list, it stands where it was.
 */
async function checkCloseStill(context, fixture, { rewrites = [] } = {}) {
  const failures = [];
  const timelines = {};
  for (const close of ["x", "back"]) {
    const key = `1880:${close}`;
    const page = await openPage(context, fixture, 1880, "/", { rewrites });
    try {
      await collectionReady(page);
      // A card long enough to scroll.
      await clickSelector(
        page,
        cardLinks("[data-pane-collection]", fixture.deepCard),
      );
      await cardReady(page);
      await sleep(1000);
      // By a wheel: `scrollTo` is put back at the end by the card's landing.
      await wheel(page, -600);
      await sleep(500);
      const left = await scrollAtRest(page);
      if (left < 100)
        return { failures: [`${key}:card-at-its-top`], coverage: true };
      await evaluate(page, sampleScroll);
      if (close === "x") {
        const center = await evaluate(page, linkInView, CLOSE);
        if (!center) return { failures: [`${key}:no-close`], coverage: true };
        await click(page, center);
      } else await evaluate(page, () => history.back());
      await until(
        page,
        "the inbox at its width",
        () =>
          location.pathname === "/" &&
          document
            .querySelector("[data-pane-collection]")
            .getBoundingClientRect().width > 424,
      );
      await sleep(300);
      const samples = await evaluate(page, stopSampling);
      const untilColumn = samples.slice(
        0,
        samples.findIndex((sample) => sample.collection > COLUMN + TOLERANCE),
      );
      timelines[key] = { left, samples: summarise(samples) };
      const moved = untilColumn.find(
        (sample) => Math.abs(sample.y - left) > TOLERANCE,
      );
      if (moved) failures.push(`${key}:scrolled-${left}-to-${moved.y}`);
    } finally {
      await page.close();
    }
  }
  const page = await openPage(context, fixture, 800, "/", { rewrites });
  try {
    await collectionReady(page, "main");
    const deep = cardLinks("main", fixture.deepCard);
    await evaluate(
      page,
      (selector) =>
        document.querySelector(selector).scrollIntoView({ block: "center" }),
      deep,
    );
    const inboxY = await scrollAtRest(page);
    const row = await until(page, "the card's row", linkInView, deep);
    await click(page, row);
    await cardReady(page);
    await sleep(1000);
    await wheel(page, -600);
    await sleep(500);
    const left = await scrollAtRest(page);
    if (left < 100)
      return { failures: ["800:card-at-its-top"], coverage: true };
    if (Math.abs(left - inboxY) < 50) {
      return { failures: ["800:card-where-the-inbox-was"], coverage: true };
    }
    await evaluate(page, sampleScroll);
    await evaluate(page, () => history.back());
    await until(
      page,
      "the inbox",
      () =>
        location.pathname === "/" &&
        document.querySelector('main [data-testid="issue-title-block"]') ===
          null,
    );
    await sleep(1000);
    const later = await evaluate(page, () => window.scrollY);
    const samples = await evaluate(page, stopSampling);
    const closing = (await transitionsOf(page)).findLast(isMove(CLOSES));
    if (closing?.played !== true) {
      return { failures: ["800:no-transition"], coverage: true };
    }
    const end = closing.events.find(({ event }) => event === "update-end");
    timelines["800:back"] = {
      inboxY,
      left,
      later,
      events: closing.events,
      samples: summarise(samples),
    };
    const moved = samples.find(
      (sample) => sample.card && Math.abs(sample.y - left) > TOLERANCE,
    );
    if (moved) failures.push(`800:card-scrolled-${left}-to-${moved.y}`);
    if (!end || Math.abs(end.scrollY - inboxY) > 2) {
      failures.push(`800:inbox-drawn-at-${end?.scrollY}-not-${inboxY}`);
    }
    if (Math.abs(later - inboxY) > 2) {
      failures.push(`800:inbox-later-at-${later}-not-${inboxY}`);
    }

    // Back from a project's list: by the last group's heading, so the inbox
    // is left well down from its top.
    await evaluate(page, () => {
      const headings = [...document.querySelectorAll("main a[href]")].filter(
        (link) => /^\/projects\/[^/?#]+$/.test(link.getAttribute("href")),
      );
      headings.at(-1).dataset.smokeProject = "";
      headings.at(-1).scrollIntoView({ block: "center" });
    });
    await sleep(300);
    const project = await until(
      page,
      "a project's link",
      linkInView,
      "main a[data-smoke-project]",
    );
    await scrollAtRest(page);
    // Where the reader was is the row at the top of the screen and its
    // height there: the inbox read again can draw a row above it taller or
    // shorter, and the window's offset with it.
    const before = await evaluate(page, rowOnTop);
    await click(page, project);
    await until(page, "the project's list", () =>
      /^\/projects\/[^/]+$/.test(location.pathname),
    );
    await sleep(500);
    await evaluate(page, () => history.back());
    await until(page, "the inbox again", () => location.pathname === "/");
    await collectionReady(page, "main");
    await scrollAtRest(page);
    const back = await evaluate(page, rowAt, before.id);
    if (back === null || Math.abs(back.top - before.top) > 2) {
      failures.push(`800:back-from-list-at-${back?.top}-not-${before.top}`);
    }
    timelines["800:elsewhere"] = { before, back };
  } finally {
    await page.close();
  }
  return { failures, timelines };
}

/** The mark a close's trace carries where the card leaves the page. */
const CARD_REMOVED = "smoke-card-removed";

/**
 * Marks the card leaving the page in the trace, as it happens: a page
 * script, so it holds whatever the app does around it. Until then a
 * recalculation can still reach the card's own elements.
 */
const MARK_CARD_REMOVED = `(() => {
  const remove = Node.prototype.removeChild;
  Node.prototype.removeChild = function (child) {
    const removed = remove.call(this, child);
    const title = '[data-testid="issue-title-block"]';
    if (
      child.nodeType === Node.ELEMENT_NODE &&
      (child.matches(title) || child.querySelector(title) !== null)
    ) {
      console.timeStamp("${CARD_REMOVED}");
    }
    return removed;
  };
})();`;

/**
 * Every style recalculation, and every mark from `console.timeStamp`, while
 * `run` runs, each at its time in the trace.
 */
async function traceRestyles(page, run) {
  const recalcs = [];
  const marks = [];
  const collect = page.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      if (event.name === "UpdateLayoutTree" && event.ph === "X") {
        recalcs.push({
          ts: event.ts,
          elementCount: event.args?.elementCount ?? 0,
          ms: Math.round(event.dur / 100) / 10,
        });
      } else if (event.name === "TimeStamp") {
        marks.push({ ts: event.ts, message: event.args?.data?.message });
      }
    }
  });
  let completed;
  const complete = new Promise((resolve) => {
    completed = page.on("Tracing.tracingComplete", resolve);
  });
  await page.send("Tracing.start", {
    traceConfig: {
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
      ],
    },
    transferMode: "ReportEvents",
  });
  try {
    await run();
  } finally {
    await page.send("Tracing.end");
    await complete;
    collect();
    completed();
  }
  return { recalcs, marks };
}

/**
 * What a recalculation passed down from the root reaches on this page, in
 * the trace's own count: a custom property set on the root and taken off it
 * again. The count is not the page's elements: orz's `::selection` gives
 * each element a highlight style of its own, counted beside it.
 */
async function wholePageRestyle(page) {
  const { recalcs } = await traceRestyles(page, () =>
    evaluate(page, () => {
      const root = document.documentElement;
      root.style.setProperty("--smoke-restyle", String(performance.now()));
      getComputedStyle(document.body).color;
      root.style.removeProperty("--smoke-restyle");
      return getComputedStyle(document.body).color;
    }),
  );
  return Math.max(0, ...recalcs.map(({ elementCount }) => elementCount));
}

/**
 * Closing a card does not restyle the whole page it leaves (T-970): at 1880 a
 * card beside the inbox closed by its ✕, and at 800 one alone over it closed
 * by its arrow, each scrolled by a wheel first. From the click until the card
 * leaves the page, no style recalculation reaches half of what restyling that
 * whole page reaches. One passed down from the root reaches all of it, and
 * holds the old screen while it runs; what the close itself changes before
 * the card goes is a handful of elements. Once the card has gone the page is
 * judged by nothing here: at 800 the inbox drawn again is itself a restyle of
 * the whole page that stays.
 */
async function checkCloseRestyle(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const read = {};
  for (const [width, link] of [
    [1880, CLOSE],
    [800, BACK],
  ]) {
    const where = width < 1024 ? "main" : "[data-pane-collection]";
    const page = await openPage(context, fixture, width, "/", {
      scripts: [MARK_CARD_REMOVED, ...scripts],
    });
    try {
      await collectionReady(page, where);
      await clickSelector(page, cardLinks(where, fixture.deepCard));
      await cardReady(page);
      await sleep(1000);
      // By a wheel: `scrollTo` is put back at the end by the card's landing.
      await wheel(page, -600);
      await sleep(500);
      await scrollAtRest(page);
      const center = await evaluate(page, linkInView, link);
      if (!center) return { failures: [`${width}:no-close`], coverage: true };
      const whole = await wholePageRestyle(page);
      const started = await evaluate(page, () => window.__vtStarts.length);
      const { recalcs, marks } = await traceRestyles(page, async () => {
        await click(page, center);
        // The card leaves the page in its transition's update, so by the
        // time it is gone the close has started whatever transition it plays.
        await until(
          page,
          "the card closed and its transition over",
          (from) =>
            location.pathname === "/" &&
            document.querySelector('[data-testid="issue-title-block"]') ===
              null &&
            window.__vtStarts
              .slice(from)
              .every((start) =>
                start.events.some(({ event }) => event === "finished"),
              ),
          started,
        );
        await evaluate(
          page,
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
      });
      const removed = marks.find(({ message }) => message === CARD_REMOVED);
      read[width] = {
        whole,
        recalcs: recalcs
          .filter(({ elementCount }) => elementCount > 100)
          .map(({ ts, elementCount, ms }) => ({
            elementCount,
            ms,
            withCard: removed ? ts < removed.ts : null,
          })),
      };
      // A trace with no recalculation, or no moment the card left, is one
      // this check cannot read, not a close that restyled nothing.
      if (recalcs.length === 0 || whole === 0)
        return { failures: [`${width}:not-traced`], coverage: true, read };
      if (!removed)
        return {
          failures: [`${width}:card-not-removed`],
          coverage: true,
          read,
        };
      const worst = recalcs
        .filter(({ ts }) => ts < removed.ts)
        .reduce((most, each) => Math.max(most, each.elementCount), 0);
      if (worst > whole / 2)
        failures.push(`${width}:restyled-${worst}-of-${whole}`);
      const closing = (await transitionsOf(page))
        .slice(started)
        .findLast(isMove(CLOSES));
      if (closing?.played !== true) failures.push(`${width}:no-transition`);
    } finally {
      await page.close();
    }
  }
  return { failures, read };
}

/**
 * The parts of the page, and those of them each transition that names no type
 * lifts out of it. One lifted out has a group of its own, as wide as it is.
 */
const READ_LIFTED = `(() => {
  window.__untyped = [];
  const start = document.startViewTransition;
  if (!start) return;
  document.startViewTransition = function (arg) {
    const transition = start.call(document, arg);
    if (!arg?.types?.length) {
      const parts = [...document.querySelectorAll("[data-vt]")].map(
        (part) => part.dataset.vt,
      );
      transition.ready.then(() =>
        window.__untyped.push({
          parts,
          lifted: parts.filter((part) =>
            Number.parseFloat(
              getComputedStyle(
                document.documentElement,
                "::view-transition-group(todou-" + part + ")",
              ).width,
            ),
          ),
        }),
      );
    }
    return transition;
  };
})();`;

/** As it is where a page's names are left to reach every transition. */
const NAMED_THROUGHOUT = `(() => {
  const real = CSSStyleDeclaration.prototype.setProperty;
  CSSStyleDeclaration.prototype.setProperty = function (name, ...value) {
    if (name !== "view-transition-scope") real.call(this, name, ...value);
  };
})();`;

/**
 * Another theme picked where the page's parts have names for the card's
 * transition (T-1194): the menu it was picked in was gone from the list's page
 * until the page had changed.
 */
async function checkTheme(context, fixture, { scripts = [] } = {}) {
  const failures = [];
  const read = {};
  for (const [width, path] of [
    [1880, `/projects/alpha/issues/${fixture.deepCard.number}?from=list`],
    [1280, "/projects/alpha"],
  ]) {
    const page = await openPage(context, fixture, width, path, {
      scripts: [READ_LIFTED, ...scripts],
    });
    try {
      await collectionReady(page);
      await sleep(500);
      const menu = await evaluate(page, linkInView, '[aria-label="Theme"]');
      if (!menu) return { failures: [`${width}:no-menu`], coverage: true };
      await click(page, menu);
      await until(
        page,
        "the themes",
        () => document.querySelector('[aria-label="Mode"] button') !== null,
      );
      await sleep(300);
      const dark = await evaluate(
        page,
        linkInView,
        '[aria-label="Mode"] button:nth-of-type(3)',
      );
      if (!dark) return { failures: [`${width}:no-dark`], coverage: true };
      await click(page, dark);
      await sleep(900);
      const [seen, ...more] = await evaluate(page, () => {
        // The pages of a context share it, and the next one picks this too.
        localStorage.removeItem("todou-theme");
        return window.__untyped;
      });
      // No transition, or a page with none of the parts on it, says nothing.
      if (!seen?.parts.includes("collection") || more.length > 0) {
        return {
          failures: [`${width}:not-read`],
          coverage: true,
          timelines: { seen, more },
        };
      }
      read[width] = seen;
      for (const part of seen.lifted) failures.push(`${width}:${part}-lifted`);
    } finally {
      await page.close();
    }
  }
  return { failures, read };
}

/** A `::selection` rule that reaches the root, as orz's did before orzui UI-519. */
const SELECTION_ON_ROOT = injectStyle(
  "::selection { color: var(--orz-selection-foreground); }",
);

/**
 * Each transition's update restyling the page from its root before it runs,
 * while the card is still in it: the shape of the root's scroll padding
 * falling back to a variable as the card's page unmounted (orzui UI-520).
 */
const ROOT_RESTYLE_IN_UPDATE = `(() => {
  const start = document.startViewTransition;
  if (!start) return;
  const restyle = (update) => () => {
    document.documentElement.style.setProperty(
      "--fault-restyle",
      String(performance.now()),
    );
    getComputedStyle(document.body).color;
    return update();
  };
  document.startViewTransition = function (arg) {
    let call = arg;
    if (typeof arg === "function") call = restyle(arg);
    else if (arg && typeof arg.update === "function") {
      call = { ...arg, update: restyle(arg.update) };
    }
    return start.call(document, call);
  };
})();`;

/**
 * Draws every row lower than it is until a second after the first is there. A
 * row has its height before its controls arrive (T-1085), so nothing on the
 * page is sure to grow after the restore's first placement any more, and a
 * restore that is not held would come back just as well.
 */
const ROWS_GROW_LATE = `(() => {
  const low = new CSSStyleSheet();
  low.replaceSync("[data-return-id] { height: 24px !important; min-height: 0 !important; overflow: clip !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, low];
  const look = setInterval(() => {
    if (document.querySelector("[data-return-id]") === null) return;
    clearInterval(look);
    setTimeout(() => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== low);
    }, 1000);
  }, 50);
})();`;

/**
 * A reload puts the inbox back where it was (T-975): at 800 in the window and
 * at 1880 in its pane, scrolled to its last project, the row at the top of
 * the screen comes back within 2px of where it stood. Read once the page has
 * stopped growing, because what the restore has to outlast is the page
 * arriving after its first placement: the fonts, and rows that grow by what
 * arrives in them.
 */
async function checkReload(context, fixture, { rewrites = [] } = {}) {
  const failures = [];
  const timelines = {};
  const regions = [
    { width: 800, rows: "main", scroller: null },
    {
      width: 1880,
      rows: "[data-pane-collection]",
      scroller: "[data-pane-collection]",
    },
  ];
  for (const { width, rows, scroller } of regions) {
    const page = await openPage(context, fixture, width, "/", { rewrites });
    try {
      await collectionReady(page, rows);
      await evaluate(
        page,
        (scope) => {
          const headings = [
            ...document.querySelectorAll(`${scope} a[href]`),
          ].filter((link) =>
            /^\/projects\/[^/?#]+$/.test(link.getAttribute("href")),
          );
          headings.at(-1).scrollIntoView({ block: "center" });
        },
        rows,
      );
      const scrolled = await regionAtRest(page, scroller);
      if (scrolled.scroll === 0) {
        return { failures: [`${width}:not-scrolled`], coverage: true };
      }
      const before = await evaluate(page, rowOnTop, rows);
      if (!before) return { failures: [`${width}:no-row`], coverage: true };
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: ROWS_GROW_LATE,
      });
      await reload(page);
      await until(
        page,
        "the shell",
        () => document.querySelector("header") !== null,
      );
      await collectionReady(page, rows);
      const settled = await regionAtRest(page, scroller);
      const after = await evaluate(page, rowAt, before.id, rows);
      timelines[width] = { before, scrolled, after, settled };
      if (after === null || Math.abs(after.top - before.top) > 2) {
        failures.push(`${width}:reloaded-at-${after?.top}-not-${before.top}`);
      }
    } finally {
      await page.close();
    }
  }
  return { failures, timelines };
}

/**
 * Each frame the page asks for comes a frame late, and what is first on screen
 * is read once each frame is painted. Rows drawn just ahead of a frame are
 * painted before anything left to a frame can place them, which on its own
 * happens to one reload in five or so (T-1151); late, it is every one.
 */
const FRAMES_LATE = `(() => {
  const rowOnTop = ${rowOnTop};
  const frame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (run) => frame(() => frame(run));
  window.__rowsPainted = [];
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    const row = rowOnTop("");
    const last = window.__rowsPainted.at(-1);
    if (row && row.id !== last?.id) {
      window.__rowsPainted.push({ id: row.id, top: row.top });
    }
    frame(() => port2.postMessage(0));
  };
  frame(() => port2.postMessage(0));
})();`;

/** A list read down and reloaded is not seen at its top first (T-1151). */
async function checkReloadFrame(context, fixture, { rewrites = [] } = {}) {
  const failures = [];
  const measured = {};
  for (const width of [1600, 800]) {
    for (const [kind, path] of [
      ["inbox", "/"],
      ["list", "/projects/alpha?group=none"],
    ]) {
      const where = `${width}:${kind}`;
      const page = await openPage(context, fixture, width, path, { rewrites });
      try {
        const pane = width === 1600 ? "[data-pane-collection]" : null;
        await collectionReady(page, pane ?? "main");
        await evaluate(
          page,
          (selector) => {
            if (selector === null) window.scrollTo(0, 400);
            else document.querySelector(selector).scrollTop = 400;
          },
          pane,
        );
        const { scroll } = await regionAtRest(page, pane);
        const before = await evaluate(page, rowOnTop, "");
        if (scroll < 300 || !before) {
          return {
            failures: [`${where}:scrolled-only-${scroll}`],
            coverage: true,
            measured,
          };
        }
        await page.send("Page.addScriptToEvaluateOnNewDocument", {
          source: FRAMES_LATE,
        });
        await reload(page);
        await collectionReady(page, pane ?? "main");
        await regionAtRest(page, pane);
        const painted = await evaluate(page, () => window.__rowsPainted);
        measured[where] = { before, painted };
        if (painted.length === 0) {
          return {
            failures: [`${where}:no-row-painted`],
            coverage: true,
            measured,
          };
        }
        if (painted[0].id !== before.id) {
          failures.push(
            `${where}:first-painted-${painted[0].id}-not-${before.id}`,
          );
        }
      } finally {
        await page.close();
      }
    }
  }
  return { failures, measured };
}

/**
 * Wait until the scroll of `scroller` (the window's for null) and the height
 * it scrolls over have held for 1.5s, and return both. Longer than the gap
 * between a restore's first placement and the growth after it, which the
 * window's scroll alone, held for 600ms, can straddle.
 */
async function regionAtRest(page, scroller) {
  const read = (selector) => {
    const element =
      selector === null
        ? document.documentElement
        : document.querySelector(selector);
    return {
      scroll: selector === null ? scrollY : element.scrollTop,
      height: element.scrollHeight,
    };
  };
  const deadline = Date.now() + 30_000;
  let last = null;
  let since = Date.now();
  while (Date.now() < deadline) {
    const now = await evaluate(page, read, scroller);
    if (JSON.stringify(now) !== JSON.stringify(last)) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= 1500) return now;
    await sleep(250);
  }
  throw new Error(
    `the scroll never came to rest (last: ${JSON.stringify(last)})`,
  );
}

/** The first row in `scope` wholly below the header, `skip` aside, and its top. */
function rowOnTop(scope = "main", skip = null) {
  for (const row of document.querySelectorAll(`${scope} [data-return-id]`)) {
    if (row.dataset.returnId === skip) continue;
    const box = row.getBoundingClientRect();
    if (box.top < 0) continue;
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + 1,
    );
    if (hit && row.contains(hit)) {
      return { id: row.dataset.returnId, top: box.top, scrollY };
    }
  }
  return null;
}

/** The row `id` in `scope` and its top, or null where it is not drawn. */
function rowAt(id, scope = "main") {
  const row = [...document.querySelectorAll(`${scope} [data-return-id]`)].find(
    (each) => each.dataset.returnId === id,
  );
  return row ? { id, top: row.getBoundingClientRect().top, scrollY } : null;
}

/** Samples, each run of equal ones folded into its first. */
function summarise(samples) {
  return samples.filter(
    (sample, index) =>
      index === 0 ||
      sample.y !== samples[index - 1].y ||
      sample.collection !== samples[index - 1].collection ||
      sample.card !== samples[index - 1].card,
  );
}

/**
 * The collection's scroll layer and the box of content inside it: their
 * widths, the gaps either side of the box within the layer's padding, and
 * where the layer ends.
 */
function contentBox() {
  const layer = document.querySelector("[data-pane-collection]");
  const box = layer.firstElementChild.getBoundingClientRect();
  const outer = layer.getBoundingClientRect();
  const style = getComputedStyle(layer);
  const left =
    outer.left + layer.clientLeft + Number.parseFloat(style.paddingLeft);
  const right =
    outer.left +
    layer.clientLeft +
    layer.clientWidth -
    Number.parseFloat(style.paddingRight);
  return {
    layer: outer.width,
    layerRight: outer.right,
    width: box.width,
    before: box.left - left,
    after: right - box.right,
  };
}

/** `<main>`'s width and the gaps either side of it in the column it is in. */
function mainInColumn() {
  const main = document.querySelector("main");
  let column = main.parentElement;
  while (column && getComputedStyle(column).display === "contents") {
    column = column.parentElement;
  }
  const box = main.getBoundingClientRect();
  const outer = column.getBoundingClientRect();
  return {
    width: box.width,
    before: box.left - outer.left,
    after: outer.right - box.right,
  };
}

/**
 * The inbox and a project's list are a page's width at most and centred in
 * the pane (T-962): at 2560 the content in the collection's scroll layer is
 * 1120px, a page less the layer's padding, with as much room on either side
 * and the scrollbar still at the pane's edge; a card beside the inbox at 2560
 * and at 1600 is 1152px and starts right after the rows, what is left over
 * all on its right (T-1112). At 1280 the inbox fills its layer, and the board at 2560 is
 * not held to a page's width at all.
 */
async function checkCentred(
  context,
  fixture,
  { scripts = [], rewrites = [], artifactDir } = {},
) {
  const failures = [];
  const measured = {};
  const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
  const shot = async (page, name) => {
    if (!artifactDir) return;
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
    });
    const file = resolve(artifactDir, `centred-${name}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    measured[`${name}:file`] = file;
  };
  for (const [name, path] of [
    ["inbox", "/"],
    ["list", "/projects/alpha"],
  ]) {
    const page = await openPage(context, fixture, 2560, path, { rewrites });
    try {
      await collectionReady(page);
      const box = await evaluate(page, contentBox);
      measured[`2560:${name}`] = box;
      if (!near(box.width, CONTENT_MAX - 32)) {
        failures.push(`2560:${name}:width-${box.width}`);
      }
      if (!near(box.before, box.after)) {
        failures.push(`2560:${name}:off-centre-${box.before}-${box.after}`);
      }
      if (!near(box.layerRight, page.layoutWidth)) {
        failures.push(`2560:${name}:layer-ends-at-${box.layerRight}`);
      }
      if (name === "inbox") await shot(page, "2560-inbox");
    } finally {
      await page.close();
    }
  }
  for (const width of [2560, 1600]) {
    const page = await openPage(context, fixture, width, "/", {
      scripts,
      rewrites,
    });
    try {
      await collectionReady(page);
      const row = await evaluate(page, visibleRow, "[data-pane-collection]", 1);
      if (!row) return { failures: [`${width}:no-row`], coverage: true };
      await click(page, row);
      await cardReady(page);
      await sleep(1000);
      const main = await evaluate(page, mainInColumn);
      measured[`${width}:card`] = main;
      if (!near(main.width, CONTENT_MAX)) {
        failures.push(`${width}:card-width-${main.width}`);
      }
      if (!near(main.before, 0)) {
        failures.push(`${width}:card-starts-${main.before}-in`);
      }
      if (width === 2560) await shot(page, "2560-card");
    } finally {
      await page.close();
    }
  }
  // Where the pane is narrower than a page: 212 + 1152 is 1364.
  const narrow = await openPage(context, fixture, 1280, "/", { rewrites });
  try {
    await collectionReady(narrow);
    const box = await evaluate(narrow, contentBox);
    measured["1280:inbox"] = box;
    if (!near(box.width, 1280 - SIDEBAR - 32)) {
      failures.push(`1280:inbox:width-${box.width}`);
    }
  } finally {
    await narrow.close();
  }
  const board = await openPage(
    context,
    fixture,
    2560,
    "/projects/alpha/board",
    {
      rewrites,
    },
  );
  try {
    await until(
      board,
      "the board",
      () => document.querySelector('[data-pane-collection="board"]') !== null,
    );
    await sleep(500);
    const box = await evaluate(board, contentBox);
    measured["2560:board"] = box;
    if (!near(box.layer, 2560 - SIDEBAR) || box.width <= CONTENT_MAX) {
      failures.push(`2560:board:${box.layer}-holds-${box.width}`);
    }
  } finally {
    await board.close();
  }
  return { failures, measured };
}

/** The label chips on each inbox row that wears any, by the row's title. */
function inboxLabels(scope) {
  const rows = [
    ...document.querySelectorAll(`${scope} [data-return-id]`),
  ].filter((row) => row.querySelector('a[href*="/projects/beacon/issues/"]'));
  return rows.map((row) => ({
    title: row.querySelector("a[href*='/issues/']")?.textContent ?? "",
    chips: [...row.querySelectorAll("[title]")]
      .map((chip) => chip.getAttribute("title"))
      .filter((title) => /^(area|kind):/.test(title)),
    edit: row.querySelector('button[aria-label="Edit labels"]') !== null,
  }));
}

/**
 * The inbox's rows wear their labels and the picker to change them, as the
 * list's do (T-962): at 1880 browsing, and in the 424px column beside a card,
 * with a picture of each kept beside the report.
 */
async function checkInboxRow(context, fixture, { artifactDir } = {}) {
  const failures = [];
  const seen = {};
  const page = await openPage(context, fixture, 1880, "/");
  try {
    for (const [name, open] of [
      ["browsing", false],
      ["column", true],
    ]) {
      await collectionReady(page);
      if (open) {
        const row = await evaluate(
          page,
          visibleRow,
          "[data-pane-collection]",
          1,
        );
        if (!row) return { failures: ["no-row"], coverage: true };
        await click(page, row);
        await cardReady(page);
        await sleep(1000);
      }
      const rows = await evaluate(page, inboxLabels, "[data-pane-collection]");
      const width = await evaluate(
        page,
        () =>
          document
            .querySelector("[data-pane-collection]")
            .getBoundingClientRect().width,
      );
      seen[name] = { width, rows };
      if (open && Math.abs(width - COLUMN) > TOLERANCE) {
        return { failures: [`${name}:column-${width}`], coverage: true };
      }
      const wearing = rows.filter((row) => row.chips.length > 0);
      if (wearing.length !== 2) {
        failures.push(`${name}:rows-with-labels-${wearing.length}`);
      }
      if (!rows.every((row) => row.edit)) failures.push(`${name}:no-picker`);
      if (artifactDir) {
        // The beacon group in view, so the picture shows the labelled rows.
        await evaluate(page, () => {
          const link = document.querySelector(
            '[data-pane-collection] a[href="/projects/beacon"]',
          );
          link?.scrollIntoView({ block: "start" });
        });
        await sleep(300);
        const { data } = await page.send("Page.captureScreenshot", {
          format: "png",
        });
        const file = resolve(artifactDir, `inbox-row-${name}.png`);
        writeFileSync(file, Buffer.from(data, "base64"));
        seen[`${name}:file`] = file;
      }
    }
  } finally {
    await page.close();
  }
  return { failures, seen };
}

/**
 * Two more font faces, neither of them there: one with a file to download,
 * and one that only asks the machine for a font no machine has.
 */
/** Run in the page: the groups of these names, where they stand and what they say. */
function groupsNamed(names) {
  return [...document.querySelectorAll("section")].flatMap((section) => {
    const name = section.querySelector("h2")?.textContent.trim() ?? "";
    const known = names.find((each) => name.endsWith(each));
    if (known === undefined) return [];
    const count = section.querySelector(".todou-group-unread-button");
    const { top } = section.getBoundingClientRect();
    return [`${known} at ${Math.round(top)}: ${count?.textContent ?? "-"}`];
  });
}

/** Run in the page: the control under a point, and the row it is in. */
function controlAt(x, y) {
  const control = document.elementFromPoint(x, y)?.closest("button, a");
  const row = control?.closest("li")?.dataset.returnId;
  return `${control?.getAttribute("aria-label") ?? "none"}${row ? ` in row ${row}` : ""}`;
}

/** Run in the page: the middle of the first of these there is. */
function middleOf(selector) {
  const box = document.querySelector(selector)?.getBoundingClientRect();
  return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

let aimedRounds = 0;

/**
 * What the reader aims at stays under the mouse while others change the list
 * it is in, and a press reads what was on the screen (T-1158).
 */
async function checkAimed(context, fixture, { rewrites = [] } = {}) {
  aimedRounds += 1;
  const projects = await fixture.twoProjects(aimedRounds);
  const [below, first] = projects;
  const failures = [];
  const measured = {};
  const move = (page, { x, y }) =>
    page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  /** Goes to it as a hand does, not in one step. */
  const aim = async (page, selector) => {
    const at = await until(page, selector, middleOf, selector);
    await move(page, { x: at.x - 4, y: at.y });
    await move(page, at);
    await sleep(100);
    return at;
  };
  /** Runs `change`, and returns once the page has read what came of it. */
  const changed = async (page, change) => {
    let read = 0;
    page.on("Network.loadingFinished", () => {
      read += 1;
    });
    await change();
    for (let i = 0; i < 50 && read === 0; i++) await sleep(100);
    if (read === 0) throw new Error("the page read nothing after a change");
    await sleep(700);
  };
  const open = async (path) => {
    const page = await openPage(context, fixture, 1600, path, { rewrites });
    await collectionReady(page);
    return page;
  };

  const inbox = await open("/");
  try {
    const names = projects.map(({ name }) => name);
    const at = await aim(
      inbox,
      `button[aria-label="Mark ${first.name} as read"]`,
    );
    const before = await evaluate(inbox, groupsNamed, names);
    await changed(inbox, async () => {
      await fixture.agentComment(first.paths[0]);
      await fixture.agentComment(first.paths[0]);
      await fixture.agentComment(below.paths[0]);
    });
    const held = await evaluate(inbox, groupsNamed, names);
    measured.inbox = { before, held };
    if (!before[0]?.startsWith(first.name)) {
      return { failures: ["inbox:not-first"], coverage: true, measured };
    }
    if (held.join() !== before.join()) failures.push("inbox:moved");
    for (const type of ["mousePressed", "mouseReleased"]) {
      await inbox.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        button: "left",
        clickCount: 1,
      });
    }
    await sleep(800);
    const left = {
      first: await fixture.unreadIn(first.slug),
      below: await fixture.unreadIn(below.slug),
    };
    if (left.first !== 2) failures.push(`inbox:left-${left.first}-not-2`);
    if (left.below !== 5) failures.push(`inbox:other-left-${left.below}-not-5`);
    await move(inbox, { x: at.x, y: 4 });
    await sleep(800);
    const after = await evaluate(inbox, groupsNamed, names);
    Object.assign(measured.inbox, { left, after });
    const top = [`${below.name}`, `${first.name}`];
    if (
      !after[0]?.startsWith(top[0]) ||
      !after[0].endsWith(": 5") ||
      !after[1]?.startsWith(top[1]) ||
      !after[1].endsWith(": 2")
    ) {
      failures.push("inbox:not-caught-up");
    }
  } finally {
    await inbox.close();
  }

  // Unread whatever the press above has read.
  for (const path of below.paths.slice(2)) await fixture.agentComment(path);
  const list = await open(`/projects/${below.slug}`);
  try {
    const at = await aim(list, "[data-return-id] .todou-mark-read-button");
    const before = await evaluate(list, controlAt, at.x, at.y);
    await changed(list, () => fixture.agentComment(below.paths[1]));
    const held = await evaluate(list, controlAt, at.x, at.y);
    measured.list = { before, held };
    if (held !== before) failures.push("list:moved");
  } finally {
    await list.close();
  }

  const board = await open(`/projects/${below.slug}/board`);
  try {
    const at = await aim(board, ".todou-group-unread-button");
    const before = await evaluate(board, controlAt, at.x, at.y);
    await changed(board, () =>
      fixture.readElsewhere(projects.map(({ slug }) => slug)),
    );
    const held = await evaluate(board, controlAt, at.x, at.y);
    measured.board = { before, held };
    if (held !== before) failures.push("board:moved");
  } finally {
    await board.close();
  }
  return { failures, measured };
}

const FONTS_MISSING = `addEventListener("DOMContentLoaded", () => {
  const style = document.createElement("style");
  style.textContent =
    '@font-face { font-family: "Missing Download"; src: local("Missing Download"), url("/api/missing-download.woff2"); }' +
    '@font-face { font-family: "Missing Stand-in"; src: local("Missing Stand-in"); }';
  document.head.append(style);
});`;

/**
 * The inbox under a fault in its fonts, for the self-test: what every check
 * waits on has to stop at the font that failed, and name that one alone.
 */
async function checkFonts(context, fixture, { scripts = [] } = {}) {
  const page = await openPage(context, fixture, 1600, "/", { scripts });
  try {
    await collectionReady(page);
    return { failures: [] };
  } catch (error) {
    const named =
      error.message ===
      "fonts that failed to load: Missing Download normal normal (missing-download.woff2)";
    return { failures: [error.message], coverage: !named };
  } finally {
    await page.close();
  }
}

/** The gutter the root keeps beside it, measured once on a wide page. */
async function measureGutter(context, fixture) {
  const equals = fixture.cookie.indexOf("=");
  const page = await context.newPage({
    viewport: { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false },
    cookie: {
      name: fixture.cookie.slice(0, equals),
      value: fixture.cookie.slice(equals + 1),
      url: fixture.web,
    },
  });
  try {
    await page.navigate(`${fixture.web}/`);
    return await until(page, "the root's gutter", () => {
      if (!document.querySelector("header")) return false;
      const gutter =
        innerWidth - document.documentElement.getBoundingClientRect().width;
      return { gutter: Math.round(gutter) };
    }).then(({ gutter }) => gutter);
  } finally {
    await page.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--keep", "--help", "--self-test"].includes(arg))) {
    console.error("Unknown argument. Try --help.");
    return 2;
  }
  if (args.includes("--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  const keep = args.includes("--keep");
  const selfTest = args.includes("--self-test");
  let stack;
  let exitCode = 0;
  const cases = [];
  const record = (name, result, { fault = false } = {}) => {
    const red = result.failures.length > 0;
    // A fault is caught when its check goes red; one that leaves it green is
    // a check that cannot see what it claims to. Red because the check never
    // reached what it looks at is not caught either.
    const pass = !result.coverage && (fault ? red : !red);
    const entry = { name, status: pass ? "pass" : "fail", fault, ...result };
    cases.push(entry);
    console.log(`CASE ${JSON.stringify(entry)}`);
    if (!pass) exitCode = Math.max(exitCode, fault || result.coverage ? 2 : 1);
  };
  const guard = async (run) => {
    try {
      return await run();
    } catch (error) {
      return {
        failures: [`threw: ${error.message}`],
        coverage: true,
        ...(error.details && { threw: error.details }),
        ...error.partial,
      };
    }
  };
  try {
    stack = await createBrowserStack({ root: ROOT, prefix: `${NAME}-`, keep });
    const fixture = await seed(stack);
    fixture.artifactDir = stack.dir;
    const browser = await startBrowser({
      dir: stack.dir,
      chromium: stack.chromium,
      registerChild: stack.registerChild,
    });
    stack.addCleanup(() => browser.close());
    const context = await browser.newContext();
    try {
      fixture.gutter = await measureGutter(context, fixture);
      console.log(`GUTTER ${fixture.gutter}`);
      record(
        "same-address",
        await guard(() => checkSameAddress(context, fixture)),
      );
      record(
        "clean-hrefs",
        await guard(() => checkCleanHrefs(context, fixture)),
      );
      record("narrow", await guard(() => checkNarrow(context, fixture)));
      record(
        "page",
        await guard(() =>
          checkPage(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record("close", await guard(() => checkClose(context, fixture)));
      record(
        "board-cards",
        await guard(() => checkBoardCards(context, fixture)),
      );
      record(
        "slide",
        await guard(() =>
          checkSlide(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record(
        "cross-project",
        await guard(() =>
          checkCrossProject(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record(
        "card-history",
        await guard(() =>
          checkCardHistory(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record("card-place", await guard(() => checkCardPlace(context, fixture)));
      record("page-place", await guard(() => checkPagePlace(context, fixture)));
      record("resize", await guard(() => checkResize(context, fixture)));
      record(
        "pinned-row",
        await guard(() =>
          checkPinnedRow(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record("row-away", await guard(() => checkRowAway(context, fixture)));
      record(
        "motion",
        await guard(() =>
          checkMotion(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record("theme", await guard(() => checkTheme(context, fixture)));
      record(
        "window-scroll",
        await guard(() => checkWindowScroll(context, fixture)),
      );
      record("paste-ref", await guard(() => checkPasteRef(context, fixture)));
      record(
        "spec-review",
        await guard(() => checkSpecReview(context, fixture)),
      );
      record("pinned", await guard(() => checkPinned(context, fixture)));
      record(
        "list-pinned",
        await guard(() => checkListPinned(context, fixture)),
      );
      record("still", await guard(() => checkStill(context, fixture)));
      record("one-switch", await guard(() => checkOneSwitch(context, fixture)));
      record("capture", await guard(() => checkCapture(context, fixture)));
      record(
        "close-still",
        await guard(() => checkCloseStill(context, fixture)),
      );
      record(
        "close-restyle",
        await guard(() => checkCloseRestyle(context, fixture)),
      );
      record("reload", await guard(() => checkReload(context, fixture)));
      record(
        "reload-frame",
        await guard(() => checkReloadFrame(context, fixture)),
      );
      record(
        "inbox-row",
        await guard(() =>
          checkInboxRow(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record(
        "centred",
        await guard(() =>
          checkCentred(context, fixture, { artifactDir: stack.dir }),
        ),
      );
      record("aimed", await guard(() => checkAimed(context, fixture)));
      if (selfTest) {
        // Each fault must turn its check red, and red for its own reason
        // rather than because the check could not reach what it looks at.
        const caught = (result) =>
          result.coverage ? result : { ...result, coverage: false };
        record(
          "fault-from-dropped",
          caught(
            await guard(() =>
              checkSameAddress(context, fixture, { scripts: [DROP_FROM] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-close-steps-back",
          caught(
            await guard(() =>
              checkSameAddress(context, fixture, {
                scripts: [CLOSE_STEPS_BACK],
              }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-card-replaces-card",
          caught(
            await guard(() =>
              checkCardHistory(context, fixture, {
                scripts: [CARD_REPLACES_CARD],
              }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-card-view-dropped",
          caught(
            await guard(() =>
              checkCardHistory(context, fixture, {
                scripts: [CARD_VIEW_DROPPED],
              }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-1480-a-pixel-short",
          caught(
            await guard(() =>
              checkResize(context, fixture, { scripts: [PIXEL_SHORT] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-list-remounted",
          caught(
            await guard(() => checkResize(context, fixture, { remount: true })),
          ),
          { fault: true },
        );
        record(
          "fault-page-narrower",
          caught(
            await guard(() =>
              checkPage(context, fixture, { scripts: [PAGE_NARROWER] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-card-centred",
          caught(
            await guard(() =>
              checkCentred(context, fixture, { scripts: [CARD_CENTRED] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-page-see-through",
          caught(
            await guard(() =>
              checkSlide(context, fixture, { scripts: [PAGE_SEE_THROUGH] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-href-from-same-address",
          caught(
            await guard(() =>
              checkSameAddress(context, fixture, { scripts: [HREF_FROM] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-href-from-clean-hrefs",
          caught(
            await guard(() =>
              checkCleanHrefs(context, fixture, { scripts: [HREF_FROM] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-editor-late",
          caught(
            await guard(() =>
              checkOneSwitch(context, fixture, { scripts: [NO_STAND_IN] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-column-padded",
          caught(
            await guard(() =>
              checkListPinned(context, fixture, { scripts: [COLUMN_PADDED] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-group-gap",
          caught(
            await guard(() =>
              checkListPinned(context, fixture, { scripts: [GROUP_GAP] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-mirror-late",
          caught(
            await guard(() =>
              checkStill(context, fixture, { scripts: [MIRROR_LATE] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-close-leaves",
          caught(
            await guard(() =>
              checkStill(context, fixture, { scripts: [CLOSE_LEAVES] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-selection-on-root",
          caught(
            await guard(() =>
              checkCloseRestyle(context, fixture, {
                scripts: [SELECTION_ON_ROOT],
              }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-named-throughout",
          caught(
            await guard(() =>
              checkTheme(context, fixture, { scripts: [NAMED_THROUGHOUT] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-font-missing",
          caught(
            await guard(() =>
              checkFonts(context, fixture, { scripts: [FONTS_MISSING] }),
            ),
          ),
          { fault: true },
        );
        record(
          "fault-root-restyle-in-update",
          caught(
            await guard(() =>
              checkCloseRestyle(context, fixture, {
                scripts: [ROOT_RESTYLE_IN_UPDATE],
              }),
            ),
          ),
          { fault: true },
        );
        // The faults in the app's own modules: one that never found its
        // string was never injected, which is not the check's to answer for.
        const rewritten = async (check, rewrite) => {
          const result = caught(
            await guard(() => check(context, fixture, { rewrites: [rewrite] })),
          );
          return rewrite.applied
            ? result
            : { ...result, failures: ["fault-not-injected"], coverage: true };
        };
        record(
          "fault-router-top",
          await rewritten(checkOneSwitch, {
            module: "card-transition.ts",
            from: 'if (settle?.kind === "card") topBeforeRender(host._scroll);',
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-collection-restored",
          await rewritten(checkCloseStill, {
            module: "scroll-restoration.ts",
            from: 'return "manual";',
            to: 'return "auto";',
          }),
          { fault: true },
        );
        record(
          "fault-content-unbounded",
          await rewritten(checkCentred, {
            module: "app-pane.tsx",
            from: "maxWidth: contentMaxWidth - 32",
            to: 'maxWidth: "none"',
          }),
          { fault: true },
        );
        record(
          "fault-collection-still",
          await rewritten(checkMotion, {
            module: "router.tsx",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: the router's source, as served.
            from: "`${collectionShift(width, tier, shell)}px`",
            to: '"0px"',
          }),
          { fault: true },
        );
        record(
          "fault-no-capture-wait",
          await rewritten(checkCapture, {
            module: "card-transition.ts",
            from: "await afterCapture();",
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-restore-not-held",
          await rewritten(checkReload, {
            module: "use-return-view.ts",
            from: "if (hold?.restore === owedTo) hold.watch();",
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-restore-a-frame-late",
          await rewritten(checkReloadFrame, {
            module: "use-return-view.ts",
            from: "awaitingSettle() || hasRendered(router.state)",
            to: "awaitingSettle()",
          }),
          { fault: true },
        );
        record(
          "fault-reads-at-render",
          await rewritten(checkOneSwitch, {
            module: "router.tsx",
            from: "readOpeningCard(queryClient, opening)",
            to: "undefined",
          }),
          { fault: true },
        );
        record(
          "fault-no-reads-wait",
          await rewritten(checkOneSwitch, {
            module: "card-transition.ts",
            from: "if (ready !== undefined) await Promise.race([ready, wait]);",
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-questions-read-again",
          await rewritten(checkOneSwitch, {
            module: "use-question-landing.ts",
            from: "openingQuestions(slug, issueNumber) ??",
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-question-waits-for-read",
          await rewritten(checkOneSwitch, {
            module: "use-timeline-anchor.ts",
            from: "if (el === null && request &&",
            to: "if (request &&",
          }),
          { fault: true },
        );
        record(
          "fault-board-measured-undrawn",
          await rewritten(checkBoardCards, {
            module: "board.tsx",
            from: "scroller !== null && scroller.clientWidth > 0",
            to: "scroller !== null",
          }),
          { fault: true },
        );
        record(
          "fault-row-kept-on-close",
          await rewritten(checkPinnedRow, {
            module: "inbox-panel.tsx",
            // The old condition: with no card open, the row stays. Only
            // taking `current === null` out would call `isCard` on null.
            from: "current === null || !isCard(next.item, current)",
            to: "(current !== null && !isCard(next.item, current))",
          }),
          { fault: true },
        );
        record(
          "fault-pin-no-fallback",
          await rewritten(checkPinnedRow, {
            module: "app-pane.tsx",
            from: "const after = pinned.after === null ? null : find(pinned.after);",
            to: "return null;",
          }),
          { fault: true },
        );
        record(
          "fault-labels-after-pin",
          await rewritten(checkPinnedRow, {
            module: "app-pane.tsx",
            from: "placeAboveLines(root);",
            to: "void 0;",
          }),
          { fault: true },
        );
        record(
          "fault-row-away-kept",
          await rewritten(checkRowAway, {
            module: "app-pane.tsx",
            from: "return box.bottom > top && box.top < bottom;",
            to: "return true;",
          }),
          { fault: true },
        );
        record(
          "fault-page-place-ignored",
          await rewritten(checkPagePlace, {
            module: "use-window-place.ts",
            from: "if (place === null) return;",
            to: "return;",
          }),
          { fault: true },
        );
        record(
          "fault-place-ignored",
          await rewritten(checkCardPlace, {
            module: "use-card-place.ts",
            from: "useState(placeHere)",
            to: "useState(null)",
          }),
          { fault: true },
        );
        record(
          "fault-place-not-held",
          await rewritten(checkCardPlace, {
            module: "window-hold.ts",
            from: "const controller = new AbortController();",
            to: "return () => {}; const controller = new AbortController();",
          }),
          { fault: true },
        );
        record(
          "fault-end-dropped",
          await rewritten(checkCardPlace, {
            module: "use-card-place.ts",
            from: "return place?.card === card ? place : null;",
            to: "return place?.card === card ? { ...place, end: false } : null;",
          }),
          { fault: true },
        );
        record(
          "fault-anchor-jumps-again",
          await rewritten(checkWindowScroll, {
            module: "return-view-history.ts",
            from: "__hashScrollIntoViewOptions: false",
            to: "__hashScrollIntoViewOptions: undefined",
          }),
          { fault: true },
        );
        record(
          "fault-list-not-held",
          await rewritten(checkAimed, {
            module: "held-lists.ts",
            from: "holds.set(client, hold);",
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-list-held-for-good",
          await rewritten(checkAimed, {
            module: "use-list-hold.ts",
            from: "letGo?.();",
            to: "",
          }),
          { fault: true },
        );
        record(
          "fault-read-to-now",
          await rewritten(checkAimed, {
            module: "reads.ts",
            from: "up_to: vars.upTo,",
            to: "",
          }),
          { fault: true },
        );
      }
    } finally {
      await context.close();
    }
  } catch (error) {
    exitCode = 2;
    cases.push({
      name: "runner-error",
      status: "fail",
      error: error.stack ?? String(error),
    });
    console.error(`${NAME}: ${error.stack ?? error}`);
  } finally {
    if (stack) {
      if (exitCode !== 0 && !keep) {
        stack.keep = {
          remove: ["attachments", "chrome", "db"],
          message: `kept failure artifacts: ${stack.dir}`,
        };
      }
      try {
        await stack.cleanup();
      } catch (error) {
        exitCode = 2;
        cases.push({
          name: "cleanup-error",
          status: "fail",
          error: error.stack ?? String(error),
        });
      }
    }
  }
  const report = {
    name: NAME,
    status: exitCode === 0 ? "pass" : "fail",
    exitCode,
    versions: stack?.versions ?? null,
    cases,
  };
  console.log(`REPORT ${JSON.stringify(report)}`);
  if (stack?.dir && existsSync(stack.dir)) {
    writeFileSync(
      resolve(stack.dir, `${NAME}-report.json`),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  }
  return exitCode;
}

process.exitCode = await main();
