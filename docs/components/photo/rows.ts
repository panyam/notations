/**
 * rows.ts - Finds the rows of writing on a notebook page, for the region picker (#116).
 *
 * A crop drawn by hand can cut a row in half, and the model then guesses at what it can't see. The
 * picker uses these functions to move a box's top and bottom off the rows they cut, to fit the
 * layout model's rough section boxes (layout.ts) onto whole rows, and to warn when ink still
 * touches an edge.
 *
 * Everything works on RGBA pixels, as a canvas returns them, and takes and returns boxes as
 * fractions of the page, like `CropRect`. Nothing here touches the DOM, so jest tests it with
 * made-up pixels.
 */
import type { CropRect } from "./imageUtils";
import type { ModelSection } from "./layout";

/** A run of page rows that hold text, in pixels. `right` is exclusive. */
export interface RowBand {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** Ink pixels in the band. */
  ink: number;
}

/** What `analyzePage` finds on a page. */
export interface PageLayout {
  width: number;
  height: number;
  /** Ink after ruled lines, the margin line and column dividers are dropped. 1 is ink. */
  mask: Uint8Array;
  /** The x of a column divider, or null when the page has one column. */
  divider: number | null;
  /** Text rows in each column, sorted by top. */
  rows: RowBand[];
}

/** A section box fitted to the page's rows. */
export interface FittedSection {
  name: string;
  crop: CropRect;
  /** Edges that still have ink on them after fitting, so something there may be cut off. */
  cut: Edge[];
}

/** Which edges of a box cut through ink. */
export type Edge = "top" | "bottom" | "left" | "right";

/**
 * Marks the pixels that are writing. Pen ink is either dark or strongly coloured. Ruled lines are
 * pale blue, and paper, shadows and binder holes are grey, so none of them count.
 */
export function inkMask(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < mask.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const sat = max - Math.min(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const paleBlue = b === max && lum > 140;
    if (lum < 80 || (sat > 70 && !paleBlue)) mask[p] = 1;
  }
  return mask;
}

/**
 * Drops vertical strokes longer than any letter, such as a margin line or a hand-drawn column
 * divider, so they don't join every row into one. Returns how many pixels each column lost.
 */
export function dropVerticalLines(mask: Uint8Array, width: number, height: number): Int32Array {
  const maxRun = Math.max(8, Math.round(height * 0.05));
  const dropped = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    let start = -1;
    for (let y = 0; y <= height; y++) {
      const on = y < height && mask[y * width + x] === 1;
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start > maxRun) {
          for (let k = start; k < y; k++) mask[k * width + x] = 0;
          dropped[x] += y - start;
        }
        start = -1;
      }
    }
  }
  // A ruled or page-edge line leaves short pieces wherever the pen crossed it or the scan broke it
  // up. Clear the columns around any line that ran most of the page.
  for (let x = 0; x < width; x++) {
    if (dropped[x] < height / 4) continue;
    for (let k = Math.max(0, x - 2); k <= Math.min(width - 1, x + 2); k++) {
      for (let y = 0; y < height; y++) mask[y * width + k] = 0;
    }
  }
  return dropped;
}

/**
 * The x of a column divider: the middle column that lost the most pixels to `dropVerticalLines`,
 * if it lost at least a third of the page height. A slanted line spreads over a few columns, so
 * this sums a small window.
 */
export function findDivider(dropped: Int32Array, height: number): number | null {
  const width = dropped.length;
  const win = Math.max(1, Math.round(width * 0.01));
  let best = -1;
  let bestSum = 0;
  for (let x = Math.round(width * 0.3); x < Math.round(width * 0.7); x++) {
    let sum = 0;
    for (let k = Math.max(0, x - win); k <= Math.min(width - 1, x + win); k++) sum += dropped[k];
    if (sum > bestSum) {
      bestSum = sum;
      best = x;
    }
  }
  return bestSum >= height / 3 ? best : null;
}

