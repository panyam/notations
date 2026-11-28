/**
 * `notations/export`: gets rendered notation out of the page, as a printout, a PDF, an SVG or a PNG.
 *
 * It works on any page that renders notation with `NotationView`, and doesn't pull in the editor,
 * the notebook or the dock playground from `notations/web`. Everything here needs a browser,
 * since the renderer measures text in the DOM.
 */
export { fitToWidth, FitOptions } from "./export/fit";
export { fitLinesToWidth, preparePrint, printNotation, PrintOptions } from "./export/print";
export { exportSVG, exportPNG, downloadSVG, downloadPNG, ExportOptions, PNGOptions } from "./export/svg";
