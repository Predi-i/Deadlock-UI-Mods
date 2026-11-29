function Enter-ModBuild {
    $mutex = New-Object Threading.Mutex($false, 'Local\DeadlockModCompiler')
    try {
        try {
            if (-not $mutex.WaitOne(0)) { throw 'Another Deadlock mod build is running.' }
        } catch [Threading.AbandonedMutexException] {
            # The previous process exited during its build. Its staging cache was invalidated.
        }
        return $mutex
    } catch {
        $mutex.Dispose()
        throw
    }
}

function Read-BuildMap {
    param([string]$Path)
    $map = @{}
    if (Test-Path -LiteralPath $Path) {
        try {
            $saved = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
            if ($saved -isnot [pscustomobject]) { throw 'Expected a JSON object.' }
            foreach ($entry in $saved.PSObject.Properties) { $map[$entry.Name] = $entry.Value }
        } catch {
            Write-Warning "Could not read '$Path'. Rebuilding local state."
        }
    }
    return $map
}

function Get-BuildStageName {
    param([string]$Mod, [string]$Source)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Source.ToUpperInvariant()))
        $suffix = [BitConverter]::ToString($hash, 0, 8).Replace('-', '').ToLowerInvariant()
        return "build_${Mod}_$suffix"
    } finally { $sha.Dispose() }
}

function Get-BuildPlan {
    param([string]$Source)
    $roots = @('panorama', 'soundevents', 'sounds', 'materials', 'models', 'particles',
        'scripts', 'resource', 'maps', 'shaders', 'vscripts')
    $extensions = @{
        '.xml' = '.vxml_c'; '.css' = '.vcss_c'; '.js' = '.vjs_c'; '.vsndevts' = '.vsndevts_c'
        '.wav' = '.vsnd_c'; '.mp3' = '.vsnd_c'; '.vdata' = '.vdata_c'; '.vtex' = '.vtex_c'
        '.vsvg' = '.vsvg_c'; '.svg' = '.vsvg_c'; '.vpcf' = '.vpcf_c'; '.vmdl' = '.vmdl_c'; '.vmat' = '.vmat_c'
    }
    $rawExtensions = @('.ttf', '.otf') + @($extensions.Values)
    $sources = @{}
    foreach ($root in $roots) {
        $directory = Join-Path $Source $root
        if (-not (Test-Path -LiteralPath $directory -PathType Container)) { continue }
        foreach ($file in (Get-ChildItem -LiteralPath $directory -Recurse -File -ErrorAction Stop)) {
            $relative = $file.FullName.Substring($Source.Length + 1)
            if ($relative -match '(^|[\\/])\.') { continue }
            $sources[$relative] = $file
        }
    }

    $contentPaths = @{}
    $outputs = @{}
    $unsupported = @()
    $inputs = foreach ($relative in ($sources.Keys | Sort-Object)) {
        $file = $sources[$relative]
        $extension = $file.Extension.ToLowerInvariant()
        $kind = 'Compile'
        $contentPath = $relative
        $compilerInput = $relative
        $output = $null
        if ($extension -in $rawExtensions) {
            $kind = 'Raw'
            $contentPath = $compilerInput = $null
            $output = $relative
        } elseif ($extension -in @('.png', '.tga')) {
            $kind = 'Image'
            $compilerInput = [IO.Path]::ChangeExtension($relative, '.vtex')
            if ($sources.ContainsKey($compilerInput)) {
                $compilerInput = $null
            } else {
                $output = [IO.Path]::ChangeExtension($relative, '.vtex_c')
                $contentPaths[$compilerInput] = $true
            }
        } elseif ($extensions.ContainsKey($extension)) {
            $output = [IO.Path]::ChangeExtension($relative, $extensions[$extension])
            if ($extension -eq '.mp3') {
                $kind = 'Mp3'
                $contentPath = $compilerInput = [IO.Path]::ChangeExtension($relative, '.wav')
                if ($sources.ContainsKey($contentPath)) {
                    throw "Conflicting sound inputs: '$relative' and '$contentPath'. Keep only one source for this sound."
                }
            }
        } else {
            $unsupported += $relative
            continue
        }

        if ($output) {
            if ($outputs.ContainsKey($output)) {
                throw "Conflicting inputs '$relative' and '$($outputs[$output])' produce '$output'."
            }
            $outputs[$output] = $relative
        }
        if ($contentPath) { $contentPaths[$contentPath] = $true }
        [pscustomobject]@{
            Source = $file.FullName; Relative = $relative; Kind = $kind; Content = $contentPath
            CompilerInput = $compilerInput; Output = $output
            Hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
        }
    }
    if ($unsupported.Count) { Write-Warning ("Unsupported files excluded from the build:`n" + ($unsupported -join "`n")) }
    if (-not $outputs.Count) { throw "No supported build outputs under '$Source'." }
    return [pscustomobject]@{ Inputs = @($inputs); Content = $contentPaths; Outputs = $outputs }
}

