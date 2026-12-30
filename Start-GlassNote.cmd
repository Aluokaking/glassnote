@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
start "" /D "%~dp0" "%~dp0GlassNote.exe"
