import type { Express, Request, Response } from "express";
import { createHmac } from "node:crypto";
import { z } from "zod";
import {
  Fault,
  digest,
  id,
  uid,
  same,
  requireThat,
  now,
  type Config,
} from "./config.js";
import {
  active,
  demoPerson,
  load,
  members,
  readScopes,
  scopes,
  areas,
  type Person,
  type Grant,
} from "./access.js";
import type { Database } from "./db.js";
import { GraphReader } from "./graph.js";
export type Handle = { accountId: string; grantId: string };
export type Access = { person: Person; grant: Grant; reader?: GraphReader };
const label = z.string().min(1).max(120);
const token = z.string().regex(/^[\x21-\x7e]{20,16384}$/);
const identity = z.object({
  id,
  name: label,
  storeId: id,
  storeName: label,
  role: z.enum(["owner", "staff"]),
});
const graphAccess = z.object({
  active: z.literal(true),
  issuer: z.string(),
  audience: z.string(),
  expiresAt: z.number().int(),
  person: identity,
  connectionId: id,
  client: label,
  scopes: z.array(z.enum(scopes)).max(scopes.length),
  permissions: z.record(z.string(), label),
  graphAuthorization: z.string().min(1).max(16384),
});
const graphSession = z.object({
  active: z.literal(true),
  person: identity,
  expiresAt: z.number().int(),
});

// This is a proposed first-party integration boundary. No browser or model can select the bridge or Graph destination.
export async function bridge<T extends z.ZodType>(
  cfg: Config,
  path: "introspect" | "exchange" | "session" | "disconnect" | "logout",
  body: object,
  schema: T,
): Promise<z.output<T>> {
  requireThat(!cfg.demo && !!cfg.secret);
  try {
    const response = await fetch(cfg.bridge + "/mcp-internal/" + path, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + cfg.secret,
      },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403)
      throw new Fault(401, "Soppiya authorization expired.", "UNAUTHORIZED");
    if (!response.ok) throw Error();
    const result = schema.safeParse(await response.json());
    requireThat(
      result.success,
      401,
      "Soppiya authorization not available.",
      "UNAUTHORIZED",
    );
    return result.data;
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault(
      503,
      "The Soppiya identity service is unavailable.",
      "UNAVAILABLE",
    );
  }
}
export async function authenticate(
  cfg: Config,
  db: Database,
  bearer: string,
): Promise<Access> {
  requireThat(
    token.safeParse(bearer).success,
    401,
    "Sign in to Soppiya.",
    "UNAUTHORIZED",
  );
  if (cfg.demo) {
    return db.run(async (tx) => {
      const ref = await tx.get<Handle>("access", bearer);
      const person = ref && demoPerson(ref.accountId);
      requireThat(
        person,
        401,
        "Expired or invalid access token.",
        "UNAUTHORIZED",
      );
      const s = await load(tx, person);
      const grant = active(s, ref.grantId, person);
      return { person, grant };
    });
  }
  const v = await bridge(
    cfg,
    "introspect",
    { token: bearer, resource: cfg.endpoint },
    graphAccess,
  );
  requireThat(
    v.issuer === cfg.issuer &&
      v.audience === cfg.endpoint &&
      v.expiresAt > Date.now() / 1000 &&
      !same(v.graphAuthorization.trim().replace(/^Bearer\s+/i, ""), bearer),
    401,
    "Invalid authorization.",
    "UNAUTHORIZED",
  );
  const person = v.person;
  const scopes = v.scopes.filter(
    (s) => s.endsWith(".read") && !!v.permissions[s],
  );
  requireThat(scopes.length, 403, "No verified read permissions.");
  const grant = await db.run(async (tx) => {
    const s = await load(tx, person, false);
    let g = s.connections.find((g) => g.id === v.connectionId);
    if (!g) {
      g = {
        id: v.connectionId,
        userId: person.id,
        userName: person.name,
        client: v.client,
        createdAt: now(),
        scopes,
      };
      s.connections.unshift(g);
    } else {
      requireThat(
        !g.revokedAt && g.userId === person.id && g.client === v.client,
        401,
        "Invalid connection.",
      );
      g.scopes = scopes;
    }
    await tx.save(s.id, s);
    return g;
  });
  return {
    person,
    grant,
    reader: new GraphReader(
      person.storeId,
      v.graphAuthorization,
      fetch,
      v.permissions,
    ),
  };
}

const cookieName = (cfg: Config) =>
  cfg.demo ? "soppiya_demo" : "__Host-soppiya_admin";
