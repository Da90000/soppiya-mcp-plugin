import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { buildClientSchema, parse, validate } from "graphql";
import {
  commerceTools,
  proposalTools,
  seedCommerce,
} from "../dist/commerce.js";
import { graphTools, GraphReader, GraphError } from "../dist/graph.js";

const local = (s, name, args = {}) =>
  commerceTools.find((t) => t.name === name).run(s, args);
const propose = (name) => proposalTools.find((t) => t.name === name);
const reordered = (value) =>
  JSON.parse(
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse())
        : v,
    ),
  );

test("local catalog is isolated, paginated and bounded", () => {
  const a = seedCommerce("a"),
    b = seedCommerce("b");
  const first = local(a, "list_products", { first: 1 });
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].price, 3500);
  const second = local(a, "list_products", {
    first: 1,
    after: first.nextCursor,
  });
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.throws(() => local(b, "list_products", { after: first.nextCursor }), {
    code: "INVALID_CURSOR",
  });
  assert.throws(
    () => local(b, "get_product", { productId: first.items[0].id }),
    { code: "NOT_FOUND" },
  );
  assert.throws(() => local(a, "list_products", { first: 51 }));
  assert.throws(() => local(a, "list_products", { storeId: "b" }));
  assert.equal(
    local(a, "search_products", { query: "leather" }).items.length,
    1,
  );
  assert.equal(
    local(a, "search_products", { query: "BD-2-1" }).items.length,
    1,
  );
  const collection = local(a, "list_collections").items[0];
  assert.equal(
    local(a, "get_collection_products", { collectionId: collection.id }).items
      .length,
    3,
  );
  assert.throws(
    () => local(b, "get_collection_products", { collectionId: collection.id }),
    { code: "NOT_FOUND" },
  );
  first.items[0].variants[0].price = 1;
  assert.equal(local(a, "list_products").items[0].price, 3500);
});

test("product drafts validate media, multilingual copy, SKU uniqueness and revisions before activation", () => {
  const s = seedCommerce("a");
  const input = {
    title: "ঢাকা",
    description: "বাংলা",
    price: 499.95,
    sku: "BT-1",
    imageIds: ["image-a"],
  };
  assert.throws(() => local(s, "create_product_draft", input), {
    code: "INVALID_CHANGE",
  });
  s.mediaIds = ["image-a"];
  for (const bad of [
    { status: "active" },
    { title: "<script>" },
    { price: 49.005 },
    { compareAtPrice: 399 },
    { sku: "bd-1-1" },
  ]) {
    assert.throws(() => local(s, "create_product_draft", { ...input, ...bad }));
  }
  const draft = local(s, "create_product_draft", input);
  assert.equal(draft.status, "draft");
  const productId = draft.id;
  const update = {
    productId,
    expectedRevision: 1,
    patch: { metaTitle: "New", tags: ["limited"] },
  };
  const updated = local(s, "update_product_draft", update);
  assert.equal(updated.revision, 2);
  assert.throws(() => local(s, "update_product_draft", update), {
    code: "STALE_REVISION",
  });
  const activation = propose("propose_product_activation");
  const pending = activation.prepare(s, { productId });
  const variant = { title: "Large", sku: "BT-L", price: 549 };
  local(s, "save_draft_variant", { productId, expectedRevision: 2, variant });
  const refreshed = activation.prepare(s, { productId });
  assert.notEqual(refreshed.revision, pending.revision);
  assert.equal(local(s, "list_products", { status: "active" }).items.length, 3);
  assert.equal(refreshed.summary.initialStock.length, 4);
  activation.apply(s, { productId });
  assert.equal(local(s, "get_product", { productId }).status, "active");
  assert.equal(local(s, "list_inventory", { atMost: 0 }).items.length, 4);
  assert.throws(
    () => local(s, "update_product_draft", { ...update, expectedRevision: 4 }),
    { code: "FORBIDDEN" },
  );
  assert.throws(() => activation.apply(s, { productId }), {
    code: "INVALID_CHANGE",
  });
});

