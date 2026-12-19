param(
  [string]$PclPath = 'D:\mc\PCL-Living-Fork-1.6.2.exe',
  [string]$VersionName = '26.2-Fabric_0.19.3',
  [string]$LaunchScript = '',
  [int]$TimeoutSeconds = 300
)

# Auto-launch Minecraft either through a PCL launcher (Windows UI Automation)
# or through a launcher-exported .bat/.cmd launch script (works with any launcher
# that can export one). PCL UI automation supports:
#   - PCL Living Fork (native BtnLaunch automation id + InvokePattern)
#   - official Plain Craft Launcher 2 (custom launch button -> coordinate click)
#   - PCL2 Community Edition (custom launch button -> coordinate click)
# Called by the interactive export wizard when the FlashbackMCP bridge is not
# reachable. Prints progress and exits 0 once a Minecraft window exists.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PclNativeUi {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@

$targetMcVersion = if ($VersionName -match '^(\d+\.\d+)') { $Matches[1] } else { '' }

function Get-GameProcess {
  # PCL Living Fork / official PCL start java.exe; PCL2 CE starts javaw.exe.
  Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessName -match '^javaw?$' -and $_.MainWindowTitle -match 'Minecraft' `
      -and (-not $targetMcVersion -or $_.MainWindowTitle -match [regex]::Escape($targetMcVersion))
  } | Select-Object -First 1
}

function Get-LauncherProcess {
  $target = [System.IO.Path]::GetFullPath($PclPath)
  Get-Process -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -and ([System.IO.Path]::GetFullPath($_.Path) -ieq $target) } catch { $false }
  } | Select-Object -First 1
}

if (Get-GameProcess) { Write-Output 'Minecraft is already running.'; exit 0 }

if ($LaunchScript) {
  if (-not (Test-Path -LiteralPath $LaunchScript)) { Write-Error "Launch script not found: $LaunchScript"; exit 2 }
  Write-Output "Starting Minecraft via launch script: $LaunchScript"
  Start-Process -FilePath $LaunchScript -WorkingDirectory (Split-Path $LaunchScript -Parent) | Out-Null
  $launchDeadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $launchDeadline) {
    Start-Sleep -Milliseconds 700
    $launchedGame = Get-GameProcess
    if ($launchedGame) { Write-Output "Minecraft is running (pid $($launchedGame.Id))."; exit 0 }
  }
  Write-Error "Minecraft did not start within $TimeoutSeconds seconds."
  exit 1
}

# Wait out PCL's post-exit world backup: invoking launch during it is ignored
# ("启动被阻止：正在备份或恢复存档"). Living Fork, official PCL and CE keep
# their logs in different files under <launcher folder>\PCL.
$pclRoot = Join-Path (Split-Path $PclPath -Parent) 'PCL'
if (Test-Path -LiteralPath $pclRoot) {
  $logs = @()
  $logs += Get-ChildItem -LiteralPath $pclRoot -File -Filter 'LF_log*.txt' -ErrorAction SilentlyContinue
  $logs += Get-ChildItem -LiteralPath $pclRoot -File -Filter 'Log*.txt' -ErrorAction SilentlyContinue
  $launchLogDir = Join-Path $pclRoot 'Log'
  if (Test-Path -LiteralPath $launchLogDir) {
    $logs += Get-ChildItem -LiteralPath $launchLogDir -File -Filter 'Launch-*.log' -ErrorAction SilentlyContinue
  }
  $latestLog = $logs | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($latestLog) {
    $age = ((Get-Date) - $latestLog.LastWriteTime).TotalSeconds
    if ($age -lt 30) {
      $wait = [Math]::Ceiling(30 - $age)
      Write-Output "Waiting ${wait}s for PCL post-game tasks to finish..."
      Start-Sleep -Seconds $wait
    }
  }
}

$pcl = Get-LauncherProcess
if (-not $pcl) {
  if (-not (Test-Path -LiteralPath $PclPath)) { Write-Error "PCL executable not found: $PclPath"; exit 2 }
  Write-Output "Starting PCL: $PclPath"
  Start-Process -FilePath $PclPath -WorkingDirectory (Split-Path $PclPath -Parent) | Out-Null
}

function Get-MainWindow($process) {
  $deadline = (Get-Date).AddSeconds(35)
  do {
    $process.Refresh()
    if ($process.MainWindowHandle -ne [IntPtr]::Zero) { return $process.MainWindowHandle }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $deadline)
  return [IntPtr]::Zero
}

if (-not $pcl) {
  $deadline = (Get-Date).AddSeconds(35)
  do {
    Start-Sleep -Milliseconds 500
    $pcl = Get-LauncherProcess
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

# Official PCL and PCL2 CE draw their launch buttons as custom WPF panels:
# UIA exposes only the "启动游戏" text, so resolve its on-screen rectangle and
# click that with real mouse input after bringing the launcher to the front.
function Find-LaunchText {
  $condition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Text)
  $texts = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  $candidates = @()
  foreach ($el in $texts) {
    try {
      if ($el.Current.Name -ne '启动游戏') { continue }
      $r = $el.Current.BoundingRectangle
      if ($r.Width -gt 5 -and $r.Height -gt 2 -and -not [double]::IsInfinity($r.X) -and -not [double]::IsNaN($r.X)) {
        $candidates += $el
      }
    } catch { }
  }
  if ($candidates.Count -eq 0) { return $null }
  # The sidebar launch button is the leftmost one (CE also has "启动" links in news).
  return $candidates | Sort-Object { $_.Current.BoundingRectangle.X } | Select-Object -First 1
}

function Bring-WindowToFront {
  if ([PclNativeUi]::IsIconic($handle)) {
    [void][PclNativeUi]::ShowWindowAsync($handle, 9)   # SW_RESTORE
    Start-Sleep -Milliseconds 500
  }
  if ([PclNativeUi]::GetForegroundWindow() -ne $handle) {
    [void][PclNativeUi]::SetForegroundWindow($handle)
    Start-Sleep -Milliseconds 350
  }
  if ([PclNativeUi]::GetForegroundWindow() -ne $handle) {
    try { [void](New-Object -ComObject WScript.Shell).AppActivate($pcl.Id) } catch { }
    Start-Sleep -Milliseconds 500
  }
  return ([PclNativeUi]::GetForegroundWindow() -eq $handle)
}

function Click-Point([int]$x, [int]$y) {
  $old = New-Object PclNativeUi+POINT
  [void][PclNativeUi]::GetCursorPos([ref]$old)
  [void][PclNativeUi]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 120
  [PclNativeUi]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)  # left down
  Start-Sleep -Milliseconds 60
  [PclNativeUi]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)  # left up
  Start-Sleep -Milliseconds 200
  [void][PclNativeUi]::SetCursorPos($old.X, $old.Y)
}

function Get-SelectedVersion {
  $version = Find-ById 'LabVersion'
  if ($version) { return $version.Current.Name }
  return ''
}

$invoked = $false
$handledDialogs = @{}
$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $deadline) {
  $game = Get-GameProcess
  if ($game) { Write-Output "Minecraft is running (pid $($game.Id))."; exit 0 }

  # The UI tree can go stale while PCL animates between pages; re-read it each loop.
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle) } catch { Start-Sleep -Milliseconds 700; continue }

  # Living Fork update prompt: keep the current launcher version.
  $skip = Find-ById 'Btn269494'
  if ($skip -and -not $handledDialogs['update']) {
    $handledDialogs['update'] = $true
    Write-Output 'Dismissing PCL update prompt (temporarily keep current version)...'
    Invoke-Element $skip
    Start-Sleep -Milliseconds 700
    continue
  }

  # Living Fork what's-new dialog shown after an update.
  $ok = Find-ById 'Btn1147'
  if ($ok -and -not $handledDialogs['changelog']) {
    $handledDialogs['changelog'] = $true
    Write-Output 'Dismissing PCL changelog dialog...'
    Invoke-Element $ok
    Start-Sleep -Milliseconds 700
    continue
  }

  # Living Fork pending "Minecraft 出现错误" report from a previous crash.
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
    if ($launch) {
      # PCL Living Fork: real button with InvokePattern.
      if (-not $launch.Current.IsEnabled) {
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
      $shown = Get-SelectedVersion
      if ($shown -and $shown -ne $VersionName) {
        Write-Error "PCL has a different instance selected ('$shown'); expected '$VersionName'. Select it in PCL once and retry."
        exit 4
      }
      Write-Output "Clicking PCL launch button for $VersionName..."
      Invoke-Element $launch
      $invoked = $true
    } else {
      # Official PCL 2 / PCL2 CE: locate the custom launch text and click it.
      # Restore/focus first so the rectangle is on-screen and the click lands on PCL.
      if (-not (Bring-WindowToFront)) {
        Start-Sleep -Milliseconds 700
        continue
      }
      $launchText = Find-LaunchText
      if ($launchText) {
        $shown = Get-SelectedVersion
        if ($shown -and $shown -ne $VersionName) {
          Write-Error "PCL has a different instance selected ('$shown'); expected '$VersionName'. Select it in PCL once and retry."
          exit 4
        }
        $rect = $launchText.Current.BoundingRectangle
        if ($rect.Width -le 5 -or $rect.X -lt -10000) { Start-Sleep -Milliseconds 700; continue }
        $cx = [int]($rect.X + $rect.Width / 2)
        $cy = [int]($rect.Y + $rect.Height / 2)
        Write-Output "Clicking PCL launch button for $VersionName..."
        Click-Point $cx $cy
        $invoked = $true
      }
    }
  }
  Start-Sleep -Milliseconds 700
}

Write-Error "Minecraft did not start within $TimeoutSeconds seconds."
exit 1
