[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Position = 0)]
    [string]$ModFolderName,
    [switch]$Force,
    [switch]$Batch,
    [switch]$Model,
    [string]$SourcePath,
    [string]$OutputPath,
    [Parameter(Position = 1, ValueFromRemainingArguments = $true)]
    [string[]]$RemainingArguments
)

# Normalize GNU-style force flags before validating batch arguments.
if ($ModFolderName -match '^--(?:force|f)$') {
    $Force = $true
    $ModFolderName = $null
}
foreach ($argument in $RemainingArguments) {
    if ($argument -match '^--(?:force|f)$') {
        $Force = $true
    } elseif (-not [string]::IsNullOrWhiteSpace($argument)) {
        throw "Unknown build argument: $argument"
    }
}
$LaunchForce = $Force

if (-not $Batch) { [console]::TreatControlCAsInput = $false }
$ErrorActionPreference = "Stop"
if ($Batch -and ([string]::IsNullOrWhiteSpace($ModFolderName) -or [string]::IsNullOrWhiteSpace($OutputPath))) {
    throw "-Batch requires -ModFolderName and -OutputPath."
}
if ($Batch -and $ModFolderName -notmatch '^[A-Za-z0-9][A-Za-z0-9_-]*$') {
    throw "Invalid batch build name: $ModFolderName"
}
if (-not $Batch -and ($SourcePath -or $OutputPath)) {
    throw "-SourcePath and -OutputPath require -Batch."
}
if (-not $Batch) { $Host.UI.RawUI.WindowTitle = "Deadlock Mod Compiler" }

$ScriptDir = (Resolve-Path "$PSScriptRoot").Path
$RepoRoot = (Resolve-Path "$ScriptDir\..").Path
. (Join-Path $ScriptDir 'build_mod_helpers.ps1')
if ($Model) { . (Join-Path $ScriptDir 'build_model_helpers.ps1') }

# A build_mod folder inside a mod builds its parent instead of showing a picker.
# Batch mode retains its explicit source and output paths.
$SelfBuildMode = -not $Batch -and (Split-Path $ScriptDir -Leaf) -ieq 'build_mod'
$ForcedMod = $null
if ($SelfBuildMode) {
    $ModRoot = Split-Path $ScriptDir -Parent
    $RepoRoot = Split-Path $ModRoot -Parent
    $ForcedMod = Split-Path $ModRoot -Leaf
}

$DataDir = Join-Path $ScriptDir "data"
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Force -Path $DataDir | Out-Null }

$BuildsDir = Join-Path $ScriptDir "builds"
$RegistryPath = Join-Path $DataDir "mod_registry.json"
$UiConfigPath = Join-Path $DataDir "config.json"
$ConfigPath = $UiConfigPath
if ($Model) { $ConfigPath = Join-Path $DataDir "config_model.json" }
$CachePath = Join-Path $DataDir "build_cache.json"

# ==============================================================================
# HELPER FUNCTIONS
# ==============================================================================
function Wait-KeyPressAndExit {
    Write-Host "`nPress ANY KEY to exit..." -ForegroundColor Cyan
    $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    exit 1
}

function Kill-Deadlock {
    $process = Get-Process -Name "project8" -ErrorAction SilentlyContinue
    if (-not $process) { $process = Get-Process -Name "deadlock" -ErrorAction SilentlyContinue }
    if ($process) {
        Write-Host "Closing Deadlock..." -ForegroundColor Yellow
        Stop-Process -InputObject $process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 3 
    }
}

function Start-Deadlock {
    Write-Host "Starting Deadlock..." -ForegroundColor Cyan
    Start-Process "steam://run/1422450"
}

