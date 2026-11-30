/**
 * DockViewPlayground - A complete notation playground in a dock.
 *
 * Provides a ready-to-use playground experience with:
 * - Resizable editor panel
 * - Resizable notation output panel
 * - Optional console panel for logs/errors
 * - Layout persistence to localStorage
 * - Dark mode support
 *
 * The dock is `@panyam/tsappkit-dock`'s `createDock` over dockview-core. The editor and output
 * come from one SideBySideEditor, built before the dock, so closing and reopening a panel keeps
 * its content.
 *
 * A container narrower than `phoneBreakpoint` gets the phone layout: editor and output as tabs,
 * with the console in a bottom drawer (#118). The output tab opens in front, or the editor when the
 * source is empty. Crossing the breakpoint builds a new dock in the
 * other layout, and each layout saves under its own key.
 */

import { createDock, type Dock, type DrawerConfig, type DrawerEdge, type PanelDef } from "@panyam/tsappkit-dock";
import type { DockviewApi } from "dockview-core";
import SideBySideEditor, { SideBySideEditorConfig } from "./SideBySideEditor";
import { preparePrint, printNotation } from "../../export/print";
import { downloadPNG, downloadSVG } from "../../export/svg";
import { Notation } from "../../notation";
import { GlobalBeatLayout } from "../../beats";
import { errorHint, errorLocation, errorMessage, type ErrorLocation } from "../../errors";

/**
 * Configuration for DockViewPlayground.
 */
export interface DockViewPlaygroundConfig {
  /**
   * Initial source text.
   */
  initialSource?: string;

  /**
   * Whether to show the console panel initially.
   * @default true
   */
  showConsole?: boolean;

  /**
   * The console's height in the default layout, and when `showConsole()` opens it, as a share of
   * the container's height. A layout the reader saved keeps its own size.
   * @default 0.1
   */
  consoleHeight?: number;

  /**
   * The container width, in px, below which the playground uses the phone layout. Editor and
   * output share one group as tabs with the output in front, and the console sits in a bottom
   * drawer that a parse error opens. A resize across it switches layouts. 0 keeps the desktop
   * layout at every width.
   * @default 640
   */
  phoneBreakpoint?: number;

  /**
   * The console drawer's height in the phone layout, as a share of the container's height.
   * A height the reader dragged to is saved with the phone layout.
   * @default 0.4
   */
  consoleDrawerHeight?: number;

  /**
   * Called after a resize across `phoneBreakpoint` switches layouts, with the new layout and its
   * dock. The old dock is disposed by then, so anything built on it, such as a Panels menu, has to
   * be built again on this one. It isn't called for the layout the playground starts with.
   */
  onLayoutChange?: (layout: PlaygroundLayout, dock: Dock) => void;

  /**
   * A media query that picks the layout instead of the container's width: the phone layout while
   * it matches, the desktop layout otherwise. Use it when the page changes its own layout at a
   * viewport width, so the page and the dock switch together. A page whose side column narrows the
   * container would otherwise flip the dock to the phone layout while the column still shows.
   * `phoneBreakpoint` is ignored when this is set.
   */
  phoneQuery?: string;

  /**
   * Page elements that join the dock in the phone layout, such as a form beside the playground. In
   * the phone layout each element moves into a drawer or a tab. In the desktop layout it goes back
   * to where the page had it, and the dock leaves it alone.
   */
  phonePanels?: PhonePanel[];

  /**
   * The element drawers are laid over, and their size is measured against. Default: the
   * container. Pass an ancestor to let a drawer cover a toolbar above the dock as well.
   */
  drawerHost?: HTMLElement;

  /**
   * Whether to persist layout to localStorage.
   * @default true
   */
  persistLayout?: boolean;

  /**
   * Storage key for layout persistence. The layout is saved under `${storageKey}-v${layoutVersion}`,
   * so a save from before the move to tsappkit-dock, which used `storageKey` alone, is ignored.
   * @default "notations-playground-layout"
   */
  storageKey?: string;

  /**
   * Layout version number. Increment to force layout reset when structure changes.
   * @default 1
   */
  layoutVersion?: number;

  /**
   * Whether to enable scroll synchronization between editor and output.
   * @default true
   */
  syncScroll?: boolean;

  /**
   * Whether the editor's caret and the rendered notation follow each other: a caret on a note
   * marks it in the output, and a click on a rendered note selects its text in the editor.
   * @default true
   */
  cursorSync?: boolean;

  /**
   * Optional markdown parser for RawBlock content.
   */
  markdownParser?: (content: string) => string;

  /**
   * SideBySideEditor configuration options. `reflow` is on unless this turns it off, so the output
   * breaks rows to fit its panel at every width.
   */
  editorConfig?: Partial<SideBySideEditorConfig>;

