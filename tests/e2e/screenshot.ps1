param(
  [Parameter(Mandatory=$true)][string]$Out,
  [int]$DelayMs = 500
)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class KiwiShot {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$proc = Get-Process kiwi -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { Write-Error "No kiwi window"; exit 1 }
$h = $proc.MainWindowHandle
[KiwiShot]::ShowWindow($h, 9) | Out-Null
[KiwiShot]::BringWindowToTop($h) | Out-Null
[KiwiShot]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds $DelayMs
$r = New-Object KiwiShot+RECT
[KiwiShot]::GetWindowRect($h, [ref]$r) | Out-Null
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top
$x = [Math]::Max(0, [Math]::Min($r.Left, $screen.Width - 10))
$y = [Math]::Max(0, [Math]::Min($r.Top, $screen.Height - 10))
if ($w -le 0 -or $ht -le 0) { $x = 0; $y = 0; $w = $screen.Width; $ht = $screen.Height }
$w = [Math]::Min($w, $screen.Width - $x); $ht = [Math]::Min($ht, $screen.Height - $y)
$bmp = New-Object System.Drawing.Bitmap($w, $ht)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $ht)))
$g.Dispose()
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "Saved $Out ($w x $ht) rect=($($r.Left),$($r.Top),$($r.Right),$($r.Bottom))"
