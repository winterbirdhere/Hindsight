param(
    [string]$DotnetPath,
    [switch]$SkipTests,
    [switch]$ManagedOnly
)
$ErrorActionPreference = 'Stop'
$performanceRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$performanceProject = Join-Path $performanceRoot 'engine\RewindPerformance\RewindPerformance.csproj'
$performanceTests = Join-Path $performanceRoot 'engine\RewindPerformance.Tests\RewindPerformance.Tests.csproj'
$performanceStage = [System.IO.Path]::GetFullPath((Join-Path $performanceRoot 'tmp\performance-engine-publish'))
$performanceOutput = [System.IO.Path]::GetFullPath((Join-Path $performanceRoot 'resources\performance-engine'))

if (-not $DotnetPath) {
    $performanceCandidates = @(
        (Join-Path $env:LOCALAPPDATA 'Microsoft\dotnet\dotnet.exe'),
        (Get-Command dotnet -ErrorAction SilentlyContinue).Source
    )
    foreach ($performanceCandidate in $performanceCandidates) {
        if ($performanceCandidate -and (Test-Path -LiteralPath $performanceCandidate)) {
            $performanceSdks = & $performanceCandidate --list-sdks
            if ($performanceSdks -match '^8\.') { $DotnetPath = $performanceCandidate; break }
        }
    }
}
if (-not $DotnetPath) { throw 'A .NET 8 SDK is required. Pass -DotnetPath with its dotnet.exe path.' }
$env:DOTNET_ROOT = Split-Path -Parent $DotnetPath
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_NOLOGO = '1'

