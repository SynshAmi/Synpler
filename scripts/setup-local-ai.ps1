param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ExtDistPath = Join-Path $RepoRoot "apps\extension\dist"
$HostCmdPath = (Resolve-Path (Join-Path $RepoRoot "services\ml\synpler_ml\native_host.cmd")).Path
$VenvPython = Join-Path $RepoRoot "services\ml\.venv\Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
  throw "Missing Python virtualenv at $VenvPython"
}

function Get-ChromeExtensionIdFromPath([string]$PathStr) {
  # On Windows, Chromium hashes the unpacked folder path encoded as UTF-16LE.
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $bytes = [System.Text.Encoding]::Unicode.GetBytes($PathStr)
  $hash = $sha.ComputeHash($bytes)
  $sb = New-Object System.Text.StringBuilder
  for ($i = 0; $i -lt 16; $i++) {
    $b = $hash[$i]
    $hi = [int][Math]::Floor($b / 16)
    $lo = [int]($b % 16)
    [void]$sb.Append([char](97 + $hi))
    [void]$sb.Append([char](97 + $lo))
  }
  return $sb.ToString()
}

function Add-OriginId([System.Collections.Generic.List[string]]$List, [string]$Id) {
  $clean = $Id.Trim().ToLowerInvariant()
  if ($clean -notmatch '^[a-p]{32}$') {
    return
  }
  $origin = "chrome-extension://$clean/"
  if (-not $List.Contains($origin)) {
    $List.Add($origin)
  }
}

$Origins = New-Object System.Collections.Generic.List[string]

if ($ExtensionId) {
  foreach ($part in ($ExtensionId -split '[,;\s]+')) {
    if ($part) { Add-OriginId $Origins $part }
  }
}

# 1. Compute Chrome/Edge Windows unpacked extension IDs from dist path (canonical & lowercase).
$NormalizedDist = [System.IO.Path]::GetFullPath($ExtDistPath).TrimEnd('\')
foreach ($candidatePath in @(
  $NormalizedDist,
  $NormalizedDist.ToLowerInvariant(),
  $NormalizedDist.ToUpperInvariant()
)) {
  Add-OriginId $Origins (Get-ChromeExtensionIdFromPath $candidatePath)
}

# 2. Discover any Synpler unpacked extension IDs actually installed in Chrome/Edge user profiles.
$PrefRoots = @(
  (Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data"),
  (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\User Data")
)
foreach ($root in $PrefRoots) {
  if (-not (Test-Path $root)) { continue }
  $prefFiles = Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    @((Join-Path $_.FullName "Preferences"), (Join-Path $_.FullName "Secure Preferences"))
  } | Where-Object { Test-Path $_ }

  foreach ($prefFile in $prefFiles) {
    try {
      $json = Get-Content -Path $prefFile -Raw -Encoding UTF8 | ConvertFrom-Json
      $settings = $json.extensions.settings
      if (-not $settings) { continue }
      foreach ($prop in $settings.PSObject.Properties) {
        $extPath = [string]$prop.Value.path
        $extName = [string]$prop.Value.manifest.name
        $isSynplerPath = $extPath -and (
          [string]::Equals($extPath.TrimEnd('\'), $NormalizedDist, [System.StringComparison]::OrdinalIgnoreCase) -or
          ($extPath -like "*Synpler*apps\extension*")
        )
        if ($isSynplerPath -or $extName -eq "Synpler") {
          Add-OriginId $Origins $prop.Name
        }
      }
    } catch {
      # Ignore unreadable or locked browser preference files cleanly.
    }
  }
}

if ($Origins.Count -eq 0) {
  throw "Could not determine any valid Synpler extension ID. Pass -ExtensionId <32-char-id>."
}

$HostName = "com.synpler.ml_host"
$ManifestDir = Join-Path $env:LOCALAPPDATA "Synpler"
New-Item -ItemType Directory -Force -Path $ManifestDir | Out-Null
$ManifestPath = Join-Path $ManifestDir "$HostName.json"

$ManifestObj = @{
  name = $HostName
  description = "Synpler Local AI Stem Separation Service Launcher"
  path = $HostCmdPath
  type = "stdio"
  allowed_origins = @($Origins)
}
$ManifestJson = $ManifestObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($ManifestPath, $ManifestJson, (New-Object System.Text.UTF8Encoding($false)))

foreach ($RegRoot in @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)) {
  New-Item -Path $RegRoot -Force | Out-Null
  Set-ItemProperty -Path $RegRoot -Name "(default)" -Value $ManifestPath
}

Write-Host "Registered $HostName cleanly:"
Write-Host "  Manifest : $ManifestPath"
Write-Host "  Launcher : $HostCmdPath"
Write-Host "  Origins  : $($Origins -join ', ')"
