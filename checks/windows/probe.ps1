# SPDX-License-Identifier: PolyForm-Shield-1.0.0
# Copyright 2026 Hard Keel (https://hardkeel.com)
# Reads what a Hard Keel app has put on this Windows computer and writes it as JSON. It only reads.
#   -Mode state     the app's program, Installed apps entry, update task, shortcuts and update folder
#   -Mode snapshot  the names of everything in the places an installer can write, to compare before and after
#   -Mode tree      every file under the app's folder with its size and SHA-256
param(
  [Parameter(Mandatory = $true)][ValidateSet('state', 'snapshot', 'tree')][string]$Mode,
  [ValidateSet('Breakwater', 'Benthic')][string]$Name = 'Breakwater',
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$root = Join-Path $env:ProgramFiles 'Hard Keel'
$appDir = Join-Path $root $Name
$exe = Join-Path $appDir "$Name.exe"
$updates = Join-Path (Join-Path $root 'Updates') $Name
$taskPath = '\Hard Keel\'
$taskName = "$Name update"

function Names($path) {
  if (-not (Test-Path -LiteralPath $path)) { return @() }
  return @(Get-ChildItem -LiteralPath $path -Force -Name -ErrorAction SilentlyContinue)
}
function KeyNames($path) {
  if (-not (Test-Path -LiteralPath $path)) { return @() }
  return @(Get-ChildItem -LiteralPath $path -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName })
}
function ValueNames($path) {
  if (-not (Test-Path -LiteralPath $path)) { return @() }
  $k = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
  if (-not $k) { return @() }
  return @($k.GetValueNames() | ForEach-Object { "$_ = $($k.GetValue($_))" })
}
$uninstallRoots = @(
  @{ hive = 'HKLM'; path = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall' },
  @{ hive = 'HKLM32'; path = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' },
  @{ hive = 'HKCU'; path = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' }
)
function Uninstalls {
  $list = @()
  foreach ($r in $uninstallRoots) {
    if (-not (Test-Path $r.path)) { continue }
    foreach ($k in (Get-ChildItem $r.path -ErrorAction SilentlyContinue)) {
      $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue
      if (-not $p -or -not $p.DisplayName) { continue }
      $list += [pscustomobject]@{
        hive = $r.hive; key = $k.PSChildName; name = [string]$p.DisplayName; version = [string]$p.DisplayVersion
        publisher = [string]$p.Publisher; location = [string]$p.InstallLocation
        quiet = [string]$p.QuietUninstallString; uninstall = [string]$p.UninstallString
      }
    }
  }
  return $list
}
function Shortcuts {
  $places = @(
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:PUBLIC 'Desktop'),
    [Environment]::GetFolderPath('Desktop')
  )
  $found = @()
  $shell = New-Object -ComObject WScript.Shell
  foreach ($p in $places) {
    if (-not $p -or -not (Test-Path -LiteralPath $p)) { continue }
    foreach ($f in (Get-ChildItem -LiteralPath $p -Recurse -Filter *.lnk -Force -ErrorAction SilentlyContinue)) {
      $target = ''
      try { $target = $shell.CreateShortcut($f.FullName).TargetPath } catch {}
      if ($f.FullName -match 'Hard Keel|Breakwater|Benthic' -or $target -match 'Hard Keel') {
        $found += [pscustomobject]@{ path = $f.FullName; target = [string]$target }
      }
    }
  }
  return $found
}

if ($Mode -eq 'state') {
  $state = [ordered]@{ name = $Name; exe = $exe; exeExists = (Test-Path -LiteralPath $exe -PathType Leaf) }
  if ($state.exeExists) {
    $vi = (Get-Item -LiteralPath $exe).VersionInfo
    $state.productVersion = [string]$vi.ProductVersion
    $state.fileVersion = [string]$vi.FileVersion
    $state.companyName = [string]$vi.CompanyName
    $state.productName = [string]$vi.ProductName
    try { $state.signature = [string](Get-AuthenticodeSignature -LiteralPath $exe).Status } catch { $state.signature = 'unread' }
  }
  $state.programs = @(if (Test-Path -LiteralPath $appDir) { Get-ChildItem -LiteralPath $appDir -Filter *.exe -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } })
  $state.uninstall = @(Uninstalls | Where-Object { $_.name -like "Hard Keel | $Name*" -or $_.location -like "*\Hard Keel\$Name*" })
  $state.shortcuts = @(Shortcuts | Where-Object { $_.path -match $Name -or $_.target -match "\\$Name\\" })

  $task = [ordered]@{ exists = $false }
  $t = Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue
  if ($t) {
    $task.exists = $true
    $task.state = [string]$t.State
    $task.userId = [string]$t.Principal.UserId
    $task.runLevel = [string]$t.Principal.RunLevel
    $task.execute = [string]$t.Actions[0].Execute
    $task.arguments = [string]$t.Actions[0].Arguments
    $task.actions = @($t.Actions).Count
    $task.triggers = @($t.Triggers | ForEach-Object { $_.CimClass.CimClassName })
    $task.author = [string]$t.Author
    try {
      $svc = New-Object -ComObject Schedule.Service
      $svc.Connect()
      $task.sddl = [string]$svc.GetFolder('\Hard Keel').GetTask($taskName).GetSecurityDescriptor(4)
    } catch { $task.sddl = '' }
    $info = Get-ScheduledTaskInfo -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue
    if ($info) { $task.lastResult = [int64]$info.LastTaskResult; $task.lastRun = [string]$info.LastRunTime; $task.nextRun = [string]$info.NextRunTime }
  }
  $state.task = $task

  $up = [ordered]@{ dir = $updates; exists = (Test-Path -LiteralPath $updates) }
  if ($up.exists) {
    $up.files = @(Get-ChildItem -LiteralPath $updates -Force -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name) ($($_.Length))" })
    $sf = Join-Path $updates 'status.json'
    if (Test-Path -LiteralPath $sf) { $up.status = [string](Get-Content -LiteralPath $sf -Raw -ErrorAction SilentlyContinue) }
    $lf = Join-Path $updates 'update-log.txt'
    if (Test-Path -LiteralPath $lf) { $up.log = @(Get-Content -LiteralPath $lf -Tail 12 -ErrorAction SilentlyContinue) }
    $up.rights = @(icacls $updates 2>$null | Where-Object { $_ -and $_ -notmatch '^Successfully' } | ForEach-Object { ([string]$_).Trim() })
  }
  $state.updates = $up
  $state.folderRights = @(if (Test-Path -LiteralPath $appDir) { icacls $appDir 2>$null | Where-Object { $_ -and $_ -notmatch '^Successfully' } | ForEach-Object { ([string]$_).Trim() } })
  $state.processes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq "$Name.exe" -or ($_.ExecutablePath -and $_.ExecutablePath -like '*\Hard Keel\*') } | ForEach-Object { "$($_.Name) session $($_.SessionId) $($_.CommandLine)" })
  $state | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $Out -Encoding UTF8
  exit 0
}

