/**
 * SideBySideEditor - Manages editor and output components for side-by-side editing.
 *
 * This component handles:
 * - Creating editor textarea and NotationView output
 * - Scroll synchronization between editor and output
 * - Parsing and rendering on source changes
 *
 * Layout is NOT managed by this component - the client is responsible for
 * arranging the editor and output elements (e.g., using CSS grid, flexbox,
 * DockView, or any other layout system).
 */

import { load } from "../../loader";
import { atomAt, atomsIn } from "../../positions";
import { NotationView } from "../../carnatic";
import { GridLayoutGroup } from "../../grids";
import { Notation } from "../../notation";
import { GlobalBeatLayout } from "../../beats";

/**
 * Configuration for SideBySideEditor.
 */
export interface SideBySideEditorConfig {
  /**
   * Initial source text.
   */
  initialSource?: string;

  /**
   * Debounce delay (ms) for auto-parsing on input.
   * Set to 0 to disable auto-parsing.
   * @default 300
   */
  debounceDelay?: number;

  /**
   * Whether to enable scroll synchronization.
   * @default true
   */
  syncScroll?: boolean;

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
   * Called before `onNotationParsed` when the source had errors. `source` is the text that was
   * parsed, for `errorLocation` to place each error in.
   */
  onParseError?: (errors: any[], source: string) => void;

  /**
   * Optional shared GridLayoutGroup for column alignment.
   */
  sharedGridLayoutGroup?: GridLayoutGroup;

  /**
   * Optional markdown parser for RawBlock content.
   */
  markdownParser?: (content: string) => string;

  /**
   * CSS class for the editor textarea.
   */
  editorClass?: string;

  /**
   * CSS class for the output container.
   */
  outputClass?: string;

  /**
   * Keeps the editor's caret and the rendered notation in step. A caret on a note marks that note
   * in the output with `mark-cursor`, and a selection marks every note it covers. A click on a
   * rendered note selects its text in the editor, and a shift-click extends the selection to it.
   * Both wait while the editor holds text that hasn't been rendered yet, since the output
   * no longer matches it. On by default.
   */
  cursorSync?: boolean;

  /**
   * Breaks rows wider than the output again to fit it, and again whenever the output's width
   * changes, as when a dock panel is dragged (`NotationView.reflow`, #80). The author's `\breaks`
   * come back once the output is wide enough. Off by default.
   */
  reflow?: boolean;
}

const DEFAULT_CONFIG: SideBySideEditorConfig = {
  debounceDelay: 300,
  syncScroll: true,
  cursorSync: true,
};

/**
 * SideBySideEditor creates and manages editor and output components.
 *
 * Usage:
 * ```typescript
 * const editor = new SideBySideEditor({
 *   initialSource: "s r g m p",
 *   onSourceChange: (source) => console.log("Source:", source),
 * });
 *
 * // Get the elements to place in your layout
 * const editorElement = editor.editorElement;
 * const outputElement = editor.outputElement;
 *
 * // Place them in your layout (e.g., dockview, grid, etc.)
 * leftPanel.appendChild(editorElement);
 * rightPanel.appendChild(outputElement);
 * ```
 */
export default class SideBySideEditor {
  /** The editor textarea element */
  readonly editorElement: HTMLTextAreaElement;

  /** The output container element (contains NotationView) */
  readonly outputElement: HTMLDivElement;

  /** The NotationView instance */
  readonly notationView: NotationView;

  /** Configuration */
  readonly config: SideBySideEditorConfig;

  /** Current notation (after successful parse) */
  private notation: Notation | null = null;

  /** Current beat layout (after successful parse) */
  private beatLayout: GlobalBeatLayout | null = null;

  /** Debounce timer */
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  /** Watches the output's width while `reflow` is on. */
  private resizeObserver: ResizeObserver | null = null;

  /** Whether scroll sync is active */
  private isScrollSyncing = false;

  /**
   * Creates a new SideBySideEditor.
   *
   * @param config Configuration options
   */
  constructor(config: SideBySideEditorConfig = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };

    // Create editor textarea
    this.editorElement = document.createElement("textarea");
    this.editorElement.className = "side-by-side-editor";
    if (this.config.editorClass) {
      this.editorElement.className += " " + this.config.editorClass;
    }
    this.editorElement.spellcheck = false;
    this.editorElement.placeholder = "Enter notation source...";

    // Set initial source
    if (this.config.initialSource) {
      this.editorElement.value = this.config.initialSource;
    }

    // Create output container
    this.outputElement = document.createElement("div");
    this.outputElement.className = "side-by-side-output";
    if (this.config.outputClass) {
      this.outputElement.className += " " + this.config.outputClass;
    }

    // Create NotationView
    this.notationView = new NotationView(this.outputElement, {
      sharedGridLayoutGroup: this.config.sharedGridLayoutGroup,
      markdownParser: this.config.markdownParser,
    });

    // Set up event listeners
    this.setupEventListeners();
    if (this.config.reflow) this.watchWidth();

