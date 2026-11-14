@echo off
rem Starts X68 Control in the background with its tray icon and opens its window.
rem If it is already running, this only opens the window.
start "" pythonw "%~dp0server.py"