function Remove-StaleBuildFiles {
    param([string]$Directory, [hashtable]$Expected)
    foreach ($file in (Get-ChildItem -LiteralPath $Directory -Recurse -File -Force -ErrorAction Stop)) {
        $relative = $file.FullName.Substring($Directory.Length + 1)
        if (-not $Expected.ContainsKey($relative)) { Remove-Item -LiteralPath $file.FullName -Force -ErrorAction Stop }
    }
}

function Update-BuildStaging {
    param($Plan, [hashtable]$Previous, [string]$Content, [string]$Game)
    [IO.Directory]::CreateDirectory($Content) | Out-Null
    [IO.Directory]::CreateDirectory($Game) | Out-Null
    Remove-StaleBuildFiles -Directory $Content -Expected $Plan.Content
    Remove-StaleBuildFiles -Directory $Game -Expected $Plan.Outputs

    $changed = New-Object System.Collections.Generic.List[string]
    $remaining = $Previous.Clone()
    $compile = @{}
    $texturesChanged = $false
    $encoding = New-Object Text.UTF8Encoding $false
    foreach ($inputFile in $Plan.Inputs) {
        $relative = $inputFile.Relative
        $hashChanged = $Previous[$relative] -ne $inputFile.Hash
        $remaining.Remove($relative)
        if ($hashChanged) { $changed.Add($relative) }
        if ($inputFile.Kind -eq 'Raw') {
            $destination = Join-Path $Game $relative
        } else {
            $destination = Join-Path $Content $inputFile.Content
        }
        $needsCopy = $hashChanged -or -not (Test-Path -LiteralPath $destination -PathType Leaf) -or
            (Get-Item -LiteralPath $destination).Length -eq 0
        if ($needsCopy) {
            [IO.Directory]::CreateDirectory((Split-Path $destination)) | Out-Null
            if ($inputFile.Kind -eq 'Mp3') {
                Write-Host "  Converting MP3 to WAV: $relative" -ForegroundColor DarkGray
                Convert-Mp3ToWav -Source $inputFile.Source -Destination $destination
            } elseif ([IO.Path]::GetExtension($relative) -eq '.vtex') {
                $body = [IO.File]::ReadAllText($inputFile.Source) -replace '("m_algorithm"\s+"string"\s+)"[^"]+"', '$1""'
                [IO.File]::WriteAllText($destination, $body, $encoding)
            } else {
                Copy-Item -LiteralPath $inputFile.Source -Destination $destination -Force -ErrorAction Stop
            }
        }
        if ($inputFile.Kind -eq 'Image' -and $needsCopy) { $texturesChanged = $true }
        if ($inputFile.CompilerInput -and $needsCopy) { $compile[$inputFile.CompilerInput] = $true }
    }
    if ($remaining.Keys | Where-Object { [IO.Path]::GetExtension($_) -in @('.png', '.tga', '.vtex') }) {
        $texturesChanged = $true
    }

    Write-Host "  Found $($changed.Count) new/modified files. Removed $($remaining.Count) deleted files." -ForegroundColor DarkGray
    foreach ($relative in $changed) { Write-Host "    - $relative" -ForegroundColor DarkGray }
    foreach ($inputFile in $Plan.Inputs) {
        if (-not $inputFile.CompilerInput) { continue }
        $path = Join-Path $Content $inputFile.CompilerInput
        $output = Join-Path $Game $inputFile.Output
        $texture = [IO.Path]::GetExtension($path) -eq '.vtex'
        $refreshTexture = $texture -and $texturesChanged
        if ($inputFile.Kind -eq 'Image' -and ($refreshTexture -or $compile[$inputFile.CompilerInput] -or -not (Test-Path -LiteralPath $path -PathType Leaf))) {
            $body = Get-AutoVtexBody -RelFileName ($inputFile.Relative -replace '\\', '/')
            [IO.File]::WriteAllText($path, $body, $encoding)
            $refreshTexture = $true
        }
        if ($compile[$inputFile.CompilerInput] -or $refreshTexture -or -not (Test-Path -LiteralPath $output -PathType Leaf) -or
            (Get-Item -LiteralPath $output).Length -eq 0) {
            [pscustomobject]@{ Input = $path; Output = $output }
        }
    }
}

