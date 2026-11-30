#!/usr/bin/env node
/**
 * exercise-86.mjs - Runs the #86 mission exercise in a headless browser.
 *
 * Mission #86 transcribes a handwritten varnam notebook from photos
 * (https://github.com/panyam/notations/issues/86). Each check prints one line: PASS or FAIL.
 * Screenshots go to out/exercise-86/.
 *
 *   pnpm run exercise:86 --pdf ~/projects/notations/NavaRagamalikaVarnam.pdf   # steps 1, 2, 4: about $0.20
 *   pnpm run exercise:86 --pdf <notebook> --all     # step 3 too, every section: about $1
 *   pnpm run exercise:86 --mock                     # every step against a mocked API: free
 *   pnpm run exercise:86 --phone                    # the phone run from #119, mocked: free
 *   ... --base http://localhost:8085/notations/ to run against `make run` instead of the live site
 *
 * The desktop run (#117) follows the mission's exercise at 1280x800:
 *   1. Add the notebook's pages.
 *   2. Fill in the song, then transcribe the first section. "Find sections" (#116) marks the
 *      page's sections, and a box dragged through the rows first checks that it snaps to whole
 *      rows. Needs ANTHROPIC_API_KEY and --pdf, unless --mock.
 *   3. With --all: "Add every section" on each page, then transcribe each one in order.
 *   4. Open the result in the side-by-side playground through a share link, and check that it
 *      renders with no parse errors and no line past the panel.
 *   5. Adding the proofread .sng to notation_demos stays a manual step.
 * Each transcribed section prints its time, estimated cost, doubts, filled-in units and lines
 * to check.
 *
 * The phone run uses a 390x844 touch screen. It adds a page and drags a region with touch
 * events. It transcribes against a mocked api.anthropic.com, so it needs no API key and costs
 * nothing. It then checks that the result shows in the Output tab with no sideways scroll. Without
 * --pdf it makes a small PNG page of its own.
 *
 * The exit code is 1 when a check fails, or 0 when none does.
 * Needs Chromium for Playwright once: pnpm exec playwright install chromium
 */
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { join } from "node:path";
import { parseArgs } from "node:util";

const LIVE = "https://panyam.github.io/notations/";
const OUT = "out/exercise-86";

const { values: args } = parseArgs({
  options: {
    base: { type: "string", default: LIVE },
    pdf: { type: "string" },
    phone: { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    mock: { type: "boolean", default: false },
    headed: { type: "boolean", default: false },
  },
});
const base = args.base.endsWith("/") ? args.base : args.base + "/";

const results = [];
function report(step, status, what) {
  results.push({ step, status });
  console.log(`${status.padEnd(5)} ${step}: ${what}`);
}

/** A made-up two-line Adi tala grid, with one doubt, in the shape TRANSCRIPTION_SCHEMA asks for. */
function cannedGrid() {
  const line = (sw, doubts = []) => ({
    label: "",
    partial: false,
    roles: [{ role: "Sw", beats: sw }],
    uncertain: "",
    doubts,
  });
  return {
    metadata: [{ key: "ragam", value: "Mayamalavagowla" }],
    cycle: "|4|2|2|",
    timing: "Adi tala, four swaras per beat.",
    sections: [
      {
        heading: "Pallavi",
        text: "",
        cycle: "",
        beatDuration: 4,
        lines: [
          line(
            ["S R G M", "P D N S.", "S. N D P", "M G R S", "S R G M", "P , P ,", "M G R S", "S , , ,"],
            [
              {
                role: "Sw",
                beat: 6,
                slot: 1,
                read: "P",
                alternatives: ["M"],
                reason: "faint stroke",
                image: 1,
                box: { x: 0.3, y: 0.2, w: 0.1, h: 0.05 },
              },
            ],
          ),
          line(["G M P D", "N S. N D", "P M G R", "S , , ,", "R G M P", "D N S. ,", "S. N D P", "M G R S"]),
        ],
      },
    ],
    notes: [],
  };
}

/** The streamed reply the Anthropic SDK reads, as server-sent events. */
function cannedStream() {
  const text = JSON.stringify(cannedGrid());
  const events = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_mock",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 1 },
        },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 400 } },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** The layout model's reply for the page `makePage` draws: one section around both lines. */
function cannedLayout() {
  const sections = [{ name: "Pallavi", top: 0.02, bottom: 0.3, left: 0.02, right: 0.98 }];
  return {
    id: "msg_layout",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: JSON.stringify({ sections }) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 2500, output_tokens: 200 },
  };
}

