param(
  [switch]$Force
)

$ErrorActionPreference = "Stop"

# Force UTF-8 across console streams to prevent Vietnamese/math mojibake in logs
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$RepoRoot = "c:\Users\Admin\Documents\antigravity\keen-borg"
$LogDir = Join-Path $RepoRoot "logs"
$LogFile = Join-Path $LogDir "argon-retrospective-bg.log"
$LockFile = Join-Path $LogDir "argon-evolver.lock"
$AgyExe = "C:\Users\Admin\AppData\Local\agy\bin\agy.exe"
$TelemetryScript = Join-Path $RepoRoot "scripts\auto-evolve-vietlott.mjs"
$PreSyncScript = Join-Path $RepoRoot "scripts\sync-latest-draws.mjs"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Write-Log {
  param([string]$Message)
  $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss zzz")
  $line = "[$ts] $Message"
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
  Write-Output $line
}

function Invoke-PostAgentGitPushGuarantee {
  param(
    [bool]$AgentSucceeded = $true
  )

  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    if (-not $AgentSucceeded) {
      Write-Log "Agent execution failed or aborted; reverting any unverified edits in src/lib/vietlottData.ts and src/lib/quantEngine.ts while keeping deterministic draw sync..."
      & git checkout -- src/lib/vietlottData.ts src/lib/quantEngine.ts 2>&1 | Out-Null
    }

    $pendingChanges = (& git status --porcelain -- src/ scripts/ .github/ package.json 2>&1) | Out-String
    if ([string]::IsNullOrWhiteSpace($pendingChanges)) {
      return
    }

    Write-Log "Detected uncommitted workspace changes. Running full CI parity gate (typecheck + lint + test) & push guarantee..."

    $typecheckOut = (& npm.cmd run typecheck 2>&1) | Out-String
    $typecheckExit = $LASTEXITCODE
    if ($typecheckExit -ne 0) {
      Write-Log "Post-Agent npm run typecheck failed (exit=$typecheckExit); skipping auto-commit/push: $typecheckOut"
      return
    }

    $lintOut = (& npm.cmd run lint 2>&1) | Out-String
    $lintExit = $LASTEXITCODE
    if ($lintExit -ne 0) {
      Write-Log "Post-Agent npm run lint failed (exit=$lintExit); skipping auto-commit/push: $lintOut"
      return
    }

    $testOut = (& npm.cmd test 2>&1) | Out-String
    $testExit = $LASTEXITCODE
    if ($testExit -ne 0) {
      Write-Log "Post-Agent npm test failed (exit=$testExit); skipping auto-commit/push: $testOut"
      return
    }

    & git add src/ scripts/ .github/ package.json 2>&1 | Out-Null
    $staged = (& git diff --cached --name-only 2>&1) | Out-String
    if (-not [string]::IsNullOrWhiteSpace($staged)) {
      $commitMsg = if ($AgentSucceeded) {
        "feat(neon-evolver): autonomous Neon High retrospective sync & evolution"
      } else {
        "chore(sync): deterministic Vietlott draw sync fallback"
      }
      $commitOut = (& git commit -m $commitMsg 2>&1) | Out-String
      Write-Log "Committed changes ($LASTEXITCODE): $commitOut"
    }

    $rebaseOut = (& git pull --rebase --autostash origin master 2>&1) | Out-String
    $rebaseExit = $LASTEXITCODE
    if ($rebaseExit -ne 0) {
      Write-Log "git pull --rebase failed (exit=$rebaseExit); aborting rebase before push check: $rebaseOut"
      & git rebase --abort 2>&1 | Out-Null
    }

    $pushOrigin = (& git push origin master 2>&1) | Out-String
    $pushOriginExit = $LASTEXITCODE
    $pushVercel = (& git push https://github.com/thienphucnt/clientcraft.git master:vietlott-quantmatrix-pro 2>&1) | Out-String
    $pushVercelExit = $LASTEXITCODE
    Write-Log "Push guarantee results: origin(exit=$pushOriginExit), vercel(exit=$pushVercelExit) | $pushOrigin | $pushVercel"
  }
  finally {
    $ErrorActionPreference = $prevPref
  }
}

