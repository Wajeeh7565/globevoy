# Codex's Renew-PilotFunction.ps1 extended with the Opportunity Engine arm (same role, same
# pilot.handler wrapper, same V28 projection and expiry model, no Function URL).
#   -Arm opportunity -Action Create|Renew   disarmed (GV_PILOT_LIVE=off)
#   -Action Arm needs -LiveSpendApproved (paid provider requests).
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('v28','candidate','opportunity')] [string] $Arm,
    [Parameter(Mandatory)] [ValidateSet('Create','Renew','Arm','Disarm')] [string] $Action,
    [ValidateSet('opportunities','opportunities-firstrun')] [string] $CataloguePrefix = 'opportunities-firstrun',
    [Parameter(Mandatory)] [DateTimeOffset] $ExpiresAt,
    [string] $Profile = 'default',
    [switch] $AwsChangeApproved,
    [switch] $LiveSpendApproved
)

$ErrorActionPreference = 'Stop'
if (!$AwsChangeApproved -or ($Action -eq 'Arm' -and !$LiveSpendApproved)) {
    throw 'Obtain AWS change approval and, for Arm, separate provider spend approval.'
}
$now = [DateTimeOffset]::UtcNow
if ($ExpiresAt -le $now -or $ExpiresAt -gt $now.AddHours(2)) { throw 'Use the approved end time within two hours.' }
$env:AWS_PAGER = ''
$region = 'us-east-2'
$account = '216241083409'
$function = switch ($Arm) { 'v28' { 'globevoy-verification-v28' } 'candidate' { 'globevoy-verification-738a98d' } 'opportunity' { 'globevoy-verification-opportunity' } }
$zip = Join-Path (Join-Path $PSScriptRoot '../../../.cache') ($Arm + '-pilot.zip')
$role = "arn:aws:iam::${account}:role/globevoy-verification-pilot-execution"
$actualAccount = aws sts get-caller-identity --profile $Profile --query Account --output text
if ($LASTEXITCODE -ne 0 -or $actualAccount -ne $account) { throw 'AWS account verification failed.' }

