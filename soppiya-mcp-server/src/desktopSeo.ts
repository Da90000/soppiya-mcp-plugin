import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { GraphReader, GraphError, decode } from "./graph.js";
import { runDirect } from "./direct.js";
import {
  adminEditProduct,
  formHeaders,
  readAdminForm,
} from "./adminProductForm.js";
import { isDeepStrictEqual } from "node:util";

const text = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine(
      (s) =>
        s.trim() === s &&
        s.isWellFormed() &&
        !/[<>\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(s),
      "Use plain text without surrounding spaces.",
    );
const preview = z.strictObject({
  productId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  metaTitle: text(120).optional(),
  metaDescription: text(320).optional(),
  requestFormat: z.enum(["minimal", "admin"]).optional(),
});
const apply = z.strictObject({
  previewId: z.uuid(),
  confirmed: z.literal(true),
});
// Older clients pass confirmed before expecting a native review. Require an
// explicit chat acknowledgement so those clients cannot save silently.
export const chatApply = apply.extend({
  confirmedInChat: z
    .literal(true)
    .describe("The user explicitly requested this change in the current chat."),
});
const copyPreview = z.strictObject({
  productId: preview.shape.productId,
  title: text(180),
  description: text(4000),
  metaTitle: text(120),
  metaDescription: text(320),
});
const copyPreviewName = "preview_product_copy",
  copyApplyName = "apply_product_copy";
export const copyTools = [
  {
    name: copyPreviewName,
    description:
      "Preview an existing product's name, plain text description, SEO title and meta description together using the Admin form. All four fields are required. Show all changes before approval.",
    scope: "products.read",
    write: false,
    input: copyPreview,
  },
  {
    name: copyApplyName,
    description:
      "Save a single approved product copy preview after Windows confirmation and verify all four fields. Never retry an unverified save.",
    scope: "products.write",
    write: true,
    input: apply,
  },
];
const accessName = "get_product_seo_access",
  previewName = "preview_product_seo",
  applyName = "apply_product_seo";
export const seoTools = [
  {
    name: accessName,
    description:
      "Check current product read and update permissions. Does not attempt a write.",
    scope: "store.read",
    write: false,
    input: z.strictObject({}),
  },
  {
    name: previewName,
    description:
      "Preview one product's SEO title (1–120) and/or meta description (1–320). Use requestFormat admin only on request to resubmit the existing Admin form with both SEO fields. Default minimal. Show before and after. Only the latest preview is valid for five minutes.",
    scope: "products.read",
    write: false,
    input: preview,
  },
  {
    name: applyName,
    description:
      "Save the exact SEO preview only after explicit merchant approval in chat and the Windows review dialog. Single use. Check Admin before retrying an uncertain result.",
    scope: "products.write",
    write: true,
    input: apply,
  },
];
export const seoMutation =
  "mutation UpdateProductSeo($input:EditProduct!){ editProduct(input:$input){ _id } }";
const metadata = z.object({
  metaTitle: z.string().nullable(),
  metaDescription: z.string().nullable(),
});
const product = metadata.extend({
  id: z.string(),
  title: z.string().nullable(),
  status: z.enum(["active", "draft"]),
  updatedAt: z.string().min(1),
});
type Review = {
  copy?: {
    before: { title: string; description: string | null };
    after: { title: string; description: string };
  };
  requestFormat: "admin" | "minimal";
  store: string;
  storeId: string;
  productId: string;
  title: string | null;
  status: string;
  revision: string;
  before: z.infer<typeof metadata>;
  after: z.infer<typeof metadata>;
};
type Approval = (review: Review, signal: AbortSignal) => Promise<boolean>;
export const errors = {
  SEO_FORM: "Cannot verify all fields for the Admin form. No update was sent.",
  SEO_PERMISSION: "Both read_product and update_product are required.",
  SEO_REVISION: "A verified product revision is required.",
  SEO_NO_CHANGE: "Supply at least one changed field.",
  SEO_PREVIEW: "Preview expired, consumed or missing. Review a new preview.",
  SEO_BUSY: "Another product edit is under review.",
  SEO_CANCELLED: "The change was cancelled. No update was sent.",
  SEO_APPROVAL_CHANGED:
    "Local approval settings changed. Restart the connector. No update was sent.",
  SEO_REVIEW_TIMEOUT: "The Windows review timed out. No update was sent.",
  SEO_REVIEW_FAILED:
    "Windows could not complete the review. No update was sent.",
  SEO_DENIED:
    "Graph denied editProduct without identifying the missing permission.",
  SEO_TOKEN_INVALID: "Graph rejected the store token on the save request.",
  SEO_UNAUTHENTICATED: "Graph requires authentication for editProduct.",
  SEO_HTTP_FORBIDDEN:
    "The save returned HTTP 403 without a more specific Graph error.",
  SEO_UPDATE_PRODUCT_DENIED:
    "Graph denied update_product after the same user and store both reported it. Ask Soppiya to check editProduct authorization for this session.",
  SEO_OTHER_PERMISSION_DENIED:
    "Graph denied a separate permission while processing editProduct.",
  SEO_STORE_PERMISSION:
    "Store-level access does not confirm both product permissions.",
  SEO_RATE_LIMIT:
    "Graph rate-limited the save. Check the product before retrying.",
  SEO_META_DESCRIPTION:
    "Graph reported an error involving the meta description.",
  SEO_META_TITLE: "Graph reported an error involving the SEO title.",
  SEO_CURSOR: "Graph could not accept the product reference.",
  SEO_INPUT: "Graph rejected the editProduct input.",
  SEO_GRAPH_ERROR:
    "Graph returned an error on editProduct. Check the product before retrying.",
  SEO_RESULT:
    "The editProduct result did not match the approved product and metadata. Check the product before retrying.",
  SEO_READBACK:
    "Graph acknowledged the edit but a fresh read could not verify the saved result. Check the product before retrying.",
  SEO_STALE: "Product or store changed after preview. Review a new preview.",
  SEO_UNKNOWN:
    "Save could not be verified. Check the product in Soppiya Admin before retrying.",
};
function fail(code: keyof typeof errors): never {
  throw new GraphError(code, errors[code]);
}

export class SeoWriteError extends GraphError {
  constructor(
    code: keyof typeof errors,
    public readonly httpStatus: number | undefined,
  ) {
    super(code, errors[code]);
  }
}

// Classify in memory only. Graph messages can contain request values and secrets.
function classifyGraphErrors(list: unknown[], status: number): never {
  const diagnostic = list
    .slice(0, 4)
    .map((item) => {
      const e = z
        .object({
          message: z.string().optional(),
          extensions: z
            .object({
              code: z.string().optional(),
              permission: z.string().optional(),
            })
            .nullish(),
        })
        .safeParse(item);
      if (!e.success) return "";
      return [
        e.data.message,
        e.data.extensions?.code,
        e.data.extensions?.permission,
      ]
        .join(" ")
        .slice(0, 2048);
    })
    .join(" ");
  if (
    /\b(?:invalid|expired|missing) token\b|token (?:not found|expired|invalid)/i.test(
      diagnostic,
    )
  )
    fail("SEO_TOKEN_INVALID");
  if (/unauthenticated|unauthorized/i.test(diagnostic))
    fail("SEO_UNAUTHENTICATED");
  if (/permission[ _]denied|access[ _]denied|forbidden/i.test(diagnostic)) {
    if (/\bupdate_product\b/i.test(diagnostic))
      fail("SEO_UPDATE_PRODUCT_DENIED");
    if (/\b(?:update|create|read|delete|edit)_[a-z]+\b/i.test(diagnostic))
      fail("SEO_OTHER_PERMISSION_DENIED");
  }
  if (/forbidden|permission[ _]denied|access[ _]denied/i.test(diagnostic))
    fail("SEO_DENIED");
  if (status === 401) fail("SEO_UNAUTHENTICATED");
  if (status === 403) fail("SEO_HTTP_FORBIDDEN");
  if (/meta_?description/i.test(diagnostic)) fail("SEO_META_DESCRIPTION");
  if (/meta_?title/i.test(diagnostic)) fail("SEO_META_TITLE");
  if (/cursor|product not found/i.test(diagnostic)) fail("SEO_CURSOR");
  if (/validation|bad_user_input|invalid input|is required/i.test(diagnostic))
    fail("SEO_INPUT");
  fail("SEO_GRAPH_ERROR");
}

// An MCP argument cannot authorize the native review. No credentials or product
// text in command-line arguments, and no inherited Graph credentials in the child.
export const approveWindows: Approval = async (review, signal) => {
  const exe = process.env.SOPPIYA_REVIEW_PWSH;
  if (signal.aborted) return false;
  if (process.platform !== "win32" || !exe) fail("SEO_REVIEW_FAILED");
  return new Promise<boolean>((resolve, reject) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        /^(systemroot|windir|temp|tmp|localappdata|appdata|userprofile|programfiles|programdata|systemdrive)$/i.test(
          k,
        ),
      ),
    );
    const child = spawn(
      exe,
      [
        "-NoProfile",
        "-NoLogo",
        "-NonInteractive",
        "-STA",
        "-File",
        fileURLToPath(new URL("./Review-SEO.ps1", import.meta.url)),
      ],
      {
        windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"],
        env,
        signal,
      },
    );
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      child.kill();
    }, 180000);
    const unavailable = () => {
      clearTimeout(timer);
      if (signal.aborted) return resolve(false);
      const code = expired ? "SEO_REVIEW_TIMEOUT" : "SEO_REVIEW_FAILED";
      reject(new GraphError(code, errors[code]));
    };
    child.once("error", unavailable);
    child.stdin.on("error", () => {
      child.kill();
      unavailable();
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (expired || (code !== 10 && code !== 20)) return unavailable();
      resolve(code === 10 && !signal.aborted);
    });
    child.stdin.end(JSON.stringify(review), "utf8");
  });
};

