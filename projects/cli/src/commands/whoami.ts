import type { TodouClient } from "@todou/shared";
import { Command } from "clipanion";
import { ApiCommand } from "../api-command.ts";
import { displayPath } from "../dir-config.ts";
import { inline } from "../format.ts";

export class WhoamiCommand extends ApiCommand {
  static paths = [["whoami"]];
  static usage = Command.Usage({
    description: "Show the signed-in identity and server",
  });

  protected async run(client: TodouClient): Promise<void> {
    const me = await client.me();
    // Only profiles carry act_as, so only the profile lines take the suffix.
    const acting =
      this.ctx.actAs === undefined ? "" : `, acting as ${this.ctx.actAs}`;
    switch (this.ctx.tokenSource) {
      case "auto-harness":
        this.note(
          `token: profile "${this.ctx.tokenProfile}" (auto-detected harness)${acting}`,
        );
        break;
      case "auto-harness-shared":
        // The detected harness is already printed below, so the useful
        // thing left to say is why the shared profile won over one of
        // that harness' own.
        this.note(
          `token: profile "${this.ctx.tokenProfile}" (auto-detected harness, no profile of its own)${acting}`,
        );
        break;
      case "flag-profile":
      case "env-profile":
        this.note(`token: profile "${this.ctx.tokenProfile}"${acting}`);
        break;
      case "env-token":
        this.note("token: TODOU_TOKEN");
        break;
      default:
        break;
    }
    // "Why is this command hitting project X" is directory discovery's own
    // debugging question, so whoami names the winning source (T-133).
    if (this.ctx.project) {
      const source =
        this.ctx.projectSource === "env"
          ? "TODOU_PROJECT"
          : this.ctx.projectSource === "dir-config" && this.ctx.dirConfig
            ? `directory config ${await displayPath(this.ctx.dirConfig.path, this.context.cwd)}`
            : this.ctx.projectSource === "binding"
              ? `git binding ${this.ctx.remoteUrl}`
              : null;
      this.note(
        source
          ? `project: ${this.ctx.project} (${source})`
          : `project: ${this.ctx.project}`,
      );
    }
    // The deployment probe for new harness detectors: shows what a write
    // from this environment would report, without having to post one.
    if (this.agentContext) {
      // The model is the part most likely to be missing on a host the detector
      // was never run on, so the probe has to show it or it cannot catch a
      // silently degraded lookup (T-120).
      const detail = [
        this.agentContext.session_id &&
          `session ${this.agentContext.session_id}`,
        this.agentContext.model && `model ${this.agentContext.model}`,
      ].filter(Boolean);
      const suffix = detail.length ? ` (${detail.join(", ")})` : "";
      this.note(`detected harness: ${this.agentContext.agent}${suffix}`);
    }
    this.output(
      me,
      () =>
        `${me.login} (${inline(me.display_name)}) · ${me.kind} @ ${this.ctx.server}`,
    );
  }
}
