/**
 * fit.ts - Keeps a rendered notation fitting its box as the box's width changes.
 */
import { NotationView } from "../carnatic";
import { fitLinesToWidth } from "./print";

/** Options for fitToWidth. */
export interface FitOptions {
  /**
   * How far lines may shrink to fit, as a share of their drawn size. 0.72 keeps notes about 13 px
   * tall, which reads on a phone. Rows wider than that break again at bar lines (#80).
   */
  minScale?: number;
}

/**
 * Fits `view`'s notation to the width inside its root element's padding, and fits it again
 * whenever that width changes, as when a phone turns sideways or a panel is dragged. Each fit runs
 * `view.reflow`, which breaks rows that are too wide at bar lines, then `fitLinesToWidth`, which
 * scales every line by one factor. A resize fits at most once a frame.
 *
 * Call it after `view.renderNotation`, with the source that rendered. Returns a function that
 * stops watching. Without `ResizeObserver` it fits once and doesn't watch.
 */
export function fitToWidth(view: NotationView, source: string, options: FitOptions = {}): () => void {
  const minScale = options.minScale ?? 0.72;
  const root = view.rootElement;
  const fit = () => {
    view.reflow(innerWidth(root), source, { minScale });
    fitLinesToWidth(root, { minScale });
  };
  fit();
  if (typeof ResizeObserver == "undefined") return () => {};

  let lastWidth = root.clientWidth;
  let pending = 0;
  const observer = new ResizeObserver(() => {
    if (root.clientWidth == lastWidth || pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      lastWidth = root.clientWidth;
      fit();
    });
  });
  observer.observe(root);
  return () => {
    observer.disconnect();
    if (pending) cancelAnimationFrame(pending);
  };
}

function innerWidth(el: HTMLElement): number {
  const style = getComputedStyle(el);
  return el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
}