/** Text rows between columns `x0` and `x1` of the mask. */
export function textRows(mask: Uint8Array, width: number, height: number, x0 = 0, x1 = width): RowBand[] {
  const span = x1 - x0;
  const profile = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    let n = 0;
    for (let x = x0; x < x1; x++) n += mask[y * width + x];
    profile[y] = n;
  }
  // A row holds text when a few pixels of ink cross it. Gaps smaller than a tick mark's clearance
  // join, so gamaka marks stay with their swaras.
  const minInk = Math.max(2, Math.round(span * 0.004));
  const joinGap = Math.max(1, Math.round(height * 0.0025));
  const runs: [number, number][] = [];
  for (let y = 0; y < height; y++) {
    if (profile[y] < minInk) continue;
    const last = runs[runs.length - 1];
    if (last && y - last[1] <= joinGap) last[1] = y + 1;
    else runs.push([y, y + 1]);
  }
  const minHeight = Math.max(3, Math.round(height * 0.008));
  const bands: RowBand[] = [];
  // A band with less ink than a few letters is a speck, a smudge or a stray tick.
  const minBandInk = Math.max(20, Math.round(span * 0.08));
  for (const [top, bottom] of runs.flatMap((r) => splitAtValleys(profile, r, minInk, minHeight, height))) {
    if (bottom - top < minHeight) continue;
    const cols = new Int32Array(span);
    let ink = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = x0; x < x1; x++) {
        if (mask[y * width + x]) {
          cols[x - x0]++;
          ink++;
        }
      }
    }
    // Ignore the outer 1% of the ink on each side, so a stray mark doesn't widen the band.
    if (ink < minBandInk) continue;
    const [left, right] = inkExtent(cols, ink * 0.01);
    bands.push({ top, bottom, left: x0 + left, right: x0 + right, ink });
  }
  return bands;
}

/**
 * Splits a run of inked rows where the ink nearly stops between two busier stretches. Tick marks
 * and descenders often bridge the gap between two rows of writing, so a run can hold several.
 */
function splitAtValleys(
  profile: Int32Array,
  [top, bottom]: [number, number],
  minInk: number,
  minHeight: number,
  height: number,
): [number, number][] {
  const reach = Math.max(4, Math.round(height * 0.03));
  const smooth = (y: number) => (profile[y - 1] ?? 0) + profile[y] + (profile[y + 1] ?? 0);
  const peak = (from: number, to: number) => {
    let m = 0;
    for (let y = Math.max(top, from); y < Math.min(bottom, to); y++) m = Math.max(m, smooth(y));
    return m;
  };
  const cuts: number[] = [];
  let y = top + minHeight;
  while (y < bottom - minHeight) {
    const v = smooth(y);
    const floor = Math.max(3 * minInk, 0.12 * Math.min(peak(y - reach, y), peak(y + 1, y + 1 + reach)));
    if (v <= floor) {
      // Cut at the lowest point of this valley.
      let best = y;
      while (y < bottom - minHeight && smooth(y) <= floor) {
        if (smooth(y) < smooth(best)) best = y;
        y++;
      }
      cuts.push(best);
      y = best + minHeight;
    } else {
      y++;
    }
  }
  const out: [number, number][] = [];
  let start = top;
  for (const c of cuts) {
    out.push([start, c]);
    start = c + 1;
  }
  out.push([start, bottom]);
  return out;
}

/** The first and last column (exclusive) after `skip` pixels of ink are trimmed from each side. */
function inkExtent(cols: Int32Array, skip: number): [number, number] {
  let left = 0;
  for (let acc = 0; left < cols.length; left++) {
    acc += cols[left];
    if (acc > skip) break;
  }
  let right = cols.length;
  for (let acc = 0; right > left; right--) {
    acc += cols[right - 1];
    if (acc > skip) break;
  }
  return [left, right];
}

