import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";
import { GraphReader, GraphError, decode } from "../graph.js";
import { formHeaders, readAdminForm } from "../adminProductForm.js";
import { chatApply } from "../desktopSeo.js";
import type { Tool } from "../operations.js";

const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^<>\p{Cc}\p{Bidi_Control}]+$/u);
const key = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const definition = z.strictObject({
  name: label,
  is_public: z.boolean(),
  fields: z
    .array(
      z.strictObject({
        key,
        name: label,
        type: z.enum(["single_line_text", "multiline_text", "number"]),
      }),
    )
    .min(1)
    .max(32),
});
const field = z.strictObject({
  name: label,
  key,
  is_public: z.boolean(),
  entry: z.enum(["single", "multiple"]),
  metaobject_reference: id,
});
const entry = z.strictObject({
  metaobject: id,
  title: label,
  fields: z
    .array(
      z.strictObject({
        key,
        value: z
          .string()
          .max(4000)
          .regex(/^[^<>\p{Bidi_Control}\x00-\x09\x0b-\x1f\x7f]*$/u),
      }),
    )
    .min(1)
    .max(32),
});
const links = z.strictObject({
  productId: id,
  links: z
    .array(
      z.strictObject({ metafield: id, value: z.array(id).min(1).max(100) }),
    )
    .min(1)
    .max(32),
});
const inspect = z.strictObject({
  productId: id.optional(),
  metaobject: id.optional(),
});
const tool = (
  name: string,
  input: z.ZodObject,
  description: string,
  write = false,
): Tool => ({ name, input, description, write, scope: "product.metadata" });
export const metadataTools = [
  tool(
    "get_product_metadata",
    inspect,
    "List metaobject schemas and product metafield definitions. Optionally include product values or the entries for a metaobject.",
  ),
  tool(
    "preview_create_metaobject",
    definition,
    "Preview a new structured definition. Use lowercase snake_case keys. Public definitions may expose their entries on the storefront.",
  ),
  tool(
    "preview_create_metafield",
    field,
    "Preview a product metafield referencing a metaobject. Specify single or multiple entries.",
  ),
  tool(
    "preview_create_metaobject_entry",
    entry,
    "Preview a titled entry for one definition. Supply string values for its keys. Never invent product specifications.",
  ),
  tool(
    "preview_link_product_metafields",
    links,
    "Preview adding metaobject entry IDs to empty product metafields. Other product data is preserved.",
  ),
  tool(
    "apply_product_metadata",
    chatApply,
    "Apply the latest five-minute preview once on explicit user instruction only. Verify via get_product_metadata before any retry.",
    true,
  ),
];
export const metadataErrors = {
  META_CONFLICT:
    "A matching definition, key, title or populated field exists. Read the current metadata before continuing.",
  META_STALE:
    "Preview expired, consumed or changed. Read the current metadata and preview again.",
  META_INVALID:
    "Check the referenced definition, field keys, types, visibility, entry counts and ownership.",
  META_UNVERIFIED:
    "Save not verified. Inspect the current metadata before taking further action.",
  META_REJECTED:
    "Graph rejected the metadata request. Check the saved state and inputs.",
  META_BUSY: "A metadata operation is in progress.",
};
function fail(code: keyof typeof metadataErrors): never {
  throw new GraphError(code, metadataErrors[code]);
}
function check(ok: unknown): asserts ok {
  if (!ok) fail("META_INVALID");
}
const unique = (xs: string[]) => check(new Set(xs).size === xs.length);
const fold = (s: string) => s.trim().toLowerCase();
const owned = z.object({ _id: id, store: z.object({ _id: id }) });
const objectRow = owned.extend({
  name: z.string(),
  is_public: z.boolean(),
  updatedAt: z.string(),
  fields: z.array(
    z.object({ name: z.string(), key: z.string(), type: z.string() }),
  ),
});
const fieldRow = owned.extend({
  name: z.string(),
  key: z.string(),
  scope: z.literal("product"),
  entry: z.string(),
  type: z.string(),
  is_public: z.boolean(),
  updatedAt: z.string(),
  metaobject_reference: owned.nullable(),
});
const entryRow = owned.extend({
  metaobject: owned,
  title: z.string(),
  updatedAt: z.string(),
  fields: z.array(z.object({ key: z.string(), value: z.string().nullable() })),
});
const queryParts = {
  metaobjects: "name is_public updatedAt fields{key name type}",
  metafields:
    "name key scope entry type is_public updatedAt metaobject_reference{_id store{_id}}",
  metaobjectEntries:
    "title updatedAt metaobject{_id store{_id}} fields{key value}",
};
const mutations = {
  preview_create_metaobject:
    "mutation AddMetaobject($input:AddMetaobject!){addMetaobject(input:$input){_id store{_id}}}",
  preview_create_metafield:
    "mutation AddMetafield($input:AddMetafield!){addMetafield(input:$input){_id store{_id}}}",
  preview_create_metaobject_entry:
    "mutation AddMetaobjectEntry($input:AddMetaobjectEntry!){addMetaobjectEntry(input:$input){_id store{_id}}}",
  preview_link_product_metafields:
    "mutation EditProduct($input:EditProduct!){editProduct(input:$input){_id store{_id}}}",
};
type Action = keyof typeof mutations;
type Plan = {
  input: unknown;
  revision: unknown;
  verify: (id: string) => Promise<boolean>;
};
export function createMetadataSession(
  storeId: string,
  token: string,
  fetcher: typeof fetch,
  policy: (id: string) => boolean,
) {
  const reader = new GraphReader(storeId, token, fetcher);
  const owner = (row: z.infer<typeof owned>) =>
    check(row.store._id === storeId);
  async function access(extra: string[]) {
    const { store, whoami } = await reader.verifiedIdentity(true);
    if (
      !policy(storeId) ||
      whoami.type !== "USER" ||
      !["read_metaobject", "read_metafield", ...extra].every(
        (p) =>
          store.permissions?.includes(p) && whoami.permissions?.includes(p),
      )
    )
      throw new GraphError("FORBIDDEN", "Check access.");
    return store.name;
  }
  async function graph(query: string, variables: object) {
    const res = await fetcher("https://graph.soppiya.com/", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: { ...formHeaders, Authorization: token },
      body: JSON.stringify({
        query,
        variables,
        operationName: query.split(/[ (]/)[1],
      }),
    });
    const data = await decode(res, (errors) => {
      if (
        errors.some((e) =>
          /permission.denied|forbidden|unauthori[sz]ed/i.test(
            String((e as { message?: string })?.message),
          ),
        )
      )
        throw new GraphError("FORBIDDEN", "Check access.");
      fail("META_REJECTED");
    });
    check(!JSON.stringify(data).includes(JSON.stringify(token).slice(1, -1)));
    return data;
  }
  async function rows<T extends z.infer<typeof owned>>(
    kind: keyof typeof queryParts,
    schema: z.ZodType<T>,
    objectId?: string,
  ) {
    const items: T[] = [];
    let after: string | null = null;
    const filter =
      kind === "metafields"
        ? ",filterKeys:{scopes:[product]}"
        : objectId
          ? ",filterKeys:{metaobjects:[$obj]}"
          : "";
    const query =
      "query Metadata($after:ID" +
      (objectId ? ",$obj:ID!" : "") +
      "){" +
      kind +
      "(first:50,after:$after" +
      filter +
      "){pageInfo{hasNextPage endCursor} edges{node{_id store{_id} " +
      queryParts[kind] +
      "}}}}";
    for (let i = 0; i < 40; i++) {
      const data = await graph(query, {
        after,
        ...(objectId ? { obj: objectId } : {}),
      });
      const page = z
        .object({
          edges: z.array(z.object({ node: schema })),
          pageInfo: z.object({
            hasNextPage: z.boolean(),
            endCursor: id.nullable(),
          }),
        })
        .parse(data[kind]);
      for (const e of page.edges) {
        owner(e.node);
        items.push(e.node);
      }
      if (!page.pageInfo.hasNextPage) {
        unique(items.map((r) => r._id));
        return items;
      }
      check(page.pageInfo.endCursor && page.pageInfo.endCursor !== after);
      after = page.pageInfo.endCursor;
    }
    fail("META_INVALID");
  }
  const objects = () => rows("metaobjects", objectRow);
  async function fields() {
    const fs = await rows("metafields", fieldRow);
    for (const f of fs)
      if (f.metaobject_reference) owner(f.metaobject_reference);
    return fs;
  }
  async function entries(obj: string) {
    const es = await rows("metaobjectEntries", entryRow, obj);
    for (const e of es) {
      owner(e.metaobject);
      check(e.metaobject._id === obj);
    }
    return es;
  }
  const product = (pid: string) => readAdminForm(storeId, token, pid, fetcher);
  async function prepare(action: Action, raw: unknown): Promise<Plan> {
    const os = await objects();
    if (action === "preview_create_metaobject") {
      const a = definition.parse(raw);
      unique(a.fields.map((f) => f.key));
      unique(a.fields.map((f) => fold(f.name)));
      if (os.some((o) => fold(o.name) === fold(a.name))) fail("META_CONFLICT");
      return {
        input: a,
        revision: null,
        verify: async (rid) =>
          (await objects()).some(
            (o) =>
              o._id === rid &&
              o.name === a.name &&
              o.is_public === a.is_public &&
              equal(o.fields, a.fields),
          ),
      };
    }
    if (action === "preview_create_metafield") {
      const a = field.parse(raw),
        o = os.find((o) => o._id === a.metaobject_reference);
      check(o && (!a.is_public || o.is_public));
      if (
        (await fields()).some(
          (f) => fold(f.key) === a.key || fold(f.name) === fold(a.name),
        )
      )
        fail("META_CONFLICT");
      return {
        input: { ...a, type: "metaobject_ref", scope: "product" },
        revision: o,
        verify: async (rid) =>
          (await fields()).some(
            (f) =>
              f._id === rid &&
              f.type === "metaobject_ref" &&
              f.name === a.name &&
              f.key === a.key &&
              f.entry === a.entry &&
              f.is_public === a.is_public &&
              f.metaobject_reference?._id === o._id,
          ),
      };
    }
    if (action === "preview_create_metaobject_entry") {
      const a = entry.parse(raw),
        o = os.find((o) => o._id === a.metaobject);
      check(o);
      unique(a.fields.map((f) => f.key));
      check(a.fields.length === o.fields.length);
      for (const f of a.fields) {
        const type = o.fields.find((x) => x.key === f.key)?.type;
        check(
          type === "single_line_text"
            ? !f.value.includes("\n")
            : type === "number"
              ? !f.value || /^-?\d+(\.\d+)?$/.test(f.value)
              : type === "multiline_text",
        );
      }
      if ((await entries(o._id)).some((e) => fold(e.title) === fold(a.title)))
        fail("META_CONFLICT");
      return {
        input: a,
        revision: o,
        verify: async (rid) =>
          (await entries(o._id)).some(
            (e) =>
              e._id === rid && e.title === a.title && equal(e.fields, a.fields),
          ),
      };
    }
    const a = links.parse(raw),
      fs = await fields();
    unique(a.links.map((l) => l.metafield));
    const refs = [];
    for (const l of a.links) {
      unique(l.value);
      const f = fs.find((x) => x._id === l.metafield),
        o = os.find((x) => x._id === f?.metaobject_reference?._id);
      check(
        o &&
          f &&
          f.type === "metaobject_ref" &&
          (!f.is_public || o.is_public) &&
          (f.entry === "multiple" ||
            (f.entry === "single" && l.value.length === 1)),
      );
      const es = (await entries(o._id)).filter((e) => l.value.includes(e._id));
      check(es.length === l.value.length);
      refs.push({ o, f, es });
    }
    const p = await product(a.productId);
    const old = p.input.metafields ?? [];
    unique(old.map((x) => x.metafield));
    for (const l of a.links)
      if (old.find((x) => x.metafield === l.metafield)?.value?.length)
        fail("META_CONFLICT");
    const metafields = [
      ...old.filter((x) => !a.links.some((l) => l.metafield === x.metafield)),
      ...a.links,
    ];
    return {
      input: { cursor: a.productId, metafields },
      revision: { p, refs },
      verify: async (rid) => {
        if (rid !== a.productId) return false;
        const after = await product(rid);
        const sorted = (xs: typeof old) =>
          [...xs].sort((a, b) => a.metafield.localeCompare(b.metafield));
        return (
          equal(sorted(after.input.metafields ?? []), sorted(metafields)) &&
          equal(after.before, p.before) &&
          equal(
            { ...after.unchanged, input: { ...after.input, metafields } },
            { ...p.unchanged, input: { ...p.input, metafields } },
          )
        );
      },
    };
  }

  const permissions = (action: Action) =>
    action === "preview_link_product_metafields"
      ? ["read_product", "update_product"]
      : [
          action === "preview_create_metafield"
            ? "create_metafield"
            : "create_metaobject",
        ];
  let pending:
    | {
        previewId: string;
        expires: number;
        action: Action;
        raw: unknown;
        plan: Plan;
        store: string;
      }
    | undefined;
  let busy = false;
  return {
    handles: (name: string) => metadataTools.some((t) => t.name === name),
    async run(name: string, args: unknown) {
      if (busy) fail("META_BUSY");
      busy = true;
      try {
        if (name === "get_product_metadata") {
          const a = inspect.parse(args),
            store = await access(a.productId ? ["read_product"] : []);
          const os = await objects();
          if (a.metaobject) check(os.some((x) => x._id === a.metaobject));
          const p = a.productId ? await product(a.productId) : null;
          return {
            store,
            objects: os,
            metafields: await fields(),
            ...(p
              ? {
                  product: {
                    id: p.input.cursor,
                    title: p.input.title,
                    metafields: p.input.metafields,
                  },
                }
              : {}),
            ...(a.metaobject ? { entries: await entries(a.metaobject) } : {}),
          };
        }
        if (name !== "apply_product_metadata") {
          pending = undefined;
          check(Object.hasOwn(mutations, name));
          const action = name as Action;
          const store = await access(permissions(action)),
            raw = structuredClone(args),
            plan = await prepare(action, raw);
          const previewId = randomUUID();
          pending = {
            previewId,
            expires: Date.now() + 300000,
            action,
            raw,
            plan,
            store,
          };
          return {
            previewId,
            store,
            action,
            proposed: raw,
            ...(action === "preview_link_product_metafields"
              ? {
                  product: (
                    plan.revision as { p: Awaited<ReturnType<typeof product>> }
                  ).p.input.title,
                }
              : {}),
          };
        }
        const a = chatApply.parse(args),
          p = pending;
        pending = undefined;
        if (!p || a.previewId !== p.previewId || Date.now() >= p.expires)
          fail("META_STALE");
        const store = await access(permissions(p.action));
        const plan = await prepare(p.action, p.raw);
        if (
          store !== p.store ||
          !equal(plan.revision, p.plan.revision) ||
          !equal(plan.input, p.plan.input) ||
          Date.now() >= p.expires ||
          !policy(storeId)
        )
          fail("META_STALE");
        try {
          const data = await graph(mutations[p.action], { input: plan.input });
          const result = owned.parse(
            data[
              {
                preview_create_metaobject: "addMetaobject",
                preview_create_metaobject_entry: "addMetaobjectEntry",
                preview_create_metafield: "addMetafield",
                preview_link_product_metafields: "editProduct",
              }[p.action]
            ],
          );
          owner(result);
          if (!(await plan.verify(result._id))) fail("META_UNVERIFIED");
          return { store, action: p.action, id: result._id, verified: true };
        } catch (e) {
          if (
            e instanceof GraphError &&
            ["FORBIDDEN", "META_REJECTED"].includes(e.code)
          )
            throw e;
          fail("META_UNVERIFIED");
        }
      } finally {
        busy = false;
      }
    },
  };
}
