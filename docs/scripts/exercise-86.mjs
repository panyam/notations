#!/usr/bin/env node
/**
 * exercise-86.mjs - Runs part of the #86 mission exercise in a headless browser.
 *
 * Mission #86 transcribes a handwritten varnam notebook from photos
 * (https://github.com/panyam/notations/issues/86). So far this script has the phone run from #119.
 * #117 adds steps 1 to 5 of the exercise on a desktop. Each check prints one line: PASS or FAIL.
 * Screenshots go to out/exercise-86/.
 *
 *   pnpm run exercise:86 --phone                                   # the live site
 *   pnpm run exercise:86 --phone --base http://localhost:8085/notations/
 *   pnpm run exercise:86 --phone --pdf ~/projects/notations/NavaRagamalikaVarnam.pdf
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
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const LIVE = "https://panyam.github.io/notations/";
const OUT = "out/exercise-86";

const { values: args } = parseArgs({
  options: {
    base: { type: "string", default: LIVE },
    pdf: { type: "string" },
    phone: { type: "boolean", default: false },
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
  await context.route("**/v1/messages**", (route) =>
    route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: cannedStream() }),
  );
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

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  console.log(`Exercise #86 on ${base}`);
  if (!args.phone) {
    console.log("Only --phone runs so far. Steps 1 to 5 of the exercise come with #117.");
    process.exit(0);
  }
  const browser = await launch();
  const result = await phone(browser);
  report("phone", result.status, result.what);
  await browser.close();
  console.log(`Screenshots: ${OUT}/`);
  process.exit(results.some((r) => r.status === "FAIL") ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(99);
});
