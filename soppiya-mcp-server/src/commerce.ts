import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

/** Local commerce fixtures only. The Graph integration is deliberately read-only. */
export class CommerceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function check(
  ok: unknown,
  message: string,
  code = "INVALID_CHANGE",
): asserts ok {
  if (!ok) throw new CommerceError(code, message);
}

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^<>\u0000-\u001f\u007f]+$/u);
const tags = z
  .array(text(60))
  .max(20)
  .refine((v) => new Set(v).size === v.length);
const money = z
  .number()
  .min(0)
  .max(99_999_999.99)
  .multipleOf(0.01)
  .describe("BDT per unit with at most two decimal places");
const page = {
  first: z.int().min(1).max(50).default(20),
  after: id.optional(),
};
const fields = {
  title: text(180),
  description: z
    .string()
    .trim()
    .max(5000)
    .regex(/^[^<>\u0000-\u0008\u000b-\u001f\u007f]*$/u),
  metaTitle: text(180),
  metaDescription: text(400),
  tags,
  imageIds: z
    .array(id)
    .max(12)
    .refine((v) => new Set(v).size === v.length),
};
const prices = { price: money, compareAtPrice: money.nullable().optional() };
const variantInput = z.strictObject({
  title: text(100),
  sku: text(64),
  ...prices,
});
const productPatch = z
  .strictObject(fields)
  .partial()
  .refine((p) => Object.keys(p).length > 0);
const version = z.int().positive();
const productInput = z
  .strictObject({
    ...fields,
    ...prices,
    sku: text(64).optional(),
    additionalVariants: z.array(variantInput).max(30).optional(),
  })
  .partial({
    description: true,
    metaTitle: true,
    metaDescription: true,
    tags: true,
    imageIds: true,
  });

type Variant = {
  id: string;
  sku: string;
  title: string;
  price: number;
  compareAtPrice: number | null;
};
type Product = {
  id: string;
  revision: number;
  status: "active" | "draft";
  title: string;
  description: string;
  metaTitle: string;
  metaDescription: string;
  tags: string[];
  imageIds: string[];
  variants: Variant[];
};
type Inventory = {
  id: string;
  revision: number;
  productId: string;
  variantId: string;
  location: string;
  locationId: string;
  available: number;
};
type Shipment = { id: string; carrier: string; trackingNumber: string };
type Order = {
  id: string;
  revision: number;
  serial: string;
  status: "pending" | "confirmed";
  tags: string[];
  total: number;
  currency: "BDT";
  shipments: Shipment[];
  createdAt: string;
};
export type Commerce = {
  storeId: string;
  mediaIds: string[];
  products: Product[];
  inventory: Inventory[];
  orders: Order[];
  collections: { id: string; title: string; productIds: string[] }[];
};

function stockRows(storeId: string, p: Product, initial = false) {
  return p.variants.flatMap((v) =>
    ["Dhaka", "Chattogram"].map((location, i) => ({
      id: v.id + "-stock-" + (i + 1),
      revision: 1,
      productId: p.id,
      variantId: v.id,
      location,
      locationId: storeId + "-loc-" + (i + 1),
      available: initial ? (i === 0 ? 12 : 3) : 0,
    })),
  );
}

export function seedCommerce(storeId: string): Commerce {
  const products = [
    "Leather derby shoes",
    "Cotton canvas tote",
    "Cotton overshirt",
  ].map((title, i): Product => ({
    id: storeId + "-product-" + (i + 1),
    title,
    revision: 1,
    description: "Independent makers in Dhaka",
    metaTitle: title,
    metaDescription: "",
    imageIds: [],
    tags: ["everyday"],
    status: "active",
    variants: (i === 0 ? ["40", "41"] : ["Standard"]).map((label, j) => ({
      id: storeId + "-variant-" + (i + 1) + "-" + (j + 1),
      sku: "BD-" + (i + 1) + "-" + (j + 1),
      title: label,
      price: [3500, 750, 1800][i]! + j * 100,
      compareAtPrice: null,
    })),
  }));
  const inventory = products.flatMap((p) => stockRows(storeId, p, true));
  return {
    storeId,
    products,
    inventory,
    mediaIds: [],
    orders: [1, 2].map((i) => ({
      id: storeId + "-order-" + i,
      revision: 1,
      serial: "BD-100" + i,
      status: i === 1 ? "pending" : "confirmed",
      total: i === 1 ? 3500 : 750,
      currency: "BDT",
      createdAt: new Date().toISOString(),
      tags: [],
      shipments:
        i === 1
          ? []
          : [
              {
                id: storeId + "-shipment-1",
                carrier: "Local courier",
                trackingNumber: "TEST-1234",
              },
            ],
    })),
    collections: [
      {
        id: storeId + "-collection-1",
        title: "Everyday essentials",
        productIds: products.map((p) => p.id),
      },
    ],
  };
}

