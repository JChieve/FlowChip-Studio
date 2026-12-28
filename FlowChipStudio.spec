# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for standalone FlowChip Studio Local Agent (.exe).

Build via:
    powershell -ExecutionPolicy Bypass -File deploy/build-local-exe.ps1
"""
import os
from pathlib import Path
from shutil import which
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()
IS_ONEDIR = os.environ.get("FLOWCHIP_PYINSTALLER_MODE", "onefile").strip().lower() == "onedir"
SKIP_FRONTEND_DIST = (
    os.environ.get("FLOWCHIP_SKIP_FRONTEND_DIST", "").strip().lower() in {"1", "true", "yes"}
    or IS_ONEDIR
)

node = which("node.exe")
if not node or not (ROOT / "agent/dist/main.mjs").is_file():
    raise SystemExit("Install Node 24 and run npm --prefix agent run build before packaging")
datas = [(node, "agent"), (str(ROOT / "agent/dist/main.mjs"), "agent/dist")]
for folder in ("agents", "skills"):
    datas.append((str(ROOT / "agent" / folder), f"agent/{folder}"))
for pkg in ("certifi", "ezdxf", "shapely"):
    try:
        datas += collect_data_files(pkg)
    except Exception:
        pass

frontend_dist = ROOT / "frontend" / "dist"
if frontend_dist.is_dir() and not SKIP_FRONTEND_DIST:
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
    "backend.desktop_stdio",
    "backend.services",
    "backend.pi_bridge",
    "backend.dim_pool",
    "backend.capabilities",
    "backend.compute_relay",
    "backend.model_trace",
    "backend.cad_workspace",
    "backend.auth",
    "backend.worker",
    "backend.agent",
    "backend.agent_team",
    "backend.pi_runtime",
    "backend.pi_review",
    "backend.principles",
    "backend.vision_supervisor",
    "backend.logging_setup",
    "backend.llm",
    "backend.llm_client",
    "backend.routers.models",
    "backend.routers.principles",
    "backend.routers.compute",
    "backend.routers.storage",
    "backend.storage",
    "backend.schema",
    "engineering.cad",
    "engineering.cad.mcp_server",
    "engineering.comsol",
    "engineering.comsol.client",
    "engineering.comsol.solver",
    "engineering.comsol.mcp_server",
]

for pkg in ("uvicorn", "fastapi", "starlette", "mcp", "backend.storage", "backend.routers", "engineering.cad", "engineering.comsol"):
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
    excludes=["pytest", "tkinter"],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

if IS_ONEDIR:
    exe = EXE(
        pyz,
        a.scripts,
        [],
        exclude_binaries=True,
        name="FlowChipStudio",
        icon=str(ROOT / "frontend" / "electron" / "icon.ico"),
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=False,
        console=True,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
    )
    coll = COLLECT(
        exe,
        a.binaries,
        a.datas,
        strip=False,
        upx=False,
        upx_exclude=[],
        name="FlowChipStudio",
    )
else:
    exe = EXE(
        pyz,
        a.scripts,
        a.binaries,
        a.datas,
        [],
        name="FlowChipStudio",
        icon=str(ROOT / "frontend" / "electron" / "icon.ico"),
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=True,
        upx_exclude=[],
        runtime_tmpdir=None,
        console=True,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
    )
