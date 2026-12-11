# CI (Windows): install the cockpit the way a user does, by running
# install-eml-cockpit.cmd (which runs install.ps1), from release assets packed
# from this checkout and with no Node on PATH: the installer brings its own.
# Then check the autostart and remove it again. Needs `pnpm build`, the
# frontend and the eml-cockpit build.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$assets = Join-Path ([System.IO.Path]::GetTempPath()) ('eml-assets-' + [System.IO.Path]::GetRandomFileName())
$homeDir = Join-Path ([System.IO.Path]::GetTempPath()) ('eml-home-' + [System.IO.Path]::GetRandomFileName())
New-Item -ItemType Directory -Force -Path $assets | Out-Null

# every release asset, as pack-release.sh makes them: SHA256SUMS lists more than install.ps1 installs
foreach ($pkg in 'packages\mcp-server', 'cockpit\host', 'packages\protocol') {
  Push-Location (Join-Path $root $pkg)
  try { & pnpm pack --pack-destination $assets | Out-Null; if ($LASTEXITCODE -ne 0) { throw "pnpm pack failed in $pkg" } }
  finally { Pop-Location }
}
$lines = Get-ChildItem -LiteralPath $assets -Filter '*.tgz' | ForEach-Object {
  "$((Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLower())  $($_.Name)"
}
Set-Content -LiteralPath (Join-Path $assets 'SHA256SUMS') -Value $lines -Encoding ASCII

$env:EML_FROM = $assets
$env:EML_COCKPIT_HOME = $homeDir
$env:COCKPIT_PORT = '4399'
$env:EML_NO_OPEN = '1'
$env:EML_NO_PAUSE = '1'
$node = Join-Path $homeDir 'node\current\node.exe'
$entry = Join-Path $homeDir 'app\current\node_modules\eml-cockpit\dist\index.js'

# The sign-in bodies (install.ps1 SignInBody): without EML_INVITE just email (and code), with it the invite too.
# The CI has no console to type into, so the installer's functions are loaded without running it.
$EmlInstallDefineOnly = $true
. (Join-Path $root 'scripts\install.ps1')
$EmlInstallDefineOnly = $false
if ((SignInBody (@{ email = 'tester@example.com' }) $null) -ne (@{ email = 'tester@example.com' } | ConvertTo-Json -Compress)) { throw 'the signin body without an invite is not just the email' }
if ((SignInBody (@{ email = 'tester@example.com'; code = '123456' }) $null) -ne (@{ email = 'tester@example.com'; code = '123456' } | ConvertTo-Json -Compress)) { throw 'the verify body without an invite is not just email and code' }
$withInvite = SignInBody (@{ email = 'friend@example.com'; code = '123456' }) 'K7M2Q9XA' | ConvertFrom-Json
if ($withInvite.invite -ne 'K7M2Q9XA' -or $withInvite.email -ne 'friend@example.com' -or $withInvite.code -ne '123456') { throw 'the verify body does not carry the invite' }
if ((SignInBody (@{ email = 'friend@example.com' }) 'K7M2Q9XA' | ConvertFrom-Json).invite -ne 'K7M2Q9XA') { throw 'the signin body does not carry the invite' }
# A refused code check (install.ps1 VerifyRefusal): a wrong code is typed again, a 403 with an invite says the
# invite is used up or not valid, any other status ends the install with it.
if ($null -ne (VerifyRefusal 401 'K7M2Q9XA')) { throw 'a wrong code ends the install instead of asking again' }
if ((VerifyRefusal 403 'K7M2Q9XA') -notmatch '^this invite is used up or not valid\. Ask the person who invited you for a new link') { throw 'a used-up or unknown invite does not say so' }
if ((VerifyRefusal 403 $null) -notmatch 'error 403') { throw 'a 403 without an invite is not reported as the status' }
if ((VerifyRefusal 500 'K7M2Q9XA') -notmatch 'error 500') { throw 'another status is not reported' }
# A refused install code (install.ps1 InstallCodeRefusal): expired or used says where to get a new one; a server
# error says to try again.
if ((InstallCodeRefusal 410) -notmatch '^this install command has expired or was already used') { throw 'an expired install code does not say so' }
if ((InstallCodeRefusal 503) -notmatch 'error 503') { throw 'a server error on the install code is not reported as one' }
# A refused release list (install.ps1 ChannelRefusal): only alpha's channel_not_allowed points to beta.
if ((ChannelRefusal 'alpha' '{"error":"channel_not_allowed"}') -ne 'the alpha channel is not open to your account; run again with EML_CHANNEL=beta.') { throw 'a refused alpha channel does not point to beta' }
if ((ChannelRefusal 'beta' '{"error":"channel_not_allowed","message":"no"}') -ne 'the EML account service refused the beta channel: no') { throw "a refused beta channel does not say the service's message" }
if ((ChannelRefusal 'alpha' 'not json') -ne 'the EML account service refused the alpha channel.') { throw 'a refusal without a body does not name the channel' }

