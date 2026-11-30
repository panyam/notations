/**
 * layout.ts - Asks a model where each section of a notebook page is, for the region picker (#116).
 *
 * Pixels find rows well, but they can't tell a raga's heading from a row of notation on a ruled
 * page. One small request to Sonnet names each section and gives its rough box. `fitSections` in
 * rows.ts then moves each box onto whole rows, since a model's coordinates are a few pixels off,
 * and a few pixels can cut a row of octave dots in half.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { estimateCost } from "./pricing";

/** The model that finds sections. Sonnet reads page layout well at a fraction of Opus's price. */
export const LAYOUT_MODEL = "claude-sonnet-5-5";

/** One section as the model reports it, in fractions of the image from its top left. */
export interface ModelSection {
  name: string;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** What `findSections` returns. */
export interface LayoutResult {
  sections: ModelSection[];
  /** The model that answered, which a server-side fallback can change. */
  model: string;
  /** Estimated US dollars, or null when the model has no rates. */
  costUsd: number | null;
}

/** The reply's shape, enforced by structured outputs. */
export const LAYOUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sections"],
  properties: {
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "top", "bottom", "left", "right"],
        properties: {
          name: { type: "string" },
          top: { type: "number" },
          bottom: { type: "number" },
          left: { type: "number" },
          right: { type: "number" },
        },
      },
    },
  },
} as const;

export const LAYOUT_PROMPT = `This is one page of handwritten Carnatic music notation, often from a ruled notebook.

List the sections on the page, top to bottom. A section starts at a heading, such as a raga name ("Kalyani") or a part name ("Pallavi", "Chittaswaram"), and holds every row below it up to the next heading. A row of swaras with lyrics under it belongs to the same section. When the page has two columns and one row of notation runs across both, the section spans both columns. A part name in one column and a raga name in the other column at about the same height head the same section.

For each section give:
- name: the part and raga as written, "Part - Raga" when both appear ("Pallavi - Kedaram"), otherwise the one name. Use "Section N" when there is no heading.
- top, bottom, left, right: the box around the section's heading and all its rows, as fractions of the image width and height from the top left (0 to 1). Include octave dots and marks above or below the letters.

Leave out page furniture: titles or composer lines that head the whole page, page numbers, stamps and margin notes. If the page has no notation, return no sections.`;

/** The text of a reply. */
function textOf(message: BetaMessage): string {
  return message.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/**
 * Reads the model's sections, dropping any box that isn't a box: coordinates outside 0 to 1 are
 * clamped, and a box whose bottom isn't below its top, or whose right isn't past its left, goes.
 * Returns null when the text isn't the expected JSON.
 */
export function parseSections(text: string): ModelSection[] | null {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || !Array.isArray(data.sections)) return null;
  const clamp = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : NaN);
  const out: ModelSection[] = [];
  for (const s of data.sections) {
    const box = { top: clamp(s?.top), bottom: clamp(s?.bottom), left: clamp(s?.left), right: clamp(s?.right) };
    if (Object.values(box).some(Number.isNaN) || box.bottom <= box.top || box.right <= box.left) continue;
    const name = typeof s.name === "string" && s.name.trim() ? s.name.trim() : `Section ${out.length + 1}`;
    out.push({ name, ...box });
  }
  return out.sort((a, b) => a.top - b.top);
}

/**
 * Asks the layout model for the sections on one page image. Throws on API errors, an abort, a
 * refusal, or a reply that isn't the expected JSON.
 */
export async function findSections(
  client: Anthropic,
  image: { data: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" },
  signal?: AbortSignal,
): Promise<LayoutResult> {
  const message = await client.beta.messages.create(
    {
      model: LAYOUT_MODEL,
      max_tokens: 16000,
      output_config: {
        effort: "low",
        format: { type: "json_schema", schema: LAYOUT_SCHEMA as unknown as Record<string, unknown> },
      },
      // On a policy decline the API retries on a fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
            { type: "text", text: LAYOUT_PROMPT },
          ],
        },
      ],
    },
    { signal },
  );
  if (message.stop_reason === "refusal") {
    const why = message.stop_details?.explanation;
    throw new Error(why ? `The model declined to read this page: ${why}` : "The model declined to read this page.");
  }
  const sections = parseSections(textOf(message));
  if (!sections) throw new Error("The model's reply about this page's sections wasn't readable.");
  const costUsd = estimateCost(message.model, {
    inputTokens: message.usage.input_tokens,
    cacheWriteTokens: message.usage.cache_creation_input_tokens || 0,
    cacheReadTokens: message.usage.cache_read_input_tokens || 0,
    outputTokens: message.usage.output_tokens,
  });
  return { sections, model: message.model, costUsd };
}
