/**
 * songHeader.ts - The song's front matter and title, in the form the song library reads (#115).
 *
 * notation_demos songs open with `Composer`, `Ragam` and `Talam` in the front matter, and the
 * library takes a song's title from its first `> # Heading` line (docs/scripts/libraryPages.ts).
 * The person names the song and its composer once; each transcription gives its ragam and talam.
 * What the model reads off the page fills only what they leave empty, since a notebook's heading
 * ("KEDHARM", "TALAM. ADHI") is rarely the spelling a library wants.
 */

import type { Transcription } from "./grid";

export interface SongHeader {
  title?: string;
  composer?: string;
  ragam?: string;
  talam?: string;
}

/** Talams the page offers, as cycles with their names. */
export const TALAMS: Array<[string, string]> = [
  ["|4|2|2|", "Adi (4+2+2)"],
  ["|2|4|", "Rupakam (2+4)"],
  ["|4|2|", "Rupakam (4+2)"],
  ["|3|2|2|", "Misra Chapu (3+2+2)"],
  ["|2|3|", "Khanda Chapu (2+3)"],
  ["|4|2|4|4|", "Dhruva (4+2+4+4)"],
  ["|4|2|4|", "Matya (4+2+4)"],
  ["|7|1|2|", "Jhampa (7+1+2)"],
  ["|5|5|2|2|", "Ata (5+5+2+2)"],
  ["|4|", "Eka (4)"],
];

/** The ragam of a song whose sections are in different ragams. */
export const RAGAMALIKA = "Ragamalika";

/** The talam's name for a cycle such as "|4|2|2|", or "" for one the page doesn't name. */
export function talamName(cycle: string | undefined): string {
  const compact = (cycle || "").replace(/\s+/g, "");
  const known = TALAMS.find(([c]) => c === compact);
  return known ? known[1].replace(/\s*\(.*\)$/, "") : "";
}

/** Front matter keys, as the songs spell them, mapped to the header field and the key we write. */
const KEYS: Record<string, [keyof SongHeader, string]> = {
  composer: ["composer", "Composer"],
  author: ["composer", "Composer"],
  ragam: ["ragam", "Ragam"],
  raga: ["ragam", "Ragam"],
  talam: ["talam", "Talam"],
  thalam: ["talam", "Talam"],
  tala: ["talam", "Talam"],
  title: ["title", "Title"],
};

/** The header field a front matter key fills, or null for any other key. */
export function headerField(key: string): keyof SongHeader | null {
  return KEYS[key.trim().toLowerCase()]?.[0] ?? null;
}

/**
 * The header for a transcription: what the person gave, else the talam named from the grid's
 * cycle, else what the model read on the page.
 */
export function headerFor(t: Transcription, given: SongHeader = {}): SongHeader {
  const read: SongHeader = {};
  for (const m of t.metadata || []) {
    const field = headerField(m.key);
    if (field && !read[field] && m.value?.trim()) read[field] = m.value.trim();
  }
  const pick = (field: keyof SongHeader, fallback = "") => given[field]?.trim() || fallback || read[field] || "";
  const header: SongHeader = {};
  const title = pick("title");
  const composer = pick("composer");
  const ragam = pick("ragam");
  const talam = pick("talam", talamName(t.cycle));
  if (title) header.title = title;
  if (composer) header.composer = composer;
  if (ragam) header.ragam = ragam;
  if (talam) header.talam = talam;
  return header;
}

/** `Composer`, `Ragam` and `Talam` lines for the front matter, in that order. The title goes elsewhere. */
export function headerLines(header: SongHeader): string[] {
  const out: string[] = [];
  if (header.composer) out.push(`Composer: ${JSON.stringify(header.composer)}`);
  if (header.ragam) out.push(`Ragam: ${JSON.stringify(header.ragam)}`);
  if (header.talam) out.push(`Talam: ${JSON.stringify(header.talam)}`);
  return out;
}

/** The `> # Title` line the library takes a song's title from. */
export function titleLine(title: string): string {
  return `> # ${title.trim()}`;
}

const FRONT_MATTER = /^\s*---\n([\s\S]*?)\n---[ \t]*(\n|$)/;
const TITLE = /^>\s*#\s+(.+)$/m;

/** Reads a song's header back from its source, for the page's fields after a reload. */
export function readHeader(source: string): SongHeader {
  const header: SongHeader = {};
  const fm = FRONT_MATTER.exec(source);
  for (const m of fm ? fm[1].matchAll(/^([A-Za-z0-9_]+):\s*(.*)$/gm) : []) {
    const field = headerField(m[1]);
    if (!field || header[field]) continue;
    let value = m[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        value = value.replace(/^"|"$/g, "");
      }
    }
    if (value) header[field] = value;
  }
  const title = TITLE.exec(source);
  if (title) header.title = title[1].trim();
  return header;
}

/**
 * The \cycle and \beatDuration in force at the end of `source`, so an appended section repeats
 * them only when they change. Null for one the source never sets.
 */
export function lastLayout(source: string): { cycle: string | null; beatDuration: number | null } {
  const cycles = [...source.matchAll(/\\cycle\(\s*"([^"]*)"\s*\)/g)];
  const bds = [...source.matchAll(/\\beatDuration\(\s*(\d+)\s*\)/g)];
  return {
    cycle: cycles.length ? cycles[cycles.length - 1][1].replace(/\s+/g, "") : null,
    beatDuration: bds.length ? Number(bds[bds.length - 1][1]) : null,
  };
}
