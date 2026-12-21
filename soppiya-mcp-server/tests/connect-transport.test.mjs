import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, copyFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// Only the test copy points at loopback. The actual app has no endpoint override.
const run = promisify(execFile);
const root = "packaging/windows";
for (const binary of [
  join(process.env.SystemRoot ?? "", "System32/WindowsPowerShell/v1.0/powershell.exe"),
  join(process.env.ProgramFiles ?? "", "PowerShell/7/pwsh.exe"),
]) {
  test("account and store HTTP handoff in " + binary, {
    skip: process.platform !== "win32" || !existsSync(binary),
    timeout: 30000,
  }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "soppiya-fixture-"));
    t.after(() => {
      assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
      assert.match(basename(dir), /^soppiya-fixture-[a-z0-9]+$/i);
      return rm(dir, { recursive: true, force: true });
    });
    const account = "test.session." + "a".repeat(290) + "-_12";
    const storeToken = "test.store." + "b".repeat(270);
    const store = { _id: "s1", name: "Test Shop" };
    const checks = [];
    const server = createServer(async (req, res) => {
      let text = "";
      for await (const part of req) text += part;
      const { query } = JSON.parse(text);
      const operation = query.trim().split(/[\s(]/)[1];
      const expected = operation === "AccountLogin" ? undefined :
        operation === "VerifyStore" ? storeToken : account;
      checks.push({
        operation,
        correctAuthorization: req.headers.authorization === expected,
        identified: !!req.headers["user-agent"],
        hasSession: req.headers.cookie === "signin=fixture",
      });
      if (operation === "AccountLogin") {
        res.setHeader("Set-Cookie", "signin=fixture; HttpOnly; Path=/");
      }
      const data = {
        AccountLogin: { accountLogin: account },
        StoreCheck: { stores: { totalCount: 1, edges: [{ cursor: "abc", node: store }] } },
        StoreUserToken: { storeUserToken: storeToken },
        VerifyStore: { whoami: { type: "USER", store, app_permission: "all" }, store },
      }[operation];
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.close(); server.closeAllConnections(); });
    const src = await readFile(join(root, "Connect.ps1"), "utf8");
    const target = "http://127.0.0.1:" + server.address().port + "/";
    const testSrc = src.replaceAll("https://graph.soppiya.com/", target);
    assert.ok(testSrc.includes(target) && !testSrc.includes("graph.soppiya.com"));
    await copyFile(join(root, "Soppiya.Common.ps1"), join(dir, "Soppiya.Common.ps1"));
    const fixture = [
      "$script:prompts = [Collections.Generic.Queue[string]]::new()",
      "foreach ($a in '2','test@example.invalid','fake-password-only','1','') { $script:prompts.Enqueue($a) }",
      "function Read-Host { param($Prompt,[switch]$AsSecureString)",
      "  $v = $script:prompts.Dequeue()",
      "  if (-not $AsSecureString) { return $v }",
      "  $s = [Security.SecureString]::new()",
      "  foreach ($c in $v.ToCharArray()) { $s.AppendChar($c) }",
      "  return $s",
      "}",
    ].join("\n");
    const file = join(dir, "Connect.ps1");
    await writeFile(file, fixture + "\n" + testSrc);
    const { stdout } = await run(binary, [
      "-NoProfile", "-NonInteractive", "-STA", "-File", file,
    ], { windowsHide: true, timeout: 20000 });
    assert.match(stdout, /Verified: Test Shop/);
    assert.ok(!stdout.includes(account) && !stdout.includes(storeToken));
    assert.deepEqual(checks.map(c => c.operation), ["AccountLogin","StoreCheck","StoreUserToken","VerifyStore"]);
    assert.ok(checks.every(c => c.correctAuthorization), "Token changed on the wire");
    assert.ok(checks.every(c => c.identified), "Client not identified");
    assert.deepEqual(checks.map(c => c.hasSession), [false,true,true,false]);
  });
}
