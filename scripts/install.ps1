# Install the EML Cockpit on Windows: the one-line installer for people without
# a developer setup. The EML account service serves the installer of the newest
# release, so (in PowerShell)
#
#   irm https://account.eml-cockpit.com/install.ps1 | iex
#
# always runs the installer of the newest release (install-eml-cockpit.cmd runs
# it on a double-click). Keep this file ASCII: Windows PowerShell 5.1 reads a
# script without a BOM as ANSI. It needs nothing installed: no Node, no git, no
# GitHub account, no admin rights. It needs an EML account: it asks for the
# email, the account service mails a code, and with the account login it gets
# the release tarballs through the service. It brings the cockpit's own Node
# (the newest of the major the CI tests, from nodejs.org, checked against its
# SHASUMS256) into <home>\node\, checks the tarballs against SHA256SUMS,
# installs them into <home>\app\versions\<v>\ (the layout the in-app updater
# uses), keeps the account login in <home>\account (so the cockpit starts signed
# in) and registers the autostart (the user's Run key, `eml-cockpit service
# install`). Later updates come through the cockpit's update banner. The macOS
# and Linux twin is install.sh.
#
# Env overrides: EML_COCKPIT_HOME (default ~\.eml-cockpit), COCKPIT_PORT (4317),
# EML_VERSION (default: newest release of the channel), EML_CHANNEL (stable, the
# default; beta: earlier updates; alpha: the daily builds, for internal accounts), EML_NO_OPEN=1 (don't open
# the browser), EML_ACCOUNT_SESSION (an account login from another cockpit's
# <home>\account, for an install without a console to ask in), EML_ACCOUNT_URL
# (the account service, default https://account.eml-cockpit.com), EML_FROM (a
# folder with the release assets instead of downloading them; no sign-in, as
# in CI), EML_INVITE (the code of the invite link someone sent: it lets an
# email without an account sign up), EML_INSTALL (the one-time install code the
# website's install page puts into the command: it stands for the sign-in).
#
# Every way it can stop says, in one line, what happened and what to do next:
# the people running it are not expected to know a console.

# The Node major the cockpit runs on Windows: the one the CI tests
# (node-version in .github/workflows/ci.yml). Change both together.
$NodeMajor = 22

# A sign-in request's body: the given fields, and the invite code when there is one.
function SignInBody($fields, $invite) {
  if ($invite) { $fields.invite = $invite }
  return $fields | ConvertTo-Json -Compress
}

# Why a code check that came back with this status ends the install, or $null for a wrong code (401): the
# person types it again. A network error (status 0) is the caller's.
function VerifyRefusal($status, $invite) {
  if ($invite -and $status -eq 403) { return 'this invite is used up or not valid. Ask the person who invited you for a new link, then run the installer again with that EML_INVITE.' }
  if ($status -ne 401) { return "the EML account service has a problem right now (error $status). Try again in a few minutes." }
  return $null
}

# Whether v<version> may be installed into this home: below 0.26 never on a home the runtime model touched (a
# migration run, an agent's record, an agent marked runtime, or set up on a newer version); below 0.28.0-alpha.4 never
# on a home that runs on one folder per subscription (a layout run, subscriptions/ or chats/ there, or set up on the
# newer version: mainUse, and no migration run ever); 0.26/0.27 not while a run is unfinished. The same script as install.sh older_version_refusal,
# kept the same by a test (no double quotes: it is passed as one argument).
$olderVersionCheck = @'
const fs = require(`fs`), p = require(`path`);
const [home, v] = process.argv.slice(1);
const m = /^(\d+)\.(\d+)\./.exec(v || ``);
const minor = !m ? Infinity : Number(m[1]) > 0 ? Infinity : Number(m[2]);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, `utf8`)) } catch { return null } };
const list = (d) => { try { return fs.readdirSync(d) } catch { return [] } };
const config = read(p.join(home, `config`)) || {};
const runs = p.join(home, `backups`, `agent-runtime`);
const state = read(p.join(runs, `state.json`)) || {};
const ran = list(runs).some((d) => fs.existsSync(p.join(runs, d, `plan.json`)));
const setUpHere = Boolean(config.mainUse) && !ran;
const records = list(p.join(home, `agents`)).some((d) => fs.existsSync(p.join(home, `agents`, d, `agent.json`)));
const runtimes = (config.agents || []).some((a) => Boolean(a && a.runtime === true));
const laidOut = state.spaceSubscriptions === true || setUpHere || fs.existsSync(p.join(home, `subscriptions`)) || fs.existsSync(p.join(home, `chats`))
  || list(runs).some((d) => (read(p.join(runs, d, `plan.json`)) || {}).kind === `subscription-folders`);
