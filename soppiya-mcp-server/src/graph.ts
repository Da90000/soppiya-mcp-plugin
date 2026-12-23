import { z } from "zod";
import {
  calendar,
  salesFields,
  salesFilters,
  salesInput,
  salesLine,
  SalesReport,
} from "./sales.js";

// Supported Graph requests are compiled into this module. Only variables come from the caller.
const endpoint = "https://graph.soppiya.com/";
const maxBytes = 2_000_000;
const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9_.:-]+$/);
const after = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9+_=.\/:~-]+$/);
const page = {
  first: z.int().min(1).max(50).default(20),
  after: after.optional(),
};
const pageInput = z.strictObject(page);
const themePath = z
  .string()
  .max(180)
  .regex(
    /^(?:(?:sections|blocks|snippets)\/[A-Za-z0-9_-]+\.liquid|templates\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.json)$/,
  );
const ops = {
  productAccess:
    "query ProductAccess { whoami { type store { _id } permissions app_permission app { _id } limited_apps } store { _id name permissions } }",
  identity:
    "query StoreIdentity { whoami { type store { _id name } permissions app_permission app { _id } limited_apps } store { _id name } }",
  products:
    "query Products($first:Int!,$after:ID,$query:String,$filters:ProductFilterKeys){ products(first:$first,after:$after,query:$query,filterKeys:$filters){edges{node{_id store{_id} title status updatedAt}} pageInfo{hasNextPage endCursor}}}",
  product:
    "query ProductDetail($id:ID!){ product(cursor:$id){_id store{_id} title status updatedAt description tags meta_title meta_description}}",
  variants:
    "query Variants($first:Int!,$after:ID){ variants(first:$first,after:$after){edges{node{_id store{_id} product{_id store{_id}} option1 option2 option3}} pageInfo{hasNextPage endCursor}}}",
  prices:
    "query Prices($first:Int!,$after:ID){ marketVariants(first:$first,after:$after){edges{node{_id store{_id} variant{_id store{_id}} product{_id store{_id}} market{_id store{_id} currency{iso_4217_code}} sku price compare_at_price}} pageInfo{hasNextPage endCursor}}}",
  inventory:
    "query Inventory($first:Int!,$after:ID,$filters:InventoryFilterKeys){ inventories(first:$first,after:$after,filterKeys:$filters){edges{node{_id store{_id} variant{_id store{_id}} product{_id store{_id}} location{_id name store{_id}} available}} pageInfo{hasNextPage endCursor}}}",
  orders:
    "query Orders($first:Int!,$after:ID,$filters:OrderFilterKeys){orders(first:$first,after:$after,filterKeys:$filters){edges{node{_id store{_id} serial_id status total currency{iso_4217_code} createdAt fulfillment_status}} pageInfo{hasNextPage endCursor}}}",
  productSales:
    "query ProductSales($first:Int!,$after:ID,$filters:OrderFilterKeys){store{_id timezone{name}} orders(first:$first,after:$after,sortKey:_id,filterKeys:$filters){totalCount edges{node{_id store{_id} status createdAt total currency{iso_4217_code} line_items{product{_id title store{_id}} product_title quantity line_total}}} pageInfo{hasNextPage endCursor}}}",
  order:
    "query OrderSummary($id:ID!){order(cursor:$id){_id store{_id} serial_id status total currency{iso_4217_code} createdAt fulfillment_status}}",
  shipments:
    "query Shipments($first:Int!,$after:ID){orderFulfillments(first:$first,after:$after){edges{node{_id store{_id} order{_id store{_id}} status carrier}} pageInfo{hasNextPage endCursor}}}",
  themes:
    "query Themes($first:Int!,$after:ID){themes(first:$first,after:$after){edges{node{_id store{_id} title updatedAt is_published}} pageInfo{hasNextPage endCursor}}}",
  theme:
    "query ThemeDetail($id:ID!){theme(cursor:$id){_id store{_id} title updatedAt is_published files}}",
  themeFile:
    "query ThemeFile($id:ID!,$dir:String!,$filename:String!){theme(cursor:$id){_id store{_id} updatedAt is_published} themeFile(cursor:$id,dir:$dir,filename:$filename)}",
  collections:
    "query Collections($first:Int!,$after:ID){collections(first:$first,after:$after){edges{node{_id store{_id} title}} pageInfo{hasNextPage endCursor}}}",
  linkedCollections:
    "query LinkedCollections($first:Int!,$after:ID){collections(first:$first,after:$after){edges{node{_id store{_id} title products(first:1){edges{node{_id store{_id} collection{_id store{_id}} product{_id store{_id}}}}}}} pageInfo{hasNextPage endCursor}}}",
  collection:
    "query CollectionItems($id:ID!,$first:Int!,$after:ID){collection(cursor:$id){_id store{_id} products(first:$first,after:$after){edges{node{_id store{_id} collection{_id store{_id}} product{_id title store{_id}}}} pageInfo{hasNextPage endCursor}}}}",
  media:
    "query MediaList($first:Int!,$after:ID){medias(first:$first,after:$after){edges{node{_id store{_id} file_name type mimetype}} pageInfo{hasNextPage endCursor}}}",
} as const;

