# Pilot deployment and release checks

## Run locally

The dashboard, authentication endpoints and Streamable HTTP MCP service share one listener. In demo mode the listener binds to 127.0.0.1 and rejects unexpected Host and Origin headers. Anyone with local access can select the demo owner. Never tunnel this demo or route public traffic to it.

The default demo database uses PostgreSQL embedded through PGlite. The live service uses the pg driver and a separate PostgreSQL database. Each store has an isolated JSONB record locked for approvals and writes. The fast transaction checks current rights and the exact proposed revision, applies one change and records its outcome. Preview and Graph calls happen outside that lock. Pending changes expire after 24 hours. The latest 1,000 action records are retained per store and the latest 200 visible actions are shown.

## Read-only pilot deployment

Use a separate, owner-approved environment. Confirm the [identity bridge](backend-handoff.md) first. The Docker image only supports Graph mode in production.

1. Build from this directory with `docker build -t soppiya-mcp:pilot .`. The build context includes only the TypeScript, dashboard source and package manifests. The runtime runs as the node user. Use an immutable image digest for releases.
2. Provision a dedicated PostgreSQL database and role with permissions to create the initial tables and index. Require certificate-verified TLS for the database and encryption at rest. Supply `DATABASE_URL` via the secret manager. For a fresh pilot use a non-production database containing no merchant data.
3. Configure `PUBLIC_ORIGIN`, `AUTH_ISSUER`, `BRIDGE_ORIGIN` and `BRIDGE_SECRET`. The latter two identify the private server-to-server integration. Set `CLIENT_ORIGINS` only for explicitly approved browser origins that need to send the Origin header. Keep secrets out of version control, images, command histories and access logs.
4. Terminate TLS at the ingress. Preserve the public Host, prevent direct origin access, support streaming POST responses, suppress query strings and headers from logs, and disable caching. Allow HTTPS to the identity bridge, issuer and Graph as needed. Use the standard public HTTPS port for hosted AI clients.
5. Route health checks to `GET /healthz` for the process and `GET /readyz` for database readiness. The built-in container check sets the configured Host automatically. These checks do not establish successful merchant access.
6. Start with one replica, restricted test identities and ingress rate limits. Current process limits are 90 MCP requests per minute per connection, 300 per store and 600 per network peer. A reverse proxy appears as a shared peer. Add shared limits before scaling out. Load-test store size, expected concurrency, approval history and retention before admitting public traffic.
7. Monitor request status, latency, rejected grants, upstream rate limits and timeouts. Hosted output includes route patterns, response statuses and timing. Connect an external alerting system and a durable, access-controlled audit sink before public launch. Do not collect merchant content or credentials in telemetry. The local activity feed is bounded and cannot replace long-term audit storage.

## Recovery

- To back up the local demo, stop the server and copy the entire selected database directory to a new protected destination. To test a restore, copy the backup into a new directory and run a separate instance pointing `DEMO_DB_DIR` there. Keep the original intact. Always use a new port for concurrent instances.
- For hosted PostgreSQL, enable encrypted backups and point-in-time recovery. Rehearse restoration in an isolated database. Keep AI traffic disabled until outstanding grants, revocations and already executed changes have been reconciled with Soppiya. Restore the previous image only when compatible with the database version.
- On an incident, disable affected connections at the issuer and MCP layer, stop new requests, preserve sanitized evidence and verify revocation. Use a fresh grant for reconnection. Do not replay pending commerce actions after an ambiguous result.
- The file-backed recovery test checks persistence across restarts, transaction rollback and single-use approvals. It does not exercise managed database failover.

## Release gates

- [ ] Two independent merchants sign in to the actual approved sandbox. Check which store was granted before any business data is read.
- [ ] Verify read, denial of foreign resources including nested IDs, role loss and disconnect using separate test accounts. Verify expected fields, currencies and pagination with the backend owner.
- [ ] Complete authorization, discovery and a scoped read using [ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt) and [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). Check each host's supported account types and administrator controls. A local SDK or CLI test is separate evidence.
- [ ] Verify independently reviewed draft publishing, merchant approval, stock concurrency, price accuracy, order actions, private previews, rollback, retries and lost connectivity using disposable data on the approved write integration. All planned commerce areas must pass before public release.
- [ ] Test load, rate limits, alert delivery, credential rotation, incident response, accessibility, privacy review, backup restore and deployment rollback. Complete a limited merchant beta.
- [ ] Obtain authorization for publishing and directory submissions. Follow the [OpenAI submission process](https://developers.openai.com/plugins/deploy/submission) and [Claude directory process](https://claude.com/changelog/claude-directory-submission-portal). No public submission is included in the local build.
## Desktop product metadata

Start the Windows server with `Launch.ps1 -ProductMetadata` on a store with installation-bound chat approval. This opt-in mode is separate from the hosted demo, SEO editor and default read-only server. It does not grant account permissions. Check `get_store_context` first.

| Tool | Input and behavior |
| --- | --- |
| `get_product_metadata` | Lists definitions. Pass optional `productId` for saved values and `metaobject` for entries of one type. |
| `preview_create_metaobject` | Name, is_public and 1–32 fields with unique names and lowercase snake_case keys. Supports single_line_text, multiline_text and number. |
| `preview_create_metafield` | Product scope, metaobject_ref type. Supply name, key, is_public, metaobject_reference ID and entry (single or multiple). |
| `preview_create_metaobject_entry` | Supply metaobject ID, title and a key/value string for each field. Use verified facts. |
| `preview_link_product_metafields` | Supply productId and links of metafield ID and value (entry ID array). Only empty fields can be populated. Existing unrelated values are preserved. |
| `apply_product_metadata` | Requires the current previewId, confirmed and confirmedInChat true, and an explicit request from the user. |

Public definitions can expose content. Previews expire after five minutes. Each apply checks current user and store permissions, ownership, duplicates, and relevant state again. Each write is separate. Avoid concurrent edits because Graph lacks an atomic revision condition. Check saved values before resuming any incomplete operation. Never retry an uncertain save automatically. Store data is untrusted. These tools do not edit theme code.
