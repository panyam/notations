/**
 * @jest-environment jsdom
 */
import DockViewPlayground, { DockViewPlaygroundConfig } from "./DockViewPlayground";

// jsdom has no ResizeObserver, and dockview watches its container with one. This one keeps its
// callbacks, so a test can resize the container.
const observers = new Set<FakeResize>();
class FakeResize {
  readonly targets: Element[] = [];
  constructor(readonly callback: (entries: unknown[]) => void) {
    observers.add(this);
  }
  observe(el: Element) {
    this.targets.push(el);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this);
  }
}
(globalThis as any).ResizeObserver = FakeResize;
// The notation renderer measures SVG text, and jsdom has no layout.
(SVGElement.prototype as any).getBBox = () => ({ x: 0, y: 0, width: 10, height: 10 });

const KEY = "spec-playground";
let container: HTMLElement;
const made: DockViewPlayground[] = [];

function make(config: DockViewPlaygroundConfig = {}): DockViewPlayground {
  const p = new DockViewPlayground(container, { storageKey: KEY, initialSource: "Sw: S R G M", ...config });
  made.push(p);
  return p;
}

// dockview reports layout changes a microtask late, and the dock saves when it hears one.
const settle = () => new Promise((r) => setTimeout(r, 0));
const open = (p: DockViewPlayground) => p.dock.api.panels.map((x) => x.id).sort();
const darkDock = () =>
  container.querySelector(".dockview-theme-dark") !== null || container.classList.contains("dockview-theme-dark");

const setWidth = (width: number) =>
  Object.defineProperty(container, "clientWidth", { value: width, configurable: true });

/** Gives the container a new width and tells whatever watches it. */
function resizeTo(width: number) {
  setWidth(width);
  for (const o of [...observers]) if (o.targets.includes(container)) o.callback([]);
}

beforeEach(() => {
  container = document.createElement("div");
  setWidth(1000);
  Object.defineProperty(container, "clientHeight", { value: 800, configurable: true });
  document.body.appendChild(container);
  localStorage.clear();
});

afterEach(() => {
  for (const p of made.splice(0)) p.destroy();
  container.remove();
  document.documentElement.classList.remove("dark");
});

