# Run interactively from a Windows console. Do not accept secrets as arguments.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:stage = 'Open the full extracted package in a Windows console.'

function Get-SoppiyaLoginDiagnostic {
    param($GraphErrors)
    # Only return our own fixed text. The service can include user input in errors.
    $codes = @($GraphErrors | ForEach-Object { $_.extensions.code })
    $messages = @($GraphErrors | ForEach-Object { $_.message }) -join ' '
    if ($codes -match '^(RATE_LIMITED|TOO_MANY_REQUESTS|ACCOUNT_LOCKED)$' -or
        $messages -match 'too many|rate limit|account (?:is )?locked') {
        return '[SIGN_IN] [LIMIT] Wait before trying again. Check your account on accounts.soppiya.com.'
    }
    if ($codes -match '^(GRAPHQL_VALIDATION_FAILED|GRAPHQL_PARSE_FAILED|GRAPHQL_VALIDATION_ERROR)$' -or
        $messages -match 'unknown (?:argument|type)|cannot query field|syntax error|variable .+ (?:got invalid value|is never used|used in position)') {
        return '[SIGN_IN] [REQUEST] Graph could not validate the sign-in request. Check the helper version before retrying.'
    }
    if ($codes -match '^(MFA_REQUIRED|INVALID_OTP|OTP_REQUIRED|TWO_FACTOR_REQUIRED|INVALID_SECURITY_CODE)$' -or
        $messages -match 'two[ -]?factor|security[ _-]?code|verification[ _-]?code|\b2fa\b|\botp\b') {
        return '[SIGN_IN] [VERIFICATION] Soppiya reported a verification issue. Check your account settings. Use option 3 if a code is required.'
    }
    if ($codes -match '^(PASSWORD_NOT_SET|PASSWORD_LOGIN_DISABLED)$' -or
        $messages -match 'password (?:is |has )?(?:not (?:been )?set|login disabled)|sign in with google') {
        return '[SIGN_IN] [EMAIL_LOGIN] Check whether email sign-in is enabled on accounts.soppiya.com. Choose G for account setup help.'
    }
    if ($codes -match '^(INVALID_CREDENTIALS|BAD_CREDENTIALS|INCORRECT_PASSWORD|INVALID_PASSWORD)$' -or
        $messages -match '(incorrect|invalid|wrong|bad) (?:email (?:or|and) )?(?:password|credentials)|password (?:is )?(?:incorrect|invalid|wrong)|password (?:does not match|mismatch)') {
        return '[SIGN_IN] [CREDENTIALS] Soppiya did not accept the email and password. Check Continue with email on accounts.soppiya.com before retrying.'
    }
    if ($codes -match '^(FORBIDDEN|PERMISSION_DENIED|ACCESS_DENIED)$' -or $messages -match 'permission denied|access denied|forbidden') {
        return '[SIGN_IN] [ACCESS] Soppiya denied this request. Check whether this account can use Graph sign-in.'
    }
    if ($codes -match '^(INTERNAL_SERVER_ERROR|SERVICE_UNAVAILABLE)$') {
        return '[SIGN_IN] [SERVICE] Soppiya reported a server error. Try again later.'
    }
    return '[SIGN_IN] [GRAPH] Graph did not complete sign-in. The cause is unclear. Check Continue with email on accounts.soppiya.com.'
}