  /**
   * Callback when source changes.
   */
  onSourceChange?: (source: string) => void;

  /**
   * Called after each render, with whatever parsed, even when there were errors. `elapsedMs` covers
   * the parse, layout and render.
   */
  onNotationParsed?: (notation: Notation, beatLayout: GlobalBeatLayout, elapsedMs: number) => void;

  /**
   * Called when the source had errors, after the console has logged them. `source` is the text that
   * was parsed, for `errorLocation` to place each error in.
   */
  onParseError?: (errors: any[], source: string) => void;

  /**
   * Function to detect dark mode. If not provided, checks for "dark" class on documentElement.
   * The dock reads it again whenever `<html>`'s `class` or `data-theme` changes, or the OS colour
   * scheme does. Call `dock.applyTheme()` after a change the dock can't see.
   */
  isDarkMode?: () => boolean;

  /**
   * CSS class for the editor textarea.
   */
  editorClass?: string;

  /**
   * CSS class for the output container.
   */
  outputClass?: string;
}

const DEFAULT_CONFIG: DockViewPlaygroundConfig = {
  showConsole: true,
  consoleHeight: 0.1,
  phoneBreakpoint: 640,
  consoleDrawerHeight: 0.4,
  persistLayout: true,
  storageKey: "notations-playground-layout",
  layoutVersion: 1,
  syncScroll: true,
};

/**
 * Which arrangement the playground shows. `desktop` puts the editor and output side by side with
 * the console below. `phone` makes the editor and output tabs and puts the console in a drawer.
 */
export type PlaygroundLayout = "desktop" | "phone";

/** A page element that `DockViewPlayground` moves into the dock in the phone layout. */
export interface PhonePanel {
  /** The dock panel id. It must not be "editor", "output" or "console". Keep it stable, as layouts are saved with it. */
  id: string;
  /** The label on its tab, or on its button for a drawer. */
  title: string;
  /**
   * The element to move. It goes back to its place in the page in the desktop layout. A closed tab
   * takes its element out of the document, so `getElementById` can't find anything inside it then.
   * Look such elements up before building the playground, or through this element.
   */
  element: HTMLElement;
  /**
   * `drawer` puts it in the drawer on `edge`, closed, with a button beside Console that opens it.
   * `size` is the drawer's width or height, as a share of the drawer host up to 1, or px above 1;
   * default 0.9. `tab` puts it beside Editor and Output. A tab with `defaultOpen: false` stays
   * closed until `showPanel(id)`.
   */
  placement:
    { kind: "drawer"; edge: Exclude<DrawerEdge, "bottom">; size?: number } | { kind: "tab"; defaultOpen?: boolean };
}

/**
 * Console log entry.
 */
interface ConsoleEntry {
  timestamp: Date;
  level: "info" | "error" | "warning";
  message: string;
  /** Where a parse error is in the source. */
  location?: ErrorLocation;
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const MONO = '"SF Mono", "Monaco", "Inconsolata", "Fira Code", monospace';

/**
 * DockViewPlayground creates a complete notation playground in a dock.
 *
 * Usage:
 * ```typescript
 * const playground = new DockViewPlayground(container, {
 *   initialSource: "s r g m p",
 *   onSourceChange: (source) => console.log("Source:", source),
 * });
 *
 * // Access the SideBySideEditor
 * playground.editor.source = "new source";
 *
 * // Log to console panel
 * playground.log("Hello!", "info");
 *
 * // A Panels button with a toggle per panel and Reset layout
 * playground.dock.panelsMenu(toolbar);
 * ```
 */
export default class DockViewPlayground {
  /** The container element */
  readonly container: HTMLElement;

  /** Configuration */
  readonly config: DockViewPlaygroundConfig;

  /**
   * The dock holding the editor, output and console panels, with the ids "editor", "output" and
   * "console". Use it for a Panels menu (`dock.panelsMenu(host)`), to move a panel into a drawer
   * (`dock.place`), or reach dockview itself through `dock.api`. A switch between the desktop and
   * phone layouts replaces it with a new dock, so read it again after `onLayoutChange`.
   */
  get dock(): Dock {
    return this.currentDock;
  }

  /** The layout the playground shows now. It follows the container's width; see `phoneBreakpoint`. */
  get layout(): PlaygroundLayout {
    return this.currentLayout;
  }

  private currentDock!: Dock;
  private currentLayout: PlaygroundLayout = "desktop";
  /** Whether each drawer is open, as the dock last reported. */
  private readonly drawersOpen = new Set<string>();
  /** Whether the last render had errors, so showing the output on a phone can open the console. */
  private lastRenderHadErrors = false;
  /** Opens the console drawer in the phone layout, where a closed drawer has no handle. */
  private readonly consoleButton: HTMLButtonElement;
  /** Holds the phone layout's buttons for drawers, Console last. */
  private readonly phoneBar: HTMLElement;
  private readonly phonePanels: PhonePanel[];
  /** Marks where each phone panel's element sits in the page while the dock has it. */
  private readonly phonePanelHomes = new Map<string, Comment>();
  private readonly phoneQuery: MediaQueryList | null = null;
  private readonly onPhoneQuery = () => this.relayout();
  private readonly containerResize: ResizeObserver | null = null;
  private readonly isDark: () => boolean;

