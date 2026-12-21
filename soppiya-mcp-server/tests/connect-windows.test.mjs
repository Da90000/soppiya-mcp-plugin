import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const windows = process.platform === "win32";
for (const binary of [
  join(process.env.SystemRoot ?? "", "System32/WindowsPowerShell/v1.0/powershell.exe"),
  join(process.env.ProgramFiles ?? "", "PowerShell/7/pwsh.exe"),
]) {
  test("offline Windows account sign-in and pairing checks in " + binary, {
    skip: !windows || !existsSync(binary),
  }, () => {
    const output = execFileSync(binary, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-File", "tests/connect-windows.ps1",
    ], { encoding: "utf8", timeout: 30000, windowsHide: true });
    assert.match(output, /Offline sign-in checks passed/);
  });
}
