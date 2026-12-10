@echo off
setlocal
set "ML_DIR=%~dp0.."
if exist "%ML_DIR%\.venv\Scripts\python.exe" (
  "%ML_DIR%\.venv\Scripts\python.exe" -m synpler_ml.native_host %*
) else (
  python -m synpler_ml.native_host %*
)
