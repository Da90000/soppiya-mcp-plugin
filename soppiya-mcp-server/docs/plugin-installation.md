# Soppiya Store Connect

This distribution has separate paths for private ChatGPT use, standalone desktop clients and a future public integration. Store credentials, connection records, the private Site identity and secret values are excluded.

## Private ChatGPT plugin

The private plugin is provisioned by its owner’s ChatGPT Site. On the owner's account, open the private connection page. Use your own store authorization token. A dedicated read-only credential is preferable. The Windows helper can also ask Soppiya for a store token through its account login and store selection flow.

1. Extract Soppiya-Windows.zip into its own folder. Review Connect.cmd and the PowerShell scripts. PowerShell 7 is recommended. Account sign-in sends the email, password and optional security code directly to Soppiya Graph over HTTPS. It does not save the password.
2. Open Connect.cmd. Choose 2 for Soppiya email and password only, 3 if your account also requires a verification code, or 1 for an existing Graph store token. Option 2 omits the security code entirely. Select your own store by number and check the name and store ID. Press N when offered to see the next page.
   If you use Continue with Google, choose G for help. This can open [Soppiya Accounts](https://accounts.soppiya.com/) in your browser. It cannot transfer a Google sign-in to the helper. To use 2 or 3, set a separate Soppiya password under [Security](https://academy.soppiya.com/library/tutorials/accounts/account-security/) if available or follow [account recovery](https://academy.soppiya.com/library/tutorials/accounts/account-recovery/), then test Continue with email on Soppiya. Never enter a Google password in the helper.
3. Choose option 2 at the second menu for temporary clipboard transfer only. Type COPY if you agree. Paste only in the private connection form within 30 seconds. Clipboard utilities may retain copies. A raw Graph token can authorize more access than this plugin. Keep it out of chat and shared files.
4. Review the store, select only the needed read permissions and connect. Include Products as well as Collections for collection membership. Start a new chat, choose Soppiya Store Connect and ask it to verify the connected store and count products.
5. Disconnect on the private page to remove the stored link. Cloud access expires after at most seven days or sooner if Graph denies the token. Token revocation at Soppiya is separate. Only encrypted envelopes are stored in the connection database. An expired envelope is removed on the next connection read.

An installed plugin and an authenticated store are different states. The private plugin is tied to its ChatGPT account and Site access. The private Site is not an official public directory entry. Its authenticated MCP URL is not a universal standalone server URL.

The helper treats the login response as provisional until Graph returns the account's stores. It identifies itself to Graph and retains any sign-in cookies in a dedicated client for this run only. Store verification always uses a separate cookie-free client. If the store-list call fails, note the bracketed stage and both error categories when present. Keep all credentials private.

## Local clients

* **Soppiya-Store-Connect.mcpb** is an unsigned Node MCP bundle for MCPB-compatible clients. Supply your own exact store ID and store-scoped token in the client's configuration. Use a trusted client with sensitive-value protection. A compatible Node runtime is required. The bundle contains the server and JavaScript dependencies. The host supplies Node.
* **Soppiya-Desktop-Plugin.zip** is a local Agent Plugins package for Windows. Use a desktop host that supports portable plugin.json, mcp.json and local stdio. Extract it, run Connect.cmd and select local save at the second menu. PowerShell 7 must be on PATH and Node.js 24.14 or later on the supported 24 line is recommended. Launch.ps1 uses Windows CurrentUser DPAPI for the local connection. Stop all sessions before running Disconnect.ps1 to remove it. Do not distribute a saved connection.
* For a plain stdio client, run pwsh.exe with -NoProfile -NonInteractive -File followed by the full path to the extracted Launch.ps1. A local connection uses your store permissions with all supported read tools. It does not change private ChatGPT settings.

## Optional Windows product SEO editing

For a trusted local stdio session use PowerShell 7 and append `-ProductSeo` after the path to `Launch.ps1`. Set the client tool timeout to at least 265 seconds to allow for the Windows dialog. Start a fresh session without that switch to return to read-only access. Leave the hosted plugin and MCPB configuration unchanged.

1. Check `get_store_context` and `get_product_seo_access`. The desktop server checks the user and store permissions separately and requires both `read_product` and `update_product`. A permission check cannot establish that the backend will accept an individual change.
2. Use `preview_product_seo` with one productId and changed metaTitle (1–120) or metaDescription (1–320), or both. These are connector limits in UTF-16 units. Use plain text, with no surrounding whitespace, markup, line breaks or direction controls. Omit fields to leave them alone. The server holds only the latest preview for five minutes in memory.
3. In the default Windows mode, show the exact store, product and before/after values. After explicit approval pass only previewId and confirmed set to true to `apply_product_seo`. The merchant must click Save product SEO in a separate local Windows dialog within three minutes. Cancel, expiration, a changed product, or revoked access blocks the update. Never automate approval.
4. The server checks the revision, product, store and permissions before and after review. Graph EditProduct has no atomic version condition, so avoid simultaneous edits in Admin. In the default minimal format, only changed metadata fields are sent and the mutation requests the edited ID. Success requires that ID and a fresh store-verified read of both SEO values, title and status. The diagnostic result may include the mutation HTTP status. SEO_UPDATE_PRODUCT_DENIED means Graph explicitly named update_product despite the fresh permission check. SEO_TOKEN_INVALID indicates authentication failed. A generic SEO_DENIED alone cannot identify the cause. The server never retries a mutation. The connector distinguishes cancellation, review timeout, review failure, Graph rejection, mismatched mutation results and failed readback. It never returns raw Graph errors. On an unverified save or client timeout, check the values in Admin before taking further action. To reverse a change, use the previous values in Admin, including any blank fields.

### Optional Admin form test

Use requestFormat set to admin in preview_product_seo only when the merchant requests an Admin form test. This resubmits current product fields and both proposed SEO values to EditProduct. The server reconstructs the product form from the same product and verified store. The client cannot supply unrelated product values. The connector checks the revision and compares the form before and after the Windows review, then checks the saved values with a fresh read. Never edit the product simultaneously in Admin. This mode uses the same Apollo operation, selections and application headers as the dashboard. Browser origin, cookies, device identity and dashboard credentials are excluded. The store-scoped MCP identity must still be authorized. The mode never retries using a different identity or request format.

### Product name, description and SEO

For a local Windows product copy review, use Launch.ps1 -ProductCopy. Default read access and the original -ProductSeo mode do not expose these two extra tools. Verify the current store and product first. Call preview_product_copy with productId, title (1–180), description (1–4000), metaTitle (1–120), and metaDescription (1–320). All four values must be plain text. This replaces the entire description, including any existing formatting. The Admin form preserves other values, including the URL handle, and checks for intervening edits.

In the default Windows mode, show all four proposed values. With the user's explicit permission call apply_product_copy with only the single-use previewId and confirmed set to true. The merchant must click Save all four fields in the native Windows window. SEO-only approvals and product-copy approvals are not interchangeable. The server reads back the complete form, compares the intended and unchanged fields, and never retries a write automatically.

### Store-specific chat approval

Check `get_product_seo_access` first. When `approvalMode` is `chat`, the current user's explicit command authorizes that specific edit. Prepare the change internally using the matching preview tool. If the target or scope is unclear, ask in the current conversation. Pass the single-use previewId with both confirmed and confirmedInChat set to true. This applies to both product editing modes. A request to view or draft content never authorizes a save.

The Windows connector reads a private file at `%LOCALAPPDATA%\Soppiya\MCP\chat-approval.json` with version 1, installation (exact installed server directory) and storeIdSha256 (SHA-256 of the verified store ID, lowercase hex). It checks the store and the signed-in user's store on Graph before saving. Keep this file out of the package. Only trusted local clients should use the editing launcher. The client attests to the user's command and the server cannot inspect the conversation. Existing clients that supply only confirmed cannot apply in chat mode.

To restore the default Windows review, rename the policy file and restart the connector. Missing, malformed and mismatched settings select Windows review on startup. Removing the policy during a chat-mode session blocks pending edits. The default read-only launcher and hosted service remain unchanged.

## Read tools and limits

The default server offers 17 named read tools for store context, catalog, inventory, order summaries, product sales, shipments, collections, media and themes. No arbitrary GraphQL tool is exposed. Order summaries exclude contact and payment details. Theme code is limited to permitted paths on unpublished themes. Follow pagination until nextCursor is null. Do not interpret missing permissions as an empty store. Check skippedUnverified in collection responses. Graph can return a null store ID on relationships. Prices require matching product, variant and market owners. A direct collection query may verify an exact product link with additional product permission. Other unverified rows are withheld.

The [product sales report](graph.md#product-sales-report) requires order and product read access. Try “Show the top five products by units ordered overall and on Mondays in Dhaka time.” The tool follows order pages automatically. If it reaches the scan limit, request a shorter period.

## Developer handoff

From soppiya-mcp-server run npm ci, npm run build:server and npm run typecheck:admin. The complete test suite uses Playwright Chromium. Install it with npx --no-install playwright install chromium and run npm test. With Python 3 and Node installed, npm run package:desktop rebuilds the desktop files and this kit in releases. Use the sibling source directories as supplied. Validate the MCPB manifest with the MCPB CLI.

The soppiya-chatgpt-plugin directory contains the private Worker source. For a separate private instance register a new owner-private Sites project. Use its own generated project_id with d1 set to DB and capabilities set to ["mcp"] in .openai/hosting.json. Set STORE_SEAL_KEY as a unique 32-byte random secret in hexadecimal using the hosting secret manager. Keep it out of Git. Build on Node 24 with npm ci and npm test. Apply the included D1 migration through Sites. The Worker trusts Sites-authenticated visitor IDs and must remain behind that gateway.

For a public, Shopify-style release, deploy the independent OAuth service from soppiya-mcp-server with the identity bridge described in docs/backend-handoff.md. Each merchant must approve one verified store and a limited grant through Soppiya. Do not publish a shared store token, the private pairing form, or the demo server for public use. Test revocation, staff restrictions and cross-store isolation. Complete OpenAI plugin review with a verified developer and production privacy and support URLs before directory distribution.
