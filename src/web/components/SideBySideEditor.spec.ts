/**
 * @jest-environment jsdom
 */
import SideBySideEditor from "./SideBySideEditor";

// The notation renderer measures SVG text, and jsdom has no layout.
(SVGElement.prototype as any).getBBox = () => ({ x: 0, y: 0, width: 10, height: 10 });

describe("SideBySideEditor", () => {
  test("renders a clean source and reports no errors", () => {
    const onParseError = jest.fn();
    const editor = new SideBySideEditor({ initialSource: "Sw: S R G M", onParseError });
    expect(onParseError).not.toHaveBeenCalled();
    expect(editor.getNotation()).not.toBeNull();
    expect(editor.outputElement.querySelector("svg")).not.toBeNull();
  });

  // load() drops a bad command and keeps the rest (#69), so the rest still renders (#94).
  test("renders the valid lines when one command is unknown", () => {
    const onParseError = jest.fn();
    const onNotationParsed = jest.fn();
    const editor = new SideBySideEditor({ onParseError, onNotationParsed });
    editor.editorElement.value = "Sw: S R G M\n\\noTala";

    expect(editor.render()).toBe(false);
    expect(onParseError).toHaveBeenCalledTimes(1);
    expect(onParseError.mock.calls[0][0][0].message).toMatch(/notala/i);
    expect(onNotationParsed).toHaveBeenCalledTimes(1);
    expect(editor.getNotation()).not.toBeNull();
    expect(editor.outputElement.querySelector("svg")).not.toBeNull();
  });
});

describe("render and the input debounce", () => {
  afterEach(() => jest.useRealTimers());

  test("a render cancels the debounced render that typing started, so errors log once", () => {
    jest.useFakeTimers();
    const onParseError = jest.fn();
    const editor = new SideBySideEditor({ onParseError, debounceDelay: 300 });
    editor.editorElement.value = "Sw: s ) r";
    editor.editorElement.dispatchEvent(new Event("input"));
    editor.render();
    jest.advanceTimersByTime(1000);
    expect(onParseError).toHaveBeenCalledTimes(1);
  });

  test("typing after a render still renders once the debounce runs out", () => {
    jest.useFakeTimers();
    const onNotationParsed = jest.fn();
    const editor = new SideBySideEditor({ onNotationParsed, debounceDelay: 300 });
    editor.render();
    editor.editorElement.value = "Sw: s r";
    editor.editorElement.dispatchEvent(new Event("input"));
    jest.advanceTimersByTime(1000);
    expect(onNotationParsed).toHaveBeenCalledTimes(2);
  });
});

describe("cursor sync (panyam/notation#294)", () => {
  const SRC = "Sw: S R G M";
  const R = SRC.indexOf("R");
  const marked = (editor: SideBySideEditor) =>
    [...editor.outputElement.querySelectorAll(".mark-cursor")].map((el) => el.getAttribute("sourceatomid"));
  const atomOf = (editor: SideBySideEditor, value: string) =>
    [...editor.outputElement.querySelectorAll("g.atomViewRootGroup")].find((g) => g.textContent?.trim() == value)!;
  const caretAt = (editor: SideBySideEditor, offset: number) => {
    editor.editorElement.setSelectionRange(offset, offset);
    editor.editorElement.dispatchEvent(new Event("keyup"));
  };

  test("a caret on a note marks that note in the output", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    caretAt(editor, R);
    expect(marked(editor)).toEqual([atomOf(editor, "R").getAttribute("sourceatomid")]);
  });

  test("a caret off any note clears the mark", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    caretAt(editor, R);
    caretAt(editor, 1);
    expect(marked(editor)).toEqual([]);
  });

  test("clicking a rendered note selects its source text", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    const g = atomOf(editor, "G");
    (g.querySelector("text") ?? g).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const { selectionStart, selectionEnd, value } = editor.editorElement;
    expect(value.substring(selectionStart, selectionEnd)).toBe("G");
    expect(marked(editor)).toEqual([g.getAttribute("sourceatomid")]);
  });

  test("clicking outside any note leaves the selection alone", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    editor.editorElement.setSelectionRange(2, 2);
    editor.outputElement.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(editor.editorElement.selectionStart).toBe(2);
  });

  test("after an edit, nothing syncs until the source renders again", () => {
    const editor = new SideBySideEditor({ initialSource: SRC, debounceDelay: 0 });
    caretAt(editor, R);
    editor.editorElement.value = "Sw: P " + SRC.substring(4);
    caretAt(editor, R);
    expect(marked(editor)).toEqual([]);
    const g = atomOf(editor, "G");
    (g.querySelector("text") ?? g).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(editor.editorElement.selectionStart).toBe(R);
  });

  test("the cursor mark survives a render", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    caretAt(editor, R);
    editor.render();
    expect(marked(editor)).toEqual([atomOf(editor, "R").getAttribute("sourceatomid")]);
  });

  test("cursorSync: false turns both directions off", () => {
    const editor = new SideBySideEditor({ initialSource: SRC, cursorSync: false });
    caretAt(editor, R);
    expect(marked(editor)).toEqual([]);
    const g = atomOf(editor, "G");
    (g.querySelector("text") ?? g).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(editor.editorElement.selectionStart).toBe(R);
  });

  test("a selection across several notes marks each of them", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    editor.editorElement.setSelectionRange(R, SRC.indexOf("G") + 1);
    editor.editorElement.dispatchEvent(new Event("select"));
    expect(marked(editor).sort()).toEqual(
      [atomOf(editor, "R"), atomOf(editor, "G")].map((g) => g.getAttribute("sourceatomid")).sort(),
    );
  });

  test("shift-clicking a rendered note extends the selection to it", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    caretAt(editor, R);
    const m = atomOf(editor, "M");
    (m.querySelector("text") ?? m).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    const { selectionStart, selectionEnd, value } = editor.editorElement;
    expect(value.substring(selectionStart, selectionEnd)).toBe("R G M");
    expect(marked(editor).length).toBe(3);
  });

  test("a shift-mousedown on the output doesn't start the browser's own selection", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    const down = (shiftKey: boolean) => new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey });
    const shifted = down(true);
    atomOf(editor, "M").dispatchEvent(shifted);
    expect(shifted.defaultPrevented).toBe(true);
    const plain = down(false);
    atomOf(editor, "M").dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });

  test("shift-clicking a note before the selection extends it backwards", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    editor.selectSource(SRC.indexOf("G"), SRC.indexOf("G") + 1);
    const r = atomOf(editor, "R");
    (r.querySelector("text") ?? r).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    const { selectionStart, selectionEnd, value } = editor.editorElement;
    expect(value.substring(selectionStart, selectionEnd)).toBe("R G");
  });
});

