import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { config, uid } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { createApp } from "../dist/http.js";
import { readScopes } from "../dist/access.js";
import { graphTools } from "../dist/graph.js";

async function start(t, cfg, db) {
  const server = createServer(createApp(cfg, db)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
  });
  return (method, params = {}, authorization, path = "/mcp") =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          method: method ? "POST" : "GET",
          path,
          headers: {
            host: new URL(cfg.origin).host,
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            ...(authorization ? { authorization } : {}),
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => {
            try {
              const data =
                body
                  .split("\n")
                  .find((line) => line.startsWith("data:"))
                  ?.slice(5) ?? body;
              resolve({
                status: res.statusCode,
                headers: res.headers,
                body: data && JSON.parse(data),
              });
            } catch (err) {
              reject(err);
            }
          });
        },
      );
      req.on("error", reject);
      req.end(
        method
          ? JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
          : undefined,
      );
    });
}

function challenge(response, error, scope) {
  assert.equal(response.status, 200);
  const result = response.body.result;
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  const [header] = result._meta["mcp/www_authenticate"];
  assert(
    header.startsWith(
      'Bearer resource_metadata="https://store.example.test/.well-known/oauth-protected-resource/mcp"',
    ),
  );
  assert(header.includes('error="' + error + '"'));
  assert(header.includes('scope="' + scope + '"'));
  assert.match(header, /error_description="[^"]+"/);
}

test("hosted ChatGPT discovery advertises OAuth reads and challenges before access", async (t) => {
  const cfg = config({
    SOPPIYA_MODE: "graph",
    PUBLIC_ORIGIN: "https://store.example.test",
    AUTH_ISSUER: "https://id.example.test",
    BRIDGE_ORIGIN: "https://bridge.example.test",
    BRIDGE_SECRET: uid(),
    DATABASE_URL: "postgresql://db.example.test/unused",
  });
  const db = await openDb({ ...cfg, database: undefined, dir: "memory://" });
  const hit = await start(t, cfg, db);
  const person = {
    id: "owner",
    role: "owner",
    name: "Owner",
    storeId: "test",
    storeName: "Test Private Store",
  };
  const token = uid(),
    auth = "Bearer " + token,
    delegated = uid(),
    connectionId = uid();
  let graphCalls = 0,
    bridgeCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === cfg.bridge + "/mcp-internal/introspect") {
      bridgeCalls++;
      if (JSON.parse(init.body).token !== token)
        return new Response(null, { status: 401 });
      return Response.json({
        active: true,
        person,
        expiresAt: Math.floor(Date.now() / 1000) + 1200,
        connectionId,
        issuer: cfg.issuer,
        audience: cfg.endpoint,
        client: "ChatGPT",
        scopes: ["store.read", "collections.read"],
        permissions: {
          "store.read": "view_store",
          "collections.read": "view_collections",
        },
        graphAuthorization: delegated,
      });
    }
    graphCalls++;
    assert.equal(url, "https://graph.soppiya.com/");
    assert.equal(init.headers.Authorization, delegated);
    const store = { _id: person.storeId, name: person.storeName };
    return Response.json({
      data: {
        store,
        whoami: { store, type: "APP", permissions: ["view_store"] },
      },
    });
  });
  for (const suffix of ["", "/mcp"]) {
    const meta = await hit(
      null,
      {},
      undefined,
      "/.well-known/oauth-protected-resource" + suffix,
    );
    assert.equal(meta.status, 200);
    assert.equal(meta.body.resource, cfg.endpoint);
    assert.deepEqual(meta.body.authorization_servers, [cfg.issuer]);
    assert.deepEqual(meta.body.scopes_supported, readScopes);
  }
  const init = await hit("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.serverInfo.name, "soppiya");
  assert.match(init.body.result.instructions, /read-only/);
  const listing = await hit("tools/list");
  const { tools } = listing.body.result;
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    graphTools.map((t) => t.name).sort(),
  );
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    const [scheme] = tool._meta.securitySchemes;
    assert.equal(scheme.type, "oauth2");
    assert(
      scheme.scopes.length &&
        scheme.scopes.every((s) => readScopes.includes(s)),
    );
  }
  assert.deepEqual(
    tools.find((t) => t.name === "get_collection_products")._meta
      .securitySchemes[0].scopes,
    ["collections.read", "products.read"],
  );
  assert(!JSON.stringify(listing).includes(person.storeName));
  const call = (name, args = {}, credential) =>
    hit("tools/call", { name, arguments: args }, credential);
  challenge(await call("list_products"), "invalid_token", "products.read");
  assert.equal((await call("create_product_draft")).status, 401);
  assert.equal((await hit("resources/list")).status, 401);
  assert.equal((await hit("tools/list", {}, "Basic demo")).status, 401);
  assert.equal(bridgeCalls, 0);
  assert.equal(graphCalls, 0);
  const expired = await hit("tools/list", {}, "Bearer " + uid());
  assert.equal(expired.status, 401);
  assert.match(expired.headers["www-authenticate"], /invalid_token/);
  const narrow = await hit("tools/list", {}, auth);
  assert.deepEqual(narrow.body.result.tools.map((t) => t.name).sort(), [
    "get_store_context",
    "list_collections",
  ]);
  challenge(
    await call("get_collection_products", { collectionId: "id" }, auth),
    "insufficient_scope",
    "collections.read products.read",
  );
  assert.equal(graphCalls, 0);
  const ok = await call("get_store_context", {}, auth);
  assert.equal(ok.body.result.structuredContent.result.name, person.storeName);
  assert.equal(graphCalls, 1);
  for (const secret of [token, delegated, cfg.secret])
    assert(!JSON.stringify(ok).includes(secret));
});

test("the loopback demo still requires sign-in before discovery", async (t) => {
  const hit = await start(t, config({}));
  assert.equal((await hit("tools/list")).status, 401);
  assert.equal(
    (await hit("tools/call", { name: "list_products", arguments: {} })).status,
    401,
  );
});
