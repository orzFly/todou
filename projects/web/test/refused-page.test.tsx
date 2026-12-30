import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { type Me, type Project, TodouError } from "@todou/shared";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  projectsQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { router } from "../src/router.tsx";
import {
  restoreAppRouterPage,
  startAtDraftPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { testQueryClient } from "./render.tsx";
import { NO_BORDER, todouLook } from "./todou-look.ts";

/**
 * What a person sees whom the server knows and does not let in (T-1300).
 * `forward` mode answers every request of theirs with one of three 403s; the
 * messages here are the server's own, and none of them may reach the page.
 */

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const project: Project = {
  id: 1,
  slug: "p",
  name: "p",
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: "admin",
};

const SUBJECT = "104273519846120384756";
const noAccount = () =>
  new TodouError(
    403,
    "provision_denied",
    `no account for identity "newcomer" (subject "${SUBJECT}") and auto_create is disabled`,
    { subject: SUBJECT },
  );
const notAdmitted = () =>
  new TodouError(
    403,
    "admission_denied",
    "this identity is not admitted by the auth.forward admission settings (the server log has the reason)",
  );
const deactivated = () =>
  new TodouError(403, "account_disabled", 'account "user" is deactivated');

const NO_ACCOUNT = "You do not have an account on todou";
const PASS_IT_ON =
  "Send this to your administrator. They need it to link you to an account.";
const NO_ACCESS = "You do not have access to todou";
const DEACTIVATED = "This account is deactivated";
const UNREACHED = /Couldn't reach the todou server/;

async function open(signedIn: boolean) {
  const client = testQueryClient();
  if (signedIn) client.setQueryData(meQuery.queryKey, me);
  client.setQueryData(projectsQuery.queryKey, [project]);
  client.setQueryData(projectQuery("p").queryKey, project);
  client.setQueryData(statusesQuery("p").queryKey, []);
  client.setQueryData(labelsQuery("p").queryKey, []);
  client.setQueryData(membersQuery("p").queryKey, []);
  await startAtDraftPage();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return client;
}

async function askAgain(client: QueryClient, queryKey: readonly unknown[]) {
  await act(async () => {
    await client.refetchQueries({ queryKey }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

const heading = () => screen.findByRole("heading", { level: 1 });

afterEach(async () => {
  vi.restoreAllMocks();
  restoreAppRouterPage();
  router.clearCache();
  await router.load();
});

afterAll(teardownAppRouter);

describe("opening the app without being let in", () => {
  it.each([
    ["no account", noAccount, NO_ACCOUNT, SUBJECT],
    ["not admitted", notAdmitted, NO_ACCESS, null],
    ["deactivated", deactivated, DEACTIVATED, null],
  ])(
    "%s: says so, and nothing the server wrote",
    async (_, error, title, subject) => {
      vi.spyOn(api, "me").mockRejectedValue(error());
      await open(false);

      expect((await heading()).textContent).toBe(title);
      expect(document.querySelector("code")?.textContent ?? null).toBe(subject);
      // All of it: a word the server wrote has nowhere to be but here.
      expect(document.body.textContent).toBe(
        `${title}${subject === null ? "" : subject + PASS_IT_ON}Try again`,
      );
      // Every link up there leads to what this person may not read.
      expect(document.querySelector("header")).toBeNull();
    },
  );

  it("stays through its own retry, and gives way once the account is there", async () => {
    const read = vi.spyOn(api, "me").mockRejectedValue(noAccount());
    await open(false);
    const again = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Try again",
    });

    let answer!: (me: Me) => void;
    read.mockImplementationOnce(
      () =>
        new Promise<Me>((resolve) => {
          answer = resolve;
        }),
    );
    fireEvent.click(again);
    await waitFor(() => expect(again.disabled).toBe(true));
    expect(again.isConnected).toBe(true);
    expect((await heading()).textContent).toBe(NO_ACCOUNT);

    await act(async () => answer(me));
    expect(await screen.findByLabelText("Title")).toBeTruthy();
    expect(screen.queryByText(NO_ACCOUNT)).toBeNull();
  });

  it.each([
    ["the proxy's own 403", new TodouError(403, "unknown", "403")],
    ["the proxy's 502", new TodouError(502, "unknown", "502")],
    ["the server's 500", new TodouError(500, "internal", "went wrong")],
    ["no answer", new TypeError("Failed to fetch")],
  ])("%s is still a server that was not reached", async (_, error) => {
    vi.spyOn(api, "me").mockRejectedValue(error);
    await open(false);
    expect(await screen.findByText(UNREACHED)).toBeTruthy();
    expect(screen.getByText(error.message)).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });
});

describe("being shut out while a page is open", () => {
  it("takes the page away once any read of it is refused", async () => {
    const client = await open(true);
    await screen.findByLabelText("Title");
    vi.spyOn(api, "me").mockRejectedValue(deactivated());
    vi.spyOn(api, "getProject").mockRejectedValue(deactivated());

    await askAgain(client, projectQuery("p").queryKey);

    expect(await screen.findByText(DEACTIVATED)).toBeTruthy();
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(document.querySelector("header")).toBeNull();
  });

  it("leaves the account alone where a read is refused for its role", async () => {
    const client = await open(true);
    await screen.findByLabelText("Title");
    const read = vi.spyOn(api, "me").mockRejectedValue(deactivated());
    const refused = vi
      .spyOn(api, "listLabels")
      .mockRejectedValue(new TodouError(403, "forbidden", "requires reader"));

    await askAgain(client, labelsQuery("p").queryKey);

    expect(refused).toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });

  it("does not bring the page back when the server then cannot be reached", async () => {
    const client = await open(true);
    await screen.findByLabelText("Title");
    const read = vi.spyOn(api, "me").mockRejectedValue(deactivated());
    await askAgain(client, meQuery.queryKey);
    expect(await screen.findByText(DEACTIVATED)).toBeTruthy();

    read.mockRejectedValue(new TypeError("Failed to fetch"));
    await askAgain(client, meQuery.queryKey);

    expect(await screen.findByText(UNREACHED)).toBeTruthy();
    expect(screen.getByText("Account unavailable")).toBeTruthy();
    expect(screen.queryByLabelText("Title")).toBeNull();

    read.mockResolvedValue(me);
    await askAgain(client, meQuery.queryKey);
    expect(await screen.findByLabelText("Title")).toBeTruthy();
  });

  it("asks for everything that was refused once the account is let in again", async () => {
    const client = await open(true);
    await screen.findByLabelText("Title");
    const read = vi.spyOn(api, "me").mockRejectedValue(deactivated());
    const labels = vi.spyOn(api, "listLabels").mockRejectedValue(deactivated());
    // One with nothing from before to show, which a page would throw on.
    client.removeQueries({ queryKey: labelsQuery("p").queryKey });
    await act(async () => {
      await client.fetchQuery(labelsQuery("p")).catch(() => undefined);
    });
    expect(await screen.findByText(DEACTIVATED)).toBeTruthy();
    const state = () => client.getQueryState(labelsQuery("p").queryKey);
    expect(state()?.status).toBe("error");

    read.mockResolvedValue(me);
    labels.mockResolvedValue([]);
    await askAgain(client, meQuery.queryKey);

    expect(await screen.findByLabelText("Title")).toBeTruthy();
    await waitFor(() => expect(state()?.status).toBe("success"));
  });

  it("keeps what was being written, and says why it cannot be sent", async () => {
    const client = await open(true);
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "half a thought" },
    });
    vi.spyOn(api, "me").mockRejectedValue(deactivated());
    await askAgain(client, meQuery.queryKey);

    expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe(
      "half a thought",
    );
    const banner = await screen.findByText(DEACTIVATED);
    expect(banner.closest("header")).not.toBeNull();
    expect(screen.queryByText(UNREACHED)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // And still there when the account is let in again.
    vi.spyOn(api, "me").mockResolvedValue(me);
    await askAgain(client, meQuery.queryKey);
    expect(screen.queryByText(DEACTIVATED)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe(
      "half a thought",
    );
  });
});

it("is drawn as the login page's card is", async () => {
  const look = await todouLook();
  vi.spyOn(api, "me").mockRejectedValue(noAccount());
  await open(false);
  const title = await heading();
  const subject = document.querySelector("code") as HTMLElement;
  const passItOn = screen.getByText(PASS_IT_ON);
  for (const media of [{}, { touch: true }, { dark: true }]) {
    expect(look.on(title, media)).toMatchObject(
      look.words("font-heading text-title font-semibold", media),
    );
    expect(look.on(subject, media)).toMatchObject({
      ...look.words(
        "rounded-control bg-groove px-2 py-1 font-mono text-ui-sm",
        media,
      ),
      ...NO_BORDER,
    });
    expect(look.on(passItOn, media)).toMatchObject(
      look.words("text-ui-sm text-muted-foreground", media),
    );
  }
});
