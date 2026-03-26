# Push main to bhataakib02/ChromeExtension-v2- using a PAT (Option C).
# Usage (PowerShell):
#   $env:GITHUB_PAT = "ghp_your_token_here"
#   .\push-v2-with-pat.ps1

$ErrorActionPreference = "Stop"
$pat = $env:GITHUB_PAT
if (-not $pat) {
    Write-Host "Set your token first, then run this script again:" -ForegroundColor Yellow
    Write-Host '  $env:GITHUB_PAT = "ghp_..."' -ForegroundColor Cyan
    Write-Host "Create a token: GitHub -> Settings -> Developer settings -> Personal access tokens (repo scope)." -ForegroundColor Gray
    exit 1
}

Set-Location $PSScriptRoot
$repo = "https://github.com/bhataakib02/ChromeExtension-v2-.git"
$withPat = "https://bhataakib02:${pat}@github.com/bhataakib02/ChromeExtension-v2-.git"

git push $withPat main
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

git remote set-url v2 $repo
git branch --set-upstream-to=v2/main main 2>$null

Write-Host "Done. Remote v2 URL has no token. Upstream: v2/main" -ForegroundColor Green
Remove-Item Env:GITHUB_PAT -ErrorAction SilentlyContinue
