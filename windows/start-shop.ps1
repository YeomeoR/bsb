# the shop folder carries its own windows copy of node, so a double-click does not need a separate install
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$nodeVersion = "v22.24.0"
$hashes = @{
    "win-x64" = "4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366"
    "win-arm64" = "05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61"
}

function Fail([string]$message) {
    Write-Host ""
    Write-Host $message
    exit 1
}

function Test-Shop {
    try {
        $reply = Invoke-WebRequest -Uri "http://127.0.0.1:3080/api/health" -UseBasicParsing -TimeoutSec 2
        return $reply.Content -match '"ok"\s*:\s*true'
    } catch {
        return $false
    }
}

function Read-Plain([string]$label) {
    $secure = Read-Host $label -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    }
}

function Get-ShopPassword {
    Write-Host ""
    Write-Host "Choose a password for the shop pages."
    Write-Host "Use at least 10 characters. You will type it again each time you open those pages."
    $blocked = @("replace-on-first-boot", "change-me", "password", "admin")
    while ($true) {
        $first = Read-Plain "Password"
        $second = Read-Plain "Type the password again"
        if ($first -ne $second) {
            Write-Host "Those did not match. Try again."
            continue
        }
        if ($first.Length -lt 10) {
            Write-Host "Use at least 10 characters."
            continue
        }
        if ($first.Length -gt 200 -or $blocked -contains $first) {
            Write-Host "That password is too easy. Choose another."
            continue
        }
        return $first
    }
}

if (Test-Shop) {
    Start-Process "http://127.0.0.1:3080/admin/login"
    Write-Host ""
    Write-Host "The shop is already running. The browser will open."
    Write-Host "You can close this window."
    Write-Host "Press Enter to close this window."
    Read-Host | Out-Null
    exit 0
}

$arch = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
$winArch = $null
if ($arch -eq "AMD64") { $winArch = "win-x64" }
if ($arch -eq "ARM64") { $winArch = "win-arm64" }
if (-not $winArch) { Fail "This shop folder runs on a 64-bit Windows PC." }

$runtime = Join-Path $root "runtime"
$nodeExe = Join-Path $runtime "node.exe"
if (-not (Test-Path $nodeExe)) {
    Write-Host ""
    Write-Host "Setting up the shop. This needs the internet once and can take a few minutes."
    Write-Host "Leave this window open."
    $zipName = "node-$nodeVersion-$winArch.zip"
    $url = "https://nodejs.org/dist/$nodeVersion/$zipName"
    $zip = Join-Path $root $zipName
    try {
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    } catch {
        if (Test-Path $zip) { Remove-Item $zip -Force }
        Fail "The setup could not be downloaded. Check the internet connection, then double-click Start the shop again."
    }
    $hash = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
    if ($hash -ne $hashes[$winArch]) {
        Remove-Item $zip -Force
        Fail "The download did not match. Double-click Start the shop again."
    }
    $tar = Join-Path $env:SystemRoot "System32\tar.exe"
    if (-not (Test-Path $tar)) { Fail "This PC could not unpack the shop program." }
    $unpack = Join-Path $root "runtime-unpack"
    if (Test-Path $unpack) { Remove-Item $unpack -Recurse -Force }
    New-Item -ItemType Directory -Path $unpack | Out-Null
    & $tar -xf $zip -C $unpack
    if ($LASTEXITCODE -ne 0) { Fail "This PC could not unpack the shop program." }
    $inner = Get-ChildItem $unpack -Directory | Select-Object -First 1
    if (-not $inner) { Fail "This PC could not unpack the shop program." }
    if (Test-Path $runtime) { Remove-Item $runtime -Recurse -Force }
    Move-Item $inner.FullName $runtime
    Remove-Item $unpack -Recurse -Force
    Remove-Item $zip -Force
    if (-not (Test-Path $nodeExe)) { Fail "This PC could not unpack the shop program." }
}

$sqliteAddon = Join-Path $root "node_modules\better-sqlite3"
$bcryptAddon = Join-Path $root "node_modules\bcrypt"
if (-not (Test-Path $sqliteAddon) -or -not (Test-Path $bcryptAddon)) {
    Write-Host ""
    Write-Host "Installing the shop program. Leave this window open."
    $npm = Join-Path $runtime "node_modules\npm\bin\npm-cli.js"
    if (-not (Test-Path $npm)) { Fail "The shop program is incomplete. Double-click Start the shop again." }
    $env:npm_config_fund = "false"
    $env:npm_config_audit = "false"
    $env:npm_config_update_notifier = "false"
    & $nodeExe $npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) {
        Fail "The shop program could not be installed. Leave this window open and send a photo of it."
    }
}

$dataDir = Join-Path $root "data"
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir | Out-Null }
$secretFile = Join-Path $dataDir "session-secret.txt"
$secret = ""
if (Test-Path $secretFile) {
    $raw = Get-Content $secretFile -Raw
    if ($raw) { $secret = $raw.Trim() }
}
if ($secret.Length -lt 16 -or $secret -match "replace-with") {
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 32
    $rng.GetBytes($bytes)
    $secret = [Convert]::ToBase64String($bytes)
    Set-Content -Path $secretFile -Value $secret -Encoding ascii -NoNewline
}

$db = Join-Path $dataDir "bsb.sqlite"
$freshDb = -not (Test-Path $db)
$password = $null
if ($freshDb) { $password = Get-ShopPassword }

$env:PORT = "3080"
$env:COOKIE_SECURE = ""
$env:SESSION_SECRET = $secret
$env:DB_PATH = $db
$env:PUBLIC_ORIGIN = ""
if ($password) { $env:ADMIN_PASSWORD = $password }

$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $nodeExe
$start.Arguments = "server/index.js"
$start.WorkingDirectory = $root
$start.UseShellExecute = $false
$proc = [System.Diagnostics.Process]::Start($start)
if ($password) {
    $env:ADMIN_PASSWORD = ""
    Remove-Item Env:ADMIN_PASSWORD -ErrorAction SilentlyContinue
    $password = $null
}

$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    if ($proc.HasExited) { break }
    if (Test-Shop) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
}
if (-not $ready) {
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
    # a failed first start must not keep a shop that has no password
    if ($freshDb) {
        foreach ($suffix in @("", "-wal", "-shm")) {
            $leftover = "$db$suffix"
            if (Test-Path $leftover) { Remove-Item $leftover -Force }
        }
    }
    Fail "The shop did not start. Leave this window open and send a photo of it."
}

Start-Process "http://127.0.0.1:3080/admin/login"
Write-Host ""
Write-Host "The shop is open. Sign in with the password you chose."
Write-Host "Customers book at http://127.0.0.1:3080"
Write-Host "Leave this window open. Close it when you want the shop to stop."
try {
    $proc.WaitForExit()
} finally {
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
}
exit 0
