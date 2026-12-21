import { z } from "zod";
import { decode, GraphError } from "./graph.js";

// Same GraphQL operation, fragment selections and accepted response formats
// as the product form. No browser identity, session or origin headers.
export const adminEditProduct = `mutation EditProduct($input: EditProduct!) {
  editProduct(input: $input) { ...ProductFragment __typename }
}
fragment MediaFragment on Media { _id url file_name type __typename }
fragment CategoryFragment on _Category {
  _id has_children name parent { _id name __typename } __typename
}
fragment MetafieldFragment on MetafieldData {
  _id metafield { _id __typename } value __typename
}
fragment VariantFragment on Variant {
  _id barcode cost_per_item country_of_origin { _id name __typename }
  height hs_code { _id code __typename }
  image { _id url file_name __typename }
  is_shipping_applicable length option1 option2 option3 status weight width
  return_window restocking_fee
  inventories { edges { node { _id available __typename } __typename } totalCount __typename }
  __typename
}
fragment ProductFragment on Product {
  _id title description status image { ...MediaFragment } media { ...MediaFragment }
  category { ...CategoryFragment } tags type meta_description meta_title meta_tags
  handle vendor option1 option2 option3 template metafields { ...MetafieldFragment }
  variants(first: 100) { edges { node { ...VariantFragment } __typename } totalCount __typename }
  __typename
}`;

export const formQuery = `query ProductFormForSeo($id: ID!) {
  product(cursor: $id) {
    _id store { _id } updatedAt title description status type vendor
    meta_title meta_description meta_tags tags category { _id }
    handle template option1 option2 option3
    media { _id store { _id } }
    metafields { metafield { _id store { _id } } value }
  }
}`;
export const formHeaders = {
  "Content-Type": "application/json",
  Accept: "application/graphql-response+json,application/json;q=0.9",
  "apollo-require-preflight": "true",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const field = z.string().max(10000).nullable();
const strings = z.array(field).max(500).nullable();
const owned = z.object({ _id: id, store: z.object({ _id: id }) });
const form = owned.extend({
  updatedAt: z.string().min(1),
  status: z.enum(["active", "draft"]),
  title: z.string().min(1),
  description: z.string().max(100000).nullable(),
  type: field,
  vendor: field,
  meta_title: field,
  meta_description: field,
  meta_tags: strings,
  tags: strings,
  category: z.object({ _id: id }).nullable(),
  handle: z.string().min(1),
  template: field,
  option1: field,
  option2: field,
  option3: field,
  media: z.array(owned).max(500).nullable(),
  metafields: z
    .array(z.object({ metafield: owned, value: strings }))
    .max(500)
    .nullable(),
});
export async function readAdminForm(
  storeId: string,
  token: string,
  productId: string,
  fetcher: typeof fetch,
) {
  const response = await fetcher("https://graph.soppiya.com/", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { ...formHeaders, Authorization: token },
    body: JSON.stringify({
      operationName: "ProductFormForSeo",
      query: formQuery,
      variables: { id: productId },
    }),
  });
  const { product } = await decode(response);
  const parsed = form.safeParse(product);
  if (
    !parsed.success ||
    JSON.stringify(parsed.data).includes(JSON.stringify(token).slice(1, -1))
  )
    throw new GraphError("SEO_FORM", "Cannot verify complete product form.");
  const p = parsed.data;
  if (
    p._id !== productId ||
    p.store._id !== storeId ||
    p.media?.some((m) => m.store._id !== storeId) ||
    p.metafields?.some((m) => m.metafield.store._id !== storeId)
  )
    throw new GraphError("FORBIDDEN", "Product form ownership check failed.");
  // Only reconstruct the fields submitted by Admin. Never accept arbitrary
  // product fields from the client or reuse another product's field values.
  const input = {
    cursor: p._id,
    vendor: p.vendor,
    type: p.type,
    description: p.description,
    handle: p.handle,
    media: p.media === null ? null : p.media.map((m) => m._id),
    metafields:
      p.metafields === null
        ? null
        : p.metafields.map((m) => ({
            metafield: m.metafield._id,
            value: m.value,
          })),
    option1: p.option1,
    option2: p.option2,
    option3: p.option3,
    status: p.status,
    template: p.template,
    title: p.title,
  };
  return {
    input,
    revision: p.updatedAt,
    before: { metaTitle: p.meta_title, metaDescription: p.meta_description },
    unchanged: {
      input,
      tags: p.tags,
      metaTags: p.meta_tags,
      category: p.category,
    },
  };
}
