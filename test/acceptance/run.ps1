param(
 [Parameter(Mandatory=$true)][string]$ProductVsix,
 [Parameter(Mandatory=$true)][string]$ExpectedPackageSha256,
 [Parameter(Mandatory=$true)][string]$ClangdExecutable,
 [Parameter(Mandatory=$true)][string]$ClangdVsix,
 [switch]$Ui,
 [string]$PlaywrightDirectory
)
$ErrorActionPreference='Stop'
$base=$PSScriptRoot
$packaged=(Resolve-Path -LiteralPath $ProductVsix).ProviderPath
$clangd=(Resolve-Path -LiteralPath $ClangdExecutable).ProviderPath
$provider=(Resolve-Path -LiteralPath $ClangdVsix).ProviderPath
if((Get-FileHash -LiteralPath $packaged).Hash -ne $ExpectedPackageSha256){throw 'Product VSIX hash does not match the expected test package'}
if((Get-FileHash -LiteralPath $provider).Hash -ne '7137240a84b7948b07f58cd99b3d1961f5e6223e92641521ce422588f422c42a'){throw 'Expected official clangd VSIX 0.6.0'}
$v=& $clangd --version
if($LASTEXITCODE -or $v[0] -notlike 'clangd version 22.1.6*'){throw 'Expected clangd 22.1.6'}
if($Ui){
 if(!$PlaywrightDirectory -or !(Test-Path -LiteralPath (Join-Path $PlaywrightDirectory 'package.json'))){throw 'Provide a local Playwright package directory for UI testing'}
 $env:SI_TEST_PLAYWRIGHT=(Resolve-Path -LiteralPath $PlaywrightDirectory).ProviderPath
}
$run=Join-Path ([IO.Path]::GetTempPath()) ('source-insight-installed-' + [Guid]::NewGuid().ToString('N'))
$profile=Join-Path $run 'profile'
$ext=Join-Path $run 'extensions'
$qa=Join-Path $run 'qa'
$user=Join-Path $profile 'User'
$fixture=Join-Path $qa 'fixture'
New-Item -ItemType Directory -Path $qa,$user,$ext -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $base 'fixture') -Destination $fixture -Recurse
Copy-Item -LiteralPath (Join-Path $base 'acceptance.cjs') -Destination (Join-Path $qa 'acceptance.cjs')
$utf=[Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText((Join-Path $qa 'package.json'),'{"name":"source-insight-acceptance","publisher":"local-qa","version":"0.0.1","engines":{"vscode":"^1.90.0"},"main":"./extension.js"}',$utf)
[IO.File]::WriteAllText((Join-Path $qa 'extension.js'),'module.exports={activate(){}};',$utf)
$config=[ordered]@{'clangd.path'=$clangd;'clangd.checkUpdates'=$false;'clangd.detectExtensionConflicts'=$false;'clangd.arguments'=@('--background-index','--enable-config=false','--clang-tidy=false');'telemetry.telemetryLevel'='off';'extensions.autoUpdate'=$false;'extensions.autoCheckUpdates'=$false;'workbench.startupEditor'='none'}
[IO.File]::WriteAllText((Join-Path $user 'settings.json'),(ConvertTo-Json -InputObject $config -Depth 7),$utf)
$commands=@(Get-ChildItem -LiteralPath $fixture -File | Where-Object Extension -in '.c','.cpp' | ForEach-Object {
 $isC=$_.Extension -eq '.c'
 $language=if($isC){'c'}else{'c++'}
 $std=if($isC){'-std=c11'}else{'-std=c++17'}
 [ordered]@{ directory=$fixture; file=$_.FullName; arguments=@('clang','-x',$language,$std,'-fsyntax-only',$_.FullName) }
})
[IO.File]::WriteAllText((Join-Path $fixture 'compile_commands.json'),(ConvertTo-Json -InputObject $commands -Depth 7),$utf)
"ACCEPTANCE_RUN=$run"
foreach($path in $packaged,$provider){
 & code.cmd --user-data-dir $profile --extensions-dir $ext --install-extension $path
 if($LASTEXITCODE){throw 'Isolated VSIX install failed'}
}
& code.cmd --user-data-dir $profile --extensions-dir $ext --list-extensions --show-versions
if($LASTEXITCODE){throw 'Isolated extension list failed'}
$code=Join-Path (Split-Path -Parent (Split-Path -Parent (Get-Command code.cmd).Source)) 'Code.exe'
$flags=@('--new-window','--skip-welcome','--skip-release-notes','--disable-workspace-trust',
  ('--user-data-dir="' + $profile + '"'),('--extensions-dir="' + $ext + '"'),
  ('--extensionDevelopmentPath="' + $qa + '"'),
  ('--extensionTestsPath="' + (Join-Path $qa 'acceptance.cjs') + '"'),
  ('"' + $fixture + '"'))
$env:SI_ACCEPTANCE_RUN=$run
$env:SI_ACCEPTANCE_UI=if($Ui){'1'}else{'0'}
if($Ui){$flags=@('--remote-debugging-address=127.0.0.1','--remote-debugging-port=0')+$flags}
$p=Start-Process -FilePath $code -ArgumentList $flags -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'stdout.log') -RedirectStandardError (Join-Path $run 'stderr.log')
"Isolated VS Code PID=$($p.Id)"
$web=$null
if($Ui){
 if(!(Test-Path -LiteralPath (Join-Path $PlaywrightDirectory 'package.json'))){throw 'Playwright path required for isolated UI test'}
 $env:SI_TEST_PLAYWRIGHT=(Resolve-Path -LiteralPath $PlaywrightDirectory).ProviderPath
 $driver=Join-Path $base 'webview-acceptance.cjs'
 $web=Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList @(('"' + $driver + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $run 'ui-stdout.log') -RedirectStandardError (Join-Path $run 'ui-stderr.log')
}
$until=(Get-Date).AddMinutes(2)
while((Get-Date) -lt $until -and !$p.HasExited){
 $state=Join-Path $run 'semantic.json'
 if(Test-Path -LiteralPath $state){
  try{$v=Get-Content -LiteralPath $state -Raw|ConvertFrom-Json}catch{$v=$null}
  if($null -ne $v.ok){break}
 }
 Start-Sleep -Milliseconds 400
}
$state=Join-Path $run 'semantic.json'
if(!(Test-Path -LiteralPath $state)){throw "No report; inspect only own $run"}
Get-Content -LiteralPath $state -Raw
$v=Get-Content -LiteralPath $state -Raw|ConvertFrom-Json
if(!$v.ok){exit 1}
if($web){
 if(!$web.WaitForExit(10000)){throw 'Isolated Webview driver did not exit'}
 Get-Content -LiteralPath (Join-Path $run 'ui.json') -Raw
 if($web.ExitCode -ne 0){throw 'UI driver failed'}
}
if(!$p.WaitForExit(10000)){Write-Warning "Own test host has not yet exited: $($p.Id); no process touched"}
