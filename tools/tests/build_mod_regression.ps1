param([string]$BuilderPath = (Join-Path $PSScriptRoot '../build_mod.ps1'))
$ErrorActionPreference = 'Stop'
$BuilderPath = (Resolve-Path -LiteralPath $BuilderPath).Path
$source = [IO.File]::ReadAllText($BuilderPath)
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($BuilderPath, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
. (Join-Path (Split-Path $BuilderPath) 'build_mod_helpers.ps1')
. (Join-Path (Split-Path $BuilderPath) 'build_model_helpers.ps1')

function Assert-True($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}
foreach ($name in @('Parse-RunFlags', 'Get-AutoVtexBody', 'Invoke-CompileQueue', 'Get-SubstringEditDistance',
        'Resolve-ModSelection', 'Confirm-ModSelection', 'Read-BuildDestination')) {
    $function = $ast.Find({ param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }.GetNewClosure(), $true)
    . ([scriptblock]::Create($function.Extent.Text))
}

$v2 = 'Match-History-Cards-Redesign_V2'
$v1 = 'Match-History-Cards-Redesign'
$mods = @('Active-Stats', $v1, $v2, 'Parry-Cooldown', 'Mid-Boss-Camera')
foreach ($selection in @('3', 'MATCH-HISTORY-CARDS-REDESIGN_V2', 'match history cards redesign v2',
        'redesign v2', 'match cards v2', 'match histroy cards v2', 'match histroy cardz v2')) {
    $resolved = @(Resolve-ModSelection -Selection $selection -Names $mods)
    Assert-True ($resolved.Count -eq 1 -and $resolved[0] -ceq $v2) "V2 selection failed for '$selection'"
}
Assert-True ((Resolve-ModSelection -Selection 'match history cards redesign' -Names $mods) -eq $v1) 'Exact name did not win over a longer version'
Assert-True ((Resolve-ModSelection -Selection 'Parry-Coldown' -Names $mods) -eq 'Parry-Cooldown') 'Missing letter was not corrected'
Assert-True ((Resolve-ModSelection -Selection 'active stats' -Names @('Active-Stats')) -eq 'Active-Stats') 'Single mod could not be selected'
foreach ($selection in @('match history', 'match histroy')) {
    $resolved = @(Resolve-ModSelection -Selection $selection -Names $mods)
    Assert-True ($resolved.Count -eq 2 -and $resolved -contains $v1 -and $resolved -contains $v2) "Ambiguous selection chose a mod for '$selection'"
}
foreach ($selection in @('', '99', 'xyzxyz', 'match cards v3')) {
    Assert-True (@(Resolve-ModSelection -Selection $selection -Names $mods).Count -eq 0) "Unexpected selection for '$selection'"
}
$parsed = Parse-RunFlags 'match histroy v2 -f'
Assert-True ($parsed.Force -and (Resolve-ModSelection -Selection $parsed.Command -Names $mods) -eq $v2) 'Fuzzy selection lost the force flag'

& {
    $replies = [System.Collections.Generic.Queue[string]]::new()
    foreach ($reply in @('n', '', 'y', 'YES')) { $replies.Enqueue($reply) }
    function Read-Host { $replies.Dequeue() }
    Assert-True (Confirm-ModSelection -Selection '3' -ResolvedName $v2) 'Numeric selection should not prompt'
    Assert-True ($replies.Count -eq 4) 'Numeric selection consumed confirmation reply'
    Assert-True (-not (Confirm-ModSelection -Selection "3'" -ResolvedName $v2)) 'Typo selection was not cancelled on n'
    Assert-True (-not (Confirm-ModSelection -Selection 'lash' -ResolvedName $v2)) 'Empty reply did not cancel text selection'
    Assert-True (Confirm-ModSelection -Selection 'lash' -ResolvedName $v2) 'y did not confirm text selection'
    Assert-True (Confirm-ModSelection -Selection 'lash' -ResolvedName $v2) 'YES did not confirm text selection'
}

& {
    $ScriptDir = Split-Path $BuilderPath
    $AddonsDir = 'test addons'
    $replies = [System.Collections.Generic.Queue[string]]::new()
    foreach ($reply in @('invalid', '3', '1 -f', '2')) { $replies.Enqueue($reply) }
    function Read-Host { $replies.Dequeue() }
    $destination = Read-BuildDestination -ModName $v2
    Assert-True ($destination.Command -eq '3') 'Cancel did not return to the mod picker'
    $destination = Read-BuildDestination -ModName $v2
    Assert-True ($destination.Command -eq '1' -and $destination.Force) 'Local selection lost the force flag'
    $destination = Read-BuildDestination -ModName $v2
    Assert-True ($destination.Command -eq '2' -and -not $destination.Force) 'Game selection picked up a prior force flag'
}
foreach ($flag in @('-Force', '--force', '-f', '--f', 'f')) {
    $result = Parse-RunFlags "2 $flag"
    Assert-True ($result.Force -and $result.Command -eq '2') "Menu flag failed: $flag"
}
$prefix = $source.Substring(0, $source.IndexOf('if (-not $Batch)'))
$argumentParser = [scriptblock]::Create($prefix + "`n[pscustomobject]@{ Force = `$Force; Name = `$ModFolderName }")
$result = & $argumentParser 'Sample' '--force'
Assert-True ($result.Force -and $result.Name -eq 'Sample') 'Launch force flag failed'
$result = & $argumentParser '--force'
Assert-True ($result.Force -and -not $result.Name) 'Standalone launch force flag failed'
$rejected = $false
try { & $argumentParser 'Sample' '--unknown' } catch { $rejected = $true }
Assert-True $rejected 'Unknown argument accepted'
Assert-True ((Get-AutoVtexBody 'panorama/images/example.png').Contains('panorama/images/example.png')) 'Texture descriptor missing input'
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('compiler-state-' + [guid]::NewGuid().ToString('N') + '.json')
try {
    Write-BuildJson -Path $temporary -Data @{ Cards = 'pak02_dir.vpk' }
    $state = Read-BuildMap -Path $temporary
    $key = 'D:\Example\addons|Cards'
    $state[$key] = @{ Name = 'pak03_dir.vpk'; Fingerprint = 'test fingerprint' }
    Write-BuildJson -Path $temporary -Data $state
    $loaded = Read-BuildMap -Path $temporary
    Assert-True ($loaded[$key].Fingerprint -eq 'test fingerprint' -and $loaded.Cards -eq 'pak02_dir.vpk') 'Saved addon record did not round-trip'
} finally {
    Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
}

& {
    $fixture = Join-Path ([IO.Path]::GetTempPath()) ('model-regression-' + [guid]::NewGuid().ToString('N'))
    $model = Join-Path $fixture 'mod'
    $content = Join-Path $fixture 'content'
    $game = Join-Path $fixture 'game'
    $sdk13 = Join-Path $fixture 'Reduced_CSDK_13'
    $sdk12 = Join-Path $fixture 'Reduced_CSDK_12'
    $uiConfig = Join-Path $fixture 'config.json'
    function Write-ModelFixture($Path) {
        [IO.Directory]::CreateDirectory((Split-Path -LiteralPath $Path)) | Out-Null
        [IO.File]::WriteAllText($Path, 'fixture')
    }
    try {
        $compiler = Join-Path $sdk13 'game/bin/win64/resourcecompiler.exe'
        $packer = Join-Path $sdk12 'game/bin/win64/CSDKCfgVPK.exe'
        Write-ModelFixture $compiler
        Write-ModelFixture (Join-Path $sdk13 'game/citadel/gameinfo.gi')
        Write-ModelFixture $packer
        Write-BuildJson -Path $uiConfig -Data @{ CsdkPath = $fixture }
        $tools = Resolve-ModelBuildTools -CsdkPath $fixture -UiConfigPath $uiConfig
        Assert-True ($tools.Compiler -eq $compiler -and $tools.Packer -eq $packer) 'Model tool selection did not use the CSDK 13 compiler and the existing packer'

        foreach ($relative in @('models/hero.vmdl', 'models/hero.dmx', 'materials/hero.vmat', 'materials/hero.png')) {
            Write-ModelFixture (Join-Path $model $relative)
        }
        Write-ModelFixture (Join-Path $game 'materials/stale.vtex_c')
        $compiled = [Collections.Generic.List[string]]::new()
        function Invoke-NativeCommand($FilePath, $Arguments) {
            Assert-True ($FilePath -eq $compiler) 'Model compile used the wrong executable'
            Assert-True (Test-Path -LiteralPath (Join-Path $content 'models/hero.dmx')) 'Raw DMX was not staged'
            Assert-True (Test-Path -LiteralPath (Join-Path $content 'materials/hero.png')) 'Raw texture was not staged'
            $relative = $Arguments[1].Substring($content.Length + 1)
            $compiled.Add((Split-Path -Leaf $relative))
            Write-ModelFixture (Join-Path $game ($relative + '_c'))
            Write-ModelFixture (Join-Path $game 'materials/compiler_generated.vtex_c')
            [pscustomobject]@{ ExitCode = 0; Output = @() }
        }
        Invoke-ModelCompile -Source $model -Content $content -Game $game -Compiler $tools.Compiler -WorkingDirectory (Join-Path $sdk13 'game')
        Assert-True (($compiled -join ',') -eq 'hero.vmat,hero.vmdl') 'Model resources were compiled in the wrong order'
        Assert-True (Test-Path -LiteralPath (Join-Path $game 'materials/compiler_generated.vtex_c')) 'Generated texture was discarded'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $game 'materials/stale.vtex_c'))) 'Stale texture survived a model rebuild'
    } finally {
        Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# Filesystem operations below are in-memory mocks: no VPKs are created or changed.
$root = Join-Path ([IO.Path]::GetTempPath()) 'compiler-regression'
$stage = Join-Path $root '.build-test'
function Reset-Files {
    $script:files = @{}
    $script:failMove = ''
    $script:failRollback = $false
    $script:failRegistry = $false
    $script:savedRegistry = $null
    $script:moves = New-Object System.Collections.Generic.List[string]
}
function Add-File($Directory, $Name, $Length) {
    $script:files[(Join-Path $Directory $Name)] = $Length
}
function Test-Path {
    param($LiteralPath, $PathType)
    return $script:files.ContainsKey($LiteralPath)
}
function Get-Item {
    param($LiteralPath)
    if (-not $script:files.ContainsKey($LiteralPath)) { throw 'Missing mock file' }
    [pscustomobject]@{ FullName = $LiteralPath; Name = (Split-Path $LiteralPath -Leaf); Extension = [IO.Path]::GetExtension($LiteralPath); Length = $script:files[$LiteralPath] }
}
function Get-ChildItem {
    param($LiteralPath, [switch]$Force, $ErrorAction)
    foreach ($path in @($script:files.Keys)) {
        if ((Split-Path $path) -eq $LiteralPath) { Get-Item -LiteralPath $path }
    }
}
function New-Item { param($ItemType, $Path, $ErrorAction) }
function Get-FileHash {
    param($LiteralPath, $Algorithm, $ErrorAction)
    [pscustomobject]@{ Hash = [string]$script:files[$LiteralPath] }
}
function Write-BuildJson {
    param($Path, $Data)
    if ($script:failRegistry) { throw 'Mock registry failure' }
    $script:savedRegistry = $Data.Clone()
}
function Move-VpkFile {
    param($Source, $Destination)
    if ($Source -eq $script:failMove) {
        $script:failMove = ''
        throw 'Mock move failure'
    }
    if ($script:failRollback -and (Split-Path $Source -Leaf) -eq 'pak01_dir.vpk' -and $Source.Contains('previous')) {
        throw 'Mock rollback failure'
    }
    if (-not $script:files.ContainsKey($Source)) { throw 'Moving nonexistent mock file' }
    if ($script:files.ContainsKey($Destination)) { throw 'Destination exists' }
    $script:files[$Destination] = $script:files[$Source]
    $script:files.Remove($Source)
    $script:moves.Add($Destination)
}
function Remove-Item {
    param($LiteralPath, [switch]$Recurse, [switch]$Force, $ErrorAction)
    foreach ($path in @($script:files.Keys)) {
        if ($path -eq $LiteralPath -or ($Recurse -and $path.StartsWith($LiteralPath + [IO.Path]::DirectorySeparatorChar))) {
            $script:files.Remove($path)
        }
    }
}

Reset-Files
Add-File $root 'pak01_dir.vpk' 100
Add-File $root 'pak01_000.vpk' 200
Add-File $root 'pak01_001.vpk' 300
Add-File $root 'pak02_dir.vpk' 400
Add-File $stage 'pak01_dir.vpk' 500
Add-File $stage 'pak01_000.vpk' 600
Publish-VpkBundle -Staging $stage -Output (Join-Path $root 'pak01_dir.vpk')
Assert-True ($script:files[(Join-Path $root 'pak01_dir.vpk')] -eq 500) 'New index not installed'
Assert-True (-not $script:files.ContainsKey((Join-Path $root 'pak01_001.vpk'))) 'Stale shard kept'
Assert-True ($script:files[(Join-Path $root 'pak02_dir.vpk')] -eq 400) 'Unrelated mod changed'
Assert-True ($script:moves[$script:moves.Count - 1] -eq (Join-Path $root 'pak01_dir.vpk')) 'Index not installed last'

Reset-Files
Add-File $root 'pak01_dir.vpk' 100
Add-File $root 'pak01_000.vpk' 200
Add-File $stage 'pak01_dir.vpk' 500
Add-File $stage 'pak01_000.vpk' 600
$script:failMove = Join-Path $stage 'pak01_dir.vpk'
$rejected = $false
try { Publish-VpkBundle -Staging $stage -Output (Join-Path $root 'pak01_dir.vpk') } catch { $rejected = $true }
Assert-True $rejected 'Move failure not reported'
Assert-True ($script:files[(Join-Path $root 'pak01_dir.vpk')] -eq 100) 'Old index not restored'
Assert-True ($script:files[(Join-Path $root 'pak01_000.vpk')] -eq 200) 'Old shard not restored'

Reset-Files
Add-File $root 'pak01_dir.vpk' 100
Add-File $stage 'pak01_dir.vpk' 0
$rejected = $false
try { Publish-VpkBundle -Staging $stage -Output (Join-Path $root 'pak01_dir.vpk') } catch { $rejected = $true }
Assert-True ($rejected -and $script:files[(Join-Path $root 'pak01_dir.vpk')] -eq 100 -and $script:moves.Count -eq 0) 'Invalid output touched old build'

Reset-Files
Add-File $root 'pak01_dir.vpk' 100
Add-File $stage 'pak01_dir.vpk' 500
$script:failMove = Join-Path $stage 'pak01_dir.vpk'
$script:failRollback = $true
$message = ''
try { Publish-VpkBundle -Staging $stage -Output (Join-Path $root 'pak01_dir.vpk') } catch { $message = $_.ToString() }
Assert-True ($message.Contains('rollback failed') -and $script:files[(Join-Path $stage 'previous/pak01_dir.vpk')] -eq 100) 'Failed rollback lost backup'
$rejected = $false
try { Assert-BuildChildPath -Path (Join-Path $root '../outside') -Parent $root } catch { $rejected = $true }
Assert-True $rejected 'Escaping path accepted'
Reset-Files
Assert-True ((Get-NextPakName $root) -eq 'pak01_dir.vpk') 'Empty addons did not start at pak01'
Add-File $root 'pak99_dir.vpk' 100
Add-File $root 'pak101_dir.vpk' 100
Assert-True ((Get-NextPakName $root) -eq 'pak01_dir.vpk') 'High addon numbers forced allocation past 99'
Add-File $root 'pak01_dir.vpk' 100
Add-File $root 'pak03_dir.vpk' 100
Assert-True ((Get-NextPakName $root) -eq 'pak02_dir.vpk') 'Gap not reused'
Add-File $root 'pak02_000.vpk' 100
Assert-True ((Get-NextPakName $root) -eq 'pak04_dir.vpk') 'Orphan shard overwritten'
for ($number = 1; $number -le 99; $number++) { Add-File $root ('pak{0:D2}_dir.vpk' -f $number) 100 }
$rejected = $false
try { Get-NextPakName $root } catch { $rejected = $_.ToString().Contains('All addon slots') }
Assert-True $rejected 'Full addon directory allocated pak100'

# Legacy aliases can point to another mod's bundle. First install uses a free slot.
Reset-Files
Add-File $root 'pak01_dir.vpk' 100
Add-File $root 'pak02_dir.vpk' 200
$registry = @{ Cards = 'pak02_dir.vpk' }
$target = Get-AddonBuildTarget -Directory $root -Mod 'Cards' -Registry $registry
Assert-True ((Split-Path $target.Path -Leaf) -eq 'pak03_dir.vpk') 'Legacy entry selected an occupied slot'
Assert-True (-not $registry.ContainsKey($target.Key)) 'Slot reserved before successful install'

Add-File $stage 'pak03_dir.vpk' 500
Add-File $stage 'pak03_000.vpk' 600
Add-File $root 'pak03_000.vpk' 700
$rejected = $false
try {
    Publish-VpkBundle -Staging $stage -Output $target.Path -AddonTarget $target -Registry $registry
} catch { $rejected = $_.ToString().Contains('slot changed') }
Assert-True ($rejected -and $script:moves.Count -eq 0 -and -not $script:savedRegistry) 'Race overwrote a new shard or saved a reservation'
$script:files.Remove((Join-Path $root 'pak03_000.vpk'))

Publish-VpkBundle -Staging $stage -Output $target.Path -AddonTarget $target -Registry $registry
$target = Get-AddonBuildTarget -Directory $root -Mod 'Cards' -Registry $script:savedRegistry
Assert-True ((Split-Path $target.Path -Leaf) -eq 'pak03_dir.vpk' -and $target.Fingerprint) 'Own bundle was not reused'
Assert-True ($script:files[(Join-Path $root 'pak02_dir.vpk')] -eq 200) 'Other mod overwritten'

Add-File $stage 'pak03_dir.vpk' 800
$script:failRegistry = $true
$rejected = $false
try {
    Publish-VpkBundle -Staging $stage -Output $target.Path -AddonTarget $target -Registry $registry
} catch { $rejected = $_.ToString().Contains('Mock registry failure') }
Assert-True ($rejected -and $script:files[$target.Path] -eq 500 -and
    $script:files[(Join-Path $root 'pak03_000.vpk')] -eq 600) 'Registry write failure did not restore the previous bundle'

Add-File $root 'pak03_000.vpk' 900
$target = Get-AddonBuildTarget -Directory $root -Mod 'Cards' -Registry $script:savedRegistry
Assert-True ((Split-Path $target.Path -Leaf) -eq 'pak04_dir.vpk') 'Changed shard was treated as owned'

'PASS: mod selection, model staging, VPK replacement/rollback and addon ownership (no native compiler or VPK filesystem writes)'
