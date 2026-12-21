# Offline checks. Supply a directory only to verify another local build of our scripts.
param([string]$PackageDir = (Join-Path $PSScriptRoot '..\packaging\windows'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
. (Join-Path $PackageDir 'Soppiya.Common.ps1')
. (Join-Path $PackageDir 'Connect.ps1')

function Assert-HelperTest($Value, $Message) {
    if (-not $Value) { throw $Message }
}
function Read-Host {
    param([string]$Prompt, [switch]$AsSecureString)
    if ($script:inputs.Count -eq 0) { throw 'Unexpected interactive prompt.' }
    $item = $script:inputs.Dequeue()
    if ($AsSecureString) {
        $s = [Security.SecureString]::new()
        foreach ($c in $item.ToCharArray()) { $s.AppendChar($c) }
        return $s
    }
    return $item
}
function Write-Host { param($Object) $script:messages.Add([string]$Object) }
function Start-Process { param($FilePath) $script:opened.Add($FilePath) }
function Get-SoppiyaConnectionPath { return (Join-Path $PSScriptRoot 'never-created.fixture') }
function Save-SoppiyaConnection { throw 'No desktop save expected.' }
function Copy-SoppiyaPairingToken { throw 'No clipboard writes expected.' }
function Invoke-TestReply {
    param($Request)
    $payload = $Request.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    $script:requests.Add($payload)
    $n = $script:requests.Count
    if ($n -eq 1) {
        Assert-HelperTest (-not $Request.Headers.Contains('Authorization')) 'Login must have no store authorization.'
    }
    if ($n -gt 1) {
        $expectedHeader = 'test-session-only'
        if ($payload.query -match '^query VerifyStore') {
            $expectedHeader = 'test-store-authorization-only'
        } elseif ($script:failure -in 'account-bearer','both-rejected' -and $n -gt 2) {
            $expectedHeader = 'Bearer test-session-only'
        }
        Assert-HelperTest (($Request.Headers.GetValues('Authorization') -join '') -ceq $expectedHeader) 'Unexpected authorization format.'
    }
    $store = @{_id='fixture-store'; name='Example Store'}
    $data = switch -Regex ($payload.query) {
        '^mutation AccountLogin' { @{accountLogin='test-session-only'} }
        '^query StoreCheck ' {
            Assert-HelperTest (-not $payload.variables.PSObject.Properties['after']) 'First page must omit after.'
            if ($script:failure -eq 'next-page') {
                @{stores=@{totalCount=2;edges=@(@{cursor='cursor-1';node=@{_id='first';name='Other'}})}}
            } else {
                @{stores=@{totalCount=1;edges=@(@{cursor='cursor-1';node=$store})}}
            }
        }
        '^query MoreStores' {
            Assert-HelperTest ($payload.variables.after -ceq 'cursor-1') 'Wrong page cursor.'
            @{stores=@{totalCount=2;edges=@(@{cursor='cursor-2';node=$store})}}
        }
        '^mutation StoreUserToken' {
            Assert-HelperTest ($payload.variables.store -ceq $store._id) 'Wrong selected store.'
            @{storeUserToken='test-store-authorization-only'}
        }
        '^query VerifyStore' { @{whoami=@{type='USER';store=$store;app_permission='all'};store=$store} }
        default { throw 'Unexpected extra Graph request.' }
    }
    $body = @{data=$data}
    $status = 200
    if ($script:failure -eq 'account-bearer' -and $n -eq 2) {
        $body=@{errors=@(@{message='Invalid token fixture secret'})}
    }
    if ($script:failure -eq 'both-rejected' -and $n -eq 2) {
        $body=@{errors=@(@{message='Token not found fixture secret'})}
    }
    if ($n -eq $script:failAt) {
        switch ($script:failure) {
            'both-rejected' { $body=@{errors=@(@{message='Invalid token fixture secret'})} }
            'no-session' { $body=@{data=@{accountLogin='true'}} }
            '429' { $status=429 }
            'network' { throw 'fixture secret in transport failure' }
            'empty' { $body=@{data=@{stores=@{edges=@()}}} }
            'code' { $body=@{errors=@(@{message='security code required fixture secret'})} }
            'password' { $body=@{errors=@(@{message='Incorrect password for shopper@example.invalid fixture secret'})} }
            'validation' { $body=@{errors=@(@{message='Unknown argument security_code fixture secret';extensions=@{code='GRAPHQL_VALIDATION_FAILED'}})} }
            'server' { $body=@{errors=@(@{message='fixture secret';extensions=@{code='INTERNAL_SERVER_ERROR'}})} }
            'limited' { $body=@{errors=@(@{message='fixture secret';extensions=@{code='RATE_LIMITED'}})} }
            'no-password' { $body=@{errors=@(@{message='fixture secret';extensions=@{code='PASSWORD_NOT_SET'}})} }
            'access' { $body=@{errors=@(@{message='fixture secret';extensions=@{code='FORBIDDEN'}})} }
            'expired' { $body=@{errors=@(@{message='Expired token fixture secret'})} }
            'session' { $body=@{errors=@(@{message='Invalid token fixture secret'})} }
            'wrong-store' { $store._id='another-store' }
            default { $body=@{errors=@(@{message='fixture secret in Graph error'})} }
        }
    }
    # .NET Framework on Windows PowerShell predates the named 429 enum value.
    $reply = [Net.Http.HttpResponseMessage]::new([Enum]::ToObject([Net.HttpStatusCode], $status))
    $reply.Content = [Net.Http.StringContent]::new(($body | ConvertTo-Json -Depth 12 -Compress))
    return [Threading.Tasks.Task]::FromResult($reply)
}
$script:client = [pscustomobject]@{}
$script:client | Add-Member -MemberType ScriptMethod -Name SendAsync -Value { param($request) Invoke-TestReply $request }
$script:storeClient = $script:client
function Invoke-HelperScenario {
    param([string[]]$Answers, [int]$FailAt=0, [string]$Failure='', [string]$Expected='')
    $script:requests = [Collections.Generic.List[object]]::new()
    $script:messages = [Collections.Generic.List[string]]::new()
    $script:opened = [Collections.Generic.List[string]]::new()
    $script:inputs = [Collections.Generic.Queue[string]]::new()
    foreach ($item in $Answers) { $script:inputs.Enqueue($item) }
    $script:failAt=$FailAt
    $script:failure=$Failure
    $caught=$false
    try { Connect-SoppiyaStore }
    catch {
        if (-not $Expected) { throw }
        $caught=$true
        Assert-HelperTest ($script:stage.Contains($Expected)) ('Unexpected stop for ' + $Expected + ' at ' + $script:stage)
    }
    Assert-HelperTest ($caught -eq [bool]$Expected) 'Expected a terminal failure.'
    Assert-HelperTest ((($script:messages -join ' ') + $script:stage) -notmatch 'fixture secret|test-session-only|test-store-authorization-only|synthetic-password|shopper@') 'Private value was displayed.'
    if ($FailAt) { Assert-HelperTest ($script:requests.Count -eq $FailAt) 'Unexpected request count.' }
}

Invoke-HelperScenario @('G','Y','')
Assert-HelperTest ($script:opened.Count -eq 1 -and $script:opened[0] -eq 'https://accounts.soppiya.com/' -and $script:requests.Count -eq 0) 'Google help should only open the approved URL.'
Invoke-HelperScenario @('G','','')
Assert-HelperTest ($script:opened.Count -eq 0 -and $script:requests.Count -eq 0) 'Cancel must not launch or sign in.'
$normal=@('2','shopper@example.invalid','synthetic-password','1','')
Invoke-HelperScenario $normal
Assert-HelperTest ($script:requests.Count -eq 4 -and $script:inputs.Count -eq 0) 'Password-only mode must not prompt for a code.'
$login=$script:requests[0]
Assert-HelperTest ($login.variables.method -eq 'email' -and $login.query -notmatch 'security_code|\$code' -and -not $login.variables.PSObject.Properties['code']) 'Blank security code must be absent.'
Assert-HelperTest (($script:messages -join ' ') -match 'Verified: Example Store') 'Successful store verification not reported.'
Assert-HelperTest (($script:requests[1].query -replace '\s','') -ceq 'queryStoreCheck{stores(first:15){totalCountedges{cursornode{_idname}}}}') 'Store list query drifted from StoreCheck.'
Invoke-HelperScenario @('2','shopper@example.invalid','synthetic-password','N','1','') 0 'next-page'
Assert-HelperTest ($script:requests.Count -eq 5 -and $script:requests[2].query -match '^query MoreStores') 'Second page not fetched.'
Invoke-HelperScenario $normal 0 'account-bearer'
Assert-HelperTest ($script:requests.Count -eq 5 -and $script:requests[2].query -eq $script:requests[1].query) 'Only the first account read should retry.'
Invoke-HelperScenario @('3','shopper@example.invalid','synthetic-password','001234','1','')
$login=$script:requests[0]
Assert-HelperTest ($login.variables.code -ceq '001234' -and $login.query -match 'security_code:\$code' -and $script:requests.Count -eq 4) 'Explicit verification code was lost.'
Invoke-HelperScenario @('3','shopper@example.invalid','synthetic-password','') 0 '' 'No code entered'
Assert-HelperTest ($script:requests.Count -eq 0) 'Incomplete input should never reach Graph.'
Invoke-HelperScenario @('2','shopper@example.invalid',[string][char]22,'synthetic-password','1','')
Assert-HelperTest ($script:requests.Count -eq 4 -and $script:requests[0].variables.password -ceq 'synthetic-password') 'Paste shortcut must be replaced before sign-in.'
Assert-HelperTest (($script:messages -join ' ') -match 'Only one character') 'Paste warning missing.'
Invoke-HelperScenario @('2','shopper@example.invalid','*','') 0 '' '[INPUT]'
Assert-HelperTest ($script:requests.Count -eq 0) 'Cancelled re-entry must not submit.'
Invoke-HelperScenario @('2','shopper@example.invalid',[string][char]22,[string][char]22) 0 '' '[INPUT]'
Assert-HelperTest ($script:requests.Count -eq 0) 'A control key must not be submitted.'
Invoke-HelperScenario $normal 1 'denied' '[SIGN_IN] [GRAPH]'
Invoke-HelperScenario $normal 1 'password' '[CREDENTIALS]'
Invoke-HelperScenario $normal 1 'validation' '[REQUEST]'
Invoke-HelperScenario $normal 1 'no-password' '[EMAIL_LOGIN]'
Invoke-HelperScenario $normal 1 'server' '[SERVICE]'
Invoke-HelperScenario $normal 1 'limited' '[LIMIT]'
Invoke-HelperScenario $normal 1 'access' '[ACCESS]'
Invoke-HelperScenario $normal 1 '429' '[HTTP 429]'
Invoke-HelperScenario $normal 1 'network' '[NETWORK]'
Invoke-HelperScenario $normal 1 'code' 'verification issue'
Invoke-HelperScenario $normal 2 'denied' '[STORE_LIST]'
Invoke-HelperScenario $normal 2 'access' '[STORE_LIST] [ACCESS]'
Invoke-HelperScenario $normal 2 'validation' '[STORE_LIST] [REQUEST]'
Invoke-HelperScenario $normal 2 'limited' '[STORE_LIST] [LIMIT]'
Invoke-HelperScenario $normal 2 'expired' '[STORE_LIST] [SESSION]'
Invoke-HelperScenario $normal 2 'empty' 'no stores were returned'
Invoke-HelperScenario $normal 3 'session' '[STORE_ACCESS] [INVALID]'
Invoke-HelperScenario $normal 4 'session' '[VERIFY_STORE] [INVALID]'
Invoke-HelperScenario $normal 1 'no-session' '[SIGN_IN] [NO_SESSION]'
Invoke-HelperScenario $normal 3 'both-rejected' '[STORE_LIST] [INVALID]'
Assert-HelperTest ($script:stage.Contains('First account request: [MISSING]')) 'Initial failure was lost.'
Assert-HelperTest (($script:messages -join ' ') -notmatch 'Signed in|accepted the account') 'Unverified session reported as signed in.'
Invoke-HelperScenario $normal 3 'denied' '[STORE_ACCESS]'
Invoke-HelperScenario $normal 4 'denied' '[VERIFY_STORE]'
Invoke-HelperScenario $normal 4 'wrong-store' 'identity or access could not be verified'
Write-Output "Offline sign-in checks passed on PowerShell $($PSVersionTable.PSVersion)"
