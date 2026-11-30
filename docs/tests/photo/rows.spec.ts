import {
  analyzePage,
  edgeInk,
  fitSections,
  inkMask,
  PageLayout,
  snapCrop,
  textRows,
} from "../../components/photo/rows";

const W = 400;
const H = 600;
const PAPER = [250, 250, 245];
const RULE = [170, 200, 235];
const MARGIN = [230, 110, 110];
const PINK = [215, 40, 160];

/** A ruled notebook page: pale blue lines every 30 px and a red margin line at x = 20. */
function page(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) data.set([...PAPER, 255], p * 4);
  for (let y = 15; y < H; y += 30) fill(data, 0, y, W, y + 1, RULE);
  fill(data, 20, 0, 22, H, MARGIN);
  return data;
}

function fill(data: Uint8ClampedArray, x0: number, y0: number, x1: number, y1: number, rgb: number[]): void {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([...rgb, 255], (y * W + x) * 4);
}

/** A row of "letters": 10 px blocks with 6 px spaces, from x0 to x1. */
function writeRow(data: Uint8ClampedArray, y0: number, y1: number, x0 = 40, x1 = 360): void {
  for (let x = x0; x + 10 <= x1; x += 16) fill(data, x, y0, x + 10, y1, PINK);
}

const rowSpans = (layout: PageLayout) => layout.rows.map((r) => [r.top, r.bottom]);

describe("inkMask", () => {
  test("pen ink counts; paper, ruled lines and grey shadows don't", () => {
    const px = new Uint8ClampedArray([...PINK, 255, 20, 20, 60, 255, ...PAPER, 255, ...RULE, 255, 128, 128, 128, 255]);
    expect(Array.from(inkMask(px, 5, 1))).toEqual([1, 1, 0, 0, 0]);
  });
});

describe("analyzePage", () => {
  test("finds each row of writing and ignores the ruled lines and the margin line", () => {
    const data = page();
    writeRow(data, 100, 120);
    writeRow(data, 200, 220);
    const layout = analyzePage(data, W, H);
    expect(rowSpans(layout)).toEqual([
      [100, 120],
      [200, 220],
    ]);
    expect(layout.rows[0].left).toBeGreaterThanOrEqual(40);
  });

  test("tick marks bridging two rows don't join them into one", () => {
    const data = page();
    writeRow(data, 100, 125);
    // A few sparse ticks fill the gap, as gamaka marks do above the next row.
    for (const x of [60, 160, 260]) fill(data, x, 125, x + 2, 140, PINK);
    writeRow(data, 140, 165);
    const rows = analyzePage(data, W, H).rows;
    expect(rows.length).toBe(2);
    expect(rows[0].bottom).toBeLessThanOrEqual(141);
    expect(rows[1].top).toBeGreaterThanOrEqual(125);
  });

  test("a column divider splits rows by column", () => {
    const data = page();
    fill(data, 199, 30, 201, 570, PINK);
    writeRow(data, 100, 120, 40, 180);
    writeRow(data, 104, 124, 220, 380);
    const layout = analyzePage(data, W, H);
    expect(layout.divider).toBeGreaterThan(190);
    expect(layout.divider).toBeLessThan(210);
    expect(layout.rows.map((r) => r.left < 200)).toEqual([true, false]);
  });

  test("a speck is not a row", () => {
    const data = page();
    writeRow(data, 100, 120);
    fill(data, 300, 300, 304, 306, PINK);
    expect(rowSpans(analyzePage(data, W, H))).toEqual([[100, 120]]);
  });
});

describe("textRows", () => {
  test("returns no rows for an empty page", () => {
    const layout = analyzePage(page(), W, H);
    expect(textRows(layout.mask, W, H)).toEqual([]);
  });
});

