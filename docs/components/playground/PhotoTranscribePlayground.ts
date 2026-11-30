/**
 * PhotoTranscribePlayground.ts - Photo to Notations DSL, in the browser.
 *
 * The left panel collects pages (photos, or PDF pages), facts about the song, the visitor's own
 * Anthropic API key, and an ordered list of transcriptions. Each transcription names one part
 * of the song and picks the regions of the pages that hold it (entries.ts). The right side is
 * the usual DockViewPlayground (editor, preview, console), so results can be proofread and
 * fixed in place.
 *
 * The API key goes from the browser straight to api.anthropic.com. It is kept in localStorage
 * only when the visitor ticks "Remember", and never sent anywhere else. The docs site is static,
 * so there is no server of ours in the path.
 */

import { DockViewPlayground } from "../../../src/web/dockview";
import "dockview/dist/styles/dockview.css";
import "../../../styles/NotationView.scss";

import { createMarkdownParser } from "../NotationViewer";
import {
  addEntry,
  addSectionEntries,
  autoInserts,
  dropPage,
  Entry,
  entryDoubts,
  entryFacts,
  fromLegacyPhotos,
  hasDefaultName,
  moveEntry,
  normalizeEntry,
  setResolved,
  onlyPart,
  whyNotReady,
} from "../photo/entries";
import { applyAlternative, boxInView, doubtKey, locateDoubt, viewAround } from "../photo/doubts";
import { isBlankNotation, mergeNotation, parseCycle } from "../photo/grid";
import { readHeader, SongHeader, TALAMS, talamName } from "../photo/songHeader";
import type { Doubt } from "../photo/grid";
import type { KnownFacts } from "../photo/prompt";
import { CropRect, normalizeCrop, prepareImage, PreparedImage } from "../photo/imageUtils";
import { isPdf, PDF_PAGE_WARN, pdfToImages } from "../photo/pdfPages";
import { PhotoStore, StoredPage } from "../photo/photoStore";
import { formatCost } from "../photo/pricing";
import { findSections } from "../photo/layout";
import { analyzePage, edgeInk, Edge, FittedSection, fitSections, PageLayout, snapCrop } from "../photo/rows";
import {
  DEFAULT_MODEL,
  StreamProgress,
  TranscribeResult,
  transcribe,
  TranscriptionRefusedError,
} from "../photo/transcriber";

const KEY_STORAGE = "notations-photo-anthropic-key";
const MODEL_STORAGE = "notations-photo-model";
const LAYOUT_STORAGE_KEY = "notations-photo-layout";
const LAYOUT_VERSION = 1;

const PLACEHOLDER_SOURCE = `// Your transcription will appear here.
// Add a page on the left, add a transcription, pick its region and press Transcribe.
// You can edit the result; the preview updates as you type.
`;

/** The width the page stacks at, and the playground takes its phone layout (#119). */
const PHONE_QUERY = "(max-width: 800px)";

const KNOWN_CYCLES = new Set(TALAMS.map(([cycle]) => cycle));
const SWARAS_PER_BEAT = [1, 2, 3, 4, 6, 8];

/** One page on the page list: an image file, or one page of a PDF. */
interface PageItem {
  id: string;
  /** The page's image: the uploaded image, or a PDF page rendered to PNG. */
  file: Blob;
  /** The uploaded file this page came from, as kept in PhotoStore. */
  fileId: string;
  /** 1-based page when the upload was a PDF; null for an image. */
  page: number | null;
  name: string;
  /** Quarter turns clockwise. Regions are measured on the rotated page. */
  rotation: number;
  thumb: PreparedImage;
}

/** What the region dialog is editing: an existing region of an entry, or a new one. */
interface RegionTarget {
  entryId: string;
  /** Index into the entry's regions, or null to add a region. */
  regionIndex: number | null;
  pageId: string;
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode or blocked storage: the key just won't be remembered.
  }
}

/** An id for a file, page or entry. randomUUID needs a secure context, which localhost and Pages are. */
function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

