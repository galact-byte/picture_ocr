@echo off
setlocal
chcp 65001 >nul 2>&1
title Picture OCR
cd /d "%~dp0"

rem Release ZIPs have no source tree and do not require Node.js.
if not exist "src\" goto serve

rem Compare file contents so checkout timestamps and deleted files are handled.
powershell.exe -NoProfile -Command ^
  "$ErrorActionPreference = 'Stop'; try {" ^
  "$root = [Environment]::CurrentDirectory; $paths = @('src', 'public', 'presets', 'package.json', 'package-lock.json', 'index.html', 'tsconfig.json', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js', '.env', '.env.local', '.env.production', '.env.production.local', 'scripts/generate-pwa-icons.mjs', 'scripts/generate-service-worker.mjs');" ^
  "$files = @($paths | ForEach-Object { [IO.Path]::Combine($root,$_) } | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { Get-ChildItem -LiteralPath $_ -Recurse -File });" ^
  "$entries = @($files | Sort-Object FullName -Unique | ForEach-Object { $_.FullName.Substring($root.Length) + ':' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash });" ^
  "$sha = [Security.Cryptography.SHA256]::Create(); try { $hash = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($entries -join [char]10)))) } finally { $sha.Dispose() };" ^
  "$cache = [IO.Path]::Combine($root,'node_modules/.cache/picture-ocr-web-build');" ^
  "if ([IO.File]::Exists([IO.Path]::Combine($root,'dist/index.html')) -and [IO.File]::Exists([IO.Path]::Combine($root,'dist/service-worker.js')) -and [IO.File]::Exists($cache + '.sha256') -and [IO.File]::ReadAllText($cache + '.sha256').Trim() -eq $hash) { exit 0 };" ^
  "[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($cache)); [IO.File]::WriteAllText($cache + '.pending',$hash); exit 10" ^
  "} catch { Write-Error $_; exit 1 }"
set "SERVER_EXIT_CODE=%ERRORLEVEL%"
if "%SERVER_EXIT_CODE%"=="10" goto rebuild
if not "%SERVER_EXIT_CODE%"=="0" goto failed
goto serve

:rebuild
set /p "WEB_BUILD_HASH="<"node_modules\.cache\picture-ocr-web-build.pending"
echo [INFO] Web build inputs changed or build is missing. Rebuilding...
where npm.cmd >nul 2>&1
if errorlevel 1 (
  set "SERVER_EXIT_CODE=1"
  echo [ERROR] npm was not found. Install Node.js or use the prebuilt Web ZIP.
  goto failed
)
if not exist "node_modules\.bin\tsc.cmd" goto install
if not exist "node_modules\.bin\vite.cmd" goto install
goto build

:install
echo [INFO] Build dependencies are missing. Installing with npm ci --include=dev...
call npm.cmd ci --include=dev
set "SERVER_EXIT_CODE=%ERRORLEVEL%"
if not "%SERVER_EXIT_CODE%"=="0" (
  echo [ERROR] Dependency installation failed. Check the npm error above.
  echo [INFO] Retry this launcher, or run npm ci --include=dev in this folder.
  goto failed
)
if not exist "node_modules\.bin\tsc.cmd" goto dependencies_missing
if not exist "node_modules\.bin\vite.cmd" goto dependencies_missing

:build
call npm.cmd run build
set "SERVER_EXIT_CODE=%ERRORLEVEL%"
if not "%SERVER_EXIT_CODE%"=="0" goto failed
if not exist "dist\service-worker.js" (
  set "SERVER_EXIT_CODE=1"
  echo [ERROR] Build did not produce dist\service-worker.js.
  goto failed
)
if not exist "node_modules\.cache" mkdir "node_modules\.cache"
>"node_modules\.cache\picture-ocr-web-build.sha256" echo %WEB_BUILD_HASH%
if errorlevel 1 (
  set "SERVER_EXIT_CODE=1"
  goto failed
)
del /q "node_modules\.cache\picture-ocr-web-build.pending" >nul 2>&1
goto serve

:dependencies_missing
set "SERVER_EXIT_CODE=1"
echo [ERROR] npm finished but build dependencies are still missing.
echo [INFO] Run npm ci --include=dev in this folder and check its output.
goto failed

:serve
if not exist "dist\index.html" (
  set "SERVER_EXIT_CODE=1"
  echo [ERROR] dist\index.html was not found. Extract the complete release package.
  goto failed
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-server.ps1"
set "SERVER_EXIT_CODE=%ERRORLEVEL%"
if "%SERVER_EXIT_CODE%"=="0" exit /b 0

:failed
echo.
echo [ERROR] Web service stopped or failed. Exit code: %SERVER_EXIT_CODE%
echo [INFO] Read the error shown above before closing this window.
echo.
pause
exit /b %SERVER_EXIT_CODE%
