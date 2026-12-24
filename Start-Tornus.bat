@echo off
setlocal EnableExtensions
title Tornus - Live 3D Malleable World
cd /d "%~dp0"

echo.
echo ========================================================================
echo   Tornus - Live Runtime-Malleable Software
echo ========================================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [!] Node.js is not installed on this PC yet.
    echo.
    echo     1. Download and install Node.js 24 LTS from: https://nodejs.org/
    echo     2. Click through the installer with default options.
    echo     3. Double-click Start-Tornus.bat again.
    echo.
    choice /C YN /M "Open https://nodejs.org/ in your browser now?"
    if not errorlevel 2 start "" "https://nodejs.org/"
    pause
    exit /b 1
)

for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
echo [OK] Found Node.js %NODE_VER%

if not exist "node_modules" (
    echo.
    echo [1/3] First-time setup: installing packages (this takes ~20-60 seconds)...
    call npm install
    if errorlevel 1 (
        echo.
        echo [!] npm install failed. Check your internet connection and try again.
        pause
        exit /b 1
    )
)

node -e "const fs=require('fs'); let k=''; if(fs.existsSync('.env.local')){const m=fs.readFileSync('.env.local','utf8').match(/^\s*SUBQ_API_KEY\s*=\s*(.+)\s*$/m); if(m) k=m[1].trim().replace(/^['\"]|['\"]$/g,'');} const bad=!k || /^(your_subq_api_key_here|paste_your_real_subq_key_here|changeme)$/i.test(k); process.exit(bad?1:0);" >nul 2>&1
if errorlevel 1 (
    echo.
    echo [2/3] Subquadratic API Key Setup
    echo       Get a key at https://console.subq.ai ^(a typical session costs ~$0.20-$0.40^).
    echo       You can also press Enter right now to explore the 3D world offline without AI.
    echo.
    set "USER_SUBQ_KEY="
    set /p "USER_SUBQ_KEY=Paste your SUBQ_API_KEY (or press Enter to skip): "
    if defined USER_SUBQ_KEY (
        node -e "const fs=require('fs'); const key=process.env.USER_SUBQ_KEY.trim(); const base=fs.existsSync('.env.local')?fs.readFileSync('.env.local','utf8'):(fs.existsSync('.env.example')?fs.readFileSync('.env.example','utf8'):''); const out=/^\s*SUBQ_API_KEY\s*=/m.test(base)?base.replace(/^\s*SUBQ_API_KEY\s*=.*$/m,'SUBQ_API_KEY='+key):'SUBQ_API_KEY='+key+'\n'+base; fs.writeFileSync('.env.local',out,'utf8');"
        echo [OK] Saved SUBQ_API_KEY to .env.local ^(kept strictly on this PC^).
    ) else (
        echo [i] Launching in offline preview mode. Re-run Start-Tornus.bat anytime to add a key.
    )
)

echo.
echo [3/3] Starting Tornus on http://localhost:5173 ...
echo       Opening your browser automatically once the server is ready.
echo       Keep this window open while using Tornus ^(close it or press Ctrl+C to stop^).
echo.

start "" /b node -e "const http=require('http'),cp=require('child_process'); const t0=Date.now(); function poll(){ if(Date.now()-t0>45000) process.exit(0); http.get('http://127.0.0.1:5173',r=>{ r.resume(); cp.spawn('cmd',['/c','start','','http://localhost:5173'],{stdio:'ignore',detached:true}).unref(); process.exit(0); }).on('error',()=>setTimeout(poll,600)); } setTimeout(poll,900);"

call npm run world
if errorlevel 1 (
    echo.
    echo [!] Tornus stopped with an error. See the message above.
    pause
)
endlocal
