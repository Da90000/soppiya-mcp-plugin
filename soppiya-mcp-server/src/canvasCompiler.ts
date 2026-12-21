import { Liquid } from "liquidjs";
import { z } from "zod";

export class CanvasError extends Error {}
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new CanvasError(reason);
}

export const identifier = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,51}$/)
  .refine((id) => !(id in Object.prototype), "Reserved identifier");
export const plainText = z
  .string()
  .max(512)
  .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/);
const color = z.string().regex(/^#[\da-fA-F]{6}$/);
const spacing = z.number().int().min(0).max(160);
const style = z.strictObject({
  className: identifier
    .optional()
    .describe("Descendant class. Omit to style the component root."),
  color: color.optional(),
  background: color.optional(),
  padding: spacing.optional(),
  gap: spacing.optional(),
  radius: spacing.optional(),
  fontSize: z.number().int().min(12).max(128).optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  columns: z.number().int().min(1).max(6).optional(),
  desktop: z
    .boolean()
    .optional()
    .describe("Apply at widths of 768px and greater."),
});
const setting = z.strictObject({
  id: identifier,
  label: plainText.min(1).max(80),
  default: plainText,
});
export const componentFields = {
  type: identifier.describe("Unique basename without folder or extension."),
  name: plainText.min(1).max(64),
  markup: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/)
    .describe(
      "Balanced div, article, header, h1–h4, p, span, strong, em, ul, ol, li with optional class. Use {{ section.settings.title | escape }} or block.settings.title. One {% blocks %} slot allowed in sections.",
    ),
  settings: z.array(setting).max(12),
  styles: z.array(style).max(10).optional(),
};
const component = z.strictObject(componentFields);
export type Component = z.infer<typeof component>;
export type Kind = "section" | "block";
export const block = z.strictObject({
  id: identifier,
  type: identifier,
  settings: z.record(identifier, plainText).optional(),
});
export const section = block.extend({
  blocks: z.array(block).max(12).optional(),
});
export type Section = z.infer<typeof section>;
export type Block = z.infer<typeof block>;
export type Design = {
  sections: Section[];
  sectionTypes: Component[];
  blockTypes: Component[];
};
export type Media = {
  id: string;
  alt: string;
  width: number;
  height: number;
  bytes: number;
  data: string;
};

