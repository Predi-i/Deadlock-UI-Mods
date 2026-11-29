function Test-ModelModFolder {
    param([string]$Source)
    $models = Join-Path $Source 'models'
    return (Test-Path -LiteralPath $models -PathType Container) -and
        [bool](Get-ChildItem -LiteralPath $models -Filter '*.vmdl' -File -Recurse | Select-Object -First 1)
}

function Resolve-ModelBuildTools {
    param([string]$CsdkPath, [string]$UiConfigPath)

    $compilerPath = 'game/bin/win64/resourcecompiler.exe'
    $root = $CsdkPath.Trim().Trim('"')
    if (-not $root -or -not (Test-Path -LiteralPath $root -PathType Container)) { return }
    if (-not (Test-Path -LiteralPath (Join-Path $root $compilerPath) -PathType Leaf)) {
        $root = Join-Path $root 'Reduced_CSDK_13'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root $compilerPath) -PathType Leaf) -or
        -not (Test-Path -LiteralPath (Join-Path $root 'game/citadel/gameinfo.gi') -PathType Leaf)) { return }

    $root = (Resolve-Path -LiteralPath $root).ProviderPath
    $packerPath = 'game/bin/win64/CSDKCfgVPK.exe'
    $packer = Join-Path $root $packerPath
    if (-not (Test-Path -LiteralPath $packer -PathType Leaf)) {
        # SDK 13 can bundle packing in its launcher. Reuse the standalone
        # packer from the existing UI builder when SDK 13 has no CLI packer.
        $uiConfig = Read-BuildMap -Path $UiConfigPath
        $packer = $null
        :locations foreach ($location in @($uiConfig.CsdkPath, 'C:\Reduced_CSDK_12')) {
            if (-not $location -or -not (Test-Path -LiteralPath $location -PathType Container)) { continue }
            foreach ($relative in @($packerPath, "Reduced_CSDK_12/$packerPath")) {
                $candidate = Join-Path $location $relative
                if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                    $packer = (Resolve-Path -LiteralPath $candidate).ProviderPath
                    break locations
                }
            }
        }
    }
    return [pscustomobject]@{ Root = $root; Compiler = (Join-Path $root $compilerPath); Packer = $packer }
}

function Invoke-ModelCompile {
    param([string]$Source, [string]$Content, [string]$Game, [string]$Compiler, [string]$WorkingDirectory)

    if (-not (Test-ModelModFolder -Source $Source)) {
        throw "No .vmdl files found under '$Source\models'."
    }

    # Rebuild the entire model because meshes, animations, materials and
    # generated textures can change independently of their descriptors.
    foreach ($path in @($Content, $Game)) {
        [IO.Directory]::CreateDirectory($path) | Out-Null
        Remove-StaleBuildFiles -Directory $path -Expected @{}
    }

    $extensions = @('.vtex', '.vmat', '.vpcf', '.vphys', '.vanim', '.vagrp',
        '.vnmskel', '.vnmclip', '.vnmgraph', '.vmdl')
    $inputs = foreach ($root in @('models', 'materials', 'textures', 'animation', 'animgraphs', 'particles')) {
        $directory = Join-Path $Source $root
        if (-not (Test-Path -LiteralPath $directory -PathType Container)) { continue }
        foreach ($file in (Get-ChildItem -LiteralPath $directory -File -Recurse)) {
            $relative = $file.FullName.Substring($Source.Length + 1)
            if ($file.Extension -like '.v*_c') {
                $uncompiled = $file.FullName.Substring(0, $file.FullName.Length - 2)
                if ([IO.Path]::GetExtension($uncompiled) -in $extensions -and
                    (Test-Path -LiteralPath $uncompiled -PathType Leaf)) { continue }
                $destination = Join-Path $Game $relative
            } else {
                $destination = Join-Path $Content $relative
            }
            [IO.Directory]::CreateDirectory((Split-Path -LiteralPath $destination)) | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $destination
            if ($file.Extension -in $extensions) {
                [pscustomobject]@{
                    Relative = $relative
                    Input = $destination
                    Output = Join-Path $Game ($relative + '_c')
                    Order = $extensions.IndexOf($file.Extension.ToLowerInvariant())
                }
            }
        }
    }

    Push-Location -LiteralPath $WorkingDirectory
    try {
        foreach ($asset in ($inputs | Sort-Object Order, Relative)) {
            Write-Host "  Compiling $($asset.Relative)"
            $result = Invoke-NativeCommand -FilePath $Compiler -Arguments @('-i', $asset.Input, '-nop4')
            Write-Host ($result.Output -join [Environment]::NewLine)
            if ($result.ExitCode -ne 0) {
                throw "Compilation failed for '$($asset.Relative)' (exit $($result.ExitCode))."
            }
            if (-not (Test-Path -LiteralPath $asset.Output -PathType Leaf) -or
                (Get-Item -LiteralPath $asset.Output).Length -eq 0) {
                throw "Missing or empty compiler output: $($asset.Output)"
            }
        }
    } finally { Pop-Location }
}