test("proposals are side-effect-free and canonical across nested JSONB reordering", () => {
  const s = seedCommerce("a"),
    original = structuredClone(s);
  const price = propose("propose_price_update");
  const productId = s.products[0].id,
    variantId = s.products[0].variants[0].id;
  const args = { productId, variantId, price: 2800, compareAtPrice: 3500 };
  const first = price.prepare(s, args);
  assert.deepEqual(s, original);
  assert.equal(
    first.revision,
    price.prepare(reordered(s), reordered(args)).revision,
  );
  assert.notEqual(
    first.revision,
    price.prepare(s, { ...args, price: 2700 }).revision,
  );
  assert.equal(first.summary.after.variants[0].price, 2800);
  assert.throws(() => price.prepare(s, { productId, price: 1400 }), {
    code: "INVALID_CHANGE",
  });
  assert.throws(() => price.prepare(seedCommerce("b"), args), {
    code: "NOT_FOUND",
  });
  assert.throws(
    () =>
      price.prepare(s, { ...args, variantId: s.products[1].variants[0].id }),
    { code: "NOT_FOUND" },
  );
  const edit = propose("propose_product_update");
  edit.apply(s, { productId, patch: { title: "Change after proposal" } });
  assert.notEqual(first.revision, price.prepare(s, args).revision);
  price.apply(s, args);
  assert.equal(local(s, "get_product", { productId }).price, 2800);
  assert.equal(s.products[0].variants[1].price, 3600);
});

test("only available units at the selected location change", () => {
  const s = seedCommerce("a");
  const low = local(s, "list_inventory", { atMost: 5 });
  assert.equal(low.items.length, 4);
  const stock = low.items[0],
    args = { inventoryId: stock.id, delta: -1 };
  const tool = propose("propose_inventory_adjustment");
  const { revision } = tool.prepare(s, args);
  assert.throws(() => tool.prepare(s, { ...args, delta: -4 }), {
    code: "INVALID_CHANGE",
  });
  assert.throws(() => tool.prepare(s, { ...args, delta: 1.5 }));
  assert.throws(() => tool.prepare(seedCommerce("b"), args), {
    code: "NOT_FOUND",
  });
  tool.apply(s, args);
  assert.notEqual(tool.prepare(s, args).revision, revision);
  const rows = local(s, "list_inventory", { variantId: stock.variantId }).items;
  assert.deepEqual(
    rows.map((i) => i.available),
    [12, 2],
  );
  propose("propose_variant_update").apply(s, {
    productId: stock.productId,
    variantId: stock.variantId,
    sku: "BD-CUSTOM",
    title: "Green",
  });
  assert.equal(
    local(s, "list_inventory", { variantId: stock.variantId }).items[0].sku,
    "BD-CUSTOM",
  );
});

test("order confirmation, tags and existing shipment tracking stay separate", () => {
  const s = seedCommerce("a");
  const orderId = local(s, "list_orders", { status: "pending" }).items[0].id;
  const confirm = propose("propose_order_confirmation");
  assert.throws(() => confirm.prepare(s, { orderId, status: "cancelled" }));
  confirm.apply(s, { orderId });
  assert.throws(() => confirm.prepare(s, { orderId }), {
    code: "INVALID_CHANGE",
  });
  propose("propose_order_tags").apply(s, { orderId, tags: ["ready"] });
  assert.deepEqual(local(s, "get_order", { orderId }).tags, ["ready"]);
  const shipment = s.orders[1].shipments[0];
  const tracking = propose("propose_tracking_update");
  const args = {
    orderId,
    shipmentId: shipment.id,
    carrier: "Courier",
    trackingNumber: "AAA-19",
  };
  assert.throws(() => tracking.prepare(s, args), { code: "NOT_FOUND" });
  tracking.apply(s, { ...args, orderId: s.orders[1].id });
  assert.equal(s.orders[1].shipments[0].trackingNumber, args.trackingNumber);
  assert.ok(
    !proposalTools.some((t) =>
      /cancel|delete|refund|payment|return/.test(t.name),
    ),
  );
});

