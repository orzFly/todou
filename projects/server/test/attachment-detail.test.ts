import { AttachmentDetail } from "@todou/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

type Who = Record<string, string>;

/**
 * `GET …/attachments/{id}` (T-652): what the shell page that frames an
 * attachment reads to link back to its card. It answers under exactly the
 * rules of the blob routes, so each case below has a twin there.
 */
describe("attachment detail", () => {
  let t: TestApp;
  let admin: Who;
  let member: Who;
  /** Another writer in A: a draft is no business of theirs. */
  let other: Who;
  /** A member of A only: may not follow a file that moved to B. */
  let sourceOnly: Who;
  let outsider: Who;
  const A = "detail-a";
  const B = "detail-b";

  const req = (path: string, who: Who, init?: RequestInit) =>
    t.app.request(`/api${path}`, {
      ...init,
      headers: {
        ...(typeof init?.body === "string"
          ? { "content-type": "application/json", ...who }
          : who),
        ...init?.headers,
      },
    });

  const createIssue = async (slug: string, title: string) => {
    const res = await req(`/projects/${slug}/issues`, admin, {
      method: "POST",
      body: JSON.stringify({ title }),
    });
    expect(res.status).toBe(201);
    return (await json(res)).number as number;
  };

  const upload = async (
    slug: string,
    who: Who,
    name: string,
    issueNumber: number | null,
  ) => {
    const form = new FormData();
    form.set("file", new File(["<p>hi</p>"], name, { type: "text/html" }));
    if (issueNumber === null) form.set("draft", "true");
    else form.set("issue_number", String(issueNumber));
    const res = await req(`/projects/${slug}/attachments`, who, {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(201);
    return (await json(res)) as { id: number; url: string };
  };

  beforeAll(async () => {
    t = await makeTestApp("shared");
    admin = { cookie: await t.login() };
    for (const slug of [A, B]) {
      const res = await req("/projects", admin, {
        method: "POST",
        body: JSON.stringify({ slug, name: slug }),
      });
      expect(res.status).toBe(201);
    }
    const people: Record<string, Who> = {};
    for (const key of ["member", "other", "source-only", "outsider"]) {
      const who = await addUserWithToken(t.ctx, `detail-${key}`);
      people[key] = who.headers;
      if (key === "outsider") continue;
      const res = await req(`/projects/${A}/members/${who.user.id}`, admin, {
        method: "PUT",
        body: JSON.stringify({ role: "writer" }),
      });
      expect(res.status).toBe(204);
    }
    member = people.member as Who;
    other = people.other as Who;
    sourceOnly = people["source-only"] as Who;
    outsider = people.outsider as Who;
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("names the card a file is on, with the list's own url", async () => {
    await createIssue(A, "first");
    await createIssue(A, "second");
    const third = await createIssue(A, "third");
    expect(third).toBe(3);
    const file = await upload(A, admin, "login.html", third);

    const res = await req(`/projects/${A}/attachments/${file.id}`, member);
    expect(res.status).toBe(200);
    const detail = AttachmentDetail.parse(await json(res));
    expect(detail.issue_number).toBe(3);
    expect(detail.filename).toBe("login.html");

    const list = await json(
      await req(`/projects/${A}/attachments?issue_number=3`, member),
    );
    const listed = list.find((a: { id: number }) => a.id === file.id);
    expect(detail.url).toBe(listed.url);
  });

  it("shows a draft with no card to its uploader alone", async () => {
    const draft = await upload(A, member, "draft.html", null);

    const mine = await req(`/projects/${A}/attachments/${draft.id}`, member);
    expect(mine.status).toBe(200);
    expect(AttachmentDetail.parse(await json(mine)).issue_number).toBeNull();

    const theirs = await req(`/projects/${A}/attachments/${draft.id}`, other);
    expect(theirs.status).toBe(404);
  });

  it("404s a file on a deleted card, and anyone outside the project", async () => {
    const number = await createIssue(A, "goes to the trash");
    const file = await upload(A, admin, "trash.html", number);

    expect(
      (await req(`/projects/${A}/attachments/${file.id}`, outsider)).status,
    ).toBe(404);

    const deleted = await req(`/projects/${A}/issues/${number}`, admin, {
      method: "DELETE",
    });
    expect(deleted.ok).toBe(true);
    expect(
      (await req(`/projects/${A}/attachments/${file.id}`, member)).status,
    ).toBe(404);
  });

  it("follows a card moved to another project", async () => {
    const number = await createIssue(A, "moves to B");
    const file = await upload(A, admin, "moving.html", number);
    const moved = await req(`/projects/${A}/issues/${number}/move`, admin, {
      method: "POST",
      body: JSON.stringify({ to_project: B }),
    });
    expect(moved.status).toBe(200);
    const to = (await json(moved)).moved_to.number as number;
    const [landed] = await json(
      await req(`/projects/${B}/attachments?issue_number=${to}`, admin),
    );

    const res = await req(`/projects/${A}/attachments/${file.id}`, admin);
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(
      `/api/projects/${B}/attachments/${landed.id}`,
    );

    const gone = await req(`/projects/${A}/attachments/${file.id}`, sourceOnly);
    expect(gone.status).toBe(410);
  });

  it("leaves …/attachments/deleted the list of deleted files", async () => {
    const number = await createIssue(A, "loses a file");
    const file = await upload(A, admin, "removed.html", number);
    const removed = await req(`/projects/${A}/attachments/${file.id}`, admin, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);

    const res = await req(
      `/projects/${A}/attachments/deleted?issue_number=${number}`,
      member,
    );
    expect(res.status).toBe(200);
    const list = await json(res);
    expect(list.map((d: { id: number }) => d.id)).toEqual([file.id]);
  });
});