function find<T extends { id: string }>(rows: T[], key: string): T {
  const hit = rows.find((r) => r.id === key);
  check(hit, "Record unavailable in this store.", "NOT_FOUND");
  return hit;
}

function paginate<T extends { id: string }>(
  rows: T[],
  args: { first: number; after?: string },
) {
  const index =
    args.after === undefined
      ? 0
      : rows.findIndex((row) => row.id === args.after) + 1;
  check(
    args.after === undefined || index !== 0,
    "Cursor unavailable for this query.",
    "INVALID_CURSOR",
  );
  const items = rows.slice(index, index + args.first);
  return {
    items,
    nextCursor: index + items.length < rows.length ? items.at(-1)!.id : null,
  };
}

function view(p: Product) {
  const { price, compareAtPrice } = p.variants[0]!;
  return { ...p, price, compareAtPrice, currency: "BDT" };
}

function inventoryView(state: Commerce, row: Inventory) {
  const product = find(state.products, row.productId);
  const variant = find(product.variants, row.variantId);
  return {
    ...row,
    sku: variant.sku,
    product: product.title,
    variant: variant.title,
  };
}

function validateProduct(state: Commerce, p: Product) {
  check(
    p.imageIds.every((i) => state.mediaIds.includes(i)),
    "One or more image IDs are unavailable in this store.",
  );
  const skus = new Set(
    state.products
      .filter((item) => item.id !== p.id)
      .flatMap((item) => item.variants.map((v) => v.sku.toUpperCase())),
  );
  for (const v of p.variants) {
    check(
      v.compareAtPrice === null || v.compareAtPrice > v.price,
      "Comparison price must exceed selling price.",
    );
    check(!skus.has(v.sku.toUpperCase()), "SKU already exists in this store.");
    skus.add(v.sku.toUpperCase());
  }
}

function makeVariant(args: z.infer<typeof variantInput>): Variant {
  return {
    id: randomUUID(),
    ...args,
    compareAtPrice: args.compareAtPrice ?? null,
  };
}

function draft(state: Commerce, productId: string, expectedRevision: number) {
  const p = find(state.products, productId);
  check(
    p.status === "draft",
    "Only unpublished drafts may be edited directly.",
    "FORBIDDEN",
  );
  check(
    p.revision === expectedRevision,
    "Draft has changed. Read it again.",
    "STALE_REVISION",
  );
  return p;
}

function saveDraft(state: Commerce, current: Product, updated: Product) {
  validateProduct(state, updated);
  Object.assign(current, updated, { revision: current.revision + 1 });
  return view(current);
}

function tool<S extends z.ZodObject>(
  name: string,
  description: string,
  scope: string,
  input: S,
  run: (state: Commerce, args: z.output<S>) => unknown,
  write = false,
) {
  return {
    name,
    description,
    scope,
    write,
    input: input as z.ZodObject,
    run: (state: Commerce, args: unknown) =>
      structuredClone(run(state, input.parse(args))),
  };
}