/** Answers api.anthropic.com from canned replies: a stream for a transcription, JSON for sections. */
async function mockApi(context) {
  await context.route("**/v1/messages**", (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    return body.stream
      ? route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: cannedStream() })
      : route.fulfill({
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(cannedLayout()),
        });
  });
}

async function launch() {
  try {
    return await chromium.launch({ headless: !args.headed });
  } catch (e) {
    console.error(String(e.message).split("\n")[0]);
    console.error("Install the browser once with: pnpm exec playwright install chromium");
    process.exit(100);
  }
}

/** A PNG of a few lines of notation, for a run without --pdf. */
async function makePage(browser) {
  const path = join(OUT, "page.png");
  const page = await browser.newPage({ viewport: { width: 800, height: 1000 } });
  await page.setContent(
    '<body style="font: 28px serif; padding: 40px; background: #fff">' +
      "<p>Pallavi</p><p>S R G M | P D N S | S N D P | M G R S</p><p>G M P D | N S N D | P M G R | S , , ,</p></body>",
  );
  await page.screenshot({ path });
  await page.close();
  return path;
}

/** Drags from one point to another as a finger would, through Chrome's touch events. */
async function touchDrag(context, page, from, to) {
  const cdp = await context.newCDPSession(page);
  const touch = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
  await touch("touchStart", from);
  for (let i = 1; i <= 8; i++) {
    await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
  }
  await touch("touchEnd", null);
}

const visible = (page, selector) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    return !!el && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().height > 0;
  }, selector);

/** The transcriber on a phone (#119): add a page, pick a region by touch, transcribe, proofread. */
async function phone(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await mockApi(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const problems = [];
  let after = null;
  try {
    after = await phoneSteps(context, page, problems);
  } catch (e) {
    // A control the page doesn't have yet stops the run; say where, and keep the screenshot.
    problems.push(`stopped: ${String(e.message).split("\n")[0]}`);
    await page.screenshot({ path: join(OUT, "phone-stopped.png") });
  }
  await context.close();

  return problems.length
    ? { status: "FAIL", what: `${problems.join("; ")} (#119)` }
    : {
        status: "PASS",
        what: `a touch region transcribes to ${after.lines} lines inside 390 px, with the output in front and a Doubts tab`,
      };
}

async function phoneSteps(context, page, problems) {
  await page.goto(base + "demos/playgrounds/photo-transcribe/", { waitUntil: "networkidle" });
  await page.waitForTimeout(1000);
  if (!(await visible(page, ".dock-drawer-left"))) problems.push("a first visit doesn't open the steps drawer");
  await page.screenshot({ path: join(OUT, "phone-1-steps.png") });

  const file = args.pdf && existsSync(args.pdf) ? args.pdf : await makePage(context.browser());
  await page.locator("#pt-file").setInputFiles(file);
  await page.waitForFunction(() => document.querySelectorAll(".pt-thumb").length > 0, null, { timeout: 30000 });
  await page.locator("#pt-api-key").fill("sk-ant-mock");
  await page.locator("#pt-add-entry").click();
  await page.locator('[data-action="add-region"]').first().click();
  const img = page.locator("#pt-crop-img");
  await img.waitFor();
  await page.waitForFunction(() => document.querySelector("#pt-crop-img")?.naturalWidth > 0);
  const box = await img.boundingBox();
  await touchDrag(
    context,
    page,
    { x: box.x + box.width * 0.1, y: box.y + box.height * 0.1 },
    { x: box.x + box.width * 0.8, y: box.y + box.height * 0.4 },
  );
  await page.screenshot({ path: join(OUT, "phone-2-region.png") });
  const dragged = await page.evaluate(() => {
    const b = document.querySelector("#pt-crop-box")?.getBoundingClientRect();
    return !!b && b.width > 20 && b.height > 20;
  });
  if (!dragged) problems.push("a touch drag on the page draws no region");
  await page.locator("#pt-crop-apply").click();
  if ((await page.locator('[data-action="edit-region"]').count()) === 0) problems.push("the region wasn't added");

  await page.locator('[data-action="run"]').first().click();
  await page
    .waitForFunction(() => document.querySelectorAll("#dockview-container svg.lineRootSVG").length > 0, null, {
      timeout: 30000,
    })
    .catch(() => problems.push("the result never rendered"));
  await page.waitForTimeout(1000);
  const after = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const lines = [...document.querySelectorAll("#dockview-container svg.lineRootSVG")];
    const tabs = [...document.querySelectorAll(".dv-tab")];
    return {
      lines: lines.length,
      wider: lines.filter((s) => s.getBoundingClientRect().right > width + 1).length,
      sideways: document.documentElement.scrollWidth > width + 1,
      pageWidth: document.documentElement.scrollWidth,
      tabs: tabs.map((t) => t.textContent.trim()),
      front: tabs.find((t) => t.classList.contains("dv-active-tab"))?.textContent.trim(),
    };
  });
  await page.screenshot({ path: join(OUT, "phone-3-output.png") });
  if (await visible(page, ".dock-drawer-left")) problems.push("the steps drawer stays open after the result");
  if (after.front !== "Notation Output") problems.push(`${after.front ?? "no tab"} is in front, not the output`);
  if (!after.tabs.includes("Doubts")) problems.push("no Doubts tab after a result with a doubt");
  if (after.wider) problems.push(`${after.wider} of ${after.lines} lines run past the screen`);
  if (after.sideways) problems.push(`the page is ${after.pageWidth} px wide, so it scrolls sideways`);

  await page.locator(".dv-tab", { hasText: "Doubts" }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, "phone-4-doubts.png") });
  await page.locator(".pt-more > summary").click();
  if (!(await page.locator("#pt-print").isVisible())) problems.push("More doesn't show Print / PDF");
  await page.screenshot({ path: join(OUT, "phone-5-more.png") });
  return after;
}