function Assert-BuildOutputs {
    param($Plan, [string]$Game)
    foreach ($relative in $Plan.Outputs.Keys) {
        $path = Join-Path $Game $relative
        if (-not (Test-Path -LiteralPath $path -PathType Leaf) -or (Get-Item -LiteralPath $path).Length -eq 0) {
            throw "Missing or empty build output: $path"
        }
    }
}

function Convert-Mp3ToWav {
    param(
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    $ffmpeg = Get-Command -Name 'ffmpeg' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $ffmpeg) {
        throw 'MP3 conversion requires FFmpeg. Install ffmpeg and add its bin directory to PATH, then restart the builder.'
    }
    # Decode into a temporary WAV first; a failed conversion must not replace a
    # previous successful result or leave a partial file in the incremental cache.
    $directory = Split-Path $Destination
    $temporary = Join-Path $directory ('.mp3-convert-' + [guid]::NewGuid().ToString('N') + '.wav')
    Assert-BuildChildPath -Path $temporary -Parent $directory
    try {
        $arguments = @('-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', $Source,
            '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', '-f', 'wav', $temporary)
        $previousPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $output = & $ffmpeg.Source @arguments 2>&1
            $exitCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $previousPreference
        }
        if ($exitCode -ne 0) {
            throw "MP3 conversion failed for '$Source' (FFmpeg exit $exitCode): $($output -join [Environment]::NewLine)"
        }
        if (-not (Test-Path -LiteralPath $temporary -PathType Leaf) -or (Get-Item -LiteralPath $temporary).Length -le 44) {
            throw "FFmpeg did not produce a nonempty WAV for '$Source'."
        }
        Move-Item -LiteralPath $temporary -Destination $Destination -Force -ErrorAction Stop
    } finally {
        if (Test-Path -LiteralPath $temporary) {
            Remove-Item -LiteralPath $temporary -Force -ErrorAction Stop
        }
    }
}

function Get-NextPakName {
    param([string]$TargetDir)
    $occupied = @{}
    foreach ($file in (Get-ChildItem -LiteralPath $TargetDir -Force -ErrorAction Stop)) {
        # Orphaned data shards still occupy a slot; do not overwrite them.
        if ($file.Name -match '^pak(\d{2})_(?:dir|\d{3})\.vpk$') {
            $occupied[[int]$matches[1]] = $true
        }
    }
    for ($number = 1; $number -le 99; $number++) {
        if (-not $occupied.ContainsKey($number)) { return 'pak{0:D2}_dir.vpk' -f $number }
    }
    throw 'All addon slots pak01 through pak99 are occupied. Remove unused addons before building.'
}

function Assert-BuildChildPath {
    param([string]$Path, [string]$Parent)
    $root = [IO.Path]::GetFullPath($Parent).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $target = [IO.Path]::GetFullPath($Path)
    if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Build path escapes its parent: $target"
    }
}

function Get-VpkBundleFiles {
    param([string]$Directory, [string]$Leaf)
    $names = @($Leaf)
    if ($Leaf -match '^(.*)_dir\.vpk$') {
        $pattern = '^' + [regex]::Escape($matches[1]) + '_\d{3}\.vpk$'
        $names += @(Get-ChildItem -LiteralPath $Directory -Force -ErrorAction Stop | Where-Object { $_.Name -match $pattern } |
            Select-Object -ExpandProperty Name)
    }
    foreach ($name in $names) {
        $path = Join-Path $Directory $name
        Assert-BuildChildPath -Path $path -Parent $Directory
        if (Test-Path -LiteralPath $path) {
            $file = Get-Item -LiteralPath $path -Force -ErrorAction Stop
            if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Expected a regular VPK file: $path"
            }
            $file
        }
    }
}

function Get-VpkBundleFingerprint {
    param([object[]]$Files)
    if (-not $Files.Count) { return $null }
    $parts = foreach ($file in ($Files | Sort-Object Name)) {
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
        '{0}:{1}' -f $file.Name.ToLowerInvariant(), $hash
    }
    return ($parts -join ',')
}

