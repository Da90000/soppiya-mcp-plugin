import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createDesktopServer } from "../dist/desktop.js";
import { runDirect } from "../dist/direct.js";
import { GraphReader, graphTools } from "../dist/graph.js";

const store = { _id: "store-a", name: "Synthetic ঢাকা" };
const token = "synthetic-store-authorization";
const page = { edges: [], pageInfo: { hasNextPage: false, endCursor: null } };

// No environment credentials or live network traffic. Use one mutable identity
// to test revocation between calls on the same MCP session.
function fixture() {
  const state = {
    whoami: { type: "USER", store, permissions: [], app_permission: "all" },
    history: [],
    reply: () => Response.json({ data: { products: page } }),
    fetcher: async (url, init) => {
      assert.equal(url, "https://graph.soppiya.com/");
      assert.equal(init.headers.Authorization, token);
      assert.equal(init.redirect, "error");
      const { query, variables } = JSON.parse(init.body);
      assert.match(query, /^query /);
      state.history.push({ query, variables });
      if (query.startsWith("query StoreIdentity ")) {
        return Response.json({ data: { store, whoami: state.whoami } });
      }
      return state.reply();
    },
  };
  return state;
}

async function session(t, state) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(
    () => createDesktopServer(store._id, token, state.fetcher),
    { transport: serverSide },
  );
  const client = new Client({ name: "offline-desktop-test", version: "1" });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await client.connect(clientSide);
  return client;
}

test("desktop stdio serves only the 17 named Graph reads and checks each invocation", async (t) => {
  const state = fixture();
  const client = await session(t, state);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 17);
  assert.ok(tools.some((x) => x.name === "get_product_sales_report"));
  assert.deepEqual(
    tools.map((x) => x.name).sort(),
    graphTools.map((x) => x.name).sort(),
  );
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.doesNotMatch(
      JSON.stringify(tool.inputSchema),
      /storeId|token|endpoint|authorization/i,
    );
  }
  assert.equal(state.history.length, 0);
  const context = await client.callTool({
    name: "get_store_context",
    arguments: {},
  });
  assert.deepEqual(context.structuredContent.result, {
    id: store._id,
    name: store.name,
    source: "Soppiya Graph",
    readOnly: true,
  });
  const list = () =>
    client.callTool({ name: "list_products", arguments: { first: 3 } });
  state.whoami.permissions = ["read_product"];
  const data = await list();
  assert.equal(data.structuredContent.ok, true);
  assert.deepEqual(data.structuredContent.result, {
    items: [],
    nextCursor: null,
  });
  assert.deepEqual(state.history.at(-1).variables, { first: 3 });
  state.whoami.permissions = [];
  const revoked = await list();
  assert.equal(revoked.isError, true);
  assert.equal(revoked.structuredContent.error.code, "FORBIDDEN");
  assert.deepEqual(
    state.history.map((h) => h.query.split(/[ (]/)[1]),
    ["StoreIdentity", "StoreIdentity", "Products", "StoreIdentity"],
  );
});

test("direct store identity opt-in never bypasses tenant, app, or hosted grant checks", async () => {
  const state = fixture();
  const context = () =>
    runDirect(store._id, token, "get_store_context", {}, state.fetcher);
  const hosted = new GraphReader(store._id, token, state.fetcher);
  await assert.rejects(hosted.run("get_store_context", {}), {
    code: "FORBIDDEN",
  });
  state.whoami.store = { _id: "store-b" };
  await assert.rejects(context(), { code: "FORBIDDEN" });
  state.whoami.store = store;
  state.whoami.app_permission = "denied";
  await assert.rejects(context(), { code: "FORBIDDEN" });
  Object.assign(state.whoami, {
    type: "APP",
    app_permission: "limited",
    app: { _id: "app-a" },
    limited_apps: ["app-b"],
  });
  await assert.rejects(context(), { code: "FORBIDDEN" });
  state.whoami.limited_apps = ["app-a"];
  assert.equal((await context()).id, store._id);
});

