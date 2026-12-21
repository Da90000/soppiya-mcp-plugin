import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { config } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { active, connect, demoPerson, load } from "../dist/access.js";
import { decide, invoke, refreshRequests } from "../dist/operations.js";

test("two stores survive restart, rollback and single-use approval recovery", async (t) => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "soppiya-mcp-recovery-"));
  const original = await stat(dir, { bigint: true });
  const cfg = config({ SOPPIYA_MODE: "demo", DEMO_DB_DIR: dir });
  let db;
  t.after(async () => {
    await db?.close();
    const target = await realpath(dir);
    assert.equal(target, dir);
    assert.equal(dirname(target), temp);
    assert.match(basename(target), /^soppiya-mcp-recovery-[a-zA-Z0-9]{6}$/);
    const current = await stat(target, { bigint: true });
    assert.equal(current.dev, original.dev);
    assert.equal(current.ino, original.ino);
    await rm(target, { recursive: true, maxRetries: 4, retryDelay: 150 });
  });

  async function reopen() {
    await db?.close();
    db = undefined;
    db = await openDb(cfg);
  }
  await reopen();
  const maya = demoPerson("maya"),
    nora = demoPerson("nora");
  const scopes = ["store.read", "inventory.read", "inventory.change.request"];
  const create = (person) =>
    db.run(async (tx) => {
      const store = await load(tx, person);
      const grant = connect(store, person, "Recovery test", scopes);
      const row = store.commerce.inventory[0];
      const request = await invoke(
        store,
        grant,
        "propose_inventory_adjustment",
        {
          inventoryId: row.id,
          delta: -2,
        },
      );
      // Age one fixture past the one-day limit without changing the system clock.
      if (person === nora)
        store.requests[0].createdAt = new Date(
          Date.now() - 86_400_001,
        ).toISOString();
      await tx.save(store.id, store);
      return {
        grantId: grant.id,
        requestId: request.requestId,
        available: row.available,
      };
    });
  const a = await create(maya),
    b = await create(nora);
  assert.notEqual(a.requestId, b.requestId);
  await db.run(async (tx) => {
    await tx.put("code", "one-time", { grantId: a.grantId }, 300_000);
    await tx.put("code", "expired", { grantId: b.grantId }, -60_000);
  });

  // Abort after both writes. Neither the stock decrement nor the credential consumption may leak.
  await assert.rejects(
    db.run(async (tx) => {
      const s = await load(tx, maya);
      decide(s, maya, { id: a.requestId, decision: "approve" });
      assert.equal(s.commerce.inventory[0].available, a.available - 2);
      await tx.save(s.id, s);
      assert.deepEqual(await tx.get("code", "one-time", true), {
        grantId: a.grantId,
      });
      throw new Error("synthetic transaction failure");
    }),
    /synthetic transaction failure/,
  );

  await reopen();
  await db.run(async (tx) => {
    const abc = await load(tx, maya),
      north = await load(tx, nora);
    assert.equal(abc.commerce.inventory[0].available, a.available);
    assert.equal(abc.requests[0].status, "pending");
    assert.deepEqual(
      abc.events.map((e) => e.action),
      ["connect"],
    );
    assert.equal(north.requests[0].id, b.requestId);
    assert.equal(north.commerce.inventory[0].available, b.available);
    assert.equal(active(abc, a.grantId, maya).id, a.grantId);
    assert.throws(() => active(north, a.grantId, nora), {
      code: "UNAUTHORIZED",
    });
    assert.throws(
      () => decide(north, nora, { id: a.requestId, decision: "approve" }),
      { status: 404 },
    );
    assert.equal(await tx.get("code", "expired"), undefined);
    assert.deepEqual(await tx.get("code", "one-time", true), {
      grantId: a.grantId,
    });
    refreshRequests(north);
    assert.equal(north.requests[0].status, "stale");
    assert.throws(
      () => decide(north, nora, { id: b.requestId, decision: "approve" }),
      { code: "STALE_REQUEST" },
    );
    assert.equal(
      decide(abc, maya, { id: a.requestId, decision: "approve" }).status,
      "approved",
    );
    await tx.save(abc.id, abc);
    await tx.save(north.id, north);
  });

  await reopen();
  await db.run(async (tx) => {
    const abc = await load(tx, maya),
      north = await load(tx, nora);
    assert.equal(await tx.get("code", "one-time"), undefined);
    assert.equal(north.requests[0].status, "stale");
    assert.equal(north.commerce.inventory[0].available, b.available);
    assert.equal(abc.requests[0].status, "approved");
    assert.throws(
      () => decide(abc, maya, { id: a.requestId, decision: "approve" }),
      { code: "STALE_REQUEST" },
    );
    assert.equal(abc.commerce.inventory[0].available, a.available - 2);
    const approvals = abc.events.filter((e) => e.ref === a.requestId);
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].action, "approve_propose_inventory_adjustment");
  });
});