function Get-SoppiyaStoreDiagnostic {
    param($GraphErrors)
    # Never display raw Graph errors, user-supplied values or authorization headers.
    $codes = @($GraphErrors | ForEach-Object { $_.extensions.code })
    $messages = @($GraphErrors | ForEach-Object { $_.message }) -join ' '
    if ($codes -match '^(RATE_LIMITED|TOO_MANY_REQUESTS|ACCOUNT_LOCKED)$' -or
        $messages -match 'too many|rate limit|account (?:is )?locked') {
        return '[LIMIT] Soppiya limited this request. Wait before trying again.'
    }
    if ($codes -match '^(FORBIDDEN|PERMISSION_DENIED|ACCESS_DENIED)$' -or
        $messages -match 'permission denied|access denied|forbidden|not permitted|insufficient permission') {
        return '[ACCESS] Soppiya denied this operation. Check the account permissions for this store.'
    }
    if ($codes -match '^(GRAPHQL_VALIDATION_FAILED|GRAPHQL_PARSE_FAILED|GRAPHQL_VALIDATION_ERROR|BAD_USER_INPUT)$' -or
        $messages -match 'unknown (?:argument|type)|cannot query field|syntax error|variable .+ (?:got invalid value|is never used|used in position)') {
        return '[REQUEST] Graph could not validate the request or its variables.'
    }
    if ($codes -match '^(TOKEN_EXPIRED|SESSION_EXPIRED|TOKEN_REVOKED)$' -or
        $messages -match 'expired|revoked') {
        return '[SESSION] The session expired or was revoked. Sign in again.'
    }
    if ($codes -match '^(MISSING_TOKEN|TOKEN_NOT_FOUND)$' -or
        $messages -match 'token not found|missing token|(?:missing|no) authorization header') {
        return '[MISSING] Soppiya reported no authorization for this request.'
    }
    if ($codes -match '^INVALID_TOKEN$' -or $messages -match 'invalid token|token (?:is )?invalid') {
        return '[INVALID] Soppiya rejected the token supplied for this request.'
    }
    if ($codes -match '^(UNAUTHENTICATED|UNAUTHORIZED)$' -or
        $messages -match 'unauthenticated|unauthorized|authorization header|bearer token') {
        return '[AUTH] Soppiya did not accept the authorization for this request.'
    }
    if ($codes -match '^(INTERNAL_SERVER_ERROR|SERVICE_UNAVAILABLE)$') {
        return '[SERVICE] Soppiya reported a server error. Try again later.'
    }
    return '[GRAPH] Graph did not complete this operation. The cause is unclear.'
}

function New-SoppiyaClient {
    param([switch]$AccountSession)
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $AccountSession.IsPresent
    if ($AccountSession) { $handler.CookieContainer = [Net.CookieContainer]::new() }
    $http = [Net.Http.HttpClient]::new($handler)
    $http.Timeout = [TimeSpan]::FromSeconds(20)
    $http.MaxResponseContentBufferSize = 2000000
    return $http
}

function Invoke-SoppiyaGraph {
    param([string]$Query, [hashtable]$Variables, $Token, [switch]$AccountBearer)
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, 'https://graph.soppiya.com/')
    $response = $null
    try {
        if ($null -ne $Token) {
            Assert-SoppiyaToken $Token
            $authorization = if ($AccountBearer) { 'Bearer ' + $Token } else { $Token }
            if (-not $request.Headers.TryAddWithoutValidation('Authorization', [string]$authorization)) {
                throw 'Could not authorize Graph request.'
            }
        }
        $request.Headers.Accept.ParseAdd('application/json')
        $request.Headers.UserAgent.ParseAdd('Soppiya-Store-Connect/1.0')
        $json = @{query = $Query; variables = $Variables} | ConvertTo-Json -Depth 8 -Compress
        $request.Content = [Net.Http.StringContent]::new($json, [Text.Encoding]::UTF8, 'application/json')
        # Only report local, fixed messages. Graph/HTTP errors can echo private input.
        $stage = $script:stage
        $script:stage = "$stage [NETWORK] Could not reach Soppiya Graph. Check your connection."
        # Only account operations share the temporary account session.
        # Store verification must work with the store token alone, like ChatGPT.
        $http = if ($stage -eq '[VERIFY_STORE]') { $script:storeClient } else { $script:client }
        $response = $http.SendAsync($request).GetAwaiter().GetResult()
        $status = [int]$response.StatusCode
        if ($status -eq 429) {
            $script:stage = "$stage [HTTP 429] Too many attempts. Wait before trying again."
            throw 'Rate limited.'
        }
        if (-not $response.IsSuccessStatusCode) {
            $script:stage = "$stage [HTTP $status] Soppiya did not accept the request."
            throw 'Graph request failed.'
        }
        $script:stage = "$stage [RESPONSE] Soppiya returned an unreadable response."
        $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json -ErrorAction Stop
        if ($body.errors -or $null -eq $body.data) {
            $script:stage = "$stage [GRAPH] Soppiya did not complete this request."
            if ($stage -eq '[SIGN_IN]') {
                $script:stage = Get-SoppiyaLoginDiagnostic $body.errors
            } else {
                $script:stage = $stage + ' ' + (Get-SoppiyaStoreDiagnostic $body.errors)
            }
            throw 'Incomplete Graph response.'
        }
        $script:stage = $stage
        return $body.data
    } finally {
        if ($response) { $response.Dispose() }
        $request.Dispose()
    }
}

function Read-SoppiyaSecret {
    param([string]$Prompt)
    $secret = Read-Host -Prompt $Prompt -AsSecureString
    try {
        if ($null -eq $secret -or $secret.Length -eq 0) {
            throw 'A value is required.'
        }
        return [Net.NetworkCredential]::new('', $secret).Password
    } finally {
        if ($null -ne $secret) { $secret.Dispose() }
    }
}

