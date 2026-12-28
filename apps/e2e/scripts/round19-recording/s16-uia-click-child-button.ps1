param([string]$Pids = "", [string]$TitlePattern = "", [string]$ButtonText = "")
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class ChildWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
}
"@
$set = @(); if ($Pids -ne "") { $set = $Pids.Split(',') | ForEach-Object { [int]$_ } }
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
foreach ($w in $wins) {
  $pid0 = $w.Current.ProcessId
  if ($set.Count -gt 0 -and ($set -notcontains $pid0)) { continue }
  if ($TitlePattern -ne "" -and ($w.Current.Name -notmatch $TitlePattern)) { continue }
  $hwnd = [IntPtr]$w.Current.NativeWindowHandle
  Write-Output "TOP hwnd=$hwnd pid=$pid0 title=$($w.Current.Name)"
  $found = $false
  $cb = [ChildWin+EnumProc]{
    param([IntPtr]$h, [IntPtr]$l)
    $sb = New-Object System.Text.StringBuilder 512
    [void][ChildWin]::GetWindowText($h, $sb, 512)
    $text = $sb.ToString()
    $cb2 = New-Object System.Text.StringBuilder 256
    [void][ChildWin]::GetClassName($h, $cb2, 256)
    $cls = $cb2.ToString()
    Write-Output "  CHILD class=$cls text=$text"
    if ($ButtonText -ne "" -and $text -eq $ButtonText) {
      [void][ChildWin]::PostMessage($h, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
      Write-Output "  CLICKED $text"
      $script:found = $true
    }
    return $true
  }
  [void][ChildWin]::EnumChildWindows($hwnd, $cb, [IntPtr]::Zero)
  if ($script:found) { Write-Output "DONE clicked" } else { Write-Output "NOTFOUND button=$ButtonText" }
}
