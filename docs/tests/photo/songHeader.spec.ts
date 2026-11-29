import { mergeNotation, toNotation, Transcription } from "../../components/photo/grid";
import { headerFor, lastLayout, readHeader, talamName } from "../../components/photo/songHeader";
import { checkNotation } from "../../components/photo/notationChecks";
import { readSong } from "../../scripts/libraryPages";

/** One Adi section at 4 per beat, with what the model read off the page. */
function section(heading: string, read: Transcription["metadata"] = [], beatDuration = 4): Transcription {
  const beat = Array(beatDuration).fill("s").join(" ");
  return {
    metadata: read,
    cycle: "|4|2|2|",
    timing: "",
    sections: [
      {
        heading,
        text: "",
        cycle: "",
        beatDuration,
        lines: [{ label: "", partial: false, uncertain: "", roles: [{ role: "Sw", beats: Array(8).fill(beat) }] }],
      },
    ],
    notes: [],
  };
}

test("talamName names the page's talams, and nothing else", () => {
  expect(talamName("|4|2|2|")).toBe("Adi");
  expect(talamName("|2|4|")).toBe("Rupakam");
  expect(talamName("|4|2|")).toBe("Rupakam");
  expect(talamName(" |3|2|2| ")).toBe("Misra Chapu");
  expect(talamName("|9|")).toBe("");
});

test("headerFor takes what the person gave, then the talam's name, then the page", () => {
  const t = section("Pallavi", [
    { key: "Ragam", value: "KEDHARM" },
    { key: "talam", value: "TALAM. ADHI" },
    { key: "composer", value: "Patnam Subramanya Iyer" },
  ]);
  expect(headerFor(t)).toEqual({ ragam: "KEDHARM", talam: "Adi", composer: "Patnam Subramanya Iyer" });
  expect(headerFor(t, { ragam: "Kedaram", title: "Valachi Vachi", composer: "Patnam" })).toEqual({
    title: "Valachi Vachi",
    composer: "Patnam",
    ragam: "Kedaram",
    talam: "Adi",
  });
});

describe("a ragamalika, section by section", () => {
  const header = { title: "Valachi Vachi", composer: "Patnam Subramanya Iyer" };
  let doc = mergeNotation("", section("Pallavi - Kedaram", [{ key: "ragam", value: "KEDHARM" }]), {
    ...header,
    ragam: "Kedaram",
  });
  const first = doc;
  doc = mergeNotation(doc, section("Anupallavi - Shankarabharanam"), { ...header, ragam: "Shankarabharanam" });
  doc = mergeNotation(doc, section("Chittaswaram - Kalyani", [], 8), { ...header, ragam: "Kalyani" });

  test("the first section's front matter is the header, in the library's spelling", () => {
    expect(first).toMatch(
      /^---\nComposer: "Patnam Subramanya Iyer"\nRagam: "Kedaram"\nTalam: "Adi"\n---\n> # Valachi Vachi\n/,
    );
    expect(first).not.toContain("KEDHARM");
  });

  test("a second ragam makes it a ragamalika, with one front matter and one title", () => {
    expect(doc).toContain('Ragam: "Ragamalika"');
    expect(doc.match(/^---$/gm)).toHaveLength(2);
    expect(doc.match(/^> # /gm)).toHaveLength(1);
  });

  test("\\cycle and \\beatDuration repeat only when they change", () => {
    expect(doc.match(/\\cycle\(/g)).toHaveLength(1);
    expect(doc.match(/\\beatDuration\(\d+\)/g)).toEqual(["\\beatDuration(4)", "\\beatDuration(8)"]);
    const check = checkNotation(doc);
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual([]);
    expect(check.lineCount).toBe(3);
  });

  test("the library reads its title, composer, ragam and talam", () => {
    const song = readSong("Varnams/ValachiVachi.sng", doc);
    expect(song).toMatchObject({
      title: "Valachi Vachi",
      composer: "Patnam Subramanya Iyer",
      ragam: "Ragamalika",
      talam: "Adi",
      errors: [],
    });
  });

  test("readHeader gives the page's fields back after a reload", () => {
    expect(readHeader(doc)).toEqual({
      title: "Valachi Vachi",
      composer: "Patnam Subramanya Iyer",
      ragam: "Ragamalika",
      talam: "Adi",
    });
  });
});

test("a section the model reads differently, with no ragam given, keeps the song's ragam", () => {
  let doc = mergeNotation("", section("Pallavi", []), { ragam: "Kedaram" });
  doc = mergeNotation(doc, section("Anupallavi", [{ key: "ragam", value: "KEDHARM" }]));
  expect(doc).toContain('Ragam: "Kedaram"');
});

test("keys the person typed in another spelling are kept, not doubled", () => {
  const typed =
    '---\nThalam: "Adi"\nraga: "Mohanam"\n---\n\\cycle("|4|2|2|")\n\\beatDuration(4)\n\nSw: s r g p d s. , , ||\n';
  const doc = mergeNotation(typed, section("Charanam"), { ragam: "Mohanam", composer: "X" });
  expect(doc).toMatch(/^---\nThalam: "Adi"\nraga: "Mohanam"\nComposer: "X"\n---\n/);
  expect(doc.match(/\\cycle\(/g)).toHaveLength(1);
  expect(doc.match(/\\beatDuration\(/g)).toHaveLength(1);
});

test("lastLayout finds the last \\cycle and \\beatDuration, or null", () => {
  expect(lastLayout('\\cycle("|4|2|2|")\n\\beatDuration(2)\n\\cycle( "|3|" )\n\\beatDuration(4)')).toEqual({
    cycle: "|3|",
    beatDuration: 4,
  });
  expect(lastLayout("Sw: s r g")).toEqual({ cycle: null, beatDuration: null });
});

test("toNotation with no header and nothing read writes no front matter", () => {
  const dsl = toNotation({ ...section("Pallavi"), cycle: "|9|" });
  expect(dsl.startsWith('\\cycle("|9|")')).toBe(true);
});
