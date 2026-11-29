param([string]$BuilderPath = (Join-Path $PSScriptRoot '../build_mod.ps1'))
$ErrorActionPreference = 'Stop'
$source = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $BuilderPath).Path)
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
. (Join-Path (Split-Path $BuilderPath) 'build_mod_helpers.ps1')
$decoder = ${function:Convert-Mp3ToWav}
foreach ($name in @('Get-AutoVtexBody', 'Invoke-CompileQueue')) {
    $definition = $ast.Find({ param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }.GetNewClosure(), $true)
    . ([scriptblock]::Create($definition.Extent.Text))
}
function Assert-True($Condition, $Message) { if (-not $Condition) { throw $Message } }

# Exercise the real decoder's error handling with an in-memory fake FFmpeg.
& {
    $script:decodeFiles = @{}
    $script:decodeExit = 0
    $script:decodeLength = 100
    $script:ffmpegMissing = $false
    $script:decodeArguments = @()
    function Get-Command {
        if (-not $script:ffmpegMissing) { [pscustomobject]@{ Source = 'Invoke-TestFfmpeg' } }
    }
    function Invoke-TestFfmpeg {
        $script:decodeArguments = $args
        $script:decodeFiles[$args[-1]] = $script:decodeLength
        $global:LASTEXITCODE = $script:decodeExit
    }
    function Test-Path { param($LiteralPath, $PathType) $script:decodeFiles.ContainsKey($LiteralPath) }
    function Get-Item { param($LiteralPath) [pscustomobject]@{ Length = $script:decodeFiles[$LiteralPath] } }
    function Move-Item {
        param($LiteralPath, $Destination, [switch]$Force, $ErrorAction)
        $script:decodeFiles[$Destination] = $script:decodeFiles[$LiteralPath]
        $script:decodeFiles.Remove($LiteralPath)
    }
    function Remove-Item {
        param($LiteralPath, [switch]$Force, $ErrorAction)
        $script:decodeFiles.Remove($LiteralPath)
    }
    $destination = Join-Path ([IO.Path]::GetTempPath()) 'sound output.wav'
    & $decoder -Source 'source with spaces.mp3' -Destination $destination
    Assert-True ($script:decodeFiles[$destination] -eq 100 -and $script:decodeFiles.Count -eq 1) 'Decoded WAV not installed or temporary file leaked'
    Assert-True ($script:decodeArguments -contains 'pcm_s16le' -and $script:decodeArguments -contains 'source with spaces.mp3') 'PCM format or source argument lost'
    Assert-True (-not ($script:decodeArguments -contains '-ar') -and -not ($script:decodeArguments -contains '-ac')) 'Sample rate or channel count changed'
    foreach ($mode in @('failure', 'empty', 'missing')) {
        $script:decodeExit = if ($mode -eq 'failure') { 1 } else { 0 }
        $script:decodeLength = if ($mode -eq 'empty') { 44 } else { 200 }
        $script:ffmpegMissing = $mode -eq 'missing'
        $message = ''
        try { & $decoder -Source 'bad.mp3' -Destination $destination } catch { $message = $_.ToString() }
        Assert-True ($message.Length -gt 0 -and $script:decodeFiles[$destination] -eq 100 -and $script:decodeFiles.Count -eq 1) "Decoder $mode damaged the previous WAV or leaked a temporary file"
        if ($mode -eq 'missing') { Assert-True ($message.Contains('FFmpeg') -and $message.Contains('PATH')) 'Missing FFmpeg error lacks installation guidance' }
    }
}

# Ordinary fixture files exercise the production planner and staging. Native
# commands are stubbed, and the tests never create or change VPK files.
$root = Join-Path ([IO.Path]::GetTempPath()) ('build-staging-' + [guid]::NewGuid().ToString('N'))
$sourceRoot = Join-Path $root 'source [copy]'
$content = Join-Path $root 'content'
$game = Join-Path $root 'game'
function Write-Fixture($Directory, $Relative, $Text) {
    $path = Join-Path $Directory $Relative
    [IO.Directory]::CreateDirectory((Split-Path $path)) | Out-Null
    [IO.File]::WriteAllText($path, $Text)
}
$script:conversions = 0
$script:conversionFailure = $false
function Convert-Mp3ToWav {
    param($Source, $Destination)
    if ($script:conversionFailure) { throw 'Mock MP3 conversion failure' }
    $script:conversions++
    [IO.File]::WriteAllText($Destination, 'decoded ' + [IO.File]::ReadAllText($Source))
}
function Get-InputHashes($Plan) {
    $hashes = @{}
    foreach ($file in $Plan.Inputs) { $hashes[$file.Relative] = $file.Hash }
    return $hashes
}
function Stage-Build($Previous) {
    $script:plan = Get-BuildPlan -Source $sourceRoot
    @(Update-BuildStaging -Plan $plan -Previous $Previous -Content $content -Game $game)
}
function Has-Input($Queue, $Relative) {
    return $Queue.Input -contains (Join-Path $content $Relative)
}

