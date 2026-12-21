import { test } from "node:test";
import assert from "node:assert/strict";
import { runDirect } from "../dist/direct.js";
const store = { _id: "abc", name: "Test" },
  missing = { _id: null },
  foreign = { _id: "other" };
const product = { _id: "product", store, title: "Book" };
const collection = { _id: "collection", store: missing, title: "Books" };
const link = { _id: "link", store: missing, product, collection };
const price = {
  _id: "price",
  store: missing,
  product,
  variant: { _id: "sku", store },
  market: { _id: "market", store, currency: { iso_4217_code: "BDT" } },
  sku: "1",
  price: 79,
  compare_at_price: null,
};
const rows = (...nodes) => ({
  edges: nodes.map((node) => ({ node })),
  pageInfo: { hasNextPage: false, endCursor: null },
});
function read(name, data, consent = true) {
  const fetcher = async (url, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes("StoreIdentity"))
      return Response.json({
        data: {
          store,
          whoami: {
            store,
            type: "USER",
            app_permission: "all",
            permissions: ["read_market", "read_collection", "read_product"],
          },
        },
      });
    if (!consent) assert(!query.includes("products(first:1)"));
    return Response.json({ data });
  };
  return runDirect(
    store._id,
    "synthetic-store-authorization",
    name,
    name === "get_collection_products" ? { collectionId: collection._id } : {},
    fetcher,
    consent,
  );
}
test("null price store requires a verified product, variant and market, explicit foreign IDs never pass", async () => {
  const call = (p) => read("list_prices", { marketVariants: rows(p) });
  assert.equal((await call(price)).items[0].price, 79);
  await assert.rejects(call({ ...price, store: foreign }));
  for (const key of ["product", "variant", "market"]) {
    for (const bad of [missing, foreign])
      await assert.rejects(
        call({ ...price, [key]: { ...price[key], store: bad } }),
      );
  }
});
test("unowned collection references and unchecked pages are withheld, product consent is necessary for membership proof", async () => {
  const linked = { ...collection, products: rows(link) };
  const empty = { ...collection, _id: "empty", products: rows() };
  const data = { collections: rows(linked, empty) };
  const ok = await read("list_collections", data);
  assert.equal(ok.items.length, 1);
  assert.equal(ok.skippedUnverified, 1);
  assert.equal((await read("list_collections", data, false)).items.length, 0);
  await assert.rejects(
    read("list_collections", {
      collections: rows({ ...linked, store: foreign }),
    }),
  );
  const items = (l) =>
    read("get_collection_products", {
      collection: { ...collection, products: rows(l) },
    });
  assert.equal((await items(link)).items[0].id, product._id);
  for (const bad of [
    { ...link, store: foreign },
    { ...link, product: { ...product, store: foreign } },
    { ...link, collection: { ...collection, _id: "wrong" } },
    { ...link, collection: { ...collection, store: foreign } },
  ])
    await assert.rejects(items(bad));
});
