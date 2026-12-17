param(
  [string]$PclPath = 'D:\mc\PCL-Living-Fork-1.6.2.exe',
  [string]$VersionName = '26.2-Fabric_0.19.3',
  [int]$TimeoutSeconds = 300
)

# Auto-launch Minecraft through PCL Living Fork's UI using Windows UI Automation.
# Called by the interactive export wizard when the FlashbackMCP bridge is not
# reachable. Prints progress and exits 0 once a Minecraft window exists.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Get-GameProcess {
  Get-Process -Name java -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match 'Minecraft' } | Select-Object -First 1
}

if (Get-GameProcess) { Write-Output 'Minecraft is already running.'; exit 0 }

# Wait out PCL's post-exit world backup: invoking launch during it is ignored
# ("启动被阻止：正在备份或恢复存档").
$pclLogDir = Join-Path (Split-Path $PclPath -Parent) 'PCL'
if (Test-Path -LiteralPath $pclLogDir) {
  $logFile = Get-ChildItem -LiteralPath $pclLogDir -Filter 'LF_log*.txt' -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($logFile) {
    $age = ((Get-Date) - $logFile.LastWriteTime).TotalSeconds
    if ($age -lt 30) {
      $wait = [Math]::Ceiling(30 - $age)
      Write-Output "Waiting ${wait}s for PCL post-game tasks to finish..."
      Start-Sleep -Seconds $wait
    }
  }
}

$pcl = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'PCL*' } | Select-Object -First 1
if (-not $pcl) {
  if (-not (Test-Path -LiteralPath $PclPath)) { Write-Error "PCL executable not found: $PclPath"; exit 2 }
  Write-Output "Starting PCL: $PclPath"
  Start-Process -FilePath $PclPath | Out-Null
}

function Get-MainWindow($process) {
  $deadline = (Get-Date).AddSeconds(30)
  do {
    $process.Refresh()
    if ($process.MainWindowHandle -ne [IntPtr]::Zero) { return $process.MainWindowHandle }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $deadline)
  return [IntPtr]::Zero
}

if (-not $pcl) {
  $deadline = (Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Milliseconds 500
    $pcl = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'PCL*' } | Select-Object -First 1
  } while (-not $pcl -and (Get-Date) -lt $deadline)
  if (-not $pcl) { Write-Error 'PCL window did not appear'; exit 2 }
}
$handle = Get-MainWindow $pcl
if ($handle -eq [IntPtr]::Zero) { Write-Error 'PCL main window is not available'; exit 2 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)

function Find-ById($id) {
  $condition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
  return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
}

function Invoke-Element($element) {
  $pattern = $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $pattern.Invoke()
}

$invoked = $false
$handledDialogs = @{}
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $deadline) {
  $game = Get-GameProcess
  if ($game) { Write-Output "Minecraft is running (pid $($game.Id))."; exit 0 }

  # The UI tree can go stale while PCL animates between pages; re-read it each loop.
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle) } catch { Start-Sleep -Milliseconds 700; continue }

  # Update prompt: keep the current launcher version.
  $skip = Find-ById 'Btn269494'
  if ($skip -and -not $handledDialogs['update']) {
    $handledDialogs['update'] = $true
    Write-Output 'Dismissing PCL update prompt (temporarily keep current version)...'
    Invoke-Element $skip
    Start-Sleep -Milliseconds 700
    continue
  }

  # What's-new dialog shown after an update.
  $ok = Find-ById 'Btn1147'
  if ($ok -and -not $handledDialogs['changelog']) {
    $handledDialogs['changelog'] = $true
    Write-Output 'Dismissing PCL changelog dialog...'
    Invoke-Element $ok
    Start-Sleep -Milliseconds 700
    continue
  }

  # Pending "Minecraft 出现错误" report from a previous crash.
  $crashOk = Find-ById 'Btn171037'
  if ($crashOk -and -not $handledDialogs['crashreport']) {
    $handledDialogs['crashreport'] = $true
    Write-Output 'Dismissing PCL crash report dialog...'
    Invoke-Element $crashOk
    Start-Sleep -Milliseconds 700
    continue
  }

  if (-not $invoked) {
    $launch = Find-ById 'BtnLaunch'
    if ($launch -and -not $launch.Current.IsEnabled) {
      # A modal dialog (e.g. mod conflict check) is blocking the launch button.
      if (Find-ById 'Btn2977') {
        $cancel = Find-ById 'Btn2977'
        Write-Output 'PCL reports a pre-launch mod conflict. Cancel the launch and inspect the conflict.'
        try { Invoke-Element $cancel } catch { }
        exit 3
      }
      Start-Sleep -Milliseconds 700
      continue
    }
    if ($launch) {
      $version = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,
        (New-Object System.Windows.Automation.PropertyCondition(
          [System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'LabVersion')))
      $shown = if ($version) { $version.Current.Name } else { '' }
      if ($shown -and $shown -ne $VersionName) {
        Write-Error "PCL has a different instance selected ('$shown'); expected '$VersionName'. Select it in PCL once and retry."
        exit 4
      }
      Write-Output "Clicking PCL launch button for $VersionName..."
      Invoke-Element $launch
      $invoked = $true
    }
  }
  Start-Sleep -Milliseconds 700
}

Write-Error "Minecraft did not start within $TimeoutSeconds seconds."
exit 1
