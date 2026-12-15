# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for standalone FlowChip Studio Local Agent (.exe).

Build via:
    powershell -ExecutionPolicy Bypass -File deploy/build-local-exe.ps1
"""
from pathlib import Path
from shutil import which
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()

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
if frontend_dist.is_dir():
    datas.append((str(frontend_dist), "frontend_dist"))

freecad_script = ROOT / "engineering" / "freecad_export.py"
if freecad_script.is_file():
    datas.append((str(freecad_script), "engineering"))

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
    "backend.worker",
    "backend.agent",
    "backend.agent_team",
    "backend.pi_runtime",
    "backend.pi_review",
    "backend.logging_setup",
    "backend.llm",
    "backend.model_api",
    "backend.compute_api",
    "backend.storage",
    "backend.schema",
    "engineering.server",
    "engineering.cad",
    "engineering.comsol_client",
    "engineering.comsol_solver",
    "engineering.comsol_mcp",
]

for pkg in ("uvicorn", "fastapi", "starlette", "mcp", "langchain_openai", "langchain_anthropic"):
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
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
