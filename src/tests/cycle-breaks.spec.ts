import { load } from "../loader";
import { isBlock, isLine, Block } from "../block";
import { Line } from "../core";

// Each line's layout as "cycle [breaks]", in document order, plus the load errors.
function layouts(src: string): { lines: string[]; errors: string[] } {
  const [notation, , errors] = load(src) as any;
  const lines: string[] = [];
  const walk = (block: Block) => {
    for (const item of block.children()) {
      if (isLine(item)) {
        const lp = (item as Line).layoutParams;
        if (lp) lines.push(`${lp.cycle.toString()} [${lp.lineBreaks}]`);
      } else if (isBlock(item)) walk(item as Block);
    }
  };
  walk(notation);
  return { lines, errors: errors.map((e: any) => e.message) };
}

describe("\\cycle resets \\breaks (#121)", () => {
  test("a new \\cycle drops the breaks set for the previous cycle", () => {
    const { lines, errors } = layouts(String.raw`
\cycle("|4|2|2|")
\breaks(4, 4)
S R G M P D N S
\cycle("|3|")
S R G
`);
    expect(errors).toEqual([]);
    expect(lines).toEqual(["|4|2|2| [4,4]", "|3| [3]"]);
  });

  test("\\breaks after \\cycle apply to that cycle", () => {
    const { lines } = layouts(String.raw`
\cycle("|4|2|2|")
\breaks(4, 4)
S R G M P D N S
\cycle("|3|")
\breaks(6)
S R G M P D
`);
    expect(lines).toEqual(["|4|2|2| [4,4]", "|3| [6]"]);
  });

  test("\\beatDuration keeps the breaks", () => {
    const { lines } = layouts(String.raw`
\cycle("|4|2|2|")
\breaks(4, 4)
S R G M P D N S
\beatDuration(2)
S R G M P D N S
`);
    expect(lines).toEqual(["|4|2|2| [4,4]", "|4|2|2| [4,4]"]);
  });

  test("a scoped \\cycle block does not inherit the parent's breaks", () => {
    const { lines } = layouts(String.raw`
\cycle("|4|2|2|")
\breaks(4, 4)
S R G M P D N S
\cycle("|3|") {
  S R G
  \breaks(6) {
    S R G M P D
  }
}
S R G M P D N S
`);
    expect(lines).toEqual(["|4|2|2| [4,4]", "|3| [3]", "|3| [6]", "|4|2|2| [4,4]"]);
  });

  test("a flat \\cycle inside a section drops the breaks it inherited", () => {
    const { lines } = layouts(String.raw`
\cycle("|4|2|2|")
\breaks(4, 4)
\section("Charanam") {
  S R G M P D N S
  \cycle("|3|")
  S R G
}
`);
    expect(lines).toEqual(["|4|2|2| [4,4]", "|3| [3]"]);
  });

  test("front matter breaks belong to the front matter cycle in either key order", () => {
    const { lines, errors } = layouts(`---
breaks: 7
cycle: "|6|4|4|"
---
S R G M P D N S
`);
    expect(errors).toEqual([]);
    expect(lines).toEqual(["|6|4|4| [7]"]);
  });

  test("a \\cycle in the body drops the front matter breaks", () => {
    const { lines } = layouts(String.raw`---
cycle: "|4|2|2|"
breaks: 4
---
S R G M
\cycle("|3|")
S R G
`);
    expect(lines).toEqual(["|4|2|2| [4]", "|3| [3]"]);
  });

  test("\\breaks overridden by a \\cycle before any notes is reported", () => {
    const { lines, errors } = layouts(String.raw`
\breaks(10)
\cycle("5")
S R G M P
`);
    expect(lines).toEqual(["|5| [5]"]);
    expect(errors).toEqual([expect.stringContaining("\\breaks(10) has no effect")]);
  });
});
