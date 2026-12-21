import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { config } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { createApp } from "../dist/http.js";

test(
  "AI connections UI separates code review from owner approval, revokes access, and isolates the second store",
  { timeout: 90_000 },
  async () => {
    const db = await openDb(config({ DEMO_DB_DIR: "memory://" }));
    const server = createServer().listen(0, "127.0.0.1");
    let browser;
    try {
      await once(server, "listening");
      const cfg = config({
        PORT: String(server.address().port),
        DEMO_DB_DIR: "memory://",
      });
      server.on("request", createApp(cfg, db));
      browser = await chromium.launch();
      const context = await browser.newContext({
        viewport: { width: 1536, height: 1024 },
      });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text().slice(0, 120));
      });
      const button = (name) =>
        page.getByRole("button", { name, exact: typeof name === "string" });
      const dialog = page.getByRole("dialog");
      const review = async (key) =>
        page
          .locator(".row")
          .filter({ hasText: key })
          .getByRole("button", { name: "Review" })
          .click();
      async function shot(name) {
        if (process.env.ADMIN_TEST_SHOTS === "1") {
          await page.screenshot({
            path: join(tmpdir(), "soppiya_admin_" + name + ".png"),
            fullPage: true,
          });
        }
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          name + " must fit the viewport",
        );
      }
      async function audit() {
        const { violations } = await new AxeBuilder({ page }).analyze();
        assert.deepEqual(
          violations
            .filter((v) => ["serious", "critical"].includes(v.impact))
            .map((v) => [v.id, v.nodes.map((n) => n.target)]),
          [],
        );
      }
      await page.goto(cfg.origin);
      await button(/Maya Rahman/).waitFor();
      await shot("login");
      await button(/Maya Rahman/).click();
      await button("Connect demo app").click();
      await button("Price change").click();
      await button("Review").waitFor();
      await button("Theme change").click();
      await page.getByText("Publish theme", { exact: true }).waitFor();
      await button("Dismiss").click();
      await shot("overview");
      await audit();
      await page.setViewportSize({ width: 390, height: 844 });
      await shot("phone");
      await page.setViewportSize({ width: 1536, height: 1024 });
      await review("Update price");
      assert.match(await dialog.innerText(), /৳3,500[\s\S]*৳2,800/);
      await shot("price");
      await button("Approve change").click();
      await button("Confirm and apply").click();
      await dialog.waitFor({ state: "hidden" });
      await review("Publish theme");
      assert.equal(await button("Approve change").count(), 0);
      assert.equal(await button("Approve code").count(), 0);
      await button("Close").click();
      await button("Permissions").click();
      await button("Edit access").click();
      await page.getByLabel("Enable AI access").check();
      assert.ok(await page.getByLabel("View store details").isChecked());
      await page.getByLabel("Designate as a Liquid reviewer").check();
      for (const name of [
        "View themes, previews and files",
        "Edit theme drafts",
        "Write Liquid in theme drafts",
      ]) {
        assert.ok(await page.getByLabel(name, { exact: true }).isChecked());
      }
      await button("Save permissions").click();
      await dialog.waitFor({ state: "hidden" });
      await button("Sign out").click();
      await button(/Rakib Hasan/).click();
      await review("Publish theme");
      await dialog.locator("summary").first().click();
      await shot("code");
      assert.ok(await button("Approve code").isDisabled());
      await page.getByLabel(/I reviewed the changed files/).check();
      await button("Approve code").click();
      await dialog.waitFor({ state: "hidden" });
      await review("Publish theme");
      assert.equal(await button("Approve change").count(), 0);
      await button("Close").click();
      await button("Sign out").click();
      await button(/Maya Rahman/).click();
      await review("Publish theme");
      await button("Approve change").click();
      await button("Confirm and apply").click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByText("You’re up to date").waitFor();
      await button("Restore previous theme").click();
      await review("Restore theme");
      assert.equal(await button("Approve change").count(), 0);
      await button("Close").click();
      await button("Sign out").click();
      await button(/Rakib Hasan/).click();
      await review("Restore theme");
      await page.getByLabel(/I reviewed the changed files/).check();
      await button("Approve code").click();
      await dialog.waitFor({ state: "hidden" });
      await button("Sign out").click();
      await button(/Maya Rahman/).click();
      await review("Restore theme");
      await button("Approve change").click();
      await button("Confirm and apply").click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByText("You’re up to date").waitFor();
      await button("Connections").click();
      await button("Disconnect").click();
      await dialog.getByRole("button", { name: "Disconnect" }).click();
      await page.getByText("No connected apps").waitFor();
      await button("Sign out").click();
      await page.setViewportSize({ width: 320, height: 740 });
      await button(/Nora Islam/).click();
      await button("Open navigation").waitFor();
      await shot("northstar");
      assert.doesNotMatch(
        await page.locator("body").innerText(),
        /Maya Rahman|ABC Store|Rakib Hasan/,
      );
      await button("Open navigation").click();
      await dialog.getByRole("button", { name: "Activity" }).click();
      await page.getByRole("heading", { name: "Activity history" }).waitFor();
      await shot("activity");
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    }
  },
);
