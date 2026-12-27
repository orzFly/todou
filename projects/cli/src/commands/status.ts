import type {
  Status,
  StatusCategory,
  StatusCreateInput,
  StatusUpdateInput,
  TodouClient,
} from "@todou/shared";
import { CANONICAL_STATUSES, TodouError } from "@todou/shared";
import { Command, Option } from "clipanion";
import { ProjectCommand } from "../api-command.ts";
import { CliError } from "../errors.ts";
import { inline, table } from "../format.ts";
import { byName, resolveStatus } from "../resolve.ts";
import { shellArg } from "../shell-arg.ts";

/** The board order the server uses everywhere: (position, id). */
function boardOrder(statuses: Status[]): Status[] {
  return statuses
    .slice()
    .sort((a, b) => a.position - b.position || a.id - b.id);
}

function parseCategory(raw: string): StatusCategory {
  if (raw !== "open" && raw !== "closed") {
    throw new CliError(`invalid category "${raw}"`, "use open or closed");
  }
  return raw;
}

type Shift = { status: Status; position: number };
type Placement = { position: number; shifts: Shift[] };

function anchorRef(
  before: string | undefined,
  after: string | undefined,
): string | undefined {
  if (before !== undefined && after !== undefined) {
    throw new CliError(
      "--before and --after are mutually exclusive",
      "pass only one of them",
    );
  }
  return before ?? after;
}

/**
 * Plan placing a row at `index` within `others` (board-sorted, the row
 * itself excluded). The server's create/patch never move neighbors and ties
 * sort by id, so the plan claims the slot right after the left neighbor and
 * pushes the right-hand run up one by one until an existing gap absorbs it.
 */
function planPlacement(others: Status[], index: number): Placement {
  const left = others[index - 1];
  const position = left === undefined ? 0 : left.position + 1;
  const shifts: Shift[] = [];
  let watermark = position;
  for (const status of others.slice(index)) {
    // Positions ascend in board order: the first gap clears all the rest.
    if (status.position > watermark) break;
    watermark += 1;
    shifts.push({ status, position: watermark });
  }
  return { position, shifts };
}

async function applyShifts(
  client: TodouClient,
  project: string,
  shifts: Shift[],
): Promise<void> {
  for (const shift of shifts) {
    await client.updateStatus(project, shift.status.id, {
      position: shift.position,
    });
    shift.status.position = shift.position;
  }
}

export class StatusListCommand extends ProjectCommand {
  static paths = [["status", "list"]];
  static usage = Command.Usage({ description: "List the project's statuses" });

  protected async run(client: TodouClient): Promise<void> {
    const statuses = await client.listStatuses(this.requireProject());
    this.output(statuses, () =>
      table(
        boardOrder(statuses).map((s) => [
          `  ${inline(s.name)}`,
          s.category,
          s.color,
          s.is_default ? "default" : "",
          // Only an open status acts on it (T-1001).
          s.category === "open" && s.remind_once ? "reminds only once" : "",
        ]),
      ),
    );
  }
}

export class StatusCreateCommand extends ProjectCommand {
  static paths = [["status", "create"]];
  static usage = Command.Usage({ description: "Create a status" });

  name = Option.String("--name", { required: true });
  category = Option.String("--category", {
    required: true,
    description: "open or closed",
  });
  color = Option.String("--color", {
    description: "#rrggbb (API default otherwise)",
  });
  before = Option.String("--before", {
    description: "Place it before this status",
  });
  after = Option.String("--after", {
    description: "Place it after this status",
  });
  remindOnce = Option.Boolean("--remind-once", {
    description:
      "Pending specs and open questions on its cards remind each reader once",
  });

