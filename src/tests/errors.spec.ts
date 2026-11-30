import { load } from "../loader";
import { errorLocation, errorMessage } from "../errors";

function firstError(source: string) {
  const [, , errors] = load(source, { log: false });
  expect(errors.length).toBeGreaterThan(0);
  return errors[0];
}

describe("errorLocation", () => {
  test("finds a stray token by its offset, as a 1-based line and column", () => {
    const source = "Sw: s r g m\n\nSw: p , n ) , S.";
    const loc = errorLocation(firstError(source), source);
    expect(loc).toEqual({ offset: 23, length: 1, line: 3, column: 11 });
    expect(source.slice(loc!.offset, loc!.offset + loc!.length)).toBe(")");
  });

  test("puts an error at the end of the input at the source's last character", () => {
    const source = "Sw: [ s r";
    expect(errorLocation(firstError(source), source)).toEqual({ offset: 9, length: 0, line: 1, column: 10 });
  });

  test("reads a tokenizer error's offset and length", () => {
    const source = "Sw: s r\nSw: s~~~ r";
    expect(errorLocation(firstError(source), source)).toEqual({ offset: 13, length: 3, line: 2, column: 6 });
  });

  test("finds an unknown command by its name in the source", () => {
    const source = "Sw: s r\n\\NoSuch(1)\nSw: g m";
    expect(errorLocation(firstError(source), source)).toEqual({ offset: 8, length: 7, line: 2, column: 1 });
  });

  test("finds a command with bad params by its name", () => {
    const source = 'Sw: s r\n  \\cycle("zz")';
    expect(errorLocation(firstError(source), source)).toEqual({ offset: 10, length: 6, line: 2, column: 3 });
  });

  test("puts a front matter error on the line it names, counting the opening ---", () => {
    const source = "---\nragam: x\n  - bad\n---\nSw: s r";
    expect(errorLocation(firstError(source), source)).toEqual({ offset: 13, length: 7, line: 3, column: 1 });
  });

  test("gives null for an error it can't place", () => {
    expect(errorLocation(new Error("boom"), "Sw: s")).toBeNull();
    expect(errorLocation("boom", "Sw: s")).toBeNull();
    const [, , errors] = load("\\nosuch(1)", { log: false });
    expect(errorLocation(errors[0], "a source without that command")).toBeNull();
  });
});

describe("errorMessage", () => {
  test("names an unexpected token by its text", () => {
    expect(errorMessage(firstError("Sw: p , n ) , S."))).toBe("Unexpected ')'");
  });

  test("says the input ended early", () => {
    expect(errorMessage(firstError("Sw: [ s r"))).toBe("Unexpected end of input");
  });

  test("keeps other errors' own messages", () => {
    expect(errorMessage(firstError("\\nosuch(1)"))).toBe("Invalid command: nosuch");
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("boom")).toBe("boom");
  });
});