const options = (cfg: Config) => ({
  path: "/",
  httpOnly: true,
  secure: !cfg.demo,
  sameSite: "lax" as const,
  maxAge: 8 * 3600000,
});
function cookie(req: Request, name: string) {
  const found = (req.headers.cookie ?? "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(name + "="));
  if (!found) return "";
  try {
    return decodeURIComponent(found.slice(name.length + 1));
  } catch {
    return "";
  }
}
const csrf = (key: string) => digest("csrf:" + key);
export function adminSession(cfg: Config, db: Database) {
  return async (req: Request, res: Response, next: () => void) => {
    const name = cookieName(cfg);
    let key = cookie(req, name);
    let user: Person | undefined;
    if (cfg.demo) {
      const r = key
        ? await db.run((tx) => tx.get<{ accountId: string }>("session", key))
        : undefined;
      user = r ? demoPerson(r.accountId) : undefined;
      if (!r && req.method === "GET") {
        key = uid();
        await db.run((tx) =>
          tx.put("session", key, { accountId: "" }, 3600000),
        );
        res.cookie(name, key, options(cfg));
      }
    } else if (key) {
      try {
        const r = await bridge(cfg, "session", { session: key }, graphSession);
        requireThat(r.expiresAt > Date.now() / 1000, 401);
        user = r.person;
      } catch (e) {
        if (!(e instanceof Fault && e.status === 401)) throw e;
        res.clearCookie(name, { path: "/", secure: true });
        key = "";
      }
    }
    if (req.method === "POST") {
      requireThat(
        key &&
          same(req.get("x-csrf-token") ?? "", csrf(key)) &&
          (!req.get("origin") || req.get("origin") === cfg.origin),
        403,
        "Reload this page before continuing.",
      );
    }
    res.locals.user = user;
    res.locals.sessionKey = key;
    next();
  };
}
export function adminPerson(res: Response): Person {
  const p: Person | undefined = res.locals.user;
  requireThat(p, 401, "Sign in to Soppiya Admin.", "UNAUTHORIZED");
  return p;
}
export function identityRoutes(app: Express, cfg: Config, db: Database) {
  app.use("/api", adminSession(cfg, db));
  app.get("/api/session", async (_req, res) => {
    const p: Person | undefined = res.locals.user;
    res.json({
      mode: cfg.mode,
      csrf: csrf(res.locals.sessionKey),
      user: p ? { id: p.id, name: p.name, role: p.role } : null,
      store: p ? { id: p.storeId, name: p.storeName } : undefined,
      accounts: cfg.demo ? members : [],
      scopes: cfg.demo ? scopes : readScopes,
      areas,
      endpoint: cfg.endpoint,
    });
  });
  if (cfg.demo)
    app.post("/api/login", async (req, res) => {
      const accountId = id.parse(req.body?.accountId);
      requireThat(demoPerson(accountId));
      const key = uid();
      await db.run(async (tx) => {
        requireThat(await tx.get("session", res.locals.sessionKey, true));
        await tx.put("session", key, { accountId }, 8 * 3600000);
      });
      res.cookie(cookieName(cfg), key, options(cfg)).json({ ok: true });
    });
  app.post("/api/logout", async (_req, res) => {
    const key = res.locals.sessionKey;
    if (cfg.demo) await db.run((tx) => tx.get("session", key, true));
    else
      await bridge(
        cfg,
        "logout",
        { session: key },
        z.object({ ok: z.literal(true) }),
      );
    res
      .clearCookie(cookieName(cfg), { path: "/", secure: !cfg.demo })
      .json({ ok: true });
  });
  if (!cfg.demo) {
    const callback = cfg.origin + "/auth/callback";
    const pkce = (state: string) =>
      createHmac("sha256", cfg.secret)
        .update("admin-pkce:" + state)
        .digest("base64url");
    app.get("/auth/login", async (_req, res) => {
      const state = uid(),
        verifier = pkce(state);
      await db.run((tx) =>
        tx.put("admin-login", state, { pending: true }, 300000),
      );
      res.cookie("__Host-login", state, { ...options(cfg), maxAge: 300000 });
      const params = new URLSearchParams({
        redirect_uri: callback,
        state,
        code_challenge: digest(verifier),
        code_challenge_method: "S256",
      });
      res.redirect(cfg.issuer + "/mcp-admin-login?" + params);
    });
    app.get("/auth/callback", async (req, res) => {
      const { state, code } = z
        .object({ state: id, code: token })
        .parse(req.query);
      requireThat(same(cookie(req, "__Host-login"), state));
      const login = await db.run((tx) =>
        tx.get<{ pending: boolean }>("admin-login", state, true),
      );
      requireThat(login);
      const { session } = await bridge(
        cfg,
        "exchange",
        { code, verifier: pkce(state), redirect_uri: callback },
        z.object({ session: token }),
      );
      res
        .clearCookie("__Host-login", { path: "/", secure: true })
        .cookie(cookieName(cfg), session, options(cfg))
        .redirect(303, "/");
    });
  }
}
