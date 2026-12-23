import { GraphError, GraphReader, graphTools, toolScopes } from "./graph.js";

// Store context is obtained from the identity query itself. There is no
// read_store permission on direct tokens. Unknown scopes fail closed.
export const directPermissions: Readonly<Record<string, string>> =
  Object.freeze({
    "products.read": "read_product",
    "inventory.read": "read_inventory",
    "orders.read": "read_order",
    "themes.read": "read_theme",
    "collections.read": "read_collection",
    "media.read": "read_media",
  });

// These operations use a different Graph resource from the MCP scope label.
export const directOverrides: Readonly<Record<string, string>> = Object.freeze({
  list_variants: "read_variant",
  list_prices: "read_market",
  list_shipments: "read_orderFulfillment",
});

export function validateDirectCredentials(storeId: string, token: string) {
  if (
    typeof storeId !== "string" ||
    !/^[A-Za-z0-9_.:-]{1,160}$/.test(storeId) ||
    typeof token !== "string" ||
    !/^[\x21-\x7e]{1,16384}$/.test(token) ||
    token === storeId
  ) {
    throw new GraphError("FORBIDDEN", "Invalid store configuration.");
  }
}

/** Trusted callers supply one pinned store and its raw authorization value.
 * Neither belongs in the arguments exposed to an MCP client. */
export async function runDirect(
  storeId: string,
  token: string,
  name: string,
  args: unknown,
  fetcher: typeof fetch = fetch,
  productScopeGranted = true,
) {
  validateDirectCredentials(storeId, token);
  const tool = graphTools.find((entry) => entry.name === name && !entry.write);
  if (!tool) {
    throw new GraphError(
      "UNSUPPORTED_TOOL",
      "Only named Graph reads are supported.",
    );
  }
  if (!productScopeGranted && toolScopes(tool).includes("products.read"))
    throw new GraphError("FORBIDDEN", "Product read access is required.");
  const permission = directOverrides[tool.name];
  const reader = new GraphReader(
    storeId,
    token,
    fetcher,
    permission
      ? { ...directPermissions, [tool.scope]: permission }
      : directPermissions,
    { identityOnlyStoreContext: true, collectionProof: productScopeGranted },
  );
  const result = await reader.run(tool.name, args);
  // Fail closed if an upstream content field unexpectedly reflects the token.
  if (JSON.stringify(result).includes(JSON.stringify(token).slice(1, -1))) {
    throw new GraphError("GRAPH_UNAVAILABLE", "Graph returned unsafe content.");
  }
  return result;
}
