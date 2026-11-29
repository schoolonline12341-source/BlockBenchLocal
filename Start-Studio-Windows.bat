@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js v18+ is required. Install it from https://nodejs.org/ and run this file again.
  pause
  exit /b 1
)
set PORT=8080
echo ================================================================
echo   BlockBenchLocal - Frozen Blockbench 5.2.2 Studio + MCP Hub
echo   Opening http://127.0.0.1:%PORT% in your browser...
echo   (Keep this window open while using Blockbench + AI!)
echo ================================================================
start "" "http://127.0.0.1:%PORT%/"
node "%~dp0bundles\mcp-http-server.js"
pause