if ($Mode -eq 'tree') {
  $files = @()
  if (Test-Path -LiteralPath $appDir) {
    foreach ($f in (Get-ChildItem -LiteralPath $appDir -Recurse -File -Force -ErrorAction SilentlyContinue)) {
      $h = ''
      try { $h = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLower() } catch {}
      $files += [pscustomobject]@{ path = $f.FullName.Substring($appDir.Length + 1); size = $f.Length; sha256 = $h }
    }
  }
  [pscustomobject]@{ dir = $appDir; files = $files } | ConvertTo-Json -Depth 4 -Compress | Set-Content -LiteralPath $Out -Encoding UTF8
  exit 0
}

# snapshot: names only, in every place an installer, an app or the update task can leave something.
$sysProfile = Join-Path $env:SystemRoot 'System32\config\systemprofile\AppData'
$dirs = [ordered]@{
  'Program Files' = $env:ProgramFiles
  'Program Files (x86)' = ${env:ProgramFiles(x86)}
  'Program Files\Hard Keel' = $root
  'ProgramData' = $env:ProgramData
  'AppData\Roaming' = $env:APPDATA
  'AppData\Local' = $env:LOCALAPPDATA
  'AppData\Local\Programs' = (Join-Path $env:LOCALAPPDATA 'Programs')
  'System account AppData\Roaming' = (Join-Path $sysProfile 'Roaming')
  'System account AppData\Local' = (Join-Path $sysProfile 'Local')
  'Start menu (everyone)' = (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')
  'Start menu (this person)' = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
  'Desktop (everyone)' = (Join-Path $env:PUBLIC 'Desktop')
  'Desktop (this person)' = [Environment]::GetFolderPath('Desktop')
  'Startup folder (everyone)' = (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Startup')
  'Startup folder (this person)' = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup')
  'Documents' = [Environment]::GetFolderPath('MyDocuments')
}
$snap = [ordered]@{ taken = (Get-Date).ToUniversalTime().ToString('s') + 'Z'; places = [ordered]@{} }
foreach ($k in $dirs.Keys) { if ($dirs[$k]) { $snap.places[$k] = @(Names $dirs[$k]) } }
if (Test-Path -LiteralPath $root) {
  $snap.places['Program Files\Hard Keel (all files)'] = @(Get-ChildItem -LiteralPath $root -Recurse -Depth 2 -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName.Substring($root.Length + 1) })
} else { $snap.places['Program Files\Hard Keel (all files)'] = @() }

$keys = [ordered]@{
  'Registry: HKLM\Software' = 'HKLM:\Software'
  'Registry: HKLM\Software (32-bit)' = 'HKLM:\Software\WOW6432Node'
  'Registry: HKCU\Software' = 'HKCU:\Software'
  'Registry: system account Software' = 'Registry::HKEY_USERS\.DEFAULT\Software'
  'Registry: HKCU\Software\Classes' = 'HKCU:\Software\Classes'
  'Registry: App Paths' = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths'
  'Registry: services' = 'HKLM:\SYSTEM\CurrentControlSet\Services'
}
foreach ($k in $keys.Keys) { $snap.places[$k] = @(KeyNames $keys[$k]) }
$vals = [ordered]@{
  'Starts with Windows (everyone)' = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'
  'Starts with Windows (everyone, 32-bit)' = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'
  'Starts with Windows (this person)' = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  'Starts with Windows, once (this person)' = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
  'Firewall rules' = 'HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules'
}
foreach ($k in $vals.Keys) { $snap.places[$k] = @(ValueNames $vals[$k]) }
$snap.places['Installed apps'] = @(Uninstalls | ForEach-Object { "$($_.hive): $($_.name) $($_.version) [$($_.key)] at $($_.location)" })
$snap.places['Scheduled tasks'] = @(Get-ScheduledTask -ErrorAction SilentlyContinue | ForEach-Object { "$($_.TaskPath)$($_.TaskName)" })
$tf = @()
try {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $tf = @($svc.GetFolder('\').GetFolders(0) | ForEach-Object { $_.Path })
} catch {}
$snap.places['Scheduled task folders'] = $tf
$snap.places['Shortcuts to Hard Keel'] = @(Shortcuts | ForEach-Object { "$($_.path) -> $($_.target)" })
$snap.places['Running programs from Hard Keel'] = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -like '*\Hard Keel\*' } | ForEach-Object { "$($_.Name) session $($_.SessionId)" })
# Registry keys that point into Hard Keel's folder under any name (installers key themselves by an id, not a name).
$pointing = @()
foreach ($p in 'HKLM:\Software', 'HKLM:\Software\WOW6432Node', 'HKCU:\Software') {
  foreach ($k in (Get-ChildItem -LiteralPath $p -ErrorAction SilentlyContinue)) {
    try {
      foreach ($n in $k.GetValueNames()) {
        $v = [string]$k.GetValue($n)
        if ($v -match 'Hard Keel|hardkeel') { $pointing += "$($k.Name) : $n = $v"; break }
      }
    } catch {}
  }
}
$snap.places['Registry keys that point at Hard Keel'] = $pointing
$snap | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $Out -Encoding UTF8
exit 0