  protected async run(client: TodouClient): Promise<void> {
    const project = this.requireProject();
    const category = parseCategory(this.category);

    const anchorName = anchorRef(this.before, this.after);
    let placement: Placement | undefined;
    if (anchorName !== undefined) {
      const sorted = boardOrder(await client.listStatuses(project));
      const anchor = byName(sorted, anchorName, "status");
      const anchorIndex = sorted.findIndex((s) => s.id === anchor.id);
      placement = planPlacement(
        sorted,
        this.before !== undefined ? anchorIndex : anchorIndex + 1,
      );
    }

    // StatusCreateInput is the parsed shape where the color default is
    // already applied; the wire accepts the pre-parse shape with it omitted.
    const status = await client.createStatus(project, {
      name: this.name,
      category,
      ...(this.color !== undefined ? { color: this.color } : {}),
      ...(placement === undefined ? {} : { position: placement.position }),
      ...(this.remindOnce === undefined
        ? {}
        : { remind_once: this.remindOnce }),
    } as StatusCreateInput);
    if (placement !== undefined) {
      await applyShifts(client, project, placement.shifts);
      if (placement.shifts.length > 0) {
        this.note(
          `made room by moving ${placement.shifts
            .map((s) => inline(s.status.name))
            .join(", ")}`,
        );
      }
    }
    this.output(
      status,
      () =>
        `created status ${inline(status.name)} (${status.category}, ${status.color}) at position ${status.position}`,
    );
  }
}

export class StatusEditCommand extends ProjectCommand {
  static paths = [["status", "edit"]];
  static usage = Command.Usage({
    description: "Rename, restyle, reorder, or make a status the default",
  });

  statusName = Option.String({ required: true });
  name = Option.String("--name");
  category = Option.String("--category", { description: "open or closed" });
  color = Option.String("--color");
  before = Option.String("--before", {
    description: "Move it before this status",
  });
  after = Option.String("--after", {
    description: "Move it after this status",
  });
  isDefault = Option.Boolean("--default", {
    description: "New issues land here (--no-default clears it)",
  });
  remindOnce = Option.Boolean("--remind-once", {
    description:
      "Pending specs and open questions on its cards remind each reader once (--no-remind-once turns it off)",
  });

  protected async run(client: TodouClient): Promise<void> {
    const project = this.requireProject();
    const anchorName = anchorRef(this.before, this.after);

    const input: StatusUpdateInput = {};
    if (this.name !== undefined) input.name = this.name;
    if (this.category !== undefined) {
      input.category = parseCategory(this.category);
    }
    if (this.color !== undefined) input.color = this.color;
    if (this.isDefault !== undefined) input.is_default = this.isDefault;
    if (this.remindOnce !== undefined) input.remind_once = this.remindOnce;
    if (Object.keys(input).length === 0 && anchorName === undefined) {
      throw new CliError(
        "nothing to change",
        "pass --name, --category, --color, --before/--after, --default, or --remind-once",
      );
    }

    const sorted = boardOrder(await client.listStatuses(project));
    const target = byName(sorted, this.statusName, "status");

    let shifts: Shift[] = [];
    if (anchorName !== undefined) {
      const anchor = byName(sorted, anchorName, "status");
      if (anchor.id === target.id) {
        throw new CliError(
          `cannot move "${target.name}" relative to itself`,
          "anchor --before/--after on a different status",
        );
      }
      const others = sorted.filter((s) => s.id !== target.id);
      const anchorIndex = others.findIndex((s) => s.id === anchor.id);
      const placement = planPlacement(
        others,
        this.before !== undefined ? anchorIndex : anchorIndex + 1,
      );
      input.position = placement.position;
      shifts = placement.shifts;
    }

    const status = await client.updateStatus(project, target.id, input);
    await applyShifts(client, project, shifts);
    this.output(
      status,
      () =>
        `updated status ${inline(status.name)} (${status.category}, ${status.color})${
          status.is_default ? " — default" : ""
        }`,
    );
  }
}

export class StatusDeleteCommand extends ProjectCommand {
  static paths = [["status", "delete"]];
  static usage = Command.Usage({
    description: "Delete a status (refused while issues still use it)",
  });

  statusName = Option.String({ required: true });

  protected async run(client: TodouClient): Promise<void> {
    const project = this.requireProject();
    const target = await resolveStatus(client, project, this.statusName);
    try {
      await client.deleteStatus(project, target.id);
    } catch (error) {
      if (error instanceof TodouError && error.status === 409) {
        throw new CliError(
          inline(error.message),
          `find them with \`todou issue list --status ${shellArg(target.name)}\`, then \`todou issue edit <n> --status <other>\``,
        );
      }
      throw error;
    }
    this.note(`deleted status ${inline(target.name)}`);
  }
}

