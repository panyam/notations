/**
 * doubts.ts - From a transcription's doubts to the notation in the editor.
 *
 * A doubt belongs to the transcription, not the notation (#114). It names its place in the grid:
 * the section's heading, the line in that section, the role, the beat and the slot. The editor's
 * text changes as the musician proofreads it, so a character offset saved at transcription time
 * goes stale. Instead `locateDoubt` parses the current text and walks to the same place, using the
 * parser's `Atom.sourceRange` for the characters.
 */

import { load } from "../../../src/loader";
import { isBlock, isLine, RawBlock } from "../../../src/block";
import type { Block, BlockItem } from "../../../src/block";
import type { Atom, Line } from "../../../src/core";
import type { Doubt } from "./grid";

/** Where a doubt's slot is in the source, or why it can't be found. */
export type DoubtPlace = { found: true; start: number; end: number; text: string } | { found: false; reason: string };

/** Lines and section headings in source order. */
function walk(block: Block, out: (Line | RawBlock)[]): void {
  for (const child of block.children() as BlockItem[]) {
    if (isLine(child)) out.push(child);
    else if (child instanceof RawBlock) out.push(child);
    else if (isBlock(child)) walk(child, out);
  }
}

const hasAtoms = (line: Line) => line.roles.some((r) => r.atoms.length > 0);

