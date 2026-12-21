export type User = { id: string; name: string; role: "owner" | "staff" };
export type Session = {
  mode: "demo" | "graph";
  user: User | null;
  store?: { id: string; name: string };
  accounts: {
    id: string;
    name: string;
    storeName: string;
    role: User["role"];
  }[];
  scopes: string[];
  areas: string[];
  endpoint: string;
  csrf: string;
};
export type Access = {
  id: string;
  name: string;
  enabled: boolean;
  scopes: string[];
  approvals: string[];
  reviewer: boolean;
};
export type Connection = {
  id: string;
  client: string;
  userId: string;
  userName: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};
export type Proposal = {
  id: string;
  client: string;
  userName: string;
  kind: string;
  area: string;
  status: "pending" | "approved" | "rejected" | "stale" | "revoked";
  summary: Record<string, unknown>;
  createdAt: string;
  needsReview: boolean;
  reviewedBy?: string;
  canReview: boolean;
  canApprove: boolean;
  canReject: boolean;
  themeId?: string;
};
export type Activity = {
  at: string;
  actor: string;
  action: string;
  outcome: string;
};
export type Dashboard = {
  canConnect: boolean;
  connections: Connection[];
  staff: Access[];
  requests: Proposal[];
  events: Activity[];
  themes: {
    id: string;
    title: string;
    revision: number;
    isPublished: boolean;
    kind: string;
  }[];
};

export class RequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  post?: { csrf: string; body: object },
): Promise<T> {
  const response = await fetch("/api/" + path, {
    method: post ? "POST" : "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: post
      ? { "Content-Type": "application/json", "x-csrf-token": post.csrf }
      : {},
    body: post ? JSON.stringify(post.body) : undefined,
  });
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    throw new RequestError(
      response.status,
      typeof result?.error === "string"
        ? result.error
        : "Could not complete the request.",
    );
  }
  return result;
}

// The original URL is untrusted. Preserve only a local authorization request.
export function returnToAuthorization() {
  const candidate = new URLSearchParams(window.location.search).get("returnTo");
  if (!candidate?.startsWith("/oauth/authorize?")) return false;
  const url = new URL(candidate, location.origin);
  if (
    url.origin !== location.origin ||
    url.pathname !== "/oauth/authorize" ||
    url.hash
  )
    return false;
  location.replace(url.pathname + url.search);
  return true;
}