// Synthetic Graph transport. Every request stays in memory.
const store = { _id: "a", name: "Demo" };
const user = {
  store,
  type: "APP",
  permissions: ["catalog"],
  app_permission: "all",
};
const identity = { store, whoami: user };
const product = {
  _id: "p1",
  store,
  title: "Boot",
  description: "Everyday",
  status: "active",
  updatedAt: "v1",
  tags: [],
  meta_title: null,
  meta_description: null,
};
const variant = {
  _id: "v1",
  store,
  product,
  option1: "Red",
  option2: null,
  option3: null,
};
const order = {
  _id: "o1",
  store,
  serial_id: "101",
  status: "pending",
  total: 1500,
  currency: { iso_4217_code: "BDT" },
  createdAt: "2026-01-01",
  fulfillment_status: "pending",
  customer: { name: "NEVER_RETURN" },
  shipping_address: "NEVER_RETURN",
  ip: "NEVER_RETURN",
};
const theme = {
  _id: "t1",
  store,
  title: "Canvas",
  files: [
    "templates/404.json",
    "config/settings_data.json",
    "sections/main.liquid",
  ],
  is_published: false,
  updatedAt: "v2",
};
const collection = { _id: "c1", store, title: "Summer" };
const conn = (node) => ({
  pageInfo: { hasNextPage: false, endCursor: null },
  edges: [{ node }],
});
const data = {
  StoreIdentity: identity,
  Products: { products: conn(product) },
  ProductDetail: { product },
  Variants: { variants: conn(variant) },
  Prices: {
    marketVariants: conn({
      _id: "mv1",
      store,
      variant,
      product,
      sku: "ONE",
      price: 1500,
      compare_at_price: null,
      market: { _id: "bd", store, currency: { iso_4217_code: "BDT" } },
    }),
  },
  Inventory: {
    inventories: conn({
      _id: "i1",
      store,
      product,
      variant,
      location: { _id: "l1", store, name: "Dhaka" },
      available: 7,
    }),
  },
  Orders: { orders: conn(order) },
  ProductSales: {
    store: { ...store, timezone: { name: "Asia/Dhaka" } },
    orders: {
      totalCount: 1,
      ...conn({
        ...order,
        status: "confirmed",
        total: 20,
        createdAt: "1797842324592",
        line_items: [
          { quantity: 2, line_total: 20, product_title: "Boot", product },
        ],
      }),
    },
  },
  OrderSummary: { order },
  Shipments: {
    orderFulfillments: conn({
      _id: "s1",
      store,
      order,
      status: "pending",
      carrier: null,
    }),
  },
  Themes: { themes: conn(theme) },
  ThemeDetail: { theme },
  ThemeFile: { theme, themeFile: "{}" },
  Collections: { collections: conn(collection) },
  CollectionItems: {
    collection: {
      ...collection,
      products: conn({ _id: "cp1", store, collection, product }),
    },
  },
  MediaList: {
    medias: conn({
      _id: "m1",
      store,
      file_name: "hat.png",
      type: "image",
      mimetype: "image/png",
      url: "NEVER_RETURN",
    }),
  },
};
const fileArgs = { themeId: "t1", path: "templates/404.json" };
const samples = {
  get_product: { productId: "p1" },
  get_order: { orderId: "o1" },
  get_theme: { themeId: "t1" },
  read_theme_file: fileArgs,
  get_collection_products: { collectionId: "c1" },
  search_products: { query: "Boot" },
};
const allPermissions = Object.fromEntries(
  graphTools.map((t) => [t.scope, "catalog"]),
);
function transport(overrides = {}, permissionMap = allPermissions) {
  const calls = [];
  const reader = new GraphReader(
    "a",
    "synthetic-graph-value",
    async (url, init) => {
      const { query, variables } = JSON.parse(init.body);
      const name = query.match(/^query (\w+)/)?.[1];
      calls.push({ name, query, variables, url, init });
      const value = overrides[name] ?? data[name];
      if (value instanceof Error) throw value;
      return value instanceof Response ? value : Response.json({ data: value });
    },
    permissionMap,
  );
  return { calls, reader };
}

