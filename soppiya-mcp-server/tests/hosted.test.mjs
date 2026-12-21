import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request, createServer } from "node:http";
import { config, uid, digest } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { createApp } from "../dist/http.js";

test("hosted sign-in handles one-use state, separates credentials, restricts demo routes and disconnects per store", async (t) => {
  const cfg = config({
    SOPPIYA_MODE: "graph",
    PUBLIC_ORIGIN: "https://mcp.example.test",
    AUTH_ISSUER: "https://signin.example.test",
    BRIDGE_ORIGIN: "https://bridge.example.test",
    BRIDGE_SECRET: uid(),
    DATABASE_URL: "postgresql://db.example.test/ignored",
  });
  cfg.database = undefined;
  cfg.dir = "memory://";
  const db = await openDb(cfg);
  const server = createServer(createApp(cfg, db)).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
    await db.close();
  });
  const person = {
    id: "owner",
    name: "Merchant",
    storeId: "sandbox",
    storeName: "Fixture",
    role: "owner",
  };
  const session = uid(),
    grant = uid(),
    access = uid(),
    delegated = uid(),
    code = uid();
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  let challenge = "",
    revoked = false;
  const serviceCalls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const data = JSON.parse(init.body);
    assert.equal(init.redirect, "error");
    if (url === "https://graph.soppiya.com/") {
      assert.equal(init.headers.Authorization, delegated);
      assert.ok(!JSON.stringify(data).includes(access));
      const store = { _id: person.storeId, name: person.storeName };
      return Response.json({
        data: {
          store,
          whoami: { store, type: "APP", permissions: ["view_store"] },
        },
      });
    }
    assert.equal(init.headers.authorization, "Bearer " + cfg.secret);
    const path = new URL(url).pathname;
    serviceCalls.push(path);
    switch (path) {
      case "/mcp-internal/exchange":
        assert.equal(data.code, code);
        assert.equal(digest(data.verifier), challenge);
        return Response.json({ session });
      case "/mcp-internal/session":
        assert.equal(data.session, session);
        return Response.json({ active: true, person, expiresAt });
      case "/mcp-internal/introspect":
        assert.equal(data.token, access);
        return Response.json({
          active: true,
          person,
          expiresAt,
          connectionId: grant,
          issuer: cfg.issuer,
          audience: cfg.endpoint,
          client: "Test",
          scopes: ["store.read"],
          permissions: { "store.read": "view_store" },
          graphAuthorization: delegated,
        });
      case "/mcp-internal/disconnect":
        assert.deepEqual(data, {
          session,
          storeId: person.storeId,
          connectionId: grant,
        });
        revoked = true;
        return Response.json({ ok: true });
      default:
        throw Error("Unexpected mock request");
    }
  });
  function hit(path, headers = {}, body) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: server.address().port,
          method: body ? "POST" : "GET",
          path,
          headers: {
            host: "mcp.example.test",
            "content-type": "application/json",
            ...headers,
          },
        },
        (res) => {
          let value = "";
          res.setEncoding("utf8");
          res.on("data", (buffer) => (value += buffer));
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, value }),
          );
        },
      );
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  const entry = await hit("/auth/login");
  assert.equal(entry.status, 302);
  const url = new URL(entry.headers.location);
  assert.equal(url.origin, cfg.issuer);
  challenge = url.searchParams.get("code_challenge");
  const browser = { cookie: entry.headers["set-cookie"][0].split(";")[0] };
  const path =
    "/auth/callback?state=" + url.searchParams.get("state") + "&code=" + code;
  assert.equal((await hit(path)).status, 403);
  const signed = await hit(path, browser);
  assert.equal(signed.status, 303);
  assert.equal((await hit(path, browser)).status, 403);
  assert.ok(signed.headers["set-cookie"].at(-1).includes("Secure"));
  const user = { cookie: signed.headers["set-cookie"].at(-1).split(";")[0] };
  const info = JSON.parse((await hit("/api/session", user)).value);
  assert.deepEqual(info.accounts, []);
  assert.equal(info.user.id, person.id);
  user["x-csrf-token"] = info.csrf;
  for (const action of ["demo", "decide", "staff", "login"])
    assert.equal((await hit("/api/" + action, user, {})).status, 404);
  const mcpHeaders = {
    authorization: "Bearer " + access,
    accept: "application/json, text/event-stream",
  };
  const payload = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "get_store_context", arguments: {} },
  };
  const result = await hit("/mcp", mcpHeaders, payload);
  assert.equal(result.status, 200);
  assert.ok(result.value.includes("Fixture"));
  assert.ok(!result.value.includes(delegated));
  const home = await hit("/api/dashboard", user);
  assert.equal(JSON.parse(home.value).connections[0].id, grant);
  for (const v of [access, delegated, session, cfg.secret])
    assert.ok(!home.value.includes(v));
  assert.equal((await hit("/api/disconnect", user, { id: grant })).status, 200);
  assert.ok(revoked);
  // Even a delayed upstream revocation cannot resurrect a locally disconnected grant.
  assert.equal((await hit("/mcp", mcpHeaders, payload)).status, 401);
  assert.equal(
    serviceCalls.filter((s) => s === "/mcp-internal/exchange").length,
    1,
  );
});
