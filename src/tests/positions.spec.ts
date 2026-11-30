import { load } from "../loader";
import { atomAt, atomsIn, sourceAtom, walkAtoms } from "../positions";
import { Atom, Group, Literal, Note, Syllable } from "../core";

const parseAtoms = (src: string): Atom[] => {
  const [notation, , errors] = load(src);
  expect(errors).toEqual([]);
  return [...walkAtoms(notation)];
};

const textOf = (src: string, a: Atom) => src.substring(a.sourceRange![0], a.sourceRange![1]);

describe("atom source ranges (#102)", () => {
  test("each note, space and group covers its own text in the source", () => {
    const src = 'Sw: S R [G M] ,\nSh: "sa" ri ga ma ,';
    const atoms = parseAtoms(src);
    const texts = atoms.map((a) => textOf(src, a));
    expect(texts).toEqual(["S", "R", "[G M]", "G", "M", ",", '"sa"', "ri", "ga", "ma", ","]);
  });

  test("ranges count from the start of the whole source, front matter included", () => {
    const src = "---\nragam: Mohanam\n---\nSw: S R";
    const [s, r] = parseAtoms(src);
    expect(s.sourceRange![0]).toBe(src.indexOf("S R"));
    expect(textOf(src, r)).toBe("R");
  });

  test("octave dots and a gamaka are part of the note they mark", () => {
    const src = '\\cycle("|4|")\nSw: .S S. ~/ g';
    expect(parseAtoms(src).map((a) => textOf(src, a))).toEqual([".S", "S.", "~/ g"]);
  });

  test("a note derived from a parsed one points back to it and keeps its range", () => {
    const lit = new Literal("S");
    lit.sourceRange = [4, 5];
    for (const derived of [Note.fromLit(lit), Syllable.fromLit(lit), lit.clone()]) {
      expect(sourceAtom(derived)).toBe(lit);
      expect(derived.sourceRange).toEqual([4, 5]);
    }
  });

  test("the rest of a note split across a beat points back to the note", () => {
    const note = new Note("S");
    note.sourceRange = [4, 5];
    note.duration = note.duration.timesNum(2);
    const spill = note.splitAt(note.duration.divbyNum(2))!;
    expect(sourceAtom(spill)).toBe(note);
    expect(spill.sourceRange).toEqual([4, 5]);
  });
});

describe("atomAt (#102)", () => {
  const src = "Sw: S R [G M] ,";
  const [notation] = load(src);

  test("finds the note under a caret, including just after its last character", () => {
    expect((atomAt(notation, src.indexOf("R")) as Literal).value).toBe("R");
    expect((atomAt(notation, src.indexOf("R") + 1) as Literal).value).toBe("R");
  });

  test("prefers the note inside a group over the group", () => {
    expect((atomAt(notation, src.indexOf("G")) as Literal).value).toBe("G");
    expect(atomAt(notation, src.indexOf("[")) instanceof Group).toBe(true);
  });

  test("finds nothing in the role name or in a gap between notes", () => {
    expect(atomAt(notation, 1)).toBeNull();
    const [spaced] = load("Sw: S  R");
    expect(atomAt(spaced, "Sw: S ".length)).toBeNull();
  });
});

describe("atomsIn (panyam/notation#294)", () => {
  const src = "Sw: S R [G M] ,";
  const [notation] = load(src);
  const values = (atoms: Atom[]) => atoms.map((a) => (a as Literal).value);

  test("finds every note a selection touches, in source order", () => {
    expect(values(atomsIn(notation, src.indexOf("R"), src.indexOf("M") + 1))).toEqual(["R", "G", "M"]);
  });

  test("counts a note the selection only partly covers", () => {
    const S = src.indexOf("S R");
    expect(values(atomsIn(notation, S + 1, src.indexOf("R") + 1))).toEqual(["R"]);
    expect(values(atomsIn(notation, S - 1, S + 1))).toEqual(["S"]);
  });

  test("gives the notes in a group, not the group", () => {
    expect(atomsIn(notation, src.indexOf("["), src.indexOf("]") + 1).some((a: Atom) => a instanceof Group)).toBe(false);
    expect(values(atomsIn(notation, src.indexOf("["), src.indexOf("]") + 1))).toEqual(["G", "M"]);
  });

  test("finds nothing for an empty span or one over the role name", () => {
    expect(atomsIn(notation, src.indexOf("R"), src.indexOf("R"))).toEqual([]);
    expect(atomsIn(notation, 0, 3)).toEqual([]);
  });
});

describe("a group split across beats (panyam/notation#294)", () => {
  // The outer group runs past its beat, so layout moves D into a new group in the next beat.
  const src = "Sw: S R [G [M P] D] N";
  const [notation] = load(src);
  const at = (text: string) => src.indexOf(text);
  const values = (atoms: Atom[]) => atoms.filter((a) => a instanceof Literal).map((a) => (a as Literal).value);

  test("walkAtoms still reaches the notes layout moved out of the group, once each", () => {
    const notes = values([...walkAtoms(notation)]);
    expect(notes).toEqual(["S", "R", "G", "M", "P", "D", "N"]);
  });

  test("atomAt and atomsIn find a moved note", () => {
    expect((atomAt(notation, at("D")) as Literal).value).toBe("D");
    expect(values(atomsIn(notation, at("P"), at("D") + 1))).toEqual(["P", "D"]);
  });

  test("the pieces of a split group derive from the group the parser made", () => {
    const outer = [...walkAtoms(notation)].find((a) => a instanceof Group && a.sourceRange![0] == at("[G"))! as Group;
    expect(outer.splitPieces.length).toBeGreaterThan(0);
    for (const piece of outer.splitPieces) {
      expect(piece.origin).toBe(outer);
      expect(sourceAtom(piece)).toBe(outer);
    }
  });

  test("a group split twice keeps every piece on the parsed group", () => {
    const long = "Sw: [S R G M P D N S. R. G. M. P.]";
    const [n] = load(long);
    expect(values([...walkAtoms(n)])).toEqual(["S", "R", "G", "M", "P", "D", "N", "S", "R", "G", "M", "P"]);
  });
});

describe("tokenizer error lengths", () => {
  // tlex's Token.end is exclusive, so a token is end - start characters long.
  test("an invalid gamaka's error covers exactly its text", () => {
    const [, , errors] = load('\\cycle("|4|")\nSw: ~zzz g');
    const err = errors.find((e: any) => e.type == "InvalidEmbelishment") as any;
    expect(err.length).toBe("~zzz".length);
  });
});
