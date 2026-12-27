/** Unit 10: references in text, their previews, and a file on a page of its own. */
import { png } from "../lib/seeding.mjs";

const A = "/projects/alpha";
const MOUSE = ["mouse-1280-light", "mouse-700-dark"];
/** Too narrow for the sidebar, which is then behind a button. */
const NARROW = ["mouse-700-dark", "touch-390-dark", "touch-820-light"];
/** Slug and prefix are each cut before a comment's reference wraps. */
const LONG = {
  slug: "a-project-whose-name-is-cut",
  prefix: "LONGER_THAN_MOST_ARE",
};

/** What the three previews share, and a part of a mail in a tab of its own. */
export const sheets = ["hover-card", "mail-page", "mail-part"];

const IMAGE = (name, words = "") => `![${words}](https://example.com/${name})`;
const IMAGES = [
  "An image with a line of its own, named and not:",
  IMAGE("one.png", "A picture"),
  `${IMAGE("two.png")}\nWords on the line under it.`,
  `In ${IMAGE("three.png", "a sentence")} here, and in [${IMAGE("four.png", "a link")} with words](https://example.com/run).`,
  `[${IMAGE("five.png", "a link of its own")}](https://example.com/run)`,
  `- ${IMAGE("six.png", "in a list")}\n- words and ${IMAGE("seven.png")}`,
  `| a | b |\n|---|---|\n| ${IMAGE("eight.png")} | words ${IMAGE("nine.png")} |`,
  '```mermaid\nflowchart LR\n  A@{ img: "https://example.com/ten.png", label: "Ten" } --> B@{ img: "https://example.com/eleven.png", label: "Eleven" }\n```',
].join("\n\n");

export async function seed(kit, { 0: { agent, labels, me } }) {
  const { call } = kit;
  const open = async (input, slug = "alpha", as = call) =>
    (await as("POST", `/projects/${slug}/issues`, input)).number;
  const say = async (number, body, { slug = "alpha", as = agent.call } = {}) =>
    (await as("POST", `/projects/${slug}/issues/${number}/comments`, { body }))
      .id;

  await call("POST", "/projects", {
    slug: LONG.slug,
    name: "Cut short",
    description: "",
  });
  await call("PUT", `/projects/${LONG.slug}/references/format`, {
    prefix: LONG.prefix,
  });
  const far = await open({ title: "A card far away" }, LONG.slug);
  const further = await say(far, "Far.", { slug: LONG.slug, as: call });
  const beacon = await open({ title: "A card of Beacon" }, "beacon");
  const lit = await say(beacon, "Over here.", { slug: "beacon" });

  const target = await open({
    title:
      "A card that others name, with a title longer than a chip shows of one",
    body: "What it is about, with ALP-1 in it.\n\n- a list\n- of **two**",
    label_ids: labels.map(({ id }) => id),
    assignee_ids: [me.id, agent.id],
  });
  const word = await say(
    target,
    "A comment that others name, on @claude-agent.",
  );
  const hidden = await say(target, "One that is put away.");
  await call("POST", `${A}/issues/${target}/comments/hide`, {
    hidden: true,
    comment_ids: [hidden],
  });
  const bare = await open(
    { title: "A card without a word" },
    "alpha",
    agent.call,
  );
  const untitled = await open({ body: "The first line of a card without one" });
  const gone = await open({ title: "A card in the trash" });

  const refs = await open({ title: "References everywhere", body: "x" });
  const own = await say(refs, "The first comment here.");
  const card = `ALP-${target}`;
  const all = `${card}, #comment-${word}, beacon/BEA-${beacon} and @claude-agent`;
  const farComment = `${LONG.slug}/${LONG.prefix}-${far}#comment-${further}`;
  const body = [
    `# ${card} and @claude-agent in a heading`,
    `## #comment-${word} and beacon/BEA-${beacon}`,
    `### ALP-${untitled} and @${me.login}`,
    `A paragraph with ${all}, between words that wrap around them on any window there is.`,
    `The same again: ${all}, and ALP-${untitled}, ALP-${bare}, ALP-${gone}, ALP-99999 and @nobody.`,
    `This card, ALP-${refs}, and again ALP-${refs}, with #comment-${own} on it.`,
    `Comments elsewhere: ${card}#comment-${word}, beacon/BEA-${beacon}#comment-${lit}, ${farComment} and one put away, #comment-${hidden}.`,
    `- ${all}\n- **${card}** and *#comment-${word}*`,
    `| a | b |\n|---|---|\n| ${card} | words, ${all} |\n| #comment-${word} | ${farComment} |`,
    `> A quote with ${all}.`,
    `${"> ".repeat(14)}${farComment}`,
    `<details open><summary>${card} in a summary</summary>\n\nInside, #comment-${word}.\n\n</details>`,
  ];
  await call("PATCH", `${A}/issues/${refs}`, { body: body.join("\n\n") });
  await say(refs, `See ${all}.`);
  // Named from a comment, here and in another project.
  await say(bare, `See ${card}.`);
  await say(beacon, `See alpha/${card}.`, { slug: "beacon" });
  await call("DELETE", `${A}/issues/${gone}`);
  for (const [version, files] of [
    `# References\n\nA line that goes, with ${all}.\n\nA line that stays, with ${all}.\n`,
    `# References\n\nA line that stays, with ${all}.\n\nOne that is new, with ${all}.\n`,
  ].entries()) {
    await agent.call("POST", `${A}/issues/${refs}/spec/push`, {
      message: `v${version + 1}`,
      files: [{ path: "refs.md", body: files }],
    });
  }

  const held = await open({ title: "A card that waits for four others" });
  const trashed = await open({ title: "A blocker in the trash" });
  for (const ref of [
    card,
    `beacon/BEA-${beacon}`,
    `ALP-${trashed}`,
    `ALP-${bare}`,
  ]) {
    await call("POST", `${A}/issues/${held}/blocked-by`, { ref });
  }
  await call("DELETE", `${A}/issues/${trashed}`);

  const images = await open({ title: "Images of others", body: IMAGES });
  const file = (name, type, body) =>
    kit.upload("alpha", target, name, type, body);
  return {
    target,
    word,
    hidden,
    bare,
    untitled,
    refs,
    held,
    images,
    html: await file(
      "a page with a name that is cut short on a window as narrow as a phone's.html",
      "text/html",
      "<p>A page of somebody else's.</p>",
    ),
    pdf: await file("one.pdf", "application/pdf", "%PDF-1.4\n%%EOF\n"),
    face: await file("face.png", "image/png", png(40, 40, [70, 110, 180], 0.4)),
  };
}

