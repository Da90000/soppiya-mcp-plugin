# Soppiya MCP Server

An independent implementation of AI Connections for Soppiya. Merchants can try it locally. It has no production credentials and has not been published by Soppiya.

## Connect a real store

See the [ChatGPT, Windows and MCPB setup guide](docs/plugin-installation.md). The private ChatGPT Site and local desktop server use the same 17 read tools, including the [product sales report](docs/graph.md#product-sales-report). A store is connected separately from installing the plugin. Use your own store token. No passwords, store tokens or live catalog exports are included in the packages.

Run `npm run package:desktop` with Node 24 and Python 3 to build the packages under `releases/`. The developer archive includes the sibling soppiya-chatgpt-plugin source. The Windows launcher uses PowerShell and local Windows credential encryption. The MCPB build relies on its host to run Node. These clients are independent of the demo accounts and the production OAuth pilot below.

## Dashboard modes

| Mode | Access | What works |
| --- | --- | --- |
| Demo (default) | This computer only, two synthetic stores | 33 MCP tools, test OAuth, role assignment, drafts, price and stock proposals, order changes, restricted Canvas tools, browser previews, code review, approval, restore, connection history and revocation |
| Graph pilot | Separate deployment with Soppiya sign-in and PostgreSQL | 17 allowlisted read tools, a connection dashboard and disconnect flow. Requires the [backend contract](docs/backend-handoff.md). Identity, Graph data and permissions have been exercised with simulated responses. |

[Desktop screenshot](docs/screenshots/dashboard.png) · [Mobile screenshot](docs/screenshots/mobile.png)

## Try the dashboard

With the prebuilt checkout, run `npm start` from this directory. Open [AI Connections](http://127.0.0.1:4317/), choose **Maya Rahman** under **ABC Store**, select **Connect demo app** and try **Price change**. Inspect the two prices and approve or reject. All demo accounts can be selected locally without passwords. ABC Store here is fictional, separate from any real test store with the same name.

See the [owner and code reviewer walkthrough](docs/admin.md) for publication and restoration. [Commerce and Graph](docs/graph.md) documents the commerce tools. [Canvas](docs/canvas.md) shows how to author new components. [Deployment and recovery](docs/operations.md) covers release gates.

## Fresh checkout

Use Node 24.14 or newer on the 24 LTS line and npm. In PowerShell, run

```powershell
npm ci
npx --no-install playwright install chromium
npm run build
npm start
```

On Linux CI, install Chromium with `--with-deps`. Demo mode needs no API keys, model subscription, Docker or external database. The server keeps a persistent PGlite database at `data/pg`. Stop the server with Ctrl+C before reinstalling dependencies, backing up this directory or opening the same database in another process. On Windows a running Node process may hold the Sharp DLL open. To start a separate demo, choose a different `DEMO_DB_DIR` and port. Do not delete the original.

## Connect a developer client

The MCP endpoint is `http://127.0.0.1:4317/mcp`. The demo authorization server has one pre-registered public client, `soppiya-local`, with a default callback at `http://127.0.0.1:4318/callback`. It uses authorization code with PKCE S256, exact resource binding, an interactive consent form, 15-minute access tokens and optional rotating seven-day refresh tokens. It is intended for local development. Local accounts are selectable by any person with access to this computer.

For an isolated Codex CLI sign-in check, run `node scripts/check-codex.mjs` after building. It starts an in-memory demo, uses the installed Codex CLI with a temporary home, completes local consent in Chromium and cleans up. It does not change your normal Codex configuration or call a model.

For an interactive Codex connection, [the sample configuration](docs/codex-demo.toml) declares the local endpoint and requested scopes. Merge the two named tables into your own Codex config if desired, start the server, run `codex mcp login soppiya_demo`, sign in as a demo owner and select the scopes you want. Use a new client session to inspect tools. See the [official Codex MCP guide](https://developers.openai.com/codex/mcp) for supported configuration.

Try these prompts in an authorized client.

- “Show my store, list its products and identify variants with less than five available units.”
- “Propose changing size 40 of Leather derby shoes to ৳2,800. Show me the request ID.”
- “Read my Canvas draft, add an editable feature card, preview it at 375 and 1440 pixels, and request publication.”

An MCP client can submit requests and check their status. Approving, rejecting, reviewing code and disconnecting apps require a separate signed-in Admin session. The local demo app buttons simulate tool requests and do not establish real external AI connections.

## Verification

```powershell
npm run typecheck:admin
npm test
node scripts/check-codex.mjs
npm audit
```

The tests exercise both stores, HTTP discovery, OAuth, SDK tool calls, authorization, transaction safety, persistence, approval, Chromium, axe and the Graph integration contract. The schema test uses the adjacent dated Soppiya Graph export and reports a skip if it is missing. Tests use isolated test databases. Run them before sharing a build. This repository is separate from the existing MCP Lab.
