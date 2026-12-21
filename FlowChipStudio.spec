# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for standalone FlowChip Studio Local Agent (.exe).

Build via:
    powershell -ExecutionPolicy Bypass -File deploy/build-local-exe.ps1
"""
from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()

datas = []
for pkg in ("certifi", "ezdxf", "shapely", "webview", "pythonnet", "clr_loader"):
    try:
        datas += collect_data_files(pkg)
    except Exception:
        pass

frontend_dist = ROOT / "frontend" / "dist"
if frontend_dist.is_dir():
    datas.append((str(frontend_dist), "frontend_dist"))

freecad_script = ROOT / "engineering" / "cad" / "freecad_export.py"
if freecad_script.is_file():
    datas.append((str(freecad_script), "engineering/cad"))

hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "backend.api",
    "backend.auth",
    "backend.worker",
    "backend.agent",
    "backend.llm",
    "backend.llm_client",
    "backend.storage",
    "backend.schema",
    "engineering.cad",
    "engineering.comsol",
]

for pkg in ("uvicorn", "fastapi", "starlette", "mcp", "webview", "backend.agents", "backend.storage", "backend.routers", "engineering.cad", "engineering.comsol"):
    try:
        hiddenimports += collect_submodules(pkg)
    except Exception:
        pass

a = Analysis(
    ["backend/local_launcher.py"],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=sorted(set(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["pytest", "tkinter", "langchain", "langchain_core", "langchain_openai", "langchain_anthropic", "langgraph", "langsmith"],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="FlowChipStudio",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)