function Get-AddonBuildTarget {
    param([string]$Directory, [string]$Mod, [hashtable]$Registry)
    $Directory = [IO.Path]::GetFullPath($Directory).TrimEnd('\', '/')
    $key = "$Directory|$Mod"
    $record = $Registry[$key]
    if ($record.Name -match '^pak(?:0[1-9]|[1-9][0-9])_dir\.vpk$' -and $record.Fingerprint) {
        $path = Join-Path $Directory $record.Name
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $files = @(Get-VpkBundleFiles -Directory $Directory -Leaf $record.Name)
            if ((Get-VpkBundleFingerprint -Files $files) -eq $record.Fingerprint) {
                return [pscustomobject]@{ Key = $key; Path = $path; Fingerprint = $record.Fingerprint }
            }
        }
    }
    # Older entries only stored a name. A matching name cannot establish ownership.
    if ($record -or $Registry[$Mod]) { Write-Warning "The previous addon slot for '$Mod' could not be verified. Choosing a free slot." }
    return [pscustomobject]@{ Key = $key; Path = (Join-Path $Directory (Get-NextPakName $Directory)); Fingerprint = $null }
}

function Write-BuildJson {
    param([string]$Path, [hashtable]$Data)
    $temporary = Join-Path (Split-Path $Path) ('.build-state-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        $Data | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $temporary -Encoding UTF8 -ErrorAction Stop
        if ([IO.File]::Exists($Path)) {
            [IO.File]::Replace($temporary, $Path, [NullString]::Value)
        } else {
            [IO.File]::Move($temporary, $Path)
        }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}

function Move-VpkFile {
    param([string]$Source, [string]$Destination)
    # Exact file-to-file move. An existing destination must fail the replacement.
    [IO.File]::Move($Source, $Destination)
}

function Publish-VpkBundle {
    param([string]$Staging, [string]$Output, $AddonTarget, [hashtable]$Registry, [string]$RegistryPath)
    $parent = Split-Path $Output
    $leaf = Split-Path $Output -Leaf
    Assert-BuildChildPath -Path $Staging -Parent $parent
    Assert-BuildChildPath -Path $Output -Parent $parent
    $primary = Join-Path $Staging $leaf
    if (-not (Test-Path -LiteralPath $primary -PathType Leaf) -or (Get-Item -LiteralPath $primary).Length -eq 0) {
        throw "VPK packer did not produce a nonempty output: $primary"
    }
    $incoming = @(Get-VpkBundleFiles -Directory $Staging -Leaf $leaf)
    if ($incoming | Where-Object { $_.Length -eq 0 }) { throw 'VPK packer produced an empty data archive.' }
    $previous = @(Get-VpkBundleFiles -Directory $parent -Leaf $leaf)
    if ($AddonTarget) {
        if ((Get-VpkBundleFingerprint -Files $previous) -ne $AddonTarget.Fingerprint) {
            throw "Addon slot changed during the build: $Output. Run the build again to select a current slot."
        }
        $fingerprint = Get-VpkBundleFingerprint -Files $incoming
    }
    $backup = Join-Path $Staging 'previous'
    Assert-BuildChildPath -Path $backup -Parent $Staging
    New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
    $saved = New-Object System.Collections.Generic.List[string]
    $installed = New-Object System.Collections.Generic.List[string]
    try {
        foreach ($file in $previous) {
            Move-VpkFile -Source $file.FullName -Destination (Join-Path $backup $file.Name)
            $saved.Add($file.Name)
        }
        # Install the directory index last, after its data archives.
        foreach ($file in ($incoming | Sort-Object { $_.Name -eq $leaf })) {
            Move-VpkFile -Source $file.FullName -Destination (Join-Path $parent $file.Name)
            $installed.Add($file.Name)
        }
        if ($AddonTarget) {
            $Registry[$AddonTarget.Key] = @{ Name = $leaf; Fingerprint = $fingerprint }
            Write-BuildJson -Path $RegistryPath -Data $Registry
        }
    } catch {
        $failure = $_
        try {
            foreach ($name in $installed) {
                Remove-Item -LiteralPath (Join-Path $parent $name) -Force -ErrorAction Stop
            }
            foreach ($name in $saved) {
                Move-VpkFile -Source (Join-Path $backup $name) -Destination (Join-Path $parent $name)
            }
        } catch {
            throw "Replacement and rollback failed. Previous files are preserved in '$backup': $_"
        }
        throw $failure
    }
    # Delete backups only after every replacement succeeded.
    Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction Stop
}
