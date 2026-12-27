@echo off
setlocal EnableExtensions
pushd "%~dp0" >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Failed to switch to project directory: "%~dp0"
    pause
    exit /b 1
)

echo ==================================================
echo   FX Freeplay V2 - Desktop Launcher
echo ==================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js was not found in PATH.
    echo Please install Node.js and try again.
    echo.
    pause
    popd
    exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
    echo [ERROR] npm was not found in PATH.
    echo.
    pause
    popd
    exit /b 1
)

if not exist "app-v2\electron\main.cjs" (
    echo [ERROR] V2 Electron entry point not found: app-v2\electron\main.cjs
    echo.
    pause
    popd
    exit /b 1
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo [INFO] Installing missing project dependencies...
    call npm install
    if errorlevel 1 (
        echo.
        echo [ERROR] Failed to install dependencies.
        pause
        popd
        exit /b 1
    )
)

node -e "const fs=require('fs'),path=require('path');const dist='app-v2/dist/index.html';if(!fs.existsSync(dist))process.exit(2);const t=fs.statSync(dist).mtimeMs;const check=(p)=>{if(!fs.existsSync(p))return;const s=fs.statSync(p);if(s.isDirectory()){for(const e of fs.readdirSync(p))check(path.join(p,e));}else if(s.mtimeMs>t){process.exit(2);}};['package.json','app-v2/index.html','app-v2/vite.config.ts','app-v2/tsconfig.json','app-v2/tsconfig.app.json','app-v2/tsconfig.node.json','app-v2/postcss.config.js','app-v2/tailwind.config.js','app-v2/src','app-v2/public'].forEach(check);"
if errorlevel 1 (
    echo [INFO] Preparing FX Freeplay V2 build...
    call npm run build
    if errorlevel 1 (
        echo.
        echo [ERROR] V2 build failed. See output above for details.
        pause
        popd
        exit /b 1
    )
    echo.
) else (
    echo [INFO] V2 build is up to date.
)

if not exist "app-v2\dist\index.html" (
    echo [ERROR] Built V2 renderer not found at app-v2\dist\index.html
    echo.
    pause
    popd
    exit /b 1
)

echo [INFO] Launching FX Freeplay V2...
node "node_modules\electron\cli.js" . %*
set "ELECTRON_EXIT=%errorlevel%"

if not "%ELECTRON_EXIT%"=="0" (
    echo.
    echo [ERROR] FX Freeplay V2 exited with code %ELECTRON_EXIT%.
    pause
    popd
    exit /b %ELECTRON_EXIT%
)

popd
exit /b 0
