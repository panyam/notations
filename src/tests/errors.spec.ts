import { load } from "../loader";
import { errorHint, errorLocation, errorMessage } from "../errors";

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

describe("errorHint", () => {
  const hint = (source: string) => errorHint(firstError(source), source);

  test("says no bracket is open for a stray closer", () => {
    expect(hint("Sw: s r\n\nSw: p , n ) , S.")).toBe("There's no '(' open for it to close.");
  });

  test("names the bracket still open when a different one closes", () => {
    expect(hint("Sw: s r\nSw: [ p n } S.")).toBe("The '[' on line 2 is still open. Close it with ']' first.");
    expect(hint("\\repeat(2) {\n  s r ]")).toBe("The '{' on line 1 is still open. Close it with '}' first.");
  });

  test("ignores brackets in strings, comments and > lines", () => {
    expect(hint('\\line("a [ (")\n// ( [\n/* [ */\n> #### ( Pallavi\nSw: s ] r')).toBe(
      "There's no '[' open for it to close.",
    );
  });

  test("names the bracket never closed when the input ends", () => {
    expect(hint("Sw: s r\nSw: [ p d")).toBe("The '[' on line 2 is never closed.");
  });

  test("suggests the closest command for a misspelled one", () => {
    expect(hint('\\cylce("|4|")\nSw: s r')).toBe("Did you mean \\cycle?");
    expect(hint('\\Lines("a")')).toBe("Did you mean \\line?");
  });

  test("lists the commands when no name is close", () => {
    expect(hint("\\xyzzy(1)")).toBe(
      "The commands are \\line, \\role, \\layout, \\beatDuration, \\breaks, \\cycle, \\section, \\group and \\repeat.",
    );
  });

  test("gives null when it has nothing to add", () => {
    expect(hint('\\cycle("|4x|")')).toBeNull();
    expect(errorHint(new Error("boom"), "Sw: s")).toBeNull();
  });
});
