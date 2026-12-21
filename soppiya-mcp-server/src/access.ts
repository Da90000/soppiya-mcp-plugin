import { z } from "zod";
import { uid, now, requireThat, id } from "./config.js";
import { type Canvas, seedCanvas } from "./themes.js";
import { type Commerce, seedCommerce } from "./commerce.js";
import type { Tx } from "./db.js";

export const areas = ["products", "inventory", "orders", "themes"] as const;
export const scopes = [
  "store.read",
  "products.read",
  "products.draft",
  "products.change.request",
  "inventory.read",
  "inventory.change.request",
  "orders.read",
  "orders.change.request",
  "collections.read",
  "media.read",
  "media.draft",
  "themes.read",
  "themes.draft",
  "themes.code.write",
  "themes.publish.request",
] as const;
export const readScopes = scopes.filter((s) => s.endsWith(".read"));
const includes = (arr: readonly string[], str: string) => arr.includes(str);
export const members = [
  {
    id: "maya",
    name: "Maya Rahman",
    role: "owner",
    storeId: "abc",
    storeName: "ABC Store",
  },
  {
    id: "rakib",
    name: "Rakib Hasan",
    role: "staff",
    storeId: "abc",
    storeName: "ABC Store",
  },
  {
    id: "nora",
    name: "Nora Islam",
    role: "owner",
    storeId: "north",
    storeName: "Northstar",
  },
  {
    id: "tania",
    name: "Tania Khan",
    role: "staff",
    storeId: "north",
    storeName: "Northstar",
  },
] as const;
export type Person = {
  id: string;
  name: string;
  role: "owner" | "staff";
  storeId: string;
  storeName: string;
};
export const staffInput = z.strictObject({
  id,
  enabled: z.boolean(),
  scopes: z.array(z.enum(scopes)).max(scopes.length),
  approvals: z.array(z.enum(areas)).max(areas.length),
  reviewer: z.boolean(),
});
export type Staff = z.infer<typeof staffInput> & { name: string };
export type Grant = {
  id: string;
  client: string;
  userId: string;
  userName: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};
export type Area = (typeof areas)[number];
export type Proposal = {
  id: string;
  grantId: string;
  userName: string;
  client: string;
  kind: string;
  area: Area;
  scope: string;
  status: "pending" | "approved" | "rejected" | "stale" | "revoked";
  createdAt: string;
  revision: string;
  args: Record<string, unknown>;
  summary: Record<string, unknown>;
  needsReview: boolean;
  reviewedBy?: string;
  reviewerId?: string;
  themeId?: string;
};
export type Store = {
  id: string;
  name: string;
  staff: Staff[];
  connections: Grant[];
  requests: Proposal[];
  events: {
    actor: string;
    action: string;
    outcome: string;
    at: string;
    userId: string;
    ref?: string;
  }[];
  commerce?: Commerce;
  canvas?: Canvas;
};
export const demoPerson = (account: string) =>
  members.find((m) => m.id === account);