# Project only the selected settings. The direct Ignav credential never enters console output.
$liveInputs = @(
    'IGNAV_API_KEY', 'NUITEE_WHITELABEL_DOMAIN',
    'FARE_MAP_STRICT_MULTI_CITY', 'FARE_MAP_PREFETCH_ROUTE_DATES', 'FARE_MAP_COMFORT_MODE',
    'FARE_MAP_HUGE_MAX_CITIES', 'PRICE_INDEX_PLANNING', 'FARE_MAP_ABROAD_BACKUPS', 'FARE_MAP_EXPERIENCE',
    'FARE_MAP_READ_CONCURRENCY', 'FARE_MAP_DYNAMIC_DESTINATIONS', 'FARE_MAP_GUEST_ORDER', 'FARE_MAP_ROLE_RULES',
    'FARE_MAP_ROUTE_DATES', 'PRICE_INDEX_STORAGE', 'FARE_MAP_BEST_USE_TOPUP', 'FARE_MAP_SINGLE_CITY_FALLBACK',
    'NUITEE_HOTEL_CLASS', 'FARE_MAP_FOUR_CITY_LIVE', 'FARE_MAP_HOTEL_PLAN', 'FARE_MAP_VISITOR_VARIETY',
    'FARE_MAP_MULTI_CITY_HINT', 'FARE_MAP_GUEST_ARRIVAL_RISK', 'FARE_MAP_REFRESH_ROTATION'
)
$projection = 'Environment.Variables.{' + (($liveInputs | ForEach-Object { "${_}:$_" }) -join ',') + '}'
$raw = aws lambda get-function-configuration --profile $Profile --region $region --function-name globevoy-recommendations --qualifier 28 --query $projection --output json
if ($LASTEXITCODE -ne 0) { throw 'Could not read the selected V28 settings.' }
$vars = ($raw | ConvertFrom-Json -AsHashtable)
$raw = $null
if ([string]::IsNullOrWhiteSpace($vars.IGNAV_API_KEY)) { throw 'The approved Ignav credential is unavailable.' }
foreach ($key in @($vars.Keys)) { if ($null -eq $vars[$key]) { $vars.Remove($key) } }
$common = @{
    GV_PILOT_ARM = $Arm
    GV_PILOT_LIVE = $(if ($Action -eq 'Arm') { 'on' } else { 'off' })
    GV_PILOT_EXPIRES_AT = $ExpiresAt.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    FARE_MAP_VERIFICATION_STAGE1 = $(if ($Arm -ne 'v28') { 'on' } else { 'off' })
    FARE_MAP_FLIGHT_CALIBRATION = 'off'
    FARE_MAP_TABLE = 'globevoy-fare-map'
    ENABLE_FARE_MAP_OPTIMIZER = 'true'
    ENABLE_FARE_MAP_JOB = 'false'
    FARE_MAP_REQUIRE_LIVE = 'true'
    FARE_MAP_OLD_ENGINE_FALLBACK = 'false'
    FARE_MAP_SHOW_ESTIMATES = 'false'
    GLOBEVOY_USE_MOCKS = 'false'
    CAD_TO_USD = '0.735'
    ENABLE_IGNAV_FLIGHTS = 'true'
    IGNAV_FARE_COALESCE = 'on'
    IGNAV_SHARED_LEASE = 'off'
    IGNAV_QUOTA_ENABLED = 'off'
    IGNAV_USAGE_LOG = 'on'
    ENABLE_NUITEE_LIVE_STAYS = 'true'
    NUITEE_SECRET_ID = 'arn:aws:secretsmanager:us-east-2:216241083409:secret:globevoy/production/nuitee-2j7Pej'
    GV_ANALYTICS = 'on'
    GV_ANALYTICS_EXACT_VERIFICATION_INPUTS = 'off'
    GV_ANALYTICS_VERIFICATION_STAY_COSTS = 'off'
}
if ($Arm -eq 'opportunity') {
    $common.FARE_MAP_OPPORTUNITY_CATALOGUE = 'on'
    $common.FARE_MAP_VERIFICATION_BUDGET = '20'
    $common.FARE_MAP_OPPORTUNITY_BUCKET = 'globevoy-opportunity-catalogues-216241083409'
    $common.FARE_MAP_OPPORTUNITY_PREFIX = $CataloguePrefix
}
foreach ($key in $common.Keys) { $vars[$key] = $common[$key] }

# The AWS CLI reads this JSON from disk. Create a private ACL before writing the file.
$scratch = Join-Path ([IO.Path]::GetTempPath()) ("gv-pilot-" + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $scratch)
$file = Join-Path $scratch 'environment.json'
try {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl',
        'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $scratch -AclObject $acl
    [IO.File]::WriteAllText($file, (@{ Variables = $vars } | ConvertTo-Json -Compress))
    $safeQuery = '{FunctionName:FunctionName,State:State,CodeSha256:CodeSha256,Handler:Handler}'
    if ($Action -eq 'Create') {
        if (!(Test-Path -LiteralPath $zip -PathType Leaf)) { throw 'The verified pilot ZIP is missing.' }
        aws lambda create-function --profile $Profile --region $region --function-name $function --role $role --runtime nodejs24.x --architectures x86_64 --handler pilot.handler --timeout 90 --memory-size 1769 --ephemeral-storage Size=512 --zip-file "fileb://$zip" --environment "file://$file" --query $safeQuery
    } else {
        $checked = aws lambda get-function-configuration --profile $Profile --region $region --function-name $function --query '{Role:Role,Handler:Handler}' --output json | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $checked.Role -ne $role -or $checked.Handler -ne 'pilot.handler') {
            throw 'Pilot role or handler does not match. Refusing update.'
        }
        aws lambda update-function-configuration --profile $Profile --region $region --function-name $function --environment "file://$file" --query $safeQuery
    }
    if ($LASTEXITCODE -ne 0) { throw 'Pilot Lambda change did not succeed.' }
} finally {
    $vars.Clear()
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    Remove-Item -LiteralPath $scratch
}