function Read-SoppiyaPassword {
    $script:stage = '[SIGN_IN] [INPUT] A Soppiya password is required. No sign-in request was sent.'
    $password = Read-SoppiyaSecret 'Soppiya password (never enter your Google password)'
    # Some consoles pass a paste shortcut as a single control character.
    if ($password.Length -eq 1) {
        Write-Host 'Only one character reached the helper. Nothing has been sent.'
        Write-Host 'Type the full password again in the next hidden prompt, or press Enter to cancel.'
        $password = Read-SoppiyaSecret 'Re-enter Soppiya password'
    }
    if ($password -match '[\x00-\x1f\x7f]') {
        $script:stage = '[SIGN_IN] [INPUT] The console received a control character. Type the password manually. Nothing was sent.'
        throw 'Unsupported console input.'
    }
    return $password
}

function Format-SoppiyaStore {
    param($Store)
    Assert-SoppiyaStoreId $Store._id
    if ($Store.name -isnot [string] -or [string]::IsNullOrWhiteSpace($Store.name) -or $Store.name.Length -gt 500) {
        throw 'Invalid store name.'
    }
    $name = $Store.name -replace '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]', ' '
    return ('{0} | Store ID {1}' -f $name, $Store._id)
}

function Select-SoppiyaStore {
    param([string]$AccountToken)
    # Match the merchant's n8n StoreCheck. Only send after for an actual next page.
    $firstQuery = 'query StoreCheck { stores(first: 15) { totalCount edges { cursor node { _id name } } } }'
    $nextQuery = 'query MoreStores($after:ID!) { stores(first: 15, after:$after) { totalCount edges { cursor node { _id name } } } }'
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $useBearer = $false
    $cursor = $null
    $loaded = 0
    do {
        $script:stage = '[STORE_LIST]'
        if ($null -eq $cursor) {
            try {
                $stores = (Invoke-SoppiyaGraph $firstQuery @{} $AccountToken).stores
            } catch {
                # The working n8n flow uses raw authorization. The API examples
                # also document Bearer for accounts. Retry only a rejected header
                # on the first read, never permission errors or token issuance.
                if ($script:stage -notmatch '^\[STORE_LIST\] \[(AUTH|INVALID|MISSING|HTTP 401)\]') { throw }
                $firstResult = $Matches[1]
                $useBearer = $true
                $script:stage = '[STORE_LIST]'
                try {
                    $stores = (Invoke-SoppiyaGraph $firstQuery @{} $AccountToken -AccountBearer).stores
                } catch {
                    $script:stage += " First account request: [$firstResult]."
                    throw
                }
            }
        } else {
            $stores = (Invoke-SoppiyaGraph $nextQuery @{after=$cursor} $AccountToken -AccountBearer:$useBearer).stores
        }
        $script:stage = '[STORE_LIST] Signed in, but the store list could not be verified.'
        if ($null -eq $stores.edges) { throw 'No store list.' }
        $choices = @($stores.edges | ForEach-Object { $_.node })
        if (-not $choices.Count) {
            $script:stage = '[STORE_LIST] Signed in, but no stores were returned. Check which account has store access.'
            throw 'No stores returned.'
        }
        if ($loaded -eq 0) { Write-Host 'Soppiya accepted the account session. Select a store.' }
        for ($i = 0; $i -lt $choices.Count; $i++) {
            $label = Format-SoppiyaStore $choices[$i]
            if ($label.Contains($AccountToken)) { throw 'Invalid store information.' }
            Write-Host ('{0}. {1}' -f ($i + 1), $label)
        }
        $loaded += $choices.Count
        $next = $stores.edges[-1].cursor
        $more = if ($null -eq $stores.totalCount) { $choices.Count -eq 15 } else { $loaded -lt $stores.totalCount }
        if ($more -and ($next -isnot [string] -or [string]::IsNullOrWhiteSpace($next) -or -not $seen.Add($next))) {
            Write-Host 'No new cursor returned. Only the stores listed here are available for selection.'
            $more = $false
        }
        if ($more) { Write-Host 'N. Next page' }
        while ($true) {
            $answer = (Read-Host 'Choose one store by number, or press Enter to cancel').Trim()
            if (-not $answer) { return $null }
            if ($more -and $answer -eq 'N') { break }
            if ($answer -match '^[1-9][0-9]?$' -and [int]$answer -le $choices.Count) {
                return @{ store=$choices[([int]$answer - 1)]; accountBearer=$useBearer }
            }
            Write-Host 'Choose a number from the list.'
        }
        $cursor = $next
    } while ($more)
}

