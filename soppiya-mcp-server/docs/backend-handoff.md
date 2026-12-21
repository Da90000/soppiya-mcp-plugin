# Handoff to the Soppiya backend developer

## First milestone

Provide a supported sign-in flow, a test deployment and two independent authorized test merchants. Each should be able to connect one AI client to one store, read its own products and unpublished Canvas files, and disconnect. Reusing the existing Soppiya identity service and Graph is preferable. This service runs separately from the core application.

**Status** — The routes below are proposed integration contracts implemented on the MCP side. They are not claims about existing Soppiya endpoints. The application defaults to synthetic data. Nothing here authorizes production access.

## Responsibilities

| Team | Work |
| --- | --- |
| Soppiya identity and Admin | Sign-in, account security, store choice, client registration, consent, current staff restrictions, approval delegates, grant and session revocation. Add a link to AI Connections in Admin. |
| Soppiya Graph | Return a short-lived store credential and a mapping of each allowed read scope to a confirmed Graph permission. Enforce ownership and permissions in Graph as well. |
| MCP server | Advertise the OAuth issuer, check each request with the bridge, apply scope restrictions, call named Graph reads, filter responses and keep a store-scoped record of use. |
| Infrastructure | HTTPS origin, PostgreSQL with encrypted storage and backups, private bridge access, secret rotation, quotas and monitoring. |

## OAuth for AI clients

1. Set `PUBLIC_ORIGIN` to the public HTTPS origin with no trailing slash. The resource is that origin plus `/mcp`. A 401 points to `/.well-known/oauth-protected-resource/mcp`.
2. Set `AUTH_ISSUER` to the authorization server origin. It must publish discovery metadata and support authorization code, PKCE S256, resource indicators, exact redirect matching and consent per client. Support a verified client metadata document or pre-register the approved clients. Use [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and [OpenAI plugin auth](https://developers.openai.com/plugins/build/auth) for interoperability.
3. Authenticate the merchant on Soppiya, show only their authorized stores, choose one, explain each requested scope and issue a token for this MCP resource. Grant read permissions incrementally. Staff need explicit owner enablement. Intersect consent with current membership and role policy for every request. Never grant a whole account to a store connection.
4. Enforce expiry, refresh rotation, uninstall, role removal and revocation. A fresh consent after revocation must have a new connection ID. Do not share passwords, account tokens, static Graph headers or client secrets with the AI app.

## Private bridge

Set `BRIDGE_ORIGIN` to a trusted HTTPS origin and put `BRIDGE_SECRET` in a secret manager. The server calls the following JSON POST routes with service authentication in the Authorization header. Use a high-entropy key of at least 32 characters. Permit these calls only from the MCP service. Reject redirects. Keep request and response bodies out of logs. Reject invalid sessions or grants with HTTP 401 or 403.

All times below are integer Unix seconds. A person contains `id`, `name`, `role` (owner or staff), `storeId` and `storeName`. IDs use letters, numbers, underscores or hyphens, up to 128 characters. Display names use at most 120 characters.

| POST route | Request fields | Successful response fields |
| --- | --- | --- |
| `/mcp-internal/introspect` | `token`, `resource` | `active: true`, `issuer`, `audience`, `expiresAt`, `connectionId`, `client` display name, `person`, `scopes`, `permissions`, `graphAuthorization` |
| `/mcp-internal/exchange` | `code`, `verifier`, `redirect_uri` | `session`, an opaque browser session handle |
| `/mcp-internal/session` | `session` | `active: true`, `person`, `expiresAt` |
| `/mcp-internal/disconnect` | `session`, `storeId`, `connectionId` | `ok: true` once revoked. Recheck owner or connection holder and handle retries safely. |
| `/mcp-internal/logout` | `session` | `ok: true` after ending the browser session |

The introspection endpoint must be trusted by the issuer. Validate audience, issuer, expiry, revocation and store membership before supplying downstream access. The `permissions` object maps approved MCP read scopes to permission names present in Graph's `whoami.permissions`. Missing mappings deny those reads. `graphAuthorization` is a separate, complete authorization header value for the selected store. The server refuses a value matching the MCP token, keeps this Graph credential in memory for the request and sends it only to the fixed Graph endpoint. See [read operations](graph.md) and [executable provider example](../tests/hosted.test.mjs).

For the Admin browser, `GET /auth/login` redirects to the issuer's proposed `/mcp-admin-login` with `redirect_uri`, `state`, `code_challenge` and `code_challenge_method=S256`. After Soppiya sign-in and store selection return one short-lived single-use code and the unchanged state to `PUBLIC_ORIGIN/auth/callback`. The bridge must verify the challenge and callback during exchange. The dashboard uses an HttpOnly Secure cookie, checks the session per request, and sends a CSRF header on state changes.

## Gates before enabling real changes

Graph mode currently exposes **reads only**. The simulated write paths cannot be turned into live mutations with a configuration switch.

- Verify isolated product drafts, draft media and exact price/market/variant identity. Confirm inventory adjustment semantics, allowed order transitions and shipment side effects with test fixtures.
- Provide conditional writes, immutable resource revisions, unique operation keys and lookup by operation key after a timeout. Preserve the original revision when staging a change. Reject stale approvals, consumed grants, expired requests, lost roles and unexpected targets. A read followed by an unconditional write cannot guarantee this.
- Provide isolated Canvas draft creation, a saved revision preview, allowed file paths, template validation, publication against the expected live revision, rollback and cache propagation. Confirm the actual Liquid compiler in a private Soppiya preview.
- Implement the live write adapter only after these guarantees are documented. Persist durable approval and execution records for each remote operation. Reconcile ambiguous outcomes through the backend before retrying. Keep code reviewer and publisher distinct. Never expose a raw GraphQL executor.
- Complete the [release checks](operations.md) for every area before public rollout. The current app is a local implementation and a read-only integration candidate.