  private readonly sideBySideEditor: SideBySideEditor;
  private readonly hosts: Record<string, HTMLElement>;
  private readonly consoleOutput: HTMLElement;
  private consoleEntries: ConsoleEntry[] = [];
  private errorsInLastParse = 0;
  /** Where the last parse's errors are, for the marks over the editor. */
  private errorMarks: { at: ErrorLocation; title: string }[] = [];
  /** The layer over the editor that marks each error's text. */
  private marksLayer: HTMLElement | null = null;
  private marksResize: ResizeObserver | null = null;
  private printCleanup: (() => void) | null = null;
  private readonly onBeforePrint = () => {
    if (document.querySelector(".notations-print-root")) return; // print() already made the copy
    this.printCleanup = preparePrint(this.source, { markdownParser: this.config.markdownParser });
  };
  private readonly onAfterPrint = () => {
    this.printCleanup?.();
    this.printCleanup = null;
  };

  /**
   * Creates a new DockViewPlayground.
   *
   * @param container The container element for the playground. It needs a height, as the dock
   *   fills it; one without an explicit or laid-out height gets `height: 100%`.
   * @param config Configuration options
   */
  constructor(container: HTMLElement, config: DockViewPlaygroundConfig = {}) {
    this.container = container;
    this.config = { ...DEFAULT_CONFIG, ...config };
    if (!container.style.height && !container.offsetHeight) container.style.height = "100%";
    container.style.width = container.style.width || "100%";

    this.consoleOutput = this.buildConsoleOutput();
    this.consoleButton = this.buildConsoleButton();
    this.phoneBar = this.buildPhoneBar();
    this.phonePanels = this.config.phonePanels ?? [];
    this.sideBySideEditor = new SideBySideEditor(this.editorConfig());
    this.hosts = {
      editor: this.buildEditorHost(),
      output: this.buildOutputHost(),
      console: this.buildConsoleHost(),
    };
    for (const panel of this.phonePanels) {
      const host = document.createElement("div");
      host.className = "dvp-phone-panel";
      host.style.cssText = "height: 100%; overflow: auto;";
      this.hosts[panel.id] = host;
    }

    this.isDark = this.config.isDarkMode ?? (() => document.documentElement.classList.contains("dark"));
    if (this.config.phoneQuery && typeof window.matchMedia === "function") {
      this.phoneQuery = window.matchMedia(this.config.phoneQuery);
      this.phoneQuery.addEventListener("change", this.onPhoneQuery);
    }
    this.buildDock(this.wantedLayout() ?? this.layoutForWidth(window.innerWidth));
    if (typeof ResizeObserver !== "undefined" && !this.phoneQuery) {
      this.containerResize = new ResizeObserver(() => this.relayout());
      this.containerResize.observe(container);
    }

    // The SideBySideEditor renders in its constructor, before its output element is in the
    // page, so render again once the dock has placed it.
    requestAnimationFrame(() => this.render());
    window.addEventListener("beforeprint", this.onBeforePrint);
    window.addEventListener("afterprint", this.onAfterPrint);
    this.log("Playground initialized", "info");
  }

  /**
   * Gets the SideBySideEditor instance.
   */
  get editor(): SideBySideEditor | null {
    return this.sideBySideEditor;
  }

  /**
   * Gets the current source.
   */
  get source(): string {
    return this.sideBySideEditor.source || "";
  }

  /**
   * Sets the source and re-renders.
   */
  set source(value: string) {
    this.sideBySideEditor.source = value;
  }

  /**
   * Logs a message to the console panel. Lines are kept while the console is closed.
   */
  log(message: string, level: "info" | "error" | "warning" = "info"): void {
    const entry: ConsoleEntry = { timestamp: new Date(), level, message };
    this.consoleEntries.push(entry);
    this.renderConsoleEntry(entry);
  }

  /**
   * Clears the console.
   */
  clearConsole(): void {
    this.consoleEntries = [];
    this.consoleOutput.innerHTML = "";
  }

  /**
   * Renders the notation manually.
   */
  render(): boolean {
    return this.sideBySideEditor.render() || false;
  }

  /**
   * Opens the print dialog with the notation alone, rendered again at the page's width, without the
   * editor, console or page chrome. "Save as PDF" in the dialog gives a PDF. The browser's own
   * Print (Ctrl/Cmd+P) does the same while the playground is on the page.
   */
  print(): void {
    printNotation(this.source, { markdownParser: this.config.markdownParser });
  }