# Rotate log if > 2 MB
if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 2MB)) {
  $ArchiveLog = Join-Path $LogDir "argon-retrospective-bg.prev.log"
  Move-Item -Path $LogFile -Destination $ArchiveLog -Force
}

# Acquire PID-aware lockfile to prevent overlapping background executions (35m aligned with Task Scheduler PT35M)
if (Test-Path $LockFile) {
  $lockInfo = Get-Content $LockFile -ErrorAction SilentlyContinue | Out-String
  $existingPid = $null
  if ($lockInfo -match "PID=(\d+)") {
    $existingPid = [int]$Matches[1]
  }
  $lockAgeMinutes = ((Get-Date) - (Get-Item $LockFile).LastWriteTime).TotalMinutes
  $isAlive = $false
  if ($existingPid) {
    $proc = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
    if ($proc) { $isAlive = $true }
  }
  if ($isAlive -and $lockAgeMinutes -lt 35) {
    Write-Log "Another background Neon High run is already active (PID=$existingPid, age=$([math]::Round($lockAgeMinutes, 1))m). Skipping."
    exit 0
  } else {
    Write-Log "Removing stale lockfile (PID=$existingPid, age=$([math]::Round($lockAgeMinutes, 1))m)."
    Remove-Item $LockFile -Force -ErrorAction SilentlyContinue
  }
}