test("all Graph tools are fixed bounded reads with explicit ownership and privacy checks", async () => {
  const { calls, reader } = transport();
  for (const tool of graphTools) {
    assert.ok(tool.scope.endsWith(".read") && !tool.write);
    const count = calls.length;
    const result = await reader.run(tool.name, samples[tool.name] ?? {});
    assert.equal(calls[count].name, "StoreIdentity");
    assert.ok(result);
    assert.doesNotMatch(
      JSON.stringify(result),
      /NEVER_RETURN|synthetic-graph-value|settings_data/,
    );
  }
  for (const { query, url, init } of calls) {
    assert.equal(url, "https://graph.soppiya.com/");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "synthetic-graph-value");
    assert.match(query, /^query /);
    assert.doesNotMatch(
      query,
      /mutation|refund|address|customer|payment|user_agent|password|token|Boot/i,
    );
  }
  assert.doesNotMatch(JSON.stringify(reader), /synthetic-graph-value/);
  const count = calls.length;
  await assert.rejects(reader.run("raw_graphql", {}), {
    code: "UNSUPPORTED_TOOL",
  });
  await assert.rejects(reader.run("list_products", { storeId: "b" }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(reader.run("list_products", { first: 51 }), {
    code: "INVALID_INPUT",
  });
  assert.equal(calls.length, count);
});

test("Graph denies mismatched stores, revoked permissions and foreign nested references", async () => {
  const foreign = { _id: "other" };
  for (const whoami of [
    { ...user, store: foreign },
    { ...user, app_permission: "denied" },
    { ...user, app_permission: "limited", limited_apps: [] },
  ]) {
    const { calls, reader } = transport({ StoreIdentity: { store, whoami } });
    await assert.rejects(reader.run("get_product", samples.get_product), {
      code: "FORBIDDEN",
    });
    assert.equal(calls.length, 1);
  }
  for (const map of [{}, { "products.read": "no_access" }]) {
    await assert.rejects(transport({}, map).reader.run("list_products", {}), {
      code: "FORBIDDEN",
    });
  }
  await assert.rejects(
    transport({}, { "collections.read": "catalog" }).reader.run(
      "get_collection_products",
      samples.get_collection_products,
    ),
    { code: "FORBIDDEN" },
  );
  const r = await transport({}, { "products.read": "catalog" }).reader.run(
    "list_products",
    {},
  );
  assert.equal(r.items[0].id, "p1");
  await assert.rejects(
    transport().reader.run("get_product", { productId: "p2" }),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    transport({
      Orders: { orders: conn({ ...order, store: foreign }) },
    }).reader.run("list_orders", {}),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    transport({
      Variants: {
        variants: conn({ ...variant, product: { ...product, store: foreign } }),
      },
    }).reader.run("list_variants", {}),
    { code: "FORBIDDEN" },
  );
});

test("Graph checks theme ownership before reading, checks version again and restricts paths", async () => {
  for (const path of [
    "sections/../app.liquid",
    "config/settings_data.json",
    "assets/test.js",
    "templates/%2f.json",
  ]) {
    const { calls, reader } = transport();
    await assert.rejects(reader.run("read_theme_file", { ...fileArgs, path }), {
      code: "INVALID_INPUT",
    });
    assert.equal(calls.length, 0);
  }
  for (const draft of [
    { ...theme, store: { _id: "b" } },
    { ...theme, is_published: true },
    { ...theme, files: [] },
  ]) {
    const { calls, reader } = transport({ ThemeDetail: { theme: draft } });
    await assert.rejects(reader.run("read_theme_file", fileArgs), {
      code: "FORBIDDEN",
    });
    assert.equal(calls.length, 2);
  }
  const changed = transport({
    ThemeFile: { theme: { ...theme, updatedAt: "v3" }, themeFile: "{}" },
  });
  await assert.rejects(changed.reader.run("read_theme_file", fileArgs), {
    code: "FORBIDDEN",
  });
  const { calls, reader } = transport();
  const r = await reader.run("read_theme_file", fileArgs);
  assert.equal(r.content, "{}");
  assert.deepEqual(calls.at(-1).variables, {
    id: "t1",
    dir: "templates",
    filename: "404.json",
  });
});

test("Graph suppresses partial data, malformed payloads, oversized bodies and upstream exception details", async () => {
  for (const response of [
    Response.json({ errors: [{ message: "NEVER_RETURN" }], data: identity }),
    new Error("NEVER_RETURN"),
    new Response("NEVER_RETURN"),
    new Response("a".repeat(2_000_001)),
    new Response(null, { status: 401 }),
    new Response(null, { status: 429 }),
  ]) {
    await assert.rejects(
      transport({ StoreIdentity: response }).reader.run(
        "get_store_context",
        {},
      ),
      (e) => e instanceof GraphError && !e.message.includes("NEVER_RETURN"),
    );
  }
});

test("Graph preserves opaque pagination and handles empty filtered pages", async () => {
  const inventories = structuredClone(data.Inventory.inventories);
  inventories.pageInfo = { hasNextPage: true, endCursor: "Z2lk==/next" };
  const { reader, calls } = transport({ Inventory: { inventories } });
  const page = await reader.run("list_inventory", {
    first: 1,
    locationId: "l1",
    atMost: 6,
  });
  assert.deepEqual(page, { items: [], nextCursor: "Z2lk==/next" });
  assert.deepEqual(calls.at(-1).variables, {
    first: 1,
    filters: { locations: ["l1"] },
  });
});

const snapshot = new URL(
  "../../Soppiya%20Graph/01-source-snapshots/2026-10-05/schema-introspection.json",
  import.meta.url,
);
test(
  "all Graph operations validate against the dated sibling schema",
  {
    skip: existsSync(snapshot)
      ? false
      : "Sibling Soppiya Graph snapshot is absent in this standalone checkout.",
  },
  async () => {
    const schema = buildClientSchema(
      JSON.parse(readFileSync(snapshot, "utf8")).data,
    );
    const { calls, reader } = transport();
    for (const tool of graphTools)
      await reader.run(tool.name, samples[tool.name] ?? {});
    const documents = new Set(calls.map((c) => c.query));
    assert.equal(documents.size, 16); // Product listing and search share a variable-driven document.
    for (const query of documents)
      assert.deepEqual(
        validate(schema, parse(query)).map((e) => e.message),
        [],
        query,
      );
  },
);