const touched = laidOut || fs.existsSync(runs) || records || runtimes;
// 0.28.0-alpha.4 is the first version with one folder per subscription: alpha.0 and alpha.1 were withdrawn, and
// alpha.2 and alpha.3 are releases without them.
const knowsSubscriptionFolders = minor > 28 || (minor === 28 && !/^0\.28\.0-alpha\.[0-3]$/.test(v));
if (knowsSubscriptionFolders || !touched) process.exit(0);
const say = (text) => { console.log(text); process.exit(1) };
if (minor < 26) say(`There is no way back below 0.26; restore the home from a backup made before the update.`);
if (laidOut) say(`There is no way back to v${v} on this home: it runs on one folder per subscription. Go back by the backup made before the update: the release notes of 0.28.0-alpha.4 have the steps.`);
if (state.inProgress === true) say(`A migration run of this home is unfinished; start the newer cockpit once so it finishes, then install v${v}.`);
'@

# Why redeeming the website's install code failed with this status (anything but 200). A network error (status 0)
# is the caller's.
function InstallCodeRefusal($status) {
  if ($status -ge 500) { return "the EML account service has a problem right now (error $status). Try again in a few minutes." }
  return 'this install command has expired or was already used. Get a new one at https://eml-cockpit.com/install and run that.'
}

# Why the account service refused the channel's release list (403), from its answer's body: alpha for an account
# that is not internal points to beta; any other refusal says the service's message.
function ChannelRefusal($channel, $body) {
  $reply = $null
  try { $reply = $body | ConvertFrom-Json } catch { $reply = $null }
  if ($reply -and $reply.error -ceq 'channel_not_allowed' -and $channel -ceq 'alpha') { return 'the alpha channel is not open to your account; run again with EML_CHANNEL=beta.' }
  if ($reply -and $reply.message -is [string] -and $reply.message) { return "the EML account service refused the $channel channel: $($reply.message)" }
  return "the EML account service refused the $channel channel."
}

