# Soppiya Store Connect

Connect an MCP client to one Soppiya store. The desktop plugin starts with 17 read-only tools for store information, products, inventory, orders, sales reports, media and themes. Windows users can opt into product metadata, SEO and copy changes.

## Downloads · Desktop 0.5.0

| Choose a package | Use it with |
| --- | --- |
| [Windows ZIP](https://github.com/Da90000/soppiya-mcp-plugin/raw/refs/heads/main/downloads/Soppiya-Windows.zip) | Codex or another client that launches a local stdio server |
| [Desktop plugin ZIP](https://github.com/Da90000/soppiya-mcp-plugin/raw/refs/heads/main/downloads/Soppiya-Desktop-Plugin.zip) | Windows hosts that support Agent Plugins and local stdio |
| [MCPB bundle](https://github.com/Da90000/soppiya-mcp-plugin/raw/refs/heads/main/downloads/Soppiya-Store-Connect.mcpb) | MCPB-compatible clients with Node.js and secure credential storage. Unsigned, read-only. |

Compare your download with [SHA-256 checksums](downloads/SHA256SUMS.txt). In PowerShell, run `Get-FileHash .\Soppiya-Windows.zip -Algorithm SHA256` before extracting.

## Use Codex on a new Windows computer

1. Install PowerShell 7 and Node.js 24.x (24.14 or later). Extract the Windows ZIP into a permanent folder such as `C:\Tools\Soppiya`.
2. Run `Connect.cmd`, sign in locally and verify the selected store. At the **second menu**, choose **1** to save the connection for your Windows account. Each computer needs its own sign-in.
3. Add the following to your Codex `config.toml`, adjusting the path to the extracted launcher. Update an existing entry in place if you already have one.

```toml
[mcp_servers.soppiya_store]
command = "pwsh.exe"
args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", "C:/Tools/Soppiya/Launch.ps1"]
```

4. Restart the client and ask it to run `get_store_context`. Confirm the store name and ID before using other tools.

See [product metadata setup](soppiya-mcp-server/docs/metadata-setup.md) for metaobjects and metafields, or [installation and permissions](soppiya-mcp-server/docs/plugin-installation.md) for other clients, optional write modes and disconnection.

## Find your best sellers

With order and product read access, ask “Which products sold the most overall and on Mondays in Dhaka time?” The new `get_product_sales_report` tool ranks products by units ordered. It excludes cancellations and includes unpaid orders. Ask for completed orders only to narrow the report.

To compare all Mondays, pass `{"weekday":"monday","timeZone":"Asia/Dhaka"}`. To check a single Monday, pass the same local date for `startDate` and `endDate`. The [report guide](soppiya-mcp-server/docs/graph.md#product-sales-report) explains time zones, ties, currency totals and scan limits.

## Developer setup

Use Git, Node.js 24.14+ on the 24.x line, npm and Python 3.11+. Use Windows with PowerShell 7 for the Windows integration tests.

```sh
git clone https://github.com/Da90000/soppiya-mcp-plugin.git
cd soppiya-mcp-plugin
cd soppiya-mcp-server
npm ci
npx --no-install playwright install chromium
npm run typecheck:admin
npm test
cd ../soppiya-chatgpt-plugin
npm ci
npm test
npm run validate
cd ..
python scripts/update-downloads.py
```

Run `git pull --ff-only` in an existing checkout to get the latest changes. Keep the shared `graph.ts`, `direct.ts` and `sales.ts` files in the server and ChatGPT worker in sync. Before publishing an update, run the checks above, rebuild the downloads and commit the source, packages and checksums together. Installed copies need to be updated separately.

- [MCP server](soppiya-mcp-server/README.md) includes the local server, admin application, tests and packaging scripts.
- [Private ChatGPT plugin](soppiya-chatgpt-plugin/README.md) provides a separate read-only worker. Hosting requires a private Site, its own secrets and user authorization. Cloning this project does not deploy it.
- [Graph schema snapshot](Soppiya%20Graph/01-source-snapshots/2026-10-05/schema-introspection.json) supplies the public GraphQL types used by offline tests.

**Keep private data local.** Never commit passwords, tokens, real hosting configuration, customer exports, encrypted connections or approval policies. Use the example configuration files as templates.
