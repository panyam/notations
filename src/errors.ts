/**
 * errors.ts - Where in the source a parse error is, and what to call it.
 *
 * `load()` and `parse()` return galore `ParseError`s and tlex `TokenizerError`s (#69). Each kind
 * keeps its position somewhere different, or only a name to search for. These helpers turn any of
 * them into a line and column an editor can show and select.
 */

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