/** True when a raw block is the heading `toNotation` writes for `heading`. */
function isHeading(raw: RawBlock, heading: string): boolean {
  return raw.content.split("\n").some((l) => l.replace(/^[>\s]*#+\s*/, "").trim() === heading);
}

/**
 * Finds the characters in `source` for a doubt's slot.
 *
 * The section is the last one in the source whose heading matches, since a re-run's result goes
 * after the first. A doubt from a section without a heading counts lines from the top. The slot
 * is the atom that starts `(beat - 1) * beatDuration + (slot - 1)` units into the role, where
 * beatDuration is the line's own. A doubt that no longer has a place says why: the heading was
 * renamed, the line or beat was deleted, or a hand edit split the slot.
 */
export function locateDoubt(source: string, doubt: Doubt): DoubtPlace {
  let notation: any;
  try {
    [notation] = load(source);
  } catch (e: any) {
    return { found: false, reason: `the notation does not parse: ${e?.message || e}` };
  }
  const items: (Line | RawBlock)[] = [];
  walk(notation, items);

  let start = 0;
  if (doubt.heading) {
    start = -1;
    items.forEach((item, i) => {
      if (item instanceof RawBlock && isHeading(item, doubt.heading)) start = i + 1;
    });
    if (start < 0) return { found: false, reason: `no section headed "${doubt.heading}"` };
  }
  let count = 0;
  let line: Line | null = null;
  for (let i = start; i < items.length; i++) {
    const item = items[i];
    if (item instanceof RawBlock) {
      if (doubt.heading && /^[>\s]*#/m.test(item.content)) break;
      continue;
    }
    if (!hasAtoms(item)) continue;
    if (++count === doubt.line) {
      line = item;
      break;
    }
  }
  const where = doubt.heading ? `"${doubt.heading}"` : "the notation";
  if (!line) return { found: false, reason: `${where} has no line ${doubt.line}` };

  const role = line.roles.find((r) => r.name.toLowerCase() === doubt.role.toLowerCase());
  if (!role) return { found: false, reason: `line ${doubt.line} has no ${doubt.role} row` };
  const bd = line.layoutParams?.beatDuration ?? 1;
  const target = (doubt.beat - 1) * bd + (doubt.slot - 1);
  let at = 0;
  let hit: Atom | null = null;
  for (const atom of role.atoms) {
    const d = atom.duration;
    if (d.isZero) continue;
    if (Math.abs(at - target) < 1e-9) {
      hit = atom;
      break;
    }
    at += d.num / d.den;
    if (at > target) break;
  }
  const slotName = `${doubt.role} beat ${doubt.beat} slot ${doubt.slot} of line ${doubt.line}`;
  if (!hit) return { found: false, reason: `${slotName} is no longer in ${where}` };
  if (!hit.sourceRange) return { found: false, reason: `${slotName} has no place in the source` };
  const [s, e] = hit.sourceRange;
  return { found: true, start: s, end: e, text: source.slice(s, e) };
}

/** One line for a report: where the doubt is, what was read, the alternatives and why. */
export function describeDoubt(doubt: Doubt): string {
  const section = doubt.heading ? `${doubt.heading}, ` : "";
  const where = `${section}line ${doubt.line}, ${doubt.role} beat ${doubt.beat} slot ${doubt.slot}`;
  const alts = doubt.alternatives.length > 0 ? ` or ${doubt.alternatives.map((a) => `"${a}"`).join(" or ")}` : "";
  return `${where}: "${doubt.read}"${alts}: ${doubt.reason}`;
}

/** 1-based line and column of a character offset. */
function lineCol(source: string, offset: number): string {
  const before = source.slice(0, offset).split("\n");
  return `${before.length}:${before[before.length - 1].length + 1}`;
}

/**
 * The doubts section of a text report. Reading doubts come one per line, each with its
 * `file:line:column` in `source` so an editor can jump there. Filled-in units come one line per
 * grid line, since a section can have dozens and each needs only a glance.
 */
export function doubtsReport(doubts: Doubt[], source: string, file: string): string[] {
  const out: string[] = [];
  const reading = doubts.filter((d) => d.kind === "reading");
  out.push(`doubts: ${reading.length}`);
  for (const d of reading) {
    const place = locateDoubt(source, d);
    out.push(
      `  - ${describeDoubt(d)}${place.found ? ` (${file}:${lineCol(source, place.start)})` : ` (${place.reason})`}`,
    );
  }
  const filled = doubts.filter((d) => d.kind === "filled");
  out.push("", `filled in: ${filled.length}`);
  const byLine = new Map<string, string[]>();
  for (const d of filled) {
    const key = `${d.heading ? `${d.heading}, ` : ""}line ${d.line}`;
    byLine.set(key, [...(byLine.get(key) || []), `${d.role} ${d.beat}.${d.slot}`]);
  }
  for (const [key, slots] of byLine) out.push(`  - ${key}: ${slots.join(", ")}`);
  return out;
}

/**
 * A key for a doubt that stays the same across reloads, for remembering which ones are resolved.
 * It names the place in the grid, so it holds as long as the transcription does; a re-run makes a
 * new transcription and starts with nothing resolved.
 */
export function doubtKey(doubt: Doubt): string {
  return `${doubt.kind}:${doubt.section}:${doubt.line}:${doubt.role}:${doubt.beat}:${doubt.slot}`;
}

/** The source with a doubt's slot replaced by `alternative`, or why it can't be. */
export function applyAlternative(
  source: string,
  doubt: Doubt,
  alternative: string,
): { found: true; source: string; start: number; end: number } | { found: false; reason: string } {
  const place = locateDoubt(source, doubt);
  if (!place.found) return place;
  return {
    found: true,
    source: source.slice(0, place.start) + alternative + source.slice(place.end),
    start: place.start,
    end: place.start + alternative.length,
  };
}

/** A rectangle in fractions of an image, from the top left. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The part of a region's image to show for a doubt: the beat's box with room around it, about
 * one and a half beats to each side and half a beat's height above and below, inside the image.
 * Without a box, the whole image.
 */
export function viewAround(box: Rect | null): Rect {
  if (!box) return { x: 0, y: 0, w: 1, h: 1 };
  const x0 = Math.max(0, box.x - box.w * 1.5);
  const x1 = Math.min(1, box.x + box.w * 2.5);
  const y0 = Math.max(0, box.y - box.h * 0.5);
  const y1 = Math.min(1, box.y + box.h * 1.5);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Where `box` falls inside `view`, as fractions of the view, for drawing it over the zoomed image. */
export function boxInView(box: Rect, view: Rect): Rect {
  return { x: (box.x - view.x) / view.w, y: (box.y - view.y) / view.h, w: box.w / view.w, h: box.h / view.h };
}