export function pages({ 0: { cards }, 10: own }) {
  const card = (number) => `${A}/issues/${number}`;
  const page = (name, path, more) => ({ name: `u10-${name}`, path, ...more });
  const all = (name, path, more) => page(name, path, { tall: true, ...more });
  const issue = (number, what) => ({
    url: new RegExp(`^${card(number)}(\\?|$)`),
    ...what,
  });
  const many = (what) => ({
    url: /^\/projects\/[\w-]+\/issues\?.*numbers=/,
    ...what,
  });
  const each = (change) =>
    many({ change: (list) => ({ ...list, items: list.items.map(change) }) });
  const prefers = (prefs) => ({
    url: /^\/me\/prefs/,
    change: (stored) => ({ ...stored, ...prefs }),
  });
  const refAfter = prefers({ ref_placement_reference: "after" });
  /** A kind of status that a later server has. */
  const odd = each((item) => ({
    ...item,
    status: { ...item.status, category: "someday" },
  }));
  const missing = {
    status: 404,
    json: { error: { code: "not_found", message: "" } },
  };
  // A refusal the client takes at once; a 500 it asks about twice more.
  const refused = {
    status: 403,
    json: { error: { code: "forbidden", message: "Not for you." } },
  };

  /** Opens the preview of a link and goes into it, so that it stays. */
  const over = (selector) => [
    { hover: selector },
    { hover: ".orz-hover-card-content" },
  ];
  const hover = (name, selector, more) =>
    page(`hover-${name}`, card(own.refs), {
      env: MOUSE,
      acts: over(selector),
      ...more,
    });
  const chip = (number) => `a[data-ref-chip][data-issue-link="${number}"]`;
  const comment = (id) => `a[data-comment-link="${id}"]`;
  const waits = '[role=img][title^="waiting for 4"]';

  const load = { click: /^load all/i, among: "button" };
  const proxied = {
    url: /^\/version/,
    change: (version) => ({
      ...version,
      external_content: { image_proxy: true, trusted_origins: [] },
    }),
  };
  const refusing = {
    method: "POST",
    url: /\/external-image-urls$/,
    ...refused,
  };
  const file = ({ id }) => `${A}/attachments/${id}`;
  const attachment = ({ id }, what) => ({
    url: new RegExp(`/attachments/${id}(\\?|$)`),
    ...what,
  });
  const details = { click: /^details$/i, among: "button", in: NARROW };

  return [
    all("refs", card(own.refs)),
    all("refs-plain", card(own.refs), {
      routes: [
        prefers({
          boxed_ref_links: false,
          truncate_ref_title: false,
          show_repeated_ref_title: true,
          ref_placement_reference: "after",
        }),
      ],
    }),
    all("refs-boxed-after", card(own.refs), {
      routes: [
        prefers({
          show_repeated_ref_title: true,
          ref_placement_reference: "after",
        }),
      ],
    }),
    all("refs-plain-before", card(own.refs), {
      routes: [prefers({ boxed_ref_links: false })],
    }),
    all("refs-odd", card(own.refs), { routes: [odd] }),
    all("refs-unread", card(own.refs), {
      routes: [many(missing), issue(own.target, missing)],
    }),
    all("refs-faces", card(own.refs), {
      routes: [
        prefers({ user_avatar_fallback: "colorful_text" }),
        {
          url: /^\/projects\/alpha\/members/,
          change: (members) =>
            members.map((member) =>
              member.user.kind === "machine"
                ? {
                    ...member,
                    user: { ...member.user, avatar_url: own.face.href },
                  }
                : member,
            ),
        },
      ],
    }),
    all(
      "refs-compared",
      `${card(own.refs)}/spec?v=2&compare=1&view=rendered&file=refs.md`,
    ),
    all("named", card(own.target)),
    all("named-after", card(own.target), { routes: [refAfter] }),
    all("named-odd", card(own.target), { routes: [odd] }),
    all("named-unread", card(own.target), {
      routes: [many(missing), issue(own.refs, missing)],
    }),

    hover("issue", chip(own.target)),
    hover("issue-bare", chip(own.bare)),
    hover("issue-untitled", chip(own.untitled)),
    hover("issue-loading", chip(own.target), {
      loading: true,
      routes: [issue(own.target, { hold: true })],
    }),
    hover("comment", comment(own.word)),
    hover("comment-hidden", comment(own.hidden)),
    page("hover-blocked", A, { env: MOUSE, acts: over(waits) }),
    page("hover-blocked-unseen", A, {
      env: MOUSE,
      acts: over(waits),
      routes: [
        {
          url: /^\/projects\/alpha\/issues\?/,
          change: (list) => ({
            ...list,
            items: list.items.map((item) =>
              item.number === own.held
                ? {
                    ...item,
                    blocked_by: item.blocked_by.map((edge, n) =>
                      n > 0
                        ? edge
                        : {
                            ...edge,
                            project_id: null,
                            project: null,
                            number: null,
                            ref: null,
                            hidden: true,
                          },
                    ),
                  }
                : item,
            ),
          }),
        },
      ],
    }),
    page("hover-blocks", A, {
      env: MOUSE,
      acts: over('[role=img][title^="blocking "]'),
    }),

    all("images", card(own.images)),
    all("images-loading", card(own.images), {
      routes: [proxied],
      acts: [load],
    }),
    all("images-failed", card(own.images), {
      routes: [proxied, refusing],
      acts: [load],
    }),
    page("images-viewer", card(own.images), {
      acts: [{ click: /open in the viewer/i, among: "button,a" }],
    }),
    page("images-viewer-failed", card(own.images), {
      routes: [proxied, refusing],
      acts: [load, { click: /open in the viewer/i, among: "button,a" }],
    }),

    page("frame", file(own.html)),
    page("frame-pdf", file(own.pdf)),
    page("frame-untitled", file(own.html), {
      routes: [
        issue(own.target, {
          change: (it) => ({ ...it, title: "", body_preview: "A first line" }),
        }),
      ],
    }),
    page("frame-loose", file(own.html), {
      routes: [
        attachment(own.html, {
          change: (it) => ({ ...it, issue_number: null }),
        }),
      ],
    }),
    page("frame-missing", `${A}/attachments/99999`),
    page("frame-failed", file(own.html), {
      routes: [attachment(own.html, refused)],
    }),

    page("bulk", card(cards[1]), {
      acts: [
        details,
        { click: /^edit metadata$/i, among: "button" },
        { click: /^bulk$/i, among: "[role=tab]" },
        { click: "[role=dialog] .cm-content" },
        { type: "# words of the editor's own\nspace/key = value\n" },
      ],
    }),
  ];
}

/** A part of a mail is at an address that dies with the tab the mail is in. */
export const tested = [
  ".todou-mail-page .orz-mail-message-header",
  ".todou-mail-part",
].map((rule) => ({ rule, test: "mail-part-page.test.tsx" }));