try {
  Set-Content -Path $LockFile -Value "PID=$PID`nSTARTED=$((Get-Date).ToString('o'))" -Encoding UTF8
  Set-Location $RepoRoot

  if (-not (Test-Path $AgyExe)) {
    throw "Antigravity CLI binary not found at $AgyExe"
  }

  # Wait/retry telemetry check in case Windows just booted and Wi-Fi is still connecting
  $telemetryRaw = $null
  $telemetry = $null
  $maxAttempts = 3
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    try {
      $telemetryRaw = (& node $TelemetryScript 2>&1) | Out-String
      if ($LASTEXITCODE -eq 0) {
        $telemetry = $telemetryRaw | ConvertFrom-Json
        break
      }
      Write-Log "Telemetry attempt $attempt/$maxAttempts failed (exit=$LASTEXITCODE): $telemetryRaw"
    } catch {
      Write-Log "Telemetry attempt $attempt/$maxAttempts threw error: $($_.Exception.Message)"
    }
    if ($attempt -lt $maxAttempts) {
      Start-Sleep -Seconds 15
    }
  }
  $ErrorActionPreference = $prevPref

  if (-not $telemetry) {
    Write-Log "Unable to fetch live Vietlott telemetry after $maxAttempts attempts (offline or upstream timeout). Running push guarantee if needed and exiting cleanly."
    Invoke-PostAgentGitPushGuarantee -AgentSucceeded:$false
    exit 0
  }

  $needsRetro = [bool]$telemetry.needsArgonRetrospective
  $unAuditedPowerCount = @($telemetry.unAuditedPowerDraws).Count
  $unAuditedMegaCount = @($telemetry.unAuditedMegaDraws).Count

  if ((-not $needsRetro) -and (-not $Force)) {
    Invoke-PostAgentGitPushGuarantee -AgentSucceeded:$true
    Write-Log "No un-audited draws pending; exiting cleanly (Power=#$($telemetry.lastAuditedPowerDrawId), Mega=#$($telemetry.lastAuditedMegaDrawId))."
    exit 0
  }

  # Run deterministic zero-token pre-sync BEFORE invoking LLM so draws & fallbacks are guaranteed updated even if agy hits quota
  if (Test-Path $PreSyncScript) {
    $prevSyncPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $preSyncOut = (& node $PreSyncScript 2>&1) | Out-String
    $preSyncExit = $LASTEXITCODE
    $ErrorActionPreference = $prevSyncPref
    if ($preSyncExit -eq 0) {
      Write-Log "Deterministic pre-sync completed cleanly: $preSyncOut"
    } else {
      Write-Log "WARNING: Deterministic pre-sync returned exit=$preSyncExit (agent will verify seed sync): $preSyncOut"
    }
  }

  $ictNow = [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTime]::UtcNow, "SE Asia Standard Time")
  $isSunday = ($ictNow.DayOfWeek -eq [DayOfWeek]::Sunday)
  $totalUnAudited = $unAuditedPowerCount + $unAuditedMegaCount
  $cadenceMode = if ($isSunday -or ($totalUnAudited -ge 3)) { "WeeklyDeep" } else { "Focused" }
  $printTimeout = if ($cadenceMode -eq "WeeklyDeep") { "25m" } else { "15m" }

  $unAuditedPowerIds = (@($telemetry.unAuditedPowerDraws) | ForEach-Object { "#$($_.drawId) ($($_.date))" }) -join ", "
  $unAuditedMegaIds = (@($telemetry.unAuditedMegaDraws) | ForEach-Object { "#$($_.drawId) ($($_.date))" }) -join ", "
  Write-Log "Triggering headless Gemini 4 Neon (High) retrospective [$cadenceMode cadence, timeout=$printTimeout]: Force=$Force | UnauditedPower=[$unAuditedPowerIds] | UnauditedMega=[$unAuditedMegaIds]"

  $hypothesisRule = if ($cadenceMode -eq "WeeklyDeep") {
    @"
   - WEEKLY DEEP R&D CADENCE ($($ictNow.DayOfWeek) / $totalUnAudited un-audited draws): Synthesize structural and covering patterns across the past 7 days of `recentAudits` (the full Tue-Sun 6-draw cycle) and test UP TO 4 genuinely novel, non-duplicate hypotheses from untried mathematical families against `node scripts/benchmark-oos-holdout.mjs`.
"@
  } else {
    @"
   - FOCUSED DAILY CADENCE ($($ictNow.DayOfWeek)): Perform a tight chronological post-mortem for the un-audited draw(s), verify `sync-latest-draws.mjs` changes, and test AT MOST 1-2 genuinely novel, non-duplicate hypotheses from untried families against `node scripts/benchmark-oos-holdout.mjs` (conserve tokens for Sunday Weekly Deep R&D).
"@
  }

  $prompt = @"
In workspace c:/Users/Admin/Documents/antigravity/keen-borg, run the autonomous Jackpot Day Retrospective & Tiered QuantMatrix Evolution workflow ($cadenceMode mode):
IMPORTANT: For every run_command tool call, always pass WaitMsBeforeAsync: 10000 and keep commands fast (<15s) so no command ever backgrounds unexpectedly. Never use nested quotes in `node -e` inside PowerShell.

1. PRE-SYNC VERIFICATION: `node scripts/sync-latest-draws.mjs` has ALREADY run deterministically before this session to prepend new draws into `src/data/empiricalSeed2026.ts`, recalibrate `GAME_CONFIGS` via `buildDynamicGameConfigForDate`, and update UI/API fallback dates and draw floors. Run `git diff --stat` and `node scripts/auto-evolve-vietlott.mjs` to inspect the synced state and collect all `unAuditedPowerDraws` ($unAuditedPowerCount) and `unAuditedMegaDraws` ($unAuditedMegaCount) — only touch `empiricalSeed2026.ts` or fallback files if anything is missing or mismatched.

2. CROSS-RUN MEMORY DEDUPLICATION (MANDATORY): Read `src/data/testedHypotheses.json` FIRST before designing any experiment. NEVER re-test any hypothesis family whose status is `REJECTED` unless a fundamentally new mathematical mechanism distinguishes it.