// Parse the complete restricted language. Never run raw Liquid tags, filters,
// attribute values or CSS from a client, including in draft previews.
const atom =
  /([^<{]+)|<(article|header|div|h[1-4]|p|span|strong|em|ul|ol|li)(?: class="[a-z][a-z0-9_-]{0,51}")?>|<\/([a-z0-9]+)>|\{\{\s*(section|block)\.settings\.([a-z][a-z0-9_-]{0,51})\s*\|\s*escape\s*\}\}|(\{% blocks %\})/y;
export function validateComponent(kind: Kind, candidate: Component) {
  const parsed = component.safeParse(candidate);
  check(parsed.success, "Invalid Canvas component.");
  const { settings, markup } = parsed.data;
  const ids = new Set(settings.map((s) => s.id));
  check(ids.size === settings.length, "Setting IDs must be unique.");
  const stack: string[] = [];
  let slot = false,
    outputs = 0;
  for (let at = 0; at < markup.length;) {
    atom.lastIndex = at;
    const match = atom.exec(markup);
    check(match, "Unsupported markup, attribute or Liquid expression.");
    const [, , open, close, object, key, blocks] = match;
    if (open) {
      check(stack.length < 12, "Markup is too deeply nested.");
      stack.push(open);
    }
    if (close) check(stack.pop() === close, "Unbalanced HTML.");
    if (object) {
      check(++outputs <= 24, "Too many Liquid outputs.");
      check(
        object === kind && ids.has(key),
        "Unknown setting or component scope.",
      );
    }
    if (blocks) {
      check(
        kind === "section" && !slot,
        "Only sections can include a single blocks slot.",
      );
      slot = true;
    }
    at = atom.lastIndex;
  }
  check(!stack.length, "Unclosed HTML tag.");
  return slot;
}

function scopedStyle(selector: string, s: z.infer<typeof style>) {
  const values = [
    s.color && "color:" + s.color,
    s.background && "background-color:" + s.background,
    s.padding !== undefined && "padding:" + s.padding + "px",
    s.gap !== undefined && "gap:" + s.gap + "px",
    s.radius !== undefined && "border-radius:" + s.radius + "px",
    s.fontSize && "font-size:" + s.fontSize + "px",
    s.align && "text-align:" + s.align,
    s.columns &&
      "display:grid;grid-template-columns:repeat(" +
        s.columns +
        ",minmax(0,1fr))",
  ].filter(Boolean);
  const rule =
    selector +
    (s.className ? " ." + s.className : "") +
    "{" +
    values.join(";") +
    "}";
  return s.desktop ? "@media(min-width:768px){" + rule + "}" : rule;
}

function compile(kind: Kind, c: Component) {
  const slot = validateComponent(kind, c);
  const tag = kind === "section" ? "section" : "div";
  const cls = "canvas-" + kind + "-{{ " + kind + ".id }}";
  const css = c.styles?.map((s) => scopedStyle("." + cls, s)).join("\n") || "";
  const markup =
    c.type === "image" && kind === "block"
      ? '{% if block.settings.image != blank %}<img src="{{ block.settings.image | escape }}" alt="{{ block.settings.alt | escape }}">{% endif %}'
      : c.markup;
  const body =
    "<" +
    tag +
    ' class="' +
    cls +
    '">\n' +
    (css ? "<style>\n" + css + "\n</style>\n" : "") +
    markup +
    "\n</" +
    tag +
    ">";
  const schema = {
    name: c.name,
    ...(kind === "section" ? { enabled_on: ["index"] } : {}),
    blocks: slot ? [{ type: "@blocks" }] : [],
    settings: c.settings.map(({ id, label, default: value }) => ({
      id,
      label,
      type:
        kind === "block" && c.type === "image" && id === "image"
          ? "image_picker"
          : "text",
      default: value,
    })),
    presets: { name: c.name, settings: {}, blocks: [] },
  };
  // Protect the schema delimiter even if editor labels contain Liquid text.
  const json = JSON.stringify(schema, null, 2)
    .replace(/\{(?=[{%])/g, "\\u007b")
    .replace(/</g, "\\u003c");
  return {
    body,
    source: body + "\n{% schema %}\n" + json + "\n{% endschema %}\n",
  };
}

function emptyBlock(b: Block) {
  const settings = Object.fromEntries(
    Object.entries(b.settings ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    ),
  );
  return {
    type: b.type,
    disabled: false,
    settings,
    blocks: {},
    blocks_order: [],
    layout_order: [],
  };
}
export function files(d: Design) {
  const paths = new Map<string, string>();
  for (const c of d.sectionTypes)
    paths.set("sections/" + c.type + ".liquid", compile("section", c).source);
  for (const c of d.blockTypes)
    paths.set("blocks/" + c.type + ".liquid", compile("block", c).source);
  const template = {
    label: "template",
    sections: Object.fromEntries(
      d.sections.map((s) => [
        s.id,
        {
          ...emptyBlock(s),
          blocks: Object.fromEntries(
            (s.blocks ?? []).map((b) => [b.id, emptyBlock(b)]),
          ),
          blocks_order: (s.blocks ?? []).map((b) => b.id),
        },
      ]),
    ),
    order: d.sections.map((s) => s.id),
  };
  paths.set("templates/index.json", JSON.stringify(template, null, 2));
  return paths;
}

const engine = new Liquid({
  strictFilters: true,
  strictVariables: true,
  ownPropertyOnly: true,
  dynamicPartials: false,
});
export function renderDesign(d: Design, media: Media[]) {
  const seen = new Set<string>();
  let remainingImageBytes = 4_000_000;
  function render(kind: Kind, instance: Section | Block): string {
    const { id, type } = instance;
    check(
      !seen.has(id) && seen.size < 60,
      "Use unique IDs and at most 60 total section and block instances.",
    );
    seen.add(id);
    const c = (kind === "section" ? d.sectionTypes : d.blockTypes).find(
      (t) => t.type === type,
    );
    check(c, "Unknown Canvas component.");
    const settings = Object.fromEntries(
      c.settings.map((s) => [s.id, s.default]),
    );
    for (const [key, value] of Object.entries(instance.settings ?? {})) {
      check(Object.hasOwn(settings, key), "Unknown Canvas setting.");
      settings[key] = value;
    }
    if (kind === "block" && type === "image" && settings.image) {
      const asset = media.find((m) => m.id === settings.image);
      check(asset, "Image is unavailable for this store.");
      remainingImageBytes -= asset.bytes;
      check(
        remainingImageBytes >= 0,
        "Preview images exceed the combined size limit.",
      );
      settings.image = "data:image/webp;base64," + asset.data;
      settings.alt ||= asset.alt;
    }
    const { body } = compile(kind, c);
    const parts = body.split("{% blocks %}");
    const children = "blocks" in instance ? (instance.blocks ?? []) : [];
    check(
      parts.length === 2 || !children.length,
      "This section has no block slot.",
    );
    const html = parts.map((part) => {
      try {
        return String(
          engine.parseAndRenderSync(part, { [kind]: { id, settings } }),
        );
      } catch {
        throw new CanvasError("Liquid compilation failed.");
      }
    });
    return (
      html[0] +
      children.map((b) => render("block", b)).join("") +
      (html[1] ?? "")
    );
  }
  const content = d.sections.map((s) => render("section", s)).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Canvas · Offline preview</title><style>
*{box-sizing:border-box}body{font:16px/1.6 system-ui,sans-serif;margin:0;color:#172a28;overflow-wrap:anywhere}
main{max-width:1280px;margin:auto}h1,h2,h3,h4,p{margin:0}h1,h2{line-height:1.08;letter-spacing:-.045em}h1{font-size:clamp(36px,7vw,96px)}
h2{font-size:clamp(24px,4vw,44px)}p{max-width:62ch}img{width:100%;height:auto;display:block;border-radius:14px}
</style></head><body><main>${content}</main></body></html>`;
}