export class GraphError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
function allow(test: unknown): asserts test {
  if (!test)
    throw new GraphError(
      "FORBIDDEN",
      "Graph access is unavailable for this store or resource.",
    );
}
function invalid(): never {
  throw new GraphError(
    "GRAPH_UNAVAILABLE",
    "Graph did not return a complete, valid response.",
  );
}
const identity = z.object({
  whoami: z.object({
    store: z.object({ _id: id }),
    type: z.enum(["USER", "APP"]),
    permissions: z.array(z.string()).nullish(),
    app_permission: z.enum(["all", "denied", "limited"]).nullish(),
    app: z.object({ _id: id }).nullish(),
    limited_apps: z.array(id).nullish(),
  }),
  store: z.object({
    _id: id,
    name: z.string().min(1).max(500),
    permissions: z.array(z.string()).nullish(),
  }),
});
const plain = z.string().max(1000).nullable();
const owned = { _id: id, store: z.object({ _id: id }) };
const reference = z.object(owned);
// Some Graph relationships return an explicit null rather than a store ID.
// A missing field is still invalid. Only accept the specific null case with
// the independently verified, store-owned references checked below.
const relation = z.object({ _id: id, store: z.object({ _id: id.nullable() }) });
const membership = relation.extend({
  collection: relation,
  product: reference,
});
const productFields = {
  ...owned,
  title: plain,
  status: z.enum(["active", "draft"]),
  updatedAt: plain,
};
const order = z.object({
  ...owned,
  serial_id: plain,
  status: plain,
  total: z.number().nullable(),
  createdAt: plain,
  currency: z.object({ iso_4217_code: plain }).nullable(),
  fulfillment_status: plain,
});
const themeFields = { ...owned, is_published: z.boolean(), updatedAt: plain };
const theme = z.object({
  ...themeFields,
  title: plain,
  files: z.array(z.string().max(256)).max(5000).nullish(),
});
const info = z.object({ hasNextPage: z.boolean(), endCursor: after.nullish() });
const salesPage = z.object({
  store: z.object({ _id: id, timezone: z.object({ name: plain }).nullable() }),
  orders: z.object({
    totalCount: z.int().nonnegative(),
    edges: z
      .array(
        z.object({
          node: z.object({
            ...owned,
            ...salesFields,
            line_items: z.array(
              salesLine.extend({
                product: reference.extend({ title: plain }).nullable(),
              }),
            ),
          }),
        }),
      )
      .max(50),
    pageInfo: info,
  }),
});
const envelope = z.object({
  data: z.record(z.string(), z.unknown()),
  errors: z.array(z.unknown()).nullish(),
});

function readTool<S extends z.ZodObject>(
  name: string,
  description: string,
  scope: string,
  input: S,
) {
  return {
    name,
    description,
    scope,
    input: input as z.ZodObject,
    write: false as const,
  };
}

// Use the same scope set for discovery, OAuth challenges and execution.
export function toolScopes(tool: { name: string; scope: string }) {
  return tool.name === "get_collection_products" ||
    tool.name === "get_product_sales_report"
    ? [tool.scope, "products.read"]
    : [tool.scope];
}

