[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Position = 0)]
    [string]$ModFolder,
    [string]$CsdkPath = $env:DEADLOCK_MODEL_CSDK_PATH,
    [switch]$CompileOnly
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'build_mod_helpers.ps1')

if (-not $ModFolder) { $ModFolder = (Read-Host 'Model mod folder name or path').Trim('"') }
if (-not $ModFolder) { throw 'Specify a model mod folder.' }
if (-not (Test-Path -LiteralPath $ModFolder) -and -not [IO.Path]::IsPathRooted($ModFolder)) {
    $ModFolder = Join-Path (Split-Path $PSScriptRoot -Parent) $ModFolder
}
$source = Get-Item -LiteralPath $ModFolder
if (-not $source.PSIsContainer) { throw "Expected a model mod folder: $ModFolder" }

if (-not $CsdkPath) { $CsdkPath = Read-Host 'Reduced CSDK 13 folder path' }
if (-not $CsdkPath) { throw 'Specify the Reduced CSDK 13 folder with -CsdkPath.' }
$sdk = (Resolve-Path -LiteralPath $CsdkPath.Trim('"')).ProviderPath
$sdkGame = Join-Path $sdk 'game'
$compiler = Join-Path $sdkGame 'bin/win64/resourcecompiler.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $sdkGame 'citadel/gameinfo.gi') -PathType Leaf)) {
    throw "Reduced CSDK 13 compiler or Citadel gameinfo.gi not found under '$sdk'."
}

$resourceRoots = @('models', 'materials', 'textures', 'animation', 'animgraphs', 'particles')
$files = @(foreach ($root in $resourceRoots) {
    $directory = Join-Path $source.FullName $root
    if (Test-Path -LiteralPath $directory -PathType Container) {
        Get-ChildItem -LiteralPath $directory -File -Recurse
    }
})
if (-not ($files | Where-Object Extension -EQ '.vmdl')) {
    throw "No .vmdl sources found under '$($source.FullName)'."
}

if (-not $CompileOnly) {
    $python = (Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $python) { throw 'VPK packaging requires Python 3.11 or later on PATH.' }
    & $python -c 'import sys, vpk; sys.exit(sys.version_info < (3, 11))'
    if ($LASTEXITCODE -ne 0) { throw 'Install Python 3.11 or later and run python -m pip install vpk.' }
}

$id = [guid]::NewGuid().ToString('N')
$stageName = "build_model_$id"
$contentRoot = Join-Path $sdk 'content/citadel_addons'
$gameRoot = Join-Path $sdkGame 'citadel_addons'
$contentStage = Join-Path $contentRoot $stageName
$gameStage = Join-Path $gameRoot $stageName
$builds = Join-Path $PSScriptRoot 'builds/models'
$outputStage = Join-Path $builds "$($source.Name)-$id"
Assert-BuildChildPath -Path $contentStage -Parent $contentRoot
Assert-BuildChildPath -Path $gameStage -Parent $gameRoot
Assert-BuildChildPath -Path $outputStage -Parent $builds

$compileExtensions = @('.vtex', '.vmat', '.vpcf', '.vphys', '.vanim', '.vagrp',
    '.vnmskel', '.vnmclip', '.vnmgraph', '.vmdl')
$keepOutputStage = $false
$mutex = Enter-ModBuild
try {
    [IO.Directory]::CreateDirectory($contentStage) | Out-Null
    [IO.Directory]::CreateDirectory($gameStage) | Out-Null
    $inputs = foreach ($file in $files) {
        $relative = $file.FullName.Substring($source.FullName.Length + 1)
        if ($file.Extension -like '.v*_c') {
            $uncompiled = $file.FullName.Substring(0, $file.FullName.Length - 2)
            if ([IO.Path]::GetExtension($uncompiled) -in $compileExtensions -and
                (Test-Path -LiteralPath $uncompiled -PathType Leaf)) { continue }
            $destination = Join-Path $gameStage $relative
        } else {
            $destination = Join-Path $contentStage $relative
        }
        [IO.Directory]::CreateDirectory((Split-Path -LiteralPath $destination)) | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $destination
        if ($file.Extension -in $compileExtensions) {
            [pscustomobject]@{
                Input = $destination
                Output = Join-Path $gameStage ($relative + '_c')
                Extension = $file.Extension
            }
        }
    }

    # Compile dependency resources before the models. ModelDoc reads raw meshes
    # and animations from content and can generate additional textures on demand.
    $queue = @($inputs | Sort-Object { $compileExtensions.IndexOf($_.Extension.ToLowerInvariant()) })
    Push-Location -LiteralPath $sdkGame
    try {
        $ErrorActionPreference = 'Continue'
        foreach ($asset in $queue) {
            Write-Host "Compiling $($asset.Input.Substring($contentStage.Length + 1))"
            & $compiler -i $asset.Input -nop4
            if ($LASTEXITCODE -ne 0) { throw "Compiler exit ${LASTEXITCODE}: $($asset.Input)" }
            if (-not (Test-Path -LiteralPath $asset.Output -PathType Leaf) -or
                (Get-Item -LiteralPath $asset.Output).Length -eq 0) {
                throw "Missing or empty compiler output: $($asset.Output)"
            }
        }
    } finally {
        $ErrorActionPreference = 'Stop'
        Pop-Location
    }

    [IO.Directory]::CreateDirectory($outputStage) | Out-Null
    if ($CompileOnly) {
        Get-ChildItem -LiteralPath $gameStage -Force | Copy-Item -Destination $outputStage -Recurse
        $keepOutputStage = $true
        Write-Host "Compiled resources: $outputStage"
    } else {
        $name = $source.Name + '.vpk'
        $candidate = Join-Path $outputStage $name
        & $python (Join-Path $PSScriptRoot 'pack_ci_vpk.py') $gameStage $candidate
        if ($LASTEXITCODE -ne 0) { throw "VPK packer failed (exit $LASTEXITCODE)." }

        $output = Join-Path $builds $name
        if (Test-Path -LiteralPath $output) {
            [IO.File]::Replace($candidate, $output, (Join-Path $outputStage 'previous.vpk'))
        } else {
            [IO.File]::Move($candidate, $output)
        }
        Write-Host "Package: $output"
    }
} finally {
    try {
        $cleanup = @($contentStage, $gameStage)
        if (-not $keepOutputStage) { $cleanup += $outputStage }
        foreach ($path in $cleanup) {
            if (Test-Path -LiteralPath $path) {
                Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Continue
            }
        }
    } finally {
        $mutex.ReleaseMutex()
        $mutex.Dispose()
    }
}
