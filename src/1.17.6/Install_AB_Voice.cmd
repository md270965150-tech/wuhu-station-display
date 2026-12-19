@echo off
setlocal
title B30 1.7.9 R2 - A/B Voice Service
echo Installing or checking the companion A/B voice service (1.7.9 R2)...
echo This does not replace the legacy A-only voice service.
"%~dp0native-service\B30ServiceSetup.exe" --install
set "B30_INSTALL_RESULT=%ERRORLEVEL%"
if not "%B30_INSTALL_RESULT%"=="0" goto failed
echo PASS: A/B native registration and local service health verified.
echo Reload the existing Chrome extension, then test online A and B.
echo Online generation and speaker acceptance are separate tests.
pause
exit /b 0
:failed
echo FAILED. See: %TEMP%\B30_AB_179_install.log
echo If Windows blocks the executable, ask site IT to approve the package.
echo Existing Chrome data and legacy A service were not removed.
pause
exit /b %B30_INSTALL_RESULT%