const productId = id.describe("ID returned by list_products");
const draftTarget = { productId, expectedRevision: version };
const selection = {
  productId,
  variantId: id.optional().describe("Required for a multi-variant product"),
};
export const commerceTools = [
  tool(
    "list_products",
    "List products, statuses, current prices and variant IDs.",
    "products.read",
    z.strictObject({ ...page, status: z.enum(["active", "draft"]).optional() }),
    (state, args) =>
      paginate(
        state.products
          .filter((p) => !args.status || p.status === args.status)
          .map(view),
        args,
      ),
  ),
  tool(
    "search_products",
    "Find products by title, tag, description or SKU.",
    "products.read",
    z.strictObject({ ...page, query: text(120) }),
    (state, args) =>
      paginate(
        state.products
          .filter((p) =>
            [
              p.title,
              p.description,
              ...p.tags,
              ...p.variants.map((v) => v.sku),
            ].some((value) =>
              value.toLowerCase().includes(args.query.toLowerCase()),
            ),
          )
          .map(view),
        args,
      ),
  ),
  tool(
    "get_product",
    "Read one product, its revision, variants and prices.",
    "products.read",
    z.strictObject({ productId }),
    (state, args) => view(find(state.products, args.productId)),
  ),
  tool(
    "list_collections",
    "Browse collections.",
    "collections.read",
    z.strictObject(page),
    (state, args) =>
      paginate(
        state.collections.map((c) => ({ id: c.id, title: c.title })),
        args,
      ),
  ),
  tool(
    "get_collection_products",
    "List product references in a collection.",
    "collections.read",
    z.strictObject({ ...page, collectionId: id }),
    (state, args) => {
      const c = find(state.collections, args.collectionId);
      return paginate(
        c.productIds
          .map((key) => find(state.products, key))
          .map((p) => ({ id: p.id, title: p.title })),
        args,
      );
    },
  ),
  tool(
    "list_inventory",
    "Read stock by location and variant. Filter by a low-stock threshold.",
    "inventory.read",
    z.strictObject({
      ...page,
      atMost: z.int().nonnegative().optional(),
      locationId: id.optional(),
      variantId: id.optional(),
    }),
    (state, args) =>
      paginate(
        state.inventory
          .filter(
            (i) =>
              (!args.locationId || i.locationId === args.locationId) &&
              (!args.variantId || i.variantId === args.variantId) &&
              (args.atMost === undefined || i.available <= args.atMost),
          )
          .map((i) => inventoryView(state, i)),
        args,
      ),
  ),
  tool(
    "list_orders",
    "Read minimal order summaries without customer, address or payment details.",
    "orders.read",
    z.strictObject({
      ...page,
      status: z.enum(["pending", "confirmed"]).optional(),
      since: z.iso.datetime({ offset: true }).optional(),
    }),
    (state, args) =>
      paginate(
        state.orders.filter(
          (o) =>
            (!args.status || args.status === o.status) &&
            (!args.since || Date.parse(o.createdAt) >= Date.parse(args.since)),
        ),
        args,
      ),
  ),
  tool(
    "get_order",
    "Read a single order summary and existing shipments.",
    "orders.read",
    z.strictObject({ orderId: id }),
    (state, args) => find(state.orders, args.orderId),
  ),
  tool(
    "create_product_draft",
    "Save one unpublished product. The first price and SKU describe its default variant.",
    "products.draft",
    productInput,
    (state, args) => {
      check(
        state.products.length < 500,
        "Local product limit reached.",
        "LIMIT",
      );
      const item: Product = {
        id: randomUUID(),
        revision: 1,
        status: "draft",
        title: args.title,
        description: args.description ?? "",
        metaTitle: args.metaTitle ?? args.title,
        metaDescription: args.metaDescription ?? "",
        tags: args.tags ?? [],
        imageIds: args.imageIds ?? [],
        variants: [
          makeVariant({
            title: "Standard",
            sku: args.sku ?? "SKU-" + randomUUID(),
            price: args.price,
            compareAtPrice: args.compareAtPrice,
          }),
          ...(args.additionalVariants ?? []).map(makeVariant),
        ],
      };
      validateProduct(state, item);
      state.products.push(item);
      return view(item);
    },
    true,
  ),
  tool(
    "update_product_draft",
    "Update unpublished product text, SEO, image references or tags.",
    "products.draft",
    z.strictObject({ ...draftTarget, patch: productPatch }),
    (state, args) => {
      const p = draft(state, args.productId, args.expectedRevision);
      return saveDraft(state, p, { ...p, ...args.patch });
    },
    true,
  ),
  tool(
    "save_draft_variant",
    "Add a variant or replace an identified variant on an unpublished product.",
    "products.draft",
    z.strictObject({
      ...draftTarget,
      variantId: id.optional(),
      variant: variantInput,
    }),
    (state, args) => {
      const p = draft(state, args.productId, args.expectedRevision);
      const variants = structuredClone(p.variants);
      const v = makeVariant(args.variant);
      if (args.variantId)
        Object.assign(find(variants, args.variantId), v, {
          id: args.variantId,
        });
      else {
        check(variants.length < 31, "Variant limit reached.");
        variants.push(v);
      }
      return saveDraft(state, p, { ...p, variants });
    },
    true,
  ),
];

// Canonical ordering keeps approval fingerprints stable after PostgreSQL jsonb round trips.
function fingerprint(value: unknown) {
  const json = JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash("sha256").update(json).digest("hex");
}

