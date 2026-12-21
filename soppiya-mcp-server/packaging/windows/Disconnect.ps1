$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Soppiya.Common.ps1')
    $file = Get-SoppiyaConnectionPath
    if (-not [IO.File]::Exists($file)) {
        Write-Host 'No saved Soppiya desktop connection was found for this Windows user.'
        return
    }
    Write-Host 'This removes the saved desktop connection for this Windows user.'
    Write-Host 'Stop any running MCP session. Disconnect remote pairings and revoke tokens separately.'
    if ((Read-Host 'Type REMOVE to disconnect').Trim() -cne 'REMOVE') {
        Write-Host 'Connection kept.'
        return
    }
    Remove-Item -LiteralPath $file -ErrorAction Stop
    Write-Host 'Saved desktop connection removed.'
} catch {
    [Console]::Error.WriteLine('Could not remove the saved Soppiya connection.')
    exit 1
}