export function createSeoSession(
  storeId: string,
  token: string,
  fetcher: typeof fetch,
  approve: Approval = approveWindows,
  enableCopy = false,
  chatApproval: (id: string) => boolean = () => false,
) {
  const reader = new GraphReader(storeId, token, fetcher);
  const chatMode = chatApproval(storeId);
  async function access() {
    const { store, whoami } = await reader.verifiedIdentity(true);
    if (chatMode && !chatApproval(storeId)) fail("SEO_APPROVAL_CHANGED");
    const permissions = whoami.permissions ?? [];
    const read = permissions.includes("read_product"),
      update = permissions.includes("update_product");
    if (store.name.includes(token))
      throw new GraphError("GRAPH_UNAVAILABLE", "Unsafe result.");
    return {
      store: store.name,
      actor: whoami.type,
      read_product: read,
      update_product: update,
      storeReadProduct: store.permissions?.includes("read_product") ?? null,
      storeUpdateProduct: store.permissions?.includes("update_product") ?? null,
      canRequestSeoUpdate: !!(
        read &&
        update &&
        store.permissions?.includes("read_product") &&
        store.permissions.includes("update_product")
      ),
      requiresWindowsApproval: !chatMode,
      approvalMode: chatMode ? "chat" : "windows",
    };
  }
  function requireProductAccess(a: Awaited<ReturnType<typeof access>>) {
    if (!a.read_product || !a.update_product) fail("SEO_PERMISSION");
    if (!a.canRequestSeoUpdate) fail("SEO_STORE_PERMISSION");
  }
  async function snapshot(productId: string) {
    const raw = await runDirect(
      storeId,
      token,
      "get_product",
      { productId },
      fetcher,
    );
    const parsed = product.safeParse(raw);
    if (!parsed.success) fail("SEO_REVISION");
    const p = parsed.data;
    return {
      productId: p.id,
      title: p.title,
      status: p.status,
      revision: p.updatedAt,
      before: metadata.parse(p),
    };
  }
  type Form = Awaited<ReturnType<typeof readAdminForm>>;
  async function currentForm(state: Awaited<ReturnType<typeof snapshot>>) {
    const f = await readAdminForm(storeId, token, state.productId, fetcher);
    if (
      f.revision !== state.revision ||
      f.input.title !== state.title ||
      f.input.status !== state.status ||
      !isDeepStrictEqual(f.before, state.before)
    )
      fail("SEO_STALE");
    return f;
  }
  let pending:
    | { previewId: string; expires: number; review: Review; form?: Form }
    | undefined;
  let saving = false;
  return {
    chatMode,
    handles: (name: string) =>
      name === "get_store_context" ||
      seoTools.some((t) => t.name === name) ||
      (enableCopy && copyTools.some((t) => t.name === name)),
    async run(name: string, raw: unknown, signal: AbortSignal) {
      if (name === "get_store_context" || name === accessName) {
        z.strictObject({}).parse(raw);
        const a = await access();
        return name === accessName
          ? a
          : {
              id: storeId,
              name: a.store,
              source: "Soppiya Graph",
              readOnly: !a.canRequestSeoUpdate,
              writeTools: a.canRequestSeoUpdate
                ? enableCopy
                  ? [applyName, copyApplyName]
                  : [applyName]
                : [],
            };
      }
      if (saving) fail("SEO_BUSY");
      if (name === previewName || (enableCopy && name === copyPreviewName)) {
        const proposed =
          name === copyPreviewName ? copyPreview.parse(raw) : undefined;
        const args = proposed
          ? { ...proposed, requestFormat: "admin" as const }
          : preview.parse(raw);
        const a = await access();
        requireProductAccess(a);
        const state = await snapshot(args.productId);
        const { before } = state;
        const after = {
          metaTitle: args.metaTitle ?? before.metaTitle,
          metaDescription: args.metaDescription ?? before.metaDescription,
        };
        const requestFormat = args.requestFormat ?? "minimal";
        const form =
          requestFormat === "admin" ? await currentForm(state) : undefined;
        if (proposed && !form) fail("SEO_FORM");
        const copy =
          proposed && form
            ? {
                before: {
                  title: form.input.title,
                  description: form.input.description,
                },
                after: {
                  title: proposed.title,
                  description: proposed.description,
                },
              }
            : undefined;
        if (
          (!copy || isDeepStrictEqual(copy.before, copy.after)) &&
          after.metaTitle === before.metaTitle &&
          after.metaDescription === before.metaDescription
        )
          fail("SEO_NO_CHANGE");
        const review: Review = {
          ...(copy ? { copy } : {}),
          store: a.store,
          storeId,
          ...state,
          after,
          requestFormat,
        };
        if (JSON.stringify(review).includes(JSON.stringify(token).slice(1, -1)))
          throw new GraphError("GRAPH_UNAVAILABLE", "Unsafe result.");
        if (signal.aborted || saving) fail("SEO_CANCELLED");
        pending = {
          previewId: randomUUID(),
          expires: Date.now() + 300000,
          review,
          form,
        };
        return {
          previewId: pending.previewId,
          expiresAt: new Date(pending.expires).toISOString(),
          ...review,
        };
      }
      if (name !== applyName && !(enableCopy && name === copyApplyName))
        fail("SEO_PREVIEW");
      const args = (chatMode ? chatApply : apply).parse(raw);
      const item = pending;
      if (
        !item ||
        Boolean(item.review.copy) !== (name === copyApplyName) ||
        args.previewId !== item.previewId ||
        Date.now() >= item.expires
      )
        fail("SEO_PREVIEW");
      pending = undefined;
      saving = true;
      try {
        const r = item.review;
        const verify = async () => {
          const current = await snapshot(r.productId);
          if (
            item.form &&
            !isDeepStrictEqual(await currentForm(current), item.form)
          )
            fail("SEO_STALE");
          const a = await access();
          requireProductAccess(a);
          if (a.store !== r.store) fail("SEO_STALE");
          if (
            current.revision !== r.revision ||
            current.title !== r.title ||
            current.status !== r.status ||
            current.before.metaTitle !== r.before.metaTitle ||
            current.before.metaDescription !== r.before.metaDescription
          )
            fail("SEO_STALE");
        };
        if (!chatMode) {
          await verify();
          if (signal.aborted || !(await approve(structuredClone(r), signal)))
            fail("SEO_CANCELLED");
        }
        await verify();
        if (signal.aborted) fail("SEO_CANCELLED");
        if (Date.now() >= item.expires) fail("SEO_PREVIEW");
        // EditProduct has no conditional version field. Narrow the race by checking
        // immediately before dispatch. The Admin form comes from the pinned product only.
        const input = item.form
          ? {
              ...item.form.input,
              ...(r.copy?.after ?? {}),
              meta_title: r.after.metaTitle,
              meta_description: r.after.metaDescription,
            }
          : {
              cursor: r.productId,
              ...(r.before.metaTitle !== r.after.metaTitle
                ? { meta_title: r.after.metaTitle }
                : {}),
              ...(r.before.metaDescription !== r.after.metaDescription
                ? { meta_description: r.after.metaDescription }
                : {}),
            };
        let failure: keyof typeof errors = "SEO_UNKNOWN";
        let httpStatus: number | undefined;
        try {
          const response = await fetcher("https://graph.soppiya.com/", {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(10000),
            headers: {
              Authorization: token,
              "Content-Type": "application/json",
              Accept: "application/json",
              ...(item.form ? formHeaders : {}),
            },
            body: JSON.stringify({
              ...(item.form
                ? { operationName: "EditProduct", query: adminEditProduct }
                : { query: seoMutation }),
              variables: { input },
            }),
          });
          httpStatus = response.status;
          if (response.status === 401) failure = "SEO_UNAUTHENTICATED";
          if (response.status === 403) failure = "SEO_HTTP_FORBIDDEN";
          if (response.status === 429) failure = "SEO_RATE_LIMIT";
          const data = await decode(response, (list) =>
            classifyGraphErrors(list, response.status),
          );
          failure = "SEO_RESULT";
          if (r.copy)
            z.object({
              title: z.literal(r.copy.after.title),
              description: z.literal(r.copy.after.description),
            }).parse(data.editProduct);
          if (item.form)
            z.object({
              _id: z.literal(r.productId),
              meta_title: z.literal(r.after.metaTitle),
              meta_description: z.literal(r.after.metaDescription),
            }).parse(data.editProduct);
          z.object({
            _id: z.literal(r.productId),
            store: z.object({ _id: z.literal(storeId) }).optional(),
            meta_title: z.literal(r.after.metaTitle).optional(),
            meta_description: z.literal(r.after.metaDescription).optional(),
          }).parse(data.editProduct);
          failure = "SEO_READBACK";
          const saved = await snapshot(r.productId);
          if (item.form) {
            try {
              const afterForm = await currentForm(saved);
              const expected = {
                ...item.form.unchanged,
                input: { ...item.form.input, ...(r.copy?.after ?? {}) },
              };
              if (!isDeepStrictEqual(afterForm.unchanged, expected))
                fail("SEO_READBACK");
            } catch {
              fail("SEO_READBACK");
            }
          }
          if (
            saved.before.metaTitle !== r.after.metaTitle ||
            saved.before.metaDescription !== r.after.metaDescription ||
            saved.status !== r.status ||
            saved.title !== (r.copy?.after.title ?? r.title)
          )
            fail("SEO_READBACK");
          return {
            verified: true,
            requestFormat: r.requestFormat,
            store: r.store,
            productId: r.productId,
            revision: saved.revision,
            ...(r.copy?.after ?? {}),
            ...saved.before,
          };
        } catch (e) {
          if (e instanceof GraphError && Object.hasOwn(errors, e.code))
            failure = e.code as keyof typeof errors;
          throw new SeoWriteError(failure, httpStatus);
        }
      } finally {
        saving = false;
      }
    },
  };
}
