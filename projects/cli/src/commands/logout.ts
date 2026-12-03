import { type TodouClient, TodouError } from "@todou/shared";
import { Command } from "clipanion";
import { ApiCommand } from "../api-command.ts";
import {
  type CliConfigSet,
  configPath,
  loadCliConfigSet,
  saveCliConfig,
  tildePath,
} from "../config.ts";
import { CliError } from "../errors.ts";
import {
  copiesOutside,
  entryCount,
  findTokenCopies,
  removeTokenCopies,
  type TokenEntry,
} from "../token-copies.ts";

type LogoutResult = {
  /** Whether this run is what revoked the token on the server. */
  revoked: boolean;
  removed: TokenEntry[];
  /** Fragments, or `TODOU_TOKEN`, still holding the now useless token. */
  left: string[];
};

export class LogoutCommand extends ApiCommand {
  static paths = [["logout"]];
  static usage = Command.Usage({
    description: "Revoke the token this CLI uses and remove it from config",
    details:
      "Revokes the token on the server, then deletes every copy of it from ~/.config/todou/config.toml: the default token's key, and any profile holding it. A token the server already rejects is removed all the same. A profile that acts as an agent with the default token holds no token of its own, so for it only the profile is removed and nothing is revoked.",
    examples: [
      ["Log out the default token", "todou logout"],
      ["Log out a profile", "todou logout --profile ci"],
    ],
  });

  protected override sendsActAs(): boolean {
    return false;
  }

  protected async run(client: TodouClient): Promise<number> {
    const env = this.context.env;
    const server = this.ctx.server as string;
    const token = this.ctx.token as string;
    const ownPath = configPath(env);
    const shownPath = tildePath(ownPath, env);
    const set = await loadCliConfigSet(env);

    const profile = this.ctx.tokenProfile;
    const stored =
      profile === undefined
        ? undefined
        : this.config.servers[server]?.tokens[profile];
    if (
      profile !== undefined &&
      typeof stored === "object" &&
      stored.token === undefined
    ) {
      return this.dropBorrowingProfile(set, server, profile);
    }

    let revoked = true;
    try {
      await client.revokeCurrentToken();
    } catch (error) {
      if (!(error instanceof TodouError && error.status === 401)) throw error;
      revoked = false;
    }
    const removed = removeTokenCopies(set.own, token);
    if (removed.length > 0) await saveCliConfig(set.own, env);
    const outside = copiesOutside(
      findTokenCopies(set.files, token),
      ownPath,
      env,
      token,
    );

    this.note(
      `${revoked ? `revoked the token on ${server}` : "the token was already invalid"}; removed ${entryCount(removed.length)} from ${shownPath}`,
    );
    for (const where of outside.shown) {
      this.note(
        `still stored in ${where}; it no longer works — remove it there`,
      );
    }
    this.printResult({ revoked, removed, left: outside.paths });
    return 0;
  }

  /**
   * An act-as profile borrowing the default token has nothing of its own to
   * revoke, and revoking the token it borrows would log out every other
   * profile on it as well.
   */
  private async dropBorrowingProfile(
    { own, files }: CliConfigSet,
    server: string,
    profile: string,
  ): Promise<number> {
    const env = this.context.env;
    const ownPath = configPath(env);
    const definedIn = files
      .filter(
        (f) => f.path !== ownPath && definesProfile(f.doc, server, profile),
      )
      .map((f) => tildePath(f.path, env));
    const ownEntry = own.servers[server];
    if (ownEntry?.tokens[profile] === undefined) {
      throw new CliError(
        `profile "${profile}" is defined in ${definedIn.join(", ")}, which todou never writes`,
      );
    }
    delete ownEntry.tokens[profile];
    await saveCliConfig(own, env);
    this.note(
      `removed profile "${profile}"; it borrowed the default token, which stays valid`,
    );
    for (const where of definedIn) {
      this.note(
        `profile "${profile}" is also defined in ${where}, which todou never writes`,
      );
    }
    this.printResult({
      revoked: false,
      removed: [{ server, entry: `profile:${profile}` }],
      left: [],
    });
    return 0;
  }

  private printResult(result: LogoutResult): void {
    if (this.json) this.output(result, () => "");
  }
}

function definesProfile(
  doc: Record<string, unknown>,
  server: string,
  profile: string,
): boolean {
  const servers = doc.servers as
    | Record<string, { tokens?: Record<string, unknown> } | undefined>
    | undefined;
  return servers?.[server]?.tokens?.[profile] !== undefined;
}
