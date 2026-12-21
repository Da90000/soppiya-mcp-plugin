import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { authenticate } from "../dist/identity.js";
import { load, revoke } from "../dist/access.js";
import { available, invoke } from "../dist/operations.js";

test("Graph mode resolves a delegated connection on each request and never routes to demo commerce", async (t) => {
  const cfg = config({
    SOPPIYA_MODE: "graph",
    PUBLIC_ORIGIN: "https://mcp.example.test",
    AUTH_ISSUER: "https://issuer.example.test",
    BRIDGE_ORIGIN: "https://bridge.example.test",
    BRIDGE_SECRET: "a".repeat(32),
    DATABASE_URL: "postgresql://db.example.test/test",
  });
  // Keep the real Graph-mode checks. Replace only the network database with disposable embedded PostgreSQL.
  cfg.database = undefined;
  cfg.dir = "memory://";
  const db = await openDb(cfg);
  t.after(() => db.close());
  const token = "synthetic-client-credential";
  const person = {
    id: "alex",
    name: "Alex",
    role: "owner",
    storeId: "demo",
    storeName: "Demo",
  };
  const valid = {
    active: true,
    issuer: cfg.issuer,
    audience: cfg.endpoint,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    connectionId: "connection-1",
    person,
    client: "Synthetic client",
    scopes: [
      "store.read",
      "products.read",
      "products.draft",
      "orders.read",
      "products.change.request",
    ],
    permissions: {
      "store.read": "view_store",
      "products.read": "view_products",
      "products.draft": "edit_products",
    },
    graphAuthorization: "synthetic-downstream-credential",
  };
  let exchange = valid;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (url === cfg.bridge + "/mcp-internal/introspect")
      return Response.json(exchange);
    if (url === "https://graph.soppiya.com/") {
      const store = { _id: person.storeId, name: person.storeName };
      return Response.json({
        data: {
          store,
          whoami: { store, type: "APP", permissions: ["view_store"] },
        },
      });
    }
    throw new Error("Unexpected destination in offline test");
  });
  for (const partial of [
    { active: false },
    { issuer: "https://other.example.test" },
    { audience: "https://other.example.test/mcp" },
    { expiresAt: 1 },
    { graphAuthorization: token },
    { graphAuthorization: "Bearer " + token },
    { graphAuthorization: "  BeArEr   " + token + "  " },
  ]) {
    exchange = { ...valid, ...partial };
    await assert.rejects(authenticate(cfg, db, token), { status: 401 });
  }
  exchange = { ...valid, permissions: {} };
  await assert.rejects(authenticate(cfg, db, token), { status: 403 });
  assert.ok(calls.every((c) => c.url.startsWith(cfg.bridge)));
  exchange = valid;
  const { grant, reader } = await authenticate(cfg, db, token);
  const intro = calls.at(-1);
  assert.equal(intro.init.headers.authorization, "Bearer " + cfg.secret);
  assert.deepEqual(JSON.parse(intro.init.body), {
    token,
    resource: cfg.endpoint,
  });
  assert.deepEqual(grant.scopes, ["store.read", "products.read"]);
  const exposed = available(grant, true);
  assert.ok(exposed.every((t) => t.write === false));
  assert.ok(exposed.some((t) => t.name === "list_products"));
  assert.ok(!exposed.some((t) => t.name === "list_orders"));
  const state = await db.run((tx) => load(tx, person, false));
  assert.equal(state.commerce, undefined);
  assert.equal(state.canvas, undefined);
  assert.ok(!JSON.stringify(state).includes(token));
  assert.ok(!JSON.stringify(state).includes(valid.graphAuthorization));
  const result = await invoke(state, grant, "get_store_context", {}, reader);
  assert.deepEqual(result, {
    id: person.storeId,
    name: person.storeName,
    source: "Soppiya Graph",
    readOnly: true,
  });
  const downstream = calls.at(-1);
  assert.equal(downstream.url, "https://graph.soppiya.com/");
  assert.equal(downstream.init.headers.Authorization, valid.graphAuthorization);
  assert.ok(!JSON.stringify(downstream).includes(token));
  await assert.rejects(invoke(state, grant, "list_products", {}, reader), {
    code: "FORBIDDEN",
  });
  const count = calls.length;
  await assert.rejects(
    invoke(
      state,
      grant,
      "create_product_draft",
      { title: "Unavailable", price: 1 },
      reader,
    ),
    { status: 403 },
  );
  await assert.rejects(invoke(state, grant, "list_orders", {}, reader), {
    status: 403,
  });
  assert.equal(calls.length, count);
  exchange = { ...valid, scopes: ["store.read"] };
  const limited = await authenticate(cfg, db, token);
  assert.deepEqual(
    available(limited.grant, true).map((t) => t.name),
    ["get_store_context"],
  );
  exchange = { ...valid, person: { ...person, id: "different-user" } };
  await assert.rejects(authenticate(cfg, db, token), { status: 401 });
  await db.run(async (tx) => {
    const current = await load(tx, person, false);
    revoke(current, current.connections[0]);
    await tx.save(current.id, current);
  });
  exchange = valid;
  await assert.rejects(authenticate(cfg, db, token), { status: 401 });
});
