# notations-web

Web components for the [Notations](https://github.com/panyam/notations) library - interactive notation blocks, editors, and viewers for Carnatic music notation.

## Installation

```bash
npm install notations-web notations
```

Note: `notations` is a peer dependency and must be installed separately.

## Components

### NotationBlock

Interactive component for rendering `<notation>` tags with optional source code display.

#### Basic Usage

```typescript
import { NotationBlock, NotationBlockConfig } from "notations-web";
import * as N from "notations";

// Define your viewer factory
function createViewer(container: HTMLDivElement): N.Carnatic.NotationView {
  const tableElement = document.createElement("table");
  tableElement.classList.add("notation-table");
  container.appendChild(tableElement);
  return new N.Carnatic.NotationView(tableElement);
}

// Configure the component
const config: NotationBlockConfig = {
  createViewer,
  cssClasses: {
    sourceContainer: "bg-gray-100",
    sourceCaption: "font-bold",
    sourceCode: "text-sm",
    outputContainer: "p-4",
  }
};

// Find and process all <notation> tags
document.addEventListener("DOMContentLoaded", () => {
  const notations = document.querySelectorAll("notation");
  notations.forEach(container => {
    new NotationBlock(container as HTMLElement, config);
  });
});
```

#### HTML Usage

```html
<notation id="example1" showSource="true" caption="Basic Scale">
S R G M P D N S'
sa ri ga ma pa dha ni sa
</notation>
```

#### Attributes

- `id` (optional): Unique identifier, auto-generated if not provided
- `caption` (optional): Caption text for the source code block
- `showSource` (optional): Set to "true" to display source code (default: "false")
- `sourceFrom` (optional): ID of another element to read source from
- `height` (optional): Height constraint for the output

#### Configuration

```typescript
interface NotationBlockConfig {
  createViewer: (container: HTMLDivElement) => N.Carnatic.NotationView;
  fit?: boolean | { minScale?: number }; // Fit the notation to the output's width (default: off)
  cssClasses?: {
    root?: string;              // Applied to root container
    sourceContainer?: string;   // Applied to source code container
    sourceCaption?: string;     // Applied to caption
    sourceCode?: string;        // Applied to code element
    outputLabel?: string;       // Applied to "Output:" label
    outputContainer?: string;   // Applied to notation output container
  };
}
```

#### Editing, errors and rendering

- With `showSource="true"`, Edit opens the source in a textarea. Ctrl+Enter (Cmd+Enter on a
  Mac) applies the edit, and Escape cancels it.
- When the source does not parse, the output shows the errors in a `.notation-error` box with
  `role="alert"`, and the console gets nothing.
- `updatePreview()` and `applyEdit()` return a Promise. While a render is pending, the output
  element has `aria-busy="true"`, so you can style a busy state. `block.rendering` is the latest
  render; await it to know the output is current.
- With `fit`, the block fits the notation to the width of the viewer's root element. It breaks
  rows that are too wide at bar lines, then scales every line by one factor, no smaller than
  `minScale` (0.72 for `fit: true`). It fits again when that width changes and after each edit.
  Without `fit`, the notation keeps its drawn size and a wide one scrolls sideways.
- The source, the `id`, the `caption` and error messages all go into the page as text or as
  attribute values, never as HTML. Notation typed by a user cannot inject markup.

## Examples

### With Tailwind CSS

```typescript
const config: NotationBlockConfig = {
  createViewer,
  cssClasses: {
    sourceContainer: "bg-white dark:bg-gray-800 rounded-lg p-4",
    sourceCaption: "text-lg font-semibold text-gray-900 dark:text-gray-100",
    sourceCode: "text-sm font-mono text-gray-800 dark:text-gray-200",
    outputContainer: "overflow-auto bg-white dark:bg-gray-700",
  }
};
```

### With Custom CSS

```typescript
const config: NotationBlockConfig = {
  createViewer,
  cssClasses: {
    sourceContainer: "notation-source-custom",
    sourceCaption: "notation-caption-custom",
    outputContainer: "notation-output-custom",
  }
};
```

## Development

This package is part of the Notations monorepo.

```bash
# Build the package
npm run build

# Watch for changes
npm run watch
```

### SideBySideEditor

Editor and output components with synchronized scrolling. With `cursorSync` (on by default), a
caret on a note marks it in the output, and a click on a rendered note selects its text.

```typescript
import { SideBySideEditor, SideBySideEditorConfig } from "notations-web";

const config: SideBySideEditorConfig = {
  initialSource: "S R G M P",
  syncScroll: true,
  cursorSync: true,  // caret and output follow each other
  debounceDelay: 300,
  onSourceChange: (source) => console.log("Changed:", source),
  onNotationParsed: (notation, beatLayout) => console.log("Parsed"),
  onParseError: (errors) => console.error(errors),
};

const editor = new SideBySideEditor(config);

// Place elements in your layout
leftPanel.appendChild(editor.editorElement);
rightPanel.appendChild(editor.outputElement);

// A bad line goes to onParseError, and the rest still renders and reaches onNotationParsed.
// render() returns false when there were errors.
// Programmatic control
editor.source = "new source";
editor.render();
```

### DockViewPlayground

Complete playground with resizable DockView panels (editor, output, console). The output
reflows its rows to fit the panel.

A container narrower than `phoneBreakpoint` (640 px by default) gets the phone layout. The editor
and output become tabs with the output in front. The console sits in a bottom drawer that a parse
error opens, and a Console button in the corner opens it too. Each layout saves under its own key.
A resize across the breakpoint builds a new dock, so code that hangs a Panels menu off `dock`
rebuilds it in `onLayoutChange`.

A page with its own controls beside the playground can hand them to the phone layout with
`phonePanels`. Each element moves into a drawer (with a button beside Console) or a tab beside
Editor and Output, and goes back to its place in the page on the desktop layout. `showPanel(id)`
and `hidePanel(id)` open and close any panel. When the page itself changes layout at a viewport
width, pass the same width as `phoneQuery`, so the page and the dock switch together.

A drawer shows and hides its panel by setting the host element's `style.display`, which wipes a
`display: flex` set there. Put a panel's own layout on an element inside its host (#118). A closed
tab takes its element out of the document, so `getElementById` can't find anything inside it.

```typescript
import { DockViewPlayground, DockViewPlaygroundConfig } from "notations-web";

const config: DockViewPlaygroundConfig = {
  initialSource: "S R G M P",
  showConsole: true,
  persistLayout: true,
  storageKey: "my-playground-layout",
  layoutVersion: 1,  // Increment to force layout reset
  phoneBreakpoint: 640,  // 0 keeps the desktop layout at every width
  onLayoutChange: (layout, dock) => dock.panelsMenu(toolbar),
  phoneQuery: "(max-width: 800px)",  // instead of phoneBreakpoint, to match the page's CSS
  phonePanels: [{ id: "steps", title: "Steps", element: sidebar, placement: { kind: "drawer", edge: "left" } }],
  syncScroll: true,
  markdownParser: (content) => marked.parse(content),
  onSourceChange: (source) => console.log("Changed"),
  onNotationParsed: (notation, beatLayout) => console.log("Parsed"),
  onParseError: (errors) => console.error(errors),
};

const playground = new DockViewPlayground(container, config);

// Console API
playground.log("Hello!", "info");
playground.showConsole();
playground.hideConsole();
playground.toggleConsole();
playground.clearConsole();

// Other methods
playground.source = "new source";
playground.render();
playground.resetLayout();
playground.print(); // the notation alone, at page width (printNotation from notations/export)
```

#### CSS Theming

DockViewPlayground uses CSS classes for theming. Define styles for:

```css
/* Panel backgrounds */
.dvp-panel { background: #fff; color: #333; }
.dark .dvp-panel { background: #1e1e1e; color: #e0e0e0; }

/* Console elements */
.dvp-console-header { border-bottom: 1px solid #e0e0e0; }
.dvp-console-clear-btn { background: #fff; border: 1px solid #ddd; }
.dvp-console-output { /* styles */ }
```

## License

ISC

## Repository

https://github.com/panyam/notations
