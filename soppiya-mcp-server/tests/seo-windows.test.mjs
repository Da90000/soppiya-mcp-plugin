import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const withCopy of [false, true])
  test(
    "Windows review renders synthetic Unicode with Cancel selected and no desktop prompt, copy=" +
      withCopy,
    { skip: process.platform !== "win32" },
    (t) => {
      const dir = mkdtempSync(join(tmpdir(), "soppiya-review-fixture-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const path = join(dir, "ui-test.ps1");
      const source = readFileSync("packaging/windows/Review-SEO.ps1", "utf8");
      const marker = "$choice = $form.ShowDialog()";
      assert.ok(source.includes(marker));
      writeFileSync(
        path,
        source.replace(
          marker,
          "$boxes = @($form.Controls | Where-Object { $_ -is [Windows.Forms.TextBox] })\n" +
            "if ($form.ActiveControl -ne $cancel -or $form.CancelButton -ne $cancel -or $form.AcceptButton -or $boxes.Count -ne " +
            (withCopy ? 10 : 6) +
            ") { throw 'Invalid default controls' }\n" +
            "if ($boxes[-3].Text -ne 'ঢাকা' -or $boxes[-1].Text -ne 'Test order' -or $env:SOPPIYA_STORE_TOKEN) { throw 'Bad values' }\n" +
            (withCopy
              ? "if ($boxes[3].Text -ne 'New title' -or $boxes[5].Text -ne 'New description' -or $save.Text -ne 'Save all four fields') { throw 'Bad review' }\n"
              : "") +
            "$choice = [Windows.Forms.DialogResult]::Cancel\n" +
            "Write-Output 'offline-review-ok'",
        ),
      );
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(systemroot|windir|temp|tmp|localappdata|appdata|userprofile|programfiles|programdata|systemdrive)$/i.test(
            k,
          ),
        ),
      );
      const result = spawnSync(
        join(process.env.ProgramFiles, "PowerShell/7/pwsh.exe"),
        ["-NoProfile", "-NoLogo", "-NonInteractive", "-STA", "-File", path],
        {
          env,
          windowsHide: true,
          timeout: 15000,
          encoding: "utf8",
          input: JSON.stringify({
            store: "Shop",
            storeId: "shop",
            productId: "p1",
            title: "Demo",
            requestFormat: "admin",
            ...(withCopy
              ? {
                  copy: {
                    before: { title: "Demo", description: "" },
                    after: {
                      title: "New title",
                      description: "New description",
                    },
                  },
                }
              : {}),
            status: "draft",
            before: { metaTitle: null, metaDescription: "A" },
            after: { metaTitle: "ঢাকা", metaDescription: "Test order" },
          }),
        },
      );
      assert.match(result.stdout, /offline-review-ok/, result.stderr);
      assert.equal(result.status, 20);
    },
  );
