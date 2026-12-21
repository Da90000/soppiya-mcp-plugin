import test from "node:test";
import assert from "node:assert/strict";
import {
  createMetadataSession,
  metadataTools,
} from "../dist/desktop/metadata.js";
import { desktopOperations } from "../dist/operations.js";
import { buildClientSchema, validate, parse } from "graphql";
import { readFileSync } from "node:fs";
const path =
  "../Soppiya Graph/01-source-snapshots/2026-10-05/schema-introspection.json";
const schema = buildClientSchema(JSON.parse(readFileSync(path, "utf8")).data);
const def = {
  name: "Details",
  fields: [{ key: "title", name: "Title", type: "single_line_text" }],
  is_public: true,
};
function fixture() {
  const perms = [
    "read_product",
    "read_metaobject",
    "read_metafield",
    "update_product",
    "create_metaobject",
    "create_metafield",
  ];
  const store = { _id: "shop", name: "Fixture", permissions: perms };
  const own = { store: { _id: "shop" }, updatedAt: "1" };
  const product = {
    ...own,
    _id: "p",
    title: "Test",
    handle: "test",
    status: "active",
    vendor: null,
    type: null,
    description: null,
    category: null,
    media: [],
    tags: [],
    option1: null,
    option2: null,
    option3: null,
    template: null,
    meta_title: null,
    meta_description: null,
    meta_tags: null,
    metafields: [{ metafield: { ...own, _id: "other" }, value: ["keep"] }],
  };
  const db = {
    metaobjects: [],
    metafields: [],
    metaobjectEntries: [],
    product,
    perms,
    allowed: true,
    writes: 0,
  };
  const fetcher = async (url, init) => {
    assert.equal(url, "https://graph.soppiya.com/");
    assert.equal(init.redirect, "error");
    const { query, variables: v } = JSON.parse(init.body);
    assert.deepEqual(
      validate(schema, parse(query)).map((e) => e.message),
      [],
    );
    const send = (data) => Response.json({ data });
    if (query.startsWith("query ProductAccess"))
      return send({
        store,
        whoami: { type: "USER", store, permissions: perms },
      });
    if (query.startsWith("query ProductFormForSeo")) return send({ product });
    for (const key of ["metaobjectEntries", "metaobjects", "metafields"]) {
      if (query.includes("{" + key + "("))
        return send({
          [key]: {
            edges: db[key].map((node) => ({ node })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        });
    }
    const a = v.input;
    db.writes++;
    const out = { ...own, _id: "id" + db.writes };
    if (query.includes("addMetaobjectEntry(")) {
      db.metaobjectEntries.push({
        ...out,
        ...a,
        metaobject: db.metaobjects[0],
      });
      return send({ addMetaobjectEntry: out });
    }
    if (query.includes("addMetaobject(")) {
      db.metaobjects.push({ ...out, ...a });
      return send({ addMetaobject: out });
    }
    if (query.includes("addMetafield(")) {
      db.metafields.push({
        ...out,
        ...a,
        metaobject_reference: db.metaobjects[0],
      });
      return send({ addMetafield: out });
    }
    if (query.includes("editProduct(")) {
      assert.deepEqual(Object.keys(a).sort(), ["cursor", "metafields"]);
      if (!db.ignore)
        product.metafields = a.metafields.map((x) => ({
          metafield: { ...own, _id: x.metafield },
          value: x.value,
        }));
      return send({ editProduct: product });
    }
    throw Error("unknown operation");
  };
  const { run } = createMetadataSession(
    "shop",
    "offline-very-long-token",
    fetcher,
    () => db.allowed,
  );
  const apply = ({ previewId }) =>
    run("apply_product_metadata", {
      previewId,
      confirmed: true,
      confirmedInChat: true,
    });
  const save = async (name, args) => apply(await run("preview_" + name, args));
  const setup = async () => {
    const o = await save("create_metaobject", def);
    const f = await save("create_metafield", {
      name: "Details",
      key: "details",
      entry: "single",
      metaobject_reference: o.id,
      is_public: true,
    });
    const e = await save("create_metaobject_entry", {
      metaobject: o.id,
      title: "Test",
      fields: [{ key: "title", value: "Example" }],
    });
    return { productId: "p", links: [{ metafield: f.id, value: [e.id] }] };
  };
  return { db, run, apply, save, setup };
}
test("metadata registration requires explicit mode and trusted policy", () => {
  for (const [mode, policy] of [
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const tools = desktopOperations(false, false, policy, mode);
    assert.equal(
      tools.filter((x) => metadataTools.includes(x)).length,
      mode && policy ? 6 : 0,
    );
  }
});
test("verified create and link preserves unrelated product data", async () => {
  const { db, run, save, setup } = fixture();
  const links = await setup();
  assert.equal((await save("link_product_metafields", links)).verified, true);
  const current = await run("get_product_metadata", {
    productId: "p",
    metaobject: "id1",
  });
  assert.deepEqual(current.product.metafields, [
    { metafield: "other", value: ["keep"] },
    ...links.links,
  ]);
  assert.equal(current.entries.length, 1);
  await assert.rejects(save("link_product_metafields", links), {
    code: "META_CONFLICT",
  });
  await assert.rejects(save("create_metaobject", def), {
    code: "META_CONFLICT",
  });
  assert.equal(db.writes, 4);
});
test("stale changes, wrong references, foreign ownership and replay cannot write", async () => {
  const { db, run, apply, setup } = fixture();
  const links = await setup();
  const p = await run("preview_link_product_metafields", links);
  db.product.updatedAt = "2";
  await assert.rejects(apply(p), { code: "META_STALE" });
  await assert.rejects(apply(p), { code: "META_STALE" });
  const bad = structuredClone(links);
  bad.links[0].value = ["wrong"];
  await assert.rejects(run("preview_link_product_metafields", bad), {
    code: "META_INVALID",
  });
  db.metaobjectEntries[0].store = { _id: "foreign" };
  await assert.rejects(run("preview_link_product_metafields", links), {
    code: "META_INVALID",
  });
  assert.equal(db.writes, 3);
});
test("a revoked permission or policy blocks apply", async () => {
  for (const policy of [false, true]) {
    const { db, run, apply } = fixture();
    const p = await run("preview_create_metaobject", def);
    if (policy) db.allowed = false;
    else db.perms.splice(db.perms.indexOf("create_metaobject"), 1);
    await assert.rejects(apply(p), { code: "FORBIDDEN" });
    assert.equal(db.writes, 0);
  }
});
test("failed readback consumes preview without retry", async () => {
  const { db, run, apply, setup } = fixture();
  const links = await setup();
  db.ignore = true;
  const p = await run("preview_link_product_metafields", links);
  await assert.rejects(apply(p), { code: "META_UNVERIFIED" });
  await assert.rejects(apply(p), { code: "META_STALE" });
  assert.equal(db.writes, 4);
});
