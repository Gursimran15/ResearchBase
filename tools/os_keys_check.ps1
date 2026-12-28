<#
.SYNOPSIS
  Sends keys to ResearchBase through Windows itself (Run 4 W7): the check of the keyboard by operating-system input.

.DESCRIPTION
  Playwright's keys reach the page directly and never pass Windows or the window's menu. This sends real key presses with
  SendKeys, the way a keyboard does, to the window of one process: the test's own Electron, started by
  apps/desktop/tests/electron/oskeys.spec.ts. That spec checks what each key did.

  Keys go nowhere else. When the application is not in front, the script brings it forward (joining the input of the
  window in front for a moment, which sends that window nothing). Before each key the window in front must belong to
  -TargetPid; when it does not, nothing is sent and the script ends with exit code 3. Nothing is read from the screen
  and nothing is written.

  Run only through the spec, with RB_OS_KEYS=1, on a computer where a window taking the focus for a minute is acceptable.

.PARAMETER TargetPid
  The process id of the Electron application under test, as Playwright gives it; the processes it started count as the
  application too, since the window may belong to one of them.

.PARAMETER Keys
  One or more key presses in SendKeys notation: ^ Ctrl, + Shift, % Alt, {DEL}, {F10}, for example '^s' or '+{F10}'.
#>
param(
  [Parameter(Mandatory = $true)][int]$TargetPid,
  [Parameter(Mandatory = $true)][string[]]$Keys
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class RbForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool on);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
}
'@

# The application is -TargetPid and every process started below it: a launcher may start Electron, which owns the window.
function Get-Tree {
  $all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
  $tree = @{ [uint32]$TargetPid = $true }
  do {
    $grown = $false
    foreach ($p in $all) { if ($tree.ContainsKey([uint32]$p.ParentProcessId) -and -not $tree.ContainsKey([uint32]$p.ProcessId)) { $tree[[uint32]$p.ProcessId] = $true; $grown = $true } }
  } while ($grown)
  return $tree
}
$Tree = Get-Tree

function Test-Front {
  $front = [RbForeground]::GetForegroundWindow()
  if ($front -eq [IntPtr]::Zero) { return $false }
  [uint32]$owner = 0
  [void][RbForeground]::GetWindowThreadProcessId($front, [ref]$owner)
  return $Tree.ContainsKey($owner)
}

function Get-TargetWindow {
  foreach ($id in $Tree.Keys) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p -and $p.MainWindowHandle -ne [IntPtr]::Zero) { return $p.MainWindowHandle }
  }
  return [IntPtr]::Zero
}

# Windows lets a background process bring a window forward only while it shares the input of the window in front. This
# joins it for a moment, brings the application under test forward and leaves again; no key or click goes to any window.
function Invoke-Front {
  $target = Get-TargetWindow
  if ($target -eq [IntPtr]::Zero) { return }
  $front = [RbForeground]::GetForegroundWindow()
  [uint32]$ignored = 0
  $frontThread = [RbForeground]::GetWindowThreadProcessId($front, [ref]$ignored)
  $mine = [RbForeground]::GetCurrentThreadId()
  $joined = $frontThread -ne 0 -and $frontThread -ne $mine -and [RbForeground]::AttachThreadInput($mine, $frontThread, $true)
  try {
    [void][RbForeground]::BringWindowToTop($target)
    [void][RbForeground]::SetForegroundWindow($target)
  } finally {
    if ($joined) { [void][RbForeground]::AttachThreadInput($mine, $frontThread, $false) }
  }
}

foreach ($key in $Keys) {
  if (-not (Test-Front)) { Invoke-Front }
  # The test brings its window to the front before calling; a moment is allowed for Windows to show it.
  $deadline = (Get-Date).AddSeconds(3)
  while (-not (Test-Front)) {
    if ((Get-Date) -gt $deadline) {
      # Why, without any window's title or any program's name.
      $target = Get-TargetWindow
      Write-Output ("not sent: the window in front is not the application under test (its window: {0}; visible: {1}; processes of the application: {2})" -f ($(if ($target -eq [IntPtr]::Zero) { 'none' } else { 'found' })), [RbForeground]::IsWindowVisible($target), $Tree.Count)
      exit 3
    }
    Start-Sleep -Milliseconds 50
  }
  [System.Windows.Forms.SendKeys]::SendWait($key)
}
Write-Output "sent $($Keys.Count)"
exit 0
