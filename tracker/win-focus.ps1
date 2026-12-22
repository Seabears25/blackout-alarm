# Blackout Alarm click tracker — Windows focused-element probe.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File win-focus.ps1
# Prints one line of JSON: { isPassword, value, name, windowTitle, appName }
# Used for OnChange snapshots and password-field detection for key tracking.
# Password fields report isPassword=true and no value/name text.
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$result = [ordered]@{ isPassword = $false; value = ''; name = ''; windowTitle = ''; appName = '' }

$el = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($null -ne $el) {
  $current = $el.Current
  $result.isPassword = [bool]$current.IsPassword
  if (-not $result.isPassword) {
    $result.name = [string]$current.Name
    $valuePattern = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
      $result.value = [string]$valuePattern.Current.Value
    }
    if (-not $result.value) {
      $textPattern = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$textPattern)) {
        $result.value = [string]$textPattern.DocumentRange.GetText(2000)
      }
    }
  }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $node = $el
  $top = $el
  while ($null -ne $node) {
    $top = $node
    $node = $walker.GetParent($node)
    if ($null -ne $node -and $node -eq [System.Windows.Automation.AutomationElement]::RootElement) { break }
  }
  $result.windowTitle = [string]$top.Current.Name
  $procId = $top.Current.ProcessId
  if ($procId) {
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if ($null -ne $proc) { $result.appName = [string]$proc.ProcessName }
  }
}

$result | ConvertTo-Json -Compress
