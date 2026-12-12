[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$Directory)

$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath("$PSScriptRoot\..\..")
$cli = (Get-Item -LiteralPath "$PSScriptRoot\backup.mjs").FullName
$node = (Get-Command node.exe -CommandType Application -TotalCount 1).Source
if ($Directory -notmatch '^[A-Za-z]:[\\/]' -or ![IO.Directory]::Exists($Directory)) {
  throw 'Specify an existing, absolute private directory on a local drive.'
}
$dir = [IO.Path]::GetFullPath($Directory).TrimEnd('\')
if ($dir.Length -eq 2 -or $dir -eq $repo -or $dir.StartsWith("$repo\", [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Use a dedicated private directory outside the Hub repository.'
}
# Task Scheduler expands environment variables even in quoted arguments.
if ("$node$cli$dir".Contains('%')) { throw 'Scheduled paths cannot contain %.' }

$jobs = @(
  @{ Name = 'ColmapView Hub Backup'; Command = 'create'; Hours = @(3) }
  @{ Name = 'ColmapView Hub Backup Freshness'; Command = 'check'; Hours = @(4, 10, 16, 22) }
)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$folder = $service.GetFolder('\')
$existing = $folder.GetTasks(1) | ForEach-Object { $_.Name } # Include hidden tasks.
foreach ($job in $jobs) {
  if ($existing -contains $job.Name) { throw "Task already exists: $($job.Name)" }
}

foreach ($job in $jobs) {
  $task = $service.NewTask(0)
  $task.Principal.UserId = $user
  $task.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN
  $task.Principal.RunLevel = 0 # Least privilege
  $task.Settings.StartWhenAvailable = $true
  $task.Settings.MultipleInstances = 2 # TASK_INSTANCES_IGNORE_NEW
  $action = $task.Actions.Create(0) # TASK_ACTION_EXEC
  $action.Path = $node
  $action.WorkingDirectory = $repo
  $action.Arguments = '"{0}" {1} --dir "{2}"' -f $cli, $job.Command, $dir
  $times = foreach ($hour in $job.Hours) {
    $start = [DateTime]::Today.AddHours($hour)
    if ($start -le [DateTime]::Now) { $start = $start.AddDays(1) }
    $trigger = $task.Triggers.Create(2) # TASK_TRIGGER_DAILY
    $trigger.DaysInterval = 1
    $trigger.StartBoundary = $start.ToString('s')
    $start.ToString('HH:mm')
  }
  $plan = 'daily at {0} local: "{1}" {2}' -f ($times -join ', '), $action.Path, $action.Arguments
  if ($PSCmdlet.ShouldProcess($job.Name, "Register $plan")) {
    # TASK_CREATE only: never update a task created since the preflight.
    $null = $folder.RegisterTaskDefinition($job.Name, $task, 2, $user, $null, 3, $null)
  }
}
