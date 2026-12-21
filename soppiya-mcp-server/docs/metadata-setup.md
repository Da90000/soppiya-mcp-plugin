# Product metadata on a new Windows computer

The Windows server starts read-only. The optional metadata tools require a store login, an explicit launch switch, and a local policy matching both the installation folder and the store. A trusted MCP client in this mode can apply a preview without a separate Windows confirmation dialog. Only enable this on a machine and client you control. Anyone able to run the client as you could submit writes.

1. Install the [Windows package](https://github.com/Da90000/soppiya-mcp-plugin/raw/refs/heads/main/downloads/Soppiya-Windows.zip) and run `Connect.cmd`. Select your store, then choose 1 to save the local connection. Check the store name and ID with `get_store_context` in a read-only session.
2. Stop the MCP session. To opt in, run the following in PowerShell 7 **from the extracted directory**. It asks for the store ID, never a token. It refuses to replace an existing policy. The policy also changes approval behavior for SEO and product copy if those switches are enabled.

```powershell
$ErrorActionPreference = 'Stop'
$launcher = Get-Item -LiteralPath .\Launch.ps1
$policy = Join-Path $env:LOCALAPPDATA 'Soppiya\MCP\chat-approval.json'
$storeId = (Read-Host 'Verified store ID').Trim()
if ($storeId -cnotmatch '^[A-Za-z0-9_.:-]{1,160}$') { throw 'Check the store ID' }
$bytes = [Text.Encoding]::UTF8.GetBytes($storeId)
$digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
@{ version = 1; installation = $launcher.DirectoryName; storeIdSha256 = $digest } |
    ConvertTo-Json | Out-File -LiteralPath $policy -Encoding utf8NoBOM -NoClobber
```

3. Append `-ProductMetadata` after the path to `Launch.ps1` in your client arguments. Restart and inspect `get_product_metadata`. If it is missing, check the store ID, exact installation directory, and launch arguments.
4. Preview the change, review the scope and public visibility, and apply only on explicit instruction. Review [tool inputs and verification](operations.md#desktop-product-metadata) before writing.

To revert to read-only access, close sessions, remove all write switches, and move the policy file outside the MCP folder. Restart the client. Never share a policy or an encrypted connection file.
