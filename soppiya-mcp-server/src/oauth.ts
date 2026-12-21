import { z } from "zod";
import type { Express } from "express";
import type { Database } from "./db.js";
import { uid, same, digest, requireThat, type Config } from "./config.js";
import {
  allowed,
  connect,
  active,
  demoPerson,
  load,
  record,
  revoke,
  scopes,
  readScopes,
  has,
} from "./access.js";
import { type Handle, adminSession, adminPerson } from "./identity.js";
const client = "soppiya-local";
const page = (title: string, content: string) =>
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
  title +
  "</title><style>body{margin:auto;padding:4% 6%;max-width:520px;background:#f5f7fa;color:#132c30;font:16px/1.5 system-ui}main{background:white;border-radius:20px;padding:30px;border:1px solid #dce4e6}h1{font-size:24px}label{display:block;padding:6px}button{background:#115953;color:white;border:0;border-radius:10px;margin:12px 5px 0 0;padding:14px;font-weight:600}button:last-of-type{background:#e3ebed;color:#163737}input{accent-color:#115953}</style><main><b>SOPPIYA / LOCAL DEMO</b><h1>" +
  title +
  "</h1>" +
  content +
  "</main></html>";
type Code = Handle & { challenge: string };
export function metadata(cfg: Config) {
  return {
    resource: cfg.endpoint,
    authorization_servers: [cfg.issuer],
    scopes_supported: cfg.demo ? ["store.read"] : [...readScopes],
    bearer_methods_supported: ["header"],
    resource_name: cfg.demo ? "Soppiya Demo" : "Soppiya",
  };
}
export function oauth(app: Express, cfg: Config, db: Database) {
  app.get(
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ],
    (_req, res) => res.json(metadata(cfg)),
  );
  if (!cfg.demo) return;
  app.get("/.well-known/oauth-authorization-server", (_req, res) =>
    res.json({
      issuer: cfg.issuer,
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: cfg.issuer + "/oauth/authorize",
      token_endpoint: cfg.issuer + "/oauth/token",
      revocation_endpoint: cfg.issuer + "/oauth/revoke",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [...scopes, "offline_access"],
    }),
  );
  const query = z.object({
    client_id: z.literal(client),
    redirect_uri: z.literal(cfg.callback),
    resource: z.literal(cfg.endpoint),
    response_type: z.literal("code"),
    state: z.string().min(1).max(1024),
    code_challenge: z.string().regex(/^[\w-]{43}$/),
    code_challenge_method: z.literal("S256"),
    scope: z.string().max(600).default("store.read"),
  });
  type Consent = {
    account: string;
    sessionHash: string;
    state: string;
    challenge: string;
    options: string[];
    offline: boolean;
  };
  app.get("/oauth/authorize", adminSession(cfg, db), async (req, res) => {
    const q = query.parse(req.query);
    if (!res.locals.user) {
      res.redirect("/?returnTo=" + encodeURIComponent(req.originalUrl));
      return;
    }
    const p = adminPerson(res);
    const nonce = uid();
    const requested = [
      ...new Set(["store.read", ...q.scope.trim().split(/ +/)]),
    ];
    const options = await db.run(async (tx) => {
      const s = await load(tx, p);
      const permitted = allowed(s, p);
      const options = requested.filter((x) => x !== "offline_access");
      requireThat(
        options.every((scope) => permitted.includes(scope)),
        403,
        "Ask the store owner for the requested permissions.",
      );
      await tx.put(
        "consent",
        nonce,
        {
          account: p.id,
          sessionHash: digest(res.locals.sessionKey),
          state: q.state,
          challenge: q.code_challenge,
          options,
          offline: requested.includes("offline_access"),
        },
        300000,
      );
      return options;
    });
    // Send the origin on a same-site form POST without disclosing the query string.
    res.set("Referrer-Policy", "strict-origin");
    // Only allowlisted scope strings and synthetic account names enter this form.
    const choices = options
      .map((scope) => {
        const required = scope === "store.read";
        const attr = required
          ? "checked disabled"
          : scope.endsWith(".read")
            ? "checked"
            : "";
        return (
          '<label><input type="checkbox" name="scope" value="' +
          scope +
          '" ' +
          attr +
          ">" +
          scope +
          (required ? " (required)" : "") +
          "</label>"
        );
      })
      .join("");
    res.send(
      page(
        "Connect your local MCP client?",
        "<p>" +
          p.name +
          " · <strong>" +
          p.storeName +
          '</strong></p><p>Grant access to this fictional store. Changes require read permission in the same area. Theme code also requires draft permission. Live changes need separate approval.</p><form method="post" action="/oauth/consent"><input type="hidden" name="nonce" value="' +
          nonce +
          '">' +
          choices +
          (requested.includes("offline_access")
            ? "<p>Includes renewable access for up to 7 days per renewal.</p>"
            : "") +
          '<button name="decision" value="allow">Allow access</button><button name="decision" value="deny">Cancel</button></form>',
      ),
    );
  });
  app.post("/oauth/consent", async (req, res) => {
    // Single-use nonce binds this form to the account and browser which requested it.
    requireThat(req.get("origin") === cfg.origin);
    const b = z
      .object({
        nonce: z.string().length(43),
        decision: z.enum(["allow", "deny"]),
        scope: z.union([z.string(), z.array(z.string())]).optional(),
      })
      .parse(req.body);
    const session = /soppiya_demo=([\w-]{43})(?:;|$)/.exec(
      req.get("cookie") ?? "",
    )?.[1];
    requireThat(session);
    const location = await db.run(async (tx) => {
      const consent = await tx.get<Consent>("consent", b.nonce, true);
      const account = await tx.get<{ accountId: string }>("session", session);
      const p = account && demoPerson(account.accountId);
      requireThat(
        consent &&
          p &&
          p.id === consent.account &&
          same(digest(session), consent.sessionHash),
      );
      const params = new URLSearchParams({
        state: consent.state,
        iss: cfg.issuer,
      });
      if (b.decision === "deny") params.set("error", "access_denied");
      else {
        const list = [
          ...new Set([
            "store.read",
            ...(typeof b.scope === "string" ? [b.scope] : (b.scope ?? [])),
          ]),
        ];
        requireThat(list.every((x) => consent.options.includes(x)));
        const s = await load(tx, p);
        const g = connect(
          s,
          p,
          "Local MCP client",
          list.filter((scope) => has(list, scope)),
        );
        const code = uid();
        await tx.put(
          "code",
          code,
          {
            accountId: p.id,
            grantId: g.id,
            challenge: consent.challenge,
            offline: consent.offline,
          },
          60000,
        );
        await tx.save(s.id, s);
        params.set("code", code);
      }
      return cfg.callback + "?" + params;
    });
    res.redirect(303, location);
  });
  app.post("/oauth/token", async (req, res) => {
    const b = req.body ?? {};
    if (
      b.client_id !== client ||
      b.resource !== cfg.endpoint ||
      !req.is("application/x-www-form-urlencoded")
    ) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const initial = b.grant_type === "authorization_code";
    const key = initial ? b.code : b.refresh_token;
    if (
      (!initial && b.grant_type !== "refresh_token") ||
      typeof key !== "string" ||
      key.length !== 43
    ) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    const response = await db.run(async (tx) => {
      const ref = await tx.get<Code & { offline: boolean }>(
        initial ? "code" : "refresh",
        key,
        initial,
      );
      const p = ref && demoPerson(ref.accountId);
      if (!p) return null;
      if (
        initial &&
        (b.redirect_uri !== cfg.callback ||
          typeof b.code_verifier !== "string" ||
          !/^[-A-Za-z0-9._~]{43,128}$/.test(b.code_verifier) ||
          !same(digest(b.code_verifier), ref.challenge))
      )
        return null;
      const s = await load(tx, p);
      let g;
      try {
        g = active(s, ref.grantId, p);
      } catch {
        return null;
      }
      const scope = [...g.scopes, ...(ref.offline ? ["offline_access"] : [])];
      if (!initial) {
        if (b.scope !== undefined) {
          const requested =
            typeof b.scope === "string"
              ? new Set(b.scope.trim().split(/ +/))
              : new Set();
          if (
            requested.size !== scope.length ||
            scope.some((s) => !requested.has(s))
          )
            return { error: "invalid_scope" };
        }
        if (!(await tx.get("refresh", key, true))) return null;
      }
      const access_token = uid(),
        refresh_token = ref.offline ? uid() : undefined;
      const handle = { accountId: p.id, grantId: g.id, offline: ref.offline };
      await tx.put("access", access_token, handle, 900000);
      if (refresh_token)
        await tx.put("refresh", refresh_token, handle, 7 * 86400000);
      return {
        access_token,
        token_type: "Bearer",
        expires_in: 900,
        refresh_token,
        scope: scope.join(" "),
      };
    });
    if (!response) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    res.status("error" in response ? 400 : 200).json(response);
  });
  app.post("/oauth/revoke", async (req, res) => {
    const key = req.body?.token;
    if (typeof key === "string" && key.length === 43)
      await db.run(async (tx) => {
        const ref =
          (await tx.get<Handle>("access", key, true)) ??
          (await tx.get<Handle>("refresh", key, true));
        const p = ref && demoPerson(ref.accountId);
        if (!p) return;
        const s = await load(tx, p),
          g = s.connections.find(
            (g) => g.id === ref.grantId && g.userId === p.id,
          );
        if (g && !g.revokedAt) {
          revoke(s, g);
          record(s, p, "revoke", "ok", g.id);
          await tx.save(s.id, s);
        }
      });
    res.status(200).end();
  });
}