    // Initial render
    if (this.config.initialSource) {
      this.render();
    }
  }

  /**
   * Gets the current source text.
   */
  get source(): string {
    return this.editorElement.value;
  }

  /**
   * Sets the source text and re-renders.
   */
  set source(value: string) {
    this.editorElement.value = value;
    this.render();
  }

  /**
   * Gets the last rendered notation, null before the first render. With parse errors it holds what parsed.
   */
  getNotation(): Notation | null {
    return this.notation;
  }

  /**
   * Gets the last rendered beat layout, null before the first render.
   */
  getBeatLayout(): GlobalBeatLayout | null {
    return this.beatLayout;
  }

  /**
   * Parses and renders the current source.
   *
   * Errors go to `onParseError` first. Whatever `load()` could parse still renders and goes to
   * `onNotationParsed`, so one bad command leaves the rest of the song on screen (#94).
   * Returns true if the source parsed with no errors, false otherwise.
   */
  render(): boolean {
    // A render from Cmd+Enter or from code covers the edit typing scheduled one for, so that one
    // would only repeat this render and log its errors twice.
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const source = this.editorElement.value;
    const started = performance.now();

    this.notationView.clear();
    const [notation, beatLayout, errors] = load(source, { log: false });
    if (errors.length > 0) {
      this.config.onParseError?.(errors, source);
    }

    this.notation = notation;
    this.beatLayout = beatLayout;
    this.renderedSource = source;
    this.notationView.renderNotation(notation, beatLayout);
    this.reflowToWidth();
    this.syncCursorToOutput();
    this.config.onNotationParsed?.(notation, beatLayout, performance.now() - started);

    return errors.length === 0;
  }

  /**
   * Sets up event listeners for the editor.
   */
  private setupEventListeners(): void {
    // Input handler with debouncing
    this.editorElement.addEventListener("input", () => {
      this.config.onSourceChange?.(this.editorElement.value);

      if (this.config.debounceDelay && this.config.debounceDelay > 0) {
        if (this.debounceTimer) {
          clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => {
          this.render();
        }, this.config.debounceDelay);
      }
    });

    if (this.config.cursorSync) {
      for (const type of ["keyup", "click", "select", "focus", "input"]) {
        this.editorElement.addEventListener(type, () => this.syncCursorToOutput());
      }
      // A browser's own shift-click extends the page's selection on mousedown, and Chromium moves
      // the editor's selection with it, so the click handler would extend from the wrong place.
      this.outputElement.addEventListener("mousedown", (e) => e.shiftKey && e.preventDefault());
      this.outputElement.addEventListener("click", (e) => this.syncCursorToEditor(e.target as Element, e.shiftKey));
    }

    // Scroll synchronization
    if (this.config.syncScroll) {
      this.editorElement.addEventListener("scroll", () => {
        this.syncScrollToOutput();
      });

      this.outputElement.addEventListener("scroll", () => {
        this.syncScrollToEditor();
      });
    }
  }

  /** The source the output was last rendered from, so cursor sync can tell when it's stale. */
  private renderedSource: string | null = null;

  private get outputIsCurrent(): boolean {
    return this.notation != null && this.editorElement.value === this.renderedSource;
  }

  /**
   * Selects the source from `start` to `end`, focuses the editor and scrolls the selection into
   * view when it's off screen. Then it marks the notes the selection covers in the output, as a
   * caret or selection made by hand would.
   */
  selectSource(start: number, end: number): void {
    const editor = this.editorElement;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(start, end);
    this.scrollToOffset(start);
    this.syncCursorToOutput();
  }

  /** Scrolls the editor so the line holding `offset` shows, a third of the way down. */
  private scrollToOffset(offset: number): void {
    const editor = this.editorElement;
    const cs = getComputedStyle(editor);
    const lineHeight = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.2;
    const line = editor.value.slice(0, offset).split("\n").length;
    const top = (parseFloat(cs.paddingTop) || 0) + (line - 1) * lineHeight;
    if (top < editor.scrollTop || top + lineHeight > editor.scrollTop + editor.clientHeight) {
      editor.scrollTop = Math.max(0, top - editor.clientHeight / 3);
    }
  }

  /**
   * Marks the notes the editor's selection covers, or the note under its caret, and clears the
   * mark when there is none.
   */
  private syncCursorToOutput(): void {
    if (!this.config.cursorSync) return;
    this.notationView.unmark("cursor");
    if (!this.outputIsCurrent) return;
    const { selectionStart, selectionEnd } = this.editorElement;
    const caret = atomAt(this.notation!, selectionStart);
    const atoms =
      selectionEnd > selectionStart ? atomsIn(this.notation!, selectionStart, selectionEnd) : caret ? [caret] : [];
    for (const atom of atoms) this.notationView.mark(atom, "cursor");
  }

  /**
   * Selects the source of the note drawn at `target`, if it is one. With `extend`, as for a
   * shift-click, the selection grows from where it is to take in that note.
   */
  private syncCursorToEditor(target: Element, extend = false): void {
    if (!this.outputIsCurrent) return;
    const atom = this.notationView.atomFor(target);
    if (!atom?.sourceRange) return;
    let [start, end] = atom.sourceRange;
    if (extend) {
      start = Math.min(start, this.editorElement.selectionStart);
      end = Math.max(end, this.editorElement.selectionEnd);
    }
    this.selectSource(start, end);
  }

  /**
   * Synchronizes scroll from editor to output.
   */
  private syncScrollToOutput(): void {
    if (this.isScrollSyncing) return;
    this.isScrollSyncing = true;

    const editor = this.editorElement;
    const output = this.outputElement;

    // Calculate scroll percentage
    const maxScrollTop = editor.scrollHeight - editor.clientHeight;
    if (maxScrollTop <= 0) {
      this.isScrollSyncing = false;
      return;
    }

    const scrollPercent = editor.scrollTop / maxScrollTop;

    // Apply to output
    const outputMaxScroll = output.scrollHeight - output.clientHeight;
    output.scrollTop = scrollPercent * outputMaxScroll;

    this.isScrollSyncing = false;
  }

  /**
   * Synchronizes scroll from output to editor.
   */
  private syncScrollToEditor(): void {
    if (this.isScrollSyncing) return;
    this.isScrollSyncing = true;

    const editor = this.editorElement;
    const output = this.outputElement;

    // Calculate scroll percentage
    const maxScrollTop = output.scrollHeight - output.clientHeight;
    if (maxScrollTop <= 0) {
      this.isScrollSyncing = false;
      return;
    }

    const scrollPercent = output.scrollTop / maxScrollTop;

    // Apply to editor
    const editorMaxScroll = editor.scrollHeight - editor.clientHeight;
    editor.scrollTop = scrollPercent * editorMaxScroll;

    this.isScrollSyncing = false;
  }

  /**
   * Scrolls both editor and output to the top.
   */
  scrollToTop(): void {
    this.editorElement.scrollTop = 0;
    this.outputElement.scrollTop = 0;
  }

  /**
   * Scrolls both editor and output to the bottom.
   */
  scrollToBottom(): void {
    this.editorElement.scrollTop = this.editorElement.scrollHeight;
    this.outputElement.scrollTop = this.outputElement.scrollHeight;
  }

  /**
   * Scrolls to a specific line number in the editor.
   */
  scrollToLine(lineNumber: number): void {
    const lines = this.editorElement.value.split("\n");
    const lineHeight = this.editorElement.scrollHeight / lines.length;
    this.editorElement.scrollTop = (lineNumber - 1) * lineHeight;
    this.syncScrollToOutput();
  }

  /**
   * Focuses the editor.
   */
  focus(): void {
    this.editorElement.focus();
  }

  /**
   * Inserts text at the current cursor position.
   */
  insertAtCursor(text: string): void {
    const start = this.editorElement.selectionStart;
    const end = this.editorElement.selectionEnd;
    const value = this.editorElement.value;

    this.editorElement.value = value.substring(0, start) + text + value.substring(end);

    // Move cursor after inserted text
    this.editorElement.selectionStart = start + text.length;
    this.editorElement.selectionEnd = start + text.length;

    // Trigger source change
    this.config.onSourceChange?.(this.editorElement.value);
  }

  /**
   * Gets the current selection range.
   */
  getSelection(): { start: number; end: number; text: string } {
    return {
      start: this.editorElement.selectionStart,
      end: this.editorElement.selectionEnd,
      text: this.editorElement.value.substring(this.editorElement.selectionStart, this.editorElement.selectionEnd),
    };
  }

  /**
   * Sets the selection range.
   */
  setSelection(start: number, end: number): void {
    this.editorElement.selectionStart = start;
    this.editorElement.selectionEnd = end;
  }

  /** The output's width inside its padding, which rows have to fit. */
  private outputWidth(): number {
    const style = getComputedStyle(this.outputElement);
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    return this.outputElement.clientWidth - padding;
  }

  /** Re-breaks the rendered rows to the output's width when `reflow` is on. */
  private reflowToWidth(): void {
    if (!this.config.reflow || this.renderedSource == null) return;
    if (this.notationView.reflow(this.outputWidth(), this.renderedSource)) {
      this.notation = this.notationView.notation;
      this.beatLayout = this.notationView.beatLayout;
    }
  }

  /** Reflows when the output's width changes, at most once a frame. */
  private watchWidth(): void {
    if (typeof ResizeObserver == "undefined") return;
    let lastWidth = -1;
    let pending = 0;
    this.resizeObserver = new ResizeObserver(() => {
      const width = this.outputElement.clientWidth;
      if (width == lastWidth || pending) return;
      lastWidth = width;
      pending = requestAnimationFrame(() => {
        pending = 0;
        // Text typed since the last render renders soon anyway, and reflows then.
        if (this.editorElement.value !== this.renderedSource) return;
        this.reflowToWidth();
        this.syncCursorToOutput();
      });
    });
    this.resizeObserver.observe(this.outputElement);
  }

  /**
   * Cleans up resources.
   */
  destroy(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.resizeObserver?.disconnect();
    this.editorElement.remove();
    this.outputElement.remove();
  }
}
