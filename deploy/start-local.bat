@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul

cd /d "%~dp0\.."
echo ============================================================
echo   FlowChip Studio - Local Agent 一键启动 (Windows)
echo ============================================================

set "VENV_PY=.venv\Scripts\python.exe"
if not exist "%VENV_PY%" (
    echo [1/3] 首次运行，正在创建 Python 虚拟环境...
    where py >nul 2>nul
    if %errorlevel%==0 (
        py -3 -m venv .venv
    ) else (
        python -m venv .venv
    )
    if not exist "%VENV_PY%" (
        echo [错误] 未检测到 Python 3，请先安装 Python 3.11/3.12 后重试。
        pause
        exit /b 1
    )
)

"%VENV_PY%" -c "import fastapi, uvicorn, shapely, ezdxf" >nul 2>nul
if not %errorlevel%==0 (
    echo [2/3] 正在安装后端依赖 ^(requirements.txt^)...
    "%VENV_PY%" -m pip install --disable-pip-version-check -r requirements.txt
    if not %errorlevel%==0 (
        echo [错误] 依赖安装失败，请检查网络连接。
        pause
        exit /b 1
    )
)

echo [3/3] 正在启动 FlowChip Local Agent ^(http://127.0.0.1:18765^)...
"%VENV_PY%" -m backend.local_launcher %*
pause