function Show-SettingsMenu {
    param([psobject]$ConfigObject)

    while ($true) {
        Clear-Host
        Write-Host "=== Build Tool Settings ===" -ForegroundColor Cyan
        Write-Host "[1] Build destination: $($ConfigObject.BuildDestination)"
        Write-Host "[2] Execution mode:    $($ConfigObject.ExecutionMode)"
        Write-Host "[3] Steam path:        $($ConfigObject.SteamPath)"
        Write-Host "[4] CSDK path:         $($ConfigObject.CsdkPath)"
        if (-not $Model) {
            Write-Host "[5] Wipe CSDK citadel_addons folders (game + content)" -ForegroundColor Yellow
        }
        Write-Host "[0] Back"

        $choice = Read-Host "Select setting"
        switch ($choice) {
            '1' {
                if ($ConfigObject.BuildDestination -eq 'Ask') { $ConfigObject.BuildDestination = 'Builds' }
                elseif ($ConfigObject.BuildDestination -eq 'Builds') { $ConfigObject.BuildDestination = 'Addons' }
                else { $ConfigObject.BuildDestination = 'Ask' }
            }
            '2' {
                if ($ConfigObject.ExecutionMode -eq 'BuildOnly') { $ConfigObject.ExecutionMode = 'BuildAndRestart' }
                else { $ConfigObject.ExecutionMode = 'BuildOnly' }
            }
            '3' {
                $ConfigObject.SteamPath = Read-Host "Enter Steam path"
            }
            '4' {
                $ConfigObject.CsdkPath = Read-Host "Enter CSDK path"
            }
            '5' {
                if ($Model) { continue }
                if (-not (Resolve-BuildPaths)) {
                    Write-Warning 'Set a valid CSDK path before clearing staging.'
                    continue
                }
                $csdk = $script:CsdkRoot
                $targets = @(
                    (Join-Path $csdk "content\citadel_addons"),
                    (Join-Path $csdk "game\citadel_addons")
                )

                Write-Host "`nThis will permanently delete:" -ForegroundColor Yellow
                foreach ($t in $targets) { Write-Host "  $t" }
                $confirm = Read-Host "Type Y to confirm"
                if ($confirm.Trim().ToUpperInvariant() -eq 'Y') {
                    $mutex = $null
                    try {
                        $mutex = Enter-ModBuild
                        if (Test-Path -LiteralPath $CachePath) {
                            Remove-Item -LiteralPath $CachePath -Force
                        }
                        foreach ($target in $targets) {
                            Assert-BuildChildPath -Path $target -Parent $csdk
                            if (-not (Test-Path -LiteralPath $target -PathType Container)) { continue }
                            foreach ($entry in (Get-ChildItem -LiteralPath $target -Force)) {
                                Assert-BuildChildPath -Path $entry.FullName -Parent $target
                                Remove-Item -LiteralPath $entry.FullName -Recurse -Force
                            }
                            Write-Host "  Cleared: $target" -ForegroundColor Green
                        }
                    } catch {
                        Write-Host $_.Exception.Message -ForegroundColor Red
                    } finally {
                        if ($mutex) {
                            $mutex.ReleaseMutex()
                            $mutex.Dispose()
                        }
                    }
                } else {
                    Write-Host "  Cancelled." -ForegroundColor DarkGray
                }
                Write-Host "Press any key to continue..." -ForegroundColor Cyan
                $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
            }
            '0' {
                $ConfigObject | ConvertTo-Json -Depth 2 | Set-Content $ConfigPath -Encoding UTF8
                return
            }
        }
    }
}

# Generates a minimal .vtex descriptor (KV3) for a bare .png/.tga that ships
# without one, so modders can just drop an image instead of hand-authoring a
# .vtex. $RelFileName must be root-relative with forward slashes (e.g.
# "panorama/images/heroes/archer_3d_psd.png") since that's how resourcecompiler
# resolves m_fileName against the content tree.
function Get-AutoVtexBody($RelFileName) {
    return @"
<!-- dmx encoding keyvalues2_noids 1 format vtex 1 -->
"CDmeVtex"
{
    "m_inputTextureArray" "element_array"
    [
        "CDmeInputTexture"
        {
            "m_name" "string" "InputTexture0"
            "m_fileName" "string" "$RelFileName"
            "m_colorSpace" "string" "srgb"
            "m_typeString" "string" "2D"
            "m_imageProcessorArray" "element_array"
            [
                "CDmeImageProcessor"
                {
                    "m_algorithm" "string" ""
                    "m_stringArg" "string" ""
                    "m_vFloat4Arg" "vector4" "0 0 0 0"
                }
            ]
        }
    ]
    "m_outputTypeString" "string" "2D"
    "m_outputFormat" "string" "BGRA8888"
    "m_outputClearColor" "vector4" "0 0 0 0"
    "m_nOutputMinDimension" "int" "0"
    "m_nOutputMaxDimension" "int" "0"
    "m_textureOutputChannelArray" "element_array"
    [
        "CDmeTextureOutputChannel"
        {
            "m_inputTextureArray" "string_array" [ "InputTexture0" ]
            "m_srcChannels" "string" "rgba"
            "m_dstChannels" "string" "rgba"
            "m_mipAlgorithm" "CDmeImageProcessor"
            {
                "m_algorithm" "string" ""
                "m_stringArg" "string" ""
                "m_vFloat4Arg" "vector4" "0 0 0 0"
            }
            "m_outputColorSpace" "string" "srgb"
        }
    ]
    "m_vClamp" "vector3" "0 0 0"
    "m_bNoLod" "bool" "0"
}
"@
}

