param([string]$Pids = "", [string]$TitlePattern = "", [string]$ClickPattern = "")
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$set = @(); if ($Pids -ne "") { $set = $Pids.Split(',') | ForEach-Object { [int]$_ } }
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
$done = $false
foreach ($w in $wins) {
  $pid0 = $w.Current.ProcessId
  if ($set.Count -gt 0 -and ($set -notcontains $pid0)) { continue }
  if ($TitlePattern -ne "" -and ($w.Current.Name -notmatch $TitlePattern)) { continue }
  $all = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($e in $all) {
    $nm = $e.Current.Name
    $ct = $e.Current.ControlType.ProgrammaticName
    if ($ct -match 'Button' -and $nm -match $ClickPattern) {
      $p = $e.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
      $p.Invoke()
      Write-Output "INVOKED pid=$pid0 title=$($w.Current.Name) button=$nm"
      $done = $true
      break
    }
  }
  if ($done) { break }
}
if (-not $done) { Write-Output "NOTFOUND pattern=$ClickPattern" }
