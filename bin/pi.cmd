@echo off
setlocal
for %%I in ("%~dp0..\agent") do set "PI_CODING_AGENT_DIR=%%~fI"
node "%~dp0..\runtime\node_modules\@earendil-works\pi-coding-agent\dist\bundle\cli.js" %*
exit /b %ERRORLEVEL%