function Assert-PerformanceOutputPath([string]$Target) {
    if (-not $Target.StartsWith($performanceRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Build output is outside the workspace: $Target"
    }
    $performanceAncestor = $Target
    while ($performanceAncestor -and $performanceAncestor.Length -ge $performanceRoot.Length) {
        $performanceItem = Get-Item -LiteralPath $performanceAncestor -Force -ErrorAction SilentlyContinue
        if ($performanceItem -and ($performanceItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            throw "Build output traverses a reparse point: $performanceAncestor"
        }
        $performanceAncestor = Split-Path -Parent $performanceAncestor
    }
    if (Test-Path -LiteralPath $Target) {
        $performanceDirectories = [System.Collections.Generic.Stack[string]]::new()
        $performanceDirectories.Push($Target)
        while ($performanceDirectories.Count -gt 0) {
            foreach ($performanceChild in Get-ChildItem -LiteralPath $performanceDirectories.Pop() -Force) {
                if ($performanceChild.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
                    throw "Build output contains a reparse point: $($performanceChild.FullName)"
                }
                if ($performanceChild.PSIsContainer) { $performanceDirectories.Push($performanceChild.FullName) }
            }
        }
    }
}

$performanceFeed = Join-Path $performanceRoot 'tmp\performance-nuget'
$performancePackages = Join-Path $performanceRoot 'tmp\performance-nuget-packages'
$performanceUserProfile = [Environment]::GetFolderPath('UserProfile')
if ([string]::IsNullOrWhiteSpace($performanceUserProfile)) {
    $performanceUserProfile = $env:USERPROFILE
    if ([string]::IsNullOrWhiteSpace($performanceUserProfile) -or
        $performanceUserProfile -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)' -or
        -not (Test-Path -LiteralPath $performanceUserProfile -PathType Container)) {
        throw 'Cannot locate the user profile for the read-only NuGet fallback cache.'
    }
    $performanceUserProfile = [System.IO.Path]::GetFullPath($performanceUserProfile)
}
$performanceFallback = Join-Path $performanceUserProfile '.nuget\packages'
& node (Join-Path $PSScriptRoot 'fetch-runtime-packages.mjs') $performanceFeed (Join-Path $performanceRoot 'engine\RewindPerformance\packages.lock.json')
if ($LASTEXITCODE -ne 0) { throw 'Runtime package preparation failed.' }
$performanceTargets = Join-Path $PSScriptRoot 'managed-publish.targets'
$performanceRuntime = ([xml](Get-Content -LiteralPath $performanceProject -Raw)).Project.PropertyGroup.RuntimeFrameworkVersion
$performanceRestoreArgs = @(
    '-r', 'win-x64', '--source', $performanceFeed, '--packages', $performancePackages,
    "-p:RestoreFallbackFolders=$performanceFallback",
    "-p:RuntimeFrameworkVersion=$performanceRuntime", "-p:DirectoryBuildTargetsPath=$performanceTargets",
    '--disable-build-servers', '-p:NuGetAudit=false'
)
$performanceBuildArgs = @(
    '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
    "-p:RuntimeFrameworkVersion=$performanceRuntime", "-p:DirectoryBuildTargetsPath=$performanceTargets",
    "-p:PathMap=$performanceRoot=/_/hindsight", '-p:Deterministic=true',
    '-p:DebugType=none', '-p:DebugSymbols=false', '-p:SentryDisableSourceGenerator=true',
    '-p:SentryUploadSources=false', '-p:SentryUploadSymbols=false', '-p:SentryCreateRelease=false',
    '-p:SentrySetCommits=false', '-p:EnableSourceControlManagerQueries=false',
    '-p:IncludeSourceRevisionInInformationalVersion=false', '-p:GenerateRepositoryUrlAttribute=false',
    '-p:UseSharedCompilation=false', '-p:PublishTrimmed=false', '-p:PublishSingleFile=false', '-p:NuGetAudit=false',
    '--disable-build-servers', '-maxcpucount:1', '-nodeReuse:false'
)
& $DotnetPath restore $performanceProject --locked-mode @performanceRestoreArgs
if ($LASTEXITCODE -ne 0) { throw 'Locked native runtime restore failed.' }
if (-not $SkipTests) {
    # Test dependencies use the same Windows runtime. The target keeps the referenced engine locked.
    & $DotnetPath restore $performanceTests @performanceRestoreArgs
    if ($LASTEXITCODE -ne 0) { throw 'Native test restore failed.' }
    & $DotnetPath run --project $performanceTests --no-restore -c Release -r win-x64 --no-launch-profile "-p:RuntimeFrameworkVersion=$performanceRuntime" "-p:DirectoryBuildTargetsPath=$performanceTargets" -p:SelfContained=true -p:UseSharedCompilation=false
    if ($LASTEXITCODE -ne 0) { throw 'Native engine regression tests failed.' }
}
Assert-PerformanceOutputPath $performanceStage
if (Test-Path -LiteralPath $performanceStage) { Remove-Item -LiteralPath $performanceStage -Recurse -Force }
# Always recompile with the release settings, including after a test or debug-symbol build.
& $DotnetPath build $performanceProject --no-restore --no-incremental @performanceBuildArgs
if ($LASTEXITCODE -ne 0) { throw 'Managed engine compilation failed.' }
& $DotnetPath publish $performanceProject --no-restore --no-build @performanceBuildArgs -o $performanceStage
if ($LASTEXITCODE -ne 0) { throw 'Native engine publication failed.' }
if ($ManagedOnly) {
    Write-Output "Published the managed Windows helper to $performanceStage"
    return
}

$performanceRealmBuild = Join-Path $performanceRoot ('tmp\realm-no-conversion-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ'))
& node (Join-Path $PSScriptRoot 'realm-no-conversion\build.cjs') --output $performanceRealmBuild --stage $performanceStage
if ($LASTEXITCODE -ne 0) { throw 'Protected Realm native fork build failed.' }

& node (Join-Path $PSScriptRoot 'write-notices.mjs') $performanceStage (Join-Path $performanceRoot 'engine\RewindPerformance\obj\project.assets.json')
if ($LASTEXITCODE -ne 0) { throw 'Engine dependency inventory failed.' }
& node (Join-Path $PSScriptRoot 'realm-no-conversion\package.cjs') package $performanceStage
if ($LASTEXITCODE -ne 0) { throw 'Protected Realm native fork package verification failed.' }
& node (Join-Path $PSScriptRoot 'verify-engine.mjs') (Join-Path $performanceStage 'RewindPerformance.exe')
if ($LASTEXITCODE -ne 0) { throw 'Published engine protocol validation failed.' }

Assert-PerformanceOutputPath $performanceOutput
Assert-PerformanceOutputPath $performanceStage
if (Test-Path -LiteralPath $performanceOutput) { Remove-Item -LiteralPath $performanceOutput -Recurse -Force }
New-Item -ItemType Directory -Path (Split-Path -Parent $performanceOutput) -Force | Out-Null
Move-Item -LiteralPath $performanceStage -Destination $performanceOutput
Write-Output "Published verified native engine to $performanceOutput"