/** Finds the rows of writing on a page's RGBA pixels. */
export function analyzePage(data: Uint8ClampedArray, width: number, height: number): PageLayout {
  const mask = inkMask(data, width, height);
  const dropped = dropVerticalLines(mask, width, height);
  const divider = findDivider(dropped, height);
  const rows =
    divider == null
      ? textRows(mask, width, height)
      : [...textRows(mask, width, height, 0, divider), ...textRows(mask, width, height, divider, width)];
  rows.sort((a, b) => a.top - b.top);
  return { width, height, mask, divider, rows };
}

/**
 * Moves a box's top and bottom off any row they cut, out to the gap above or below that row, so the
 * box keeps every row it touches whole. Only rows that overlap the box horizontally count. An edge
 * that still crosses a stroke too small to be a row, such as a heading's underline, then moves out
 * past it, by up to 3% of the page. The sides stay where they were drawn. A box that cuts nothing
 * comes back unchanged.
 */
export function snapCrop(crop: CropRect, layout: Pick<PageLayout, "width" | "height" | "rows" | "mask">): CropRect {
  const { width, height, rows, mask } = layout;
  const left = crop.x * width;
  const right = (crop.x + crop.w) * width;
  let top = crop.y * height;
  let bottom = (crop.y + crop.h) * height;
  const pad = Math.max(1, Math.round(height * 0.004));
  let moved = false;
  for (const r of rows) {
    if (r.right <= left || r.left >= right) continue;
    if (r.top < top && r.bottom > top) {
      top = Math.max(0, r.top - pad);
      moved = true;
    }
    if (r.top < bottom && r.bottom > bottom) {
      bottom = Math.min(height, r.bottom + pad);
      moved = true;
    }
  }
  const x0 = Math.max(0, Math.round(left));
  const x1 = Math.min(width, Math.round(right));
  const crosses = (inside: number, outside: number) => {
    let n = 0;
    for (let x = x0; x < x1; x++) if (mask[inside * width + x] && mask[outside * width + x]) n++;
    return n >= 3;
  };
  const reach = Math.round(height * 0.03);
  let t = Math.round(top);
  for (let k = 0; k < reach && t > 0 && crosses(t, t - 1); k++) t--;
  let bm = Math.round(bottom) - 1;
  for (let k = 0; k < reach && bm < height - 1 && crosses(bm, bm + 1); k++) bm++;
  if (t !== Math.round(top) || bm !== Math.round(bottom) - 1) {
    top = t;
    bottom = bm + 1;
    moved = true;
  }
  return moved ? { x: crop.x, y: top / height, w: crop.w, h: (bottom - top) / height } : crop;
}

/**
 * The edges of a box that a stroke crosses, so writing there is cut off. A stroke crosses an edge
 * where ink sits on both the box's outermost pixel line and the line just outside it.
 */
export function edgeInk(crop: CropRect, layout: Pick<PageLayout, "width" | "height" | "mask">): Edge[] {
  const { width, height, mask } = layout;
  const x0 = Math.max(0, Math.round(crop.x * width));
  const x1 = Math.min(width, Math.round((crop.x + crop.w) * width)) - 1;
  const y0 = Math.max(0, Math.round(crop.y * height));
  const y1 = Math.min(height, Math.round((crop.y + crop.h) * height)) - 1;
  if (x1 <= x0 || y1 <= y0) return [];
  const at = (x: number, y: number) => mask[y * width + x] === 1;
  const crossings = (edge: Edge) => {
    let n = 0;
    if (edge === "top" || edge === "bottom") {
      const [inside, outside] = edge === "top" ? [y0, y0 - 1] : [y1, y1 + 1];
      if (outside < 0 || outside >= height) return 0;
      for (let x = x0; x <= x1; x++) if (at(x, inside) && at(x, outside)) n++;
    } else {
      const [inside, outside] = edge === "left" ? [x0, x0 - 1] : [x1, x1 + 1];
      if (outside < 0 || outside >= width) return 0;
      for (let y = y0; y <= y1; y++) if (at(inside, y) && at(outside, y)) n++;
    }
    return n;
  };
  // One or two crossings are a speck or the tail of a letter. Three or more cut a stroke.
  return (["top", "bottom", "left", "right"] as Edge[]).filter((e) => crossings(e) >= 3);
}

