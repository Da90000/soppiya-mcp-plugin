import test from "node:test";
import assert from "node:assert/strict";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createDesktopServer } from "../dist/desktop.js";
import { seoMutation } from "../dist/desktopSeo.js";
import { adminEditProduct, formQuery } from "../dist/adminProductForm.js";
import { buildClientSchema, parse, validate } from "graphql";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { matchesChatApproval } from "../dist/desktop/approval.js";

const token = "synthetic-authorization-value";
const store = { _id: "test-shop", name: "Demo" };
const preview = { productId: "p1", metaTitle: "ঢাকা | New title" };
async function fixture(t, enableCopy = false, chatApproval) {
  const s = {
    actor: {
      store,
      type: "USER",
      app_permission: "all",
      permissions: ["read_product", "update_product"],
    },
    product: {
      _id: "p1",
      store,
      title: "Synthetic",
      status: "active",
      description: null,
      tags: [],
      updatedAt: "v1",
      meta_title: null,
      meta_description: "Existing",
      media: [
        { _id: "m1", store },
        { _id: "m2", store },
      ],
      metafields: [
        { metafield: { _id: "field", store }, value: ["one", "two"] },
      ],
      type: "",
      vendor: "Vendor",
      handle: "synthetic",
      template: "product",
      option1: "Size",
      option2: null,
      option3: null,
      category: null,
      meta_tags: [],
    },
    writes: [],
    storePermissions: ["read_product", "update_product"],
    history: [],
    reviews: [],
    approve: () => true,
  };
  const fetcher = async (url, init) => {
    assert.equal(url, "https://graph.soppiya.com/");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, token);
    const { query, variables } = JSON.parse(init.body);
    s.history.push(query.split(/[ (]/)[1]);
    const reply = (data) => Response.json({ data });
    if (query.startsWith("query ProductAccess "))
      return reply({
        store: { ...store, permissions: s.storePermissions },
        whoami: s.actor,
      });
    if (query.startsWith("query StoreIdentity "))
      return reply({ store, whoami: s.actor });
    if (query.startsWith("query ProductDetail(")) {
      assert.equal(variables.id, "p1");
      return reply({ product: s.product });
    }
    if (query === formQuery) {
      assert.equal(variables.id, s.product._id);
      return reply({ product: s.product });
    }
    if (query === adminEditProduct) {
      assert.equal(JSON.parse(init.body).operationName, "EditProduct");
      assert.equal(init.headers["apollo-require-preflight"], "true");
      assert.equal(
        init.headers.Accept,
        "application/graphql-response+json,application/json;q=0.9",
      );
      assert.ok(
        !Object.keys(init.headers).some((k) =>
          /^(origin|cookie|referer)$/i.test(k),
        ),
      );
    } else assert.equal(query, seoMutation);
    s.writes.push(variables);
    if (s.reject) return s.reject();
    if (s.uncertain) throw Error(token);
    const { cursor, ...patch } = variables.input;
    assert.equal(cursor, s.product._id);
    const next = {
      ...s.product,
      ...patch,
      media: s.product.media,
      metafields: s.product.metafields,
      updatedAt: "v2",
    };
    if (s.changedAfter) next.handle = "changed";
    if (!s.staleReadback) s.product = next;
    return reply({
      editProduct: s.foreignResult
        ? { ...next, store: { _id: "other" } }
        : query === adminEditProduct
          ? { ...next, image: { url: "sensitive-link" } }
          : { _id: next._id },
    });
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(
    () =>
      createDesktopServer(
        store._id,
        token,
        fetcher,
        true,
        async (r) => {
          s.reviews.push(r);
          return s.approve(r);
        },
        enableCopy,
        chatApproval,
      ),
    { transport: b },
  );
  const client = new Client({ name: "offline-review", version: "1" });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await client.connect(a);
  s.client = client;
  s.call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!JSON.stringify(r).includes(token));
    return r.structuredContent ?? { ok: false };
  };
  s.preview = async (args = preview) => {
    const r = await s.call("preview_product_seo", args);
    assert.ok(r.ok, JSON.stringify(r));
    return r.result;
  };
  s.apply = (p, extra = {}) =>
    s.call("apply_product_seo", {
      previewId: p.previewId,
      confirmed: true,
      ...extra,
    });
  return s;
}
test("SEO is the only opt-in write, preview binds exact changes and readback verifies them", async (t) => {
  const s = await fixture(t);
  const { tools } = await s.client.listTools();
  assert.equal(tools.length, 20);
  assert.equal(
    tools.find((x) => x.name === "get_product_sales_report")?.annotations
      ?.readOnlyHint,
    true,
  );
  assert.deepEqual(
    tools.filter((x) => !x.annotations.readOnlyHint).map((x) => x.name),
    ["apply_product_seo"],
  );
  assert.equal(
    tools.find((x) => x.name === "apply_product_seo").annotations
      .destructiveHint,
    true,
  );
  assert.equal((await s.call("get_store_context")).result.readOnly, false);
  const p = await s.preview();
  assert.equal(p.before.metaTitle, null);
  assert.equal(p.after.metaDescription, "Existing");
  assert.equal(s.writes.length, 0);
  assert.equal((await s.apply(p)).result.verified, true);
  assert.equal(s.reviews[0].after.metaTitle, preview.metaTitle);
  assert.deepEqual(s.writes, [
    { input: { cursor: "p1", meta_title: preview.metaTitle } },
  ]);
  assert.equal((await s.apply(p)).error.code, "SEO_PREVIEW");
  assert.equal(s.writes.length, 1);
  const second = await s.preview({
    productId: "p1",
    metaDescription: "Updated",
  });
  assert.ok((await s.apply(second)).ok);
  assert.deepEqual(s.writes[1].input, {
    cursor: "p1",
    meta_description: "Updated",
  });
});
test("permission checks, store isolation and no-op or invalid inputs fail closed", async (t) => {
  const s = await fixture(t);
  for (const args of [
    { ...preview, price: 1 },
    { ...preview, storeId: "other" },
    { ...preview, metaTitle: "<b>bad</b>" },
    { ...preview, metaTitle: " " },
    { ...preview, metaDescription: "x".repeat(321) },
    { productId: "p1" },
  ]) {
    assert.equal((await s.call("preview_product_seo", args)).ok, false);
  }
  s.actor.permissions = ["read_product"];
  assert.equal(
    (await s.call("get_product_seo_access")).result.canRequestSeoUpdate,
    false,
  );
  assert.equal((await s.call("get_store_context")).result.readOnly, true);
  assert.equal(
    (await s.call("preview_product_seo", preview)).error.code,
    "SEO_PERMISSION",
  );
  s.actor.permissions.push("update_product");
  s.product.store = { _id: "other" };
  assert.equal(
    (await s.call("preview_product_seo", preview)).error.code,
    "FORBIDDEN",
  );
  s.actor.store = { _id: "other" };
  assert.equal(
    (await s.call("get_product_seo_access")).error.code,
    "FORBIDDEN",
  );
  assert.equal(s.writes.length, 0);
});
test("apply requires the latest preview, exact schema, same session, and an independent approval", async (t) => {
  const s = await fixture(t),
    other = await fixture(t);
  const old = await s.preview(),
    p = await s.preview();
  assert.equal((await s.apply(old)).error.code, "SEO_PREVIEW");
  assert.equal((await other.apply(p)).error.code, "SEO_PREVIEW");
  for (const extra of [
    { confirmed: false },
    { metaTitle: "override" },
    { productId: "wrong" },
  ])
    assert.equal((await s.apply(p, extra)).ok, false);
  assert.equal(s.reviews.length, 0);
  s.approve = () => false;
  assert.equal((await s.apply(p)).error.code, "SEO_CANCELLED");
  assert.equal((await s.apply(p)).error.code, "SEO_PREVIEW");
  assert.equal(s.writes.length, 0);
});
test("preview expires and a changed revision cancels before the dialog", async (t) => {
  const s = await fixture(t);
  const p = await s.preview();
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 310000);
  assert.equal((await s.apply(p)).error.code, "SEO_PREVIEW");
  const q = await s.preview();
  s.product.updatedAt = "v3";
  assert.equal((await s.apply(q)).error.code, "SEO_STALE");
  assert.equal(s.reviews.length, 0);
  assert.equal(s.writes.length, 0);
});
for (const mode of ["revoked", "changed", "expired"]) {
  test("rechecks " + mode + " after desktop review", async (t) => {
    const s = await fixture(t);
    s.approve = () => {
      if (mode === "revoked") s.actor.permissions.pop();
      if (mode === "changed") s.product.meta_title = "Another admin";
      if (mode === "expired") {
        const now = Date.now();
        t.mock.method(Date, "now", () => now + 310000);
      }
      return true;
    };
    assert.equal(
      (await s.apply(await s.preview())).error.code,
      {
        revoked: "SEO_PERMISSION",
        changed: "SEO_STALE",
        expired: "SEO_PREVIEW",
      }[mode],
    );
    assert.equal(s.writes.length, 0);
  });
}
for (const mode of ["uncertain", "foreignResult", "staleReadback"]) {
  test("never retries or reports success on " + mode, async (t) => {
    const s = await fixture(t);
    s[mode] = true;
    const p = await s.preview();
    assert.equal(
      (await s.apply(p)).error.code,
      {
        uncertain: "SEO_UNKNOWN",
        foreignResult: "SEO_RESULT",
        staleReadback: "SEO_READBACK",
      }[mode],
    );
    assert.equal((await s.apply(p)).error.code, "SEO_PREVIEW");
    assert.equal(s.writes.length, 1);
  });
}
for (const [expected, status, message] of [
  ["SEO_HTTP_FORBIDDEN", 403, "Denied"],
  ["SEO_UNAUTHENTICATED", 401, "unauthenticated"],
  ["SEO_TOKEN_INVALID", 200, "Invalid token"],
  ["SEO_UPDATE_PRODUCT_DENIED", 200, "update_product permission denied"],
  ["SEO_UPDATE_PRODUCT_DENIED", 403, "update_product permission denied"],
  ["SEO_OTHER_PERMISSION_DENIED", 200, "read_variant permission denied"],
  ["SEO_DENIED", 200, "permission denied"],
  ["SEO_INPUT", 400, "validation failed"],
  ["SEO_META_DESCRIPTION", 422, "invalid meta_description"],
  ["SEO_META_TITLE", 200, "invalid meta_title"],
  ["SEO_RATE_LIMIT", 429, "retry later"],
  ["SEO_GRAPH_ERROR", 200, "unexpected"],
]) {
  test(
    "classifies " +
      status +
      " " +
      expected +
      " without exposing the upstream body",
    async (t) => {
      const s = await fixture(t);
      s.reject = () =>
        Response.json(
          { data: null, errors: [{ message: message + " " + token }] },
          { status },
        );
      const p = await s.preview();
      const result = await s.apply(p);
      assert.equal(result.error.code, expected);
      assert.equal(result.error.httpStatus, status);
      assert.equal((await s.apply(p)).error.code, "SEO_PREVIEW");
      assert.equal(s.writes.length, 1);
    },
  );
}
test("checks store and actor permissions immediately before saving and reads metadata separately", async (t) => {
  const s = await fixture(t);
  const p = await s.preview();
  const saved = await s.apply(p);
  assert.equal(saved.result.verified, true);
  assert.deepEqual(s.history.slice(-4), [
    "ProductAccess",
    "UpdateProductSeo",
    "StoreIdentity",
    "ProductDetail",
  ]);
  assert.match(seoMutation, /editProduct\(input:\$input\)\{ _id \}/);
});
test("a store-level revocation during review blocks the request even if the user still has update_product", async (t) => {
  const s = await fixture(t);
  s.approve = () => {
    s.storePermissions = ["read_product"];
    return true;
  };
  const p = await s.preview();
  assert.equal((await s.apply(p)).error.code, "SEO_STORE_PERMISSION");
  assert.equal(s.writes.length, 0);
});
test("a debug stack does not determine the authorization result", async (t) => {
  const s = await fixture(t);
  s.reject = () =>
    Response.json({
      errors: [
        {
          message: "validation failed",
          extensions: { stacktrace: ["ForbiddenError"] },
        },
      ],
    });
  assert.equal((await s.apply(await s.preview())).error.code, "SEO_INPUT");
});
const adminArgs = {
  ...preview,
  metaDescription: "New snippet",
  requestFormat: "admin",
};
test("Admin format sends the same product form fields using only server-owned values", async (t) => {
  const s = await fixture(t),
    p = await s.preview(adminArgs);
  assert.equal(p.requestFormat, "admin");
  assert.ok(!JSON.stringify(p).includes("metafields"));
  const result = await s.apply(p);
  assert.equal(result.result.verified, true);
  assert.ok(!JSON.stringify(result).includes("sensitive-link"));
  assert.deepEqual(s.writes, [
    {
      input: {
        cursor: "p1",
        description: null,
        handle: "synthetic",
        media: ["m1", "m2"],
        metafields: [{ metafield: "field", value: ["one", "two"] }],
        option1: "Size",
        option2: null,
        option3: null,
        status: "active",
        template: "product",
        title: "Synthetic",
        type: "",
        vendor: "Vendor",
        meta_title: preview.metaTitle,
        meta_description: "New snippet",
      },
    },
  ]);
  assert.equal((await s.apply(p)).error.code, "SEO_PREVIEW");
});
test("Admin format does not accept injected fields or missing and foreign references", async (t) => {
  const s = await fixture(t);
  assert.equal(
    (await s.call("preview_product_seo", { ...adminArgs, media: ["other"] }))
      .ok,
    false,
  );
  s.product.media[0].store = { _id: "foreign" };
  assert.equal(
    (await s.call("preview_product_seo", adminArgs)).error.code,
    "FORBIDDEN",
  );
  s.product.media = [];
  delete s.product.handle;
  assert.equal(
    (await s.call("preview_product_seo", adminArgs)).error.code,
    "SEO_FORM",
  );
  assert.equal(s.writes.length, 0);
});
test("Admin format refuses a changed media order even when revision is unchanged", async (t) => {
  const s = await fixture(t),
    p = await s.preview(adminArgs);
  s.approve = () => {
    s.product.media.reverse();
    return true;
  };
  assert.equal((await s.apply(p)).error.code, "SEO_STALE");
  assert.equal(s.writes.length, 0);
});
test("Admin format detects unexpected changes to other saved fields", async (t) => {
  const s = await fixture(t);
  s.changedAfter = true;
  assert.equal(
    (await s.apply(await s.preview(adminArgs))).error.code,
    "SEO_READBACK",
  );
  assert.equal(s.writes.length, 1);
});
test("Admin format never retries a denied save and still requires the Windows review", async (t) => {
  const s = await fixture(t);
  s.approve = () => false;
  assert.equal(
    (await s.apply(await s.preview(adminArgs))).error.code,
    "SEO_CANCELLED",
  );
  assert.equal(s.writes.length, 0);
  s.approve = () => true;
  s.reject = () =>
    Response.json({
      errors: [{ message: "update_product permission denied" }],
    });
  assert.equal(
    (await s.apply(await s.preview(adminArgs))).error.code,
    "SEO_UPDATE_PRODUCT_DENIED",
  );
  assert.equal(s.writes.length, 1);
});
const copyArgs = {
  productId: "p1",
  title: "New listing",
  description: "New description.",
  metaTitle: "New SEO title",
  metaDescription: "New snippet.",
};
const policyFor = (id) =>
  JSON.stringify({
    version: 1,
    installation: "local",
    storeIdSha256: createHash("sha256").update(id).digest("hex"),
  });
