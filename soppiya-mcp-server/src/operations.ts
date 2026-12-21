import { z } from "zod";
import { now, uid, requireThat, id, Fault } from "./config.js";
import {
  active,
  authority,
  demoPerson,
  has,
  record,
  type Grant,
  type Person,
  type Proposal,
  type Store,
} from "./access.js";
import { commerceTools, proposalTools, CommerceError } from "./commerce.js";
import {
  themeTools,
  publication,
  applyPublication,
  mediaIds,
  CanvasError,
} from "./themes.js";
import { graphTools, GraphError, GraphReader } from "./graph.js";
export { desktopOperations } from "./desktop/operations.js";

export const describeError = (e: unknown) => {
  if (e instanceof Fault) return e;
  if (e instanceof CommerceError || e instanceof GraphError)
    return new Fault(e.code === "FORBIDDEN" ? 403 : 400, e.message, e.code);
  if (e instanceof CanvasError)
    return new Fault(400, e.message, "CANVAS_ERROR");
  if (e instanceof z.ZodError)
    return new Fault(
      400,
      "Invalid input. Check field names and values.",
      "INVALID_INPUT",
    );
  return new Fault(500, "Request could not be completed.", "INTERNAL");
};
const publish = z.strictObject({
  action: z.enum(["publish", "restore"]),
  themeId: id,
});
const requestStatus = z.strictObject({ requestId: id });
export type Tool = {
  name: string;
  description: string;
  input: z.ZodObject;
  scope: string;
  write: boolean;
};
const registry: Tool[] = [
  {
    name: "get_store_context",
    description: "Identify the selected demo store and granted permissions.",
    scope: "store.read",
    input: z.strictObject({}),
    write: false,
  },
  ...commerceTools,
  ...themeTools,
  ...proposalTools.map((t) => ({ ...t, write: true })),
  {
    name: "request_approval",
    description:
      "Request admin approval to publish a specific draft or restore a historical version. Changed Liquid requires code review.",
    scope: "themes.publish.request",
    input: publish,
    write: true,
  },
  {
    name: "get_approval_status",
    description: "Check the status of a change requested by this connection.",
    scope: "store.read",
    input: requestStatus,
    write: false,
  },
];
export function available(g: Grant, graph: boolean) {
  return (graph ? graphTools : registry).filter(
    (t) =>
      has(g.scopes, t.scope) &&
      (t.name !== "get_collection_products" || has(g.scopes, "products.read")),
  );
}
function prepare(s: Store, kind: string, args: Record<string, unknown>) {
  if (kind === "request_approval") {
    const { themeId, action } = publish.parse(args);
    return {
      area: "themes" as const,
      themeId,
      ...publication(s.canvas!, action, themeId),
    };
  }
  const tool = proposalTools.find((t) => t.name === kind);
  requireThat(tool);
  return {
    area: tool.area,
    needsReview: false,
    ...tool.prepare(s.commerce!, args),
  };
}
function enqueue(
  s: Store,
  g: Grant,
  kind: string,
  scope: string,
  args: Record<string, unknown>,
) {
  refreshRequests(s);
  const plan = prepare(s, kind, args);
  let request = s.requests.find(
    (r) =>
      r.status === "pending" &&
      r.grantId === g.id &&
      r.kind === kind &&
      r.revision === plan.revision,
  );
  if (!request) {
    requireThat(
      s.requests.filter((r) => r.status === "pending").length < 100,
      409,
      "Resolve pending changes before adding more.",
    );
    request = {
      ...plan,
      id: uid(),
      createdAt: now(),
      client: g.client,
      grantId: g.id,
      userName: g.userName,
      scope,
      args,
      kind,
      status: "pending",
    };
    s.requests.unshift(request);
  }
  return {
    requestId: request.id,
    status: request.status,
    summary: request.summary,
    needsReview: request.needsReview,
  };
}
function refresh(s: Store, r: Proposal) {
  if (r.status !== "pending") return;
  try {
    const g = s.connections.find((g) => g.id === r.grantId);
    const actor = g && demoPerson(g.userId);
    if (!actor || !g || !has(active(s, r.grantId, actor).scopes, r.scope)) {
      r.status = "revoked";
      return;
    }
    if (
      prepare(s, r.kind, r.args).revision !== r.revision ||
      Date.parse(r.createdAt) + 86400000 <= Date.now()
    )
      r.status = "stale";
  } catch (e) {
    if (e instanceof CommerceError || e instanceof CanvasError)
      r.status = "stale";
    else if (e instanceof Fault) r.status = "revoked";
    else throw e;
  }
}
export function refreshRequests(s: Store) {
  let changed = false;
  for (const r of s.requests) {
    const previous = r.status;
    refresh(s, r);
    changed ||= previous !== r.status;
  }
  return changed;
}
export const decision = z.strictObject({
  id,
  decision: z.enum(["review", "approve", "reject"]),
});
export function decide(s: Store, p: Person, input: unknown) {
  const d = decision.parse(input);
  const r = s.requests.find((r) => r.id === d.id);
  requireThat(r, 404, "Request unavailable");
  const caps = authority(s, p, r);
  requireThat(caps.visible);
  refresh(s, r);
  requireThat(
    r.status === "pending",
    409,
    "Request is closed or has changed. Review the latest version.",
    "STALE_REQUEST",
  );
  if (d.decision === "review") {
    requireThat(caps.canReview);
    r.reviewedBy = p.name;
    r.reviewerId = p.id;
  } else if (d.decision === "reject") {
    requireThat(caps.canReject);
    r.status = "rejected";
  } else {
    requireThat(caps.canApprove);
    if (r.kind === "request_approval") {
      const args = publish.parse(r.args);
      applyPublication(s.canvas!, args.action, args.themeId);
    } else {
      const tool = proposalTools.find((t) => t.name === r.kind);
      requireThat(tool);
      tool.apply(s.commerce!, r.args);
    }
    r.status = "approved";
    refreshRequests(s);
  }
  record(s, p, d.decision + "_" + r.kind, "ok", r.id);
  return { status: r.status };
}
export async function invoke(
  s: Store,
  g: Grant,
  name: string,
  raw: unknown,
  reader?: GraphReader,
): Promise<unknown> {
  const tool = available(g, !!reader).find((t) => t.name === name);
  requireThat(tool);
  const args = tool.input.parse(raw) as Record<string, unknown>;
  if (reader) return reader.run(name, args);
  requireThat(s.commerce && s.canvas);
  s.commerce.mediaIds = mediaIds(s.canvas);
  if (name === "get_store_context")
    return {
      id: s.id,
      name: s.name,
      mode: "demo",
      scopes: g.scopes,
      currency: "BDT",
    };
  if (name === "get_approval_status") {
    const r = s.requests.find(
      (r) => r.id === args.requestId && r.grantId === g.id,
    );
    requireThat(r && has(g.scopes, r.scope), 404, "Request unavailable");
    refresh(s, r);
    return {
      requestId: r.id,
      status: r.status,
      reviewed: !!r.reviewedBy,
      needsReview: r.needsReview,
    };
  }
  const commerce = commerceTools.find((t) => t.name === name);
  const canvas = themeTools.find((t) => t.name === name);
  if (!commerce && !canvas) return enqueue(s, g, name, tool.scope, args);
  const result = commerce
    ? await commerce.run(s.commerce, args)
    : await canvas!.run(s.canvas, args);
  if (tool.write) refreshRequests(s);
  return result;
}
export async function sample(
  s: Store,
  g: Grant,
  action: "price" | "theme" | "restore",
) {
  if (action === "restore") {
    const target = s.canvas!.themes.findLast((t) => t.kind === "history");
    requireThat(target, 409, "No previous publication available.");
    return invoke(s, g, "request_approval", {
      themeId: target.id,
      action: "restore",
    });
  }
  if (action === "price") {
    const prod = s.commerce!.products[0]!;
    return invoke(s, g, "propose_price_update", {
      productId: prod.id,
      variantId: prod.variants[0].id,
      price: prod.variants[0].price === 2800 ? 3500 : 2800,
    });
  }
  const target = s.canvas!.themes.find((t) => t.kind === "draft");
  requireThat(target, 409, "No draft available.");
  const themeId = target.id;
  const type = "feature-card-" + target.revision;
  await invoke(s, g, "create_theme_section", {
    themeId,
    expectedRevision: target.revision,
    type,
    name: "Feature card",
    markup: "<h2>{{ section.settings.title | escape }}</h2>{% blocks %}",
    settings: [{ id: "title", label: "Title", default: "The new arrivals" }],
    styles: [{ padding: 32, color: "#102833", background: "#d1e6de" }],
  });
  await invoke(s, g, "update_theme_layout", {
    themeId,
    expectedRevision: target.revision,
    sections: [
      { id: "hero", type: "hero", settings: { title: "New season" } },
      { id: "card", type },
    ],
  });
  return invoke(s, g, "request_approval", { themeId, action: "publish" });
}
