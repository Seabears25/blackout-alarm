# Blackout Alarm click tracker — Windows UI Automation probe.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File win-uia.ps1 -X 100 -Y 200
# Prints one line of JSON: { altText, elementText, isPassword, windowTitle, appName }
# altText = accessible name (UIA Name). elementText = Value pattern value, else
# legacy accessible value/description. Password fields report isPassword=true
# and no text at all.
param([int]$X, [int]$Y)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$result = [ordered]@{ altText = ''; elementText = ''; isPassword = $false; windowTitle = ''; appName = '' }

$point = New-Object System.Windows.Point($X, $Y)
$el = [System.Windows.Automation.AutomationElement]::FromPoint($point)
if ($null -ne $el) {
  $current = $el.Current
  $result.isPassword = [bool]$current.IsPassword
  if (-not $result.isPassword) {
    $result.altText = [string]$current.Name
    $valuePattern = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
      $result.elementText = [string]$valuePattern.Current.Value
    }
    if (-not $result.elementText) {
      $legacy = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern, [ref]$legacy)) {
        $result.elementText = [string]$legacy.Current.Value
        if (-not $result.elementText) { $result.elementText = [string]$legacy.Current.Description }
      }
    }
  }
  # Walk up to the top-level window for title + process name.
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
