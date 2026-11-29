# Close obsolete Dependabot PRs opened against pre-fix main.
# Requires: gh auth login
# Usage:  pwsh scripts/close-stale-dependabot-prs.ps1

$ErrorActionPreference = "Stop"
$comment = @"
Superseded by main security hardening (f0c1114+) and multer 2.x upgrade.
Major-version Dependabot bumps (express/helmet/ioredis/twilio/jest) are deferred; Dependabot is retuned to patch/minor only.
Please rely on a fresh Dependabot run from current main rather than these branches.
"@

function Close-DependabotPrs {
  param([string]$Repo)
  Write-Host "Listing open Dependabot PRs for $Repo ..."
  $prs = gh pr list --repo $Repo --author "app/dependabot" --state open --json number,title,url | ConvertFrom-Json
  if (-not $prs -or $prs.Count -eq 0) {
    Write-Host "No open Dependabot PRs."
    return
  }
  foreach ($pr in $prs) {
    Write-Host "Closing #$($pr.number) $($pr.title)"
    gh pr comment --repo $Repo $pr.number --body $comment | Out-Null
    gh pr close --repo $Repo $pr.number --comment "Closing as obsolete / unsafe major bump against current main." | Out-Null
  }
}

Close-DependabotPrs "readyiolab/InstantRupiya-Backend"
Close-DependabotPrs "readyiolab/InstantRupiya-Frontend"
Write-Host "Done."