export class StatusInitCommand extends ProjectCommand {
  static paths = [["status", "init"]];
  static usage = Command.Usage({
    description:
      "Apply the canonical status set (Backlog → … → Done, Invalid) to an existing project: create what is missing, sync colors, set an unset block clear line",
  });

  protected async run(client: TodouClient): Promise<void> {
    const project = this.requireProject();
    const board = boardOrder(await client.listStatuses(project));
    const created: Status[] = [];
    const recolored: Status[] = [];
    let previous: Status | undefined;
    for (const canonical of CANONICAL_STATUSES) {
      const existing = board.find(
        (s) => s.name.toLowerCase() === canonical.name.toLowerCase(),
      );
      if (existing !== undefined) {
        if (existing.color.toLowerCase() !== canonical.color.toLowerCase()) {
          const updated = await client.updateStatus(project, existing.id, {
            color: canonical.color,
          });
          existing.color = updated.color;
          recolored.push(existing);
        }
        // Category is left alone even when it disagrees: flipping one moves
        // every issue in it across the --open/--closed divide, so it stays a
        // human decision.
        if (existing.category !== canonical.category) {
          this.note(
            `${inline(existing.name)} is ${existing.category}, canonical is ${canonical.category} — left unchanged`,
          );
        }
        previous = existing;
        continue;
      }
      // Each missing status goes right after its canonical predecessor, so
      // pre-existing custom statuses keep their relative order.
      const prev = previous;
      const index =
        prev === undefined ? 0 : board.findIndex((s) => s.id === prev.id) + 1;
      const placement = planPlacement(board, index);
      // An existing status's switch is left to people, like its category.
      const status = await client.createStatus(project, {
        name: canonical.name,
        category: canonical.category,
        color: canonical.color,
        position: placement.position,
        ...(canonical.remind_once ? { remind_once: true } : {}),
      });
      await applyShifts(client, project, placement.shifts);
      board.splice(index, 0, status);
      created.push(status);
      previous = status;
    }

    // Without an explicit default, new issues fall back to the first status
    // by position (T-14) — which init just changed by putting Backlog ahead
    // of Todo. Pin Todo so the effective default stays put.
    const defaultName = CANONICAL_STATUSES.find((s) => s.is_default)?.name;
    let defaulted: Status | undefined;
    if (defaultName !== undefined && !board.some((s) => s.is_default)) {
      const todo = board.find(
        (s) => s.name.toLowerCase() === defaultName.toLowerCase(),
      );
      if (todo !== undefined) {
        defaulted = await client.updateStatus(project, todo.id, {
          is_default: true,
        });
        todo.is_default = true;
      }
    }

    // Same rule as the default: only where nobody has chosen a line yet. A
    // line someone did pick decides when their blocked cards may start, and
    // moving it would re-decide every edge in the project.
    const clearName = CANONICAL_STATUSES.find((s) => s.block_clear)?.name;
    let clearLine: Status | undefined;
    if (
      clearName !== undefined &&
      (await client.getProject(project)).block_clear_status_id == null
    ) {
      const line = board.find(
        (s) => s.name.toLowerCase() === clearName.toLowerCase(),
      );
      if (line !== undefined) {
        await client.updateProject(project, { block_clear_status_id: line.id });
        clearLine = line;
      }
    }

    this.output(
      {
        created: created.map((s) => s.name),
        recolored: recolored.map((s) => s.name),
        block_clear: clearLine?.name ?? null,
        statuses: board,
      },
      () =>
        [
          created.length === 0
            ? "all canonical statuses already exist"
            : `created ${created.map((s) => inline(s.name)).join(", ")}`,
          ...(recolored.length === 0
            ? []
            : [
                `synced colors on ${recolored.map((s) => inline(s.name)).join(", ")}`,
              ]),
          ...(defaulted === undefined
            ? []
            : [`made ${inline(defaulted.name)} the default status`]),
          ...(clearLine === undefined
            ? []
            : [`blocks now clear at ${inline(clearLine.name)} or later`]),
        ].join("\n"),
    );
  }
}