  /**
   * Saves the notation as a standalone SVG file, in the light theme on white. Headings and front
   * matter keep bold and italic; other markdown formatting comes out as plain text.
   */
  downloadSVG(filename = "notation.svg"): void {
    downloadSVG(this.source, filename, { markdownParser: this.config.markdownParser });
  }

  /**
   * Saves the notation as a PNG at twice its SVG size. It resolves once the download starts, and
   * logs to the console panel instead of rejecting when the browser can't draw the image.
   */
  async downloadPNG(filename = "notation.png"): Promise<void> {
    try {
      await downloadPNG(this.source, filename, { markdownParser: this.config.markdownParser });
    } catch (e) {
      this.log(`PNG export failed: ${(e as Error).message ?? e}`, "error");
    }
  }

  /**
   * Destroys the playground. The layout is saved first when `persistLayout` is on.
   */
  destroy(): void {
    window.removeEventListener("beforeprint", this.onBeforePrint);
    window.removeEventListener("afterprint", this.onAfterPrint);
    this.marksResize?.disconnect();
    this.containerResize?.disconnect();
    this.phoneQuery?.removeEventListener("change", this.onPhoneQuery);
    this.sideBySideEditor.destroy();
    this.currentDock.dispose();
    this.sendPhonePanelsHome();
    this.container.innerHTML = "";
  }

  /**
   * Resets the layout to defaults, forgetting the saved one. With `showConsole: false` the console
   * ends up closed.
   */
  resetLayout(): void {
    this.dock.reset();
  }

  /**
   * Returns whether the console can be seen: open in the grid or a float, or in a drawer that is
   * open. A console in a closed drawer counts as hidden.
   */
  isConsoleVisible(): boolean {
    return this.isPanelVisible("console");
  }

  /**
   * Returns whether a panel is showing: open in the grid or a float, or in a drawer that is open.
   * A panel in a closed drawer counts as hidden. An open tab counts as showing, even behind another
   * tab. A phone panel in the desktop layout is in the page, not the dock, so it counts as hidden.
   */
  isPanelVisible(id: string): boolean {
    const at = this.dock.where(id);
    if (at === null) return false;
    return at.kind !== "drawer" || this.drawersOpen.has(at.edge);
  }

  /**
   * Brings a panel to the front, opening its drawer if it's in one. A phone panel shows only in the
   * phone layout, so in the desktop layout this does nothing for one and returns false.
   */
  showPanel(id: string): boolean {
    if (this.isPhonePanel(id) && this.currentLayout !== "phone") return false;
    return this.dock.show(id);
  }

  /**
   * Hides a panel. One in a drawer stays there, and the drawer closes. A tab closes. Returns false
   * when the panel wasn't showing.
   */
  hidePanel(id: string): boolean {
    if (!this.isPanelVisible(id)) return false;
    const at = this.dock.where(id);
    if (at?.kind === "drawer") this.dock.toggleDrawer(at.edge, false);
    else this.dock.toggle(id);
    return true;
  }

  /**
   * Shows the console. A closed console opens below the editor in the desktop layout, and in the
   * bottom drawer in the phone layout. A console in a closed drawer opens the drawer.
   */
  showConsole(): void {
    if (this.isConsoleVisible()) return;
    const wasClosed = this.dock.where("console") === null;
    this.dock.show("console");
    if (wasClosed) this.sizeConsole(this.dock.api);
  }

  /**
   * Hides the console. A console in a drawer stays there, and the drawer closes.
   */
  hideConsole(): void {
    this.hidePanel("console");
  }

  /**
   * Toggles the console panel visibility.
   * @returns The new visibility state.
   */
  toggleConsole(): boolean {
    if (this.isConsoleVisible()) this.hideConsole();
    else this.showConsole();
    return this.isConsoleVisible();
  }

  private isPhonePanel(id: string): boolean {
    return this.phonePanels.some((p) => p.id === id);
  }

  /** The layout `phoneQuery` asks for, or the container's width does. Null for a hidden container. */
  private wantedLayout(): PlaygroundLayout | null {
    if (this.phoneQuery) return this.phoneQuery.matches ? "phone" : "desktop";
    const width = this.container.clientWidth;
    return width === 0 ? null : this.layoutForWidth(width);
  }

  private layoutForWidth(width: number): PlaygroundLayout {
    const breakpoint = this.config.phoneBreakpoint ?? 0;
    return width > 0 && width < breakpoint ? "phone" : "desktop";
  }

