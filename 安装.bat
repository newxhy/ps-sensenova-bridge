@echo off
chcp 65001 >nul
set DEST=%APPDATA%\Adobe\CEP\extensions\com.sensenova.ps.bridge
echo.
echo  日日新 · 生图回填 —— 安装
echo  目标: %DEST%
echo.

if exist "%DEST%" (
  echo  检测到旧版本，先删除...
  rd /s /q "%DEST%"
)

xcopy /E /I /Y "%~dp0com.sensenova.ps.bridge" "%DEST%" >nul
if errorlevel 1 (
  echo  [失败] 复制文件失败，请确认没有以管理员身份运行冲突的程序。
  pause
  exit /b 1
)

rem CEP 侧载开关：不打开的话，Photoshop 不会加载未签名的扩展
for %%V in (9 10 11 12 13 14) do reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul

echo.
echo  [完成] 已安装到:
echo         %DEST%
echo.
echo  下一步：
echo   1. 完全退出 Photoshop（不是关窗口，是退出程序）
echo   2. 重新打开 Photoshop，打开一张图
echo   3. 菜单 窗口 - 扩展功能 - 日日新 · 生图回填
echo.
pause
