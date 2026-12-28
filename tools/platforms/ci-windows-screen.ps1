# The screen of GitHub's Windows runner, before the window tests (release.yml, job windows).
#
# The runner's screen was smaller than the application's window in the first run (2026-12-28; the window opened
# narrower than 1100). Windows fits a window to the screen, so the application's 1440 x 900 window, which the window
# tests expect, opened narrower, and tests that measure the reader or click near the window's edge failed. On GitHub's
# runner this sets 1920 x 1080; everywhere it then checks the screen. If the screen is smaller than the tests need, it
# stops with that reason, instead of a dozen unclear failures.
#
#   pwsh tools/platforms/ci-windows-screen.ps1          # reads and checks the screen; changes it only on GitHub's
#                                                       # runner (GITHUB_ACTIONS is true there)
#   pwsh tools/platforms/ci-windows-screen.ps1 -Apply   # also changes it elsewhere: never on a person's computer
#
# It changes the mode for this session only, and stores nothing (review R5-7a-c-05).
param([int]$Width = 1920, [int]$Height = 1080, [int]$NeedWidth = 1440, [int]$NeedHeight = 960, [switch]$Apply)
$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class RbDisplay {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
    public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref DEVMODE dm, int flags);
  const int CURRENT = -1, DM_PELSWIDTH = 0x80000, DM_PELSHEIGHT = 0x100000;
  public static DEVMODE Current() {
    var dm = new DEVMODE();
    dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    if (!EnumDisplaySettings(null, CURRENT, ref dm)) throw new InvalidOperationException("EnumDisplaySettings failed");
    return dm;
  }
  // 0 is DISP_CHANGE_SUCCESSFUL; the others are Windows' own codes, printed as they are.
  public static int Set(int width, int height) {
    var dm = Current();
    dm.dmPelsWidth = width;
    dm.dmPelsHeight = height;
    dm.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT;
    return ChangeDisplaySettings(ref dm, 0);
  }
}
'@

$before = [RbDisplay]::Current()
"screen: $($before.dmPelsWidth) x $($before.dmPelsHeight)"
$after = $before
if ($Apply -or $env:GITHUB_ACTIONS -eq 'true') {
  $code = [RbDisplay]::Set($Width, $Height)
  "asked for $Width x $Height; ChangeDisplaySettings answered $code"
  $after = [RbDisplay]::Current()
  "screen now: $($after.dmPelsWidth) x $($after.dmPelsHeight)"
} else {
  'not changed: not on GitHub''s runner, and -Apply not given'
}
if ($after.dmPelsWidth -lt $NeedWidth -or $after.dmPelsHeight -lt $NeedHeight) {
  Write-Error "the screen is $($after.dmPelsWidth) x $($after.dmPelsHeight), smaller than the $NeedWidth x $NeedHeight the window tests need; they would fail for that reason alone"
  exit 1
}
"large enough for the window tests ($NeedWidth x $NeedHeight)"
