param([string]$Pids = "", [string]$TitlePattern = "", [string]$OutDir = "", [int]$Fps = 12, [int]$MaxSeconds = 15)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class WinSeq {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$set = @(); if ($Pids -ne "") { $set = $Pids.Split(',') | ForEach-Object { [int]$_ } }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Get-ChildItem -Path $OutDir -Filter 'frame_*.png' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
$root = [System.Windows.Automation.AutomationElement]::RootElement
$hwnd = [IntPtr]::Zero
$waitStart = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
while (([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $waitStart) -lt 25000) {
  $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($w in $wins) {
    $pid0 = $w.Current.ProcessId
    if ($set.Count -gt 0 -and ($set -notcontains $pid0)) { continue }
    if ($TitlePattern -ne "" -and ($w.Current.Name -notmatch $TitlePattern)) { continue }
    $hwnd = [IntPtr]$w.Current.NativeWindowHandle
    break
  }
  if ($hwnd -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 150
}
if ($hwnd -eq [IntPtr]::Zero) { Write-Output "NO_WINDOW"; exit 2 }
$rect = New-Object WinSeq+RECT
[void][WinSeq]::GetWindowRect($hwnd, [ref]$rect)
$width = $rect.Right - $rect.Left; $height = $rect.Bottom - $rect.Top
Write-Output "WINDOW hwnd=$hwnd w=$width h=$height"
$startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$frames = @()
$i = 0
$interval = [int](1000 / $Fps)
$lastCapture = 0
while ([WinSeq]::IsWindow($hwnd)) {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($now - $startedAt -ge ($MaxSeconds * 1000)) { break }
  if ($now - $lastCapture -lt $interval) { Start-Sleep -Milliseconds 8; continue }
  $lastCapture = $now
  $i++
  $file = Join-Path $OutDir ("frame_{0:D5}.png" -f $i)
  $bmp = New-Object System.Drawing.Bitmap $width, $height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  $ok = [WinSeq]::PrintWindow($hwnd, $hdc, 2)
  $g.ReleaseHdc($hdc); $g.Dispose()
  if ($ok) { $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png) }
  $bmp.Dispose()
  $frames += [pscustomobject]@{ file = ("frame_{0:D5}.png" -f $i); at = $now; w = $width; h = $height }
}
$endedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$meta = [pscustomobject]@{ startedAt = $startedAt; endedAt = $endedAt; width = $width; height = $height; frames = $frames }
$meta | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $OutDir 'meta.json') -Encoding UTF8
Write-Output "CAPTURED frames=$($frames.Count) durationMs=$($endedAt - $startedAt)"
