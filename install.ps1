$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Target = Join-Path $env:USERPROFILE ".gemini\config\plugins\extra-model"

# Build automatically if running from a fresh git clone without dist/
if (-not (Test-Path (Join-Path $Root "dist\server.mjs")) -or -not (Test-Path (Join-Path $Root "dist\app.html"))) {
  Write-Host "[extra-model] dist/ not found; installing dependencies and building..."
  Push-Location $Root
  try {
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
  } finally {
    Pop-Location
  }
}

New-Item -ItemType Directory -Force -Path $Target | Out-Null

foreach ($file in @("plugin.json", "mcp_config.json", "README.md", "README.zh-CN.md", "LICENSE")) {
  $src = Join-Path $Root $file
  if (Test-Path $src) {
    Copy-Item -Force $src (Join-Path $Target $file)
  }
}

foreach ($dir in @("dist", "assets", "skills", "rules", "agents")) {
  $srcDir = Join-Path $Root $dir
  if (Test-Path $srcDir) {
    Copy-Item -Recurse -Force $srcDir $Target
  }
}

Write-Host "[extra-model] Installed successfully to: $Target"
Write-Host "[extra-model] Open 'Extra Model' from the Antigravity left sidebar or side-pane '+' menu."