# install.ps1 in a child that is expected to stop: its stderr is captured as text, not thrown (with 'Stop' a native
# command's stderr redirected by 2>&1 is a terminating NativeCommandError). Returns the exit code and the output.
function Invoke-InstallerExpectingStop {
  $ErrorActionPreference = 'Continue'
  $lines = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\install.ps1') 2>&1 | ForEach-Object { "$_" }
  return @{ Code = $LASTEXITCODE; Out = ($lines -join "`n") }
}

try {
  # A machine without Node: nothing node-like on PATH for the installer.
  $fullPath = $env:PATH
  $env:PATH = ($env:PATH -split ';' | Where-Object { $_ -and $_ -notmatch 'node|npm|pnpm' }) -join ';'
  if (Get-Command node.exe -ErrorAction SilentlyContinue) { throw 'node is still on PATH for the test' }
  & cmd.exe /d /c (Join-Path $root 'scripts\install-eml-cockpit.cmd')
  $code = $LASTEXITCODE
  $env:PATH = $fullPath
  if ($code -ne 0) { throw "install-eml-cockpit.cmd failed ($code)" }

  if (-not (Test-Path $node)) { throw "the installer brought no Node ($node)" }
  Write-Host "cockpit's own node: $(& $node -v)"
  if ((Get-Content -LiteralPath (Join-Path $homeDir 'service\run.ps1') -Raw) -notmatch [regex]::Escape('node\current\node.exe')) { throw 'the autostart does not run the cockpit''s own node' }

  $status = & $node $entry service status | Out-String
  Write-Host $status
  if ($status -notmatch 'installed: yes' -or $status -notmatch 'running:\s+yes' -or $status -notmatch 'port 4399: responds') { throw 'the autostart is not installed and running' }
  if (-not (Test-Path (Join-Path $homeDir 'host.log'))) { throw 'the host writes no log' }
  Write-Host "--- host.log ---"; Get-Content -LiteralPath (Join-Path $homeDir 'host.log') -Tail 15

  # Again: an installed and registered cockpit is left as it is.
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\install.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'a second install.ps1 run failed' }

  & $node $entry service uninstall
  Start-Sleep -Seconds 3
  $client = New-Object System.Net.Sockets.TcpClient
  $stillUp = $true
  try { $client.Connect('127.0.0.1', 4399) } catch { $stillUp = $false } finally { $client.Close() }
  if ($stillUp) { throw 'the host still runs after service uninstall' }
  $left = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'EML Cockpit 4399' -ErrorAction SilentlyContinue
  if ($left) { throw 'the Run key value is still there after service uninstall' }

  # The account path: release list and downloads through the account service
  # (scripts/fake-account-service.mjs serves the same assets to the login emla_test).
  $fake = Start-Process -FilePath 'node' -ArgumentList "`"$(Join-Path $root 'scripts\fake-account-service.mjs')`"", "`"$assets`"", '4390' -NoNewWindow -PassThru
  try {
    Start-Sleep -Seconds 2
    Remove-Item Env:\EML_FROM
    $env:EML_ACCOUNT_URL = 'http://127.0.0.1:4390'
    $homeDir = Join-Path ([System.IO.Path]::GetTempPath()) ('eml-home-' + [System.IO.Path]::GetRandomFileName())
    $env:EML_COCKPIT_HOME = $homeDir
    $node = Join-Path $homeDir 'node\current\node.exe'
    $entry = Join-Path $homeDir 'app\current\node_modules\eml-cockpit\dist\index.js'

    # A login the service does not know gets no download.
    $env:EML_ACCOUNT_SESSION = 'emla_wrong'
    $run = Invoke-InstallerExpectingStop
    if ($run.Code -eq 0) { throw 'install.ps1 installed with a login the account service refused' }
    if ($run.Out -notmatch [regex]::Escape('your EML sign-in is no longer valid')) { throw "a refused login does not say so: $($run.Out)" }
    if (Test-Path (Join-Path $homeDir 'app\current')) { throw 'a refused login left a version behind' }

    $env:EML_ACCOUNT_SESSION = 'emla_test'
    # A channel the installer does not know is refused, and nothing is installed.
    $env:EML_CHANNEL = 'next'
    $run = Invoke-InstallerExpectingStop
    if ($run.Code -eq 0) { throw 'install.ps1 installed on the channel next' }
    if ($run.Out -notmatch [regex]::Escape("EML_CHANNEL is stable, beta or alpha, not 'next'")) { throw "an unknown channel does not say which there are: $($run.Out)" }
    if (Test-Path (Join-Path $homeDir 'app\current')) { throw 'an unknown channel left a version behind' }

    # The alpha channel is not open to this account (the service answers 403): the run stops and names beta.
    $env:EML_CHANNEL = 'alpha'
    $run = Invoke-InstallerExpectingStop
    if ($run.Code -eq 0) { throw 'install.ps1 installed from a channel the account service refused' }
    if ($run.Out -notmatch [regex]::Escape('the alpha channel is not open to your account; run again with EML_CHANNEL=beta')) { throw "a refused alpha channel does not point to beta: $($run.Out)" }
    if (Test-Path (Join-Path $homeDir 'app\current')) { throw 'a refused alpha channel left a version behind' }

    # Any other refusal of the release list says what the service said, without the beta hint.
    $env:EML_ACCOUNT_SESSION = 'emla_refused'
    $env:EML_CHANNEL = 'beta'
    $run = Invoke-InstallerExpectingStop
    if ($run.Code -eq 0) { throw 'install.ps1 installed with a release list the account service refused' }
    if ($run.Out -notmatch [regex]::Escape('the EML account service refused the beta channel: releases are not open to this account')) { throw "another refusal does not pass on the service's message: $($run.Out)" }
    if ($run.Out -match [regex]::Escape('EML_CHANNEL=beta')) { throw "another refusal points to beta: $($run.Out)" }
    $env:EML_ACCOUNT_SESSION = 'emla_test'

    # The channel's name is lower case: BETA is refused, as by install.sh.
    $env:EML_CHANNEL = 'BETA'
    $run = Invoke-InstallerExpectingStop
    if ($run.Code -eq 0) { throw 'install.ps1 installed on the channel BETA' }
    if ($run.Out -notmatch [regex]::Escape("EML_CHANNEL is stable, beta or alpha, not 'BETA'")) { throw "BETA is not refused: $($run.Out)" }

    $env:EML_CHANNEL = 'beta'
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\install.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'install.ps1 through the account service failed' }
    $account = Get-Content -LiteralPath (Join-Path $homeDir 'account') -Raw | ConvertFrom-Json
    if ($account.session -ne 'emla_test' -or $account.url -ne $env:EML_ACCOUNT_URL) { throw 'the account file does not hold the login and the service' }
    $update = Get-Content -LiteralPath (Join-Path $homeDir 'app\update.json') -Raw | ConvertFrom-Json
    if ($update.channel -ne 'beta') { throw 'the beta install did not keep the beta update channel' }
    $status = & $node $entry service status | Out-String
    if ($status -notmatch 'port 4399: responds') { throw 'the cockpit installed through the account service does not respond' }
    & $node $entry service uninstall
  } finally {
    Stop-Process -Id $fake.Id -Force -ErrorAction SilentlyContinue
  }
  Write-Host 'install test passed'
} catch {
  # What a failed run needs to be understood: the autostart's files, and the host run in the foreground.
  $service = Join-Path $homeDir 'service'
  Write-Host '--- service dir ---'; Get-ChildItem -LiteralPath $service -Force -ErrorAction SilentlyContinue | Format-Table -AutoSize | Out-String | Write-Host
  Write-Host '--- run.ps1 ---'; Get-Content -LiteralPath (Join-Path $service 'run.ps1') -ErrorAction SilentlyContinue
  Write-Host '--- Run key ---'; Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue | Format-List | Out-String | Write-Host
  if (Test-Path $entry) {
    Write-Host '--- host in the foreground (20 s) ---'
    $env:COCKPIT_PORT = '4398'
    $out = Join-Path $homeDir 'foreground.log'
    $p = Start-Process -FilePath $node -ArgumentList "`"$entry`"" -NoNewWindow -PassThru -RedirectStandardError $out -RedirectStandardOutput "$out.out"
    Start-Sleep -Seconds 20
    if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
    Get-Content -LiteralPath $out, "$out.out" -ErrorAction SilentlyContinue
  }
  throw
} finally {
  if (Test-Path (Join-Path $homeDir 'host.log')) { Write-Host '--- host.log (end) ---'; Get-Content -LiteralPath (Join-Path $homeDir 'host.log') -Tail 30 }
}