const TRANSCRIBE_TIMEOUT = 7 * 60 * 1000;

/** The mission's exercise on a desktop (#117). Returns one result per step. */
async function desktop(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (args.mock) await mockApi(context);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text().slice(0, 200)));
  const steps = [];
  const step = (name, status, what) => {
    steps.push({ name, status });
    report(name, status, what);
  };
  try {
    await desktopSteps(context, page, step);
  } catch (e) {
    step("stopped", "FAIL", String(e.message).split("\n")[0]);
    await page.screenshot({ path: join(OUT, "desktop-stopped.png") });
  }
  if (consoleErrors.length) console.log(`      console errors: ${consoleErrors.slice(0, 5).join(" | ")}`);
  await context.close();
  return steps;
}

async function desktopSteps(context, page, step) {
  // Step 1: the notebook's pages.
  await page.goto(base + "demos/playgrounds/photo-transcribe/", { waitUntil: "networkidle" });
  const file = args.pdf ? args.pdf : await makePage(context.browser());
  await page.locator("#pt-file").setInputFiles(file);
  const want = args.pdf ? 2 : 1;
  await page.waitForFunction((n) => document.querySelectorAll(".pt-thumb").length >= n, want, { timeout: 60000 });
  const pages = await page.locator(".pt-thumb").count();
  step("1 pages", pages >= want ? "PASS" : "FAIL", `${pages} page(s) added`);
  await page.screenshot({ path: join(OUT, "desktop-1-pages.png") });

  // Step 2: the song, then the first section, picked from "Find sections".
  await page.locator("#pt-api-key").fill(args.mock ? "sk-ant-mock" : process.env.ANTHROPIC_API_KEY);
  if (args.pdf) {
    await page.locator("#pt-song-title").fill("Valachi Vachi");
    await page.locator("#pt-song-composer").fill("Patnam Subramanya Iyer");
    await page.locator("#pt-case").selectOption("swarasthana");
  }
  if ((await page.locator("#pt-entries li").count()) === 0) await page.locator("#pt-add-entry").click();
  const first = page.locator("#pt-entries li").first();
  await first.locator('select[data-field="talam"]').selectOption("|4|2|2|");
  await page.locator("#pt-entries li").first().locator('select[data-field="npb"]').selectOption("4");
  await page.locator("#pt-entries li").first().locator('[data-action="add-region"]').click();
  await openedPage(page);

  const snap = await dragThroughRows(page);
  step("2 snap", snap.ok ? "PASS" : "FAIL", snap.what);

  const found = await findSectionsInDialog(page);
  if (!found.count) {
    step("2 sections", "FAIL", found.what);
    return;
  }
  step("2 sections", "PASS", found.what);
  await page.screenshot({ path: join(OUT, "desktop-2-sections.png") });
  await page.locator(".pt-crop-suggestion").first().click();
  await page.locator("#pt-crop-apply").click();
  const entryName = await page.locator('#pt-entries li >> input[data-field="name"]').first().inputValue();
  const ran = await transcribeEntry(page, 0);
  step("2 transcribe", ran.ok ? "PASS" : "FAIL", `"${entryName}": ${ran.what}`);
  await page.screenshot({ path: join(OUT, "desktop-2-result.png") });

  // Step 3: every section on every page.
  if (args.all && args.pdf) {
    let added = 0;
    for (let p = 0; p < pages; p++) {
      const before = await page.locator("#pt-entries li").count();
      await page.locator("#pt-add-entry").click();
      await page.locator("#pt-entries li").last().locator('[data-action="add-region"]').click();
      await openedPage(page);
      if (p > 0) {
        await page.locator("#pt-crop-page").selectOption({ index: p });
        await openedPage(page);
      }
      if ((await page.locator(".pt-crop-suggestion").count()) === 0) await findSectionsInDialog(page);
      await page.locator("#pt-crop-add-all").click();
      added += (await page.locator("#pt-entries li").count()) - before;
    }
    // A page whose sections were all used already leaves its new entry empty; drop it.
    const empty = page.locator("#pt-entries li", { hasNot: page.locator('[data-action="edit-region"]') });
    while ((await empty.count()) > 0) {
      added--;
      await empty.first().locator('[data-action="delete"]').click();
    }
    const total = await page.locator("#pt-entries li").count();
    let failed = 0;
    for (let i = 1; i < total; i++) {
      const r = await transcribeEntry(page, i);
      if (!r.ok) failed++;
    }
    step(
      "3 all sections",
      failed ? "FAIL" : "PASS",
      `${added} section(s) added; ${total - 1 - failed} of ${total - 1} transcribed`,
    );
    await page.screenshot({ path: join(OUT, "desktop-3-all.png") });
  } else {
    report(
      "3 all sections",
      "SKIP",
      args.pdf ? "run with --all to transcribe every section (about $1)" : "needs --pdf",
    );
  }

  // Step 4: the result in the side-by-side playground.
  const download = page.waitForEvent("download");
  await page.locator("#pt-download").click();
  const source = readFileSync(await (await download).path(), "utf8");
  const payload = Buffer.concat([Buffer.from([1]), deflateRawSync(Buffer.from(source, "utf8"))]).toString("base64url");
  const p4 = await context.newPage();
  await p4.goto(base + "demos/playgrounds/side-by-side/#s=" + payload, { waitUntil: "networkidle" });
  await p4
    .waitForFunction(() => document.querySelectorAll("svg.lineRootSVG").length > 0, null, { timeout: 30000 })
    .catch(() => {});
  await p4.waitForTimeout(1500);
  const shown = await p4.evaluate(() => {
    const lines = [...document.querySelectorAll("svg.lineRootSVG")];
    const panel = lines[0]?.closest(".dv-content-container");
    const right = panel ? panel.getBoundingClientRect().right : document.documentElement.clientWidth;
    const log = [...document.querySelectorAll("[class*=console]")].map((e) => e.textContent).join(" ");
    return {
      lines: lines.length,
      wider: lines.filter((s) => s.getBoundingClientRect().right > right + 1).length,
      errors: /error/i.test(log),
    };
  });
  await p4.screenshot({ path: join(OUT, "desktop-4-playground.png") });
  const ok4 = shown.lines > 0 && !shown.wider && !shown.errors;
  step(
    "4 playground",
    ok4 ? "PASS" : "FAIL",
    `${shown.lines} line(s), ${shown.errors ? "parse errors in the console" : "no parse errors"}, ` +
      `${shown.wider} past the panel`,
  );
  report("5 library", "SKIP", "manual: add the proofread .sng to notation_demos, then pnpm run library --bump");
}