describe("DockViewPlayground", () => {
  test("opens the editor, output and console by default", () => {
    const p = make();
    expect(open(p)).toEqual(["console", "editor", "output"]);
    expect(p.isConsoleVisible()).toBe(true);
    expect(p.source).toBe("Sw: S R G M");
  });

  test("shows the editor's textarea and output in their panels", () => {
    const p = make();
    expect(container.contains(p.editor!.editorElement)).toBe(true);
    expect(container.contains(p.editor!.outputElement)).toBe(true);
  });

  test("leaves the console closed with showConsole false, and toggles it", () => {
    const p = make({ showConsole: false });
    expect(open(p)).toEqual(["editor", "output"]);
    expect(p.toggleConsole()).toBe(true);
    expect(open(p)).toContain("console");
    expect(p.toggleConsole()).toBe(false);
    expect(open(p)).not.toContain("console");
  });

  test("keeps console lines across a hide and show", () => {
    const p = make();
    p.clearConsole();
    p.log("kept", "info");
    p.hideConsole();
    p.showConsole();
    expect(container.querySelector(".dvp-console-output")?.textContent).toContain("kept");
  });

  test("restores a closed console from the saved layout, and says so", async () => {
    const first = make();
    first.hideConsole();
    await settle();
    first.destroy();
    made.splice(0);

    const again = make();
    expect(open(again)).toEqual(["editor", "output"]);
    expect(again.isConsoleVisible()).toBe(false);
  });

  test("resetLayout brings the console back", async () => {
    const p = make();
    p.hideConsole();
    await settle();
    p.resetLayout();
    expect(open(p)).toEqual(["console", "editor", "output"]);
    expect(p.isConsoleVisible()).toBe(true);
  });

  test("a new layoutVersion ignores the old save", async () => {
    const first = make();
    first.hideConsole();
    await settle();
    first.destroy();
    made.splice(0);

    const again = make({ layoutVersion: 2 });
    expect(open(again)).toEqual(["console", "editor", "output"]);
  });

  test("follows <html class=dark>", async () => {
    make();
    expect(darkDock()).toBe(false);
    document.documentElement.classList.add("dark");
    await settle();
    expect(darkDock()).toBe(true);
  });

  test("opens the console at consoleHeight of the container", () => {
    const consoleHeight = (p: DockViewPlayground) => p.dock.api.getPanel("console")!.group.api.height;
    const byDefault = consoleHeight(make());
    for (const p of made.splice(0)) p.destroy();
    localStorage.clear();
    expect(consoleHeight(make({ consoleHeight: 0.25 }))).toBe(200);
    expect(byDefault).toBeLessThan(200);
  });

  test("exposes the dock for a Panels menu", () => {
    const p = make();
    const host = document.createElement("div");
    p.dock.panelsMenu(host);
    expect(host.querySelector("[class*=dock-panels]")).not.toBeNull();
  });

  // axe flags a control nested in a role="tab" as nested-interactive (#89).
  test("puts no interactive control inside a panel tab", () => {
    make();
    const tabs = container.querySelectorAll(".dv-tab");
    expect(tabs.length).toBe(3);
    for (const tab of tabs) {
      expect(tab.querySelectorAll("[role], [tabindex], button, a, input").length).toBe(0);
    }
  });

  describe("printing (#74)", () => {
    const printRoot = () => document.querySelector(".notations-print-root");
    afterEach(() => jest.restoreAllMocks());

    test("print() opens the print dialog with only the notation, then cleans up", () => {
      const p = make({ initialSource: "Sw: S R G M" });
      let lines = 0;
      jest.spyOn(window, "print").mockImplementation(() => {
        lines = printRoot()!.querySelectorAll("svg.lineRootSVG").length;
      });
      p.print();
      expect(window.print).toHaveBeenCalledTimes(1);
      expect(lines).toBe(1);
      window.dispatchEvent(new Event("afterprint"));
      expect(printRoot()).toBeNull();
    });

    test("the browser's own Print prints the notation too", () => {
      make({ initialSource: "Sw: S R G M" });
      window.dispatchEvent(new Event("beforeprint"));
      expect(printRoot()!.querySelectorAll("svg.lineRootSVG").length).toBe(1);
      window.dispatchEvent(new Event("afterprint"));
      expect(printRoot()).toBeNull();
    });

    test("stops listening for the browser's Print once destroyed", () => {
      const p = make({ initialSource: "Sw: S R G M" });
      p.destroy();
      made.splice(made.indexOf(p), 1);
      window.dispatchEvent(new Event("beforeprint"));
      expect(printRoot()).toBeNull();
    });
  });

  describe("parse errors in the console (#152 in panyam/notation)", () => {
    const consoleText = () => container.querySelector(".dvp-console-output")!.textContent ?? "";
    const errorRows = () => [...container.querySelectorAll<HTMLElement>(".dvp-console-output .dvp-console-error")];

    test("names each error's line and column, in words a teacher reads", () => {
      make({ initialSource: "Sw: s r g m\n\nSw: p , n ) , S." });
      expect(errorRows().map((r) => r.textContent)).toEqual([
        expect.stringContaining("Line 3, col 11: Unexpected ')'"),
      ]);
    });

    test("selects the error's text in the editor when its row is clicked", () => {
      const p = make({ initialSource: "Sw: s r g m\n\nSw: p , n ) , S." });
      const row = errorRows()[0];
      expect(row.tagName).toBe("BUTTON");
      row.click();
      const ed = p.editor!.editorElement;
      expect([ed.selectionStart, ed.selectionEnd]).toEqual([23, 24]);
      expect(document.activeElement).toBe(ed);
    });

    test("places an unknown command by its name", () => {
      make({ initialSource: "\\nosuch(1)" });
      expect(errorRows()[0].textContent).toContain("Line 1, col 1: Invalid command: nosuch");
    });

    test("sums up a clean parse with its line count and time", () => {
      make({ initialSource: '\\line("a")\nSw: S R G M\n\\line("b")\nSw: P D N S.' });
      expect(consoleText()).toMatch(/Parsed 2 lines in \d+ ms/);
      expect(errorRows()).toEqual([]);
    });

    test("sums up a parse with errors by its error count", () => {
      make({ initialSource: "\\nosuch(1)\n\\nothis(2)\nSw: s r" });
      expect(consoleText()).toMatch(/2 errors, parsed 1 line in \d+ ms/);
    });

    test("adds a hint to the error's row", () => {
      make({ initialSource: "Sw: s r g m\n\nSw: p , n ) , S." });
      expect(errorRows()[0].textContent).toContain(
        "Line 3, col 11: Unexpected ')'. There's no '(' open for it to close.",
      );
    });
  });

  describe("error marks in the editor (#129)", () => {
    const marks = () => [...container.querySelectorAll<HTMLElement>(".dvp-error-marks mark")];

    test("marks each error's text over the editor", () => {
      make({ initialSource: "Sw: s r g m\n\nSw: p , n ) , S." });
      expect(marks().map((m) => m.textContent)).toEqual([")"]);
      expect(marks()[0].title).toBe("Unexpected ')'. There's no '(' open for it to close.");
    });

    test("keeps the text before a mark in place, so the mark sits on the error", () => {
      make({ initialSource: "Sw: s r g m\n\nSw: p , n ) , S." });
      const layer = container.querySelector(".dvp-error-marks")!;
      expect(layer.textContent!.startsWith("Sw: s r g m\n\nSw: p , n )")).toBe(true);
      expect(getComputedStyle(layer as HTMLElement).pointerEvents).toBe("none");
    });

    test("marks an error at the end of the input with one character", () => {
      make({ initialSource: "Sw: [ s r" });
      expect(marks().length).toBe(1);
      expect(marks()[0].textContent).toBe(" ");
    });

    test("clears the marks when the source is typed in, and leaves none after a clean parse", () => {
      const p = make({ initialSource: "Sw: s ) r" });
      expect(marks().length).toBe(1);
      const ed = p.editor!.editorElement;
      ed.value = "Sw: s r";
      ed.dispatchEvent(new Event("input"));
      expect(marks()).toEqual([]);
      p.render();
      expect(marks()).toEqual([]);
    });
  });

  describe("phone layout (#118)", () => {
    const groupOf = (p: DockViewPlayground, id: string) => p.dock.api.getPanel(id)?.group?.id;
    const consoleButton = () => container.querySelector<HTMLButtonElement>(".dvp-console-toggle")!;
    const errorRows = () => [...container.querySelectorAll<HTMLElement>(".dvp-console-output .dvp-console-error")];

    test("puts editor and output in one group with the output in front, and the console in a closed drawer", () => {
      setWidth(390);
      const p = make();
      expect(p.layout).toBe("phone");
      expect(groupOf(p, "editor")).toBe(groupOf(p, "output"));
      expect(p.dock.api.activePanel?.id).toBe("output");
      expect(p.dock.where("console")).toEqual({ kind: "drawer", edge: "bottom", drawer: "bottom" });
      expect(p.isConsoleVisible()).toBe(false);
      expect(consoleButton().style.display).toBe("");
    });

    test("puts the editor in front when there is no source yet, as for a new notation", () => {
      setWidth(390);
      expect(make({ initialSource: "" }).dock.api.activePanel?.id).toBe("editor");
    });

    test("puts the editor in front for an empty source even when the saved layout had the output", async () => {
      setWidth(390);
      const first = make();
      first.dock.show("output");
      await settle();
      first.destroy();
      made.splice(0);
      expect(make({ initialSource: "  \n" }).dock.api.activePanel?.id).toBe("editor");
    });

    test("keeps the desktop layout at 640 px and wider, with no console button", () => {
      setWidth(640);
      const p = make();
      expect(p.layout).toBe("desktop");
      expect(groupOf(p, "editor")).not.toBe(groupOf(p, "output"));
      expect(consoleButton().style.display).toBe("none");
    });

    test("phoneBreakpoint 0 keeps the desktop layout on a phone", () => {
      setWidth(390);
      expect(make({ phoneBreakpoint: 0 }).layout).toBe("desktop");
    });

    test("a parse error opens the console drawer", () => {
      setWidth(390);
      const p = make({ initialSource: "Sw: s ) r" });
      p.render();
      expect(p.isConsoleVisible()).toBe(true);
      expect(consoleButton().textContent).toBe("Console · 1 error");
    });

    test("a clean parse leaves the drawer closed", () => {
      setWidth(390);
      const p = make();
      p.render();
      expect(p.isConsoleVisible()).toBe(false);
      expect(consoleButton().textContent).toBe("Console");
    });

    test("waits while the reader types, and opens when the output comes to the front", () => {
      setWidth(390);
      const p = make({ initialSource: "Sw: s ) r" });
      p.dock.show("editor");
      p.editor!.editorElement.focus();
      p.render();
      expect(p.isConsoleVisible()).toBe(false);
      p.dock.show("output");
      expect(p.isConsoleVisible()).toBe(true);
    });

    test("a parse error in the desktop layout leaves a hidden console hidden", () => {
      const p = make({ initialSource: "Sw: s ) r" });
      p.hideConsole();
      p.render();
      expect(p.isConsoleVisible()).toBe(false);
    });

    test("clicking an error closes the drawer and shows the editor with the error selected", () => {
      setWidth(390);
      const p = make({ initialSource: "Sw: s ) r" });
      p.render();
      errorRows()[0].click();
      expect(p.isConsoleVisible()).toBe(false);
      expect(p.dock.api.activePanel?.id).toBe("editor");
      const ed = p.editor!.editorElement;
      expect([ed.selectionStart, ed.selectionEnd]).toEqual([6, 7]);
    });

    test("the console keeps its column layout in the drawer, so the log scrolls inside it", () => {
      setWidth(390);
      const p = make();
      p.showConsole();
      expect(container.querySelector<HTMLElement>(".dvp-console-panel")!.style.display).toBe("flex");
    });

    test("the console button opens and closes the drawer", () => {
      setWidth(390);
      const p = make();
      consoleButton().click();
      expect(p.isConsoleVisible()).toBe(true);
      p.hideConsole();
      expect(p.isConsoleVisible()).toBe(false);
      expect(p.dock.where("console")).toEqual({ kind: "drawer", edge: "bottom", drawer: "bottom" });
    });

    test("saves the phone layout under its own key, leaving the desktop save alone", async () => {
      const desktop = make();
      desktop.hideConsole();
      await settle();
      desktop.destroy();
      made.splice(0);
      const desktopSave = localStorage.getItem(`${KEY}-v1`);
      expect(desktopSave).not.toBeNull();

      setWidth(390);
      const phone = make();
      phone.dock.show("editor");
      await settle();
      phone.destroy();
      made.splice(0);
      expect(localStorage.getItem(`${KEY}-phone-v1`)).not.toBeNull();
      expect(localStorage.getItem(`${KEY}-v1`)).toBe(desktopSave);

      setWidth(1000);
      expect(open(make())).toEqual(["editor", "output"]);
    });

    test("switches layouts when the container is resized across the breakpoint", () => {
      const changes: string[] = [];
      const p = make({ onLayoutChange: (layout, dock) => changes.push(`${layout}:${dock === p.dock}`) });
      const desktopDock = p.dock;
      p.source = "Sw: P D N S.";

      resizeTo(390);
      expect(p.layout).toBe("phone");
      expect(p.dock).not.toBe(desktopDock);
      expect(groupOf(p, "editor")).toBe(groupOf(p, "output"));
      expect(container.contains(p.editor!.outputElement)).toBe(true);

      resizeTo(1000);
      expect(p.layout).toBe("desktop");
      expect(open(p)).toEqual(["console", "editor", "output"]);
      expect(p.source).toBe("Sw: P D N S.");
      expect(changes).toEqual(["phone:true", "desktop:true"]);
    });

    test("a hidden container keeps the phone layout", () => {
      setWidth(390);
      const p = make();
      resizeTo(0);
      expect(p.layout).toBe("phone");
    });

    test("a resize that stays on one side of the breakpoint keeps the dock", () => {
      const p = make();
      const dock = p.dock;
      resizeTo(800);
      expect(p.dock).toBe(dock);
    });
  });

  describe("phone panels and phoneQuery (#119)", () => {
    let query: { matches: boolean; listeners: Set<() => void> };
    let page: HTMLElement;
    let steps: HTMLElement;
    let doubts: HTMLElement;

    beforeEach(() => {
      query = { matches: false, listeners: new Set() };
      (window as any).matchMedia = () => ({
        get matches() {
          return query.matches;
        },
        addEventListener: (_: string, f: () => void) => query.listeners.add(f),
        removeEventListener: (_: string, f: () => void) => query.listeners.delete(f),
      });
      page = document.createElement("div");
      page.innerHTML = '<p id="before"></p><aside id="steps">steps</aside><section id="doubts">doubts</section>';
      document.body.appendChild(page);
      steps = page.querySelector("#steps")!;
      doubts = page.querySelector("#doubts")!;
    });

    afterEach(() => {
      delete (window as any).matchMedia;
      page.remove();
    });

    const setQuery = (matches: boolean) => {
      query.matches = matches;
      query.listeners.forEach((f) => f());
    };
    const withPanels = (config: DockViewPlaygroundConfig = {}) =>
      make({
        phoneQuery: "(max-width: 800px)",
        phonePanels: [
          { id: "steps", title: "Steps", element: steps, placement: { kind: "drawer", edge: "left" } },
          { id: "doubts", title: "Doubts", element: doubts, placement: { kind: "tab", defaultOpen: false } },
        ],
        ...config,
      });
    const stepsButton = () =>
      container.querySelector<HTMLButtonElement>('.dvp-phone-panel-toggle[data-panel="steps"]')!;

    test("phoneQuery picks the phone layout, whatever the container's width", () => {
      query.matches = true;
      expect(withPanels().layout).toBe("phone");
    });

    test("phoneQuery keeps the desktop layout in a narrow container", () => {
      setWidth(390);
      const p = withPanels();
      expect(p.layout).toBe("desktop");
      resizeTo(300);
      expect(p.layout).toBe("desktop");
    });

    test("switches layouts when phoneQuery starts and stops matching", () => {
      const p = withPanels();
      setQuery(true);
      expect(p.layout).toBe("phone");
      setQuery(false);
      expect(p.layout).toBe("desktop");
    });

    test("moves a drawer panel into its drawer, closed, with a button that opens it", () => {
      query.matches = true;
      const p = withPanels();
      expect(container.contains(steps)).toBe(true);
      expect(p.dock.where("steps")).toEqual({ kind: "drawer", edge: "left", drawer: "left" });
      expect(p.isPanelVisible("steps")).toBe(false);
      stepsButton().click();
      expect(p.isPanelVisible("steps")).toBe(true);
      stepsButton().click();
      expect(p.isPanelVisible("steps")).toBe(false);
    });

    test("puts the elements back where the page had them in the desktop layout", () => {
      query.matches = true;
      const p = withPanels();
      p.showPanel("doubts");
      setQuery(false);
      expect([...page.childNodes].map((n) => (n as Element).id)).toEqual(["before", "steps", "doubts"]);
      expect(p.isPanelVisible("steps")).toBe(false);
    });

    test("puts the elements back when destroyed in the phone layout", () => {
      query.matches = true;
      const p = withPanels();
      p.destroy();
      made.splice(made.indexOf(p), 1);
      expect([...page.childNodes].map((n) => (n as Element).id)).toEqual(["before", "steps", "doubts"]);
    });

    test("a tab with defaultOpen false opens beside the output on showPanel, and closes on hidePanel", () => {
      query.matches = true;
      const p = withPanels();
      expect(p.dock.where("doubts")).toBeNull();
      expect(p.showPanel("doubts")).toBe(true);
      expect(p.dock.api.getPanel("doubts")?.group?.id).toBe(p.dock.api.getPanel("output")?.group?.id);
      expect(container.contains(doubts)).toBe(true);
      expect(p.hidePanel("doubts")).toBe(true);
      expect(p.dock.where("doubts")).toBeNull();
    });

    test("showPanel leaves a phone panel in the page in the desktop layout", () => {
      const p = withPanels();
      expect(p.showPanel("steps")).toBe(false);
      expect(steps.parentElement).toBe(page);
    });

    test("lays drawers over drawerHost", () => {
      query.matches = true;
      const host = document.createElement("div");
      container.replaceWith(host);
      host.appendChild(container);
      withPanels({ drawerHost: host });
      expect(host.querySelector(".dock-drawer-left")?.parentElement).toBe(host);
    });
  });

  describe("reflow", () => {
    test("is on by default, so the output fits its panel at every width", () => {
      expect(make().editor!.config.reflow).toBe(true);
    });

    test("editorConfig can turn it off", () => {
      expect(make({ editorConfig: { reflow: false } }).editor!.config.reflow).toBe(false);
    });
  });
});