  /**
   * Switches layouts when `phoneQuery` starts or stops matching, or when the container's width has
   * crossed `phoneBreakpoint`. A hidden container has no width, and keeps its layout until it
   * shows again.
   */
  private relayout(): void {
    const layout = this.wantedLayout();
    if (layout === null || layout === this.currentLayout) return;
    this.currentDock.dispose();
    this.buildDock(layout);
    // The output's new panel may be a different width, so lay the rows out again.
    requestAnimationFrame(() => this.render());
    this.config.onLayoutChange?.(layout, this.currentDock);
  }

  /**
   * Builds the dock for `layout`. The panels keep their host elements across layouts, so the
   * editor's text, the output and the console's lines carry over.
   */
  private buildDock(layout: PlaygroundLayout): void {
    const phone = layout === "phone";
    const showConsole = this.config.showConsole !== false;
    const panels: PanelDef[] = phone
      ? [
          { id: "editor", title: "Editor" },
          { id: "output", title: "Notation Output", position: { direction: "within", referencePanel: "editor" } },
          {
            id: "console",
            title: "Console",
            defaultOpen: showConsole,
            defaultPlacement: { kind: "drawer", edge: "bottom" },
          },
        ]
      : [
          { id: "editor", title: "Editor" },
          { id: "output", title: "Notation Output", position: { direction: "right", referencePanel: "editor" } },
          {
            id: "console",
            title: "Console",
            position: { direction: "below", referencePanel: "editor" },
            defaultOpen: showConsole,
          },
        ];
    const drawers: Partial<Record<DrawerEdge, DrawerConfig>> = {
      // The drawer holds only the console, whose own header has Clear, so it needs no tab strip.
      bottom: { size: this.config.consoleDrawerHeight ?? 0.4, tabs: false },
    };
    if (phone) {
      for (const p of this.phonePanels) {
        const at = p.placement;
        if (at.kind === "drawer") {
          panels.push({ id: p.id, title: p.title, defaultPlacement: { kind: "drawer", edge: at.edge } });
          const shared = drawers[at.edge] !== undefined;
          drawers[at.edge] = { size: at.size ?? 0.9, tabs: shared };
        } else {
          panels.push({
            id: p.id,
            title: p.title,
            defaultOpen: at.defaultOpen !== false,
            position: { direction: "within", referencePanel: "output" },
          });
        }
      }
      this.bringPhonePanelsIn();
    } else {
      this.sendPhonePanelsHome();
    }
    const version = `v${this.config.layoutVersion}`;
    this.currentLayout = layout;
    this.drawersOpen.clear();
    this.currentDock = createDock({
      container: this.container,
      drawerHost: this.config.drawerHost,
      panels,
      defaultLayout: (api) => (phone ? this.phoneLayout(api) : this.defaultLayout(api)),
      hostFor: (id) => this.hosts[id],
      storage: this.config.persistLayout ? localStorage : null,
      key: phone ? `${this.config.storageKey}-phone-${version}` : `${this.config.storageKey}-${version}`,
      theme: () => (this.isDark() ? "dark" : "light"),
      moveMenu: false,
      drawers,
      drawerChanged: (edge, open, active) => {
        if (open) this.drawersOpen.add(edge);
        else this.drawersOpen.delete(edge);
        // A hidden log can't scroll, so the newest lines come into view once the drawer shows.
        if (open && active === "console") this.consoleOutput.scrollTop = this.consoleOutput.scrollHeight;
      },
    });
    this.consoleButton.style.display = phone ? "" : "none";
    this.phoneBar.style.display = phone ? "flex" : "none";
    this.container.appendChild(this.phoneBar);
    // With nothing to show yet, as for a new notation, the output tab would be blank, so the editor
    // comes to the front whatever the saved layout had.
    if (phone && !this.sideBySideEditor.editorElement.value.trim()) this.currentDock.show("editor");
    if (phone) {
      // dockview 8 sends {panel, origin}; earlier releases send the panel itself. Only a move from
      // the editor tab to the output counts, since dockview also reports a group becoming active.
      let previous = this.currentDock.api.activePanel?.id;
      this.currentDock.api.onDidActivePanelChange((e: any) => {
        const id = (e?.panel ?? e)?.id;
        if (id === "output" && previous === "editor") this.openConsoleOnErrors();
        if (id) previous = id;
      });
    }
  }

  private typingInEditor(): boolean {
    return !!this.sideBySideEditor && document.activeElement === this.sideBySideEditor.editorElement;
  }

  /** Opens the console when the last render had errors, in the phone layout only. */
  private openConsoleOnErrors(): void {
    if (this.currentLayout !== "phone" || !this.lastRenderHadErrors) return;
    this.showConsole();
  }

