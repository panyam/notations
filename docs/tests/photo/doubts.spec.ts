import {
  GridDoubt,
  mergeNotation,
  toNotation,
  Transcription,
  validateTranscription,
} from "../../components/photo/grid";
import {
  applyAlternative,
  boxInView,
  describeDoubt,
  doubtKey,
  doubtsReport,
  locateDoubt,
  viewAround,
} from "../../components/photo/doubts";

const BOX = { x: 0.5, y: 0.6, w: 0.05, h: 0.1 };

/** Kedaram's line 2, right half, as one Adi line at 4 per beat; the doubt is the second S. */
function kedaram(doubts: GridDoubt[], heading = "Pallavi - Kedaram"): Transcription {
  return {
    metadata: [],
    cycle: "|4|2|2|",
    timing: "",
    sections: [
      {
        heading,
        text: "",
        cycle: "",
        beatDuration: 4,
        lines: [
          {
            label: "",
            partial: false,
            uncertain: "",
            roles: [
              {
                role: "Sw",
                beats: ["p n s r", "s. n s r", "s s n n", "p , m g", "s , , s.", "n p m g", ", n p m", "g r s .n"],
              },
            ],
            doubts: [],
          },
          {
            label: "",
            partial: false,
            uncertain: "",
            roles: [
              {
                role: "Sw",
                beats: ["p n s r", "s. n s r", "s s n n", "p , m g", "s , , s.", "n p m g", ", n p m", "g r s .n"],
              },
            ],
            doubts,
          },
        ],
      },
    ],
    notes: [],
  };
}

const sDot: GridDoubt = {
  role: "Sw",
  beat: 5,
  slot: 4,
  read: "s.",
  alternatives: ["s"],
  reason: "the mark above may be a dot or a gamaka tick",
  image: 1,
  box: BOX,
};

describe("validateTranscription doubts", () => {
  test("keeps a doubt that matches its slot", () => {
    const [d] = validateTranscription(kedaram([sDot])).doubts;
    expect(d).toEqual({
      kind: "reading",
      section: 0,
      heading: "Pallavi - Kedaram",
      line: 2,
      role: "Sw",
      beat: 5,
      slot: 4,
      read: "s.",
      alternatives: ["s"],
      reason: "the mark above may be a dot or a gamaka tick",
      image: 1,
      box: BOX,
    });
  });

  test("moves a miscounted slot to the one in the beat that matches what was read", () => {
    const [d] = validateTranscription(kedaram([{ ...sDot, slot: 3 }])).doubts;
    expect(d.slot).toBe(4);
  });

  test("drops a doubt that names a role, beat or reading the line does not have, and says so", () => {
    const r = validateTranscription(
      kedaram([
        { ...sDot, role: "Sh" },
        { ...sDot, beat: 9 },
        { ...sDot, read: "g" },
      ]),
    );
    expect(r.doubts).toEqual([]);
    expect(r.errors).toEqual([]);
    expect(r.checks).toEqual([
      expect.stringContaining('role "Sh"'),
      expect.stringContaining("beat 9"),
      expect.stringContaining('as "g"'),
    ]);
  });

  test("keeps only alternatives that are valid slots and differ from the reading", () => {
    const [d] = validateTranscription(kedaram([{ ...sDot, alternatives: ["s", "*s", "s.", "s'", ""] }])).doubts;
    expect(d.alternatives).toEqual(["s"]);
  });

  test("clamps a box into the photo, and drops one outside it", () => {
    const inside = validateTranscription(kedaram([{ ...sDot, box: { x: 0.9, y: -0.1, w: 0.2, h: 0.3 } }])).doubts[0];
    expect(inside.box!.x).toBeCloseTo(0.9);
    expect(inside.box!.y).toBe(0);
    expect(inside.box!.w).toBeCloseTo(0.1);
    expect(inside.box!.h).toBeCloseTo(0.2);
    const outside = validateTranscription(kedaram([{ ...sDot, box: { x: 1.2, y: 0, w: 0.1, h: 0.1 } }])).doubts[0];
    expect(outside.box).toBeNull();
  });

  test("lists a line's doubts in role, beat and slot order, as the model may not", () => {
    const later = { ...sDot, beat: 8, slot: 4, read: ".n", alternatives: ["n"] };
    const earlier = { ...sDot, beat: 1, slot: 1, read: "p", alternatives: [".p"] };
    const r = validateTranscription(kedaram([later, sDot, earlier]));
    expect(r.doubts.map((d) => `${d.beat}.${d.slot}`)).toEqual(["1.1", "5.4", "8.4"]);
  });

  test("a line saved before doubts existed has none", () => {
    const t = kedaram([]);
    delete t.sections[0].lines[1].doubts;
    expect(validateTranscription(t).doubts).toEqual([]);
  });
});

