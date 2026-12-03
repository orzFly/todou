import type { TodouClient } from "@todou/shared";
import { Command } from "clipanion";
import { ApiCommand } from "../api-command.ts";
import {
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
  replaceTokenCopies,
} from "../token-copies.ts";

export class TokenRotateCommand extends ApiCommand {
  static paths = [["token", "rotate"]];
  static usage = Command.Usage({
    description: "Replace the secret of the token this CLI uses",
    details:
      "The server issues a new secret for the same token — its name, scopes and expiry stay — and the old one stops working at once. Every copy in ~/.config/todou/config.toml is updated. A copy in a config.*.toml fragment or in TODOU_TOKEN cannot be updated, so the command refuses before contacting the server.",
    examples: [
      ["Rotate the token in use", "todou token rotate"],
      ["Rotate a profile's token", "todou token rotate --profile ci"],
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
    const { own, files } = await loadCliConfigSet(env);

    // Checked before the request: once the server has rotated, the old
    // secret is dead wherever it is still written.
    const outside = copiesOutside(
      findTokenCopies(files, token),
      ownPath,
      env,
      token,
    );
    if (outside.paths.length > 0) {
      throw new CliError(
        `this token is also stored in ${outside.shown.join(", ")}, which todou never writes`,
        "rotate it with `todou api POST /me/token/rotate` and replace every copy yourself",
      );
    }

    const rotated = await client.rotateCurrentToken();
    const updated = replaceTokenCopies(own, token, rotated.token);
    try {
      await saveCliConfig(own, env);
    } catch (error) {
      this.context.stdout.write(`${rotated.token}\n`);
      const reason = error instanceof Error ? error.message : String(error);
      throw new CliError(
        `the server rotated the token, but writing ${shownPath} failed: ${reason}; the new token is printed above — store it yourself`,
      );
    }

    this.note(
      `rotated token ${rotated.name} (${rotated.prefix}…) on ${server}; updated ${entryCount(updated.length)} in ${shownPath}`,
    );
    const profile = this.ctx.tokenProfile;
    const stored =
      profile === undefined
        ? undefined
        : this.config.servers[server]?.tokens[profile];
    if (typeof stored === "object" && stored.token === undefined) {
      this.note(
        `profile "${profile}" borrows the default token; that is the one rotated`,
      );
    }
    if (this.json) {
      this.output(
        {
          id: rotated.id,
          name: rotated.name,
          prefix: rotated.prefix,
          expires_at: rotated.expires_at,
          scopes: rotated.scopes,
        },
        () => "",
      );
    }
    return 0;
  }
}
