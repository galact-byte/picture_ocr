param([Parameter(Mandatory=$true)][string]$ConfigPath)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$utf8 = New-Object System.Text.UTF8Encoding($false)
$backedUp = $false
$installed = $false
function Write-Result([string]$status, [string]$message) {
    $record = @{ status = $status; message = $message; time = [DateTime]::UtcNow.ToString('o'); backup = $config.backup; target = $config.target }
    [IO.File]::WriteAllText($config.result, ($record | ConvertTo-Json -Compress), $utf8)
}
function Start-Target {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $config.target
    $info.WorkingDirectory = [IO.Path]::GetDirectoryName($config.target)
    $info.UseShellExecute = $false
    return [Diagnostics.Process]::Start($info)
}
function Verify-Staged {
    $file = Get-Item -LiteralPath $config.staged
    if ($file.Length -ne $config.size) { throw 'Staged file length mismatch.' }
    if ((Get-FileHash -LiteralPath $config.staged -Algorithm SHA256).Hash.ToLowerInvariant() -ne $config.sha256) { throw 'Staged file hash mismatch.' }
}
try {
    Verify-Staged
    if ((Split-Path -Parent $config.target) -ne (Split-Path -Parent $config.staged)) { throw 'Staged file must be a sibling of target.' }
    if (Test-Path -LiteralPath $config.backup) { throw 'Backup already exists.' }
    [IO.File]::WriteAllText($config.ready, 'ready', $utf8)
    $deadline = [DateTime]::UtcNow.AddSeconds($config.waitSeconds)
    while (Get-Process -Id $config.parentPid -ErrorAction SilentlyContinue) {
        if (Test-Path -LiteralPath $config.cancel) { throw 'Update cancelled before shutdown.' }
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Old process did not exit; original executable retained.' }
        Start-Sleep -Milliseconds 100
    }
    if (!(Test-Path -LiteralPath $config.commit) -or (Test-Path -LiteralPath $config.cancel)) { throw 'Shutdown was not authorized; original executable retained.' }
    Verify-Staged
    $lockDeadline = [DateTime]::UtcNow.AddSeconds($config.lockSeconds)
    while (!$backedUp) {
        try {
            [IO.File]::Move($config.target, $config.backup)
            $backedUp = $true
        } catch {
            if ([DateTime]::UtcNow -gt $lockDeadline) { throw }
            Start-Sleep -Milliseconds 200
        }
    }
    [IO.File]::Move($config.staged, $config.target)
    $installed = $true
    $process = Start-Target
    Start-Sleep -Milliseconds 2000
    if ($process.HasExited -and $process.ExitCode -ne 0) { throw 'New executable exited with a failure code.' }
    Write-Result 'success' 'Update launched. Previous executable retained as backup.'
} catch {
    $failure = $_.Exception.Message
    if ($backedUp) {
        try {
            if ($installed -and (Test-Path -LiteralPath $config.target)) {
                [IO.File]::Move($config.target, $config.failed)
            }
            [IO.File]::Move($config.backup, $config.target)
            Write-Result 'rolled-back' $failure
            Start-Target | Out-Null
        } catch {
            Write-Result 'rollback-failed' ($failure + ' Rollback: ' + $_.Exception.Message)
        }
    } else { Write-Result 'failed' $failure }
    exit 1
}