  /**
   * Editor and output as tabs in one group, with the output in front. The dock puts the console
   * in the bottom drawer afterwards, closed.
   */
  private phoneLayout(api: DockviewApi): void {
    api.addPanel({ id: "editor", component: "editor", title: "Editor" });
    api.addPanel({
      id: "output",
      component: "output",
      title: "Notation Output",
      position: { direction: "within", referencePanel: "editor" },
    });
    for (const p of this.phonePanels) {
      if (p.placement.kind !== "tab" || p.placement.defaultOpen === false) continue;
      api.addPanel({
        id: p.id,
        component: p.id,
        title: p.title,
        position: { direction: "within", referencePanel: "output" },
      });
    }
    api.getPanel("output")?.api.setActive();
  }

  /** Moves each phone panel's element into its dock host, leaving a marker where it was. */
  private bringPhonePanelsIn(): void {
    for (const p of this.phonePanels) {
      if (this.phonePanelHomes.has(p.id)) continue;
      const home = document.createComment(`dvp-phone-panel ${p.id}`);
      p.element.before(home);
      this.phonePanelHomes.set(p.id, home);
      this.hosts[p.id].appendChild(p.element);
    }
  }

  /** Puts each phone panel's element back where the page had it. */
  private sendPhonePanelsHome(): void {
    for (const p of this.phonePanels) {
      const home = this.phonePanelHomes.get(p.id);
      if (!home) continue;
      home.replaceWith(p.element);
      this.phonePanelHomes.delete(p.id);
    }
  }

  /**
   * Editor and output side by side, half the width each, with the console spanning the bottom
   * at `consoleHeight` of the height.
   */
  private defaultLayout(api: DockviewApi): void {
    const width = this.container.clientWidth || 800;
    api.addPanel({ id: "editor", component: "editor", title: "Editor" });
    if (this.config.showConsole !== false) {
      api.addPanel({
        id: "console",
        component: "console",
        title: "Console",
        position: { direction: "below", referencePanel: "editor" },
      });
    }
    api.addPanel({
      id: "output",
      component: "output",
      title: "Notation Output",
      position: { direction: "right", referencePanel: "editor" },
    });
    api.getPanel("editor")?.group?.api.setSize({ width: Math.floor(width * 0.5) });
    api.getPanel("output")?.group?.api.setSize({ width: Math.floor(width * 0.5) });
    this.sizeConsole(api);
  }

  private sizeConsole(api: DockviewApi): void {
    const height = this.container.clientHeight || 600;
    api.getPanel("console")?.group?.api.setSize({ height: Math.floor(height * (this.config.consoleHeight ?? 0.1)) });
  }

  private editorConfig(): SideBySideEditorConfig {
    const c = this.config;
    return {
      initialSource: c.initialSource,
      debounceDelay: 300,
      syncScroll: c.syncScroll,
      cursorSync: c.cursorSync ?? true,
      markdownParser: c.markdownParser,
      reflow: true,
      ...c.editorConfig,
      onSourceChange: (source) => {
        this.log(`Source changed (${source.length} chars)`, "info");
        c.onSourceChange?.(source);
        c.editorConfig?.onSourceChange?.(source);
      },
      onNotationParsed: (notation, beatLayout, elapsedMs) => {
        const parsed = `${plural(beatLayout.gridModelsForLine.size, "line")} in ${Math.round(elapsedMs)} ms`;
        const errors = this.errorsInLastParse;
        this.errorsInLastParse = 0;
        this.lastRenderHadErrors = errors > 0;
        this.updateConsoleButton(errors);
        // A reader typing in the editor sees the marks there; the drawer would cover the text.
        if (errors > 0 && !this.typingInEditor()) this.openConsoleOnErrors();
        if (errors > 0) this.log(`${plural(errors, "error")}, parsed ${parsed}`, "warning");
        else {
          this.log(`Parsed ${parsed}`, "info");
          this.setErrorMarks([]);
        }
        c.onNotationParsed?.(notation, beatLayout, elapsedMs);
        c.editorConfig?.onNotationParsed?.(notation, beatLayout, elapsedMs);
      },
      onParseError: (errors, source) => {
        this.errorsInLastParse = errors.length;
        const marks = errors.map((e) => this.logParseError(e, source)).filter((m) => m !== null);
        this.setErrorMarks(marks as { at: ErrorLocation; title: string }[]);
        c.onParseError?.(errors, source);
        c.editorConfig?.onParseError?.(errors, source);
      },
      editorClass: c.editorClass,
      outputClass: c.outputClass,
    };
  }

