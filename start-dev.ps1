$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RootDir "backend"
$FrontendDir = Join-Path $RootDir "frontend"
$UvicornExe = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"

if (-not (Test-Path $UvicornExe)) {
    Write-Error "Chua thay moi truong Python tai $UvicornExe. Hay chay pip install theo README.md truoc."
}

if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
    Write-Error "Chua thay node_modules trong $FrontendDir. Hay chay npm install theo README.md truoc."
}

Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$BackendDir'; .\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$FrontendDir'; npm run dev"

Write-Host "Da khoi dong Backend (http://127.0.0.1:8000) va Frontend (http://localhost:5173)."