/** "top edge", "top and left edges", "top, left and right edges". */
function listEdges(edges: Edge[]): string {
  const names = edges.length > 1 ? `${edges.slice(0, -1).join(", ")} and ${edges[edges.length - 1]}` : edges[0];
  return `${names} ${edges.length === 1 ? "edge" : "edges"}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export class PhotoTranscribePlayground {
  private playground: DockViewPlayground;
  private pages: PageItem[] = [];
  private entries: Entry[] = [];
  /** The entry being transcribed. One runs at a time. */
  private runningId: string | null = null;
  private abort: AbortController | null = null;
  /** Null when this browser has no usable IndexedDB; the page then forgets on reload. */
  private storeReady: Promise<PhotoStore | null> = PhotoStore.open();
  /** Writes run one after another, so a file is stored before the page list that names it. */
  private saving: Promise<void> = Promise.resolve();
  /** True until the last visit's work is back, so nothing overwrites it first. */
  private restoring = true;

  private keyInput = $("pt-api-key") as HTMLInputElement;
  private rememberBox = $("pt-remember") as HTMLInputElement;
  private modelSelect = $("pt-model") as HTMLSelectElement;
  private enhanceBox = $("pt-enhance") as HTMLInputElement;
  private carefulBox = $("pt-careful") as HTMLInputElement;
  private hintsInput = $("pt-hints") as HTMLTextAreaElement;
  private titleInput = $("pt-song-title") as HTMLInputElement;
  private composerInput = $("pt-song-composer") as HTMLInputElement;
  /** Entries whose talam is set to "Other..." while the cycle is still being typed. Not saved. */
  private customCycle = new Set<string>();
  private caseSelect = $("pt-case") as HTMLSelectElement;
  private cancelBtn = $("pt-cancel") as HTMLButtonElement;
  private statusEl = $("pt-status");
  private rawEl = $("pt-raw");
  private rawDetails = $("pt-raw-details") as HTMLDetailsElement;
  private reportEl = $("pt-report");
  private thumbsEl = $("pt-thumbs");
  private entriesEl = $("pt-entries");
  private cropDialog = $("pt-crop-dialog") as HTMLDialogElement;
  private cropImg = $("pt-crop-img") as HTMLImageElement;
  private cropBox = $("pt-crop-box");
  private cropPage = $("pt-crop-page") as HTMLSelectElement;
  private cropTarget: RegionTarget | null = null;
  private cropRect: CropRect | null = null;
  private cropHelp = $("pt-crop-help");
  private cropFind = $("pt-crop-find") as HTMLButtonElement;
  private cropAddAll = $("pt-crop-add-all") as HTMLButtonElement;
  private cropFindMsg = $("pt-crop-find-msg");
  private cropSuggestionsEl = $("pt-crop-suggestions");
  /** The rows found on the page the region dialog shows, for snapping and cut warnings (#116). */
  private cropLayout: PageLayout | null = null;
  /** The page image the dialog shows, as sent to the layout model. */
  private cropPrepared: PreparedImage | null = null;
  /** What the help line says before any warning. */
  private cropHelpText = "";
  /** The name of the suggested section picked in the dialog, given to an entry still called "Section N". */
  private cropName: string | null = null;
  /** Suggested sections by page, rotation and enhancement, so reopening the dialog costs nothing. */
  private sectionSuggestions = new Map<string, FittedSection[]>();
  private doubtsEl = $("pt-doubts");
  private doubtsEntrySelect = $("pt-doubts-entry") as HTMLSelectElement;
  private doubtsCount = $("pt-doubts-count");
  private doubtsResolvedBox = $("pt-doubts-resolved") as HTMLInputElement;
  private doubtsBody = $("pt-doubts-body");
  private doubtsList = $("pt-doubts-list");
  private doubtsMsg = $("pt-doubts-msg");
  private doubtPhoto = $("pt-doubt-photo");
  private doubtImg = $("pt-doubt-img") as HTMLImageElement;
  private doubtBox = $("pt-doubt-box");
  private doubtPhotoMsg = $("pt-doubt-photo-msg");
  private doubtWholeBox = $("pt-doubt-whole") as HTMLInputElement;
  /** The entry whose doubts the strip shows, and the doubt picked in it. */
  private doubtsEntryId: string | null = null;
  private selectedDoubt: string | null = null;
  /** Region images for the photo view, by entry and region, so a click doesn't redo the crop. */
  private regionPreviews = new Map<string, Promise<PreparedImage>>();

  constructor() {
    this.playground = new DockViewPlayground($("dockview-container"), {
      // The page stacks into one column at this width too, so the page and the dock switch together.
      phoneQuery: PHONE_QUERY,
      phonePanels: [
        {
          id: "steps",
          title: "Steps",
          element: document.querySelector<HTMLElement>(".pt-side")!,
          placement: { kind: "drawer", edge: "left" },
        },
        { id: "doubts", title: "Doubts", element: this.doubtsEl, placement: { kind: "tab", defaultOpen: false } },
      ],
      drawerHost: document.querySelector<HTMLElement>(".pt-main")!,
      showConsole: true,
      persistLayout: true,
      storageKey: LAYOUT_STORAGE_KEY,
      layoutVersion: LAYOUT_VERSION,
      syncScroll: true,
      markdownParser: createMarkdownParser(),
      editorClass: "playground-editor",
      onSourceChange: (source) => this.saveNotation(source),
    });
    this.playground.source = PLACEHOLDER_SOURCE;
    this.setupControls();
    this.setupDoubts();
    this.renderEntries();
    this.restore();
  }

  private setupControls(): void {
    const savedKey = safeGet(KEY_STORAGE);
    if (savedKey) {
      this.keyInput.value = savedKey;
      this.rememberBox.checked = true;
    }
    const savedModel = safeGet(MODEL_STORAGE);
    if (savedModel && Array.from(this.modelSelect.options).some((o) => o.value === savedModel)) {
      this.modelSelect.value = savedModel;
    }

    this.keyInput.addEventListener("input", () => {
      if (this.rememberBox.checked) safeSet(KEY_STORAGE, this.keyInput.value.trim() || null);
      this.renderEntries();
    });
    // The key stays masked unless asked, so screenshots and recordings do not show it.
    const keyToggle = $("pt-key-toggle") as HTMLButtonElement;
    keyToggle.addEventListener("click", () => {
      const show = this.keyInput.type === "password";
      this.keyInput.type = show ? "text" : "password";
      keyToggle.textContent = show ? "Hide" : "Show";
      keyToggle.setAttribute("aria-pressed", String(show));
    });
    this.rememberBox.addEventListener("change", () => {
      safeSet(KEY_STORAGE, this.rememberBox.checked ? this.keyInput.value.trim() || null : null);
    });
    this.modelSelect.addEventListener("change", () => safeSet(MODEL_STORAGE, this.modelSelect.value));
    this.enhanceBox.addEventListener("change", () => this.rethumbAll());

    const fileInputs = [$("pt-file") as HTMLInputElement, $("pt-camera") as HTMLInputElement];
    for (const input of fileInputs) {
      input.addEventListener("change", () => {
        if (input.files) this.addFiles(Array.from(input.files));
        input.value = ""; // allow picking the same file again
      });
    }

    const drop = $("pt-drop");
    drop.addEventListener("dragover", (e) => {
      e.preventDefault();
      drop.classList.add("pt-drop-active");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("pt-drop-active"));
    drop.addEventListener("drop", (e) => {
      e.preventDefault();
      drop.classList.remove("pt-drop-active");
      if (e.dataTransfer?.files) this.addFiles(Array.from(e.dataTransfer.files));
    });
    // Pasting a screenshot is the quickest path on desktop.
    document.addEventListener("paste", (e) => {
      const files = Array.from(e.clipboardData?.files || []);
      if (files.some((f) => f.type.startsWith("image/") || isPdf(f))) this.addFiles(files);
    });

    this.thumbsEl.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest("button[data-action]") as HTMLButtonElement | null;
      if (!btn) return;
      const index = Number(btn.dataset.index);
      if (btn.dataset.action === "remove") this.removePage(index);
      else if (btn.dataset.action === "rotate") this.rotatePage(index);
    });

    $("pt-add-entry").addEventListener("click", () => this.newEntry());
    this.entriesEl.addEventListener("click", (e) => this.onEntryClick(e));
    this.entriesEl.addEventListener("input", (e) => this.onEntryInput(e));
    this.entriesEl.addEventListener("change", (e) => this.onEntryChange(e));
    this.setupCropDialog();

    this.cancelBtn.addEventListener("click", () => this.abort?.abort());
    $("pt-copy").addEventListener("click", () => this.copySource());
    $("pt-clear").addEventListener("click", () => this.clearEditor());
    $("pt-forget").addEventListener("click", () => this.forgetFiles());
    $("pt-download").addEventListener("click", () => this.downloadSource());
    $("pt-reset-layout").addEventListener("click", () => this.playground.resetLayout());
    $("pt-print").addEventListener("click", () => this.playground.print());
    $("pt-export-svg").addEventListener("click", () => this.playground.downloadSVG());
    $("pt-export-png").addEventListener("click", () => this.playground.downloadPNG());
    this.setupMoreMenu();
  }

  private get onPhone(): boolean {
    return this.playground.layout === "phone";
  }

  /**
   * The toolbar's less-used buttons sit in a More menu on a phone. On a wider screen the menu
   * stays open and its summary is hidden, so they read as ordinary toolbar buttons.
   */
  private setupMoreMenu(): void {
    const more = $("pt-more") as HTMLDetailsElement;
    const query = typeof window.matchMedia === "function" ? window.matchMedia(PHONE_QUERY) : null;
    const follow = () => (more.open = !query?.matches);
    follow();
    query?.addEventListener("change", follow);
    more.querySelector(".pt-more-items")!.addEventListener("click", (e) => {
      if (query?.matches && (e.target as HTMLElement).closest("button")) more.open = false;
    });
  }

  // ---- Pages ----------------------------------------------------------------------------

  private async addFiles(files: File[]): Promise<void> {
    const images: Array<{ image: File; fileId: string; page: number | null }> = [];
    const sources = new Map<string, File>();
    for (const file of files) {
      const fileId = newId();
      if (isPdf(file)) {
        try {
          const pages = await this.expandPdf(file);
          pages.forEach((image, i) => images.push({ image, fileId, page: i + 1 }));
          if (pages.length > 0) sources.set(fileId, file);
        } catch (e: any) {
          this.setStatus(`${file.name}: could not read this PDF (${e.message || e}).`, "error");
          return;
        }
      } else if (file.type.startsWith("image/") || /\.(heic|heif)$/i.test(file.name)) {
        images.push({ image: file, fileId, page: null });
        sources.set(fileId, file);
      }
    }
    if (images.length === 0) {
      this.setStatus("Those files are not images or PDFs.", "error");
      return;
    }
    this.setStatus(`Preparing ${images.length} page(s)...`);
    for (const { image, fileId, page } of images) {
      try {
        const item: PageItem = {
          id: newId(),
          file: image,
          fileId,
          page,
          name: image.name,
          rotation: 0,
          thumb: null as any,
        };
        item.thumb = await this.thumbFor(item);
        this.pages.push(item);
      } catch (e: any) {
        const hint = /\.(heic|heif)$/i.test(image.name)
          ? " This browser cannot open HEIC photos; export the photo as JPEG, or take it from this page's camera button."
          : "";
        this.setStatus(`${image.name}: ${e.message || e}${hint}`, "error");
        break;
      }
    }
    for (const [id, file] of sources) {
      if (!this.pages.some((p) => p.fileId === id)) continue;
      this.queueSave(async (store) =>
        store.putFile({ id, name: file.name, type: file.type, bytes: await file.arrayBuffer() }),
      );
    }
    this.savePages();
    this.renderThumbs();
    if (this.entries.length === 0) this.newEntry();
    else this.renderEntries();
    this.setStatus(`${this.pages.length} page(s). Pick a region for each transcription in step 4.`, "ok");
  }

  /** One PNG per PDF page, in order. Each page then behaves like a photo. */
  private expandPdf(file: File): Promise<File[]> {
    this.setStatus(`Opening ${file.name}...`);
    return pdfToImages(file, {
      confirmPages: (count) => count <= PDF_PAGE_WARN || confirm(`${file.name} has ${count} pages. Add all of them?`),
      onPage: (n, count) => this.setStatus(`Rendering ${file.name}: page ${n} of ${count}...`),
    });
  }

  private thumbFor(page: PageItem): Promise<PreparedImage> {
    return prepareImage(page.file, {
      name: page.name,
      rotation: page.rotation,
      enhance: this.enhanceBox.checked,
      maxEdge: 600,
    });
  }

  /** The image a region sends: cut from the full-resolution page, then prepared for the API. */
  private regionImage(page: PageItem, crop: CropRect | null): Promise<PreparedImage> {
    return prepareImage(page.file, {
      name: page.name,
      rotation: page.rotation,
      enhance: this.enhanceBox.checked,
      crop,
    });
  }

  private pageLabel(pageId: string): string {
    const index = this.pages.findIndex((p) => p.id === pageId);
    return index < 0 ? "Missing page" : `Page ${index + 1}`;
  }

  private removePage(index: number): void {
    const [gone] = this.pages.splice(index, 1);
    if (!gone) return;
    URL.revokeObjectURL(gone.thumb.previewUrl);
    const before = this.entries.reduce((n, e) => n + e.regions.length, 0);
    this.entries = dropPage(this.entries, gone.id);
    const dropped = before - this.entries.reduce((n, e) => n + e.regions.length, 0);
    this.savePages();
    this.saveEntries();
    this.renderThumbs();
    this.renderEntries();
    if (dropped > 0) this.setStatus(`Removed the page and ${dropped} region(s) on it.`);
  }

  /** Rotates a page. Regions on it were measured on the old orientation, so they reset to the whole page. */
  private async rotatePage(index: number): Promise<void> {
    const page = this.pages[index];
    if (!page) return;
    page.rotation = (page.rotation + 1) % 4;
    const old = page.thumb.previewUrl;
    page.thumb = await this.thumbFor(page);
    URL.revokeObjectURL(old);
    let reset = 0;
    this.entries = this.entries.map((e) => ({
      ...e,
      regions: e.regions.map((r) => {
        if (r.pageId !== page.id || !r.crop) return r;
        reset++;
        return { ...r, crop: null };
      }),
    }));
    this.savePages();
    this.saveEntries();
    this.renderThumbs();
    this.renderEntries();
    if (reset > 0) this.setStatus(`${reset} region(s) on this page now use the whole page. Crop them again (✂).`);
  }

  /** Re-renders the thumbnails after the enhance setting changes, so they show what is sent. */
  private async rethumbAll(): Promise<void> {
    this.setStatus(this.enhanceBox.checked ? "Enhancing pages..." : "Restoring original pages...");
    for (const page of this.pages) {
      const old = page.thumb.previewUrl;
      page.thumb = await this.thumbFor(page);
      URL.revokeObjectURL(old);
    }
    this.renderThumbs();
    this.setStatus(this.pages.length ? `${this.pages.length} page(s) ready.` : "");
  }

  private renderThumbs(): void {
    this.thumbsEl.innerHTML = this.pages
      .map(
        (p, i) => `
      <figure class="pt-thumb">
        <a href="${p.thumb.previewUrl}" target="_blank" rel="noopener" title="Open to proofread">
          <img src="${p.thumb.previewUrl}" alt="Page ${i + 1}: ${escapeHtml(p.name)}">
        </a>
        <figcaption>
          <span title="${escapeHtml(p.name)}">Page ${i + 1}</span>
          <span class="pt-thumb-actions">
            <button type="button" data-action="rotate" data-index="${i}" title="Rotate 90&deg; clockwise">&#8635;</button>
            <button type="button" data-action="remove" data-index="${i}" title="Remove this page">&times;</button>
          </span>
        </figcaption>
      </figure>`,
      )
      .join("");
  }

  // ---- Regions --------------------------------------------------------------------------

  private setupCropDialog(): void {
    const stage = $("pt-crop-stage");
    let start: { x: number; y: number } | null = null;
    const at = (e: PointerEvent) => {
      const r = this.cropImg.getBoundingClientRect();
      return {
        x: Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1),
        y: Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1),
      };
    };
    stage.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest(".pt-crop-suggestion")) return;
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      start = at(e);
      this.setCropRect({ x: start.x, y: start.y, w: 0, h: 0 });
    });
    stage.addEventListener("pointermove", (e) => {
      if (!start) return;
      const p = at(e);
      this.setCropRect({
        x: Math.min(start.x, p.x),
        y: Math.min(start.y, p.y),
        w: Math.abs(p.x - start.x),
        h: Math.abs(p.y - start.y),
      });
    });
    const end = () => {
      if (!start) return;
      start = null;
      // A drawn box keeps every row it touches whole.
      if (this.cropRect && this.cropLayout && normalizeCrop(this.cropRect)) {
        this.setCropRect(snapCrop(this.cropRect, this.cropLayout));
      }
      this.cropName = null;
      this.showCropCuts();
    };
    stage.addEventListener("pointerup", end);
    stage.addEventListener("pointercancel", end);
    this.cropSuggestionsEl.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(".pt-crop-suggestion") as HTMLElement | null;
      const pick = btn && this.currentSuggestions()?.[Number(btn.dataset.index)];
      if (!pick) return;
      this.setCropRect(pick.crop);
      this.cropName = pick.name;
      this.showCropCuts();
    });
    this.cropFind.addEventListener("click", () => this.findCropSections());
    this.cropAddAll.addEventListener("click", () => this.addAllSections());

    this.cropPage.addEventListener("change", () => {
      if (!this.cropTarget) return;
      this.cropTarget.pageId = this.cropPage.value;
      this.showCropPage(null);
    });
    $("pt-crop-apply").addEventListener("click", () => {
      const crop = normalizeCrop(this.cropRect);
      if (!crop) {
        $("pt-crop-help").textContent = "Drag a box around a section first, or choose Use whole photo.";
        return;
      }
      this.applyRegion(crop);
    });
    $("pt-crop-clear").addEventListener("click", () => this.applyRegion(null));
    $("pt-crop-cancel").addEventListener("click", () => this.closeCrop());
    this.cropDialog.addEventListener("close", () => {
      if (this.cropImg.src) URL.revokeObjectURL(this.cropImg.src);
      this.cropImg.removeAttribute("src");
      this.cropTarget = null;
      this.cropLayout = null;
      this.cropPrepared = null;
      this.cropName = null;
    });
  }

  private setCropRect(rect: CropRect | null): void {
    this.cropRect = rect;
    const box = this.cropBox.style;
    if (!rect) {
      box.display = "none";
      return;
    }
    box.display = "block";
    box.left = `${rect.x * 100}%`;
    box.top = `${rect.y * 100}%`;
    box.width = `${rect.w * 100}%`;
    box.height = `${rect.h * 100}%`;
  }

  /**
   * Opens the region dialog for an entry. A new region starts on the page the entry's last
   * region used, or the first page, and the dialog offers every page to choose from.
   */
  private openRegion(entryId: string, regionIndex: number | null): void {
    const entry = this.entries.find((e) => e.id === entryId);
    if (!entry) return;
    if (this.pages.length === 0) {
      this.setStatus("Add a page in step 1 first.", "error");
      return;
    }
    const existing = regionIndex == null ? null : entry.regions[regionIndex];
    const lastPage = entry.regions[entry.regions.length - 1]?.pageId;
    const pageId = existing?.pageId ?? (this.pages.some((p) => p.id === lastPage) ? lastPage! : this.pages[0].id);
    this.cropTarget = { entryId, regionIndex, pageId };

    const field = $("pt-crop-page-field");
    field.hidden = regionIndex != null || this.pages.length < 2;
    this.cropPage.innerHTML = this.pages
      .map((p, i) => `<option value="${p.id}">Page ${i + 1}: ${escapeHtml(p.name)}</option>`)
      .join("");
    this.cropPage.value = pageId;
    this.showCropPage(existing?.crop ?? null);
    if (!this.cropDialog.open) this.cropDialog.showModal();
  }

  /** Shows the target page, rotated and enhanced as it will be sent, so the box lands where meant. */
  private async showCropPage(crop: CropRect | null): Promise<void> {
    const target = this.cropTarget;
    const page = this.pages.find((p) => p.id === target?.pageId);
    if (!target || !page) return;
    const entry = this.entries.find((e) => e.id === target.entryId);
    this.cropHelpText =
      `Drag a box around the part of ${this.pageLabel(page.id).toLowerCase()} that holds ` +
      `"${entry?.name ?? "this part"}": one section, or a few rows. Include its heading if it has one.`;
    this.showCropHelp(this.cropHelpText);
    this.cropLayout = null;
    this.cropSuggestionsEl.innerHTML = "";
    const whole = await prepareImage(page.file, {
      name: page.name,
      rotation: page.rotation,
      enhance: this.enhanceBox.checked,
      maxEdge: 1600,
    });
    if (this.cropTarget !== target) return;
    if (this.cropImg.src) URL.revokeObjectURL(this.cropImg.src);
    this.cropImg.src = whole.previewUrl;
    this.cropPrepared = whole;
    this.setCropRect(crop);
    await this.cropImg.decode().catch(() => undefined);
    if (this.cropTarget !== target) return;
    this.cropLayout = this.layoutOf(this.cropImg);
    this.renderSuggestions();
    this.showCropCuts();
  }

  /** Finds the rows on an image the dialog shows. */
  private layoutOf(img: HTMLImageElement): PageLayout | null {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx || canvas.width === 0) return null;
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return analyzePage(pixels.data, canvas.width, canvas.height);
  }

  private showCropHelp(text: string, warn = false): void {
    this.cropHelp.textContent = text;
    this.cropHelp.classList.toggle("pt-crop-warn", warn);
  }

  /** Warns when writing crosses an edge of the box, since that part would be cut off. */
  private showCropCuts(): void {
    const crop = normalizeCrop(this.cropRect);
    const cuts = crop && this.cropLayout ? edgeInk(crop, this.cropLayout) : [];
    if (cuts.length === 0) {
      this.showCropHelp(this.cropName ? `Section "${this.cropName}". ${this.cropHelpText}` : this.cropHelpText);
      return;
    }
    this.showCropHelp(
      `Writing crosses the ${listEdges(cuts)} of the box, so part of it may be cut off. Drag the box again to take it in.`,
      true,
    );
  }

  /** The key suggestions are kept under: the page as the dialog shows it. */
  private suggestionKey(): string | null {
    const page = this.pages.find((p) => p.id === this.cropTarget?.pageId);
    return page ? `${page.id}:${page.rotation}:${this.enhanceBox.checked}` : null;
  }

  private currentSuggestions(): FittedSection[] | null {
    const key = this.suggestionKey();
    return key ? (this.sectionSuggestions.get(key) ?? null) : null;
  }

  /** Draws the suggested sections over the page, each one a button that picks it. */
  private renderSuggestions(): void {
    const list = this.currentSuggestions();
    this.cropSuggestionsEl.innerHTML = (list ?? [])
      .map(
        (s, i) =>
          `<button type="button" class="pt-crop-suggestion" data-index="${i}" ` +
          `style="left:${s.crop.x * 100}%;top:${s.crop.y * 100}%;width:${s.crop.w * 100}%;height:${s.crop.h * 100}%" ` +
          `title="${escapeHtml(s.name)}${s.cut.length ? ` (writing crosses the ${listEdges(s.cut)})` : ""}">` +
          `<span>${escapeHtml(s.name)}</span></button>`,
      )
      .join("");
    // Adding every section makes new entries, so it's only offered when adding a region.
    this.cropAddAll.hidden = !list?.length || this.cropTarget?.regionIndex != null;
    this.cropFind.textContent = list ? "Find sections again" : "Find sections";
  }

  /** Asks the layout model where the sections are on the page the dialog shows (#116). */
  private async findCropSections(): Promise<void> {
    const target = this.cropTarget;
    const key = this.suggestionKey();
    const prepared = this.cropPrepared;
    const layout = this.cropLayout;
    if (!target || !key || !prepared || !layout) return;
    const apiKey = this.keyInput.value.trim();
    if (!apiKey) {
      this.cropFindMsg.textContent = "Enter your Anthropic API key first. Finding sections uses it.";
      return;
    }
    const { default: Anthropic } = await import(/* webpackChunkName: "anthropic-sdk" */ "@anthropic-ai/sdk");
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
    this.cropFind.disabled = true;
    this.cropFindMsg.textContent = "Reading the page...";
    try {
      const result = await findSections(client, { data: prepared.data, mediaType: prepared.mediaType });
      const fitted = fitSections(result.sections, layout);
      this.sectionSuggestions.set(key, fitted);
      const cost = formatCost(result.costUsd);
      this.cropFindMsg.textContent = fitted.length
        ? `${fitted.length} section(s) found (${cost}). Click one to use it.`
        : `No sections found (${cost}). Drag a box instead.`;
      this.playground.log(`Found ${fitted.length} section(s) on the page with ${result.model} (${cost}).`, "info");
      if (this.cropTarget === target) this.renderSuggestions();
    } catch (e: any) {
      this.cropFindMsg.textContent = this.handleError(e, Anthropic);
    } finally {
      this.cropFind.disabled = false;
    }
  }

  /** Makes one transcription per suggested section, starting with the entry the dialog is for. */
  private addAllSections(): void {
    const target = this.cropTarget;
    const list = this.currentSuggestions();
    if (!target || !list?.length) return;
    const before = this.entries.length;
    this.entries = addSectionEntries(
      this.entries,
      target.entryId,
      target.pageId,
      list.map(({ name, crop }) => ({ name, crop })),
      newId,
    );
    this.closeCrop();
    this.saveEntries();
    this.renderEntries();
    const added = this.entries.length - before;
    this.setStatus(
      `Added ${added} transcription(s) from the page's sections. Check each one's talam and ragam, then transcribe.`,
      "ok",
    );
  }

  private closeCrop(): void {
    if (this.cropDialog.open) this.cropDialog.close();
  }

  private applyRegion(crop: CropRect | null): void {
    const target = this.cropTarget;
    const name = crop ? this.cropName : null;
    this.closeCrop();
    if (!target) return;
    this.entries = this.entries.map((e) => {
      if (e.id !== target.entryId) return e;
      const region = { pageId: target.pageId, crop };
      const regions = e.regions.slice();
      if (target.regionIndex == null) regions.push(region);
      else regions[target.regionIndex] = region;
      return { ...e, regions, name: name && hasDefaultName(e) ? name : e.name };
    });
    this.saveEntries();
    this.renderEntries();
  }

  // ---- Transcription entries -------------------------------------------------------------

  private newEntry(): void {
    this.entries = addEntry(this.entries, newId);
    this.saveEntries();
    this.renderEntries();
    const input = this.entriesEl.querySelector(`li:last-child input[data-field="name"]`) as HTMLInputElement | null;
    input?.focus();
    input?.select();
  }

  private onEntryInput(e: Event): void {
    const input = e.target as HTMLInputElement;
    const field = input.dataset.field;
    const id = input.closest("li")?.dataset.entry;
    if (!id || (field !== "name" && field !== "ragams" && field !== "cycle")) return;
    // Update in place without re-rendering, so the input keeps focus.
    this.entries = this.entries.map((x) => (x.id === id ? { ...x, [field]: input.value } : x));
    this.saveEntries();
  }

  /** The talam and swaras-per-beat selects. */
  private onEntryChange(e: Event): void {
    const select = e.target as HTMLSelectElement;
    const id = select.closest("li")?.dataset.entry;
    if (!id || select.tagName !== "SELECT") return;
    if (select.dataset.field === "talam") {
      if (select.value === "custom") this.customCycle.add(id);
      else this.customCycle.delete(id);
      const cycle = select.value === "custom" ? "" : select.value;
      this.entries = this.entries.map((x) => (x.id === id ? { ...x, cycle } : x));
    } else if (select.dataset.field === "npb") {
      const npb = Number(select.value) || null;
      this.entries = this.entries.map((x) => (x.id === id ? { ...x, notesPerBeat: npb } : x));
    } else {
      return;
    }
    this.saveEntries();
    this.renderEntries();
    if (select.value === "custom") {
      (this.entriesEl.querySelector(`li[data-entry="${id}"] input[data-field="cycle"]`) as HTMLInputElement)?.focus();
    }
  }

  /** The talam select, swaras-per-beat select and ragam field of one entry. */
  private entryFactsHtml(e: Entry): string {
    const custom = this.customCycle.has(e.id) || (e.cycle !== "" && !KNOWN_CYCLES.has(e.cycle));
    const talamValue = custom ? "custom" : e.cycle;
    const talamOptions = [["", "Talam: read from the page"], ...TALAMS, ["custom", "Other..."]]
      .map(([v, label]) => `<option value="${v}" ${v === talamValue ? "selected" : ""}>${escapeHtml(label)}</option>`)
      .join("");
    const npbOptions = [`<option value="" ${e.notesPerBeat ? "" : "selected"}>Swaras per beat: read</option>`]
      .concat(
        SWARAS_PER_BEAT.map(
          (n) => `<option value="${n}" ${n === e.notesPerBeat ? "selected" : ""}>${n} per beat</option>`,
        ),
      )
      .join("");
    return `<div class="pt-entry-facts">
      <input class="pt-input pt-entry-ragam" data-field="ragams" value="${escapeHtml(e.ragams)}" aria-label="Ragam of this part" placeholder="Ragam, e.g. Kedaram">
      <select class="pt-input" data-field="talam" aria-label="Talam of this part">${talamOptions}</select>
      <select class="pt-input" data-field="npb" aria-label="Swaras per beat in this part">${npbOptions}</select>
      ${
        custom
          ? `<input class="pt-input pt-entry-ragam" data-field="cycle" value="${escapeHtml(e.cycle)}" aria-label="Cycle" placeholder='Cycle, e.g. "|4|2|2|"'>`
          : ""
      }
    </div>`;
  }

  private onEntryClick(e: Event): void {
    const btn = (e.target as HTMLElement).closest("button[data-action]") as HTMLButtonElement | null;
    const id = btn?.closest("li")?.dataset.entry;
    if (!btn || !id) return;
    const index = this.entries.findIndex((x) => x.id === id);
    const region = btn.dataset.region == null ? null : Number(btn.dataset.region);
    switch (btn.dataset.action) {
      case "run":
        this.run(id);
        break;
      case "insert":
        this.insertResult(id);
        break;
      case "doubts":
        this.showDoubts(id);
        return;
      case "add-region":
        this.openRegion(id, null);
        break;
      case "edit-region":
        this.openRegion(id, region);
        break;
      case "remove-region":
        this.entries = this.entries.map((x) =>
          x.id === id ? { ...x, regions: x.regions.filter((_, i) => i !== region) } : x,
        );
        break;
      case "up":
        this.entries = moveEntry(this.entries, index, -1);
        break;
      case "down":
        this.entries = moveEntry(this.entries, index, 1);
        break;
      case "delete":
        if (this.entries[index]?.result && !confirm(`Delete "${this.entries[index].name}" and its result?`)) return;
        this.entries = this.entries.filter((x) => x.id !== id);
        break;
      default:
        return;
    }
    this.saveEntries();
    this.renderEntries();
  }

  private renderEntries(): void {
    const pageIds = new Set(this.pages.map((p) => p.id));
    const noKey = this.keyInput.value.trim() === "";
    const busy = this.runningId != null;
    this.cancelBtn.hidden = !busy;
    if (this.entries.length === 0) {
      this.entriesEl.innerHTML = `<li class="pt-muted">No transcriptions yet. Add a page, then press + New transcription.</li>`;
      return;
    }
    this.entriesEl.innerHTML = this.entries
      .map((e, i) => {
        const notReady = whyNotReady(e, pageIds);
        const runBlock = busy
          ? "Another transcription is running"
          : notReady || (noKey ? "Enter your API key in step 3" : "");
        const regions = e.regions
          .map((r, ri) => {
            const page = this.pages.find((p) => p.id === r.pageId);
            return `<span class="pt-region">
              ${page ? `<img src="${page.thumb.previewUrl}" alt="">` : ""}
              ${escapeHtml(this.pageLabel(r.pageId))}${r.crop ? ", cropped" : ", whole"}
              <button type="button" class="pt-icon-btn" data-action="edit-region" data-region="${ri}" title="Change this region" ${page ? "" : "disabled"}>&#9986;</button>
              <button type="button" class="pt-icon-btn" data-action="remove-region" data-region="${ri}" title="Remove this region">&times;</button>
            </span>`;
          })
          .join("");
        const status = this.entryStatus(e);
        return `<li class="pt-entry pt-entry-${e.status}" data-entry="${e.id}">
          <div class="pt-entry-head">
            <input class="pt-input" data-field="name" value="${escapeHtml(e.name)}" aria-label="Name of this part" placeholder="e.g. Pallavi - Kedaram">
            <button type="button" class="pt-icon-btn" data-action="up" title="Earlier" ${i === 0 ? "disabled" : ""}>&uarr;</button>
            <button type="button" class="pt-icon-btn" data-action="down" title="Later" ${i === this.entries.length - 1 ? "disabled" : ""}>&darr;</button>
            <button type="button" class="pt-icon-btn" data-action="delete" title="Delete this transcription">&#128465;</button>
          </div>
          ${this.entryFactsHtml(e)}
          <div class="pt-regions">${regions}
            <button type="button" class="btn btn-sm" data-action="add-region" ${this.pages.length ? "" : 'disabled title="Add a page first"'}>+ Region</button>
          </div>
          <div class="pt-entry-row">
            <button type="button" class="btn btn-sm btn-primary" data-action="run" ${runBlock ? `disabled title="${escapeHtml(runBlock)}"` : ""}>${e.result ? "Re-run" : "Transcribe"}</button>
            ${e.result && !e.inserted ? `<button type="button" class="btn btn-sm" data-action="insert" title="Add this result after the editor's notation">Insert</button>` : ""}
          </div>
          ${status ? `<div class="pt-entry-status ${e.status === "failed" ? "pt-entry-status-failed" : ""}">${escapeHtml(status)}</div>` : ""}
          ${this.doubtsLink(e)}
        </li>`;
      })
      .join("");
    this.renderDoubts();
  }

  /** "3 doubts to check", for an entry with a result; opens the strip on that entry. */
  private doubtsLink(e: Entry): string {
    if (!e.result || e.status === "running") return "";
    const resolved = new Set(e.result.resolved ?? []);
    const open = entryDoubts(e).filter((d) => d.kind === "reading" && !resolved.has(doubtKey(d))).length;
    const text = open === 0 ? "No doubts left" : `${open} doubt${open === 1 ? "" : "s"} to check`;
    return `<button type="button" class="btn btn-sm pt-doubts-link" data-action="doubts">${text}</button>`;
  }

  private entryStatus(e: Entry): string {
    if (e.status === "running") return "Transcribing...";
    if (e.status === "failed") return e.error || "Failed.";
    if (!e.result) return "";
    const cost = `estimated ${formatCost(e.result.costUsd)}`;
    const problems = e.result.problems > 0 ? `${e.result.problems} problem(s) left; ` : "";
    if (!e.inserted)
      return `New result ready (${problems}${cost}). Press Insert to add it after the editor's notation.`;
    return `Done (${problems}${cost}).`;
  }

  /**
   * The song header for inserting `entry`: the title and composer from step 3, and the entry's
   * own ragam and talam. Empty fields leave it to the model's reading of the page.
   */
  private songHeader(entry: Entry): SongHeader {
    return {
      title: this.titleInput.value.trim(),
      composer: this.composerInput.value.trim(),
      ragam: entry.ragams.trim(),
      talam: talamName(entry.cycle),
    };
  }

  /** Appends an entry's last result after the editor's notation. */
  private insertResult(id: string): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry?.result) return;
    this.playground.source = mergeNotation(this.playground.source, entry.result.transcription, this.songHeader(entry));
    this.saveNotation(this.playground.source);
    this.playground.render();
    this.entries = this.entries.map((e) => (e.id === id ? { ...e, inserted: true } : e));
    this.setStatus(`Added "${entry.name}" to the editor.`, "ok");
    if (this.onPhone) {
      this.playground.hidePanel("steps");
      this.playground.showPanel("output");
    }
  }

  // ---- Doubts ---------------------------------------------------------------------------

  private setupDoubts(): void {
    this.doubtsEntrySelect.addEventListener("change", () => {
      this.doubtsEntryId = this.doubtsEntrySelect.value;
      this.selectedDoubt = null;
      this.renderDoubts();
    });
    this.doubtsResolvedBox.addEventListener("change", () => this.renderDoubts());
    this.doubtWholeBox.addEventListener("change", () => this.showDoubtPhoto());
    // On a phone the doubts are a closed tab by now, out of the document, so look inside them.
    const hide = this.doubtsEl.querySelector("#pt-doubts-hide") as HTMLButtonElement;
    hide.addEventListener("click", () => {
      this.doubtsBody.hidden = !this.doubtsBody.hidden;
      hide.textContent = this.doubtsBody.hidden ? "Show" : "Hide";
      hide.setAttribute("aria-expanded", String(!this.doubtsBody.hidden));
    });
    this.doubtsList.addEventListener("click", (e) => this.onDoubtClick(e));
  }

  /** On a phone, opens the Doubts tab behind the output, which stays in front. */
  private openDoubtsTab(): void {
    if (!this.onPhone || this.playground.isPanelVisible("doubts")) return;
    this.playground.showPanel("doubts");
    this.playground.showPanel("output");
  }

  /** Opens the strip on entry `id` and brings it into view. */
  private showDoubts(id: string): void {
    this.doubtsEntryId = id;
    this.selectedDoubt = null;
    this.doubtsBody.hidden = false;
    this.renderDoubts();
    if (this.onPhone) {
      this.playground.hidePanel("steps");
      this.playground.showPanel("doubts");
    } else {
      this.doubtsEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  /** The entry the strip shows: the chosen one, or the first with a result. */
  private doubtsEntry(): Entry | null {
    const withResult = this.entries.filter((e) => e.result);
    return withResult.find((e) => e.id === this.doubtsEntryId) ?? withResult[0] ?? null;
  }

  private renderDoubts(): void {
    const withResult = this.entries.filter((e) => e.result);
    const entry = this.doubtsEntry();
    this.doubtsEl.hidden = !entry;
    if (!entry) {
      this.playground.hidePanel("doubts");
      return;
    }
    this.doubtsEntryId = entry.id;
    this.doubtsEntrySelect.innerHTML = withResult
      .map((e) => `<option value="${e.id}" ${e.id === entry.id ? "selected" : ""}>${escapeHtml(e.name)}</option>`)
      .join("");

    const resolved = new Set(entry.result!.resolved ?? []);
    const doubts = entryDoubts(entry);
    const reading = doubts.filter((d) => d.kind === "reading");
    const filled = doubts.filter((d) => d.kind === "filled");
    const done = reading.filter((d) => resolved.has(doubtKey(d))).length;
    this.doubtsCount.textContent = `${reading.length - done} open, ${done} resolved`;
    const showResolved = this.doubtsResolvedBox.checked;
    const row = (d: Doubt) => {
      const key = doubtKey(d);
      const isResolved = resolved.has(key);
      if (isResolved && !showResolved) return "";
      const alts = d.alternatives
        .map(
          (a) =>
            `<button type="button" class="btn" data-alt="${escapeHtml(a)}" title="Use ${escapeHtml(a)} instead">${escapeHtml(a)}</button>`,
        )
        .join("");
      const action = isResolved
        ? `<button type="button" class="btn" data-reopen title="Mark this doubt open again">Reopen</button>`
        : `<button type="button" class="btn" data-resolve title="The reading is right">OK</button>`;
      return `<li class="pt-doubt ${key === this.selectedDoubt ? "pt-doubt-selected" : ""} ${isResolved ? "pt-doubt-resolved" : ""}" data-key="${escapeHtml(key)}">
        <span class="pt-doubt-where">Line ${d.line}, ${escapeHtml(d.role)} beat ${d.beat}.${d.slot}</span>
        <span class="pt-doubt-read">${escapeHtml(d.read)}</span>${alts}${action}
        <span class="pt-doubt-reason">${escapeHtml(d.reason)}</span>
      </li>`;
    };
    const readingRows = reading.map(row).join("");
    const filledRows = filled.map(row).join("");
    this.doubtsList.innerHTML =
      (readingRows || `<li class="pt-muted">No doubts${done ? " left" : ""} in this transcription.</li>`) +
      (filled.length
        ? `<li><details class="pt-doubts-filled"><summary>Filled in (${filled.length})</summary><ul class="pt-doubts-list">${filledRows}</ul></details></li>`
        : "");
    this.showDoubtPhoto();
  }

  /** The selected doubt of the strip's entry, if any. */
  private currentDoubt(): { entry: Entry; doubt: Doubt } | null {
    const entry = this.doubtsEntry();
    if (!entry || !this.selectedDoubt) return null;
    const doubt = entryDoubts(entry).find((d) => doubtKey(d) === this.selectedDoubt);
    return doubt ? { entry, doubt } : null;
  }

  private onDoubtClick(e: Event): void {
    const target = e.target as HTMLElement;
    const li = target.closest("li.pt-doubt") as HTMLElement | null;
    const entry = this.doubtsEntry();
    if (!li || !entry) return;
    const key = li.dataset.key!;
    const doubt = entryDoubts(entry).find((d) => doubtKey(d) === key);
    if (!doubt) return;
    this.selectedDoubt = key;
    this.doubtsMsg.textContent = "";
    const btn = target.closest("button") as HTMLButtonElement | null;
    if (btn?.dataset.alt != null) {
      this.useAlternative(entry, doubt, btn.dataset.alt);
    } else if (btn?.hasAttribute("data-resolve") || btn?.hasAttribute("data-reopen")) {
      this.entries = setResolved(this.entries, entry.id, key, btn.hasAttribute("data-resolve"));
      this.saveEntries();
      this.renderEntries();
      return;
    } else {
      this.goToDoubt(entry, doubt);
    }
    this.renderDoubts();
  }

  /** Why a doubt can't be found in the editor, or null when it can be looked for. */
  private notInEditor(entry: Entry): string | null {
    return entry.inserted ? null : `"${entry.name}" isn't in the editor yet. Press Insert on it first.`;
  }

  /** Selects the doubt's swara in the editor, which marks it in the preview, and scrolls both to it. */
  private goToDoubt(entry: Entry, doubt: Doubt): void {
    const why = this.notInEditor(entry);
    const place = why ? null : locateDoubt(this.playground.source, doubt);
    if (!place || !place.found) {
      this.doubtsMsg.textContent = why ?? `Can't find it in the editor: ${(place as { reason: string }).reason}.`;
      return;
    }
    const editor = this.playground.editor!;
    editor.scrollToLine(this.playground.source.slice(0, place.start).split("\n").length - 3);
    editor.setSelection(place.start, place.end);
    editor.focus();
    editor.editorElement.dispatchEvent(new Event("select"));
    const mark = document.querySelector("#dockview-container .mark-cursor");
    mark?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /**
   * Puts `alternative` in place of the doubt's slot and marks the doubt resolved. The text goes in
   * through insertText, so the editor's undo takes it back; where a browser won't, the source is
   * replaced instead.
   */
  private useAlternative(entry: Entry, doubt: Doubt, alternative: string): void {
    const why = this.notInEditor(entry);
    const source = this.playground.source;
    const changed = why ? null : applyAlternative(source, doubt, alternative);
    if (!changed || !changed.found) {
      this.doubtsMsg.textContent = why ?? `Can't find it in the editor: ${(changed as { reason: string }).reason}.`;
      return;
    }
    const editor = this.playground.editor!;
    const place = locateDoubt(source, doubt) as { start: number; end: number };
    editor.focus();
    editor.setSelection(place.start, place.end);
    if (!document.execCommand("insertText", false, alternative)) {
      this.playground.source = changed.source;
      this.saveNotation(changed.source);
      this.playground.render();
    }
    editor.setSelection(changed.start, changed.end);
    this.entries = setResolved(this.entries, entry.id, doubtKey(doubt), true);
    this.saveEntries();
    this.renderEntries();
    this.setStatus(`Line ${doubt.line}, ${doubt.role} beat ${doubt.beat}.${doubt.slot} is now ${alternative}.`, "ok");
  }

  /** Shows the selected doubt's part of its region, with the beat's box drawn on it. */
  private async showDoubtPhoto(): Promise<void> {
    const current = this.currentDoubt();
    const region = current?.entry.regions[current.doubt.image - 1];
    const page = region && this.pages.find((p) => p.id === region.pageId);
    if (!current || !region || !page) {
      this.doubtPhoto.hidden = true;
      this.doubtPhotoMsg.textContent = !current
        ? "Pick a doubt to see where it is in the photo."
        : "This doubt's page or region is gone.";
      return;
    }
    const { entry, doubt } = current;
    const cacheKey = `${entry.id}#${doubt.image}#${JSON.stringify(region.crop)}#${page.rotation}`;
    let prepared = this.regionPreviews.get(cacheKey);
    if (!prepared) {
      prepared = this.regionImage(page, region.crop);
      this.regionPreviews.set(cacheKey, prepared);
    }
    const image = await prepared;
    if (this.selectedDoubt !== doubtKey(doubt)) return;
    const box = doubt.box;
    const view = this.doubtWholeBox.checked ? viewAround(null) : viewAround(box);
    if (this.doubtImg.src !== image.previewUrl) {
      this.doubtImg.src = image.previewUrl;
      await this.doubtImg.decode().catch(() => undefined);
    }
    const ratio = (view.w * this.doubtImg.naturalWidth) / (view.h * this.doubtImg.naturalHeight || 1);
    this.doubtPhoto.style.width = `min(100%, ${Math.round(170 * ratio)}px)`;
    this.doubtPhoto.style.aspectRatio = String(ratio);
    this.doubtImg.style.width = `${100 / view.w}%`;
    this.doubtImg.style.left = `${(-view.x / view.w) * 100}%`;
    this.doubtImg.style.top = `${(-view.y / view.h) * 100}%`;
    this.doubtBox.hidden = !box;
    if (box) {
      const b = boxInView(box, view);
      Object.assign(this.doubtBox.style, {
        left: `${b.x * 100}%`,
        top: `${b.y * 100}%`,
        width: `${b.w * 100}%`,
        height: `${b.h * 100}%`,
      });
    }
    this.doubtPhoto.hidden = false;
    this.doubtPhotoMsg.textContent = box ? "" : "The model gave no box for this one; this is the whole region.";
  }

  // ---- Transcription --------------------------------------------------------------------

  private setStatus(message: string, level: "info" | "error" | "ok" = "info"): void {
    this.statusEl.textContent = message;
    this.statusEl.className = `pt-status pt-status-${level}`;
  }

  private setEntry(id: string, change: Partial<Entry>): void {
    this.entries = this.entries.map((e) => (e.id === id ? { ...e, ...change } : e));
    this.saveEntries();
    this.renderEntries();
  }

  private async run(id: string): Promise<void> {
    const apiKey = this.keyInput.value.trim();
    const entry = this.entries.find((e) => e.id === id);
    if (!apiKey || !entry || this.runningId) return;
    if (whyNotReady(entry, new Set(this.pages.map((p) => p.id)))) return;
    if (entry.cycle.trim() && !parseCycle(entry.cycle.trim())) {
      this.setStatus(`"${entry.name}": write the cycle as beats per anga, e.g. "|4|2|2|".`, "error");
      return;
    }

    // Load the SDK only when someone actually transcribes, to keep the page light.
    const { default: Anthropic } = await import(/* webpackChunkName: "anthropic-sdk" */ "@anthropic-ai/sdk");
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

    this.runningId = id;
    this.abort = new AbortController();
    this.setEntry(id, { status: "running", error: undefined });
    this.reportEl.innerHTML = "";
    this.rawEl.textContent = "";
    this.rawDetails.open = true;
    this.playground.log(
      `Transcribing "${entry.name}" (${entry.regions.length} region(s)) with ${this.modelSelect.value}`,
      "info",
    );
    const thinking = new ThinkingLog((line) => this.playground.log(`Thinking: ${line}`, "info"));
    const existing = this.playground.source;
    const append = !isBlankNotation(existing);
    const prepared: PreparedImage[] = [];

    try {
      this.setStatus(`Preparing ${entry.regions.length} region(s)...`);
      for (const r of entry.regions) {
        prepared.push(
          await this.regionImage(
            this.pages.find((p) => p.id === r.pageId)!,
            r.crop,
          ),
        );
      }
      const result = await transcribe(client, {
        images: prepared.map((p) => ({ data: p.data, mediaType: p.mediaType })),
        hints: this.hintsInput.value,
        model: this.modelSelect.value || DEFAULT_MODEL,
        effort: this.carefulBox.checked ? "xhigh" : "high",
        known: entryFacts(this.notebookFacts(), entry),
        snippet: { only: onlyPart(entry), context: append ? existing : undefined },
        signal: this.abort.signal,
        onStatus: (m) => {
          this.setStatus(m);
          this.playground.log(m, "info");
        },
        onAttemptStart: (attempt) => {
          if (attempt > 0) this.rawEl.textContent += `\n\n----- correction round ${attempt} -----\n\n`;
        },
        onText: (delta) => {
          thinking.flush();
          this.rawEl.textContent += delta;
          this.rawEl.scrollTop = this.rawEl.scrollHeight;
        },
        onThinking: (delta) => thinking.add(delta),
        onProgress: (p) => this.showProgress(p, thinking),
      });
      thinking.flush();

      const current = this.entries.find((e) => e.id === id) ?? entry;
      const insertNow = autoInserts(current);
      this.setEntry(id, {
        status: "done",
        inserted: false,
        result: {
          transcription: result.transcription,
          notation: result.notation,
          costUsd: result.costUsd,
          problems: result.report.errors.length + result.check.errors.length,
        },
      });
      if (insertNow) this.insertResult(id);
      this.openDoubtsTab();
      this.doubtsEntryId = id;
      this.selectedDoubt = null;
      this.rawDetails.open = false;
      this.showReport(result);
      const u = result.usage;
      const inputTotal = u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens;
      this.playground.log(
        `Done in ${result.attempts.length} round(s) on ${result.model}: ` +
          `${inputTotal.toLocaleString()} input tokens (${u.cacheReadTokens.toLocaleString()} from cache), ` +
          `${u.outputTokens.toLocaleString()} output tokens, estimated cost ${formatCost(result.costUsd)}.`,
        "info",
      );
      const gridErrors = result.report.errors.length;
      if (!insertNow) {
        this.setStatus(`New result for "${entry.name}". Press Insert on it to add it to the editor.`, "ok");
      } else if (result.check.errors.length > 0 || gridErrors > 0) {
        this.setStatus(
          "Transcribed, but some lines still do not add up. See below and fix them in the editor.",
          "error",
        );
      } else if (result.report.checks.length > 0 || result.report.doubts.length > 0) {
        this.setStatus("Transcribed. Check the marked spots against the photo; see below.", "ok");
      } else {
        this.setStatus(`Transcribed ${result.check.lineCount} line(s). Proofread it against the photo.`, "ok");
      }
    } catch (e: any) {
      const msg = this.handleError(e, Anthropic);
      this.setEntry(id, { status: "failed", error: msg });
    } finally {
      for (const p of prepared) URL.revokeObjectURL(p.previewUrl);
      this.runningId = null;
      this.abort = null;
      this.saveEntries();
      this.renderEntries();
    }
  }

  private lastProgressAt = 0;

  /** Token counts in the console at the start and end of each request; a running estimate in the status line. */
  private showProgress(p: StreamProgress, thinking: ThinkingLog): void {
    const round = p.attempt === 0 ? "" : ` (correction round ${p.attempt})`;
    if (p.kind === "started") {
      this.playground.log(
        `Request${round}: ${p.inputTokens.toLocaleString()} input tokens, ${p.cacheReadTokens.toLocaleString()} from cache.`,
        "info",
      );
    } else if (p.kind === "finished") {
      thinking.flush();
      this.playground.log(
        `Reply${round}: ${p.outputTokens.toLocaleString()} output tokens (thinking included), ` +
          `estimated cost ${formatCost(p.costUsd)}, stop: ${p.stopReason}.`,
        "info",
      );
    } else {
      const now = Date.now();
      if (now - this.lastProgressAt < 250) return;
      this.lastProgressAt = now;
      const what = p.phase === "thinking" ? "Thinking" : "Writing the grid";
      this.setStatus(`${what}${round}... about ${p.estimatedOutputTokens.toLocaleString()} tokens so far`);
    }
  }

  /** Facts that hold across the notebook. Each entry adds its own ragam, talam and speed. */
  private notebookFacts(): KnownFacts {
    return { letterCase: (this.caseSelect.value || undefined) as KnownFacts["letterCase"] };
  }

  /** Shows a failed run's reason in the status line and the console, and returns it. */
  private handleError(e: any, Anthropic: any): string {
    let msg: string;
    if (e instanceof Anthropic.APIUserAbortError) msg = "Cancelled.";
    else if (e instanceof Anthropic.AuthenticationError) msg = "The API key was rejected. Check it and try again.";
    else if (e instanceof Anthropic.PermissionDeniedError)
      msg = "This API key does not have access to that model. Try the other model, or check your account.";
    else if (e instanceof Anthropic.RateLimitError) msg = "Rate limited by the API. Wait a moment and try again.";
    else if (e instanceof Anthropic.BadRequestError) msg = `The API rejected the request: ${e.message}`;
    else if (e instanceof Anthropic.APIConnectionError)
      msg = "Could not reach api.anthropic.com. Check your connection (or an ad blocker).";
    else if (e instanceof Anthropic.APIError) msg = `API error ${e.status ?? ""}: ${e.message}`;
    else if (e instanceof TranscriptionRefusedError) msg = e.message;
    else msg = e?.message || String(e);
    this.setStatus(msg, "error");
    this.playground.log(msg, "error");
    return msg;
  }

  private showReport(result: TranscribeResult): void {
    const list = (items: string[]) => `<ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`;
    const { report, transcription, check } = result;
    const parts: string[] = [];
    const problems = [...report.errors, ...check.errors];
    if (problems.length > 0) {
      parts.push(`<h4>Still wrong</h4>${list(problems)}`);
    }
    if (transcription.timing) {
      parts.push(`<h4>Timing</h4><p class="pt-notes">${escapeHtml(transcription.timing)}</p>`);
    }
    const reading = report.doubts.filter((d) => d.kind === "reading").length;
    if (reading > 0) {
      parts.push(
        `<h4>Doubts</h4><p>${reading} slot(s) could be read another way. They are listed above the editor; ` +
          `pick one to see it in the photo.</p>`,
      );
    }
    if (report.checks.length > 0) {
      parts.push(`<h4>Check against the photo</h4>${list(report.checks)}`);
    }
    if (report.inferredSlots > 0) {
      parts.push(
        `<h4>Filled in</h4><p>${report.inferredSlots} unit(s) were not written on the page and were placed from ` +
          `spacing and alignment.</p>`,
      );
    }
    if (transcription.notes?.length) {
      parts.push(`<h4>Notes from the model</h4>${list(transcription.notes)}`);
    }
    if (result.attempts.length > 1) {
      parts.push(
        `<p class="pt-muted">Took ${result.attempts.length} rounds: lines that did not add up were sent back for correction.</p>`,
      );
    }
    parts.push(
      `<p class="pt-muted">Estimated cost: ${escapeHtml(formatCost(result.costUsd))}. ` +
        `Your Anthropic Console has the actual bill.</p>`,
    );
    this.reportEl.innerHTML = parts.join("");
  }

  // ---- Keeping work across reloads -----------------------------------------------------

  private queueSave(write: (store: PhotoStore) => Promise<void>): void {
    this.saving = this.saving
      .then(async () => {
        const store = await this.storeReady;
        if (store) await write(store);
      })
      .catch((e: any) => this.playground.log(`Could not save to this browser: ${e?.message || e}`, "warning"));
  }

  /** Saves the page list. The store then drops any uploaded file no page uses. */
  private savePages(): void {
    if (this.restoring) return;
    const pages: StoredPage[] = this.pages.map((p) => ({
      id: p.id,
      fileId: p.fileId,
      page: p.page,
      name: p.name,
      rotation: p.rotation,
    }));
    this.queueSave((store) => store.savePages(pages));
  }

  private saveEntries(): void {
    if (this.restoring) return;
    const entries = this.entries;
    this.queueSave((store) => store.saveEntries(entries));
  }

  private saveNotation(source: string): void {
    if (this.restoring) return;
    const text = isBlankNotation(source) ? "" : source;
    this.queueSave((store) => store.saveNotation(text));
  }

  /**
   * Brings back the last visit's notation, pages and transcriptions. A PDF comes back as its
   * stored bytes and is rendered again, once, however many of its pages are in the list.
   *
   * A store from before transcription entries holds a photo list instead. That list becomes
   * pages and one entry here, and the next save replaces it.
   */
  private async restore(): Promise<void> {
    let failed = false;
    try {
      const store = await this.storeReady;
      if (!store) return;
      const notation = await store.notation();
      if (notation && !isBlankNotation(notation)) {
        this.playground.source = notation;
        this.playground.render();
        const header = readHeader(notation);
        if (!this.titleInput.value) this.titleInput.value = header.title ?? "";
        if (!this.composerInput.value) this.composerInput.value = header.composer ?? "";
      }
      let saved = await store.pages();
      let entries = await store.entries();
      if (saved === null) {
        const legacy = fromLegacyPhotos(await store.photos(), newId);
        saved = legacy.pages;
        entries = legacy.entries;
      }
      // A run cannot survive a reload.
      entries = entries
        .map(normalizeEntry)
        .map((e) => (e.status === "running" ? { ...e, status: e.result ? "done" : "draft", error: undefined } : e));
      if (saved.length > 0) this.setStatus(`Restoring ${saved.length} page(s) from your last visit...`);
      const files = new Map((await store.files()).map((f) => [f.id, f]));
      const rendered = new Map<string, File[]>();
      const restored: PageItem[] = [];
      for (const s of saved) {
        const stored = files.get(s.fileId);
        if (!stored) continue;
        const source = new File([stored.bytes], stored.name, { type: stored.type });
        let image: File | undefined = source;
        if (s.page != null) {
          if (!rendered.has(stored.id)) {
            rendered.set(
              stored.id,
              await pdfToImages(source, {
                onPage: (n, count) => this.setStatus(`Rendering ${stored.name}: page ${n} of ${count}...`),
              }),
            );
          }
          image = rendered.get(stored.id)![s.page - 1];
        }
        if (!image) continue;
        const item: PageItem = { ...s, file: image, thumb: null as any };
        item.thumb = await this.thumbFor(item);
        restored.push(item);
      }
      // Pages and entries added while this ran go after the restored ones.
      this.pages = [...restored, ...this.pages];
      this.entries = [...entries, ...this.entries];
      this.renderThumbs();
      this.renderEntries();
      if (restored.length > 0 || entries.length > 0) {
        this.setStatus(
          `Restored ${restored.length} page(s) and ${entries.length} transcription(s) from your last visit.`,
        );
      }
    } catch (e: any) {
      // Saving now would replace the stored lists with partial ones and delete their files.
      // Leave the store alone for this visit, so a reload can try again.
      this.storeReady = Promise.resolve(null);
      this.setStatus(
        `Could not restore your last visit (${e?.message || e}). Reload to try again; changes here won't be saved.`,
        "error",
      );
      failed = true;
    } finally {
      this.restoring = false;
      if (!failed) {
        this.savePages();
        this.saveEntries();
      }
      // A first visit on a phone starts at step 1.
      if (this.onPhone && this.pages.length === 0) this.playground.showPanel("steps");
      if (this.entries.some((e) => e.result)) this.openDoubtsTab();
    }
  }

  /** Removes every page and transcription from the page and from this browser. The editor keeps its notation. */
  private forgetFiles(): void {
    const any = this.pages.length > 0 || this.entries.length > 0;
    if (any && !confirm("Remove all pages and transcriptions from this page and from this browser?")) return;
    for (const p of this.pages) URL.revokeObjectURL(p.thumb.previewUrl);
    this.pages = [];
    this.entries = [];
    this.renderThumbs();
    this.renderEntries();
    this.queueSave((store) => store.forgetFiles());
    this.setStatus("Pages and transcriptions removed from this browser. The editor keeps its notation.");
  }

  // ---- Output ---------------------------------------------------------------------------

  /** Empties the editor, so the next transcription starts a new song. */
  private clearEditor(): void {
    if (!isBlankNotation(this.playground.source) && !confirm("Clear the editor? Copy or download first to keep it.")) {
      return;
    }
    this.playground.source = PLACEHOLDER_SOURCE;
    this.playground.render();
    this.saveNotation("");
    this.reportEl.innerHTML = "";
    this.setStatus("Editor cleared. The next transcription starts a new song.");
  }

  private async copySource(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.playground.source);
      this.setStatus("Copied the notation to the clipboard.", "ok");
    } catch {
      this.setStatus("Could not copy; select the text in the editor instead.", "error");
    }
  }

  private downloadSource(): void {
    const source = this.playground.source;
    const title = /^title:\s*(.+)$/m.exec(source)?.[1]?.replace(/["']/g, "").trim();
    const fileName = (title || "transcription").replace(/[^\w\- ]+/g, "").replace(/\s+/g, "") + ".sng";
    const url = URL.createObjectURL(new Blob([source], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/**
 * Collects streamed thinking and logs it a paragraph at a time, so the console gets
 * readable lines instead of one entry per token.
 */
class ThinkingLog {
  private buffer = "";

  constructor(private readonly emit: (line: string) => void) {}

  add(delta: string): void {
    this.buffer += delta;
    const parts = this.buffer.split(/\n\s*\n/);
    this.buffer = parts.pop() || "";
    parts.forEach((p) => this.emitParagraph(p));
  }

  flush(): void {
    this.emitParagraph(this.buffer);
    this.buffer = "";
  }

  private emitParagraph(text: string): void {
    const line = text.replace(/\s+/g, " ").trim();
    if (line) this.emit(line);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  if (document.getElementById("photo-transcribe-container")) {
    (window as any).photoTranscribePlayground = new PhotoTranscribePlayground();
  }
});
