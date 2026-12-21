import { chromium, type Page } from "playwright";
import { AxeBuilder } from "@axe-core/playwright";
import { CanvasError } from "./canvasCompiler.js";

let running = 0;
async function offline<T>(html: string, work: (page: Page) => Promise<T>) {
  if (running >= 2)
    throw new CanvasError("Preview workers are busy. Try again later.");
  running++;
  try {
    const browser = await chromium.launch({ headless: true, timeout: 10000 });
    try {
      const context = await browser.newContext({
        offline: true,
        serviceWorkers: "block",
        reducedMotion: "reduce",
      });
      await context.route("**/*", (route) => route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.setContent(html, { waitUntil: "load" });
      return await work(page);
    } finally {
      await browser.close();
    }
  } catch {
    throw new CanvasError(
      "Offline preview failed. Check Chromium installation and browser worker availability.",
    );
  } finally {
    running--;
  }
}

export async function screenshot(html: string, width: number) {
  return offline(html, async (page) => {
    await page.setViewportSize({ width, height: 900 });
    const buffer = await page.screenshot({ type: "jpeg", quality: 76 });
    return {
      width,
      height: 900,
      mimeType: "image/jpeg",
      data: buffer.toString("base64"),
    };
  });
}

export async function audit(html: string) {
  return offline(html, async (page) => {
    const checks = [];
    for (const width of [320, 375, 767, 768, 769, 1023, 1024, 1025, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const metrics = await page.evaluate(() => {
        const doc = document.documentElement;
        const images = [...document.images];
        return {
          overflowPixels: Math.max(0, doc.scrollWidth - doc.clientWidth),
          missingImages: images.filter((i) => !i.complete || !i.naturalWidth)
            .length,
          missingAlt: images.filter((i) => !i.getAttribute("alt")?.trim())
            .length,
          h1Count: document.querySelectorAll("h1").length,
        };
      });
      const accessibility =
        width === 375 || width === 1440
          ? (
              await new AxeBuilder({ page })
                .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
                .analyze()
            ).violations.map((v) => ({
              rule: v.id,
              impact: v.impact,
              nodes: v.nodes.length,
            }))
          : null;
      checks.push({ width, ...metrics, accessibility });
    }
    return {
      checks,
      limits:
        "Automated offline checks only. Review in a real Soppiya preview before publishing.",
    };
  });
}