export async function load(tx: Tx, p: Person, demo = true) {
  const s = await tx.state<Store>(p.storeId, () => ({
    id: p.storeId,
    name: p.storeName,
    requests: [],
    connections: [],
    events: [],
    staff: demo
      ? members
          .filter((m) => m.storeId === p.storeId && m.role === "staff")
          .map((m) => ({
            id: m.id,
            name: m.name,
            enabled: false,
            scopes: ["store.read"],
            approvals: [],
            reviewer: false,
          }))
      : [],
    ...(demo
      ? { commerce: seedCommerce(p.storeId), canvas: seedCanvas(p.storeId) }
      : {}),
  }));
  requireThat(s.id === p.storeId && demo === !!s.commerce);
  return s;
}
export function record(
  s: Store,
  p: Person,
  action: string,
  outcome: string,
  ref?: string,
) {
  s.events.unshift({
    actor: p.name,
    userId: p.id,
    action,
    outcome,
    at: now(),
    ref,
  });
  s.events.length = Math.min(s.events.length, 1000);
}
export function allowed(s: Store, p: Person): string[] {
  if (p.storeId !== s.id) return [];
  if (p.role === "owner") return [...scopes];
  const member = s.staff.find((x) => x.id === p.id && x.enabled);
  return member?.scopes ?? [];
}
export function has(list: readonly string[], scope: string) {
  const area = scope.split(".")[0];
  return (
    includes(list, scope) &&
    includes(list, area + ".read") &&
    (scope !== "themes.code.write" || includes(list, "themes.draft"))
  );
}
export function connect(s: Store, p: Person, client: string, list: string[]) {
  requireThat(
    list.length > 0 &&
      list.every((scope) => has(allowed(s, p), scope) && has(list, scope)),
    403,
    "Permission set is unavailable. Include read access for each requested area.",
  );
  const grant: Grant = {
    id: uid(),
    client,
    userId: p.id,
    userName: p.name,
    scopes: [...new Set(list)],
    createdAt: now(),
  };
  s.connections.unshift(grant);
  record(s, p, "connect", "ok", grant.id);
  return grant;
}
export function revoke(s: Store, g: Grant) {
  g.revokedAt = now();
  for (const r of s.requests)
    if (r.grantId === g.id && r.status === "pending") r.status = "revoked";
}
export function active(s: Store, grantId: string, p: Person, graph = false) {
  const grant = s.connections.find(
    (g) => g.id === grantId && g.userId === p.id && !g.revokedAt,
  );
  requireThat(
    p.storeId === s.id &&
      grant &&
      (graph || grant.scopes.every((scope) => has(allowed(s, p), scope))),
    401,
    "This connection is no longer active",
    "UNAUTHORIZED",
  );
  return grant;
}
export function changeStaff(s: Store, p: Person, input: unknown) {
  requireThat(p.storeId === s.id && p.role === "owner");
  const next = staffInput.parse(input),
    staff = s.staff.find((a) => a.id === next.id);
  requireThat(staff, 404, "Staff member unavailable");
  requireThat(
    next.scopes.every((x) => has(next.scopes, x)) &&
      (!next.reviewer || has(next.scopes, "themes.code.write")) &&
      next.approvals.every((a) =>
        has(
          next.scopes,
          a === "themes" ? "themes.publish.request" : a + ".change.request",
        ),
      ),
    400,
    "Include read access and the matching change permission for each area. Reviewers need theme code access.",
  );
  if (next.enabled && !next.scopes.includes("store.read"))
    next.scopes.unshift("store.read");
  Object.assign(staff, next);
  for (const g of s.connections)
    if (
      g.userId === staff.id &&
      !g.revokedAt &&
      (!staff.enabled || !g.scopes.every((scope) => has(staff.scopes, scope)))
    )
      revoke(s, g);
  if (!staff.enabled || !staff.reviewer)
    for (const r of s.requests)
      if (r.status === "pending" && r.reviewerId === staff.id) {
        delete r.reviewerId;
        delete r.reviewedBy;
      }
  record(s, p, "update_staff", "ok", staff.id);
}
export function authority(s: Store, p: Person, r: Proposal) {
  requireThat(s.id === p.storeId);
  const staff = s.staff.find((m) => m.enabled && m.id === p.id);
  const owner = p.role === "owner";
  const canManage = owner || !!staff?.approvals.includes(r.area);
  const mayReview = !!(
    staff?.reviewer && has(staff.scopes, "themes.code.write")
  );
  const pending = r.status === "pending";
  return {
    visible: canManage || (mayReview && r.needsReview),
    canReview: pending && mayReview && r.needsReview && !r.reviewedBy,
    canApprove:
      pending &&
      canManage &&
      (!r.needsReview || (!!r.reviewedBy && r.reviewerId !== p.id)),
    canReject: pending && (canManage || (mayReview && r.needsReview)),
  };
}
export function dashboard(s: Store, p: Person, graph: boolean) {
  requireThat(s.id === p.storeId);
  const owner = p.role === "owner";
  const requests = s.requests.flatMap((r) => {
    const { visible, ...caps } = authority(s, p, r);
    if (!visible) return [];
    const { args, revision, grantId, reviewerId, ...publicFields } = r;
    return [
      {
        ...publicFields,
        kind: r.kind === "request_approval" ? String(args.action) : r.kind,
        ...caps,
      },
    ];
  });
  return {
    canConnect: graph || has(allowed(s, p), "store.read"),
    connections: s.connections.filter((g) => owner || g.userId === p.id),
    staff: owner ? s.staff : [],
    requests,
    events: s.events.filter((e) => owner || e.userId === p.id).slice(0, 200),
    themes:
      !graph && has(allowed(s, p), "themes.read")
        ? s.canvas!.themes.map(({ id, title, revision, kind }) => ({
            id,
            title,
            revision,
            kind,
            isPublished: kind === "live",
          }))
        : [],
  };
}