try {
    $mp3 = 'sounds/mods/alert.MP3'
    $wav = 'sounds/mods/alert.wav'
    $sound = 'sounds/mods/alert.vsnd_c'
    $font = 'panorama/fonts/radiancecards-bold.otf'
    $ttf = 'panorama/fonts/old.ttf'
    $image = 'panorama/images/hero.png'
    $vtex = 'panorama/images/hero.vtex'
    $texture = 'panorama/images/hero.vtex_c'
    $custom = 'panorama/images/custom.vtex'
    Write-Fixture $sourceRoot $mp3 'mp3 a'
    Write-Fixture $sourceRoot 'soundevents/custom.vsndevts' 'events'
    Write-Fixture $sourceRoot $font 'otf font'
    Write-Fixture $sourceRoot $ttf 'ttf font'
    Write-Fixture $sourceRoot $image 'image'
    Write-Fixture $sourceRoot $custom '"m_algorithm" "string" "LegacyProcessor"'
    Write-Fixture $sourceRoot 'panorama/.hidden/dev.js' 'never compile'
    Write-Fixture $sourceRoot 'node_modules/example/index.js' 'never compile'
    Write-Fixture $sourceRoot 'panorama/bridge.html' 'never stage'
    $queue = @(Stage-Build @{})
    Assert-True ($queue.Count -eq 4 -and (Has-Input $queue $wav) -and (Has-Input $queue $vtex) -and (Has-Input $queue $custom)) 'Unexpected compile inputs'
    Assert-True (([IO.File]::ReadAllText((Join-Path $game $font))) -eq 'otf font') 'OTF was excluded or sent to the compiler'
    Assert-True (([IO.File]::ReadAllText((Join-Path $game $ttf))) -eq 'ttf font') 'TTF was excluded or sent to the compiler'
    Assert-True (([IO.File]::ReadAllText((Join-Path $content $wav))) -eq 'decoded mp3 a') 'MP3 did not stage a WAV'
    Assert-True (([IO.File]::ReadAllText((Join-Path $content $vtex))).Contains('panorama/images/hero.png')) 'Image descriptor points at the wrong source'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $content $mp3))) 'Raw MP3 copied into content staging'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $game 'panorama/bridge.html'))) 'Unsupported raw data was staged'
    foreach ($entry in $queue) { Write-Fixture (Split-Path $entry.Output) (Split-Path $entry.Output -Leaf) 'compiled mock' }
    Assert-BuildOutputs -Plan $plan -Game $game
    $hashes = Get-InputHashes $plan

    $queue = @(Stage-Build $hashes)
    Assert-True ($queue.Count -eq 0 -and $script:conversions -eq 1) 'Unchanged resources rebuilt'

    Write-Fixture $sourceRoot $font 'updated otf'
    Remove-Item -LiteralPath (Join-Path $sourceRoot $ttf)
    Remove-Item -LiteralPath (Join-Path $content $image)
    $queue = @(Stage-Build $hashes)
    Assert-True ($queue.Count -eq 2 -and (Has-Input $queue $custom) -and (Has-Input $queue $vtex)) 'Restored image did not requeue both descriptors'
    Assert-True (([IO.File]::ReadAllText((Join-Path $game $font))) -eq 'updated otf') 'Changed font not staged'
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $game $ttf))) 'Deleted font remained in game staging'
    $hashes = Get-InputHashes $plan

    Write-Fixture $sourceRoot $vtex 'custom descriptor'
    $queue = @(Stage-Build $hashes)
    Assert-True ((Has-Input $queue $vtex) -and ([IO.File]::ReadAllText((Join-Path $content $vtex))) -eq 'custom descriptor') 'Custom descriptor did not replace generated descriptor'
    Remove-Item -LiteralPath (Join-Path $sourceRoot $vtex)
    $queue = @(Stage-Build (Get-InputHashes $plan))
    Assert-True ((Has-Input $queue $vtex) -and ([IO.File]::ReadAllText((Join-Path $content $vtex))).Contains('panorama/images/hero.png')) 'Deleted custom descriptor did not restore generated descriptor'

    Remove-Item -LiteralPath (Join-Path $sourceRoot $image)
    Write-Fixture $sourceRoot $texture 'precompiled replacement'
    $queue = @(Stage-Build $hashes)
    Assert-True ((Has-Input $queue $custom) -and -not (Has-Input $queue $vtex) -and
        ([IO.File]::ReadAllText((Join-Path $game $texture))) -eq 'precompiled replacement') 'Image removal deleted replacement output or skipped other descriptors'

    $script:conversionFailure = $true
    Write-Fixture $sourceRoot $mp3 'mp3 b'
    $rejected = $false
    try { Stage-Build $hashes } catch { $rejected = $_.ToString().Contains('Mock MP3 conversion failure') }
    Assert-True ($rejected -and ([IO.File]::ReadAllText((Join-Path $content $wav))) -eq 'decoded mp3 a') 'Conversion failure was ignored or damaged WAV'
    $script:conversionFailure = $false
    $queue = @(Stage-Build $hashes)
    Assert-True ((Has-Input $queue $wav) -and ([IO.File]::ReadAllText((Join-Path $content $wav))) -eq 'decoded mp3 b') 'Changed MP3 did not reconvert'
    $hashes = Get-InputHashes $plan

    Write-Fixture $sourceRoot $wav 'source WAV'
    $rejected = $false
    try { Stage-Build $hashes } catch { $rejected = $_.ToString().Contains('Conflicting sound inputs') }
    Assert-True ($rejected -and ([IO.File]::ReadAllText((Join-Path $sourceRoot $wav))) -eq 'source WAV') 'MP3/WAV conflict not caught before staging'

    Remove-Item -LiteralPath (Join-Path $sourceRoot $mp3)
    $queue = @(Stage-Build $hashes)
    Assert-True ((Has-Input $queue $wav) -and ([IO.File]::ReadAllText((Join-Path $content $wav))) -eq 'source WAV') 'MP3 to WAV switch did not stage its new owner'
    Remove-Item -LiteralPath (Join-Path $sourceRoot $wav)
    $queue = @(Stage-Build (Get-InputHashes $plan))
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $content $wav)) -and -not (Test-Path -LiteralPath (Join-Path $game $sound))) 'Deleted audio left stale staging'

    $script:exitCode = 1
    function Invoke-NativeCommand {
        param($FilePath, $Arguments)
        Assert-True ($Arguments.Count -eq 3 -and $Arguments[0] -eq '-i' -and $Arguments[1] -eq $queued.Input -and $Arguments[2] -eq '-nop4') 'Compiler input was not passed as one literal argument'
        [pscustomobject]@{ ExitCode = $script:exitCode; Output = @('mock compiler diagnostic') }
    }
    $output = Join-Path $game 'panorama/images/custom.vtex_c'
    $queued = [pscustomobject]@{ Input = (Join-Path $content $custom); Output = $output }
    $rejected = $false
    try { Invoke-CompileQueue -Compiler 'never executed' -Queue @($queued) } catch {
        $rejected = $_.ToString().Contains('mock compiler diagnostic')
    }
    Assert-True $rejected 'Compiler failure was reported as success'
    $script:exitCode = 0
    Invoke-CompileQueue -Compiler 'never executed' -Queue @($queued)
    $rejected = $false
    try { Assert-BuildOutputs -Plan $plan -Game $game } catch { $rejected = $_.ToString().Contains('custom.vtex_c') }
    Assert-True $rejected 'Successful exit without an output accepted an old compiled artifact'
} finally {
    Assert-BuildChildPath -Path $root -Parent ([IO.Path]::GetTempPath())
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}