3. CHRONOLOGICAL POST-MORTEM & OOS-GATED R&D:
   Remember the user strictly purchases 5 standard 6-number tickets (`5 x 10,000 VND = 50,000 VND/day`, no Bao-7) on eligible Tue-Sun draw days; on Power 6/55, Jackpot 1 wins on 6/6 main matches and Jackpot 2 wins on 5/6 main + 6th number matching the JP2 bonus ball.
$hypothesisRule
   STRICT ANTI-OVERFITTING GUARDRAILS (MANDATORY):
   - NEVER add single-draw boolean regime predicates, date-specific hacks, static future-pool constants (such as `CAUSAL_PRIOR_HOT_POOL`), or `attempt === 0` hardcoded slot overrides.
   - Measure baseline BEFORE any engine edit via `node scripts/benchmark-oos-holdout.mjs` (both 400-draw and 700-draw sections).
   - ONLY keep changes in `src/lib/vietlottData.ts` or `src/lib/quantEngine.ts` if BOTH the 400-draw (`200+200`) and 700-draw (`350+350`) strictly out-of-sample holdout metrics improve without regressing either game. Otherwise immediately run `git checkout -- src/lib/vietlottData.ts src/lib/quantEngine.ts`.

4. UPDATE PERSISTENT LEDGERS:
   - Append every newly tested hypothesis with exact 400-draw and 700-draw OOS deltas and verdict (`ACCEPTED` or `REJECTED`) to `src/data/testedHypotheses.json`.
   - Update `src/data/argonRetrospectiveState.json` with newly audited draw IDs (`lastAuditedPowerDrawId`, `lastAuditedPowerDrawDate`, `lastAuditedMegaDrawId`, `lastAuditedMegaDrawDate`, `lastAuditedAtIct`, `recentAudits`).

5. FULL CI PARITY & DEPLOYMENT:
   - Run `npm.cmd run typecheck`, `npm.cmd run lint`, and `npm.cmd test` — all three must pass cleanly (0 errors/warnings).
   - Commit all verified changes with `git add` and `git commit`, then push to both `origin master` and `https://github.com/thienphucnt/clientcraft.git master:vietlott-quantmatrix-pro`.
"@

  $modelSpecs = @(
    @{ Model = "gemini-4-neon-high";   Effort = "high";   Tag = "neon-high" },
    @{ Model = "gemini-4-carbon-high"; Effort = "high";   Tag = "carbon-high" },
    @{ Model = "gemini-4-neon-medium"; Effort = "medium"; Tag = "neon-medium" }
  )

  $prevAgyPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  $agyExit = 1
  foreach ($spec in $modelSpecs) {
    Write-Log "Launching agy.exe with model=$($spec.Model) effort=$($spec.Effort) timeout=$printTimeout..."
    & $AgyExe --model $spec.Model --effort $spec.Effort --print-timeout $printTimeout --mode accept-edits --dangerously-skip-permissions --print $prompt 2>&1 |
      ForEach-Object { Write-Log "[agy:$($spec.Tag)] $_" }
    $agyExit = $LASTEXITCODE
    if ($agyExit -eq 0) {
      break
    }
    Write-Log "$($spec.Model) exited with status code $agyExit; trying next fallback model if available..."
  }
  $ErrorActionPreference = $prevAgyPref

  $agentSucceeded = ($agyExit -eq 0)
  # Guarantee CI checks, safety revert on failed agent run, commit & dual push
  Invoke-PostAgentGitPushGuarantee -AgentSucceeded:$agentSucceeded

  if (-not $agentSucceeded) {
    throw "All agy.exe models exited with non-zero status (lastExit=$agyExit)"
  }

  Write-Log "Headless Gemini 4 Neon (High) retrospective ($cadenceMode) completed successfully."
  exit 0
}
catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  exit 1
}
finally {
  if (Test-Path $LockFile) {
    Remove-Item $LockFile -Force -ErrorAction SilentlyContinue
  }
}
