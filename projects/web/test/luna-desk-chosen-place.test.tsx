import {
  NavList,
  NavListHeading,
  NavListItem,
  NavListLink,
} from "@orz/ui/components/nav-list";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { type Look, todouLook } from "./todou-look.ts";

const look = await todouLook({
  orz: ["nav-list"],
  extra: '@import "./skins/luna-desk/skin.css";',
  container: 200,
});

const rows = (count: number, chosen: number) =>
  ["Potato", "Quill", "Raisin"].slice(0, count).map((name, i) => (
    <NavListItem key={name}>
      <NavListLink href="/" current={i === chosen}>
        {name}
      </NavListLink>
    </NavListItem>
  ));

const chosenOf = (container: HTMLElement): Element => {
  const row = container.querySelector(".orz-nav-list-link[data-current]");
  if (row === null) throw new Error("no row is chosen");
  return row;
};

const px = (value = "0") => {
  const read = /^(-?[\d.]+)(?:px)?$/.exec(value);
  if (read === null) throw new Error(`not a length in px: ${value}`);
  return Number(read[1]);
};

/** How far the blue's middle is below that of the words, which are centred. */
function blueOff(row: Look): number {
  const inside =
    px(row.height) -
    px(row["border-top-width"]) -
    px(row["border-bottom-width"]);
  const top = px(row["padding-top"]);
  const words = (top + inside - px(row["padding-bottom"])) / 2;
  const blue = px(row["background-size"].split(" ").at(-1));
  const at = /^center (top|bottom) (\S+)$/.exec(row["background-position"]);
  if (at === null) throw new Error(row["background-position"]);
  const above = at[1] === "top" ? px(at[2]) : inside - blue - px(at[2]);
  return above + blue / 2 - words;
}

/** Every row of a list of one, two and three, chosen in turn. */
const CHOSEN = [1, 2, 3].flatMap((count) =>
  Array.from({ length: count }, (_, i) => [i + 1, count] as const),
);

it.each(CHOSEN)(
  "draws the blue around the words of row %i of %i",
  (at, count) => {
    const alone = render(<NavList>{rows(count, at - 1)}</NavList>);
    const group = render(
      <NavList>
        {rows(2, -1)}
        <NavListItem>
          <NavListHeading>Projects</NavListHeading>
          <NavList>{rows(count, at - 1)}</NavList>
        </NavListItem>
        {rows(1, -1)}
      </NavList>,
    );
    const off = [alone, group].flatMap(({ container }) => {
      const row = chosenOf(container);
      return [look.on(row), look.on(row, { touch: true })].map(blueOff);
    });
    expect(off).toEqual([0, 0, 0, 0]);
  },
);