  private buildEditorHost(): HTMLElement {
    const element = document.createElement("div");
    element.className = "dvp-panel dvp-editor-panel";
    element.style.cssText = "display: flex; flex-direction: column; height: 100%; padding: 0.5rem;";
    const editorEl = this.sideBySideEditor.editorElement;
    editorEl.style.cssText = `
      width: 100%;
      height: 100%;
      resize: none;
      font-family: ${MONO};
      font-size: 14px;
      padding: 0.5rem;
      border: 1px solid var(--dv-separator-border, #ddd);
      border-radius: 4px;
      outline: none;
    `;
    // The marks layer sits over the textarea, not behind it, since a page may give the textarea an
    // opaque background. It takes no clicks.
    const frame = document.createElement("div");
    frame.style.cssText = "position: relative; flex: 1; min-height: 0;";
    const layer = document.createElement("div");
    layer.className = "dvp-error-marks";
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText =
      "position: absolute; left: 0; top: 0; overflow: hidden; pointer-events: none; color: transparent; " +
      "white-space: pre-wrap; overflow-wrap: break-word; box-sizing: border-box; border-color: transparent;";
    editorEl.addEventListener("input", () => this.setErrorMarks([]));
    editorEl.addEventListener("scroll", () => {
      layer.scrollTop = editorEl.scrollTop;
      layer.scrollLeft = editorEl.scrollLeft;
    });
    frame.append(editorEl, layer);
    element.appendChild(frame);
    this.marksLayer = layer;
    if (typeof ResizeObserver !== "undefined") {
      this.marksResize = new ResizeObserver(() => this.errorMarks.length > 0 && this.drawErrorMarks());
      this.marksResize.observe(editorEl);
    }
    this.drawErrorMarks();
    return element;
  }

  private setErrorMarks(marks: { at: ErrorLocation; title: string }[]): void {
    if (marks.length === 0 && this.errorMarks.length === 0) return;
    this.errorMarks = marks;
    this.drawErrorMarks();
  }

  /**
   * Draws the marks as a copy of the editor's text, in transparent ink, with each error's span in a
   * `<mark>`. The copy takes the textarea's font, padding and border widths, and its width without
   * the scrollbar, so it wraps the same and each mark sits on its text.
   */
  private drawErrorMarks(): void {
    const layer = this.marksLayer;
    if (!layer) return;
    layer.replaceChildren();
    if (this.errorMarks.length === 0) return;
    const editor = this.sideBySideEditor.editorElement;
    const cs = getComputedStyle(editor);
    for (const prop of [
      "fontFamily",
      "fontSize",
      "fontWeight",
      "fontStyle",
      "lineHeight",
      "letterSpacing",
      "tabSize",
      "paddingTop",
      "paddingRight",
      "paddingBottom",
      "paddingLeft",
      "borderTopWidth",
      "borderRightWidth",
      "borderBottomWidth",
      "borderLeftWidth",
      "borderStyle",
    ] as const) {
      (layer.style as any)[prop] = cs[prop];
    }
    const borderX = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) || 0;
    const borderY = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) || 0;
    layer.style.left = `${editor.offsetLeft}px`;
    layer.style.top = `${editor.offsetTop}px`;
    layer.style.width = `${editor.clientWidth + borderX}px`;
    layer.style.height = `${editor.clientHeight + borderY}px`;

