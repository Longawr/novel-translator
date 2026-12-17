param(
    [switch]$Staged,
    [switch]$SkipTests,
    [switch]$StrictWarnings,
    [switch]$AllLines
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RootDir "backend"
$PythonExe = Join-Path $BackendDir ".venv\Scripts\python.exe"
$AuditScript = Join-Path $BackendDir "scripts\audit_changes.py"

if (-not (Test-Path $PythonExe)) {
    Write-Error "Chua thay moi truong Python tai $PythonExe."
}

$ArgsList = @($AuditScript)
if ($Staged) { $ArgsList += "--staged" }
if ($SkipTests) { $ArgsList += "--skip-tests" }
if ($StrictWarnings) { $ArgsList += "--strict-warnings" }
if ($AllLines) { $ArgsList += "--all-lines" }

& $PythonExe @ArgsList
exit $LASTEXITCODE
