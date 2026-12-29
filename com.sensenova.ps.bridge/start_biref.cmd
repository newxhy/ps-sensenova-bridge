@echo off
cd /d "%~dp0"
echo Starting BiRefNet-lite + U1.6 background service on 127.0.0.1:17862 ...
python biref_segment.py 17862
pause
