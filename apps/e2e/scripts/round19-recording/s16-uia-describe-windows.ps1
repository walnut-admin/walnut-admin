param([string]$Pids = "", [string]$TitlePattern = "")
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$set = @(); if ($Pids -ne "") { $set = $Pids.Split(',') | ForEach-Object { [int]$_ } }
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
foreach ($w in $wins) {
  $pid0 = $w.Current.ProcessId
  if ($set.Count -gt 0 -and ($set -notcontains $pid0)) { continue }
  if ($TitlePattern -ne "" -and ($w.Current.Name -notmatch $TitlePattern)) { continue }
  Write-Output "WIN pid=$pid0 class=$($w.Current.ClassName) name=$($w.Current.Name) hwnd=$($w.Current.NativeWindowHandle)"
  $all = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $n = 0
  foreach ($e in $all) {
    $nm = $e.Current.Name; $ct = $e.Current.ControlType.ProgrammaticName
    if ($nm -and ($ct -match 'Button|Text|CheckBox')) {
      Write-Output "  [$ct] $nm"
      $n++; if ($n -ge 40) { break }
    }
  }
}
