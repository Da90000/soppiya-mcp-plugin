# MCP stdio launcher. All diagnostics go to stderr.
param([switch]$ProductSeo,[switch]$ProductCopy,[switch]$ProductMetadata)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$stage = 'Run Connect.cmd and choose to save a desktop connection first.'
$process = $null
$exitCode = 1
try {
    . (Join-Path $PSScriptRoot 'Soppiya.Common.ps1')
    $config = Read-SoppiyaConnection
    $stage = 'Install a supported version of Node.js and keep the extracted package together.'
    $entry = Join-Path $PSScriptRoot 'server.mjs'
    if (-not [IO.File]::Exists($entry)) { throw 'Missing server.' }
    $node = Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $node.Source
    $start.WorkingDirectory = $PSScriptRoot
    $start.Arguments = '-- "' + $entry + '"'
    if ($ProductSeo -or $ProductCopy) {
        $review = Join-Path $PSScriptRoot 'Review-SEO.ps1'
        if (-not [IO.File]::Exists($review) -or $PSVersionTable.PSVersion.Major -lt 7) { throw 'SEO review unavailable.' }
        $start.EnvironmentVariables['SOPPIYA_REVIEW_PWSH'] = Join-Path $PSHOME 'pwsh.exe'
        $start.Arguments += ' --product-seo'
        if ($ProductCopy) { $start.Arguments += ' --product-copy' }
    }
    if ($ProductMetadata) { $start.Arguments += ' --product-metadata' }
    $start.UseShellExecute = $false
    # Node inherits the MCP client's original stdin, stdout and stderr handles.
    foreach ($key in 'NODE_OPTIONS','NODE_PATH','NODE_DEBUG','NODE_DEBUG_NATIVE','NODE_TLS_REJECT_UNAUTHORIZED') {
        $start.EnvironmentVariables.Remove($key)
    }
    $start.EnvironmentVariables['SOPPIYA_STORE_ID'] = $config.storeId
    $start.EnvironmentVariables['SOPPIYA_STORE_TOKEN'] = $config.token
    $process = [Diagnostics.Process]::Start($start)
    $start.EnvironmentVariables.Remove('SOPPIYA_STORE_ID')
    $start.EnvironmentVariables.Remove('SOPPIYA_STORE_TOKEN')
    $config = $null
    $process.WaitForExit()
    $exitCode = $process.ExitCode
} catch {
    [Console]::Error.WriteLine('Soppiya MCP could not start. ' + $stage)
} finally {
    if ($null -ne $process) { $process.Dispose() }
    $config = $null
    $start = $null
}
exit $exitCode