type Area = "products" | "inventory" | "orders";
type Target = Product | Order | Inventory;
function proposal<S extends z.ZodObject, T extends Target>(
  name: string,
  description: string,
  area: Area,
  input: S,
  select: (state: Commerce, args: z.output<S>) => T,
  change: (next: T, args: z.output<S>) => void,
) {
  function plan(state: Commerce, raw: unknown) {
    const args = input.parse(raw);
    const current = select(state, args);
    const next = structuredClone(current);
    change(next, args);
    check(fingerprint(current) !== fingerprint(next), "No change requested.");
    next.revision++;
    if ("variants" in next) validateProduct(state, next);
    const newStock =
      "status" in current &&
      current.status === "draft" &&
      "variants" in next &&
      next.status === "active"
        ? stockRows(state.storeId, next)
        : [];
    const summary: Record<string, unknown> = {
      action: name,
      id: current.id,
      before:
        "available" in current
          ? inventoryView(state, current)
          : structuredClone(current),
      after: "available" in next ? inventoryView(state, next) : next,
    };
    if (newStock.length) summary.initialStock = newStock;
    if (area === "products") summary.currency = "BDT";
    const revision = fingerprint({ store: state.storeId, summary });
    return { current, next, revision, summary, newStock };
  }
  return {
    name,
    description,
    area,
    scope: area + ".change.request",
    input: input as z.ZodObject,
    prepare(state: Commerce, args: unknown) {
      const { revision, summary } = plan(state, args);
      return { revision, summary };
    },
    // Internal only. The calling transaction checks prepare().revision against the approved fingerprint first.
    apply(state: Commerce, args: unknown) {
      const { current, next, newStock } = plan(state, args);
      Object.assign(current, next);
      state.inventory.push(...newStock);
    },
  };
}

function activeProduct(state: Commerce, args: { productId: string }) {
  const p = find(state.products, args.productId);
  check(p.status === "active", "Use draft editing for unpublished products.");
  return p;
}
function currentOrder(state: Commerce, args: { orderId: string }) {
  return find(state.orders, args.orderId);
}
export const proposalTools = [
  proposal(
    "propose_product_activation",
    "Request approval to activate a saved product draft.",
    "products",
    z.strictObject({ productId }),
    (state, args) => find(state.products, args.productId),
    (next) => {
      check(next.status === "draft", "This product is already active.");
      next.status = "active";
    },
  ),
  proposal(
    "propose_product_update",
    "Request approval to update active product text, SEO, tags or images.",
    "products",
    z.strictObject({ productId, patch: productPatch }),
    activeProduct,
    (next, args) => {
      Object.assign(next, args.patch);
    },
  ),
  proposal(
    "propose_variant_update",
    "Request approval to edit an active variant title and SKU.",
    "products",
    z.strictObject({
      productId,
      variantId: id,
      title: text(100),
      sku: text(64),
    }),
    activeProduct,
    (next, args) => {
      Object.assign(find(next.variants, args.variantId), {
        sku: args.sku,
        title: args.title,
      });
    },
  ),
  proposal(
    "propose_price_update",
    "Request approval for a variant price and optional comparison price. Null clears comparison.",
    "products",
    z.strictObject({ ...selection, ...prices }),
    activeProduct,
    (next, args) => {
      check(
        args.variantId || next.variants.length === 1,
        "Select the variant to price.",
      );
      const v = args.variantId
        ? find(next.variants, args.variantId)
        : next.variants[0]!;
      v.price = args.price;
      if (args.compareAtPrice !== undefined)
        v.compareAtPrice = args.compareAtPrice;
    },
  ),
  proposal(
    "propose_inventory_adjustment",
    "Request an available-stock change at one location. Use a signed count.",
    "inventory",
    z.strictObject({
      inventoryId: id,
      delta: z.int().min(-1000000).max(1000000),
    }),
    (state, args) => find(state.inventory, args.inventoryId),
    (next, args) => {
      next.available += args.delta;
      check(
        next.available >= 0 && next.available <= 2147483647,
        "Available stock would be invalid.",
      );
    },
  ),
  proposal(
    "propose_order_confirmation",
    "Request confirmation of one pending order.",
    "orders",
    z.strictObject({ orderId: id }),
    currentOrder,
    (next) => {
      check(next.status === "pending", "Only pending orders can be confirmed.");
      next.status = "confirmed";
    },
  ),
  proposal(
    "propose_order_tags",
    "Request replacement of the order's tag list.",
    "orders",
    z.strictObject({ orderId: id, tags }),
    currentOrder,
    (next, args) => {
      next.tags = args.tags;
    },
  ),
  proposal(
    "propose_tracking_update",
    "Request new tracking information for an existing shipment on a confirmed order.",
    "orders",
    z.strictObject({
      orderId: id,
      shipmentId: id,
      carrier: text(80),
      trackingNumber: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
    }),
    currentOrder,
    (next, args) => {
      check(next.status === "confirmed", "Order must be confirmed.");
      Object.assign(find(next.shipments, args.shipmentId), {
        carrier: args.carrier,
        trackingNumber: args.trackingNumber,
      });
    },
  ),
];