# Parses a raw menu entry like "6 -Force", "6 f" or "6 -f" into the command
# token plus the per-run Force flag. The flag is accepted with or without a
# leading '-'/'/' and in both long and short form (force/f), so the same tag
# that works as a launch parameter also works when typed at the interactive
# prompt. A forced run does a full clean rebuild of the mod (see -Force handling
# below); for a global wipe of every mod use Settings [5].
function Parse-RunFlags {
    param([string]$InputText)

    $force = $false
    $rest  = New-Object System.Collections.Generic.List[string]

    foreach ($tok in ($InputText -split '\s+')) {
        if ([string]::IsNullOrWhiteSpace($tok)) { continue }
        $norm = $tok.TrimStart('-', '/').ToLowerInvariant()
        switch ($norm) {
            'force'     { $force = $true }
            'f'         { $force = $true }
            default     { $rest.Add($tok) }
        }
    }

    return [pscustomobject]@{
        Force   = $force
        Command = ($rest -join ' ').Trim()
    }
}

function Get-SubstringEditDistance {
    param([string]$Query, [string]$Name)

    # A zero first row and the minimum of the last row allow a match anywhere
    # within the name. Adjacent swapped letters count as one edit.
    $previous = [int[]]::new($Name.Length + 1)
    $older = $null
    for ($row = 1; $row -le $Query.Length; $row++) {
        $current = [int[]]::new($Name.Length + 1)
        $current[0] = $row
        for ($column = 1; $column -le $Name.Length; $column++) {
            $substitution = $previous[$column - 1] + [int]($Query[$row - 1] -cne $Name[$column - 1])
            $distance = [Math]::Min($substitution, 1 + [Math]::Min($previous[$column], $current[$column - 1]))
            if ($row -gt 1 -and $column -gt 1 -and $Query[$row - 1] -ceq $Name[$column - 2] -and
                $Query[$row - 2] -ceq $Name[$column - 1]) {
                $distance = [Math]::Min($distance, $older[$column - 2] + 1)
            }
            $current[$column] = $distance
        }
        $older = $previous
        $previous = $current
    }
    $best = $Query.Length
    foreach ($distance in $previous) { $best = [Math]::Min($best, $distance) }
    return $best
}

function Resolve-ModSelection {
    param([string]$Selection, [string[]]$Names)

    if ([string]::IsNullOrWhiteSpace($Selection)) { return }
    if ($Selection -match '^\+?\d+$') {
        $number = 0
        if ([int]::TryParse($Selection, [ref]$number) -and $number -ge 1 -and $number -le $Names.Count) {
            return $Names[$number - 1]
        }
        return
    }
    $exact = @($Names | Where-Object { $_ -eq $Selection })
    if ($exact.Count) { return $exact }

    $separator = '[^\p{L}\p{Nd}]+'
    $words = @($Selection.ToLowerInvariant() -split $separator | Where-Object { $_ })
    if (-not $words.Count) { return }
    $query = $words -join ''
    $candidates = foreach ($name in $Names) {
        [pscustomobject]@{ Name = $name; Key = $name.ToLowerInvariant() -replace $separator, '' }
    }
    $exact = @($candidates | Where-Object { $_.Key -ceq $query })
    if ($exact.Count) { return $exact.Name }
    $partial = @($candidates | Where-Object { $_.Key.Contains($query) })
    if ($partial.Count) { return $partial.Name }

    # Match individual keywords so omitted words in a mod name are allowed.
    # Keep short fragments like v2 literal and only auto-select a unique best match.
    $bestScore = [int]::MaxValue
    $bestNames = [System.Collections.Generic.List[string]]::new()
    foreach ($candidate in $candidates) {
        $score = 0
        foreach ($word in $words) {
            if ($candidate.Key.Contains($word)) { continue }
            $limit = [Math]::Min(2, [int][Math]::Floor($word.Length / 4))
            if (-not $limit) { $score = [int]::MaxValue; break }
            $distance = Get-SubstringEditDistance -Query $word -Name $candidate.Key
            if ($distance -gt $limit) { $score = [int]::MaxValue; break }
            $score += $distance
        }
        if ($score -eq [int]::MaxValue -or $score -gt $bestScore) { continue }
        if ($score -lt $bestScore) {
            $bestNames.Clear()
            $bestScore = $score
        }
        $bestNames.Add($candidate.Name)
    }
    return $bestNames
}

