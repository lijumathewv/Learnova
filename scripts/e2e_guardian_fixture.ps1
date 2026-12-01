param(
  [Parameter(Mandatory = $true)][string]$StudentEmail,
  [Parameter(Mandatory = $true)][string]$ParentEmail
)

$ErrorActionPreference = "Stop"

if ($env:NODE_ENV -eq "production") {
  throw "Synthetic guardian fixture refused outside test/development"
}

$envFile = "D:\Projects\Learnova\.env.e2e"
if (-not (Test-Path -LiteralPath $envFile)) {
  throw "Missing ignored Learnova E2E environment"
}

foreach ($line in Get-Content -LiteralPath $envFile) {
  if ($line -match '^([^#][^=]*)=(.*)$') {
    [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2].Trim(), "Process")
  }
}

$databaseUrl = $env:DATABASE_URL
if ($databaseUrl -notmatch "learnova_acceptance_20261201_secure") {
  throw "Refusing test guardian fixture outside the named secure acceptance database"
}

Write-Output "Synthetic guardian fixture target validated; use repository API or test harness for the relationship and consent mutations."
