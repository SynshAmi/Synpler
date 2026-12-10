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
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($PathStr)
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

$Origins = New-Object System.Collections.Generic.List[string]
if ($ExtensionId) {
  $Origins.Add("chrome-extension://$($ExtensionId.Trim())/")
} else {
  $NormalizedDist = [System.IO.Path]::GetFullPath($ExtDistPath)
  $ComputedId = Get-ChromeExtensionIdFromPath $NormalizedDist
  $Origins.Add("chrome-extension://$ComputedId/")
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