function Confirm-ModSelection {
    param([string]$Selection, [string]$ResolvedName)

    if ($Selection -match '^\+?\d+$') { return $true }
    $reply = Read-Host "Matched '$Selection' -> '$ResolvedName'. Confirm? (y/n)"
    $normalized = if ($null -eq $reply) { '' } else { $reply.Trim().ToLowerInvariant() }
    return $normalized -in @('y', 'yes')
}

function Read-BuildDestination {
    param([string]$ModName)

    while ($true) {
        Write-Host "`nSelect build destination:" -ForegroundColor Cyan
        Write-Host "[1] Local ($(Split-Path $ScriptDir -Leaf)/builds/$ModName.vpk)"
        Write-Host "[2] Game Addons Folder ($AddonsDir)"
        Write-Host '[3] Cancel build'
        Write-Host '[0] Settings'
        Write-Host '[S] Start Deadlock'
        Write-Host '[R] Restart Deadlock'

        $parsedRun = Parse-RunFlags -InputText (Read-Host 'Enter 1, 2, 3, 0, S, or R')
        switch ($parsedRun.Command.ToUpperInvariant()) {
            '0' {
                Show-SettingsMenu -ConfigObject $Config
                $null = Resolve-BuildPaths
            }
            'S' { Start-Deadlock }
            'R' {
                Kill-Deadlock
                Start-Deadlock
            }
            { $_ -in @('1', '2', '3') } { return $parsedRun }
        }
    }
}

# Invokes a native executable safely. Under PowerShell 5.1 with
# $ErrorActionPreference = 'Stop', any line a native tool writes to stderr (even
# harmless banners) is promoted to a terminating NativeCommandError, which would
# abort the build mid-step. We drop to 'Continue' for the call and judge success
# solely by the process exit code.
function Invoke-NativeCommand {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @()
    )
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $FilePath @Arguments 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEAP
    }
    return [pscustomobject]@{ Output = $output; ExitCode = $code }
}

function Invoke-CompileQueue {
    param([string]$Compiler, [object[]]$Queue)
    if (-not $Queue.Count) {
        Write-Host '  No assets need compilation.' -ForegroundColor Green
        return
    }

    # An old file cannot serve as proof that the new source compiled.
    foreach ($entry in $Queue) {
        if (Test-Path -LiteralPath $entry.Output -PathType Leaf) { Remove-Item -LiteralPath $entry.Output -Force }
    }
    $batchSize = 25
    $batches = [math]::Ceiling($Queue.Count / $batchSize)
    for ($index = 0; $index -lt $batches; $index++) {
        $batch = @($Queue | Select-Object -Skip ($index * $batchSize) -First $batchSize)
        Write-Host "  Compiling batch $($index + 1)/$batches ($($batch.Count) files)..." -ForegroundColor Yellow
        $arguments = foreach ($entry in $batch) { '-i'; $entry.Input }
        $result = Invoke-NativeCommand -FilePath $Compiler -Arguments ($arguments + '-nop4')
        if ($result.ExitCode -ne 0) {
            throw "Compilation failed in batch $($index + 1) (exit $($result.ExitCode)):`n$($result.Output -join [Environment]::NewLine)"
        }
    }
}