/** Waits for the region dialog to show its page and find the page's rows. */
async function openedPage(page) {
  await page.waitForFunction(() => document.querySelector("#pt-crop-img")?.naturalWidth > 0);
  await page.waitForTimeout(800);
}

/**
 * Drags a box with its top and bottom in the middle of rows, and checks it grows to whole rows.
 * On the notebook, 10% and 20% of page 1 fall inside Kedaram's rows. On the page `makePage`
 * draws, 12% and 18% fall inside its two lines.
 */
async function dragThroughRows(page) {
  const [y0, y1] = args.pdf ? [0.1, 0.2] : [0.122, 0.183];
  const box = await page.locator("#pt-crop-img").boundingBox();
  const from = { x: box.x + box.width * 0.05, y: box.y + box.height * y0 };
  const to = { x: box.x + box.width * 0.95, y: box.y + box.height * y1 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++)
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
  await page.mouse.up();
  const drawn = await page.evaluate(() => {
    const b = document.querySelector("#pt-crop-box").style;
    return { top: parseFloat(b.top) / 100, height: parseFloat(b.height) / 100 };
  });
  const help = await page.locator("#pt-crop-help").textContent();
  await page.screenshot({ path: join(OUT, "desktop-2-snap.png") });
  const grew = drawn.top < y0 || drawn.top + drawn.height > y1;
  const cut = /crosses the (top|bottom)/.test(help);
  return {
    ok: grew && !cut,
    what:
      `a box drawn from ${Math.round(y0 * 100)}% to ${Math.round(y1 * 100)}% of the page ${grew ? "grew" : "did not grow"} to ` +
      `${(drawn.top * 100).toFixed(1)}%-${((drawn.top + drawn.height) * 100).toFixed(1)}%` +
      (cut ? ", and still cuts a row" : ", with no row cut at the top or bottom"),
  };
}