# Everything runs inside the function, so a download cut off halfway through runs nothing.
function Install-EmlCockpit {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'  # Invoke-WebRequest is many times slower with the bar
  # Windows PowerShell 5.1 may not offer TLS 1.2 by itself; GitHub requires it.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $accountUrl = if ($env:EML_ACCOUNT_URL) { $env:EML_ACCOUNT_URL.TrimEnd('/') } else { 'https://account.eml-cockpit.com' }
  $channel = if ($env:EML_CHANNEL) { $env:EML_CHANNEL } else { 'stable' }
  $homeDir = if ($env:EML_COCKPIT_HOME) { $env:EML_COCKPIT_HOME } else { Join-Path $env:USERPROFILE '.eml-cockpit' }
  $port = if ($env:COCKPIT_PORT) { [int]$env:COCKPIT_PORT } else { 4317 }
  $url = "http://127.0.0.1:$port"
  $app = Join-Path $homeDir 'app'
  $current = Join-Path $app 'current'
  $label = "EML Cockpit $port"

  function Say($text) { Write-Host $text -ForegroundColor White }
  function Fail($text) { throw "Installation stopped: $text" }
  function PortTaken {
    $client = New-Object System.Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $port); return $true } catch { return $false } finally { $client.Close() }
  }

  # The HTTP status of a failed web request, or 0 when none came back (a network error).
  function StatusOf($err) {
    $response = $err.Exception.Response
    if ($response) { return [int]$response.StatusCode } else { return 0 }
  }
  # The body of a failed web request: PowerShell 7 has it in ErrorDetails, Windows PowerShell 5.1 leaves it in the
  # response stream. Empty when there is none.
  function BodyOf($err) {
    if ($err.ErrorDetails -and $err.ErrorDetails.Message) { return $err.ErrorDetails.Message }
    try {
      $stream = $err.Exception.Response.GetResponseStream()
      if ($stream.CanSeek) { $stream.Position = 0 }
      return (New-Object System.IO.StreamReader($stream)).ReadToEnd()
    } catch { return '' }
  }
  function AccountUnreachable { Fail 'could not reach the EML account service. Check your internet connection and run the command again.' }
  function LoginInvalid { Fail 'your EML sign-in is no longer valid. Get a new install command at https://eml-cockpit.com/install and run that.' }
  # Where to get help when a step fails that the person cannot fix by running the command again.
  $help = 'write to hello@eml-cockpit.com and paste the lines above'

  # The account login: the email, a mailed code, and the session the service
  # hands out for them. Sets $script:email and $script:session.
  $script:email = ''
  $script:session = $env:EML_ACCOUNT_SESSION
  $invite = $env:EML_INVITE
  $installCode = $env:EML_INSTALL
  function Connect-Account {
    if ($script:session) { return }
    # The one-time install code from the website: the service trades it for the login once, within 30 minutes.
    if ($installCode) {
      try {
        $reply = Invoke-RestMethod -UseBasicParsing -Method Post -Uri "$accountUrl/v1/install/redeem" -ContentType 'application/json' -Body (@{ code = $installCode } | ConvertTo-Json -Compress)
      } catch {
        $status = StatusOf $_
        if ($status -eq 0) { AccountUnreachable }
        Fail (InstallCodeRefusal $status)
      }
      if (-not $reply.session) { Fail (InstallCodeRefusal 200) }
      $script:session = [string]$reply.session
      $script:email = [string]$reply.email
      Write-Host "  signed in as $($script:email)"
      return
    }
    if (-not [Environment]::UserInteractive) { Fail 'the installer needs a console to ask for your EML account email. Without one, set EML_ACCOUNT_SESSION to an account login (the "session" in <home>\account of a signed-in cockpit).' }
    Say 'Sign in with your EML account: your email, then the code from the mail.'
    while ($true) {
      $script:email = (Read-Host '  Email').Trim().ToLower()
      if ($script:email -match '^[^@\s]+@[^@\s]+\.[^@\s]+$') { break }
      Write-Host '  That does not look like an email address.'
    }
    try {
      Invoke-RestMethod -UseBasicParsing -Method Post -Uri "$accountUrl/v1/signin" -ContentType 'application/json' -Body (SignInBody (@{ email = $script:email }) $invite) | Out-Null
    } catch {
      if ((StatusOf $_) -eq 0) { AccountUnreachable }
      Fail "the EML account service has a problem right now (error $(StatusOf $_)). Try again in a few minutes."
    }
    Write-Host "  A 6-digit code is on its way to $($script:email) (check the spam folder too)."
    for ($tries = 1; ; $tries++) {
      $code = (Read-Host '  Code') -replace '\s', ''
      if ($code -match '^\d{6}$') {
        try {
          $reply = Invoke-RestMethod -UseBasicParsing -Method Post -Uri "$accountUrl/v1/signin/verify" -ContentType 'application/json' -Body (SignInBody (@{ email = $script:email; code = $code }) $invite)
          if ($reply.session) { $script:session = [string]$reply.session; break }
        } catch {
          $status = StatusOf $_
          if ($status -eq 0) { AccountUnreachable }
          $refusal = VerifyRefusal $status $invite
          if ($refusal) { Fail $refusal }
        }
      }
      if ($tries -ge 3) { Fail 'the code was not accepted. Run the command again for a new code; if no mail comes, ask us for an invitation.' }
      Write-Host '  That code is not valid. Check it and type it again.'
    }
    Write-Host "  signed in as $($script:email)"
  }
  # GET from the account service with the account login. A download is a
  # redirect to the file's short-lived link; the login is not sent on to it.
  function Get-FromAccount($path, $outFile) {
    try {
      $headers = @{ Authorization = "Bearer $($script:session)" }
      if ($outFile) { Invoke-WebRequest -UseBasicParsing -Headers $headers -Uri "$accountUrl$path" -OutFile $outFile; return $null }
      return Invoke-RestMethod -UseBasicParsing -Headers $headers -Uri "$accountUrl$path"
    } catch {
      $status = StatusOf $_
      if ($status -eq 401) { LoginInvalid }
      if ($status -eq 0) { AccountUnreachable }
      throw
    }
  }

  # The cockpit's own Node in <home>\node\<version>, <home>\node\current a junction
  # to it: never the user's Node (whose version or removal must not break the
  # cockpit), never on the user's PATH. Returns the path of node.exe.
  function Install-Node {
    $nodeRoot = Join-Path $homeDir 'node'
    $nodeCurrent = Join-Path $nodeRoot 'current'
    $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $arch = switch ($cpu) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { $null } }
    if (-not $arch) { Fail "this Windows ($cpu) is not supported. The cockpit needs 64-bit Windows (x64 or ARM64)." }
    try { $index = Invoke-RestMethod -UseBasicParsing -Uri 'https://nodejs.org/dist/index.json' }
    catch { Fail 'could not reach nodejs.org to download Node.js, which EML Cockpit runs on. Check your internet connection and run the command again.' }
    $release = $index | Where-Object { $_.version -like "v$NodeMajor.*" -and $_.files -contains "win-$arch-zip" } | Select-Object -First 1
    if (-not $release) { Fail "nodejs.org lists no Node.js $NodeMajor for Windows $arch." }
    $v = $release.version
    $dir = Join-Path $nodeRoot $v
    if (-not (Test-Path (Join-Path $dir 'node.exe'))) {
      Write-Host "  downloading Node.js $v ($arch)"
      $name = "node-$v-win-$arch"
      $staging = Join-Path $nodeRoot (".staging-" + [System.IO.Path]::GetRandomFileName())
      New-Item -ItemType Directory -Force -Path $staging | Out-Null
      try {
        $zip = Join-Path $staging "$name.zip"
        $sums = Join-Path $staging 'SHASUMS256.txt'
        try {
          Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$v/$name.zip" -OutFile $zip
          Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/$v/SHASUMS256.txt" -OutFile $sums
        } catch { Fail 'the download of Node.js failed. Check your internet connection and try again.' }
        $expected = $null
        foreach ($line in Get-Content -LiteralPath $sums) {
          if ($line -match "^([0-9a-f]{64})\s+$([regex]::Escape("$name.zip"))$") { $expected = $Matches[1]; break }
        }
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLower()
        if (-not $expected -or $expected -ne $actual) { Fail 'the downloaded Node.js does not match its published checksum. Nothing was installed.' }
        # tar (bsdtar, in Windows since 10 1803) unpacks zips many times faster than Expand-Archive.
        & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $zip -C $staging
        if ($LASTEXITCODE -ne 0) { Fail 'could not unpack Node.js.' }
        Move-Item -LiteralPath (Join-Path $staging $name) -Destination $dir
      } finally {
        Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
    if (Get-Item -LiteralPath $nodeCurrent -Force -ErrorAction SilentlyContinue) { [System.IO.Directory]::Delete($nodeCurrent) }
    New-Item -ItemType Junction -Path $nodeCurrent -Target $dir | Out-Null
    Write-Host "  Node.js $v ready"
    return (Join-Path $nodeCurrent 'node.exe')
  }

  # Installed and registered: nothing to do. Installed but not registered (an
  # earlier run failed at the autostart, or it was uninstalled and the brain
  # kept): register it again below instead of reinstalling.
  $registered = $null -ne (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name $label -ErrorAction SilentlyContinue)
  if ((Test-Path $current) -and $registered) {
    Say "The EML Cockpit is already installed in $homeDir."
    Write-Host 'Updates come through the cockpit itself (update banner, or Settings > About > Updates).'
    Write-Host "Open it: $url"
    return
  }
  $node = Install-Node
  # npm's own script with that node: npm.cmd needs a shell, npm.ps1 may be blocked by the execution policy.
  $npmCli = Join-Path (Split-Path $node) 'node_modules\npm\bin\npm-cli.js'
  # For this process only: npm's install scripts (node-pty's) start `node` from PATH.
  $env:PATH = (Split-Path $node) + ';' + $env:PATH

  if (-not $registered -and (PortTaken)) {
    Fail "port $port is already in use by another program (perhaps a cockpit started from a checkout). Stop it, then run the command again."
  }

  if (Test-Path $current) {
    Say "Found an installed EML Cockpit in $homeDir, registering it again ..."
  } else {
    $from = $env:EML_FROM
    $tag = $env:EML_VERSION
    if ($from) {
      $tarball = Get-ChildItem -LiteralPath $from -Filter 'eml-cockpit-*.tgz' | Select-Object -First 1
      if (-not $tarball) { Fail "no eml-cockpit-<version>.tgz in $from" }
      $tag = 'v' + ($tarball.Name -replace '^eml-cockpit-(.+)\.tgz$', '$1')
    } else {
      if ($channel -cne 'stable' -and $channel -cne 'beta' -and $channel -cne 'alpha') { Fail "EML_CHANNEL is stable, beta or alpha, not '$channel'." }
      Connect-Account
      if (-not $tag) {
        try { $list = Get-FromAccount "/v1/releases?channel=$channel" $null }
        catch {
          if ($_.Exception.Message -like 'Installation stopped:*') { throw }
          if ((StatusOf $_) -eq 403) { Fail (ChannelRefusal $channel (BodyOf $_)) }
          Fail 'could not get the list of versions from the EML account service. Try again in a few minutes.'
        }
        if ($list.releases -and $list.releases.Count -gt 0) { $tag = [string]$list.releases[0].tag } else { $tag = '' }
      }
    }
    if (-not $tag.StartsWith('v')) { $tag = "v$tag" }
    $v = $tag.Substring(1)
    if ($v -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$') { Fail "could not find the newest version (got '$tag'). Check your internet connection and run the command again." }

    Say "Installing EML Cockpit v$v into $homeDir ..."
    New-Item -ItemType Directory -Force -Path (Join-Path $app 'versions') | Out-Null
    $staging = Join-Path $app (".staging-" + [System.IO.Path]::GetRandomFileName())
    $tarballs = Join-Path $staging 'tarballs'
    New-Item -ItemType Directory -Force -Path $tarballs | Out-Null
    try {
      $names = @("eml-cockpit-$v.tgz", "engramprotocol-mcp-server-$v.tgz", 'SHA256SUMS')
      foreach ($name in $names) {
        $target = Join-Path $tarballs $name
        if ($from) {
          Copy-Item -LiteralPath (Join-Path $from $name) -Destination $target
        } else {
          Write-Host "  downloading $name"
          try { Get-FromAccount "/v1/releases/$tag/assets/$name" $target | Out-Null }
          catch {
            if ($_.Exception.Message -like 'Installation stopped:*') { throw }
            Fail "the download of $name stopped. Check your internet connection and run the command again."
          }
        }
      }
      $sums = @{}
      foreach ($line in Get-Content -LiteralPath (Join-Path $tarballs 'SHA256SUMS')) {
        if ($line -match '^([0-9a-f]{64})\s+\*?(.+)$') { $sums[$Matches[2].Trim()] = $Matches[1] }
      }
      foreach ($name in $names[0..1]) {
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $tarballs $name)).Hash.ToLower()
        if ($sums[$name] -ne $hash) { Fail 'the downloaded files do not match their checksums. Nothing was installed. Run the command again.' }
      }
      Write-Host '  checksums ok'

      Write-Host '  installing (this takes a minute)'
      Set-Content -LiteralPath (Join-Path $staging 'package.json') -Value '{ "name": "eml-cockpit-app", "private": true }' -Encoding ASCII
      Push-Location $staging
      try {
        & $node $npmCli install --no-fund --no-audit --omit=dev --loglevel=error ".\tarballs\engramprotocol-mcp-server-$v.tgz" ".\tarballs\eml-cockpit-$v.tgz"
        if ($LASTEXITCODE -ne 0) { Fail "setting up EML Cockpit failed. Run the command again; if it stops here again, $help." }
      } finally { Pop-Location }

      # The same rules as install.sh older_version_refusal and the way back (app-update.ts).
      $refusal = & $node -e $olderVersionCheck $homeDir $v
      if ($LASTEXITCODE -ne 0) { Fail "$refusal Nothing was installed." }

      $versionDir = Join-Path (Join-Path $app 'versions') $v
      if (Test-Path $versionDir) { Remove-Item -LiteralPath $versionDir -Recurse -Force }
      Move-Item -LiteralPath $staging -Destination $versionDir
    } finally {
      if (Test-Path $staging) { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue }
    }
    # `current` is a junction (no admin rights needed); Directory.Delete removes
    # the junction itself, never what it points at.
    if (Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue) { [System.IO.Directory]::Delete($current) }
    New-Item -ItemType Junction -Path $current -Target $versionDir | Out-Null
    if ($script:session) {
      # <home>\account: what the cockpit signs in with (UTF-8 without a BOM, so JSON.parse reads it).
      $json = @{ url = $accountUrl; email = $script:email; session = $script:session } | ConvertTo-Json -Compress
      $utf8 = New-Object System.Text.UTF8Encoding $false
      $tmp = Join-Path $homeDir 'account.tmp'
      [System.IO.File]::WriteAllText($tmp, $json, $utf8)
      Move-Item -LiteralPath $tmp -Destination (Join-Path $homeDir 'account') -Force
      # A beta or alpha channel stays the cockpit's update channel; an update.json already there wins.
      $updateJson = Join-Path $app 'update.json'
      if ($channel -cne 'stable' -and -not (Test-Path $updateJson)) { [System.IO.File]::WriteAllText($updateJson, "{ `"channel`": `"$channel`" }", $utf8) }
    }
  }

  $env:EML_COCKPIT_HOME = $homeDir
  $env:COCKPIT_PORT = "$port"
  & $node (Join-Path $current 'node_modules\eml-cockpit\dist\index.js') service install | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Fail "EML Cockpit is installed, but it could not set itself up to start on its own. Run the command again; if it stops here again, $help."
  }

  Write-Host '  starting'
  $up = $false
  for ($i = 0; $i -lt 90 -and -not $up; $i++) {
    try { $up = (Invoke-WebRequest -UseBasicParsing -Uri "$url/health" -TimeoutSec 2).StatusCode -eq 200 } catch { Start-Sleep -Seconds 1 }
  }
  if (-not $up) { Fail "EML Cockpit did not start within a minute and a half. Write to hello@eml-cockpit.com and attach its log: $homeDir\host.log" }

  Write-Host ''
  Say "Done. EML Cockpit runs at $url"
  Write-Host 'Bookmark that address: EML Cockpit is a local app, and you use it in your browser.'
  Write-Host 'It starts on its own when you log in. Updates appear as a banner inside the cockpit.'
  if (-not $env:EML_NO_OPEN) { Start-Process $url }
}

# Dot-sourced with $EmlInstallDefineOnly set (scripts/install-test.ps1), the script only defines its functions.
if (-not $EmlInstallDefineOnly) { Install-EmlCockpit }