    const text = editor.value;
    let from = 0;
    for (const { at, title } of [...this.errorMarks].sort((a, b) => a.at.offset - b.at.offset)) {
      if (at.offset < from) continue;
      layer.append(text.slice(from, at.offset));
      const mark = document.createElement("mark");
      mark.title = title;
      mark.style.cssText =
        "color: transparent; background: rgba(244, 67, 54, 0.15); " +
        "text-decoration: underline wavy #f44336; text-decoration-skip-ink: none;";
      // An error at the end of the input, or on a newline, marks one space so it shows.
      const span = text.slice(at.offset, at.offset + at.length);
      mark.textContent = span && span !== "\n" ? span : " ";
      layer.append(mark);
      from = at.offset + span.length;
    }
    layer.append(text.slice(from));
    layer.scrollTop = editor.scrollTop;
    layer.scrollLeft = editor.scrollLeft;
  }

  private buildOutputHost(): HTMLElement {
    const element = document.createElement("div");
    element.className = "dvp-panel dvp-output-panel";
    element.style.cssText = "display: flex; flex-direction: column; height: 100%;";
    const outputEl = this.sideBySideEditor.outputElement;
    outputEl.style.cssText = "width: 100%; height: 100%; overflow: auto; padding: 1rem;";
    element.appendChild(outputEl);
    return element;
  }

  private buildConsoleButton(): HTMLButtonElement {
    const button = this.buildPill("Console", () => this.toggleConsole());
    button.className = "dvp-console-toggle";
    return button;
  }

  /** The phone layout's buttons, bottom right: one per drawer phone panel, then Console. */
  private buildPhoneBar(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "dvp-phone-bar";
    bar.style.cssText = "position: absolute; right: 0.5rem; bottom: 0.5rem; z-index: 5; display: none; gap: 0.375rem;";
    for (const p of this.config.phonePanels ?? []) {
      if (p.placement.kind !== "drawer") continue;
      const button = this.buildPill(p.title, () => {
        if (!this.hidePanel(p.id)) this.showPanel(p.id);
      });
      button.className = "dvp-phone-panel-toggle";
      button.dataset.panel = p.id;
      bar.appendChild(button);
    }
    bar.appendChild(this.consoleButton);
    return bar;
  }

  private buildPill(label: string, onclick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.style.cssText =
      "padding: 0.25rem 0.625rem; font-size: 0.75rem; border-radius: 999px; cursor: pointer; " +
      "border: 1px solid var(--dv-separator-border, #ccc); " +
      "background: var(--dv-group-view-background-color, Canvas); color: var(--dv-activegroup-visiblepanel-tab-color, CanvasText);";
    button.onclick = onclick;
    return button;
  }

  /** Puts the last render's error count on the console button, and colours it when there are any. */
  private updateConsoleButton(errors: number): void {
    this.consoleButton.textContent = errors > 0 ? `Console · ${plural(errors, "error")}` : "Console";
    this.consoleButton.style.color =
      errors > 0 ? "#f44336" : "var(--dv-activegroup-visiblepanel-tab-color, CanvasText)";
  }

  private buildConsoleOutput(): HTMLElement {
    const out = document.createElement("div");
    out.className = "dvp-console-output";
    // Focusable so a keyboard can scroll it; a log, so screen readers announce new lines.
    out.setAttribute("tabindex", "0");
    out.setAttribute("role", "log");
    out.setAttribute("aria-label", "Console");
    out.style.cssText = `flex: 1; min-height: 0; overflow: auto; padding: 0.5rem; font-family: ${MONO}; font-size: 0.75rem;`;
    return out;
  }

  private buildConsoleHost(): HTMLElement {
    // A drawer shows and hides its panel by setting the host's display, so the flex column goes on
    // an element inside it.
    const host = document.createElement("div");
    host.style.cssText = "height: 100%;";
    const element = document.createElement("div");
    element.className = "dvp-panel dvp-console-panel";
    element.style.cssText = "display: flex; flex-direction: column; height: 100%;";
    host.appendChild(element);

    const header = document.createElement("div");
    header.className = "dvp-console-header";
    header.style.cssText =
      "display: flex; align-items: center; justify-content: space-between; padding: 0.25rem 0.5rem; font-size: 0.75rem;";
    const clearBtn = document.createElement("button");
    clearBtn.className = "dvp-console-clear-btn";
    clearBtn.textContent = "Clear";
    clearBtn.style.cssText = "padding: 0.125rem 0.5rem; font-size: 0.75rem; border-radius: 3px; cursor: pointer;";
    clearBtn.onclick = () => this.clearConsole();
    header.appendChild(clearBtn);

    element.appendChild(header);
    element.appendChild(this.consoleOutput);
    return host;
  }

  /**
   * Logs a parse error with its line and column, when it has them. Its row is then a button that
   * selects the error's text in the editor.
   */
  private logParseError(error: unknown, source: string): { at: ErrorLocation; title: string } | null {
    const at = errorLocation(error, source);
    const hint = errorHint(error, source);
    const message = errorMessage(error) + (hint ? `. ${hint}` : "");
    const entry: ConsoleEntry = {
      timestamp: new Date(),
      level: "error",
      message: at ? `Line ${at.line}, col ${at.column}: ${message}` : `Parse error: ${message}`,
      location: at ?? undefined,
    };
    this.consoleEntries.push(entry);
    this.renderConsoleEntry(entry);
    return at ? { at, title: message } : null;
  }

  /**
   * Selects an error's text in the editor. On a phone the editor shares a tab with the output and
   * the console is a drawer over it, so the editor comes forward first.
   */
  private selectInEditor(at: ErrorLocation): void {
    if (this.currentLayout === "phone") {
      this.hideConsole();
      this.dock.show("editor");
    }
    this.sideBySideEditor.selectSource(at.offset, at.offset + at.length);
  }

  private renderConsoleEntry(entry: ConsoleEntry): void {
    const at = entry.location;
    const line = document.createElement(at ? "button" : "div");
    line.style.cssText = "padding: 0.125rem 0; border-bottom: 1px solid var(--dv-separator-border, rgba(0,0,0,0.1));";
    if (at) {
      line.style.cssText +=
        "display: block; width: 100%; text-align: left; background: none; border-width: 0 0 1px; font: inherit; cursor: pointer;";
      line.title = `Go to line ${at.line}`;
      line.addEventListener("click", () => this.selectInEditor(at));
    }
    if (entry.level === "error") {
      line.style.color = "#f44336";
      line.classList.add("dvp-console-error");
    } else if (entry.level === "warning") line.style.color = "#ff9800";
    line.textContent = `[${entry.timestamp.toLocaleTimeString()}] ${entry.message}`;
    this.consoleOutput.appendChild(line);
    this.consoleOutput.scrollTop = this.consoleOutput.scrollHeight;
  }
}
