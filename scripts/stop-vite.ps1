param(
  [Parameter(Mandatory)][ValidateRange(1, 65535)][int]$Port,
  [Parameter(Mandatory)][ValidateRange(1, [int]::MaxValue)][int]$TargetPid,
  [string]$PidFile = '.glb-viewer.pid',
  [string]$StopRequestFile = '.glb-viewer-stop-requested',
  [switch]$AllowUnrecorded
)

$ErrorActionPreference = 'Stop'
$systemDirectory = [Environment]::SystemDirectory
$pidPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PidFile)
$listenerPattern = "^\s*TCP\s+\S+:${Port}\s+\S+\s+LISTENING\s+(\d+)\s*$"

function Get-ListenerPids {
  $lines = & (Join-Path $systemDirectory 'netstat.exe') -ano -p tcp
  if ($LASTEXITCODE -ne 0) { throw "无法检查端口 $Port 的监听进程。" }
  foreach ($line in $lines) {
    if ($line -match $listenerPattern) { [int]$Matches[1] }
  }
}

function Test-RecordedPid {
  try { return [IO.File]::ReadAllText($pidPath).Trim() -eq [string]$TargetPid }
  catch [IO.FileNotFoundException] { return $false }
}

function Stop-AsAdministrator {
  $helper = Join-Path $PSScriptRoot 'stop-vite-tree.ps1'
  $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', ('"{0}"' -f $helper), '-Port', $Port, '-TargetPid', $TargetPid)
  Write-Host '普通权限无法停止当前服务，正在请求管理员权限……'
  try {
    $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -PassThru -Wait
    return $child.ExitCode
  } catch {
    if ($_.Exception.GetBaseException().NativeErrorCode -eq 1223) { return 2 }
    throw
  }
}

$requested = $false
$originalEncoding = [Console]::OutputEncoding
try {
  if ([Console]::IsOutputRedirected -and [Console]::IsErrorRedirected) {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  }
  $listeners = @(Get-ListenerPids)
  if ($listeners -contains $TargetPid) {
    $recorded = Test-RecordedPid
    if ($recorded) {
      Set-Content -LiteralPath $StopRequestFile -Value 'stop' -Encoding Ascii
      $requested = $true
    } elseif (-not $AllowUnrecorded) {
      throw "无法确认 PID $TargetPid 属于当前项目，已取消操作。"
    }

    # taskkill can report access denied on stderr when the task runs as SYSTEM.
    $ErrorActionPreference = 'Continue'
    & taskkill.exe /PID $TargetPid /T /F *> $null
    $killStatus = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($killStatus -ne 0 -and (@(Get-ListenerPids) -contains $TargetPid)) {
      if (-not $recorded) { throw "当前权限无法停止端口 $Port 上的进程 $TargetPid。" }
      $status = Stop-AsAdministrator
      if ($status -ne 0 -and (@(Get-ListenerPids) -contains $TargetPid)) {
        if ($status -eq 2) { throw '已取消管理员授权，服务仍在运行。' }
        if ($status -eq 3) { throw "无法确认 PID $TargetPid 属于当前项目，已取消操作。" }
        throw "无法停止服务（PID $TargetPid），请确认管理员授权并重试。"
      }
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(6)
    do {
      $listeners = @(Get-ListenerPids)
      if ($listeners -notcontains $TargetPid) { break }
      if ([DateTime]::UtcNow -ge $deadline) { throw "端口 $Port 仍被进程 $TargetPid 占用。" }
      Start-Sleep -Milliseconds 80
    } while ($true)
  }
  # The scheduled runner can also delete its PID file as soon as Vite exits.
  if (Test-RecordedPid) { [IO.File]::Delete($pidPath) }
  if ($listeners.Count) { throw "端口 $Port 已由另一进程占用（PID $($listeners[0])）。" }
} catch {
  if ($requested -and (@(Get-ListenerPids) -contains $TargetPid)) {
    Remove-Item -LiteralPath $StopRequestFile -Force -ErrorAction SilentlyContinue
  }
  [Console]::Error.WriteLine("[失败] $($_.Exception.Message)")
  exit 1
} finally {
  [Console]::OutputEncoding = $originalEncoding
}
exit 0
