@echo off
setlocal
title B30 - read-only voice diagnostics
echo Installing the optional read-only diagnostics helper for the current Windows user...
"%~dp0native-service\B30VoiceDiagnostics.exe" --install
set "B30_RESULT=%ERRORLEVEL%"
if not "%B30_RESULT%"=="0" echo FAILED. No voice service, cached audio, or extension settings were changed.
if "%B30_RESULT%"=="0" echo Next: reload the existing B30 extension, refresh the station page, then export diagnostics.
pause
exit /b %B30_RESULT%