/** Clicks "Find sections" in the region dialog and waits for the boxes, or for a message. */
async function findSectionsInDialog(page) {
  const t0 = Date.now();
  const before = await page.locator("#pt-crop-find-msg").textContent();
  await page.locator("#pt-crop-find").click();
  await page.waitForFunction(
    (before) => {
      const msg = document.querySelector("#pt-crop-find-msg").textContent;
      return msg !== before && msg !== "Reading the page..." && !document.querySelector("#pt-crop-find").disabled;
    },
    before,
    { timeout: 120000 },
  );
  const names = await page.locator(".pt-crop-suggestion").evaluateAll((els) => els.map((e) => e.title));
  const msg = await page.locator("#pt-crop-find-msg").textContent();
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  return { count: names.length, what: `${names.length} in ${seconds} s: ${names.join("; ")}. ${msg}` };
}

/** Runs the entry at `index` and reads what the page reports about it. */
async function transcribeEntry(page, index) {
  const li = page.locator("#pt-entries li").nth(index);
  const id = await li.getAttribute("data-entry");
  const name = await li.locator('input[data-field="name"]').inputValue();
  const t0 = Date.now();
  await li.locator('[data-action="run"]').click();
  await page
    .waitForFunction(
      (id) => /pt-entry-(done|failed)/.test(document.querySelector(`li[data-entry="${id}"]`)?.className || ""),
      id,
      { timeout: TRANSCRIBE_TIMEOUT },
    )
    .catch(() => {});
  const seconds = Math.round((Date.now() - t0) / 1000);
  const facts = await page.evaluate((id) => {
    const li = document.querySelector(`li[data-entry="${id}"]`);
    const report = document.querySelector("#pt-report");
    const heading = [...(report?.querySelectorAll("h4") || [])].find(
      (h) => h.textContent === "Check against the photo",
    );
    const filled = /(\d+) unit\(s\) were not written/.exec(report?.textContent || "");
    const doubts = [...(li?.querySelectorAll("button") || [])].map((b) => b.textContent).find((t) => /doubt/.test(t));
    return {
      done: li?.classList.contains("pt-entry-done"),
      status: li?.querySelector(".pt-entry-status")?.textContent?.trim() || "",
      doubts: doubts ? parseInt(doubts) : 0,
      filled: filled ? Number(filled[1]) : 0,
      checks: heading?.nextElementSibling?.querySelectorAll("li").length ?? 0,
    };
  }, id);
  const what = `${seconds} s, ${facts.status} ${facts.doubts} doubt(s), ${facts.filled} filled in, ${facts.checks} line(s) to check`;
  console.log(`      ${name}: ${what}`);
  return { ok: facts.done, what };
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  console.log(`Exercise #86 on ${base}`);
  if (args.pdf && !existsSync(args.pdf)) {
    console.error(`No notebook at ${args.pdf}.`);
    process.exit(2);
  }
  if (!args.phone && !args.mock) {
    const missing = [!args.pdf && "--pdf <notebook>", !process.env.ANTHROPIC_API_KEY && "ANTHROPIC_API_KEY"].filter(
      Boolean,
    );
    if (missing.length) {
      console.error(
        `The desktop run calls the real API, so it needs ${missing.join(" and ")}. Add --mock to run it free.`,
      );
      process.exit(2);
    }
  }
  const browser = await launch();
  if (args.phone) {
    const result = await phone(browser);
    report("phone", result.status, result.what);
  } else {
    await desktop(browser);
  }
  await browser.close();
  console.log(`Screenshots: ${OUT}/`);
  process.exit(results.some((r) => r.status === "FAIL") ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(99);
});
