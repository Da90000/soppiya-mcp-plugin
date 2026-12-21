import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const policy = z.strictObject({
  version: z.literal(1),
  installation: z.string().min(1),
  storeIdSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

// The local policy is never accepted as tool input or included in the bundle.
export function matchesChatApproval(
  raw: string,
  installation: string,
  storeId: string,
) {
  try {
    const p = policy.parse(JSON.parse(raw));
    return (
      p.installation === installation &&
      p.storeIdSha256 === createHash("sha256").update(storeId).digest("hex")
    );
  } catch {
    return false;
  }
}

export function localChatApproval(storeId: string) {
  const base = process.env.LOCALAPPDATA;
  if (process.platform !== "win32" || !base || !isAbsolute(base)) return false;
  try {
    const raw = readFileSync(
      join(base, "Soppiya", "MCP", "chat-approval.json"),
      "utf8",
    );
    return matchesChatApproval(
      raw,
      dirname(fileURLToPath(import.meta.url)),
      storeId,
    );
  } catch {
    return false;
  }
}
