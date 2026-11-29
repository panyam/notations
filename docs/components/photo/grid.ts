/**
 * grid.ts - The beat grid the model fills in, and how it becomes Notations DSL.
 *
 * Asking a model to write DSL directly leaves all the counting to it, and counting is exactly
 * what goes wrong on real pages: many authors never write the karvais (commas) and rely on
 * visual spacing, or line the sahitya up under the swaras by column instead of padding it.
 * So the model does not write DSL. It reads the page into a grid:
 *
 *   section -> line -> role (Sw, Sh, ...) -> beat -> slots
 *
 * where every beat must hold exactly `beatDuration` slots. Unwritten units have to be placed
 * somewhere, and the model marks each one it supplied with a leading `*` ("*,"), so the
 * proofreader can see what was read and what was inferred. Each line also lists its doubts: a
 * slot the model could read more than one way, with the other readings, why, and where the beat
 * is in the photo (#114).
 *
 * This module then does everything that can be done mechanically:
 *
 * - validateTranscription() checks the counts and reports each problem with its location
 *   ("Pallavi, line 2, Sw, beat 6 has 3 slots, needs 4"), which is what the repair loop
 *   sends back to the model;
 * - toNotation() writes the DSL, deriving the | and || bars from the tala, so alignment
 *   between roles and avartanams holds by construction.
 */

import {
  headerField,
  headerFor,
  headerLines,
  lastLayout,
  RAGAMALIKA,
  readHeader,
  SongHeader,
  titleLine,
} from "./songHeader";

export interface MetadataEntry {
  key: string;
  value: string;
}

export interface GridRole {
  role: string;
  /** One string per beat, slots separated by spaces, e.g. "s *, r g". */
  beats: string[];
}

export interface GridLine {
  label: string;
  /** True when the line is deliberately not a whole number of avartanams (an ending, an eduppu). */
  partial: boolean;
  roles: GridRole[];
  /** What a proofreader should check about the line as a whole; empty when nothing. */
  uncertain: string;
  /**
   * Slots the model could read more than one way. The schema requires it; it is optional here
   * because results saved before #114 have none.
   */
  doubts?: GridDoubt[];
}

/** Where something is in a photo, as fractions of its width and height from the top left. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A slot the model could read more than one way, as the model reports it. */
export interface GridDoubt {
  role: string;
  /** 1-based beat in the line. */
  beat: number;
  /** 1-based slot in the beat. */
  slot: number;
  /** The slot as written in the beat, so a miscounted beat or slot can be caught. */
  read: string;
  /** Other readings, each a valid slot, e.g. "s" for a dot that may be a gamaka tick. */
  alternatives: string[];
  /** Why the reading is in doubt, in a few words. */
  reason: string;
  /** 1-based photo the beat is in, in the order the photos were sent. */
  image: number;
  /** The beat's place in that photo. */
  box: Box;
}

export interface GridSection {
  heading: string;
  text: string;
  /** Tala for this section, e.g. "|4|2|2|"; empty to keep the document's. */
  cycle: string;
  beatDuration: number;
  lines: GridLine[];
}

export interface Transcription {
  metadata: MetadataEntry[];
  cycle: string;
  /** How the model worked out the tala and units per beat. Shown to the user. */
  timing: string;
  sections: GridSection[];
  /** Page-level notes for the proofreader. */
  notes: string[];
}

const str = (description: string) => ({ type: "string", description });

/**
 * JSON schema for structured outputs. Strict mode needs every property required and
 * additionalProperties false; "empty string" stands in for "absent".
 */
