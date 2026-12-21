import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { z } from "zod";
import { type Config, Fault, id, requireThat } from "./config.js";
import {
  active,
  allowed,
  changeStaff,
  connect,
  dashboard,
  has,
  load,
  record,
  revoke,
} from "./access.js";
import {
  adminPerson,
  authenticate,
  bridge,
  identityRoutes,
} from "./identity.js";
import {
  describeError,
  decide,
  refreshRequests,
  sample,
} from "./operations.js";
import { previewHtml } from "./themes.js";
import { oauth } from "./oauth.js";
import { handleMcp, oauthChallenge } from "./mcp.js";
import type { Database } from "./db.js";

function limiter() {
  const windows = new Map<string, { count: number; end: number }>();
  return (key: string, limit: number) => {
    const t = Date.now();
    if (windows.size > 2000)
      for (const [k, v] of windows) if (v.end <= t) windows.delete(k);
    let current = windows.get(key);
    if (!current || current.end <= t) {
      requireThat(
        windows.size < 10000 || !!current,
        429,
        "Too many requests.",
        "RATE_LIMIT",
      );
      current = { count: 0, end: t + 60000 };
      windows.set(key, current);
    }
    requireThat(
      ++current.count <= limit,
      429,
      "Too many requests. Try again in one minute.",
      "RATE_LIMIT",
    );
  };
}
export function createApp(cfg: Config, db: Database) {
  const app = express(),
    limit = limiter();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" +
        (cfg.demo ? " " + new URL(cfg.callback).origin : "") +
        "; img-src 'self' data:; connect-src 'self'",
    });
    if (!cfg.demo) {
      res.set("Strict-Transport-Security", "max-age=31536000");
      const started = performance.now();
      res.once("finish", () => {
        // Only framework route patterns, never URLs, query strings or response contents.
        const route = req.route?.path ?? "unknown";
        console.log(
          JSON.stringify({
            service: "soppiya-mcp",
            route,
            status: res.statusCode,
            ms: Math.round(performance.now() - started),
          }),
        );
      });
    }
    const origin = req.get("origin");
    requireThat(
      req.get("host") === new URL(cfg.origin).host &&
        (!origin ||
          origin === cfg.origin ||
          (req.path === "/mcp" && cfg.origins.has(origin))),
      403,
      "Unexpected host or origin.",
    );
    if (req.path !== "/healthz")
      limit("network:" + req.socket.remoteAddress, 600);
    next();
  });
  app.get("/healthz", (_req, res) =>
    res.json({ status: "ok", mode: cfg.mode }),
  );
  app.get("/readyz", async (_req, res) => {
    try {
      await db.ping();
      res.json({ database: "ready" });
    } catch {
      res.status(503).json({ database: "unavailable" });
    }
  });
  app.post(
    "/mcp",
    async (req, res, next) => {
      // Only a genuinely absent credential can enter hosted discovery. A
      // malformed, revoked or expired bearer must still fail authentication.
      if (!cfg.demo && req.get("authorization") === undefined) return next();
      const token =
        /^Bearer ([^\s]+)$/i.exec(req.get("authorization") ?? "")?.[1] ?? "";
      const access = await authenticate(cfg, db, token);
      limit("grant:" + access.grant.id, 90);
      limit("store:" + access.person.storeId, 300);
      res.locals.access = access;
      next();
    },
    express.json({ limit: cfg.demo ? "3mb" : "24kb" }),
    async (req, res) => handleMcp(cfg, db, res.locals.access, req, res),
  );
  app.all("/mcp", (_req, res) => {
    res.set("Allow", "POST").status(405).end();
  });
  app.use(
    express.urlencoded({ extended: false, limit: "16kb", parameterLimit: 50 }),
  );
  app.use(express.json({ limit: "24kb" }));
  oauth(app, cfg, db);
  identityRoutes(app, cfg, db);
  app.get("/api/dashboard", async (_req, res) => {
    const p = adminPerson(res);
    const result = await db.run(async (tx) => {
      const s = await load(tx, p, cfg.demo);
      if (cfg.demo && refreshRequests(s)) await tx.save(s.id, s);
      return dashboard(s, p, !cfg.demo);
    });
    res.json(result);
  });
  app.post("/api/disconnect", async (req, res) => {
    const p = adminPerson(res);
    const input = z.strictObject({ id }).parse(req.body);
    await db.run(async (tx) => {
      const s = await load(tx, p, cfg.demo);
      const grant = s.connections.find(
        (g) => g.id === input.id && (p.role === "owner" || g.userId === p.id),
      );
      requireThat(grant, 404, "Connection unavailable");
      if (!grant.revokedAt) {
        if (!cfg.demo)
          await bridge(
            cfg,
            "disconnect",
            {
              session: res.locals.sessionKey,
              connectionId: grant.id,
              storeId: p.storeId,
            },
            z.object({ ok: z.literal(true) }),
          );
        revoke(s, grant);
        record(s, p, "disconnect", "ok", grant.id);
        await tx.save(s.id, s);
      }
    });
    res.json({ ok: true });
  });
  if (cfg.demo) {
    app.get("/api/preview/:themeId", async (req, res) => {
      const p = adminPerson(res);
      const html = await db.run(async (tx) => {
        const s = await load(tx, p);
        requireThat(has(allowed(s, p), "themes.read"));
        return previewHtml(s.canvas!, id.parse(req.params.themeId));
      });
      res
        .set(
          "Content-Security-Policy",
          "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
        )
        .type("html")
        .send(html);
    });
    app.post(["/api/staff", "/api/decide", "/api/demo"], async (req, res) => {
      const p = adminPerson(res);
      const result = await db.run(async (tx) => {
        const s = await load(tx, p);
        let result: unknown = { ok: true };
        if (req.path === "/api/staff") changeStaff(s, p, req.body);
        else if (req.path === "/api/decide") result = decide(s, p, req.body);
        else {
          const { action } = z
            .strictObject({
              action: z.enum(["connect", "price", "theme", "restore"]),
            })
            .parse(req.body);
          const connection = s.connections.find(
            (g) => g.userId === p.id && g.client === "Demo app" && !g.revokedAt,
          );
          if (action === "connect") {
            if (!connection) connect(s, p, "Demo app", allowed(s, p));
          } else {
            requireThat(connection, 409, "Connect the demo app to start.");
            result = await sample(s, active(s, connection.id, p), action);
            record(s, p, "demo_" + action, "ok", connection.id);
          }
        }
        await tx.save(s.id, s);
        return result;
      });
      res.json(result);
    });
  }
  app.use(
    express.static("public", {
      dotfiles: "deny",
      etag: false,
      lastModified: false,
    }),
  );
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use((e: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(e);
      return;
    }
    let err = describeError(e);
    if (e instanceof Error && "type" in e && e.type === "entity.too.large")
      err = new Fault(413, "Request too large.");
    else if (e instanceof SyntaxError) err = new Fault(400, "Invalid request.");
    if (err.status === 429) res.set("Retry-After", "60");
    if (req.path === "/mcp" && err.status === 401)
      res.set(
        "WWW-Authenticate",
        oauthChallenge(cfg, ["store.read"], "invalid_token"),
      );
    res.status(err.status).json({ error: err.message, code: err.code });
  });
  return app;
}