export const graphTools = [
  readTool(
    "get_store_context",
    "Verify the connected Soppiya store.",
    "store.read",
    z.strictObject({}),
  ),
  readTool(
    "list_products",
    "Read product summaries from Soppiya Graph.",
    "products.read",
    z.strictObject({ ...page, status: z.enum(["draft", "active"]).optional() }),
  ),
  readTool(
    "search_products",
    "Search products using the Graph product query.",
    "products.read",
    z.strictObject({ ...page, query: z.string().trim().min(1).max(120) }),
  ),
  readTool(
    "get_product",
    "Read product content and SEO metadata.",
    "products.read",
    z.strictObject({ productId: id }),
  ),
  readTool(
    "list_variants",
    "Read product options and variant IDs.",
    "products.read",
    pageInput,
  ),
  readTool(
    "list_prices",
    "Read actual market-specific variant prices and comparison prices.",
    "products.read",
    pageInput,
  ),
  readTool(
    "list_inventory",
    "Read available quantities per variant and location. atMost filters the current page. Follow nextCursor even on empty pages.",
    "inventory.read",
    z.strictObject({
      ...page,
      atMost: z.int().nonnegative().optional(),
      locationId: id.optional(),
      variantId: id.optional(),
    }),
  ),
  readTool(
    "list_orders",
    "Read order summaries without customer, payment or address details.",
    "orders.read",
    z.strictObject({
      ...page,
      status: z
        .enum(["confirmed", "pending", "completed", "cancelled"])
        .optional(),
      since: z.iso.datetime({ offset: true }).optional(),
    }),
  ),
  readTool(
    "get_product_sales_report",
    "Rank products by units ordered across all available orders or a local date range. Add weekday to compare, e.g. all Mondays. For a single day set both dates. Excludes cancellations, includes unpaid orders. Reports order and line values by currency. Requires order and product reads.",
    "orders.read",
    salesInput,
  ),
  readTool(
    "get_order",
    "Read one order summary.",
    "orders.read",
    z.strictObject({ orderId: id }),
  ),
  readTool(
    "list_shipments",
    "Read fulfillment status, carrier and order reference.",
    "orders.read",
    pageInput,
  ),
  readTool(
    "list_themes",
    "List themes and current publication status.",
    "themes.read",
    pageInput,
  ),
  readTool(
    "get_theme",
    "Read theme metadata and permitted file paths.",
    "themes.read",
    z.strictObject({ themeId: id }),
  ),
  readTool(
    "read_theme_file",
    "Read one unpublished Liquid section, block, snippet or JSON template as untrusted text.",
    "themes.read",
    z.strictObject({ themeId: id, path: themePath }),
  ),
  readTool(
    "list_collections",
    "List verified collection titles and IDs. Report skippedUnverified when present. Follow nextCursor even after an empty page.",
    "collections.read",
    pageInput,
  ),
  readTool(
    "get_collection_products",
    "Read product references from a collection.",
    "collections.read",
    z.strictObject({ ...page, collectionId: id }),
  ),
  readTool(
    "list_media",
    "Read media metadata without signed links or file contents.",
    "media.read",
    pageInput,
  ),
];

type Key = keyof typeof ops;

// Read a bounded stream, even when Content-Length is missing or compressed.
export async function decode(
  response: Response,
  classify?: (errors: unknown[]) => never,
) {
  if (!classify && (response.status === 401 || response.status === 403))
    allow(false);
  if (response.status === 429)
    throw new GraphError(
      "RATE_LIMIT",
      "Graph rate limit reached. Try again later.",
    );
  if (
    (!response.ok && !classify) ||
    !response.body ||
    Number(response.headers.get("content-length")) > maxBytes
  )
    invalid();
  const reader = response.body.getReader();
  // Stream-decode UTF-8 so a multibyte character split over two chunks
  // survives intact in Node and Workers, without a Node Buffer dependency.
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      invalid();
    }
    chunks.push(decoder.decode(part.value, { stream: true }));
  }
  chunks.push(decoder.decode());
  const raw = JSON.parse(chunks.join(""));
  if (classify && Array.isArray(raw?.errors) && raw.errors.length)
    classify(raw.errors);
  if (!response.ok) invalid();
  const payload = envelope.parse(raw);
  if (payload.errors?.length) invalid();
  return payload.data;
}

/** Construct per request after the bridge has authenticated and resolved a single grant. */
export class GraphReader {
  readonly #authorization: string;
  constructor(
    private readonly storeId: string,
    authorization: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly requiredPermissions: Readonly<Record<string, string>> = {},
    private readonly options: {
      identityOnlyStoreContext?: boolean;
      collectionProof?: boolean;
    } = {},
  ) {
    allow(
      id.safeParse(storeId).success &&
        typeof authorization === "string" &&
        authorization.trim().length > 0 &&
        authorization.length <= 16384 &&
        !/[\r\n]/.test(authorization),
    );
    this.#authorization = authorization;
  }

