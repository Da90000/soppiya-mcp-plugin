# Windows PowerShell 5.1 and PowerShell 7 on Windows. Keep stdout clear for MCP.
function Get-SoppiyaConnectionPath {
    $base = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    if ([string]::IsNullOrWhiteSpace($base)) { throw 'Local application data is unavailable.' }
    return [IO.Path]::Combine($base, 'Soppiya', 'MCP', 'connection.dpapi')
}

function Assert-SoppiyaToken {
    param($Token)
    if ($Token -isnot [string] -or $Token -cnotmatch '\A[\x21-\x7e]{1,16384}\z') {
        throw 'Invalid authorization value.'
    }
}

function Assert-SoppiyaStoreId {
    param($StoreId)
    if ($StoreId -isnot [string] -or $StoreId -cnotmatch '\A[A-Za-z0-9_.:-]{1,160}\z') {
        throw 'Invalid store identifier.'
    }
}

function Save-SoppiyaConnection {
    param($StoreId, $Token)
    Assert-SoppiyaStoreId $StoreId
    Assert-SoppiyaToken $Token
    if ($Token -ceq $StoreId) { throw 'Invalid store connection.' }
    Add-Type -AssemblyName System.Security
    $path = Get-SoppiyaConnectionPath
    $directory = [IO.Path]::GetDirectoryName($path)
    $null = [IO.Directory]::CreateDirectory($directory)
    $temp = [IO.Path]::Combine($directory, [IO.Path]::GetRandomFileName())
    $json = @{ version = 1; storeId = $StoreId; token = $Token } | ConvertTo-Json -Compress
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    try {
        $cipher = [Security.Cryptography.ProtectedData]::Protect(
            $bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
        [IO.File]::WriteAllBytes($temp, $cipher)
        if ([IO.File]::Exists($path)) {
            [IO.File]::Replace($temp, $path, [NullString]::Value)
        } else {
            [IO.File]::Move($temp, $path)
        }
    } finally {
        [Array]::Clear($bytes, 0, $bytes.Length)
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Read-SoppiyaConnection {
    Add-Type -AssemblyName System.Security
    $path = Get-SoppiyaConnectionPath
    $cipher = [IO.File]::ReadAllBytes($path)
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect(
        $cipher, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $config = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
        Assert-SoppiyaStoreId $config.storeId
        Assert-SoppiyaToken $config.token
        if ($config.version -ne 1 -or $config.token -ceq $config.storeId) {
            throw 'Invalid store connection.'
        }
        return $config
    } finally {
        [Array]::Clear($bytes, 0, $bytes.Length)
    }
}