/**
 * Fits the layout model's rough section boxes onto the page's rows.
 *
 * A box edge that cuts a row keeps the row when at least 30% of it is inside, and leaves it out
 * otherwise, since the model's coordinates are only a little off. The sides widen to the rows
 * inside. Two boxes that overlap meet in the gap between rows nearest the middle of the model's
 * own boxes. Each box then gets a small margin that stays out of the next row. `cut` lists the
 * edges that still have ink on them.
 */
export function fitSections(sections: ModelSection[], layout: PageLayout): FittedSection[] {
  const { width, height, rows } = layout;
  const margin = Math.max(2, Math.round(height * 0.006));
  const across = (r: RowBand, left: number, right: number) => r.right > left && r.left < right;

  const boxes = sections
    .map((s) => {
      const left = s.left * width;
      const right = s.right * width;
      let top = s.top * height;
      let bottom = s.bottom * height;
      for (const r of rows) {
        if (!across(r, left, right)) continue;
        const h = r.bottom - r.top;
        if (r.top < top && r.bottom > top) top = (r.bottom - top) / h >= 0.3 ? r.top : r.bottom;
        if (r.top < bottom && r.bottom > bottom) bottom = (bottom - r.top) / h >= 0.3 ? r.bottom : r.top;
      }
      let l = left;
      let rt = right;
      for (const r of rows) {
        if (r.top >= top && r.bottom <= bottom && across(r, left, right)) {
          l = Math.min(l, r.left);
          rt = Math.max(rt, r.right);
        }
      }
      return {
        name: s.name,
        top,
        bottom,
        left: l,
        right: rt,
        mid: ((s.top + s.bottom) / 2) * height,
        // Set where this box meets a neighbour, so no margin crosses into it.
        sharedTop: false,
        sharedBottom: false,
      };
    })
    .filter((b) => b.bottom > b.top)
    .sort((a, b) => a.top - b.top);

  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[i - 1];
    const b = boxes[i];
    if (a.right <= b.left || b.right <= a.left || a.bottom <= b.top) continue;
    const want = (a.mid + b.mid) / 2;
    const cut = gapNear(rows, b.top, a.bottom, Math.max(a.left, b.left), Math.min(a.right, b.right), want);
    a.bottom = cut;
    b.top = cut;
    a.sharedBottom = true;
    b.sharedTop = true;
  }

  return boxes.map((b) => {
    // The margin stops at the nearest row above or below that isn't part of the box.
    let top = b.sharedTop ? b.top : Math.max(0, b.top - margin);
    let bottom = b.sharedBottom ? b.bottom : Math.min(height, b.bottom + margin);
    for (const r of rows) {
      if (!across(r, b.left, b.right)) continue;
      if (r.bottom <= b.top && r.bottom > top) top = r.bottom;
      if (r.top >= b.bottom && r.top < bottom) bottom = r.top;
    }
    const left = Math.max(0, b.left - margin);
    const right = Math.min(width, b.right + margin);
    const crop = { x: left / width, y: top / height, w: (right - left) / width, h: (bottom - top) / height };
    return { name: b.name, crop, cut: edgeInk(crop, layout) };
  });
}

/**
 * The y between `from` and `to` that no row crosses, closest to `want`. Rows only count where they
 * overlap `left` to `right`. Falls back to `want` when every y in the range is inside a row.
 */
function gapNear(rows: RowBand[], from: number, to: number, left: number, right: number, want: number): number {
  const busy = rows.filter((r) => r.right > left && r.left < right && r.bottom > from && r.top < to);
  let best = Math.round(want);
  let bestDist = Infinity;
  for (let y = Math.floor(from); y <= Math.ceil(to); y++) {
    if (busy.some((r) => r.top <= y && r.bottom > y)) continue;
    const d = Math.abs(y - want);
    if (d < bestDist) {
      bestDist = d;
      best = y;
    }
  }
  return best;
}
