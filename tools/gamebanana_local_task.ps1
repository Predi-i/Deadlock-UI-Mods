[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string] $BrowserProfile,
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$')]
    [string] $Repository,
    [string] $Python = (Get-Command python.exe -ErrorAction Stop).Source,
    [switch] $Install
)

$ErrorActionPreference = 'Stop'
$checkout = Split-Path -Parent $PSScriptRoot
$profilePath = [System.IO.Path]::GetFullPath($BrowserProfile)
$checkoutPrefix = $checkout.TrimEnd('\') + '\'
if ($profilePath -eq $checkout -or $profilePath.StartsWith($checkoutPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a dedicated Edge profile outside the publication checkout.'
}

if ($Install) {
    if (-not (Test-Path -LiteralPath $profilePath -PathType Container)) {
        throw 'Sign in through gamebanana_local.py login and verify a preview before installing the task.'
    }
    $currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $taskArguments = '-NoProfile -WindowStyle Hidden -File "{0}" -BrowserProfile "{1}" -Repository "{2}" -Python "{3}"' -f $PSCommandPath, $profilePath, $Repository, $Python
    $action = New-ScheduledTaskAction -Execute $windowsPowerShell -Argument $taskArguments -WorkingDirectory $checkout
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)
    $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable
    Register-ScheduledTask -TaskName 'Deadlock UI Mods GameBanana' -Action $action -Trigger $trigger -Principal $principal -Settings $settings
    return
}

# Keep the authenticated worker on the default branch used by the GitHub release builder.
$env:GIT_TERMINAL_PROMPT = '0'
$env:GH_PROMPT_DISABLED = '1'
$dirty = git -C $checkout status --porcelain --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $dirty) {
    throw 'Use a separate, clean publication checkout.'
}
$defaultBranch = gh repo view $Repository --json defaultBranchRef --jq .defaultBranchRef.name
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$branch = git -C $checkout branch --show-current
if ($LASTEXITCODE -ne 0 -or $branch -cne $defaultBranch) {
    throw 'Check out the repository default branch in the publication checkout.'
}

$log = Join-Path $profilePath 'publisher.log'
Set-Content -LiteralPath $log -Encoding utf8 -Value ("GameBanana publication check " + (Get-Date -Format o))
# Write both native streams in the same encoding in Windows PowerShell.
$ErrorActionPreference = 'Continue'
git -C $checkout pull --quiet --ff-only origin $defaultBranch 2>&1 |
    ForEach-Object { $_.ToString() } | Out-File -LiteralPath $log -Encoding utf8 -Append
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Set-Location -LiteralPath $checkout
& $Python -u tools/gamebanana_local.py --profile $profilePath --repository $Repository auto --apply 2>&1 |
    ForEach-Object { $_.ToString() } | Out-File -LiteralPath $log -Encoding utf8 -Append
exit $LASTEXITCODE