const localPolicy = (id) =>
  matchesChatApproval(policyFor(store._id), "local", id);
const chat = { confirmedInChat: true };
test("chat mode requires the exact installation and store, never a display name or client argument", async (t) => {
  for (const raw of [
    "",
    "{",
    "{}",
    policyFor("other"),
    policyFor(store.name),
    policyFor("*"),
  ]) {
    assert.equal(matchesChatApproval(raw, "local", store._id), false);
  }
  assert.equal(
    matchesChatApproval(policyFor(store._id), "unrelated", store._id),
    false,
  );
  const s = await fixture(t, true, (id) =>
    matchesChatApproval(policyFor("other"), "local", id),
  );
  assert.equal(
    (await s.call("get_product_seo_access")).result.requiresWindowsApproval,
    true,
  );
  const p = await s.preview();
  s.approve = () => false;
  assert.equal((await s.apply(p, chat)).ok, false);
  assert.equal((await s.apply(p)).error.code, "SEO_CANCELLED");
  assert.equal(s.reviews.length, 1);
  assert.equal(s.writes.length, 0);
});
test("chat command saves and verifies SEO without Windows, rejects older callers and replay", async (t) => {
  const s = await fixture(t, false, localPolicy);
  const access = (await s.call("get_product_seo_access")).result;
  assert.equal(access.approvalMode, "chat");
  assert.equal(access.requiresWindowsApproval, false);
  const p = await s.preview(adminArgs);
  assert.equal((await s.apply(p)).ok, false);
  assert.equal((await s.apply(p, { ...chat, confirmed: false })).ok, false);
  assert.equal(s.writes.length, 0);
  assert.equal((await s.apply(p, chat)).result.verified, true);
  assert.equal((await s.apply(p, chat)).error.code, "SEO_PREVIEW");
  assert.equal(s.writes.length, 1);
  assert.equal(s.reviews.length, 0);
});
test("chat command saves product copy without opening a window", async (t) => {
  const s = await fixture(t, true, localPolicy);
  const p = await s.call("preview_product_copy", copyArgs);
  const args = { previewId: p.result.previewId, confirmed: true };
  assert.equal((await s.call("apply_product_copy", args)).ok, false);
  assert.equal(s.writes.length, 0);
  assert.equal(
    (await s.call("apply_product_copy", { ...args, ...chat })).result.verified,
    true,
  );
  assert.equal(s.writes.length, 1);
  assert.equal(s.reviews.length, 0);
});
test("chat mode rechecks revision, permission, identity and local policy before writing", async (t) => {
  let active = true;
  const s = await fixture(t, false, (id) => active && localPolicy(id));
  let p = await s.preview();
  s.product.updatedAt = "v3";
  assert.equal((await s.apply(p, chat)).error.code, "SEO_STALE");
  p = await s.preview();
  s.actor.permissions.pop();
  assert.equal((await s.apply(p, chat)).error.code, "SEO_PERMISSION");
  s.actor.permissions.push("update_product");
  p = await s.preview();
  s.actor.store = { ...store, _id: "another" };
  assert.equal((await s.apply(p, chat)).error.code, "FORBIDDEN");
  s.actor.store = store;
  p = await s.preview();
  active = false;
  assert.equal((await s.apply(p, chat)).error.code, "SEO_APPROVAL_CHANGED");
  assert.equal(s.reviews.length, 0);
  assert.equal(s.writes.length, 0);
});
test("copy is opt-in and cannot be smuggled into SEO mode", async (t) => {
  const s = await fixture(t);
  assert.ok(
    !(await s.client.listTools()).tools.some((tool) =>
      tool.name.endsWith("_copy"),
    ),
  );
  assert.equal((await s.call("preview_product_seo", copyArgs)).ok, false);
  assert.equal(s.writes.length, 0);
});
test("approved copy changes exactly four fields, rechecks unchanged form values and cannot be replayed", async (t) => {
  const s = await fixture(t, true);
  const p = await s.call("preview_product_copy", copyArgs);
  assert.ok(p.ok);
  const { previewId, copy } = p.result;
  assert.deepEqual(copy.before, { title: "Synthetic", description: null });
  assert.deepEqual(copy.after, {
    title: copyArgs.title,
    description: copyArgs.description,
  });
  const args = { previewId, confirmed: true };
  assert.equal(
    (await s.call("apply_product_seo", args)).error.code,
    "SEO_PREVIEW",
  );
  assert.equal(s.writes.length, 0);
  const r = await s.call("apply_product_copy", args);
  assert.ok(r.result.verified);
  assert.deepEqual(s.reviews[0].copy, copy);
  assert.deepEqual(s.writes[0].input, {
    cursor: "p1",
    vendor: "Vendor",
    type: "",
    description: copyArgs.description,
    handle: "synthetic",
    media: ["m1", "m2"],
    metafields: [{ metafield: "field", value: ["one", "two"] }],
    option1: "Size",
    option2: null,
    option3: null,
    status: "active",
    template: "product",
    title: copyArgs.title,
    meta_title: copyArgs.metaTitle,
    meta_description: copyArgs.metaDescription,
  });
  assert.equal(
    (await s.call("apply_product_copy", args)).error.code,
    "SEO_PREVIEW",
  );
  assert.equal(s.writes.length, 1);
});
test("copy rejects additional fields and unsafe markup, enforces cancellation, stale descriptions and readback", async (t) => {
  const s = await fixture(t, true);
  for (const bad of [
    { price: 3 },
    { handle: "different" },
    { description: "<b>hidden</b>" },
    { title: " " },
  ]) {
    assert.equal(
      (await s.call("preview_product_copy", { ...copyArgs, ...bad })).ok,
      false,
    );
  }
  const trySave = async () => {
    const { result } = await s.call("preview_product_copy", copyArgs);
    return s.call("apply_product_copy", {
      previewId: result.previewId,
      confirmed: true,
    });
  };
  s.approve = () => false;
  assert.equal((await trySave()).error.code, "SEO_CANCELLED");
  s.approve = () => {
    s.product.description = "new edit";
    return true;
  };
  assert.equal((await trySave()).error.code, "SEO_STALE");
  assert.equal(s.writes.length, 0);
  s.approve = () => true;
  s.changedAfter = true;
  assert.equal((await trySave()).error.code, "SEO_READBACK");
  assert.equal(s.writes.length, 1);
});
const schemaPath =
  process.env.SOPPIYA_SCHEMA_PATH ??
  "../Soppiya Graph/01-source-snapshots/2026-10-05/schema-introspection.json";
test(
  "fixed editProduct operation matches the captured Graph schema",
  { skip: !existsSync(schemaPath) },
  () => {
    const schema = buildClientSchema(
      JSON.parse(readFileSync(schemaPath, "utf8")).data,
    );
    assert.deepEqual(validate(schema, parse(seoMutation)), []);
    assert.deepEqual(validate(schema, parse(adminEditProduct)), []);
    assert.deepEqual(validate(schema, parse(formQuery)), []);
    const fields = schema.getType("EditProduct").getFields();
    assert.equal(String(fields.cursor.type), "ID!");
    for (const field of ["meta_title", "meta_description"])
      assert.equal(String(fields[field].type), "String");
  },
);
