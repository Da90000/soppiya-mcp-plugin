import assert from "node:assert/strict";
import test from "node:test";
import { runDirect } from "../dist/direct.js";
import { available } from "../dist/operations.js";

const name = "get_product_sales_report";
const token = "synthetic-credential-for-sales";
const store = { _id: "a", name: "Test shop", timezone: { name: "Asia/Dhaka" } };
const product = { _id: "p1", title: "Boot", store };
const line = (quantity = 1, line_total = 10, link = product) => ({
  product: link,
  product_title: "Old title",
  quantity,
  line_total,
});
const order = (_id, overrides = {}) => ({
  _id,
  store,
  serial_id: "duplicate-number",
  status: "confirmed",
  createdAt: String(Date.parse("2026-12-20T18:00:00Z")),
  currency: { iso_4217_code: "BDT" },
  total: 10,
  line_items: [line()],
  customer: "private-data",
  ...overrides,
});
const page = (rows, totalCount = rows.length, endCursor = null) => ({
  store,
  orders: {
    totalCount,
    edges: rows.map((node) => ({ node })),
    pageInfo: { hasNextPage: endCursor !== null, endCursor },
  },
});
function fixture(pages, permissions = ["read_order", "read_product"]) {
  const calls = [];
  const fetcher = async (_, init) => {
    const { query, variables } = JSON.parse(init.body);
    if (query.startsWith("query StoreIdentity "))
      return Response.json({
        data: { store, whoami: { type: "USER", store, permissions } },
      });
    assert.match(query, /^query ProductSales\(/);
    assert.doesNotMatch(
      query,
      /customer|serial_id|address|payment|email|phone|note|mutation/,
    );
    const data = pages[calls.length];
    calls.push(variables);
    return Response.json({ data });
  };
  return {
    calls,
    run: (args = {}, granted = true) =>
      runDirect(store._id, token, name, args, fetcher, granted),
  };
}

test("all-time and weekday results use every page, distinct orders, linked IDs and currency-specific amounts", async () => {
  const other = { ...product, _id: "p2", title: "Bag" };
  const { run, calls } = fixture([
    page(
      [
        order("private-1", {
          line_items: [line(1, 0.1), line(2, 0.2)],
          total: 0.25,
        }),
        order("private-2", { status: "cancelled", line_items: [line(100)] }),
      ],
      4,
      "abc==",
    ),
    page(
      [
        order("private-3", {
          status: "completed",
          createdAt: "2026-12-21T18:00:00Z",
          currency: { iso_4217_code: "JPY" },
          total: 300,
          line_items: [line(1, 50), line(5, 250, other)],
        }),
        order("private-4", {
          status: "pending",
          total: 1.005,
          line_items: [line(1, 1.005, null)],
        }),
      ],
      4,
    ),
  ]);
  const result = await run({ weekday: "monday" });
  assert.deepEqual(calls, [{ first: 50 }, { first: 50, after: "abc==" }]);
  assert.equal(result.timeZone, "Asia/Dhaka");
  assert.doesNotMatch(JSON.stringify(result), /private-|duplicate-number/);
  const { overall, weekdaySummary: monday } = result;
  assert.deepEqual(overall.ordersByStatus, {
    pending: 1,
    completed: 1,
    confirmed: 1,
  });
  assert.deepEqual(
    [overall.orders, overall.units, overall.firstDate, overall.lastDate],
    [3, 10, "2026-12-21", "2026-12-22"],
  );
  assert.deepEqual(overall.orderValue, { BDT: 1.26, JPY: 300 });
  assert.deepEqual(
    overall.products.map((p) => [p.title, p.units, p.orders]),
    [
      ["Bag", 5, 1],
      ["Boot", 4, 2],
      ["Old title", 1, 1],
    ],
  );
  assert.deepEqual(overall.products[1].lineValue, { BDT: 0.3, JPY: 50 });
  assert.equal(overall.products[2].productId, null);
  assert.deepEqual(
    [
      monday.orders,
      monday.units,
      monday.products[0].title,
      monday.products[0].orders,
    ],
    [2, 4, "Boot", 1],
  );
  assert.deepEqual(monday.orderValue, { BDT: 1.26 });
});

test("a local day includes both boundaries, with DST and an explicit zone override", async () => {
  // New York's spring transition skips one hour on Sunday, March 8.
  const rows = [
    "2026-03-08T04:59:59Z",
    "2026-03-08T05:00:00Z",
    "2026-03-09T03:59:59.999Z",
    "2026-03-09T04:00:00Z",
  ].map((createdAt, i) =>
    order("o" + i, { createdAt, status: i === 1 ? "completed" : "pending" }),
  );
  const { run, calls } = fixture([page(rows), page(rows)]);
  const args = {
    startDate: "2026-03-08",
    endDate: "2026-03-08",
    timeZone: "America/New_York",
    weekday: "sunday",
  };
  const r = await run(args);
  assert.equal(r.overall.orders, 2);
  assert.deepEqual(r.overall, r.weekdaySummary);
  assert.deepEqual(calls[0].filters, {
    _min_createdAt: String(Date.parse("2026-03-07T00:00:00Z")),
    _max_createdAt: String(Date.parse("2026-03-09T23:59:59.999Z")),
  });
  const completed = await run({
    ...args,
    completedOnly: true,
    weekday: "monday",
  });
  assert.equal(completed.overall.orders, 1);
  assert.deepEqual(completed.weekdaySummary.products, []);
  assert.deepEqual(completed.weekdaySummary.orderValue, {});
});

test("ties use shared ranks, including when the limit hides a joint winner", async () => {
  const rows = [
    order("o1", {
      line_items: [
        line(2, 20),
        line(2, 20, { ...product, _id: "p2" }),
        line(1, 10, null),
      ],
    }),
  ];
  const { run } = fixture([page(rows), page(rows), page([])]);
  const all = await run();
  assert.deepEqual(
    all.overall.products.map((p) => p.rank),
    [1, 1, 3],
  );
  assert.equal(all.overall.cutoffTied, false);
  const limited = await run({ limit: 1 });
  assert.equal(limited.overall.productCount, 3);
  assert.equal(limited.overall.cutoffTied, true);
  assert.equal(limited.overall.products.length, 1);
  assert.equal(limited.overall.units, 5);
  assert.equal((await run()).overall.orders, 0);
});

test("discovery and direct reads require both grants and recheck Graph permissions", async () => {
  const visible = (...scopes) =>
    available({ scopes }, true).some((t) => t.name === name);
  assert(!visible("orders.read"));
  assert(!visible("products.read"));
  assert(visible("orders.read", "products.read"));
  for (const permission of ["read_order", "read_product"]) {
    const { run, calls } = fixture([], [permission]);
    await assert.rejects(run(), { code: "FORBIDDEN" });
    assert.equal(calls.length, 0);
  }
  await assert.rejects(fixture([]).run({}, false), { code: "FORBIDDEN" });
  const foreign = { _id: "other" };
  for (const response of [
    { ...page([]), store: { ...store, ...foreign } },
    page([order("o", { store: foreign })]),
    page([
      order("o", {
        status: "cancelled",
        line_items: [line(1, 10, { ...product, store: foreign })],
      }),
    ]),
  ])
    await assert.rejects(fixture([response]).run(), { code: "FORBIDDEN" });
});

test("missing or inconsistent data never produces a partial ranking", async () => {
  const first = page([order("one")], 3, "next");
  for (const pages of [
    [page([order("one")], 2)],
    [first, page([order("two")], 2)],
    [first, page([order("two")], 3, "next")],
    [first, page([order("one"), order("three")], 3)],
    [
      first,
      {
        ...page([order("two"), order("three")], 3),
        store: { ...store, timezone: { name: "UTC" } },
      },
    ],
    [page([order("one", { createdAt: "broken" })])],
    [page([order("one", { line_items: [line(-1)] })])],
  ])
    await assert.rejects(fixture(pages).run(), { code: "GRAPH_UNAVAILABLE" });
  await assert.rejects(fixture([page([], 5001)]).run(), {
    code: "REPORT_LIMIT",
  });
  await assert.rejects(
    fixture([{ ...page([]), store: { ...store, timezone: null } }]).run(),
    { code: "REPORT_ZONE" },
  );
});

test("refuse invalid filters and merchant overrides before reading any orders", async () => {
  const { run, calls } = fixture([]);
  for (const args of [
    { weekday: "tomorrow" },
    { timeZone: "Fake/Zone" },
    { limit: 51 },
    { startDate: "2026-02-30" },
    { startDate: "2026-02-05", endDate: "2026-02-01" },
    { storeId: "other" },
    { query: "raw" },
  ])
    await assert.rejects(run(args), { code: "INVALID_INPUT" });
  assert.equal(calls.length, 0);
});