export const TRANSCRIPTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["metadata", "cycle", "timing", "sections", "notes"],
  properties: {
    metadata: {
      type: "array",
      description: "Printed metadata: title, composer, ragam, talam, arohanam, avarohanam, language, source...",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "value"],
        properties: { key: str("lower case, e.g. ragam"), value: str("as printed") },
      },
    },
    cycle: str('Tala as beats per anga, e.g. "|4|2|2|" for Adi'),
    timing: str("One or two sentences: how you determined the tala and the units per beat from the page"),
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["heading", "text", "cycle", "beatDuration", "lines"],
        properties: {
          heading: str('Section name as printed, e.g. "Pallavi"; empty if none'),
          text: str("Prose printed with the section (instructions, footnotes); empty if none"),
          cycle: str("This section's tala if it differs from the document's; else empty"),
          beatDuration: { type: "integer", description: "Slots per beat in this section" },
          lines: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["label", "partial", "roles", "uncertain", "doubts"],
              properties: {
                label: str("Margin label printed for this line; usually empty"),
                partial: {
                  type: "boolean",
                  description: "True only if the printed line really is not a whole number of avartanams",
                },
                roles: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["role", "beats"],
                    properties: {
                      role: str('"Sw" for swaras, "Sh" for sahitya, or another short name'),
                      beats: {
                        type: "array",
                        description: "One string per beat: exactly beatDuration slots separated by spaces",
                        items: { type: "string" },
                      },
                    },
                  },
                },
                uncertain: str("What the proofreader should check about the whole line; empty if nothing"),
                doubts: {
                  type: "array",
                  description: "Slots you could read more than one way; empty when every slot is clear",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["role", "beat", "slot", "read", "alternatives", "reason", "image", "box"],
                    properties: {
                      role: str("The role the slot is in, as in roles"),
                      beat: { type: "integer", description: "1-based beat in the line" },
                      slot: { type: "integer", description: "1-based slot in the beat" },
                      read: str("The slot exactly as you wrote it in the beat"),
                      alternatives: {
                        type: "array",
                        items: { type: "string" },
                        description: "Other readings, each written as a slot",
                      },
                      reason: str("Why, in a few words"),
                      image: { type: "integer", description: "1-based photo the beat is in" },
                      box: {
                        type: "object",
                        additionalProperties: false,
                        required: ["x", "y", "w", "h"],
                        description: "The beat in that photo, as fractions of its width and height from the top left",
                        properties: {
                          x: { type: "number" },
                          y: { type: "number" },
                          w: { type: "number" },
                          h: { type: "number" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    notes: { type: "array", items: { type: "string" }, description: "Notes for the proofreader" },
  },
} as const;

// ---- Slots ----------------------------------------------------------------------------------

/** Characters a DSL literal may contain; mirrors IdentChar in src/parser.ts. */
const IDENT_CHAR = /[^%!@$#&^|[\]={}()<>+\-,;~: \t\f\r\n\v\\.'"]/u;
const LITERAL = new RegExp(`^\\.*${IDENT_CHAR.source}+\\.*$`, "u");

export interface ParsedSlot {
  /** DSL text for the slot, with any inference marker removed. */
  text: string;
  /** The model supplied this slot; it was not printed. */
  inferred: boolean;
}

export interface ParsedBeat {
  slots: ParsedSlot[];
  /** Why the beat could not be read, or null. */
  error: string | null;
}

/** Splits a beat string into tokens, keeping [ ... ] groups whole. */
function tokenize(beat: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of beat.replace(/\|+/g, " ")) {
    if (ch === "[") depth++;
    if (ch === "]") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function checkAtom(atom: string): string | null {
  if (atom === "," || atom === "_" || atom === "-") return null;
  if (atom === ";") return '";" is two units; write two "," slots instead';
  if (atom.startsWith("~")) return null; // embellishment, attaches to the next atom
  if (atom.startsWith("[")) {
    if (!atom.endsWith("]")) return `unclosed group "${atom}"`;
    const inner = tokenize(atom.slice(1, -1));
    if (inner.length === 0) return "empty group []";
    for (const a of inner) {
      const e = checkAtom(a);
      if (e) return e;
    }
    return null;
  }
  if (!LITERAL.test(atom)) {
    return `"${atom}" is not a valid note or syllable (drop punctuation such as ' - : ( ) and keep octave dots only at the start or end)`;
  }
  return null;
}

/** Parses one beat into slots. Embellishments join the slot they decorate; "-" takes no slot. */
export function parseBeat(beat: string): ParsedBeat {
  const slots: ParsedSlot[] = [];
  let pending = ""; // zero-width prefixes: embellishments and "-"
  for (let tok of tokenize(beat)) {
    let inferred = false;
    if (tok.startsWith("*")) {
      inferred = true;
      tok = tok.slice(1);
      if (!tok) continue;
    }
    const err = checkAtom(tok);
    if (err) return { slots, error: err };
    if (tok.startsWith("~") || tok === "-") {
      pending += tok + " ";
      continue;
    }
    slots.push({ text: pending + tok, inferred });
    pending = "";
  }
  if (pending.trim()) {
    if (pending.trim() === "-" && slots.length > 0) {
      slots[slots.length - 1].text += " -";
    } else {
      return { slots, error: `"${pending.trim()}" at the end of the beat decorates nothing` };
    }
  }
  return { slots, error: null };
}

// ---- Cycles ---------------------------------------------------------------------------------

/** Parses "|4|2|2|" into [4, 2, 2]; null when malformed. */
export function parseCycle(cycle: string): number[] | null {
  const m = /^\s*\|((?:\s*\d+\s*\|)+)\s*$/.exec(cycle || "");
  if (!m) return null;
  const angas = m[1]
    .split("|")
    .filter((s) => s.trim() !== "")
    .map((s) => parseInt(s, 10));
  return angas.length > 0 && angas.every((n) => n > 0) ? angas : null;
}

// ---- Validation -----------------------------------------------------------------------------

/** Normalises role names: sw -> Sw, SH -> Sh, strips anything the DSL cannot use. */
export function normalizeRole(role: string): string {
  const clean = (role || "").replace(/[^A-Za-z0-9]/g, "");
  if (!clean) return "";
  const lower = clean.toLowerCase();
  if (lower === "sw" || lower === "swaram" || lower === "swara") return "Sw";
  if (lower === "sh" || lower === "sahityam" || lower === "sahitya" || lower === "lyrics") return "Sh";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * A slot for the proofreader to look at, with where it is in the grid. A "reading" doubt is one
 * the model could read more than one way. A "filled" one is a unit the page did not write, which
 * the model placed from spacing and alignment. Its alternatives are empty, and it has no box.
 */
export interface Doubt {
  kind: "reading" | "filled";
  /** 0-based index of the section in the transcription. */
  section: number;
  /** The section's heading, which `locateDoubt` looks for in the editor. */
  heading: string;
  /** 1-based line in the section. */
  line: number;
  /** Role as written in the DSL, e.g. "Sw". */
  role: string;
  /** 1-based beat in the line. */
  beat: number;
  /** 1-based slot in the beat. */
  slot: number;
  /** The slot's DSL text. */
  read: string;
  /** Other readings, each a valid slot. May be empty when the model could not name one. */
  alternatives: string[];
  reason: string;
  /** 1-based photo the beat is in. */
  image: number;
  /** The beat's place in that photo, or null when the model gave none that fits in it. */
  box: Box | null;
}

export interface GridReport {
  /** Problems that need another round with the model. */
  errors: string[];
  /** Slots the model supplied because the page did not print them. */
  inferredSlots: number;
  /** Proofreading items about whole lines: location plus what to check. */
  checks: string[];
  /** Slots to look at, line by line: its reading doubts, then its filled-in units. */
  doubts: Doubt[];
}

function sectionName(section: GridSection, index: number): string {
  return section.heading?.trim() ? `"${section.heading.trim()}"` : `section ${index + 1}`;
}

const FILLED_REASON = "not written on the page; placed from spacing and alignment";

/** Clamps a model's box into the photo; null when nothing of it is left. */
function clampBox(box: Box | undefined): Box | null {
  if (!box || ![box.x, box.y, box.w, box.h].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  // Only a box that crosses an edge is recomputed, so one inside the photo comes back as given.
  const clip = (at: number, size: number): [number, number] => {
    if (at >= 0 && at + size <= 1) return [at, size];
    const from = Math.min(Math.max(at, 0), 1);
    return [from, Math.min(at + size, 1) - from];
  };
  const [x, w] = clip(box.x, box.w);
  const [y, h] = clip(box.y, box.h);
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

const stripMark = (text: string) => text.replace(/^\*/, "").trim();

/**
 * Checks one of the model's doubts against the line it is in, and returns it with the slot
 * corrected, or a reason to drop it. A doubt whose `read` names a different slot than its index
 * moves to the slot in the same beat that matches, when exactly one does: models miscount slots
 * more often than they misquote them.
 */
function checkDoubt(
  d: GridDoubt,
  beatsByRole: Map<string, ParsedSlot[][]>,
): { role: string; beat: number; slot: number; read: string } | string {
  const role = normalizeRole(d.role);
  const beats = beatsByRole.get(role);
  if (!beats) return `a doubt names role "${d.role}", which the line does not have`;
  const slots = beats[d.beat - 1];
  if (!slots) return `a doubt names ${role} beat ${d.beat}, which the line does not have`;
  const read = stripMark(d.read || "");
  const at = slots[d.slot - 1];
  if (at && (!read || at.text === read)) return { role, beat: d.beat, slot: d.slot, read: at.text };
  const matches = slots.map((s, i) => (s.text === read ? i : -1)).filter((i) => i >= 0);
  if (matches.length === 1) return { role, beat: d.beat, slot: matches[0] + 1, read };
  return `a doubt names ${role} beat ${d.beat} slot ${d.slot} as "${d.read}", which does not match the beat`;
}

export function validateTranscription(t: Transcription): GridReport {
  const errors: string[] = [];
  const checks: string[] = [];
  const doubts: Doubt[] = [];
  let inferredSlots = 0;

  const docCycle = parseCycle(t.cycle);
  if (!docCycle) errors.push(`Document cycle "${t.cycle}" is not of the form "|4|2|2|".`);
  if (!t.sections || t.sections.length === 0) errors.push("No sections: the page was not transcribed.");

  (t.sections || []).forEach((section, si) => {
    const where = sectionName(section, si);
    const cycle = section.cycle?.trim() ? parseCycle(section.cycle) : docCycle;
    if (!cycle) {
      if (section.cycle?.trim()) errors.push(`${where}: cycle "${section.cycle}" is not of the form "|4|2|2|".`);
      return;
    }
    const cycleBeats = cycle.reduce((a, b) => a + b, 0);
    const bd = section.beatDuration;
    if (!Number.isInteger(bd) || bd < 1 || bd > 32) {
      errors.push(`${where}: beatDuration ${bd} must be a whole number from 1 to 32.`);
      return;
    }

    section.lines.forEach((line, li) => {
      const lwhere = `${where}, line ${li + 1}`;
      if (line.uncertain?.trim()) checks.push(`${lwhere}: ${line.uncertain.trim()}`);
      if (line.roles.length === 0) {
        errors.push(`${lwhere} has no roles.`);
        return;
      }
      const seen = new Set<string>();
      const beatsByRole = new Map<string, ParsedSlot[][]>();
      const filled: Doubt[] = [];
      const at = { section: si, heading: section.heading?.trim() || "", line: li + 1 };
      for (const role of line.roles) {
        const name = normalizeRole(role.role);
        if (!name) errors.push(`${lwhere}: role "${role.role}" needs a name made of letters.`);
        if (seen.has(name)) errors.push(`${lwhere}: role ${name} appears twice; put the second row in its own line.`);
        seen.add(name);
        const parsedBeats: ParsedSlot[][] = [];
        beatsByRole.set(name, parsedBeats);
        role.beats.forEach((beat, bi) => {
          const parsed = parseBeat(beat);
          parsedBeats.push(parsed.slots);
          if (parsed.error) {
            errors.push(`${lwhere}, ${name}, beat ${bi + 1} ("${beat}"): ${parsed.error}.`);
            return;
          }
          parsed.slots.forEach((s, i) => {
            if (!s.inferred) return;
            inferredSlots++;
            filled.push({
              kind: "filled",
              ...at,
              role: name,
              beat: bi + 1,
              slot: i + 1,
              read: s.text,
              alternatives: [],
              reason: FILLED_REASON,
              image: 1,
              box: null,
            });
          });
          if (parsed.slots.length !== bd) {
            errors.push(
              `${lwhere}, ${name}, beat ${bi + 1} ("${beat}") has ${parsed.slots.length} slot(s); ` +
                `beatDuration is ${bd}, so it needs exactly ${bd}.`,
            );
          }
        });
      }

      const reading: Doubt[] = [];
      for (const d of line.doubts || []) {
        const ok = checkDoubt(d, beatsByRole);
        if (typeof ok === "string") {
          checks.push(`${lwhere}: ${ok}; dropped it. Its reason was: ${d.reason}`);
          continue;
        }
        const alternatives = [...new Set((d.alternatives || []).map(stripMark))].filter(
          (a) => a && a !== ok.read && !checkAtom(a),
        );
        reading.push({
          kind: "reading",
          ...at,
          ...ok,
          alternatives,
          reason: (d.reason || "").trim(),
          image: Number.isInteger(d.image) && d.image > 0 ? d.image : 1,
          box: clampBox(d.box),
        });
      }
      const roleOrder = [...beatsByRole.keys()];
      reading.sort(
        (a, b) => roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role) || a.beat - b.beat || a.slot - b.slot,
      );
      doubts.push(...reading, ...filled);

      const counts = line.roles.map((r) => r.beats.length);
      if (new Set(counts).size > 1) {
        const desc = line.roles.map((r) => `${normalizeRole(r.role)} ${r.beats.length}`).join(", ");
        errors.push(`${lwhere}: roles have different numbers of beats (${desc}); they must line up beat for beat.`);
      }
      const beats = Math.max(...counts);
      if (beats % cycleBeats !== 0) {
        if (line.partial) {
          checks.push(`${lwhere}: marked partial (${beats} beats, avartanam is ${cycleBeats}).`);
        } else {
          errors.push(
            `${lwhere} has ${beats} beats, not a multiple of the ${cycleBeats}-beat avartanam. ` +
              `Re-read it; set partial only if the printed line really is shorter or longer.`,
          );
        }
      }
    });
  });
  return { errors, inferredSlots, checks, doubts };
}

// ---- Output ---------------------------------------------------------------------------------

function yamlLine(key: string, value: string): string | null {
  const k = key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!k || !value?.trim()) return null;
  return `${k}: ${JSON.stringify(value.trim())}`; // a JSON string is a valid YAML scalar
}

/** The model's metadata other than the song header's fields, which `headerFor` handles. */
function metadataLines(t: Transcription): string[] {
  return (t.metadata || [])
    .filter((m) => !headerField(m.key))
    .map((m) => yamlLine(m.key, m.value))
    .filter((l): l is string => l != null);
}

/** Front matter lines for a transcription: the song header first, then the rest of what was read. */
function frontMatter(t: Transcription, given: SongHeader): string[] {
  return [...headerLines(headerFor(t, given)), ...metadataLines(t)];
}

/** A front matter line's key, lower case. */
const lineKey = (line: string) => line.slice(0, line.indexOf(":")).trim().toLowerCase();

const FRONT_MATTER = /^\s*---\n([\s\S]*?)\n---[ \t]*(\n|$)/;

/** True when the source has no notation yet: only blank lines and comments. */
export function isBlankNotation(source: string): boolean {
  return source.split("\n").every((l) => l.trim() === "" || l.trim().startsWith("//"));
}

/**
 * Appends a transcribed snippet to notation already in the editor.
 *
 * Front matter may only open a document, so the snippet's front matter is merged into the
 * existing block, or a new block goes at the top. Keys already there are kept as the user has
 * them, matched in any spelling the library reads (`Raga`, `ragam`, `Ragam`). One exception: a
 * snippet given a different ragam makes the song's ragam `Ragamalika`. The title line goes in only
 * when the source has none. The snippet repeats \cycle and \beatDuration only where they differ
 * from the last ones in the source.
 */
export function mergeNotation(existing: string, t: Transcription, given: SongHeader = {}): string {
  if (isBlankNotation(existing)) return toNotation(t, { header: given });
  const header = headerFor(t, given);
  const body = toNotation(t, { metadata: false, after: lastLayout(existing) });
  let head = existing.replace(/\s+$/, "");
  const meta = frontMatter(t, given);
  const fm = FRONT_MATTER.exec(head);
  if (fm) {
    let lines = fm[1].split("\n");
    const fieldOf = (line: string) => headerField(lineKey(line)) ?? lineKey(line);
    const have = new Set(lines.filter((l) => l.includes(":")).map(fieldOf));
    const ragamAt = lines.findIndex((l) => l.includes(":") && headerField(lineKey(l)) === "ragam");
    const was = ragamAt >= 0 ? readHeader(`---\n${lines[ragamAt]}\n---\n`).ragam : undefined;
    // Only a ragam the person gave counts: the model's reading of a heading ("KEDHARM") differs
    // from the user's spelling without the section being in another ragam.
    const now = given.ragam?.trim();
    if (was && now && was.toLowerCase() !== now.toLowerCase() && was !== RAGAMALIKA) {
      lines = lines.map((l, i) => (i === ragamAt ? `${l.slice(0, l.indexOf(":"))}: ${JSON.stringify(RAGAMALIKA)}` : l));
    }
    const add = meta.filter((l) => !have.has(fieldOf(l)));
    if (add.length > 0 || lines.join("\n") !== fm[1]) {
      head = `---\n${[...lines, ...add].join("\n")}\n---\n` + head.slice(fm[0].length);
    }
  } else if (meta.length > 0) {
    head = `---\n${meta.join("\n")}\n---\n` + head;
  }
  if (header.title && !/^>\s*#\s+\S/m.test(head)) {
    const at = FRONT_MATTER.exec(head)?.[0].length ?? 0;
    head = head.slice(0, at) + `${titleLine(header.title)}\n\n` + head.slice(at).replace(/^\n+/, "");
  }
  return `${head}\n\n${body}`;
}

function comment(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Writes the DSL for a transcription. Call validateTranscription first; this does not check
 * counts, it only lays out what it is given. Doubts and filled-in units stay out of the DSL:
 * they belong to the transcription, and the report lists them (#114). A line-wide note from the
 * model becomes a `// check:` comment.
 */
export function toNotation(
  t: Transcription,
  options: {
    /** False leaves out the front matter and the title, for a snippet going after other notation. */
    metadata?: boolean;
    /** The song header the person gave; the model's reading fills what it leaves out. */
    header?: SongHeader;
    /** The layout in force before this snippet, so \cycle and \beatDuration repeat only on a change. */
    after?: { cycle: string | null; beatDuration: number | null };
  } = {},
): string {
  const out: string[] = [];
  if (options.metadata !== false) {
    const meta = frontMatter(t, options.header ?? {});
    if (meta.length > 0) out.push("---", ...meta, "---");
    const title = headerFor(t, options.header ?? {}).title;
    if (title) out.push(titleLine(title), "");
  }

  const docCycle = parseCycle(t.cycle) || [4, 2, 2];
  const cycleText = (angas: number[]) => `\\cycle("|${angas.join("|")}|")`;
  const before = options.after?.cycle ? parseCycle(options.after.cycle) : null;
  if (!before || before.join(",") !== docCycle.join(",")) out.push(cycleText(docCycle));
  let curCycle = docCycle.join(",");
  let curBd = options.after?.beatDuration ?? -1;

  const declared = new Set(["Sw", "Sh"]);
  for (const section of t.sections || []) {
    const angas = (section.cycle?.trim() && parseCycle(section.cycle)) || docCycle;
    out.push("");
    if (section.heading?.trim()) out.push(`> #### ${section.heading.trim()}`, "");
    for (const para of (section.text || "").split("\n").filter((p) => p.trim())) out.push(`> ${para.trim()}`);
    if (angas.join(",") !== curCycle) {
      out.push(cycleText(angas));
      curCycle = angas.join(",");
    }
    if (section.beatDuration !== curBd) {
      out.push(`\\beatDuration(${section.beatDuration})`);
      curBd = section.beatDuration;
    }

    // Bar after beat i: "||" at the end of an avartanam, "|" at the end of an anga.
    const barAfter: string[] = [];
    angas.forEach((n) => {
      for (let i = 1; i < n; i++) barAfter.push("");
      barAfter.push("|");
    });
    barAfter[barAfter.length - 1] = "||";

    for (const line of section.lines) {
      out.push("");
      const rows: string[] = [];
      for (const role of line.roles) {
        const name = normalizeRole(role.role);
        if (!declared.has(name)) {
          out.push(`\\role("${name}", notes=false)`);
          declared.add(name);
        }
        const parts: string[] = [];
        role.beats.forEach((beat, bi) => {
          const { slots } = parseBeat(beat);
          parts.push(slots.map((s) => s.text).join(" "));
          const bar = barAfter[bi % barAfter.length];
          if (bar) parts.push(bar);
        });
        rows.push(`${name}: ${parts.join(" ")}`);
      }
      // A new Line for each grid line, labelled or not: without \line the parser runs the rows
      // of every line in a section into one Line, and doubts count lines (#114).
      out.push(line.label?.trim() ? `\\line(${JSON.stringify(line.label.trim())})` : "\\line()");
      if (line.uncertain?.trim()) out.push(`// check: ${comment(line.uncertain)}`);
      out.push(...rows);
    }
  }
  return out.join("\n") + "\n";
}
