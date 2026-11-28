/**
 * @jest-environment jsdom
 */
import { NotationView } from "../carnatic";
import { load } from "../loader";
import { fitToWidth } from "./fit";

(SVGElement.prototype as any).getBBox = function (this: SVGElement) {
  return { x: 0, y: 0, width: 10 * this.querySelectorAll("text").length, height: 40 };
};

const SOURCE = `\\cycle("|4|2|2|")
Sw: S R G M P D N S`;

let observers: { callback: () => void; disconnected: boolean }[] = [];
let frames: (() => void)[] = [];

beforeEach(() => {
  observers = [];
  frames = [];
  (globalThis as any).ResizeObserver = class {
    entry = { callback: () => {}, disconnected: false };
    constructor(callback: () => void) {
      this.entry.callback = callback;
      observers.push(this.entry);
    }
    observe() {}
    disconnect() {
      this.entry.disconnected = true;
    }
  };
  (globalThis as any).requestAnimationFrame = (f: () => void) => frames.push(f);
  (globalThis as any).cancelAnimationFrame = () => {};
});

afterEach(() => {
  document.body.innerHTML = "";
  delete (globalThis as any).ResizeObserver;
  jest.restoreAllMocks();
});

function rendered(width: number, padding = "0px"): [NotationView, HTMLElement] {
  const root = document.createElement("div");
  root.style.paddingLeft = padding;
  document.body.appendChild(root);
  Object.defineProperty(root, "clientWidth", { get: () => width, configurable: true });
  const view = new NotationView(root);
  const [notation, beatLayout] = load(SOURCE);
  view.renderNotation(notation, beatLayout);
  return [view, root];
}

describe("fitToWidth", () => {
  test("reflows to the root's width inside its padding, then scales the lines", () => {
    const [view, root] = rendered(390, "48px");
    const reflow = jest.spyOn(view, "reflow");
    fitToWidth(view, SOURCE, { minScale: 0.72 });
    expect(reflow).toHaveBeenCalledWith(342, SOURCE, { minScale: 0.72 });
    expect(root.querySelector("svg.lineRootSVG")!.getAttribute("viewBox")).toMatch(/^0 0 /);
  });

  test("fits again once a frame when the width changes, and not when it stays", () => {
    let width = 390;
    const [view, root] = rendered(390);
    Object.defineProperty(root, "clientWidth", { get: () => width, configurable: true });
    const reflow = jest.spyOn(view, "reflow");
    fitToWidth(view, SOURCE);
    reflow.mockClear();

    observers[0].callback();
    expect(frames.length).toBe(0);

    width = 844;
    observers[0].callback();
    observers[0].callback();
    expect(frames.length).toBe(1);
    frames[0]();
    expect(reflow).toHaveBeenCalledTimes(1);
    expect(reflow.mock.calls[0][0]).toBe(844);
  });

  test("the function it returns stops watching", () => {
    const [view] = rendered(390);
    const stop = fitToWidth(view, SOURCE);
    stop();
    expect(observers[0].disconnected).toBe(true);
  });
});
