import { graphTools } from "../graph.js";
import { metadataTools } from "./metadata.js";
import { seoTools, copyTools, chatApply } from "../desktopSeo.js";
import type { Tool } from "../operations.js";

// Keep desktop registration independent of the hosted Admin and Canvas runtimes.
export function desktopOperations(
  seo: boolean,
  copy = false,
  chatMode = false,
  metadata = false,
): Tool[] {
  const base = [...graphTools, ...(metadata && chatMode ? metadataTools : [])];
  if (!seo) return base;
  const productTools: Tool[] = [...seoTools, ...(copy ? copyTools : [])];
  if (!chatMode) return [...graphTools, ...productTools];
  return [
    ...base,
    ...productTools.map((tool) => {
      if (tool.write)
        return {
          ...tool,
          input: chatApply,
          description:
            "Save the single-use change only on the user's explicit command in this chat. Set confirmed and confirmedInChat to true for that command. Verify the result. Never retry an uncertain save automatically.",
        };
      if (tool.name === "preview_product_copy")
        return {
          ...tool,
          description:
            "Prepare the product name, full plain text description, SEO title and meta description internally. All four fields are required. Only the latest change is valid for five minutes.",
        };
      if (tool.name === "preview_product_seo")
        return {
          ...tool,
          description:
            "Prepare an SEO title (1–120) and/or meta description (1–320) internally. Use requestFormat admin only on request to resubmit the current Admin form with both SEO fields. Only the latest change is valid for five minutes.",
        };
      return tool;
    }),
  ];
}