describe("locateDoubt", () => {
  const doubt = validateTranscription(kedaram([sDot])).doubts[0];

  test("finds the slot in the generated notation", () => {
    const src = toNotation(kedaram([sDot]));
    expect(locateDoubt(src, doubt)).toMatchObject({ found: true, text: "s." });
  });

  test("still finds it after hand edits elsewhere and to the slot itself", () => {
    let src = toNotation(kedaram([sDot]));
    src = src.replace("> #### Pallavi - Kedaram", "\\line()\nSw: s r g m p d n s. ||\n\n> #### Pallavi - Kedaram");
    const at = src.lastIndexOf("s , , s.") + "s , , ".length;
    src = src.slice(0, at) + "S." + src.slice(at + 2);
    const place = locateDoubt(src, doubt);
    expect(place).toMatchObject({ found: true, text: "S." });
  });

  test("takes the last section with the heading, as a re-run goes after the first", () => {
    const src = mergeNotation(toNotation(kedaram([])), kedaram([sDot]));
    const place = locateDoubt(src, doubt);
    expect(place.found).toBe(true);
    if (place.found) expect(place.start).toBeGreaterThan(src.lastIndexOf("Kedaram"));
  });

  test("says why when the heading, line or beat is gone", () => {
    const src = toNotation(kedaram([sDot]));
    expect(locateDoubt(src.replace("Kedaram", "Kedharam"), doubt)).toEqual({
      found: false,
      reason: 'no section headed "Pallavi - Kedaram"',
    });
    expect(locateDoubt(src, { ...doubt, line: 3 })).toMatchObject({
      found: false,
      reason: expect.stringContaining("no line 3"),
    });
    expect(locateDoubt(src, { ...doubt, beat: 9 })).toMatchObject({
      found: false,
      reason: expect.stringContaining("no longer"),
    });
  });

  test("a section with no heading counts lines from the top", () => {
    const src = toNotation(kedaram([sDot], ""));
    const d = validateTranscription(kedaram([sDot], "")).doubts[0];
    expect(locateDoubt(src, d)).toMatchObject({ found: true, text: "s." });
  });
});

test("describeDoubt names the place, the reading, the alternatives and the reason", () => {
  const d = validateTranscription(kedaram([sDot])).doubts[0];
  expect(describeDoubt(d)).toBe(
    'Pallavi - Kedaram, line 2, Sw beat 5 slot 4: "s." or "s": the mark above may be a dot or a gamaka tick',
  );
});

test("doubtsReport points each reading doubt at its line and column, and groups filled-in units by line", () => {
  const t = kedaram([sDot]);
  t.sections[0].lines[0].roles[0].beats[3] = "p *, m g";
  const src = toNotation(t);
  const lines = doubtsReport(validateTranscription(t).doubts, src, "s1.sng");
  const at = locateDoubt(
    src,
    validateTranscription(t).doubts.find((d) => d.kind === "reading")!,
  );
  const row = at.found ? src.slice(0, at.start).split("\n").length : -1;
  expect(lines).toEqual([
    "doubts: 1",
    expect.stringMatching(
      new RegExp(`^  - Pallavi - Kedaram, line 2, Sw beat 5 slot 4: .*\\(s1\\.sng:${row}:\\d+\\)$`),
    ),
    "",
    "filled in: 1",
    "  - Pallavi - Kedaram, line 1: Sw 4.2",
  ]);
});

describe("for the doubts strip", () => {
  const doubt = () => validateTranscription(kedaram([sDot])).doubts[0];

  test("doubtKey names the kind and place, so it survives a reload", () => {
    expect(doubtKey(doubt())).toBe("reading:0:2:Sw:5:4");
    expect(doubtKey(JSON.parse(JSON.stringify(doubt())))).toBe(doubtKey(doubt()));
  });

  test("applyAlternative replaces only the slot, after hand edits above it", () => {
    let src = toNotation(kedaram([sDot]));
    src = "// my notes\n" + src;
    const r = applyAlternative(src, doubt(), "s");
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.source.length).toBe(src.length - 1);
    expect(r.source.slice(r.start, r.end)).toBe("s");
    expect(locateDoubt(r.source, doubt())).toMatchObject({ found: true, text: "s" });
  });

  test("applyAlternative says why when the slot is gone", () => {
    const src = toNotation(kedaram([sDot])).replace("Kedaram", "Kedharam");
    expect(applyAlternative(src, doubt(), "s")).toEqual({
      found: false,
      reason: 'no section headed "Pallavi - Kedaram"',
    });
  });

  test("viewAround keeps room around the box inside the image, and boxInView places the box in it", () => {
    const view = viewAround(BOX);
    expect(view.x).toBeCloseTo(0.425);
    expect(view.y).toBeCloseTo(0.55);
    expect(view.w).toBeCloseTo(0.2);
    expect(view.h).toBeCloseTo(0.2);
    const b = boxInView(BOX, view);
    expect(b.x).toBeCloseTo(0.375);
    expect(b.y).toBeCloseTo(0.25);
    expect(b.w).toBeCloseTo(0.25);
    expect(b.h).toBeCloseTo(0.5);
    expect(viewAround({ x: 0, y: 0.95, w: 0.1, h: 0.1 })).toEqual({
      x: 0,
      y: expect.closeTo(0.9),
      w: expect.closeTo(0.25),
      h: expect.closeTo(0.1),
    });
    expect(viewAround(null)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});