function Get-SoppiyaSignIn {
    param([switch]$WithSecurityCode)
    $script:stage = '[SIGN_IN] Enter your Soppiya email and a separate Soppiya password. For Google account help choose G.'
    $email = (Read-Host 'Soppiya email').Trim()
    if (-not $email) { return $null }
    $login = 'mutation AccountLogin($method:LoginMethod!,$email:String,$password:String){accountLogin(method:$method,email:$email,password:$password)}'
    $loginVars = @{method='email'; email=$email}
    try {
        $loginVars.password = Read-SoppiyaPassword
        if ($WithSecurityCode) {
            $script:stage = '[SIGN_IN] No code entered. If you have no two-step verification, choose option 2.'
            $loginVars.code = Read-SoppiyaSecret 'Soppiya security code'
            $login = 'mutation AccountLogin($method:LoginMethod!,$email:String,$password:String,$code:String){accountLogin(method:$method,email:$email,password:$password,security_code:$code)}'
        }
        $script:stage = '[SIGN_IN]'
        $account = (Invoke-SoppiyaGraph $login $loginVars $null).accountLogin
    } finally {
        $loginVars.Clear()
    }
    $script:stage = '[SIGN_IN] No valid account session returned. Check Continue with email on accounts.soppiya.com.'
    Assert-SoppiyaToken $account
    if ($account -match '^(?:null|undefined|true|false|ok|success)$') {
        $script:stage = '[SIGN_IN] [NO_SESSION] The sign-in response did not contain a usable account token.'
        throw 'Missing session.'
    }
    Write-Host 'Login response received. Checking access to stores...'
    $selection = Select-SoppiyaStore $account
    if ($null -eq $selection) { return $null }
    $choice = $selection.store
    $query = 'mutation StoreUserToken($store:ID!){storeUserToken(store:$store)}'
    $script:stage = '[STORE_ACCESS]'
    $value = (Invoke-SoppiyaGraph $query @{store=$choice._id} $account -AccountBearer:$selection.accountBearer).storeUserToken
    $script:stage = '[STORE_ACCESS] Signed in, but Soppiya did not grant access to the selected store.'
    Assert-SoppiyaToken $value
    return @{ token=$value; selected=$choice }
}

function Get-SoppiyaVerifiedStore {
    param($Token, $Selected)
    Assert-SoppiyaToken $Token
    $query = 'query VerifyStore {whoami{type store{_id name} app_permission app{_id} limited_apps} store{_id name}}'
    $script:stage = '[VERIFY_STORE]'
    $result = Invoke-SoppiyaGraph $query @{} $Token
    $script:stage = '[VERIFY_STORE] The store identity or access could not be verified. Nothing was saved.'
    $who = $result.whoami
    $store = $result.store
    $label = Format-SoppiyaStore $store
    if ($label.Contains($Token) -or $who.type -cnotin @('USER','APP') -or
        $who.store._id -cne $store._id -or $who.store.name -cne $store.name -or
        ($Selected -and ($Selected._id -cne $store._id -or $Selected.name -cne $store.name)) -or
        ($null -ne $who.app_permission -and $who.app_permission -cnotin @('all','limited')) -or
        ($who.app_permission -ceq 'limited' -and
            (-not $who.app._id -or $who.limited_apps -cnotcontains $who.app._id))) {
        throw 'Access could not be verified.'
    }
    return $store
}

function Copy-SoppiyaPairingToken {
    param([string]$Token)
    $script:stage = 'Clipboard transfer failed. Check and clear your clipboard manually.'
    Add-Type -AssemblyName System.Windows.Forms
    $data = [Windows.Forms.DataObject]::new()
    $data.SetText($Token, [Windows.Forms.TextDataFormat]::UnicodeText)
    # Ask Windows to exclude this item from clipboard history and cross-device sync.
    foreach ($format in 'CanIncludeInClipboardHistory','CanUploadToCloudClipboard','ExcludeClipboardContentFromMonitorProcessing') {
        $data.SetData($format, $false, [IO.MemoryStream]::new([byte[]](0,0,0,0)))
    }
    try {
        [Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 60)
        Write-Host 'Copied. Paste only into the trusted private pairing form. Keep this window open for 30 seconds.'
        for ($n = 30; $n -gt 0; $n -= 5) {
            Write-Host ("Clearing the temporary copy in $n seconds...")
            Start-Sleep -Seconds 5
        }
    } finally {
        if ([string]::Equals([Windows.Forms.Clipboard]::GetText(), $Token, [StringComparison]::Ordinal)) {
            [Windows.Forms.Clipboard]::Clear()
            Write-Host 'Temporary clipboard text cleared.'
        } else {
            Write-Host 'Clipboard changed. New contents preserved.'
        }
    }
}