# Resolves Steam / addons / CSDK locations from the current $Config into
# script-scoped variables. Returns $true only when both the compiler and packer
# executables exist, so callers can keep the UI reachable instead of hard-exiting
# (which previously made the in-app "fix CSDK path" Settings flow impossible).
function Resolve-BuildPaths {
    # Release automation only needs the CSDK. Do not discover or create game addons.
    if ($Batch -and -not $Model) {
        $resolvedCsdk = $Config.CsdkPath
        if (-not (Test-Path (Join-Path $resolvedCsdk "game\bin_cs2\win64\resourcecompiler.exe"))) {
            $resolvedCsdk = Join-Path $resolvedCsdk "Reduced_CSDK_12"
        }
        $script:CsdkRoot = $resolvedCsdk
        $script:Compiler = Join-Path $resolvedCsdk "game\bin_cs2\win64\resourcecompiler.exe"
        $script:Packer = Join-Path $resolvedCsdk "game\bin\win64\CSDKCfgVPK.exe"
        return ((Test-Path $script:Compiler) -and (Test-Path $script:Packer))
    }
    if (-not $Batch) { Resolve-SteamPaths }

    if ($Model) {
        $tools = Resolve-ModelBuildTools -CsdkPath $Config.CsdkPath -UiConfigPath $UiConfigPath
        $script:CsdkRoot = $Config.CsdkPath
        $script:Compiler = $tools.Compiler
        $script:Packer = $tools.Packer
        $script:ToolchainError = "Reduced CSDK 13 compiler or gameinfo.gi not found at '$CsdkRoot'."
        if ($tools) {
            $script:CsdkRoot = $tools.Root
            $script:ToolchainError = 'VPK packer not found. Configure the CSDK 12 path in build_mod Settings.'
        }
        return [bool]($Compiler -and $Packer)
    }

    $resolvedCsdk = $Config.CsdkPath
    if (-not (Test-Path (Join-Path $resolvedCsdk "game\bin_cs2\win64\resourcecompiler.exe"))) {
        $NestedRoot = Join-Path $resolvedCsdk "Reduced_CSDK_12"
        if (Test-Path (Join-Path $NestedRoot "game\bin_cs2\win64\resourcecompiler.exe")) {
            $resolvedCsdk = $NestedRoot
        }
    }
    $script:CsdkRoot = $resolvedCsdk
    $script:Compiler = Join-Path $resolvedCsdk "game\bin_cs2\win64\resourcecompiler.exe"
    $script:Packer   = Join-Path $resolvedCsdk "game\bin\win64\CSDKCfgVPK.exe"

    return ((Test-Path $script:Compiler) -and (Test-Path $script:Packer))
}