$cards = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../Match-History-Cards-Redesign_V2')).Path
$fontPath = Join-Path 'panorama' 'fonts/radiancecards-bold.otf'
$cardsPlan = Get-BuildPlan -Source $cards
$cardFont = $cardsPlan.Inputs | Where-Object { $_.Relative -eq $fontPath }
Assert-True ($cardFont.Kind -eq 'Raw' -and -not $cardFont.CompilerInput -and $cardsPlan.Outputs.ContainsKey($fontPath)) 'The real V2 font is missing from the pack input plan'

# UI-Mods also compiles releases through a separate loop. Exercise just its
# conversion block with the same mock files, without staging or compiling mods.
$ciPath = Join-Path (Split-Path $BuilderPath) 'build_ci_release.ps1'
if ([IO.File]::Exists($ciPath)) {
    $ciSource = [IO.File]::ReadAllText($ciPath)
    $ciAst = [Management.Automation.Language.Parser]::ParseInput($ciSource, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw ($errors | Out-String) }
    $ciLoop = $ciAst.Find({ param($node)
        $node -is [Management.Automation.Language.ForEachStatementAst] -and $node.Variable.VariablePath.UserPath -eq 'Mp3'
    }, $true)
    Assert-True ($null -ne $ciLoop) 'Release builder does not convert MP3 inputs'
    $ciConversion = [scriptblock]::Create($ciLoop.Extent.Text)
    $root = Join-Path ([IO.Path]::GetTempPath()) ('release-audio-' + [guid]::NewGuid().ToString('N'))
    $Content = Join-Path $root 'content'
    $ciMp3 = Join-Path $Content 'sounds/mods/release.mp3'
    $ciWav = Join-Path $Content 'sounds/mods/release.wav'
    try {
        Write-Fixture $Content 'sounds/mods/release.mp3' 'release mp3'
        . $ciConversion
        Assert-True (([IO.File]::ReadAllText($ciWav)) -eq 'decoded release mp3') 'Release MP3 did not produce a WAV'
        $rejected = $false
        try { . $ciConversion } catch { $rejected = $_.ToString().Contains('Conflicting sound inputs') }
        Assert-True ($rejected -and ([IO.File]::ReadAllText($ciWav)) -eq 'decoded release mp3') 'Release builder overwrote a conflicting WAV'
    } finally {
        Assert-BuildChildPath -Path $root -Parent ([IO.Path]::GetTempPath())
        if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
    }

}
'PASS: font and audio staging, stale outputs, texture transitions and compiler failure (no native compiler or VPK writes)'
