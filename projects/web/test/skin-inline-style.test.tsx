import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogTitle,
} from "@orz/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@orz/ui/components/hover-card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@orz/ui/components/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@orz/ui/components/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@orz/ui/components/tooltip";
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { todouLook } from "./todou-look.ts";

const SKINS = join(process.cwd(), "src/skins");

const PARTS = [
  "tooltip",
  "popover",
  "hover-card",
  "dropdown-menu",
  "select",
  "dialog",
];

/** The skin's sheets as one: its `skin.css` only imports them. */
const sheetOf = (skin: string) =>
  readdirSync(join(SKINS, skin))
    .filter((file) => file.endsWith(".css") && file !== "skin.css")
    .map((file) => readFileSync(join(SKINS, skin, file), "utf8"))
    .join("\n");

/** Each open, with the part that says it is. */
const LAYERS: Record<string, [part: string, layer: ReactElement]> = {
  tooltip: [
    ".orz-tooltip-arrow",
    <TooltipProvider key="tooltip">
      <Tooltip open>
        <TooltipTrigger>Inbox</TooltipTrigger>
        <TooltipContent>Inbox</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  ],
  popover: [
    ".orz-popover-content",
    <Popover key="popover" open>
      <PopoverTrigger>Labels</PopoverTrigger>
      <PopoverContent>None yet</PopoverContent>
    </Popover>,
  ],
  "hover card": [
    ".orz-hover-card-content",
    <HoverCard key="hover-card" open>
      <HoverCardTrigger>T-1</HoverCardTrigger>
      <HoverCardContent>The importer drops the last row</HoverCardContent>
    </HoverCard>,
  ],
  menu: [
    ".orz-dropdown-menu-sub-content",
    <DropdownMenu key="menu" open>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Copy link</DropdownMenuItem>
        <DropdownMenuSub open>
          <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem>Todo</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>,
  ],
  select: [
    ".orz-select-content",
    <Select key="select" open value="writer">
      <SelectTrigger aria-label="Role">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="writer">writer</SelectItem>
        <SelectItem value="reader">reader</SelectItem>
      </SelectContent>
    </Select>,
  ],
  dialog: [
    ".orz-dialog-content",
    <Dialog key="dialog" open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Delete the card</DialogTitle>
        <DialogBody>Words</DialogBody>
      </DialogContent>
    </Dialog>,
  ],
};

afterEach(cleanup);

/**
 * A style on the tag beats every sheet, and Radix writes some of its own. A
 * skin's rule for the same property does nothing, and nothing says so
 * (T-1147).
 */
describe.each(readdirSync(SKINS))("the skin %s", async (skin) => {
  const container = 1280;
  const plain = await todouLook({ orz: PARTS, container });
  const skinned = await todouLook({
    orz: PARTS,
    container,
    extra: sheetOf(skin),
  });

  it.each(Object.entries(LAYERS))(
    "sets nothing on a %s that its tags set otherwise",
    async (_, [part, layer]) => {
      render(layer);
      await expect.poll(() => document.querySelector(part)).not.toBeNull();
      const lost: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>("[style]")) {
        const before = plain.on(el);
        const after = skinned.on(el);
        for (const prop of Array.from(el.style)) {
          const inline = el.style.getPropertyValue(prop);
          if (after[prop] === before[prop] || after[prop] === inline) continue;
          lost.push(
            `.${el.classList} { ${prop}: ${after[prop]} } loses to ${inline}`,
          );
        }
      }
      expect(lost).toEqual([]);
    },
  );
});
