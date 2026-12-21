// Optional local acceptance check. No changes to the user's Codex configuration.
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, basename } from "node:path";
import { once } from "node:events";
import { config } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { createApp } from "../dist/http.js";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const tmp = await realpath(tmpdir());
const home = await mkdtemp(join(tmp, "soppiya-codex-"));
const cfg = config({
  PORT: "4396",
  DEMO_DB_DIR: "memory://",
  DEMO_REDIRECT_URI: "http://127.0.0.1:4395/callback",
});
let cli, server, browser, db;
try {
  db = await openDb(cfg);
  const app = createApp(cfg, db);
  server = app.listen(cfg.port, cfg.host);
  await once(server, "listening");
  await writeFile(
    join(home, "config.toml"),
    `mcp_oauth_credentials_store = "file"
[mcp_servers.soppiya_local_test]
url = "${cfg.endpoint}"
scopes = ["store.read", "products.read"]
[mcp_servers.soppiya_local_test.oauth]
client_id = "soppiya-local"
callback_url = "${cfg.callback}"
callback_port = 4395
`,
  );
  cli = spawn("codex", ["mcp", "login", "soppiya_local_test", "--no-browser"], {
    env: { ...process.env, CODEX_HOME: home },
    windowsHide: true,
    stdio: "pipe",
  });
  cli.stdin.on("error", () => {});
  const completion = once(cli, "exit");
  let out = "";
  const receive = (chunk) => {
    out += chunk.toString();
  };
  cli.stdout.on("data", receive);
  cli.stderr.on("data", receive);
  const limit = Date.now() + 15000;
  while (
    !out.includes("/oauth/authorize?") &&
    cli.exitCode === null &&
    Date.now() < limit
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  const auth = out.match(
    /http:\/\/127\.0\.0\.1:4396\/oauth\/authorize\?[^\s]+/,
  )?.[0];
  if (!auth) {
    console.error("No local sign-in URL. CLI exit", cli.exitCode);
    process.exitCode = 1;
  } else {
    const params = new URL(auth).searchParams;
    assert.equal(params.get("redirect_uri"), cfg.callback);
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());

      if (url.origin === cfg.origin) return route.continue();
      if (url.origin + url.pathname === cfg.callback)
        return route.fulfill({ status: 200, body: "Local callback captured." });
      return route.abort();
    });

    await page.goto(auth);
    await page.getByRole("button", { name: /Maya Rahman/ }).click();

    await page.getByRole("button", { name: "Allow access" }).click();
    await page.waitForURL(cfg.callback + "?**");
    const callback = page.url();
    assert.ok(new URL(callback).searchParams.has("code"));

    cli.stdin.end(callback + "\n");
    const result = await Promise.race([
      completion,
      new Promise((resolve) => setTimeout(() => resolve([-1]), 12000).unref()),
    ]);
    if (result[0] !== 0)
      console.error(
        "Codex OAuth failed",
        result[0],
        "invalid_request",
        out.includes("invalid_request"),
        "invalid_grant",
        out.includes("invalid_grant"),
        "scope",
        out.includes("invalid_scope"),
      );
    assert.equal(result[0], 0);
    console.log("Codex CLI OAuth login passed in disposable home.");
  }
} catch (e) {
  console.error("Local Codex check failed:", e.name, e.code ?? "");
  process.exitCode = 1;
} finally {
  if (cli && cli.exitCode === null) cli.kill();
  await browser?.close();
  if (server?.listening) {
    server.close();
    await once(server, "close");
  }
  await db?.close();
  const resolved = await realpath(home);
  if (
    dirname(resolved) === tmp &&
    /^soppiya-codex-[a-zA-Z0-9]{6}$/.test(basename(resolved))
  )
    await rm(resolved, { recursive: true, force: true, maxRetries: 3 });
}