describe("snapCrop", () => {
  const data = page();
  writeRow(data, 100, 120);
  writeRow(data, 200, 220);
  const layout = analyzePage(data, W, H);

  test("a box drawn through two rows grows to keep both whole", () => {
    const snapped = snapCrop({ x: 0.05, y: 110 / H, w: 0.9, h: 100 / H }, layout);
    expect(snapped.y * H).toBeLessThan(100);
    expect((snapped.y + snapped.h) * H).toBeGreaterThan(220);
    expect(snapped.x).toBe(0.05);
    expect(snapped.w).toBe(0.9);
  });

  test("a box drawn in the gaps stays where it is", () => {
    const crop = { x: 0.05, y: 90 / H, w: 0.9, h: 40 / H };
    expect(snapCrop(crop, layout)).toEqual(crop);
  });

  test("an edge moves off a stroke too small to be a row, such as an underline", () => {
    // Three short strokes, too little ink for a row, cross y = 300.
    const mask = new Uint8Array(W * H);
    for (const x of [100, 150, 200]) for (let y = 290; y < 306; y++) mask[y * W + x] = 1;
    const snapped = snapCrop({ x: 0.1, y: 300 / H, w: 0.8, h: 100 / H }, { width: W, height: H, rows: [], mask });
    expect(Math.round(snapped.y * H)).toBe(290);
    expect(Math.round((snapped.y + snapped.h) * H)).toBe(400);
  });

  test("a row beside the box doesn't move it", () => {
    const crop = { x: 0.92, y: 110 / H, w: 0.05, h: 20 / H };
    expect(snapCrop(crop, layout)).toEqual(crop);
  });
});

describe("edgeInk", () => {
  const data = page();
  writeRow(data, 100, 120);
  const layout = analyzePage(data, W, H);

  test("names the edges that cut through writing", () => {
    expect(edgeInk({ x: 0.05, y: 110 / H, w: 0.9, h: 40 / H }, layout)).toEqual(["top"]);
    // Letters run 72-82 and 200-210, so x = 80 and x = 203 both land inside one.
    expect(edgeInk({ x: 0.2, y: 90 / H, w: 0.31, h: 40 / H }, layout)).toEqual(["left", "right"]);
  });

  test("a box with clear edges has no cuts", () => {
    expect(edgeInk({ x: 0.05, y: 90 / H, w: 0.9, h: 40 / H }, layout)).toEqual([]);
  });
});

describe("fitSections", () => {
  // Two sections: a heading and two rows, then a heading and one row.
  const data = page();
  writeRow(data, 60, 75, 40, 140);
  writeRow(data, 80, 110);
  writeRow(data, 115, 145);
  writeRow(data, 170, 185, 40, 140);
  writeRow(data, 190, 220);
  const layout = analyzePage(data, W, H);
  const fit = (name: string, top: number, bottom: number) => ({
    name,
    top: top / H,
    bottom: bottom / H,
    left: 0.2,
    right: 0.8,
  });

  test("keeps a row the model box mostly covers, and drops one it barely touches", () => {
    // The top grazes the bottom 2 px of the heading above; the bottom covers half the last row.
    const [s] = fitSections([fit("A", 108, 130)], layout);
    expect(Math.round(s.crop.y * H)).toBeGreaterThanOrEqual(110);
    expect(Math.round((s.crop.y + s.crop.h) * H)).toBeGreaterThanOrEqual(145);
    expect(s.cut).toEqual([]);
  });

  test("widens a box to the rows inside it", () => {
    const [s] = fitSections([fit("A", 58, 147)], layout);
    // The widest rows' letters run from 40 to 354.
    expect(s.crop.x * W).toBeLessThanOrEqual(40);
    expect((s.crop.x + s.crop.w) * W).toBeGreaterThanOrEqual(354);
  });

  test("overlapping boxes meet in the gap between rows", () => {
    const [a, b] = fitSections([fit("A", 58, 175), fit("B", 150, 222)], layout);
    const boundary = (a.crop.y + a.crop.h) * H;
    expect(boundary).toBeGreaterThanOrEqual(145);
    expect(boundary).toBeLessThanOrEqual(170);
    expect(b.crop.y * H).toBeCloseTo(boundary, 5);
    expect([a.name, b.name]).toEqual(["A", "B"]);
    expect([a.cut, b.cut]).toEqual([[], []]);
  });

  test("a margin doesn't reach into the next section's rows", () => {
    const [a] = fitSections([fit("A", 58, 147)], layout);
    expect((a.crop.y + a.crop.h) * H).toBeLessThanOrEqual(170);
  });
});