test("per-resource permissions and both collection permissions are enforced", async () => {
  const state = fixture();
  for (const [tool, permission, field] of [
    ["list_variants", "read_variant", "variants"],
    ["list_prices", "read_market", "marketVariants"],
    ["list_inventory", "read_inventory", "inventories"],
    ["list_orders", "read_order", "orders"],
    ["list_shipments", "read_orderFulfillment", "orderFulfillments"],
    ["list_themes", "read_theme", "themes"],
    ["list_collections", "read_collection", "collections"],
    ["list_media", "read_media", "medias"],
  ]) {
    const run = () => runDirect(store._id, token, tool, {}, state.fetcher);
    state.whoami.permissions = ["read_product", "read_order"].filter(
      (p) => p !== permission,
    );
    await assert.rejects(run(), { code: "FORBIDDEN" });
    state.whoami.permissions = [permission];
    state.reply = () => Response.json({ data: { [field]: page } });
    assert.deepEqual(await run(), { items: [], nextCursor: null });
  }
  const collection = () =>
    runDirect(
      store._id,
      token,
      "get_collection_products",
      { collectionId: "c1" },
      state.fetcher,
    );
  state.reply = () =>
    Response.json({
      data: { collection: { _id: "c1", store, products: page } },
    });
  for (const only of ["read_collection", "read_product"]) {
    state.whoami.permissions = [only];
    await assert.rejects(collection(), { code: "FORBIDDEN" });
  }
  state.whoami.permissions = ["read_collection", "read_product"];
  assert.deepEqual(await collection(), { items: [], nextCursor: null });
});

test("reject configuration errors, raw Graph, writes and caller-supplied credentials before fetching", async () => {
  const state = fixture();
  for (const [storeId, auth] of [
    ["", token],
    [store._id, ""],
    [store._id, "Bearer " + token],
    [store._id, token + "\n"],
  ]) {
    assert.throws(() => createDesktopServer(storeId, auth, state.fetcher), {
      code: "FORBIDDEN",
    });
  }
  for (const name of [
    "graphql",
    "addProduct",
    "create_product_draft",
    "request_approval",
    "__proto__",
  ]) {
    await assert.rejects(runDirect(store._id, token, name, {}, state.fetcher), {
      code: "UNSUPPORTED_TOOL",
    });
  }
  for (const args of [
    { storeId: "other" },
    { token: "other" },
    { query: "{raw}" },
    { first: 51 },
  ]) {
    await assert.rejects(
      runDirect(store._id, token, "list_products", args, state.fetcher),
      { code: "INVALID_INPUT" },
    );
  }
  assert.equal(state.history.length, 0);
});

test("MCP responses never expose reflected credentials, private fields, Graph error bodies or foreign data", async (t) => {
  const state = fixture();
  state.whoami.permissions = ["read_product"];
  const client = await session(t, state);
  const result = (title, tenant = store) =>
    Response.json({
      data: {
        products: {
          ...page,
          edges: [
            {
              node: {
                _id: "i",
                store: tenant,
                title,
                status: "active",
                updatedAt: null,
                private: token,
              },
            },
          ],
        },
      },
    });
  for (const respond of [
    () => result("mirror " + token),
    () => result("hidden", { _id: "foreign" }),
    () => Response.json({ data: {}, errors: [{ message: token }] }),
    () => {
      throw new Error(token);
    },
  ]) {
    state.reply = respond;
    const r = await client.callTool({ name: "list_products", arguments: {} });
    assert.equal(r.isError, true);
    assert.doesNotMatch(
      JSON.stringify(r),
      /synthetic-store-authorization|hidden|foreign/,
    );
  }
  state.reply = () => result("safe title");
  const safe = await client.callTool({ name: "list_products", arguments: {} });
  assert.equal(safe.structuredContent.result.items[0].title, "safe title");
  assert.ok(!JSON.stringify(safe).includes(token));
});

test("Graph responses preserve UTF-8 split across stream chunks", async () => {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ data: { store, whoami: { type: "USER", store } } }),
  );
  const fetcher = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      }),
    );
  const r = await runDirect(store._id, token, "get_store_context", {}, fetcher);
  assert.equal(r.name, store.name);
});