function Show-SoppiyaGoogleHelp {
    Write-Host 'Google sign-in works in your browser. This helper cannot use a Google session.'
    Write-Host '1. On https://accounts.soppiya.com/ select Continue with Google.'
    Write-Host '2. Under Security, edit Password to set a separate Soppiya password if available.'
    Write-Host '   Alternatively use Continue with email, then Forgot password? on the Soppiya login page.'
    Write-Host '3. Verify Continue with email works on Soppiya before choosing 2 or 3 here.'
    Write-Host 'If you want to keep Google-only sign-in, option 1 requires an authorized store token.'
    if ((Read-Host 'Open the official Soppiya Accounts page in your browser? Type Y to open, or press Enter to go back').Trim() -eq 'Y') {
        $script:stage = '[BROWSER] Open https://accounts.soppiya.com/ in your browser.'
        Start-Process -FilePath 'https://accounts.soppiya.com/'
    }
}

function Connect-SoppiyaStore {
    Write-Host 'Soppiya store connection'
    Write-Host 'Credentials go directly to https://graph.soppiya.com/. No password is saved.'
    do {
        Write-Host '1. Enter an existing store token'
        Write-Host '2. Sign in with Soppiya email and password (no security code)'
        Write-Host '3. Sign in with Soppiya email, password and security code'
        Write-Host 'G. I use Continue with Google (browser setup help)'
        $mode = (Read-Host 'Choose 1, 2, 3 or G, or press Enter to cancel').Trim()
        if ($mode -eq 'G') { Show-SoppiyaGoogleHelp }
    } while ($mode -eq 'G')
    $script:stage = 'Check your store token and try again.'
    switch ($mode) {
        '1' { $auth = @{ token=Read-SoppiyaSecret 'Raw store token (without Bearer)'; selected=$null } }
        '2' { $auth = Get-SoppiyaSignIn }
        '3' { $auth = Get-SoppiyaSignIn -WithSecurityCode }
        default { return }
    }
    if ($null -eq $auth) { return }
    $script:stage = 'Soppiya could not verify this store. Check your token and store access.'
    $store = Get-SoppiyaVerifiedStore $auth.token $auth.selected
    Write-Host ('Verified: ' + (Format-SoppiyaStore $store))
    Write-Host 'The desktop MCP exposes read-only tools. The underlying token may have broader permissions.'
    Write-Host '1. Save this store for desktop MCP using Windows encryption for this user.'
    Write-Host '2. Copy the token temporarily for private ChatGPT pairing only. No local save.'
    Write-Host '3. Save this store for desktop MCP and offer temporary pairing.'
    if ([IO.File]::Exists((Get-SoppiyaConnectionPath))) {
        Write-Host 'Saving will replace your previous desktop connection for this Windows user.'
    }
    $choice = (Read-Host 'Choose 1, 2 or 3 for this store, or press Enter to cancel').Trim()
    if ($choice -in '1','3') {
        $script:stage = 'Could not save your desktop connection under this Windows user.'
        Save-SoppiyaConnection $store._id $auth.token
        Write-Host 'Desktop connection saved. Restart the MCP client to use it.'
    }
    if ($choice -in '2','3') {
        Write-Host 'The clipboard is shared with other apps. Clipboard managers may keep copies.'
        Write-Host 'Only paste into your trusted private plugin connection form. Never paste into a chat.'
        if ((Read-Host 'Type COPY to confirm a 30-second clipboard transfer').Trim() -ceq 'COPY') {
            Copy-SoppiyaPairingToken $auth.token
        }
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }
$script:client = $null
$script:storeClient = $null
try {
    . (Join-Path $PSScriptRoot 'Soppiya.Common.ps1')
    Add-Type -AssemblyName System.Net.Http
    $script:client = New-SoppiyaClient -AccountSession
    $script:storeClient = New-SoppiyaClient
    Connect-SoppiyaStore
} catch {
    [Console]::Error.WriteLine('Connection stopped. ' + $script:stage)
    exit 1
} finally {
    if ($null -ne $script:client) { $script:client.Dispose() }
    if ($null -ne $script:storeClient) { $script:storeClient.Dispose() }
}