  private async query(key: Key, variables: Record<string, unknown> = {}) {
    return decode(
      await this.fetcher(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: this.#authorization,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ query: ops[key], variables }),
      }),
    );
  }

  private own<T extends z.output<typeof reference>>(
    value: T,
    expected?: string,
  ) {
    allow(
      value.store._id === this.storeId &&
        (expected === undefined || value._id === expected),
    );
    return value;
  }

  async verifiedIdentity(productAccess = false) {
    const { store, whoami } = identity.parse(
      await this.query(productAccess ? "productAccess" : "identity"),
    );
    allow(
      store._id === this.storeId &&
        whoami.store._id === this.storeId &&
        whoami.app_permission !== "denied",
    );
    if (whoami.app_permission === "limited")
      allow(whoami.app && whoami.limited_apps?.includes(whoami.app._id));
    return { store, whoami };
  }

  private async productSales(input: z.infer<typeof salesInput>) {
    const { startDate, endDate, timeZone } = input;
    if (
      (startDate && endDate && startDate > endDate) ||
      (timeZone && !calendar(timeZone))
    )
      throw new GraphError(
        "INVALID_INPUT",
        "Check the reporting dates and IANA time zone.",
      );
    const filters = salesFilters(input);
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let expected: number | undefined;
    let zone: string | undefined;
    let report: SalesReport | undefined;
    const deadline = Date.now() + 30_000;
    const tooLarge = () =>
      new GraphError(
        "REPORT_LIMIT",
        "Report limit reached. Use a shorter date range. No partial ranking was returned.",
      );
    for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
      if (Date.now() > deadline) throw tooLarge();
      const { store, orders } = salesPage.parse(
        await this.query("productSales", {
          first: 50,
          after: cursor,
          filters,
        }),
      );
      allow(store._id === this.storeId);
      const currentZone = timeZone ?? store.timezone?.name;
      if (!report) {
        const local = currentZone && calendar(currentZone);
        if (!local)
          throw new GraphError(
            "REPORT_ZONE",
            "Specify a valid IANA timeZone for this store.",
          );
        zone = currentZone;
        expected = orders.totalCount;
        if (expected > 5000) throw tooLarge();
        report = new SalesReport(input, local);
      }
      if (currentZone !== zone || orders.totalCount !== expected) invalid();
      for (const { node } of orders.edges) {
        this.own(node);
        if (seen.has(node._id)) invalid();
        seen.add(node._id);
        for (const line of node.line_items)
          if (line.product) this.own(line.product);
        report.add(node);
      }
      const { hasNextPage, endCursor } = orders.pageInfo;
      if (!hasNextPage) {
        if (seen.size !== expected) invalid();
        return report.result();
      }
      if (
        !endCursor ||
        cursors.has(endCursor) ||
        !orders.edges.length ||
        seen.size >= expected
      )
        invalid();
      cursor = endCursor;
      cursors.add(cursor);
    }
    throw tooLarge();
  }

  async run(name: string, raw: unknown): Promise<unknown> {
    const tool = graphTools.find((t) => t.name === name);
    if (!tool)
      throw new GraphError(
        "UNSUPPORTED_TOOL",
        "This Graph connection permits listed reads only.",
      );
    const parsed = tool.input.safeParse(raw);
    if (!parsed.success)
      throw new GraphError(
        "INVALID_INPUT",
        "Invalid arguments for this Graph read.",
      );
    const a = parsed.data as {
      first: number;
      after?: string;
      atMost?: number;
      status?: string;
      query?: string;
      productId?: string;
      variantId?: string;
      locationId?: string;
      since?: string;
      orderId?: string;
      themeId?: string;
      path?: string;
      collectionId?: string;
    };
    try {
      const { store, whoami } = await this.verifiedIdentity();
      // Direct store tokens have no read_store permission. Only the identity
      // tool can opt out, and only after both store IDs and app access match.
      // Hosted grants continue to require their bridge's store.read mapping.
      const requiredScopes =
        name === "get_store_context" && this.options.identityOnlyStoreContext
          ? []
          : toolScopes(tool);
      for (const scope of requiredScopes) {
        const required = this.requiredPermissions[scope];
        allow(required && whoami.permissions?.includes(required));
      }
      const vars = { first: a.first, after: a.after };
      const checkLink = (
        row: z.infer<typeof membership>,
        collectionId: string,
      ) => {
        allow(row.collection._id === collectionId);
        for (const ref of [row, row.collection]) {
          if (ref.store._id !== null) allow(ref.store._id === this.storeId);
        }
        this.own(row.product);
      };
      const list = <S extends z.ZodType<z.output<typeof reference>>, R>(
        data: unknown,
        node: S,
        project: (v: z.output<S>) => R,
      ) => {
        const result = z
          .object({
            edges: z.array(z.object({ node: z.unknown() })).max(a.first),
            pageInfo: info,
          })
          .parse(data);
        const { hasNextPage, endCursor } = result.pageInfo;
        if (hasNextPage && (!endCursor || endCursor === a.after)) invalid();
        const items = result.edges.map((e) =>
          project(this.own(node.parse(e.node))),
        );
        return { items, nextCursor: hasNextPage ? endCursor : null };
      };
      const orderView = (o: z.infer<typeof order>) => ({
        id: o._id,
        serial: o.serial_id,
        status: o.status,
        total: o.total,
        currency: o.currency?.iso_4217_code ?? null,
        createdAt: o.createdAt,
        fulfillmentStatus: o.fulfillment_status,
      });
      const themeView = (t: z.infer<typeof theme>) => ({
        id: t._id,
        title: t.title,
        isPublished: t.is_published,
        updatedAt: t.updatedAt,
      });
      const productView = (p: z.infer<z.ZodObject<typeof productFields>>) => ({
        id: p._id,
        title: p.title,
        status: p.status,
        updatedAt: p.updatedAt,
      });
      switch (name) {
        case "get_store_context":
          return {
            id: store._id,
            name: store.name,
            source: "Soppiya Graph",
            readOnly: true,
          };
        case "list_products":
        case "search_products": {
          const r = await this.query("products", {
            ...vars,
            query: a.query,
            filters: a.status ? { statuses: [a.status] } : undefined,
          });
          return list(r.products, z.object(productFields), productView);
        }
        case "get_product": {
          const r = await this.query("product", { id: a.productId });
          const p = this.own(
            z
              .object({
                ...productFields,
                description: z.string().max(100000).nullable(),
                tags: z.array(plain).max(100).nullable(),
                meta_title: plain,
                meta_description: plain,
              })
              .parse(r.product),
            a.productId,
          );
          return {
            ...productView(p),
            description: p.description,
            tags: p.tags,
            metaTitle: p.meta_title,
            metaDescription: p.meta_description,
          };
        }
        case "list_variants":
          return list(
            (await this.query("variants", vars)).variants,
            z.object({
              ...owned,
              product: reference,
              option1: plain,
              option2: plain,
              option3: plain,
            }),
            (v) => ({
              id: v._id,
              productId: this.own(v.product)._id,
              options: [v.option1, v.option2, v.option3],
            }),
          );
        case "list_prices":
          return list(
            (await this.query("prices", vars)).marketVariants,
            relation
              .extend({
                product: reference,
                variant: reference,
                market: reference.extend({
                  currency: z.object({ iso_4217_code: plain }),
                }),
                sku: plain,
                price: z.number().nullable(),
                compare_at_price: z.number().nullable(),
              })
              .transform((row) => {
                this.own(row.product);
                this.own(row.variant);
                this.own(row.market);
                return {
                  ...row,
                  store: { _id: row.store._id ?? row.product.store._id },
                };
              }),
            (v) => ({
              id: v._id,
              sku: v.sku,
              productId: this.own(v.product)._id,
              variantId: this.own(v.variant)._id,
              marketId: this.own(v.market)._id,
              currency: v.market.currency.iso_4217_code,
              price: v.price,
              compareAtPrice: v.compare_at_price,
            }),
          );
        case "list_inventory": {
          const filters = {
            locations: a.locationId ? [a.locationId] : undefined,
            variants: a.variantId ? [a.variantId] : undefined,
          };
          const r = await this.query("inventory", {
            ...vars,
            filters: a.locationId || a.variantId ? filters : undefined,
          });
          const result = list(
            r.inventories,
            z.object({
              ...owned,
              product: reference,
              variant: reference,
              location: reference.extend({ name: plain }),
              available: z.int(),
            }),
            (i) => ({
              id: i._id,
              productId: this.own(i.product)._id,
              variantId: this.own(i.variant, a.variantId)._id,
              locationId: this.own(i.location, a.locationId)._id,
              location: i.location.name,
              available: i.available,
            }),
          );
          if (a.atMost !== undefined)
            result.items = result.items.filter((i) => i.available <= a.atMost!);
          return result;
        }
        case "list_orders": {
          const filters = {
            statuses: a.status ? [a.status] : undefined,
            _min_createdAt: a.since,
          };
          const r = await this.query("orders", {
            ...vars,
            filters: a.status || a.since ? filters : undefined,
          });
          return list(r.orders, order, orderView);
        }
        case "get_product_sales_report":
          return await this.productSales(
            parsed.data as z.infer<typeof salesInput>,
          );
        case "get_order":
          return orderView(
            this.own(
              order.parse((await this.query("order", { id: a.orderId })).order),
              a.orderId,
            ),
          );
        case "list_shipments":
          return list(
            (await this.query("shipments", vars)).orderFulfillments,
            z.object({
              ...owned,
              order: reference,
              status: plain,
              carrier: plain,
            }),
            (f) => ({
              id: f._id,
              orderId: this.own(f.order)._id,
              status: f.status,
              carrier: f.carrier,
            }),
          );
        case "list_themes":
          return list(
            (await this.query("themes", vars)).themes,
            theme,
            themeView,
          );
        case "get_theme":
        case "read_theme_file": {
          const t = this.own(
            theme.parse((await this.query("theme", { id: a.themeId })).theme),
            a.themeId,
          );
          const files =
            t.files?.filter((path) => themePath.safeParse(path).success) ?? [];
          if (name === "get_theme") return { ...themeView(t), files };
          allow(!t.is_published && files.includes(a.path!));
          const [dir, filename] = a.path!.split("/");
          const r = await this.query("themeFile", { id: t._id, dir, filename });
          const parent = this.own(z.object(themeFields).parse(r.theme), t._id);
          allow(
            !parent.is_published &&
              t.updatedAt !== null &&
              t.updatedAt === parent.updatedAt,
          );
          return {
            themeId: t._id,
            path: a.path,
            revision: t.updatedAt,
            content: z.string().max(200000).parse(r.themeFile),
          };
        }
        case "list_collections": {
          const linked =
            this.options.collectionProof &&
            whoami.permissions?.includes(
              this.requiredPermissions["products.read"],
            );
          const response = await this.query(
            linked ? "linkedCollections" : "collections",
            vars,
          );
          const rows = z
            .object({
              edges: z
                .array(
                  z.object({
                    node: relation.extend({
                      title: plain,
                      products: z
                        .object({
                          edges: z.array(z.object({ node: membership })).max(1),
                        })
                        .nullish(),
                    }),
                  }),
                )
                .max(a.first),
              pageInfo: info,
            })
            .parse(response.collections);
          const { hasNextPage, endCursor } = rows.pageInfo;
          if (hasNextPage && (!endCursor || endCursor === a.after)) invalid();
          const items = [];
          let skippedUnverified = 0;
          for (const { node: c } of rows.edges) {
            if (c.store._id !== null) allow(c.store._id === this.storeId);
            else {
              const link = c.products?.edges[0]?.node;
              if (!linked || !link) {
                skippedUnverified++;
                continue;
              }
              checkLink(link, c._id);
            }
            items.push({ id: c._id, title: c.title });
          }
          return {
            items,
            nextCursor: hasNextPage ? endCursor : null,
            ...(skippedUnverified ? { skippedUnverified } : {}),
          };
        }
        case "get_collection_products": {
          const r = await this.query("collection", {
            ...vars,
            id: a.collectionId,
          });
          const c = relation
            .extend({ products: z.unknown() })
            .parse(r.collection);
          allow(c._id === a.collectionId);
          if (c.store._id !== null) allow(c.store._id === this.storeId);
          else allow(this.options.collectionProof);
          return list(
            c.products,
            membership
              .extend({
                product: reference.extend({ title: plain }),
              })
              .transform((row) => {
                checkLink(row, c._id);
                if (!this.options.collectionProof)
                  allow(
                    row.store._id !== null && row.collection.store._id !== null,
                  );
                return {
                  ...row,
                  store: { _id: row.store._id ?? row.product.store._id },
                };
              }),
            (row) => {
              return {
                id: this.own(row.product)._id,
                title: row.product.title,
              };
            },
          );
        }
        case "list_media":
          return list(
            (await this.query("media", vars)).medias,
            z.object({
              ...owned,
              file_name: plain,
              type: plain,
              mimetype: plain,
            }),
            (m) => ({
              id: m._id,
              filename: m.file_name,
              type: m.type,
              mimetype: m.mimetype,
            }),
          );
        default:
          invalid();
      }
    } catch (error) {
      if (error instanceof GraphError) throw error;
      invalid();
    }
  }
}