describe("cursor sync in a group split across beats (panyam/notation#294)", () => {
  // Layout moves D, the end of the outer group, into the next beat.
  const SRC = "Sw: S R [G [M P] D] N";
  const marked = (editor: SideBySideEditor) =>
    [...editor.outputElement.querySelectorAll(".mark-cursor text")].map((t) => t.textContent!.trim()).filter((t) => t);
  const note = (editor: SideBySideEditor, value: string) =>
    [...editor.outputElement.querySelectorAll("g.atomViewRootGroup")].find((g) => g.textContent?.trim() == value)!;
  const select = (editor: SideBySideEditor, start: number, end: number) => {
    editor.editorElement.setSelectionRange(start, end);
    editor.editorElement.dispatchEvent(new Event("select"));
  };

  test("a caret on the moved note marks it", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    select(editor, SRC.indexOf("D"), SRC.indexOf("D"));
    expect(marked(editor)).toEqual(["D"]);
  });

  test("a caret on the group's [ marks every note in it, in both beats", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    select(editor, SRC.indexOf("[G"), SRC.indexOf("[G"));
    expect(marked(editor).sort()).toEqual(["D", "G", "M", "P"]);
  });

  test("clicking the moved note selects its text", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    const d = note(editor, "D");
    (d.querySelector("text") ?? d).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const { selectionStart, selectionEnd, value } = editor.editorElement;
    expect(value.substring(selectionStart, selectionEnd)).toBe("D");
  });
});

describe("selectSource (panyam/notation#294)", () => {
  const SRC = "Sw: S R G M";
  const lines = Array.from({ length: 50 }, (_, i) => `Sw: S R ${i}`).join("\n");
  const lineStart = (n: number) =>
    lines
      .split("\n")
      .slice(0, n - 1)
      .join("\n").length + 1;

  function tallEditor(): SideBySideEditor {
    const editor = new SideBySideEditor({ initialSource: lines });
    document.body.appendChild(editor.editorElement);
    editor.editorElement.style.lineHeight = "20px";
    Object.defineProperty(editor.editorElement, "clientHeight", { value: 100, configurable: true });
    return editor;
  }

  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("selects the span, focuses the editor and marks the note there", () => {
    const editor = new SideBySideEditor({ initialSource: SRC });
    document.body.appendChild(editor.editorElement);
    const r = SRC.indexOf("R");
    editor.selectSource(r, r + 1);
    const ed = editor.editorElement;
    expect([ed.selectionStart, ed.selectionEnd]).toEqual([r, r + 1]);
    expect(document.activeElement).toBe(ed);
    expect(editor.outputElement.querySelectorAll(".mark-cursor").length).toBe(1);
  });

  test("scrolls a line below the fold into view", () => {
    const editor = tallEditor();
    editor.selectSource(lineStart(40), lineStart(40) + 2);
    const top = 39 * 20;
    const { scrollTop } = editor.editorElement;
    expect(top).toBeGreaterThanOrEqual(scrollTop);
    expect(top + 20).toBeLessThanOrEqual(scrollTop + 100);
  });

  test("leaves the scroll alone for a line already in view", () => {
    const editor = tallEditor();
    editor.selectSource(lineStart(40), lineStart(40) + 2);
    const before = editor.editorElement.scrollTop;
    editor.selectSource(lineStart(41), lineStart(41) + 2);
    expect(editor.editorElement.scrollTop).toBe(before);
    editor.selectSource(0, 2);
    expect(editor.editorElement.scrollTop).toBe(0);
  });
});
