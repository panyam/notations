/**
 * errors.ts - Where in the source a parse error is, and what to call it.
 *
 * `load()` and `parse()` return galore `ParseError`s and tlex `TokenizerError`s (#69). Each kind
 * keeps its position somewhere different, or only a name to search for. These helpers turn any of
 * them into a line and column an editor can show and select, and a hint at the fix.
 */

import { COMMANDS } from "./commands";

/** A span of the source, with the 1-based line and column it starts at. */
export interface ErrorLocation {
  offset: number;
  length: number;
  line: number;
  column: number;
}

/**
 * Where `error` is in `source`, or null when the error carries nothing to place it by.
 *
 * - An unexpected token is at the token. One at the end of the input is an empty span at the end.
 * - A tokenizer error is at its own offset and length.
 * - A bad or unknown command is at the first `\name` in the source, ignoring case, since the parser
 *   keeps only the name. A source that calls it twice places both errors at the first call.
 * - A front matter error spans the line it names. That line counts the opening `---` as line 1.
 */
export function errorLocation(error: unknown, source: string): ErrorLocation | null {
  const span = errorSpan(error, source);
  if (!span) return null;
  const [offset, length] = span;
  const before = source.slice(0, offset);
  const line = before.split("\n").length;
  return { offset, length, line, column: offset - before.lastIndexOf("\n") };
}

/**
 * A short message for `error`. An unexpected token is named by its text, so a stray `)` reads
 * "Unexpected ')'" rather than "Unexpected Token: 'CLOSE_PAREN'". Other errors keep their own
 * message.
 */
export function errorMessage(error: unknown): string {
  const e = error as any;
  if (e?.type === "UnexpectedToken") {
    const token = e.value?.token;
    return token ? `Unexpected '${token.value}'` : "Unexpected end of input";
  }
  return e?.message ?? String(error);
}

/**
 * A sentence on how to fix `error`, or null when there's nothing to add to its message.
 *
 * - A stray `)`, `]` or `}` names the bracket still open, or says none of its kind is.
 * - An input that ends early names the bracket never closed.
 * - An unknown command suggests the closest command name, within two edits, or lists them all.
 *
 * Brackets inside strings, comments and `>` lines don't count, as the tokenizer skips them too.
 */
export function errorHint(error: unknown, source: string): string | null {
  const e = error as any;
  if (!e || typeof e !== "object") return null;
  if (e.type === "UnexpectedToken") {
    const token = e.value?.token;
    const open = openBrackets(source, token ? token.start : source.length);
    if (!token) {
      const last = open[open.length - 1];
      return last ? `The '${last.char}' on line ${last.line} is never closed.` : null;
    }
    const opener = OPENERS[token.value as string];
    if (!opener) return null;
    const last = open[open.length - 1];
    if (!last) return `There's no '${opener}' open for it to close.`;
    if (last.char !== opener) {
      return `The '${last.char}' on line ${last.line} is still open. Close it with '${CLOSERS[last.char]}' first.`;
    }
    return null;
  }
  if (e.type === "InvalidCommand" && typeof e.value === "string") {
    const names = Object.keys(COMMANDS);
    const wanted = e.value.toLowerCase();
    let best: string | null = null;
    let bestDistance = 3;
    for (const name of names) {
      const d = editDistance(wanted, name.toLowerCase());
      if (d < bestDistance) [best, bestDistance] = [name, d];
    }
    if (best) return `Did you mean \\${best}?`;
    const listed = names.map((n) => "\\" + n);
    return `The commands are ${listed.slice(0, -1).join(", ")} and ${listed[listed.length - 1]}.`;
  }
  return null;
}

const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const OPENERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/**
 * The brackets still open at `end`, innermost last, each with its 1-based line. A closer pops the
 * innermost opener of its kind, so one stray closer doesn't hide every bracket open before it.
 */
function openBrackets(source: string, end: number): { char: string; line: number }[] {
  const open: { char: string; line: number }[] = [];
  let line = 1;
  let atLineStart = true;
  for (let i = 0; i < end; i++) {
    const c = source[i];
    if (c === "\n") {
      line++;
      atLineStart = true;
      continue;
    }
    if (atLineStart && c === ">") {
      while (i + 1 < end && source[i + 1] !== "\n") i++;
      continue;
    }
    if (c !== " " && c !== "\t") atLineStart = false;
    if (c === "/" && source[i + 1] === "/") {
      while (i + 1 < end && source[i + 1] !== "\n") i++;
    } else if (c === "/" && source[i + 1] === "*") {
      const close = source.indexOf("*/", i + 2);
      const stop = close < 0 ? end : Math.min(end, close + 2);
      for (; i < stop - 1; i++) if (source[i] === "\n") line++;
    } else if (c === '"' || c === "'") {
      for (i++; i < end && source[i] !== c && source[i] !== "\n"; i++) if (source[i] === "\\") i++;
    } else if (CLOSERS[c]) {
      open.push({ char: c, line });
    } else if (OPENERS[c]) {
      const at = open.map((b) => b.char).lastIndexOf(OPENERS[c]);
      if (at >= 0) open.splice(at, 1);
    }
  }
  return open;
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

function errorSpan(error: unknown, source: string): [number, number] | null {
  const e = error as any;
  if (!e || typeof e !== "object") return null;
  switch (e.type) {
    case "UnexpectedToken": {
      const token = e.value?.token;
      return token ? [token.start, token.end - token.start] : [source.length, 0];
    }
    case "InvalidCommand":
    case "InvalidCommandParams": {
      if (typeof e.value !== "string") return null;
      const at = source.toLowerCase().indexOf("\\" + e.value.toLowerCase());
      return at < 0 ? null : [at, e.value.length + 1];
    }
    case "FrontMatter": {
      const lines = source.split("\n");
      if (typeof e.value !== "number" || e.value < 1 || e.value > lines.length) return null;
      const offset = lines.slice(0, e.value - 1).reduce((n, l) => n + l.length + 1, 0);
      return [offset, lines[e.value - 1].length];
    }
  }
  if (typeof e.offset === "number") return [e.offset, typeof e.length === "number" ? e.length : 0];
  return null;
}