function Resolve-SteamPaths {
    $resolvedSteam = $Config.SteamPath
    if ([string]::IsNullOrWhiteSpace($resolvedSteam) -or -not (Test-Path $resolvedSteam)) {
        $resolvedSteam = "C:\Program Files (x86)\Steam"
        try {
            $RegSteam = Get-ItemPropertyValue -Path "HKLM:\SOFTWARE\WOW6432Node\Valve\Steam" -Name "InstallPath" -ErrorAction Stop
            if (Test-Path $RegSteam) { $resolvedSteam = $RegSteam }
        } catch { }
    }
    $script:SteamPath = $resolvedSteam

    $PotentialLibs = @($resolvedSteam)
    $VdfPath = Join-Path $resolvedSteam "steamapps\libraryfolders.vdf"
    if (Test-Path $VdfPath) {
        $VdfContent = Get-Content $VdfPath -Raw
        $VdfMatches = [regex]::Matches($VdfContent, '"path"\s+"([^"]+)"')
        foreach ($m in $VdfMatches) {
            $PotentialLibs += $m.Groups[1].Value.Replace("\\", "\")
        }
    }

    $resolvedAddons = $null
    foreach ($lib in $PotentialLibs) {
        $DeadlockBase = Join-Path $lib "steamapps\common\Deadlock"
        if (Test-Path $DeadlockBase) {
            $resolvedAddons = Join-Path $DeadlockBase "game\citadel\addons"
            break
        }
    }
    if ($null -eq $resolvedAddons) {
        $resolvedAddons = Join-Path $resolvedSteam "steamapps\common\Deadlock\game\citadel\addons"
    }
    $script:AddonsDir = $resolvedAddons
}

# ==============================================================================
# CONFIGURATION MANAGEMENT
# ==============================================================================
$DefaultConfig = [ordered]@{
    BuildDestination = "Ask"
    ExecutionMode    = "BuildOnly"
    SteamPath        = ""
    CsdkPath         = "C:\Reduced_CSDK_12"
}
if ($Model) { $DefaultConfig.CsdkPath = 'C:\Reduced_CSDK_13' }

if ($Batch) {
    $Config = [pscustomobject]$DefaultConfig
    if (Test-Path $ConfigPath) {
        $savedConfig = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
        if ($savedConfig.CsdkPath) { $Config.CsdkPath = $savedConfig.CsdkPath }
    }
    $Config.BuildDestination = "Builds"
    $Config.ExecutionMode = "BuildOnly"
} elseif (-not (Test-Path $ConfigPath)) {
    $DefaultConfig | ConvertTo-Json -Depth 2 | Set-Content $ConfigPath -Encoding UTF8
    $Config = $DefaultConfig
    Write-Host "Created default $(Split-Path $ConfigPath -Leaf)" -ForegroundColor DarkGray
} else {
    try {
        $Config = Get-Content $ConfigPath -Raw | ConvertFrom-Json
        $configUpdated = $false
        foreach ($key in $DefaultConfig.Keys) {
            if ($null -eq $Config.$key) {
                $Config | Add-Member -MemberType NoteProperty -Name $key -Value $DefaultConfig[$key]
                $configUpdated = $true
            }
        }
        if ($configUpdated) { $Config | ConvertTo-Json -Depth 2 | Set-Content $ConfigPath -Encoding UTF8 }
    } catch {
        Write-Host "ERROR: $(Split-Path $ConfigPath -Leaf) is corrupted. Using defaults." -ForegroundColor Red
        $Config = $DefaultConfig
    }
}

# ==============================================================================
# PATH RESOLUTION
# ==============================================================================
if (-not (Resolve-BuildPaths)) {
    if (-not $Model) { $ToolchainError = "CSDK compiler/packer not found at '$CsdkRoot'." }
    if ($Batch) { throw "$ToolchainError Configure the builder first." }
    Write-Host "WARNING: $ToolchainError" -ForegroundColor Yellow
    Write-Host "Open Settings ([0] in the menu) or edit '$ConfigPath'." -ForegroundColor Yellow
    Start-Sleep -Seconds 2
}

# ==============================================================================
# MAIN LOOP
# ==============================================================================
$InitialMod = $ModFolderName

while ($true) {
    $Force = $LaunchForce
    if (-not $Batch) { Clear-Host }
    if ($Model) {
        Write-Host "=== Deadlock Model Compiler (CSDK 13) ===`n" -ForegroundColor Cyan
    } else {
        Write-Host "=== Deadlock Mod Compiler (Incremental Build) ===" -ForegroundColor Cyan
        Write-Host "Tip: add '-Force' (or '-f') after the mod name or number for a full clean rebuild.`n" -ForegroundColor DarkGray
    }
    
    $SelectedMod = $InitialMod

    if ($SelfBuildMode) {
        $SelectedMod = $ForcedMod
        Write-Host "Self-build mode: compiling '$SelectedMod'.`n" -ForegroundColor White
    }

    if (-not $SelfBuildMode -and [string]::IsNullOrWhiteSpace($SelectedMod)) {
        Write-Host "Available mods to build:" -ForegroundColor White
        
        $folders = Get-ChildItem -Path $RepoRoot -Directory | Where-Object { 
            $_.Name -notmatch "^\." -and 
            $_.Name -notin @("tools", "builds") -and
            (-not $Model -or (Test-ModelModFolder -Source $_.FullName))
        }

        if ($folders.Count -eq 0) {
            Write-Host "ERROR: No valid mod folders found in $RepoRoot." -ForegroundColor Red
            Wait-KeyPressAndExit
        }

        Write-Host "[0] Settings"
        for ($i = 0; $i -lt $folders.Count; $i++) {
            Write-Host "[$($i + 1)] $($folders[$i].Name)"
        }
        Write-Host "[S] Start Deadlock"
        Write-Host "[R] Restart Deadlock"

        $validSelection = $false
        while (-not $validSelection) {
            $rawSelection = Read-Host 'Enter a mod name or number'

            $parsedRun = Parse-RunFlags -InputText $rawSelection
            $Force = $LaunchForce -or $parsedRun.Force
            $selection = $parsedRun.Command

            switch ($selection.ToUpperInvariant()) {
                '0' {
                    Show-SettingsMenu -ConfigObject $Config
                    $null = Resolve-BuildPaths
                    $validSelection = $false
                    Clear-Host
                    Write-Host "Available mods to build:" -ForegroundColor White
                    Write-Host "[0] Settings"
                    for ($j = 0; $j -lt $folders.Count; $j++) {
                        Write-Host "[$($j + 1)] $($folders[$j].Name)"
                    }
                    Write-Host "[S] Start Deadlock"
                    Write-Host "[R] Restart Deadlock"
                    continue
                }
                'S' {
                    Start-Deadlock
                    Start-Sleep -Seconds 1
                    continue
                }
                'R' {
                    Kill-Deadlock
                    Start-Deadlock
                    Start-Sleep -Seconds 1
                    continue
                }
                default {
                    $matchingNames = @(Resolve-ModSelection -Selection $selection -Names $folders.Name)
                    if ($matchingNames.Count -eq 1) {
                        if (-not (Confirm-ModSelection -Selection $selection -ResolvedName $matchingNames[0])) {
                            Write-Host 'Selection cancelled. Enter a mod name or number.' -ForegroundColor Yellow
                            continue
                        }
                        $SelectedMod = $matchingNames[0]
                        $validSelection = $true
                        Write-Host "Selected: $SelectedMod" -ForegroundColor Green
                    } elseif ($matchingNames.Count -gt 1) {
                        Write-Host "Several mods match: $($matchingNames -join ', '). Enter a longer name or menu number." -ForegroundColor Yellow
                    } elseif ($selection) {
                        Write-Host "No mod matches '$selection'." -ForegroundColor Yellow
                    }
                }
            }
        }
    }

    $InitialMod = $null
    if ([IO.Path]::GetFileName($SelectedMod) -ne $SelectedMod -or $SelectedMod -in @('.', '..')) {
        throw "Invalid mod folder name: $SelectedMod"
    }
    $ModSourcePath = Join-Path $RepoRoot $SelectedMod
    if ($Batch -and $SourcePath) { $ModSourcePath = (Resolve-Path -LiteralPath $SourcePath).Path }

    if (-not (Test-Path -LiteralPath $ModSourcePath -PathType Container)) {
        if ($Batch) { throw "Mod source folder not found: $ModSourcePath" }
        Write-Host "ERROR: Mod folder '$SelectedMod' not found." -ForegroundColor Red
        Wait-KeyPressAndExit
    }

    if ($Config.ExecutionMode -eq 'BuildAndRestart' -or $Config.BuildDestination -eq 'Addons') {
        $BuildMode = 2
    } elseif ($Config.BuildDestination -eq 'Builds') {
        $BuildMode = 1
    } else {
        $destination = Read-BuildDestination -ModName $SelectedMod
        if ($destination.Command -eq '3') {
            if ($SelfBuildMode) { break }
            continue
        }
        $Force = $Force -or $destination.Force
        $BuildMode = [int]$destination.Command
    }

    $mutex = $null
    try {
        $mutex = Enter-ModBuild
        if (-not (Resolve-BuildPaths)) {
            if ($Model) { throw $ToolchainError }
            throw "CSDK compiler/packer not found at '$CsdkRoot'. Open Settings ([0]) to set a valid CSDK path."
        }

        $addonTarget = $null
        $Registry = $null
        if ($Batch) {
            $OutputVpk = [IO.Path]::GetFullPath($OutputPath)
        } elseif ($BuildMode -eq 1) {
            $OutputVpk = Join-Path $BuildsDir "$SelectedMod.vpk"
        } else {
            $gameDir = Split-Path $AddonsDir
            if (-not (Test-Path -LiteralPath $gameDir -PathType Container)) {
                throw "Deadlock game directory not found: $gameDir"
            }
            [IO.Directory]::CreateDirectory($AddonsDir) | Out-Null
            $Registry = Read-BuildMap -Path $RegistryPath
            $addonTarget = Get-AddonBuildTarget -Directory $AddonsDir -Mod $SelectedMod -Registry $Registry
            $OutputVpk = $addonTarget.Path
        }
        if ([IO.Path]::GetExtension($OutputVpk) -ne '.vpk') {
            throw "Expected a .vpk output path: $OutputVpk"
        }
        [IO.Directory]::CreateDirectory((Split-Path $OutputVpk)) | Out-Null

        Write-Host "`n=== Starting build process for: $SelectedMod ===" -ForegroundColor Green
        Write-Host "Destination: $OutputVpk" -ForegroundColor DarkGray

        $ModSourcePath = (Get-Item -LiteralPath $ModSourcePath -ErrorAction Stop).FullName
        $stageMod = $SelectedMod
        if ($Model) { $stageMod = "model_$SelectedMod" }
        $stageName = Get-BuildStageName -Mod $stageMod -Source $ModSourcePath
        $contentRoot = Join-Path $CsdkRoot 'content/citadel_addons'
        $gameRoot = Join-Path $CsdkRoot 'game/citadel_addons'
        $TempContent = Join-Path $contentRoot $stageName
        $TempGame = Join-Path $gameRoot $stageName
        Assert-BuildChildPath -Path $TempContent -Parent $contentRoot
        Assert-BuildChildPath -Path $TempGame -Parent $gameRoot

        if ($Model) {
            Write-Host 'Compiling model assets...' -ForegroundColor Cyan
            Invoke-ModelCompile -Source $ModSourcePath -Content $TempContent -Game $TempGame -Compiler $Compiler -WorkingDirectory (Join-Path $CsdkRoot 'game')
        } else {
            Write-Host "Step 1/3: Checking for modified files (Hashing)..." -ForegroundColor Cyan
            $plan = Get-BuildPlan -Source $ModSourcePath
            $cache = Read-BuildMap -Path $CachePath
            $prefix = "$([IO.Path]::GetFullPath($CsdkRoot))|$stageName|"
            $previous = @{}
            foreach ($key in @($cache.Keys)) {
                if ($key.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
                    $previous[$key.Substring($prefix.Length)] = $cache[$key]
                    $cache.Remove($key)
                }
            }

            # Staging is mutated in place. Invalidate its saved hashes first so an
            # interrupted build cannot leave a half-compiled tree looking current.
            if ($previous.Count) { Write-BuildJson -Path $CachePath -Data $cache }
            if ($Force) {
                Write-Host 'Cleaning staging for this mod...' -ForegroundColor Yellow
                foreach ($path in @($TempContent, $TempGame)) {
                    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
                }
                $previous = @{}
            }
            $queue = Update-BuildStaging -Plan $plan -Previous $previous -Content $TempContent -Game $TempGame

            Write-Host 'Step 2/3: Compiling assets...' -ForegroundColor Cyan
            Invoke-CompileQueue -Compiler $Compiler -Queue $queue
            Remove-StaleBuildFiles -Directory $TempGame -Expected $plan.Outputs
            Assert-BuildOutputs -Plan $plan -Game $TempGame
            if ($queue) { Write-Host "  Finished compiling $(@($queue).Count) files." -ForegroundColor Green }
            foreach ($inputFile in $plan.Inputs) {
                $cache[$prefix + $inputFile.Relative] = $inputFile.Hash
            }
            Write-BuildJson -Path $CachePath -Data $cache
        }

        $packMessage = 'Step 3/3: Packing VPK...'
        if ($Model) { $packMessage = 'Packing VPK...' }
        Write-Host $packMessage -ForegroundColor Cyan
        $packStage = Join-Path (Split-Path $OutputVpk) ('.build-' + [guid]::NewGuid().ToString('N'))
        Assert-BuildChildPath -Path $packStage -Parent (Split-Path $OutputVpk)
        New-Item -ItemType Directory -Path $packStage -ErrorAction Stop | Out-Null
        try {
            $stagedOutput = Join-Path $packStage (Split-Path $OutputVpk -Leaf)
            $packResult = Invoke-NativeCommand -FilePath $Packer -Arguments @($TempGame, $stagedOutput)
            if ($packResult.ExitCode -ne 0) {
                Write-Host $packResult.Output -ForegroundColor DarkRed
                throw "VPK Packer failed with exit code $($packResult.ExitCode)."
            }
            if ($Config.ExecutionMode -eq "BuildAndRestart") { Kill-Deadlock }
            Publish-VpkBundle -Staging $packStage -Output $OutputVpk -AddonTarget $addonTarget -Registry $Registry -RegistryPath $RegistryPath
        } finally {
            # A failed rollback keeps its backup available for manual recovery.
            if (-not (Test-Path -LiteralPath (Join-Path $packStage 'previous'))) {
                Remove-Item -LiteralPath $packStage -Recurse -Force -ErrorAction Stop
            }
        }

        Write-Host "`n=== BUILD SUCCESSFUL ===" -ForegroundColor Green
        Write-Host "Output saved to: $OutputVpk" -ForegroundColor White

        if ($Config.ExecutionMode -eq "BuildAndRestart") { Start-Deadlock }
    }
    catch {
        Write-Host "`n=== BUILD FAILED ===" -ForegroundColor Red
        Write-Host $_.Exception.Message -ForegroundColor Red
        # A caller such as build_mod_strip_comments.ps1 must receive a failing
        # exit status instead of treating the printed error as a successful build.
        if (-not [string]::IsNullOrWhiteSpace($ModFolderName)) {
            throw
        }
    }
    finally {
        if ($mutex) {
            $mutex.ReleaseMutex()
            $mutex.Dispose()
        }
    }

    if ($Batch) { break }
    Write-Host "`nPress ANY KEY to return to the main menu, or ESC to exit..." -ForegroundColor Cyan
    $key = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    if ($key.VirtualKeyCode -eq 27) { break }
}
