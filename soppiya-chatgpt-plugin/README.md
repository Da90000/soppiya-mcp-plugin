# Soppiya Store Connect

Private ChatGPT Sites MCP plugin with 17 read-only Soppiya Graph tools. Each ChatGPT user chooses a single store and scopes on the connection page. A store token must be obtained outside chat. Never submit an account password here.

Version 0.3.0 adds `get_product_sales_report`. Grant both order and product reads to compare leaders by units ordered across a date range and on a weekday. For example, try “Which products lead overall and on Mondays in Asia/Dhaka?” The report excludes cancellations and includes unpaid orders by default. Values are grouped by currency. Updating the source requires a separate private Site deployment for hosted users.

The Worker accepts authenticated Sites identity headers only on the Sites deployment. Do not directly expose its underlying worker outside a trusted authenticated gateway. The Site must stay private. A public integration needs Soppiya-issued OAuth and permission approvals.

## Storage and revocation

The DB binding uses the migration in drizzle. The server uses STORE_SEAL_KEY, a private runtime secret of 32 random bytes encoded as 64 hex characters. Encrypted envelopes use AES-GCM with per-connection nonces and authenticated subject, revision and expiration. The application reads no more than one connection per signed-in user. Grant checks repeat before returning data. A connection expires after seven days or earlier when Graph denies access. Disconnect removes the link from this database. Expired records are removed at the next connection read. Remove the credential at Soppiya to revoke it upstream.

## Testing

Local builds use the example manifest when no private configuration exists. For an authorized private deployment, copy `.openai/hosting.example.json` to the ignored `.openai/hosting.json`, replace the placeholder with your own project ID, and rebuild. Provision the DB binding and STORE_SEAL_KEY separately in your hosting environment. Never commit the real manifest, runtime secrets or built Site.

Run `npm ci`, `npm test`, and `npm run validate` under Node 24. Worker tests use an in-memory SQLite fixture and synthetic credentials. The vendor folder contains the shared GraphReader and credential adapters from the companion MCP server. Update those files together. No tools accept credentials, store IDs, a Graph endpoint or free-form GraphQL.
