param([string]$CpptoolsDirectory)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
$code=Join-Path (Split-Path -Parent (Split-Path -Parent (Get-Command code.cmd).Source)) 'Code.exe'
if(!(Test-Path -LiteralPath $code)){throw "Installed Code.exe not found"}
$run=Join-Path ([IO.Path]::GetTempPath()) ('source-insight-host-' + [Guid]::NewGuid().ToString('N'))
$profile=Join-Path $run 'profile'
$user=Join-Path $profile 'User'
$ext=Join-Path $run 'extensions'
$report=Join-Path $run 'report.json'
New-Item -ItemType Directory -Path $user,$ext -Force|Out-Null
[IO.File]::WriteAllText((Join-Path $user 'settings.json'),'{"telemetry.telemetryLevel":"off","extensions.autoUpdate":false,"extensions.autoCheckUpdates":false,"workbench.startupEditor":"none"}')
$flags=@('--new-window','--skip-welcome','--skip-release-notes','--disable-workspace-trust',
  ('--user-data-dir="' + $profile + '"'),('--extensions-dir="' + $ext + '"'),
  ('--extensionDevelopmentPath="' + $root + '"'),
  ('--extensionTestsPath="' + (Join-Path $PSScriptRoot 'vscode-smoke.cjs') + '"'),
  ('"' + (Join-Path $PSScriptRoot 'fixture') + '"'))
if($CpptoolsDirectory){
 $cpp=Get-Item -LiteralPath $CpptoolsDirectory -ErrorAction Stop
 if(!$cpp.PSIsContainer -or $cpp.Name -notmatch '^ms-vscode\.cpptools-'){throw 'Expected one installed Microsoft C/C++ extension directory'}
 Copy-Item -LiteralPath $cpp.FullName -Destination $ext -Recurse
 $env:SI_SMOKE_REAL_PROVIDER='1'
}else{
 $flags=@('--disable-extensions')+$flags
 $env:SI_SMOKE_REAL_PROVIDER='0'
}
$env:SI_SMOKE_OUTPUT=$report
$process=Start-Process -FilePath $code -ArgumentList $flags -WindowStyle Hidden -PassThru
"Isolated test host pid $($process.Id); logs $run"
if(!$process.WaitForExit(105000)){throw "Isolated test host still running; inspect only pid $($process.Id) under $run"}
if(!(Test-Path -LiteralPath $report)){throw "VS Code test host did not produce report (exit $($process.ExitCode)); inspect $run"}
Get-Content -LiteralPath $report -Raw
$result=Get-Content -LiteralPath $report -Raw|ConvertFrom-Json
if(!$result.ok -or $process.ExitCode){exit 1}
